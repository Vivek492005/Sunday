import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import {
  BROWSER_METHODS,
  DEFAULT_VIEWPORTS,
  ErrorCode,
  type AxNode,
  type BrowserMethodName,
  type ConsoleEntry,
  type VerifyCheck,
  type VerifyCheckResult,
  type ViewportSpec,
} from '@sunday/protocol';
import { DriverError, type Driver, type OpenResult, type RecordingStopResult } from './driver.js';
import { PlaywrightDriver } from './playwright-driver.js';
import { BrowserPolicy, BrowserPolicyError, type BrowserPolicyOptions } from './policy.js';
import { BrowserRpcError, BrowserTransport } from './transport.js';
import { visualDiff } from './visual-diff.js';

/** Set at build time when browserd is bundled (Sunday's desktop app), where ../package.json is not beside it. */
declare const SUNDAY_BROWSERD_VERSION: string | undefined;

function readVersion(): string {
  if (typeof SUNDAY_BROWSERD_VERSION === 'string') return SUNDAY_BROWSERD_VERSION;
  try {
    const pkg = createRequire(import.meta.url)('../package.json') as { version?: string };
    return pkg.version ?? '0.0.1';
  } catch {
    return '0.0.1';
  }
}
export const BROWSERD_VERSION: string = readVersion();

export interface BrowserdConfig extends BrowserPolicyOptions {
  workspaceRoot?: string;
  /** Restricted page eval (§18.2). Default false — browser/eval is denied. */
  allowEval?: boolean;
  headless?: boolean;
  /** How long verify_ui waits for the dev server to become ready. */
  readyTimeoutMs?: number;
  /**
   * Browser session id used for the recording media dir
   * (<mediaBaseDir>/<sessionId>/media). Defaults to a random UUID.
   */
  sessionId?: string;
  /**
   * Base dir for recording media. Defaults to ~/.sunday/browser-sessions;
   * tests override it to a temp dir.
   */
  mediaBaseDir?: string;
  /** Dependency injection (tests). Defaults to a real PlaywrightDriver. */
  createDriver?: () => Driver;
  /**
   * What to do when stdin closes (client hung up). Defaults to closing the
   * driver and process.exit(0). Tests pass a noop so the runner survives.
   */
  onStdinClose?: () => void;
}

const DEFAULT_READY_TIMEOUT_MS = 30_000;
const READY_POLL_MS = 500;
/** Screencast frame notifications are throttled to ~2fps (§18.4). */
const SCREENCAST_PUSH_MS = 500;

/**
 * Agent ACTION RPCs — blocked with ErrorCode.BrowserTakeover while the user
 * has taken over the browser. Observation RPCs (snapshot/console/network/
 * screenshot/verify_ui/frame) stay allowed so the agent can keep watching.
 * browser/recording/start is blocked too: starting capture during takeover
 * would defeat the M8 recording pause (the agent must not capture the
 * user's own browsing). browser/recording/stop stays allowed — ending
 * capture is always safe.
 */
