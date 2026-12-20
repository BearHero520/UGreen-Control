#!/bin/bash
# fnOS 安装后 server 可能在 $APP_ROOT/server 或 $APP_ROOT/target/server

ugreen_resolve_runtime() {
    APP_NAME="${APP_NAME:-App.Native.UGreenLED}"
    local primary="${UGREEN_RUNTIME_DIR:-${RUNTIME_DIR:-/run/${APP_NAME}}}"
    local fallback="${TMPDIR:-/tmp}/${APP_NAME}"
    local app_user app_group gid=""

    if [[ -d "$primary" ]] || mkdir -p "$primary" 2>/dev/null; then
        RUNTIME_DIR="$primary"
    else
        mkdir -p "$fallback" 2>/dev/null || return 1
        RUNTIME_DIR="$fallback"
    fi

    # Never downgrade $RUNTIME_DIR back to 0755: non-root web_server.py and CGI
    # workers need group write access to create PID/cache files while the sticky
    # bit prevents unlinking root-owned sockets or daemon PID files.
    if [[ "$(id -u 2>/dev/null || echo 1)" -eq 0 ]]; then
        app_user="${UGREEN_APP_USER:-App.Native.UGreenLED}"
        app_group="${UGREEN_APP_GROUP:-$app_user}"
        if command -v getent >/dev/null 2>&1; then
            gid=$(getent group "$app_group" 2>/dev/null | awk -F: 'NR==1 {print $3}')
        fi
        if [[ ! "$gid" =~ ^[0-9]+$ && -n "$app_user" && "$app_user" != "root" ]]; then
            gid=$(id -g "$app_user" 2>/dev/null || true)
        fi
        if [[ "$gid" =~ ^[0-9]+$ ]]; then
            chgrp "$gid" "$RUNTIME_DIR" 2>/dev/null || true
            chmod 3775 "$RUNTIME_DIR" 2>/dev/null || true
        else
            chmod u+rwx,go+rx "$RUNTIME_DIR" 2>/dev/null || true
        fi
    fi
    export RUNTIME_DIR
}

ugreen_resolve_paths() {
    APP_NAME="${APP_NAME:-App.Native.UGreenLED}"
    APP_ROOT="${TRIM_APPDEST:-${APP_ROOT:-/var/apps/${APP_NAME}}}"
    VAR_DIR="${TRIM_PKGVAR:-${VAR_DIR:-${APP_ROOT}/var}}"

    SERVER_DIR=""
    for d in "${APP_ROOT}/server" "${APP_ROOT}/target/server"; do
        if [[ -f "${d}/led_daemon.sh" ]]; then
            SERVER_DIR="$d"
            break
        fi
    done
    SERVER_DIR="${SERVER_DIR:-${APP_ROOT}/server}"

    WWW_DIR=""
    for d in "${APP_ROOT}/www" "${APP_ROOT}/target/www"; do
        if [[ -f "${d}/index.html" ]]; then
            WWW_DIR="$d"
            break
        fi
    done
    WWW_DIR="${WWW_DIR:-${APP_ROOT}/www}"

    UGREEN_CLI="${UGREEN_CLI_OVERRIDE:-}"
    if [[ -z "$UGREEN_CLI" ]]; then
        for c in \
            "${SERVER_DIR}/bin/ugreen_leds_cli" \
            "${APP_ROOT}/target/server/bin/ugreen_leds_cli"; do
            if [[ -x "$c" ]]; then
                UGREEN_CLI="$c"
                break
            fi
        done
    fi

    LIB_DIR="${SERVER_DIR}/lib"
    ugreen_resolve_runtime || return 1
    export APP_NAME APP_ROOT VAR_DIR RUNTIME_DIR SERVER_DIR WWW_DIR UGREEN_CLI LIB_DIR
    export TARGET="${APP_ROOT}"
}
