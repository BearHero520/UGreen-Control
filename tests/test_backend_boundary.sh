#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
app="$root/App.Native.UGreenLED"

search_re() {
    if command -v rg >/dev/null 2>&1; then
        rg "$@"
    else
        local -a args=()
        for arg in "$@"; do
            [[ "$arg" == "-n" || "$arg" == "-i" ]] && args+=("$arg") || args+=("$arg")
        done
        grep -E "${args[@]}"
    fi
}

forbidden_re='(i2cset|i2cget|/dev/port|/dev/i2c|ioctl|ioperm|outb|inb|modprobe|insmod|rmmod|tee[[:space:]]+/sys|>[[:space:]]*/sys|dd[[:space:]].*of=)'

for file in \
    "$app/cmd/main" \
    "$app/cmd/install_callback"; do
    filtered=$(sed -e 's/command -v modprobe//g' -e 's/modprobe i2c-dev//g' "$file")
    if printf '%s\n' "$filtered" | search_re -n -i "$forbidden_re"; then
        printf 'forbidden local hardware access in %s\n' "$file" >&2
        exit 1
    fi
done

for file in \
    "$app/app/server/lib/led_api.sh" \
    "$app/app/server/lib/disk_map.sh" \
    "$app/app/server/lib/bios_control.sh"; do
    if search_re -n -i "$forbidden_re" "$file"; then
        printf 'forbidden local hardware access in %s\n' "$file" >&2
        exit 1
    fi
done

search_re -n 'disk_upstream_map_tsv|disk map --tsv' "$app/app/server/lib/disk_map.sh" >/dev/null
search_re -n 'bios_cli|UGREEN-NAS-Hardware' "$app/app/server/lib/bios_control.sh" >/dev/null
search_re -n 'UGREEN_CLI|ugreen_leds_cli' "$app/app/server/lib/led_api.sh" >/dev/null

printf 'backend boundary checks passed\n'
