import { describe, it, expect } from 'vitest';
import { parseChatRequest, ApiError, errorBody, chatCompletionObject, sseChunkObject } from './openai-api.js';

const LIMITS = {
  maxBodyBytes: 1024,
  maxMessages: 10,
  maxMessageChars: 100,
  maxTokensCap: 50,
  allowedModels: ['openrouter:m1'],
};

function expectApiError(fn: () => unknown, status: number, code: string): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(status);
    expect((err as ApiError).code).toBe(code);
    return;
  }
  throw new Error('expected ApiError, none thrown');
}

describe('parseChatRequest', () => {
  const valid = {
    model: 'openrouter:m1',
    messages: [{ role: 'user', content: 'hello' }],
  };

  it('accepts a minimal valid request', () => {
    const r = parseChatRequest(valid, LIMITS);
    expect(r.model).toBe('openrouter:m1');
    expect(r.stream).toBe(false);
    expect(r.maxTokens).toBe(50);
    expect(r.messages).toHaveLength(1);
  });

  it('refuses legacy function calling and forced tool choice', () => {
    for (const f of ['functions', 'function_call']) {
      expectApiError(() => parseChatRequest({ ...valid, [f]: [] }, LIMITS), 400, 'tools_not_supported');
    }
    expectApiError(() => parseChatRequest({ ...valid, tool_choice: 'required' }, LIMITS), 400, 'unsupported_tool_choice');
    expectApiError(
      () => parseChatRequest({ ...valid, tool_choice: { type: 'function', function: { name: 'x' } } }, LIMITS),
      400,
      'unsupported_tool_choice',
    );
  });

  const readFile = {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  };

  it('accepts tool definitions and passes them on (the gateway never runs them)', () => {
    const r = parseChatRequest({ ...valid, tools: [readFile], tool_choice: 'auto' }, LIMITS);
    expect(r.tools).toEqual([
      { name: 'read_file', description: 'Read a file', parameters: readFile.function.parameters },
    ]);
    // A tool with no description or parameters gets safe defaults.
    const bare = parseChatRequest({ ...valid, tools: [{ type: 'function', function: { name: 'now' } }] }, LIMITS);
    expect(bare.tools).toEqual([{ name: 'now', description: '', parameters: { type: 'object', properties: {} } }]);
  });

  it('drops tools when tool_choice is none or the list is empty', () => {
    expect(parseChatRequest({ ...valid, tools: [readFile], tool_choice: 'none' }, LIMITS).tools).toBeUndefined();
    expect(parseChatRequest({ ...valid, tools: [] }, LIMITS).tools).toBeUndefined();
    expect(parseChatRequest(valid, LIMITS).tools).toBeUndefined();
  });

  it('counts tool definitions toward the prompt estimate', () => {
    const plain = parseChatRequest(valid, LIMITS).promptTokensEst;
    const withTools = parseChatRequest({ ...valid, tools: [readFile] }, LIMITS).promptTokensEst;
    expect(withTools - plain).toBeGreaterThanOrEqual(Math.floor(JSON.stringify([readFile]).length / 4));
  });

  it('rejects malformed tool lists', () => {
    const bad: unknown[] = [
      { not: 'an array' },
      [{ type: 'retrieval' }],
      [{ type: 'function' }],
      [{ type: 'function', function: { name: 'has space' } }],
      [{ type: 'function', function: { name: 'x'.repeat(65) } }],
      [{ type: 'function', function: { name: 'dup' } }, { type: 'function', function: { name: 'dup' } }],
      [{ type: 'function', function: { name: 'x', description: 42 } }],
      [{ type: 'function', function: { name: 'x', description: 'd'.repeat(4001) } }],
      [{ type: 'function', function: { name: 'x', parameters: 'schema' } }],
      [{ type: 'function', function: { name: 'x', parameters: [] } }],
    ];
    for (const tools of bad) expectApiError(() => parseChatRequest({ ...valid, tools }, LIMITS), 400, 'invalid_tools');
    const many = Array.from({ length: 129 }, (_, i) => ({ type: 'function', function: { name: `t${i}` } }));
    expectApiError(() => parseChatRequest({ ...valid, tools: many }, LIMITS), 400, 'too_many_tools');
    const max = Array.from({ length: 128 }, (_, i) => ({ type: 'function', function: { name: `t${i}` } }));
    expect(parseChatRequest({ ...valid, tools: max }, LIMITS).tools).toHaveLength(128);
  });

  it('carries a tool round trip: assistant tool_calls, then the tool result', () => {
    const r = parseChatRequest(
      {
        ...valid,
        tools: [readFile],
        messages: [
          { role: 'user', content: 'open a.ts' },
          {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }],
          },
          { role: 'tool', tool_call_id: 'call_1', content: 'export {}' },
        ],
      },
      LIMITS,
    );
    expect(r.messages[1]).toEqual({
      role: 'assistant',
      content: [],
      toolCalls: [{ id: 'call_1', name: 'read_file', arguments: { path: 'a.ts' } }],
    });
    expect(r.messages[2]).toEqual({ role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: 'export {}' }] });
    // Assistant text next to tool calls is kept; empty arguments mean {}.
    const both = parseChatRequest(
      {
        ...valid,
        messages: [
          { role: 'assistant', content: 'Reading it.', tool_calls: [{ id: 'c', type: 'function', function: { name: 'now', arguments: '' } }] },
        ],
      },
      LIMITS,
    );
    expect(both.messages[0]).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: 'Reading it.' }],
      toolCalls: [{ id: 'c', name: 'now', arguments: {} }],
    });
  });

  it('rejects malformed tool calls and tool messages', () => {
    const call = (fn: unknown, id: unknown = 'c1') => ({
      ...valid,
      messages: [{ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: fn }] }],
    });
    expectApiError(() => parseChatRequest(call({ name: 'x', arguments: '{not json' }), LIMITS), 400, 'invalid_tool_calls');
    expectApiError(() => parseChatRequest(call({ name: 'x', arguments: '[1,2]' }), LIMITS), 400, 'invalid_tool_calls');
    expectApiError(() => parseChatRequest(call({ name: 'x', arguments: { a: 1 } }), LIMITS), 400, 'invalid_tool_calls');
    expectApiError(() => parseChatRequest(call({ name: 'bad name', arguments: '{}' }), LIMITS), 400, 'invalid_tool_calls');
    expectApiError(() => parseChatRequest(call({ name: 'x', arguments: '{}' }, ''), LIMITS), 400, 'invalid_tool_calls');
    expectApiError(() => parseChatRequest(call({ name: 'x', arguments: '{}' }, 'i'.repeat(257)), LIMITS), 400, 'invalid_tool_calls');
    expectApiError(
      () => parseChatRequest(call({ name: 'x', arguments: `{"a":"${'y'.repeat(120)}"}` }), LIMITS),
      400,
      'content_too_long',
    );
    expectApiError(
      () => parseChatRequest({ ...valid, messages: [{ role: 'assistant', content: null, tool_calls: 'x' }] }, LIMITS),
      400,
      'invalid_tool_calls',
    );
    const tooMany = Array.from({ length: 65 }, (_, i) => ({ id: `c${i}`, type: 'function', function: { name: 'x', arguments: '{}' } }));
    expectApiError(
      () => parseChatRequest({ ...valid, messages: [{ role: 'assistant', content: null, tool_calls: tooMany }] }, LIMITS),
      400,
      'invalid_tool_calls',
    );
    // A tool result must say which call it answers.
    expectApiError(
      () => parseChatRequest({ ...valid, messages: [{ role: 'tool', content: 'x' }] }, LIMITS),
      400,
      'invalid_message',
    );
    // Only an assistant turn may have null content.
    expectApiError(
      () => parseChatRequest({ ...valid, messages: [{ role: 'user', content: null }] }, LIMITS),
      400,
      'invalid_content',
    );
  });

  it('rejects disallowed models when an allowlist is set', () => {
    expectApiError(
      () => parseChatRequest({ ...valid, model: 'openrouter:evil' }, LIMITS),
      403,
      'model_not_allowed',
    );
  });

  it('serves only free models when the allowlist is empty (fail closed on cost)', () => {
    expectApiError(() => parseChatRequest(valid, { ...LIMITS, allowedModels: [] }), 403, 'model_not_allowed');
    const free = parseChatRequest({ ...valid, model: 'openrouter:m1:free' }, { ...LIMITS, allowedModels: [] });
    expect(free.model).toBe('openrouter:m1:free');
  });

  it('allows any model with an empty allowlist only when explicitly opted in', () => {
    const r = parseChatRequest(valid, { ...LIMITS, allowedModels: [], allowAnyModel: true });
    expect(r.model).toBe('openrouter:m1');
  });

  it('rejects bad roles, empty messages, too many messages', () => {
    expectApiError(() => parseChatRequest({ ...valid, messages: [] }, LIMITS), 400, 'invalid_messages');
    expectApiError(
      () => parseChatRequest({ ...valid, messages: [{ role: 'function', content: 'x' }] }, LIMITS),
      400,
      'invalid_role',
    );
    const many = Array.from({ length: 11 }, () => ({ role: 'user', content: 'x' }));
    expectApiError(() => parseChatRequest({ ...valid, messages: many }, LIMITS), 400, 'too_many_messages');
  });

  it('rejects overlong content', () => {
    expectApiError(
      () =>
        parseChatRequest(
          { ...valid, messages: [{ role: 'user', content: 'x'.repeat(101) }] },
          LIMITS,
        ),
      400,
      'content_too_long',
    );
  });

  it('rejects image content parts', () => {
    expectApiError(
      () =>
        parseChatRequest(
          {
            ...valid,
            messages: [
              { role: 'user', content: [{ type: 'image_url', image_url: { url: 'http://x' } }] },
            ],
          },
          LIMITS,
        ),
      400,
      'unsupported_content',
    );
  });

  it('clamps max_tokens to the cap instead of rejecting', () => {
    const r = parseChatRequest({ ...valid, max_tokens: 99999 }, LIMITS);
    expect(r.maxTokens).toBe(50);
  });

  it('rejects invalid temperature and max_tokens', () => {
    expectApiError(() => parseChatRequest({ ...valid, temperature: 5 }, LIMITS), 400, 'invalid_temperature');
    expectApiError(() => parseChatRequest({ ...valid, max_tokens: -1 }, LIMITS), 400, 'invalid_max_tokens');
  });

  it('accepts text content parts and stream:true', () => {
    const r = parseChatRequest(
      {
        ...valid,
        stream: true,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      },
      LIMITS,
    );
    expect(r.stream).toBe(true);
    expect(r.promptTokensEst).toBeGreaterThan(0);
  });
});

