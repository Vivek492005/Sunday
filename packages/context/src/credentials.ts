/**
 * The one list of files that likely hold credentials. Used by the codebase
 * index (never indexed), the agent's read_file gate, `search` (never
 * searched) and `git_diff` (their sections left out).
 *
 * Names are matched exactly, not by substring: `useCredentials.ts` is source
 * code, `credentials` (AWS) and `credentials.json` are not.
 */

/** Matched against the file name alone. */
const CREDENTIAL_NAMES: RegExp[] = [
  // .env, .env.local, .env.production ... but not the checked-in templates.
  /^\.env(\.(?!(example|sample|template|dist|defaults)$)[^.]+)*$/i,
  /\.(pem|key|p12|pfx|jks|keystore|ppk)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)$/i, // SSH private keys (the .pub halves are public)
  /^credentials?(\.(json|ya?ml|toml|ini|xml))?$/i, // AWS, gcloud, cargo, gem ...
  /^secrets?\.(json|ya?ml|toml)$/i,
  /^(\.npmrc|\.yarnrc\.yml|\.netrc|_netrc|\.git-credentials|\.envrc|\.pypirc|\.pgpass|\.htpasswd|\.terraformrc)$/i,
  /^credentials\.tfrc\.json$/i,
];

/** Matched against the whole (slash-normalized) path. */
const CREDENTIAL_PATHS: RegExp[] = [
  /(^|\/)\.ssh\/(?!.*\.pub$)[^/]+$/i, // anything in .ssh except public keys
  /(^|\/)\.docker\/config\.json$/i,
  /(^|\/)\.kube\/config$/i,
  /(^|\/)\.config\/gh\/hosts\.ya?ml$/i,
];

/** True if this path (any separators, relative or absolute) looks like a credential file. */
export function isCredentialFile(filePath: string): boolean {
  const p = filePath.replace(/\\/g, '/');
  const name = p.slice(p.lastIndexOf('/') + 1);
  return CREDENTIAL_NAMES.some((re) => re.test(name)) || CREDENTIAL_PATHS.some((re) => re.test(p));
}
