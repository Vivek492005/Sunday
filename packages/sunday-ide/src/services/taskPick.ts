/**
 * Picks the task Ctrl+Shift+B runs. Pure, so both the renderer and the
 * electron tests can use it.
 */
export interface BuildCandidate {
  isDefaultBuild: boolean;
  group?: string;
}

/** The build task marked isDefault, else the first "build" group (a "build" script counts). */
export function defaultBuildTask<T extends BuildCandidate>(tasks: T[]): T | undefined {
  return tasks.find((t) => t.isDefaultBuild) ?? tasks.find((t) => t.group === 'build');
}
