import { PassThrough, Duplex } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createDapParser, DapConnection, encodeDapMessage, type DapMessage } from './dapConnection.js';

function frame(obj: object): Buffer {
  return encodeDapMessage(obj as DapMessage);
}

describe('createDapParser', () => {
  it('reads one message split across many chunks', () => {
    const got: DapMessage[] = [];
    const parse = createDapParser((m) => got.push(m));
    const bytes = frame({ seq: 1, type: 'event', event: 'initialized' });
    for (const b of bytes) parse(Buffer.from([b]));
    expect(got).toEqual([{ seq: 1, type: 'event', event: 'initialized' }]);
  });

  it('reads several messages from one chunk', () => {
    const got: DapMessage[] = [];
    const parse = createDapParser((m) => got.push(m));
    parse(Buffer.concat([frame({ seq: 1, type: 'event', event: 'a' }), frame({ seq: 2, type: 'event', event: 'b' })]));
    expect(got.map((m) => m.event)).toEqual(['a', 'b']);
  });

  it('counts the length in bytes, so non-ASCII output survives', () => {
    const got: DapMessage[] = [];
    const parse = createDapParser((m) => got.push(m));
    const msg = { seq: 1, type: 'event', event: 'output', body: { output: 'नमस्ते ✓ 🌞\n' } };
    const bytes = frame(msg);
    parse(bytes.subarray(0, bytes.length - 3));
    expect(got).toEqual([]);
    parse(bytes.subarray(bytes.length - 3));
    expect(got[0].body?.output).toBe('नमस्ते ✓ 🌞\n');
  });

  it('skips a header without Content-Length and a body that is not JSON', () => {
    const got: DapMessage[] = [];
    const parse = createDapParser((m) => got.push(m));
    parse(Buffer.from('X-Junk: 1\r\n\r\n'));
    parse(Buffer.from('Content-Length: 3\r\n\r\n{{{'));
    parse(frame({ seq: 9, type: 'event', event: 'ok' }));
    expect(got.map((m) => m.seq)).toEqual([9]);
  });
});

/** A fake adapter on the other end of an in-memory pipe. */
function pair(): { conn: DapConnection; adapterIn: PassThrough; send: (m: object) => void; sent: DapMessage[] } {
  const toAdapter = new PassThrough();
  const toClient = new PassThrough();
  const stream = Duplex.from({ readable: toClient, writable: toAdapter });
  const conn = new DapConnection(stream);
  const sent: DapMessage[] = [];
  toAdapter.on('data', createDapParser((m) => sent.push(m)));
  return { conn, adapterIn: toAdapter, send: (m) => toClient.write(frame(m)), sent };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 10));

describe('DapConnection', () => {
  it('resolves a request with the matching response body', async () => {
    const { conn, send, sent } = pair();
    const p = conn.request('threads');
    await tick();
    expect(sent[0]).toMatchObject({ type: 'request', command: 'threads' });
    send({ seq: 100, type: 'response', request_seq: sent[0].seq, success: true, command: 'threads', body: { threads: [{ id: 1 }] } });
    await expect(p).resolves.toEqual({ threads: [{ id: 1 }] });
  });

  it('rejects a failed request with the adapter message', async () => {
    const { conn, send, sent } = pair();
    const p = conn.request('evaluate');
    await tick();
    send({ seq: 100, type: 'response', request_seq: sent[0].seq, success: false, command: 'evaluate', message: 'x is not defined' });
    await expect(p).rejects.toThrow('evaluate: x is not defined');
  });

  it('rejects pending requests when the stream closes, and refuses new ones', async () => {
    const { conn } = pair();
    const p = conn.request('next');
    conn.close();
    await expect(p).rejects.toThrow('connection closed');
    await expect(conn.request('next')).rejects.toThrow('connection closed');
  });

  it('times out a request that never gets an answer', async () => {
    const { conn } = pair();
    await expect(conn.request('stackTrace', {}, 30)).rejects.toThrow('no answer in 30 ms');
  });

  it('emits events', async () => {
    const { conn, send } = pair();
    const events: string[] = [];
    conn.on('event', (e: DapMessage) => events.push(String(e.event)));
    send({ seq: 1, type: 'event', event: 'stopped', body: { reason: 'breakpoint' } });
    await tick();
    expect(events).toEqual(['stopped']);
  });

  it('answers a reverse request with the handler result, and refuses unknown ones', async () => {
    const { conn, send, sent } = pair();
    conn.onReverseRequest('startDebugging', async (args) => ({ echoed: args.configuration }));
    send({ seq: 7, type: 'request', command: 'startDebugging', arguments: { configuration: { type: 'pwa-node' } } });
    send({ seq: 8, type: 'request', command: 'runInTerminal', arguments: {} });
    await tick();
    const ok = sent.find((m) => m.request_seq === 7);
    const no = sent.find((m) => m.request_seq === 8);
    expect(ok).toMatchObject({ type: 'response', success: true, command: 'startDebugging', body: { echoed: { type: 'pwa-node' } } });
    expect(no).toMatchObject({ type: 'response', success: false });
  });
});

describe('dapErrorText', () => {
  it('uses body.error.format with its variables when the adapter gives one', async () => {
    const { dapErrorText } = await import('./dapConnection.js');
    expect(dapErrorText({ message: '', body: { error: { format: 'ReferenceError: {name} is not defined', variables: { name: 'x' } } } })).toBe(
      'ReferenceError: x is not defined',
    );
    expect(dapErrorText({ body: { error: { format: 'keeps {unknown}' } } })).toBe('keeps {unknown}');
  });
  it('falls back to message, then to a generic text', async () => {
    const { dapErrorText } = await import('./dapConnection.js');
    expect(dapErrorText({ message: 'not paused' })).toBe('not paused');
    expect(dapErrorText({})).toBe('request failed');
  });
});
