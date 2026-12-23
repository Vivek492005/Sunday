// Unit tests for local speech-to-text's pure parts (mel features, greedy
// decoding rules) and its refusal to start without model files. The real
// model runs in the IDE's live test (packages/sunday-ide/electron/voice.live.test.ts).
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  cleanTranscript,
  hzToMel,
  LOCAL_SPEECH_FILES,
  localSpeechModelReady,
  LocalSpeechToText,
  logMelSpectrogram,
  MAX_SAMPLES,
  melFilterBank,
  melToHz,
  N_FRAMES,
  N_MELS,
  nextToken,
  ORT_RUNTIME_FILES,
  pickLanguage,
  SAMPLE_RATE,
  TOKENS,
} from './local-speech.js';

const BINS = 201;
const sine = (hz: number, seconds: number, amp = 0.5) =>
  Float32Array.from({ length: Math.round(seconds * SAMPLE_RATE) }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE));

/** Band with the most energy in frame t. */
function loudestBand(mel: Float32Array, t: number): number {
  let best = 0;
  for (let m = 1; m < N_MELS; m++) if (mel[m * N_FRAMES + t]! > mel[best * N_FRAMES + t]!) best = m;
  return best;
}

describe('mel scale and filter bank', () => {
  it('uses the Slaney mel scale: linear below 1 kHz, logarithmic above, and invertible', () => {
    expect(hzToMel(0)).toBe(0);
    expect(hzToMel(600)).toBeCloseTo(9, 9);
    expect(hzToMel(1000)).toBeCloseTo(15, 9);
    expect(hzToMel(6400)).toBeCloseTo(42, 9);
    for (const hz of [0, 100, 999, 1000, 2500, 8000]) expect(melToHz(hzToMel(hz))).toBeCloseTo(hz, 6);
  });

  it('builds 80 non-negative triangles whose peaks rise with frequency and cover 0–8 kHz', () => {
    const w = melFilterBank();
    expect(w.length).toBe(N_MELS * BINS);
    let lastPeak = -1;
    for (let m = 0; m < N_MELS; m++) {
      const row = w.subarray(m * BINS, (m + 1) * BINS);
      expect(Math.min(...row)).toBeGreaterThanOrEqual(0);
      let peak = 0;
      for (let k = 1; k < BINS; k++) if (row[k]! > row[peak]!) peak = k;
      expect(row[peak]!).toBeGreaterThan(0);
      expect(peak).toBeGreaterThanOrEqual(lastPeak);
      lastPeak = peak;
    }
    // The top filter reaches the last bins below 8 kHz; the bottom one starts at 0 Hz.
    expect(w[(N_MELS - 1) * BINS + BINS - 2]!).toBeGreaterThan(0);
    expect(w[1]!).toBeGreaterThan(0);
  });

  it('scales each wide triangle to unit area (Slaney norm), so loud bands are not just wide ones', () => {
    const w = melFilterBank();
    for (const m of [50, 60, 79]) {
      let sum = 0;
      for (let k = 0; k < BINS; k++) sum += w[m * BINS + k]!;
      // Bins are 40 Hz apart: sum × 40 Hz approximates the triangle's area.
      expect(sum * 40).toBeGreaterThan(0.9);
      expect(sum * 40).toBeLessThan(1.1);
    }
  });
});

describe('log-mel spectrogram', () => {
  it('is 80 × 3000 for any length, cut at 30 s', () => {
    expect(logMelSpectrogram(new Float32Array(10)).length).toBe(N_MELS * N_FRAMES);
    expect(logMelSpectrogram(new Float32Array(MAX_SAMPLES + 5000)).length).toBe(N_MELS * N_FRAMES);
  });

  it('silence becomes the floor everywhere: (log10(1e-10) + 4) / 4 = -1.5', () => {
    const mel = logMelSpectrogram(new Float32Array(SAMPLE_RATE));
    // A loop, not Math.min(...mel): 240 000 arguments overflow the call stack.
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of mel) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    expect(lo).toBeCloseTo(-1.5, 6);
    expect(hi).toBeCloseTo(-1.5, 6);
  });

  it('a 1 kHz tone is loudest in the band centred nearest 1 kHz, and only while it plays', () => {
    const mel = logMelSpectrogram(sine(1000, 1));
    const top = hzToMel(SAMPLE_RATE / 2);
    const centres = Array.from({ length: N_MELS }, (_, m) => melToHz(((m + 1) * top) / (N_MELS + 1)));
    const nearest = centres.reduce((b, c, m) => (Math.abs(c - 1000) < Math.abs(centres[b]! - 1000) ? m : b), 0);
    expect(Math.abs(loudestBand(mel, 50) - nearest)).toBeLessThanOrEqual(1);
    // After the tone (frame 200 = 2 s), the frame sits at the floor of max − 8.
    let max = -Infinity;
    for (const v of mel) max = Math.max(max, v);
    expect(mel[nearest * N_FRAMES + 200]).toBeCloseTo(max - 2, 6);
  });

  it('keeps 8 orders of magnitude below the loudest value and no more', () => {
    const mel = logMelSpectrogram(sine(440, 2));
    let max = -Infinity;
    let min = Infinity;
    for (const v of mel) {
      max = Math.max(max, v);
      min = Math.min(min, v);
    }
    expect(max - min).toBeCloseTo(2, 6); // (max − (max − 8)) / 4
  });

  it('a clip that fills the whole 30 s still has power in the last frames (reflection at the end)', () => {
    const mel = logMelSpectrogram(sine(2000, 30));
    const band = loudestBand(mel, 1500);
    expect(mel[band * N_FRAMES + N_FRAMES - 1]!).toBeGreaterThan(mel[band * N_FRAMES + 1500]! - 0.5);
  });
});

