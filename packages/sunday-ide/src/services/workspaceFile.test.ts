import { describe, expect, it } from 'vitest';
import { dirOf, isAbsolutePath, normalizePath, parseWorkspaceFile, relativeTo, resolveFrom, serializeWorkspace, workspaceTitle } from './workspaceFile';

describe('paths as text', () => {
  it('normalises Windows, UNC and POSIX paths', () => {
    expect(normalizePath('C:\\work\\.\\app\\..\\lib\\')).toBe('C:\\work\\lib');
    expect(normalizePath('/home/me//code/./x/..')).toBe('/home/me/code');
    expect(normalizePath('\\\\server\\share\\a\\..\\b')).toBe('\\\\server\\share\\b');
    expect(isAbsolutePath('C:/x') && isAbsolutePath('/x') && !isAbsolutePath('x/y')).toBe(true);
  });

  it('finds the folder, resolves and relativises', () => {
    expect(dirOf('C:\\work\\my.code-workspace')).toBe('C:\\work');
    expect(dirOf('C:\\my.code-workspace')).toBe('C:\\');
    expect(resolveFrom('C:\\work\\ws', '..\\shared')).toBe('C:\\work\\shared');
    expect(resolveFrom('/home/me/ws', 'app')).toBe('/home/me/ws/app');
    expect(resolveFrom('/home/me/ws', '/opt/lib')).toBe('/opt/lib');
    expect(relativeTo('C:\\work\\ws', 'c:\\Work\\shared\\x')).toBe('../shared/x');
    expect(relativeTo('C:\\work', 'D:\\other')).toBeNull();
    expect(relativeTo('/home/me', '/home/me')).toBe('.');
  });
});

describe('.code-workspace files', () => {
  it('reads folders (JSONC, relative and absolute, names, no duplicates)', () => {
    const text = `{
      // two folders and a duplicate
      "folders": [
        { "path": "app" },
        { "path": "../shared", "name": "Shared code" },
        { "path": "C:\\\\work\\\\ws\\\\app" },
      ],
      "settings": { "editor.tabSize": 2 },
    }`;
    expect(parseWorkspaceFile(text, 'C:\\work\\ws\\team.code-workspace')).toEqual({
      folders: ['C:\\work\\ws\\app', 'C:\\work\\shared'],
      names: { 'C:\\work\\shared': 'Shared code' },
    });
  });

  it('says what is wrong with a file it cannot use', () => {
    expect(parseWorkspaceFile('{ nope', '/w/x.code-workspace')).toEqual({ error: 'This workspace file is not valid JSON.' });
    expect(parseWorkspaceFile('{ "folders": [] }', '/w/x.code-workspace')).toEqual({ error: 'This workspace file lists no folders.' });
  });

  it('writes paths relative to the file, and reads back the same folders', () => {
    const file = '/home/me/ws/team.code-workspace';
    const text = serializeWorkspace(['/home/me/ws/app', '/home/me/shared', '/opt/lib'], file, { '/home/me/shared': 'Shared' });
    expect(JSON.parse(text)).toEqual({ folders: [{ path: 'app' }, { path: '../shared', name: 'Shared' }, { path: '../../../opt/lib' }], settings: {} });
    expect(parseWorkspaceFile(text, file)).toEqual({ folders: ['/home/me/ws/app', '/home/me/shared', '/opt/lib'], names: { '/home/me/shared': 'Shared' } });
    // Another drive cannot be relative: kept absolute.
    expect(JSON.parse(serializeWorkspace(['C:\\a', 'D:\\b'], 'C:\\ws.code-workspace')).folders).toEqual([{ path: 'a' }, { path: 'D:\\b' }]);
  });

  it('changes only the folders of an existing file, keeping its other settings', () => {
    const before = '{\n  // team file\n  "folders": [{ "path": "app" }],\n  "settings": { "editor.tabSize": 2 },\n  "extensions": { "recommendations": ["x.y"] },\n}\n';
    const out = JSON.parse(serializeWorkspace(['/w/app', '/w/lib'], '/w/team.code-workspace', {}, before));
    expect(out).toEqual({
      folders: [{ path: 'app' }, { path: 'lib' }],
      settings: { 'editor.tabSize': 2 },
      extensions: { recommendations: ['x.y'] },
    });
    // A file that is not JSON is written fresh.
    expect(JSON.parse(serializeWorkspace(['/w/app'], '/w/t.code-workspace', {}, 'oops'))).toEqual({ folders: [{ path: 'app' }], settings: {} });
  });

  it('titles the window like VS Code', () => {
    expect(workspaceTitle('C:\\work\\team.code-workspace', ['C:\\work\\app'])).toBe('team (Workspace)');
    expect(workspaceTitle(null, ['C:\\work\\app', 'C:\\work\\lib'])).toBe('Untitled (Workspace)');
    expect(workspaceTitle(null, ['/home/me/app/'])).toBe('app');
  });
});
