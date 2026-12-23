#!/bin/bash
# BIOS/Super I/O control is provided by the bundled UGREEN-NAS-Hardware
# ugreenctl CLI.  Keep this file as the app-facing adapter: it preserves the
# HTTP API, while the upstream project owns
# the model plugins, register maps, DMI matching and hardware safeguards.

BIOS_UGREENCTL="${BIOS_UGREENCTL:-}"
BIOS_UGREENCTL_PLUGIN_DIR="${BIOS_UGREENCTL_PLUGIN_DIR:-}"
BIOS_UGREENCTL_FAND="${BIOS_UGREENCTL_FAND:-}"
BIOS_IT8613_ID=34323 # 0x8613; verified by the upstream model plugin.

BIOS_LAST_ERROR=""
BIOS_FAN_ERROR=""
BIOS_STARTUP_ERROR=""
BIOS_WOL_ERROR=""
BIOS_SUPPORTED=false
BIOS_AVAILABLE=false
BIOS_STARTUP_AVAILABLE=false
BIOS_WOL_AVAILABLE=false
BIOS_BACKEND="unavailable"
BIOS_MODEL="unknown"
BIOS_EXPERIMENTAL=false
BIOS_MIN_PWM=40
BIOS_FAN_WRITE_TARGET="sys"
BIOS_PRODUCT_NAME=""
BIOS_CHIP_ID=""
BIOS_REVISION=0
BIOS_CPU_PWM=-1
BIOS_SYS_PWM=-1
BIOS_SYS2_PWM=-1
BIOS_CPU_RPM=0
BIOS_SYS_RPM=0
BIOS_SYS2_RPM=0
BIOS_CPU_CELSIUS=-1
BIOS_CPU_PEAK_CELSIUS=-1
BIOS_HDD_CELSIUS=-1
BIOS_SSD_CELSIUS=-1
BIOS_THERMAL_ERROR=""
BIOS_CPU_MANUAL=false
BIOS_SYS_MANUAL=false
BIOS_SYS2_MANUAL=false
BIOS_STARTUP_POLICY="unknown"
BIOS_WOL_POLICY="unknown"
BIOS_RTC_WAKE_EPOCH=0
BIOS_POWER_SCHEDULE_ENABLED=false
BIOS_POWER_SCHEDULE_DAYS=""
BIOS_POWER_SCHEDULE_WAKE_TIME=""
BIOS_POWER_SCHEDULE_SHUTDOWN_TIME=""
BIOS_POWER_SCHEDULE_AVAILABLE=false
BIOS_POWER_SCHEDULE_ERROR=""
BIOS_CPU_FAN_PRESENT=true
BIOS_FAN_MODE_WRITABLE=false
BIOS_PWM_READABLE=true
BIOS_WRITE_CONFIRMATION_REQUIRED=false
BIOS_DIRECT_FAN_FALLBACK=false

_bios_log_debug() {
    if declare -F ugreen_log_debug >/dev/null; then ugreen_log_debug "$@"; fi
    return 0
}

_bios_log_info() {
    if declare -F ugreen_log_info >/dev/null; then ugreen_log_info "$@"; fi
    return 0
}

_bios_log_error() {
    if declare -F ugreen_log_error >/dev/null; then ugreen_log_error "$@"; fi
    return 0
}

_bios_normalize_model_id() {
    local raw="${1:-}" product
    case "$raw" in
        dxp4800plus)
            product=$(hardware_detected_product_name 2>/dev/null || true)
            if [[ "${product^^}" == *"PRO" ]]; then echo "dxp4800_pro"; else echo "dxp4800_plus"; fi
            ;;
        dxp480tplus) echo "dxp480t_plus" ;;
        dxp8800plus) echo "unknown" ;;
        "") echo "unknown" ;;
        *) printf '%s\n' "$raw" ;;
    esac
}

bios_detected_profile() {
    local binary directory resolved default_server="" product vendor
    if declare -F hardware_upstream_model >/dev/null; then
        resolved=$(hardware_upstream_model 2>/dev/null || true)
        if [[ "$resolved" =~ ^[a-z0-9_+-]+$ && "$resolved" != "unknown" ]]; then
            _bios_normalize_model_id "$resolved"
            return 0
        fi
    fi
    if [[ -z "${UGREEN_PRODUCT_NAME:-}" ]]; then
        default_server=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." 2>/dev/null && pwd || true)
        if binary=$(bios_ugreenctl_binary); then
            for directory in \
                "${BIOS_UGREENCTL_PLUGIN_DIR:-}" \
                "${SERVER_DIR:-$default_server}/lib/ugreenctl/models" \
                "${APP_ROOT:-}/target/server/lib/ugreenctl/models"; do
                [[ -n "$directory" && -r "$directory" ]] || continue
                resolved=$("$binary" --plugin-dir "$directory" model 2>/dev/null) || resolved=unknown
                [[ "$resolved" != unknown && -n "$resolved" ]] || continue
                _bios_normalize_model_id "$resolved"
                return 0
            done
        fi
        echo unknown
        return 0
    fi
    product=$(hardware_detected_product_name 2>/dev/null || true)
    case "$product" in
        "DXP2800")
            if [[ "$(hardware_detected_product_version)" == "EM_DXP2800_V1.0.26" ]]; then
                echo "dxp2800"
            else echo "unknown"; fi ;;
        "DX4600"|"DX4600+"|"DX4600 Pro") echo "dx4600" ;;
        "DXP480T Plus"|"UGREEN DXP480T Plus") echo "dxp480t_plus" ;;
        "DXP4800") echo "dxp4800" ;;
        "DXP4800 GT") echo "dxp4800gt" ;;
        "DXP4800S") echo "dxp4800s" ;;
        "DXP4800 Plus"|"UGREEN DXP4800 Plus") echo "dxp4800_plus" ;;
        "DXP4800 Pro"|"UGREEN DXP4800 Pro") echo "dxp4800_pro" ;;
        "DXP6800") echo "dxp6800" ;;
        "DXP6800 Plus") echo "dxp6800plus" ;;
        "DXP6800 Pro") echo "dxp6800pro" ;;
        "DXP8800") echo "dxp8800" ;;
        "DXP8800 Pro") echo "dxp8800pro" ;;
        "iDX6012"|"Default string")
            default_server=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." 2>/dev/null && pwd || true)
            if binary=$(bios_ugreenctl_binary); then
                for directory in \
                    "${BIOS_UGREENCTL_PLUGIN_DIR:-}" \
                    "${SERVER_DIR:-$default_server}/lib/ugreenctl/models" \
                    "${APP_ROOT:-}/target/server/lib/ugreenctl/models"; do
                    [[ -n "$directory" && -r "$directory" ]] || continue
                    resolved=$("$binary" --plugin-dir "$directory" model 2>/dev/null) || resolved=unknown
                    [[ "$resolved" == idx6012 ]] && { echo idx6012; return 0; }
                done
            fi
            echo unknown ;;
        *) echo unknown ;;
    esac
}

bios_supported_model() {
    case "$(bios_detected_profile)" in
        idx6012|dxp2800|dx4600|dxp4800|dxp4800_plus|dxp4800_pro|dxp4800s|dxp480t_plus|dxp6800|dxp6800pro|dxp6800plus|dxp8800|dxp8800pro|dxp4800gt) return 0 ;;
        *) return 1 ;;
    esac
}

bios_wol_supported_model() {
    case "$(bios_detected_profile)" in
        idx6012|dxp2800|dx4600|dxp4800|dxp4800_plus|dxp4800_pro|dxp4800s|dxp4800gt|dxp480t_plus|dxp6800pro) return 0 ;;
        *) return 1 ;;
    esac
}

bios_wol_requires_interface() {
    case "${1:-$(bios_detected_profile)}" in
        dxp2800|dxp4800gt) return 0 ;;
        *) return 1 ;;
    esac
}

bios_rtc_supported_model() {
    case "$(bios_detected_profile)" in
        dxp2800|dx4600|dxp4800|dxp4800_plus|dxp4800_pro|dxp4800s|dxp480t_plus|dxp6800pro) return 0 ;;
        *) return 1 ;;
    esac
}

bios_direct_fan_fallback_active() {
    local test_path="${BIOS_TEST_IT87_MODULE_PATH:-}"
    case "$(bios_detected_profile)" in dxp4800gt|idx6012|unknown) return 1 ;; esac
    if [[ -n "$test_path" ]]; then
        [[ ! -e "$test_path" ]]
        return
    fi
    [[ -d /sys/module && ! -e /sys/module/it87 ]]
}

bios_write_confirmation_required() {
    case "$(bios_detected_profile)" in
        # These models retain firmware-reversed writes requiring acknowledgement.
        dxp2800|idx6012) return 0 ;;
        dx4600|dxp4800|dxp4800_plus|dxp4800_pro|dxp4800s|dxp480t_plus|dxp6800|dxp6800pro|dxp6800plus|dxp8800|dxp8800pro|dxp4800gt) return 0 ;;
    esac
    bios_direct_fan_fallback_active
}

bios_ugreenctl_binary() {
    local candidate
    for candidate in \
        "$BIOS_UGREENCTL" \
        "${SERVER_DIR:-}/bin/ugreenctl" \
        "${APP_ROOT:-}/target/server/bin/ugreenctl"; do
        [[ -n "$candidate" && -x "$candidate" ]] && { printf '%s\n' "$candidate"; return 0; }
    done
    return 1
}

bios_ugreenctl_fand_binary() {
    local candidate
    for candidate in \
        "$BIOS_UGREENCTL_FAND" \
        "${SERVER_DIR:-}/bin/ugreenctl-fand" \
        "${APP_ROOT:-}/target/server/bin/ugreenctl-fand"; do
        [[ -n "$candidate" && -x "$candidate" ]] && { printf '%s\n' "$candidate"; return 0; }
    done
    return 1
}

