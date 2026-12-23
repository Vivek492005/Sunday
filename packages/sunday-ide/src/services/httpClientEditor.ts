/**
 * REST Client in the editor: "Send Request" above every request of a .http
 * or .rest file (and Ctrl+Alt+R for the request at the cursor). The request
 * goes out from the main process (electron/httpClient.ts) and its answer
 * shows in the panel's Response view.
 */
import { monaco } from './monacoSetup';
import { registerCommand } from './commands';
import { fileService } from './fileService';
import { parseDotenv, parseHttpFile, prepareRequest, requestAtLine, type HttpRequestBlock } from './httpRequests';
import { currentExchange, setExchange } from './httpResponses';
import { showPanelView } from './panelEvents';

const SEND = 'sunday.http.sendAt';
let registered = false;
let seq = 0;
let activeEditor: monaco.editor.IStandaloneCodeEditor | null = null;

function dirOf(file: string): string {
  return file.replace(/[\\/][^\\/]*$/, '');
}

async function dotenvNextTo(file: string): Promise<Record<string, string> | undefined> {
  try {
    const sep = file.includes('\\') ? '\\' : '/';
    const r = await fileService.readFile(`${dirOf(file)}${sep}.env`);
    return r.isBinary ? undefined : parseDotenv(r.content);
  } catch {
    return undefined;
  }
}

export async function sendRequest(file: string, text: string, req: HttpRequestBlock): Promise<void> {
  const id = ++seq;
  const shown = { id, method: req.method, url: req.url, name: req.name, file };
  showPanelView('http');
  const { variables } = parseHttpFile(text);
  const dotenv = /\{\{\s*\$dotenv\b/.test(text) ? await dotenvNextTo(file) : undefined;
  let ready;
  try {
    ready = prepareRequest(req, variables, { dotenv });
  } catch (e) {
    setExchange({ ...shown, sending: false, result: { ok: false, error: (e as Error).message, timeMs: 0 } });
    return;
  }
  setExchange({ ...shown, url: ready.url, sending: true, result: null });
  const bridge = window.sunday?.http;
  const result = bridge ? await bridge.send(String(id), ready) : { ok: false as const, error: 'Sending requests needs the desktop app', timeMs: 0 };
  if (currentExchange()?.id === id) setExchange({ ...shown, url: ready.url, sending: false, result });
}

export function cancelRequest(): void {
  const x = currentExchange();
  if (x?.sending) void window.sunday?.http.cancel(String(x.id));
}

function sendAtCursor(): void {
  const model = activeEditor?.getModel();
  const pos = activeEditor?.getPosition();
  if (!model || !pos || model.getLanguageId() !== 'http') return;
  const text = model.getValue();
  const req = requestAtLine(parseHttpFile(text), pos.lineNumber);
  if (req) void sendRequest(model.uri.fsPath, text, req);
}

/** Once per window: the CodeLens, the command it runs, and the palette entry. */
export function registerHttpClient(): void {
  if (registered) return;
  registered = true;
  monaco.editor.registerCommand(SEND, (_accessor: unknown, uri: string, line: number) => {
    const model = monaco.editor.getModel(monaco.Uri.parse(uri));
    if (!model) return;
    const text = model.getValue();
    const req = parseHttpFile(text).requests.find((r) => r.line === line);
    if (req) void sendRequest(model.uri.fsPath, text, req);
  });
  monaco.languages.registerCodeLensProvider('http', {
    provideCodeLenses(model) {
      const lenses = parseHttpFile(model.getValue()).requests.map((r) => ({
        range: { startLineNumber: r.line, startColumn: 1, endLineNumber: r.line, endColumn: 1 },
        id: `send:${r.line}`,
        command: { id: SEND, title: 'Send Request', tooltip: `${r.method} ${r.url}`, arguments: [model.uri.toString(), r.line] },
      }));
      return { lenses, dispose() {} };
    },
  });
  registerCommand({ id: 'sunday.http.send', title: 'REST Client: Send Request', hint: 'Ctrl+Alt+R: the request at the cursor in a .http file', run: sendAtCursor });
  registerCommand({ id: 'sunday.http.cancel', title: 'REST Client: Cancel Request', hint: 'Stop the request being sent', run: cancelRequest });
}

/** The editor's Ctrl+Alt+R, for whichever .http file it shows. */
export function attachHttpClient(editor: monaco.editor.IStandaloneCodeEditor): monaco.IDisposable {
  activeEditor = editor;
  const action = editor.addAction({
    id: 'sunday.http.sendAtCursor',
    label: 'REST Client: Send Request',
    keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyR],
    precondition: 'editorLangId == http',
    run: sendAtCursor,
  });
  return {
    dispose() {
      action.dispose();
      if (activeEditor === editor) activeEditor = null;
    },
  };
}
