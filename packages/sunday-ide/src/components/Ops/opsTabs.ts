/**
 * The Ops view's tabs, and a way for commands to open one of them.
 *
 * A command can run before the Ops view is mounted (the rail switch mounts
 * it), so the requested tab is kept until the view reads it on mount, and
 * an event covers the case where the view is already showing.
 */
export type OpsTab =
  | 'routing'
  | 'sessions'
  | 'replay'
  | 'memory'
  | 'permissions'
  | 'hooks'
  | 'evidence'
  | 'security'
  | 'browser'
  | 'scoreboard';

export const OPS_TABS: { id: OpsTab; label: string }[] = [
  { id: 'routing', label: 'Routing' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'replay', label: 'Replay' },
  { id: 'memory', label: 'Memory' },
  { id: 'permissions', label: 'Permissions' },
  { id: 'hooks', label: 'Hooks' },
  { id: 'evidence', label: 'Evidence' },
  { id: 'security', label: 'Security' },
  { id: 'browser', label: 'Browser' },
  { id: 'scoreboard', label: 'Scoreboard' },
];

export const OPS_TAB_EVENT = 'sunday:ops-tab';

let pending: OpsTab | null = null;

/** Ask the Ops view to show `tab`, whether or not it is mounted yet. */
export function requestOpsTab(tab: OpsTab): void {
  pending = tab;
  window.dispatchEvent(new CustomEvent<OpsTab>(OPS_TAB_EVENT, { detail: tab }));
}

/** The tab a command asked for that no view has shown yet (read once). */
export function takePendingOpsTab(): OpsTab | null {
  const tab = pending;
  pending = null;
  return tab;
}
