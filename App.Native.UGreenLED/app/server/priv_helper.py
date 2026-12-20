#!/usr/bin/env python3
"""Internal root-only hardware helper daemon for App.Native.UGreenLED.

Security boundary:
- Listens ONLY on a local Unix domain socket (AF_UNIX); never binds TCP/UDP.
- Restricts socket permissions to 0660 (root:<app_group>) and verifies the
  caller UID on every connection using Linux SO_PEERCRED.
- Accepts ONLY a closed allowlist of structured hardware/service actions with
  strictly regex-validated parameters; never accepts shell commands or paths.
- Delegates actual hardware work to bundled ugreen_leds_cli and ugreenctl via
  priv_action.sh with a sanitized environment and shell=False.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import signal
import socket
import socketserver
import stat
import struct
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

try:
    import grp
    import pwd
except ImportError:  # Windows unit-test imports only; runtime is Linux/fnOS.
    grp = None  # type: ignore[assignment]
    pwd = None  # type: ignore[assignment]

MAX_REQUEST_BYTES = 65536
MAX_OUTPUT_BYTES = 2 * 1024 * 1024
DEFAULT_TIMEOUT = 30
SO_PEERCRED = getattr(socket, "SO_PEERCRED", 17)

REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")

# Closed allowlist of privileged actions, their permitted parameter regexes,
# and execution timeouts (seconds).
ACTION_SPECS: dict[str, tuple[dict[str, re.Pattern[str]], int]] = {
    "status": ({}, 20),
    "hardware_status": ({}, 20),
    "hardware_reprobe": ({}, 30),
    "hardware_diagnostics": ({}, 90),
    "mapping": ({}, 20),
    "remap": ({}, 30),
    "mode": (
        {
            "mode": re.compile(r"^(off|on|smart)$"),
        },
        20,
    ),
    "power26_apply": (
        {
            "color": re.compile(r"^(preserve|white|orange)$"),
            "effect": re.compile(r"^(steady|fast|slow|network|off)$"),
            "threshold": re.compile(r"^[0-9]{0,7}$"),
        },
        20,
    ),
    "led_set": (
        {
            "led": re.compile(r"^(power|netdev[1-9]*|disk[1-9][0-9]*)$"),
            "r": re.compile(r"^[0-9]{1,3}$"),
            "g": re.compile(r"^[0-9]{1,3}$"),
            "b": re.compile(r"^[0-9]{1,3}$"),
            "brightness": re.compile(r"^[0-9]{0,3}$"),
        },
        20,
    ),
    "led_off": (
        {
            "led": re.compile(r"^(power|netdev[1-9]*|disk[1-9][0-9]*)$"),
        },
        20,
    ),
    "bios_status": ({}, 25),
    "bios_confirmation": (
        {
            "confirm": re.compile(r"^(|firmware-reversed|direct-superio)$"),
        },
        20,
    ),
    "bios_telemetry": (
        {
            "range": re.compile(r"^[A-Za-z0-9_-]{0,16}$"),
        },
        25,
    ),
    "bios_fan": (
        {
            "channel": re.compile(r"^[A-Za-z0-9_-]{0,16}$"),
            "pwm": re.compile(r"^[0-9]{0,4}$"),
            "confirm": re.compile(r"^(|firmware-reversed|direct-superio)$"),
        },
        25,
    ),
    "bios_fan_curve_get": ({}, 20),
    "bios_fan_curve_post": (
        {
            "action": re.compile(r"^[A-Za-z0-9_-]{0,16}$"),
            "mode": re.compile(r"^[A-Za-z0-9_-]{0,32}$"),
            "interval": re.compile(r"^[0-9]{0,5}$"),
            "downshift": re.compile(r"^[0-9]{0,5}$"),
            "minimum": re.compile(r"^[0-9]{0,4}$"),
            "cpu": re.compile(r"^[0-9,]{0,64}$"),
            "hdd": re.compile(r"^[0-9,]{0,64}$"),
            "ssd": re.compile(r"^[0-9,]{0,64}$"),
            "pwm": re.compile(r"^[0-9,]{0,64}$"),
            "require_storage": re.compile(r"^(|true|false)$"),
            "confirm": re.compile(r"^(|firmware-reversed|direct-superio)$"),
        },
        30,
    ),
    "bios_fan_mode": (
        {
            "channel": re.compile(r"^[A-Za-z0-9_-]{0,16}$"),
            "mode": re.compile(r"^[A-Za-z0-9_-]{0,16}$"),
            "confirm": re.compile(r"^(|firmware-reversed|direct-superio)$"),
        },
        25,
    ),
    "bios_startup": (
        {
            "policy": re.compile(r"^[A-Za-z0-9_-]{0,16}$"),
            "confirm": re.compile(r"^(|firmware-reversed|direct-superio)$"),
        },
        25,
    ),
    "bios_wol": (
        {
            "policy": re.compile(r"^[A-Za-z0-9_-]{0,16}$"),
            "interface": re.compile(r"^[A-Za-z0-9_.:-]{0,32}$"),
            "confirm": re.compile(r"^(|firmware-reversed|direct-superio)$"),
        },
        25,
    ),
    "bios_power_schedule": (
        {
            "enabled": re.compile(r"^(|true|false)$"),
            "days": re.compile(r"^[0-9,]{0,20}$"),
            "wake_time": re.compile(r"^[0-9:]{0,8}$"),
            "shutdown_time": re.compile(r"^[0-9:]{0,8}$"),
            "confirm": re.compile(r"^(|firmware-reversed|direct-superio)$"),
        },
        25,
    ),
    "daemon_reload": ({}, 15),
    "daemon_signal": (
        {
            "signal": re.compile(r"^(HUP|USR1)$"),
        },
        15,
    ),
    "daemon_start": ({}, 30),
    "daemon_stop": ({}, 30),
}

# Environment variables forwarded to priv_action.sh from the helper's own
# trusted startup environment (never accepted from socket clients).
SAFE_INHERITED_ENV_KEYS = (
    "APP_NAME",
    "APP_ROOT",
    "TRIM_APPDEST",
    "VAR_DIR",
    "TRIM_PKGVAR",
    "RUNTIME_DIR",
    "UGREEN_RUNTIME_DIR",
    "SERVER_DIR",
    "LOG_DIR",
    "UGREEN_APP_USER",
    "UGREEN_APP_GROUP",
    "UGREEN_CLI",
    "UGREEN_CLI_OVERRIDE",
    "BIOS_UGREENCTL",
    "BIOS_UGREENCTL_PLUGIN_DIR",
    "BIOS_UGREENCTL_FAND",
    "BIOS_SCHEDULE_CRON_FILE",
    "BIOS_TEST_IT87_MODULE_PATH",
    "UGREEN_PRODUCT_NAME",
    "UGREEN_DIAG_I2C_PROBE",
    "UGREEN_DIAG_UGREENCTL",
    "UGREENCTL_FAN_CURVE_LOCK",
    "UGREEN_PRIV_TEST_MODE",
)


def resolve_user_ids(app_user: str, app_group: str) -> tuple[int | None, int | None]:
    if pwd is None or grp is None:
        return None, None
    uid: int | None = None
    gid: int | None = None
    try:
        pw = pwd.getpwnam(app_user)
        uid = pw.pw_uid
        gid = pw.pw_gid
    except KeyError:
        uid = None
    try:
        gid = grp.getgrnam(app_group).gr_gid
    except KeyError:
        pass
    return uid, gid


def read_peer_uid(conn: socket.socket) -> int | None:
    if not sys.platform.startswith("linux"):
        return os.geteuid()
    creds = conn.getsockopt(socket.SOL_SOCKET, SO_PEERCRED, struct.calcsize("3i"))
    _pid, uid, _gid = struct.unpack("3i", creds)
    return uid


def validate_request(payload: Any) -> tuple[str, dict[str, str], str]:
    if not isinstance(payload, dict):
        raise ValueError("request must be a JSON object")

    action = payload.get("action")
    if not isinstance(action, str) or action not in ACTION_SPECS:
        raise ValueError("action is not allowlisted")

    request_id = payload.get("request_id", "")
    if request_id is None:
        request_id = ""
    if not isinstance(request_id, str) or (request_id and not REQUEST_ID_RE.fullmatch(request_id)):
        raise ValueError("invalid request_id")

    raw_params = payload.get("params", {})
    if raw_params is None:
        raw_params = {}
    if not isinstance(raw_params, dict):
        raise ValueError("params must be an object")

    param_schema, _timeout = ACTION_SPECS[action]
    validated: dict[str, str] = {}
    for key, value in raw_params.items():
        if not isinstance(key, str) or key not in param_schema:
            raise ValueError(f"parameter not allowlisted: {key}")
        if value is None:
            value = ""
        if not isinstance(value, str):
            raise ValueError(f"parameter must be a string: {key}")
        if not param_schema[key].fullmatch(value):
            raise ValueError(f"parameter failed validation: {key}")
        validated[key] = value

    return action, validated, request_id


_UnixServerBase: Any = getattr(socketserver, "ThreadingUnixStreamServer", object)


class PrivilegedHelperServer(_UnixServerBase):
    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 32

    def __init__(
        self,
        socket_path: Path,
        action_script: Path,
        allowed_uids: set[int],
        base_env: dict[str, str],
    ) -> None:
        self.socket_path = socket_path
        self.action_script = action_script
        self.allowed_uids = allowed_uids
        self.base_env = base_env
        super().__init__(str(socket_path), PrivilegedRequestHandler)


class PrivilegedRequestHandler(socketserver.StreamRequestHandler):
    def handle(self) -> None:
        self.request.settimeout(15.0)
        server: PrivilegedHelperServer = self.server  # type: ignore[assignment]

        try:
            peer_uid = read_peer_uid(self.request)
        except OSError:
            self._send_error("unable to verify peer credentials")
            return

        if peer_uid is None or peer_uid not in server.allowed_uids:
            self._send_error("unauthorized peer")
            return

        try:
            raw_line = self.rfile.readline(MAX_REQUEST_BYTES + 1)
        except OSError:
            return
        if not raw_line or len(raw_line) > MAX_REQUEST_BYTES:
            self._send_error("invalid request size")
            return

        try:
            payload = json.loads(raw_line.decode("utf-8"))
            action, params, request_id = validate_request(payload)
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
            self._send_error(str(exc), handler_rc=0)
            return

        _schema, timeout_seconds = ACTION_SPECS[action]
        env = dict(server.base_env)
        env["UGREEN_PRIV_HELPER_EXEC"] = "1"
        env["UGREEN_PRIV_ACTION"] = action
        if request_id:
            env["UGREEN_REQUEST_ID"] = request_id
        for key, value in params.items():
            env[f"UGREEN_PARAM_{key.upper()}"] = value

        try:
            completed = subprocess.run(
                ["/bin/bash", str(server.action_script), action],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=env,
                timeout=timeout_seconds,
                check=False,
                shell=False,
            )
        except subprocess.TimeoutExpired:
            self._send_json(
                {
                    "ok": False,
                    "handler_rc": 124,
                    "response": '{"ok":false,"error":"privileged hardware operation timed out"}',
                }
            )
            return
        except OSError as exc:
            self._send_json(
                {
                    "ok": False,
                    "handler_rc": 70,
                    "response": json.dumps(
                        {"ok": False, "error": f"privileged action launch failed: {exc}"},
                        ensure_ascii=False,
                    ),
                }
            )
            return

        stdout_bytes = completed.stdout[:MAX_OUTPUT_BYTES]
        response_text = stdout_bytes.decode("utf-8", errors="replace").strip()
        if not response_text:
            response_text = '{"ok":false,"error":"empty privileged action response"}'
        self._send_json(
            {
                "ok": completed.returncode == 0,
                "handler_rc": completed.returncode,
                "response": response_text,
            }
        )

    def _send_error(self, message: str, *, handler_rc: int = 403) -> None:
        self._send_json(
            {
                "ok": False,
                "handler_rc": handler_rc,
                "response": json.dumps({"ok": False, "error": message}, ensure_ascii=False),
            }
        )

    def _send_json(self, data: dict[str, Any]) -> None:
        encoded = (json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        try:
            self.wfile.write(encoded)
            self.wfile.flush()
        except OSError:
            pass


def build_base_env(server_dir: Path) -> dict[str, str]:
    env: dict[str, str] = {}
    if os.environ.get("UGREEN_PRIV_TEST_MODE") == "1" and os.geteuid() != 0:
        env["PATH"] = os.environ.get(
            "PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
        )
    else:
        env["PATH"] = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
    env["LC_ALL"] = "C.UTF-8"
    env["SERVER_DIR"] = str(server_dir)
    for key in SAFE_INHERITED_ENV_KEYS:
        value = os.environ.get(key)
        if value is not None:
            env[key] = value
    return env


def prepare_socket_path(socket_path: Path) -> None:
    socket_path.parent.mkdir(parents=True, exist_ok=True)
    if socket_path.is_symlink():
        raise RuntimeError(f"refusing to use symlink socket path: {socket_path}")
    if socket_path.exists():
        st = socket_path.lstat()
        if not stat.S_ISSOCK(st.st_mode):
            raise RuntimeError(f"refusing to overwrite non-socket path: {socket_path}")
        socket_path.unlink()


def main() -> int:
    parser = argparse.ArgumentParser(description="UGreenLED internal root hardware helper")
    parser.add_argument("--socket", required=True, type=Path, help="AF_UNIX socket path")
    parser.add_argument("--action-script", type=Path, help="Path to priv_action.sh")
    parser.add_argument("--pid-file", type=Path, help="Optional PID file path")
    parser.add_argument(
        "--app-user",
        default=os.environ.get("UGREEN_APP_USER", "App.Native.UGreenLED"),
        help="Authorized non-root application user",
    )
    parser.add_argument(
        "--app-group",
        default=os.environ.get("UGREEN_APP_GROUP", os.environ.get("UGREEN_APP_USER", "App.Native.UGreenLED")),
        help="Authorized non-root application group",
    )
    args = parser.parse_args()

    # Keep newly created shared runtime/log/config files group-rw, world-denied.
    os.umask(0o007)

    server_dir = Path(__file__).resolve().parent
    action_script = (args.action_script or (server_dir / "priv_action.sh")).resolve()
    if not action_script.is_file() or action_script.is_symlink():
        print(f"ERROR: invalid action script: {action_script}", file=sys.stderr)
        return 1

    euid = os.geteuid()
    app_uid, app_gid = resolve_user_ids(args.app_user, args.app_group)
    allowed_uids: set[int] = {euid}
    if euid == 0 and app_uid is not None:
        allowed_uids.add(app_uid)

    socket_path = args.socket
    prepare_socket_path(socket_path)

    base_env = build_base_env(server_dir)
    server = PrivilegedHelperServer(socket_path, action_script, allowed_uids, base_env)

    try:
        if euid == 0 and app_gid is not None:
            os.chown(socket_path, 0, app_gid)
        os.chmod(socket_path, 0o660)
    except OSError as exc:
        print(f"WARN: failed to set socket ownership/mode on {socket_path}: {exc}", file=sys.stderr)

    if args.pid_file:
        args.pid_file.parent.mkdir(parents=True, exist_ok=True)
        args.pid_file.write_text(f"{os.getpid()}\n", encoding="ascii")

    stop_event = threading.Event()

    def handle_signal(_signum: int, _frame: Any) -> None:
        if not stop_event.is_set():
            stop_event.set()
            threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    try:
        server.serve_forever(poll_interval=0.25)
    finally:
        server.server_close()
        try:
            if socket_path.exists() and stat.S_ISSOCK(socket_path.lstat().st_mode):
                socket_path.unlink()
        except OSError:
            pass
        if args.pid_file:
            try:
                if args.pid_file.is_file() and args.pid_file.read_text(encoding="ascii").strip() == str(os.getpid()):
                    args.pid_file.unlink()
            except OSError:
                pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
