/**
 * Wait for a language server to finish starting, but not forever: a request
 * made while it starts (a "<" typed right after opening a file) is answered
 * once it is ready, as VS Code does, instead of being dropped.
 */
export interface CancelToken {
  isCancellationRequested?: boolean;
  onCancellationRequested(listener: () => void): { dispose(): void };
}

export type WaitOutcome = 'ready' | 'cancelled' | 'timeout';

export function waitReady(ready: Promise<unknown>, ms: number, token?: CancelToken): Promise<WaitOutcome> {
  if (token?.isCancellationRequested) return Promise.resolve('cancelled');
  return new Promise<WaitOutcome>((resolve) => {
    let done = false;
    const finish = (outcome: WaitOutcome) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sub?.dispose();
      resolve(outcome);
    };
    const timer = setTimeout(() => finish('timeout'), ms);
    const sub = token?.onCancellationRequested(() => finish('cancelled'));
    ready.then(
      () => finish('ready'),
      () => finish('ready'), // a failed start is "ready" too: the caller checks its own state
    );
  });
}
