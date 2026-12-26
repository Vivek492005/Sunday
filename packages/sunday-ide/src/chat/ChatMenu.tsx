/**
 * The menu for one saved chat (sidebar row and conversation title): Pin or
 * Unpin, Rename, Delete with a confirm step. Closes on a click elsewhere or
 * Escape.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { PencilIcon, PinIcon, TrashIcon } from '../components/icons';

/** Calls onClose on a click outside `ref` or on Escape, while `open`. */
export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [ref, open, onClose]);
}

interface Props {
  pinned: boolean;
  placement?: 'row' | 'head';
  onPin: () => void;
  onRename: () => void;
  onDelete: () => void;
  onClose: () => void;
}

export function ChatMenu({ pinned, placement = 'row', onPin, onRename, onDelete, onClose }: Props) {
  const [confirm, setConfirm] = useState(false);
  return (
    <div className={`sunday-chat-menu ${placement}`} role="menu">
      {confirm ? (
        <div className="sunday-chat-confirm">
          <p>Delete this chat? This can&rsquo;t be undone.</p>
          <div className="sunday-chat-confirm-actions">
            <button type="button" className="sunday-chat-menu-btn" onClick={() => setConfirm(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="sunday-chat-menu-btn danger"
              onClick={() => {
                onClose();
                onDelete();
              }}
            >
              Delete
            </button>
          </div>
        </div>
      ) : (
        <>
          <button
            type="button"
            role="menuitem"
            className="sunday-chat-menu-item"
            onClick={() => {
              onClose();
              onPin();
            }}
          >
            <PinIcon size={14} />
            {pinned ? 'Unpin' : 'Pin'}
          </button>
          <button
            type="button"
            role="menuitem"
            className="sunday-chat-menu-item"
            onClick={() => {
              onClose();
              onRename();
            }}
          >
            <PencilIcon size={14} />
            Rename
          </button>
          <button type="button" role="menuitem" className="sunday-chat-menu-item danger" onClick={() => setConfirm(true)}>
            <TrashIcon size={14} />
            Delete
          </button>
        </>
      )}
    </div>
  );
}

/** A chat name being edited: Enter or leaving the box saves, Escape cancels. */
export function RenameBox({ initial, className, onDone }: { initial: string; className: string; onDone: (title: string | null) => void }) {
  const [title, setTitle] = useState(initial);
  // Enter or Escape ends it once; the blur that follows when the box goes away is ignored.
  const ended = useRef(false);
  const finish = (save: boolean) => {
    if (ended.current) return;
    ended.current = true;
    const t = title.replace(/\s+/g, ' ').trim();
    onDone(save && t && t !== initial ? t : null);
  };
  return (
    <input
      className={className}
      value={title}
      aria-label="Chat name"
      autoFocus
      maxLength={80}
      onChange={(e) => setTitle(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
      }}
    />
  );
}
