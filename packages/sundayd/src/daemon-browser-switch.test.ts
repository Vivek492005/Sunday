import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequest } from '@sunday/protocol';
import { describe, expect, it } from 'vitest';
import { BrowserdManager } from './browserd.js';
import { SundayDaemon } from './daemon.js';

const TOKEN = 'test-boot-token-browser';

function setup() {
  const manager = new BrowserdManager({ browserEnabled: false, log: () => undefined });
  let stops = 0;
  manager.stop = async () => {
    stops++;
  };
  const daemon = new SundayDaemon({ onShutdown: () => undefined, bootToken: TOKEN, browserd: manager });
  const ws = mkdtempSync(join(tmpdir(), 'ws-browser-'));
  const configure = (id: string, extra: Record<string, unknown>) =>
    daemon.handleRequest(createRequest(id, 'daemon/configure', { workspaceRoot: ws, ...extra }));
  return { manager, configure, stops: () => stops };
}

describe('daemon/configure: the agent browser switch', () => {
  it('turns the browser on with the boot token, and off again', async () => {
    const { manager, configure, stops } = setup();
    expect(manager.isBrowserEnabled()).toBe(false);
    await configure('1', { browserEnabled: true, bootToken: TOKEN });
    expect(manager.isBrowserEnabled()).toBe(true);
    await configure('2', { browserEnabled: false });
    expect(manager.isBrowserEnabled()).toBe(false);
    expect(stops()).toBe(1);
  });

  it('does not turn the browser on without the boot token, or with a wrong one', async () => {
    const { manager, configure } = setup();
    for (const extra of [{}, { bootToken: 'wrong' }]) {
      const res = await configure('1', { browserEnabled: true, ...extra });
      expect(res).toMatchObject({ ok: true });
      expect(manager.isBrowserEnabled()).toBe(false);
    }
  });

  it('leaves the switch alone when browserEnabled is not sent', async () => {
    const { manager, configure, stops } = setup();
    await configure('1', { browserEnabled: true, bootToken: TOKEN });
    await configure('2', {});
    expect(manager.isBrowserEnabled()).toBe(true);
    expect(stops()).toBe(0);
  });
});
