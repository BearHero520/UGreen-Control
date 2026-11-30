#!/bin/bash
# 应用适配层只保存显示与配置所需的机型信息。硬件识别、LED 布局、盘位
# 映射和写入保护由随包的 UGREEN-NAS-Hardware 程序负责。

UGREEN_CLI_RELEASE="local-mcu-resilience-20261129-n76-batch"

hardware_detected_product_name() {
    local product="${UGREEN_PRODUCT_NAME:-}" file
    if [[ -z "$product" ]]; then
        for file in /sys/class/dmi/id/product_name /sys/devices/virtual/dmi/id/product_name; do
            if [[ -r "$file" ]]; then
                product=$(<"$file")
                [[ -n "$product" ]] && break
            fi
        done
    fi
    if [[ -z "$product" ]] && command -v dmidecode >/dev/null 2>&1; then
        product=$(dmidecode --string system-product-name 2>/dev/null || true)
    fi
    product="${product//$'\r'/}"
    product="${product//$'\n'/}"
    printf '%s\n' "$product"
}

hardware_detected_product_version() {
    local version="${UGREEN_PRODUCT_VERSION:-}" file
    if [[ -z "$version" ]]; then
        for file in /sys/class/dmi/id/product_version /sys/devices/virtual/dmi/id/product_version; do
            if [[ -r "$file" ]]; then version=$(<"$file"); [[ -n "$version" ]] && break; fi
        done
    fi
    version="${version//$'\r'/}"
    version="${version//$'\n'/}"
    printf '%s\n' "$version"
}

hardware_profile_from_name() {
    local normalized="${1^^}"
    case "$normalized" in
        *DH2600*|*DH26*) echo "dh2600" ;;
        *DH2300*|*DH21*|*DH23*) echo "dh2300" ;;
        *DH4300*PLUS*|*DH43*) echo "dh4300_plus" ;;
        *IDX6021*|*IDX602*) echo "idx6021" ;;
        *IDX6011*PRO*) echo "idx6011_pro" ;;
        *IDX6011*) echo "idx6011" ;;
        *IDX6012*) echo "idx6012" ;;
        *DXP480T*) echo "dxp480t_plus" ;;
        *DXP2800*GT*) echo "dxp2800_gt" ;;
        *DXP2800S*) echo "dxp2800s" ;;
        *DXP2800*|*DXP28*) echo "dxp2800" ;;
        *DXP4900*|*DXP49*) echo "dxp4900" ;;
        *DXP4800*GT*) echo "dxp4800_gt" ;;
        *DXP4800S*) echo "dxp4800s" ;;
        *DXP4800*PLUS*) echo "dxp4800_plus" ;;
        *DXP4800*PRO*) echo "dxp4800_pro" ;;
        *DXP4800*|*DXP48*) echo "dxp4800" ;;
        *DXP6800*|*DXP68*|*IDX60*) echo "dxp6800" ;;
        *DXP8800*|*DXP88*) echo "dxp8800" ;;
        *DX4700*|*DX47*) echo "dx4700" ;;
        *DX4600*|*DX46*) echo "dx4600" ;;
        *) echo "unknown" ;;
    esac
}

hardware_profile_from_dmi() {
    local product vendor pver
    product=$(hardware_detected_product_name)
    vendor="${UGREEN_SYS_VENDOR:-}"
    if [[ -z "$vendor" && -r /sys/class/dmi/id/sys_vendor ]]; then
        vendor=$(</sys/class/dmi/id/sys_vendor)
        vendor="${vendor//$'\r'/}"
        vendor="${vendor//$'\n'/}"
    fi
    pver=$(hardware_detected_product_version)
    if [[ "$product" == "Default string" && "${vendor^^}" == "UGREEN" &&
          "$pver" =~ ^iDX6011_iDX6012[[:space:]]+V3\.[0-9]+([[:space:]]+[0-9]{6})?$ ]]; then
        echo "idx6012"
    else
        hardware_profile_from_name "$product"
    fi
}

_HW_UPSTREAM_CACHE_KEY=""
_HW_UPSTREAM_CACHE_VAL=""