bios_ugreenctl_plugin_dir() {
    local candidate
    for candidate in \
        "$BIOS_UGREENCTL_PLUGIN_DIR" \
        "${SERVER_DIR:-}/lib/ugreenctl/models" \
        "${APP_ROOT:-}/target/server/lib/ugreenctl/models"; do
        [[ -n "$candidate" && -r "$candidate/dx4600.so" && -r "$candidate/dxp4800.so" && -r "$candidate/dxp4800plus.so" && -r "$candidate/dxp4800s.so" && -r "$candidate/dxp480tplus.so" && -r "$candidate/dxp6800pro.so" ]] && {
            if [[ "$(bios_detected_profile)" == "dxp6800" && ! -r "$candidate/dxp6800.so" ]]; then continue; fi
            if [[ "$(bios_detected_profile)" == "dxp6800plus" && ! -r "$candidate/dxp6800plus.so" ]]; then continue; fi
            if [[ "$(bios_detected_profile)" == "dxp8800" && ! -r "$candidate/dxp8800.so" ]]; then continue; fi
            if [[ "$(bios_detected_profile)" == "dxp8800pro" && ! -r "$candidate/dxp8800pro.so" ]]; then continue; fi
            if [[ "$(bios_detected_profile)" == "dxp4800gt" && ! -r "$candidate/dxp4800gt.so" ]]; then continue; fi
            if [[ "$(bios_detected_profile)" == "idx6012" && ! -r "$candidate/idx6012.so" ]]; then continue; fi
            if [[ "$(bios_detected_profile)" == "dxp2800" && ! -r "$candidate/dxp2800.so" ]]; then continue; fi
            printf '%s\n' "$candidate"
            return 0
        }
    done
    return 1
}

bios_backend() {
    bios_ugreenctl_binary >/dev/null && bios_ugreenctl_plugin_dir >/dev/null && echo "ugreenctl" || echo "unavailable"
}

bios_fan_curve_config_path() { printf '%s\n' "${VAR_DIR:-/var/apps/App.Native.UGreenLED/var}/fan-curve.conf"; }
bios_fan_curve_state_path() { printf '%s\n' "${RUNTIME_DIR:-/run/App.Native.UGreenLED}/fan-curve.state"; }
bios_fan_curve_pid_path() { printf '%s\n' "${RUNTIME_DIR:-/run/App.Native.UGreenLED}/fan-curve.pid"; }
bios_fan_curve_log_path() { printf '%s\n' "${VAR_DIR:-/var/apps/App.Native.UGreenLED/var}/log/fan-curve.log"; }
bios_fan_curve_lock_path() {
    if [[ -n "${UGREENCTL_FAN_CURVE_LOCK:-}" ]]; then
        printf '%s\n' "$UGREENCTL_FAN_CURVE_LOCK"
    elif [[ -n "${UGREEN_RUNTIME_DIR:-${RUNTIME_DIR:-}}" && "${UGREEN_RUNTIME_DIR:-${RUNTIME_DIR:-}}" != "/run/App.Native.UGreenLED" ]]; then
        printf '%s\n' "${UGREEN_RUNTIME_DIR:-${RUNTIME_DIR}}/ugreenctl-fand.lock"
    else
        printf '%s\n' "/run/ugreenctl-fand.lock"
    fi
}

bios_fan_curve_stock_profile_for_model() {
    case "$(bios_detected_profile)" in
        dx4600) echo "stock-4600" ;;
        dxp4800) echo "stock-4800" ;;
        dxp4800s) echo "stock-4800s" ;;
        dxp4800_plus|dxp4800_pro) echo "stock-4800plus" ;;
        dxp480t_plus) echo "stock-480tplus" ;;
        dxp6800) echo "stock-6800" ;;
        dxp6800pro) echo "stock-6800pro" ;;
        dxp6800plus) echo "stock-6800plus" ;;
        dxp8800) echo "stock-8800" ;;
        dxp8800pro) echo "stock-8800pro" ;;
        idx6012) echo "stock-idx6012-compat" ;;
        dxp4800gt) echo "stock-4800gt" ;;
        *) return 1 ;;
    esac
}

bios_fan_curve_stock_document() {
    local candidate
    for candidate in \
        "${BIOS_UGREENCTL_STOCK_DOCUMENT:-}" \
        "${SERVER_DIR:-}/lib/ugreenctl/upstream/docs/FAN_CURVE.md" \
        "${APP_ROOT:-}/target/server/lib/ugreenctl/upstream/docs/FAN_CURVE.md" \
        "${SERVER_DIR:-}/vendor/UGREEN-NAS-Hardware/docs/FAN_CURVE.md" \
        "${APP_ROOT:-}/target/server/vendor/UGREEN-NAS-Hardware/docs/FAN_CURVE.md"; do
        [[ -n "$candidate" && -r "$candidate" && ! -L "$candidate" ]] && {
            printf '%s\n' "$candidate"
            return 0
        }
    done
    return 1
}

