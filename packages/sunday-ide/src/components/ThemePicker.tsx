/**
 * Colour theme picker (Ctrl+K Ctrl+T, palette "Preferences: Color Theme").
 *
 * Works like VS Code's: moving through the list previews each theme on the
 * whole IDE at once (chrome, editor, terminal) without saving; Enter or a
 * click saves it; Escape or clicking outside puts the previous theme back.
 * Opens on the `sunday:show-theme-picker` window event.
 */
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { allThemes, themeById } from '../theme/themes';
import { useAllThemes } from '../theme/useThemes';
import { currentSettings, previewTheme, settingsService } from '../services/settingsService';
import './palette.css';

export const SHOW_THEME_PICKER_EVENT = 'sunday:show-theme-picker';

export function ThemePicker() {
  const themes = useAllThemes();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const originalRef = useRef<string>('');
  const listRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onShow = () => {
      const current = themeById(currentSettings().theme).id;
      originalRef.current = current;
      setIndex(Math.max(0, allThemes().findIndex((t) => t.id === current)));
      setOpen(true);
    };
    window.addEventListener(SHOW_THEME_PICKER_EVENT, onShow);
    return () => window.removeEventListener(SHOW_THEME_PICKER_EVENT, onShow);
  }, []);

  // Focus the list so arrow keys work straight away, and again a moment
  // later: a terminal or editor that was just opened may still be taking
  // focus when the picker appears.
  useEffect(() => {
    if (!open) return;
    const focus = () => {
      if (!listRef.current?.contains(document.activeElement)) listRef.current?.focus();
    };
    const timers = [0, 50, 150].map((ms) => window.setTimeout(focus, ms));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [open]);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [index, open]);

  const cancel = () => {
    previewTheme(originalRef.current);
    setOpen(false);
  };

  const choose = (i: number) => {
    const theme = themes[i];
    if (!theme) return;
    setOpen(false);
    void settingsService.set({ theme: theme.id }).catch(() => previewTheme(originalRef.current));
  };

  // Escape wins over every other handler while the picker is open.
  useEffect(() => {
    if (!open) return;
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };
    window.addEventListener('keydown', onEscape, true);
    return () => window.removeEventListener('keydown', onEscape, true);
  });

  if (!open) return null;

  const move = (i: number) => {
    const next = (i + themes.length) % themes.length;
    setIndex(next);
    previewTheme(themes[next]!.id);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(index + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(index - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(index);
    }
  };

  return (
    <div
      className="sunday-palette-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) cancel();
      }}
    >
      <div className="sunday-palette sunday-theme-picker" role="dialog" aria-modal="true" aria-label="Color theme">
        <div className="sunday-palette-input sunday-theme-picker-head">
          Select Color Theme <span className="sunday-palette-hint">↑↓ to preview · Enter to keep · Esc to cancel</span>
        </div>
        <div
          ref={listRef}
          className="sunday-palette-list"
          role="listbox"
          aria-label="Themes"
          aria-activedescendant={themes[index] ? `theme-opt-${themes[index].id}` : undefined}
          tabIndex={0}
          onKeyDown={onKeyDown}
        >
          {themes.map((t, i) => (
            <button
              key={t.id}
              id={`theme-opt-${t.id}`}
              ref={i === index ? activeRef : undefined}
              type="button"
              role="option"
              aria-selected={i === index}
              data-theme-option={t.id}
              className={`sunday-palette-item${i === index ? ' active' : ''}`}
              onMouseEnter={() => {
                if (i !== index) move(i);
              }}
              onClick={() => choose(i)}
            >
              <span
                className="sunday-theme-dot"
                aria-hidden="true"
                style={{ background: `linear-gradient(135deg, ${t.palette.bg} 50%, ${t.palette.accent} 50%)` }}
              />
              <span className="sunday-palette-title">{t.label}</span>
              <span className="sunday-palette-hint">
                {t.id === originalRef.current ? 'current · ' : ''}
                {t.source ? `${t.source} · ` : ''}
                {t.kind}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
