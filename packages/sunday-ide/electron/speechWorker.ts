/**
 * The speech worker: a child process on Electron's own Node
 * (ELECTRON_RUN_AS_NODE=1), started by voiceService.ts on the first
 * recording and kept while recordings keep coming (the model loads once).
 * whisper-tiny runs here, so a transcription never blocks the IDE.
 * Requests and replies: workerLoop.ts.
 */
import { LocalSpeechToText } from '@sunday/context/dist/local-speech.js';
import { runSpeech, type SpeechRequest } from './speechRunner.js';
import { serveRequests } from './workerLoop.js';

const models = new Map<string, LocalSpeechToText>();

function model(modelDir: string, wasmDir: string): LocalSpeechToText {
  const key = `${modelDir}\n${wasmDir}`;
  let m = models.get(key);
  if (!m) {
    // The IDE stops this worker when idle, so the model never needs its own idle release.
    m = new LocalSpeechToText(modelDir, wasmDir, { idleMs: 2 ** 31 - 1 });
    models.set(key, m);
  }
  return m;
}

serveRequests<SpeechRequest & { id: number }>((req) => runSpeech(req, { model }));
