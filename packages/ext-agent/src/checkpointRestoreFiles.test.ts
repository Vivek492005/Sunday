import { describe, expect, it, vi } from 'vitest';
import { restoreFilesFromCheckpoint, type RestoreFilesDeps } from './checkpointRestoreFiles.js';

function deps(over: Partial<RestoreFilesDeps> = {}) {
  const restore = vi.fn(async (p: { paths?: string[] }) => ({ id: 'c1', sha: 'c1', filesRestored: p.paths?.length ?? 0 }));
  const info = vi.fn();
  const d: RestoreFilesDeps = {
    workspaceRoot: '/ws',
    bridge: {
      checkpointList: async () => ({ checkpoints: [{ id: 'c1', sha: 'c1', label: 'Before agent changes (turn abc)', createdAt: '2026-12-13T10:00:00Z' }] }),
      checkpointChanges: async () => ({ files: [{ path: 'a.ts', status: 'M' }, { path: 'b.ts', status: 'D' }] }),
      checkpointRestore: restore as unknown as RestoreFilesDeps['bridge']['checkpointRestore'],
    },
    pickCheckpoint: async (items) => items[0].id,
    pickFiles: async () => ['a.ts'],
    info,
    ...over,
  };
  return { d, restore, info };
}

describe('Restore Files from Checkpoint', () => {
  it('restores only the files the user picked from the chosen checkpoint', async () => {
    const { d, restore, info } = deps();
    expect(await restoreFilesFromCheckpoint(d)).toBe(1);
    expect(restore).toHaveBeenCalledWith({ workspaceRoot: '/ws', id: 'c1', paths: ['a.ts'] });
    expect(info).toHaveBeenCalledWith('Restored 1 file from the checkpoint.');
  });

  it('does nothing when the user cancels either pick', async () => {
    const a = deps({ pickCheckpoint: async () => undefined });
    expect(await restoreFilesFromCheckpoint(a.d)).toBeUndefined();
    const b = deps({ pickFiles: async () => [] });
    expect(await restoreFilesFromCheckpoint(b.d)).toBeUndefined();
    expect(a.restore).not.toHaveBeenCalled();
    expect(b.restore).not.toHaveBeenCalled();
  });

  it('explains when there are no checkpoints or no changes', async () => {
    const none = deps({ bridge: { ...deps().d.bridge, checkpointList: async () => ({ checkpoints: [] }) } });
    await restoreFilesFromCheckpoint(none.d);
    expect(none.info.mock.calls[0][0]).toMatch(/No checkpoints yet/);
    const same = deps({ bridge: { ...deps().d.bridge, checkpointChanges: async () => ({ files: [] }) } });
    await restoreFilesFromCheckpoint(same.d);
    expect(same.info.mock.calls[0][0]).toMatch(/No files differ/);
  });
});
