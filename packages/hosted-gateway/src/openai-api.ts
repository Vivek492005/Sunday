/**
 * @sunday/hosted-gateway — OpenAI-compatible HTTP API surface.
 *
 * Exposes a minimal, safe subset: `GET /v1/models` and
 * `POST /v1/chat/completions` (streaming and non-streaming).
 *
 * Tools: a request may carry OpenAI `tools` (function definitions) so the
 * Sunday agent can work for people who only sign in. The gateway never runs
 * a tool: the model's tool calls go back to the client, which runs them on
 * the user's own computer under its own approval rules. Which models may be
 * used is unchanged (free models only unless the operator lists others), so
 * tools add no cost. The legacy `functions` / `function_call` fields and
 * any `tool_choice` other than "auto" or "none" are refused.
 */

import type { ChatRequest, ProviderMessage } from '@sunday/gateway';
import type { ToolCall } from '@sunday/protocol';

type ToolDefinitions = NonNullable<ChatRequest['tools']>;

/** A tool call the model made, as the provider stream reports it. */
export type GatewayToolCall = ToolCall & { argumentsParseError?: string };

export interface ValidatedChatRequest {
  model: string;
  messages: ProviderMessage[];
  /** Function definitions to pass to the model; absent when none were sent or tool_choice is "none". */
  tools?: ToolDefinitions;
  temperature?: number;
  maxTokens: number;
  stream: boolean;
  /** Estimated input tokens, for rate limiting. */
  promptTokensEst: number;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Extra fields merged into the JSON error body (e.g. retryAfter). */
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ValidationLimits {
  maxBodyBytes: number;
  maxMessages: number;
  maxMessageChars: number;
  maxTokensCap: number;
  allowedModels: string[];
  /** Opt-out of the free-only default when allowedModels is empty. */
  allowAnyModel?: boolean;
}

const CHAT_ROLES = new Set(['system', 'user', 'assistant', 'tool']);

/** Upper bounds for tool use: OpenAI's own limits on names, and room for Sunday's tool set. */
export const MAX_TOOLS = 128;
export const MAX_TOOL_CALLS_PER_MESSAGE = 64;
const TOOL_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TOOL_DESCRIPTION_CHARS = 4000;
const MAX_TOOL_CALL_ID_CHARS = 256;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Validate OpenAI `tools` into the gateway's ToolDefinition list; returns the JSON size for rate limiting. */
function parseTools(raw: unknown): { tools: ToolDefinitions; chars: number } {
  if (!Array.isArray(raw)) throw new ApiError(400, 'invalid_tools', '`tools` must be an array');
  if (raw.length > MAX_TOOLS) throw new ApiError(400, 'too_many_tools', `\`tools\` exceeds ${MAX_TOOLS} entries`);
  const tools: ToolDefinitions = [];
  const names = new Set<string>();
  for (const t of raw) {
    const fn = isPlainObject(t) && t['type'] === 'function' ? t['function'] : undefined;
    if (!isPlainObject(fn)) {
      throw new ApiError(400, 'invalid_tools', 'each tool must be { type: "function", function: { name, parameters } }');
    }
    const name = fn['name'];
    if (typeof name !== 'string' || !TOOL_NAME_RE.test(name)) {
      throw new ApiError(400, 'invalid_tools', 'a tool name must be 1-64 letters, digits, _ or -');
    }
    if (names.has(name)) throw new ApiError(400, 'invalid_tools', `tool '${name}' is defined twice`);
    names.add(name);
    const description = fn['description'] ?? '';
    if (typeof description !== 'string' || description.length > MAX_TOOL_DESCRIPTION_CHARS) {
      throw new ApiError(400, 'invalid_tools', `a tool description must be a string of at most ${MAX_TOOL_DESCRIPTION_CHARS} chars`);
    }
    const parameters = fn['parameters'] ?? { type: 'object', properties: {} };
    if (!isPlainObject(parameters)) throw new ApiError(400, 'invalid_tools', 'tool parameters must be a JSON Schema object');
    tools.push({ name, description, parameters });
  }
  return { tools, chars: JSON.stringify(raw).length };
}

/** Validate an assistant message's `tool_calls` (arguments are a JSON object string, as OpenAI sends them). */
function parseToolCalls(raw: unknown, maxChars: number): { calls: ToolCall[]; chars: number } {
  if (!Array.isArray(raw)) throw new ApiError(400, 'invalid_tool_calls', '`tool_calls` must be an array');
  if (raw.length > MAX_TOOL_CALLS_PER_MESSAGE) {
    throw new ApiError(400, 'invalid_tool_calls', `a message may carry at most ${MAX_TOOL_CALLS_PER_MESSAGE} tool calls`);
  }
  const calls: ToolCall[] = [];
  let chars = 0;
  for (const c of raw) {
    const fn = isPlainObject(c) ? c['function'] : undefined;
    const id = isPlainObject(c) ? c['id'] : undefined;
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_TOOL_CALL_ID_CHARS || !isPlainObject(fn)) {
      throw new ApiError(400, 'invalid_tool_calls', 'each tool call needs an id and a function');
    }
    const name = fn['name'];
    const args = fn['arguments'] ?? '{}';
    if (typeof name !== 'string' || !TOOL_NAME_RE.test(name) || typeof args !== 'string') {
      throw new ApiError(400, 'invalid_tool_calls', 'a tool call needs a valid name and string arguments');
    }
    if (args.length > maxChars) throw new ApiError(400, 'content_too_long', `tool call arguments exceed ${maxChars} chars`);
    let parsed: unknown;
    try {
      parsed = args.trim() === '' ? {} : JSON.parse(args);
    } catch {
      throw new ApiError(400, 'invalid_tool_calls', 'tool call arguments must be a JSON object');
    }
    if (!isPlainObject(parsed)) throw new ApiError(400, 'invalid_tool_calls', 'tool call arguments must be a JSON object');
    calls.push({ id, name, arguments: parsed });
    chars += name.length + args.length;
  }
  return { calls, chars };
}

