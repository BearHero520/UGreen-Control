#!/bin/bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
LIB="$ROOT/App.Native.UGreenLED/app/server/lib"
API="$ROOT/App.Native.UGreenLED/app/ui/api.cgi"
DAEMON="$ROOT/App.Native.UGreenLED/app/server/led_daemon.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }
assert_contains() { [[ "$1" == *"$2"* ]] || fail "missing [$2] in [$1]"; }

mkdir -p "$TMP/bin" "$TMP/var/log" "$TMP/runtime"
if ! command -v flock >/dev/null 2>&1; then
  cat > "$TMP/bin/flock" <<'EOF'
#!/bin/sh
exit 0
EOF
  chmod +x "$TMP/bin/flock"
  export PATH="$TMP/bin:$PATH"
fi

CLI_LOG="$TMP/cli.log"
MOCK_CLI="$TMP/ugreen_leds_cli"
cat > "$MOCK_CLI" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$CLI_LOG"
case "$*" in
  *"-status"*) echo "disk1: status = on, brightness = 64, color = RGB(255, 255, 0)" ;;
esac
exit 0
EOF
chmod +x "$MOCK_CLI"

MOCK_UGREENCTL="$TMP/ugreenctl"
mkdir -p "$TMP/models"
cat > "$MOCK_UGREENCTL" <<'EOF'
#!/bin/sh
case "$*" in
  *"disk map --tsv"*)
    printf 'device\tinterface\tslot_name\tled\n'
    printf '/dev/sdf\tsata\tata6\tdisk6\n'
    printf '/dev/sde\tsata\tata4\tdisk4\n'
    printf '/dev/sdd\tsata\tata2\tdisk2\n'
    printf '/dev/sdc\tsata\tata5\tdisk5\n'
    printf '/dev/sdb\tsata\tata3\tdisk3\n'
    printf '/dev/sda\tsata\tata1\tdisk1\n'
    printf '/dev/nvme0n1\tnvme\tnvme1\t-\n'
    exit 0
    ;;
  *"model"*)
    printf 'dxp8800pro\n'
    exit 0
    ;;
esac
exit 1
EOF
chmod +x "$MOCK_UGREENCTL"

export TRIM_APPDEST="$ROOT/App.Native.UGreenLED/app"
export TRIM_PKGVAR="$TMP/var"
export UGREEN_RUNTIME_DIR="$TMP/runtime"
export UGREEN_PRODUCT_NAME="DXP8800 Pro"
export UGREEN_CLI_OVERRIDE="$MOCK_CLI" CLI_LOG
export UGREENCTL_BINARY="$MOCK_UGREENCTL" UGREENCTL_PLUGIN_DIR="$TMP/models"

cat > "$TMP/var/settings.conf" <<'EOF'
[mode]
global=smart
[hardware]
profile=dxp8800
backend=cli
[behavior]
disk_map_mode=auto
manage_power=true
manage_netdev=true
[disk_colors]
active=0 255 0
idle=255 255 0
standby=0 100 255
deep_sleep=40 0 80
offline=off
[disk_brightness]
active=128
idle=64
standby=40
deep_sleep=24
offline=0
[disk_map]
/dev/sdf=disk6
/dev/sde=disk4
/dev/sdd=disk2
/dev/sdc=disk5
/dev/sdb=disk3
/dev/sda=disk1
EOF

# 1. Offline /about/readme fallback must return bundled README.md with ok:true.
readme_json=$(ABOUT_README_RAW_URL="file:///nonexistent/readme.md" PATH_INFO="/about/readme" QUERY_STRING="force=1" REQUEST_METHOD="GET" CONTENT_LENGTH=0 bash "$API" | tail -n 1)
assert_contains "$readme_json" '"ok":true'
assert_contains "$readme_json" 'UGREEN'

# 2. /mapping natural bay order check (using saved-auto fallback so host /dev/sd* nodes are not required)
mapping_json=$(UGREENCTL_BINARY="$TMP/nonexistent-ugreenctl" PATH_INFO="/mapping" QUERY_STRING="" REQUEST_METHOD="GET" CONTENT_LENGTH=0 bash "$API" | tail -n 1)
order=$(grep -o '"led":"disk[0-9]*"' <<< "$mapping_json" | tr -d '\r' | paste -sd, -)
[[ "$order" == '"led":"disk1","led":"disk2","led":"disk3","led":"disk4","led":"disk5","led":"disk6"' ]] || \
  fail "expected natural disk1..disk6 order, got [$order]"

# 3. Verify smart mode batches steady disk colors and empty bays into batch CLI calls.
(
  SETTINGS_FILE="$TMP/var/settings.conf"
  DISK_STATUS_FILE="$TMP/runtime/disk_status.tsv"
  NET_STATUS_FILE="$TMP/runtime/net_status.tsv"
  LED_API_CACHE_DIR="$TMP/runtime/led_cache"
  DISK_IO_CACHE_DIR="$TMP/runtime/disk_io"
  UGREEN_CLI="$MOCK_CLI"
  mkdir -p "$LED_API_CACHE_DIR" "$DISK_IO_CACHE_DIR"
  source "$LIB/settings.sh"
  source "$LIB/hardware_profile.sh"
  source "$LIB/led_api.sh"
  source "$LIB/disk_map.sh"
  source "$LIB/disk_state.sh"
  source "$LIB/net_state.sh"
  source "$LIB/led_apply.sh"

  disk_inventory_is_block() { return 0; }
  disk_inventory_rows() {
    cat <<'INV'
/dev/sdf|5:0:0:0|S6|HDD|8T|sata
/dev/sde|3:0:0:0|S4|HDD|8T|sata
/dev/sdd|1:0:0:0|S2|HDD|8T|sata
/dev/sdc|4:0:0:0|S5|HDD|8T|sata
/dev/sdb|2:0:0:0|S3|HDD|8T|sata
/dev/sda|0:0:0:0|S1|HDD|8T|sata
/dev/nvme0n1||NV0|SSD|1T|nvme
/dev/nvme1n1||NV1|OS-SSD|128G|nvme
INV
  }
  disk_detect_smart_sample() { echo "idle|12|34|46"; }
  net_sample_speed() { echo "10|20|30"; }
  net_detect_state_cached() { echo "connected|1|0"; }

  eval "$(sed -n '/^positive_int()/,/^daemon_sleep()/p' "$DAEMON" | sed '$d')"
  declare -A DISK_STATE_CACHE=() NET_STATE_CACHE=() LOG_THROTTLE=()
  LAST_HOTPLUG_CHECK=0
  LAST_DEVICE_HASH=""
  DAEMON_RUN=true
  MAPPING_READY=false
  log() { :; }
  log_limited() { :; }
  ugreen_log_info() { :; }

  : > "$CLI_LOG"
  ensure_mapping
  tick_mode_on
  grep -Fq '/dev/nvme1n1||idle|12|34|46|' "$DISK_STATUS_FILE" || fail "mode=on did not sample unmapped NVMe state"

  led_clear_cache
  : > "$CLI_LOG"
  tick_mode_smart
  grep -Fq 'disk1 disk2 disk3 disk4 disk5 disk6 -color 255 255 0 -brightness 64 -on --force --apply' "$CLI_LOG" || \
    fail "smart mode did not batch disk1..disk6 steady idle color: $(cat "$CLI_LOG")"
  grep -Fq 'disk7 disk8 -off --force --apply' "$CLI_LOG" || \
    fail "smart mode did not batch unmapped disk7..disk8 off: $(cat "$CLI_LOG")"
)

echo "smart batching, natural mapping order, mode=on NVMe telemetry, and offline README tests passed"
