/**
 * credential-gate.ts — SEC-10: Ask-gating for credential file reads.
 *
 * Before the agent reads a file that likely contains secrets (.env, *.pem,
 * credentials.json, etc.), the read is flagged for manual approval. This is
 * defense-in-depth on top of SEC-03 (output redaction): redaction contains the
 * blast radius after the fact; gating prevents the read in the first place
 * unless the user explicitly allows it.
 */

import { isCredentialFile } from '@sunday/context';

// The list is shared with the index, search and git_diff (context/credentials.ts).
export { isCredentialFile };

/**
 * Decide whether reading this file needs manual approval (SEC-10).
 * Returns a reason string if gating is needed, null otherwise.
 */
export function credentialGateReason(filePath: string): string | null {
  if (!isCredentialFile(filePath)) return null;
  return (
    `Credential gate (SEC-10): '${filePath}' looks like it contains secrets. ` +
    `Manual approval required before reading.`
  );
}
