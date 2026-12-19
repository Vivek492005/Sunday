import { describe, expect, it } from 'vitest';
import { modelForLocalOnly } from './localOnlyModel';

const local = ['ollama:qwen2.5-coder:1.5b', 'ollama:llama3'];

describe('modelForLocalOnly', () => {
  it('moves a cloud pick to the first local model, and back when switched off', () => {
    const on = modelForLocalOnly(true, 'qwen-2.5-coder-32b', local, null);
    expect(on.model).toBe('ollama:qwen2.5-coder:1.5b');
    const off = modelForLocalOnly(false, on.model, local, on.auto);
    expect(off).toEqual({ model: 'qwen-2.5-coder-32b', auto: null });
  });

  it('keeps a local model the user picked by hand after switching off', () => {
    const on = modelForLocalOnly(true, 'auto', local, null);
    expect(modelForLocalOnly(false, 'ollama:llama3', local, on.auto).model).toBe('ollama:llama3');
    expect(modelForLocalOnly(false, 'ollama:llama3', local, null).model).toBe('ollama:llama3');
  });

  it('changes nothing without local models, or when a local model is already picked', () => {
    expect(modelForLocalOnly(true, 'auto', [], null)).toEqual({ model: 'auto', auto: null });
    expect(modelForLocalOnly(true, 'ollama:llama3', local, null)).toEqual({ model: 'ollama:llama3', auto: null });
  });
});
