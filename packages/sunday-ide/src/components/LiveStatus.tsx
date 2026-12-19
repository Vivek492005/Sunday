/**
 * One status-bar item for web previews. While Go Live runs it shows the port
 * and a click stops it. Otherwise, when a terminal has printed a local dev
 * server address (npm run dev, vite, next…), it offers to preview that page
 * in Sunday. Nothing is shown when neither applies.
 */
import { useEffect, useState } from 'react';
import { DEV_SERVER_EVENT, LIVE_CHANGED_EVENT, forgetDevServerUrl, lastDevServerUrl } from '../services/liveService';
import { runAction } from '../services/workbench';

interface LiveInfo {
  running: boolean;
  url?: string;
  root?: string;
}

/** "http://127.0.0.1:5500/" → "5500"; a URL without a port gives "". */
export function portOf(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).port;
  } catch {
    return '';
  }
}

/** How often the offered dev server is checked, and how many failed checks in a row mean it stopped. */
export const DEV_SERVER_CHECK_MS = 3000;
export const DEV_SERVER_MISSES = 2;

/** Failed checks in a row after one more check; at DEV_SERVER_MISSES the offer goes. */
export function nextMisses(misses: number, up: boolean): number {
  return up ? 0 : misses + 1;
}

/** "http://localhost:5173/" → "localhost:5173". */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function LiveStatus() {
  const [live, setLive] = useState<LiveInfo>({ running: false });
  const [devUrl, setDevUrl] = useState<string | null>(lastDevServerUrl());

  useEffect(() => {
    void window.sunday?.live
      ?.status()
      .then((s) => s && setLive(s))
      .catch(() => undefined);
    const onLive = (e: Event) => setLive((e as CustomEvent<LiveInfo>).detail ?? { running: false });
    // liveService's own listener runs first (registered at import), so the list is already current.
    const onDev = () => setDevUrl(lastDevServerUrl());
    window.addEventListener(LIVE_CHANGED_EVENT, onLive);
    window.addEventListener(DEV_SERVER_EVENT, onDev);
    return () => {
      window.removeEventListener(LIVE_CHANGED_EVENT, onLive);
      window.removeEventListener(DEV_SERVER_EVENT, onDev);
    };
  }, []);

  // The server behind the offer can stop without its terminal closing (Ctrl+C):
  // check it now and then, and drop the offer once it no longer answers.
  useEffect(() => {
    if (!devUrl || live.running) return;
    let misses = 0;
    let stopped = false;
    const timer = window.setInterval(() => {
      void (window.sunday?.live.devServerUp?.(devUrl) ?? Promise.resolve(true))
        .catch(() => true)
        .then((up) => {
          if (stopped) return;
          misses = nextMisses(misses, up);
          if (misses >= DEV_SERVER_MISSES) forgetDevServerUrl(devUrl);
        });
    }, DEV_SERVER_CHECK_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [devUrl, live.running]);

  if (live.running) {
    const port = portOf(live.url);
    return (
      <button
        className="sb-item sb-btn sb-live"
        data-live="running"
        title={`Go Live is serving ${live.root ?? 'this folder'} at ${live.url ?? ''}. Click to stop.`}
        onClick={() => runAction('live.stop')}
      >
        <span className="sb-live-dot" aria-hidden="true" />
        Live{port ? ` :${port}` : ''}
      </button>
    );
  }

  if (devUrl) {
    return (
      <button
        className="sb-item sb-btn sb-live"
        data-live="dev-server"
        title={`Preview ${devUrl} in Sunday`}
        onClick={() => void window.sunday?.live.openPreview(devUrl)}
      >
        Preview {hostOf(devUrl)}
      </button>
    );
  }

  return null;
}
