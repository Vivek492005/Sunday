/**
 * Sunday's own icon set — hand-drawn inline SVGs.
 * Deliberately NOT VS Code's codicons.
 */
import React from 'react';

type IconProps = { size?: number; color?: string };

function base({ size = 20, color = 'currentColor' }: IconProps) {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none' as const,
    stroke: color,
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
}

export function SunLogo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-label="Sunday">
      <circle cx="12" cy="12" r="4.6" fill="#f5b942" />
      {Array.from({ length: 8 }).map((_, i) => {
        const a = (i * Math.PI) / 4;
        const x1 = 12 + Math.cos(a) * 6.6;
        const y1 = 12 + Math.sin(a) * 6.6;
        const x2 = 12 + Math.cos(a) * 9.4;
        const y2 = 12 + Math.sin(a) * 9.4;
        return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#f5b942" strokeWidth="2" strokeLinecap="round" />;
      })}
    </svg>
  );
}

export const ExplorerIcon = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h5l2 2.5h8A1.5 1.5 0 0 1 21 9v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
  </svg>
);

export const SearchIcon = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M16 16l4.5 4.5" />
  </svg>
);

export const BranchIcon = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="6.5" cy="6" r="2.5" />
    <circle cx="6.5" cy="18" r="2.5" />
    <circle cx="17.5" cy="9" r="2.5" />
    <path d="M6.5 8.5v7M17.5 11.5c0 3.5-6 2.5-9.5 4.5" />
  </svg>
);

export const AgentSunIcon = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M18.7 5.3l-1.8 1.8M7.1 16.9l-1.8 1.8" />
  </svg>
);

export const PuzzleIcon = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M9 4h6v4a2 2 0 1 0 2 2h4v6h-4a2 2 0 1 0-2 2v-2H9v2a2 2 0 1 0-2-2H3v-6h4a2 2 0 1 0 2-2z" />
  </svg>
);

export const DebugIcon = (p: IconProps) => (
  <svg {...base(p)}>
    <ellipse cx="12" cy="13" rx="6" ry="7.5" />
    <path d="M12 5.5V3M9.5 6L8 4M14.5 6L16 4M7 11H3.5M7.5 15l-3 1.5M17 11h3.5M16.5 15l3 1.5M9 13.5h6" />
    <circle cx="12" cy="11" r="0.6" fill="currentColor" />
  </svg>
);

export const OpsShieldIcon = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M12 3l7.5 3v5.5c0 4.5-3.2 7.8-7.5 9.5-4.3-1.7-7.5-5-7.5-9.5V6z" />
    <path d="M12 8v4.5M12 15.5v.5" />
    <circle cx="12" cy="10.2" r="0.7" fill="currentColor" stroke="none" />
  </svg>
);

/** Mission Control: a target — missions are goals Sunday runs down. */
export const MissionTargetIcon = (p: IconProps) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="4.5" />
    <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

// A toothed gear, so Settings cannot be mistaken for the Agent sun (rays).
export const GearIcon = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M10.03 4.66 L10.44 2.12 L13.56 2.12 L13.97 4.66 A7.6 7.6 0 0 1 15.80 5.42 L17.88 3.91 L20.09 6.12 L18.58 8.20 A7.6 7.6 0 0 1 19.34 10.03 L21.88 10.44 L21.88 13.56 L19.34 13.97 A7.6 7.6 0 0 1 18.58 15.80 L20.09 17.88 L17.88 20.09 L15.80 18.58 A7.6 7.6 0 0 1 13.97 19.34 L13.56 21.88 L10.44 21.88 L10.03 19.34 A7.6 7.6 0 0 1 8.20 18.58 L6.12 20.09 L3.91 17.88 L5.42 15.80 A7.6 7.6 0 0 1 4.66 13.97 L2.12 13.56 L2.12 10.44 L4.66 10.03 A7.6 7.6 0 0 1 5.42 8.20 L3.91 6.12 L6.12 3.91 L8.20 5.42 A7.6 7.6 0 0 1 10.03 4.66 Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

export const ChevronRight = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 14 })}>
    <path d="M9 5l7 7-7 7" />
  </svg>
);

export const ChevronDown = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 14 })}>
    <path d="M5 9l7 7 7-7" />
  </svg>
);

export const PlusIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const FolderPlusIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <path d="M3 7a1.5 1.5 0 0 1 1.5-1.5h4L10.5 8H19A1.5 1.5 0 0 1 20.5 9.5V11" />
    <path d="M12 13v6M9 16h6" />
  </svg>
);

