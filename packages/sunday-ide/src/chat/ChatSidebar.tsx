/**
 * Sunday Chat's sidebar: New chat, Search, then Pinned and Recents (saved on
 * this computer, electron/chatHistory.ts), and the account at the bottom.
 * Each chat row has a menu to pin, rename or delete it.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatAccess, ChatSearchHit, ChatSummary } from '../../electron/chatPreload';
import { CloseIcon, MoreIcon, PanelLeftIcon, PlusIcon, SearchIcon, SunLogo } from '../components/icons';
import { ChatMenu, RenameBox, useDismiss } from './ChatMenu';
import { groupChats, initials, shortWhen } from './chatHome';

interface Props {
  chats: ChatSummary[];
  currentId: string | null;
  access: ChatAccess | null;
  onToggle: () => void;
  onNew: () => void;
  onOpen: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onDelete: (id: string) => void;
  search: (query: string) => Promise<ChatSearchHit[]>;
}

export function ChatSidebar(props: Props) {
  const { chats, currentId, access } = props;
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<ChatSearchHit[] | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (searching) searchRef.current?.focus();
  }, [searching]);

  // Search as the user types (a short pause first).
  useEffect(() => {
    const q = query.trim();
    if (!searching || !q) {
      setHits(null);
      return;
    }
    let live = true;
    const t = window.setTimeout(() => {
      void props
        .search(q)
        .then((r) => live && setHits(r))
        .catch(() => live && setHits([]));
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [query, searching]);

  const closeSearch = () => {
    setSearching(false);
    setQuery('');
  };

  const { pinned, recent } = groupChats(chats);
  const now = new Date();
  const name = access?.name;
  // With a name: the name, then the kind of account. Without one, a single line says how Sunday answers.
  const accountLine = access?.signedIn ? 'Sunday account' : access?.ownKey ? 'Using your own API key' : 'Not signed in';

  return (
    <aside className="sunday-chat-side" aria-label="Chats">
      <div className="sunday-chat-side-top">
        <span className="sunday-chat-brand">
          <SunLogo size={20} />
          <span>Sunday</span>
        </span>
        <button type="button" className="sunday-chat-icon-btn" onClick={props.onToggle} title="Hide sidebar" aria-label="Hide sidebar">
          <PanelLeftIcon />
        </button>
      </div>

      <nav className="sunday-chat-side-nav">
        <button type="button" className="sunday-chat-side-item sunday-chat-new" onClick={props.onNew}>
          <span className="sunday-chat-new-mark">
            <PlusIcon size={14} />
          </span>
          New chat
        </button>
        {searching ? (
          <div className="sunday-chat-search">
            <SearchIcon size={15} />
            <input
              ref={searchRef}
              className="sunday-chat-search-input"
              value={query}
              placeholder="Search chats"
              aria-label="Search chats"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') closeSearch();
              }}
            />
            <button type="button" className="sunday-chat-icon-btn small" onClick={closeSearch} title="Close search" aria-label="Close search">
              <CloseIcon size={12} />
            </button>
          </div>
        ) : (
          <button type="button" className="sunday-chat-side-item sunday-chat-search-open" onClick={() => setSearching(true)}>
            <SearchIcon size={16} />
            Search
          </button>
        )}
      </nav>

      <div className="sunday-chat-side-list">
        {searching && query.trim() ? (
          <section>
            <h2 className="sunday-chat-side-label">Results</h2>
            {hits === null ? null : hits.length === 0 ? (
              <p className="sunday-chat-side-empty">No chats match.</p>
            ) : (
              hits.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  className={`sunday-chat-hit${h.id === currentId ? ' current' : ''}`}
                  onClick={() => {
                    props.onOpen(h.id);
                    closeSearch();
                  }}
                >
                  <span className="sunday-chat-hit-title">{h.title}</span>
                  {h.snippet && <span className="sunday-chat-hit-snippet">{h.snippet}</span>}
                </button>
              ))
            )}
          </section>
        ) : (
          <>
            {pinned.length > 0 && (
              <section>
                <h2 className="sunday-chat-side-label">Pinned</h2>
                {pinned.map((c) => (
                  <ChatRow key={c.id} chat={c} current={c.id === currentId} now={now} {...props} />
                ))}
              </section>
            )}
            <section>
              <h2 className="sunday-chat-side-label">Recents</h2>
              {recent.length === 0 ? (
                <p className="sunday-chat-side-empty">{pinned.length ? 'Other chats show here.' : 'Your chats show here.'}</p>
              ) : (
                recent.map((c) => <ChatRow key={c.id} chat={c} current={c.id === currentId} now={now} {...props} />)
              )}
            </section>
          </>
        )}
      </div>

      <div className="sunday-chat-account" title={name ? `${name} · ${accountLine}` : accountLine}>
        <span className="sunday-chat-avatar" aria-hidden="true">
          {name ? initials(name) : <SunLogo size={16} />}
        </span>
        <span className="sunday-chat-account-text">
          {name ? (
            <>
              <span className="sunday-chat-account-name">{name}</span>
              <span className="sunday-chat-account-line">{accountLine}</span>
            </>
          ) : (
            <span className="sunday-chat-account-name">{accountLine}</span>
          )}
        </span>
      </div>
    </aside>
  );
}

function ChatRow({
  chat,
  current,
  now,
  onOpen,
  onRename,
  onPin,
  onDelete,
}: Props & { chat: ChatSummary; current: boolean; now: Date }) {
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(() => setMenu(false), []);
  useDismiss(rowRef, menu, closeMenu);

  return (
    <div ref={rowRef} className={`sunday-chat-row${current ? ' current' : ''}${menu ? ' menu-open' : ''}`} data-chat-id={chat.id}>
      {renaming ? (
        <RenameBox
          initial={chat.title}
          className="sunday-chat-rename"
          onDone={(t) => {
            setRenaming(false);
            if (t) onRename(chat.id, t);
          }}
        />
      ) : (
        <>
          <button type="button" className="sunday-chat-row-open" onClick={() => onOpen(chat.id)} title={`${chat.title} · ${shortWhen(chat.updatedAt, now)}`}>
            {chat.title}
          </button>
          <button
            type="button"
            className="sunday-chat-row-more"
            aria-label={`Options for ${chat.title}`}
            aria-haspopup="menu"
            aria-expanded={menu}
            onClick={() => setMenu((m) => !m)}
          >
            <MoreIcon size={15} />
          </button>
        </>
      )}
      {menu && (
        <ChatMenu
          pinned={chat.pinned}
          onPin={() => onPin(chat.id, !chat.pinned)}
          onRename={() => setRenaming(true)}
          onDelete={() => onDelete(chat.id)}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}
