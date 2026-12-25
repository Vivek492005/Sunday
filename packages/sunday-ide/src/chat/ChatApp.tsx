/**
 * Sunday Chat: a plain conversation with Sunday's AI, in its own window beside
 * the IDE. Same sign-in and models as the IDE's agent, no tools: it answers,
 * it never opens or changes files. Built in; nothing to install or set up.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ChatAccess, ChatModels, SundayChatAPI } from '../../electron/chatPreload';
import { Markdown } from '../components/Agent/markdown';
import { enterToSend } from '../components/Agent/enterToSend';
import { MicButton } from '../components/Voice/MicButton';
import { insertTranscript } from '../services/voiceRecorder';
import { SignInCard, needsSignIn } from '../components/Account/SignInCard';
import { applyThemeToDocument } from '../services/settingsService';
import { INITIAL_CHAT, chatModelOptions, chatReducer } from './chatState';
import { ModelOptions } from '../components/Models/ModelOptions';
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

export function ChatApp() {
  const [state, dispatch] = useReducer(chatReducer, INITIAL_CHAT);
  const [models, setModels] = useState<ChatModels | null>(null);
  const [model, setModel] = useState('auto');
  const [access, setAccess] = useState<ChatAccess | null>(null);
  const [input, setInput] = useState('');
  const [copied, setCopied] = useState<number | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const stickToEnd = useRef(true);
  const [voiceOn, setVoiceOn] = useState(true);
  /** Spoken words go where the cursor is; the box keeps focus so they can be edited before sending. */
  const voiceCaret = useRef<number | null>(null);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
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

  useEffect(() => bridge().onDelta((text) => dispatch({ type: 'delta', text })), []);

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

  // The box grows with its text, up to about eight lines.
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [input]);

  const send = async (raw: string) => {
    const text = raw.trim();
    if (!text || state.busy) return;
    stickToEnd.current = true;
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
    }
  };

  const stop = () => {
    dispatch({ type: 'stop' });
    void bridge().cancel();
  };

  const newChat = () => {
    void bridge().newChat();
    dispatch({ type: 'reset' });
    setInput('');
    boxRef.current?.focus();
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

  return (
    <div className="sunday-chat">
      <header className="sunday-chat-head">
        <div className="sunday-chat-title">Sunday Chat</div>
        <div className="sunday-chat-head-actions">
          {options.length > 0 && (
            <select
              className="sunday-chat-model"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              aria-label="Model"
              title="Model"
              disabled={state.busy}
            >
              <ModelOptions options={options} />
            </select>
          )}
          <button type="button" className="sunday-chat-new" onClick={newChat} disabled={empty && !state.busy} title="Start a new conversation">
            New chat
          </button>
        </div>
      </header>

      <div className="sunday-chat-log" ref={logRef} onScroll={onScroll} aria-live="polite">
        {empty ? (
          <div className="sunday-chat-empty">
            <h1 className="sunday-chat-empty-title">What can I help with?</h1>
            <p className="sunday-chat-empty-text">
              Ask questions, think through ideas or draft text. Sunday Chat doesn&rsquo;t open or change your files; for
              work in a project, use the agent in the IDE.
            </p>
            {!blocked && (
              <div className="sunday-chat-examples">
                {EXAMPLES.map((ex) => (
                  <button key={ex} type="button" className="sunday-chat-example" onClick={() => void send(ex)}>
                    {ex}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="sunday-chat-thread">
            {state.messages.map((m) =>
              m.role === 'user' ? (
                <div key={m.id} className="sunday-chat-msg user">
                  <div className="sunday-chat-bubble">{m.text}</div>
                </div>
              ) : (
                <div key={m.id} className={`sunday-chat-msg assistant ${m.status}`}>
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
              ),
            )}
          </div>
        )}
      </div>

      {blocked && access && (
        <div className="sunday-chat-signin">
          <SignInCard access={access} signIn={() => bridge().signIn()} onSignedIn={refreshAccess} />
        </div>
      )}

      <footer className="sunday-chat-compose">
        <div className="sunday-chat-box">
          <textarea
            ref={boxRef}
            className="sunday-chat-input"
            value={input}
            rows={1}
            placeholder={blocked ? 'Sign in to start chatting' : 'Message Sunday'}
            aria-label="Message"
            disabled={blocked}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              const text = enterToSend({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, value: e.currentTarget.value });
              if (text === null) return;
              e.preventDefault();
              void send(text);
            }}
            autoFocus
          />
          {voiceOn && <MicButton bridge={bridge().voice} onText={putSpoken} onNote={setVoiceNote} disabled={blocked || state.busy} />}
          {state.busy ? (
            <button type="button" className="sunday-chat-send stop" onClick={stop} disabled={state.stopping} title="Stop">
              Stop
            </button>
          ) : (
            <button
              type="button"
              className="sunday-chat-send"
              onClick={() => void send(input)}
              disabled={blocked || !input.trim()}
              title="Send (Enter)"
            >
              Send
            </button>
          )}
        </div>
        <div className="sunday-chat-note" data-voice-note={voiceNote ? '' : undefined}>
          {voiceNote ?? (noLocalModel
            ? 'Local-only is on, and no local model was found. Start Ollama, or turn Local-only off in the IDE\'s agent panel.'
            : models?.localOnly
              ? 'Local-only: answers come from a model on this computer.'
              : 'Sunday can make mistakes. Check important facts.')}
        </div>
      </footer>
    </div>
  );
}
