#!/bin/bash
# 硬盘身份和物理盘位由随包 UGREEN-NAS-Hardware 的 disk map 提供。
# 本文件只保存应用的手动绑定配置，并把上游 TSV 转成旧 API 使用的行格式。


disk_inventory_field() {
    local line="$1" key="$2"
    printf '%s\n' "$line" | sed -n "s/.*${key}=\"\\([^\"]*\\)\".*/\\1/p"
}

# Output includes NVMe namespaces (U.2 and M.2); form factor and LED slot
# cannot be inferred from nvme numbering. Never invent an HCTL for NVMe.
disk_inventory_is_block() { [[ -b "$1" ]]; }

# 输出：device|hctl|serial|model|size|transport
disk_inventory_rows() {
    local raw line name hctl serial model size transport dev type
    raw=$(lsblk -d -n -P -o NAME,TYPE,HCTL,SERIAL,MODEL,SIZE,TRAN 2>/dev/null || true)
    if [[ -n "$raw" ]]; then
        while IFS= read -r line; do
            [[ -n "$line" ]] || continue
            name=$(disk_inventory_field "$line" NAME)
            type=$(disk_inventory_field "$line" TYPE)
            [[ "$type" == "disk" ]] || continue
            hctl=$(disk_inventory_field "$line" HCTL)
            serial=$(disk_inventory_field "$line" SERIAL)
            model=$(disk_inventory_field "$line" MODEL)
            size=$(disk_inventory_field "$line" SIZE)
            transport=$(disk_inventory_field "$line" TRAN)
            dev="/dev/${name#/dev/}"
            [[ -n "$name" ]] && disk_inventory_is_block "$dev" || continue
            [[ "$name" != nvme* || -n "$transport" ]] || transport=nvme
            printf '%s|%s|%s|%s|%s|%s\n' "$dev" "$hctl" "$serial" "$model" "$size" "$transport"
        done <<< "$raw"
        return
    fi

    # 兼容不支持 lsblk -P 的旧环境；MODEL 可能包含空格，因此仅保证前三列稳定。
    while read -r name hctl serial model size; do
        dev="/dev/$name"
        [[ -n "$name" && -b "$dev" ]] || continue
        printf '%s|%s|%s|%s|%s|\n' "$dev" "$hctl" "$serial" "$model" "$size"
    done < <(lsblk -S -n -o NAME,HCTL,SERIAL,MODEL,SIZE 2>/dev/null)
}

disk_detect_by_hctl() {
    local dev hctl serial model size transport
    while IFS='|' read -r dev hctl serial model size transport; do
        printf '%s %s %s %s %s\n' "${dev#/dev/}" "$hctl" "$serial" "$model" "$size"
    done < <(disk_inventory_rows)
}

declare -g DISK_UPSTREAM_USED_FALLBACK=0

disk_run_upstream_cmd() {
    local binary="$1" directory="$2"
    shift 2
    if command -v timeout >/dev/null 2>&1; then
        timeout 5 "$binary" --plugin-dir "$directory" disk map --tsv "$@"
    else
        "$binary" --plugin-dir "$directory" disk map --tsv "$@"
    fi
}

disk_upstream_map_tsv() {
    local binary directory default_server="" detected="" out="" fb_out="" rc=0
    DISK_UPSTREAM_USED_FALLBACK=0
    if declare -F hardware_detected_product_name >/dev/null; then
        detected=$(hardware_detected_product_name 2>/dev/null || true)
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
            if out=$(disk_run_upstream_cmd "$binary" "$directory"); then
                rc=0
            else
                rc=$?
            fi
            if [[ $rc -eq 0 ]] && grep -Eq $'\tdisk[1-9]' <<< "$out"; then
                printf '%s\n' "$out"
                return 0
            fi
            if [[ "${detected^^}" != *GT* ]] && { [[ $rc -ne 0 ]] || grep -Eq $'\tsata\t' <<< "$out"; }; then
                if fb_out=$(disk_run_upstream_cmd "$binary" "$directory" --compat-fallback 2>/dev/null) && \
                   grep -Eq $'\tdisk[1-9]' <<< "$fb_out"; then
                    DISK_UPSTREAM_USED_FALLBACK=1
                    printf '%s\n' "$fb_out"
                    return 0
                fi
            fi
            [[ $rc -ne 0 ]] || printf '%s\n' "$out"
            return "$rc"
        done
    done
    return 127
}

