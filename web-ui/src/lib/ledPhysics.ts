import type { IniData } from './ini';
import type { MappingItem, StatusData } from '../ui/OverviewPage';

function boundedInt(value: string | number | undefined, min: number, max: number, fallback: number) {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function rgbToHex(raw: string, fallback = '#808080') {
  if (raw === 'off') return '#000000';
  const values = raw.split(/\s+/).map(Number);
  if (values.length !== 3 || values.some((value) => !Number.isFinite(value))) return fallback;
  return `#${values.map((value) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, '0')).join('')}`;
}

export type LedEffect =
  | 'off'
  | 'steady'
  | 'blink-low'
  | 'blink-mid'
  | 'blink-high'
  | 'breathe'
  | 'locate';

export type ChassisForm = '2bay' | '4bay' | '6bay' | '8bay' | '480t';

export type LedColorCapability =
  | 'rgb'
  | 'dual-white-orange'
  | 'dual-white-red'
  | 'fixed'
  | 'none';

export type LedControlCapability = {
  available: boolean;
  power26: boolean;
  supportsThreeModes: boolean;
  supportsNightDimming: boolean;
  supportsCustomRgb: boolean;
  supportsBrightness: boolean;
  colorCapability: LedColorCapability;
  hasDiskLeds: boolean;
  hasNetworkLed: boolean;
  supportsActivityPage: boolean;
};

export function resolveLedCapability(hardware: Record<string, unknown>): LedControlCapability {
  const profile = String(hardware.profile || '').toLowerCase();
  const productName = String(hardware.product_name || hardware.profile_name || '');
  const backendActive = String(hardware.backend_active || '').toLowerCase();
  const support = String(hardware.support || '').toLowerCase();

  const power26 = profile === 'dxp480t_plus' || /480t/i.test(productName);
  const isDh2600 = profile === 'dh2600' || /dh2600/i.test(productName);
  const isDh2300 = profile === 'dh2300' || /dh2300/i.test(productName);
  const isDh4300 = profile === 'dh4300_plus' || /dh4300/i.test(productName);

  const available =
    backendActive !== 'unavailable' &&
    backendActive !== 'none' &&
    support !== 'unsupported';

  let colorCapability: LedColorCapability = 'rgb';
  if (!available) {
    colorCapability = 'none';
  } else if (power26) {
    colorCapability = backendActive === 'n76-direct' ? 'dual-white-orange' : 'fixed';
  } else if (isDh2600 || isDh2300) {
    colorCapability = 'dual-white-orange';
  } else if (isDh4300) {
    colorCapability = 'dual-white-red';
  }

  const supportsCustomRgb = available && colorCapability === 'rgb';
  const supportsBrightness = available && colorCapability === 'rgb';
  const hasDiskLeds = !power26 && (hardware.disk_count === undefined || Number(hardware.disk_count) > 0);
  const hasNetworkLed =
    !power26 && !isDh2600 && (hardware.netdev_count === undefined || Number(hardware.netdev_count) > 0);
  const supportsThreeModes = available && !power26;
  const supportsNightDimming = available && supportsBrightness;
  const supportsActivityPage = available && !power26 && (hasDiskLeds || hasNetworkLed);

  return {
    available,
    power26,
    supportsThreeModes,
    supportsNightDimming,
    supportsCustomRgb,
    supportsBrightness,
    colorCapability,
    hasDiskLeds,
    hasNetworkLed,
    supportsActivityPage,
  };
}

export type SimulationPreset =
  | 'live'
  | 'active_io'
  | 'smart_mix'
  | 'night_standby'
  | 'net_alert';

export type PhysicalLedState = {
  id: string;
  label: string;
  on: boolean;
  color: string;
  brightness: number;
  effect: LedEffect;
  reason: string;
  throughputKbps?: number;
  stateKey?: string;
  device?: string;
  bayIndex?: number;
  slotName?: string;
  transport?: string;
  readKbps?: number;
  writeKbps?: number;
  mappingSource?: string;
};

export type ParsedHardwareLed = {
  on: boolean;
  color?: string;
  brightness?: number;
  effect?: LedEffect;
};

const DEFAULT_DISK_COLORS: Record<string, { color: string; brightness: number }> = {
  active: { color: '0 255 0', brightness: 128 },
  idle: { color: '255 255 0', brightness: 64 },
  standby: { color: '0 100 255', brightness: 40 },
  deep_sleep: { color: '40 0 80', brightness: 24 },
  offline: { color: 'off', brightness: 0 },
};

const DEFAULT_NET_COLORS: Record<string, { color: string; brightness: number }> = {
  disconnected: { color: '255 0 0', brightness: 64 },
  connected: { color: '0 80 255', brightness: 48 },
  vpn: { color: '160 0 255', brightness: 64 },
};

export function parseLedStatusSnapshot(raw?: string): Record<string, ParsedHardwareLed> {
  const result: Record<string, ParsedHardwareLed> = {};
  if (!raw) return result;
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('backend:')) continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    const name = trimmed.slice(0, colon).trim().toLowerCase();
    const rest = trimmed.slice(colon + 1).trim();
    const lower = rest.toLowerCase();
    if (lower === 'off' || lower.startsWith('status = off') || lower.includes('status=off') || lower.includes(': off')) {
      result[name] = { on: false, brightness: 0, effect: 'off' };
      continue;
    }
    const rgbMatch = rest.match(/color\s*=\s*(?:rgb\()?\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)/i)
      || rest.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i);
    const brMatch = rest.match(/brightness\s*=\s*(\d+)/i);
    const color = rgbMatch ? rgbToHex(`${rgbMatch[1]} ${rgbMatch[2]} ${rgbMatch[3]}`) : undefined;
    const brightness = brMatch ? boundedInt(brMatch[1], 0, 255, 128) : undefined;
    let effect: LedEffect = 'steady';
    if (lower.includes('breath')) effect = 'breathe';
    else if (lower.includes('blink')) {
      const periodMatch = rest.match(/(\d+)\s*ms/i);
      const ms = periodMatch ? Number(periodMatch[1]) : 500;
      effect = ms <= 250 ? 'blink-high' : ms <= 600 ? 'blink-mid' : 'blink-low';
    }
    const on = !lower.includes('off') && (brightness === undefined || brightness > 0);
    result[name] = { on, color, brightness, effect: on ? effect : 'off' };
  }
  return result;
}

