#!/bin/bash
# Lifecycle wrapper for the non-root HTTP page & API listener (127.0.0.1:5088).
umask 0007

APP_NAME="App.Native.UGreenLED"
APP_ROOT="${TRIM_APPDEST:-${APP_ROOT:-/var/apps/${APP_NAME}}}"
VAR_DIR="${TRIM_PKGVAR:-${VAR_DIR:-${APP_ROOT}/var}}"

SERVER_DIR="${SERVER_DIR:-}"
if [[ -z "$SERVER_DIR" ]]; then
    for d in "${APP_ROOT}/server" "${APP_ROOT}/target/server"; do
        [[ -f "${d}/web_server.py" ]] && SERVER_DIR="$d" && break
    done
fi
SERVER_DIR="${SERVER_DIR:-${APP_ROOT}/server}"
LIB_DIR="${SERVER_DIR}/lib"
LOG_DIR="${LOG_DIR:-${VAR_DIR}/log}"

WWW_DIR=""
for d in "${APP_ROOT}/www" "${APP_ROOT}/target/www"; do
    [[ -f "${d}/index.html" ]] && WWW_DIR="$d" && break
done
WWW_DIR="${WWW_DIR:-${APP_ROOT}/www}"

API_CGI=""
for f in "${APP_ROOT}/ui/api.cgi" "${APP_ROOT}/target/ui/api.cgi"; do
    [[ -f "$f" ]] && API_CGI="$f" && break
done
API_CGI="${API_CGI:-${APP_ROOT}/ui/api.cgi}"

export APP_NAME APP_ROOT VAR_DIR SERVER_DIR LIB_DIR LOG_DIR TARGET="${APP_ROOT}"

source "${LIB_DIR}/app_paths.sh" 2>/dev/null && ugreen_resolve_runtime || exit 1
if [[ -f "${LIB_DIR}/priv_drop.sh" ]]; then
    source "${LIB_DIR}/priv_drop.sh" 2>/dev/null || true
fi

PID_FILE="${WEB_SERVER_PID_FILE:-${RUNTIME_DIR}/web/web-server.pid}"
LEGACY_PID_FILE="${RUNTIME_DIR}/web-server.pid"
WEB_HOST="${UGREEN_WEB_HOST:-127.0.0.1}"
WEB_PORT="${UGREEN_WEB_PORT:-5088}"
WEB_PY="${SERVER_DIR}/web_server.py"
WEB_LOG="${LOG_DIR}/web-server.log"

