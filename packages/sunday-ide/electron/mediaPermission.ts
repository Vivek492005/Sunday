/**
 * Who may use the microphone. With no handler, Electron grants every
 * permission request; Sunday now answers media requests itself: audio only,
 * and only for its own pages in its own windows (the IDE window and Sunday
 * Chat, for voice input). Video of any kind (the camera, or the screen asked
 * for as media), and the microphone for any other page (the Design view's
 * browser, a page a link opened), are refused, so no web page hears the
 * microphone through Sunday. Every other
 * permission keeps Electron's behaviour, unchanged. The handler is set on the
 * default session only: Sunday Preview runs in its own session
 * ('sunday-preview'), which keeps Electron's defaults as before.
 */

export interface PermissionAsk {
  permission: string;
  /** For "media": what the page asked for ("audio", "video"). */
  mediaTypes?: readonly string[];
  requestingUrl: string;
  /** The ask comes from the IDE window or the Sunday Chat window itself (not a webview inside it). */
  fromSundayWindow: boolean;
}

export type PermissionAnswer = 'allow' | 'deny' | 'unchanged';

export function mediaPermission(ask: PermissionAsk, isSundayPage: (url: string) => boolean): PermissionAnswer {
  if (ask.permission !== 'media') return 'unchanged';
  const types = ask.mediaTypes ?? [];
  if (types.length === 0 || types.some((t) => t !== 'audio')) return 'deny';
  if (!ask.fromSundayWindow || !isSundayPage(ask.requestingUrl)) return 'deny';
  return 'allow';
}
