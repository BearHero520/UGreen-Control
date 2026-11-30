#!/bin/bash
# 根据配置应用灯光（依赖 led_api.sh settings.sh）

default_section_color() {
    case "${1}:${2}" in
        disk:active) echo "0 255 0" ;;
        disk:idle) echo "255 255 0" ;;
        disk:standby) echo "0 100 255" ;;
        disk:deep_sleep) echo "40 0 80" ;;
        disk:offline) echo "off" ;;
        netdev:disconnected) echo "255 0 0" ;;
        netdev:connected) echo "0 80 255" ;;
        netdev:vpn) echo "160 0 255" ;;
        *) echo "128 128 128" ;;
    esac
}

resolve_disk_state_led_spec() {
    local state_key="$1" settings="$2" color brightness
    color=$(settings_get "$settings" disk_colors "$state_key" "$(default_section_color disk "$state_key")")
    brightness=$(settings_get "$settings" disk_brightness "$state_key" "64")
    if [[ -z "$color" || "$color" == "off" || "$brightness" == "0" ]]; then
        printf 'off|0\n'
    else
        printf '%s|%s\n' "$color" "$brightness"
    fi
}

apply_color_from_settings() {
    local led="$1" section="$2" state_key="$3" settings="$4"
    local color brightness

    color=$(settings_get "$settings" "${section}_colors" "$state_key" "$(default_section_color "$section" "$state_key")")
    brightness=$(settings_get "$settings" "${section}_brightness" "$state_key" "64")

    if [[ -z "$color" || "$color" == "off" || "$brightness" == "0" ]]; then
        led_set_off "$led"
        return 0
    fi

    led_set_color "$led" $color "$brightness"
}

# 根据速度选择三档闪动频率：速度越高，周期越短。
activity_blink_period() {
    local speed="${1:-0}" threshold="${2:-1}"
    (( threshold < 1 )) && threshold=1
    if (( speed >= threshold * 16 )); then
        echo 260
    elif (( speed >= threshold * 4 )); then
        echo 480
    else
        echo 820
    fi
}

apply_color_blink_from_settings() {
    local led="$1" section="$2" state_key="$3" settings="$4" period_ms="$5"
    local color brightness on_ms
    color=$(settings_get "$settings" "${section}_colors" "$state_key" "$(default_section_color "$section" "$state_key")")
    brightness=$(settings_get "$settings" "${section}_brightness" "$state_key" "64")
    if [[ -z "$color" || "$color" == "off" || "$brightness" == "0" ]]; then
        led_set_off "$led"
        return
    fi
    on_ms=$((period_ms / 3))
    (( on_ms < 80 )) && on_ms=80
    (( on_ms > 240 )) && on_ms=240
    led_set_blink "$led" $color "$period_ms" "$on_ms" "$brightness" || \
        led_set_color "$led" $color "$brightness"
}

apply_disk_state_led() {
    local led="$1" state="$2" settings="$3"
    apply_color_from_settings "$led" "disk" "$state" "$settings"
}

apply_disk_activity_led() {
    local led="$1" state="$2" settings="$3" speed="$4" threshold="$5"
    local period
    period=$(activity_blink_period "$speed" "$threshold")
    apply_color_blink_from_settings "$led" "disk" "$state" "$settings" "$period"
}

apply_netdev_state() {
    local state="$1" settings="$2" led="${3:-netdev}"
    apply_color_from_settings "$led" "netdev" "$state" "$settings"
}

apply_netdev_activity() {
    local state="$1" settings="$2" speed="$3" threshold="$4" led="${5:-netdev}"
    local period
    period=$(activity_blink_period "$speed" "$threshold")
    apply_color_blink_from_settings "$led" "netdev" "$state" "$settings" "$period"
}

resolve_power26_color() {
    local settings="$1" color="preserve"
    if [[ "${LED_BACKEND_ACTIVE:-}" == "n76-direct" || -n "${LED_N76_DIRECT_SPEC:-}" ]]; then
        color=$(settings_get "$settings" power26 color "preserve")
        case "$color" in preserve|white|orange) ;; *) color="preserve" ;; esac
    fi
    printf '%s\n' "$color"
}

