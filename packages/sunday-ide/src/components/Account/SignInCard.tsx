/**
 * "Sign in to use Sunday's AI": shown where the agent would answer when the
 * user is neither signed in nor using their own provider key. Sunday's AI is
 * built in and free after Sign in, so this is the only setup there is. Used
 * by the IDE's agent panel and by the Sunday Chat window.
 */
import { useState } from 'react';
import './account.css';

export interface SignInAccess {
  signedIn: boolean;
  ownKey: boolean;
  signInAvailable: boolean;
}

/** True when the agent cannot answer yet and the card should show. */
export function needsSignIn(access: SignInAccess | null): boolean {
  return !!access && !access.signedIn && !access.ownKey;
}

interface Props {
  access: SignInAccess;
  signIn: () => Promise<{ signedIn: boolean; error?: string }>;
  /** Called after a successful sign-in. */
  onSignedIn: () => void;
  compact?: boolean;
}

export function SignInCard({ access, signIn, onSignedIn, compact }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const s = await signIn();
      if (s.signedIn) onSignedIn();
      else setError(s.error ?? 'Sign-in did not finish. Please try again.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign-in did not finish. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`sunday-signin-card${compact ? ' compact' : ''}`} role="region" aria-label="Sign in to use Sunday's AI">
      <div className="sunday-signin-card-title">Sign in to use Sunday&rsquo;s AI</div>
      {access.signInAvailable ? (
        <>
          <p className="sunday-signin-card-text optional">It&rsquo;s free and needs no API key or setup.</p>
          <button type="button" className="sunday-signin-card-btn" onClick={() => void go()} disabled={busy}>
            {busy ? 'Waiting for Google…' : 'Sign in with Google'}
          </button>
          {error && (
            <p className="sunday-signin-card-error" role="alert">
              {error}
            </p>
          )}
        </>
      ) : (
        <p className="sunday-signin-card-text">
          This copy of Sunday was built without sign-in. Install Sunday from its Releases page to use the built-in AI.
        </p>
      )}
    </div>
  );
}