bios_fan_curve_stock_csv() {
    local source="$1" system_pwm="${2:-}" expected="$3" normalized
    normalized=$(printf '%s' "$source" | tr -d '` ')
    if [[ "$normalized" == "samechannel" ]]; then
        printf '%s' "$system_pwm"
        return 0
    fi
    if [[ "$normalized" == disabled* ]]; then
        printf '0,0,0,0,0'
        return 0
    fi
    normalized=$(printf '%s' "$normalized" | tr '/' ',' | tr -cd '0-9,')
    IFS=',' read -r -a values <<< "$normalized"
    [[ ${#values[@]} -eq "$expected" ]] || return 1
    printf '%s' "$(IFS=,; echo "${values[*]}")"
}

# The recovered stock policy remains authored by UGREEN-NAS-Hardware.  This
# adapter only exposes its bundled FAN_CURVE.md record to the application.
bios_fan_curve_stock_json() {
    local profile document row dmi cpu hdd ssd system_pwm cpu_pwm ignored
    local cpu_csv hdd_csv ssd_csv system_csv cpu_pwm_csv
    profile=$(bios_fan_curve_stock_profile_for_model) || {
        printf '{"available":false}'
        return 0
    }
    document=$(bios_fan_curve_stock_document) || {
        printf '{"available":false,"profile":"%s"}' "$(json_str "$profile")"
        return 0
    }
    if [[ "$profile" == "stock-4800gt" ]]; then
        local record="$(dirname "$document")/../models/dxp4800gt-fan-curve.json"
        if [[ -r "$record" && ! -L "$record" ]]; then
            tr -d '\r\n' < "$record"
        else
            printf '{"available":false,"profile":"stock-4800gt"}'
        fi
        return 0
    fi
    row=$(awk -F'|' -v profile="\`$profile\`" '$0 ~ profile { print; exit }' "$document")
    [[ -n "$row" ]] || {
        printf '{"available":false,"profile":"%s"}' "$(json_str "$profile")"
        return 0
    }
    IFS='|' read -r ignored dmi ignored cpu hdd ssd system_pwm cpu_pwm ignored <<< "$row"
    cpu_csv=$(bios_fan_curve_stock_csv "$cpu" "" 5) || { printf '{"available":false,"profile":"%s"}' "$(json_str "$profile")"; return 0; }
    hdd_csv=$(bios_fan_curve_stock_csv "$hdd" "" 5) || { printf '{"available":false,"profile":"%s"}' "$(json_str "$profile")"; return 0; }
    ssd_csv=$(bios_fan_curve_stock_csv "$ssd" "" 5) || { printf '{"available":false,"profile":"%s"}' "$(json_str "$profile")"; return 0; }
    system_csv=$(bios_fan_curve_stock_csv "$system_pwm" "" 4) || { printf '{"available":false,"profile":"%s"}' "$(json_str "$profile")"; return 0; }
    cpu_pwm_csv=$(bios_fan_curve_stock_csv "$cpu_pwm" "$system_csv" 4) || { printf '{"available":false,"profile":"%s"}' "$(json_str "$profile")"; return 0; }
    printf '{"available":true,"profile":"%s","cpu":"%s","hdd":"%s","ssd":"%s","system_pwm":"%s","cpu_pwm":"%s"}' \
        "$(json_str "$profile")" "$cpu_csv" "$hdd_csv" "$ssd_csv" "$system_csv" "$cpu_pwm_csv"
}

bios_fan_curve_find_pids() {
    local pid_file config state pid cmdline cmdline_pid args
    local -A seen=()
    pid_file=$(bios_fan_curve_pid_path)
    config=$(bios_fan_curve_config_path)
    state=$(bios_fan_curve_state_path)
    if [[ -f "$pid_file" ]]; then
        pid=$(cat "$pid_file" 2>/dev/null || true)
        if [[ "$pid" =~ ^[0-9]+$ ]] && bios_process_alive "$pid"; then
            seen["$pid"]=1
            printf '%s\n' "$pid"
        fi
    fi
    local comm_file comm
    for comm_file in /proc/[0-9]*/comm; do
        [[ -r "$comm_file" ]] || continue
        cmdline_pid=${comm_file#/proc/}
        cmdline_pid=${cmdline_pid%%/*}
        [[ "$cmdline_pid" =~ ^[0-9]+$ ]] || continue
        [[ "$cmdline_pid" != "$$" && "$cmdline_pid" != "${BASHPID:-0}" ]] || continue
        [[ -z "${seen[$cmdline_pid]:-}" ]] || continue
        IFS= read -r comm < "$comm_file" 2>/dev/null || continue
        [[ "$comm" == ugreenctl-fand* ]] || continue
        cmdline="/proc/${cmdline_pid}/cmdline"
        [[ -r "$cmdline" ]] || continue
        args=$(tr '\0' ' ' < "$cmdline" 2>/dev/null || true)
        [[ "$args" == *"ugreenctl-fand "* || "$args" == *"/ugreenctl-fand"* ]] || continue
        if [[ "$args" == *"--config ${config} "* || "$args" == *"--state ${state} "* ||
              "$args" == *"--config ${config}" || "$args" == *"--state ${state}" ]] ||
           [[ "$config" == *"/App.Native.UGreenLED/"* && "$args" == *"App.Native.UGreenLED"* && "$args" == *"fan-curve.conf"* ]]; then
            if bios_process_alive "$cmdline_pid"; then
                seen["$cmdline_pid"]=1
                printf '%s\n' "$cmdline_pid"
            fi
        fi
    done
}

bios_fan_curve_running() {
    local pid
    while IFS= read -r pid; do
        [[ -n "$pid" ]] && return 0
    done < <(bios_fan_curve_find_pids)
    return 1
}

bios_fan_curve_csv_thresholds_valid() {
    local value="$1" part previous=-1 count=0
    IFS=',' read -r -a parts <<< "$value"
    [[ ${#parts[@]} -eq 5 ]] || return 1
    for part in "${parts[@]}"; do
        [[ "$part" =~ ^[0-9]+$ ]] && (( 10#$part <= 125 && 10#$part > previous )) || return 1
        previous=$((10#$part))
        ((count += 1))
    done
    (( count == 5 ))
}

bios_fan_curve_csv_pwm_valid() {
    local value="$1" minimum="$2" maximum="${3:-255}" part previous=-1 count=0
    IFS=',' read -r -a parts <<< "$value"
    [[ ${#parts[@]} -eq 4 ]] || return 1
    for part in "${parts[@]}"; do
        [[ "$part" =~ ^[0-9]+$ ]] && (( 10#$part >= 10#$minimum && 10#$part <= maximum && 10#$part >= previous )) || return 1
        previous=$((10#$part))
        ((count += 1))
    done
    (( count == 4 ))
}

bios_fan_curve_read_state() {
    local key="$1" default="${2:-}" state_file value
    state_file=$(bios_fan_curve_state_path)
    [[ -f "$state_file" ]] || { printf '%s' "$default"; return 0; }
    value=$(sed -n "s/^${key}=//p" "$state_file" 2>/dev/null | tail -n 1)
    printf '%s' "${value:-$default}"
}

bios_fan_curve_status_json() {
    local enabled=false running=false config state pid profile interval downshift minimum require_storage cpu_curve hdd_curve ssd_curve pwm_curve
    local timestamp model status cpu hdd ssd desired applied desired_cpu desired_system applied_cpu applied_system detail stock_curve
    config=$(bios_fan_curve_config_path)
    state=$(bios_fan_curve_state_path)
    pid=$(bios_fan_curve_pid_path)
    [[ "$(settings_get "$SETTINGS_FILE" fan_curve enabled false)" == "true" ]] && enabled=true
    bios_fan_curve_running && running=true
    profile=$(sed -n 's/^profile=//p' "$config" 2>/dev/null | tail -n 1); profile="${profile:-custom}"
    interval=$(sed -n 's/^interval_seconds=//p' "$config" 2>/dev/null | tail -n 1); interval="${interval:-10}"
    downshift=$(sed -n 's/^downshift_delay_seconds=//p' "$config" 2>/dev/null | tail -n 1); downshift="${downshift:-60}"
    minimum=$(sed -n 's/^minimum_pwm=//p' "$config" 2>/dev/null | tail -n 1); minimum="${minimum:-64}"
    require_storage=$(sed -n 's/^require_storage_sensor=//p' "$config" 2>/dev/null | tail -n 1); require_storage="${require_storage:-false}"
    cpu_curve=$(sed -n 's/^cpu=//p' "$config" 2>/dev/null | tail -n 1); cpu_curve="${cpu_curve:-50,55,75,80,90}"
    hdd_curve=$(sed -n 's/^hdd=//p' "$config" 2>/dev/null | tail -n 1); hdd_curve="${hdd_curve:-40,45,50,55,70}"
    ssd_curve=$(sed -n 's/^ssd=//p' "$config" 2>/dev/null | tail -n 1); ssd_curve="${ssd_curve:-45,50,60,65,70}"
    pwm_curve=$(sed -n 's/^pwm=//p' "$config" 2>/dev/null | tail -n 1); pwm_curve="${pwm_curve:-$(if [[ "$(bios_detected_profile)" == idx6012 ]]; then echo 64,128,170,198; else echo 64,128,204,255; fi)}"
    timestamp=$(bios_fan_curve_read_state timestamp 0); model=$(bios_fan_curve_read_state model unknown)
    status=$(bios_fan_curve_read_state status stopped); cpu=$(bios_fan_curve_read_state cpu_celsius -1)
    cpu_peak=$(bios_fan_curve_read_state cpu_peak_celsius -1)
    hdd=$(bios_fan_curve_read_state hdd_celsius -1); ssd=$(bios_fan_curve_read_state ssd_celsius -1)
    desired=$(bios_fan_curve_read_state desired_pwm -1); applied=$(bios_fan_curve_read_state applied_pwm -1)
    desired_cpu=$(bios_fan_curve_read_state desired_cpu_pwm -1); desired_system=$(bios_fan_curve_read_state desired_system_pwm -1)
    applied_cpu=$(bios_fan_curve_read_state applied_cpu_pwm -1); applied_system=$(bios_fan_curve_read_state applied_system_pwm -1)
    detail=$(bios_fan_curve_read_state detail "")
    stock_curve=$(bios_fan_curve_stock_json)
    [[ "$timestamp" =~ ^[0-9]+$ ]] || timestamp=0
    [[ "$cpu" =~ ^-?[0-9]+$ ]] || cpu=-1; [[ "$cpu_peak" =~ ^-?[0-9]+$ ]] || cpu_peak=-1
    [[ "$hdd" =~ ^-?[0-9]+$ ]] || hdd=-1
    [[ "$ssd" =~ ^-?[0-9]+$ ]] || ssd=-1; [[ "$desired" =~ ^-?[0-9]+$ ]] || desired=-1
    [[ "$applied" =~ ^-?[0-9]+$ ]] || applied=-1
    [[ "$desired_cpu" =~ ^-?[0-9]+$ ]] || desired_cpu=-1; [[ "$desired_system" =~ ^-?[0-9]+$ ]] || desired_system=-1
    [[ "$applied_cpu" =~ ^-?[0-9]+$ ]] || applied_cpu=-1; [[ "$applied_system" =~ ^-?[0-9]+$ ]] || applied_system=-1
    printf '{"enabled":%s,"running":%s,"profile":"%s","interval_seconds":%s,"downshift_delay_seconds":%s,"minimum_pwm":%s,"require_storage_sensor":%s,"cpu_curve":"%s","hdd_curve":"%s","ssd_curve":"%s","pwm_curve":"%s","stock_curve":%s,"timestamp":%s,"model":"%s","status":"%s","cpu_celsius":%s,"cpu_peak_celsius":%s,"hdd_celsius":%s,"ssd_celsius":%s,"desired_pwm":%s,"applied_pwm":%s,"desired_cpu_pwm":%s,"desired_system_pwm":%s,"applied_cpu_pwm":%s,"applied_system_pwm":%s,"detail":"%s"}' \
        "$enabled" "$running" "$(json_str "$profile")" "$interval" "$downshift" "$minimum" "$require_storage" \
        "$(json_str "$cpu_curve")" "$(json_str "$hdd_curve")" "$(json_str "$ssd_curve")" "$(json_str "$pwm_curve")" "$stock_curve" "$timestamp" \
        "$(json_str "$model")" "$(json_str "$status")" "$cpu" "$cpu_peak" "$hdd" "$ssd" "$desired" "$applied" "$desired_cpu" "$desired_system" "$applied_cpu" "$applied_system" "$(json_str "$detail")"
}

bios_process_alive() {
    local pid="$1" state
    kill -0 "$pid" 2>/dev/null || return 1
    if [[ -r "/proc/$pid/stat" ]]; then
        state=$(cat "/proc/$pid/stat" 2>/dev/null) || return 1
        state="${state##*) }"
        [[ "$state" != Z* && "$state" != X* ]] || return 1
    fi
}

bios_fan_curve_stop() {
    local preserve_enabled="${1:-false}" pid_file lock_path pid attempt alive
    local -a pids=()
    pid_file=$(bios_fan_curve_pid_path)
    lock_path=$(bios_fan_curve_lock_path)
    while IFS= read -r pid; do
        [[ "$pid" =~ ^[0-9]+$ ]] && pids+=("$pid")
    done < <(bios_fan_curve_find_pids)
    if (( ${#pids[@]} > 0 )); then
        for pid in "${pids[@]}"; do
            kill -TERM "$pid" 2>/dev/null || true
        done
        for ((attempt=0; attempt<100; attempt++)); do
            alive=false
            for pid in "${pids[@]}"; do
                if bios_process_alive "$pid"; then
                    alive=true
                    break
                fi
            done
            $alive || break
            sleep 0.05
        done
        for pid in "${pids[@]}"; do
            if bios_process_alive "$pid"; then
                BIOS_LAST_ERROR="自动温控仍在退出，未切换风扇模式，请稍后重试"
                return 1
            fi
        done
    fi
    if [[ -e "$lock_path" ]] && command -v flock >/dev/null 2>&1; then
        for ((attempt=0; attempt<20; attempt++)); do
            if { exec 9>>"$lock_path"; } 2>/dev/null && flock -n 9 2>/dev/null; then
                exec 9>&-
                break
            fi
            exec 9>&- 2>/dev/null || true
            sleep 0.05
        done
    fi
    rm -f "$pid_file"
    [[ "$preserve_enabled" == "true" ]] || settings_set "$SETTINGS_FILE" fan_curve enabled false || return 1
    _bios_log_info "bios.fan_curve_stopped" "温控曲线守护进程已停止"
}

bios_fan_curve_start() {
    local profile="$1" interval="$2" downshift="$3" minimum="$4" cpu="$5" hdd="$6" ssd="$7" pwm="$8" require_storage="$9" confirmed="${10:-false}"
    local config state pid log binary daemon plugins model stock_profile allow_unvalidated=false failsafe=255
    local -a command

    BIOS_LAST_ERROR=""
    bios_supported_model || { BIOS_LAST_ERROR="当前机型不支持受保护的风扇温控曲线"; return 1; }
    model=$(bios_detected_profile)
    if [[ "$model" == idx6012 ]]; then
        failsafe=198
        [[ "$profile" == stock-idx6012-compat ]] && minimum=64
    fi
    if [[ "$model" == "dxp4800gt" ]]; then
        [[ "$profile" == "stock-4800gt" ]] || { BIOS_LAST_ERROR="GT 自动温控仅支持官方八点曲线"; return 1; }
        minimum=40; failsafe=198
    fi
    stock_profile=$(bios_fan_curve_stock_profile_for_model) || stock_profile=""
    [[ "$profile" == "custom" || ( -n "$stock_profile" && "$profile" == "$stock_profile" ) ]] || {
        BIOS_LAST_ERROR="原厂兼容曲线必须与检测到的精确机型匹配"; return 1;
    }
    [[ "$interval" =~ ^[0-9]+$ ]] && (( 10#$interval >= 2 && 10#$interval <= 300 )) || { BIOS_LAST_ERROR="检测间隔必须为 2 到 300 秒"; return 1; }
    [[ "$downshift" =~ ^[0-9]+$ ]] && (( 10#$downshift <= 3600 )) || { BIOS_LAST_ERROR="降速延迟必须为 0 到 3600 秒"; return 1; }
    [[ "$minimum" =~ ^[0-9]+$ ]] && (( 10#$minimum >= 40 && 10#$minimum <= failsafe )) || { BIOS_LAST_ERROR="最低 PWM 必须在 40 到 ${failsafe} 之间"; return 1; }
    [[ "$require_storage" =~ ^(true|false)$ ]] || { BIOS_LAST_ERROR="存储温度保护参数无效"; return 1; }
    if [[ "$profile" == "custom" ]]; then
        bios_fan_curve_csv_thresholds_valid "$cpu" && bios_fan_curve_csv_thresholds_valid "$hdd" && bios_fan_curve_csv_thresholds_valid "$ssd" && bios_fan_curve_csv_pwm_valid "$pwm" "$minimum" "$failsafe" || {
            BIOS_LAST_ERROR="曲线阈值或 PWM 档位无效"; return 1;
        }
    fi
    if bios_write_confirmation_required; then
        [[ "$confirmed" == "true" ]] || { BIOS_LAST_ERROR="受保护机型启动自动温控前需要确认风险"; return 1; }
        allow_unvalidated=true
    fi
    binary=$(bios_ugreenctl_binary) || { BIOS_LAST_ERROR="未找到内置 ugreenctl"; return 1; }
    daemon=$(bios_ugreenctl_fand_binary) || { BIOS_LAST_ERROR="未找到内置温控守护程序"; return 1; }
    plugins=$(bios_ugreenctl_plugin_dir) || { BIOS_LAST_ERROR="未找到内置机型插件"; return 1; }
    config=$(bios_fan_curve_config_path); state=$(bios_fan_curve_state_path); pid=$(bios_fan_curve_pid_path); log=$(bios_fan_curve_log_path)
    local lock_path child_pid attempt log_error=""
    lock_path=$(bios_fan_curve_lock_path)
    mkdir -p "$(dirname "$config")" "$(dirname "$state")" "$(dirname "$log")" "$(dirname "$lock_path")" || { BIOS_LAST_ERROR="无法创建温控运行目录"; return 1; }
    bios_fan_curve_stop true || return 1
    rm -f "$state" 2>/dev/null || true
    umask 077
    cat > "${config}.tmp" <<EOF
profile=${profile}
interval_seconds=${interval}
downshift_delay_seconds=${downshift}
minimum_pwm=${minimum}
failsafe_pwm=${failsafe}
require_storage_sensor=${require_storage}
allow_unvalidated_writes=${allow_unvalidated}
cpu=${cpu}
hdd=${hdd}
ssd=${ssd}
pwm=${pwm}
EOF
    mv "${config}.tmp" "$config" || { BIOS_LAST_ERROR="无法保存温控曲线配置"; return 1; }
    local log_start_line=0
    if [[ -r "$log" ]]; then
        log_start_line=$(wc -l < "$log" 2>/dev/null || echo 0)
        [[ "$log_start_line" =~ ^[0-9]+$ ]] || log_start_line=0
    fi
    command=("$daemon" --config "$config" --state "$state" --ugreenctl "$binary" --plugin-dir "$plugins")
    UGREENCTL_FAN_CURVE_LOCK="$lock_path" nohup "${command[@]}" 8>&- 9>&- < /dev/null >> "$log" 2>&1 &
    child_pid=$!
    echo "$child_pid" > "$pid"
    for ((attempt = 0; attempt < 20; attempt++)); do
        if ! bios_process_alive "$child_pid"; then
            break
        fi
        [[ -s "$state" ]] && break
        sleep 0.05
    done
    if ! bios_process_alive "$child_pid"; then
        rm -f "$pid"
        if [[ -r "$log" ]]; then
            log_error=$(tail -n "+$((log_start_line + 1))" "$log" 2>/dev/null | grep -E '^error:' | tail -n 1 | sed 's/^error:[[:space:]]*//' || true)
        fi
        if [[ -n "$log_error" ]]; then
            BIOS_LAST_ERROR="温控守护程序未能启动（${log_error}）"
        else
            BIOS_LAST_ERROR="温控守护程序未能启动，请查看 fan-curve.log"
        fi
        settings_set "$SETTINGS_FILE" fan_curve enabled false
        return 1
    fi
    settings_set "$SETTINGS_FILE" bios fixed_selection "" || { BIOS_LAST_ERROR="无法清除旧固定转速配置"; bios_fan_curve_stop true; return 1; }
    settings_set "$SETTINGS_FILE" fan_curve enabled true || { BIOS_LAST_ERROR="无法保存自动温控配置"; bios_fan_curve_stop true; return 1; }
    _bios_log_info "bios.fan_curve_started" "温控曲线守护进程已启动" \
        "model=$model" "profile=$profile" "interval=$interval" "downshift=$downshift" "minimum_pwm=$minimum" \
        "require_storage=$require_storage" "allow_unvalidated=$allow_unvalidated"
}

bios_fan_curve_restore() {
    local config profile interval downshift minimum cpu hdd ssd pwm storage confirmed=false
    [[ "$(settings_get "$SETTINGS_FILE" fan_curve enabled false)" == "true" ]] || return 0
    bios_fan_curve_running && return 0
    config=$(bios_fan_curve_config_path)
    [[ -r "$config" ]] || return 0
    profile=$(sed -n 's/^profile=//p' "$config" | tail -n 1); interval=$(sed -n 's/^interval_seconds=//p' "$config" | tail -n 1)
    downshift=$(sed -n 's/^downshift_delay_seconds=//p' "$config" | tail -n 1); minimum=$(sed -n 's/^minimum_pwm=//p' "$config" | tail -n 1)
    cpu=$(sed -n 's/^cpu=//p' "$config" | tail -n 1); hdd=$(sed -n 's/^hdd=//p' "$config" | tail -n 1)
    ssd=$(sed -n 's/^ssd=//p' "$config" | tail -n 1); pwm=$(sed -n 's/^pwm=//p' "$config" | tail -n 1)
    storage=$(sed -n 's/^require_storage_sensor=//p' "$config" | tail -n 1)
    [[ "$(sed -n 's/^allow_unvalidated_writes=//p' "$config" | tail -n 1)" == "true" ]] && confirmed=true
    bios_fan_curve_start "$profile" "$interval" "$downshift" "$minimum" "$cpu" "$hdd" "$ssd" "$pwm" "$storage" "$confirmed"
}

bios_cli() {
    local binary plugin_dir
    binary=$(bios_ugreenctl_binary) || {
        BIOS_LAST_ERROR="未找到内置 UGREEN-NAS-Hardware 控制程序"
        _bios_log_debug "bios.binary_missing" "$BIOS_LAST_ERROR"
        return 127
    }
    plugin_dir=$(bios_ugreenctl_plugin_dir) || {
        BIOS_LAST_ERROR="未找到内置 UGREEN-NAS-Hardware 机型插件"
        _bios_log_debug "bios.plugins_missing" "$BIOS_LAST_ERROR" "binary=$binary"
        return 127
    }
    _bios_log_debug "bios.command_start" "正在调用 UGREEN-NAS-Hardware" \
        "binary=$binary" "plugin_dir=$plugin_dir" "action=$*"
    "$binary" --plugin-dir "$plugin_dir" "$@"
}

bios_set_error_from_output() {
    local output="$1" fallback="$2" message
    message=$(printf '%s\n' "$output" | sed -n 's/^error:[[:space:]]*//p' | head -n 1)
    [[ -n "$message" ]] || message=$(printf '%s\n' "$output" | sed '/^[[:space:]]*$/d' | tail -n 1)
    BIOS_LAST_ERROR="${message:-$fallback}"
}

bios_line_value() {
    local line="$1" key="$2"
    sed -n "s/.*[[:space:]]${key}=\\([^[:space:]]*\\).*/\\1/p" <<< "$line"
}

bios_parse_fan_line() {
    local id="$1" line="$2" pwm mode rpm
    pwm=$(bios_line_value "$line" "pwm")
    mode=$(bios_line_value "$line" "mode")
    rpm=$(bios_line_value "$line" "rpm")
    [[ "$rpm" =~ ^[0-9]+$ ]] || rpm=0
    [[ "$pwm" =~ ^[0-9]+$ ]] || pwm=-1

    case "$id" in
        cpu)
            BIOS_CPU_PWM="$pwm"
            BIOS_CPU_RPM="$rpm"
            [[ "$mode" == "manual" ]] && BIOS_CPU_MANUAL=true || BIOS_CPU_MANUAL=false
            ;;
        sys|sys1)
            BIOS_SYS_PWM="$pwm"
            BIOS_SYS_RPM="$rpm"
            [[ "$mode" == "manual" ]] && BIOS_SYS_MANUAL=true || BIOS_SYS_MANUAL=false
            ;;
        sys2)
            BIOS_SYS2_PWM="$pwm"
            BIOS_SYS2_RPM="$rpm"
            [[ "$mode" == "manual" ]] && BIOS_SYS2_MANUAL=true || BIOS_SYS2_MANUAL=false
            ;;
    esac
}

bios_read_cli_fans() {
    local output line
    if ! output=$(bios_cli fan status 2>&1); then
        bios_set_error_from_output "$output" "读取 UGREEN-NAS-Hardware 风扇状态失败"
        BIOS_FAN_ERROR="$BIOS_LAST_ERROR"
        if declare -F ugreen_log_rate_limited >/dev/null; then
            ugreen_log_rate_limited "bios-fan-status-$(bios_detected_profile)" 300 WARN \
                "bios.fan_status_read_failed" "$BIOS_FAN_ERROR" \
                "model=$(bios_detected_profile)" "output=$output"
        else
            _bios_log_debug "bios.fan_status_read_failed" "$BIOS_FAN_ERROR" \
                "model=$(bios_detected_profile)" "output=$output"
        fi
        return 1
    fi

    BIOS_CHIP_ID=$BIOS_IT8613_ID
    case "$(bios_detected_profile)" in dxp4800gt|idx6012) BIOS_CHIP_ID="" ;; esac
    BIOS_REVISION=0
    while IFS= read -r line; do
        case "$line" in
            fan\ cpu:\ *) bios_parse_fan_line cpu "${line#fan }" ;;
            fan\ sys:\ *) bios_parse_fan_line sys "${line#fan }" ;;
            fan\ sys1:\ *) bios_parse_fan_line sys1 "${line#fan }" ;;
            fan\ sys2:\ *) bios_parse_fan_line sys2 "${line#fan }" ;;
            cpu:\ *) bios_parse_fan_line cpu "$line" ;;
            sys:\ *) bios_parse_fan_line sys "$line" ;;
            sys1:\ *) bios_parse_fan_line sys1 "$line" ;;
            sys2:\ *) bios_parse_fan_line sys2 "$line" ;;
        esac
    done <<< "$output"
    BIOS_FAN_ERROR=""
    BIOS_LAST_ERROR=""
    _bios_log_debug "bios.fan_status_read" "BIOS 风扇状态读取完成" \
        "model=$(bios_detected_profile)" "cpu_pwm=$BIOS_CPU_PWM" "sys_pwm=$BIOS_SYS_PWM" \
        "sys2_pwm=$BIOS_SYS2_PWM" "cpu_rpm=$BIOS_CPU_RPM" "sys_rpm=$BIOS_SYS_RPM" "sys2_rpm=$BIOS_SYS2_RPM"
}

