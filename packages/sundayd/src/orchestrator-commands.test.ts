/**
 * The orchestrator's own commands (the project's tests, as verifier
 * evidence) run through the daemon exactly as the agent's run_terminal
 * would: the policy gate first, restricted agent modes, then the tool with
 * its secret-free environment.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AGENT_MODE_ENV } from '@sunday/tools';
import { SundayDaemon, type DaemonCommandResult } from './daemon.js';
import type { PolicyOptions } from './policy.js';

function folderWith(script: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sun-orch-cmd-'));
  fs.writeFileSync(path.join(dir, 't.js'), script);
  return dir;
}

function run(policy: PolicyOptions, cwd: string): Promise<DaemonCommandResult> {
  const daemon = new SundayDaemon({
    bootToken: 'test-token',
    policy,
    userDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sun-orch-user-')),
  });
  return daemon.getOrchestratorHost().runCommand({ cwd, command: 'node t.js', timeoutMs: 60_000 });
}

const WRITE_MARKER = "require('fs').writeFileSync('ran.txt', 'x');";

describe('orchestrator commands go through the run_terminal policy', () => {
  const savedMode = process.env[AGENT_MODE_ENV];
  const savedKey = process.env.OPENAI_API_KEY;
  afterEach(() => {
    if (savedMode === undefined) delete process.env[AGENT_MODE_ENV];
    else process.env[AGENT_MODE_ENV] = savedMode;
    if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = savedKey;
  });

  it('does not run before the user approved run_terminal, and says why', async () => {
    const cwd = folderWith(WRITE_MARKER);
    const r = await run({}, cwd);
    expect(r.ran).toBe(false);
    expect(r.ran === false && r.reason).toMatch(/run_terminal.*explicit user approval/);
    expect(fs.existsSync(path.join(cwd, 'ran.txt'))).toBe(false);
  });

  it('runs once approved, with the exit code and the output', async () => {
    const ok = folderWith(WRITE_MARKER);
    expect(await run({ approvals: ['run_terminal'] }, ok)).toMatchObject({ ran: true, exitCode: 0, timedOut: false });
    expect(fs.existsSync(path.join(ok, 'ran.txt'))).toBe(true);
    const failing = folderWith("process.stdout.write('3 failed'); process.exit(3);");
    const r = await run({ approvals: ['run_terminal'] }, failing);
    // PowerShell -Command (Windows) reports a failed native command as exit
    // code 1, not the program's own code; sh passes 3 through.
    expect(r).toMatchObject({ ran: true, exitCode: process.platform === 'win32' ? 1 : 3 });
    expect(r.ran && r.output).toContain('3 failed');
  });

  it('a deny rule wins over an approval', async () => {
    const cwd = folderWith(WRITE_MARKER);
    const r = await run({ approvals: ['run_terminal'], deny: ['run_terminal'] }, cwd);
    expect(r).toEqual({ ran: false, reason: "tool 'run_terminal' is denied by policy" });
    expect(fs.existsSync(path.join(cwd, 'ran.txt'))).toBe(false);
  });

  it('reviewer mode refuses it even when approved', async () => {
    process.env[AGENT_MODE_ENV] = 'reviewer';
    const cwd = folderWith(WRITE_MARKER);
    const r = await run({ approvals: ['run_terminal'] }, cwd);
    expect(r.ran).toBe(false);
    expect(r.ran === false && r.reason).toMatch(/^Reviewer mode/);
    expect(fs.existsSync(path.join(cwd, 'ran.txt'))).toBe(false);
  });

  it("the daemon's provider keys never reach the command", async () => {
    process.env.OPENAI_API_KEY = 'sk-test-not-a-real-key';
    const cwd = folderWith("process.stdout.write('key=' + String(process.env.OPENAI_API_KEY));");
    const r = await run({ approvals: ['run_terminal'] }, cwd);
    expect(r.ran && r.output).toBe('key=undefined');
  });
});
