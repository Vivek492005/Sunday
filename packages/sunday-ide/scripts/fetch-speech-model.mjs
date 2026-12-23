// Fetches the local speech model used for voice input into
// vendor/speech-model, pinned by revision and SHA-256:
//   - OpenAI whisper-tiny (MIT), int8 ONNX export by Xenova (model card:
//     Apache-2.0), from Hugging Face
// The WebAssembly runtime is the one vendor/embed-model already ships
// (scripts/fetch-embed-model.mjs), so it is not copied twice.
// Runs before build and test; does nothing when the pinned copy is already there.
//
//   node scripts/fetch-speech-model.mjs
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MODEL_REPO = 'Xenova/whisper-tiny';
export const MODEL_REVISION = '5332fcc35e32a33b86612b9a57a89be7906102b1';
const HF = `https://huggingface.co/${MODEL_REPO}/resolve/${MODEL_REVISION}`;

/** Files fetched from Hugging Face: [name in vendor dir, path in repo, sha256]. */
export const MODEL_FILES = [
  ['encoder_model_quantized.onnx', 'onnx/encoder_model_quantized.onnx', 'fd9d995b9dcb0520f0dbf6cf68651af639fc385f594d9d876e69ca2802dc438e'],
  ['decoder_model_quantized.onnx', 'onnx/decoder_model_quantized.onnx', 'd1ac41063dd0a01d278dca49214ff8ce1b930cc9e34e2881c56a79a428650534'],
  ['tokenizer.json', 'tokenizer.json', '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566'],
  ['generation_config.json', 'generation_config.json', '68ac791fcb4999461a313472125042934656240ba1cba7d1c2627fcbb19ac24c'],
];

const IDE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VENDOR_DIR = path.join(IDE, 'vendor', 'speech-model');
const STAMP_NAME = '.sunday-version';
export const STAMP = `${MODEL_REPO}@${MODEL_REVISION} ${MODEL_FILES.map((f) => f[2]).join(' ')}`;

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** Throws unless buf hashes to the pinned SHA-256. */
export function verifySha256(name, buf, expected) {
  const got = sha256(buf);
  if (got !== expected) throw new Error(`${name} checksum mismatch: expected ${expected}, got ${got}`);
}

/** Is the pinned model already in dir? */
export function isCurrent(dir = VENDOR_DIR) {
  const stamp = path.join(dir, STAMP_NAME);
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8').trim() !== STAMP) return false;
  return MODEL_FILES.every((f) => existsSync(path.join(dir, f[0])));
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
export async function installSpeechModel({ dir = VENDOR_DIR, fetchFile = download } = {}) {
  const files = new Map();
  for (const [name, repoPath, hash] of MODEL_FILES) {
    const buf = await fetchFile(`${HF}/${repoPath}`);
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
export async function ensureSpeechModel({ dir = VENDOR_DIR, log = console.log } = {}) {
  if (!isCurrent(dir)) {
    log(`fetching ${MODEL_REPO} (int8 ONNX, ~43 MB, pinned and SHA-256 checked)`);
    await installSpeechModel({ dir });
  }
  return dir;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  ensureSpeechModel().then(
    (dir) => console.log(`speech model ready: ${path.relative(IDE, dir)}`),
    (err) => {
      console.error(String(err?.message ?? err));
      process.exit(1);
    },
  );
}
