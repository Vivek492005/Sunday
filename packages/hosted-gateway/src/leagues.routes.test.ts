// Route tests for the opt-in leagues and squads (E.4): Sunday session
// required, nothing stored before joining, and only a display name and
// weekly XP kept after.
import { createHmac } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { HostedGatewayConfig } from './config.js';
import { HostedGatewayServer } from './server.js';

const SESSION_SECRET = 'test-session-secret-not-for-production';

function baseConfig(): HostedGatewayConfig {
  return {
    port: 0,
    host: '127.0.0.1',
    keys: [{ id: 'tester', secret: 'test-secret-1' }],
    requestsPerMinute: 1000,
    tokensPerMinute: 1_000_000,
    maxBodyBytes: 64 * 1024,
    maxMessages: 50,
    maxMessageChars: 10_000,
    maxTokensCap: 256,
    allowedModels: [],
    allowAnyModel: true,
    ipAllowlist: [],
    auditLog: '/dev/null',
    upstreamTimeoutMs: 10_000,
    socialAuth: false,
    oauthProviders: ['github'],
    dailyQuota: 200,
    sessionSecret: SESSION_SECRET,
  };
}

/** Mint a Sunday session JWT exactly the way AccountsService does. */
function sessionToken(userId: string): string {
  const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64url');
  const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const p = b64(JSON.stringify({ sub: userId, iat: now, exp: now + 3600 }));
  const sig = createHmac('sha256', SESSION_SECRET).update(`${h}.${p}`, 'utf8').digest('base64url');
  return `${h}.${p}.${sig}`;
}

const servers: HostedGatewayServer[] = [];
const tmpDirs: string[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close().catch(() => undefined);
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function startServer(): Promise<{ base: string; dataDir: string }> {
  const dataDir = mkdtempSync(join(tmpdir(), 'sunday-league-route-'));
  tmpDirs.push(dataDir);
  // The server loads plans.json from its data folder at startup.
  const seed = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'plans.json');
  if (existsSync(seed)) copyFileSync(seed, join(dataDir, 'plans.json'));
  const server = new HostedGatewayServer(baseConfig(), { dataDir });
  await server.listen();
  servers.push(server);
  const a = server.address();
  return { base: `http://${a.host}:${a.port}`, dataDir };
}

async function req(
  base: string,
  path: string,
  opts: { method?: string; token?: string; body?: unknown; rawBody?: string } = {},
): Promise<{ status: number; json: any; text: string }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.token !== undefined) headers['authorization'] = `Bearer ${opts.token}`;
  const res = await fetch(`${base}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.rawBody ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* leave null */
  }
  return { status: res.status, json, text };
}

describe('/leagues and /squads', () => {
  it('need a Sunday session: no token and a gateway API key are refused, and nothing is stored', async () => {
    const { base, dataDir } = await startServer();
    expect((await req(base, '/leagues/me')).status).toBe(401);
    expect((await req(base, '/leagues/join', { method: 'POST', token: 'test-secret-1', body: { name: 'Ann' } })).status).toBe(401);
    expect(existsSync(join(dataDir, 'leagues.json'))).toBe(false);
  });

  it('join, report XP, see the group, make and join a squad, then leave: only the name and XP are kept', async () => {
    const { base, dataDir } = await startServer();
    const ann = sessionToken('user-ann');
    const ben = sessionToken('user-ben');
    expect((await req(base, '/leagues/me', { token: ann })).json).toEqual({ joined: false });
    const joined = await req(base, '/leagues/join', { method: 'POST', token: ann, body: { name: 'Ann' } });
    expect(joined.status).toBe(200);
    expect(joined.json).toMatchObject({ joined: true, name: 'Ann', tier: { index: 0, name: 'Bronze' }, xp: 0 });
    const week = joined.json.week as string;
    await req(base, '/leagues/join', { method: 'POST', token: ben, body: { name: 'Ben' } });
    const xp = await req(base, '/leagues/xp', { method: 'POST', token: ann, body: { week, xp: 140 } });
    expect(xp.json.group).toEqual([
      { name: 'Ann', xp: 140, you: true },
      { name: 'Ben', xp: 0, you: false },
    ]);
    const squad = await req(base, '/squads/create', { method: 'POST', token: ann, body: { name: 'Pair' } });
    const code = squad.json.squad.code as string;
    const benIn = await req(base, '/squads/join', { method: 'POST', token: ben, body: { code } });
    expect(benIn.json.squad).toMatchObject({ name: 'Pair', members: ['Ann', 'Ben'], weekXp: 140, goal: 600, celebrations: ['Ann passed 100 XP this week'] });
    const onDisk = JSON.parse(readFileSync(join(dataDir, 'leagues.json'), 'utf8'));
    expect(Object.keys(onDisk.members['user-ann']).sort()).toEqual(['name', 'order', 'squad', 'tier', 'week', 'xp']);
    expect(JSON.stringify(onDisk)).not.toMatch(/@|email|token/i);
    expect((await req(base, '/leagues/leave', { method: 'POST', token: ann })).json).toEqual({ joined: false });
    expect((await req(base, '/leagues/me', { token: ann })).json).toEqual({ joined: false });
    expect((await req(base, '/leagues/me', { token: ben })).json.squad.members).toEqual(['Ben']);
  });

  it('turns bad input into clear errors', async () => {
    const { base } = await startServer();
    const ann = sessionToken('user-ann');
    expect((await req(base, '/leagues/xp', { method: 'POST', token: ann, body: { week: 'x', xp: 1 } })).json.error.code).toBe('not_in_league');
    expect((await req(base, '/leagues/join', { method: 'POST', token: ann, body: { name: 'me@example.com' } })).status).toBe(400);
    await req(base, '/leagues/join', { method: 'POST', token: ann, body: { name: 'Ann' } });
    expect((await req(base, '/leagues/xp', { method: 'POST', token: ann, body: { week: '2000-01-03', xp: 1 } })).status).toBe(409);
    expect((await req(base, '/squads/join', { method: 'POST', token: ann, body: { code: 'nope' } })).status).toBe(404);
    expect((await req(base, '/leagues/join', { token: ann })).status).toBe(405);
  });
});
