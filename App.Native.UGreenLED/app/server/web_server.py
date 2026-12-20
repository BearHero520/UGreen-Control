#!/usr/bin/env python3
"""Non-root HTTP page & API listener for App.Native.UGreenLED.

Security properties:
- Drops privileges immediately to the dedicated non-root application user
  (App.Native.UGreenLED) before binding any listening socket, and refuses to
  serve as root when the application user exists.
- Binds loopback (127.0.0.1) only by default; never exposes an unauthenticated
  LAN management surface.
- Serves static SPA assets from WWW_DIR with strict path-containment checks
  and delegates API calls to api.cgi running as the same non-root user (which
  uses priv_helper.sock for allowlisted hardware operations).
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import signal
import subprocess
import sys
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

try:
    import grp
    import pwd
except ImportError:  # Windows unit-test imports only; runtime is Linux/fnOS.
    grp = None  # type: ignore[assignment]
    pwd = None  # type: ignore[assignment]

MAX_BODY_BYTES = 65536
STATIC_PREFIX = "/cgi/ThirdParty/App.Native.UGreenLED/index.cgi"
API_PREFIX = "/cgi/ThirdParty/App.Native.UGreenLED/api.cgi"


def drop_privileges_if_root(app_user: str, app_group: str, var_dir: Path) -> None:
    if pwd is None or grp is None or not hasattr(os, "geteuid"):
        return
    if os.geteuid() != 0:
        return
    try:
        pw = pwd.getpwnam(app_user)
    except KeyError:
        if os.environ.get("UGREEN_REQUIRE_APP_USER") == "1":
            raise SystemExit(f"ERROR: required non-root user {app_user} does not exist")
        return

    gid = pw.pw_gid
    try:
        gid = grp.getgrnam(app_group).gr_gid
    except KeyError:
        pass

    os.initgroups(app_user, gid)
    os.setgid(gid)
    os.setuid(pw.pw_uid)
    os.environ["HOME"] = str(var_dir)
    os.environ["USER"] = app_user
    os.environ["LOGNAME"] = app_user
    os.environ["UGREEN_PRIV_DROPPED"] = "1"
    if os.geteuid() == 0 or os.getuid() == 0:
        raise SystemExit("ERROR: web_server refused to continue as root")


class UGreenWebServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        server_address: tuple[str, int],
        www_dir: Path,
        api_cgi: Path,
        cgi_env: dict[str, str],
    ) -> None:
        self.www_dir = www_dir.resolve()
        self.api_cgi = api_cgi.resolve()
        self.cgi_env = cgi_env
        super().__init__(server_address, UGreenWebHandler)


class UGreenWebHandler(BaseHTTPRequestHandler):
    server_version = "UGreenToolboxWeb/1.0"

    def log_message(self, _fmt: str, *_args: Any) -> None:
        return

    def do_GET(self) -> None:  # noqa: N802
        self._dispatch("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch("POST")

    def do_HEAD(self) -> None:  # noqa: N802
        self._dispatch("HEAD")

    def _dispatch(self, method: str) -> None:
        parsed = urlparse(self.path)
        req_path = parsed.path or "/"

        if req_path == "/healthz":
            payload = json.dumps(
                {
                    "ok": True,
                    "uid": getattr(os, "geteuid", lambda: -1)(),
                    "gid": getattr(os, "getegid", lambda: -1)(),
                },
                separators=(",", ":"),
            ).encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if method != "HEAD":
                self.wfile.write(payload)
            return

        api_subpath = self._extract_api_path(req_path)
        if api_subpath is not None:
            self._serve_api(method, api_subpath, parsed.query)
            return

        if method not in ("GET", "HEAD"):
            self._send_json(HTTPStatus.METHOD_NOT_ALLOWED, {"ok": False, "error": "method not allowed"})
            return

        self._serve_static(req_path, head_only=(method == "HEAD"))

    @staticmethod
    def _extract_api_path(req_path: str) -> str | None:
        if req_path == API_PREFIX or req_path.startswith(API_PREFIX + "/"):
            rest = req_path[len(API_PREFIX) :]
            return rest if rest else "/"
        if req_path == "/api" or req_path.startswith("/api/"):
            rest = req_path[4:]
            return rest if rest else "/"
        return None

    def _serve_static(self, req_path: str, *, head_only: bool) -> None:
        server: UGreenWebServer = self.server  # type: ignore[assignment]
        rel = req_path
        if rel == STATIC_PREFIX or rel.startswith(STATIC_PREFIX + "/"):
            rel = rel[len(STATIC_PREFIX) :]
        rel = unquote(rel).lstrip("/")
        if not rel:
            rel = "index.html"
        if ".." in rel.split("/") or "\x00" in rel:
            self._send_text(HTTPStatus.BAD_REQUEST, "Bad Request")
            return

        candidate = (server.www_dir / rel).resolve()
        try:
            candidate.relative_to(server.www_dir)
        except ValueError:
            self._send_text(HTTPStatus.BAD_REQUEST, "Bad Request")
            return

        if candidate.is_dir():
            candidate = (candidate / "index.html").resolve()
        if not candidate.is_file() or candidate.is_symlink():
            self._send_text(HTTPStatus.NOT_FOUND, f"404 Not Found: /{rel}")
            return

        try:
            data = candidate.read_bytes()
        except OSError:
            self._send_text(HTTPStatus.INTERNAL_SERVER_ERROR, "Resource is not readable")
            return

        suffix = candidate.suffix.lower()
        if suffix == ".woff2":
            mime = "font/woff2"
        elif suffix == ".woff":
            mime = "font/woff"
        elif suffix == ".js":
            mime = "application/javascript; charset=utf-8"
        elif suffix == ".css":
            mime = "text/css; charset=utf-8"
        elif suffix in (".html", ".htm"):
            mime = "text/html; charset=utf-8"
        elif suffix == ".json":
            mime = "application/json; charset=utf-8"
        else:
            mime = mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"

        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if not head_only:
            self.wfile.write(data)

    def _serve_api(self, method: str, api_path: str, query: str) -> None:
        server: UGreenWebServer = self.server  # type: ignore[assignment]
        body = b""
        if method == "POST":
            raw_len = self.headers.get("Content-Length", "0") or "0"
            try:
                content_length = int(raw_len)
            except ValueError:
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "invalid content length"})
                return
            if content_length < 0 or content_length > MAX_BODY_BYTES:
                self._send_json(
                    HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                    {"ok": False, "error": "request body too large"},
                )
                return
            if content_length > 0:
                body = self.rfile.read(content_length)

        env = dict(server.cgi_env)
        env["GATEWAY_INTERFACE"] = "CGI/1.1"
        env["REQUEST_METHOD"] = method
        env["PATH_INFO"] = api_path
        env["QUERY_STRING"] = query
        env["REQUEST_URI"] = f"{API_PREFIX}{api_path}" + (f"?{query}" if query else "")
        env["CONTENT_LENGTH"] = str(len(body))
        env["CONTENT_TYPE"] = self.headers.get("Content-Type", "")
        env["REMOTE_ADDR"] = self.client_address[0] if self.client_address else "127.0.0.1"
        env["HTTP_USER_AGENT"] = self.headers.get("User-Agent", "")
        req_id = self.headers.get("X-Request-ID", "")
        if req_id:
            env["HTTP_X_REQUEST_ID"] = req_id

        try:
            completed = subprocess.run(
                ["/bin/bash", str(server.api_cgi)],
                input=body,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                env=env,
                timeout=100,
                check=False,
                shell=False,
            )
        except subprocess.TimeoutExpired:
            self._send_json(HTTPStatus.GATEWAY_TIMEOUT, {"ok": False, "error": "API request timed out"})
            return
        except OSError:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": "API execution failed"})
            return

        raw_out = completed.stdout
        sep = b"\r\n\r\n" if b"\r\n\r\n" in raw_out else b"\n\n"
        if sep in raw_out:
            head_raw, payload = raw_out.split(sep, 1)
        else:
            head_raw, payload = b"", raw_out

        status_code = 200
        headers: list[tuple[str, str]] = []
        for line in head_raw.decode("utf-8", errors="replace").splitlines():
            if ":" not in line:
                continue
            name, value = line.split(":", 1)
            name = name.strip()
            value = value.strip()
            if name.lower() == "status":
                try:
                    status_code = int(value.split(None, 1)[0])
                except ValueError:
                    status_code = 500
            else:
                headers.append((name, value))

        self.send_response(status_code)
        has_ct = any(k.lower() == "content-type" for k, _ in headers)
        for key, value in headers:
            if key.lower() != "content-length":
                self.send_header(key, value)
        if not has_ct:
            self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if method != "HEAD":
            self.wfile.write(payload)

    def _send_text(self, status: HTTPStatus, message: str) -> None:
        data = message.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _send_json(self, status: HTTPStatus, payload: dict[str, Any]) -> None:
        data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)


def main() -> int:
    parser = argparse.ArgumentParser(description="UGreenLED non-root web server")
    parser.add_argument("--host", default=os.environ.get("UGREEN_WEB_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("UGREEN_WEB_PORT", "5088")))
    parser.add_argument("--www-dir", required=True, type=Path)
    parser.add_argument("--api-cgi", required=True, type=Path)
    parser.add_argument("--var-dir", required=True, type=Path)
    parser.add_argument("--runtime-dir", required=True, type=Path)
    parser.add_argument("--pid-file", type=Path)
    parser.add_argument("--app-user", default=os.environ.get("UGREEN_APP_USER", "App.Native.UGreenLED"))
    parser.add_argument(
        "--app-group",
        default=os.environ.get("UGREEN_APP_GROUP", os.environ.get("UGREEN_APP_USER", "App.Native.UGreenLED")),
    )
    args = parser.parse_args()

    os.umask(0o007)
    drop_privileges_if_root(args.app_user, args.app_group, args.var_dir)

    cgi_env = {
        "PATH": os.environ.get("PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"),
        "LC_ALL": "C.UTF-8",
        "HOME": str(args.var_dir),
        "APP_NAME": os.environ.get("APP_NAME", "App.Native.UGreenLED"),
        "APP_ROOT": os.environ.get("APP_ROOT", str(args.www_dir.parent)),
        "TRIM_APPDEST": os.environ.get("TRIM_APPDEST", str(args.www_dir.parent)),
        "VAR_DIR": str(args.var_dir),
        "TRIM_PKGVAR": str(args.var_dir),
        "RUNTIME_DIR": str(args.runtime_dir),
        "UGREEN_RUNTIME_DIR": str(args.runtime_dir),
        "UGREEN_APP_USER": args.app_user,
        "UGREEN_APP_GROUP": args.app_group,
        "UGREEN_PRIV_HELPER_SOCK": os.environ.get(
            "UGREEN_PRIV_HELPER_SOCK", str(args.runtime_dir / "priv-helper.sock")
        ),
        "UGREEN_PRIV_HELPER_REQUIRED": os.environ.get("UGREEN_PRIV_HELPER_REQUIRED", "1"),
    }

    server = UGreenWebServer((args.host, args.port), args.www_dir, args.api_cgi, cgi_env)
    pid_written = False
    try:
        if args.pid_file:
            try:
                args.pid_file.parent.mkdir(parents=True, exist_ok=True)
                args.pid_file.write_text(f"{os.getpid()}\n", encoding="ascii")
                pid_written = True
            except OSError as exc:
                euid = getattr(os, "geteuid", lambda: -1)()
                egid = getattr(os, "getegid", lambda: -1)()
                print(
                    f"ERROR: failed to write pid file {args.pid_file} (euid={euid}, egid={egid}): {exc}",
                    file=sys.stderr,
                )
                return 1

        stop_event = threading.Event()

        def handle_signal(_signum: int, _frame: Any) -> None:
            if not stop_event.is_set():
                stop_event.set()
                threading.Thread(target=server.shutdown, daemon=True).start()

        signal.signal(signal.SIGTERM, handle_signal)
        signal.signal(signal.SIGINT, handle_signal)

        server.serve_forever(poll_interval=0.25)
    finally:
        server.server_close()
        if pid_written and args.pid_file:
            try:
                if args.pid_file.is_file() and args.pid_file.read_text(encoding="ascii").strip() == str(os.getpid()):
                    args.pid_file.unlink()
            except OSError:
                pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
