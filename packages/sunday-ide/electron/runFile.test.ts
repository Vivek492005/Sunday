import { describe, expect, it } from 'vitest';
import { installCommandFrom, planRun, quoteForShell, runnableLanguages, type RunEnv } from './runFile.js';

function winEnv(tools: string[], extra: Partial<RunEnv> = {}): RunEnv {
  const files = new Set(tools.map((t) => `C:\\tools\\${t}`.toLowerCase()));
  return {
    platform: 'win32',
    path: 'C:\\tools;relative\\dir',
    pathext: '.COM;.EXE;.BAT;.CMD',
    isFile: (p) => files.has(p.toLowerCase()),
    outDir: 'C:\\Temp\\sunday-run',
    ...extra,
  };
}

function posixEnv(tools: string[], platform: NodeJS.Platform = 'linux'): RunEnv {
  const files = new Set(tools.map((t) => `/usr/bin/${t}`));
  return { platform, path: '/usr/bin:./bin', isFile: (p) => files.has(p), outDir: '/tmp/sunday-run' };
}

describe('planRun', () => {
  it('compiles and runs C++ with g++ on Windows, output in the temp folder', () => {
    const plan = planRun('C:\\work\\main.cpp', 'cpp', winEnv(['g++.exe']));
    expect(plan).toEqual({
      ok: true,
      language: 'cpp',
      title: 'Run: main.cpp',
      tool: 'g++',
      command: '"C:\\tools\\g++.exe" "C:\\work\\main.cpp" -o "C:\\Temp\\sunday-run\\main.exe" && "C:\\Temp\\sunday-run\\main.exe"',
    });
  });

  it('falls back to clang when gcc is missing', () => {
    const plan = planRun('/w/a.c', 'c', posixEnv(['clang']));
    expect(plan.ok && plan.command).toBe("'/usr/bin/clang' '/w/a.c' -o '/tmp/sunday-run/a' && '/tmp/sunday-run/a'");
  });

  it('runs a single Java source file directly (JDK 11+)', () => {
    const plan = planRun('/w/Main.java', 'java', posixEnv(['java']));
    expect(plan.ok && plan.command).toBe("'/usr/bin/java' '/w/Main.java'");
  });

  it('covers the major interpreted languages', () => {
    const env = posixEnv(['python', 'node', 'go', 'php', 'ruby', 'dotnet']);
    expect(planRun('/w/a.py', 'python', env)).toMatchObject({ ok: true, command: "'/usr/bin/python' '/w/a.py'" });
    expect(planRun('/w/a.js', 'javascript', env)).toMatchObject({ ok: true, command: "'/usr/bin/node' '/w/a.js'" });
    expect(planRun('/w/a.ts', 'typescript', env)).toMatchObject({ ok: true, command: "'/usr/bin/node' '/w/a.ts'" });
    expect(planRun('/w/a.go', 'go', env)).toMatchObject({ ok: true, command: "'/usr/bin/go' run '/w/a.go'" });
    expect(planRun('/w/a.php', 'php', env)).toMatchObject({ ok: true, command: "'/usr/bin/php' '/w/a.php'" });
    expect(planRun('/w/a.cs', 'csharp', env)).toMatchObject({ ok: true, command: "'/usr/bin/dotnet' run '/w/a.cs'" });
  });

  it('runs the real Python even when the Store shortcut comes first on PATH', () => {
    const files = new Set(['c:\\users\\u\\appdata\\local\\microsoft\\windowsapps\\python.exe', 'c:\\python314\\python.exe']);
    const env: RunEnv = {
      platform: 'win32',
      path: 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Python314',
      pathext: '.EXE',
      isFile: (p) => files.has(p.toLowerCase()),
      outDir: 'C:\\Temp',
    };
    const plan = planRun('C:\\w\\a.py', 'python', env);
    expect(plan.ok && plan.command).toBe('"C:\\Python314\\python.exe" "C:\\w\\a.py"');
  });

  it('skips the Windows Store "python" shortcut and uses a real Python', () => {
    const files = new Set(['c:\\users\\u\\appdata\\local\\microsoft\\windowsapps\\python.exe', 'c:\\python314\\py.exe']);
    const env: RunEnv = {
      platform: 'win32',
      path: 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Python314',
      pathext: '.EXE',
      isFile: (p) => files.has(p.toLowerCase()),
      outDir: 'C:\\Temp',
    };
    const plan = planRun('C:\\w\\a.py', 'python', env);
    expect(plan.ok && plan.tool).toBe('py');
  });

  it('gives an install hint and command for the platform when no compiler is found', () => {
    const win = planRun('C:\\w\\a.cpp', 'cpp', winEnv([]));
    expect(win).toMatchObject({
      ok: false,
      reason: 'missing-tool',
      installCommand: 'winget install --exact --id BrechtSanders.WinLibs.POSIX.UCRT',
    });
    // Windows reads the saved PATH on each run: no restart needed.
    expect(!win.ok && win.message).toMatch(/g\+\+ \/ clang\+\+ \/ c\+\+.*WinLibs.*Then run the file again\.$/);
    const mac = planRun('/w/a.c', 'c', posixEnv([], 'darwin'));
    expect(!mac.ok && mac.message).toContain('xcode-select --install');
    expect(mac).toMatchObject({ installCommand: 'xcode-select --install' });
    expect(!mac.ok && mac.message).toMatch(/Then restart Sunday\.$/);
  });

  it('finds the install command in each kind of hint, or none for a web page', () => {
    expect(installCommandFrom('Install Go: winget install GoLang.Go')).toBe('winget install --exact --id GoLang.Go');
    expect(installCommandFrom('Install Go: brew install go')).toBe('brew install go');
    expect(installCommandFrom("Install gcc: sudo apt install build-essential (or your distro's gcc package)")).toBe('sudo apt install build-essential');
    expect(installCommandFrom('Install Kotlin: sudo snap install kotlin --classic')).toBe('sudo snap install kotlin --classic');
    expect(installCommandFrom('Install Rust from https://rustup.rs')).toBeNull();
    // Every Windows winget hint becomes a command.
    for (const lang of runnableLanguages()) {
      const plan = planRun('C:\\w\\a.x', lang, winEnv([]));
      if (!plan.ok && plan.reason === 'missing-tool' && /winget install/.test(plan.message)) {
        expect(plan.installCommand, lang).toMatch(/^winget install --exact --id [\w.+-]+$/);
      }
    }
  });

  it('ignores relative PATH entries (an opened project cannot supply the compiler)', () => {
    const env = posixEnv([]);
    env.isFile = (p) => p === 'bin/gcc' || p === './bin/gcc';
    expect(planRun('/w/a.c', 'c', env)).toMatchObject({ ok: false, reason: 'missing-tool' });
  });

  it('refuses paths cmd.exe would expand or split', () => {
    expect(planRun('C:\\100%\\a.py', 'python', winEnv(['python.exe']))).toMatchObject({ ok: false, reason: 'unsafe-path' });
    expect(planRun('C:\\a"b\\a.py', 'python', winEnv(['python.exe']))).toMatchObject({ ok: false, reason: 'unsafe-path' });
  });

  it('says so for a language it cannot run', () => {
    expect(planRun('/w/a.md', 'markdown', posixEnv([]))).toMatchObject({ ok: false, reason: 'unsupported' });
  });

  it('knows the major languages', () => {
    for (const l of ['c', 'cpp', 'java', 'python', 'javascript', 'typescript', 'go', 'rust', 'csharp', 'kotlin', 'php', 'ruby']) {
      expect(runnableLanguages()).toContain(l);
    }
  });
});

describe('quoteForShell', () => {
  it('quotes for a POSIX shell so $, ` and spaces stay literal', () => {
    expect(quoteForShell("/w/it's $HOME `x`", false)).toBe(`'/w/it'\\''s $HOME \`x\`'`);
  });
  it('double-quotes for cmd.exe and refuses % and "', () => {
    expect(quoteForShell('C:\\My Files\\a&b.py', true)).toBe('"C:\\My Files\\a&b.py"');
    expect(quoteForShell('C:\\%PATH%\\a.py', true)).toBeNull();
  });
  it('refuses line breaks everywhere', () => {
    expect(quoteForShell('a\nb', false)).toBeNull();
  });
});
