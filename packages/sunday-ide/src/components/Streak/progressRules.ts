/**
 * What a quest or badge notice says, and when one may show. Pure, so the
 * two-mode rule from the engagement plan is unit-tested: notices only after
 * the agent has been used this session, never at startup, and never for
 * something that was already done.
 */
import type { ProgressOut } from '../../services/streakService';

export interface ProgressNoticeItem {
  key: string;
  kind: 'quest' | 'badge';
  text: string;
}

/** Quests finished and badges earned between two snapshots. */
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
  return out;
}

/** Passive mode (no agent use yet this session) and the setting both silence notices. */
export function noticesAllowed(next: ProgressOut, settingOn: boolean | undefined): boolean {
  return settingOn !== false && next.agentUsedThisSession;
}
