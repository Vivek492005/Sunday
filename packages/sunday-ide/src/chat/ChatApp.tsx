/**
 * Sunday Chat: a plain conversation with Sunday's AI, in its own window beside
 * the IDE. Same sign-in and models as the IDE's agent, no tools: it answers,
 * it never opens or changes files. Built in; nothing to install or set up.
 *
 * Layout: a sidebar of saved chats (New chat, Search, Pinned, Recents, the
 * account), a home screen with a greeting and a large message box, and the
 * conversation with the box docked at the bottom.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ChatAccess, ChatModels, ChatSummary, SundayChatAPI } from '../../electron/chatPreload';
import { Markdown } from '../components/Agent/markdown';
import { insertTranscript } from '../services/voiceRecorder';
import { SignInCard, needsSignIn } from '../components/Account/SignInCard';
import { applyThemeToDocument } from '../services/settingsService';
import { MoreIcon, PanelLeftIcon, PinIcon, PlusIcon, SunLogo } from '../components/icons';
import { ChatMenu, RenameBox, useDismiss } from './ChatMenu';
import { INITIAL_CHAT, chatModelOptions, chatReducer, savableMessages } from './chatState';
import { greeting, shortWhen } from './chatHome';
import { ChatSidebar } from './ChatSidebar';
import { Composer } from './Composer';
import './chat.css';

function bridge(): SundayChatAPI {
  const b = (window as unknown as { sundayChat?: SundayChatAPI }).sundayChat;
  if (!b) throw new Error('This page only works in the Sunday Chat window.');
  return b;
}

const EXAMPLES = [
  'Explain recursion with a simple example',
  'Help me write a polite email asking for an extension',
  'What is the difference between TCP and UDP?',
];

const SIDEBAR_KEY = 'sunday.chat.sidebar';

function initialSidebar(): boolean {
  try {
    const saved = window.localStorage.getItem(SIDEBAR_KEY);
    if (saved === 'open') return true;
    if (saved === 'closed') return false;
  } catch {
    /* storage unavailable: use the width */
  }
  return window.innerWidth >= 760;
}

