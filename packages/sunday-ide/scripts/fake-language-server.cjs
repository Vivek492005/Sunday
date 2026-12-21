#!/usr/bin/env node
/**
 * A tiny stand-in language server for feature-check.mjs: the check puts it
 * on PATH as `gopls` to prove Sunday finds a server on PATH, starts it and
 * shows what it says (a diagnostic and a hover). Speaks LSP over stdio.
 *
 * It reads workspace folders only when it starts (no change notifications),
 * like some real servers, so Sunday must start it again when folders are
 * added or removed. With SUNDAY_FAKE_LS_LOG set, it writes one JSON line per
 * initialize (the folder names) and per opened document.
 */
'use strict';
/* eslint-disable @typescript-eslint/no-require-imports -- a plain Node script the check starts as a server */
const fs = require('node:fs');
const path = require('node:path');

const log = (entry) => {
  const file = process.env.SUNDAY_FAKE_LS_LOG;
  if (file) fs.appendFileSync(file, JSON.stringify(entry) + '\n');
};

let buf = Buffer.alloc(0);
const send = (msg) => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...msg }), 'utf8');
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
};

function handle(msg) {
  switch (msg.method) {
    case 'initialize':
      log({ event: 'initialize', folders: (msg.params.workspaceFolders || []).map((f) => f.name) });
      return send({
        id: msg.id,
        result: {
          capabilities: { textDocumentSync: 1, hoverProvider: true, workspace: { workspaceFolders: { supported: true } } },
          serverInfo: { name: 'fake-gopls' },
        },
      });
    case 'textDocument/didOpen':
      log({ event: 'open', file: path.basename(decodeURIComponent(msg.params.textDocument.uri)) });
      return send({
        method: 'textDocument/publishDiagnostics',
        params: {
          uri: msg.params.textDocument.uri,
          diagnostics: [
            { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } }, severity: 1, source: 'fake-gopls', message: 'FAKE_LS_DIAG from the PATH server' },
          ],
        },
      });
    case 'textDocument/hover':
      return send({ id: msg.id, result: { contents: { kind: 'markdown', value: 'FAKE_LS_HOVER' } } });
    case 'exit':
      return process.exit(0);
    default:
      if (msg.id !== undefined && msg.method) send({ id: msg.id, result: null });
  }
}

process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    const end = buf.indexOf('\r\n\r\n');
    if (end < 0) return;
    const m = /Content-Length:\s*(\d+)/i.exec(buf.subarray(0, end).toString('utf8'));
    if (!m) {
      buf = Buffer.alloc(0);
      return;
    }
    const len = Number(m[1]);
    if (buf.length < end + 4 + len) return;
    const body = buf.subarray(end + 4, end + 4 + len).toString('utf8');
    buf = buf.subarray(end + 4 + len);
    try {
      handle(JSON.parse(body));
    } catch {
      /* ignore bad input */
    }
  }
});
process.stdin.on('end', () => process.exit(0));