function extractText(content: unknown, maxChars: number): string {
  if (typeof content === 'string') {
    if (content.length > maxChars) {
      throw new ApiError(400, 'content_too_long', `message content exceeds ${maxChars} chars`);
    }
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const p of content) {
      if (typeof p === 'object' && p !== null && (p as { type?: unknown }).type === 'text') {
        const t = (p as { text?: unknown }).text;
        if (typeof t === 'string') parts.push(t);
      } else if (typeof p === 'object' && p !== null && (p as { type?: unknown }).type === 'image_url') {
        throw new ApiError(400, 'unsupported_content', 'image content is not supported by this gateway');
      }
      // Other part types are ignored (not rejected) — forward-compat.
    }
    const text = parts.join('');
    if (text.length > maxChars) {
      throw new ApiError(400, 'content_too_long', `message content exceeds ${maxChars} chars`);
    }
    return text;
  }
  throw new ApiError(400, 'invalid_content', 'message content must be a string or text-part array');
}

export function parseChatRequest(body: unknown, limits: ValidationLimits): ValidatedChatRequest {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_request', 'request body must be a JSON object');
  }
  const b = body as Record<string, unknown>;

  // --- Legacy function calling is refused; modern `tools` are validated below. ---
  for (const f of ['functions', 'function_call']) {
    if (b[f] !== undefined) {
      throw new ApiError(400, 'tools_not_supported', `'${f}' is not supported by the hosted gateway; send \`tools\``);
    }
  }
  const toolChoice = b['tool_choice'];
  if (toolChoice !== undefined && toolChoice !== 'auto' && toolChoice !== 'none') {
    throw new ApiError(400, 'unsupported_tool_choice', '`tool_choice` must be "auto" or "none"');
  }

  const model = b['model'];
  if (typeof model !== 'string' || model.length === 0) {
    throw new ApiError(400, 'invalid_model', '`model` must be a non-empty string');
  }
  if (!isModelAllowed(model, limits.allowedModels, limits.allowAnyModel === true)) {
    throw new ApiError(403, 'model_not_allowed', `model '${model}' is not enabled on this gateway`);
  }

  const rawMessages = b['messages'];
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    throw new ApiError(400, 'invalid_messages', '`messages` must be a non-empty array');
  }
  if (rawMessages.length > limits.maxMessages) {
    throw new ApiError(400, 'too_many_messages', `\`messages\` exceeds ${limits.maxMessages} entries`);
  }

  const messages: ProviderMessage[] = [];
  let promptChars = 0;
  for (const m of rawMessages) {
    if (typeof m !== 'object' || m === null) {
      throw new ApiError(400, 'invalid_message', 'each message must be an object');
    }
    const msg = m as Record<string, unknown>;
    const role = msg['role'];
    if (role !== 'system' && role !== 'user' && role !== 'assistant' && role !== 'tool') {
      throw new ApiError(400, 'invalid_role', '`role` must be system, user, assistant, or tool');
    }
    // An assistant turn that only calls tools has content null.
    const rawContent = role === 'assistant' && (msg['content'] === null || msg['content'] === undefined) ? '' : msg['content'];
    const text = extractText(rawContent, limits.maxMessageChars);
    promptChars += text.length;
    if (role === 'system') {
      messages.push({ role, content: text });
    } else if (role === 'tool') {
      const toolCallId = msg['tool_call_id'];
      if (typeof toolCallId !== 'string' || toolCallId.length === 0 || toolCallId.length > MAX_TOOL_CALL_ID_CHARS) {
        throw new ApiError(400, 'invalid_message', 'a tool message needs a `tool_call_id`');
      }
      messages.push({ role, toolCallId, content: [{ type: 'text', text }] });
    } else if (role === 'assistant' && msg['tool_calls'] !== undefined) {
      const { calls, chars } = parseToolCalls(msg['tool_calls'], limits.maxMessageChars);
      promptChars += chars;
      messages.push({ role, content: text ? [{ type: 'text', text }] : [], ...(calls.length ? { toolCalls: calls } : {}) });
    } else {
      messages.push({ role, content: [{ type: 'text', text }] });
    }
  }

  let tools: ToolDefinitions | undefined;
  if (b['tools'] !== undefined) {
    const parsed = parseTools(b['tools']);
    promptChars += parsed.chars;
    if (toolChoice !== 'none' && parsed.tools.length > 0) tools = parsed.tools;
  }

  let temperature: number | undefined;
  if (b['temperature'] !== undefined) {
    const t = b['temperature'];
    if (typeof t !== 'number' || !(t >= 0) || !(t <= 2)) {
      throw new ApiError(400, 'invalid_temperature', '`temperature` must be a number between 0 and 2');
    }
    temperature = t;
  }

  let maxTokens = limits.maxTokensCap;
  if (b['max_tokens'] !== undefined) {
    const mt = b['max_tokens'];
    if (typeof mt !== 'number' || !Number.isInteger(mt) || mt <= 0) {
      throw new ApiError(400, 'invalid_max_tokens', '`max_tokens` must be a positive integer');
    }
    // Clamp, don't reject — friendlier and still bounded.
    maxTokens = Math.min(mt, limits.maxTokensCap);
  }

  const stream = b['stream'] === true;

  return {
    model,
    messages,
    ...(tools ? { tools } : {}),
    temperature,
    maxTokens,
    stream,
    promptTokensEst: Math.max(1, Math.ceil(promptChars / 4)),
  };
}

