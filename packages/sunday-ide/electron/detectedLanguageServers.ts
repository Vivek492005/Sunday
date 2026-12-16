/**
 * Language servers Sunday finds on the user's PATH — the "install the
 * toolchain and it just works" behaviour VS Code users expect. Sunday ships
 * servers for TypeScript/JavaScript and Python (builtinLanguageServers.ts);
 * for other languages it looks for the well-known server the language's own
 * toolchain installs (rustup → rust-analyzer, `go install` → gopls, LLVM →
 * clangd, …) and starts it, with no settings to write.
 *
 * Safety: the renderer only names a key from DETECTABLE_SERVERS. The program
 * is looked up here, in the main process, on absolute PATH entries only, so a
 * project folder can never supply the binary (Windows' own search would try
 * the current folder first; this one never does).
 */
import path from 'node:path';

export interface DetectableServerSpec {
  /** Stable key; the LSP process key is `detected:<key>`. */
  key: string;
  /** Shown to the user. */
  name: string;
  /** Monaco language ids it answers for (see src/services/languageMap.ts). */
  languages: string[];
  /** Program names to look for, in order. */
  bins: string[];
  args: string[];
}

export const DETECTABLE_SERVERS: readonly DetectableServerSpec[] = [
  { key: 'rust', name: 'rust-analyzer', languages: ['rust'], bins: ['rust-analyzer'], args: [] },
  { key: 'go', name: 'gopls', languages: ['go'], bins: ['gopls'], args: [] },
  { key: 'clangd', name: 'clangd', languages: ['c', 'cpp'], bins: ['clangd'], args: [] },
  { key: 'java', name: 'Eclipse JDT Language Server', languages: ['java'], bins: ['jdtls'], args: [] },
  { key: 'csharp', name: 'csharp-ls', languages: ['csharp'], bins: ['csharp-ls'], args: [] },
  { key: 'kotlin', name: 'Kotlin Language Server', languages: ['kotlin'], bins: ['kotlin-language-server'], args: [] },
  { key: 'ruby', name: 'Ruby LSP', languages: ['ruby'], bins: ['ruby-lsp'], args: [] },
  { key: 'php', name: 'Intelephense', languages: ['php'], bins: ['intelephense'], args: ['--stdio'] },
  { key: 'swift', name: 'SourceKit-LSP', languages: ['swift'], bins: ['sourcekit-lsp'], args: [] },
  { key: 'shell', name: 'Bash Language Server', languages: ['shell'], bins: ['bash-language-server'], args: ['start'] },
  { key: 'yaml', name: 'YAML Language Server', languages: ['yaml'], bins: ['yaml-language-server'], args: ['--stdio'] },
  { key: 'toml', name: 'Taplo', languages: ['toml'], bins: ['taplo'], args: ['lsp', 'stdio'] },
  { key: 'dockerfile', name: 'Dockerfile Language Server', languages: ['dockerfile'], bins: ['docker-langserver'], args: ['--stdio'] },
];

export function detectableServerForLanguage(languageId: string): DetectableServerSpec | undefined {
  return DETECTABLE_SERVERS.find((s) => s.languages.includes(languageId));
}

export function detectableServerByKey(key: string): DetectableServerSpec | undefined {
  return DETECTABLE_SERVERS.find((s) => s.key === key);
}

export interface PathEnv {
  /** The PATH value. */
  path: string;
  /** Windows PATHEXT (ignored elsewhere). */
  pathext?: string;
  platform: NodeJS.Platform;
  isFile: (p: string) => boolean;
}

/** Extensions Windows can start that a language server might use. */
const WINDOWS_EXTS = ['.exe', '.cmd', '.bat', '.com'];

/**
 * Absolute path of a program on PATH, or null. Relative PATH entries (".",
 * "bin") are skipped: they would resolve against whatever folder is open.
 */
export function findOnPath(bin: string, env: PathEnv): string | null {
  const win = env.platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const sep = win ? ';' : ':';
  let exts = [''];
  if (win) {
    const fromEnv = (env.pathext || '.COM;.EXE;.BAT;.CMD')
      .split(';')
      .map((e) => e.trim().toLowerCase())
      .filter((e) => WINDOWS_EXTS.includes(e));
    exts = p.extname(bin) ? [''] : fromEnv;
  }
  for (const raw of env.path.split(sep)) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1');
    if (!dir || !p.isAbsolute(dir)) continue;
    for (const ext of exts) {
      const full = p.join(dir, bin + ext);
      if (env.isFile(full)) return full;
    }
  }
  return null;
}

export interface DetectedLaunch {
  command: string;
  args: string[];
  /** Pass the arguments to cmd.exe exactly as built (Windows .cmd/.bat only). */
  windowsVerbatimArguments?: boolean;
}

/**
 * How to start a found program. Windows .cmd/.bat files (npm installs servers
 * this way) cannot be spawned directly, so they run through cmd.exe; a path
 * cmd.exe would reinterpret (a quote or a %VAR%) is refused instead.
 */
export function launchFor(
  program: string,
  args: string[],
  platform: NodeJS.Platform,
  comspec = 'cmd.exe',
): DetectedLaunch | null {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(program)) {
    if (/["%\r\n]/.test(program) || args.some((a) => !/^[\w.-]+$/.test(a))) return null;
    return {
      command: comspec,
      args: ['/d', '/s', '/c', `""${program}"${args.length ? ' ' + args.join(' ') : ''}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { command: program, args };
}

export type DetectResult =
  | { found: true; key: string; name: string; program: string; launch: DetectedLaunch }
  | { found: false };

/** Find the server for a key on PATH. */
export function detectServer(spec: DetectableServerSpec, env: PathEnv, comspec?: string): DetectResult {
  for (const bin of spec.bins) {
    const program = findOnPath(bin, env);
    if (!program) continue;
    const launch = launchFor(program, spec.args, env.platform, comspec);
    if (launch) return { found: true, key: spec.key, name: spec.name, program, launch };
  }
  return { found: false };
}
