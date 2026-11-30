#!/usr/bin/env python3
"""本地预览 fnOS Web UI，并提供不会操作硬件的模拟 CGI API。"""

from __future__ import annotations

import argparse
import json
import math
import mimetypes
import re
import threading
import time
import webbrowser
from collections import OrderedDict
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse


ROOT = Path(__file__).resolve().parent.parent
APP_ROOT = ROOT / "App.Native.UGreenLED" / "app"
WWW_ROOT = APP_ROOT / "www"
DEFAULT_SETTINGS = APP_ROOT / "server" / "default_settings.conf"
MANIFEST = ROOT / "App.Native.UGreenLED" / "manifest"
README = ROOT / "README.md"
APP_BASE = "/cgi/ThirdParty/App.Native.UGreenLED"
STATIC_BASE = f"{APP_BASE}/index.cgi/"
API_BASE = f"{APP_BASE}/api.cgi"


def manifest_version() -> str:
    for line in MANIFEST.read_text(encoding="utf-8").splitlines():
        if line.startswith("version") and "=" in line:
            return line.split("=", 1)[1].strip()
    return "unknown"


CURRENT_VERSION = manifest_version()

PROFILE_META = {
    "dh2600": ("UGREEN DH2600", "experimental", 2, 0, False),
    "dh2300": ("UGREEN DH2300", "experimental", 2, 1, False),
    "dh4300_plus": ("UGREEN DH4300 Plus", "experimental", 4, 1, False),
    "dx4600": ("UGREEN DX4600 Pro", "stable", 4, 1, True),
    "dx4700": ("UGREEN DX4700+", "stable", 4, 1, True),
    "dxp2800": ("UGREEN DXP2800", "stable", 2, 1, True),
    "dxp2800s": ("UGREEN DXP2800S", "experimental", 2, 1, True),
    "dxp2800_gt": ("UGREEN DXP2800 GT", "unverified", 2, 1, True),
    "dxp4800": ("UGREEN DXP4800", "stable", 4, 1, True),
    "dxp4800_plus": ("UGREEN DXP4800 Plus", "stable", 4, 1, True),
    "dxp4800_pro": ("UGREEN DXP4800 Pro", "unverified", 4, 1, True),
    "dxp4800s": ("UGREEN DXP4800S", "experimental", 4, 1, True),
    "dxp4800_gt": ("UGREEN DXP4800 GT", "experimental", 4, 1, True),
    "dxp4900": ("UGREEN DXP4900", "experimental", 4, 1, True),
    "dxp6800": ("UGREEN DXP6800 Pro", "stable", 6, 1, True),
    "dxp8800": ("UGREEN DXP8800 Plus", "stable", 8, 1, True),
    "dxp480t_plus": ("UGREEN DXP480T / DXP480T Plus", "limited", 0, 0, False),
    "idx6011": ("UGREEN iDX6011", "experimental", 6, 1, True),
    "idx6011_pro": ("UGREEN iDX6011 Pro", "experimental", 6, 2, True),
    "idx6012": ("UGREEN iDX6012", "experimental", 6, 1, True),
    "idx6021": ("UGREEN iDX6021", "experimental", 6, 2, True),
}

# Preview-only fixture mirroring the records shipped with UGREEN-NAS-Hardware.
PREVIEW_STOCK_CURVES = {
    "dx4600": {"profile": "stock-4600", "cpu": "40,45,70,80,90", "hdd": "30,35,50,55,70", "ssd": "35,40,55,65,70", "system_pwm": "64,152,228,255", "cpu_pwm": "64,152,228,255"},
    "dxp4800": {"profile": "stock-4800", "cpu": "45,50,70,75,85", "hdd": "35,40,45,50,65", "ssd": "40,45,55,60,65", "system_pwm": "64,128,204,255", "cpu_pwm": "64,128,204,255"},
    "dxp4800s": {"profile": "stock-4800s", "cpu": "50,55,75,80,90", "hdd": "40,45,50,55,70", "ssd": "45,50,60,65,70", "system_pwm": "64,128,204,255", "cpu_pwm": "64,128,204,255"},
    "dxp4800_plus": {"profile": "stock-4800plus", "cpu": "42,50,70,78,90", "hdd": "30,40,46,52,55", "ssd": "50,55,60,65,70", "system_pwm": "65,125,200,235", "cpu_pwm": "60,125,205,230"},
    "dxp4800_pro": {"profile": "stock-4800plus", "cpu": "42,50,70,78,90", "hdd": "30,40,46,52,55", "ssd": "50,55,60,65,70", "system_pwm": "65,125,200,235", "cpu_pwm": "60,125,205,230"},
    "dxp480t_plus": {"profile": "stock-480tplus", "cpu": "25,55,75,85,95", "hdd": "0,0,0,0,0", "ssd": "40,50,60,70,80", "system_pwm": "55,90,110,128", "cpu_pwm": "70,130,150,200"},
    "dxp6800": {"profile": "stock-6800pro", "cpu": "25,38,55,75,90", "hdd": "30,35,43,48,55", "ssd": "45,50,60,65,70", "system_pwm": "64,130,210,230", "cpu_pwm": "80,130,210,230"},
}
BIOS_PREVIEW_PROFILES = frozenset({"dxp2800", "dx4600", "dxp4800", "dxp4800_plus", "dxp4800_pro", "dxp4800s", "dxp480t_plus", "dxp6800"})
BIOS_SINGLE_FAN_PROFILES = frozenset({"dxp2800", "dx4600", "dxp4800", "dxp4800s"})


def parse_ini(raw: str) -> OrderedDict[str, OrderedDict[str, str]]:
    data: OrderedDict[str, OrderedDict[str, str]] = OrderedDict()
    section = ""
    for source_line in raw.splitlines():
        line = source_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1]
            data.setdefault(section, OrderedDict())
        elif section and "=" in line:
            key, value = line.split("=", 1)
            data[section][key.strip()] = value.strip()
    return data


def dump_ini(data: OrderedDict[str, OrderedDict[str, str]]) -> str:
    lines: list[str] = []
    for section, values in data.items():
        if lines:
            lines.append("")
        lines.append(f"[{section}]")
        lines.extend(f"{key}={value}" for key, value in values.items())
    return "\n".join(lines) + "\n"