hardware_upstream_model() {
    local binary directory model default_server="" cache_key
    [[ -z "${UGREEN_PRODUCT_NAME:-}" ]] || return 1
    cache_key="${UGREENCTL_BINARY:-}|${UGREENCTL_PLUGIN_DIR:-}|${SERVER_DIR:-}|${APP_ROOT:-}"
    if [[ -n "$_HW_UPSTREAM_CACHE_VAL" && "$_HW_UPSTREAM_CACHE_KEY" == "$cache_key" ]]; then
        [[ "$_HW_UPSTREAM_CACHE_VAL" == "__none__" ]] && return 1
        printf '%s\n' "$_HW_UPSTREAM_CACHE_VAL"
        return 0
    fi
    default_server=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." 2>/dev/null && pwd || true)
    for binary in \
        "${UGREENCTL_BINARY:-}" \
        "${SERVER_DIR:-$default_server}/bin/ugreenctl" \
        "${APP_ROOT:-}/target/server/bin/ugreenctl"; do
        [[ -n "$binary" && -x "$binary" ]] || continue
        for directory in \
            "${UGREENCTL_PLUGIN_DIR:-}" \
            "${SERVER_DIR:-$default_server}/lib/ugreenctl/models" \
            "${APP_ROOT:-}/target/server/lib/ugreenctl/models"; do
            [[ -n "$directory" && -r "$directory" ]] || continue
            model=$("$binary" --plugin-dir "$directory" model 2>/dev/null) || continue
            [[ "$model" =~ ^[a-z0-9_+-]+$ ]] || continue
            _HW_UPSTREAM_CACHE_KEY="$cache_key"
            _HW_UPSTREAM_CACHE_VAL="$model"
            printf '%s\n' "$model"
            return 0
        done
    done
    _HW_UPSTREAM_CACHE_KEY="$cache_key"
    _HW_UPSTREAM_CACHE_VAL="__none__"
    return 1
}

hardware_profile_key() {
    local override="auto"
    if declare -F settings_get >/dev/null && [[ -n "${SETTINGS_FILE:-}" ]]; then
        override=$(settings_get "$SETTINGS_FILE" hardware profile "auto")
    fi
    case "$override" in
        dh2600|dh2300|dh4300_plus|dx4600|dx4700|dxp2800|dxp2800s|dxp2800_gt|dxp4800|dxp4800_plus|dxp4800_pro|dxp4800s|dxp4800_gt|dxp4900|dxp6800|dxp8800|dxp480t_plus|idx6011|idx6011_pro|idx6012|idx6021)
            echo "$override"
            ;;
        *)
            local upstream_model product
            upstream_model=$(hardware_upstream_model 2>/dev/null || true)
            case "$upstream_model" in
                dxp4800plus)
                    product=$(hardware_detected_product_name)
                    if [[ "${product^^}" == *PRO* ]]; then echo dxp4800_pro; else echo dxp4800_plus; fi
                    ;;
                dxp480tplus) echo dxp480t_plus ;;
                dxp4800gt) echo dxp4800_gt ;;
                dxp6800pro|dxp6800plus|dxp6800s|dxp6800ultra) echo dxp6800 ;;
                dxp8800pro|dxp8800plus|dxp8800s|dxp8800ultra) echo dxp8800 ;;
                ""|unknown) hardware_profile_from_dmi ;;
                *) echo "$upstream_model" ;;
            esac
            ;;
    esac
}

