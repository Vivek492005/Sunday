/**
 * Voice input, renderer side: records the microphone with MediaRecorder,
 * decodes the recording at 16 kHz mono (Whisper's input) and hands the
 * samples to the main process, which turns them into text on this computer
 * (electron/voiceService.ts). Nothing is stored or sent anywhere else.
 */

export const VOICE_RATE = 16000;
/** Whisper hears 30 s at a time; recording stops by itself there. */
export const MAX_RECORD_MS = 30_000;

export type VoiceStatus = { available: true } | { available: false; reason: string };
export type VoiceResult =
  | { ok: true; text: string; heard: boolean; language?: string; ms?: number }
  | { ok: false; error: string };

/** What the IDE window and the Sunday Chat window each expose for voice. */
export interface VoiceBridge {
  status(): Promise<VoiceStatus>;
  /** Asks the system for microphone access where it must (macOS); true when allowed. */
  prepare(): Promise<boolean>;
  transcribe(samples: Float32Array): Promise<VoiceResult>;
}

/**
 * At most 30 s of samples. The recorder stops itself at 30 s, but the decoded
 * audio can run a little past it, and the main process refuses anything
 * longer, so the tail is cut here rather than the whole recording lost.
 */
export function capRecording(mono: Float32Array): Float32Array {
  const max = VOICE_RATE * (MAX_RECORD_MS / 1000);
  return mono.length > max ? mono.slice(0, max) : mono;
}

/** The average of the channels: one mono signal. */
export function downmix(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  if (channels.length === 1) return channels[0]!;
  const n = Math.min(...channels.map((c) => c.length));
  const out = new Float32Array(n);
  for (const c of channels) for (let i = 0; i < n; i++) out[i]! += c[i]! / channels.length;
  return out;
}

/** "0:04", "0:30". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Put spoken text where the cursor is (replacing a selection), with one
 * space between it and the words around it. Returns the new value and where
 * the cursor goes: right after the inserted text.
 */
export function insertTranscript(value: string, start: number, end: number, spoken: string): { value: string; caret: number } {
  const text = spoken.trim();
  const a = Math.max(0, Math.min(start, value.length));
  const b = Math.max(a, Math.min(end, value.length));
  if (!text) return { value, caret: b };
  const before = value.slice(0, a);
  const after = value.slice(b);
  const lead = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const trail = after.length > 0 && !/^[\s.,!?;:)\]]/.test(after) ? ' ' : '';
  const inserted = `${lead}${text}${trail}`;
  return { value: before + inserted + after, caret: before.length + lead.length + text.length };
}

/** A sentence for why the microphone could not start. */
export function micError(err: unknown): string {
  const name = (err as { name?: string })?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Sunday was not allowed to use the microphone.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found.';
  if (name === 'NotReadableError' || name === 'AbortError') return 'The microphone is busy in another app.';
  return `The microphone could not start: ${String((err as Error)?.message ?? err).slice(0, 120)}`;
}

export interface Recording {
  /** Stops and returns the recording as 16 kHz mono samples (at most 30 s). */
  stop(): Promise<Float32Array>;
  /** Stops and throws the recording away. */
  cancel(): void;
}

/** Starts recording the default microphone. Throws what getUserMedia throws. */
export async function startRecording(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false,
  });
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });
  const release = () => {
    for (const t of stream.getTracks()) t.stop();
  };
  recorder.start();
  return {
    async stop() {
      if (recorder.state !== 'inactive') recorder.stop();
      await stopped;
      release();
      const blob = new Blob(chunks, { type: recorder.mimeType });
      if (blob.size === 0) return new Float32Array(0);
      // An offline context at 16 kHz decodes and resamples in one step.
      const ctx = new OfflineAudioContext(1, VOICE_RATE, VOICE_RATE);
      const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
      const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
      return capRecording(downmix(channels));
    },
    cancel() {
      try {
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {
        /* already stopped */
      }
      release();
    },
  };
}
