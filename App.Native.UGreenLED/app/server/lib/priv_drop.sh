#!/bin/bash
# Application privilege separation helpers for fnOS least-privilege execution.
# Web/UI/API processes drop privileges to the dedicated application user
# (default: App.Native.UGreenLED) while hardware daemons and the internal
# allowlisted Unix-socket helper stay isolated without external network ports.

if [[ "${UGREEN_PRIV_DROP_SH_LOADED:-}" == "1" ]]; then
    return 0
fi
UGREEN_PRIV_DROP_SH_LOADED=1

ugreen_app_user() {
    printf '%s\n' "${UGREEN_APP_USER:-App.Native.UGreenLED}"
}

ugreen_app_group() {
    printf '%s\n' "${UGREEN_APP_GROUP:-$(ugreen_app_user)}"
}

ugreen_app_user_exists() {
    local user
    user=$(ugreen_app_user)
    [[ -n "$user" && "$user" != "root" ]] || return 1
    id -u "$user" >/dev/null 2>&1
}

ugreen_app_uid() {
    local user
    user=$(ugreen_app_user)
    id -u "$user" 2>/dev/null
}

ugreen_app_gid() {
    local user group gid=""
    user=$(ugreen_app_user)
    group=$(ugreen_app_group)
    if command -v getent >/dev/null 2>&1; then
        gid=$(getent group "$group" 2>/dev/null | awk -F: 'NR==1 {print $3}')
    fi
    if [[ ! "$gid" =~ ^[0-9]+$ ]]; then
        gid=$(id -g "$user" 2>/dev/null || true)
    fi
    [[ "$gid" =~ ^[0-9]+$ ]] && printf '%s\n' "$gid"
}

_ugreen_realpath() {
    local p="$1" resolved=""
    if command -v readlink >/dev/null 2>&1; then
        resolved=$(readlink -f "$p" 2>/dev/null || true)
    fi
    printf '%s\n' "${resolved:-$p}"
}

# Prepare file and directory permissions so root hardware daemons and the
# non-root App.Native.UGreenLED web/API user share state safely (owner+group
# access, world denied on logs/settings/locks/IPC socket).
ugreen_prepare_app_permissions() {
    local app_root="${1:-${APP_ROOT:-}}"
    local var_dir="${2:-${VAR_DIR:-}}"
    local runtime_dir="${3:-${RUNTIME_DIR:-}}"
    local user group uid gid d f real_d real_var real_run

    [[ "$(id -u 2>/dev/null || echo 1)" -eq 0 ]] || return 0
    ugreen_app_user_exists || return 0

    user=$(ugreen_app_user)
    group=$(ugreen_app_group)
    uid=$(ugreen_app_uid) || return 0
    gid=$(ugreen_app_gid) || return 0

    # Ensure static UI assets, scripts, and lifecycle code are root-owned,
    # non-writable by non-root users (stripping Windows fnpack 0666/0777 bits),
    # and readable/traversable by the non-root app user. Resolve fnOS symlinks
    # (/var/apps/<app>/target -> /vol1/@appcenter/<app>) before recursing.
    if [[ -n "$app_root" && -d "$app_root" ]]; then
        for d in "$app_root" "${app_root}/target"; do
            [[ -d "$d" ]] || continue
            real_d=$(_ugreen_realpath "$d")
            chmod go-w,a+rX "$real_d" 2>/dev/null || true
        done
        for d in \
            "${app_root}/www" "${app_root}/target/www" \
            "${app_root}/ui" "${app_root}/target/ui" \
            "${app_root}/server" "${app_root}/target/server" \
            "${app_root}/cmd" "${app_root}/target/cmd" \
            "${app_root}/config" "${app_root}/target/config"; do
            [[ -d "$d" ]] || continue
            real_d=$(_ugreen_realpath "$d")
            chown -RH 0:0 "$real_d" 2>/dev/null || true
            chmod -R go-w,a+rX "$real_d" 2>/dev/null || true
        done
        for f in \
            "${app_root}/manifest" "${app_root}/target/manifest" \
            "${app_root}/README.md" "${app_root}/target/README.md" \
            "${app_root}/LICENSE" "${app_root}/target/LICENSE"; do
            if [[ -f "$f" && ! -L "$f" ]]; then
                chown 0:0 "$f" 2>/dev/null || true
                chmod 0644 "$f" 2>/dev/null || true
            fi
        done
    fi

    if [[ -n "$var_dir" ]]; then
        mkdir -p "$var_dir" "${var_dir}/log" 2>/dev/null || true
        real_var=$(_ugreen_realpath "$var_dir")
        # Resolve fnOS var symlinks (/var/apps/<app>/var -> /vol1/@appdata/...)
        # so chgrp -RH updates the real directory tree instead of the symlink.
        chgrp -RH "$gid" "$real_var" 2>/dev/null || true
        chmod 2770 "$real_var" "${real_var}/log" 2>/dev/null || true
        for f in "${real_var}/settings.conf" "${real_var}/fan-curve.conf"; do
            if [[ -f "$f" && ! -L "$f" ]]; then
                chgrp "$gid" "$f" 2>/dev/null || true
                chmod 0660 "$f" 2>/dev/null || true
            fi
        done
        for f in "${real_var}/log/"*; do
            if [[ -f "$f" && ! -L "$f" ]]; then
                chgrp "$gid" "$f" 2>/dev/null || true
                chmod 0660 "$f" 2>/dev/null || true
            fi
        done
    fi

    if [[ -n "$runtime_dir" ]]; then
        mkdir -p "$runtime_dir" "${runtime_dir}/web" "${runtime_dir}/led_cache" "${runtime_dir}/disk_io" "${runtime_dir}/log-rate" 2>/dev/null || true
        real_run=$(_ugreen_realpath "$runtime_dir")
        chown "0:${gid}" "$real_run" 2>/dev/null || chgrp "$gid" "$real_run" 2>/dev/null || true
        # Sticky + setgid + group-write: non-root app user can create/update/unlink
        # its own runtime files, while root-owned sockets and daemon PID files stay
        # protected from unlinking by non-root processes.
        chmod 3775 "$real_run" 2>/dev/null || true
        if [[ -d "${real_run}/web" && ! -L "${real_run}/web" ]]; then
            chown "${uid}:${gid}" "${real_run}/web" 2>/dev/null || true
            chmod 2750 "${real_run}/web" 2>/dev/null || true
        fi
        for d in "${real_run}/led_cache" "${real_run}/disk_io" "${real_run}/log-rate"; do
            if [[ -d "$d" && ! -L "$d" ]]; then
                chgrp -RH "$gid" "$d" 2>/dev/null || true
                chmod 2770 "$d" 2>/dev/null || true
            fi
        done
        for f in \
            "${real_run}/disk_status.tsv" \
            "${real_run}/net_status.tsv" \
            "${real_run}/fan-telemetry.tsv" \
            "${real_run}/fan-curve.state"; do
            if [[ -f "$f" && ! -L "$f" ]]; then
                chgrp "$gid" "$f" 2>/dev/null || true
                chmod 0664 "$f" 2>/dev/null || true
            fi
        done
        for f in \
            "${real_run}/update_check.cache" \
            "${real_run}/github_readme.cache" \
            "${real_run}/web-server.pid" \
            "${real_run}/web/web-server.pid"; do
            if [[ -f "$f" && ! -L "$f" ]]; then
                chown "${uid}:${gid}" "$f" 2>/dev/null || true
                chmod 0664 "$f" 2>/dev/null || true
            fi
        done
        if [[ -S "${real_run}/priv-helper.sock" ]]; then
            chown "0:${gid}" "${real_run}/priv-helper.sock" 2>/dev/null || true
            chmod 0660 "${real_run}/priv-helper.sock" 2>/dev/null || true
        fi
    fi

    return 0
}

