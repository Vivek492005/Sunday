/**
 * One Debug Adapter Protocol connection: Content-Length framing over a
 * stream, requests with promised responses, events, and the adapter's
 * reverse requests (js-debug uses `startDebugging` to open child sessions).
 *
 * No Electron imports, so it is unit-tested with in-memory streams.
 */
import { EventEmitter } from 'node:events';
import type { Duplex } from 'node:stream';

export interface DapMessage {
  seq: number;
  type: 'request' | 'response' | 'event';
  command?: string;
  event?: string;
  request_seq?: number;
  success?: boolean;
  message?: string;
  arguments?: Record<string, unknown>;
  body?: Record<string, unknown>;
}

const HEADER_END = '\r\n\r\n';

/**
 * Turns a byte stream into DAP messages. Handles messages split across
 * chunks, several messages in one chunk, and multi-byte UTF-8 (the length
 * header counts bytes, not characters).
 */
export function createDapParser(onMessage: (msg: DapMessage) => void): (chunk: Buffer) => void {
  let buf: Buffer = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      const headerEnd = buf.indexOf(HEADER_END);
      if (headerEnd < 0) return;
      const header = buf.subarray(0, headerEnd).toString('ascii');
      const m = /Content-Length:\s*(\d+)/i.exec(header);
      if (!m) {
        // Not a header we understand: drop it and resynchronise.
        buf = buf.subarray(headerEnd + HEADER_END.length);
        continue;
      }
      const len = Number(m[1]);
      const start = headerEnd + HEADER_END.length;
      if (buf.length < start + len) return;
      const body = buf.subarray(start, start + len).toString('utf8');
      buf = buf.subarray(start + len);
      try {
        onMessage(JSON.parse(body) as DapMessage);
      } catch {
        // A malformed message must not take the session down.
      }
    }
  };
}

export function encodeDapMessage(msg: Omit<DapMessage, 'seq'> & { seq: number }): Buffer {
  const json = Buffer.from(JSON.stringify(msg), 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${json.length}${HEADER_END}`, 'ascii'), json]);
}

export class DapError extends Error {
  constructor(
    readonly command: string,
    /** The adapter's own words, without the command prefix (shown to users). */
    readonly detail: string,
  ) {
    super(`${command}: ${detail}`);
  }
}

/**
 * The text of a failed DAP response. Adapters may leave `message` empty and
 * put the reason in body.error (a Message: `format` with {name}
 * placeholders filled from `variables`), as js-debug does for a
 * ReferenceError in evaluate.
 */
export function dapErrorText(msg: { message?: string; body?: Record<string, unknown> }): string {
  const err = (msg.body?.error ?? null) as { format?: unknown; variables?: Record<string, unknown> } | null;
  if (err && typeof err.format === 'string' && err.format) {
    const vars = err.variables ?? {};
    return err.format.replace(/\{([^}]+)\}/g, (all, name: string) => (name in vars ? String(vars[name]) : all));
  }
  return msg.message || 'request failed';
}

type ReverseHandler = (args: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>;

/**
 * Emits 'event' (DapMessage) for every adapter event and 'close' once the
 * stream ends. Pending requests reject when the stream closes.
 */
export class DapConnection extends EventEmitter {
  private seq = 1;
  private readonly pending = new Map<number, { command: string; resolve: (b: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  private readonly reverse = new Map<string, ReverseHandler>();
  private closed = false;

  constructor(private readonly stream: Duplex) {
    super();
    const parse = createDapParser((msg) => this.dispatch(msg));
    stream.on('data', (chunk: Buffer) => parse(chunk));
    const onEnd = (): void => this.close();
    stream.on('end', onEnd);
    stream.on('close', onEnd);
    stream.on('error', onEnd);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Answers a reverse request (adapter → client) such as startDebugging. */
  onReverseRequest(command: string, handler: ReverseHandler): void {
    this.reverse.set(command, handler);
  }

  request<T extends Record<string, unknown> = Record<string, unknown>>(
    command: string,
    args?: Record<string, unknown>,
    timeoutMs = 15_000,
  ): Promise<T> {
    if (this.closed) return Promise.reject(new DapError(command, 'connection closed'));
    const seq = this.seq++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(seq)) reject(new DapError(command, `no answer in ${timeoutMs} ms`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(seq, {
        command,
        resolve: (b) => {
          clearTimeout(timer);
          resolve(b as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.write({ seq, type: 'request', command, arguments: args ?? {} });
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const [, p] of this.pending) p.reject(new DapError(p.command, 'connection closed'));
    this.pending.clear();
    try {
      this.stream.destroy();
    } catch {
      // already gone
    }
    this.emit('close');
  }

  private write(msg: DapMessage): void {
    if (this.closed) return;
    this.stream.write(encodeDapMessage(msg));
  }

  private dispatch(msg: DapMessage): void {
    if (msg.type === 'response' && typeof msg.request_seq === 'number') {
      const p = this.pending.get(msg.request_seq);
      if (!p) return;
      this.pending.delete(msg.request_seq);
      if (msg.success) p.resolve(msg.body ?? {});
      else p.reject(new DapError(p.command, dapErrorText(msg)));
      return;
    }
    if (msg.type === 'event') {
      this.emit('event', msg);
      return;
    }
    if (msg.type === 'request' && msg.command) {
      const handler = this.reverse.get(msg.command);
      const reply = (success: boolean, body?: Record<string, unknown>, message?: string): void =>
        this.write({ seq: this.seq++, type: 'response', request_seq: msg.seq, command: msg.command, success, body, message });
      if (!handler) {
        reply(false, undefined, `unsupported reverse request: ${msg.command}`);
        return;
      }
      Promise.resolve()
        .then(() => handler(msg.arguments ?? {}))
        .then(
          (body) => reply(true, body),
          (err: unknown) => reply(false, undefined, err instanceof Error ? err.message : String(err)),
        );
    }
  }
}