describe('greedy decoding rules', () => {
  const rules = { suppress: new Set([5]), beginSuppress: new Set([220, TOKENS.endOfText]) };
  const logits = (values: Record<number, number>) => {
    const a = new Float32Array(TOKENS.noTimestamps + 10).fill(-100);
    for (const [k, v] of Object.entries(values)) a[Number(k)] = v;
    return a;
  };

  it('picks the highest text token, skipping suppressed ones', () => {
    expect(nextToken(logits({ 5: 9, 7: 3, 8: 4 }), 3, rules)).toBe(8);
  });

  it('never starts with a lone space or end of text, but may end later', () => {
    expect(nextToken(logits({ 220: 9, [TOKENS.endOfText]: 8, 11: 1 }), 0, rules)).toBe(11);
    expect(nextToken(logits({ 220: 9, [TOKENS.endOfText]: 10, 11: 1 }), 1, rules)).toBe(TOKENS.endOfText);
  });

  it('never produces special or timestamp tokens, even when they score highest', () => {
    expect(nextToken(logits({ [TOKENS.startOfTranscript]: 50, [TOKENS.noTimestamps + 5]: 50, 42: 1 }), 2, rules)).toBe(42);
  });

  it('detects the language from the language tokens only', () => {
    const langToId = { '<|en|>': 50259, '<|hi|>': 50276 };
    expect(pickLanguage(logits({ 50259: 1, 50276: 3, 42: 99 }), langToId)).toEqual({ code: 'hi', id: 50276 });
    expect(pickLanguage(logits({ 50259: 4, 50276: 3 }), langToId)).toEqual({ code: 'en', id: 50259 });
  });

  it('cleans whitespace and treats noise markers as nothing heard', () => {
    expect(cleanTranscript('  Add a  contact\nform. ')).toBe('Add a contact form.');
    for (const noise of ['[Music]', '(silence)', ' [BLANK_AUDIO] ', '(inaudible)']) expect(cleanTranscript(noise)).toBe('');
    expect(cleanTranscript('Play music')).toBe('Play music');
  });
});

describe('model files', () => {
  it('needs every model file and the runtime before it is ready, and transcribe() rejects without loading', async () => {
    const model = await mkdtemp(join(tmpdir(), 'sunday-speech-'));
    const wasm = await mkdtemp(join(tmpdir(), 'sunday-speech-wasm-'));
    expect(localSpeechModelReady(undefined, wasm)).toBe(false);
    for (const f of LOCAL_SPEECH_FILES) await writeFile(join(model, f), 'x');
    expect(localSpeechModelReady(model, wasm)).toBe(false);
    for (const f of ORT_RUNTIME_FILES.slice(0, -1)) await writeFile(join(wasm, f), 'x');
    expect(localSpeechModelReady(model, wasm)).toBe(false);
    await writeFile(join(wasm, ORT_RUNTIME_FILES.at(-1)!), 'x');
    expect(localSpeechModelReady(model, wasm)).toBe(true);

    const empty = await mkdtemp(join(tmpdir(), 'sunday-speech-empty-'));
    const stt = new LocalSpeechToText(empty, wasm);
    await expect(stt.transcribe(new Float32Array(16))).rejects.toThrow(/incomplete/);
    // A failed load is not cached, and the queue keeps going.
    await expect(stt.transcribe(new Float32Array(16))).rejects.toThrow(/incomplete/);
    await stt.dispose();
  });
});
