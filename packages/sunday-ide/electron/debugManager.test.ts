import { describe, expect, it } from 'vitest';
import { DebugSession, findOnPath, normalizeDebugPath, serverErrorMessage, toOpenedPath, toRealPath } from './debugManager.js';

describe('normalizeDebugPath', () => {
  it('upper-cases a Windows drive letter so paths match the editor', () => {
    expect(normalizeDebugPath('e:\\proj\\app.js')).toBe('E:\\proj\\app.js');
    expect(normalizeDebugPath('c:/proj/app.js')).toBe('C:/proj/app.js');
  });
  it('leaves other paths alone and maps empty to null', () => {
    expect(normalizeDebugPath('/home/u/app.js')).toBe('/home/u/app.js');
    expect(normalizeDebugPath('D:\\x.js')).toBe('D:\\x.js');
    expect(normalizeDebugPath(undefined)).toBeNull();
    expect(normalizeDebugPath('')).toBeNull();
  });
});

describe('findOnPath', () => {
  it('finds node.exe through PATHEXT on Windows', () => {
    const files = new Set(['C:\\tools\\node.exe']);
    const env = { PATH: 'C:\\empty;"C:\\tools"', PATHEXT: '.COM;.EXE' };
    expect(findOnPath('node', env, 'win32', (p) => files.has(p))).toBe('C:\\tools\\node.exe');
  });
  it('reads Path when PATH is not set (Windows spelling)', () => {
    const files = new Set(['C:\\n\\node.exe']);
    expect(findOnPath('node', { Path: 'C:\\n' }, 'win32', (p) => files.has(p))).toBe('C:\\n\\node.exe');
  });
  it('finds a bare name on POSIX', () => {
    const files = new Set(['/usr/local/bin/node']);
    expect(findOnPath('node', { PATH: '/usr/bin:/usr/local/bin' }, 'linux', (p) => files.has(p))).toBe('/usr/local/bin/node');
  });
  it('returns null when it is not installed', () => {
    expect(findOnPath('node', { PATH: '/usr/bin' }, 'linux', () => false)).toBeNull();
    expect(findOnPath('node', {}, 'win32', () => true)).toBeNull();
  });
});

describe('serverErrorMessage', () => {
  it('pulls the message out of js-debug\'s crash output', () => {
    const stderr = 'q [Error]: Can\'t find Node.js binary "node": path does not exist. Make sure Node.js is installed\r\n    at foo (x.js:1:1)\n';
    expect(serverErrorMessage(stderr)).toBe('Can\'t find Node.js binary "node": path does not exist. Make sure Node.js is installed');
  });
  it('returns null when nothing looks like an error', () => {
    expect(serverErrorMessage('Debug server listening at 127.0.0.1:5000\n')).toBeNull();
  });
});

describe('toOpenedPath', () => {
  it('maps macOS /private/var back to /var', () => {
    expect(toOpenedPath('/private/var/t/p/a.js', '/private/var/t/p', '/var/t/p')).toBe('/var/t/p/a.js');
  });
  it('maps a Windows junction target back, ignoring case and slashes', () => {
    expect(toOpenedPath('C:\\Real\\Proj\\src\\a.js', 'c:\\real\\proj', 'D:\\link')).toBe('D:\\link\\src\\a.js');
  });
  it('leaves paths outside the folder, and unchanged roots, alone', () => {
    expect(toOpenedPath('/private/var/other.js', '/private/var/t/p', '/var/t/p')).toBe('/private/var/other.js');
    expect(toOpenedPath('/private/var/t/pp/a.js', '/private/var/t/p', '/var/t/p')).toBe('/private/var/t/pp/a.js');
    expect(toOpenedPath('/a/b.js', '/a', '/a')).toBe('/a/b.js');
    expect(toOpenedPath(null, '/a', '/b')).toBeNull();
  });
});

describe('toRealPath', () => {
  it('rewrites a path under the opened folder to the real folder', () => {
    expect(toRealPath('C:\\Users\\RUNNER~1\\t\\p\\a.js', 'C:\\Users\\RUNNER~1\\t\\p', 'C:\\Users\\runneradmin\\t\\p')).toBe(
      'C:\\Users\\runneradmin\\t\\p\\a.js',
    );
    expect(toRealPath('/var/t/p/a.js', '/var/t/p', '/private/var/t/p')).toBe('/private/var/t/p/a.js');
  });
  it('leaves other paths and unlinked folders alone', () => {
    expect(toRealPath('/elsewhere/a.js', '/var/t/p', '/private/var/t/p')).toBe('/elsewhere/a.js');
    expect(toRealPath('/w/a.js', '/w', '/w')).toBe('/w/a.js');
  });
});

describe('DebugSession.control', () => {
  // A stand-in for the js-debug child connection: request() runs `during`
  // (what happens while the request is in flight), then rejects.
  const withChild = (during: (s: DebugSession) => void) => {
    const session = new DebugSession({ serverEntry: 'x', serverRuntime: 'x', program: 'p.js', cwd: process.cwd() });
    const internals = session as unknown as { child: unknown; finished: boolean };
    internals.child = {
      request: async () => {
        during(session);
        throw new Error('continue: connection closed');
      },
    };
    return { session, internals };
  };

  it('resolves when the program ends before js-debug answers', async () => {
    const { session } = withChild((s) => {
      (s as unknown as { finished: boolean }).finished = true;
    });
    await expect(session.control('continue')).resolves.toBeUndefined();
  });

  it('still rejects when the session is running', async () => {
    const { session } = withChild(() => undefined);
    await expect(session.control('next')).rejects.toThrow(/connection closed/);
  });
});
