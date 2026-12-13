// proactive/log and proactive/history: the extension records checks and
// offers here; the daemon only stores and reads them.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProactiveEngine, registerProactiveMethods } from './proactive.js';

async function setup() {
  const home = await mkdtemp(join(tmpdir(), 'sunday-proactive-'));
  const methods = new Map<string, (p: unknown) => Promise<unknown>>();
  registerProactiveMethods((name, h) => methods.set(name, h), new ProactiveEngine({ homeDir: home }));
  return methods;
}

describe('proactive daemon methods', () => {
  it('records actions and reads them back newest first', async () => {
    const m = await setup();
    await m.get('proactive/log')!({ kind: 'typecheck', target: 'src/a.ts', summary: '1 error' });
    await m.get('proactive/log')!({ kind: 'suggestion', target: '2 files', summary: 'Offered to look into 3 errors' });
    const { actions } = (await m.get('proactive/history')!({})) as { actions: Array<{ kind: string }> };
    expect(actions.map((a) => a.kind)).toEqual(['suggestion', 'typecheck']);
    const limited = (await m.get('proactive/history')!({ limit: 1 })) as { actions: unknown[] };
    expect(limited.actions).toHaveLength(1);
  });

  it('rejects unknown kinds and empty summaries', async () => {
    const m = await setup();
    await expect(m.get('proactive/log')!({ kind: 'delete-files', target: 'x', summary: 'y' })).rejects.toThrow();
    await expect(m.get('proactive/log')!({ kind: 'lint', target: 'x', summary: '' })).rejects.toThrow();
  });
});
