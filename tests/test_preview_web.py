#!/usr/bin/env python3
"""Integration tests for the local preview HTTP API."""

from __future__ import annotations

import http.client
import importlib.util
import json
import threading
import unittest
from pathlib import Path
from types import ModuleType
from typing import Callable


ROOT = Path(__file__).resolve().parent.parent
PREVIEW_PATH = ROOT / "scripts" / "preview_web.py"


def load_preview() -> ModuleType:
    spec = importlib.util.spec_from_file_location("llled_preview_web", PREVIEW_PATH)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"unable to load {PREVIEW_PATH}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


preview = load_preview()


class QuietPreviewHandler(preview.PreviewHandler):
    def log_message(self, _fmt: str, *_args: object) -> None:
        return


class PreviewApiTests(unittest.TestCase):
    def test_dxp2800_explicit_wol_and_bios_capabilities(self) -> None:
        preview.STATE.configure_profile("dxp2800")
        _, data, _ = self.request("GET", "/bios/status")
        self.assertTrue(data["supported"])
        self.assertTrue(data["startup_available"])
        self.assertFalse(data["cpu_fan_present"])
        self.assertFalse(data["wol_available"])
        self.assertEqual(data["wol_interfaces"], ["enp2s0", "enp3s0"])
        _, data, _ = self.request("POST", "/bios/wol?policy=on&interface=br0&confirm=firmware-reversed")
        self.assertFalse(data["ok"])
        _, data, _ = self.request("POST", "/bios/wol?policy=on&interface=enp2s0&confirm=firmware-reversed")
        self.assertTrue(data["ok"])
        self.assertTrue(data["wol_available"])
        self.assertEqual(data["wol_interface"], "enp2s0")

    @classmethod
    def setUpClass(cls) -> None:
        cls.server = preview.ThreadingHTTPServer(("127.0.0.1", 0), QuietPreviewHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.host, cls.port = cls.server.server_address

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def setUp(self) -> None:
        preview.STATE = preview.PreviewState()

    def request(
        self,
        method: str,
        route: str,
        body: str = "",
        request_id: str = "preview-test-request",
    ) -> tuple[int, dict[str, object], dict[str, str]]:
        connection = http.client.HTTPConnection(self.host, self.port, timeout=5)
        payload = body.encode("utf-8")
        headers = {
            "Content-Length": str(len(payload)),
            "Content-Type": "text/plain; charset=utf-8",
            "X-Request-ID": request_id,
        }
        try:
            connection.request(method, f"{preview.API_BASE}{route}", body=payload, headers=headers)
            response = connection.getresponse()
            raw = response.read().decode("utf-8")
            response_headers = {key.lower(): value for key, value in response.getheaders()}
            return response.status, json.loads(raw), response_headers
        finally:
            connection.close()

    def state_snapshot(self) -> tuple[object, ...]:
        state = preview.STATE
        with state.lock:
            return (
                preview.dump_ini(state.settings),
                state.daemon,
                state.remap_count,
                state.driver_loaded,
                state.bios_cpu_pwm,
                state.bios_sys_pwm,
                state.bios_sys2_pwm,
                state.bios_startup,
                state.bios_wol,
                state.bios_power_schedule_enabled,
                state.bios_power_schedule_days,
                state.bios_power_schedule_wake_time,
                state.bios_power_schedule_shutdown_time,
                state.bios_rtc_wake_epoch,
                tuple(sorted(state.bios_write_risk_acknowledgements)),
                state.fan_curve_running,
                state.fan_curve_profile,
                state.fan_curve_interval,
                state.fan_curve_downshift,
                state.fan_curve_minimum,
                state.fan_curve_require_storage,
                state.fan_curve_cpu,
                state.fan_curve_hdd,
                state.fan_curve_ssd,
                state.fan_curve_pwm,
                tuple(state.logs),
            )

    def test_about_info_and_readme_use_manifest_and_repository_readme(self) -> None:
        status, payload, _ = self.request("GET", "/about/info")
        self.assertEqual(status, 200)
        self.assertEqual(payload["display_name"], "UGREEN工具箱")
        self.assertEqual(payload["version"], preview.CURRENT_VERSION)
        self.assertEqual(payload["qq_group"], "1108837172")

        status, payload, _ = self.request("GET", "/about/readme")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertIn("# UGREEN工具箱", payload["content"])
        self.assertIn("github.com/BearHero520/LLLED_FPK", payload["source_url"])

    def test_mutating_routes_reject_get_without_changing_state(self) -> None:
        routes = [
            "/logs/config?level=debug",
            "/logs/clear?confirm=clear-logs",
            "/logs/client",
            "/bios/fan?channel=cpu&pwm=120",
            "/bios/fan/mode?channel=cpu&mode=manual",
            "/bios/confirmation?confirm=firmware-reversed",
            "/bios/startup?policy=on",
            "/bios/wol?policy=off",
            "/bios/power-schedule?enabled=true&days=1,2,3,4,5&wake_time=07%3A00&shutdown_time=23%3A00",
            "/power26/apply?color=white&effect=steady&threshold=32",
            "/driver/install?confirm=install-driver",
            "/driver/unload?confirm=unload-driver",
            "/mode?mode=off",
            "/remap",
            "/hardware/reprobe",
            "/daemon/start",
            "/daemon/stop",
        ]
        for route in routes:
            with self.subTest(route=route):
                preview.STATE = preview.PreviewState()
                before = self.state_snapshot()
                status, payload, headers = self.request("GET", route)
                self.assertEqual(status, 405)
                self.assertEqual(payload, {"ok": False, "error": "method not allowed"})
                self.assertTrue(headers["content-type"].startswith("application/json"))
                self.assertEqual(headers["x-request-id"], "preview-test-request")
                self.assertEqual(self.state_snapshot(), before)

    def test_removed_lab_routes_return_not_found(self) -> None:
        for method in ("GET", "POST"):
            for route in ("status", "start", "highlight", "save", "cancel", "reset"):
                with self.subTest(method=method, route=route):
                    status, payload, _ = self.request(method, f"/lab/mapping/{route}")
                    self.assertEqual(status, 404)
                    self.assertFalse(payload["ok"])

    def test_driver_changes_require_confirmation(self) -> None:
        status, payload, _ = self.request("POST", "/driver/install")
        self.assertEqual(status, 200)
        self.assertFalse(payload["ok"])
        self.assertFalse(preview.STATE.driver_loaded)

        status, payload, _ = self.request("POST", "/driver/install?confirm=install-driver")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertTrue(preview.STATE.driver_loaded)

        status, payload, _ = self.request("POST", "/driver/unload")
        self.assertEqual(status, 200)
        self.assertFalse(payload["ok"])
        self.assertTrue(preview.STATE.driver_loaded)

        status, payload, _ = self.request("POST", "/driver/unload?confirm=unload-driver")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertFalse(preview.STATE.driver_loaded)

    def test_hardware_diagnostics_download_payload(self) -> None:
        status, payload, headers = self.request("GET", "/hardware/diagnostics")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertTrue(str(payload["filename"]).startswith("ugreen-led-diagnostics-"))
        self.assertIn("bundle_version=2", payload["content"])
        self.assertIn("===== hardware-diagnostics =====", payload["content"])
        self.assertIn("collector_version=2", payload["content"])
        self.assertIn("===== application-error-summary =====", payload["content"])
        self.assertIn("===== application-log-history =====", payload["content"])
        self.assertTrue(headers["content-type"].startswith("application/json"))

    def test_invalid_settings_are_rejected_atomically(self) -> None:
        original = preview.dump_ini(preview.STATE.settings)
        status, payload, _ = self.request(
            "POST",
            "/settings",
            "mode.global=off\nthis line is invalid\nhardware.backend=cli",
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload, {"ok": False, "error": "invalid settings payload"})
        self.assertEqual(preview.dump_ini(preview.STATE.settings), original)

        status, payload, _ = self.request(
            "POST",
            "/settings",
            "# preview update\nmode.global=off\nhardware.backend=cli",
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(preview.STATE.mode, "off")
        self.assertEqual(preview.STATE.settings["hardware"]["backend"], "cli")

    def test_invalid_mode_does_not_report_success_or_mutate(self) -> None:
        original_mode = preview.STATE.mode
        status, payload, _ = self.request("POST", "/mode?mode=unexpected")
        self.assertEqual(status, 200)
        self.assertEqual(payload, {"ok": False, "error": "invalid mode"})
        self.assertEqual(preview.STATE.mode, original_mode)

    def test_dxp6800_bios_pair_requires_firmware_reversed_confirmation(self) -> None:
        preview.STATE.configure_profile("dxp6800")

        status, payload, _ = self.request("GET", "/bios/status")
        self.assertEqual(status, 200)
        self.assertTrue(payload["supported"])
        self.assertEqual(payload["model"], "dxp6800pro")
        self.assertTrue(payload["write_confirmation_required"])
        self.assertFalse(payload["fan_mode_writable"])
        self.assertEqual(payload["sys2_rpm"], 820)

        original_pair = (preview.STATE.bios_sys_pwm, preview.STATE.bios_sys2_pwm)
        status, payload, _ = self.request("POST", "/bios/fan?channel=sys&pwm=120")
        self.assertEqual(status, 200)
        self.assertFalse(payload["ok"])
        self.assertEqual((preview.STATE.bios_sys_pwm, preview.STATE.bios_sys2_pwm), original_pair)

        status, payload, _ = self.request(
            "POST", "/bios/fan?channel=sys&pwm=120&confirm=firmware-reversed"
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual((preview.STATE.bios_sys_pwm, preview.STATE.bios_sys2_pwm), (120, 120))

        status, payload, _ = self.request(
            "POST", "/bios/fan?channel=sys1&pwm=120&confirm=firmware-reversed"
        )
        self.assertEqual(status, 200)
        self.assertFalse(payload["ok"])

        status, payload, _ = self.request("POST", "/bios/startup?policy=off")
        self.assertEqual(status, 200)
        self.assertFalse(payload["ok"])
        self.assertNotEqual(preview.STATE.bios_startup, "off")

        status, payload, _ = self.request(
            "POST", "/bios/startup?policy=off&confirm=firmware-reversed"
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(preview.STATE.bios_startup, "off")

    def test_bios_risk_acknowledgement_persists_per_model_without_bypassing_write_confirmation(self) -> None:
        preview.STATE.configure_profile("dxp480t_plus")

        status, payload, _ = self.request("GET", "/bios/status")
        self.assertEqual(status, 200)
        self.assertFalse(payload["write_confirmation_acknowledged"])

        status, payload, _ = self.request("POST", "/bios/confirmation?confirm=firmware-reversed")
        self.assertEqual(status, 200)
        self.assertEqual(payload, {"ok": True, "write_confirmation_acknowledged": True})

        status, payload, _ = self.request("GET", "/bios/status")
        self.assertEqual(status, 200)
        self.assertTrue(payload["write_confirmation_acknowledged"])

        status, payload, _ = self.request("POST", "/bios/wol?policy=off")
        self.assertEqual(status, 200)
        self.assertFalse(payload["ok"])
        self.assertEqual(preview.STATE.bios_wol, "on")

    def test_dxp4800_bios_and_wol_require_firmware_reversed_confirmation(self) -> None:
        preview.STATE.configure_profile("dxp4800")

        status, payload, _ = self.request("GET", "/bios/status")
        self.assertEqual(status, 200)
        self.assertTrue(payload["supported"])
        self.assertEqual(payload["model"], "dxp4800")
        self.assertTrue(payload["write_confirmation_required"])
        self.assertTrue(payload["wol_available"])
        self.assertEqual(payload["wol"], "on")
        self.assertFalse(payload["cpu_fan_present"])

        status, payload, _ = self.request("POST", "/bios/wol?policy=off")
        self.assertEqual(status, 200)
        self.assertFalse(payload["ok"])
        self.assertEqual(preview.STATE.bios_wol, "on")

        status, payload, _ = self.request(
            "POST", "/bios/wol?policy=off&confirm=firmware-reversed"
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(preview.STATE.bios_wol, "off")

        preview.STATE.configure_profile("dxp4800_plus")
        status, payload, _ = self.request(
            "POST", "/bios/wol?policy=on&confirm=firmware-reversed"
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertTrue(payload["wol_available"])

        status, payload, _ = self.request(
            "POST", "/bios/power-schedule?enabled=true&days=1,2,3,4,5&wake_time=07%3A00&shutdown_time=23%3A00&confirm=firmware-reversed"
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        schedule = payload["power_schedule"]
        self.assertTrue(schedule["available"])
        self.assertTrue(schedule["enabled"])
        self.assertEqual(schedule["days"], "1,2,3,4,5")
        self.assertGreater(schedule["rtc_epoch"], 0)

    def test_dx4600_bios_preview_uses_single_fan_and_stock_curve(self) -> None:
        preview.STATE.configure_profile("dx4600")

        status, payload, _ = self.request("GET", "/bios/status")
        self.assertEqual(status, 200)
        self.assertTrue(payload["supported"])
        self.assertEqual(payload["model"], "dx4600")
        self.assertTrue(payload["experimental"])
        self.assertFalse(payload["cpu_fan_present"])
        self.assertEqual(payload["fan_write_target"], "sys")
        self.assertEqual(payload["fan_curve"]["stock_curve"]["profile"], "stock-4600")
        self.assertEqual(payload["fan_curve"]["stock_curve"]["system_pwm"], "64,152,228,255")

        status, payload, _ = self.request(
            "POST", "/bios/fan?channel=cpu&pwm=120&confirm=firmware-reversed"
        )
        self.assertEqual(status, 200)
        self.assertFalse(payload["ok"])

        status, payload, _ = self.request(
            "POST", "/bios/fan?channel=sys&pwm=120&confirm=firmware-reversed"
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(preview.STATE.bios_sys_pwm, 120)

    def test_bios_telemetry_returns_time_samples_for_each_window(self) -> None:
        preview.STATE.configure_profile("dxp6800")
        expected_windows = {"1m": (10, 7), "1h": (60, 60), "24h": (1800, 49)}
        for range_name, (interval, minimum_samples) in expected_windows.items():
            with self.subTest(range_name=range_name):
                status, payload, _ = self.request("GET", f"/bios/telemetry?range={range_name}")
                self.assertEqual(status, 200)
                self.assertTrue(payload["ok"])
                self.assertEqual(payload["range"], range_name)
                self.assertEqual(payload["sample_interval_seconds"], interval)
                self.assertLessEqual(len(payload["history"]), 61)
                self.assertGreaterEqual(len(payload["history"]), minimum_samples)
                self.assertLessEqual(payload["history"][0]["at"], payload["history"][-1]["at"])
                for field in ("cpu", "hdd", "ssd", "cpuRpm", "sysRpm", "sys2Rpm"):
                    self.assertIn(field, payload["current"])
                    self.assertIn(field, payload["history"][0])

        status, payload, _ = self.request("GET", "/bios/telemetry?range=bad")
        self.assertEqual(status, 200)
        self.assertEqual(payload, {"ok": False, "error": "invalid telemetry range"})

    def test_fan_curve_can_load_start_and_stop(self) -> None:
        preview.STATE.configure_profile("dxp6800")

        status, payload, _ = self.request("GET", "/bios/fan-curve")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertFalse(payload["running"])
        self.assertEqual(payload["cpu_curve"], "50,55,75,80,90")
        self.assertEqual(payload["stock_curve"]["profile"], "stock-6800pro")
        self.assertEqual(payload["stock_curve"]["system_pwm"], "64,130,210,230")

        status, payload, _ = self.request(
            "POST",
            "/bios/fan-curve?action=start&confirm=firmware-reversed&mode=custom"
            "&interval=12&downshift=90&minimum=64&require_storage=true"
            "&cpu=45,55,70,85,95&hdd=35,45,60,70,80"
            "&ssd=40,50,65,75,85&pwm=64,128,200,255",
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertTrue(payload["running"])
        self.assertEqual(payload["cpu_curve"], "45,55,70,85,95")
        self.assertEqual(payload["pwm_curve"], "64,128,200,255")
        self.assertTrue(payload["require_storage_sensor"])

        status, payload, _ = self.request("POST", "/bios/fan-curve?action=stop")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertFalse(payload["running"])

    def test_mapping_source_and_hardware_reprobe(self) -> None:
        preview.STATE.configure_profile("dxp6800")
        status, payload, _ = self.request("GET", "/mapping")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertTrue(all(item["mapping_source"] == "verified-topology" for item in payload["mapping"]))

        status, payload, _ = self.request("POST", "/hardware/reprobe")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["backend_active"], "cli")
        self.assertEqual(payload["disk_count"], 6)

    def test_unhandled_preview_exception_is_json(self) -> None:
        original: Callable[[str], None] = preview.STATE.set_mode

        def fail_mode(_mode: str) -> None:
            raise RuntimeError("simulated preview failure")

        preview.STATE.set_mode = fail_mode
        try:
            status, payload, headers = self.request("POST", "/mode?mode=smart")
        finally:
            preview.STATE.set_mode = original

        self.assertEqual(status, 500)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"], "preview API request failed")
        self.assertIn("RuntimeError: simulated preview failure", payload["detail"])
        self.assertTrue(headers["content-type"].startswith("application/json"))
        self.assertEqual(headers["x-request-id"], "preview-test-request")
        self.assertTrue(any("[event=request.failed]" in line for line in preview.STATE.logs))


if __name__ == "__main__":
    unittest.main(verbosity=2)
