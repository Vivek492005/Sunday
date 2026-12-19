/**
 * Run File: the command that compiles (when needed) and runs the open file
 * with the toolchain already installed, typed into a new terminal so the
 * program can read input. Nothing is downloaded: a missing compiler gets a
 * short install hint instead.
 */
import path from 'node:path';
import { findOnPath, type PathEnv } from './detectedLanguageServers.js';

export interface RunEnv extends PathEnv {
  /** Folder for compiled output (a temp folder, so the project stays clean). */
  outDir: string;
}

export type RunPlan =
  | { ok: true; language: string; title: string; command: string; tool: string }
  | {
      ok: false;
      language: string;
      reason: 'unsupported' | 'unsafe-path' | 'missing-tool';
      message: string;
      /** For a missing tool: the command that installs it, run only when the user clicks Install. */
      installCommand?: string;
    };

interface Toolchain {
  /** Programs to try, first found wins. */
  tools: string[];
  /** The command line for the found tool. `q` quotes for the shell. */
  build: (a: { tool: string; file: string; out: string; q: (s: string) => string; win: boolean; dir: string; stem: string }) => string;
  install: { win32: string; darwin: string; linux: string };
  /** Compiled languages write an executable to the out folder. */
  compiles?: boolean;
}

const EXE = (win: boolean) => (win ? '.exe' : '');

