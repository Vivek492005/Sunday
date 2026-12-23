/** Asks the app to open the bottom panel on one of its views. */
export const PANEL_SHOW_EVENT = 'sunday:panel-show';

/** Panel views a service may ask for. */
export const SHOWABLE_PANEL_VIEWS = ['problems', 'tasks', 'graph', 'http'] as const;
export type ShowablePanelView = (typeof SHOWABLE_PANEL_VIEWS)[number];

export function showPanelView(view: ShowablePanelView): void {
  window.dispatchEvent(new CustomEvent(PANEL_SHOW_EVENT, { detail: { view } }));
}

export function isShowablePanelView(v: unknown): v is ShowablePanelView {
  return typeof v === 'string' && (SHOWABLE_PANEL_VIEWS as readonly string[]).includes(v);
}