describe('errorBody', () => {
  it('maps ApiError to an OpenAI-style envelope', () => {
    const { status, body } = errorBody(new ApiError(429, 'rate_limited', 'slow down'));
    expect(status).toBe(429);
    expect((body as { error: { code: string } }).error.code).toBe('rate_limited');
  });

  it('hides internals on 500 by default', () => {
    const { status, body } = errorBody(new Error('db password=hunter2 exploded'));
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('hunter2');
  });
});

describe('tool calls in responses', () => {
  const call = { id: 'call_9', name: 'read_file', arguments: { path: 'a.ts' } };

  it('puts tool calls in an OpenAI completion, content null when there is no text', () => {
    const o = chatCompletionObject({ model: 'm', text: '', promptTokens: 1, completionTokens: 1, finishReason: 'tool_calls', toolCalls: [call] }) as {
      choices: Array<{ message: Record<string, unknown>; finish_reason: string }>;
    };
    expect(o.choices[0]!.message).toEqual({
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_9', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }],
    });
    expect(o.choices[0]!.finish_reason).toBe('tool_calls');
    // Without tool calls the message is plain text, as before.
    const plain = chatCompletionObject({ model: 'm', text: 'hi', promptTokens: 1, completionTokens: 1, finishReason: 'stop' }) as {
      choices: Array<{ message: Record<string, unknown> }>;
    };
    expect(plain.choices[0]!.message).toEqual({ role: 'assistant', content: 'hi' });
  });

  it('keeps arguments that were not JSON as not-JSON, so the client reports it to the model', () => {
    const o = chatCompletionObject({
      model: 'm', text: 'ok', promptTokens: 1, completionTokens: 1, finishReason: 'tool_calls',
      toolCalls: [{ ...call, arguments: {}, argumentsParseError: 'Unexpected end' }],
    }) as { choices: Array<{ message: { content: string; tool_calls: Array<{ function: { arguments: string } }> } }> };
    const args = o.choices[0]!.message.tool_calls[0]!.function.arguments;
    expect(() => JSON.parse(args)).toThrow();
    expect(args).toContain('Unexpected end');
    expect(o.choices[0]!.message.content).toBe('ok');
  });

  it('streams one whole tool call per SSE chunk at its index', () => {
    const line = sseChunkObject({ model: 'm', id: 'x', toolCall: { index: 1, call } });
    expect(line.startsWith('data: ')).toBe(true);
    const chunk = JSON.parse(line.slice(6)) as { choices: Array<{ delta: Record<string, unknown> }> };
    expect(chunk.choices[0]!.delta).toEqual({
      tool_calls: [{ index: 1, id: 'call_9', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }],
    });
    const text = JSON.parse(sseChunkObject({ model: 'm', id: 'x', delta: 'hi' }).slice(6)) as { choices: Array<{ delta: unknown }> };
    expect(text.choices[0]!.delta).toEqual({ content: 'hi' });
  });
});
