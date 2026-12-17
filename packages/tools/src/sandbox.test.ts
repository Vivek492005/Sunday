// @sunday/tools — sandbox execution tests. No docker/bwrap required: flag
// construction is pure, availability is probed through an injected fake, and
// execution runs against a fake spawn runner.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, afterEach } from 'vitest';
import {
  agentCommandEnv,
  isSecretEnvName,
  runCommand,
  buildBwrapCommand,
  buildDockerCommand,
  checkSandboxAvailable,
  clearSandboxAvailabilityCache,
  DEFAULT_DOCKER_IMAGE,
  runSandboxed,
  SANDBOX_WORKDIR,
  setSandboxProbeForTests,
  type SandboxConfig,
} from './sandbox.js';
import type { ToolResult } from './types.js';
import { createDefaultRegistry } from './registry.js';

afterEach(() => {
  setSandboxProbeForTests(undefined);
  clearSandboxAvailabilityCache();
});

describe('buildDockerCommand', () => {
  it('constructs a disposable, network-isolated container invocation', () => {
    const built = buildDockerCommand('npm test', '/home/u/proj', 'node:22-alpine', 'test-name');
    expect(built.cmd).toBe('docker');
    expect(built.argv).toEqual([
      'run',
      '--rm',
      '-i',
      '--name',
      'test-name',
      '--pull',
      'never',
      '--network',
      'none',
      '-v',
      '/home/u/proj:/work',
      '-w',
      '/work',
      'node:22-alpine',
      'sh',
      '-c',
      'npm test',
    ]);
    expect(built.containerName).toBe('test-name');
  });

  it('generates a unique container name when none is given', () => {
    const a = buildDockerCommand('true', '/w', 'img');
    const b = buildDockerCommand('true', '/w', 'img');
    expect(a.containerName).not.toBe(b.containerName);
  });
});

describe('buildBwrapCommand', () => {
  it('unshares the network namespace and keeps the host root read-only', () => {
    const built = buildBwrapCommand('make build', '/home/u/proj');
    expect(built.cmd).toBe('bwrap');
    const a = built.argv;
    // --unshare-user first: without a fresh user namespace the caller has
    // no CAP_SYS_ADMIN to create the network namespace (loopback setup
    // fails with "Failed RTM_NEWADDR" on unprivileged hosts).
    expect(a).toContain('--unshare-user');
    expect(a.indexOf('--unshare-user')).toBeLessThan(a.indexOf('--unshare-net'));
    expect(a).toContain('--unshare-net');
    expect(a).toContain('--die-with-parent');
    // Host toolchain/config read-only (the root itself is NOT bound: after
    // --ro-bind / / nothing can create the /work mountpoint). /home and
    // /root are deliberately not bound — no user secrets in the sandbox.
    for (const dir of ['/usr', '/etc', '/bin', '/sbin', '/lib', '/lib64', '/opt', '/run']) {
      expect(a).toContain(dir);
    }
    expect(a).not.toContain('/home');
    expect(a).not.toContain('/root');
    expect(a).toContain('--proc');
    expect(a).toContain('--dev');
    // --dir /work must precede --bind (bwrap won't create the mountpoint):
    expect(a.indexOf('--dir')).toBeLessThan(a.indexOf('--bind'));
    const bindIdx = a.indexOf('--bind');
    expect(a.slice(bindIdx, bindIdx + 3)).toEqual(['--bind', '/home/u/proj', SANDBOX_WORKDIR]);
    // .git read-only over the writable workspace, right after it.
    expect(a.slice(bindIdx + 3, bindIdx + 6)).toEqual(['--ro-bind-try', join('/home/u/proj', '.git'), `${SANDBOX_WORKDIR}/.git`]);
    // --tmpfs /tmp must come AFTER the --bind: workspaces often live under
    // /tmp (eval temp dirs) and over-mounting it first would hide the source.
    expect(a.indexOf('--bind')).toBeLessThan(a.indexOf('--tmpfs'));
    expect(a.slice(-3)).toEqual(['sh', '-c', 'make build']);
    expect(a).toContain('--chdir');
  });
});

