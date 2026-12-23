/**
 * Local speech-to-text: OpenAI's whisper-tiny (int8 ONNX export by Xenova)
 * on onnxruntime-web's WebAssembly runtime, in the process that imports this
 * file. Audio never leaves the machine.
 *
 * Nothing here is imported by `index.ts`: only the IDE's main process imports
 * this file (like local-embeddings.ts). The model files come from
 * packages/sunday-ide/scripts/fetch-speech-model.mjs, pinned by revision and
 * SHA-256; the WebAssembly runtime is the one the embedding model ships with.
 *
 * Pipeline (OpenAI whisper/audio.py and decoding.py, greedy):
 *   16 kHz mono samples → 30 s window → 80-band log-mel spectrogram →
 *   encoder → language token (or the one asked for) → transcribe, no
 *   timestamps → greedy tokens until end of text → text.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const LOCAL_SPEECH_MODEL = 'whisper-tiny-q8';

/** Files the speech model folder must hold. */
export const LOCAL_SPEECH_FILES = [
  'encoder_model_quantized.onnx',
  'decoder_model_quantized.onnx',
  'tokenizer.json',
  'generation_config.json',
] as const;

/** onnxruntime-web's loader and WebAssembly, shipped with the embedding model. */
export const ORT_RUNTIME_FILES = ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs'] as const;

export const SAMPLE_RATE = 16000;
const N_FFT = 400;
const HOP = 160;
export const N_MELS = 80;
/** Whisper hears 30 s at a time. */
export const MAX_SAMPLES = 30 * SAMPLE_RATE;
export const N_FRAMES = MAX_SAMPLES / HOP;
const BINS = N_FFT / 2 + 1;

/** Token ids of the multilingual Whisper vocabulary. */
export const TOKENS = { endOfText: 50257, startOfTranscript: 50258, transcribe: 50359, noTimestamps: 50363 } as const;
/** Longest transcript, in tokens (half Whisper's 448-token context). */
const MAX_NEW_TOKENS = 224;
const DEFAULT_IDLE_MS = 5 * 60_000;

/** True when `modelDir` has every model file and `wasmDir` the runtime. */
export function localSpeechModelReady(modelDir: string | undefined | null, wasmDir: string | undefined | null): boolean {
  return (
    !!modelDir &&
    !!wasmDir &&
    LOCAL_SPEECH_FILES.every((f) => existsSync(join(modelDir, f))) &&
    ORT_RUNTIME_FILES.every((f) => existsSync(join(wasmDir, f)))
  );
}

// --------------------------------------------------------------- features

/** Slaney mel scale (librosa's default, as Whisper uses). */
export function hzToMel(hz: number): number {
  return hz < 1000 ? (3 * hz) / 200 : 15 + (27 * Math.log(hz / 1000)) / Math.log(6.4);
}

export function melToHz(mel: number): number {
  return mel < 15 ? (200 * mel) / 3 : 1000 * Math.exp((Math.log(6.4) * (mel - 15)) / 27);
}

/**
 * The 80 × 201 mel filter bank of librosa.filters.mel(sr=16000, n_fft=400,
 * n_mels=80): triangles between Slaney-mel points from 0 Hz to 8 kHz, each
 * scaled to unit area ("slaney" norm). Row-major: filter m, FFT bin k at m*201+k.
 */
export function melFilterBank(): Float32Array {
  const fft = Float64Array.from({ length: BINS }, (_, k) => (k * SAMPLE_RATE) / N_FFT);
  const top = hzToMel(SAMPLE_RATE / 2);
  const hz = Float64Array.from({ length: N_MELS + 2 }, (_, i) => melToHz((i * top) / (N_MELS + 1)));
  const w = new Float32Array(N_MELS * BINS);
  for (let m = 0; m < N_MELS; m++) {
    const lo = hz[m]!;
    const mid = hz[m + 1]!;
    const hi = hz[m + 2]!;
    const area = 2 / (hi - lo);
    for (let k = 0; k < BINS; k++) {
      const up = (fft[k]! - lo) / (mid - lo);
      const down = (hi - fft[k]!) / (hi - mid);
      w[m * BINS + k] = Math.max(0, Math.min(up, down)) * area;
    }
  }
  return w;
}

let tables: { win: Float64Array; cos: Float64Array; sin: Float64Array; filters: Float32Array } | undefined;
function dftTables(): NonNullable<typeof tables> {
  if (!tables) {
    const win = Float64Array.from({ length: N_FFT }, (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N_FFT));
    const cos = new Float64Array(BINS * N_FFT);
    const sin = new Float64Array(BINS * N_FFT);
    for (let k = 0; k < BINS; k++) {
      for (let n = 0; n < N_FFT; n++) {
        const a = (2 * Math.PI * k * n) / N_FFT;
        cos[k * N_FFT + n] = Math.cos(a);
        sin[k * N_FFT + n] = Math.sin(a);
      }
    }
    tables = { win, cos, sin, filters: melFilterBank() };
  }
  return tables;
}

