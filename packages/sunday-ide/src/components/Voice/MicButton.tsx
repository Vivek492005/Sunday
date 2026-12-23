/**
 * The microphone button beside a message box (agent panel, Sunday Chat).
 * Click to start, click again to stop; Esc cancels. The recording becomes
 * text on this computer and lands at the cursor. Status lines ("Listening
 * 0:04…", "Didn't catch any words") go to the parent through `onNote`, so
 * they replace the box's hint line instead of adding another one.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MAX_RECORD_MS,
  formatElapsed,
  micError,
  startRecording,
  type Recording,
  type VoiceBridge,
  type VoiceStatus,
} from '../../services/voiceRecorder';
import './voice.css';

type Phase = 'idle' | 'starting' | 'recording' | 'working';

export interface MicButtonProps {
  bridge: VoiceBridge;
  /** The recognised words; the parent puts them at the cursor. */
  onText: (text: string) => void;
  /** A one-line status for the hint line, or null to show the usual hint. */
  onNote: (note: string | null) => void;
  disabled?: boolean;
}

export function MicButton({ bridge, onText, onNote, disabled }: MicButtonProps) {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const recording = useRef<Recording | null>(null);
  const timers = useRef<{ tick?: number; limit?: number }>({});
  const started = useRef(0);
  const noteTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void bridge.status().then((s) => live && setStatus(s), () => live && setStatus({ available: false, reason: '' }));
    return () => {
      live = false;
    };
  }, [bridge]);

  /** A message that clears itself, so a stale error never sits under the box. */
  const say = useCallback(
    (note: string | null, clearAfterMs?: number) => {
      window.clearTimeout(noteTimer.current);
      onNote(note);
      if (note && clearAfterMs) noteTimer.current = window.setTimeout(() => onNote(null), clearAfterMs);
    },
    [onNote],
  );

  const clearTimers = () => {
    window.clearInterval(timers.current.tick);
    window.clearTimeout(timers.current.limit);
    timers.current = {};
  };

  const stop = useCallback(async () => {
    const rec = recording.current;
    if (!rec) return;
    recording.current = null;
    clearTimers();
    setPhase('working');
    say('Turning your words into text on this computer…');
    try {
      const samples = await rec.stop();
      const r = await bridge.transcribe(samples);
      if (!r.ok) say(r.error, 8000);
      else if (!r.heard) say("Didn't catch any words. Try again a little closer to the microphone.", 6000);
      else {
        say(null);
        onText(r.text);
      }
    } catch (err) {
      say(`The recording could not be read: ${String((err as Error)?.message ?? err).slice(0, 120)}`, 8000);
    } finally {
      setPhase('idle');
    }
  }, [bridge, onText, say]);

  const cancel = useCallback(() => {
    const rec = recording.current;
    if (!rec) return;
    recording.current = null;
    clearTimers();
    rec.cancel();
    setPhase('idle');
    say('Recording cancelled.', 3000);
  }, [say]);

  const start = useCallback(async () => {
    setPhase('starting');
    say(null);
    try {
      if (!(await bridge.prepare())) {
        setPhase('idle');
        say('Sunday is not allowed to use the microphone. Allow it in your system\'s privacy settings.', 8000);
        return;
      }
      recording.current = await startRecording();
    } catch (err) {
      setPhase('idle');
      say(micError(err), 8000);
      return;
    }
    started.current = Date.now();
    setPhase('recording');
    const listening = () => say(`Listening ${formatElapsed(Date.now() - started.current)} · click the microphone to stop, Esc to cancel`);
    listening();
    timers.current.tick = window.setInterval(listening, 250);
    timers.current.limit = window.setTimeout(() => void stop(), MAX_RECORD_MS);
  }, [bridge, say, stop]);

  // Esc cancels a recording, wherever focus is.
  useEffect(() => {
    if (phase !== 'recording') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [phase, cancel]);

  // Leaving the view stops the microphone.
  useEffect(
    () => () => {
      clearTimers();
      window.clearTimeout(noteTimer.current);
      recording.current?.cancel();
      recording.current = null;
    },
    [],
  );

  if (!status?.available) return null;
  const label = phase === 'recording' ? 'Stop and use what you said' : phase === 'working' ? 'Turning speech into text' : 'Speak instead of typing';
  return (
    <button
      type="button"
      className={`sunday-mic ${phase}`}
      data-voice-state={phase}
      onClick={() => void (phase === 'recording' ? stop() : start())}
      disabled={disabled || phase === 'starting' || phase === 'working'}
      title={label}
      aria-label={label}
      aria-pressed={phase === 'recording'}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
        <path d="M12 17.5V21" />
      </svg>
    </button>
  );
}