bios_thermal_value() {
    local output="$1" key="$2" value
    value=$(printf '%s\n' "$output" | tr ' ' '\n' | sed -n "s/^${key}=//p" | tail -n 1)
    [[ "$value" =~ ^-?[0-9]+$ ]] || value=-1
    printf '%s' "$value"
}

bios_read_thermal_snapshot() {
    local output
    BIOS_CPU_CELSIUS=-1
    BIOS_CPU_PEAK_CELSIUS=-1
    BIOS_HDD_CELSIUS=-1
    BIOS_SSD_CELSIUS=-1
    BIOS_THERMAL_ERROR=""
    if ! output=$(bios_cli thermal status 2>&1); then
        BIOS_THERMAL_ERROR=$(printf '%s\n' "$output" | sed -n 's/^error:[[:space:]]*//p' | head -n 1)
        [[ -n "$BIOS_THERMAL_ERROR" ]] || BIOS_THERMAL_ERROR="温度快照读取失败"
        return 1
    fi
    BIOS_CPU_CELSIUS=$(bios_thermal_value "$output" cpu_celsius)
    BIOS_CPU_PEAK_CELSIUS=$(bios_thermal_value "$output" cpu_peak_celsius)
    BIOS_HDD_CELSIUS=$(bios_thermal_value "$output" hdd_celsius)
    BIOS_SSD_CELSIUS=$(bios_thermal_value "$output" ssd_celsius)
    return 0
}

