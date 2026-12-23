/**
 * Voice input: speech to text on this computer. The renderer records the
 * microphone and sends 16 kHz mono samples; whisper-tiny turns them into
 * text in a worker process (speechWorker.ts). Audio and text never leave
 * the machine, and nothing is kept: no recording or transcript is stored.
 */
import { localSpeechModelReady, MAX_SAMPLES, SAMPLE_RATE } from '@sunday/context/dist/local-speech.js';
import type { SpeechResult } from './speechRunner.js';
import { WorkerClient, type SpawnWorker } from './toolWorker.js';

/** Shortest recording worth transcribing. */
export const MIN_SAMPLES = Math.round(0.3 * SAMPLE_RATE);
/** Root-mean-square level below which a recording is treated as silence. */
export const SILENCE_RMS = 0.003;
/** The first transcription loads the model; a full 30 s clip takes a while on slow machines. */
export const VOICE_TIMEOUT_MS = 90_000;
/** A worker with nothing to do for this long is stopped (the model's memory is returned). */
export const VOICE_IDLE_MS = 5 * 60_000;
/** Whisper language codes the Settings screen offers; "auto" detects. */
export const VOICE_LANGUAGES = ['auto', 'en', 'hi', 'es', 'fr', 'de', 'pt', 'it', 'ja', 'zh', 'ko', 'ru', 'ar'] as const;

export type VoiceStatus = { available: true } | { available: false; reason: string };

export type VoiceResult =
  | { ok: true; text: string; heard: boolean; language?: string; ms?: number }
  | { ok: false; error: string };

/** The samples, or why they cannot be transcribed. */
export function checkAudio(input: unknown): Float32Array | string {
  if (!(input instanceof Float32Array)) return 'The recording did not arrive as audio samples.';
  if (input.length < MIN_SAMPLES) return 'The recording was too short. Hold the microphone on while you speak.';
  if (input.length > MAX_SAMPLES) return 'The recording is longer than 30 seconds.';
  for (let i = 0; i < input.length; i++) if (!Number.isFinite(input[i]!)) return 'The recording has broken samples.';
  return input;
}

export function rms(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!;
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

/** "auto" and unknown values mean "detect the language". */
export function languageFor(setting: unknown): string | undefined {
  return typeof setting === 'string' && setting !== 'auto' && (VOICE_LANGUAGES as readonly string[]).includes(setting)
    ? setting
    : undefined;
}

/** The base64 of the samples' bytes, as the worker reads them. */
export function encodeAudio(samples: Float32Array): string {
  const bytes = Buffer.alloc(samples.length * 4);
  for (let i = 0; i < samples.length; i++) bytes.writeFloatLE(samples[i]!, i * 4);
  return bytes.toString('base64');
}

export interface VoiceServiceOptions {
  /** dist-electron/speech-worker.cjs. */
  workerPath: string;
  /** vendor/speech-model (resources/speech-model when packaged). */
  modelDir: string;
  /** The folder with onnxruntime-web's WebAssembly (the embedding model's). */
  wasmDir: string;
  execPath?: string;
  spawn?: SpawnWorker;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  idleMs?: number;
  ready?: (modelDir: string, wasmDir: string) => boolean;
}

export class VoiceService {
  private readonly worker: WorkerClient<SpeechResult>;

  constructor(private readonly o: VoiceServiceOptions) {
    this.worker = new WorkerClient<SpeechResult>({
      name: 'Voice input',
      workerPath: o.workerPath,
      errorResult: (error) => ({ kind: 'error', error }),
      timeoutMessage: 'Turning the recording into text took too long',
      timeoutMs: o.timeoutMs ?? VOICE_TIMEOUT_MS,
      idleMs: o.idleMs ?? VOICE_IDLE_MS,
      execPath: o.execPath,
      spawn: o.spawn,
      env: o.env,
    });
  }

  status(): VoiceStatus {
    return (this.o.ready ?? localSpeechModelReady)(this.o.modelDir, this.o.wasmDir)
      ? { available: true }
      : { available: false, reason: 'The speech model is missing from this copy of Sunday. Reinstall Sunday to get voice input back.' };
  }

  /** Always resolves. Silence is answered here, without starting the model. */
  async transcribe(input: unknown, languageSetting: unknown): Promise<VoiceResult> {
    const samples = checkAudio(input);
    if (typeof samples === 'string') return { ok: false, error: samples };
    const status = this.status();
    if (!status.available) return { ok: false, error: status.reason };
    if (rms(samples) < SILENCE_RMS) return { ok: true, text: '', heard: false };
    const r = await this.worker.request({
      modelDir: this.o.modelDir,
      wasmDir: this.o.wasmDir,
      audio: encodeAudio(samples),
      language: languageFor(languageSetting),
    });
    if (r.kind === 'error') return { ok: false, error: r.error };
    return { ok: true, text: r.text, heard: r.text.length > 0, language: r.language, ms: r.ms };
  }

  dispose(): void {
    this.worker.dispose();
  }
}