# Exec a command as the dedicated non-root application user when currently root.
# Preserves stdin/stdout/stderr and CGI/application environment variables.
ugreen_exec_as_app_user() {
    local user group uid gid target_home setpriv_bin="" python3_bin="" runuser_bin=""

    if [[ "${UGREEN_DISABLE_PRIV_DROP:-0}" == "1" ]] || [[ "$(id -u 2>/dev/null || echo 1)" -ne 0 ]]; then
        exec "$@"
    fi

    if ! ugreen_app_user_exists; then
        if [[ "${UGREEN_REQUIRE_APP_USER:-0}" == "1" ]]; then
            echo "ERROR: required non-root app user $(ugreen_app_user) does not exist" >&2
            exit 126
        fi
        exec "$@"
    fi

    user=$(ugreen_app_user)
    group=$(ugreen_app_group)
    uid=$(ugreen_app_uid) || exit 126
    gid=$(ugreen_app_gid) || exit 126
    target_home=$(_ugreen_realpath "${VAR_DIR:-/tmp}")

    umask 0007 2>/dev/null || true
    export HOME="$target_home" USER="$user" LOGNAME="$user" UGREEN_PRIV_DROPPED=1

    setpriv_bin=$(command -v setpriv 2>/dev/null || true)
    [[ -z "$setpriv_bin" && -x /usr/bin/setpriv ]] && setpriv_bin="/usr/bin/setpriv"
    python3_bin=$(command -v python3 2>/dev/null || true)
    [[ -z "$python3_bin" && -x /usr/bin/python3 ]] && python3_bin="/usr/bin/python3"
    runuser_bin=$(command -v runuser 2>/dev/null || true)
    [[ -z "$runuser_bin" && -x /usr/sbin/runuser ]] && runuser_bin="/usr/sbin/runuser"

    if [[ -n "$setpriv_bin" ]]; then
        exec "$setpriv_bin" --reuid="$user" --regid="$gid" --init-groups -- "$@"
    elif [[ -n "$python3_bin" ]]; then
        exec "$python3_bin" -c 'import os,sys; g=int(sys.argv[1]); u=int(sys.argv[2]); n=sys.argv[3]; os.initgroups(n,g); os.setgid(g); os.setuid(u); os.execvp(sys.argv[4], sys.argv[4:])' \
            "$gid" "$uid" "$user" "$@"
    elif [[ -n "$runuser_bin" ]]; then
        exec "$runuser_bin" -m -u "$user" -g "$group" -- "$@"
    fi

    echo "ERROR: no privilege-drop mechanism (setpriv/python3/runuser) available" >&2
    exit 126
}
