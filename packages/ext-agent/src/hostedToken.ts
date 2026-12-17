/**
 * Keeps the daemon's Sunday hosted-gateway token in step with the VS Code
 * sign-in.
 *
 * Before this, the token was sent once at activation only: signing in later
 * never reached the daemon, signing out never removed it (the daemon kept
 * calling the hosted gateway with the old token), and a restarted daemon had
 * no token at all. `sync()` is now run at activation, whenever a sign-in
 * provider's sessions change, when the daemon (re)connects, and on Sunday
 * sign-out. Runs are queued, so two quick changes cannot finish out of order.
 */

export interface HostedTokenDeps {
  /** The current sign-in token, or undefined when signed out. Never prompts. */
  getToken(): Promise<{ token: string; provider: string } | undefined>;
  /** daemon/configure with the token, or null to remove it from the daemon. */
  configure(token: string | null): Promise<void>;
  log(message: string): void;
}

export interface HostedTokenSync {
  /** Bring the daemon up to date. Never throws. */
  sync(): Promise<void>;
  /** Forget what was sent, for a daemon that restarted without a token. */
  daemonRestarted(): void;
}

export function createHostedTokenSync(deps: HostedTokenDeps): HostedTokenSync {
  // What the daemon currently holds, as far as we know.
  let sentToken: string | null = null;
  let queue: Promise<void> = Promise.resolve();

  const syncOnce = async (): Promise<void> => {
    try {
      const found = await deps.getToken();
      if (found) {
        if (found.token === sentToken) return;
        await deps.configure(found.token);
        sentToken = found.token;
        deps.log(`Sunday hosted gateway configured (${found.provider} sign-in)`);
        return;
      }
      if (sentToken !== null) {
        await deps.configure(null);
        sentToken = null;
        deps.log('Sunday hosted gateway token removed from the daemon (signed out)');
      }
    } catch (e) {
      // Non-fatal: BYOK providers still work. The next sync retries.
      deps.log(`Sunday hosted gateway not configured: ${(e as Error).message}`);
    }
  };

  return {
    sync() {
      queue = queue.then(syncOnce);
      return queue;
    },
    daemonRestarted() {
      sentToken = null;
    },
  };
}
