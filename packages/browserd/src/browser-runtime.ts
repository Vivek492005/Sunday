/**
 * Where the agent browser's pieces come from, and which browser it starts.
 *
 * Sunday downloads no browser. browserd drives the Google Chrome or
 * Microsoft Edge already on the computer through playwright-core (which,
 * unlike the full `playwright` package, never fetches a browser). Sunday's
 * desktop app ships playwright-core and axe-core next to its bundled
 * browserd and names their folders in SUNDAY_PLAYWRIGHT_CORE and
 * SUNDAY_AXE_CORE; anywhere else they resolve as ordinary dependencies.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Installed browsers to try, in order. No bundled-browser fallback: there is none to fall back to. */
export const BROWSER_CHANNELS = ['chrome', 'msedge'] as const;
export type BrowserChannel = (typeof BROWSER_CHANNELS)[number];

const CHANNEL_NAMES: Record<BrowserChannel, string> = {
  chrome: 'Google Chrome',
  msedge: 'Microsoft Edge',
};

/**
 * What to import for Playwright: the shipped copy's entry file when
 * SUNDAY_PLAYWRIGHT_CORE names a folder, else the `playwright-core` package.
 */
export function playwrightSpecifier(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.SUNDAY_PLAYWRIGHT_CORE?.trim();
  return dir ? pathToFileURL(path.join(dir, 'index.mjs')).href : 'playwright-core';
}

/**
 * The axe-core script for accessibility scans: axe.min.js in the folder
 * SUNDAY_AXE_CORE names, else the one the package resolver finds.
 */
export function axeScriptPath(env: NodeJS.ProcessEnv, resolve: (id: string) => string): string {
  const dir = env.SUNDAY_AXE_CORE?.trim();
  return dir ? path.join(dir, 'axe.min.js') : resolve('axe-core/axe.min.js');
}

/** The first line of an error, without Playwright's call log. */
function firstLine(err: unknown): string {
  const text = String((err as Error)?.message ?? err ?? 'unknown error');
  return text.split('\n')[0]!.trim().slice(0, 200);
}

/** Why no browser started, naming what was tried and what to do. */
export function noBrowserMessage(failures: Array<{ channel: BrowserChannel; error: unknown }>): string {
  const tried = failures.map((f) => `${CHANNEL_NAMES[f.channel]}: ${firstLine(f.error)}`).join('; ');
  return (
    'The agent browser uses Google Chrome or Microsoft Edge on this computer, and neither could be started ' +
    '(Sunday downloads no browser). Install one of them, then try again.' +
    (tried ? ` Tried ${tried}` : '')
  );
}

/**
 * Start the first installed browser that launches. `launch` gets the
 * channel; the result is its value, or a DriverError-ready message.
 */
export async function launchInstalledBrowser<T>(
  launch: (channel: BrowserChannel) => Promise<T>,
  channels: readonly BrowserChannel[] = BROWSER_CHANNELS,
): Promise<{ ok: true; value: T; channel: BrowserChannel } | { ok: false; message: string }> {
  const failures: Array<{ channel: BrowserChannel; error: unknown }> = [];
  for (const channel of channels) {
    try {
      return { ok: true, value: await launch(channel), channel };
    } catch (error) {
      failures.push({ channel, error });
    }
  }
  return { ok: false, message: noBrowserMessage(failures) };
}
