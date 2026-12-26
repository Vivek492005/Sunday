/**
 * Where Sunday's licence and third-party notices are. The installer copies
 * the repo's LICENSE (as LICENSE.txt) and THIRD-PARTY-NOTICES.md into the
 * app's resources folder (electron-builder.yml, extraResources); in
 * development they are read from the repo root. Help > Third-Party Notices
 * opens the notices in the editor, and About names where they are.
 */
import path from 'node:path';

export const NOTICES_FILE = 'THIRD-PARTY-NOTICES.md';
export const LICENSE_FILE = 'LICENSE.txt';

export interface NoticeRoots {
  packaged: boolean;
  /** process.resourcesPath */
  resourcesPath: string;
  /** app.getAppPath(): packages/sunday-ide in development. */
  appPath: string;
}

/** The notices file for this build: next to the app when packaged, the repo root otherwise. */
export function noticesPath({ packaged, resourcesPath, appPath }: NoticeRoots): string {
  return packaged ? path.join(resourcesPath, NOTICES_FILE) : path.join(appPath, '..', '..', NOTICES_FILE);
}

/** The line About shows under the versions. */
export const CREDITS_LINE =
  'Built with Electron, Chromium, Node.js and the Monaco editor (from VS Code), plus open-source language servers, formatters and models. Licences: Help > Third-Party Notices.';
