#!/bin/bash
# Internal privileged action executor invoked ONLY by priv_helper.py after
# SO_PEERCRED authentication and strict allowlist/regex parameter validation.
# Never exposes HTTP, TCP/UDP sockets, shells, or arbitrary command execution.

set -u
umask 0007

ACTION="${1:-${UGREEN_PRIV_ACTION:-}}"
if [[ "${UGREEN_PRIV_HELPER_EXEC:-0}" != "1" || -z "$ACTION" ]]; then
    echo '{"ok":false,"error":"unauthorized privileged action invocation"}'
    exit 126
fi

APP_NAME="${APP_NAME:-App.Native.UGreenLED}"
APP_ROOT="${TRIM_APPDEST:-${APP_ROOT:-/var/apps/${APP_NAME}}}"
VAR_DIR="${TRIM_PKGVAR:-${VAR_DIR:-${APP_ROOT}/var}}"

SERVER_DIR="${SERVER_DIR:-}"
if [[ -z "$SERVER_DIR" ]]; then
    for d in "${APP_ROOT}/server" "${APP_ROOT}/target/server"; do
        [[ -f "${d}/led_daemon.sh" ]] && SERVER_DIR="$d" && break
    done
fi
SERVER_DIR="${SERVER_DIR:-${APP_ROOT}/server}"

API_SCRIPT=""
for candidate in \
    "${APP_ROOT}/ui/api.cgi" \
    "${APP_ROOT}/target/ui/api.cgi" \
    "${SERVER_DIR}/../ui/api.cgi"; do
    if [[ -f "$candidate" && ! -L "$candidate" ]]; then
        API_SCRIPT="$candidate"
        break
    fi
done
if [[ -z "$API_SCRIPT" ]]; then
    echo '{"ok":false,"error":"api handler script missing"}'
    exit 70
fi

# Source api.cgi in library-only mode (no CGI HTTP parsing, no privilege drop).
export UGREEN_API_SOURCE_ONLY=1
export UGREEN_PRIV_DIRECT_EXEC=1
export UGREEN_KEEP_CONTROL_PLANE=1
export REQUEST_METHOD="GET"
export API_PATH="/"
export QUERY_STRING=""
export CONTENT_LENGTH=0

# shellcheck source=/dev/null
if ! source "$API_SCRIPT"; then
    echo '{"ok":false,"error":"failed to load privileged action handlers"}'
    exit 70
fi

if $API_BOOTSTRAP_FAILED; then
    echo '{"ok":false,"error":"API initialization failed","code":"API_BOOTSTRAP_FAILED"}'
    exit 70
fi

if ! settings_init "$SETTINGS_FILE" 2>/dev/null; then
    echo '{"ok":false,"error":"settings initialization failed"}'
    exit 71
fi
ugreen_log_configure_from_settings "$SETTINGS_FILE"

# Read strictly validated parameters injected by priv_helper.py via UGREEN_PARAM_*.
query_value() {
    local key="${1:-}" var
    [[ "$key" =~ ^[a-z0-9_]+$ ]] || return 0
    var="UGREEN_PARAM_${key^^}"
    printf '%s' "${!var:-}"
}

case "$ACTION" in
    status)
        REQUEST_METHOD="GET"
        API_PATH="/status"
        handle_api_request
        ;;
    hardware_status)
        REQUEST_METHOD="GET"
        API_PATH="/hardware/status"
        handle_api_request
        ;;
    hardware_reprobe)
        REQUEST_METHOD="POST"
        API_PATH="/hardware/reprobe"
        handle_api_request
        ;;
    hardware_diagnostics)
        REQUEST_METHOD="GET"
        API_PATH="/hardware/diagnostics"
        handle_api_request
        ;;
    mapping)
        REQUEST_METHOD="GET"
        API_PATH="/mapping"
        handle_api_request
        ;;
    remap)
        REQUEST_METHOD="POST"
        API_PATH="/remap"
        handle_api_request
        ;;
    mode)
        REQUEST_METHOD="POST"
        API_PATH="/mode"
        handle_api_request
        ;;
    power26_apply)
        REQUEST_METHOD="POST"
        API_PATH="/power26/apply"
        handle_api_request
        ;;
    led_set)
        REQUEST_METHOD="POST"
        API_PATH="/led/set"
        handle_api_request
        ;;
    led_off)
        REQUEST_METHOD="POST"
        API_PATH="/led/off"
        handle_api_request
        ;;
    bios_status)
        REQUEST_METHOD="GET"
        API_PATH="/bios/status"
        handle_api_request
        ;;
    bios_confirmation)
        REQUEST_METHOD="POST"
        API_PATH="/bios/confirmation"
        handle_api_request
        ;;
    bios_telemetry)
        REQUEST_METHOD="GET"
        API_PATH="/bios/telemetry"
        handle_api_request
        ;;
    bios_fan)
        REQUEST_METHOD="POST"
        API_PATH="/bios/fan"
        handle_api_request
        ;;
    bios_fan_curve_get)
        REQUEST_METHOD="GET"
        API_PATH="/bios/fan-curve"
        handle_api_request
        ;;
    bios_fan_curve_post)
        REQUEST_METHOD="POST"
        API_PATH="/bios/fan-curve"
        handle_api_request
        ;;
    bios_fan_mode)
        REQUEST_METHOD="POST"
        API_PATH="/bios/fan/mode"
        handle_api_request
        ;;
    bios_startup)
        REQUEST_METHOD="POST"
        API_PATH="/bios/startup"
        handle_api_request
        ;;
    bios_wol)
        REQUEST_METHOD="POST"
        API_PATH="/bios/wol"
        handle_api_request
        ;;
    bios_power_schedule)
        REQUEST_METHOD="POST"
        API_PATH="/bios/power-schedule"
        handle_api_request
        ;;
    daemon_reload)
        led_clear_cache 2>/dev/null || true
        if [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
            kill -HUP "$(cat "$PID_FILE")" 2>/dev/null || true
        fi
        echo '{"ok":true}'
        ;;
    daemon_signal)
        sig="${UGREEN_PARAM_SIGNAL:-}"
        case "$sig" in
            HUP|USR1)
                if [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
                    kill "-${sig}" "$(cat "$PID_FILE")" 2>/dev/null || true
                fi
                echo '{"ok":true}'
                ;;
            *)
                echo '{"ok":false,"error":"invalid daemon signal"}'
                exit 2
                ;;
        esac
        ;;
    daemon_start)
        REQUEST_METHOD="POST"
        API_PATH="/daemon/start"
        handle_api_request
        ;;
    daemon_stop)
        REQUEST_METHOD="POST"
        API_PATH="/daemon/stop"
        handle_api_request
        ;;
    *)
        echo '{"ok":false,"error":"unknown privileged action"}'
        exit 2
        ;;
esac
