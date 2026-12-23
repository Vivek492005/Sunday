/**
 * What a quest, badge or rank notice says, and when one may show. Pure, so the
 * two-mode rule from the engagement plan is unit-tested: notices only after
 * the agent has been used this session, never at startup, and never for
 * something that was already done.
 */
import type { ProgressOut } from '../../services/streakService';

export interface ProgressNoticeItem {
  key: string;
  kind: 'quest' | 'badge' | 'rank';
  text: string;
}

/** Quests finished, badges earned and a rank reached between two snapshots. */
export function newProgressNotices(prev: ProgressOut | null, next: ProgressOut): ProgressNoticeItem[] {
  // The first snapshot is the baseline: nothing is announced at startup.
  if (!prev) return [];
  const out: ProgressNoticeItem[] = [];
  // A new day starts with fresh quests, so none of them was done before.
  const doneBefore = new Set(prev.today === next.today ? prev.quests.filter((q) => q.done).map((q) => q.id) : []);
  for (const q of next.quests) {
    if (q.done && !doneBefore.has(q.id)) {
      out.push({ key: `quest:${next.today}:${q.id}`, kind: 'quest', text: `Quest done: ${q.title}. +${q.xp} XP` });
    }
  }
  const earnedBefore = new Set(prev.achievements.filter((a) => a.earnedOn).map((a) => a.id));
  for (const a of next.achievements) {
    if (a.earnedOn && !earnedBefore.has(a.id)) {
      out.push({ key: `badge:${a.id}`, kind: 'badge', text: `Badge earned: ${a.title}. ${a.description}.` });
    }
  }
  // Only a rank gained: dropping one after a long break is never announced.
  if (next.rank.rank.index > prev.rank.rank.index) {
    const up = next.rank;
    const after = up.next ? ` ${up.toNext} points to ${up.next.title}.` : '';
    out.push({ key: `rank:${up.rank.id}`, kind: 'rank', text: `Rank up: ${up.rank.title}.${after}` });
  }
  return out;
}

/** Passive mode (no agent use yet this session) and the setting both silence notices. */
export function noticesAllowed(next: ProgressOut, settingOn: boolean | undefined): boolean {
  return settingOn !== false && next.agentUsedThisSession;
}
