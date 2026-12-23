/**
 * REST Client: the last request sent from a .http file and its answer, for
 * the panel's Response view. One at a time, as in VS Code's REST Client
 * (sending another replaces it).
 */
import { useSyncExternalStore } from 'react';
import type { HttpSendResult } from '../../electron/httpClient';

export interface HttpExchange {
  id: number;
  method: string;
  url: string;
  name?: string;
  /** The .http file it came from. */
  file: string;
  sending: boolean;
  result: HttpSendResult | null;
}

let current: HttpExchange | null = null;
const listeners = new Set<() => void>();

export function currentExchange(): HttpExchange | null {
  return current;
}

export function setExchange(next: HttpExchange | null): void {
  current = next;
  for (const fn of listeners) fn();
}

export function subscribeExchange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useHttpExchange(): HttpExchange | null {
  return useSyncExternalStore(subscribeExchange, currentExchange, currentExchange);
}

/** "1.2 KB", "3.4 MB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** The body as it is best read: JSON indented, anything else as it came. */
export function prettyBody(body: string, contentType: string | undefined): { text: string; language: string } {
  const ct = (contentType ?? '').toLowerCase();
  if (/json/.test(ct) || /^\s*[[{]/.test(body)) {
    try {
      return { text: JSON.stringify(JSON.parse(body), null, 2), language: 'json' };
    } catch {
      // Not JSON after all: shown as it came.
    }
  }
  if (/html/.test(ct)) return { text: body, language: 'html' };
  if (/xml/.test(ct)) return { text: body, language: 'xml' };
  return { text: body, language: 'plaintext' };
}
