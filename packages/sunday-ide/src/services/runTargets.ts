/**
 * What the editor's Run button offers for a file. RUNNABLE_LANGUAGES matches
 * electron/runFile.ts (a test keeps them equal); the debugger starts
 * JavaScript and TypeScript (js-debug) and Python (debugpy).
 */
export const RUNNABLE_LANGUAGES: readonly string[] = [
  'c', 'cpp', 'java', 'python', 'javascript', 'typescript', 'go', 'rust', 'csharp', 'kotlin', 'php', 'ruby',
  'swift', 'dart', 'lua', 'perl', 'r', 'julia', 'elixir', 'scala', 'shell', 'powershell',
];

export const DEBUGGABLE_LANGUAGES: readonly string[] = ['javascript', 'typescript', 'python'];

export function canRun(language: string | undefined): boolean {
  return !!language && RUNNABLE_LANGUAGES.includes(language);
}

export function canDebug(language: string | undefined): boolean {
  return !!language && DEBUGGABLE_LANGUAGES.includes(language);
}
