/**
 * REST Client: requests written in a .http or .rest file, in the format of
 * VS Code's REST Client extension. Requests are separated by lines starting
 * with ###. A request is an optional block of comments (# or //, where
 * `# @name x` names it), the request line (`POST https://… HTTP/1.1`, or a
 * bare URL for GET, continued by lines starting with ? or &), header lines,
 * a blank line, and the body. `@name = value` lines outside a request set
 * file variables, used as {{name}}; system variables are {{$guid}},
 * {{$randomInt min max}}, {{$timestamp}}, {{$datetime iso8601|rfc1123}},
 * {{$localDatetime iso8601|rfc1123}} (the time ones take an offset such as
 * `-1 d`) and {{$dotenv NAME}} (the .env file next to the .http file).
 * {{$processEnv}} is refused: a request file from someone else must not be
 * able to send your environment variables anywhere.
 */

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS', 'TRACE', 'CONNECT'] as const;

export interface HttpRequestBlock {
  /** 1-based line of the request line (where "Send Request" shows). */
  line: number;
  name?: string;
  method: string;
  /** As written, before variables are filled in. */
  url: string;
  headers: [string, string][];
  body: string;
}

export interface HttpFile {
  requests: HttpRequestBlock[];
  /** File variables, as written. */
  variables: Record<string, string>;
}