hardware_profile_display_name() {
    case "${1:-$(hardware_profile_key)}" in
        dh2600) echo "UGREEN DH2600" ;;
        dh2300) echo "UGREEN DH2300" ;;
        dh4300_plus) echo "UGREEN DH4300 Plus" ;;
        dx4600)
            case "$(hardware_detected_product_name)" in
                "DX4600"|"UGREEN DX4600") echo "UGREEN DX4600" ;;
                "DX4600+"|"UGREEN DX4600+") echo "UGREEN DX4600+" ;;
                "DX4600 Pro"|"UGREEN DX4600 Pro") echo "UGREEN DX4600 Pro" ;;
                *) echo "UGREEN DX4600 / DX4600+ / DX4600 Pro" ;;
            esac
            ;;
        dx4700)
            case "$(hardware_detected_product_name)" in
                "DX4700"|"UGREEN DX4700") echo "UGREEN DX4700" ;;
                *) echo "UGREEN DX4700+" ;;
            esac
            ;;
        dxp2800) echo "UGREEN DXP2800" ;;
        dxp2800s) echo "UGREEN DXP2800S" ;;
        dxp2800_gt) echo "UGREEN DXP2800 GT" ;;
        dxp4800) echo "UGREEN DXP4800" ;;
        dxp4800_plus) echo "UGREEN DXP4800 Plus" ;;
        dxp4800_pro) echo "UGREEN DXP4800 Pro" ;;
        dxp4800s) echo "UGREEN DXP4800S" ;;
        dxp4800_gt) echo "UGREEN DXP4800 GT" ;;
        dxp4900) echo "UGREEN DXP4900" ;;
        dxp6800)
            case "$(hardware_detected_product_name)" in
                "DXP6800"|"UGREEN DXP6800") echo "UGREEN DXP6800" ;;
                "DXP6800S"|"UGREEN DXP6800S") echo "UGREEN DXP6800S" ;;
                "DXP6800 Plus"|"UGREEN DXP6800 Plus") echo "UGREEN DXP6800 Plus" ;;
                "DXP6800 Ultra"|"UGREEN DXP6800 Ultra") echo "UGREEN DXP6800 Ultra" ;;
                *) echo "UGREEN DXP6800 Pro" ;;
            esac
            ;;
        dxp8800)
            case "$(hardware_detected_product_name)" in
                "DXP8800"|"UGREEN DXP8800") echo "UGREEN DXP8800" ;;
                "DXP8800S"|"UGREEN DXP8800S") echo "UGREEN DXP8800S" ;;
                "DXP8800 Plus"|"UGREEN DXP8800 Plus") echo "UGREEN DXP8800 Plus" ;;
                "DXP8800 Pro"|"UGREEN DXP8800 Pro") echo "UGREEN DXP8800 Pro" ;;
                "DXP8800 Ultra"|"UGREEN DXP8800 Ultra") echo "UGREEN DXP8800 Ultra" ;;
                *) echo "UGREEN DXP8800 系列" ;;
            esac
            ;;
        dxp480t_plus) echo "UGREEN DXP480T / DXP480T Plus" ;;
        idx6011) echo "UGREEN iDX6011" ;;
        idx6011_pro) echo "UGREEN iDX6011 Pro" ;;
        idx6012) echo "UGREEN iDX6012" ;;
        idx6021) echo "UGREEN iDX6021" ;;
        *) echo "未知机型" ;;
    esac
}

hardware_support_level() {
    case "${1:-$(hardware_profile_key)}" in
        dh2600|dh2300|dh4300_plus|dx4600|dx4700|dxp2800|dxp2800s|dxp4800|dxp4800_plus|dxp4900|dxp6800|dxp8800) echo "experimental" ;;
        dxp4800s|dxp4800_gt|idx6011|idx6011_pro|idx6012|idx6021) echo "experimental" ;;
        dxp2800_gt|dxp4800_pro) echo "unverified" ;;
        dxp480t_plus) echo "limited" ;;
        *) echo "unknown" ;;
    esac
}

hardware_write_protocol() {
    echo "upstream-managed"
}

hardware_disk_count() {
    case "${1:-$(hardware_profile_key)}" in
        dh2600|dh2300|dxp2800|dxp2800s|dxp2800_gt) echo 2 ;;
        dh4300_plus|dx4600|dx4700|dxp4800|dxp4800_plus|dxp4800_pro|dxp4800s|dxp4800_gt|dxp4900) echo 4 ;;
        dxp6800|idx6011|idx6011_pro|idx6012|idx6021) echo 6 ;;
        dxp8800) echo 8 ;;
        dxp480t_plus) echo 0 ;;
        *) echo "" ;;
    esac
}

hardware_netdev_count() {
    case "${1:-$(hardware_profile_key)}" in
        dh2600|dxp480t_plus) echo 0 ;;
        idx6011_pro|idx6021) echo 2 ;;
        *) echo 1 ;;
    esac
}

hardware_driver_supported() {
    [[ "${1:-$(hardware_profile_key)}" != "dxp480t_plus" ]]
}

