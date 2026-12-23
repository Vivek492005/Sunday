/**
 * REST Client: the answer to the last request sent from a .http file.
 * Status, time and size first; the body below (JSON indented); headers
 * folded away; anything Sunday did not send or show is said in words.
 */
import { cancelRequest } from '../../services/httpClientEditor';
import { formatBytes, prettyBody, useHttpExchange } from '../../services/httpResponses';

/** Characters of a body the view draws (the rest is cut, with "…"). */
const MAX_BODY_TEXT = 1_000_000;

function statusClass(status: number): string {
  if (status >= 400) return 'err';
  if (status >= 300) return 'redirect';
  return 'ok';
}

export function HttpResponseView() {
  const x = useHttpExchange();
  if (!x) {
    return <div className="sunday-http-empty">Open a .http or .rest file and press Send Request above a request.</div>;
  }
  const r = x.result;
  const contentType = r?.ok ? r.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] : undefined;
  const body = r?.ok && !r.binary ? prettyBody(r.body, contentType) : null;
  const shownText = body && body.text.length > MAX_BODY_TEXT ? `${body.text.slice(0, MAX_BODY_TEXT)}\n…` : body?.text;
  return (
    <div className="sunday-http" data-http-state={x.sending ? 'sending' : r?.ok ? 'done' : 'failed'}>
      <div className="sunday-http-head">
        <span className="sunday-http-method">{x.method}</span>
        <span className="sunday-http-url" title={x.url}>
          {x.url}
        </span>
        {x.sending && (
          <>
            <span className="sunday-http-meta">Sending…</span>
            <button type="button" className="sunday-btn ghost sunday-http-cancel" onClick={cancelRequest}>
              Cancel
            </button>
          </>
        )}
        {r?.ok && (
          <>
            <span className={`sunday-http-status ${statusClass(r.status)}`} data-http-status={r.status}>
              {r.status} {r.statusText}
            </span>
            <span className="sunday-http-meta">
              {r.timeMs} ms · {formatBytes(r.bodyBytes)}
            </span>
            {body && (
              <button type="button" className="sunday-btn ghost" onClick={() => void navigator.clipboard.writeText(body.text)}>
                Copy body
              </button>
            )}
          </>
        )}
      </div>
      {r && !r.ok && (
        <div className="sunday-http-error" role="alert">
          {r.error}
        </div>
      )}
      {r?.ok && (
        <div className="sunday-http-body">
          {r.notSent.length > 0 && <div className="sunday-http-note">Not sent: {r.notSent.join(', ')} (set by the HTTP client itself).</div>}
          {r.truncated && <div className="sunday-http-note">Showing the first {formatBytes(r.bodyBytes)} of a larger answer.</div>}
          {r.binary ? (
            <div className="sunday-http-note">
              Binary body ({contentType ?? 'no content type'}, {formatBytes(r.bodyBytes)}): not shown.
            </div>
          ) : r.bodyBytes === 0 ? (
            <div className="sunday-http-note">No body.</div>
          ) : (
            <pre className="sunday-http-pre" data-language={body?.language}>
              {shownText}
            </pre>
          )}
          <details className="sunday-http-headers">
            <summary>Headers ({r.headers.length})</summary>
            <table>
              <tbody>
                {r.headers.map(([k, v], i) => (
                  <tr key={`${k}-${i}`}>
                    <th>{k}</th>
                    <td>{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>
      )}
    </div>
  );
}
