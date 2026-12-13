// "Sunday: Restore Files from Checkpoint…": pick a checkpoint (automatic ones
// are taken before each agent turn that changes files), then pick which of
// the changed files to put back. Other files keep their current content.
//
// The VS Code UI is injected so the flow is unit-testable without a window.

import type { HostBridge } from './hostBridge.js';

export interface RestoreFilesDeps {
  bridge: Pick<HostBridge, 'checkpointList' | 'checkpointChanges' | 'checkpointRestore'>;
  workspaceRoot: string;
  pickCheckpoint(items: Array<{ id: string; label: string; detail: string }>): Promise<string | undefined>;
  pickFiles(items: Array<{ path: string; status: string }>): Promise<string[] | undefined>;
  info(message: string): void;
}

const STATUS_WORD: Record<string, string> = { M: 'changed', D: 'deleted', A: 'added', T: 'type changed' };

export function describeStatus(status: string): string {
  return STATUS_WORD[status] ?? status;
}

/** Returns how many files were restored, or undefined when the user cancelled or nothing applied. */
export async function restoreFilesFromCheckpoint(d: RestoreFilesDeps): Promise<number | undefined> {
  const { checkpoints } = await d.bridge.checkpointList({ workspaceRoot: d.workspaceRoot });
  if (checkpoints.length === 0) {
    d.info('No checkpoints yet. Sunday takes one automatically before the agent changes files.');
    return undefined;
  }
  const id = await d.pickCheckpoint(
    checkpoints.map((c) => ({ id: c.id, label: c.label || c.id.slice(0, 8), detail: c.createdAt })),
  );
  if (!id) return undefined;
  const { files } = await d.bridge.checkpointChanges({ workspaceRoot: d.workspaceRoot, id });
  if (files.length === 0) {
    d.info('No files differ from that checkpoint.');
    return undefined;
  }
  const paths = await d.pickFiles(files);
  if (!paths || paths.length === 0) return undefined;
  const res = await d.bridge.checkpointRestore({ workspaceRoot: d.workspaceRoot, id, paths });
  d.info(`Restored ${res.filesRestored} file${res.filesRestored === 1 ? '' : 's'} from the checkpoint.`);
  return res.filesRestored;
}
