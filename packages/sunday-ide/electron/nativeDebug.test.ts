import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  cargoPackageName,
  debuggerOrder,
  findNativeDebugger,
  GDB_ARGS,
  gdbMajor,
  nativeLanguageOf,
  nativeLaunchArgs,
  nativeStartFailure,
  planDebugBuild,
  STATUS_DLL_NOT_FOUND,
  type DebuggerLookup,
  pathOverride,
  withEnv,
  runBuildStep,
} from './nativeDebug.js';

/** A PATH made of the given files (forward slashes; posix lookups). */
function posixEnv(files: string[], extra: Partial<DebuggerLookup> = {}): DebuggerLookup {
  const set = new Set(files);
  return {
    platform: 'linux',
    path: '/usr/bin:/opt/llvm/bin',
    isFile: (f) => set.has(f),
    gdbVersion: async () => 'GNU gdb (GDB) 15.1',
    ...extra,
  };
}

function winEnv(files: string[], extra: Partial<DebuggerLookup> = {}): DebuggerLookup {
  const set = new Set(files.map((f) => f.toLowerCase()));
  return {
    platform: 'win32',
    path: 'C:\\mingw64\\bin;C:\\Program Files\\LLVM\\bin',
    pathext: '.COM;.EXE;.BAT;.CMD',
    isFile: (f) => set.has(f.toLowerCase()),
    gdbVersion: async () => 'GNU gdb (GDB) 17.1',
    ...extra,
  };
}

describe('nativeLanguageOf', () => {
  it('knows C, C++, Rust and Go sources and nothing else', () => {
    expect(nativeLanguageOf('/w/main.c')).toBe('c');
    for (const f of ['a.cc', 'a.cpp', 'a.CXX', 'a.c++']) expect(nativeLanguageOf(f), f).toBe('cpp');
    expect(nativeLanguageOf('src/main.rs')).toBe('rust');
    expect(nativeLanguageOf('main.go')).toBe('go');
    for (const f of ['a.h', 'a.py', 'a.js', 'Makefile', 'a.out']) expect(nativeLanguageOf(f), f).toBeNull();
  });
});

describe('gdbMajor', () => {
  it('reads the version from the forms distributions print', () => {
    expect(gdbMajor('GNU gdb (GDB) 17.1\nCopyright (C) 2025')).toBe(17);
    expect(gdbMajor('GNU gdb (Ubuntu 15.0.50.20240403-0ubuntu1) 15.0.50.20240403-git')).toBe(15);
    expect(gdbMajor('GNU gdb (GDB) Red Hat Enterprise Linux 14.2-1.el9')).toBe(14);
    expect(gdbMajor('GNU gdb (GDB) 7.6.1')).toBe(7);
  });
  it('is null for anything that is not gdb', () => {
    expect(gdbMajor(null)).toBeNull();
    expect(gdbMajor('')).toBeNull();
    expect(gdbMajor('lldb version 18.1.8')).toBeNull();
  });
});

describe('debuggerOrder', () => {
  it('prefers gdb on Linux and Windows, lldb-dap on macOS and for Rust on Windows (PDB)', () => {
    expect(debuggerOrder('c', 'linux')).toEqual(['gdb', 'lldb-dap']);
    expect(debuggerOrder('cpp', 'win32')).toEqual(['gdb', 'lldb-dap']);
    expect(debuggerOrder('rust', 'win32')).toEqual(['lldb-dap', 'gdb']);
    expect(debuggerOrder('rust', 'linux')).toEqual(['gdb', 'lldb-dap']);
    expect(debuggerOrder('c', 'darwin')).toEqual(['lldb-dap', 'gdb']);
    expect(debuggerOrder('go', 'win32')).toEqual(['dlv']);
  });
});

