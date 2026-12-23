import { describe, expect, it } from 'vitest';
import { capRecording, downmix, formatElapsed, insertTranscript, micError, MAX_RECORD_MS, VOICE_RATE } from './voiceRecorder';

describe('voice recorder helpers', () => {
  it('cuts a recording that runs past 30 s to exactly 30 s, and leaves shorter ones whole', () => {
    const max = VOICE_RATE * (MAX_RECORD_MS / 1000);
    const long = new Float32Array(max + 6400).map((_, i) => i);
    const cut = capRecording(long);
    expect(cut.length).toBe(max);
    expect(cut[max - 1]).toBe(max - 1);
    const short = new Float32Array(VOICE_RATE * 5);
    expect(capRecording(short)).toBe(short);
  });

  it('averages channels into one, and keeps a single channel as it is', () => {
    const one = Float32Array.from([0.1, 0.2]);
    expect(downmix([one])).toBe(one);
    expect(Array.from(downmix([Float32Array.from([1, 0, 0.5]), Float32Array.from([0, 1])]))).toEqual([0.5, 0.5]);
    expect(downmix([]).length).toBe(0);
  });

  it('shows elapsed time as minutes and seconds', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(4900)).toBe('0:04');
    expect(formatElapsed(30_000)).toBe('0:30');
    expect(formatElapsed(-5)).toBe('0:00');
  });

  it('puts spoken text at the cursor with single spaces around it', () => {
    expect(insertTranscript('', 0, 0, ' Add a contact form. ')).toEqual({ value: 'Add a contact form.', caret: 19 });
    expect(insertTranscript('Please', 6, 6, 'run the tests')).toEqual({ value: 'Please run the tests', caret: 20 });
    expect(insertTranscript('Please now', 6, 6, 'run it')).toEqual({ value: 'Please run it now', caret: 13 });
    expect(insertTranscript('Fix it.', 3, 3, 'all of')).toEqual({ value: 'Fix all of it.', caret: 10 });
    // No space before punctuation that follows.
    expect(insertTranscript('Do this.', 7, 7, 'quickly')).toEqual({ value: 'Do this quickly.', caret: 15 });
  });

  it('replaces a selection, and leaves the text alone when nothing was heard', () => {
    expect(insertTranscript('make it red please', 8, 11, 'blue')).toEqual({ value: 'make it blue please', caret: 12 });
    expect(insertTranscript('keep', 2, 2, '   ')).toEqual({ value: 'keep', caret: 2 });
    // A cursor past the end is treated as the end.
    expect(insertTranscript('hi', 99, 99, 'there')).toEqual({ value: 'hi there', caret: 8 });
  });

  it('explains each way the microphone can fail to start', () => {
    expect(micError({ name: 'NotAllowedError' })).toMatch(/not allowed/);
    expect(micError({ name: 'NotFoundError' })).toMatch(/No microphone/);
    expect(micError({ name: 'NotReadableError' })).toMatch(/busy/);
    expect(micError(new Error('weird'))).toBe('The microphone could not start: weird');
  });
});