/** OpenAI-style error envelope. */
export function errorBody(err: unknown): { status: number; body: unknown } {
  if (err instanceof ApiError) {
    return {
      status: err.status,
      body: {
        error: { message: err.message, type: 'invalid_request_error', code: err.code },
        // Flat aliases for clients that prefer them (e.g. account_switch_limit).
        ...(err.extra ?? {}),
      },
    };
  }
  const message = err instanceof Error ? err.message : 'internal server error';
  return {
    status: 500,
    body: {
      error: { message: 'internal server error', type: 'server_error', code: 'internal' },
      // Never leak internals to remote clients; keep detail server-side.
      ...(process.env.SUNDAY_HOSTED_DEBUG === '1' ? { detail: message } : {}),
    },
  };
}

let idCounter = 0;

/** Build a non-streaming OpenAI chat-completion response object. */
export function chatCompletionObject(opts: {
  model: string;
  text: string;
  promptTokens: number;
  completionTokens: number;
  finishReason: string;
  toolCalls?: GatewayToolCall[];
}): unknown {
  const message: Record<string, unknown> = { role: 'assistant', content: opts.text };
  if (opts.toolCalls?.length) {
    message.content = opts.text || null;
    message.tool_calls = opts.toolCalls.map(openAIToolCall);
  }
  idCounter += 1;
  return {
    id: `chatcmpl-${Date.now().toString(36)}-${idCounter}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: opts.model,
    choices: [
      {
        index: 0,
        message,
        finish_reason: opts.finishReason,
      },
    ],
    usage: {
      prompt_tokens: opts.promptTokens,
      completion_tokens: opts.completionTokens,
      total_tokens: opts.promptTokens + opts.completionTokens,
    },
  };
}

/**
 * A tool call in OpenAI's wire form (arguments as a JSON string). When the
 * model's arguments were not JSON, they stay not-JSON here, so the client
 * reports that to the model and it can retry, instead of running the tool
 * with no arguments.
 */
function openAIToolCall(c: GatewayToolCall): Record<string, unknown> {
  const args = c.argumentsParseError ? `(not JSON: ${c.argumentsParseError})` : JSON.stringify(c.arguments);
  return { id: c.id, type: 'function', function: { name: c.name, arguments: args } };
}

/** Build one SSE data line for a streaming delta (text, or one whole tool call at `index`). */
export function sseChunkObject(opts: {
  model: string;
  id: string;
  delta?: string;
  toolCall?: { index: number; call: GatewayToolCall };
  finishReason?: string | null;
}): string {
  const delta: Record<string, unknown> = opts.delta !== undefined ? { content: opts.delta } : {};
  if (opts.toolCall) delta.tool_calls = [{ index: opts.toolCall.index, ...openAIToolCall(opts.toolCall.call) }];
  const chunk: Record<string, unknown> = {
    id: opts.id,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: opts.model,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: opts.finishReason ?? null,
      },
    ],
  };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

/** Model list entry in OpenAI format. */
export function modelsListObject(models: Array<{ id: string }>): unknown {
  return {
    object: 'list',
    data: models.map((m) => ({ id: m.id, object: 'model', created: 0, owned_by: 'sunday' })),
  };
}

export { CHAT_ROLES };

/**
 * Security (cost): with an explicit allowlist only those refs are served.
 * With NO allowlist the gateway fails closed to $0 models — ids ending in
 * `:free` or OpenRouter's `openrouter/free` router — so a caller can never
 * pick an expensive model on the operator's key. Set
 * SUNDAY_ALLOW_ANY_MODEL=1 to opt out deliberately.
 */
export function isModelAllowed(model: string, allowed: readonly string[], allowAny: boolean): boolean {
  if (allowed.length > 0) return allowed.includes(model);
  if (allowAny) return true;
  // Strip a "provider:" prefix (e.g. "openrouter:nvidia/x:free").
  const id = model.replace(/^(openrouter|sunday|groq|ollama):/, '');
  return id.endsWith(':free') || id === 'openrouter/free';
}