apply_power26_from_settings() {
    local settings="$1" color effect
    color=$(resolve_power26_color "$settings")
    effect=$(settings_get "$settings" power26 effect "steady")
    case "$effect" in steady|fast|slow) ;; network) effect="steady" ;; *) effect="steady" ;; esac
    led_set_power26_effect "$color" "$effect"
}

power26_network_effect() {
    local speed="${1:-0}" threshold="${2:-32}"
    [[ "$speed" =~ ^[0-9]+$ ]] || speed=0
    [[ "$threshold" =~ ^[0-9]+$ ]] || threshold=32
    (( threshold < 1 )) && threshold=1
    if (( speed < threshold )); then
        echo steady
    elif (( speed >= threshold * 4 )); then
        echo fast
    else
        echo slow
    fi
}

apply_power26_network_activity() {
    local settings="$1" speed="${2:-0}" color threshold effect
    color=$(resolve_power26_color "$settings")
    threshold=$(settings_get "$settings" power26 network_threshold_kbps "32")
    effect=$(power26_network_effect "$speed" "$threshold")
    led_set_power26_effect "$color" "$effect"
}

apply_power_smart() {
    local settings="$1"
    local color brightness
    if declare -F hardware_power26_controller >/dev/null && hardware_power26_controller; then
        apply_power26_from_settings "$settings"
        return
    fi
    color=$(settings_get "$settings" power smart_color "100 100 100")
    brightness=$(settings_get "$settings" power brightness "40")
    led_set_color "power" $color "$brightness"
}

apply_power_all_on() {
    local settings="$1"
    local color brightness
    if declare -F hardware_power26_controller >/dev/null && hardware_power26_controller; then
        apply_power26_from_settings "$settings"
        return
    fi
    color=$(settings_get "$settings" power all_on_color "180 180 180")
    brightness=$(settings_get "$settings" power brightness "64")
    led_set_color "power" $color "$brightness"
}

led_all_off_full() {
    local s
    local -a slots=()
    for s in power $(led_list_network_slots 2>/dev/null) $(led_list_disk_slots 2>/dev/null); do
        [[ "${DAEMON_RUN:-true}" == "true" ]] || return 0
        slots+=("$s")
    done
    if declare -F led_set_batch_off >/dev/null; then
        led_set_batch_off "${slots[@]}" 2>/dev/null
    else
        for s in "${slots[@]}"; do
            [[ "${DAEMON_RUN:-true}" == "true" ]] || return 0
            led_set_off "$s" 2>/dev/null
        done
    fi
}

led_all_on_full() {
    local settings="${1:-}" s color brightness
    local -a slots=() rgb=()
    if [[ -n "$settings" ]] && declare -F hardware_power26_controller >/dev/null && hardware_power26_controller; then
        apply_power26_from_settings "$settings"
        return
    fi
    color="200 200 200"
    brightness="64"
    if [[ -n "$settings" ]]; then
        color=$(settings_get "$settings" power all_on_color "200 200 200")
        brightness=$(settings_get "$settings" disk_brightness active "96")
    fi
    read -r -a rgb <<< "$color"
    for s in power $(led_list_network_slots 2>/dev/null) $(led_list_disk_slots 2>/dev/null); do
        [[ "${DAEMON_RUN:-true}" == "true" ]] || return 0
        slots+=("$s")
    done
    if (( ${#rgb[@]} == 3 )) && declare -F led_set_batch_color >/dev/null; then
        led_set_batch_color "${rgb[0]}" "${rgb[1]}" "${rgb[2]}" "$brightness" "${slots[@]}"
    else
        for s in "${slots[@]}"; do
            [[ "${DAEMON_RUN:-true}" == "true" ]] || return 0
            led_set_color "$s" $color "$brightness"
        done
    fi
}
