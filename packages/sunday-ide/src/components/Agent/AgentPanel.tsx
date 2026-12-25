/**
 * Sunday Agent panel — chat UI for the Sunday agent (Wave 2).
 *
 * Header (☀️ title, model picker, clear history, usage pill), 4 mode pills
 * (Auto / Architect / Implementer / Reviewer), message list with safe
 * markdown, pre-run request estimate chip, burn meter, budget-pause continue
 * UI, session persistence via agentService history helpers.
 *
 * Renders standalone: `<AgentPanel />`. When the Electron bridge is absent
 * (plain browser dev), usage/estimate/send degrade gracefully.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  agentService,
  AGENT_MODES,
  AGENT_MODELS,
  onKeysChanged,
  loadHistory,
  saveHistory,
  clearHistory,
} from '../../services/agentService';
import type {
  AgentEstimate,
  AgentMessage,
  AgentMode,
  AgentUsage,
  ContextUsage,
  LocalChatStatus,
  LocalModel,
} from '../../services/agentService';
import { Markdown } from './markdown';
import { ModelOptions } from '../Models/ModelOptions';
import type { AgentModelOption } from '../../services/agentModels';
import { SignInCard, needsSignIn, type SignInAccess } from '../Account/SignInCard';
import { accountService } from '../../services/accountService';
import { parsePlanFromText } from './planParse';
import { PlanCard } from './PlanCard';
import { TracePanel } from './TracePanel';
import {
  getDesignChip,
  onDesignChipChange,
  clearDesignChip,
  designChipPromptPrefix,
  type DesignChip,
} from '../../services/designContext';
import './agent.css';
import { useIde } from '../../state/ideStore';
import { enterToSend } from './enterToSend';
import { MicButton } from '../Voice/MicButton';
import { insertTranscript } from '../../services/voiceRecorder';
import { useSetting } from '../../services/useSetting';
import { modelForLocalOnly, type LocalOnlySwitch } from './localOnlyModel';

const SUGGESTIONS = [
  'Explain the selected file',
  'Write a unit test for this module',
  'Review my recent changes',
];

const ESTIMATE_DEBOUNCE_MS = 600;

export function AgentPanel() {
  const { state: ide } = useIde();
  const rootFolder = ide.rootFolder;
  const [messages, setMessages] = useState<AgentMessage[]>(() => loadHistory());
  const [mode, setMode] = useState<AgentMode>('auto');
  const [model, setModel] = useState<string>(AGENT_MODELS[0].id);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const voiceOn = useSetting('voiceInput') !== false;
  /** Spoken words go where the cursor is; the box keeps focus so they can be edited before sending. */
  const voiceCaret = useRef<number | null>(null);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const putSpoken = useCallback((text: string) => {
    const el = inputRef.current;
    setInput((cur) => {
      const next = insertTranscript(cur, el?.selectionStart ?? cur.length, el?.selectionEnd ?? cur.length, text);
      voiceCaret.current = next.caret;
      return next.value;
    });
  }, []);
  useEffect(() => {
    const caret = voiceCaret.current;
    const el = inputRef.current;
    if (caret === null || !el) return;
    voiceCaret.current = null;
    el.focus();
    el.setSelectionRange(caret, caret);
  }, [input]);
  /** Signed in or own key? Null until known; the Sign in card shows when neither. */
  const [access, setAccess] = useState<SignInAccess | null>(null);
  const refreshAccess = useCallback(() => {
    agentService
      .access()
      .then(setAccess)
      .catch(() => setAccess(null));
  }, []);
  useEffect(() => {
    refreshAccess();
    window.addEventListener('sunday:account:changed', refreshAccess);
    return () => window.removeEventListener('sunday:account:changed', refreshAccess);
  }, [refreshAccess]);
  /** After the card signs in: the title-bar chip and other surfaces refresh too. */
  const onSignedIn = useCallback(() => {
    window.dispatchEvent(new CustomEvent('sunday:account:changed'));
  }, []);
  const [estimate, setEstimate] = useState<AgentEstimate | null>(null);
  const [usage, setUsage] = useState<AgentUsage | null>(null);
  const [budgetPaused, setBudgetPaused] = useState(false);
  // A tool the agent was refused until the user allows it (e.g. terminal commands).
  const [approval, setApproval] = useState<{ tool: string; what: string; detail?: string } | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [ctxUsage, setCtxUsage] = useState<ContextUsage | null>(null);
  /* ---------------- F14: local-first chat (Ollama) ---------------- */
  const [localStatus, setLocalStatus] = useState<LocalChatStatus | null>(null);
  const [localModels, setLocalModels] = useState<LocalModel[]>([]);
  const [localOnly, setLocalOnly] = useState(false);
  /** Cloud models offered now: free ones, plus paid ones with the user's own keys. */
  const [cloudModels, setCloudModels] = useState<AgentModelOption[]>(AGENT_MODELS);
  useEffect(() => {
    let live = true;
    const load = (): void => {
      void agentService
        .models()
        .then((list) => {
          if (live && list.length > 0) setCloudModels(list);
        })
        .catch(() => undefined);
    };
    load();
    const offKeys = onKeysChanged(load);
    window.addEventListener('sunday:account:changed', load);
    return () => {
      live = false;
      offKeys();
      window.removeEventListener('sunday:account:changed', load);
    };
  }, []);
  // A paid model whose key was removed falls back to the recommended model.
  useEffect(() => {
    setModel((prev) => (prev.startsWith('ollama:') || cloudModels.some((m) => m.id === prev) ? prev : 'auto'));
  }, [cloudModels]);
  /** Set when Local-only moved the model pick, so switching it off can move it back. */
  const localAutoRef = useRef<LocalOnlySwitch['auto']>(null);
  /* Design Mode: element chip picked in Ops → Browser preview */
  const [designChip, setDesignChip] = useState<DesignChip | null>(() => getDesignChip());

  useEffect(() => onDesignChipChange(setDesignChip), []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [status, models, privacy] = await Promise.all([
          agentService.localStatus(),
          agentService.localModels(),
          agentService.localPrivacy(),
        ]);
        if (cancelled) return;
        setLocalStatus(status);
        setLocalModels(models);
        setLocalOnly(privacy);
        // Persisted local-only: switch to a local model if the current one is cloud.
        if (privacy && models.length > 0) {
          setModel((prev) => {
            const s = modelForLocalOnly(true, prev, models.map((m) => m.id), null);
            localAutoRef.current = s.auto;
            return s.model;
          });
        }
      } catch {
        if (!cancelled) {
          setLocalStatus(null);
          setLocalModels([]);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLocalOnlyToggle = useCallback(async () => {
    const next = !localOnly;
    setLocalOnly(next);
    try {
      await agentService.setLocalPrivacy(next);
    } catch {
      // persistence failed — revert the toggle
      setLocalOnly(!next);
      return;
    }
    // On: a cloud pick moves to the first local model. Off: that move is undone.
    const s = modelForLocalOnly(next, model, localModels.map((m) => m.id), localAutoRef.current);
    localAutoRef.current = s.auto;
    if (s.model !== model) setModel(s.model);
  }, [localOnly, localModels, model]);

  // Visible models: local-only mode offers ONLY Ollama models (privacy enforced at UI).
  const visibleCloudModels = localOnly ? [] : cloudModels;
  const showLocalSection = localModels.length > 0;

  const listRef = useRef<HTMLDivElement>(null);
  const lastUserMessage = useRef<string>('');

  /* ---------------- usage (burn meter) + F4 context meter ---------------- */

  const refreshUsage = useCallback(async () => {
    try {
      setUsage(await agentService.usage());
    } catch {
      setUsage(null); // bridge unavailable — hide the meter
    }
    try {
      setCtxUsage(await agentService.contextMeter());
    } catch {
      setCtxUsage(null);
    }
  }, []);

  useEffect(() => {
    void refreshUsage();
  }, [refreshUsage]);

  /* ---------------- pre-run estimate (debounced) ---------------- */

  useEffect(() => {
    const query = input.trim();
    if (!query) {
      setEstimate(null);
      return;
    }
    const timer = window.setTimeout(() => {
      agentService
        .estimate(query)
        .then((e) => setEstimate(e))
        .catch(() => setEstimate(null));
    }, ESTIMATE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [input]);

  /* ---------------- auto-scroll ---------------- */

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending]);

  /* ---------------- send ---------------- */

  const doSend = useCallback(
    async (text: string) => {
      const message = text.trim();
      if (!message || sending) return;
      setSending(true);
      setBudgetPaused(false);
      setApproval(null);
      setApprovalError(null);
      lastUserMessage.current = message;

      const userMsg: AgentMessage = { role: 'user', content: message };
      const withUser = [...messages, userMsg];
      setMessages(withUser);
      setInput('');
      setEstimate(null);

      // Design Mode chip: prepended to the outgoing prompt as structured
      // context; the displayed/stored user message stays the user's own text.
      const chip = designChip;
      const outgoing = chip ? designChipPromptPrefix(chip) + message : message;

      try {
        const reply = await agentService.send({
          message: outgoing,
          mode,
          model,
          history: withUser,
          // The agent works in the open folder (a scratch folder when none is open).
          cwd: rootFolder ?? undefined,
        });
        const assistantMsg: AgentMessage = { role: 'assistant', content: reply.content };
        const next = [...withUser, assistantMsg];
        setMessages(next);
        saveHistory(next);
        if (reply.budgetPaused) setBudgetPaused(true);
        if (reply.approval) setApproval(reply.approval);
        if (reply.errorKind === 'sign-in') refreshAccess();
        if (chip) clearDesignChip(); // consumed by this send
      } catch (err) {
        const failed: AgentMessage = {
          role: 'assistant',
          content: `⚠️ Request failed: ${err instanceof Error ? err.message : String(err)}`,
        };
        setMessages([...withUser, failed]);
      } finally {
        setSending(false);
        // The activity strip polls every 2 s; tell it now so it never says
        // "running" next to a finished answer.
        window.dispatchEvent(new Event('sunday:agent-turn-done'));
        void refreshUsage();
      }
    },
    [messages, mode, model, sending, refreshUsage, designChip, rootFolder, refreshAccess],
  );

  const handleSendClick = () => {
    void doSend(input);
  };

  /** "Hard budget hit — Continue +10": re-sends the last prompt. */
  const handleContinue = () => {
    if (sending) return;
    void doSend(lastUserMessage.current || 'continue');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const text = enterToSend({
      key: e.key,
      shiftKey: e.shiftKey,
      isComposing: e.nativeEvent.isComposing,
      value: e.currentTarget.value,
    });
    if (text !== null) {
      e.preventDefault();
      void doSend(text);
    }
  };

  const handleClear = () => {
    clearHistory();
    setMessages([]);
    setBudgetPaused(false);
  };

  /* ---------------- render ---------------- */

  const usagePct = usage && usage.limit > 0 ? Math.min(100, (usage.used / usage.limit) * 100) : 0;
  const burnHot = usagePct >= 85;

  return (
    <div className="sunday-agent-panel">
      {/* header */}
      <div className="sunday-agent-header">
        <span className="sunday-agent-title">
          <span className="sunday-agent-sun" aria-hidden="true">
            ☀️
          </span>
          Sunday Agent
        </span>
        <button
          type="button"
          className="sunday-agent-clear"
          onClick={handleClear}
          title="Clear chat history"
        >
          Clear
        </button>
      </div>

      {/* model and privacy: a row of their own, so nothing is cut off or pushed out of view */}
      <div className="sunday-agent-toolbar">
        <select
          className="sunday-agent-model"
          value={model}
          onChange={(e) => setModel(e.target.value)}
          title="Model"
          aria-label="Model"
        >
          <ModelOptions options={visibleCloudModels} />
          {showLocalSection && (
            <optgroup
              label={
                localStatus?.available
                  ? 'Local (Ollama)'
                  : 'Local (Ollama — offline)'
              }
            >
              {localModels.map((m) => (
                <option key={m.id} value={m.id} disabled={!localStatus?.available}>
                  {m.label}
                  {localStatus?.agentCapable === true ? ' · agent-ready' : ''}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        {/* F14: local-only privacy toggle + Ollama status dot */}
        <label
          className="sunday-agent-localonly"
          title="Local-only mode: cloud models are hidden, requests stay on your machine via Ollama"
        >
          <input
            type="checkbox"
            checked={localOnly}
            onChange={() => void handleLocalOnlyToggle()}
            aria-label="Local-only mode"
          />
          <span
            className="sunday-agent-local-dot"
            data-state={
              localStatus == null
                ? 'unknown'
                : localStatus.available
                  ? 'online'
                  : 'offline'
            }
            title={
              localStatus == null
                ? 'Ollama status unknown'
                : localStatus.available
                  ? `Ollama online at ${localStatus.host}`
                  : `Ollama offline — start it with \`ollama serve\` (${localStatus.host})`
            }
            aria-hidden="true"
          />
          Local-only
        </label>
      </div>

      {/* mode pills */}
      <div className="sunday-agent-modes" role="group" aria-label="Agent mode">
        {AGENT_MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            className={`sunday-agent-mode${mode === m.id ? ' active' : ''}`}
            title={m.hint}
            aria-pressed={mode === m.id}
            onClick={() => setMode(m.id)}
          >
            {m.label}
          </button>
        ))}
      </div>

      {/* burn meter (F1) */}
      {usage && (
        <div className="sunday-agent-burn">
          <span className="sunday-agent-usage-pill">
            {usage.used}/{usage.limit} · resets {usage.resetAt}
          </span>
          <div className="sunday-agent-burn-bar" title={`${Math.round(usagePct)}% of quota used`}>
            <div
              className={`sunday-agent-burn-fill${burnHot ? ' hot' : ''}`}
              style={{ width: `${usagePct}%` }}
            />
          </div>
        </div>
      )}

      {/* context meter (F4) */}
      {ctxUsage && ctxUsage.limit > 0 && (
        <div className="sunday-agent-ctx" title={Object.entries(ctxUsage.breakdown).map(([k, v]) => `${k}: ${v}`).join(', ')}>
          <span className="sunday-agent-ctx-pill">
            Context {Math.round(ctxUsage.percent)}% · {ctxUsage.pinnedCount} pinned
          </span>
          <div className="sunday-agent-burn-bar">
            <div
              className="sunday-agent-burn-fill ctx"
              style={{ width: `${Math.min(100, ctxUsage.percent)}%` }}
            />
          </div>
        </div>
      )}

      {/* messages */}
      <div className="sunday-agent-messages" ref={listRef}>
        {messages.length === 0 && !sending && (
          <div className="sunday-agent-empty">
            <span className="sunday-agent-empty-sun" aria-hidden="true">
              ☀️
            </span>
            <div className="sunday-agent-empty-title">Ask Sunday anything…</div>
            {access && needsSignIn(access) ? (
              <SignInCard access={access} signIn={() => accountService.signIn()} onSignedIn={onSignedIn} />
            ) : (
              <div className="sunday-agent-suggestions">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className="sunday-agent-suggestion"
                    onClick={() => setInput(s)}
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {messages.map((m, i) => {
          const plan = m.role === 'assistant' ? parsePlanFromText(m.content) : null;
          return (
            <div key={i} className={`sunday-agent-msg ${m.role}`}>
              <div className="sunday-agent-bubble">
                {m.role === 'user' ? (
                  m.content
                ) : plan ? (
                  <>
                    <PlanCard steps={plan.steps} />
                    {plan.rest && <Markdown source={plan.rest} />}
                  </>
                ) : (
                  <Markdown source={m.content} />
                )}
              </div>
            </div>
          );
        })}

        {sending && (
          <div className="sunday-agent-msg assistant">
            <div className="sunday-agent-bubble sunday-agent-shimmer" aria-label="Thinking">
              <span />
              <span />
              <span />
            </div>
          </div>
        )}

        {approval && !sending && (
          <div className="sunday-agent-approval" role="group" aria-label="Approval needed">
            <div className="sunday-agent-approval-text">
              The agent wants to {approval.what}.
              {approval.detail && <code>{approval.detail}</code>}
              {approvalError && <span className="sunday-agent-approval-error">{approvalError}</span>}
            </div>
            <div className="sunday-agent-approval-actions">
              <button
                type="button"
                className="sunday-agent-budget-continue"
                onClick={() => {
                  const ask = approval;
                  void agentService.approveTool(ask.tool).then((r) => {
                    if (!r.ok) {
                      setApprovalError(r.error ?? 'Could not allow it.');
                      return;
                    }
                    setApproval(null);
                    void doSend(`You can now ${ask.what}. Please continue.`);
                  });
                }}
              >
                Allow for this session
              </button>
              <button type="button" className="sunday-btn" onClick={() => setApproval(null)}>
                Not now
              </button>
            </div>
          </div>
        )}

        {budgetPaused && !sending && (
          <div className="sunday-agent-budget">
            <span>Hard budget hit — the agent paused before continuing.</span>
            <button
              type="button"
              className="sunday-agent-budget-continue"
              onClick={handleContinue}
            >
              Continue +10
            </button>
          </div>
        )}
      </div>

      {/* Activity / trace (real daemon tool calls, timed) */}
      <TracePanel />

      {/* input */}
      <div className="sunday-agent-input-area">
        {designChip && (
          <div className="sunday-design-chip" title={`Picked on ${designChip.url}`}>
            <span className="sunday-design-chip-label">Design</span>
            <span className="sunday-design-chip-tag">&lt;{designChip.tag}&gt;</span>
            <span className="sunday-design-chip-sel">{designChip.selector}</span>
            {designChip.text && (
              <span className="sunday-design-chip-text">“{designChip.text}”</span>
            )}
            <button
              type="button"
              className="sunday-design-chip-x"
              onClick={() => clearDesignChip()}
              aria-label="Remove design context"
              title="Remove design context"
            >
              ✕
            </button>
          </div>
        )}
        {estimate && (
          <span className="sunday-agent-estimate" title={estimate.rationale}>
            ~{estimate.min}–{estimate.max} requests · {estimate.confidence} confidence
          </span>
        )}
        {access && needsSignIn(access) && messages.length > 0 && (
          <SignInCard access={access} signIn={() => accountService.signIn()} onSignedIn={onSignedIn} compact />
        )}
        <div className="sunday-agent-input-row">
          <textarea
            ref={inputRef}
            className="sunday-agent-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask Sunday anything…"
            rows={1}
            aria-label="Message Sunday Agent"
          />
          {voiceOn && window.sunday?.voice && (
            <MicButton bridge={window.sunday.voice} onText={putSpoken} onNote={setVoiceNote} disabled={sending} />
          )}
          <button
            type="button"
            className="sunday-agent-send"
            onClick={handleSendClick}
            disabled={sending || !input.trim()}
            title="Send (Enter)"
            aria-label="Send"
          >
            ➤
          </button>
        </div>
        <div className="sunday-agent-hint" data-voice-note={voiceNote ? '' : undefined}>{voiceNote ?? 'Enter to send · Shift+Enter for a new line'}</div>
      </div>
    </div>
  );
}
