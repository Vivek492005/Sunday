import { describe, expect, it } from 'vitest';
import type { ProgressOut } from '../../services/streakService';
import { newProgressNotices, noticesAllowed } from './progressRules';

function snap(over: Partial<ProgressOut> = {}): ProgressOut {
  return {
    today: '2026-12-17',
    quests: [
      { id: 'commit-1', level: 'easy', title: 'Make a commit', xp: 20, done: false, progress: [{ metric: 'commits', have: 0, need: 1 }] },
      { id: 'tests-2', level: 'medium', title: 'Pass your tests twice', xp: 30, done: false, progress: [{ metric: 'testsRun', have: 0, need: 2 }] },
    ],
    xpToday: 0,
    xpTotal: 0,
    achievements: [
      { id: 'first-commit', tier: 'starter', title: 'First commit', description: 'Commit from Sunday', earnedOn: null, have: 0, need: 1 },
    ],
    agentUsedThisSession: true,
    ...over,
  };
}

describe('newProgressNotices', () => {
  it('announces nothing for the first snapshot, even if things are already done', () => {
    const done = snap({ quests: snap().quests.map((q) => ({ ...q, done: true })) });
    expect(newProgressNotices(null, done)).toEqual([]);
  });

  it('announces a quest that became done and a badge that became earned', () => {
    const before = snap();
    const after = snap({
      quests: [{ ...before.quests[0]!, done: true }, before.quests[1]!],
      achievements: [{ ...before.achievements[0]!, earnedOn: '2026-12-17', have: 1 }],
    });
    expect(newProgressNotices(before, after)).toEqual([
      { key: 'quest:2026-12-17:commit-1', kind: 'quest', text: 'Quest done: Make a commit. +20 XP' },
      { key: 'badge:first-commit', kind: 'badge', text: 'Badge earned: First commit. Commit from Sunday.' },
    ]);
  });

  it('does not repeat what was already done', () => {
    const done = snap({ quests: [{ ...snap().quests[0]!, done: true }, snap().quests[1]!] });
    expect(newProgressNotices(done, done)).toEqual([]);
  });

  it('treats quests on a new day as new', () => {
    const yesterday = snap({ today: '2026-12-16', quests: [{ ...snap().quests[0]!, done: true }, snap().quests[1]!] });
    const today = snap({ quests: [{ ...snap().quests[0]!, done: true }, snap().quests[1]!] });
    expect(newProgressNotices(yesterday, today).map((n) => n.key)).toEqual(['quest:2026-12-17:commit-1']);
  });
});

describe('noticesAllowed', () => {
  it('stays quiet until the agent is used this session, and when turned off', () => {
    expect(noticesAllowed(snap({ agentUsedThisSession: false }), true)).toBe(false);
    expect(noticesAllowed(snap(), false)).toBe(false);
    expect(noticesAllowed(snap(), true)).toBe(true);
    expect(noticesAllowed(snap(), undefined)).toBe(true);
  });
});
