import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  dependencyProblem,
  dependsOnLabels,
  detectPackageManager,
  discoverTasks,
  parseJsonc,
  substituteVariables,
  tasksFromPackageJson,
  tasksFromTasksJson,
} from './taskRunner.js';
import { defaultBuildTask } from '../src/services/taskPick.js';

const tmp = mkdtempSync(path.join(tmpdir(), 'sunday-tasks-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('parseJsonc', () => {
  it('reads comments and trailing commas, but keeps them inside strings', () => {
    const text = `{
      // line comment
      "a": "x // not a comment", /* block */
      "b": ["y,]", "z",],
      "c": "say \\"hi\\" /* still text */",
    }`;
    expect(parseJsonc(text)).toEqual({ a: 'x // not a comment', b: ['y,]', 'z'], c: 'say "hi" /* still text */' });
  });
  it('throws on JSON that is broken beyond comments', () => {
    expect(() => parseJsonc('{ "a": }')).toThrow();
  });
});

describe('detectPackageManager', () => {
  it('follows the lockfile', () => {
    expect(detectPackageManager('/p', (f) => f.endsWith('pnpm-lock.yaml'))).toBe('pnpm');
    expect(detectPackageManager('/p', (f) => f.endsWith('yarn.lock'))).toBe('yarn');
    expect(detectPackageManager('/p', () => false)).toBe('npm');
  });
});

describe('tasksFromTasksJson', () => {
  const root = '/work/app';
  it('builds shell tasks with args, cwd, env, variables and the build default', () => {
    const json = {
      version: '2.0.0',
      tasks: [
        {
          label: 'compile',
          type: 'shell',
          command: 'tsc',
          args: ['-p', '${workspaceFolder}/tsconfig.json', 'has space'],
          options: { cwd: 'packages/x', env: { MODE: '${workspaceFolderBasename}' } },
          problemMatcher: '$tsc',
          group: { kind: 'build', isDefault: true },
        },
        { label: 'lint', command: 'eslint .', problemMatcher: ['$eslint-stylish'], group: 'test' },
        { label: 'no command' },
        { type: 'npm', script: 'test' },
      ],
    };
    const [compile, lint, npmTest, ...rest] = tasksFromTasksJson(json, root, 'pnpm', 'linux');
    expect(rest).toEqual([]);
    expect(compile).toMatchObject({
      id: 'tasks.json:compile',
      command: `tsc -p ${root}/tsconfig.json 'has space'`,
      cwd: path.resolve(root, 'packages/x'),
      env: { MODE: 'app' },
      problemMatcher: '$tsc',
      isDefaultBuild: true,
      group: 'build',
    });
    expect(lint).toMatchObject({ command: 'eslint .', isDefaultBuild: false, group: 'test' });
    expect(npmTest).toMatchObject({ label: 'npm: test', command: 'pnpm run test', problemMatcher: ['$tsc', '$eslint-stylish'] });
  });

  it('uses the platform section and quotes for cmd on Windows', () => {
    const json = { tasks: [{ label: 'hello', command: 'echo', args: ['a b'], windows: { command: 'cmd /c echo' } }] };
    expect(tasksFromTasksJson(json, root, 'npm', 'win32')[0].command).toBe('cmd /c echo "a b"');
    expect(tasksFromTasksJson(json, root, 'npm', 'darwin')[0].command).toBe("echo 'a b'");
  });

  it('ignores files without a tasks array', () => {
    expect(tasksFromTasksJson({}, root, 'npm')).toEqual([]);
    expect(tasksFromTasksJson(null, root, 'npm')).toEqual([]);
  });
});

describe('tasksFromPackageJson', () => {
  it('makes one task per script with the default matchers', () => {
    const t = tasksFromPackageJson({ scripts: { build: 'tsc -p .', test: 'vitest', bad: 3 } }, '/p', 'yarn');
    expect(t.map((x) => [x.label, x.command, x.group])).toEqual([
      ['npm: build', 'yarn run build', 'build'],
      ['npm: test', 'yarn run test', 'test'],
    ]);
    expect(t[0].detail).toBe('tsc -p .');
    expect(defaultBuildTask(t)?.label).toBe('npm: build');
  });
});

