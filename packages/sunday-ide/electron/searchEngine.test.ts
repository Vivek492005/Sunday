import { describe, expect, it } from 'vitest';
import { parseRipgrepJson, ripgrepArgs, ripgrepBinarySpec, unpackedPath } from './searchEngine.js';

describe('unpackedPath', () => {
  it('points a binary inside app.asar at app.asar.unpacked', () => {
    expect(unpackedPath('C:\\Sunday\\resources\\app.asar\\node_modules\\x\\rg.exe')).toBe(
      'C:\\Sunday\\resources\\app.asar.unpacked\\node_modules\\x\\rg.exe',
    );
    expect(unpackedPath('/opt/Sunday/resources/app.asar/node_modules/x/rg')).toBe('/opt/Sunday/resources/app.asar.unpacked/node_modules/x/rg');
  });
  it('leaves dev paths alone', () => {
    expect(unpackedPath('/repo/node_modules/x/rg')).toBe('/repo/node_modules/x/rg');
  });
});

describe('ripgrepBinarySpec', () => {
  it('names the platform package and binary', () => {
    expect(ripgrepBinarySpec('win32', 'x64')).toBe('@vscode/ripgrep-win32-x64/bin/rg.exe');
    expect(ripgrepBinarySpec('darwin', 'arm64')).toBe('@vscode/ripgrep-darwin-arm64/bin/rg');
  });
});

describe('ripgrepArgs', () => {
  it('searches literally, ignoring case, and never reads the query as a flag', () => {
    const args = ripgrepArgs('--pre=calc', '/w');
    expect(args).toContain('--fixed-strings');
    expect(args).toContain('--ignore-case');
    const e = args.indexOf('-e');
    expect(args[e + 1]).toBe('--pre=calc');
    expect(args.slice(-2)).toEqual(['--', '/w']);
  });
  it('excludes dependency and build folders', () => {
    const args = ripgrepArgs('x', '/w');
    for (const d of ['!node_modules', '!.git', '!dist']) expect(args).toContain(d);
  });
});

describe('parseRipgrepJson', () => {
  const match = (text: string, start: number, line = 1, p = '/w/a.ts') =>
    JSON.stringify({ type: 'match', data: { path: { text: p }, line_number: line, lines: { text: `${text}\n` }, submatches: [{ start }] } });

  it('turns rg byte offsets into character columns', () => {
    // "héllo world": "é" is 2 bytes, so "world" starts at byte 7, character 6.
    const [r] = parseRipgrepJson(match('héllo world', 7), 10);
    expect(r.column).toBe(7);
    expect(r.text).toBe('héllo world');
  });
  it('skips non-match messages and bad lines, and stops at max', () => {
    const out = [JSON.stringify({ type: 'begin', data: {} }), 'not json', match('a', 0, 1), match('a', 0, 2), match('a', 0, 3)].join('\n');
    expect(parseRipgrepJson(out, 2).map((r) => r.line)).toEqual([1, 2]);
  });
});