hardware_power26_controller() {
    [[ "${1:-$(hardware_profile_key)}" == "dxp480t_plus" ]]
}

# N76 profiles need one read-only CLI preflight before the daemon starts its
# normal state loop. The CLI remains the only hardware access path.
hardware_led_probe_target() {
    case "${1:-$(hardware_profile_key)}" in
        dh2600|dxp480t_plus) echo "power" ;;
        *) echo "" ;;
    esac
}

# The official N76 LED drivers (DH2600 and DXP480T Plus) attach to the Intel
# I801 SMBus and accept only 0x31 or 0x26. These helpers expose read-only
# adapter metadata to the application adapter. All identity checks and I2C
# transactions remain in the bundled ugreen_leds_cli/ugreenctl implementation.
hardware_n76_direct_supported() {
    case "${1:-$(hardware_profile_key)}" in
        dh2600|dxp480t_plus) return 0 ;;
        *) return 1 ;;
    esac
}

hardware_n76_direct_enabled() {
    hardware_n76_direct_supported "${1:-$(hardware_profile_key)}" || return 1
    if declare -F settings_get >/dev/null && [[ -n "${SETTINGS_FILE:-}" ]]; then
        [[ "$(settings_get "$SETTINGS_FILE" hardware n76_direct auto)" != "off" ]]
    fi
}

hardware_n76_direct_bus_candidates() {
    local override path name bus matches
    override="${UGREEN_N76_BUS_CANDIDATES:-}"
    if [[ -n "$override" ]]; then
        tr ', ' '\n' <<< "$override"
        return 0
    fi
    matches=$(for path in /sys/class/i2c-adapter/i2c-* /sys/class/i2c-dev/i2c-*; do
        [[ -r "$path/name" ]] || continue
        name=$(<"$path/name")
        [[ "$name" == SMBus\ I801\ adapter* ]] || continue
        bus=${path##*/i2c-}
        [[ "$bus" =~ ^[0-9]+$ ]] && printf '%s\n' "$bus"
    done | sort -n -u)
    if [[ -n "$matches" ]]; then
        printf '%s\n' "$matches"
        return 0
    fi

    # The DXP480T Plus firmware exposes the Intel I801 controller as bus 0 on
    # kernels where the adapter's name node is not populated.  The bundled
    # CLI still performs the model, chip identity, lock, and readback checks,
    # so this only supplies the missing adapter number to its direct probe.
    if [[ "${1:-$(hardware_profile_key)}" == dxp480t_plus ]]; then
        printf '%s\n' 0
    fi
}

hardware_n76_direct_address_candidates() {
    printf '%s\n' 0x31 0x26
}

hardware_hctl_profile() {
    echo "upstream-managed"
}

# Exact LED channel names and physical mappings belong to the upstream CLI.
# Keep this adapter identity-preserving so the app cannot create a second
# hardware mapping table.
hardware_cli_led_name() {
    printf '%s\n' "${1:-}"
}

hardware_network_leds() {
    local count i
    count=$(hardware_netdev_count)
    for ((i = 1; i <= count; i++)); do
        if ((i == 1)); then echo "netdev"; else echo "netdev${i}"; fi
    done
}

hardware_profile_options() {
    cat <<'EOF'
auto|自动识别
dh2600|UGREEN DH2600（实验性）
dx4600|UGREEN DX4600 Pro
dx4700|UGREEN DX4700+
dxp2800|UGREEN DXP2800
dxp2800_gt|UGREEN DXP2800 GT（待验证）
dxp4800|UGREEN DXP4800
dxp4800_plus|UGREEN DXP4800 Plus
dxp4800_pro|UGREEN DXP4800 Pro（待验证）
dxp4800s|UGREEN DXP4800S（BIOS 控制固件逆向）
dxp4800_gt|UGREEN DXP4800 GT（实验性）
dxp6800|UGREEN DXP6800 Pro
dxp8800|UGREEN DXP8800 Plus
dxp480t_plus|UGREEN DXP480T / DXP480T Plus（仅电源灯）
idx6011|UGREEN iDX6011（实验性）
idx6011_pro|UGREEN iDX6011 Pro（实验性）
idx6012|UGREEN iDX6012（实验性）
EOF
}
