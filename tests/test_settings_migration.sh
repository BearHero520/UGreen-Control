#!/bin/bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
LIB="$ROOT/App.Native.UGreenLED/app/server/lib"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }

source "$LIB/settings.sh"
source "$LIB/hardware_profile.sh"

# 1. Legacy settings migration preserves user colors and manual position mode.
LEGACY_CONF="$TMP/legacy.conf"
cat > "$LEGACY_CONF" <<'EOF'
[mode]
global=invalid_mode
[hardware]
backend=dkms
profile=auto
write_protocol=invalid_proto
n76_direct=yes
[behavior]
disk_map_mode=manual
[disk_colors]
active=12 34 56
[manual_disk_map]
hctl_2_0_0_0=disk1
EOF

settings_migrate_compat "$LEGACY_CONF"
[[ "$(settings_get "$LEGACY_CONF" hardware backend "")" == "cli" ]] || fail "backend did not migrate to cli"
[[ "$(settings_get "$LEGACY_CONF" hardware write_protocol "")" == "auto" ]] || fail "write_protocol did not reset to auto"
[[ "$(settings_get "$LEGACY_CONF" hardware n76_direct "")" == "auto" ]] || fail "n76_direct did not reset to auto"
[[ "$(settings_get "$LEGACY_CONF" mode global "")" == "smart" ]] || fail "mode did not reset to smart"
[[ "$(settings_get "$LEGACY_CONF" behavior disk_map_mode "")" == "position" ]] || fail "manual disk_map_mode was wiped instead of migrating to position"
[[ "$(settings_get "$LEGACY_CONF" disk_colors active "")" == "12 34 56" ]] || fail "user disk color was not preserved"
[[ "$(settings_get "$LEGACY_CONF" manual_disk_map hctl_2_0_0_0 "")" == "disk1" ]] || fail "manual_disk_map entry was lost"

# 2. DXP480T Plus bus 0 fallback only triggers for dxp480t_plus when sysfs I801 name is absent.
UGREEN_N76_BUS_CANDIDATES=""
if [[ ! -d /sys/class/i2c-adapter ]]; then
    [[ "$(hardware_n76_direct_bus_candidates dxp480t_plus)" == "0" ]] || fail "dxp480t_plus did not fall back to bus 0"
    [[ -z "$(hardware_n76_direct_bus_candidates dh2600)" ]] || fail "dh2600 unexpectedly guessed bus 0"
fi

# 3. install_callback creates default settings on fresh install and migrates existing settings on upgrade.
APP_DIR="$TMP/app"
VAR_DIR="$TMP/var"
RUN_DIR="$TMP/run"
mkdir -p "$APP_DIR/server/bin" "$APP_DIR/server/lib" "$APP_DIR/ui" "$APP_DIR/cmd" "$VAR_DIR" "$RUN_DIR"
cp "$LIB/logging.sh" "$APP_DIR/server/lib/logging.sh"
cp "$LIB/settings.sh" "$APP_DIR/server/lib/settings.sh"
printf '#!/bin/bash\nexit 0\n' > "$APP_DIR/server/led_daemon.sh"
printf '#!/bin/bash\nexit 0\n' > "$APP_DIR/ui/api.cgi"
printf '#!/bin/bash\nexit 0\n' > "$APP_DIR/server/bin/ugreen_leds_cli"
if command -v sha256sum >/dev/null 2>&1; then
    sha=$(sha256sum "$APP_DIR/server/bin/ugreen_leds_cli" | awk '{print $1}')
else
    sha=$(openssl dgst -sha256 "$APP_DIR/server/bin/ugreen_leds_cli" | awk '{print $NF}')
fi
printf '%s  ugreen_leds_cli\n' "$sha" > "$APP_DIR/server/bin/ugreen_leds_cli.sha256"
cp "$ROOT/App.Native.UGreenLED/cmd/install_callback" "$APP_DIR/cmd/install_callback"

# Fresh install (no settings.conf and no default_settings.conf file)
TRIM_APPDEST="$APP_DIR" TRIM_PKGVAR="$VAR_DIR" UGREEN_RUNTIME_DIR="$RUN_DIR" \
    bash "$APP_DIR/cmd/install_callback"
[[ -f "$VAR_DIR/settings.conf" ]] || fail "fresh install_callback did not create settings.conf"
grep -Fq '[disk_colors]' "$VAR_DIR/settings.conf" || fail "fresh settings.conf missing [disk_colors]"
! grep -Fq 'install.settings_migration_failed' "$VAR_DIR/log/app.log" || fail "fresh install logged migration failure"

# Upgrade install with legacy backend & manual disk_map_mode
cp "$LEGACY_CONF" "$VAR_DIR/settings.conf"
cat > "$VAR_DIR/settings.conf" <<'EOF'
[hardware]
backend=sysfs
[behavior]
disk_map_mode=manual
EOF
TRIM_APPDEST="$APP_DIR" TRIM_PKGVAR="$VAR_DIR" UGREEN_RUNTIME_DIR="$RUN_DIR" \
    bash "$APP_DIR/cmd/install_callback"
[[ "$(settings_get "$VAR_DIR/settings.conf" hardware backend "")" == "cli" ]] || fail "upgrade install_callback did not migrate backend"
[[ "$(settings_get "$VAR_DIR/settings.conf" behavior disk_map_mode "")" == "position" ]] || fail "upgrade install_callback did not migrate manual map mode"
! grep -Fq 'install.settings_migration_failed' "$VAR_DIR/log/app.log" || fail "upgrade install logged migration failure"

echo "settings migration and install_callback tests passed"
