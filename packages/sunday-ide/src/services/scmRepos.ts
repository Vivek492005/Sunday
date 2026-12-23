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

/**
 * The repositories behind the folders, in folder order, each once. A folder
 * git did not answer about (status.unknown) keeps the repository `previous`
 * showed for it, so a slow git never makes a repository vanish.
 */
export function scmRepos(
  results: readonly FolderStatus[],
  names: Readonly<Record<string, string>> = {},
  previous: readonly ScmRepo[] = [],
): ScmRepo[] {
  const repos: ScmRepo[] = [];
  for (const result of results) {
    const { folder } = result;
    let { status } = result;
    if (status.unknown) {
      const before = previous.find((r) => r.folders.some((f) => samePath(f, folder)));
      if (!before) continue;
      status = before.status;
    }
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
