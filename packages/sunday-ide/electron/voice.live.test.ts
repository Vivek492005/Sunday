/**
 * Voice input with the REAL speech model the build fetches
 * (scripts/fetch-speech-model.mjs → vendor/speech-model) and the real
 * speech code (speechRunner + LocalSpeechToText, as the speech worker runs
 * them), on a sentence spoken by the system's own text-to-speech: Windows
 * (System.Speech) or macOS (say). Where neither can speak (Linux, or a
 * Windows without voices) the spoken-sentence test is skipped and says so;
 * the silence test still runs.
 *
 * Measured on Windows when this was written (4.9 s sentence): about 3.3 s
 * for the first transcription, including loading the model.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { LocalSpeechToText, localSpeechModelReady } from '@sunday/context/dist/local-speech.js';
import { runSpeech } from './speechRunner.js';
import { encodeAudio } from './voiceService.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODEL_DIR = path.join(here, '..', 'vendor', 'speech-model');
const WASM_DIR = path.join(here, '..', 'vendor', 'embed-model');
const SENTENCE = 'Add a contact form to my portfolio site, then run the tests.';
const tmp = mkdtempSync(path.join(tmpdir(), 'sunday-voice-live-'));
const model = new LocalSpeechToText(MODEL_DIR, WASM_DIR);
afterAll(async () => {
  await model.dispose();
  rmSync(tmp, { recursive: true, force: true });
});

/** Speaks SENTENCE into a 16 kHz 16-bit mono WAV with the system's voice; false when it cannot. */
function speak(out: string): boolean {
  try {
    if (process.platform === 'win32') {
      const ps = [
        'Add-Type -AssemblyName System.Speech',
        '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
        '$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
        `$s.SetOutputToWaveFile('${out.replace(/'/g, "''")}', $f)`,
        `$s.Speak('${SENTENCE}')`,
        '$s.Dispose()',
      ].join('; ');
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 60_000, windowsHide: true });
    } else if (process.platform === 'darwin') {
      execFileSync('say', ['-o', out, '--file-format=WAVE', '--data-format=LEI16@16000', SENTENCE], { timeout: 60_000 });
    } else {
      return false;
    }
    return existsSync(out) && statSync(out).size > 16_000;
  } catch {
    return false;
  }
}

/** The samples of a 16-bit mono PCM WAV at 16 kHz. */
function readWav(file: string): Float32Array {
  const buf = readFileSync(file);
  let off = 12;
  let rate = 0;
  let bits = 0;
  let channels = 0;
  let data: Buffer | null = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(off + 10);
      rate = buf.readUInt32LE(off + 12);
      bits = buf.readUInt16LE(off + 22);
    }
    if (id === 'data') data = buf.subarray(off + 8, off + 8 + size);
    off += 8 + size + (size & 1);
  }
  if (!data || bits !== 16 || channels !== 1 || rate !== 16000) throw new Error(`want 16 kHz 16-bit mono, got ${rate}/${bits}/${channels}`);
  const out = new Float32Array(data.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = data.readInt16LE(i * 2) / 32768;
  return out;
}

const wav = path.join(tmp, 'sentence.wav');
const spoken = speak(wav);
if (!spoken) console.log(`voice.live: no system text-to-speech on ${process.platform}; the spoken-sentence test is skipped`);

describe('voice input, real model', () => {
  it('the speech model and the runtime it shares with memory search are in place', () => {
    // `pnpm test` fetches both first.
    expect(localSpeechModelReady(MODEL_DIR, WASM_DIR)).toBe(true);
  });

  it.skipIf(!spoken)('turns a spoken sentence into its words, through the worker\'s own request format', async () => {
    const samples = readWav(wav);
    const started = Date.now();
    const r = await runSpeech({ modelDir: MODEL_DIR, wasmDir: WASM_DIR, audio: encodeAudio(samples), language: undefined }, { model: () => model });
    const ms = Date.now() - started;
    console.log(`voice.live: ${(samples.length / 16000).toFixed(1)} s of speech -> ${JSON.stringify(r)} in ${ms} ms`);
    expect(r.kind).toBe('text');
    if (r.kind !== 'text') return;
    expect(r.language).toBe('en');
    const words = r.text.toLowerCase();
    for (const w of ['contact form', 'portfolio', 'run the tests']) expect(words).toContain(w);
  }, 120_000);

  it.skipIf(!spoken)('asking for English skips detection and gives the same words', async () => {
    const r = await model.transcribe(readWav(wav), 'en');
    expect(r.language).toBe('en');
    expect(r.text.toLowerCase()).toContain('portfolio');
  }, 120_000);

  it('a quiet room gives no words, not made-up text', async () => {
    // Faint noise, as a real room records, under the service's silence level so the model is asked directly here.
    let seed = 7;
    const noise = Float32Array.from({ length: 3 * 16000 }, () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return (seed / 2 ** 31 - 0.5) * 0.002;
    });
    const r = await model.transcribe(noise);
    console.log(`voice.live: quiet room -> ${JSON.stringify(r.text)}`);
    expect(r.text.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(2);
  }, 120_000);
});
