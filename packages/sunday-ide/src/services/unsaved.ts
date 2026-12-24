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

/**
 * What Auto Save must do when its setting changes. Turned on while files have
 * edits not yet on disk: save them after the delay, since they were typed
 * before it was on and no further keystroke may come to start the timer.
 * Turned off: drop a save that has not happened yet.
 */
export function autoSaveOnSettingChange(wasOn: boolean, isOn: boolean, hasUnsaved: boolean): 'schedule' | 'cancel' | 'none' {
  if (isOn && !wasOn) return hasUnsaved ? 'schedule' : 'none';
  if (!isOn && wasOn) return 'cancel';
  return 'none';
}
