import { describe, expect, it } from 'vitest';
import { chooseLaunch, parseLaunchJson, stripJsonc, substitute, debugKindOf } from './launchConfig';

const LAUNCH = `{
  // VS Code writes comments and trailing commas here
  "version": "0.2.0",
  "configurations": [
    {
      "type": "node",
      "request": "launch",
      "name": "Server",
      "program": "\${workspaceFolder}/server.js",
      "args": ["--port", "8080",],
    },
    /* a browser config is skipped */
    { "type": "chrome", "request": "launch", "name": "Web", "url": "http://localhost" },
    { "type": "node", "request": "attach", "name": "Attach", "port": 9229 },
    { "type": "pwa-node", "request": "launch", "name": "Current file", "program": "\${file}", "cwd": "\${fileDirname}" },
    { "type": "debugpy", "request": "launch", "name": "Script", "program": "\${workspaceFolder}/tool.py", "args": ["-v"] },
    { "type": "python", "request": "attach", "name": "Attach Python", "connect": { "port": 5678 } },
  ],
}`;

const ctx = { workspaceFolder: '/w', file: '/w/src/tool.js' };

describe('launch.json', () => {
  it('strips comments and trailing commas but not inside strings', () => {
    expect(JSON.parse(stripJsonc('{"a": "http://x//y", /* c */ "b": [1,2,],}'))).toEqual({ a: 'http://x//y', b: [1, 2] });
    expect(JSON.parse(stripJsonc('{"a": "say \\"hi\\" // not a comment"}'))).toEqual({ a: 'say "hi" // not a comment' });
    expect(JSON.parse(stripJsonc('{"a": "x, ]", "b": "y,}",}'))).toEqual({ a: 'x, ]', b: 'y,}' });
  });

  it('keeps only Node.js and Python launch configurations', () => {
    const c = parseLaunchJson(LAUNCH);
    expect(c.map((x) => x.name)).toEqual(['Server', 'Current file', 'Script']);
    expect(c[0].args).toEqual(['--port', '8080']);
  });

  it('returns nothing for broken JSON', () => {
    expect(parseLaunchJson('{ "configurations": [ ')).toEqual([]);
    expect(parseLaunchJson('[]')).toEqual([]);
  });

  it('substitutes workspace and file variables', () => {
    expect(substitute('${workspaceFolder}/a.js', ctx)).toBe('/w/a.js');
    expect(substitute('${file}', ctx)).toBe('/w/src/tool.js');
    expect(substitute('${fileDirname}|${fileBasename}', ctx)).toBe('/w/src|tool.js');
    expect(substitute('C:\\w\\${fileBasename}', { workspaceFolder: 'C:\\w', file: 'C:\\w\\x\\y.js' })).toBe('C:\\w\\y.js');
  });
});

