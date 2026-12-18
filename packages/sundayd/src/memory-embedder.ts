/**
 * The local embedding model behind meaning-based memory search. The IDE
 * ships it (scripts/fetch-embed-model.mjs) and passes its folder in
 * SUNDAY_EMBED_MODEL_DIR; without it, memory search stays word-based.
 *
 * Deep import on purpose: @sunday/context's index stays free of the ONNX
 * runtime, so packages that bundle the index never pull it in.
 */
export { localEmbedderFromEnv as memoryEmbedder } from '@sunday/context/dist/local-embeddings.js';

let warned = false;

/** Logs the first meaning-search failure; later ones fall back quietly. */
export function warnMeaningSearchFailed(e: unknown): void {
  if (warned) return;
  warned = true;
  process.stderr.write(`sundayd: meaning-based memory search failed, using word search: ${(e as Error)?.message ?? e}\n`);
}
