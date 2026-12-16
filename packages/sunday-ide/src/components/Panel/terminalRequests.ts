/**
 * Requests for a new terminal tab that runs a command or shows a notice
 * (Run File, "install this language server"). The panel may not be mounted
 * yet when one is made (it mounts when it opens, and React registers effects
 * after paint), so requests wait here until the panel takes them, in order.
 */
export interface TerminalRequest {
  title: string;
  command?: string;
  notice?: string;
}

type Sink = (r: TerminalRequest) => void;

let sink: Sink | null = null;
const waiting: TerminalRequest[] = [];

export function requestTerminal(r: TerminalRequest): void {
  if (sink) sink(r);
  else waiting.push(r);
}

/** The panel takes requests; earlier ones are handed over first. Returns an unsubscribe. */
export function takeTerminalRequests(s: Sink): () => void {
  sink = s;
  for (const r of waiting.splice(0)) s(r);
  return () => {
    if (sink === s) sink = null;
  };
}