describe('what F5 starts', () => {
  const configs = parseLaunchJson(LAUNCH);

  it('the program typed in the panel wins', () => {
    const r = chooseLaunch({ panelProgram: ' app.js ', panelArgs: 'a  b', launchConfigs: configs, ctx });
    expect(r).toEqual({ ok: true, kind: 'node', program: 'app.js', args: ['a', 'b'], cwd: '/w', source: 'panel' });
    const py = chooseLaunch({ panelProgram: 'tool.py', panelArgs: '', launchConfigs: configs, ctx });
    expect(py).toMatchObject({ ok: true, kind: 'python', program: 'tool.py' });
  });

  it('a Python configuration is debugged with debugpy (launch only)', () => {
    expect(configs.map((c) => `${c.name}:${c.kind}`)).toEqual(['Server:node', 'Current file:node', 'Script:python']);
    const r = chooseLaunch({ panelProgram: '', panelArgs: '', launchConfigs: configs, selected: 'Script', ctx });
    expect(r).toMatchObject({ ok: true, kind: 'python', program: '/w/tool.py', args: ['-v'], source: 'launch.json' });
  });

  it('then the selected launch.json configuration, else the first', () => {
    const first = chooseLaunch({ panelProgram: '', panelArgs: '', launchConfigs: configs, ctx });
    expect(first).toMatchObject({ ok: true, program: '/w/server.js', args: ['--port', '8080'], source: 'launch.json', name: 'Server' });
    const picked = chooseLaunch({ panelProgram: '', panelArgs: '', launchConfigs: configs, selected: 'Current file', ctx });
    expect(picked).toMatchObject({ ok: true, program: '/w/src/tool.js', cwd: '/w/src' });
  });

  it('a ${file} configuration needs an open file', () => {
    const r = chooseLaunch({ panelProgram: '', panelArgs: '', launchConfigs: configs, selected: 'Current file', ctx: { workspaceFolder: '/w', file: null } });
    expect(r.ok).toBe(false);
  });

  it('then the active JavaScript or Python file', () => {
    for (const f of ['/w/a.js', '/w/a.mjs', '/w/a.cjs']) {
      expect(chooseLaunch({ panelProgram: '', panelArgs: '', launchConfigs: [], ctx: { workspaceFolder: '/w', file: f } })).toMatchObject({
        ok: true,
        kind: 'node',
        program: f,
        source: 'active file',
      });
    }
    for (const f of ['/w/a.py', '/w/gui.pyw']) {
      expect(chooseLaunch({ panelProgram: '', panelArgs: '', launchConfigs: [], ctx: { workspaceFolder: '/w', file: f } })).toMatchObject({ ok: true, kind: 'python', program: f });
    }
  });

  it('then the active C, C++, Rust or Go file, with the installed native debugger', () => {
    for (const f of ['/w/a.c', '/w/a.cpp', '/w/a.cc', '/w/a.cxx', '/w/A.C++', '/w/main.rs', '/w/main.go']) {
      expect(chooseLaunch({ panelProgram: '', panelArgs: '', launchConfigs: [], ctx: { workspaceFolder: '/w', file: f } })).toMatchObject({ ok: true, kind: 'native', program: f });
    }
    expect(debugKindOf('/w/a.h')).toBeNull(); // a header is not a program
  });

  it("runs VS Code's C/C++, LLDB, gdb and Go configurations with the native debugger", () => {
    const native = parseLaunchJson(
      JSON.stringify({
        configurations: [
          { name: 'C++ (gdb)', type: 'cppdbg', request: 'launch', program: '${workspaceFolder}/build/app', args: ['-v'] },
          { name: 'CodeLLDB', type: 'lldb', request: 'launch', program: '${workspaceFolder}/target/debug/tool' },
          { name: 'lldb-dap', type: 'lldb-dap', request: 'launch', program: '${workspaceFolder}/a.out' },
          { name: 'gdb', type: 'gdb', request: 'launch', program: '${workspaceFolder}/a.out' },
          { name: 'Go', type: 'go', request: 'launch', program: '${workspaceFolder}' },
          { name: 'Windows (MSVC)', type: 'cppvsdbg', request: 'launch', program: '${workspaceFolder}/app.exe' },
        ],
      }),
    );
    expect(native.map((c) => `${c.name}:${c.kind}`)).toEqual(['C++ (gdb):native', 'CodeLLDB:native', 'lldb-dap:native', 'gdb:native', 'Go:native']);
    const r = chooseLaunch({ panelProgram: '', panelArgs: '', launchConfigs: native, selected: 'C++ (gdb)', ctx });
    expect(r).toMatchObject({ ok: true, kind: 'native', program: '/w/build/app', args: ['-v'], source: 'launch.json' });
  });

  it('explains why a TypeScript or other file cannot start', () => {
    const ts = chooseLaunch({ panelProgram: '', panelArgs: '', launchConfigs: [], ctx: { workspaceFolder: '/w', file: '/w/a.ts' } });
    expect(ts.ok).toBe(false);
    if (!ts.ok) expect(ts.error).toMatch(/TypeScript/);
    const none = chooseLaunch({ panelProgram: '', panelArgs: '', launchConfigs: [], ctx: { workspaceFolder: '/w', file: '/w/notes.md' } });
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.error).toMatch(/Nothing to debug/);
  });
});
