/**
 * Two popular colour themes that ship with Sunday, credited to their authors
 * (both MIT): Dracula by Dracula Theme and One Dark Pro by Binaryify. Each
 * goes through the converter an extension's theme goes through, so the
 * chrome, the editor and the terminal all follow it. The editor keeps every
 * colour the authors chose; Sunday only picks the accent its own chrome uses
 * (both themes give grey buttons, which make a dull accent), and Dracula's
 * usual dark border instead of the purple it gives the panel edge.
 */
import { themeDefFromContribution } from '../services/extensionThemes.js';
import { DRACULA } from './bundled/dracula.js';
import { ONE_DARK_PRO } from './bundled/oneDarkPro.js';
import type { BundledThemeFile } from './bundled/types.js';
import type { ThemeDef, ThemePalette } from './themes.js';

function bundled(id: string, file: BundledThemeFile, author: string, description: string, chrome: Partial<ThemePalette>): ThemeDef {
  const def = themeDefFromContribution({ ...file, id, extensionId: `sunday.${id}` }, author);
  return { ...def, description, palette: { ...def.palette, ...chrome } };
}

export const BUNDLED_THEMES: readonly ThemeDef[] = [
  bundled('dracula', DRACULA, 'Dracula Theme', 'Dark purple with pink, green and cyan. By Dracula Theme (MIT).', {
    accent: '#bd93f9',
    accentFg: '#282a36',
    border: '#191a21',
  }),
  bundled('one-dark-pro', ONE_DARK_PRO, 'Binaryify', "Atom's One Dark for VS Code. By Binaryify (MIT).", {
    accent: '#61afef',
    accentFg: '#282c34',
  }),
];