class PreviewState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.settings = parse_ini(DEFAULT_SETTINGS.read_text(encoding="utf-8"))
        self.daemon = "running"
        self.remap_count = 0
        self.driver_loaded = False
        self.bios_cpu_pwm = 118
        self.bios_sys_pwm = 96
        self.bios_sys2_pwm = 96
        self.bios_cpu_manual = False
        self.bios_sys_manual = False
        self.bios_sys2_manual = False
        self.bios_startup = "last"
        self.bios_wol = "on"
        self.bios_wol_interface = ""
        self.bios_power_schedule_enabled = False
        self.bios_power_schedule_days = ""
        self.bios_power_schedule_wake_time = ""
        self.bios_power_schedule_shutdown_time = ""
        self.bios_rtc_wake_epoch = 0
        self.bios_write_risk_acknowledgements: set[tuple[str, str]] = set()
        self.fan_curve_running = False
        self.fan_curve_profile = "custom"
        self.fan_curve_interval = 10
        self.fan_curve_downshift = 60
        self.fan_curve_minimum = 64
        self.fan_curve_require_storage = False
        self.fan_curve_cpu = "50,55,75,80,90"
        self.fan_curve_hdd = "40,45,50,55,70"
        self.fan_curve_ssd = "45,50,60,65,70"
        self.fan_curve_pwm = "64,128,204,255"
        self.log_level = "info"
        self.logs = [
            "[2026-07-16T22:40:01+0800] [INFO] [service] [pid=2401] [event=service.start_requested] [source=main:main:51] msg=\"收到应用启动请求\" | kernel=\"6.12.0-preview\" cli=\"server/bin/ugreen_leds_cli\"",
            "[2026-07-16T22:40:02+0800] [INFO] [daemon] [pid=2417] [event=daemon.started] [source=led_daemon.sh:daemon_loop:281] msg=\"LED 守护循环已启动\" | mode=\"smart\" backend=\"cli\"",
            "[2026-07-16T22:40:03+0800] [INFO] [daemon] [pid=2417] [event=mapping.ready] [source=led_daemon.sh:ensure_mapping:119] msg=\"硬盘灯映射已生成\" | count=\"6\" profile=\"dxp6800\"",
            "[2026-07-16T22:41:10+0800] [WARN] [api] [pid=2538] [request=req-preview-warning] [event=request.rejected] [source=api.cgi:main:848] msg=\"API 请求未成功\" | method=\"POST\" path=\"/led/set\" error=\"示例：LED CLI 命令超时\"",
        ]
        self.lab_slots = [f"disk{index}" for index in range(1, 7)]
        self.lab_disks = [
            {"device": "/dev/sda", "hctl": "0:0:0:0", "serial": "ZHZ4A001", "model": "ST8000VN004", "size": "7.3T", "transport": "sata", "supported": True},
            {"device": "/dev/sdb", "hctl": "1:0:0:0", "serial": "ZHZ4A002", "model": "ST8000VN004", "size": "7.3T", "transport": "sata", "supported": True},
            {"device": "/dev/sdc", "hctl": "2:0:0:0", "serial": "WX42D003", "model": "WDC WD120EFBX", "size": "10.9T", "transport": "sata", "supported": True},
            {"device": "/dev/sdd", "hctl": "3:0:0:0", "serial": "WX42D004", "model": "WDC WD120EFBX", "size": "10.9T", "transport": "sata", "supported": True},
            {"device": "/dev/sde", "hctl": "4:0:0:0", "serial": "ZA20E005", "model": "TOSHIBA MG08ACA16TE", "size": "14.6T", "transport": "sata", "supported": True},
            {"device": "/dev/sdf", "hctl": "5:0:0:0", "serial": "ZA20E006", "model": "TOSHIBA MG08ACA16TE", "size": "14.6T", "transport": "sata", "supported": True},
        ]
        self.auto_led_map = {disk["device"]: self.lab_slots[index] for index, disk in enumerate(self.lab_disks)}
        self.position_led_map = dict(self.auto_led_map)
        self.identity_led_map = dict(self.auto_led_map)

    def add_log(self, level: str, event: str, message: str, **context: object) -> None:
        timestamp = time.strftime("%Y-%m-%dT%H:%M:%S%z")
        fields = " ".join(f'{key}="{str(value).replace(chr(10), " ")[:240]}"' for key, value in context.items())
        line = f'[{timestamp}] [{level.upper()}] [preview] [pid=1] [event={event}] [source=preview_web.py:handle_api:0] msg="{message}"'
        if fields:
            line += f" | {fields}"
        with self.lock:
            self.logs.append(line)
            del self.logs[:-2000]

    def configure_profile(self, profile: str) -> None:
        if profile not in PROFILE_META:
            raise ValueError(f"未知预览机型：{profile}")
        with self.lock:
            self.settings.setdefault("hardware", OrderedDict())["profile"] = profile

    def selected_profile(self) -> str:
        profile = self.settings.setdefault("hardware", OrderedDict()).get("profile", "auto")
        return "dxp6800" if profile == "auto" else profile

    def profile_meta(self) -> tuple[str, str, int, int, bool]:
        return PROFILE_META.get(self.selected_profile(), ("未知机型", "unknown", 0, 1, True))

    def bios_payload(self, message: str = "") -> dict[str, object]:
        profile = self.selected_profile()
        supported = profile in BIOS_PREVIEW_PROFILES
        is_single_fan = profile in BIOS_SINGLE_FAN_PROFILES
        is_480t = profile == "dxp480t_plus"
        is_6800 = profile == "dxp6800"
        model = "dxp6800pro" if is_6800 else profile if supported else "unknown"
        payload: dict[str, object] = {
            "ok": True,
            "supported": supported,
            "available": supported,
            "model": model,
            "experimental": is_single_fan or is_6800,
            "min_pwm": 40,
            "fan_write_target": "all" if is_480t else "sys",
            "cpu_fan_present": not is_single_fan,
            "fan_mode_writable": False,
            "pwm_readable": True,
            "write_confirmation_required": supported,
            "write_confirmation_acknowledged": (model, "firmware-reversed") in self.bios_write_risk_acknowledgements,
            "product_name": f"{self.profile_meta()[0]}（预览）",
            "backend": "ugreenctl" if supported else "unavailable",
            "chip_id": "0x8613" if supported else "",
            "revision": 2 if supported else 0,
            "cpu_pwm": self.bios_cpu_pwm if supported and not is_single_fan else -1,
            "sys_pwm": self.bios_sys_pwm if supported else -1,
            "sys2_pwm": self.bios_sys2_pwm if is_480t or is_6800 else -1,
            "cpu_rpm": 1120 if is_480t else 1280 if supported and not is_single_fan else 0,
            "sys_rpm": 860 if is_480t else 920 if is_single_fan else 940 if supported else 0,
            "sys2_rpm": 790 if is_480t else 820 if is_6800 else 0,
            "cpu_manual": self.bios_cpu_manual if supported else False,
            "sys_manual": self.bios_sys_manual if supported else False,
            "sys2_manual": self.bios_sys2_manual if is_480t or is_6800 else False,
            "startup": self.bios_startup if supported else "unknown",
            "startup_available": supported,
            "wol_available": supported and (profile != "dxp2800" or bool(self.bios_wol_interface)),
            "wol_interface_required": profile == "dxp2800",
            "wol_interface": self.bios_wol_interface if profile == "dxp2800" else "",
            "wol_interfaces": ["enp2s0", "enp3s0"] if profile == "dxp2800" else [],
            "wol": self.bios_wol if supported else "unknown",
            "wol_error": "" if supported else "此机型没有固件证明的网络唤醒映射",
            "power_schedule": {
                "available": supported,
                "enabled": self.bios_power_schedule_enabled if supported else False,
                "days": self.bios_power_schedule_days if supported else "",
                "wake_time": self.bios_power_schedule_wake_time if supported else "",
                "shutdown_time": self.bios_power_schedule_shutdown_time if supported else "",
                "rtc_epoch": self.bios_rtc_wake_epoch if supported else 0,
                "error": "" if supported else "RTC 定时开机仅适用于有官方固件映射的机型",
            },
            "error": "" if supported else "BIOS 控制仅支持 DX4600 系列、DXP4800、DXP4800 Plus / Pro、DXP4800S、DXP480T Plus 与 DXP6800 Pro",
        }
        if message:
            payload["message"] = message
        payload["telemetry"] = self.bios_telemetry_sample(int(time.time()))
        stock_curve = PREVIEW_STOCK_CURVES.get(profile)
        payload["fan_curve"] = self.fan_curve_payload()
        if stock_curve:
            payload["fan_curve"]["stock_curve"] = {"available": True, **stock_curve}
        return payload

    def bios_telemetry_sample(self, at: int) -> dict[str, int]:
        """Return a deterministic-looking read-only telemetry sample for local UI preview."""
        profile = self.selected_profile()
        supported = profile in BIOS_PREVIEW_PROFILES
        is_480t = profile == "dxp480t_plus"
        is_single_fan = profile in BIOS_SINGLE_FAN_PROFILES
        is_6800 = profile == "dxp6800"
        if not supported:
            return {"at": at, "cpu": -1, "hdd": -1, "ssd": -1, "cpuRpm": -1, "sysRpm": -1, "sys2Rpm": -1}

        phase = at / 300
        cpu = 47 + round(math.sin(phase) * 3)
        hdd = 39 + round(math.sin(phase / 1.7 + 0.8) * 2)
        ssd = 43 + round(math.sin(phase / 1.25 + 1.4) * 2)
        sys_rpm = 860 + round(math.sin(phase / 1.15 + 0.4) * 65)
        return {
            "at": at,
            "cpu": cpu,
            "hdd": hdd,
            "ssd": ssd,
            "cpuRpm": -1 if is_single_fan else (1120 if is_480t else 1280) + round(math.sin(phase / 1.1) * 80),
            "sysRpm": sys_rpm,
            "sys2Rpm": (790 + round(math.sin(phase / 1.2 + 0.2) * 50)) if is_480t else (820 + round(math.sin(phase / 1.2 + 0.2) * 50)) if is_6800 else -1,
        }

    def bios_telemetry_payload(self, range_name: str) -> dict[str, object]:
        ranges = {"1m": (60, 10), "1h": (3600, 60), "24h": (86400, 1800)}
        if range_name not in ranges:
            return {"ok": False, "error": "invalid telemetry range"}
        now = int(time.time())
        seconds, interval = ranges[range_name]
        start = now - seconds
        history = [self.bios_telemetry_sample(at) for at in range(start, now + 1, interval)]
        return {
            "ok": True,
            "range": range_name,
            "sample_interval_seconds": interval,
            "history": history,
            "current": self.bios_telemetry_sample(now),
        }

    def fan_curve_payload(self, message: str = "") -> dict[str, object]:
        sample = self.bios_telemetry_sample(int(time.time()))
        stock_curve = PREVIEW_STOCK_CURVES.get(self.selected_profile())
        payload: dict[str, object] = {
            "ok": True,
            "enabled": self.fan_curve_running,
            "running": self.fan_curve_running,
            "profile": self.fan_curve_profile,
            "interval_seconds": self.fan_curve_interval,
            "downshift_delay_seconds": self.fan_curve_downshift,
            "minimum_pwm": self.fan_curve_minimum,
            "require_storage_sensor": self.fan_curve_require_storage,
            "cpu_curve": self.fan_curve_cpu,
            "hdd_curve": self.fan_curve_hdd,
            "ssd_curve": self.fan_curve_ssd,
            "pwm_curve": self.fan_curve_pwm,
            "timestamp": sample["at"],
            "model": "dxp6800pro" if self.selected_profile() == "dxp6800" else self.selected_profile(),
            "status": "running" if self.fan_curve_running else "stopped",
            "cpu_celsius": sample["cpu"],
            "cpu_peak_celsius": sample["cpu"],
            "hdd_celsius": sample["hdd"],
            "ssd_celsius": sample["ssd"],
            "desired_pwm": self.fan_curve_minimum if self.fan_curve_running else -1,
            "applied_pwm": self.fan_curve_minimum if self.fan_curve_running else -1,
            "desired_cpu_pwm": self.fan_curve_minimum if self.fan_curve_running else -1,
            "desired_system_pwm": self.fan_curve_minimum if self.fan_curve_running else -1,
            "applied_cpu_pwm": self.fan_curve_minimum if self.fan_curve_running else -1,
            "applied_system_pwm": self.fan_curve_minimum if self.fan_curve_running else -1,
            "detail": "preview fan curve active" if self.fan_curve_running else "preview fan curve stopped",
        }
        if stock_curve:
            payload["stock_curve"] = {"available": True, **stock_curve}
        if message:
            payload["message"] = message
        return payload

    @property
    def mode(self) -> str:
        return self.settings.setdefault("mode", OrderedDict()).get("global", "smart")

    def update_settings(self, body: str) -> None:
        updates: list[tuple[str, str, str]] = []
        identifier = re.compile(r"^[A-Za-z0-9_-]+$")
        for source_line in body.splitlines():
            line = source_line.strip()
            if not line or line.startswith("#"):
                continue
            if "=" not in line:
                raise ValueError("invalid settings payload")
            compound, value = line.split("=", 1)
            if "." not in compound:
                raise ValueError("invalid settings payload")
            section, key = compound.split(".", 1)
            if not identifier.fullmatch(section) or not identifier.fullmatch(key):
                raise ValueError("invalid settings payload")
            updates.append((section, key, value))

        with self.lock:
            for section, key, value in updates:
                self.settings.setdefault(section, OrderedDict())[key] = value

    def set_mode(self, mode: str) -> None:
        if mode in {"off", "on", "smart"}:
            with self.lock:
                self.settings.setdefault("mode", OrderedDict())["global"] = mode

    def active_led_map(self) -> dict[str, str]:
        mode = self.settings.setdefault("behavior", OrderedDict()).get("disk_map_mode", "auto")
        if mode == "position":
            return self.position_led_map
        if mode == "disk":
            return self.identity_led_map
        return self.auto_led_map

    def reset_mapping(self) -> None:
        with self.lock:
            self.settings.setdefault("behavior", OrderedDict())["disk_map_mode"] = "auto"


