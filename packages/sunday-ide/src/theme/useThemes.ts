/** Sunday's themes followed by those of enabled extensions, kept current. */
import { useEffect, useState } from 'react';
import { allThemes, onThemesChanged, type ThemeDef } from './themes';

export function useAllThemes(): readonly ThemeDef[] {
  const [themes, setThemes] = useState<readonly ThemeDef[]>(allThemes);
  useEffect(() => onThemesChanged(() => setThemes(allThemes())), []);
  return themes;
}