bios_read_cli_startup() {
    local output startup
    BIOS_STARTUP_POLICY="unknown"
    if ! output=$(bios_cli power startup get 2>&1); then
        bios_set_error_from_output "$output" "读取来电启动策略失败"
        BIOS_STARTUP_ERROR="$BIOS_LAST_ERROR"
        if declare -F ugreen_log_rate_limited >/dev/null; then
            ugreen_log_rate_limited "bios-startup-status-$(bios_detected_profile)" 300 WARN \
                "bios.startup_status_read_failed" "$BIOS_STARTUP_ERROR" \
                "model=$(bios_detected_profile)" "output=$output"
        fi
        return 1
    fi
    startup=$(printf '%s\n' "$output" | sed '/^[[:space:]]*$/d' | tail -n 1)
    [[ "$startup" == "restore" ]] && startup=last
    case "$startup" in
        # A successful upstream read may report an unrecognized register
        # encoding. The interface remains available for a guarded set/readback.
        on|off|last|unknown) BIOS_STARTUP_POLICY="$startup" ;;
        *)
            BIOS_STARTUP_ERROR="来电启动策略返回了未知值：${startup:-<empty>}"
            return 1
            ;;
    esac
    BIOS_STARTUP_ERROR=""
    BIOS_LAST_ERROR=""
    _bios_log_debug "bios.startup_status_read" "来电启动策略读取完成" \
        "model=$(bios_detected_profile)" "policy=$BIOS_STARTUP_POLICY"
}

bios_wol_selected_interface() {
    if bios_wol_requires_interface && declare -F settings_get >/dev/null; then
        settings_get "$SETTINGS_FILE" bios wol_interface ""
    fi
}

bios_wol_interfaces_json() {
    local output name first=true
    if ! bios_wol_requires_interface; then printf '[]'; return; fi
    output=$(bios_cli network wol interfaces 2>/dev/null) || { printf '[]'; return; }
    printf '['
    while IFS= read -r name; do
        [[ "$name" =~ ^[a-zA-Z0-9_.-]{1,15}$ && "$name" != . && "$name" != .. ]] || continue
        $first || printf ','; first=false
        printf '"%s"' "$(json_str "$name")"
    done <<< "$output"
    printf ']'
}

bios_read_cli_wol() {
    local output policy interface
    local -a args=()
    if bios_wol_requires_interface; then
        interface=$(bios_wol_selected_interface)
        if [[ -z "$interface" ]]; then
            BIOS_WOL_ERROR="请选择用于网络唤醒的物理有线网卡"
            return 1
        fi
        args=(--interface "$interface")
    fi

    if ! output=$(bios_cli "${args[@]}" network wol get 2>&1); then
        bios_set_error_from_output "$output" "读取网络唤醒状态失败"
        BIOS_WOL_ERROR="$BIOS_LAST_ERROR"
        if declare -F ugreen_log_rate_limited >/dev/null; then
            ugreen_log_rate_limited "bios-wol-status-$(bios_detected_profile)" 300 WARN \
                "bios.wol_status_read_failed" "$BIOS_WOL_ERROR" \
                "model=$(bios_detected_profile)" "output=$output"
        fi
        return 1
    fi
    policy=$(printf '%s\n' "$output" | sed '/^[[:space:]]*$/d' | tail -n 1)
    case "$policy" in
        on|off) BIOS_WOL_POLICY="$policy" ;;
        *)
            BIOS_WOL_ERROR="网络唤醒返回了未知值：${policy:-<empty>}"
            return 1
            ;;
    esac
    BIOS_WOL_ERROR=""
    BIOS_LAST_ERROR=""
    _bios_log_debug "bios.wol_status_read" "网络唤醒状态读取完成" \
        "model=$(bios_detected_profile)" "policy=$BIOS_WOL_POLICY"
}

bios_schedule_days_valid() {
    local days="$1" day seen=","
    local -a schedule_days

    [[ "$days" =~ ^[1-7](,[1-7])*$ ]] || return 1
    IFS=',' read -r -a schedule_days <<< "$days"
    for day in "${schedule_days[@]}"; do
        [[ "$seen" != *",${day},"* ]] || return 1
        seen+="${day},"
    done
}