describe('discoverTasks', () => {
  it('merges both files, lets tasks.json win for the same script, and reports bad JSON', () => {
    const root = path.join(tmp, 'merge');
    mkdirSync(path.join(root, '.vscode'), { recursive: true });
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { build: 'tsc', lint: 'eslint .' } }));
    writeFileSync(path.join(root, 'pnpm-lock.yaml'), '');
    writeFileSync(
      path.join(root, '.vscode', 'tasks.json'),
      '{ // mine\n "tasks": [ { "type": "npm", "script": "build", "label": "Build it", "group": { "kind": "build", "isDefault": true } }, ] }',
    );
    const { tasks, errors } = discoverTasks(root);
    expect(errors).toEqual([]);
    expect(tasks.map((t) => t.label)).toEqual(['Build it', 'npm: lint']);
    expect(defaultBuildTask(tasks)?.label).toBe('Build it');

    writeFileSync(path.join(root, '.vscode', 'tasks.json'), '{ "tasks": [ }');
    const broken = discoverTasks(root);
    expect(broken.errors[0]).toMatch(/^\.vscode[\\/]tasks\.json:/);
    expect(broken.tasks.map((t) => t.label)).toEqual(['npm: build', 'npm: lint']);
  });

  it('returns nothing for a folder with neither file', () => {
    expect(discoverTasks(path.join(tmp, 'missing'))).toEqual({ tasks: [], errors: [] });
  });
});

describe('substituteVariables', () => {
  it('fills workspace and env variables and leaves others alone', () => {
    process.env.SUNDAY_TASK_TEST = 'v';
    expect(substituteVariables('${workspaceFolder}|${env:SUNDAY_TASK_TEST}|${file}', '/w')).toBe('/w|v|${file}');
  });
});

describe('Windows quoting', () => {
  it('leaves backslash paths bare for cmd', () => {
    const json = { tasks: [{ label: 'x', command: 'tsc', args: ['-p', 'C:\\w\\tsconfig.json'] }] };
    expect(tasksFromTasksJson(json, 'C:\\w', 'npm', 'win32')[0].command).toBe('tsc -p C:\\w\\tsconfig.json');
  });
});

describe('dependsOn and background tasks', () => {
  const json = {
    tasks: [
      { label: 'watch', type: 'shell', command: 'tsc -w', isBackground: true, problemMatcher: '$tsc-watch' },
      { label: 'lint', type: 'shell', command: 'eslint .' },
      { label: 'Build all', dependsOn: ['watch', 'lint'], dependsOrder: 'sequence' },
      { label: 'serve', type: 'shell', command: 'node server.js', dependsOn: 'watch' },
      { label: 'nothing' },
      { type: 'npm', script: 'test', dependsOn: [{ type: 'npm', script: 'build' }] },
    ],
  };
  const tasks = tasksFromTasksJson(json, '/w', 'npm', 'linux');
  const get = (label: string) => tasks.find((t) => t.label === label)!;

  it('reads isBackground, dependsOn in all its forms and dependsOrder', () => {
    expect(get('watch')).toMatchObject({ isBackground: true, dependsOn: [], dependsOrder: 'parallel' });
    expect(get('serve').dependsOn).toEqual(['watch']);
    expect(get('npm: test').dependsOn).toEqual(['npm: build']);
    expect(get('Build all')).toMatchObject({ command: '', dependsOn: ['watch', 'lint'], dependsOrder: 'sequence', isBackground: false });
  });

  it('keeps a task with only dependsOn, and still skips one with neither a command nor dependsOn', () => {
    expect(tasks.map((t) => t.label)).not.toContain('nothing');
    expect(dependsOnLabels([' a ', '', 3, { label: 'b' }])).toEqual(['a', 'b']);
  });

  it('finds labels that are not tasks and loops, and accepts a diamond', () => {
    const t = (label: string, dependsOn: string[] = []) => ({ ...get('lint'), id: label, label, dependsOn });
    const diamond = [t('top', ['a', 'b']), t('a', ['base']), t('b', ['base']), t('base')];
    expect(dependencyProblem(diamond[0], diamond)).toBeNull();
    expect(dependencyProblem(get('npm: test'), tasks)).toBe('"npm: test" depends on "npm: build", which is not a task in this folder');
    const loop = [t('x', ['y']), t('y', ['z']), t('z', ['y'])];
    expect(dependencyProblem(loop[0], loop)).toBe('These tasks depend on each other in a loop: y → z → y');
  });

  it('package.json scripts are plain tasks with no dependencies', () => {
    expect(tasksFromPackageJson({ scripts: { dev: 'vite' } }, '/w', 'npm')[0]).toMatchObject({ isBackground: false, dependsOn: [] });
  });
});
