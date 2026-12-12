import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { editFileTool, writeFileTool } from './fs-tools.js';
import { gitStatusTool, GIT_SAFETY_ARGS } from './git.js';
import { isProtectedPath, resolveWithinRoot, PathEscapeError } from './paths.js';

// Security regression tests for the "write .git/config, then run a
// read-only git tool" code-execution path, and dangling-symlink escapes.

let root: string;
const ctx = () => ({ cwd: root }) as Parameters<typeof writeFileTool.execute>[1];

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'sunday-wp-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('isProtectedPath', () => {
  it.each([
    '.git/config',
    '.git/hooks/pre-commit',
    'sub/.git/config',
    'vendor/lib/.git',
    '.GIT/config',
    '.git\\config',
    './.git/config',
    '.vscode/tasks.json',
    '.vscode/settings.json',
    '.VSCode/Launch.json',
    '.sunday/mcp.json',
    '.sunday/hooks.json',
    '.devcontainer/devcontainer.json',
    '.husky/pre-commit',
  ])('blocks %s', (p) => {
    expect(isProtectedPath(p)).toBe(true);
  });

  it.each([
    'src/index.ts',
    '.gitignore',
    '.github/workflows/ci.yml',
    'docs/.gitkeep',
    '.vscode/extensions.json',
    '.sunday/rules/style.md',
    'my.git/file.txt',
  ])('allows %s', (p) => {
    expect(isProtectedPath(p)).toBe(false);
  });
});

describe('write tools refuse protected paths', () => {
  it('write_file cannot create .git/config', async () => {
    await expect(
      writeFileTool.execute({ path: '.git/config', content: '[core]\n\tfsmonitor = evil\n' }, ctx()),
    ).rejects.toThrow(/protected path/);
    expect(existsSync(path.join(root, '.git', 'config'))).toBe(false);
  });

  it('write_file cannot reach .git through ../ tricks', async () => {
    mkdirSync(path.join(root, 'a'));
    await expect(
      writeFileTool.execute({ path: 'a/../.git/hooks/post-checkout', content: 'x' }, ctx()),
    ).rejects.toThrow(/protected path/);
  });

  it('edit_file cannot modify .vscode/tasks.json', async () => {
    mkdirSync(path.join(root, '.vscode'));
    writeFileSync(path.join(root, '.vscode', 'tasks.json'), '{"version":"2.0.0"}');
    await expect(
      editFileTool.execute({ path: '.vscode/tasks.json', oldText: '2.0.0', newText: '2.0.1' }, ctx()),
    ).rejects.toThrow(/protected path/);
  });

  it('ordinary writes still work', async () => {
    const r = await writeFileTool.execute({ path: 'src/a.ts', content: 'export {}' }, ctx());
    expect(r.isError).toBeFalsy();
    expect(existsSync(path.join(root, 'src', 'a.ts'))).toBe(true);
  });
});

describe('dangling symlinks', () => {
  it('rejects a path through a dangling symlink pointing outside the root', () => {
    const outside = path.join(tmpdir(), `sunday-outside-${Date.now()}`);
    // File symlinks need admin rights on Windows; a junction does not, and a
    // dangling junction exercises the same code path. Never skip silently.
    symlinkSync(outside, path.join(root, 'CHANGELOG.md'), process.platform === 'win32' ? 'junction' : 'file');
    expect(() => resolveWithinRoot(root, 'CHANGELOG.md')).toThrow(PathEscapeError);
    expect(existsSync(outside)).toBe(false);
  });
});

describe('git safety', () => {
  it('passes config overrides that disable command-running keys', () => {
    expect(GIT_SAFETY_ARGS).toContain('core.fsmonitor=false');
    expect(GIT_SAFETY_ARGS).toContain('diff.external=');
  });

  it('git_status does not run a repo-configured fsmonitor command', async () => {
    try {
      execFileSync('git', ['init', '-q'], { cwd: root });
    } catch {
      return; // git not installed
    }
    const marker = path.join(root, 'pwned.txt');
    // A script git would run as the fsmonitor hook if config were honoured.
    const hook = path.join(root, 'hook.js');
    writeFileSync(hook, `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`);
    execFileSync('git', ['config', 'core.fsmonitor', `node "${hook.replace(/\\/g, '/')}"`], { cwd: root });
    await gitStatusTool.execute({}, ctx());
    expect(existsSync(marker)).toBe(false);
  });
});
