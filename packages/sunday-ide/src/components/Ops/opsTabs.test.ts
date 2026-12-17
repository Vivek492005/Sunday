import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPS_TABS, OPS_TAB_EVENT, requestOpsTab, takePendingOpsTab } from './opsTabs';

describe('opsTabs', () => {
  // Tests run in Node: give the module a window to send its event on.
  beforeEach(() => vi.stubGlobal('window', new EventTarget()));
  afterEach(() => vi.unstubAllGlobals());

  it('lists each tab once, with no shortcut text in the labels', () => {
    const ids = OPS_TABS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of OPS_TABS) expect(t.label).not.toMatch(/\bF\d+\b|\(/);
  });

  it('keeps a request until the view takes it, then forgets it', () => {
    requestOpsTab('security');
    expect(takePendingOpsTab()).toBe('security');
    expect(takePendingOpsTab()).toBeNull();
  });

  it('tells a mounted view which tab was asked for', () => {
    const seen: string[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent<string>).detail);
    window.addEventListener(OPS_TAB_EVENT, on);
    requestOpsTab('hooks');
    window.removeEventListener(OPS_TAB_EVENT, on);
    takePendingOpsTab();
    expect(seen).toEqual(['hooks']);
  });
});
