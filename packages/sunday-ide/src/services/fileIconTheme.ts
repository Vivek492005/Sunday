/**
 * File icons from the Material Icon Theme (MIT, Material Extensions), which
 * ship with Sunday (scripts/fetch-file-icons.mjs). `map.json` holds the
 * theme's own VS Code tables, and the lookup follows VS Code's order: the
 * exact file name, then its extensions from the longest ("spec.ts") to the
 * shortest ("ts"), then the language, then the default icon. A light
 * theme's own entries win over the dark ones where the theme has them.
 */

export interface IconTables {
  file?: string;
  folder?: string;
  folderExpanded?: string;
  rootFolder?: string;
  rootFolderExpanded?: string;
  fileExtensions?: Record<string, string>;
  fileNames?: Record<string, string>;
  folderNames?: Record<string, string>;
  folderNamesExpanded?: Record<string, string>;
  rootFolderNames?: Record<string, string>;
  rootFolderNamesExpanded?: Record<string, string>;
  languageIds?: Record<string, string>;
}

export interface IconThemeMap extends IconTables {
  /** Icon id -> SVG file name in the theme's icons folder. */
  icons: Record<string, string>;
  light?: IconTables;
}

export type IconKind = 'dark' | 'light';

/** Where the icons are, relative to the page (Vite copies public/ into the build). */
export const MATERIAL_ICONS_BASE = './file-icons/material';

function tablesFor(map: IconThemeMap, kind: IconKind): IconTables[] {
  return kind === 'light' && map.light ? [map.light, map] : [map];
}

function lookup(tables: IconTables[], table: keyof IconTables, key: string): string | null {
  for (const t of tables) {
    const v = (t[table] as Record<string, string> | undefined)?.[key];
    if (v) return v;
  }
  return null;
}

function fallback(tables: IconTables[], key: 'file' | 'folder' | 'folderExpanded' | 'rootFolder' | 'rootFolderExpanded'): string | null {
  for (const t of tables) if (t[key]) return t[key]!;
  return null;
}

/** The extensions a file name has, longest first: "a.spec.ts" -> ["spec.ts", "ts"]. */
export function extensionCandidates(name: string): string[] {
  const out: string[] = [];
  for (let i = name.indexOf('.'); i !== -1; i = name.indexOf('.', i + 1)) {
    const ext = name.slice(i + 1);
    if (ext) out.push(ext);
  }
  return out;
}

/** The icon id for a file, by VS Code's rules. */
export function fileIconId(map: IconThemeMap, fileName: string, languageId: string | undefined, kind: IconKind): string | null {
  const tables = tablesFor(map, kind);
  const lower = fileName.toLowerCase();
  const byName = lookup(tables, 'fileNames', lower) ?? lookup(tables, 'fileNames', fileName);
  if (byName) return byName;
  for (const ext of extensionCandidates(lower)) {
    const byExt = lookup(tables, 'fileExtensions', ext);
    if (byExt) return byExt;
  }
  if (languageId) {
    const byLang = lookup(tables, 'languageIds', languageId);
    if (byLang) return byLang;
  }
  return fallback(tables, 'file');
}

/** The icon id for a folder: its name's own icon, else the plain (or root) folder. */
export function folderIconId(map: IconThemeMap, folderName: string, expanded: boolean, root: boolean, kind: IconKind): string | null {
  const tables = tablesFor(map, kind);
  const lower = folderName.toLowerCase();
  if (root) {
    return lookup(tables, expanded ? 'rootFolderNamesExpanded' : 'rootFolderNames', lower) ?? fallback(tables, expanded ? 'rootFolderExpanded' : 'rootFolder');
  }
  return lookup(tables, expanded ? 'folderNamesExpanded' : 'folderNames', lower) ?? fallback(tables, expanded ? 'folderExpanded' : 'folder');
}

/** The URL of an icon id's SVG, or null for an id the map has no file for. */
export function iconUrl(map: IconThemeMap, id: string | null, base = MATERIAL_ICONS_BASE): string | null {
  const file = id ? map.icons[id] : undefined;
  return file && /^[a-z0-9_.-]+\.svg$/i.test(file) ? `${base}/icons/${file}` : null;
}

let loading: Promise<IconThemeMap | null> | null = null;

/** Loads the Material map once; null (Sunday's own badges stay) if it cannot be read. */
export function loadMaterialIcons(fetchImpl: typeof fetch = fetch): Promise<IconThemeMap | null> {
  if (!loading) {
    loading = fetchImpl(`${MATERIAL_ICONS_BASE}/map.json`)
      .then((r) => (r.ok ? (r.json() as Promise<IconThemeMap>) : null))
      .then((m) => (m && typeof m === 'object' && m.icons ? m : null))
      .catch(() => null);
  }
  return loading;
}

/** For tests: forget the loaded map. */
export function resetMaterialIconsForTests(): void {
  loading = null;
}
