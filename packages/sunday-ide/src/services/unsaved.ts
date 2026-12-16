/**
 * Whether any open file has edits that are not on disk. Decides if closing
 * the window must ask Save All / Don't Save / Cancel. Pure, so it is tested
 * without Monaco.
 */
export interface TrackedModel {
  model: { isDisposed(): boolean; getValue(): string };
  savedContent: string;
}

export function hasUnsavedModels(models: ReadonlyMap<string, TrackedModel>): boolean {
  for (const entry of models.values()) {
    if (!entry.model.isDisposed() && entry.model.getValue() !== entry.savedContent) return true;
  }
  return false;
}
