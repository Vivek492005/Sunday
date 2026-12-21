/**
 * The worker side of toolWorker.ts (kept apart, so a worker bundle carries
 * nothing from the main process): reads one JSON request per stdin line,
 * answers each with `handle`, and exits when the IDE closes the pipe.
 */
export function serveRequests<Q extends { id: number }>(handle: (req: Q) => Promise<unknown>): void {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    buffer += chunk;
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf('\n');
      if (!line.trim()) continue;
      let req: Q;
      try {
        req = JSON.parse(line) as Q;
      } catch {
        continue;
      }
      void handle(req).then((result) => process.stdout.write(`${JSON.stringify({ id: req.id, result })}\n`));
    }
  });
  // The IDE closed the pipe: nothing more will come.
  process.stdin.on('end', () => process.exit(0));
}