STATE = PreviewState()


class PreviewHandler(BaseHTTPRequestHandler):
    server_version = "UGreenLEDPreview/1.8.7"

    def log_message(self, fmt: str, *args: object) -> None:
        print(f"[{self.log_date_time_string()}] {fmt % args}")

    def send_json(self, payload: dict, status: HTTPStatus = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        request_id = self.headers.get("X-Request-ID", "")
        if not 8 <= len(request_id) <= 64 or not all(
            character.isascii() and (character.isalnum() or character in "._:-") for character in request_id
        ):
            request_id = f"preview-{int(time.time() * 1000)}-{threading.get_ident()}"
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Request-ID", request_id)
        self.end_headers()
        self.wfile.write(body)

    def require_post(self, method: str) -> bool:
        if method == "POST":
            return True
        self.send_json({"ok": False, "error": "method not allowed"}, HTTPStatus.METHOD_NOT_ALLOWED)
        return False

    def dispatch_api(self, method: str, path: str, query: dict[str, list[str]], body: str) -> None:
        try:
            self.handle_api(method, path, query, body)
        except (BrokenPipeError, ConnectionResetError):
            raise
        except Exception as error:  # Preview must return JSON even when a mock handler has a bug.
            STATE.add_log(
                "ERROR",
                "request.failed",
                "预览 API 请求异常退出",
                method=method,
                path=path,
                error_type=type(error).__name__,
                error=str(error),
            )
            self.send_json(
                {
                    "ok": False,
                    "error": "preview API request failed",
                    "detail": f"{type(error).__name__}: {error}",
                },
                HTTPStatus.INTERNAL_SERVER_ERROR,
            )

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/":
            self.send_response(HTTPStatus.FOUND)
            self.send_header("Location", STATIC_BASE)
            self.end_headers()
            return
        if parsed.path.startswith(API_BASE):
            self.dispatch_api("GET", parsed.path[len(API_BASE) :] or "/", parse_qs(parsed.query), "")
            return
        if parsed.path.startswith(STATIC_BASE):
            relative = unquote(parsed.path[len(STATIC_BASE) :]) or "index.html"
            self.serve_static(relative)
            return
        self.send_error(HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if not parsed.path.startswith(API_BASE):
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        try:
            requested_length = int(self.headers.get("Content-Length", "0") or 0)
        except ValueError:
            self.send_json({"ok": False, "error": "invalid content length"}, HTTPStatus.BAD_REQUEST)
            return
        if requested_length < 0 or requested_length > 65536:
            self.send_json({"ok": False, "error": "request body too large"}, HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
            return
        length = requested_length
        body = self.rfile.read(length).decode("utf-8", errors="replace")
        self.dispatch_api("POST", parsed.path[len(API_BASE) :] or "/", parse_qs(parsed.query), body)

    def serve_static(self, relative: str) -> None:
        target = (WWW_ROOT / relative).resolve()
        try:
            target.relative_to(WWW_ROOT.resolve())
        except ValueError:
            self.send_error(HTTPStatus.BAD_REQUEST)
            return
        if not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        body = target.read_bytes()
        if target.suffix == ".woff2":
            mime = "font/woff2"
        elif target.suffix == ".woff":
            mime = "font/woff"
        else:
            mime = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", f"{mime}; charset=utf-8" if mime.startswith("text/") else mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def handle_api(self, method: str, path: str, query: dict[str, list[str]], body: str) -> None:
        now = time.time()
        if method != "GET" or STATE.log_level == "debug":
            STATE.add_log("INFO" if method != "GET" else "DEBUG", "request.start", "收到预览 API 请求", method=method, path=path)
        if path == "/hardware/diagnostics":
            if method != "GET":
                self.send_json({"ok": False, "error": "method not allowed"}, HTTPStatus.METHOD_NOT_ALLOWED)
                return
            stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime(now))
            content = "\n".join([
                "UGREEN LED diagnostic bundle",
                "bundle_version=2",
                "collector_exit_code=0",
                "",
                "===== hardware-diagnostics =====",
                "collector_version=2",
                "read_only=true",
                "product_name=DXP480T Plus",
                "it87_loaded=true",
                "it87_bound=true",
                "",
                "===== application-error-summary =====",
                "scope=current-and-rotated-logs",
                "change_status_failures=0",
                "structured_cli_command_failures=0",
                "i2c_device_open_failures=0",
                "i2c_write_ioctl_failures=0",
                "mcu_ack_read_failures=0",
                "mcu_ack_mismatches=0",
                "status_read_failures=0",
                "status_length_mismatches=0",
                "status_checksum_mismatches=0",
                "",
                "===== application-log-history =====",
                *list(STATE.logs)[-20:],
            ])
            self.send_json({
                "ok": True,
                "filename": f"ugreen-led-diagnostics-{stamp}.txt",
                "size_bytes": len(content.encode("utf-8")),
                "collector_exit_code": 0,
                "clipped": False,
                "content": content,
            })
            return
        if path == "/logs":
            if method != "GET":
                self.send_json({"ok": False, "error": "method not allowed"}, HTTPStatus.METHOD_NOT_ALLOWED)
                return
            source = (query.get("source") or ["application"])[0]
            level = (query.get("level") or ["all"])[0].lower()
            try:
                line_limit = max(20, min(1000, int((query.get("lines") or ["300"])[0])))
            except ValueError:
                line_limit = 300
            if source != "application":
                self.send_json({"ok": False, "error": "unknown log source"})
                return
            with STATE.lock:
                entries = list(STATE.logs)
                write_level = STATE.log_level
            if level in {"debug", "info", "warn", "error"}:
                marker = f"[{level.upper()}]"
                entries = [entry for entry in entries if marker in entry]
            else:
                level = "all"
            content = "\n".join(entries[-line_limit:])
            self.send_json({
                "ok": True,
                "source": "application",
                "level": level,
                "requested_lines": line_limit,
                "size_bytes": len("\n".join(entries).encode("utf-8")),
                "updated_at": int(now),
                "clipped": False,
                "write_level": write_level,
                "content": content,
            })
            return
        if path == "/logs/config":
            level = (query.get("level") or [""])[0].lower()
            if method != "POST":
                self.send_json({"ok": False, "error": "method not allowed"}, HTTPStatus.METHOD_NOT_ALLOWED)
                return
            if level not in {"debug", "info", "warn", "error"}:
                self.send_json({"ok": False, "error": "invalid log level"})
                return
            with STATE.lock:
                STATE.log_level = level
            STATE.add_log("INFO", "logging.level_changed", "日志记录级别已更新", write_level=level)
            self.send_json({"ok": True, "level": level, "message": f"日志记录级别已切换为 {level.upper()}"})
            return
        if path == "/logs/clear":
            if not self.require_post(method):
                return
            if (query.get("confirm") or [""])[0] != "clear-logs":
                self.send_json({"ok": False, "error": "log clear confirmation required"})
                return
            with STATE.lock:
                STATE.logs.clear()
            STATE.add_log("INFO", "logging.cleared", "应用诊断日志已清空")
            self.send_json({"ok": True, "message": "应用诊断日志已清空"})
            return
        if path == "/logs/client":
            if method != "POST":
                self.send_json({"ok": False, "error": "method not allowed"}, HTTPStatus.METHOD_NOT_ALLOWED)
                return
            if len(body.encode("utf-8")) > 8192:
                self.send_json({"ok": False, "error": "client log payload too large"}, HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
                return
            try:
                client_error = json.loads(body or "{}")
            except json.JSONDecodeError:
                client_error = {"message": "invalid client error payload"}
            if not isinstance(client_error, dict):
                client_error = {"message": "invalid client error payload"}
            STATE.add_log(
                "WARN",
                "client.error",
                str(client_error.get("message") or "Web 前端运行时错误")[:600],
                kind=str(client_error.get("kind") or "runtime")[:40],
                route=str(client_error.get("route") or "unknown")[:80],
                related_request_id=str(client_error.get("related_request_id") or "")[:64],
            )
            self.send_json({"ok": True})
            return
        if path == "/status":
            rx = int(1150 + abs(math.sin(now / 4.2)) * 9800)
            tx = int(380 + abs(math.cos(now / 5.1)) * 2400)
            power_only = STATE.selected_profile() == "dxp480t_plus"
            power26 = STATE.settings.setdefault("power26", OrderedDict())
            power26_color = power26.get("color", "white").upper()
            power26_effect = power26.get("effect", "steady")
            power26_status = "power: off" if STATE.mode == "off" else f"power: on  {power26_color}  mode={power26_effect}"
            self.send_json({
                "ok": True,
                "daemon": STATE.daemon,
                "mode": STATE.mode,
                "network": "vpn",
                "network_label": "外网",
                "net_domestic": 1,
                "net_overseas": 1,
                "net_rx_kbps": rx,
                "net_tx_kbps": tx,
                "net_total_kbps": rx + tx,
                "updated_at": int(now),
                "lab_mapping_active": False,
                "led_status": power26_status if power_only else "power: on  RGB(100,100,100)  brightness=40\nnetdev: blink  RGB(160,0,255)  brightness=64\ndisk1: on  RGB(0,255,0)  brightness=128\ndisk2: on  RGB(255,255,0)  brightness=64\ndisk3: standby  RGB(0,100,255)  brightness=40",
            })
            return
        if path == "/mapping":
            disk_count = STATE.profile_meta()[2]
            map_mode = STATE.settings.setdefault("behavior", OrderedDict()).get("disk_map_mode", "auto")
            source = "manual-position" if map_mode == "position" else "manual-disk" if map_mode == "disk" else "verified-topology"
            states = ["active", "idle", "standby", "idle", "deep_sleep", "active"]
            speeds = [
                (disk["device"], STATE.active_led_map().get(disk["device"], ""), states[index],
                 int(abs(math.sin(now / (2.5 + index))) * (3500 if index in {0, 5} else 80)),
                 int(abs(math.cos(now / (3.2 + index))) * (880 if index in {0, 5} else 35)))
                for index, disk in enumerate(STATE.lab_disks[:disk_count])
                if disk["device"] in STATE.active_led_map()
            ]
            self.send_json({"ok": True, "mapping": [
                {"device": dev, "led": led, "state": state, "read_kbps": read, "write_kbps": write, "total_kbps": read + write, "updated_at": int(now), "mapping_source": source}
                for dev, led, state, read, write in speeds
            ]})
            return
        if path == "/hardware/reprobe":
            if not self.require_post(method):
                return
            with STATE.lock:
                hardware = STATE.settings.setdefault("hardware", OrderedDict())
                configured = hardware.get("backend", "auto")
                selected_profile = STATE.selected_profile()
                disk_count = PROFILE_META.get(selected_profile, ("未知机型", "unknown", 0, 1, True))[2]
                active = "power-0x26" if selected_profile == "dxp480t_plus" and configured != "sysfs" else ("sysfs" if STATE.driver_loaded and configured != "cli" else "cli")
            STATE.add_log("INFO", "hardware.reprobed", "已重新探测硬件控制后端与盘位映射", backend=active, disk_count=disk_count)
            self.send_json({
                "ok": True,
                "backend_active": active,
                "disk_count": disk_count,
                "message": f"硬件重探测完成（后端：{active}，已映射 {disk_count} 块硬盘）",
            })
            return
        if path == "/settings":
            if method == "POST":
                try:
                    STATE.update_settings(body)
                except ValueError as error:
                    self.send_json({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)
                    return
                self.send_json({"ok": True})
            else:
                with STATE.lock:
                    raw = dump_ini(STATE.settings)
                self.send_json({"ok": True, "raw": raw})
            return
        if path == "/hardware/status":
            with STATE.lock:
                hardware = STATE.settings.setdefault("hardware", OrderedDict())
                configured = hardware.get("backend", "auto")
                profile = hardware.get("profile", "auto")
                protocol = hardware.get("write_protocol", "auto")
                selected_profile = "dxp6800" if profile == "auto" else profile
                profile_name, support, disk_count, netdev_count, driver_supported = PROFILE_META.get(
                    selected_profile, ("未知机型", "unknown", 0, 1, True)
                )
                effective_protocol = (
                    "smbus-block"
                    if protocol == "auto" and selected_profile in {"dxp4800_gt", "idx6011", "idx6011_pro"}
                    else "legacy" if protocol == "auto" else protocol
                )
                if selected_profile == "dxp480t_plus" and configured != "sysfs":
                    active = "power-0x26"
                else:
                    active = "sysfs" if STATE.driver_loaded and configured != "cli" else "cli"
            self.send_json({
                "ok": True,
                "product_name": f"{profile_name}（预览）",
                "profile": selected_profile,
                "profile_name": profile_name,
                "support": support,
                "cli_version": "v0.4-beta",
                "write_protocol": effective_protocol,
                "write_protocol_configured": protocol,
                "disk_count": disk_count,
                "netdev_count": netdev_count,
                "backend_configured": configured,
                "backend_active": active,
                "cli_ready": True,
                "driver_loaded": STATE.driver_loaded,
                "sysfs_ready": STATE.driver_loaded,
                "dkms_ready": True,
                "headers_ready": True,
                "driver_conflict": False,
                "it87_loaded": False,
                "led_plugin_conflict": False,
                "led_plugin_modules": "",
                "dkms_installed": STATE.driver_loaded,
                "dkms_registered": STATE.driver_loaded,
                "driver_managed": STATE.driver_loaded,
                "driver_supported": driver_supported,
                "kernel": "6.12.0-preview",
                "system_hostname": "dxp480tplus-preview" if selected_profile == "dxp480t_plus" else "dxp4800s-preview" if selected_profile == "dxp4800s" else "dxp4800plus-preview",
                "system_os": "fnOS 1.1（预览）",
                "system_uptime_seconds": 345678,
                "system_cpu_model": "Intel(R) Pentium(R) Gold 8505",
                "system_cpu_threads": 6,
                "system_load_1": 0.18,
                "system_load_5": 0.24,
                "system_load_15": 0.21,
                "system_memory_total_mb": 8192,
                "system_memory_used_mb": 3379,
                "system_memory_percent": 41,
                "system_cpu_temp_c": 47.2,
            })
            return
        if path == "/bios/status":
            self.send_json(STATE.bios_payload())
            return
        if path == "/bios/confirmation":
            profile = STATE.selected_profile()
            supported = profile in BIOS_PREVIEW_PROFILES
            model = "dxp6800pro" if profile == "dxp6800" else profile if supported else "unknown"
            if method != "POST":
                self.send_json({"ok": False, "error": "method not allowed"}, HTTPStatus.METHOD_NOT_ALLOWED)
                return
            if not supported:
                self.send_json({"ok": False, "error": "this model has no protected BIOS write confirmation"})
                return
            if (query.get("confirm") or [""])[0] != "firmware-reversed":
                self.send_json({"ok": False, "error": "invalid BIOS write confirmation"})
                return
            with STATE.lock:
                STATE.bios_write_risk_acknowledgements.add((model, "firmware-reversed"))
            self.send_json({"ok": True, "write_confirmation_acknowledged": True})
            return
        if path == "/bios/telemetry":
            range_name = (query.get("range") or ["1m"])[0]
            self.send_json(STATE.bios_telemetry_payload(range_name))
            return
        if path == "/bios/fan-curve":
            profile = STATE.selected_profile()
            supported = profile in BIOS_PREVIEW_PROFILES
            if method == "GET":
                self.send_json(STATE.fan_curve_payload())
                return
            if method != "POST":
                self.send_json({"ok": False, "error": "method not allowed"}, HTTPStatus.METHOD_NOT_ALLOWED)
                return
            if not supported:
                self.send_json({"ok": False, "error": "当前机型不支持受保护的风扇温控曲线"})
                return
            action = (query.get("action") or [""])[0]
            if action == "stop":
                with STATE.lock:
                    STATE.fan_curve_running = False
                self.send_json(STATE.fan_curve_payload("自动温控曲线已停止"))
                return
            if action != "start":
                self.send_json({"ok": False, "error": "温控曲线操作无效"})
                return
            if (query.get("confirm") or [""])[0] != "firmware-reversed":
                self.send_json({"ok": False, "error": "受保护机型启动自动温控前需要先确认风险"})
                return
            try:
                interval = int((query.get("interval") or ["10"])[0])
                downshift = int((query.get("downshift") or ["60"])[0])
                minimum = int((query.get("minimum") or ["64"])[0])
                cpu = [int(value) for value in (query.get("cpu") or [""])[0].split(",")]
                hdd = [int(value) for value in (query.get("hdd") or [""])[0].split(",")]
                ssd = [int(value) for value in (query.get("ssd") or [""])[0].split(",")]
                pwm = [int(value) for value in (query.get("pwm") or [""])[0].split(",")]
            except ValueError:
                self.send_json({"ok": False, "error": "温控曲线参数无效"})
                return
            valid_temperatures = all(len(values) == 5 and all(0 <= value <= 125 for value in values) and values == sorted(values) and len(set(values)) == 5 for values in (cpu, hdd, ssd))
            valid_pwm = len(pwm) == 4 and all(0 <= value <= 255 for value in pwm) and pwm == sorted(pwm) and 40 <= minimum <= pwm[0]
            if not (2 <= interval <= 300 and 0 <= downshift <= 3600 and valid_temperatures and valid_pwm):
                self.send_json({"ok": False, "error": "温控曲线参数无效"})
                return
            with STATE.lock:
                STATE.fan_curve_running = True
                STATE.fan_curve_profile = (query.get("mode") or ["custom"])[0]
                STATE.fan_curve_interval = interval
                STATE.fan_curve_downshift = downshift
                STATE.fan_curve_minimum = minimum
                STATE.fan_curve_require_storage = (query.get("require_storage") or ["false"])[0] == "true"
                STATE.fan_curve_cpu = ",".join(map(str, cpu))
                STATE.fan_curve_hdd = ",".join(map(str, hdd))
                STATE.fan_curve_ssd = ",".join(map(str, ssd))
                STATE.fan_curve_pwm = ",".join(map(str, pwm))
            self.send_json(STATE.fan_curve_payload("自动温控曲线已启动"))
            return
        if path == "/bios/fan":
            channel = (query.get("channel") or [""])[0]
            profile = STATE.selected_profile()
            is_480t = profile == "dxp480t_plus"
            is_6800 = profile == "dxp6800"
            try:
                pwm = int((query.get("pwm") or ["-1"])[0])
            except ValueError:
                pwm = -1
            if method != "POST":
                self.send_json({"ok": False, "error": "method not allowed"}, HTTPStatus.METHOD_NOT_ALLOWED)
                return
            if profile not in BIOS_PREVIEW_PROFILES:
                self.send_json({"ok": False, "error": "BIOS 控制仅支持 DX4600 系列、DXP4800、DXP4800 Plus / Pro、DXP4800S、DXP480T Plus 与 DXP6800 Pro"})
                return
            if (query.get("confirm") or [""])[0] != "firmware-reversed":
                self.send_json({"ok": False, "error": "固件逆向写入尚未实机验证，请先确认风险"})
                return
            valid_channels = {"sys"} if profile in BIOS_SINGLE_FAN_PROFILES else {"cpu", "all"} if is_480t else {"cpu", "sys"}
            minimum = 40
            if channel not in valid_channels or not minimum <= pwm <= 255:
                self.send_json({"ok": False, "error": "风扇参数无效"})
                return
            with STATE.lock:
                if channel in {"cpu", "all"}:
                    STATE.bios_cpu_pwm = pwm
                    STATE.bios_cpu_manual = True
                if channel == "sys":
                    STATE.bios_sys_pwm = pwm
                    STATE.bios_sys_manual = True
                    if is_6800:
                        STATE.bios_sys2_pwm = pwm
                        STATE.bios_sys2_manual = True
                if channel == "all":
                    STATE.bios_sys_pwm = pwm
                    STATE.bios_sys2_pwm = pwm
                    STATE.bios_sys_manual = True
                    STATE.bios_sys2_manual = True
            fan_name = "全部风扇" if channel == "all" else "CPU 风扇" if channel == "cpu" else "系统风扇"
            self.send_json(STATE.bios_payload(f"{fan_name} PWM 已设置为 {pwm}"))
            return
        if path == "/bios/fan/mode":
            channel = (query.get("channel") or [""])[0]
            fan_mode = (query.get("mode") or [""])[0]
            profile = STATE.selected_profile()
            is_480t = profile == "dxp480t_plus"
            if method != "POST":
                self.send_json({"ok": False, "error": "method not allowed"}, HTTPStatus.METHOD_NOT_ALLOWED)
                return
            if profile not in BIOS_PREVIEW_PROFILES:
                self.send_json({"ok": False, "error": "BIOS 控制仅支持 DX4600 系列、DXP4800、DXP4800 Plus / Pro、DXP4800S、DXP480T Plus 与 DXP6800 Pro"})
                return
            if profile in BIOS_SINGLE_FAN_PROFILES:
                self.send_json({"ok": False, "error": "DX4600 / DXP4800 单风扇机型当前模式不可读，只开放受保护的手动 PWM 写入"})
                return
            valid_channels = {"cpu", "all"} if is_480t else {"cpu", "sys"}
            if channel not in valid_channels or fan_mode not in {"auto", "manual"}:
                self.send_json({"ok": False, "error": "风扇模式参数无效"})
                return
            manual = fan_mode == "manual"
            with STATE.lock:
                if manual:
                    current_pwms = [STATE.bios_cpu_pwm]
                    if channel == "sys":
                        current_pwms = [STATE.bios_sys_pwm]
                    elif channel == "all":
                        current_pwms = [STATE.bios_cpu_pwm, STATE.bios_sys2_pwm, STATE.bios_sys_pwm]
                    if any(pwm < 40 for pwm in current_pwms):
                        self.send_json({"ok": False, "error": "当前 PWM 低于 40，拒绝进入手动模式"})
                        return
                if channel in {"cpu", "all"}:
                    STATE.bios_cpu_manual = manual
                if channel in {"sys", "all"}:
                    STATE.bios_sys_manual = manual
                if channel == "all":
                    STATE.bios_sys2_manual = manual
            fan_name = "全部风扇" if channel == "all" else "CPU 风扇" if channel == "cpu" else "系统风扇"
            message = f"{fan_name} 已切换到手动 PWM 模式" if manual else f"{fan_name} 已恢复硬件自动调速"
            self.send_json(STATE.bios_payload(message))
            return
        if path == "/bios/startup":
            policy = (query.get("policy") or [""])[0]
            profile = STATE.selected_profile()
            if method != "POST":
                self.send_json({"ok": False, "error": "method not allowed"}, HTTPStatus.METHOD_NOT_ALLOWED)
                return
            if profile not in BIOS_PREVIEW_PROFILES:
                self.send_json({"ok": False, "error": "BIOS 控制仅支持 DX4600 系列、DXP4800、DXP4800 Plus / Pro、DXP4800S、DXP480T Plus 与 DXP6800 Pro"})
                return
            if (query.get("confirm") or [""])[0] != "firmware-reversed":
                self.send_json({"ok": False, "error": "固件逆向写入尚未实机验证，请先确认风险"})
                return
            if policy not in {"on", "off", "last"}:
                self.send_json({"ok": False, "error": "来电启动参数无效"})
                return
            with STATE.lock:
                STATE.bios_startup = policy
            self.send_json(STATE.bios_payload("来电启动策略已更新"))
            return
        if path == "/bios/wol":
            policy = (query.get("policy") or [""])[0]
            if method != "POST":
                self.send_json({"ok": False, "error": "method not allowed"}, HTTPStatus.METHOD_NOT_ALLOWED)
                return
            if STATE.selected_profile() not in BIOS_PREVIEW_PROFILES:
                self.send_json({"ok": False, "error": "网络唤醒仅在官方固件明确映射的机型中可用"})
                return
            if (query.get("confirm") or [""])[0] != "firmware-reversed":
                self.send_json({"ok": False, "error": "固件逆向网络唤醒写入尚未实机验证，请先确认风险"})
                return
            if policy not in {"on", "off"}:
                self.send_json({"ok": False, "error": "网络唤醒参数无效"})
                return
            with STATE.lock:
                if STATE.selected_profile() == "dxp2800":
                    interface = (query.get("interface") or [STATE.bios_wol_interface])[0]
                    if interface not in {"enp2s0", "enp3s0"}:
                        self.send_json({"ok": False, "error": "请选择物理有线网卡"})
                        return
                    STATE.bios_wol_interface = interface
                STATE.bios_wol = policy
            self.send_json(STATE.bios_payload("网络唤醒策略已更新"))
            return
        if path == "/bios/power-schedule":
            enabled = (query.get("enabled") or [""])[0]
            days = (query.get("days") or [""])[0]
            wake_time = (query.get("wake_time") or [""])[0]
            shutdown_time = (query.get("shutdown_time") or [""])[0]
            supported = STATE.selected_profile() in BIOS_PREVIEW_PROFILES
            if method != "POST":
                self.send_json({"ok": False, "error": "method not allowed"}, HTTPStatus.METHOD_NOT_ALLOWED)
                return
            if not supported:
                self.send_json({"ok": False, "error": "scheduled power is unavailable for this model"})
                return
            if (query.get("confirm") or [""])[0] != "firmware-reversed":
                self.send_json({"ok": False, "error": "固件逆向 RTC 定时开机尚未实机验证，请先确认风险"})
                return
            valid_time = re.compile(r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")
            day_values = days.split(",") if days else []
            valid_days = bool(day_values) and len(day_values) == len(set(day_values)) and all(day in {"1", "2", "3", "4", "5", "6", "7"} for day in day_values)
            if enabled not in {"true", "false"}:
                self.send_json({"ok": False, "error": "invalid scheduled power switch"})
                return
            if enabled == "true" and (not valid_days or not valid_time.fullmatch(wake_time) or not valid_time.fullmatch(shutdown_time)):
                self.send_json({"ok": False, "error": "invalid scheduled power calendar or time"})
                return
            with STATE.lock:
                STATE.bios_power_schedule_enabled = enabled == "true"
                STATE.bios_power_schedule_days = days if enabled == "true" else ""
                STATE.bios_power_schedule_wake_time = wake_time if enabled == "true" else ""
                STATE.bios_power_schedule_shutdown_time = shutdown_time if enabled == "true" else ""
                STATE.bios_rtc_wake_epoch = int(time.time()) + 86400 if enabled == "true" else 0
            self.send_json(STATE.bios_payload("定时开关机计划已更新"))
            return
        if path == "/power26/apply":
            color = (query.get("color") or [""])[0]
            effect = (query.get("effect") or [""])[0]
            try:
                threshold = int((query.get("threshold") or ["32"])[0])
            except ValueError:
                threshold = 0
            if method != "POST":
                self.send_json({"ok": False, "error": "method not allowed"}, HTTPStatus.METHOD_NOT_ALLOWED)
                return
            if STATE.selected_profile() != "dxp480t_plus":
                self.send_json({"ok": False, "error": "current model does not use the power-0x26 backend"})
                return
            if color not in {"preserve"} or effect not in {"steady", "fast", "slow", "network", "off"} or not 1 <= threshold <= 1048576:
                self.send_json({"ok": False, "error": "invalid power light parameters"})
                return
            with STATE.lock:
                power26 = STATE.settings.setdefault("power26", OrderedDict())
                power26["color"] = color
                if effect == "off":
                    STATE.settings.setdefault("mode", OrderedDict())["global"] = "off"
                    mode = "off"
                else:
                    power26["effect"] = effect
                    power26["network_threshold_kbps"] = str(threshold)
                    mode = "smart" if effect == "network" else "on"
                    STATE.settings.setdefault("mode", OrderedDict())["global"] = mode
            self.send_json({
                "ok": True,
                "mode": mode,
                "color": color,
                "effect": effect,
                "message": "电源灯已关闭" if effect == "off" else "480T 电源灯设置已应用",
            })
            return
        if path == "/update/check":
            parts = CURRENT_VERSION.split(".")
            latest = ".".join(parts[:-1] + [str(int(parts[-1]) + 1)]) if all(part.isdigit() for part in parts) else "1.4.7"
            tag = f"v{latest}"
            self.send_json({
                "ok": True,
                "reachable": True,
                "current_version": CURRENT_VERSION,
                "latest_version": latest,
                "latest_tag": tag,
                "release_url": f"https://github.com/BearHero520/LLLED_FPK/releases/tag/{tag}",
                "download_url": f"https://github.com/BearHero520/LLLED_FPK/releases/download/{tag}/App.Native.UGreenLED.fpk",
                "checked_at": int(now),
            })
            return
        if path == "/about/info":
            self.send_json({
                "ok": True,
                "display_name": "UGREEN工具箱",
                "version": CURRENT_VERSION,
                "maintainer": "BearHero",
                "license": "AGPL-3.0",
                "repository_url": "https://github.com/BearHero520/LLLED_FPK",
                "readme_url": "https://github.com/BearHero520/LLLED_FPK/blob/main/README.md",
                "qq_group": "1108837172",
            })
            return
        if path == "/about/readme":
            self.send_json({
                "ok": True,
                "reachable": True,
                "cached": False,
                "source_url": "https://github.com/BearHero520/LLLED_FPK/blob/main/README.md",
                "fetched_at": int(now),
                "content": README.read_text(encoding="utf-8"),
            })
            return
        if path == "/driver/install":
            if not self.require_post(method):
                return
            if (query.get("confirm") or [""])[0] != "install-driver":
                self.send_json({"ok": False, "error": "driver confirmation required"})
                return
            with STATE.lock:
                STATE.driver_loaded = True
                STATE.settings.setdefault("hardware", OrderedDict())["backend"] = "sysfs"
            self.send_json({"ok": True, "message": "内核驱动已安装并切换到 sysfs 后端"})
            return
        if path == "/driver/unload":
            if not self.require_post(method):
                return
            if (query.get("confirm") or [""])[0] != "unload-driver":
                self.send_json({"ok": False, "error": "driver confirmation required"})
                return
            with STATE.lock:
                STATE.driver_loaded = False
                STATE.settings.setdefault("hardware", OrderedDict())["backend"] = "cli"
            self.send_json({"ok": True, "message": "内核驱动已卸载，已切换到 CLI 后端"})
            return
        if path == "/mode":
            if not self.require_post(method):
                return
            mode = (query.get("mode") or [""])[0]
            if mode not in {"off", "on", "smart"}:
                self.send_json({"ok": False, "error": "invalid mode"})
                return
            STATE.set_mode(mode)
            self.send_json({"ok": True, "mode": STATE.mode})
            return
        if path == "/remap":
            if not self.require_post(method):
                return
            STATE.remap_count += 1
            STATE.reset_mapping()
            disk_count = STATE.profile_meta()[2]
            self.send_json({"ok": True, "message": f"已重新检测 {disk_count} 块硬盘", "disk_count": disk_count})
            return
        if path == "/daemon/start":
            if not self.require_post(method):
                return
            STATE.daemon = "running"
            self.send_json({"ok": True, "daemon": STATE.daemon, "message": "后台已启动"})
            return
        if path == "/daemon/stop":
            if not self.require_post(method):
                return
            STATE.daemon = "stopped"
            self.send_json({"ok": True, "daemon": STATE.daemon, "message": "后台已停止"})
            return
        self.send_json({"ok": False, "error": "unknown preview route", "path": path}, HTTPStatus.NOT_FOUND)


def main() -> None:
    parser = argparse.ArgumentParser(description="预览 UGREEN工具箱 Web UI")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--profile", choices=sorted(PROFILE_META), default="dxp6800", help="预览指定机型能力")
    parser.add_argument("--no-open", action="store_true", help="不自动打开浏览器")
    args = parser.parse_args()

    STATE.configure_profile(args.profile)

    server = ThreadingHTTPServer((args.host, args.port), PreviewHandler)
    url = f"http://{args.host}:{args.port}{STATIC_BASE}"
    print(f"本地预览已启动：{url}")
    print("按 Ctrl+C 停止。预览数据为模拟数据，不会访问 NAS 或控制 LED。")
    if not args.no_open:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n预览已停止。")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
