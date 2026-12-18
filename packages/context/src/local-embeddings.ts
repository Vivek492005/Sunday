/**
 * Local sentence embeddings: all-MiniLM-L6-v2 (int8 ONNX, Apache-2.0) run by
 * onnxruntime-web's WebAssembly build. Text and vectors never leave the
 * machine, so this backend keeps the privacy contract in `embeddings.ts`.
 *
 * Nothing here is imported by `index.ts`: only code that wants embeddings
 * (the daemon, the IDE's main process) imports this file, so the VS Code
 * extension bundle does not carry the runtime. The runtime and the model
 * load on the first `embed()` and are released again after `idleMs`
 * without use (about 60 MB of memory while loaded).
 *
 * The model folder holds the five files in {@link LOCAL_EMBED_FILES}: the
 * model and tokenizer (fetched and hash-checked at build time) and the
 * runtime's WebAssembly loader and binary (copied from onnxruntime-web).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { EmbeddingBackend } from './embeddings.js';

/** Identifies the vectors this backend makes; caches key on it. */
export const LOCAL_EMBED_MODEL = 'all-MiniLM-L6-v2-q8';

export const LOCAL_EMBED_FILES = [
  'model_quantized.onnx',
  'tokenizer.json',
  'tokenizer_config.json',
  'ort-wasm-simd-threaded.wasm',
  'ort-wasm-simd-threaded.mjs',
] as const;

/** sentence-transformers' max_seq_length for this model. */
export const LOCAL_EMBED_MAX_TOKENS = 256;
const DIM = 384;
const DEFAULT_IDLE_MS = 5 * 60_000;

/** True when `dir` holds every file the local model needs. */
export function localEmbedModelReady(dir: string | undefined | null): dir is string {
  return !!dir && LOCAL_EMBED_FILES.every((f) => existsSync(join(dir, f)));
}

/** Keep `[CLS] … [SEP]`: cut the middle so the closing token stays last. */
export function truncateTokenIds(ids: number[], max = LOCAL_EMBED_MAX_TOKENS): number[] {
  if (ids.length <= max) return ids;
  return [...ids.slice(0, max - 1), ids[ids.length - 1]!];
}

/** Mean of the token vectors in `hidden` ([tokens × dim]), scaled to length 1. */
export function meanPoolNormalize(hidden: ArrayLike<number>, tokens: number, dim = DIM): Float32Array {
  const v = new Float32Array(dim);
  for (let i = 0; i < tokens; i++) {
    for (let d = 0; d < dim; d++) v[d]! += hidden[i * dim + d]! / tokens;
  }
  let norm = 0;
  for (let d = 0; d < dim; d++) norm += v[d]! * v[d]!;
  norm = Math.sqrt(norm);
  if (norm > 0) for (let d = 0; d < dim; d++) v[d]! /= norm;
  return v;
}

interface LoadedModel {
  embedOne(text: string): Promise<Float32Array>;
  release(): Promise<void>;
}

/** Environment variable naming the folder that holds LOCAL_EMBED_FILES. */
export const EMBED_MODEL_DIR_ENV = 'SUNDAY_EMBED_MODEL_DIR';

let shared: { dir: string; backend: LocalEmbeddingBackend } | undefined;

/**
 * The process-wide backend for the folder in SUNDAY_EMBED_MODEL_DIR, or
 * undefined when it is unset or the folder is incomplete. One instance per
 * folder, so every search shares one loaded model and one queue.
 */
export function localEmbedderFromEnv(env: NodeJS.ProcessEnv = process.env): LocalEmbeddingBackend | undefined {
  const dir = env[EMBED_MODEL_DIR_ENV]?.trim();
  if (!dir || !localEmbedModelReady(dir)) return undefined;
  if (shared?.dir !== dir) {
    void shared?.backend.dispose();
    shared = { dir, backend: new LocalEmbeddingBackend(dir) };
  }
  return shared.backend;
}

export interface LocalEmbeddingOptions {
  /** Release the model after this long without use. Default 5 minutes. */
  idleMs?: number;
}

export class LocalEmbeddingBackend implements EmbeddingBackend {
  readonly name = LOCAL_EMBED_MODEL;
  readonly dim = DIM;
  readonly remote = false;
  private loading: Promise<LoadedModel> | undefined;
  /** One embed at a time: the WebAssembly session runs one request at a time. */
  private queue: Promise<unknown> = Promise.resolve();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly modelDir: string,
    private readonly opts: LocalEmbeddingOptions = {},
  ) {}

  embed(texts: string[]): Promise<Float32Array[]> {
    const job = this.queue.then(async () => {
      const model = await this.load();
      const out: Float32Array[] = [];
      for (const text of texts) {
        out.push(await model.embedOne(text));
        // Each run is synchronous WASM work; yield so the host process (the
        // daemon, or Electron main for the Memory panel) stays responsive.
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      this.armIdleRelease();
      return out;
    });
    this.queue = job.catch(() => undefined);
    return job;
  }

  /** Free the model now; the next `embed()` loads it again. */
  async dispose(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    const loading = this.loading;
    this.loading = undefined;
    if (loading) await loading.then((m) => m.release()).catch(() => undefined);
  }

  private armIdleRelease(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      // Release between requests only: queue behind any embed in flight.
      this.queue = this.queue.then(() => this.dispose());
    }, this.opts.idleMs ?? DEFAULT_IDLE_MS);
    this.idleTimer.unref?.();
  }

  private load(): Promise<LoadedModel> {
    this.loading ??= this.loadNow();
    return this.loading;
  }

  private async loadNow(): Promise<LoadedModel> {
    const dir = this.modelDir;
    if (!localEmbedModelReady(dir)) {
      throw new Error(`local embedding model is incomplete in ${dir}`);
    }
    const ort = await import('onnxruntime-web');
    const { Tokenizer } = await import('@huggingface/tokenizers');
    // The runtime loads its WebAssembly loader by URL; point it at the model
    // folder (a real folder, also in a packaged app) instead of node_modules.
    ort.env.wasm.wasmPaths = `${pathToFileURL(dir).href}/`;
    ort.env.wasm.numThreads = 1;
    const tokenizer = new Tokenizer(
      JSON.parse(readFileSync(join(dir, 'tokenizer.json'), 'utf8')),
      JSON.parse(readFileSync(join(dir, 'tokenizer_config.json'), 'utf8')),
    );
    const session = await ort.InferenceSession.create(readFileSync(join(dir, 'model_quantized.onnx')));
    const output = session.outputNames[0]!;
    const int64 = (ids: number[]) =>
      new ort.Tensor('int64', BigInt64Array.from(ids, (n) => BigInt(n)), [1, ids.length]);
    return {
      async embedOne(text: string): Promise<Float32Array> {
        const ids = truncateTokenIds(tokenizer.encode(text).ids);
        const result = await session.run({
          input_ids: int64(ids),
          attention_mask: int64(ids.map(() => 1)),
          token_type_ids: int64(ids.map(() => 0)),
        });
        const hidden = result[output]!;
        return meanPoolNormalize(hidden.data as Float32Array, ids.length, DIM);
      },
      release: () => session.release(),
    };
  }
}
