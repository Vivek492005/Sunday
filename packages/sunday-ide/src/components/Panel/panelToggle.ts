/**
 * Ctrl+` (View: Toggle Terminal) as in VS Code: with the terminal showing it
 * hides the panel; otherwise it opens the panel on the terminal, even when
 * the panel was last left on Problems or Tasks.
 */
import type { PanelView } from './Panel';

export interface PanelState {
  open: boolean;
  view: PanelView;
}

export function toggleTerminal(s: PanelState): PanelState {
  return s.open && s.view === 'terminal' ? { open: false, view: 'terminal' } : { open: true, view: 'terminal' };
}
