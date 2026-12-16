/**
 * Run a workbench action by id from anywhere (title-bar menus, status bar,
 * welcome page). App owns the action table; see App.tsx and keybindings.ts.
 */
export const WORKBENCH_ACTION_EVENT = 'sunday:action';

export function runAction(id: string): void {
  window.dispatchEvent(new CustomEvent(WORKBENCH_ACTION_EVENT, { detail: { id } }));
}
