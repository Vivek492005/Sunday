// Fetches the Material Icon Theme's file and folder icons (MIT, Material
// Extensions; https://github.com/material-extensions/vscode-material-icon-theme)
// into public/file-icons/material, pinned by version and SHA-256. Vite copies
// public/ into the build, so the Explorer and the tabs load the SVGs as plain
// files. Writes the icons, the licence and map.json: the theme's own
// name -> icon tables, with each icon reduced to its file name. Runs before
// build and test; does nothing when the pinned copy is already there.
//
//   node scripts/fetch-file-icons.mjs
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ICONS_VERSION = '5.41.0';
export const ICONS_URL = `https://registry.npmjs.org/material-icon-theme/-/material-icon-theme-${ICONS_VERSION}.tgz`;
// The npm tarball; npm publishes it with integrity sha512-IRjOqhhqX0ELmXCVMvNc...NYw==.
export const ICONS_SHA256 = '4cea1bd14637a465c01c1dcc11ffdf2b953de73e30d5e3215c3e828e0218bf6f';

const IDE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ICONS_DIR = path.join(IDE, 'public', 'file-icons', 'material');
const STAMP_NAME = '.sunday-version';
const STAMP = `${ICONS_VERSION} ${ICONS_SHA256}`;
/** The theme's tables Sunday reads (VS Code icon theme format). */
const TABLES = ['fileExtensions', 'fileNames', 'folderNames', 'folderNamesExpanded', 'rootFolderNames', 'rootFolderNamesExpanded', 'languageIds'];
const DEFAULTS = ['file', 'folder', 'folderExpanded', 'rootFolder', 'rootFolderExpanded'];

/** Throws unless buf hashes to the pinned SHA-256. */
export function verifySha256(buf, expected = ICONS_SHA256) {
  const got = createHash('sha256').update(buf).digest('hex');
  if (got !== expected) throw new Error(`Material icons checksum mismatch: expected ${expected}, got ${got}`);
}

/** Is the pinned version already in dir? */
export function isCurrent(dir = ICONS_DIR) {
  const stamp = path.join(dir, STAMP_NAME);
  return existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === STAMP && existsSync(path.join(dir, 'map.json')) && existsSync(path.join(dir, 'LICENSE'));
}

/**
 * The theme's manifest cut to what Sunday reads: every table maps a name to
 * an icon id, and `icons` maps each id to its SVG's file name. Icons the
 * manifest names but the package does not have are left out, with every
 * entry that points at them.
 */
export function slimManifest(manifest, svgNames) {
  const have = new Set(svgNames);
  const icons = {};
  for (const [id, def] of Object.entries(manifest.iconDefinitions ?? {})) {
    const file = typeof def?.iconPath === 'string' ? path.posix.basename(def.iconPath) : '';
    if (/^[a-z0-9_.-]+\.svg$/i.test(file) && have.has(file)) icons[id] = file;
  }
  const pick = (src) => {
    const out = {};
    for (const k of DEFAULTS) if (typeof src?.[k] === 'string' && icons[src[k]]) out[k] = src[k];
    for (const t of TABLES) {
      const table = {};
      for (const [name, id] of Object.entries(src?.[t] ?? {})) if (typeof id === 'string' && icons[id]) table[name] = id;
      if (Object.keys(table).length) out[t] = table;
    }
    return out;
  };
  return { icons, ...pick(manifest), light: pick(manifest.light) };
}

/** Unpack a verified npm tarball into dir (replacing what is there). */
export function installArchive(buf, dir = ICONS_DIR) {
  verifySha256(buf);
  const work = mkdtempSync(path.join(tmpdir(), 'sunday-file-icons-'));
  try {
    writeFileSync(path.join(work, 'icons.tgz'), buf);
    // Relative names only: GNU tar reads "C:\..." as a remote host.
    execFileSync('tar', ['-xzf', 'icons.tgz'], { cwd: work, stdio: 'ignore' });
    const pkg = path.join(work, 'package');
    const manifestFile = path.join(pkg, 'dist', 'material-icons.json');
    if (!existsSync(manifestFile)) throw new Error('Material icons archive has no dist/material-icons.json');
    const svgs = readdirSync(path.join(pkg, 'icons')).filter((f) => f.endsWith('.svg'));
    const map = slimManifest(JSON.parse(readFileSync(manifestFile, 'utf8')), svgs);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(path.join(dir, 'icons'), { recursive: true });
    for (const f of new Set(Object.values(map.icons))) cpSync(path.join(pkg, 'icons', f), path.join(dir, 'icons', f));
    cpSync(path.join(pkg, 'LICENSE'), path.join(dir, 'LICENSE'));
    writeFileSync(path.join(dir, 'map.json'), JSON.stringify(map));
    writeFileSync(path.join(dir, STAMP_NAME), `${STAMP}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Make sure the pinned icons are in ICONS_DIR; returns the folder. */
export async function ensureFileIcons({ dir = ICONS_DIR, log = console.log } = {}) {
  if (!isCurrent(dir)) {
    log(`fetching Material icons ${ICONS_VERSION} (pinned, SHA-256 checked)`);
    const res = await fetch(ICONS_URL, { redirect: 'follow' });
    if (!res.ok) throw new Error(`could not download the Material icons: HTTP ${res.status} from ${ICONS_URL}`);
    installArchive(Buffer.from(await res.arrayBuffer()), dir);
  }
  return dir;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  ensureFileIcons().then(
    (dir) => console.log(`Material icons ${ICONS_VERSION} ready: ${path.relative(IDE, dir)}`),
    (err) => {
      console.error(String(err?.message ?? err));
      process.exit(1);
    },
  );
}