/**
 * Whisper's input: the 80 × 3000 log-mel spectrogram of the first 30 s of
 * `samples` (16 kHz mono, zero-padded to 30 s). Periodic Hann window of 400,
 * hop 160, reflect padding, power spectrum, mel filters, log10 floored at
 * 1e-10, then everything below (max − 8) raised to it, then (x + 4) / 4.
 * Row-major: band m, frame t at m*3000+t.
 */
export function logMelSpectrogram(samples: Float32Array): Float32Array {
  const { win, cos, sin, filters } = dftTables();
  const n = Math.min(samples.length, MAX_SAMPLES);
  const x = new Float32Array(MAX_SAMPLES);
  x.set(samples.subarray(0, n));
  const at = (i: number): number => {
    if (i < 0) i = -i;
    if (i >= MAX_SAMPLES) i = 2 * (MAX_SAMPLES - 1) - i;
    return x[i]!;
  };
  const mel = new Float32Array(N_MELS * N_FRAMES);
  const frame = new Float64Array(N_FFT);
  const power = new Float64Array(BINS);
  for (let t = 0; t < N_FRAMES; t++) {
    const start = t * HOP - N_FFT / 2;
    // A frame that starts past the audio reads only zeros: directly, and also
    // where the last frame reflects at the 30 s end (indices >= 2*MAX - 401 - start,
    // which is past n too). Skip its DFT.
    if (start > n) continue;
    for (let i = 0; i < N_FFT; i++) frame[i] = at(start + i) * win[i]!;
    for (let k = 0; k < BINS; k++) {
      let re = 0;
      let im = 0;
      const o = k * N_FFT;
      for (let i = 0; i < N_FFT; i++) {
        re += frame[i]! * cos[o + i]!;
        im -= frame[i]! * sin[o + i]!;
      }
      power[k] = re * re + im * im;
    }
    for (let m = 0; m < N_MELS; m++) {
      let s = 0;
      const o = m * BINS;
      for (let k = 0; k < BINS; k++) s += filters[o + k]! * power[k]!;
      mel[m * N_FRAMES + t] = s;
    }
  }
  let max = -Infinity;
  for (let i = 0; i < mel.length; i++) {
    const v = Math.log10(Math.max(mel[i]!, 1e-10));
    mel[i] = v;
    if (v > max) max = v;
  }
  for (let i = 0; i < mel.length; i++) mel[i] = (Math.max(mel[i]!, max - 8) + 4) / 4;
  return mel;
}

// --------------------------------------------------------------- decoding

export interface DecodeRules {
  /** generation_config.json suppress_tokens: never produced. */
  suppress: ReadonlySet<number>;
  /** begin_suppress_tokens: never the first token (a lone space, end of text). */
  beginSuppress: ReadonlySet<number>;
}

/**
 * The next token by greedy choice: the highest logit among ordinary text
 * tokens and end of text. Special and timestamp tokens (ids above end of
 * text) never appear in a transcript.
 */
export function nextToken(logits: ArrayLike<number>, step: number, rules: DecodeRules): number {
  let best: number = TOKENS.endOfText;
  let bestValue = -Infinity;
  for (let k = 0; k <= TOKENS.endOfText && k < logits.length; k++) {
    if (rules.suppress.has(k)) continue;
    if (step === 0 && rules.beginSuppress.has(k)) continue;
    const v = logits[k]!;
    if (v > bestValue) {
      bestValue = v;
      best = k;
    }
  }
  return best;
}

/** The language token with the highest logit, and its code ("en", "hi"…). */
export function pickLanguage(logits: ArrayLike<number>, langToId: Record<string, number>): { code: string; id: number } {
  let code = 'en';
  let id = langToId['<|en|>'] ?? 50259;
  let bestValue = -Infinity;
  for (const [token, tokenId] of Object.entries(langToId)) {
    const v = logits[tokenId];
    if (v !== undefined && v > bestValue) {
      bestValue = v;
      id = tokenId;
      code = token.replace(/^<\|/, '').replace(/\|>$/, '');
    }
  }
  return { code, id };
}

/** Collapse whitespace; a transcript of only noise markers counts as nothing heard. */
export function cleanTranscript(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return /^[[(]?\s*(music|silence|blank_audio|no speech|inaudible)\s*[\])]?\.?$/i.test(t) ? '' : t;
}

// --------------------------------------------------------------- model

export interface Transcript {
  text: string;
  /** Whisper language code, e.g. "en" or "hi". */
  language: string;
  /** Milliseconds spent in the model. */
  ms: number;
}

