import { describe, expect, it } from 'vitest';
import { chooseLaunch, parseLaunchJson, stripJsonc, substitute } from './launchConfig';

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
  ],
}`;

const ctx = { workspaceFolder: '/w', file: '/w/src/tool.js' };

describe('launch.json', () => {
  it('strips comments and trailing commas but not inside strings', () => {
    expect(JSON.parse(stripJsonc('{"a": "http://x//y", /* c */ "b": [1,2,],}'))).toEqual({ a: 'http://x//y', b: [1, 2] });
    expect(JSON.parse(stripJsonc('{"a": "say \\"hi\\" // not a comment"}'))).toEqual({ a: 'say "hi" // not a comment' });
    expect(JSON.parse(stripJsonc('{"a": "x, ]", "b": "y,}",}'))).toEqual({ a: 'x, ]', b: 'y,}' });
  });

  it('keeps only Node.js launch configurations', () => {
    const c = parseLaunchJson(LAUNCH);
    expect(c.map((x) => x.name)).toEqual(['Server', 'Current file']);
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
    expect(r).toEqual({ ok: true, program: 'app.js', args: ['a', 'b'], cwd: '/w', source: 'panel' });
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

  it('then the active JavaScript file', () => {
    for (const f of ['/w/a.js', '/w/a.mjs', '/w/a.cjs']) {
      expect(chooseLaunch({ panelProgram: '', panelArgs: '', launchConfigs: [], ctx: { workspaceFolder: '/w', file: f } })).toMatchObject({
        ok: true,
        program: f,
        source: 'active file',
      });
    }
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
