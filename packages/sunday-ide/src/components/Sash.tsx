/**
 * VS Code's sash: a thin handle on the edge of the sidebar or the bottom
 * panel. Drag it to resize; double-click puts the default size back.
 */
import type { PointerEvent as ReactPointerEvent } from 'react';
import { clampSize, dragSize } from '../services/layoutSizes';

export function Sash({
  orientation,
  size,
  min,
  max,
  reset,
  onSize,
  label,
}: {
  /** 'vertical': a left/right edge (sidebar); 'horizontal': a top edge (panel). */
  orientation: 'vertical' | 'horizontal';
  size: number;
  min: number;
  /** Largest size for the current window. */
  max: () => number;
  reset: number;
  onSize: (n: number) => void;
  label: string;
}) {
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const vertical = orientation === 'vertical';
    const from = vertical ? e.clientX : e.clientY;
    const start = size;
    el.setPointerCapture?.(e.pointerId);
    document.body.classList.add(vertical ? 'sunday-resizing-x' : 'sunday-resizing-y');
    const move = (ev: PointerEvent) => {
      const to = vertical ? ev.clientX : ev.clientY;
      onSize(clampSize(dragSize(start, from, to, vertical ? 'forward' : 'backward'), min, max()));
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      document.body.classList.remove('sunday-resizing-x', 'sunday-resizing-y');
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  return (
    <div
      className={`sunday-sash ${orientation}`}
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={size}
      onPointerDown={onPointerDown}
      onDoubleClick={() => onSize(reset)}
    />
  );
}