describe('checkSandboxAvailable', () => {
  it('docker is available when the probe finds the CLI', () => {
    expect(checkSandboxAvailable('docker', { probe: () => true })).toEqual({ ok: true });
  });

  it('docker missing yields an actionable error', () => {
    const r = checkSandboxAvailable('docker', { probe: () => false });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/docker CLI was not found/);
    expect(r.reason).toMatch(/Docker Desktop/);
    expect(r.reason).toMatch(/sunday\.sandbox\.mode/);
  });

  it('bubblewrap is Linux-only', () => {
    const r = checkSandboxAvailable('bubblewrap', { probe: () => true, platform: 'darwin' });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/only supported on Linux/);
  });

  it('bubblewrap missing on Linux yields install guidance', () => {
    const r = checkSandboxAvailable('bubblewrap', { probe: () => false, platform: 'linux' });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/bwrap.*was not found/);
    expect(r.reason).toMatch(/bubblewrap/);
  });

  it('off is always available', () => {
    expect(checkSandboxAvailable('off', { probe: () => false }).ok).toBe(true);
  });
});

describe('runSandboxed', () => {
  const cfg: SandboxConfig = { mode: 'docker', dockerImage: 'img:test' };

  function fakeRunner(calls: { cmd: string; argv: string[] }[], result?: Partial<ToolResult>) {
    return async (
      cmd: string,
      argv: string[],
      _cwd: string,
      _timeoutMs: number,
      _maxOut: number,
    ): Promise<ToolResult> => {
      calls.push({ cmd, argv });
      return {
        output: 'fake-output',
        isError: false,
        metadata: { exitCode: 0, ...(result?.metadata ?? {}) },
        ...result,
      };
    };
  }

  it('docker mode shells out to docker with network disabled', async () => {
    const calls: { cmd: string; argv: string[] }[] = [];
    const res = await runSandboxed({
      command: 'echo hi',
      sandbox: cfg,
      cwd: '/home/u/proj',
      timeoutMs: 1000,
      maxOut: 1000,
      probe: () => true,
      runner: fakeRunner(calls),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].cmd).toBe('docker');
    expect(calls[0].argv).toContain('--network');
    expect(calls[0].argv[calls[0].argv.indexOf('--network') + 1]).toBe('none');
    expect(calls[0].argv).toContain('img:test');
    expect(calls[0].argv.slice(-3)).toEqual(['sh', '-c', 'echo hi']);
    expect(res.output).toBe('fake-output');
    expect(res.metadata).toMatchObject({ sandbox: 'docker' });
  });

  it('bubblewrap mode shells out to bwrap', async () => {
    const calls: { cmd: string; argv: string[] }[] = [];
    const res = await runSandboxed({
      command: 'echo hi',
      sandbox: { mode: 'bubblewrap', dockerImage: DEFAULT_DOCKER_IMAGE },
      cwd: '/home/u/proj',
      timeoutMs: 1000,
      maxOut: 1000,
      probe: () => true,
      // bubblewrap is Linux-only; pin the platform so this test is
      // meaningful on macOS/Windows CI runners too.
      platform: 'linux',
      runner: fakeRunner(calls),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].cmd).toBe('bwrap');
    expect(calls[0].argv).toContain('--unshare-net');
    expect(res.metadata).toMatchObject({ sandbox: 'bubblewrap' });
  });

  it('fails with a clear error when the sandbox binary is missing', async () => {
    const res = await runSandboxed({
      command: 'echo hi',
      sandbox: cfg,
      cwd: '/home/u/proj',
      timeoutMs: 1000,
      maxOut: 1000,
      probe: () => false,
    });
    expect(res.isError).toBe(true);
    expect(res.output).toMatch(/docker CLI was not found/);
  });

  it('docker mode with an empty image asks for sunday.sandbox.dockerImage', async () => {
    const res = await runSandboxed({
      command: 'echo hi',
      sandbox: { mode: 'docker', dockerImage: '  ' },
      cwd: '/home/u/proj',
      timeoutMs: 1000,
      maxOut: 1000,
      probe: () => true,
    });
    expect(res.isError).toBe(true);
    expect(res.output).toMatch(/sunday\.sandbox\.dockerImage/);
  });

  it('docker exit 125 appends a docker-pull hint', async () => {
    const calls: { cmd: string; argv: string[] }[] = [];
    const res = await runSandboxed({
      command: 'echo hi',
      sandbox: cfg,
      cwd: '/home/u/proj',
      timeoutMs: 1000,
      maxOut: 1000,
      probe: () => true,
      runner: fakeRunner(calls, {
        isError: true,
        output: "Unable to find image 'img:test' locally",
        metadata: { exitCode: 125 },
      }),
    });
    expect(res.isError).toBe(true);
    expect(res.output).toMatch(/docker pull img:test/);
  });
});