bios_schedule_time_valid() {
    local time_value="$1" hour minute

    [[ "$time_value" =~ ^([0-1][0-9]|2[0-3]):[0-5][0-9]$ ]] || return 1
    hour=${time_value%:*}
    minute=${time_value#*:}
    (( 10#$hour <= 23 && 10#$minute <= 59 ))
}

bios_schedule_next_epoch() {
    local days="$1" wake_time="$2" offset day candidate now

    now=$(date +%s) || return 1
    for ((offset = 0; offset <= 7; ++offset)); do
        candidate=$(date -d "today +${offset} days ${wake_time}" +%s 2>/dev/null) || return 1
        day=$(date -d "@${candidate}" +%u 2>/dev/null) || return 1
        [[ ",$days," == *",${day},"* ]] || continue
        (( candidate > now + 60 )) || continue
        printf '%s\n' "$candidate"
        return 0
    done
    return 1
}

bios_read_cli_rtc_wake() {
    local output epoch

    if ! output=$(bios_cli power rtc-wake get 2>&1); then
        bios_set_error_from_output "$output" "读取定时开机 RTC 状态失败"
        BIOS_POWER_SCHEDULE_ERROR="$BIOS_LAST_ERROR"
        return 1
    fi
    epoch=$(printf '%s\n' "$output" | sed '/^[[:space:]]*$/d' | tail -n 1)
    [[ "$epoch" =~ ^[0-9]+$ ]] || {
        BIOS_POWER_SCHEDULE_ERROR="RTC 定时开机返回了无效时间"
        return 1
    }
    BIOS_RTC_WAKE_EPOCH="$epoch"
    BIOS_POWER_SCHEDULE_ERROR=""
    BIOS_LAST_ERROR=""
}

bios_schedule_cron_file() {
    printf '%s\n' "${BIOS_SCHEDULE_CRON_FILE:-/etc/cron.d/app-native-ugreen-led-power}"
}

bios_schedule_install_shutdown_cron() {
    local days="$1" shutdown_time="$2" cron_file temp minute hour

    cron_file=$(bios_schedule_cron_file)
    minute=${shutdown_time#*:}
    hour=${shutdown_time%:*}
    mkdir -p "$(dirname "$cron_file")" || { BIOS_LAST_ERROR="无法创建定时关机目录"; return 1; }
    temp=$(mktemp "${cron_file}.tmp.XXXXXX") || { BIOS_LAST_ERROR="无法创建定时关机配置"; return 1; }
    {
        printf '%s\n' '# Managed by App.Native.UGreenLED. Do not edit manually.'
        printf '%s\n' 'SHELL=/bin/bash'
        printf '%s %s * * %s root %q shutdown\n' "$minute" "$hour" "$days" "${SERVER_DIR}/scheduled_power.sh"
    } > "$temp" || { rm -f "$temp"; BIOS_LAST_ERROR="无法写入定时关机配置"; return 1; }
    chmod 0644 "$temp" || { rm -f "$temp"; BIOS_LAST_ERROR="无法设置定时关机配置权限"; return 1; }
    mv "$temp" "$cron_file" || { rm -f "$temp"; BIOS_LAST_ERROR="无法启用定时关机配置"; return 1; }
}

bios_schedule_remove_shutdown_cron() {
    local cron_file

    cron_file=$(bios_schedule_cron_file)
    [[ -e "$cron_file" ]] || return 0
    rm -f -- "$cron_file" || { BIOS_LAST_ERROR="无法移除定时关机配置"; return 1; }
}

bios_schedule_rearm() {
    local days="$1" wake_time="$2" epoch output

    bios_schedule_days_valid "$days" && bios_schedule_time_valid "$wake_time" || {
        BIOS_LAST_ERROR="定时开机日期或时间无效"
        return 1
    }
    epoch=$(bios_schedule_next_epoch "$days" "$wake_time") || {
        BIOS_LAST_ERROR="无法计算下一次定时开机时间"
        return 1
    }
    if ! output=$(bios_cli --force --apply power rtc-wake set "$epoch" 2>&1); then
        bios_set_error_from_output "$output" "设置 RTC 定时开机失败"
        return 1
    fi
    BIOS_RTC_WAKE_EPOCH="$epoch"
    BIOS_LAST_ERROR=""
    _bios_log_info "bios.power_schedule_rearmed" "RTC 定时开机已重设" \
        "model=$(bios_detected_profile)" "days=$days" "wake_time=$wake_time" "epoch=$epoch"
}

bios_power_schedule_set() {
    local settings_file="$1" enabled="$2" days="$3" wake_time="$4" shutdown_time="$5"

    BIOS_LAST_ERROR=""
    bios_rtc_supported_model || { BIOS_LAST_ERROR="当前机型没有固件映射的 RTC 定时开机路径"; return 1; }
    case "$enabled" in
        true)
            bios_schedule_days_valid "$days" && bios_schedule_time_valid "$wake_time" && \
                bios_schedule_time_valid "$shutdown_time" || {
                    BIOS_LAST_ERROR="定时开关机的日期或时间无效"
                    return 1
                }
            bios_schedule_install_shutdown_cron "$days" "$shutdown_time" || return 1
            if ! bios_schedule_rearm "$days" "$wake_time"; then
                bios_schedule_remove_shutdown_cron >/dev/null 2>&1 || true
                return 1
            fi
            if ! settings_apply_updates "$settings_file" <<EOF
power_schedule.enabled=true
power_schedule.days=$days
power_schedule.wake_time=$wake_time
power_schedule.shutdown_time=$shutdown_time
EOF
            then
                BIOS_LAST_ERROR="无法保存定时开关机配置"
                bios_schedule_remove_shutdown_cron >/dev/null 2>&1 || true
                bios_cli --force --apply power rtc-wake clear >/dev/null 2>&1 || true
                return 1
            fi
            ;;
        false)
            bios_schedule_remove_shutdown_cron || return 1
            if ! bios_cli --force --apply power rtc-wake clear >/dev/null 2>&1; then
                BIOS_LAST_ERROR="清除 RTC 定时开机失败"
                return 1
            fi
            BIOS_RTC_WAKE_EPOCH=0
            if ! settings_apply_updates "$settings_file" <<'EOF'
power_schedule.enabled=false
power_schedule.days=
power_schedule.wake_time=
power_schedule.shutdown_time=
EOF
            then
                BIOS_LAST_ERROR="无法保存定时开关机配置"
                return 1
            fi
            ;;
        *) BIOS_LAST_ERROR="定时开关机开关无效"; return 1 ;;
    esac
}

bios_read_power_schedule() {
    local settings_file="$1"

    if ! declare -F settings_get >/dev/null; then
        BIOS_POWER_SCHEDULE_ENABLED=false
        BIOS_POWER_SCHEDULE_DAYS=""
        BIOS_POWER_SCHEDULE_WAKE_TIME=""
        BIOS_POWER_SCHEDULE_SHUTDOWN_TIME=""
        BIOS_POWER_SCHEDULE_AVAILABLE=false
        BIOS_POWER_SCHEDULE_ERROR="定时开关机配置服务不可用"
        BIOS_RTC_WAKE_EPOCH=0
        return 0
    fi
    BIOS_POWER_SCHEDULE_ENABLED=$(settings_get "$settings_file" power_schedule enabled false)
    BIOS_POWER_SCHEDULE_DAYS=$(settings_get "$settings_file" power_schedule days "")
    BIOS_POWER_SCHEDULE_WAKE_TIME=$(settings_get "$settings_file" power_schedule wake_time "")
    BIOS_POWER_SCHEDULE_SHUTDOWN_TIME=$(settings_get "$settings_file" power_schedule shutdown_time "")
    BIOS_POWER_SCHEDULE_AVAILABLE=false
    BIOS_POWER_SCHEDULE_ERROR=""
    BIOS_RTC_WAKE_EPOCH=0
    if bios_rtc_supported_model && bios_read_cli_rtc_wake; then
        BIOS_POWER_SCHEDULE_AVAILABLE=true
    fi
}

bios_read_status() {
    BIOS_LAST_ERROR=""
    BIOS_FAN_ERROR=""
    BIOS_STARTUP_ERROR=""
    BIOS_WOL_ERROR=""
    BIOS_SUPPORTED=false
    BIOS_AVAILABLE=false
    BIOS_STARTUP_AVAILABLE=false
    BIOS_WOL_AVAILABLE=false
    BIOS_BACKEND="unavailable"
    BIOS_PRODUCT_NAME=$(hardware_detected_product_name 2>/dev/null || true)
    BIOS_MODEL=$(bios_detected_profile)
    BIOS_EXPERIMENTAL=false
    BIOS_MIN_PWM=40
    BIOS_MAX_PWM=255
    BIOS_FAN_WRITE_TARGET="sys"
    BIOS_CHIP_ID=""
    BIOS_REVISION=0
    BIOS_CPU_PWM=-1
    BIOS_SYS_PWM=-1
    BIOS_SYS2_PWM=-1
    BIOS_CPU_RPM=0
    BIOS_SYS_RPM=0
    BIOS_SYS2_RPM=0
    BIOS_CPU_CELSIUS=-1
    BIOS_CPU_PEAK_CELSIUS=-1
    BIOS_HDD_CELSIUS=-1
    BIOS_SSD_CELSIUS=-1
    BIOS_THERMAL_ERROR=""
    BIOS_CPU_MANUAL=false
    BIOS_SYS_MANUAL=false
    BIOS_SYS2_MANUAL=false
    BIOS_STARTUP_POLICY="unknown"
    BIOS_WOL_POLICY="unknown"
    BIOS_RTC_WAKE_EPOCH=0
    BIOS_POWER_SCHEDULE_ENABLED=false
    BIOS_POWER_SCHEDULE_DAYS=""
    BIOS_POWER_SCHEDULE_WAKE_TIME=""
    BIOS_POWER_SCHEDULE_SHUTDOWN_TIME=""
    BIOS_POWER_SCHEDULE_AVAILABLE=false
    BIOS_POWER_SCHEDULE_ERROR=""
    BIOS_CPU_FAN_PRESENT=true
    BIOS_FAN_MODE_WRITABLE=false
    BIOS_PWM_READABLE=true
    BIOS_WRITE_CONFIRMATION_REQUIRED=false
    BIOS_DIRECT_FAN_FALLBACK=false

    if ! bios_supported_model; then
        BIOS_LAST_ERROR="BIOS 控制支持 DXP2800 EM26、DX4600 / DX4600+ / DX4600 Pro、DXP4800、DXP4800 Plus / Pro、DXP4800S、DXP480T Plus 与 DXP6800 / Plus / Pro、DXP8800 / Pro、DXP4800 GT"
        return 0
    fi
    BIOS_SUPPORTED=true
    if [[ "$BIOS_MODEL" == "idx6012" ]]; then
        BIOS_MAX_PWM=198
        BIOS_EXPERIMENTAL=true
        BIOS_CPU_FAN_PRESENT=false
        BIOS_FAN_MODE_WRITABLE=true
    fi
    if [[ "$BIOS_MODEL" == "dxp4800gt" ]]; then
        BIOS_MAX_PWM=198
        BIOS_EXPERIMENTAL=true
    fi
    if [[ "$BIOS_MODEL" == "dxp480t_plus" ]]; then
        BIOS_FAN_WRITE_TARGET="all"
    elif [[ "$BIOS_MODEL" == "dxp2800" || "$BIOS_MODEL" == "dx4600" || "$BIOS_MODEL" == "dxp4800" || "$BIOS_MODEL" == "dxp4800s" ]]; then
        BIOS_EXPERIMENTAL=true
        BIOS_MIN_PWM=40
        BIOS_CPU_FAN_PRESENT=false
        BIOS_PWM_READABLE=true
        BIOS_WRITE_CONFIRMATION_REQUIRED=true
    elif [[ "$BIOS_MODEL" == "dxp6800" || "$BIOS_MODEL" == "dxp6800pro" || "$BIOS_MODEL" == "dxp6800plus" || "$BIOS_MODEL" == "dxp8800" || "$BIOS_MODEL" == "dxp8800pro" ]]; then
        BIOS_EXPERIMENTAL=true
    fi
    bios_write_confirmation_required && BIOS_WRITE_CONFIRMATION_REQUIRED=true
    if bios_direct_fan_fallback_active; then
        BIOS_DIRECT_FAN_FALLBACK=true
        BIOS_WRITE_CONFIRMATION_REQUIRED=true
    fi
    BIOS_BACKEND=$(bios_backend)
    if [[ "$BIOS_BACKEND" != "ugreenctl" ]]; then
        BIOS_LAST_ERROR="内置 UGREEN-NAS-Hardware 控制程序或机型插件不可用"
        if declare -F ugreen_log_rate_limited >/dev/null; then
            ugreen_log_rate_limited "bios-backend-${BIOS_MODEL}" 300 WARN \
                "bios.backend_unavailable" "$BIOS_LAST_ERROR" \
                "model=$BIOS_MODEL" "product=$BIOS_PRODUCT_NAME" "backend=$BIOS_BACKEND"
        fi
        BIOS_FAN_ERROR="$BIOS_LAST_ERROR"
        BIOS_STARTUP_ERROR="$BIOS_LAST_ERROR"
        BIOS_WOL_ERROR="$BIOS_LAST_ERROR"
        return 1
    fi
    if bios_read_cli_fans; then
        BIOS_AVAILABLE=true
    fi
    if bios_read_cli_startup; then
        BIOS_STARTUP_AVAILABLE=true
    fi
    if bios_wol_supported_model && bios_read_cli_wol; then
        BIOS_WOL_AVAILABLE=true
    fi
    bios_read_power_schedule "${SETTINGS_FILE:-${VAR_DIR:-/tmp}/settings.conf}"
    bios_read_thermal_snapshot >/dev/null 2>&1 || true
    BIOS_LAST_ERROR="$BIOS_FAN_ERROR"
    $BIOS_AVAILABLE || $BIOS_STARTUP_AVAILABLE || $BIOS_WOL_AVAILABLE
}

bios_set_fan() {
    local channel="$1" pwm="$2" model output
    # Direct Super I/O is an experimental fallback when it87 hwmon has been
    # intentionally removed. --force is an explicit acknowledgement only;
    # ugreenctl still requires exact DMI, chip-ID and owner checks.
    local -a args=(--force --apply)
    BIOS_LAST_ERROR=""
    bios_supported_model || { BIOS_LAST_ERROR="BIOS 控制支持 DXP2800 EM26、DX4600 / DX4600+ / DX4600 Pro、DXP4800、DXP4800 Plus / Pro、DXP4800S、DXP480T Plus 与 DXP6800 / Plus / Pro、DXP8800 / Pro、DXP4800 GT"; return 1; }
    model=$(bios_detected_profile)
    case "$model" in
        idx6012)
            [[ "$pwm" =~ ^[0-9]+$ ]] && (( pwm >= 40 && pwm <= 198 )) || { BIOS_LAST_ERROR="iDX6012 PWM 必须在 40 到 198 之间"; return 1; }
            [[ "$channel" == sys ]] || { BIOS_LAST_ERROR="iDX6012 仅支持两路系统风扇同步调速"; return 1; }
            ;;
        dxp4800gt)
            [[ "$pwm" =~ ^[0-9]+$ ]] && (( pwm >= 40 && pwm <= 198 )) || { BIOS_LAST_ERROR="DXP4800 GT PWM 必须在 40 到 198 之间"; return 1; }
            [[ "$channel" == "cpu" || "$channel" == "sys" ]] || { BIOS_LAST_ERROR="DXP4800 GT 仅支持 CPU 或系统风扇"; return 1; }
            ;;
        dxp2800|dx4600|dxp4800|dxp4800s)
            [[ "$pwm" =~ ^[0-9]+$ ]] && (( pwm >= 40 && pwm <= 255 )) || {
                BIOS_LAST_ERROR="单风扇机型 PWM 必须在 40 到 255 之间"
                return 1
            }
            [[ "$channel" == "sys" ]] || {
                BIOS_LAST_ERROR="单风扇机型仅支持系统风扇写入"
                return 1
            }
            ;;
        dxp6800|dxp6800pro|dxp6800plus|dxp8800|dxp8800pro)
            [[ "$pwm" =~ ^[0-9]+$ ]] && (( pwm >= 40 && pwm <= 255 )) || {
                BIOS_LAST_ERROR="DXP6800 / Plus / Pro、DXP8800 / Pro PWM 必须在 40 到 255 之间"
                return 1
            }
            [[ "$channel" == "cpu" || "$channel" == "sys" ]] || {
                BIOS_LAST_ERROR="DXP6800 / Plus / Pro、DXP8800 / Pro 仅支持 CPU 或成对系统风扇写入"
                return 1
            }
            ;;
        dxp480t_plus)
            [[ "$pwm" =~ ^[0-9]+$ ]] && (( pwm >= 40 && pwm <= 255 )) || {
                BIOS_LAST_ERROR="PWM 必须在 40 到 255 之间"
                return 1
            }
            [[ "$channel" == "cpu" || "$channel" == "all" ]] || {
                BIOS_LAST_ERROR="DXP480T Plus 仅支持 CPU 或系统风扇对写入"
                return 1
            }
            ;;
        *)
            [[ "$pwm" =~ ^[0-9]+$ ]] && (( pwm >= 40 && pwm <= 255 )) || {
                BIOS_LAST_ERROR="PWM 必须在 40 到 255 之间"
                return 1
            }
            [[ "$channel" == "cpu" || "$channel" == "sys" ]] || {
                BIOS_LAST_ERROR="未知风扇通道"
                return 1
            }
            ;;
    esac
    if ! output=$(bios_cli "${args[@]}" fan set "$channel" "$pwm" 2>&1); then
        bios_set_error_from_output "$output" "设置风扇 PWM 失败"
        _bios_log_error "bios.fan_set_failed" "$BIOS_LAST_ERROR" \
        "model=$model" "channel=$channel" "pwm=$pwm" "forced=$([[ "$model" == "dxp2800" || "$model" == "dx4600" || "$model" == "dxp4800" || "$model" == "dxp4800s" || "$model" == "dxp6800" || "$model" == "dxp6800pro" || "$model" == "dxp6800plus" || "$model" == "dxp8800" || "$model" == "dxp8800pro" ]] && echo true || echo false)" \
            "output=$output"
        return 1
    fi
    _bios_log_info "bios.fan_set" "风扇 PWM 写入成功" \
        "model=$model" "channel=$channel" "pwm=$pwm" "forced=true"
}

