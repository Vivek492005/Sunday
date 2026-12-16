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

/** How to install a server, per OS (any: the same everywhere). */
export interface InstallHint {
  any?: string;
  win32?: string;
  darwin?: string;
  linux?: string;
}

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
  /** Shown when the server is not on PATH. */
  install: InstallHint;
}

const NPM = (pkg: string): InstallHint => ({ any: `npm install -g ${pkg}` });

export const DETECTABLE_SERVERS: readonly DetectableServerSpec[] = [
  { key: 'rust', name: 'rust-analyzer', languages: ['rust'], bins: ['rust-analyzer'], args: [],
    install: { any: 'rustup component add rust-analyzer' } },
  { key: 'go', name: 'gopls', languages: ['go'], bins: ['gopls'], args: [],
    install: { any: 'go install golang.org/x/tools/gopls@latest' } },
  { key: 'clangd', name: 'clangd', languages: ['c', 'cpp', 'objective-c'], bins: ['clangd'], args: [],
    install: { win32: 'winget install LLVM.LLVM', darwin: 'brew install llvm, then add $(brew --prefix llvm)/bin to PATH', linux: 'sudo apt install clangd' } },
  { key: 'java', name: 'Eclipse JDT Language Server', languages: ['java'], bins: ['jdtls'], args: [],
    install: { darwin: 'brew install jdtls', any: 'download Eclipse JDT LS from github.com/eclipse-jdtls/eclipse.jdt.ls and put its bin folder on PATH' } },
  { key: 'csharp', name: 'csharp-ls', languages: ['csharp'], bins: ['csharp-ls'], args: [],
    install: { any: 'dotnet tool install --global csharp-ls' } },
  { key: 'kotlin', name: 'Kotlin Language Server', languages: ['kotlin'], bins: ['kotlin-language-server'], args: [],
    install: { darwin: 'brew install kotlin-language-server', any: 'download it from github.com/fwcd/kotlin-language-server/releases and put its bin folder on PATH' } },
  { key: 'ruby', name: 'Ruby LSP', languages: ['ruby'], bins: ['ruby-lsp'], args: [], install: { any: 'gem install ruby-lsp' } },
  { key: 'php', name: 'Intelephense', languages: ['php'], bins: ['intelephense'], args: ['--stdio'], install: NPM('intelephense') },
  { key: 'swift', name: 'SourceKit-LSP', languages: ['swift'], bins: ['sourcekit-lsp'], args: [],
    install: { any: 'install the Swift toolchain from swift.org (it includes sourcekit-lsp)' } },
  { key: 'shell', name: 'Bash Language Server', languages: ['shell'], bins: ['bash-language-server'], args: ['start'], install: NPM('bash-language-server') },
  { key: 'yaml', name: 'YAML Language Server', languages: ['yaml'], bins: ['yaml-language-server'], args: ['--stdio'], install: NPM('yaml-language-server') },
  { key: 'toml', name: 'Taplo', languages: ['toml'], bins: ['taplo'], args: ['lsp', 'stdio'], install: NPM('@taplo/cli') },
  { key: 'dockerfile', name: 'Dockerfile Language Server', languages: ['dockerfile'], bins: ['docker-langserver'], args: ['--stdio'],
    install: NPM('dockerfile-language-server-nodejs') },
  { key: 'vue', name: 'Vue Language Server', languages: ['vue'], bins: ['vue-language-server'], args: ['--stdio'], install: NPM('@vue/language-server') },
  { key: 'svelte', name: 'Svelte Language Server', languages: ['svelte'], bins: ['svelteserver'], args: ['--stdio'], install: NPM('svelte-language-server') },
  { key: 'lua', name: 'Lua Language Server', languages: ['lua'], bins: ['lua-language-server'], args: [],
    install: { darwin: 'brew install lua-language-server', any: 'download it from github.com/LuaLS/lua-language-server/releases and put its bin folder on PATH' } },
  { key: 'dart', name: 'Dart Analysis Server', languages: ['dart'], bins: ['dart'], args: ['language-server'],
    install: { any: 'install the Dart or Flutter SDK (dart.dev/get-dart)' } },
  { key: 'scala', name: 'Metals', languages: ['scala'], bins: ['metals'], args: [], install: { any: 'cs install metals (Coursier: get-coursier.io)' } },
  { key: 'terraform', name: 'terraform-ls', languages: ['hcl'], bins: ['terraform-ls'], args: ['serve'],
    install: { darwin: 'brew install hashicorp/tap/terraform-ls', any: 'download terraform-ls from releases.hashicorp.com/terraform-ls' } },
  { key: 'elixir', name: 'ElixirLS', languages: ['elixir'], bins: ['elixir-ls'], args: [],
    install: { darwin: 'brew install elixir-ls', any: 'download ElixirLS from github.com/elixir-lsp/elixir-ls/releases' } },
  { key: 'clojure', name: 'clojure-lsp', languages: ['clojure'], bins: ['clojure-lsp'], args: [],
    install: { darwin: 'brew install clojure-lsp/brew/clojure-lsp-native', any: 'download clojure-lsp from github.com/clojure-lsp/clojure-lsp/releases' } },
];

/** The install line for this OS. */
export function installHintFor(spec: DetectableServerSpec, platform: NodeJS.Platform): string {
  const h = spec.install;
  const own = platform === 'win32' ? h.win32 : platform === 'darwin' ? h.darwin : h.linux;
  return own ?? h.any ?? `install ${spec.name} and put it on PATH`;
}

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