describe('run_terminal sandbox wiring', () => {
  it('routes into the sandbox layer instead of the host shell', async () => {
    // Probe says docker is missing: if the decision point failed to route,
    // host `echo hi` would succeed. Instead we get the sandbox error.
    setSandboxProbeForTests(() => false);
    const r = createDefaultRegistry();
    const res = await r.call(
      'run_terminal',
      { command: 'echo hi' },
      { cwd: process.cwd(), sandbox: { mode: 'docker', dockerImage: 'img:test' } },
    );
    expect(res.isError).toBe(true);
    expect(res.output).toMatch(/docker CLI was not found/);
    expect(res.output).toMatch(/sunday\.sandbox\.mode/);
  });

  it('host execution is unchanged when no sandbox is configured', async () => {
    const r = createDefaultRegistry();
    const res = await r.call('run_terminal', { command: 'echo host-path-ok' }, { cwd: process.cwd() });
    expect(res.isError).toBeFalsy();
    expect(res.output).toMatch(/host-path-ok/);
    expect(res.metadata).not.toHaveProperty('sandbox');
  }, 30000); // Windows runners: terminal spawn can be slow
});

describe('docker: .git is read-only', () => {
  it('mounts the workspace .git read-only right after the workspace', () => {
    const a = buildDockerCommand('true', '/home/u/proj', 'img', 'n', true).argv;
    const ws = a.indexOf(`/home/u/proj:${SANDBOX_WORKDIR}`);
    expect(ws).toBeGreaterThan(0);
    expect(a.slice(ws + 1, ws + 3)).toEqual(['-v', `${join('/home/u/proj', '.git')}:${SANDBOX_WORKDIR}/.git:ro`]);
  });
  it('adds no .git mount when there is none (docker would create the folder)', () => {
    expect(buildDockerCommand('true', '/home/u/proj', 'img', 'n', false).argv.join(' ')).not.toContain('.git');
  });
});

// Audit item 6: commands the agent runs must not inherit the daemon's
// secrets (boot token, Sunday API token, provider keys).
describe('environment for agent-run commands', () => {
  it('treats secret-like names and Sunday\'s own as secret, not look-alikes', () => {
    for (const n of [
      'OPENAI_API_KEY', 'openai_api_key', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'NPM_TOKEN', 'GITHUB_PAT',
      'DB_PASSWORD', 'GOOGLE_APPLICATION_CREDENTIALS', 'SUNDAY_DAEMON_BOOT_TOKEN', 'SUNDAY_API_TOKEN', 'SUNDAY_MCP_SECRET_X',
    ]) expect(isSecretEnvName(n), n).toBe(true);
    for (const n of [
      'PATH', 'Path', 'PATHEXT', 'HOME', 'SSH_AUTH_SOCK', 'JAVA_HOME', 'GOPATH', 'KEYBOARD_LAYOUT', 'SUNDAY_HOME',
      'DBUS_SESSION_BUS_ADDRESS', 'NODE_OPTIONS', 'HTTPS_PROXY',
    ]) expect(isSecretEnvName(n), n).toBe(false);
  });

  it('drops secrets, keeps the rest, and lets through only what the user lists', () => {
    const env = agentCommandEnv({
      PATH: '/bin', OPENAI_API_KEY: 'sk', GH_TOKEN: 'gh', NPM_TOKEN: 'npm', SUNDAY_API_TOKEN: 'st',
      SUNDAY_AGENT_ENV_PASSTHROUGH: 'gh_token, SUNDAY_API_TOKEN',
    });
    expect(env).toEqual({ PATH: '/bin', GH_TOKEN: 'gh' });
  });

  it('a real command started for the agent does not see them', async () => {
    const keys = ['OPENAI_API_KEY', 'SUNDAY_DAEMON_BOOT_TOKEN', 'GH_TOKEN', 'SUNDAY_AGENT_ENV_PASSTHROUGH', 'SUNDAY_HOME'] as const;
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    Object.assign(process.env, {
      OPENAI_API_KEY: 'sk-test', SUNDAY_DAEMON_BOOT_TOKEN: 'boot', GH_TOKEN: 'gh-x',
      SUNDAY_AGENT_ENV_PASSTHROUGH: 'GH_TOKEN', SUNDAY_HOME: '/h',
    });
    try {
      const script = 'const e=process.env;console.log(JSON.stringify({k:e.OPENAI_API_KEY??null,b:e.SUNDAY_DAEMON_BOOT_TOKEN??null,g:e.GH_TOKEN??null,h:e.SUNDAY_HOME??null,p:!!e.PATH}))';
      const r = await runCommand(process.execPath, ['-e', script], tmpdir(), 15_000, 100_000);
      expect(r.isError).toBe(false);
      expect(JSON.parse(r.output)).toEqual({ k: null, b: null, g: 'gh-x', h: '/h', p: true });
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});