const REQUEST_LINE = new RegExp(`^(?:(${HTTP_METHODS.join('|')})\\s+)?(\\S.*?)(?:\\s+HTTP\\/\\d(?:\\.\\d)?)?\\s*$`, 'i');
const VARIABLE_LINE = /^@([A-Za-z_][\w.-]*)\s*=\s*(.*?)\s*$/;
const HEADER_LINE = /^([!#$%&'*+.^`|~\w-]+)\s*:\s*(.*)$/;
const isComment = (l: string) => /^\s*(#|\/\/)/.test(l);

export function parseHttpFile(text: string): HttpFile {
  const lines = text.split(/\r?\n/);
  const variables: Record<string, string> = {};
  const requests: HttpRequestBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    // Before a request: blank lines, comments, file variables, ### separators.
    let name: string | undefined;
    while (i < lines.length) {
      const l = lines[i];
      const v = VARIABLE_LINE.exec(l.trim());
      if (/^###/.test(l)) name = undefined;
      else if (v) variables[v[1]] = v[2];
      else if (isComment(l)) {
        const n = /^\s*(?:#|\/\/)\s*@name\s+(\S+)/.exec(l);
        if (n) name = n[1];
      } else if (l.trim()) break;
      i++;
    }
    if (i >= lines.length) break;
    const m = REQUEST_LINE.exec(lines[i].trim());
    const requestLine = i + 1;
    i++;
    if (!m) continue;
    let url = m[2];
    while (i < lines.length && /^\s*[?&]/.test(lines[i])) url += lines[i++].trim();
    const headers: [string, string][] = [];
    while (i < lines.length && lines[i].trim() && !/^###/.test(lines[i])) {
      if (!isComment(lines[i])) {
        const h = HEADER_LINE.exec(lines[i].trim());
        if (h) headers.push([h[1], h[2].trim()]);
      }
      i++;
    }
    const body: string[] = [];
    if (i < lines.length && !/^###/.test(lines[i])) {
      i++; // the blank line
      while (i < lines.length && !/^###/.test(lines[i])) body.push(lines[i++]);
    }
    while (body.length && !body[body.length - 1].trim()) body.pop();
    requests.push({ line: requestLine, name, method: (m[1] ?? 'GET').toUpperCase(), url, headers, body: body.join('\n') });
  }
  return { requests, variables };
}

/** The request whose block holds a line (1-based), for "send the request at the cursor". */
export function requestAtLine(file: HttpFile, line: number): HttpRequestBlock | null {
  let found: HttpRequestBlock | null = null;
  for (const r of file.requests) if (r.line <= line) found = r;
  return found;
}

export interface VariableContext {
  now?: Date;
  /** Values from the .env file next to the request file. */
  dotenv?: Record<string, string>;
  random?: () => number;
  uuid?: () => string;
}

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

function offsetMs(args: string[]): number | null {
  if (!args.length) return 0;
  const [n, unit] = args;
  if (args.length !== 2 || !/^-?\d+$/.test(n) || !(unit in UNITS)) return null;
  return Number(n) * UNITS[unit];
}

function systemVariable(expr: string, ctx: VariableContext): string {
  const [name, ...args] = expr.trim().split(/\s+/);
  const now = ctx.now ?? new Date();
  switch (name) {
    case '$guid':
      return (ctx.uuid ?? (() => crypto.randomUUID()))();
    case '$randomInt': {
      const [lo, hi] = args.map(Number);
      if (!Number.isInteger(lo) || !Number.isInteger(hi) || hi <= lo) throw new Error(`{{${expr}}}: give a minimum and a larger maximum, like {{$randomInt 1 100}}`);
      return String(lo + Math.floor((ctx.random ?? Math.random)() * (hi - lo)));
    }
    case '$timestamp': {
      const off = offsetMs(args);
      if (off === null) throw new Error(`{{${expr}}}: the offset is a number and a unit (ms, s, m, h, d, w)`);
      return String(Math.floor((now.getTime() + off) / 1000));
    }
    case '$datetime':
    case '$localDatetime': {
      const [format, ...rest] = args;
      const off = offsetMs(rest);
      if (off === null) throw new Error(`{{${expr}}}: the offset is a number and a unit (ms, s, m, h, d, w)`);
      const t = new Date(now.getTime() + off);
      if (format === 'rfc1123') return t.toUTCString();
      if (format === 'iso8601') {
        if (name === '$datetime') return t.toISOString();
        const tz = -t.getTimezoneOffset();
        const pad = (n: number) => String(Math.abs(Math.trunc(n))).padStart(2, '0');
        const local = new Date(t.getTime() + tz * 60_000).toISOString().slice(0, 19);
        return `${local}${tz >= 0 ? '+' : '-'}${pad(tz / 60)}:${pad(tz % 60)}`;
      }
      throw new Error(`{{${expr}}}: Sunday knows the formats iso8601 and rfc1123`);
    }
    case '$dotenv': {
      const key = (args[0] ?? '').replace(/^%/, '');
      const v = ctx.dotenv?.[key];
      if (v === undefined) throw new Error(`{{${expr}}}: no ${key || 'name'} in the .env file next to this file`);
      return v;
    }
    case '$processEnv':
      throw new Error(`{{${expr}}}: Sunday does not put your environment variables into requests. Put the value in a .env file next to this file and use {{$dotenv NAME}}.`);
    default:
      throw new Error(`{{${expr}}}: Sunday does not know this variable`);
  }
}

/** Fills {{…}} in text: file variables (which may use each other) and system variables. */
export function fillVariables(text: string, variables: Record<string, string>, ctx: VariableContext = {}, depth = 0): string {
  if (depth > 10) throw new Error('File variables refer to each other in a loop');
  return text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_all, expr: string) => {
    if (expr.startsWith('$')) return systemVariable(expr, ctx);
    if (!(expr in variables)) throw new Error(`{{${expr}}} is not defined: add a line like @${expr} = value`);
    return fillVariables(variables[expr], variables, ctx, depth + 1);
  });
}

export interface ReadyRequest {
  method: string;
  url: string;
  headers: [string, string][];
  body?: string;
}

/** A request with its variables filled and its URL made absolute (http or https only). */
export function prepareRequest(req: HttpRequestBlock, variables: Record<string, string>, ctx: VariableContext = {}): ReadyRequest {
  const headers = req.headers.map(([k, v]) => [k, fillVariables(v, variables, ctx)] as [string, string]);
  let url = fillVariables(req.url, variables, ctx);
  if (url.startsWith('/')) {
    const host = headers.find(([k]) => k.toLowerCase() === 'host')?.[1];
    if (!host) throw new Error(`${url}: a path needs a Host header, or write the whole URL`);
    url = `http://${host}${url}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${url} is not a URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error(`${parsed.protocol} URLs cannot be sent; use http or https`);
  const body = req.body ? fillVariables(req.body, variables, ctx) : undefined;
  return { method: req.method, url: parsed.toString(), headers, ...(body !== undefined && body !== '' ? { body } : {}) };
}

/** KEY=value lines of a .env file (quotes around a value removed; # comments skipped). */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
