import type { ContributedTheme } from '../../../electron/extensionContributions.js';

/** A VS Code theme file cut to what Sunday reads from it. */
export type BundledThemeFile = Pick<ContributedTheme, 'label' | 'uiTheme' | 'colors' | 'tokenColors'>;
