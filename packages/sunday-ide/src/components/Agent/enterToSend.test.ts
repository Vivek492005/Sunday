import { describe, expect, it } from 'vitest';
import { enterToSend } from './enterToSend';

describe('enterToSend', () => {
  const base = { key: 'Enter', shiftKey: false, isComposing: false, value: 'hello' };
  it('sends the box value on Enter', () => {
    expect(enterToSend(base)).toBe('hello');
  });
  it('Shift+Enter is a new line, not a send', () => {
    expect(enterToSend({ ...base, shiftKey: true })).toBeNull();
  });
  it('Enter that confirms an IME composition is not a send', () => {
    expect(enterToSend({ ...base, isComposing: true })).toBeNull();
  });
  it('other keys are not a send', () => {
    expect(enterToSend({ ...base, key: 'a' })).toBeNull();
  });
});