export function detectChassisForm(hardware: Record<string, unknown>, mapping: MappingItem[]): {
  form: ChassisForm;
  bayCount: number;
  modelLabel: string;
} {
  const profile = String(hardware.profile || '').toLowerCase();
  const productName = String(hardware.product_name || hardware.profile_name || '').trim();
  const diskCount = Number(hardware.disk_count) || 0;
  const maxMappedDisk = mapping.reduce((max, item) => {
    const m = /^disk(\d+)$/.exec(item.led || '');
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);
  const count = Math.max(diskCount, maxMappedDisk);

  if (profile === 'dxp480t_plus' || /480t/i.test(productName)) {
    return { form: '480t', bayCount: 4, modelLabel: productName || 'UGREEN DXP480T Plus' };
  }
  if (profile.includes('8800') || profile.includes('6021') || count > 6) {
    return { form: '8bay', bayCount: 8, modelLabel: productName || 'UGREEN DXP8800 Pro' };
  }
  if (profile.includes('6800') || profile.includes('6011') || profile.includes('6012') || count > 4) {
    return { form: '6bay', bayCount: 6, modelLabel: productName || 'UGREEN DXP6800 Pro' };
  }
  if (
    profile.includes('2800') ||
    profile.includes('2300') ||
    profile.includes('2600') ||
    (diskCount > 0 && diskCount <= 2 && maxMappedDisk <= 2)
  ) {
    return { form: '2bay', bayCount: 2, modelLabel: productName || 'UGREEN DXP2800' };
  }
  return { form: '4bay', bayCount: 4, modelLabel: productName || 'UGREEN DXP4800 Pro' };
}

export function blinkTierFromRate(kbps: number, thresholdKbps: number, enabled: boolean): LedEffect {
  if (!enabled || kbps < thresholdKbps) return 'steady';
  if (kbps >= thresholdKbps * 16) return 'blink-high';
  if (kbps >= thresholdKbps * 4) return 'blink-mid';
  return 'blink-low';
}

export function effectLabel(effect: LedEffect): string {
  switch (effect) {
    case 'off':
      return '熄灭';
    case 'steady':
      return '常亮';
    case 'blink-low':
      return '低频闪动';
    case 'blink-mid':
      return '中频闪动';
    case 'blink-high':
      return '高频急闪';
    case 'breathe':
      return '呼吸脉冲';
    case 'locate':
      return '定位闪烁';
  }
}

export function parseHhmmMinutes(raw?: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(raw || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function isNightModeActive(
  settings: IniData,
  status?: StatusData | null,
  now: Date = new Date(),
): { active: boolean; mode: 'off' | 'on' | 'schedule'; percent: number; start: string; end: string } {
  const rawMode = settings.night?.mode || status?.night_mode || 'off';
  const mode: 'off' | 'on' | 'schedule' =
    rawMode === 'on' || rawMode === 'schedule' ? rawMode : 'off';
  const percent = boundedInt(
    settings.night?.brightness_percent ?? status?.night_brightness_percent,
    5,
    80,
    25,
  );
  const start = settings.night?.start || '22:00';
  const end = settings.night?.end || '07:00';

  if (mode === 'on') return { active: true, mode, percent, start, end };
  if (mode === 'schedule') {
    const startMin = parseHhmmMinutes(start) ?? 22 * 60;
    const endMin = parseHhmmMinutes(end) ?? 7 * 60;
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const inWindow =
      startMin === endMin
        ? true
        : startMin < endMin
          ? nowMin >= startMin && nowMin < endMin
          : nowMin >= startMin || nowMin < endMin;
    return { active: inWindow, mode, percent, start, end };
  }
  return { active: false, mode, percent, start, end };
}

export function scaleNightBrightness(brightness: number, nightActive: boolean, nightPercent: number): number {
  if (!nightActive || brightness <= 0) return brightness;
  return Math.max(1, Math.min(255, Math.round((brightness * nightPercent) / 100)));
}

export function buildPhysicalLeds({
  status,
  mapping,
  settings,
  hardware,
  simulation = 'live',
  locatingLed = null,
}: {
  status: StatusData | null;
  mapping: MappingItem[];
  settings: IniData;
  hardware: Record<string, unknown>;
  simulation?: SimulationPreset;
  locatingLed?: string | null;
}): {
  chassis: ReturnType<typeof detectChassisForm>;
  power: PhysicalLedState;
  network: PhysicalLedState | null;
  disks: PhysicalLedState[];
  isSimulating: boolean;
  nightActive: boolean;
  nightMode: 'off' | 'on' | 'schedule';
  nightPercent: number;
} {
  const chassis = detectChassisForm(hardware, mapping);
  const snapshot = parseLedStatusSnapshot(status?.led_status);
  const mode = status?.mode || settings.mode?.global || 'smart';
  const night = isNightModeActive(settings, status);
  const dim = (br: number) => scaleNightBrightness(br, night.active, night.percent);
  const networkAvailable = hardware.netdev_count === undefined || Number(hardware.netdev_count) > 0;
  const diskBlinkEnabled = settings.activity?.disk_blink === 'true';
  const netBlinkEnabled = networkAvailable && settings.activity?.network_blink === 'true';
  const diskThreshold = boundedInt(settings.activity?.disk_threshold_kbps, 1, 1048576, 128);
  const netThreshold = boundedInt(settings.activity?.network_threshold_kbps, 1, 1048576, 32);

  // Build simulated state if user turned on interactive preview mode
  if (simulation !== 'live') {
    const powerHex = rgbToHex(
      mode === 'on'
        ? settings.power?.all_on_color || '180 180 180'
        : settings.power?.smart_color || '64 158 255',
      '#409EFF',
    );
    const activeHex = rgbToHex(settings.disk_colors?.active || DEFAULT_DISK_COLORS.active.color, '#00ff00');
    const idleHex = rgbToHex(settings.disk_colors?.idle || DEFAULT_DISK_COLORS.idle.color, '#ffff00');
    const standbyHex = rgbToHex(settings.disk_colors?.standby || DEFAULT_DISK_COLORS.standby.color, '#0064ff');
    const sleepHex = rgbToHex(settings.disk_colors?.deep_sleep || DEFAULT_DISK_COLORS.deep_sleep.color, '#280050');
    const netConnHex = rgbToHex(settings.netdev_colors?.connected || DEFAULT_NET_COLORS.connected.color, '#409EFF');
    const netVpnHex = rgbToHex(settings.netdev_colors?.vpn || DEFAULT_NET_COLORS.vpn.color, '#a000ff');
    const netDiscHex = rgbToHex(settings.netdev_colors?.disconnected || DEFAULT_NET_COLORS.disconnected.color, '#ff0000');

    const simDisks: PhysicalLedState[] = Array.from({ length: chassis.bayCount }, (_, idx) => {
      const bay = idx + 1;
      const id = `disk${bay}`;
      const realItem = mapping.find((m) => m.led === id);
      const baseDevice = realItem?.device || `/dev/sd${String.fromCharCode(97 + idx)}`;

      if (simulation === 'active_io') {
        const tiers: Array<{ effect: LedEffect; r: number; w: number }> = [
          { effect: 'blink-high', r: 184320, w: 96256 },
          { effect: 'blink-mid', r: 42800, w: 18400 },
          { effect: 'blink-high', r: 215040, w: 61440 },
          { effect: 'blink-low', r: 2450, w: 820 },
        ];
        const t = tiers[idx % tiers.length];
        return {
          id,
          label: `盘位 0${bay}`,
          bayIndex: bay,
          device: baseDevice,
          on: true,
          color: activeHex,
          brightness: dim(boundedInt(settings.disk_brightness?.active, 0, 255, 160)),
          effect: locatingLed === id ? 'locate' : t.effect,
          stateKey: 'active',
          readKbps: t.r,
          writeKbps: t.w,
          throughputKbps: t.r + t.w,
          reason: `演示：高速读写中 (${Math.round((t.r + t.w) / 1024)} MB/s)`,
        };
      }
      if (simulation === 'night_standby') {
        const isDeep = idx % 2 === 1;
        return {
          id,
          label: `盘位 0${bay}`,
          bayIndex: bay,
          device: baseDevice,
          on: true,
          color: isDeep ? sleepHex : standbyHex,
          brightness: isDeep ? 36 : 54,
          effect: locatingLed === id ? 'locate' : isDeep ? 'breathe' : 'steady',
          stateKey: isDeep ? 'deep_sleep' : 'standby',
          readKbps: 0,
          writeKbps: 0,
          throughputKbps: 0,
          reason: isDeep ? '演示：深度休眠低亮呼吸' : '演示：节能休眠微光',
        };
      }
      if (simulation === 'net_alert') {
        return {
          id,
          label: `盘位 0${bay}`,
          bayIndex: bay,
          device: baseDevice,
          on: idx < chassis.bayCount - 1,
          color: idx === 0 ? activeHex : idleHex,
          brightness: idx < chassis.bayCount - 1 ? 110 : 0,
          effect: locatingLed === id ? 'locate' : idx === 0 ? 'blink-low' : idx < chassis.bayCount - 1 ? 'steady' : 'off',
          stateKey: idx === 0 ? 'active' : idx < chassis.bayCount - 1 ? 'idle' : 'offline',
          readKbps: idx === 0 ? 1240 : 0,
          writeKbps: idx === 0 ? 480 : 0,
          throughputKbps: idx === 0 ? 1720 : 0,
          reason: idx === chassis.bayCount - 1 ? '演示：盘位离线自动灭灯' : '演示：常规运行状态',
        };
      }
      // smart_mix
      const mix = [
        { stateKey: 'active', color: activeHex, br: 150, effect: 'blink-high' as LedEffect, r: 138240, w: 51200, reason: '演示：活动 · 高频读写闪动' },
        { stateKey: 'active', color: activeHex, br: 130, effect: 'blink-mid' as LedEffect, r: 16400, w: 6200, reason: '演示：活动 · 中频读写闪动' },
        { stateKey: 'idle', color: idleHex, br: 84, effect: 'steady' as LedEffect, r: 0, w: 0, reason: '演示：空闲常亮' },
        { stateKey: 'standby', color: standbyHex, br: 56, effect: 'steady' as LedEffect, r: 0, w: 0, reason: '演示：休眠蓝光' },
      ];
      const m = mix[idx % mix.length];
      return {
        id,
        label: `盘位 0${bay}`,
        bayIndex: bay,
        device: baseDevice,
        on: true,
        color: m.color,
        brightness: dim(m.br),
        effect: locatingLed === id ? 'locate' : m.effect,
        stateKey: m.stateKey,
        readKbps: m.r,
        writeKbps: m.w,
        throughputKbps: m.r + m.w,
        reason: m.reason,
      };
    });

    const simNet: PhysicalLedState | null = networkAvailable
      ? {
          id: 'netdev',
          label: '网络指示灯',
          on: true,
          color: simulation === 'net_alert' ? netDiscHex : simulation === 'active_io' ? netVpnHex : netConnHex,
          brightness: simulation === 'night_standby' ? 40 : 120,
          effect:
            locatingLed === 'netdev'
              ? 'locate'
              : simulation === 'net_alert'
                ? 'blink-high'
                : simulation === 'active_io'
                  ? 'blink-mid'
                  : simulation === 'smart_mix'
                    ? 'blink-low'
                    : 'steady',
          throughputKbps: simulation === 'active_io' ? 86400 : simulation === 'smart_mix' ? 12800 : 0,
          stateKey: simulation === 'net_alert' ? 'disconnected' : simulation === 'active_io' ? 'vpn' : 'connected',
          reason:
            simulation === 'net_alert'
              ? '演示：断网红灯急闪告警'
              : simulation === 'active_io'
                ? '演示：外网高速传输闪动'
                : '演示：网络已连接',
        }
      : null;

    return {
      chassis,
      isSimulating: true,
      nightActive: night.active,
      nightMode: night.mode,
      nightPercent: night.percent,
      power: {
        id: 'power',
        label: '电源指示灯',
        on: true,
        color: powerHex,
        brightness: dim(boundedInt(settings.power?.brightness, 0, 255, 110)),
        effect: locatingLed === 'power' ? 'locate' : simulation === 'night_standby' ? 'breathe' : 'steady',
        reason: night.active ? `夜间降亮 ${night.percent}%` : simulation === 'night_standby' ? '演示：夜间微光呼吸' : '演示：电源正常运行',
      },
      network: simNet ? { ...simNet, brightness: dim(simNet.brightness) } : null,
      disks: simDisks,
    };
  }

  // LIVE HARDWARE TELEMETRY MODE
  const powerSnap = snapshot['power'];
  const isPower26 = hardware.profile === 'dxp480t_plus';
  const powerColorRaw = isPower26
    ? settings.power26?.color === 'orange'
      ? '255 140 0'
      : '235 245 255'
    : mode === 'on'
      ? settings.power?.all_on_color || '180 180 180'
      : settings.power?.smart_color || '100 100 100';
  const powerBrightness = boundedInt(settings.power?.brightness, 0, 255, 64);
  const powerOn = mode !== 'off' && (powerSnap ? powerSnap.on : true);
  let powerEffect: LedEffect = !powerOn ? 'off' : 'steady';
  if (powerOn && isPower26) {
    const p26Eff = settings.power26?.effect || 'steady';
    if (p26Eff === 'fast') powerEffect = 'blink-high';
    else if (p26Eff === 'slow') powerEffect = 'blink-low';
    else if (p26Eff === 'network') {
      const totalNet = (Number(status?.net_rx_kbps) || 0) + (Number(status?.net_tx_kbps) || 0);
      powerEffect = blinkTierFromRate(totalNet, boundedInt(settings.power26?.network_threshold_kbps, 1, 1048576, 32), true);
    }
  } else if (powerSnap?.effect && powerOn) {
    powerEffect = powerSnap.effect;
  }
  if (locatingLed === 'power') powerEffect = 'locate';

  const power: PhysicalLedState = {
    id: 'power',
    label: '电源指示灯',
    on: powerOn || locatingLed === 'power',
    color: powerSnap?.color || rgbToHex(powerColorRaw, '#409EFF'),
    brightness: powerSnap?.brightness ?? (powerOn ? dim(powerBrightness) : 0),
    effect: powerEffect,
    reason: !powerOn ? '全局关灯模式' : night.active ? `夜间降亮模式（${night.percent}%）` : mode === 'on' ? '全部开启常亮' : '智能模式运行中',
  };

  let network: PhysicalLedState | null = null;
  if (networkAvailable) {
    const netKey = status?.network || 'connected';
    const netDef = DEFAULT_NET_COLORS[netKey] || DEFAULT_NET_COLORS.connected;
    const netSnap = snapshot['netdev'] || snapshot['netdev1'];
    const netColorRaw = settings.netdev_colors?.[netKey] || netDef.color;
    const netBr = boundedInt(settings.netdev_brightness?.[netKey], 0, 255, netDef.brightness);
    const totalNetKbps = (Number(status?.net_rx_kbps) || 0) + (Number(status?.net_tx_kbps) || 0);
    const netOn = mode !== 'off' && netColorRaw !== 'off' && (netSnap ? netSnap.on : true);
    let netEffect: LedEffect = !netOn
      ? 'off'
      : mode === 'smart'
        ? blinkTierFromRate(totalNetKbps, netThreshold, netBlinkEnabled)
        : 'steady';
    if (netOn && netSnap?.effect && netSnap.effect !== 'steady' && netEffect === 'steady') {
      netEffect = netSnap.effect;
    }
    if (locatingLed === 'netdev') netEffect = 'locate';
    network = {
      id: 'netdev',
      label: '网络指示灯',
      on: netOn || locatingLed === 'netdev',
      color: netSnap?.color || rgbToHex(netColorRaw, '#409EFF'),
      brightness: netSnap?.brightness ?? (netOn ? dim(netBr) : 0),
      effect: netEffect,
      stateKey: netKey,
      throughputKbps: totalNetKbps,
      reason: !netOn
        ? '已关闭'
        : netEffect.startsWith('blink')
          ? `流量触发${effectLabel(netEffect)}`
          : status?.network_label || '联网正常',
    };
  }

  const disks: PhysicalLedState[] = Array.from({ length: chassis.bayCount }, (_, idx) => {
    const bay = idx + 1;
    const id = `disk${bay}`;
    const item = mapping.find((m) => m.led === id);
    const snap = snapshot[id];
    const stateKey = item?.state || (item ? 'idle' : 'offline');
    const def = DEFAULT_DISK_COLORS[stateKey] || DEFAULT_DISK_COLORS.idle;
    const colorRaw =
      mode === 'on'
        ? settings.disk_colors?.active || DEFAULT_DISK_COLORS.active.color
        : settings.disk_colors?.[stateKey] || def.color;
    const brightness =
      mode === 'on'
        ? boundedInt(settings.disk_brightness?.active, 0, 255, 128)
        : boundedInt(settings.disk_brightness?.[stateKey], 0, 255, def.brightness);
    const readKbps = Number(item?.read_kbps) || 0;
    const writeKbps = Number(item?.write_kbps) || 0;
    const totalKbps = readKbps + writeKbps;

    const isOff =
      mode === 'off' ||
      (mode === 'smart' && (!item || stateKey === 'offline' || colorRaw === 'off'));
    const on = !isOff && (snap ? snap.on : true);
    let effect: LedEffect = !on
      ? 'off'
      : mode === 'smart'
        ? blinkTierFromRate(totalKbps, diskThreshold, diskBlinkEnabled)
        : 'steady';
    if (on && snap?.effect && snap.effect !== 'steady' && effect === 'steady') {
      effect = snap.effect;
    }
    if (locatingLed === id) effect = 'locate';

    return {
      id,
      label: `盘位 0${bay}`,
      bayIndex: bay,
      device: item?.device,
      slotName: item?.slot_name,
      transport: item?.transport,
      mappingSource: item?.mapping_source,
      stateKey,
      on: on || locatingLed === id,
      color: snap?.color || (colorRaw === 'off' ? '#2c3648' : rgbToHex(colorRaw, '#409EFF')),
      brightness: snap?.brightness ?? (on ? dim(brightness) : 0),
      effect,
      readKbps,
      writeKbps,
      throughputKbps: totalKbps,
      reason: !item
        ? '空盘位 / 未映射'
        : !on
          ? mode === 'off'
            ? '全局关灯'
            : '离线自动熄灭'
          : effect.startsWith('blink')
            ? `读写触发${effectLabel(effect)}`
            : `状态：${stateKey}`,
    };
  });

  return {
    chassis,
    power,
    network,
    disks,
    isSimulating: false,
    nightActive: night.active,
    nightMode: night.mode,
    nightPercent: night.percent,
  };
}
