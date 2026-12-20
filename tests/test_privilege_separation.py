#!/usr/bin/env python3
"""Security and integration tests for fnOS least-privilege separation."""

from __future__ import annotations

import http.client
import importlib.util
import json
import os
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import ModuleType


ROOT = Path(__file__).resolve().parent.parent
APP_PROJECT = ROOT / "App.Native.UGreenLED"
APP_DIR = APP_PROJECT / "app"
SERVER_DIR = APP_DIR / "server"
UI_DIR = APP_DIR / "ui"


def load_module(name: str, path: Path) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"unable to load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


priv_helper = load_module("ugreen_priv_helper", SERVER_DIR / "priv_helper.py")
build_fpk = load_module("ugreen_build_fpk", ROOT / "scripts" / "build_fpk.py")


def find_free_loopback_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


class PrivilegeSeparationStaticTests(unittest.TestCase):
    def test_legacy_unauthenticated_http_api_is_removed(self) -> None:
        self.assertFalse((SERVER_DIR / "http_api.sh").exists())

    def test_ui_config_restricts_access_to_admins(self) -> None:
        config = json.loads((UI_DIR / "config").read_text(encoding="utf-8"))
        entry = config[".url"]["App.Native.UGreenLED.Web"]
        self.assertIs(entry["allUsers"], False)

    def test_cgi_entrypoints_drop_privileges_before_handling_requests(self) -> None:
        for script_name in ("index.cgi", "api.cgi"):
            text = (UI_DIR / script_name).read_text(encoding="utf-8")
            self.assertIn("ugreen_exec_as_app_user", text, script_name)
            self.assertIn('BASH_SOURCE[0]}" == "$0"', text, script_name)

    def test_priv_helper_has_no_network_or_terminal_risk_surface(self) -> None:
        text = (SERVER_DIR / "priv_helper.py").read_text(encoding="utf-8")
        for forbidden in ("AF_INET", "AF_INET6", "docker.sock", "pty.openpty", "shell=True"):
            self.assertNotIn(forbidden, text)

    def test_dead_driver_and_remote_binary_download_code_removed(self) -> None:
        api_text = (UI_DIR / "api.cgi").read_text(encoding="utf-8")
        self.assertNotIn("driver_install", api_text)
        self.assertNotIn("driver_unload", api_text)
        install_text = (APP_PROJECT / "cmd" / "install_callback").read_text(encoding="utf-8")
        self.assertNotIn("cli-download-wget", install_text)
        self.assertNotIn("cli-download-curl", install_text)

    def test_runtime_dir_is_never_downgraded_to_0755(self) -> None:
        checked = [
            SERVER_DIR / "lib" / "app_paths.sh",
            APP_PROJECT / "cmd" / "install_init",
            APP_PROJECT / "cmd" / "install_callback",
            SERVER_DIR / "web_server.sh",
            SERVER_DIR / "priv_helper.sh",
        ]
        for path in checked:
            text = path.read_text(encoding="utf-8")
            self.assertNotIn('chmod 0755 "$RUNTIME_DIR"', text, str(path))

    def test_priv_drop_resolves_fnos_symlinks_and_prepares_web_runtime_dir(self) -> None:
        priv_drop_text = (SERVER_DIR / "lib" / "priv_drop.sh").read_text(encoding="utf-8")
        self.assertIn("readlink -f", priv_drop_text)
        self.assertIn('chgrp -RH "$gid" "$real_var"', priv_drop_text)
        self.assertIn('chmod 3775 "$real_run"', priv_drop_text)
        self.assertIn('${real_run}/web', priv_drop_text)
        self.assertIn('chmod 2750 "${real_run}/web"', priv_drop_text)

    def test_web_server_script_prepares_permissions_and_checks_healthz(self) -> None:
        web_sh_text = (SERVER_DIR / "web_server.sh").read_text(encoding="utf-8")
        self.assertIn("ugreen_prepare_app_permissions", web_sh_text)
        self.assertIn("${RUNTIME_DIR}/web/web-server.pid", web_sh_text)
        self.assertIn("web_healthz_ok", web_sh_text)
        self.assertIn("/healthz", web_sh_text)
        self.assertNotIn("nohup bash -c", web_sh_text)

    def test_priv_helper_waits_for_both_socket_and_pid_file(self) -> None:
        helper_sh_text = (SERVER_DIR / "priv_helper.sh").read_text(encoding="utf-8")
        self.assertIn('-S "$SOCK_FILE" && -f "$PID_FILE"', helper_sh_text)
        self.assertIn("ugreen_prepare_app_permissions", helper_sh_text)

    def test_api_manifest_lookup_includes_fnos_app_root_manifest(self) -> None:
        api_text = (UI_DIR / "api.cgi").read_text(encoding="utf-8")
        self.assertIn('"/var/apps/${APP_NAME}/manifest"', api_text)

    def test_web_server_pid_write_failure_closes_socket_and_reports_error(self) -> None:
        port = find_free_loopback_port()
        with tempfile.TemporaryDirectory(prefix="ugreen-web-pidfail-") as tmp_dir:
            tmp = Path(tmp_dir)
            var_dir = tmp / "var"
            run_dir = tmp / "run"
            var_dir.mkdir(parents=True, exist_ok=True)
            run_dir.mkdir(parents=True, exist_ok=True)
            # Point --pid-file at an existing directory so write_text raises OSError on all platforms.
            bad_pid_path = run_dir / "pid-is-a-directory"
            bad_pid_path.mkdir(parents=True, exist_ok=True)
            completed = subprocess.run(
                [
                    sys.executable,
                    str(SERVER_DIR / "web_server.py"),
                    "--host",
                    "127.0.0.1",
                    "--port",
                    str(port),
                    "--www-dir",
                    str(APP_DIR / "www"),
                    "--api-cgi",
                    str(UI_DIR / "api.cgi"),
                    "--var-dir",
                    str(var_dir),
                    "--runtime-dir",
                    str(run_dir),
                    "--pid-file",
                    str(bad_pid_path),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=10,
                check=False,
            )
            self.assertEqual(completed.returncode, 1)
            self.assertIn("failed to write pid file", completed.stderr)
            # Port must be released cleanly so rebinding succeeds immediately.
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.bind(("127.0.0.1", port))


class PrivilegedHelperAllowlistTests(unittest.TestCase):
    def test_valid_actions_pass_validation(self) -> None:
        action, params, req_id = priv_helper.validate_request(
            {
                "action": "led_set",
                "request_id": "req-12345678",
                "params": {"led": "disk1", "r": "0", "g": "255", "b": "0", "brightness": "64"},
            }
        )
        self.assertEqual(action, "led_set")
        self.assertEqual(params["led"], "disk1")
        self.assertEqual(req_id, "req-12345678")

        action, params, _ = priv_helper.validate_request(
            {
                "action": "bios_power_schedule",
                "params": {
                    "enabled": "true",
                    "days": "1,2,3,4,5",
                    "wake_time": "07:00",
                    "shutdown_time": "23:30",
                    "confirm": "firmware-reversed",
                },
            }
        )
        self.assertEqual(action, "bios_power_schedule")
        self.assertEqual(params["days"], "1,2,3,4,5")

    def test_unknown_actions_and_injections_are_rejected(self) -> None:
        bad_requests = [
            {"action": "exec", "params": {"cmd": "id"}},
            {"action": "shell", "params": {}},
            {"action": "driver_install", "params": {}},
            {"action": "led_set", "params": {"led": "disk1;id", "r": "0", "g": "0", "b": "0"}},
            {"action": "led_set", "params": {"led": "disk1", "extra": "1"}},
            {"action": "bios_fan", "params": {"channel": "sys", "pwm": "$(id)"}},
            {"action": "bios_wol", "params": {"policy": "on", "interface": "eth0;reboot"}},
            {"action": "daemon_signal", "params": {"signal": "KILL"}},
            {"action": "status", "request_id": "../bad/id", "params": {}},
            {"action": "mode", "params": {"mode": "smart\nid"}},
        ]
        for payload in bad_requests:
            with self.subTest(payload=payload):
                with self.assertRaises(ValueError):
                    priv_helper.validate_request(payload)


class FpkDeveloperSignatureTests(unittest.TestCase):
    def test_verify_package_requires_meta_inf_when_signature_required(self) -> None:
        import gzip
        import io
        import tarfile

        with tempfile.TemporaryDirectory(prefix="ugreen-sign-verify-") as tmp_dir:
            tmp = Path(tmp_dir)
            artifacts = build_fpk.build(tmp / "out", None, sign=False)
            unsigned_fpk = artifacts[0]
            version = build_fpk.read_version(build_fpk.normalized_bytes(APP_PROJECT / "manifest"))

            with self.assertRaises(SystemExit) as ctx:
                build_fpk.verify_package(
                    unsigned_fpk,
                    expected_checksum=None,
                    expected_version=version,
                    require_signature=True,
                )
            self.assertIn("META-INF/signature.json", str(ctx.exception))

            # Repack with valid META-INF signature bundle and verify acceptance.
            signed_fpk = tmp / "signed.fpk"
            with tarfile.open(unsigned_fpk, "r:gz") as src:
                members = [(m, src.extractfile(m).read() if m.isfile() else None) for m in src.getmembers()]
            with signed_fpk.open("wb") as raw:
                with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as gz:
                    with tarfile.open(fileobj=gz, mode="w", format=tarfile.GNU_FORMAT) as dst:
                        for info, data in members:
                            dst.addfile(info, io.BytesIO(data) if data is not None else None)
                        build_fpk.add_directory(dst, "META-INF", epoch=0)
                        build_fpk.add_bytes(
                            dst,
                            "META-INF/signature.json",
                            b'{"algorithm":"RSA-SHA256","signature":"stub"}',
                            mode=0o644,
                            epoch=0,
                        )
                        build_fpk.add_bytes(
                            dst,
                            "META-INF/checksums.json",
                            b'{"manifest":"00"}',
                            mode=0o644,
                            epoch=0,
                        )
                        build_fpk.add_bytes(
                            dst,
                            "META-INF/developer.crt",
                            b"-----BEGIN CERTIFICATE-----\nSTUB\n-----END CERTIFICATE-----\n",
                            mode=0o644,
                            epoch=0,
                        )

            build_fpk.verify_package(
                signed_fpk,
                expected_checksum=None,
                expected_version=version,
                require_signature=True,
            )


@unittest.skipUnless(sys.platform.startswith("linux"), "AF_UNIX + bash integration runs on Linux")
class PrivilegeSeparationLinuxIntegrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="ugreen-priv-test-"))
        self.var_dir = self.tmp / "var"
        self.run_dir = self.tmp / "run"
        self.var_dir.mkdir(parents=True, exist_ok=True)
        self.run_dir.mkdir(parents=True, exist_ok=True)
        self.sock_path = self.run_dir / "priv-helper.sock"
        self.cli_log = self.tmp / "cli.log"
        self.mock_cli = self.tmp / "mock_ugreen_leds_cli"
        self.mock_cli.write_text(
            "#!/bin/bash\n"
            f'printf "%s\\n" "$*" >> "{self.cli_log}"\n'
            'case "$*" in\n'
            '  *"-status"*) echo "disk1: status = on, brightness = 64, color = RGB(0, 255, 0)" ;;\n'
            '  *) echo "ok" ;;\n'
            "esac\n",
            encoding="utf-8",
        )
        self.mock_cli.chmod(0o755)
        self.helper_proc: subprocess.Popen[bytes] | None = None
        self.web_proc: subprocess.Popen[bytes] | None = None

    def tearDown(self) -> None:
        for proc in (self.web_proc, self.helper_proc):
            if proc is not None and proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
        subprocess.run(["rm", "-rf", str(self.tmp)], check=False)

    def _start_helper(self) -> None:
        env = os.environ.copy()
        env.update(
            {
                "APP_NAME": "App.Native.UGreenLED",
                "APP_ROOT": str(APP_DIR),
                "TRIM_APPDEST": str(APP_DIR),
                "VAR_DIR": str(self.var_dir),
                "TRIM_PKGVAR": str(self.var_dir),
                "RUNTIME_DIR": str(self.run_dir),
                "UGREEN_RUNTIME_DIR": str(self.run_dir),
                "UGREEN_CLI_OVERRIDE": str(self.mock_cli),
                "UGREEN_PRIV_TEST_MODE": "1",
            }
        )
        self.helper_proc = subprocess.Popen(
            [
                sys.executable,
                str(SERVER_DIR / "priv_helper.py"),
                "--socket",
                str(self.sock_path),
                "--action-script",
                str(SERVER_DIR / "priv_action.sh"),
                "--pid-file",
                str(self.run_dir / "priv-helper.pid"),
            ],
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        for _ in range(60):
            if self.sock_path.exists():
                return
            time.sleep(0.05)
        self.fail("priv_helper.py did not create socket in time")

    def test_unix_socket_ipc_and_non_root_web_server(self) -> None:
        self._start_helper()

        mode = stat.S_IMODE(self.sock_path.lstat().st_mode)
        self.assertEqual(mode, 0o660)

        # Direct socket call with disallowed action must be rejected.
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(5)
            client.connect(str(self.sock_path))
            client.sendall(b'{"action":"exec","params":{"cmd":"id"}}\n')
            reply = json.loads(client.recv(4096).decode("utf-8"))
        self.assertFalse(reply["ok"])
        self.assertIn("not allowlisted", reply["response"])

        # Start web_server.py on loopback ephemeral port wired to helper socket.
        port = find_free_loopback_port()
        web_env = os.environ.copy()
        web_env.update(
            {
                "APP_NAME": "App.Native.UGreenLED",
                "APP_ROOT": str(APP_DIR),
                "TRIM_APPDEST": str(APP_DIR),
                "VAR_DIR": str(self.var_dir),
                "TRIM_PKGVAR": str(self.var_dir),
                "RUNTIME_DIR": str(self.run_dir),
                "UGREEN_RUNTIME_DIR": str(self.run_dir),
                "UGREEN_PRIV_HELPER_SOCK": str(self.sock_path),
                "UGREEN_PRIV_HELPER_REQUIRED": "1",
            }
        )
        self.web_proc = subprocess.Popen(
            [
                sys.executable,
                str(SERVER_DIR / "web_server.py"),
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
                "--www-dir",
                str(APP_DIR / "www"),
                "--api-cgi",
                str(UI_DIR / "api.cgi"),
                "--var-dir",
                str(self.var_dir),
                "--runtime-dir",
                str(self.run_dir),
                "--pid-file",
                str(self.run_dir / "web-server.pid"),
            ],
            env=web_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )

        # Wait for /healthz
        ready = False
        for _ in range(60):
            try:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
                conn.request("GET", "/healthz")
                resp = conn.getresponse()
                body = json.loads(resp.read().decode("utf-8"))
                conn.close()
                if resp.status == 200 and body.get("ok") is True:
                    ready = True
                    break
            except OSError:
                time.sleep(0.05)
        self.assertTrue(ready, "web_server.py did not become ready")

        # 1. Static index page served
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request("GET", "/")
        resp = conn.getresponse()
        html = resp.read().decode("utf-8")
        conn.close()
        self.assertEqual(resp.status, 200)
        self.assertIn("UG工具箱", html)

        # 2. Path traversal rejected
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request("GET", "/../manifest")
        resp = conn.getresponse()
        resp.read()
        conn.close()
        self.assertEqual(resp.status, 400)

        # 3. Non-privileged API route works directly
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request("GET", "/api/about/info")
        resp = conn.getresponse()
        data = json.loads(resp.read().decode("utf-8"))
        conn.close()
        self.assertEqual(resp.status, 200)
        self.assertTrue(data["ok"])
        self.assertEqual(data["display_name"], "UG工具箱")

        # 4. Privileged LED route proxies through priv_helper.sock and executes mock CLI
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        conn.request("POST", "/api/led/set?led=disk1&r=0&g=255&b=0&brightness=64")
        resp = conn.getresponse()
        data = json.loads(resp.read().decode("utf-8"))
        conn.close()
        self.assertEqual(resp.status, 200)
        self.assertTrue(data["ok"])
        self.assertEqual(data["led"], "disk1")
        self.assertTrue(self.cli_log.is_file())
        self.assertIn("disk1", self.cli_log.read_text(encoding="utf-8"))

        # 5. Stopping helper causes required privileged route to fail closed with 503
        assert self.helper_proc is not None
        self.helper_proc.terminate()
        self.helper_proc.wait(timeout=5)
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        conn.request("POST", "/api/led/off?led=disk1")
        resp = conn.getresponse()
        data = json.loads(resp.read().decode("utf-8"))
        conn.close()
        self.assertEqual(resp.status, 503)
        self.assertFalse(data["ok"])

    def test_runtime_dir_preserves_group_write_and_web_server_sh_lifecycle(self) -> None:
        # Pre-set 02775 on runtime_dir and verify ugreen_resolve_runtime never strips g+w.
        self.run_dir.chmod(0o2775)
        before_mode = stat.S_IMODE(self.run_dir.stat().st_mode)
        res = subprocess.run(
            [
                "/bin/bash",
                "-c",
                f'export UGREEN_RUNTIME_DIR="{self.run_dir}"; '
                f'source "{SERVER_DIR / "lib" / "app_paths.sh"}"; '
                "ugreen_resolve_runtime",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            check=False,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        after_mode = stat.S_IMODE(self.run_dir.stat().st_mode)
        self.assertEqual(after_mode & 0o020, 0o020, f"group write stripped: {oct(before_mode)} -> {oct(after_mode)}")

        # Exercise web_server.sh start / status / stop end-to-end with /healthz verification.
        port = find_free_loopback_port()
        env = os.environ.copy()
        env.update(
            {
                "APP_NAME": "App.Native.UGreenLED",
                "APP_ROOT": str(APP_DIR),
                "TRIM_APPDEST": str(APP_DIR),
                "VAR_DIR": str(self.var_dir),
                "TRIM_PKGVAR": str(self.var_dir),
                "RUNTIME_DIR": str(self.run_dir),
                "UGREEN_RUNTIME_DIR": str(self.run_dir),
                "UGREEN_WEB_HOST": "127.0.0.1",
                "UGREEN_WEB_PORT": str(port),
                "UGREEN_DISABLE_PRIV_DROP": "1",
            }
        )
        web_sh = str(SERVER_DIR / "web_server.sh")
        try:
            started = subprocess.run(
                ["/bin/bash", web_sh, "start"],
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=15,
                check=False,
            )
            self.assertEqual(started.returncode, 0, started.stderr)
            pid_file = self.run_dir / "web" / "web-server.pid"
            self.assertTrue(pid_file.is_file(), "web/web-server.pid was not created")

            status = subprocess.run(["/bin/bash", web_sh, "status"], env=env, check=False)
            self.assertEqual(status.returncode, 0)

            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            conn.request("GET", "/healthz")
            resp = conn.getresponse()
            health = json.loads(resp.read().decode("utf-8"))
            conn.close()
            self.assertEqual(resp.status, 200)
            self.assertTrue(health["ok"])
        finally:
            subprocess.run(["/bin/bash", web_sh, "stop"], env=env, check=False)
        self.assertFalse((self.run_dir / "web" / "web-server.pid").exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
