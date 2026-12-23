import { describe, expect, it } from 'vitest';
import { mediaPermission, type PermissionAsk } from './mediaPermission.js';

const sunday = (url: string) => url.startsWith('http://localhost:5173/') || url.startsWith('file:///app/dist/');
const ask = (over: Partial<PermissionAsk>): PermissionAsk => ({
  permission: 'media',
  mediaTypes: ['audio'],
  requestingUrl: 'http://localhost:5173/',
  fromSundayWindow: true,
  ...over,
});

describe('mediaPermission', () => {
  it('lets Sunday\'s own pages in its own windows use the microphone', () => {
    expect(mediaPermission(ask({}), sunday)).toBe('allow');
    expect(mediaPermission(ask({ requestingUrl: 'file:///app/dist/chat.html' }), sunday)).toBe('allow');
  });

  it('refuses the camera and screen capture, even with audio, even for Sunday', () => {
    expect(mediaPermission(ask({ mediaTypes: ['video'] }), sunday)).toBe('deny');
    expect(mediaPermission(ask({ mediaTypes: ['audio', 'video'] }), sunday)).toBe('deny');
    expect(mediaPermission(ask({ mediaTypes: [] }), sunday)).toBe('deny');
    expect(mediaPermission(ask({ mediaTypes: undefined }), sunday)).toBe('deny');
  });

  it('refuses the microphone to web pages and to anything inside Sunday\'s windows that is not Sunday', () => {
    expect(mediaPermission(ask({ requestingUrl: 'https://example.com/' }), sunday)).toBe('deny');
    expect(mediaPermission(ask({ requestingUrl: 'http://localhost:3000/' }), sunday)).toBe('deny');
    // A webview in the IDE window showing Sunday's own address is still not the window itself.
    expect(mediaPermission(ask({ fromSundayWindow: false }), sunday)).toBe('deny');
  });

  it('leaves every other permission as Electron answers it', () => {
    for (const permission of ['clipboard-sanitized-write', 'notifications', 'fullscreen', 'openExternal']) {
      expect(mediaPermission(ask({ permission, fromSundayWindow: false, requestingUrl: 'https://example.com/' }), sunday)).toBe('unchanged');
    }
  });
});
