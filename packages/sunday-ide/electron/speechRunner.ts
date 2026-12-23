/**
 * One transcription, as the speech worker (speechWorker.ts) runs it, with
 * the model passed in so tests need no model files. Audio arrives as the
 * base64 of 16 kHz mono float32 samples (see voiceService.encodeAudio).
 */

export interface SpeechRequest {
  modelDir: string;
  wasmDir: string;
  /** base64 of little-endian float32 samples, 16 kHz mono. */
  audio: string;
  /** Whisper language code, or undefined to detect it. */
  language?: string;
}

export type SpeechResult =
  | { kind: 'text'; text: string; language: string; ms: number }
  | { kind: 'error'; error: string };

export interface SpeechModel {
  transcribe(samples: Float32Array, language?: string): Promise<{ text: string; language: string; ms: number }>;
}

/** Samples from the base64 the IDE sends, or a reason they are unusable. */
export function decodeAudio(b64: unknown): Float32Array | string {
  if (typeof b64 !== 'string' || b64.length === 0) return 'no audio';
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.length === 0 || bytes.length % 4 !== 0) return 'audio is not whole float32 samples';
  const samples = new Float32Array(bytes.length / 4);
  for (let i = 0; i < samples.length; i++) samples[i] = bytes.readFloatLE(i * 4);
  return samples;
}

export async function runSpeech(
  req: SpeechRequest,
  deps: { model: (modelDir: string, wasmDir: string) => SpeechModel },
): Promise<SpeechResult> {
  const samples = decodeAudio(req.audio);
  if (typeof samples === 'string') return { kind: 'error', error: samples };
  try {
    const t = await deps.model(req.modelDir, req.wasmDir).transcribe(samples, req.language);
    return { kind: 'text', text: t.text, language: t.language, ms: t.ms };
  } catch (err) {
    return { kind: 'error', error: `Could not turn the recording into text: ${String((err as Error)?.message ?? err).slice(0, 200)}` };
  }
}
