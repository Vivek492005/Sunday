/**
 * Source Control in a multi-root workspace: the git repositories behind the
 * workspace folders. Two folders inside one repository show it once; a
 * folder that is not in a repository shows nothing.
 */
import type { GitStatusResult } from '../../electron/preload';
import { samePath } from './externalChange';
import { folderLabel } from './workspaceRoots';

export interface FolderStatus {
  folder: string;
  status: GitStatusResult;
}

export interface ScmRepo {
  /** The repository's top folder: git commands about its files run here. */
  root: string;
  /** The workspace folder's name, or the repository's when a folder inside it was opened. */
  label: string;
  /** The workspace folders inside this repository, in workspace order. */
  folders: string[];
  status: GitStatusResult;
}

/** The repositories behind the folders, in folder order, each once. */
export function scmRepos(results: readonly FolderStatus[], names: Readonly<Record<string, string>> = {}): ScmRepo[] {
  const repos: ScmRepo[] = [];
  for (const { folder, status } of results) {
    if (!status.isRepo) continue;
    const root = status.root ?? folder;
    const same = repos.find((r) => samePath(r.root, root));
    if (same) {
      same.folders.push(folder);
      continue;
    }
    repos.push({ root, label: folderLabel(samePath(root, folder) ? folder : root, names), folders: [folder], status });
  }
  return repos;
}

/** A changed file's full path: git gives it relative to the repository's top folder. */
export function repoFilePath(root: string, relative: string): string {
  return `${root.replace(/[\\/]+$/, '')}/${relative}`;
}