const TAKEOVER_BLOCKED_METHODS: ReadonlySet<string> = new Set([
  'browser/open',
  'browser/click',
  'browser/type',
  'browser/press',
  'browser/scroll',
  'browser/wait',
  'browser/eval',
  'browser/recording/start',
]);

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Collect every searchable string from a snapshot subtree. */
function snapshotText(nodes: AxNode[]): string[] {
  const out: string[] = [];
  const walk = (ns: AxNode[]): void => {
    for (const n of ns) {
      if (n.name) out.push(n.name);
      if (n.value) out.push(n.value);
      if (n.children) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

function findRef(nodes: AxNode[], ref: string): AxNode | undefined {
  for (const n of nodes) {
    if (n.ref === ref) return n;
    const hit = n.children ? findRef(n.children, ref) : undefined;
    if (hit) return hit;
  }
  return undefined;
}

function findText(nodes: AxNode[], text: string): AxNode | undefined {
  for (const n of nodes) {
    if (n.name?.includes(text) && n.visible) return n;
    const hit = n.children ? findText(n.children, text) : undefined;
    if (hit) return hit;
  }
  return undefined;
}

/** Validate inbound params against the BROWSER_METHODS zod schemas. */
function parseBrowser<M extends BrowserMethodName>(
  method: M,
  params: unknown,
): z.infer<(typeof BROWSER_METHODS)[M]['params']> {
  const def = BROWSER_METHODS[method] as { params: z.ZodTypeAny };
  return def.params.parse(params) as z.infer<(typeof BROWSER_METHODS)[M]['params']>;
}

/**
 * browserd — the Sunday browser controller (§18, Phase 6). Speaks `browser/*`
 * JSON-RPC over stdio, owns one Driver (real Playwright Chromium or an
 * injected fake), and enforces the navigation security policy server-side.
 */
export class BrowserdServer {
  private readonly policy: BrowserPolicy;
  private readonly allowEval: boolean;
  private readonly readyTimeoutMs: number;
  private readonly createDriver: () => Driver;
  private readonly workspaceRoot?: string;
  private readonly headless: boolean;
  private readonly onStdinClose?: () => void;
  private driver: Driver | undefined;
  /** Origins the client approved this session (needsApproval → approve). */
  private readonly approvedOrigins = new Set<string>();
  private currentUrl: string | null = null;
  private transport: BrowserTransport | undefined;
  /** Who currently drives the browser: the agent, or the user (takeover). */
  private control: 'agent' | 'user' = 'agent';
  /** Whether the screencast is currently running (frame capture active). */
  private screencastRunning = false;
  /** Screencast was running when the user took over (auto-resume on release). */
  private screencastWasRunning = false;
  /** Latest screencast frame (base64 JPEG), served by browser/frame/latest. */
  private lastFrame: string | null = null;
  private lastFramePush = 0;
  private readonly sessionId: string;
  private readonly mediaBaseDir: string;
  private recordingDir: string | undefined;
  /**
   * M8-recording: flags of the live (or takeover-paused) recording, so a
   * resume restarts the same kinds (video/trace) the user started.
   */
  private recordingOpts: { video: boolean; trace: boolean } | undefined;
  /** M8-recording: a recording was in progress when the user took over. */
  private recordingWasRunning = false;
  /**
   * M8-recording: artifacts finalized when takeover paused the recording
   * (video.webm / trace.zip of the pre-takeover segment). Kept so an
   * explicit browser/recording/stop during the pause still reports them.
   */
  private recordingPausedResult: RecordingStopResult | undefined;
  /** M8-recording: resumed-segment counter (unique takeover-<n> subdirs). */
  private recordingSegments = 0;

  constructor(config: BrowserdConfig = {}) {
    this.policy = new BrowserPolicy({ approvedDomains: config.approvedDomains });
    this.allowEval = config.allowEval ?? false;
    this.readyTimeoutMs = config.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    this.workspaceRoot = config.workspaceRoot;
    this.headless = config.headless ?? true;
    this.onStdinClose = config.onStdinClose;
    this.sessionId = config.sessionId ?? randomUUID();
    this.mediaBaseDir = config.mediaBaseDir ?? join(homedir(), '.sunday', 'browser-sessions');
    this.createDriver =
      config.createDriver ??
      (() =>
        new PlaywrightDriver(
          { workspaceRoot: this.workspaceRoot, headless: this.headless, policy: this.policy },
          this.allowEval,
        ));
  }

  /** Test hook: the live driver, if any. */
  getDriver(): Driver | undefined {
    return this.driver;
  }

  /** Test hook: origins approved via the needsApproval flow. */
  getApprovedOrigins(): string[] {
    return [...this.approvedOrigins];
  }

  start(
    input: NodeJS.ReadableStream = process.stdin,
    output: NodeJS.WritableStream = process.stdout,
  ): void {
    const transport = new BrowserTransport((method, params) => this.dispatch(method, params), input, output, {
      onStdinClose: this.onStdinClose ?? (() => void this.shutdown()),
    });
    // Kept so the screencast can push browser/screencastFrame notifications.
    this.transport = transport;
    transport.start();
  }

  private async shutdown(): Promise<void> {
    await this.driver?.close().catch(() => undefined);
    process.exit(0);
  }

  private ensureDriver(): Driver {
    if (!this.driver) this.driver = this.createDriver();
    return this.driver;
  }

  private async dispatch(method: string, params: unknown): Promise<unknown> {
    if (!(method in BROWSER_METHODS)) {
      throw new BrowserRpcError(ErrorCode.MethodNotFound, `unknown method: ${method}`);
    }
    const name = method as BrowserMethodName;
    if (this.control === 'user' && TAKEOVER_BLOCKED_METHODS.has(name)) {
      throw new BrowserRpcError(
        ErrorCode.BrowserTakeover,
        'user has taken over the browser — agent actions are paused until they release control',
      );
    }
    switch (name) {
      case 'browser/ping': {
        parseBrowser(name, params);
        const d = this.ensureDriver();
        return { ok: true as const, version: BROWSERD_VERSION, driver: d.name };
      }
      case 'browser/open': {
        const p = parseBrowser(name, params);
        return this.openPage(p.url, p.approve);
      }
      case 'browser/snapshot': {
        parseBrowser(name, params);
        const s = await this.ensureDriver().snapshot();
        this.currentUrl = s.url;
        return s;
      }
      case 'browser/click': {
        const p = parseBrowser(name, params);
        await this.requirePage().click(p.ref);
        return { ok: true as const };
      }
      case 'browser/type': {
        const p = parseBrowser(name, params);
        await this.requirePage().type(p.ref, p.text, { submit: p.submit });
        return { ok: true as const };
      }
      case 'browser/press': {
        const p = parseBrowser(name, params);
        await this.requirePage().press(p.key);
        return { ok: true as const };
      }
      case 'browser/scroll': {
        const p = parseBrowser(name, params);
        await this.requirePage().scroll({ ref: p.ref, dx: p.dx, dy: p.dy });
        return { ok: true as const };
      }
      case 'browser/wait': {
        const p = parseBrowser(name, params);
        await this.requirePage().wait({ ms: p.ms, selector: p.selector, timeoutMs: p.timeoutMs });
        return { ok: true as const };
      }
      case 'browser/eval': {
        const p = parseBrowser(name, params);
        if (!this.allowEval) {
          throw new BrowserRpcError(
            ErrorCode.PolicyDenied,
            'browser/eval is disabled by browser policy (restricted; enable explicitly)',
          );
        }
        const result = await this.requirePage().eval(p.fn, p.arg);
        return { result };
      }
      case 'browser/screenshot': {
        const p = parseBrowser(name, params);
        const png = await this.requirePage().screenshot({ fullPage: p.fullPage });
        return { png: png.toString('base64'), bytes: png.byteLength };
      }
      case 'browser/console': {
        const p = parseBrowser(name, params);
        const entries = await this.requirePage().consoleEntries(p.limit);
        return { entries };
      }
      case 'browser/network': {
        const p = parseBrowser(name, params);
        const requests = await this.requirePage().networkEntries(p.limit);
        return { requests };
      }
      case 'browser/close': {
        parseBrowser(name, params);
        await this.driver?.close().catch(() => undefined);
        this.driver = undefined; // next use relaunches fresh
        this.currentUrl = null;
        this.lastFrame = null; // stale frames must not outlive the session
        return { ok: true as const };
      }
      case 'browser/verify_ui': {
        const p = parseBrowser(name, params);
        return this.verifyUi(p.url, p.checks, p.readyTimeoutMs, p.approve);
      }
      case 'browser/visual-diff': {
        const p = parseBrowser(name, params);
        return this.visualDiff(p.beforePng, p.afterPng, p.threshold);
      }
      case 'browser/accessibility-scan': {
        parseBrowser(name, params);
        const page = this.requirePage();
        const scan = await page.a11yScan();
        return { url: this.currentUrl, violations: scan.violations, passes: scan.passes };
      }
      case 'browser/viewport-matrix': {
        const p = parseBrowser(name, params);
        return this.viewportMatrix(p.url, p.viewports, p.fullPage, p.approve);
      }
      case 'browser/screencast/start': {
        parseBrowser(name, params);
        await this.startScreencast();
        this.screencastRunning = true;
        return { ok: true as const };
      }
      case 'browser/screencast/stop': {
        parseBrowser(name, params);
        await this.ensureDriver().stopScreencast();
        this.screencastRunning = false;
        return { ok: true as const };
      }
      case 'browser/frame/latest': {
        parseBrowser(name, params);
        return { data: this.lastFrame };
      }
      case 'browser/recording/start': {
        const p = parseBrowser(name, params);
        await this.startRecordingMedia(p.video ?? false, p.trace ?? false);
        return { ok: true as const };
      }
      case 'browser/recording/stop': {
        parseBrowser(name, params);
        // M8-recording: if takeover paused the recording, the pre-takeover
        // segment was already finalized then — report its artifacts instead
        // of the driver's empty "nothing recording" result.
        const r =
          this.recordingWasRunning && this.recordingPausedResult
            ? this.recordingPausedResult
            : await this.ensureDriver().stopRecording();
        this.recordingDir = undefined;
        this.recordingOpts = undefined;
        // An explicit stop cancels the takeover auto-resume.
        this.recordingWasRunning = false;
        this.recordingPausedResult = undefined;
        return {
          ok: true as const,
          ...(r.videoPath ? { videoPath: r.videoPath } : {}),
          ...(r.tracePath ? { tracePath: r.tracePath } : {}),
        };
      }
      case 'browser/takeover': {
        parseBrowser(name, params);
        this.control = 'user';
        // P1-6: pause screencast while the user drives — the agent must not
        // keep capturing frames of the user's own browsing (Privacy M8).
        // Auto-resume on release if it was running.
        this.screencastWasRunning = this.screencastRunning;
        if (this.screencastRunning) {
          this.screencastRunning = false;
          try {
            await this.ensureDriver().stopScreencast();
          } catch {
            // driver may not be open; state flags are what matter
          }
        }
        // M8-recording: pause recording the same way. stopRecording
        // FINALIZES the in-progress segment — video.webm / trace.zip are
        // written into the media dir, so nothing already captured is
        // discarded. Auto-resume on release (into a fresh segment subdir)
        // if a recording was running.
        this.recordingWasRunning = this.recordingDir !== undefined;
        if (this.recordingWasRunning) {
          try {
            this.recordingPausedResult = await this.ensureDriver().stopRecording();
          } catch {
            // driver may not be open; state flags are what matter
            this.recordingPausedResult = undefined;
          }
          this.recordingDir = undefined;
        }
        this.lastFrame = null; // don't serve stale pre-takeover frames
        return { ok: true as const, control: 'user' as const };
      }
      case 'browser/release': {
        parseBrowser(name, params);
        this.control = 'agent';
        // P1-6: resume screencast if it was running before takeover.
        if (this.screencastWasRunning) {
          this.screencastWasRunning = false;
          try {
            await this.startScreencast();
            this.screencastRunning = true;
          } catch {
            // resume is best-effort
          }
        }
        // M8-recording: resume recording if it was running before takeover.
        // The resumed segment goes into its own subdir
        // (<media>/takeover-<n>/) so it can never overwrite the
        // pre-takeover video.webm / trace.zip. Only the latest segment's
        // paths are returned by browser/recording/stop; earlier segments
        // stay on disk under the session media dir.
        if (this.recordingWasRunning) {
          this.recordingWasRunning = false;
          this.recordingPausedResult = undefined;
          const opts = this.recordingOpts;
          if (opts) {
            try {
              this.recordingSegments += 1;
              const dir = join(this.sessionMediaDir(), `takeover-${this.recordingSegments}`);
              await this.startRecordingMedia(opts.video, opts.trace, dir);
            } catch {
              // resume is best-effort
            }
          }
        }
        return { ok: true as const, control: 'agent' as const };
      }
      case 'browser/control': {
        parseBrowser(name, params);
        return { control: this.control };
      }
      default:
        throw new BrowserRpcError(ErrorCode.MethodNotFound, `unknown method: ${method}`);
    }
  }

  private requirePage(): Driver {
    const d = this.ensureDriver();
    if (!this.currentUrl) throw new DriverError('no page open — call browser/open first');
    return d;
  }

  /**
   * Start the driver screencast. Every frame updates the browser/frame/latest
   * cache; pushes to the client go out as browser/screencastFrame
   * notifications throttled to ~2fps.
   */
  private async startScreencast(): Promise<void> {
    const driver = this.ensureDriver();
    const transport = this.transport;
    await driver.startScreencast((jpeg) => {
      const data = jpeg.toString('base64');
      this.lastFrame = data;
      const now = Date.now();
      if (transport && now - this.lastFramePush >= SCREENCAST_PUSH_MS) {
        this.lastFramePush = now;
        transport.notify('browser/screencastFrame', { data, ts: now });
      }
    });
  }

  /** Session media dir: <mediaBaseDir>/<sessionId>/media. */
  private sessionMediaDir(): string {
    return join(this.mediaBaseDir, this.sessionId, 'media');
  }

  /**
   * Start recording into `dir` (default: the session media dir).
   * M8-recording: resumed segments pass their own takeover-<n> subdir so
   * they never overwrite an earlier segment's video.webm / trace.zip.
   */
  private async startRecordingMedia(video: boolean, trace: boolean, dir?: string): Promise<string> {
    const target = dir ?? this.sessionMediaDir();
    // Owner-only (0700): recordings (video.webm, trace.zip) capture page
    // content including form input values; the Chromium profile holds cookies.
    await mkdir(target, { recursive: true, mode: 0o700 });
    await this.ensureDriver().startRecording({ video, trace, dir: target });
    this.recordingDir = target;
    this.recordingOpts = { video, trace };
    return target;
  }

  /**
   * F11: evidence-artifact dir for visual diffs / viewport captures.
   * Owner-only (0700) like recordings — screenshots may capture page content.
   */
  private async ensureMediaDir(): Promise<string> {
    const dir = join(this.mediaBaseDir, this.sessionId, 'media');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /**
   * F11: pixel-compare two screenshots. Pure image computation — no page
   * needed. The highlighted diff PNG is saved under the session media dir as
   * an evidence artifact (feeds F9's Evidence Pack `visualProof`).
   */
  private async visualDiff(
    beforePngB64: string,
    afterPngB64: string,
    threshold: number | undefined,
  ): Promise<{
    width: number;
    height: number;
    diffPixels: number;
    totalPixels: number;
    diffRatio: number;
    diffPng: string;
    diffPath: string;
  }> {
    let before: Buffer;
    let after: Buffer;
    try {
      before = Buffer.from(beforePngB64, 'base64');
    } catch {
      throw new BrowserRpcError(ErrorCode.InvalidParams, 'visual_diff: beforePng is not valid base64');
    }
    try {
      after = Buffer.from(afterPngB64, 'base64');
    } catch {
      throw new BrowserRpcError(ErrorCode.InvalidParams, 'visual_diff: afterPng is not valid base64');
    }
    const diff = visualDiff(before, after, threshold ?? 0.1);
    const dir = await this.ensureMediaDir();
    const diffPath = join(dir, `visual-diff-${Date.now()}.png`);
    await writeFile(diffPath, diff.diffPng, { mode: 0o600 });
    return {
      width: diff.width,
      height: diff.height,
      diffPixels: diff.diffPixels,
      totalPixels: diff.totalPixels,
      diffRatio: diff.diffRatio,
      diffPng: diff.diffPng.toString('base64'),
      diffPath,
    };
  }

  /**
   * F11: capture a URL across a viewport matrix (default mobile/tablet/
   * desktop). Navigation is policy-gated exactly like browser/open
   * (needsApproval flow included); captures are saved as evidence artifacts.
   */
  private async viewportMatrix(
    url: string,
    viewports: ViewportSpec[] | undefined,
    fullPage: boolean | undefined,
    approve: boolean | undefined,
  ): Promise<{
    url: string;
    needsApproval?: boolean;
    origin?: string;
    shots: Array<{ name: string; width: number; height: number; bytes: number; path: string; png: string }>;
  }> {
    const decision = this.policy.checkNavigation(url, this.approvedOrigins);
    if (decision.kind === 'needsApproval') {
      if (!approve) {
        return { url, needsApproval: true, origin: decision.origin, shots: [] };
      }
      this.approvedOrigins.add(decision.origin);
    }
    const specs = viewports ?? DEFAULT_VIEWPORTS;
    const dir = await this.ensureMediaDir();
    const driver = this.ensureDriver();
    const shots: Array<{ name: string; width: number; height: number; bytes: number; path: string; png: string }> = [];
    for (const vp of specs) {
      await driver.setViewport(vp.width, vp.height);
      const r: OpenResult = await driver.open(url);
      this.currentUrl = r.url;
      const png = await driver.screenshot({ fullPage: fullPage ?? false });
      const safeName = vp.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
      const path = join(dir, `viewport-${safeName}-${vp.width}x${vp.height}-${Date.now()}.png`);
      await writeFile(path, png, { mode: 0o600 });
      shots.push({ name: vp.name, width: vp.width, height: vp.height, bytes: png.byteLength, path, png: png.toString('base64') });
    }
    return { url, shots };
  }

  /**
   * Policy-checked navigation. Returns needsApproval WITHOUT navigating on
   * first sight of a new origin (§18.2); the client retries with approve=true.
   */
  private async openPage(
    url: string,
    approve?: boolean,
  ): Promise<{ ok: boolean; url?: string; title?: string; needsApproval?: boolean; origin?: string }> {
    const decision = this.policy.checkNavigation(url, this.approvedOrigins);
    if (decision.kind === 'needsApproval') {
      if (!approve) {
        return { ok: false, needsApproval: true, origin: decision.origin };
      }
      this.approvedOrigins.add(decision.origin);
    }
    const r: OpenResult = await this.ensureDriver().open(url);
    this.currentUrl = r.url;
    return { ok: true, url: r.url, title: r.title };
  }

  /**
   * §18.3 macro: wait for the dev server to answer → open → snapshot → run
   * checks → screenshot → report. Blocked navigations (BrowserPolicyError)
   * fail fast; unreachable servers are retried until readyTimeoutMs.
   */
  private async verifyUi(
    url: string,
    checks: VerifyCheck[],
    readyTimeoutMs: number | undefined,
    approve: boolean | undefined,
  ): Promise<{
    ok: boolean;
    url?: string;
    needsApproval?: boolean;
    origin?: string;
    checks: VerifyCheckResult[];
    consoleErrors: number;
    screenshotPng?: string;
  }> {
    const timeoutMs = readyTimeoutMs ?? this.readyTimeoutMs;
    const deadline = Date.now() + timeoutMs;
    let opened: OpenResult | undefined;
    let lastErr = 'unknown error';
    // Server-ready wait: poll until the page loads or the deadline passes.
    for (;;) {
      try {
        const r = await this.openPage(url, approve);
        if (r.needsApproval) {
          return { ok: false, needsApproval: true, origin: r.origin, checks: [], consoleErrors: 0 };
        }
        opened = { url: r.url!, title: r.title! };
        break;
      } catch (e) {
        if (e instanceof BrowserPolicyError) throw e; // blocked is not transient
        lastErr = (e as Error)?.message ?? String(e);
        if (Date.now() >= deadline) break;
        await sleep(Math.min(READY_POLL_MS, Math.max(0, deadline - Date.now())));
      }
    }
    if (!opened) {
      throw new BrowserRpcError(
        ErrorCode.InternalError,
        `verify_ui: server not ready at ${url} within ${timeoutMs}ms (last: ${lastErr})`,
      );
    }
    const driver = this.ensureDriver();
    const snap = await driver.snapshot();
    this.currentUrl = snap.url;
    const consoleEntries: ConsoleEntry[] = await driver.consoleEntries(500);
    const results = checks.map((c) => this.runCheck(c, snap.nodes, snap.title, consoleEntries));
    const shot = await driver.screenshot();
    const consoleErrors = consoleEntries.filter((e) => e.type === 'error').length;
    return {
      ok: results.every((r) => r.passed),
      url: opened.url,
      checks: results,
      consoleErrors,
      screenshotPng: shot.toString('base64'),
    };
  }

  private runCheck(
    check: VerifyCheck,
    nodes: AxNode[],
    title: string,
    consoleEntries: ConsoleEntry[],
  ): VerifyCheckResult {
    switch (check.kind) {
      case 'text_present': {
        const hay = snapshotText(nodes).join('\n') + '\n' + title;
        const passed = hay.includes(check.text);
        return { kind: check.kind, passed, detail: passed ? undefined : `text not found: ${check.text}` };
      }
      case 'no_console_errors': {
        const errors = consoleEntries.filter((e) => e.type === 'error');
        return {
          kind: check.kind,
          passed: errors.length === 0,
          detail: errors.length ? `${errors.length} console error(s), first: ${errors[0].text.slice(0, 200)}` : undefined,
        };
      }
      case 'element_visible': {
        if (!check.ref && !check.text) {
          return { kind: check.kind, passed: false, detail: 'element_visible needs ref or text' };
        }
        const node = check.ref ? findRef(nodes, check.ref) : findText(nodes, check.text!);
        if (!node) return { kind: check.kind, passed: false, detail: 'element not found' };
        return { kind: check.kind, passed: node.visible, detail: node.visible ? undefined : 'element is hidden' };
      }
      case 'title_contains': {
        const passed = title.includes(check.text);
        return { kind: check.kind, passed, detail: passed ? undefined : `title "${title}" lacks "${check.text}"` };
      }
    }
  }
}
