import { describe, expect, it } from 'vitest';
import {
  BUILTIN_MATCHERS,
  DEFAULT_SCRIPT_MATCHERS,
  ProblemCollector,
  resolveMatchers,
  resolveProblemPath,
  stripAnsi,
} from './problemMatchers';

// Output captured from real runs: tsc 5.9 -p . and eslint 10 (stylish).
const TSC_OUT =
  "src/a.ts(1,7): error TS2322: Type 'string' is not assignable to type 'number'.\r\n" +
  "src/a.ts(2,19): error TS7006: Parameter 'a' implicitly has an 'any' type.\r\n";
const ESLINT_OUT = [
  '',
  'E:\\proj\\src\\b.js',
  "  1:5  error    'unused' is assigned a value but never used  no-unused-vars",
  "  2:5  error    'x' is not defined                           no-undef",
  "  2:7  warning  Expected '===' and instead saw '=='          eqeqeq",
  '',
  '✖ 3 problems (2 errors, 1 warning)',
  '',
].join('\n');

describe('$tsc', () => {
  it('reads tsc output, relative to the task folder', () => {
    const c = new ProblemCollector(resolveMatchers('$tsc'), 'E:\\proj');
    c.push(TSC_OUT);
    expect(c.problems).toEqual([
      { file: 'E:\\proj\\src\\a.ts', line: 1, column: 7, severity: 'error', code: '2322', message: "Type 'string' is not assignable to type 'number'.", source: 'typescript' },
      { file: 'E:\\proj\\src\\a.ts', line: 2, column: 19, severity: 'error', code: '7006', message: "Parameter 'a' implicitly has an 'any' type.", source: 'typescript' },
    ]);
  });

  it('also reads the "file:line:col - error" form', () => {
    const c = new ProblemCollector(resolveMatchers(['$tsc']), '/home/u/p');
    c.push('src/x.ts:4:2 - error TS1005: \';\' expected.\n');
    expect(c.problems[0]).toMatchObject({ file: '/home/u/p/src/x.ts', line: 4, column: 2, code: '1005' });
  });
});

describe('$eslint-stylish', () => {
  it('pairs each message line with the file line above it', () => {
    const c = new ProblemCollector(resolveMatchers('$eslint-stylish'), 'E:\\proj');
    c.push(ESLINT_OUT);
    expect(c.problems.map((p) => [p.file, p.line, p.column, p.severity, p.code])).toEqual([
      ['E:\\proj\\src\\b.js', 1, 5, 'error', 'no-unused-vars'],
      ['E:\\proj\\src\\b.js', 2, 5, 'error', 'no-undef'],
      ['E:\\proj\\src\\b.js', 2, 7, 'warning', 'eqeqeq'],
    ]);
    expect(c.problems[0].message).toBe("'unused' is assigned a value but never used");
  });

  it('starts over for the next file', () => {
    const c = new ProblemCollector(resolveMatchers('$eslint-stylish'), '/p');
    c.push('/p/a.js\n  1:1  error  A  r1\n\n/p/b.js\n  3:4  warning  B  r2\n');
    expect(c.problems.map((p) => `${p.file}:${p.line}`)).toEqual(['/p/a.js:1', '/p/b.js:3']);
  });
});

describe('ProblemCollector', () => {
  it('handles lines split across chunks and a last line with no newline', () => {
    const c = new ProblemCollector(resolveMatchers('$tsc'), '/p');
    c.push('src/a.ts(1,');
    c.push("7): error TS2322: Bad.\nsrc/b.ts(2,1): error TS1: Last");
    expect(c.problems).toHaveLength(1);
    c.end();
    expect(c.problems.map((p) => p.file)).toEqual(['/p/src/a.ts', '/p/src/b.ts']);
  });

  it('ignores colour codes', () => {
    const c = new ProblemCollector(resolveMatchers('$tsc'), '/p');
    c.push('\u001b[96msrc/a.ts\u001b[0m(1,7): \u001b[91merror\u001b[0m TS2322: Bad.\n');
    expect(c.problems[0]).toMatchObject({ file: '/p/src/a.ts', severity: 'error' });
  });

  it('runs several matchers over the same output', () => {
    const c = new ProblemCollector(resolveMatchers(DEFAULT_SCRIPT_MATCHERS), 'E:\\proj');
    c.push(TSC_OUT + ESLINT_OUT);
    expect(c.problems.map((p) => p.source)).toEqual(['typescript', 'typescript', 'eslint', 'eslint', 'eslint']);
  });

  it('supports a custom matcher from tasks.json, with severity default and location group', () => {
    const custom = {
      owner: 'mylint',
      fileLocation: ['relative', '/base'],
      severity: 'warning',
      pattern: { regexp: '^(.+)@(\\d+:\\d+) (.*)$', file: 1, location: 2, message: 3 },
    };
    const c = new ProblemCollector(resolveMatchers([custom]), '/ignored');
    c.push('lib/x.py@12:3 too long\n');
    expect(c.problems[0]).toMatchObject({ file: '/base/lib/x.py', line: 12, column: 3, severity: 'warning', source: 'mylint' });
  });

  it('a custom matcher can extend a built-in through "base"', () => {
    const [m] = resolveMatchers([{ base: '$tsc', owner: 'mine', fileLocation: 'absolute' }]);
    expect(m.owner).toBe('mine');
    expect(m.pattern).toBe(BUILTIN_MATCHERS.$tsc.pattern);
  });
});

describe('helpers', () => {
  it('resolveMatchers drops unknown names and nothing', () => {
    expect(resolveMatchers(['$nope', '$gcc'])).toEqual([BUILTIN_MATCHERS.$gcc]);
    expect(resolveMatchers(undefined)).toEqual([]);
  });
  it('resolveProblemPath keeps absolute paths and folds ..', () => {
    expect(resolveProblemPath('C:\\x\\a.ts', '/p', 'relative')).toBe('C:\\x\\a.ts');
    expect(resolveProblemPath('../lib/a.ts', '/p/app', 'relative')).toBe('/p/lib/a.ts');
    expect(resolveProblemPath('.\\src\\a.ts', 'E:\\proj', 'relative')).toBe('E:\\proj\\src\\a.ts');
  });
  it('stripAnsi removes colour and link sequences', () => {
    expect(stripAnsi('\u001b[1;31mred\u001b[0m \u001b]8;;http://x\u0007link\u001b]8;;\u0007')).toBe('red link');
  });
});
