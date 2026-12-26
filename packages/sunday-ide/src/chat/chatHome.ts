/**
 * Small pure helpers for the Sunday Chat window's home screen and sidebar
 * (tested): the greeting, how long ago a chat was used, the sidebar groups
 * and the account initials.
 */

export interface ChatListItem {
  id: string;
  title: string;
  updatedAt: string;
  pinned: boolean;
  preview: string;
}

/** "Good morning|afternoon|evening", with the account's name when there is one. */
export function greeting(at: Date, name?: string): string {
  const h = at.getHours();
  const part = h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 17 ? 'Good afternoon' : 'Good evening';
  const who = name?.replace(/\s+/g, ' ').trim();
  return who ? `${part}, ${who}` : part;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "just now", "5m ago", "3h ago", "2d ago", then a date ("Dec 23", or "Dec 23, 2025" in another year). */
export function shortWhen(iso: string, now: Date): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const mins = Math.floor((now.getTime() - t) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const d = new Date(t);
  const day = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === now.getFullYear() ? day : `${day}, ${d.getFullYear()}`;
}

/** The sidebar's groups: Pinned, then Recents, each in the given (newest first) order. */
export function groupChats<T extends Pick<ChatListItem, 'pinned'>>(chats: readonly T[]): { pinned: T[]; recent: T[] } {
  return { pinned: chats.filter((c) => c.pinned), recent: chats.filter((c) => !c.pinned) };
}

/** Up to two initials for the account badge ("Ada Lovelace" -> "AL"); "?" with no name. */
export function initials(name?: string): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  return words
    .slice(0, 2)
    .map((w) => [...w][0].toUpperCase())
    .join('');
}