# Output device|hctl|led|serial|interface|slot. The LED and physical-slot
# decisions come exclusively from the upstream TSV. Inventory data is joined
# only to preserve the application's existing manual-mapping format.
disk_build_mapping() {
    local rows header row dev interface slot led extra inv_dev inv_hctl inv_serial inv_model inv_size inv_transport
    declare -A inventory_hctl=() inventory_serial=()
    while IFS='|' read -r inv_dev inv_hctl inv_serial inv_model inv_size inv_transport; do
        [[ -n "$inv_dev" ]] || continue
        inventory_hctl["$inv_dev"]="$inv_hctl"
        inventory_serial["$inv_dev"]="$inv_serial"
    done < <(disk_inventory_rows)

    rows=$(disk_upstream_map_tsv) || return 1
    {
        IFS= read -r header
        [[ "$header" == $'device\tinterface\tslot_name\tled' ]] || return 1
        while IFS= read -r row; do
            IFS=$'\t' read -r dev interface slot led extra <<< "$row"
            [[ -z "$extra" && "$dev" =~ ^/dev/(sd[a-z]+|nvme[0-9]+n[0-9]+)$ ]] || return 1
            [[ "$interface" =~ ^(sata|nvme|u2)$ ]] || return 1
            [[ "$slot" == - || "$slot" =~ ^(ata|nvme)[1-9][0-9]*$ ]] || return 1
            [[ "$led" == - || "$led" =~ ^disk[1-9][0-9]*$ ]] || return 1
            [[ "$led" != - || "$slot" != - ]] || continue
            disk_inventory_is_block "$dev" || continue
            printf '%s|%s|%s|%s|%s|%s\n' \
                "$dev" "${inventory_hctl[$dev]:-}" "${led#-}" "${inventory_serial[$dev]:-}" \
                "$interface" "${slot#-}"
        done
    } <<< "$rows"
}

declare -gA DISK_LED_MAP=() DISK_MAP_INTERFACE=() DISK_MAP_SLOT=() DISK_MAP_SOURCE=()

disk_mapping_mode() {
    local settings="$1" mode
    mode=$(settings_get "$settings" behavior disk_map_mode "auto")
    case "$mode" in
        manual|position) echo "position" ;;
        disk) echo "disk" ;;
        *) echo "auto" ;;
    esac
}