interface LoadedSpeech {
  transcribe(samples: Float32Array, language?: string): Promise<Transcript>;
  release(): Promise<void>;
}

export interface LocalSpeechOptions {
  /** Release the model after this long without use. Default 5 minutes. */
  idleMs?: number;
}

/**
 * whisper-tiny on this machine. Loads on first use, transcribes one clip at
 * a time, and releases the model after a while without use.
 */
export class LocalSpeechToText {
  readonly name = LOCAL_SPEECH_MODEL;
  private loading: Promise<LoadedSpeech> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly idleMs: number;

  constructor(
    private readonly modelDir: string,
    private readonly wasmDir: string,
    options: LocalSpeechOptions = {},
  ) {
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  }

  /** Text of the first 30 s of `samples` (16 kHz mono, −1…1). `language` skips detection. */
  transcribe(samples: Float32Array, language?: string): Promise<Transcript> {
    const run = this.queue.then(async () => {
      if (this.idleTimer) clearTimeout(this.idleTimer);
      try {
        const model = await this.load();
        return await model.transcribe(samples, language);
      } finally {
        this.idleTimer = setTimeout(() => void this.dispose(), this.idleMs);
        this.idleTimer.unref?.();
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async dispose(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const loading = this.loading;
    this.loading = undefined;
    if (!loading) return;
    try {
      await (await loading).release();
    } catch {
      // Never loaded: nothing to release.
    }
  }

  private load(): Promise<LoadedSpeech> {
    if (!this.loading) {
      this.loading = this.loadNow();
      // A failed load is retried on the next call instead of cached forever.
      this.loading.catch(() => {
        this.loading = undefined;
      });
    }
    return this.loading;
  }

  private async loadNow(): Promise<LoadedSpeech> {
    const { modelDir, wasmDir } = this;
    if (!localSpeechModelReady(modelDir, wasmDir)) throw new Error(`speech model is incomplete in ${modelDir}`);
    const ort = await import('onnxruntime-web');
    const { Tokenizer } = await import('@huggingface/tokenizers');
    ort.env.wasm.wasmPaths = `${pathToFileURL(wasmDir).href}/`;
    ort.env.wasm.numThreads = 1;
    const gen = JSON.parse(readFileSync(join(modelDir, 'generation_config.json'), 'utf8')) as {
      lang_to_id?: Record<string, number>;
      suppress_tokens?: number[];
      begin_suppress_tokens?: number[];
    };
    const langToId = gen.lang_to_id ?? {};
    const rules: DecodeRules = {
      suppress: new Set(gen.suppress_tokens ?? []),
      beginSuppress: new Set(gen.begin_suppress_tokens ?? [220, TOKENS.endOfText]),
    };
    const tokenizer = new Tokenizer(JSON.parse(readFileSync(join(modelDir, 'tokenizer.json'), 'utf8')), {});
    const encoder = await ort.InferenceSession.create(readFileSync(join(modelDir, 'encoder_model_quantized.onnx')));
    const decoder = await ort.InferenceSession.create(readFileSync(join(modelDir, 'decoder_model_quantized.onnx')));

    return {
      async transcribe(samples: Float32Array, language?: string): Promise<Transcript> {
        const started = Date.now();
        const features = new ort.Tensor('float32', logMelSpectrogram(samples), [1, N_MELS, N_FRAMES]);
        const hidden = (await encoder.run({ input_features: features }))[encoder.outputNames[0]!]!;
        const lastLogits = async (ids: number[]): Promise<Float32Array> => {
          const out = await decoder.run({
            input_ids: new ort.Tensor('int64', BigInt64Array.from(ids, (n) => BigInt(n)), [1, ids.length]),
            encoder_hidden_states: hidden,
          });
          const logits = out.logits!;
          const vocab = logits.dims[2]!;
          return (logits.data as Float32Array).slice((ids.length - 1) * vocab, ids.length * vocab);
        };
        const asked = language ? langToId[`<|${language}|>`] : undefined;
        const lang = asked !== undefined
          ? { code: language!, id: asked }
          : pickLanguage(await lastLogits([TOKENS.startOfTranscript]), langToId);
        const ids: number[] = [TOKENS.startOfTranscript, lang.id, TOKENS.transcribe, TOKENS.noTimestamps];
        const prompt = ids.length;
        for (let step = 0; step < MAX_NEW_TOKENS; step++) {
          const token = nextToken(await lastLogits(ids), step, rules);
          if (token === TOKENS.endOfText) break;
          ids.push(token);
        }
        const text = cleanTranscript(tokenizer.decode(ids.slice(prompt), { skip_special_tokens: true }));
        return { text, language: lang.code, ms: Date.now() - started };
      },
      release: async () => {
        await encoder.release();
        await decoder.release();
      },
    };
  }
}
