#!/bin/bash
# Lifecycle wrapper for the internal root-only Unix-socket hardware helper.
umask 0007

APP_NAME="App.Native.UGreenLED"
APP_ROOT="${TRIM_APPDEST:-${APP_ROOT:-/var/apps/${APP_NAME}}}"
VAR_DIR="${TRIM_PKGVAR:-${VAR_DIR:-${APP_ROOT}/var}}"

SERVER_DIR="${SERVER_DIR:-}"
if [[ -z "$SERVER_DIR" ]]; then
    for d in "${APP_ROOT}/server" "${APP_ROOT}/target/server"; do
        [[ -f "${d}/priv_helper.py" ]] && SERVER_DIR="$d" && break
    done
fi
SERVER_DIR="${SERVER_DIR:-${APP_ROOT}/server}"
LIB_DIR="${SERVER_DIR}/lib"
LOG_DIR="${LOG_DIR:-${VAR_DIR}/log}"
UGREEN_LOG_COMPONENT="priv-helper"
export APP_NAME APP_ROOT VAR_DIR SERVER_DIR LIB_DIR LOG_DIR UGREEN_LOG_COMPONENT TARGET="${APP_ROOT}"

source "${LIB_DIR}/app_paths.sh" 2>/dev/null && ugreen_resolve_runtime || exit 1
if [[ -f "${LIB_DIR}/priv_drop.sh" ]]; then
    source "${LIB_DIR}/priv_drop.sh" 2>/dev/null || true
fi

PID_FILE="${PRIV_HELPER_PID_FILE:-${RUNTIME_DIR}/priv-helper.pid}"
SOCK_FILE="${UGREEN_PRIV_HELPER_SOCK:-${RUNTIME_DIR}/priv-helper.sock}"
HELPER_PY="${SERVER_DIR}/priv_helper.py"
ACTION_SH="${SERVER_DIR}/priv_action.sh"

is_running() {
    local pid=""
    [[ -f "$PID_FILE" ]] || return 1
    pid=$(cat "$PID_FILE" 2>/dev/null || true)
    [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null
}

start_helper() {
    local i pid
    if ! command -v python3 >/dev/null 2>&1; then
        echo "ERROR: python3 is required for priv_helper" >&2
        return 1
    fi
    [[ -f "$HELPER_PY" && -f "$ACTION_SH" ]] || {
        echo "ERROR: priv_helper assets missing under $SERVER_DIR" >&2
        return 1
    }
    if is_running && [[ -S "$SOCK_FILE" ]]; then
        return 0
    fi
    stop_helper >/dev/null 2>&1 || true
    mkdir -p "$LOG_DIR" "$RUNTIME_DIR" 2>/dev/null || true
    if declare -F ugreen_prepare_app_permissions >/dev/null; then
        ugreen_prepare_app_permissions "$APP_ROOT" "$VAR_DIR" "$RUNTIME_DIR"
    fi
    nohup python3 "$HELPER_PY" \
        --socket "$SOCK_FILE" \
        --action-script "$ACTION_SH" \
        --pid-file "$PID_FILE" \
        --app-user "$(declare -F ugreen_app_user >/dev/null && ugreen_app_user || echo App.Native.UGreenLED)" \
        --app-group "$(declare -F ugreen_app_group >/dev/null && ugreen_app_group || echo App.Native.UGreenLED)" \
        </dev/null >>"${LOG_DIR}/priv-helper.log" 2>&1 &
    pid=$!
    for ((i = 0; i < 100; i++)); do
        if [[ -S "$SOCK_FILE" && -f "$PID_FILE" ]] && is_running; then
            return 0
        fi
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.05
    done
    kill "$pid" 2>/dev/null || true
    rm -f "$PID_FILE" "$SOCK_FILE" 2>/dev/null || true
    echo "ERROR: priv_helper failed to bind socket $SOCK_FILE" >&2
    if [[ -s "${LOG_DIR}/priv-helper.log" ]]; then
        tail -n 20 "${LOG_DIR}/priv-helper.log" >&2 || true
    fi
    return 1
}

stop_helper() {
    local pid="" i
    if [[ -f "$PID_FILE" ]]; then
        pid=$(cat "$PID_FILE" 2>/dev/null || true)
        if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
            kill "$pid" 2>/dev/null || true
            for ((i = 0; i < 40; i++)); do
                kill -0 "$pid" 2>/dev/null || break
                sleep 0.05
            done
            kill -0 "$pid" 2>/dev/null && kill -9 "$pid" 2>/dev/null || true
        fi
    fi
    rm -f "$PID_FILE" "$SOCK_FILE" 2>/dev/null || true
    return 0
}

case "${1:-}" in
    start) start_helper ;;
    stop) stop_helper ;;
    status) is_running && [[ -S "$SOCK_FILE" ]] ;;
    *) echo "Usage: $0 {start|stop|status}" >&2; exit 1 ;;
esac