export function ChatApp() {
  const [state, dispatch] = useReducer(chatReducer, INITIAL_CHAT);
  const [models, setModels] = useState<ChatModels | null>(null);
  const [model, setModel] = useState('auto');
  const [access, setAccess] = useState<ChatAccess | null>(null);
  const [input, setInput] = useState('');
  const [copied, setCopied] = useState<number | null>(null);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chatId, setChatId] = useState<string | null>(null);
  const chatIdRef = useRef<string | null>(null);
  const [sidebar, setSidebar] = useState(initialSidebar);
  const [now, setNow] = useState(() => new Date());
  const logRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const stickToEnd = useRef(true);
  const [voiceOn, setVoiceOn] = useState(true);
  /** Spoken words go where the cursor is; the box keeps focus so they can be edited before sending. */
  const voiceCaret = useRef<number | null>(null);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);

  const selectChat = (id: string | null) => {
    chatIdRef.current = id;
    setChatId(id);
  };

  const putSpoken = useCallback((text: string) => {
    const el = boxRef.current;
    setInput((cur) => {
      const next = insertTranscript(cur, el?.selectionStart ?? cur.length, el?.selectionEnd ?? cur.length, text);
      voiceCaret.current = next.caret;
      return next.value;
    });
  }, []);
  useEffect(() => {
    const caret = voiceCaret.current;
    const el = boxRef.current;
    if (caret === null || !el) return;
    voiceCaret.current = null;
    el.focus();
    el.setSelectionRange(caret, caret);
  }, [input]);

  // Theme: the IDE's, and it follows changes made there.
  useEffect(() => {
    const b = bridge();
    void b
      .settings()
      .then((s) => {
        applyThemeToDocument(s.theme);
        setVoiceOn(s.voiceInput !== false);
      })
      .catch(() => undefined);
    return b.onSettings((s) => {
      applyThemeToDocument(s.theme);
      setVoiceOn(s.voiceInput !== false);
      void b.models().then(setModels).catch(() => undefined);
    });
  }, []);

  const refreshAccess = useCallback(() => {
    const b = bridge();
    void b.access().then(setAccess).catch(() => setAccess(null));
    void b.models().then(setModels).catch(() => setModels(null));
  }, []);
  useEffect(() => {
    refreshAccess();
    const offAccount = bridge().onAccount(refreshAccess);
    // A key saved or removed in the IDE's Settings changes the models offered.
    const offKeys = bridge().onKeys(() => void bridge().models().then(setModels).catch(() => undefined));
    return () => {
      offAccount();
      offKeys();
    };
  }, [refreshAccess]);

  const refreshChats = useCallback(() => {
    void bridge()
      .list()
      .then(setChats)
      .catch(() => undefined);
  }, []);
  useEffect(refreshChats, [refreshChats]);

  // The greeting and "5m ago" follow the clock.
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => bridge().onDelta((text) => dispatch({ type: 'delta', text })), []);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_KEY, sidebar ? 'open' : 'closed');
    } catch {
      /* not kept */
    }
  }, [sidebar]);

  const options = useMemo(() => (models ? chatModelOptions(models) : []), [models]);
  // Keep the picked model valid (Local-only on or off, Ollama found or gone).
  useEffect(() => {
    if (options.length && !options.some((o) => o.id === model)) setModel(options[0].id);
  }, [options, model]);

  // Follow the reply as it streams, unless the user scrolled up to read.
  useLayoutEffect(() => {
    const el = logRef.current;
    if (el && stickToEnd.current) el.scrollTop = el.scrollHeight;
  }, [state.messages]);
  const onScroll = () => {
    const el = logRef.current;
    if (el) stickToEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  // Saving: after each reply ends, the conversation is saved to the chat it
  // was sent in. A switch to another chat waits for that save (finishing).
  const [turnsEnded, setTurnsEnded] = useState(0);
  const saveFor = useRef<string | null>(null);
  const finishing = useRef<Promise<void> | null>(null);
  const finished = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (turnsEnded === 0) return;
    const target = saveFor.current;
    const done = finished.current;
    finished.current = null;
    void bridge()
      .save({ id: target ?? undefined, messages: savableMessages(state.messages) })
      .then((saved) => {
        if (saved && chatIdRef.current === target) selectChat(saved.id);
        refreshChats();
      })
      .catch(() => undefined)
      .finally(() => done?.());
    // Only a finished turn saves; state.messages is read as it is then.
  }, [turnsEnded]);

  const send = async (raw: string) => {
    const text = raw.trim();
    if (!text || state.busy) return;
    stickToEnd.current = true;
    saveFor.current = chatIdRef.current;
    finishing.current = new Promise<void>((resolve) => (finished.current = resolve));
    dispatch({ type: 'send', text });
    setInput('');
    try {
      const r = await bridge().send({ message: text, model });
      if (r.errorKind) dispatch({ type: 'error', text: r.content, kind: r.errorKind });
      else dispatch({ type: 'done', text: r.content });
      // The main process says 'sign-in' (agentErrors.ts).
      if (r.errorKind === 'sign-in') refreshAccess();
    } catch (e) {
      dispatch({ type: 'error', text: e instanceof Error ? e.message : String(e), kind: 'other' });
    } finally {
      setTurnsEnded((n) => n + 1);
    }
  };

  const stop = () => {
    dispatch({ type: 'stop' });
    void bridge().cancel();
  };

  /** Stops a reply being written and waits until it is saved. */
  const settle = async () => {
    if (!state.busy) return;
    stop();
    await finishing.current;
  };

  const newChat = async () => {
    await settle();
    await bridge().newChat();
    dispatch({ type: 'reset' });
    selectChat(null);
    setInput('');
    boxRef.current?.focus();
  };

  const openChat = async (id: string) => {
    if (id === chatIdRef.current) return;
    await settle();
    const r = await bridge().open(id);
    if (!r) {
      refreshChats();
      return;
    }
    stickToEnd.current = true;
    dispatch({ type: 'load', messages: r.chat.messages });
    selectChat(r.chat.id);
    setInput('');
    boxRef.current?.focus();
  };

  const renameChat = (id: string, title: string) => {
    void bridge()
      .rename(id, title)
      .then(refreshChats)
      .catch(() => undefined);
  };
  const pinChat = (id: string, pinned: boolean) => {
    void bridge()
      .pin(id, pinned)
      .then(refreshChats)
      .catch(() => undefined);
  };
  const deleteChat = async (id: string) => {
    if (id === chatIdRef.current) {
      await settle();
      await bridge().newChat();
      dispatch({ type: 'reset' });
      selectChat(null);
    }
    await bridge()
      .remove(id)
      .catch(() => false);
    refreshChats();
  };

  const copy = (id: number, text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(id);
      window.setTimeout(() => setCopied((c) => (c === id ? null : c)), 1500);
    });
  };

  const empty = state.messages.length === 0;
  const blocked = needsSignIn(access);
  const noLocalModel = !!models?.localOnly && options.length === 0;
  const current = chats.find((c) => c.id === chatId) ?? null;

  const note =
    voiceNote ??
    (noLocalModel
      ? "Local-only is on, and no local model was found. Start Ollama, or turn Local-only off in the IDE's agent panel."
      : models?.localOnly
        ? 'Local-only: answers come from a model on this computer.'
        : 'Sunday can make mistakes. Check important facts.');

  const composer = (size: 'home' | 'docked') => (
    <Composer
      size={size}
      boxRef={boxRef}
      value={input}
      onChange={setInput}
      onSend={(t) => void send(t)}
      onStop={stop}
      busy={state.busy}
      stopping={state.stopping}
      blocked={blocked}
      placeholder={blocked ? 'Sign in to start chatting' : size === 'home' ? 'How can I help you today?' : 'Reply to Sunday'}
      options={options}
      model={model}
      onModel={setModel}
      voice={voiceOn ? bridge().voice : null}
      onSpoken={putSpoken}
      onVoiceNote={setVoiceNote}
    />
  );

  return (
    <div className={`sunday-chat${sidebar ? ' with-side' : ''}`}>
      {sidebar && (
        <ChatSidebar
          chats={chats}
          currentId={chatId}
          access={access}
          onToggle={() => setSidebar(false)}
          onNew={() => void newChat()}
          onOpen={(id) => void openChat(id)}
          onRename={renameChat}
          onPin={pinChat}
          onDelete={(id) => void deleteChat(id)}
          search={(q) => bridge().search(q)}
        />
      )}

      <main className="sunday-chat-main">
        <header className="sunday-chat-head">
          {!sidebar && (
            <span className="sunday-chat-head-tools">
              <button type="button" className="sunday-chat-icon-btn" onClick={() => setSidebar(true)} title="Show sidebar" aria-label="Show sidebar">
                <PanelLeftIcon />
              </button>
              <button type="button" className="sunday-chat-icon-btn" onClick={() => void newChat()} title="New chat" aria-label="New chat">
                <PlusIcon />
              </button>
            </span>
          )}
          {!empty && current && <ChatTitle chat={current} onRename={renameChat} onPin={pinChat} onDelete={(id) => void deleteChat(id)} />}
        </header>

        {empty ? (
          <div className="sunday-chat-home">
            <h1 className="sunday-chat-greeting">
              <SunLogo size={34} />
              <span>{greeting(now, access?.name)}</span>
            </h1>
            {blocked && access && (
              <div className="sunday-chat-signin">
                <SignInCard access={access} signIn={() => bridge().signIn()} onSignedIn={refreshAccess} />
              </div>
            )}
            {composer('home')}
            <div className="sunday-chat-note" data-voice-note={voiceNote ? '' : undefined}>
              {note}
            </div>
            {!blocked &&
              (chats.length > 0 ? (
                <section className="sunday-chat-recent">
                  <h2 className="sunday-chat-recent-label">Recent chats</h2>
                  <div className="sunday-chat-cards">
                    {chats.slice(0, 3).map((c) => (
                      <button key={c.id} type="button" className="sunday-chat-card" onClick={() => void openChat(c.id)}>
                        <span className="sunday-chat-card-title">{c.title}</span>
                        {c.preview && <span className="sunday-chat-card-preview">{c.preview}</span>}
                        <span className="sunday-chat-card-when">{shortWhen(c.updatedAt, now)}</span>
                      </button>
                    ))}
                  </div>
                </section>
              ) : (
                <div className="sunday-chat-examples">
                  {EXAMPLES.map((ex) => (
                    <button key={ex} type="button" className="sunday-chat-example" onClick={() => void send(ex)}>
                      {ex}
                    </button>
                  ))}
                </div>
              ))}
            <p className="sunday-chat-scope">
              Sunday Chat answers questions and drafts text. It doesn&rsquo;t open or change your files; for project work, use the agent in the IDE.
            </p>
          </div>
        ) : (
          <>
            <div className="sunday-chat-log" ref={logRef} onScroll={onScroll} aria-live="polite">
              <div className="sunday-chat-thread">
                {state.messages.map((m) =>
                  m.role === 'user' ? (
                    <div key={m.id} className="sunday-chat-msg user">
                      <div className="sunday-chat-bubble">{m.text}</div>
                    </div>
                  ) : (
                    <div key={m.id} className={`sunday-chat-msg assistant ${m.status}`}>
                      <span className="sunday-chat-msg-mark" aria-hidden="true">
                        <SunLogo size={18} />
                      </span>
                      <div className="sunday-chat-msg-body">
                        {m.text ? (
                          <Markdown source={m.text} />
                        ) : (
                          <div className="sunday-chat-thinking" aria-label="Writing a reply">
                            <span />
                            <span />
                            <span />
                          </div>
                        )}
                        {m.status === 'stopped' && <div className="sunday-chat-meta">Stopped</div>}
                        {(m.status === 'done' || m.status === 'stopped') && m.text && (
                          <div className="sunday-chat-actions">
                            <button type="button" className="sunday-chat-copy" onClick={() => copy(m.id, m.text)}>
                              {copied === m.id ? 'Copied' : 'Copy'}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ),
                )}
              </div>
            </div>
            {blocked && access && (
              <div className="sunday-chat-signin docked">
                <SignInCard access={access} signIn={() => bridge().signIn()} onSignedIn={refreshAccess} />
              </div>
            )}
            <footer className="sunday-chat-compose">
              {composer('docked')}
              <div className="sunday-chat-note" data-voice-note={voiceNote ? '' : undefined}>
                {note}
              </div>
            </footer>
          </>
        )}
      </main>
    </div>
  );
}

/** The open chat's name at the top, with a menu to pin, rename or delete it. */
function ChatTitle({
  chat,
  onRename,
  onPin,
  onDelete,
}: {
  chat: ChatSummary;
  onRename: (id: string, title: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onDelete: (id: string) => void;
}) {
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(() => setMenu(false), []);
  useDismiss(ref, menu, closeMenu);

  return (
    <div className="sunday-chat-title-wrap" ref={ref}>
      {renaming ? (
        <RenameBox
          initial={chat.title}
          className="sunday-chat-rename head"
          onDone={(t) => {
            setRenaming(false);
            if (t) onRename(chat.id, t);
          }}
        />
      ) : (
        <button type="button" className="sunday-chat-title" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
          {chat.pinned && <PinIcon size={13} />}
          <span className="sunday-chat-title-text">{chat.title}</span>
          <MoreIcon size={14} />
        </button>
      )}
      {menu && (
        <ChatMenu
          pinned={chat.pinned}
          placement="head"
          onPin={() => onPin(chat.id, !chat.pinned)}
          onRename={() => setRenaming(true)}
          onDelete={() => onDelete(chat.id)}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}
