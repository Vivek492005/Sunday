/**
 * The Python program behind Sunday's notebooks: run by electron/notebookKernel.ts
 * with `python -u -c`, one per open notebook. Standard library only, so any
 * Python 3.8+ on PATH works without installing Jupyter.
 */
export const KERNEL_SOURCE = String.raw`"""Sunday's notebook kernel: runs Python cells for Sunday's notebook editor.

One process per open notebook. Requests arrive on stdin, one JSON object per
line: {"id": 1, "code": "..."}. Replies go to stdout as lines that start
with MARK; any other line on stdout (a child process writing to the console,
say) is shown as the cell's output. Every name a cell defines stays for the
next cell, as in Jupyter. Only the standard library is used.
"""
import ast
import base64
import builtins
import json
import sys
import traceback

MARK = "\x1eSUNDAY-KERNEL "
_proto = sys.stdout
_namespace = {"__name__": "__main__", "__builtins__": builtins}
_count = 0


def _send(msg):
    _proto.write(MARK + json.dumps(msg) + "\n")
    _proto.flush()


class _Stream:
    """sys.stdout / sys.stderr while a cell runs: each write is sent at once."""

    def __init__(self, req_id, name):
        self.req_id = req_id
        self.name = name

    def write(self, text):
        if text:
            _send({"id": self.req_id, "type": "stream", "name": self.name, "text": text})
        return len(text)

    def flush(self):
        pass

    def isatty(self):
        return False


def _mime_bundle(value):
    """What Jupyter would show for a value: text, and HTML, PNG, SVG or
    Markdown when the object offers them (pandas, matplotlib and others do)."""
    data = {"text/plain": repr(value)}
    for method, mime in (("_repr_html_", "text/html"), ("_repr_svg_", "image/svg+xml"), ("_repr_markdown_", "text/markdown"), ("_repr_png_", "image/png")):
        fn = getattr(value, method, None)
        if not callable(fn):
            continue
        try:
            out = fn()
        except Exception:  # noqa: BLE001 - a broken repr falls back to text
            continue
        if out is None:
            continue
        if isinstance(out, tuple):  # (data, metadata)
            out = out[0]
        if mime == "image/png":
            if isinstance(out, (bytes, bytearray)):
                out = base64.b64encode(out).decode("ascii")
            elif not isinstance(out, str):
                continue
        elif not isinstance(out, str):
            continue
        data[mime] = out
    return data


_current = {"id": None}


def display(*objs):
    """Show values under the cell, as Jupyter's display() does."""
    for obj in objs:
        _send({"id": _current["id"], "type": "display_data", "data": _mime_bundle(obj)})


def _no_input(prompt=""):
    raise RuntimeError("input() is not available in notebook cells; set the value in the cell instead")


def _run(req_id, code):
    global _count
    _count += 1
    _current["id"] = req_id
    name = "<cell %d>" % _count
    out, err = sys.stdout, sys.stderr
    sys.stdout, sys.stderr = _Stream(req_id, "stdout"), _Stream(req_id, "stderr")
    status = "ok"
    try:
        tree = ast.parse(code, name, "exec")
        last = None
        if tree.body and isinstance(tree.body[-1], ast.Expr):
            last = ast.Expression(tree.body.pop().value)
        exec(compile(tree, name, "exec"), _namespace)
        if last is not None:
            value = eval(compile(last, name, "eval"), _namespace)
            if value is not None:
                _namespace["_"] = value
                _send({"id": req_id, "type": "execute_result", "execution_count": _count, "data": _mime_bundle(value)})
    except BaseException as e:  # noqa: BLE001 - a cell's SystemExit or KeyboardInterrupt is its own error
        status = "error"
        tb = traceback.extract_tb(e.__traceback__)
        # Only the cell's own frames, not the kernel's.
        tb = [f for f in tb if f.filename.startswith("<cell ")]
        lines = ["Traceback (most recent call last):\n"] + traceback.format_list(tb) if tb else []
        lines += traceback.format_exception_only(type(e), e)
        _send({"id": req_id, "type": "error", "ename": type(e).__name__, "evalue": str(e), "traceback": "".join(lines).rstrip("\n").split("\n")})
    finally:
        sys.stdout, sys.stderr = out, err
    _show_figures(req_id)
    _send({"id": req_id, "type": "done", "status": status, "execution_count": _count})


def _show_figures(req_id):
    """matplotlib figures a cell drew, shown under it and closed, as Jupyter's
    inline backend does (Sunday starts the kernel with MPLBACKEND=Agg)."""
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return
    try:
        import io

        for num in plt.get_fignums():
            buf = io.BytesIO()
            plt.figure(num).savefig(buf, format="png", bbox_inches="tight")
            png = base64.b64encode(buf.getvalue()).decode("ascii")
            _send({"id": req_id, "type": "display_data", "data": {"image/png": png, "text/plain": "<Figure>"}})
        plt.close("all")
    except Exception as e:  # noqa: BLE001 - a figure that cannot be drawn is reported, not fatal
        _send({"id": req_id, "type": "stream", "name": "stderr", "text": "Could not show the figure: %s\n" % e})


def main():
    # Sunday writes UTF-8; Windows would otherwise read the pipe in its
    # own code page.
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    _proto.reconfigure(encoding="utf-8", errors="replace")
    builtins.input = _no_input
    _namespace["display"] = display
    _send({"type": "ready", "python": sys.version.split()[0], "executable": sys.executable})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            continue
        _run(req.get("id"), req.get("code", ""))


if __name__ == "__main__":
    main()
`;