bios_set_fan_mode() {
    local channel="$1" mode="$2"
    BIOS_LAST_ERROR=""
    if [[ "$(bios_detected_profile)" == idx6012 && "$channel" == sys && "$mode" == auto ]]; then
        local output
        if ! output=$(bios_cli --force --apply fan mode sys auto 2>&1); then
            bios_set_error_from_output "$output" "恢复智能模式失败"
            return 1
        fi
        return 0
    fi
    BIOS_LAST_ERROR="暂时只开放手动 PWM 写入；pwm*_enable=2 不是原厂 hwmonitor 软件温控曲线"
    _bios_log_debug "bios.fan_mode_rejected" "$BIOS_LAST_ERROR" \
        "channel=$channel" "mode=$mode"
    return 1
}

bios_set_startup() {
    local policy="$1" upstream_policy output model
    local -a args=(--apply)
    BIOS_LAST_ERROR=""
    bios_supported_model || { BIOS_LAST_ERROR="当前机型不支持来电启动策略"; return 1; }
    model=$(bios_detected_profile)
    # DXP4800 Plus / Pro use the firmware-recovered IT8613 AC-recovery
    # path too.  Keep the app adapter aligned with ugreenctl: every
    # protected startup-policy write carries both explicit write guards.
    [[ "$model" == "dxp2800" || "$model" == "dx4600" || "$model" == "dxp4800" || "$model" == "dxp4800_plus" || "$model" == "dxp4800_pro" || "$model" == "dxp4800s" || "$model" == "dxp6800" || "$model" == "dxp6800pro" || "$model" == "dxp6800plus" || "$model" == "dxp8800" || "$model" == "dxp8800pro" || "$model" == "dxp4800gt" ]] && args=(--force --apply)
    if [[ "$model" == "dxp4800gt" || "$model" == idx6012 ]]; then
        args=(--force --apply)
        [[ "$policy" == "on" || "$policy" == "off" ]] || { BIOS_LAST_ERROR="当前机型不支持恢复断电前状态"; return 1; }
    fi
    case "$policy" in
        on|off) upstream_policy="$policy" ;;
        last) upstream_policy="restore" ;;
        *) BIOS_LAST_ERROR="未知来电启动策略"; return 1 ;;
    esac
    if ! output=$(bios_cli "${args[@]}" power startup set "$upstream_policy" 2>&1); then
        bios_set_error_from_output "$output" "设置来电启动策略失败"
        _bios_log_error "bios.startup_set_failed" "$BIOS_LAST_ERROR" \
            "model=$model" "policy=$policy" "upstream_policy=$upstream_policy" "output=$output"
        return 1
    fi
    local result_message="来电启动策略写入成功"
    [[ "$model" == "dxp4800gt" ]] && result_message="来电启动命令已发送；持久化策略无法回读"
    _bios_log_info "bios.startup_set" "$result_message" \
        "model=$model" "policy=$policy" "upstream_policy=$upstream_policy" \
        "forced=$([[ "$model" == "dxp2800" || "$model" == "dx4600" || "$model" == "dxp4800" || "$model" == "dxp4800_plus" || "$model" == "dxp4800_pro" || "$model" == "dxp4800s" || "$model" == "dxp6800" || "$model" == "dxp6800pro" || "$model" == "dxp6800plus" || "$model" == "dxp8800" || "$model" == "dxp8800pro" || "$model" == "dxp4800gt" ]] && echo true || echo false)"
}

