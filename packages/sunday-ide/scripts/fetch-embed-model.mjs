// Fetches the local embedding model used for meaning-based memory search
// into vendor/embed-model, pinned by revision and SHA-256:
//   - all-MiniLM-L6-v2 (Apache-2.0), int8 ONNX export by Xenova, from Hugging Face
//   - the onnxruntime-web WASM runtime (MIT), copied from the pinned npm package
// Runs before build and test; does nothing when the pinned copy is already there.
//
//   node scripts/fetch-embed-model.mjs
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MODEL_REPO = 'Xenova/all-MiniLM-L6-v2';
export const MODEL_REVISION = '751bff37182d3f1213fa05d7196b954e230abad9';
const HF = `https://huggingface.co/${MODEL_REPO}/resolve/${MODEL_REVISION}`;

/** Files fetched from Hugging Face: [name in vendor dir, path in repo, sha256]. */
export const MODEL_FILES = [
  ['model_quantized.onnx', 'onnx/model_quantized.onnx', 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1'],
  ['tokenizer.json', 'tokenizer.json', 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0'],
  ['tokenizer_config.json', 'tokenizer_config.json', '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3'],
];

/** Runtime files copied from onnxruntime-web 1.31.1's dist folder: [name, sha256]. */
export const RUNTIME_FILES = [
  ['ort-wasm-simd-threaded.wasm', '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d'],
  ['ort-wasm-simd-threaded.mjs', '30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3'],
];

const IDE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VENDOR_DIR = path.join(IDE, 'vendor', 'embed-model');
const STAMP_NAME = '.sunday-version';
export const STAMP = `${MODEL_REPO}@${MODEL_REVISION} ${[...MODEL_FILES.map((f) => f[2]), ...RUNTIME_FILES.map((f) => f[1])].join(' ')}`;

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** Throws unless buf hashes to the pinned SHA-256. */
export function verifySha256(name, buf, expected) {
  const got = sha256(buf);
  if (got !== expected) throw new Error(`${name} checksum mismatch: expected ${expected}, got ${got}`);
}

/** Is the pinned model and runtime already in dir? */
export function isCurrent(dir = VENDOR_DIR) {
  const stamp = path.join(dir, STAMP_NAME);
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8').trim() !== STAMP) return false;
  return [...MODEL_FILES.map((f) => f[0]), ...RUNTIME_FILES.map((f) => f[0])].every((n) => existsSync(path.join(dir, n)));
}

/** onnxruntime-web's dist folder, resolved from the package that depends on it. */
export function runtimeDistDir() {
  const req = createRequire(path.join(IDE, '..', 'context', 'package.json'));
  return path.dirname(req.resolve('onnxruntime-web'));
}

async function download(url, attempts = 3) {
  let last;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      last = err;
      if (i < attempts) await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
  throw new Error(`could not download ${url}: ${last?.message ?? last}`);
}

/**
 * Put the pinned files in dir. Every file is checked before anything is
 * written, and the folder is swapped in whole, so a failed run never leaves a
 * half-updated model behind. `fetchFile` is injectable for tests.
 */
export async function installEmbedModel({ dir = VENDOR_DIR, fetchFile = download, distDir = runtimeDistDir() } = {}) {
  const files = new Map();
  for (const [name, repoPath, hash] of MODEL_FILES) {
    const buf = await fetchFile(`${HF}/${repoPath}`);
    verifySha256(name, buf, hash);
    files.set(name, buf);
  }
  for (const [name, hash] of RUNTIME_FILES) {
    const buf = readFileSync(path.join(distDir, name));
    verifySha256(name, buf, hash);
    files.set(name, buf);
  }
  const work = `${dir}.tmp-${process.pid}`;
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  try {
    for (const [name, buf] of files) writeFileSync(path.join(work, name), buf);
    writeFileSync(path.join(work, STAMP_NAME), `${STAMP}\n`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(path.dirname(dir), { recursive: true });
    renameSync(work, dir);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Make sure the pinned model is in VENDOR_DIR; returns the folder. */
export async function ensureEmbedModel({ dir = VENDOR_DIR, log = console.log } = {}) {
  if (!isCurrent(dir)) {
    log(`fetching ${MODEL_REPO} (int8 ONNX, ~23 MB, pinned and SHA-256 checked)`);
    await installEmbedModel({ dir });
  }
  return dir;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  ensureEmbedModel().then(
    (dir) => console.log(`embedding model ready: ${path.relative(IDE, dir)}`),
    (err) => {
      console.error(String(err?.message ?? err));
      process.exit(1);
    },
  );
}