is_running() {
    local pid=""
    [[ -f "$PID_FILE" ]] || return 1
    pid=$(cat "$PID_FILE" 2>/dev/null || true)
    [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null
}

web_healthz_ok() {
    python3 - "$WEB_HOST" "$WEB_PORT" <<'PY' >/dev/null 2>&1
import http.client
import json
import sys

host = sys.argv[1]
if host in ("", "0.0.0.0", "::"):
    host = "127.0.0.1"
port = int(sys.argv[2])
conn = http.client.HTTPConnection(host, port, timeout=1.5)
try:
    conn.request("GET", "/healthz")
    resp = conn.getresponse()
    body = json.loads(resp.read().decode("utf-8"))
    sys.exit(0 if resp.status == 200 and body.get("ok") is True else 1)
except Exception:
    sys.exit(1)
finally:
    conn.close()
PY
}

stop_pid_file() {
    local target_pid_file="$1" pid="" i
    if [[ -f "$target_pid_file" ]]; then
        pid=$(cat "$target_pid_file" 2>/dev/null || true)
        if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
            kill "$pid" 2>/dev/null || true
            for ((i = 0; i < 40; i++)); do
                kill -0 "$pid" 2>/dev/null || break
                sleep 0.05
            done
            kill -0 "$pid" 2>/dev/null && kill -9 "$pid" 2>/dev/null || true
        fi
    fi
    rm -f "$target_pid_file" 2>/dev/null || true
}

start_web() {
    local i pid app_user app_group pid_dir pid_dir_real run_dir_real uid gid
    if ! command -v python3 >/dev/null 2>&1; then
        echo "ERROR: python3 is required for web_server" >&2
        return 1
    fi
    [[ -f "$WEB_PY" && -d "$WWW_DIR" && -f "$API_CGI" ]] || {
        echo "ERROR: web_server assets missing (www=$WWW_DIR api=$API_CGI)" >&2
        return 1
    }
    if is_running && web_healthz_ok; then
        return 0
    fi
    stop_web >/dev/null 2>&1 || true

    pid_dir=$(dirname "$PID_FILE")
    mkdir -p "$LOG_DIR" "$RUNTIME_DIR" "$pid_dir" 2>/dev/null || true
    if declare -F ugreen_prepare_app_permissions >/dev/null; then
        ugreen_prepare_app_permissions "$APP_ROOT" "$VAR_DIR" "$RUNTIME_DIR"
    fi

    app_user=$(declare -F ugreen_app_user >/dev/null && ugreen_app_user || echo App.Native.UGreenLED)
    app_group=$(declare -F ugreen_app_group >/dev/null && ugreen_app_group || echo App.Native.UGreenLED)

    if [[ "$(id -u 2>/dev/null || echo 1)" -eq 0 ]] && declare -F ugreen_app_user_exists >/dev/null && ugreen_app_user_exists; then
        uid=$(ugreen_app_uid 2>/dev/null || true)
        gid=$(ugreen_app_gid 2>/dev/null || true)
        pid_dir_real=$(readlink -f "$pid_dir" 2>/dev/null || printf '%s' "$pid_dir")
        run_dir_real=$(readlink -f "$RUNTIME_DIR" 2>/dev/null || printf '%s' "$RUNTIME_DIR")
        if [[ "$uid" =~ ^[0-9]+$ && "$gid" =~ ^[0-9]+$ ]]; then
            if [[ "$pid_dir_real" == "${run_dir_real}/"* && -d "$pid_dir_real" && ! -L "$pid_dir_real" ]]; then
                chown "${uid}:${gid}" "$pid_dir_real" 2>/dev/null || true
                chmod 2750 "$pid_dir_real" 2>/dev/null || true
            fi
            touch "$WEB_LOG" 2>/dev/null || true
            chgrp "$gid" "$WEB_LOG" 2>/dev/null || true
            chmod 0660 "$WEB_LOG" 2>/dev/null || true
        fi
    fi

    rm -f "$PID_FILE" 2>/dev/null || true
    [[ "$LEGACY_PID_FILE" != "$PID_FILE" ]] && rm -f "$LEGACY_PID_FILE" 2>/dev/null || true

    # Launch in a background subshell that drops privileges via exec before socket bind
    # so $! is the real non-root web_server.py process without an extra wrapper shell.
    (
        trap '' HUP
        if declare -F ugreen_exec_as_app_user >/dev/null; then
            ugreen_exec_as_app_user python3 "$WEB_PY" \
                --host "$WEB_HOST" \
                --port "$WEB_PORT" \
                --www-dir "$WWW_DIR" \
                --api-cgi "$API_CGI" \
                --var-dir "$VAR_DIR" \
                --runtime-dir "$RUNTIME_DIR" \
                --pid-file "$PID_FILE" \
                --app-user "$app_user" \
                --app-group "$app_group"
        else
            exec python3 "$WEB_PY" \
                --host "$WEB_HOST" \
                --port "$WEB_PORT" \
                --www-dir "$WWW_DIR" \
                --api-cgi "$API_CGI" \
                --var-dir "$VAR_DIR" \
                --runtime-dir "$RUNTIME_DIR" \
                --pid-file "$PID_FILE" \
                --app-user "$app_user" \
                --app-group "$app_group"
        fi
    ) </dev/null >>"$WEB_LOG" 2>&1 &
    pid=$!

    for ((i = 0; i < 100; i++)); do
        if [[ -f "$PID_FILE" ]] && is_running && web_healthz_ok; then
            return 0
        fi
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.05
    done
    kill "$pid" 2>/dev/null || true
    stop_pid_file "$PID_FILE"
    echo "ERROR: web_server failed to start on ${WEB_HOST}:${WEB_PORT}" >&2
    if [[ -s "$WEB_LOG" ]]; then
        tail -n 20 "$WEB_LOG" >&2 || true
    fi
    return 1
}

stop_web() {
    stop_pid_file "$PID_FILE"
    if [[ "$LEGACY_PID_FILE" != "$PID_FILE" ]]; then
        stop_pid_file "$LEGACY_PID_FILE"
    fi
    return 0
}

case "${1:-}" in
    start) start_web ;;
    stop) stop_web ;;
    status) is_running ;;
    *) echo "Usage: $0 {start|stop|status}" >&2; exit 1 ;;
esac
