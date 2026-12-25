/**
 * Generic quick pick (the list behind Ctrl+P Go to File and Change Language
 * Mode). Call `openQuickPick({ placeholder, load, onPick })` from anywhere;
 * the single <QuickPick /> mounted in App shows it. Typing filters with the
 * fuzzy matcher in services/quickOpen.ts; Enter picks; Escape closes.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { filterPicks, type PickItem } from '../services/quickOpen';
import { holdFocus } from './pickerFocus';
import './palette.css';

export interface QuickPickRequest {
  placeholder: string;
  /** Items, or a promise of them (file lists come from the main process). */
  load: () => PickItem[] | Promise<PickItem[]>;
  onPick: (item: PickItem) => void;
  /** Shown when there are no items at all, e.g. "Open a folder first". */
  emptyText?: string;
  /** Enter with text typed picks the text itself (an address, say), not a listed item. */
  acceptInput?: boolean;
}

const EVENT = 'sunday:quick-pick';

export function openQuickPick(req: QuickPickRequest): void {
  window.dispatchEvent(new CustomEvent<QuickPickRequest>(EVENT, { detail: req }));
}

export function QuickPick() {
  const [req, setReq] = useState<QuickPickRequest | null>(null);
  const [items, setItems] = useState<PickItem[] | null>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const next = (e as CustomEvent<QuickPickRequest>).detail;
      if (!next) return;
      // Render now, inside the key press that opened it: React gives an update
      // from a custom event normal priority, so a key typed straight after
      // Ctrl+P could otherwise run first and miss the box.
      flushSync(() => {
        setReq(next);
        setItems(null);
        setQuery('');
        setIndex(0);
      });
      void Promise.resolve()
        .then(() => next.load())
        .then((list) => setItems(list))
        .catch(() => setItems([]));
    };
    window.addEventListener(EVENT, onOpen);
    return () => window.removeEventListener(EVENT, onOpen);
  }, []);

  // The box takes the keyboard as it appears, so letters typed right after
  // Ctrl+P land in it (see pickerFocus.ts).
  useLayoutEffect(() => {
    if (!req) return;
    return holdFocus(() => inputRef.current, (el) => document.activeElement === el);
  }, [req]);

  useEffect(() => {
    if (!req) return;
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setReq(null);
    };
    window.addEventListener('keydown', onEscape, true);
    return () => window.removeEventListener('keydown', onEscape, true);
  }, [req]);

  const shown = useMemo(() => filterPicks(query, items ?? []), [query, items]);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [index, shown]);

  if (!req) return null;

  const pick = (item: PickItem | undefined) => {
    if (!item) return;
    const r = req;
    setReq(null);
    r.onPick(item);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setIndex((i) => (shown.length ? (i + 1) % shown.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIndex((i) => (shown.length ? (i - 1 + shown.length) % shown.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const typed = query.trim();
      if (req.acceptInput && typed) pick({ id: typed, label: typed });
      else pick(shown[index]);
    }
  };

  return (
    <div
      className="sunday-palette-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setReq(null);
      }}
    >
      <div className="sunday-palette sunday-quick-pick" role="dialog" aria-modal="true" aria-label={req.placeholder}>
        <input
          ref={inputRef}
          className="sunday-palette-input"
          value={query}
          placeholder={req.placeholder}
          aria-label={req.placeholder}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={onKeyDown}
          spellCheck={false}
        />
        <div className="sunday-palette-list" role="listbox">
          {items === null && <div className="sunday-palette-empty">Loading…</div>}
          {items !== null && items.length === 0 && (
            <div className="sunday-palette-empty">{req.emptyText ?? 'Nothing to show'}</div>
          )}
          {items !== null && items.length > 0 && shown.length === 0 && (
            <div className="sunday-palette-empty">No matches</div>
          )}
          {shown.map((item, i) => (
            <button
              key={item.id}
              ref={i === index ? activeRef : undefined}
              type="button"
              role="option"
              aria-selected={i === index}
              data-pick-id={item.id}
              className={`sunday-palette-item${i === index ? ' active' : ''}`}
              onMouseEnter={() => setIndex(i)}
              onClick={() => pick(item)}
            >
              <span className="sunday-palette-title">{item.label}</span>
              {item.detail && <span className="sunday-palette-hint">{item.detail}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
