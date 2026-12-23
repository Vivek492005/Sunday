import { describe, expect, it } from 'vitest';
import { decodeAudio, runSpeech, type SpeechModel } from './speechRunner.js';
import { encodeAudio } from './voiceService.js';

describe('speech runner', () => {
  it('reads back exactly the samples the IDE encoded', () => {
    const samples = Float32Array.from([0, 0.5, -0.25, 1, -1, 1e-7]);
    const back = decodeAudio(encodeAudio(samples));
    expect(back).toBeInstanceOf(Float32Array);
    expect(Array.from(back as Float32Array)).toEqual(Array.from(samples));
  });

  it('refuses audio that is missing or not whole float32 samples', () => {
    expect(decodeAudio(undefined)).toMatch(/no audio/);
    expect(decodeAudio('')).toMatch(/no audio/);
    expect(decodeAudio(Buffer.from([1, 2, 3]).toString('base64'))).toMatch(/whole float32/);
  });

  it('passes samples and language to the model and returns its text', async () => {
    const seen: { n: number; language?: string }[] = [];
    const model: SpeechModel = {
      transcribe: async (s, language) => {
        seen.push({ n: s.length, language });
        return { text: 'run the tests', language: language ?? 'en', ms: 12 };
      },
    };
    const r = await runSpeech({ modelDir: 'm', wasmDir: 'w', audio: encodeAudio(new Float32Array(8000)), language: 'hi' }, { model: () => model });
    expect(r).toEqual({ kind: 'text', text: 'run the tests', language: 'hi', ms: 12 });
    expect(seen).toEqual([{ n: 8000, language: 'hi' }]);
  });

  it('turns a model failure into a message instead of a crash', async () => {
    const r = await runSpeech(
      { modelDir: 'm', wasmDir: 'w', audio: encodeAudio(new Float32Array(4)) },
      { model: () => ({ transcribe: async () => Promise.reject(new Error('bad model file')) }) },
    );
    expect(r).toEqual({ kind: 'error', error: 'Could not turn the recording into text: bad model file' });
  });
});