const TOOLCHAINS: Record<string, Toolchain> = {
  c: {
    tools: ['gcc', 'clang', 'cc'],
    compiles: true,
    build: ({ tool, file, out, q }) => `${tool} ${q(file)} -o ${q(out)} && ${q(out)}`,
    install: {
      win32: 'Install a C compiler (GCC): winget install BrechtSanders.WinLibs.POSIX.UCRT',
      darwin: 'Install the Xcode command line tools: xcode-select --install',
      linux: 'Install gcc: sudo apt install build-essential (or your distro\'s gcc package)',
    },
  },
  cpp: {
    tools: ['g++', 'clang++', 'c++'],
    compiles: true,
    build: ({ tool, file, out, q }) => `${tool} ${q(file)} -o ${q(out)} && ${q(out)}`,
    install: {
      win32: 'Install a C++ compiler (GCC): winget install BrechtSanders.WinLibs.POSIX.UCRT',
      darwin: 'Install the Xcode command line tools: xcode-select --install',
      linux: 'Install g++: sudo apt install build-essential (or your distro\'s g++ package)',
    },
  },
  java: {
    // JDK 11+ runs a single source file directly.
    tools: ['java'],
    build: ({ tool, file, q }) => `${tool} ${q(file)}`,
    install: {
      win32: 'Install a JDK (17 or newer): winget install Microsoft.OpenJDK.21',
      darwin: 'Install a JDK (17 or newer): brew install openjdk',
      linux: 'Install a JDK (17 or newer): sudo apt install openjdk-21-jdk',
    },
  },
  python: {
    tools: ['python', 'python3', 'py'],
    build: ({ tool, file, q }) => `${tool} ${q(file)}`,
    install: {
      win32: 'Install Python: winget install Python.Python.3.13',
      darwin: 'Install Python: brew install python',
      linux: 'Install Python: sudo apt install python3',
    },
  },
  javascript: {
    tools: ['node'],
    build: ({ tool, file, q }) => `${tool} ${q(file)}`,
    install: {
      win32: 'Install Node.js: winget install OpenJS.NodeJS.LTS',
      darwin: 'Install Node.js: brew install node',
      linux: 'Install Node.js from https://nodejs.org or your package manager',
    },
  },
  typescript: {
    // Node 23.6+ runs .ts files directly (type stripping).
    tools: ['node'],
    build: ({ tool, file, q }) => `${tool} ${q(file)}`,
    install: {
      win32: 'Install Node.js 24 or newer (runs .ts directly): winget install OpenJS.NodeJS.LTS',
      darwin: 'Install Node.js 24 or newer (runs .ts directly): brew install node',
      linux: 'Install Node.js 24 or newer (runs .ts directly) from https://nodejs.org',
    },
  },
  go: {
    tools: ['go'],
    build: ({ tool, file, q }) => `${tool} run ${q(file)}`,
    install: { win32: 'Install Go: winget install GoLang.Go', darwin: 'Install Go: brew install go', linux: 'Install Go: sudo apt install golang' },
  },
  rust: {
    tools: ['rustc'],
    compiles: true,
    build: ({ tool, file, out, q }) => `${tool} ${q(file)} -o ${q(out)} && ${q(out)}`,
    install: {
      win32: 'Install Rust from https://rustup.rs',
      darwin: 'Install Rust from https://rustup.rs',
      linux: 'Install Rust from https://rustup.rs',
    },
  },
  csharp: {
    // .NET 10+ runs a single .cs file: dotnet run app.cs
    tools: ['dotnet'],
    build: ({ tool, file, q }) => `${tool} run ${q(file)}`,
    install: {
      win32: 'Install the .NET 10 SDK: winget install Microsoft.DotNet.SDK.10',
      darwin: 'Install the .NET 10 SDK: brew install dotnet',
      linux: 'Install the .NET 10 SDK: https://learn.microsoft.com/dotnet/core/install/linux',
    },
  },
  kotlin: {
    tools: ['kotlinc'],
    compiles: true,
    build: ({ tool, file, q, dir, stem }) => {
      const jar = path.join(dir, `${stem}.jar`);
      return `${tool} ${q(file)} -include-runtime -d ${q(jar)} && java -jar ${q(jar)}`;
    },
    install: { win32: 'Install Kotlin: winget install JetBrains.Kotlin.Compiler', darwin: 'Install Kotlin: brew install kotlin', linux: 'Install Kotlin: sudo snap install kotlin --classic' },
  },
  php: {
    tools: ['php'],
    build: ({ tool, file, q }) => `${tool} ${q(file)}`,
    install: { win32: 'Install PHP: winget install PHP.PHP.8.4', darwin: 'Install PHP: brew install php', linux: 'Install PHP: sudo apt install php-cli' },
  },
  ruby: {
    tools: ['ruby'],
    build: ({ tool, file, q }) => `${tool} ${q(file)}`,
    install: { win32: 'Install Ruby: winget install RubyInstallerTeam.Ruby.3.3', darwin: 'Install Ruby: brew install ruby', linux: 'Install Ruby: sudo apt install ruby' },
  },
  swift: {
    tools: ['swift'],
    build: ({ tool, file, q }) => `${tool} ${q(file)}`,
    install: { win32: 'Install Swift: https://www.swift.org/install/windows/', darwin: 'Install the Xcode command line tools: xcode-select --install', linux: 'Install Swift: https://www.swift.org/install/linux/' },
  },
  dart: {
    tools: ['dart'],
    build: ({ tool, file, q }) => `${tool} run ${q(file)}`,
    install: { win32: 'Install Dart: winget install Google.DartSDK', darwin: 'Install Dart: brew install dart-sdk', linux: 'Install Dart: https://dart.dev/get-dart' },
  },
  lua: {
    tools: ['lua', 'luajit'],
    build: ({ tool, file, q }) => `${tool} ${q(file)}`,
    install: { win32: 'Install Lua: winget install DEVCOM.Lua', darwin: 'Install Lua: brew install lua', linux: 'Install Lua: sudo apt install lua5.4' },
  },
  perl: {
    tools: ['perl'],
    build: ({ tool, file, q }) => `${tool} ${q(file)}`,
    install: { win32: 'Install Perl: winget install StrawberryPerl.StrawberryPerl', darwin: 'Perl ships with macOS; or brew install perl', linux: 'Install Perl: sudo apt install perl' },
  },
  r: {
    tools: ['Rscript'],
    build: ({ tool, file, q }) => `${tool} ${q(file)}`,
    install: { win32: 'Install R: winget install RProject.R', darwin: 'Install R: brew install r', linux: 'Install R: sudo apt install r-base' },
  },
  julia: {
    tools: ['julia'],
    build: ({ tool, file, q }) => `${tool} ${q(file)}`,
    install: { win32: 'Install Julia: winget install Julialang.Juliaup', darwin: 'Install Julia: brew install juliaup', linux: 'Install Julia: https://julialang.org/install/' },
  },
  elixir: {
    tools: ['elixir'],
    build: ({ tool, file, q }) => `${tool} ${q(file)}`,
    install: { win32: 'Install Elixir: https://elixir-lang.org/install.html', darwin: 'Install Elixir: brew install elixir', linux: 'Install Elixir: sudo apt install elixir' },
  },
  scala: {
    tools: ['scala', 'scala-cli'],
    build: ({ tool, file, q }) => `${tool} run ${q(file)}`,
    install: { win32: 'Install Scala: https://www.scala-lang.org/download/', darwin: 'Install Scala: brew install scala', linux: 'Install Scala: https://www.scala-lang.org/download/' },
  },
  shell: {
    tools: ['bash', 'sh'],
    build: ({ tool, file, q }) => `${tool} ${q(file)}`,
    install: { win32: 'Install Git for Windows (includes bash): winget install Git.Git', darwin: 'bash ships with macOS', linux: 'bash ships with Linux' },
  },
  powershell: {
    tools: ['pwsh', 'powershell'],
    build: ({ tool, file, q }) => `${tool} -NoProfile -File ${q(file)}`,
    install: { win32: 'PowerShell ships with Windows; newer: winget install Microsoft.PowerShell', darwin: 'Install PowerShell: brew install powershell', linux: 'Install PowerShell: https://learn.microsoft.com/powershell/scripting/install/install-ubuntu' },
  },
};