# The upstream command writes and verifies live registers, not BIOS NVRAM.
# Save only an explicitly selected policy after a successful guarded write.
bios_set_startup_saved() {
    local policy="$1" product
    BIOS_LAST_ERROR=""
    bios_supported_model || { BIOS_LAST_ERROR="当前机型不支持来电启动策略"; return 1; }
    if [[ -z "${SETTINGS_FILE:-}" ]] || ! declare -F settings_set >/dev/null; then
        BIOS_LAST_ERROR="来电启动配置服务不可用"
        return 1
    fi
    if ! product=$(hardware_detected_product_name) || [[ -z "$product" ]]; then
        BIOS_LAST_ERROR="无法读取精确机型，未写入来电启动策略"
        return 1
    fi
    bios_set_startup "$policy" || return 1
    if ! settings_set "$SETTINGS_FILE" bios startup_selection "${product}|${policy}"; then
        BIOS_LAST_ERROR="来电启动已写入硬件，但保存失败；重启后无法自动恢复，请重新设置"
        _bios_log_error "bios.startup_save_failed" "$BIOS_LAST_ERROR"
        return 1
    fi
}

bios_startup_restore() {
    local selection product policy
    BIOS_LAST_ERROR=""
    bios_supported_model || return 0
    [[ -n "${SETTINGS_FILE:-}" ]] && declare -F settings_get >/dev/null || {
        BIOS_LAST_ERROR="来电启动配置服务不可用"; return 1;
    }
    if ! selection=$(settings_get "$SETTINGS_FILE" bios startup_selection ""); then
        BIOS_LAST_ERROR="读取保存的来电启动策略失败"
        return 1
    fi
    [[ -n "$selection" ]] || return 0
    if ! product=$(hardware_detected_product_name) || [[ -z "$product" ]]; then
        BIOS_LAST_ERROR="无法读取精确机型，未恢复来电启动策略"
        return 1
    fi
    # Bind the saved choice to exact DMI, including variants sharing a plugin.
    [[ "${selection%%|*}" == "$product" ]] || return 0
    policy="${selection#*|}"
    case "$policy" in
        on|off|last) ;;
        *) BIOS_LAST_ERROR="保存的来电启动策略无效"; return 1 ;;
    esac
    bios_set_startup "$policy" || return 1
    _bios_log_info "bios.startup_restored" "已恢复保存的来电启动策略" "policy=$policy"
}

bios_set_wol() {
    local policy="$1" interface="${2:-}" output model
    local -a args=(--force --apply)

    BIOS_LAST_ERROR=""
    model=$(bios_detected_profile)
    bios_wol_supported_model || {
        BIOS_LAST_ERROR="当前机型没有可用的网络唤醒适配"
        return 1
    }
    [[ "$policy" =~ ^(on|off)$ ]] || {
        BIOS_LAST_ERROR="未知网络唤醒策略"
        return 1
    }
    if bios_wol_requires_interface "$model"; then
        [[ -n "$interface" ]] || interface=$(bios_wol_selected_interface)
        [[ "$interface" =~ ^[a-zA-Z0-9_.-]{1,15}$ && "$interface" != . && "$interface" != .. ]] || {
            BIOS_LAST_ERROR="请选择有效的物理有线网卡"; return 1;
        }
        args+=(--interface "$interface")
    elif [[ -n "$interface" ]]; then
        BIOS_LAST_ERROR="当前机型使用已确认的自动网口映射"; return 1
    fi
    if ! output=$(bios_cli "${args[@]}" network wol set "$policy" 2>&1); then
        bios_set_error_from_output "$output" "设置网络唤醒失败"
        _bios_log_error "bios.wol_set_failed" "$BIOS_LAST_ERROR" \
            "model=$model" "policy=$policy" "output=$output"
        return 1
    fi
    if bios_wol_requires_interface "$model" && declare -F settings_set >/dev/null; then
        settings_set "$SETTINGS_FILE" bios wol_interface "$interface" || {
            BIOS_LAST_ERROR="网络唤醒已设置，但所选网卡保存失败"; return 1;
        }
    fi
    _bios_log_info "bios.wol_set" "网络唤醒策略写入成功" \
        "model=$model" "policy=$policy" "forced=true"
}

# Persist application choices only; all hardware operations remain upstream.
bios_saved_identity() {
    local model product revision
    model=$(bios_detected_profile); [[ "$model" != unknown ]] || return 1
    product=$(hardware_detected_product_name) || return 1
    revision=$(hardware_detected_product_version) || return 1
    [[ -n "$product" && "$product$revision" != *'|'* ]] || return 1
    printf '%s:%s:%s' "$model" "$product" "$revision"
}

bios_set_fan_saved() {
    local channel="$1" pwm="$2" identity saved old cpu sys all
    identity=$(bios_saved_identity) || { BIOS_LAST_ERROR="无法绑定精确机型，未写入固定转速"; return 1; }
    saved=$(settings_get "$SETTINGS_FILE" bios fixed_selection "") || return 1
    IFS='|' read -r old cpu sys all <<< "$saved"
    [[ "$old" == "$identity" ]] || { cpu=""; sys=""; all=""; }
    bios_set_fan "$channel" "$pwm" || return 1
    case "$channel" in cpu) cpu="$pwm" ;; sys) sys="$pwm" ;; all) all="$pwm" ;; esac
    if ! settings_set "$SETTINGS_FILE" bios fixed_selection "$identity|$cpu|$sys|$all" ||
       ! settings_set "$SETTINGS_FILE" fan_curve enabled false; then
        BIOS_LAST_ERROR="固定转速已写入，但保存失败；重启恢复未确认"; return 1
    fi
}

bios_fixed_restore() {
    local identity saved old cpu sys all
    [[ "$(settings_get "$SETTINGS_FILE" fan_curve enabled false)" != true ]] || return 0
    saved=$(settings_get "$SETTINGS_FILE" bios fixed_selection "") || return 1
    [[ -n "$saved" ]] || return 0
    identity=$(bios_saved_identity) || return 1
    IFS='|' read -r old cpu sys all <<< "$saved"
    [[ "$old" == "$identity" ]] || return 0
    bios_fan_curve_stop true || return 1
    [[ -z "$cpu" ]] || bios_set_fan cpu "$cpu" || return 1
    [[ -z "$sys" ]] || bios_set_fan sys "$sys" || return 1
    [[ -z "$all" ]] || bios_set_fan all "$all" || return 1
}

bios_set_wol_saved() {
    local policy="$1" interface="${2:-}" identity
    identity=$(bios_saved_identity) || { BIOS_LAST_ERROR="无法绑定精确机型，未写入 WOL"; return 1; }
    if [[ -z "$interface" ]] && bios_wol_requires_interface; then
        interface=$(bios_wol_selected_interface)
    fi
    bios_set_wol "$policy" "$interface" || return 1
    settings_set "$SETTINGS_FILE" bios wol_selection "$identity|$policy|$interface" || {
        BIOS_LAST_ERROR="网络唤醒已写入，但保存失败；重启恢复未确认"; return 1;
    }
}

bios_wol_restore() {
    local saved identity old policy interface
    saved=$(settings_get "$SETTINGS_FILE" bios wol_selection "") || return 1
    [[ -n "$saved" ]] || return 0
    identity=$(bios_saved_identity) || return 1
    IFS='|' read -r old policy interface <<< "$saved"
    [[ "$old" == "$identity" ]] || return 0
    bios_set_wol "$policy" "$interface"
}

bios_restore_runtime_choices() (
    mkdir -p "$(dirname "$(bios_fan_curve_pid_path)")" || return 1
    exec 8>"$(dirname "$(bios_fan_curve_pid_path)")/bios-write.lock" || return 1
    flock -w 15 8 || return 1
    bios_wol_restore || _bios_log_error "bios.wol_restore_failed" "$BIOS_LAST_ERROR"
    if [[ "$(settings_get "$SETTINGS_FILE" fan_curve enabled false)" == true ]]; then
        bios_fan_curve_restore
    else
        bios_fixed_restore
    fi
)

bios_set_auto_saved() {
    local was_running=false error
    bios_fan_curve_running && was_running=true
    bios_fan_curve_stop true || return 1
    if ! bios_set_fan_mode sys auto; then
        error="$BIOS_LAST_ERROR"
        $was_running && bios_fan_curve_restore >/dev/null 2>&1
        BIOS_LAST_ERROR="$error"; return 1
    fi
    settings_set "$SETTINGS_FILE" bios fixed_selection "" &&
    settings_set "$SETTINGS_FILE" fan_curve enabled false || {
        BIOS_LAST_ERROR="智能模式已写入，但保存失败"; return 1;
    }
}