export const RefreshIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <path d="M20 12a8 8 0 1 1-2.3-5.6M20 3v4h-4" />
  </svg>
);

/** Check for updates: two turning arrows. */
export const UpdateIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <path d="M19.5 10A7.5 7.5 0 0 0 6.2 7.2L4.5 9M4.5 4.5V9H9M4.5 14a7.5 7.5 0 0 0 13.3 2.8l1.7-1.8M19.5 19.5V15H15" />
  </svg>
);

/** Sunday Chat: a speech bubble. */
export const ChatIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8.5a1.5 1.5 0 0 1-1.5 1.5h-7.5L7 20.5V17H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5z" />
  </svg>
);

/** Testing: a lab flask. */
export const FlaskIcon = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M9.5 3.5h5M10.5 3.5v5.2L5.3 17.6A2 2 0 0 0 7 20.5h10a2 2 0 0 0 1.7-2.9L13.5 8.7V3.5" />
    <path d="M7.6 14.5h8.8" />
  </svg>
);

/** Run: a play triangle. */
export const PlayIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <path d="M8 5.5v13l10.5-6.5z" />
  </svg>
);

/** Stop: a square. */
export const StopIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <rect x="6.5" y="6.5" width="11" height="11" rx="1.5" />
  </svg>
);

export const ArrowUpIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <path d="M12 19V5M6 11l6-6 6 6" />
  </svg>
);

export const ArrowDownIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <path d="M12 5v14M6 13l6 6 6-6" />
  </svg>
);

/** Delete: a bin. */
export const TrashIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12" />
  </svg>
);

/** Go Live: a window with a play mark, for previewing a page. */
export const PreviewIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <rect x="3" y="4.5" width="18" height="15" rx="2" />
    <path d="M3 8.5h18M10.5 11.5v5l4-2.5z" />
  </svg>
);

/** Replace: a line of text swapped for another (Search > Replace). */
export const ReplaceIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <path d="M4 6h9M4 10h6" />
    <path d="M14 13l3 3-3 3" />
    <path d="M17 16H9a3 3 0 0 1-3-3" />
  </svg>
);

/** More options (three dots). */
export const MoreIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <path d="M6 12h.01M12 12h.01M18 12h.01" strokeWidth={2.6} />
  </svg>
);

export const CloseIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 14 })}>
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);

export const MinIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12">
    <path d="M2 6h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const MaxIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12">
    <rect x="2.5" y="2.5" width="7" height="7" rx="1" stroke="currentColor" strokeWidth="1.6" fill="none" />
  </svg>
);

export const RestoreIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12">
    <path d="M4 2.5h5.5v5.5M7.5 2.5v3h-3M4.5 9.5v-3h3" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" />
  </svg>
);

export const XIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12">
    <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

/** Downloads count, as in an extension listing. */
export const DownloadsIcon = (p: IconProps) => (
  <svg {...base(p)}>
    <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14" />
  </svg>
);

/** A rating star (filled). */
export const StarIcon = ({ size = 12, color = 'currentColor' }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <path fill={color} d="M12 3.2l2.6 5.5 6 .8-4.4 4.1 1.1 5.9L12 16.7l-5.3 2.8 1.1-5.9-4.4-4.1 6-.8z" />
  </svg>
);

/** A verified publisher mark. */
export const VerifiedIcon = ({ size = 12, color = 'currentColor' }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <path fill={color} d="M12 2.5l2.3 1.7 2.8-.2.9 2.7 2.4 1.5-.7 2.8 1.3 2.5-2.1 1.9-.3 2.8-2.8.5-1.7 2.3-2.6-1.1-2.6 1.1-1.7-2.3-2.8-.5-.3-2.8L2.8 13l1.3-2.5-.7-2.8 2.4-1.5.9-2.7 2.8.2z" />
    <path d="M8.2 12.3l2.5 2.4 5-5" fill="none" stroke="var(--sunday-bg, #fff)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** Show or hide a sidebar: a window with its left column marked. */
export const PanelLeftIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
    <path d="M9.5 4.5v15" />
  </svg>
);

/** Pin a chat to the top of a list. */
export const PinIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <path d="M9 4h6l-1 5 3.5 3.5v1.5h-11v-1.5L10 9z" />
    <path d="M12 14v6" />
  </svg>
);

/** Rename: a pencil. */
export const PencilIcon = (p: IconProps) => (
  <svg {...base({ ...p, size: p.size ?? 16 })}>
    <path d="M4 20h4L19 9l-4-4L4 16z" />
    <path d="M13.5 6.5l4 4" />
  </svg>
);
