/**
 * useSetting — a React hook over one applied setting. Re-renders when
 * Settings are saved (applySettings dispatches SETTINGS_APPLIED_EVENT).
 */
import { useEffect, useState } from 'react';
import { SETTINGS_APPLIED_EVENT, currentSettings, type SundaySettings } from './settingsService';

export function useSetting<K extends keyof SundaySettings>(key: K): SundaySettings[K] {
  const [value, setValue] = useState<SundaySettings[K]>(() => currentSettings()[key]);
  useEffect(() => {
    const onApplied = (e: Event) => {
      const next = (e as CustomEvent<SundaySettings>).detail;
      if (next) setValue(next[key]);
    };
    window.addEventListener(SETTINGS_APPLIED_EVENT, onApplied);
    setValue(currentSettings()[key]);
    return () => window.removeEventListener(SETTINGS_APPLIED_EVENT, onApplied);
  }, [key]);
  return value;
}
