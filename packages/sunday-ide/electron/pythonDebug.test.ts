import { describe, expect, it } from 'vitest';
import { NEEDS_PYTHON_MESSAGE, findPythonForDebug, needsDebugpyMessage } from './pythonDebug.js';

const on = (paths: Record<string, string>) => (name: string) => paths[name] ?? null;

describe('findPythonForDebug', () => {
  it('uses python when it has debugpy', async () => {
    const r = await findPythonForDebug({ platform: 'win32', find: on({ python: 'C:/Py/python.exe', py: 'C:/Win/py.exe' }), check: async () => true });
    expect(r).toEqual({ ok: true, python: 'C:/Py/python.exe' });
  });

  it('falls back to the py launcher on Windows, python3 first elsewhere', async () => {
    const win = await findPythonForDebug({
      platform: 'win32',
      find: on({ python: 'C:/store/python.exe', py: 'C:/Win/py.exe' }),
      check: async (p) => p === 'C:/Win/py.exe',
    });
    expect(win).toEqual({ ok: true, python: 'C:/Win/py.exe' });
    const tried: string[] = [];
    await findPythonForDebug({ platform: 'linux', find: (n) => (tried.push(n), `/usr/bin/${n}`), check: async () => false });
    expect(tried).toEqual(['python3', 'python']);
  });

  it('gives the pip command for the first Python found when none has debugpy', async () => {
    const r = await findPythonForDebug({ platform: 'linux', find: on({ python3: '/usr/bin/python3', python: '/usr/bin/python' }), check: async () => false });
    expect(r).toEqual({ ok: false, error: needsDebugpyMessage('/usr/bin/python3') });
    expect(needsDebugpyMessage('/usr/bin/python3')).toBe('Debugging Python needs debugpy. Install it with: "/usr/bin/python3" -m pip install debugpy');
  });

  it('says Python is missing when there is none', async () => {
    expect(await findPythonForDebug({ platform: 'darwin', find: () => null })).toEqual({ ok: false, error: NEEDS_PYTHON_MESSAGE });
  });
});
