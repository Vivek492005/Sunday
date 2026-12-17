// The shared credential-file list (audit item 8).
import { describe, expect, it } from 'vitest';
import { isCredentialFile } from './credentials.js';

describe('isCredentialFile', () => {
  it('flags the common credential files, in any folder and with either separator', () => {
    for (const p of [
      '.env', 'config/.env.local', '.env.production', 'app\\.env', 'cert.pem', 'server.key', 'store.p12', 'release.jks',
      '~/.ssh/id_rsa', 'id_ed25519', 'keys/id_ecdsa', '.ssh/config', '.ssh/known_hosts', 'credentials.json',
      '.aws/credentials', '.cargo/credentials.toml', 'secrets.yaml', '.npmrc', '.netrc', '_netrc', '.git-credentials',
      '.envrc', '.pypirc', '.pgpass', '.htpasswd', '.docker/config.json', '.kube/config', '.config/gh/hosts.yml',
      'C:\\Users\\me\\.terraformrc',
    ]) expect(isCredentialFile(p), p).toBe(true);
  });

  it('leaves source, templates and public keys alone', () => {
    for (const p of [
      'src/index.ts', 'README.md', 'package.json', 'src/useCredentials.ts', 'docs/credentials-guide.md',
      '.env.example', 'config/.env.sample', '.env.template', '.env.dist', 'id_rsa.pub', '.ssh/id_ed25519.pub',
      'keyboard.ts', 'monkey.txt', 'docker/config.json', 'kube/config', 'secret-santa.md',
    ]) expect(isCredentialFile(p), p).toBe(false);
  });
});
