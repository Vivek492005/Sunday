import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { decodeAudio } from './speechRunner.js';
import { checkAudio, languageFor, MIN_SAMPLES, rms, VoiceService } from './voiceService.js';

/** A speech worker that records what it is asked and answers with fixed text. */
class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  requests: Record<string, unknown>[] = [];
  constructor(private readonly answer: Record<string, unknown>) {
    super();
    let buf = '';
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (c: string) => {
      buf += c;
      for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
        const r = JSON.parse(buf.slice(0, nl)) as Record<string, unknown> & { id: number };
        buf = buf.slice(nl + 1);
        this.requests.push(r);
        this.stdout.write(`${JSON.stringify({ id: r.id, result: this.answer })}\n`);
      }
    });
  }
  kill(): boolean {
    this.emit('exit', null);
    return true;
  }
}

const tone = (n: number, amp = 0.2) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin(i / 5));

function service(answer: Record<string, unknown>, ready = true) {
  const child = new FakeChild(answer);
  let spawned = 0;
  const svc = new VoiceService({
    workerPath: '/app/speech-worker.cjs',
    modelDir: '/app/speech-model',
    wasmDir: '/app/embed-model',
    execPath: '/app/sunday',
    spawn: () => {
      spawned += 1;
      return child as unknown as ChildProcess;
    },
    ready: () => ready,
  });
  return { svc, child, spawned: () => spawned };
}

describe('checkAudio', () => {
  it('accepts 0.3 s to 30 s of finite float samples and explains everything else', () => {
    expect(checkAudio(new Float32Array(MIN_SAMPLES))).toBeInstanceOf(Float32Array);
    expect(checkAudio([0.1, 0.2])).toMatch(/did not arrive as audio/);
    expect(checkAudio(new Float64Array(MIN_SAMPLES))).toMatch(/did not arrive as audio/);
    expect(checkAudio(new Float32Array(MIN_SAMPLES - 1))).toMatch(/too short/);
    expect(checkAudio(new Float32Array(30 * 16000 + 1))).toMatch(/longer than 30 seconds/);
    const broken = new Float32Array(MIN_SAMPLES);
    broken[7] = Number.NaN;
    expect(checkAudio(broken)).toMatch(/broken samples/);
  });

  it('measures loudness, and maps the language setting to a Whisper code or detection', () => {
    expect(rms(new Float32Array(10))).toBe(0);
    expect(rms(Float32Array.from([0.5, -0.5]))).toBeCloseTo(0.5, 9);
    expect(languageFor('hi')).toBe('hi');
    expect(languageFor('auto')).toBeUndefined();
    expect(languageFor('klingon')).toBeUndefined();
    expect(languageFor(42)).toBeUndefined();
  });
});

describe('VoiceService', () => {
  it('sends the samples, model folders and language to the worker and returns its text', async () => {
    const { svc, child } = service({ kind: 'text', text: 'add a contact form', language: 'en', ms: 900 });
    const samples = tone(16000);
    expect(await svc.transcribe(samples, 'en')).toEqual({ ok: true, text: 'add a contact form', heard: true, language: 'en', ms: 900 });
    const req = child.requests[0]!;
    expect(req).toMatchObject({ modelDir: '/app/speech-model', wasmDir: '/app/embed-model', language: 'en' });
    expect(Array.from(decodeAudio(req.audio) as Float32Array)).toEqual(Array.from(samples));
    svc.dispose();
  });

  it('detects the language when the setting is auto', async () => {
    const { svc, child } = service({ kind: 'text', text: 'नमस्ते', language: 'hi', ms: 5 });
    await svc.transcribe(tone(8000), 'auto');
    expect(child.requests[0]!.language).toBeUndefined();
    svc.dispose();
  });

  it('answers silence itself, without starting the model', async () => {
    const { svc, spawned } = service({ kind: 'text', text: 'never', language: 'en', ms: 1 });
    expect(await svc.transcribe(new Float32Array(16000), 'auto')).toEqual({ ok: true, text: '', heard: false });
    expect(await svc.transcribe(tone(16000, 0.001), 'auto')).toEqual({ ok: true, text: '', heard: false });
    expect(spawned()).toBe(0);
  });

  it('a model that hears no words is "not heard", and a worker error reaches the user', async () => {
    const empty = service({ kind: 'text', text: '', language: 'en', ms: 3 });
    expect(await empty.svc.transcribe(tone(8000), 'auto')).toMatchObject({ ok: true, text: '', heard: false });
    empty.svc.dispose();
    const failing = service({ kind: 'error', error: 'Could not turn the recording into text: bad model file' });
    expect(await failing.svc.transcribe(tone(8000), 'auto')).toEqual({ ok: false, error: 'Could not turn the recording into text: bad model file' });
    failing.svc.dispose();
  });

  it('without the model files it says so, and never starts a worker', async () => {
    const { svc, spawned } = service({ kind: 'text', text: 'never', language: 'en', ms: 1 }, false);
    expect(svc.status()).toEqual({ available: false, reason: expect.stringMatching(/speech model is missing/) });
    expect(await svc.transcribe(tone(8000), 'auto')).toEqual({ ok: false, error: expect.stringMatching(/speech model is missing/) });
    expect(spawned()).toBe(0);
  });

  it('bad input is refused before anything starts', async () => {
    const { svc, spawned } = service({ kind: 'text', text: 'never', language: 'en', ms: 1 });
    expect(await svc.transcribe('not audio', 'auto')).toMatchObject({ ok: false });
    expect(await svc.transcribe(new Float32Array(10), 'auto')).toMatchObject({ ok: false, error: expect.stringMatching(/too short/) });
    expect(spawned()).toBe(0);
  });
});