/** Languages Run File knows how to run. */
export function runnableLanguages(): string[] {
  return Object.keys(TOOLCHAINS);
}

/**
 * Quote one argument for the terminal's shell: cmd.exe on Windows, a POSIX
 * shell elsewhere. Returns null when the value cannot be passed safely.
 */
export function quoteForShell(value: string, win: boolean): string | null {
  if (/[\r\n\0]/.test(value)) return null;
  if (win) {
    // cmd.exe expands %VAR% even inside quotes, and a quote would end the argument.
    if (/["%]/.test(value)) return null;
    return `"${value}"`;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The install command inside a hint, ready to type into a terminal: winget
 * (by exact id), Homebrew, apt or snap, or the Xcode tools. Null when the
 * hint only names a web page.
 */
export function installCommandFrom(hint: string): string | null {
  const winget = hint.match(/winget install ([\w.+-]+)/);
  if (winget) return `winget install --exact --id ${winget[1]}`;
  const other = hint.match(/(brew install [\w@.+-]+|sudo (?:apt|snap) install(?: --?[\w-]+| [\w.+-]+)+|xcode-select --install)/);
  return other ? other[1] : null;
}

/** Windows' "python.exe" in WindowsApps is a Store shortcut, not Python. */
function isStoreAlias(p: string): boolean {
  return /[\\/]WindowsApps[\\/]/i.test(p);
}

export function planRun(filePath: string, language: string, env: RunEnv): RunPlan {
  const chain = TOOLCHAINS[language];
  if (!chain) {
    return { ok: false, language, reason: 'unsupported', message: `Run File does not know how to run ${language} files yet.` };
  }
  const win = env.platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const file = p.resolve(filePath);
  const stem = p.basename(file, p.extname(file));
  const out = p.join(env.outDir, stem + EXE(win));
  const unsafe = [file, out].some((v) => quoteForShell(v, win) === null);
  if (unsafe) {
    return {
      ok: false,
      language,
      reason: 'unsafe-path',
      message: win
        ? 'Run File cannot run a file whose path contains " or %. Rename the folder or file and try again.'
        : 'Run File cannot run a file whose path contains a line break.',
    };
  }
  // Skip Windows Store shortcuts anywhere on PATH, and run the program by its
  // full path so the shell cannot pick a different one first.
  const lookup: PathEnv = { ...env, isFile: (f) => env.isFile(f) && !(win && isStoreAlias(f)) };
  let tool: string | null = null;
  let toolPath: string | null = null;
  for (const name of chain.tools) {
    const found = findOnPath(name, lookup);
    if (found) {
      tool = name;
      toolPath = found;
      break;
    }
  }
  if (!tool || !toolPath) {
    const hint = env.platform === 'darwin' ? chain.install.darwin : win ? chain.install.win32 : chain.install.linux;
    const installCommand = installCommandFrom(hint);
    return {
      ok: false,
      language,
      reason: 'missing-tool',
      // Windows: Run File reads the saved PATH each time (windowsPath.ts), so
      // a tool installed now is found without restarting Sunday.
      message: `No ${chain.tools.join(' / ')} found on PATH. ${hint}. Then ${win ? 'run the file again' : 'restart Sunday'}.`,
      ...(installCommand ? { installCommand } : {}),
    };
  }
  const q = (s: string) => quoteForShell(s, win) as string;
  const quotedTool = quoteForShell(toolPath, win);
  if (quotedTool === null) {
    return { ok: false, language, reason: 'unsafe-path', message: `Run File cannot use ${toolPath}: its path contains " or %.` };
  }
  const command = chain.build({ tool: quotedTool, file, out, q, win, dir: env.outDir, stem });
  return { ok: true, language, title: `Run: ${p.basename(file)}`, command, tool };
}
