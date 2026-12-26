// The licence files every Sunday Agent .vsix carries: Sunday's own licence, and the
// notices for the code it bundles (the daemon and browser bundles inside the .vsix are
// built with esbuild, which drops each dependency's own LICENSE file).
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';

export const LEGAL_FILES = Object.freeze([
  Object.freeze({ from: 'LICENSE', to: 'LICENSE.txt' }),
  Object.freeze({ from: 'THIRD-PARTY-NOTICES.md', to: 'THIRD-PARTY-NOTICES.md' }),
]);

/** Copy the licence files from the repo root into the .vsix staging folder. */
export function stageLegalFiles(root, stage) {
  for (const f of LEGAL_FILES) copyFileSync(join(root, f.from), join(stage, f.to));
  return LEGAL_FILES.map((f) => f.to);
}