describe('findNativeDebugger', () => {
  it('uses gdb 14+ as a quiet debug adapter', async () => {
    const r = await findNativeDebugger('c', posixEnv(['/usr/bin/gdb']));
    expect(r).toEqual({ ok: true, debugger: { kind: 'gdb', command: '/usr/bin/gdb', args: GDB_ARGS, transport: 'stdio' } });
    expect(GDB_ARGS.slice(0, 3)).toEqual(['-q', '-i', 'dap']);
  });

  it('skips a gdb older than 14 and falls back to lldb-dap', async () => {
    const r = await findNativeDebugger('c', posixEnv(['/usr/bin/gdb', '/opt/llvm/bin/lldb-dap'], { gdbVersion: async () => 'GNU gdb (GDB) 12.1' }));
    expect(r).toMatchObject({ ok: true, debugger: { kind: 'lldb-dap', command: '/opt/llvm/bin/lldb-dap' } });
  });

  it('says the gdb found is too old when nothing else is there', async () => {
    const r = await findNativeDebugger('cpp', winEnv(['C:\\mingw64\\bin\\gdb.exe'], { gdbVersion: async () => 'GNU gdb (GDB) 7.6.1' }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('gdb 7 was found');
      expect(r.error).toContain('14 or newer');
      expect(r.error).toContain('winget install BrechtSanders.WinLibs.POSIX.UCRT');
    }
  });

  it('finds lldb-dap through xcrun on macOS (Xcode keeps it off PATH)', async () => {
    const asked: string[] = [];
    const r = await findNativeDebugger('rust', {
      ...posixEnv([]),
      platform: 'darwin',
      xcrunFind: async (t) => {
        asked.push(t);
        return '/Applications/Xcode.app/Contents/Developer/usr/bin/lldb-dap';
      },
    });
    expect(asked).toEqual(['lldb-dap']);
    expect(r).toMatchObject({ ok: true, debugger: { kind: 'lldb-dap', transport: 'stdio' } });
  });

  it('accepts the old lldb-vscode name', async () => {
    const r = await findNativeDebugger('c', posixEnv(['/usr/bin/lldb-vscode']));
    expect(r).toMatchObject({ ok: true, debugger: { kind: 'lldb-dap', command: '/usr/bin/lldb-vscode' } });
  });

  it('finds Delve on PATH or in GOPATH/bin, as a TCP adapter', async () => {
    const onPath = await findNativeDebugger('go', posixEnv(['/usr/bin/dlv']));
    expect(onPath).toEqual({ ok: true, debugger: { kind: 'dlv', command: '/usr/bin/dlv', args: ['dap', '--listen=127.0.0.1:0'], transport: 'tcp' } });
    const inGoBin = await findNativeDebugger('go', winEnv(['C:\\Users\\me\\go\\bin\\dlv.exe'], { goBinDirs: ['C:\\Users\\me\\go\\bin'] }));
    expect(inGoBin).toMatchObject({ ok: true, debugger: { command: 'C:\\Users\\me\\go\\bin\\dlv.exe' } });
  });

  it('names what to install when nothing is found', async () => {
    const go = await findNativeDebugger('go', posixEnv([]));
    expect(go).toMatchObject({ ok: false });
    if (!go.ok) expect(go.error).toContain('go install github.com/go-delve/delve/cmd/dlv@latest');
    const c = await findNativeDebugger('c', posixEnv([]));
    if (!c.ok) expect(c.error).toContain('sudo apt install gdb');
    const rustWin = await findNativeDebugger('rust', winEnv([]));
    if (!rustWin.ok) expect(rustWin.error).toContain('winget install LLVM.LLVM');
    expect(c.ok || rustWin.ok).toBe(false);
  });
});

describe('cargoPackageName', () => {
  it('reads [package] name and ignores other tables', () => {
    const toml = '[workspace]\nname = "nope"\n\n[package]\nname = "hello-cli" # the binary\nversion = "0.1.0"\n\n[dependencies]\nname = "x"\n';
    expect(cargoPackageName(toml)).toBe('hello-cli');
    expect(cargoPackageName('[dependencies]\nserde = "1"\n')).toBeNull();
  });
});

describe('planDebugBuild', () => {
  const build = (files: string[], extra: Record<string, string> = {}, platform: NodeJS.Platform = 'linux') => ({
    platform,
    path: platform === 'win32' ? 'C:\\mingw64\\bin' : '/usr/bin',
    pathext: '.EXE',
    outDir: platform === 'win32' ? 'C:\\Temp\\sunday-run' : '/tmp/sunday-run',
    isFile: (f: string) => files.includes(f),
    readFile: (f: string) => extra[f] ?? null,
  });

  it('compiles C with debug info and no optimisation, into the temp folder', () => {
    const r = planDebugBuild('/w/src/main.c', 'c', 'gdb', build(['/usr/bin/gcc', '/usr/bin/clang']));
    expect(r).toEqual({
      ok: true,
      build: { command: '/usr/bin/gcc', args: ['-g', '-O0', '/w/src/main.c', '-o', '/tmp/sunday-run/main-debug'], cwd: '/w/src' },
      program: '/tmp/sunday-run/main-debug',
      cwd: '/w/src',
    });
  });

  it('picks the compiler that matches the debugger', () => {
    const r = planDebugBuild('/w/a.cpp', 'cpp', 'lldb-dap', build(['/usr/bin/g++', '/usr/bin/clang++']));
    expect(r).toMatchObject({ ok: true, build: { command: '/usr/bin/clang++' } });
  });

  it('compiles the file by its real path, which breakpoints are sent with (macOS: /var is /private/var)', () => {
    const env = { ...build(['/usr/bin/clang']), realpath: (f: string) => f.replace(/^\/var\//, '/private/var/') };
    const r = planDebugBuild('/var/folders/x/a.c', 'c', 'lldb-dap', env);
    expect(r).toMatchObject({ ok: true, build: { args: ['-g', '-O0', '/private/var/folders/x/a.c', '-o', '/tmp/sunday-run/a-debug'], cwd: '/private/var/folders/x' } });
    const missing = planDebugBuild('/w/gone.c', 'c', 'gdb', { ...build(['/usr/bin/gcc']), realpath: () => { throw new Error('ENOENT'); } });
    expect(missing).toMatchObject({ ok: true, build: { args: ['-g', '-O0', '/w/gone.c', '-o', '/tmp/sunday-run/gone-debug'] } });
  });

  it('adds .exe on Windows', () => {
    const r = planDebugBuild('C:\\w\\a.c', 'c', 'gdb', build(['C:\\mingw64\\bin\\gcc.exe'], {}, 'win32'));
    expect(r).toMatchObject({ ok: true, program: 'C:\\Temp\\sunday-run\\a-debug.exe' });
  });

  it('builds a Cargo package with cargo and debugs target/debug/<package name>', () => {
    const r = planDebugBuild('/w/crate/src/main.rs', 'rust', 'lldb-dap', build(['/w/crate/Cargo.toml', '/usr/bin/cargo', '/usr/bin/rustc'], { '/w/crate/Cargo.toml': '[package]\nname = "hello-cli"\n' }));
    expect(r).toEqual({ ok: true, build: { command: '/usr/bin/cargo', args: ['build'], cwd: '/w/crate' }, program: '/w/crate/target/debug/hello-cli', cwd: '/w/crate' });
  });

  it('compiles a lone .rs file with rustc -g', () => {
    const r = planDebugBuild('/w/one.rs', 'rust', 'gdb', build(['/usr/bin/rustc']));
    expect(r).toMatchObject({ ok: true, build: { command: '/usr/bin/rustc', args: ['-g', '-C', 'opt-level=0', '/w/one.rs', '-o', '/tmp/sunday-run/one-debug'] } });
  });

  it('lets Delve build Go: the package folder inside a module, else the file', () => {
    expect(planDebugBuild('/w/mod/cmd/main.go', 'go', 'dlv', build(['/w/mod/go.mod']))).toEqual({ ok: true, build: null, program: '/w/mod/cmd', cwd: '/w/mod/cmd' });
    expect(planDebugBuild('/w/one.go', 'go', 'dlv', build([]))).toEqual({ ok: true, build: null, program: '/w/one.go', cwd: '/w' });
  });

  it('says what is missing', () => {
    const c = planDebugBuild('/w/a.c', 'c', 'gdb', build([]));
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.error).toContain('gcc, clang, cc');
    const rs = planDebugBuild('/w/a.rs', 'rust', 'gdb', build([]));
    if (!rs.ok) expect(rs.error).toContain('rustup.rs');
    const noName = planDebugBuild('/w/c/src/main.rs', 'rust', 'gdb', build(['/w/c/Cargo.toml', '/usr/bin/cargo'], { '/w/c/Cargo.toml': '[workspace]\n' }));
    expect(noName).toMatchObject({ ok: false });
  });
});

describe('nativeLaunchArgs', () => {
  it('gives each debugger the arguments it understands', () => {
    expect(nativeLaunchArgs('gdb', '/p', '/w', ['x'])).toMatchObject({ program: '/p', cwd: '/w', args: ['x'], stopAtBeginningOfMainSubprogram: false });
    expect(nativeLaunchArgs('lldb-dap', '/p', '/w', [])).toMatchObject({ program: '/p', stopOnEntry: false });
    expect(nativeLaunchArgs('dlv', '/w/mod', '/w', [])).toMatchObject({ mode: 'debug', program: '/w/mod', outputMode: 'remote' });
  });
});

describe('nativeStartFailure', () => {
  it('explains the missing-DLL exit of lldb-dap on Windows', () => {
    expect(nativeStartFailure('lldb-dap', STATUS_DLL_NOT_FOUND, '')).toContain('a DLL it needs is missing');
  });
  it('quotes the first stderr line otherwise', () => {
    expect(nativeStartFailure('gdb', 1, '\nInterpreter `dap\' unrecognized\nmore')).toBe("gdb stopped before debugging started (exit code 1): Interpreter `dap' unrecognized");
    expect(nativeStartFailure('dlv', null, '')).toBe('dlv stopped before debugging started.');
  });
});

describe('pathOverride and withEnv', () => {
  it('gives the child one PATH, whatever case Windows used', () => {
    const env = { Path: 'C:\\old', HOME: 'C:\\Users\\me' };
    const changes = pathOverride(env, 'C:\\new;C:\\old');
    expect(changes).toEqual({ Path: null, PATH: 'C:\\new;C:\\old' });
    expect(withEnv(env, changes)).toEqual({ HOME: 'C:\\Users\\me', PATH: 'C:\\new;C:\\old' });
    expect(pathOverride({ PATH: '/usr/bin' }, '/opt/bin:/usr/bin')).toEqual({ PATH: '/opt/bin:/usr/bin' });
  });

  it('removes variables set to null', () => {
    expect(withEnv({ A: '1', ELECTRON_RUN_AS_NODE: '1' }, { ELECTRON_RUN_AS_NODE: null, B: '2' })).toEqual({ A: '1', B: '2' });
  });
});

describe('runBuildStep', () => {
  const step = { command: 'C:\\mingw64\\bin\\gcc.exe', args: ['-g', '-O0', 'C:\\My Code\\a.c', '-o', 'C:\\Temp\\a-debug.exe'], cwd: 'C:\\My Code' };

  function fakeChild(behave: { out?: string; err?: string; code?: number | null; hang?: boolean; fail?: string }) {
    const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; kill: () => void; killed?: boolean };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {
      child.killed = true;
      setImmediate(() => child.emit('close', null));
    };
    setImmediate(() => {
      if (behave.fail) return child.emit('error', new Error(behave.fail));
      if (behave.out) child.stdout.emit('data', Buffer.from(behave.out));
      if (behave.err) child.stderr.emit('data', Buffer.from(behave.err));
      if (!behave.hang) child.emit('close', behave.code ?? 0);
    });
    return child;
  }

  it('shows the command, streams the output and returns the exit code', async () => {
    const seen: Array<[string, string]> = [];
    let spawned: unknown[] = [];
    const r = await runBuildStep(step, { PATH: 'C:\\mingw64\\bin' }, (t, s) => seen.push([s, t]), (c, a, o) => {
      spawned = [c, a, o.cwd, o.env.PATH, o.windowsHide];
      return fakeChild({ err: "a.c:3: error: expected ';'\n", code: 1 }) as never;
    });
    expect(r).toEqual({ code: 1 });
    expect(spawned).toEqual([step.command, step.args, 'C:\\My Code', 'C:\\mingw64\\bin', true]);
    expect(seen[0]).toEqual(['console', '> C:\\mingw64\\bin\\gcc.exe -g -O0 "C:\\My Code\\a.c" -o C:\\Temp\\a-debug.exe\n']);
    expect(seen[1]).toEqual(['stderr', "a.c:3: error: expected ';'\n"]);
  });

  it('turns a compiler that cannot start into an error, not a throw', async () => {
    const r = await runBuildStep(step, {}, () => undefined, () => fakeChild({ fail: 'spawn ENOENT' }) as never);
    expect(r).toEqual({ code: null, error: 'could not start gcc.exe: spawn ENOENT' });
    const thrown = await runBuildStep(step, {}, () => undefined, () => {
      throw new Error('EACCES');
    });
    expect(thrown.code).toBeNull();
    expect(thrown.error).toMatch(/EACCES/);
  });

  it('stops a build that runs too long', async () => {
    let child: ReturnType<typeof fakeChild> | undefined;
    const r = await runBuildStep(step, {}, () => undefined, () => (child = fakeChild({ hang: true })) as never, 50);
    expect(child?.killed).toBe(true);
    expect(r.code).toBeNull();
    expect(r.error).toMatch(/took longer/);
  });
});
