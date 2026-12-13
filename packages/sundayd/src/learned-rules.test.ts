// Self-improving agent: rules are learned from corrections and reach the
// next session's system prompt. Before this, the extractor ran only in its
// own unit tests and ~/.sunday/rules.md was never read into the prompt.
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LEARN_RULES_ENV, RuleStore, learnFromMessage } from './rule-extractor.js';
import { buildSessionSystemPrompt } from './system-prompt.js';

const savedHome = process.env.SUNDAY_HOME;
afterEach(() => {
  if (savedHome === undefined) delete process.env.SUNDAY_HOME;
  else process.env.SUNDAY_HOME = savedHome;
});

async function tempHome(): Promise<{ home: string; store: RuleStore }> {
  const home = await mkdtemp(join(tmpdir(), 'sunday-learn-'));
  return { home, store: new RuleStore({ homeDir: home }) };
}

const REPLY = 'I ran npm install to add the dependency.';
const env = {};

describe('learnFromMessage', () => {
  it('stores a correction of the previous reply as a rule', async () => {
    const { store } = await tempHome();
    const r = await learnFromMessage(store, 'No, use pnpm instead of npm.', { previousAgentAction: REPLY, project: '/p', env });
    expect(r?.rule).toMatch(/pnpm/i);
    expect(r?.project).toBe('/p');
    expect(await store.list()).toHaveLength(1);
  });

  it('learns nothing without a previous reply, from a normal message, or twice', async () => {
    const { store } = await tempHome();
    expect(await learnFromMessage(store, 'No, use pnpm instead of npm.', { env })).toBeUndefined();
    expect(await learnFromMessage(store, 'Add a README section about setup.', { previousAgentAction: REPLY, env })).toBeUndefined();
    await learnFromMessage(store, 'No, use pnpm instead of npm.', { previousAgentAction: REPLY, env });
    expect(await learnFromMessage(store, 'no — use pnpm instead of npm', { previousAgentAction: REPLY, env })).toBeUndefined();
    expect(await store.list()).toHaveLength(1);
  });

  it('never learns during eval runs or when turned off', async () => {
    const { store } = await tempHome();
    const msg = 'No, use pnpm instead of npm.';
    expect(await learnFromMessage(store, msg, { previousAgentAction: REPLY, env: { SUNDAY_EVAL: '1' } })).toBeUndefined();
    expect(await learnFromMessage(store, msg, { previousAgentAction: REPLY, env: { [LEARN_RULES_ENV]: '0' } })).toBeUndefined();
    expect(await store.list()).toHaveLength(0);
  });
});

describe('learned rules in the system prompt', () => {
  it('includes global rules and this project\'s rules, not other projects\'', async () => {
    const { home, store } = await tempHome();
    process.env.SUNDAY_HOME = home;
    const ws = join(home, 'ws');
    await mkdir(ws, { recursive: true });
    await writeFile(join(ws, 'README.md'), '# ws\n');
    await store.add('Always use pnpm instead of npm.', '');
    await store.add('Run go vet before committing.', ws);
    await store.add('Use tabs in Makefiles.', join(home, 'other-project'));

    const prompt = await buildSessionSystemPrompt({ workspaceDir: ws, userDir: home });
    expect(prompt).toContain('## Learned rules');
    expect(prompt).toContain('Always use pnpm instead of npm.');
    expect(prompt).toContain('Run go vet before committing.');
    expect(prompt).not.toContain('Use tabs in Makefiles.');
  });

  it('adds no section when nothing was learned', async () => {
    const { home } = await tempHome();
    process.env.SUNDAY_HOME = home;
    const ws = join(home, 'ws');
    await mkdir(ws, { recursive: true });
    expect(await buildSessionSystemPrompt({ workspaceDir: ws, userDir: home })).not.toContain('## Learned rules');
  });
});
