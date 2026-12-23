/**
 * The icon next to a file or folder name: the Material Icon Theme's when
 * Settings > Appearance > File icons says so, else Sunday's own (a short
 * text badge for files, the folder glyph for folders). Until the Material
 * map has loaded, or if it cannot be read, Sunday's own icons show.
 * A list calls useFileIcons once and hands the result to every row.
 */
import { useEffect, useState } from 'react';
import { fileIconId, folderIconId, iconUrl, loadMaterialIcons, type IconKind, type IconThemeMap } from '../services/fileIconTheme';
import { badgeForFile, languageForFile } from '../services/languageMap';
import { useSetting } from '../services/useSetting';
import { themeById } from '../theme/themes';
import { ExplorerIcon } from './icons';

export interface FileIcons {
  /** The Material map while File icons is set to Material and it has loaded, else null. */
  map: IconThemeMap | null;
  kind: IconKind;
}

export function useFileIcons(): FileIcons {
  const choice = useSetting('fileIconTheme');
  const kind = themeById(useSetting('theme')).kind;
  const [map, setMap] = useState<IconThemeMap | null>(null);
  useEffect(() => {
    if (choice !== 'material') {
      setMap(null);
      return;
    }
    let live = true;
    void loadMaterialIcons().then((m) => {
      if (live) setMap(m);
    });
    return () => {
      live = false;
    };
  }, [choice]);
  return { map, kind };
}

function Img({ src, size }: { src: string; size: number }) {
  return <img className="sunday-file-icon" src={src} width={size} height={size} alt="" aria-hidden="true" draggable={false} data-file-icon="material" />;
}

/** A file's icon; `badge` false shows nothing at all while Sunday's own icons are chosen (editor tabs). */
export function FileIcon({ icons, name, size = 16, badge = true }: { icons: FileIcons; name: string; size?: number; badge?: boolean }) {
  const src = icons.map ? iconUrl(icons.map, fileIconId(icons.map, name, languageForFile(name), icons.kind)) : null;
  if (src) return <Img src={src} size={size} />;
  return badge ? <span className="file-badge">{badgeForFile(name)}</span> : null;
}

export function FolderIcon({ icons, name, open, root, size = 16 }: { icons: FileIcons; name: string; open: boolean; root: boolean; size?: number }) {
  const src = icons.map ? iconUrl(icons.map, folderIconId(icons.map, name, open, root, icons.kind)) : null;
  return src ? <Img src={src} size={size} /> : <ExplorerIcon size={15} color="var(--sunday-accent)" />;
}
