#!/usr/bin/env node
/**
 * A scripted stand-in for the Sunday hosted AI gateway, for feature-check.mjs.
 * It speaks the same OpenAI-compatible API (/v1/models, streamed
 * /v1/chat/completions) on 127.0.0.1, so a real agent turn runs through the
 * whole product: chat panel → daemon → gateway router → provider HTTP/SSE →
 * tool call → file on disk → reply in the chat. No real model is involved.
 *
 * Script (by the last message):
 *  - a user message containing FC_AGENT → a write_file tool call
 *  - a user message containing FC_RECALL → a recall_memory tool call
 *  - a tool result → the final text FAKE_AGENT_DONE
 *  - anything else → the text FAKE_AGENT_HELLO
 *
 * Under /openrouter and /gemini it also stands in for OpenRouter and Google's
 * OpenAI-compatible API (OPENROUTER_BASE_URL / GEMINI_BASE_URL point here), so
 * models on the user's own keys are checked without a real key or network.
 * Those routes take any model with a test key (sk-or-fc-… / gm-fc-…); the
 * Sunday route keeps the hosted service's free-only rule.
 *
 * Usage: node fake-model-gateway.cjs <port-file> <request-log>
 * Prints nothing; writes the chosen port to <port-file> once listening and
 * one JSON line per chat request to <request-log>.
 */

import http from 'node:http';
import fs from 'node:fs';

const [portFile, logFile] = process.argv.slice(2);
const MODEL = 'meta-llama/llama-3.3-70b-instruct';

function sse(res, chunks) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}
const delta = (d, finish = null) => ({ id: 'fc', object: 'chat.completion.chunk', model: MODEL, choices: [{ index: 0, delta: d, finish_reason: finish }] });
const usage = { id: 'fc', object: 'chat.completion.chunk', model: MODEL, choices: [], usage: { prompt_tokens: 120, completion_tokens: 12 } };

function text(res, stream, body) {
  if (stream) return sse(res, [delta({ role: 'assistant', content: body.slice(0, 10) }), delta({ content: body.slice(10) }), delta({}, 'stop'), usage]);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ id: 'fc', object: 'chat.completion', model: MODEL, choices: [{ index: 0, message: { role: 'assistant', content: body }, finish_reason: 'stop' }], usage: usage.usage }));
}

function contentOf(m) {
  if (typeof m?.content === 'string') return m.content;
  if (Array.isArray(m?.content)) return m.content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('');
  return '';
}

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const full = (req.url || '').split('?')[0];
    const route = full.startsWith('/openrouter/') ? 'openrouter' : full.startsWith('/gemini/') ? 'gemini' : 'sunday';
    const url = route === 'sunday' ? full : '/v1' + full.slice(route.length + 1);
    const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"ok":true,"version":"fake"}');
    }
    if (route !== 'sunday' && !auth.startsWith(route === 'openrouter' ? 'sk-or-fc-' : 'gm-fc-')) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end('{"error":{"message":"invalid key","code":401}}');
    }
    if (route === 'gemini' && url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'models/gemini-4-neon' }, { id: 'models/gemini-helium' }, { id: 'models/gemini-embedding-001' }] }));
    }
    if (url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: [{ id: MODEL, object: 'model' }, { id: 'openrouter/free', object: 'model' }] }));
    }
    if (url !== '/v1/chat/completions' || req.method !== 'POST') {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end('{"error":{"message":"not found"}}');
    }
    let body = {};
    try {
      body = JSON.parse(raw || '{}');
    } catch {
      /* empty */
    }
    // Like Sunday's real service (hosted-gateway isModelAllowed): free models only.
    const model = typeof body.model === 'string' ? body.model : '';
    const bare = model.replace(/^(openrouter|sunday|groq|ollama):/, '');
    if (logFile) fs.appendFileSync(logFile + '.models', model + '\n');
    if (route === 'sunday' && !(bare.endsWith(':free') || bare === 'openrouter/free')) {
      res.writeHead(403, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: `model '${model}' is not enabled on this gateway`, type: 'invalid_request_error', code: 'model_not_allowed' } }));
    }
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const last = messages[messages.length - 1] || {};
    const tools = Array.isArray(body.tools) ? body.tools.map((t) => t?.function?.name).filter(Boolean) : [];
    if (logFile) {
      fs.appendFileSync(
        logFile,
        JSON.stringify({
          route,
          auth: auth.slice(0, 40),
          model,
          stream: !!body.stream,
          lastRole: last.role,
          lastText: contentOf(last).slice(0, 600),
          userTurns: messages.filter((m) => m.role === 'user').length,
          userTexts: messages.filter((m) => m.role === 'user').map((m) => contentOf(m).slice(0, 80)),
          system: contentOf(messages.find((m) => m.role === 'system')).slice(0, 80),
          // Sunday Chat's prompt (tools/src/modes.ts), wherever it sits in the system message.
          chatPrompt: contentOf(messages.find((m) => m.role === 'system')).includes('a helpful assistant in a chat window'),
          tools,
        }) + '\n',
      );
    }
    if (last.role === 'tool') return text(res, body.stream, `FAKE_AGENT_DONE: ${contentOf(last).slice(0, 80)}`);
    const toolCall = (name, args) => {
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ id: 'fc', object: 'chat.completion', model: MODEL, choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_fc1', type: 'function', function: { name, arguments: args } }] }, finish_reason: 'tool_calls' }] }));
      }
      return sse(res, [
        delta({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_fc1', type: 'function', function: { name, arguments: args.slice(0, 15) } }] }),
        delta({ tool_calls: [{ index: 0, function: { arguments: args.slice(15) } }] }),
        delta({}, 'tool_calls'),
        usage,
      ]);
    };
    if (last.role === 'user' && contentOf(last).includes('FC_AGENT') && tools.includes('write_file')) {
      return toolCall('write_file', JSON.stringify({ path: 'agent-made.txt', content: 'made by the agent\n' }));
    }
    if (last.role === 'user' && contentOf(last).includes('FC_RECALL') && tools.includes('recall_memory')) {
      return toolCall('recall_memory', JSON.stringify({ query: 'ship containers to the test server' }));
    }
    return text(res, body.stream, 'FAKE_AGENT_HELLO from the scripted gateway');
  });
});

server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  if (portFile) fs.writeFileSync(portFile, String(port));
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
