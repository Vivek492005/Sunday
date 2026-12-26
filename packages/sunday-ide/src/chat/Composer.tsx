/**
 * Sunday Chat's message box: the text, then a row with the model picker,
 * voice input and Send (or Stop while a reply is written). The home screen
 * shows it large in the middle; a conversation docks it at the bottom.
 */
import { useLayoutEffect, type RefObject } from 'react';
import type { SundayChatAPI } from '../../electron/chatPreload';
import type { PickerOption } from '../services/agentModels';
import { enterToSend } from '../components/Agent/enterToSend';
import { MicButton } from '../components/Voice/MicButton';
import { ModelOptions } from '../components/Models/ModelOptions';
import { ArrowUpIcon, StopIcon } from '../components/icons';

interface Props {
  size: 'home' | 'docked';
  boxRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  busy: boolean;
  stopping: boolean;
  blocked: boolean;
  placeholder: string;
  options: PickerOption[];
  model: string;
  onModel: (id: string) => void;
  voice: SundayChatAPI['voice'] | null;
  onSpoken: (text: string) => void;
  onVoiceNote: (note: string | null) => void;
}

export function Composer(p: Props) {
  // The box grows with its text, up to about eight lines (more on the home screen).
  const max = p.size === 'home' ? 260 : 200;
  useLayoutEffect(() => {
    const el = p.boxRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
  }, [p.value, p.boxRef, max]);

  return (
    <div className={`sunday-chat-box ${p.size}`}>
      <textarea
        ref={p.boxRef}
        className="sunday-chat-input"
        value={p.value}
        rows={p.size === 'home' ? 2 : 1}
        placeholder={p.placeholder}
        aria-label="Message"
        disabled={p.blocked}
        onChange={(e) => p.onChange(e.target.value)}
        onKeyDown={(e) => {
          const text = enterToSend({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, value: e.currentTarget.value });
          if (text === null) return;
          e.preventDefault();
          p.onSend(text);
        }}
        autoFocus
      />
      <div className="sunday-chat-box-row">
        <span className="sunday-chat-box-spacer" />
        {p.options.length > 0 && (
          <select
            className="sunday-chat-model"
            value={p.model}
            onChange={(e) => p.onModel(e.target.value)}
            aria-label="Model"
            title="Model"
            disabled={p.busy}
          >
            <ModelOptions options={p.options} />
          </select>
        )}
        {p.voice && <MicButton bridge={p.voice} onText={p.onSpoken} onNote={p.onVoiceNote} disabled={p.blocked || p.busy} />}
        {p.busy ? (
          <button type="button" className="sunday-chat-send stop" onClick={p.onStop} disabled={p.stopping} title="Stop" aria-label="Stop">
            <StopIcon size={15} />
          </button>
        ) : (
          <button
            type="button"
            className="sunday-chat-send"
            onClick={() => p.onSend(p.value)}
            disabled={p.blocked || !p.value.trim()}
            title="Send (Enter)"
            aria-label="Send"
          >
            <ArrowUpIcon size={16} />
          </button>
        )}
      </div>
    </div>
  );
}