disk_load_auto_mapping_from_settings() {
    local settings="$1" in_maps=0 line key val
    [[ -f "$settings" ]] || return 1
    while IFS= read -r line; do
        line="${line#"${line%%[![:space:]]*}"}"
        [[ -z "$line" || "$line" =~ ^# ]] && continue
        if [[ "$line" == "[disk_map]" ]]; then
            in_maps=1
            continue
        fi
        if [[ "$line" =~ ^\[ ]]; then
            in_maps=0
            continue
        fi
        if [[ $in_maps -eq 1 && "$line" =~ ^(/dev/[^=]+)=(disk[1-9][0-9]*)$ ]]; then
            key="${BASH_REMATCH[1]}"
            val="${BASH_REMATCH[2]}"
            DISK_LED_MAP["$key"]="$val"
            DISK_MAP_SOURCE["$key"]="saved-auto"
        fi
    done < "$settings"
    [[ ${#DISK_LED_MAP[@]} -gt 0 ]]
}

disk_load_auto_mapping_live() {
    local rows dev hctl led serial interface slot src="verified-topology"
    rows=$(disk_build_mapping) || return 1
    [[ "${DISK_UPSTREAM_USED_FALLBACK:-0}" == 1 ]] && src="compat-fallback"
    while IFS='|' read -r dev hctl led serial interface slot; do
        [[ -n "$dev" ]] || continue
        if [[ -n "$led" ]]; then
            DISK_LED_MAP["$dev"]="$led"
            DISK_MAP_SOURCE["$dev"]="$src"
        fi
        [[ -z "$interface" ]] || DISK_MAP_INTERFACE["$dev"]="$interface"
        [[ -z "$slot" ]] || DISK_MAP_SLOT["$dev"]="$slot"
    done <<< "$rows"
    [[ ${#DISK_LED_MAP[@]} -gt 0 ]]
}

disk_load_position_mapping_from_settings() {
    local settings="$1" in_maps=0 line key val hctl
    local dev serial model size transport led
    declare -A hctl_led=()
    [[ -f "$settings" ]] || return 1

    while IFS= read -r line; do
        line="${line#"${line%%[![:space:]]*}"}"
        [[ -z "$line" || "$line" =~ ^# ]] && continue
        if [[ "$line" == "[manual_disk_map]" ]]; then
            in_maps=1
            continue
        fi
        if [[ "$line" =~ ^\[ ]]; then
            in_maps=0
            continue
        fi
        if [[ $in_maps -eq 1 && "$line" =~ ^hctl_([0-9]+)_([0-9]+)_([0-9]+)_([0-9]+)=(disk[1-9][0-9]*)$ ]]; then
            hctl="${BASH_REMATCH[1]}:${BASH_REMATCH[2]}:${BASH_REMATCH[3]}:${BASH_REMATCH[4]}"
            val="${BASH_REMATCH[5]}"
            hctl_led["$hctl"]="$val"
        fi
    done < "$settings"

    [[ ${#hctl_led[@]} -gt 0 ]] || return 1
    while IFS='|' read -r dev hctl serial model size transport; do
        [[ -n "$hctl" ]] || continue
        led="${hctl_led[$hctl]:-}"
        if [[ -n "$dev" && -n "$led" ]]; then
            DISK_LED_MAP["$dev"]="$led"
            DISK_MAP_SOURCE["$dev"]="manual-position"
        fi
    done < <(disk_inventory_rows)
    [[ ${#DISK_LED_MAP[@]} -gt 0 ]]
}

disk_load_identity_mapping_from_settings() {
    local settings="$1" in_maps=0 line led serial
    local dev hctl inv_serial model size transport mapped_led
    declare -A serial_led=()
    [[ -f "$settings" ]] || return 1

    while IFS= read -r line; do
        line="${line#"${line%%[![:space:]]*}"}"
        [[ -z "$line" || "$line" =~ ^# ]] && continue
        if [[ "$line" == "[manual_disk_identity_map]" ]]; then
            in_maps=1
            continue
        fi
        if [[ "$line" =~ ^\[ ]]; then
            in_maps=0
            continue
        fi
        if [[ $in_maps -eq 1 && "$line" =~ ^(disk[1-9][0-9]*)=(.+)$ ]]; then
            led="${BASH_REMATCH[1]}"
            serial="${BASH_REMATCH[2]}"
            [[ -n "$serial" ]] && serial_led["$serial"]="$led"
        fi
    done < "$settings"

    [[ ${#serial_led[@]} -gt 0 ]] || return 1
    while IFS='|' read -r dev hctl inv_serial model size transport; do
        [[ -n "$inv_serial" ]] || continue
        mapped_led="${serial_led[$inv_serial]:-}"
        if [[ -n "$dev" && -n "$inv_serial" && -n "$mapped_led" ]]; then
            DISK_LED_MAP["$dev"]="$mapped_led"
            DISK_MAP_SOURCE["$dev"]="manual-disk"
        fi
    done < <(disk_inventory_rows)
    [[ ${#DISK_LED_MAP[@]} -gt 0 ]]
}

disk_load_mapping_from_settings() {
    local settings="$1" mode
    DISK_LED_MAP=()
    DISK_MAP_INTERFACE=()
    DISK_MAP_SLOT=()
    DISK_MAP_SOURCE=()
    [[ -f "$settings" ]] || return 1
    mode=$(disk_mapping_mode "$settings")
    case "$mode" in
        position) disk_load_position_mapping_from_settings "$settings" ;;
        disk) disk_load_identity_mapping_from_settings "$settings" ;;
        *) disk_load_auto_mapping_live || disk_load_auto_mapping_from_settings "$settings" ;;
    esac
}

disk_remove_section() {
    local source="$1" section="$2" destination="$3"
    awk -v section="$section" '
        $0 == "[" section "]" { skip=1; next }
        /^\[/ && skip { skip=0 }
        !skip { print }
    ' "$source" > "$destination"
}

# 重写 settings 中的自动 [disk_map]。
disk_refresh_mapping() {
    local settings="$1" tmp product profile rows dev hctl led serial interface slot src="verified-topology"
    local -a lines=()
    # Keep the current configuration intact when the upstream scanner cannot
    # produce a confirmed mapping. This matters during upgrades because the
    # previous release may already have a usable mapping, while a stricter
    # upstream topology check can temporarily return no rows.
    if ! rows=$(disk_build_mapping); then
        disk_load_auto_mapping_from_settings "$settings" >/dev/null 2>&1 || true
        return 1
    fi
    [[ "${DISK_UPSTREAM_USED_FALLBACK:-0}" == 1 ]] && src="compat-fallback"
    while IFS='|' read -r dev hctl led serial interface slot; do
        [[ -n "$dev" && -n "$led" ]] && lines+=("${dev}=${led}")
    done <<< "$rows"
    if [[ ${#lines[@]} -eq 0 ]]; then
        disk_load_auto_mapping_from_settings "$settings" >/dev/null 2>&1 || true
        return 1
    fi
    product=$(hardware_detected_product_name)
    profile=$(hardware_profile_key)

    settings_init "$settings"
    tmp="${settings}.auto.$$"
    disk_remove_section "$settings" disk_map "$tmp" || return 1
    {
        cat "$tmp"
        echo ""
        echo "[disk_map]"
        echo "# product_name=${product:-unknown}"
        echo "# hardware_profile=$profile"
        echo "# mapping_source=UGREEN-NAS-Hardware ugreenctl disk map --tsv (${src})"
        if [[ ${#lines[@]} -eq 0 ]]; then
            echo "# 未检测到可自动映射的硬盘"
        else
            printf '%s\n' "${lines[@]}"
        fi
    } > "${tmp}.next" || { rm -f "$tmp" "${tmp}.next"; return 1; }
    mv "${tmp}.next" "$settings"
    rm -f "$tmp"
    declare -F settings_invalidate_cache >/dev/null && settings_invalidate_cache
    DISK_LED_MAP=()
    DISK_MAP_INTERFACE=()
    DISK_MAP_SLOT=()
    DISK_MAP_SOURCE=()
    while IFS='|' read -r dev hctl led serial interface slot; do
        [[ -n "$dev" ]] || continue
        if [[ -n "$led" ]]; then
            DISK_LED_MAP["$dev"]="$led"
            DISK_MAP_SOURCE["$dev"]="$src"
        fi
        [[ -z "$interface" ]] || DISK_MAP_INTERFACE["$dev"]="$interface"
        [[ -z "$slot" ]] || DISK_MAP_SLOT["$dev"]="$slot"
    done <<< "$rows"
    [[ ${#DISK_LED_MAP[@]} -gt 0 ]]
}

disk_available_slots() {
    local slots count i
    slots=$(led_list_disk_slots 2>/dev/null | sed -n '/^disk[1-9][0-9]*$/p' | sort -V -u)
    if [[ -n "$slots" ]]; then
        printf '%s\n' "$slots"
    else
        count=$(hardware_disk_count)
        if [[ "$count" =~ ^[0-9]+$ ]]; then
            for ((i = 1; i <= count; i++)); do echo "disk${i}"; done
        else
            printf '%s\n' disk1 disk2 disk3 disk4
        fi
    fi
}

# 位置绑定输入每行：diskN|/dev/sdX|H:C:T:L。保存为稳定的 HCTL -> LED 规则。
disk_save_position_mapping() {
    local settings="$1" line led dev hctl extra tmp key
    local inv_dev inv_hctl serial model size transport
    local -a entries=()
    declare -A valid_led=() hctl_dev=() dev_hctl=() used_led=() used_hctl=()

    while IFS= read -r led; do
        [[ -n "$led" ]] && valid_led["$led"]=1
    done < <(disk_available_slots)
    while IFS='|' read -r inv_dev inv_hctl serial model size transport; do
        [[ "$inv_hctl" =~ ^[0-9]+:[0-9]+:[0-9]+:[0-9]+$ ]] || continue
        hctl_dev["$inv_hctl"]="$inv_dev"
        dev_hctl["$inv_dev"]="$inv_hctl"
    done < <(disk_inventory_rows)

    while IFS= read -r line || [[ -n "$line" ]]; do
        line="${line%$'\r'}"
        [[ -n "$line" ]] || continue
        IFS='|' read -r led dev hctl extra <<< "$line"
        [[ -z "$extra" && "$led" =~ ^disk[1-9][0-9]*$ && "$dev" =~ ^/dev/[a-zA-Z0-9._/-]+$ && "$hctl" =~ ^[0-9]+:[0-9]+:[0-9]+:[0-9]+$ ]] || return 2
        [[ -n "${valid_led[$led]:-}" ]] || return 3
        [[ "${hctl_dev[$hctl]:-}" == "$dev" && "${dev_hctl[$dev]:-}" == "$hctl" ]] || return 4
        [[ -z "${used_led[$led]:-}" && -z "${used_hctl[$hctl]:-}" ]] || return 5
        used_led["$led"]=1
        used_hctl["$hctl"]=1
        key="hctl_${hctl//:/_}"
        entries+=("${key}=${led}")
    done
    [[ ${#entries[@]} -gt 0 ]] || return 6

    settings_init "$settings"
    tmp="${settings}.manual.$$"
    disk_remove_section "$settings" manual_disk_map "$tmp" || return 1
    {
        cat "$tmp"
        echo ""
        echo "[manual_disk_map]"
        printf '%s\n' "${entries[@]}" | sort -t= -k2,2V
    } > "${tmp}.next" || { rm -f "$tmp" "${tmp}.next"; return 1; }
    mv "${tmp}.next" "$tmp"
    settings_set "$tmp" behavior disk_map_mode position || { rm -f "$tmp"; return 1; }
    mv "$tmp" "$settings"
    declare -F settings_invalidate_cache >/dev/null && settings_invalidate_cache
    disk_load_mapping_from_settings "$settings"
}

# 硬盘绑定输入每行：diskN|/dev/sdX|SERIAL。保存为序列号 -> LED 规则。
disk_save_identity_mapping() {
    local settings="$1" line led dev serial extra tmp
    local inv_dev hctl inv_serial model size transport
    local -a entries=()
    declare -A valid_led=() serial_dev=() dev_serial=() used_led=() used_serial=()

    while IFS= read -r led; do
        [[ -n "$led" ]] && valid_led["$led"]=1
    done < <(disk_available_slots)
    while IFS='|' read -r inv_dev hctl inv_serial model size transport; do
        [[ -n "$inv_serial" && "$inv_serial" != *"|"* ]] || continue
        serial_dev["$inv_serial"]="$inv_dev"
        dev_serial["$inv_dev"]="$inv_serial"
    done < <(disk_inventory_rows)

    while IFS= read -r line || [[ -n "$line" ]]; do
        line="${line%$'\r'}"
        [[ -n "$line" ]] || continue
        IFS='|' read -r led dev serial extra <<< "$line"
        [[ -z "$extra" && "$led" =~ ^disk[1-9][0-9]*$ && "$dev" =~ ^/dev/[a-zA-Z0-9._/-]+$ && -n "$serial" ]] || return 2
        [[ -n "${valid_led[$led]:-}" ]] || return 3
        [[ "${serial_dev[$serial]:-}" == "$dev" && "${dev_serial[$dev]:-}" == "$serial" ]] || return 4
        [[ -z "${used_led[$led]:-}" && -z "${used_serial[$serial]:-}" ]] || return 5
        used_led["$led"]=1
        used_serial["$serial"]=1
        entries+=("${led}=${serial}")
    done
    [[ ${#entries[@]} -gt 0 ]] || return 6

    settings_init "$settings"
    tmp="${settings}.identity.$$"
    disk_remove_section "$settings" manual_disk_identity_map "$tmp" || return 1
    {
        cat "$tmp"
        echo ""
        echo "[manual_disk_identity_map]"
        printf '%s\n' "${entries[@]}" | sort -t= -k1,1V
    } > "${tmp}.next" || { rm -f "$tmp" "${tmp}.next"; return 1; }
    mv "${tmp}.next" "$tmp"
    settings_set "$tmp" behavior disk_map_mode disk || { rm -f "$tmp"; return 1; }
    mv "$tmp" "$settings"
    declare -F settings_invalidate_cache >/dev/null && settings_invalidate_cache
    disk_load_mapping_from_settings "$settings"
}

# 兼容 1.5.0 名称：旧“手动映射”实际保存的就是位置规则。
disk_save_manual_mapping() {
    disk_save_position_mapping "$@"
}

disk_reset_auto_mapping() {
    local settings="$1"
    settings_set "$settings" behavior disk_map_mode auto || return 1
    disk_refresh_mapping "$settings"
}

disk_unmapped_slots() {
    local -a all_slots=()
    local s led found
    mapfile -t all_slots < <(disk_available_slots)
    for s in "${all_slots[@]}"; do
        found=0
        for led in "${DISK_LED_MAP[@]}"; do
            [[ "$led" == "$s" ]] && found=1
        done
        [[ $found -eq 0 ]] && echo "$s"
    done
}

disk_snapshot_devices() {
    local dev hctl serial model size transport
    while IFS='|' read -r dev hctl serial model size transport; do
        [[ -n "$dev" ]] && printf '%s|%s|%s|%s|%s|%s\n' "$dev" "$hctl" "$serial" "$model" "$size" "$transport"
    done < <(disk_inventory_rows | sort -t'|' -k2,2V -k1,1)
}

# 兼容旧名。
disk_save_auto_mapping() {
    disk_refresh_mapping "$1"
}

disk_power_state() {
    disk_detect_smart_state "$1" "${2:-8}"
}
