import type { IniData } from './ini';

export type CustomLightingPreset = {
  id: string;
  name: string;
  dots: string[];
  ini: IniData;
};

export type ConfigBackupPayload = {
  schema: 'ugreen-toolbox-config';
  version: 1;
  exported_at: string;
  source_profile?: string;
  source_product?: string;
  settings: IniData;
  custom_lighting_presets?: CustomLightingPreset[];
};

export type ParsedConfigImport = {
  format: 'json' | 'ini';
  sourceProfile?: string;
  sourceProduct?: string;
  exportedAt?: string;
  lines: string[];
  sectionCounts: Record<string, number>;
  ignoredCount: number;
  customPresets: CustomLightingPreset[];
};

export const CUSTOM_PRESETS_STORAGE_KEY = 'ugreen-custom-lighting-presets-v1';

const RGB_TRIPLET_RE = /^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})$/;
const HHMM_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

function isValidRgbOrOff(value: string, allowOff: boolean): boolean {
  const trimmed = value.trim();
  if (allowOff && trimmed === 'off') return true;
  const match = RGB_TRIPLET_RE.exec(trimmed);
  if (!match) return false;
  return [match[1], match[2], match[3]].every((part) => {
    const n = Number(part);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

function isIntInRange(value: string, min: number, max: number): boolean {
  if (!/^\d+$/.test(value.trim())) return false;
  const n = Number(value.trim());
  return Number.isInteger(n) && n >= min && n <= max;
}

function isBoolStr(value: string): boolean {
  return value === 'true' || value === 'false';
}

function isValidHhmm(value: string): boolean {
  return HHMM_RE.test(value.trim());
}

/**
 * Strict allowlist of portable application settings.
 * Explicitly excludes machine-specific/protected sections:
 * [hardware], [bios], [disk_map], [fan_curve], and behavior.disk_map_mode.
 */
const ALLOWED_VALIDATORS: Record<string, Record<string, (val: string) => boolean>> = {
  mode: {
    global: (v) => v === 'smart' || v === 'on' || v === 'off',
  },
  disk_colors: {
    active: (v) => isValidRgbOrOff(v, true),
    idle: (v) => isValidRgbOrOff(v, true),
    standby: (v) => isValidRgbOrOff(v, true),
    deep_sleep: (v) => isValidRgbOrOff(v, true),
    offline: (v) => isValidRgbOrOff(v, true),
  },
  disk_brightness: {
    active: (v) => isIntInRange(v, 0, 255),
    idle: (v) => isIntInRange(v, 0, 255),
    standby: (v) => isIntInRange(v, 0, 255),
    deep_sleep: (v) => isIntInRange(v, 0, 255),
    offline: (v) => isIntInRange(v, 0, 255),
  },
  netdev_colors: {
    disconnected: (v) => isValidRgbOrOff(v, true),
    connected: (v) => isValidRgbOrOff(v, true),
    vpn: (v) => isValidRgbOrOff(v, true),
  },
  netdev_brightness: {
    disconnected: (v) => isIntInRange(v, 0, 255),
    connected: (v) => isIntInRange(v, 0, 255),
    vpn: (v) => isIntInRange(v, 0, 255),
  },
  power: {
    smart_color: (v) => isValidRgbOrOff(v, false),
    all_on_color: (v) => isValidRgbOrOff(v, false),
    brightness: (v) => isIntInRange(v, 0, 255),
  },
  night: {
    mode: (v) => v === 'off' || v === 'on' || v === 'schedule',
    start: isValidHhmm,
    end: isValidHhmm,
    brightness_percent: (v) => isIntInRange(v, 5, 80),
  },
  power26: {
    color: (v) => v === 'preserve' || v === 'white' || v === 'orange',
    effect: (v) => v === 'steady' || v === 'fast' || v === 'slow' || v === 'network',
    network_threshold_kbps: (v) => isIntInRange(v, 1, 1048576),
  },
  activity: {
    disk_blink: isBoolStr,
    network_blink: isBoolStr,
    disk_threshold_kbps: (v) => isIntInRange(v, 1, 1048576),
    network_threshold_kbps: (v) => isIntInRange(v, 1, 1048576),
  },
  daemon: {
    check_interval: (v) => isIntInRange(v, 1, 600),
    io_idle_seconds: (v) => isIntInRange(v, 1, 3600),
    network_probe_interval: (v) => isIntInRange(v, 5, 3600),
    disk_power_probe_interval: (v) => isIntInRange(v, 10, 3600),
    hotplug_check_interval: (v) => isIntInRange(v, 5, 3600),
  },
  behavior: {
    remap_on_hotplug: isBoolStr,
    manage_power: isBoolStr,
    manage_netdev: isBoolStr,
  },
  logging: {
    level: (v) => v === 'debug' || v === 'info' || v === 'warn' || v === 'error',
  },
};

export const IMPORT_SECTION_LABELS: Record<string, string> = {
  mode: '全局灯光模式',
  disk_colors: '硬盘灯色',
  disk_brightness: '硬盘亮度',
  netdev_colors: '网络灯色',
  netdev_brightness: '网络亮度',
  power: '电源灯设置',
  night: '夜间护眼模式',
  power26: '480T 电源灯',
  activity: '活动闪烁',
  daemon: '守护与低唤醒频率',
  behavior: '热插拔与管理策略',
  logging: '诊断日志级别',
};

function parseIniText(raw: string): IniData {
  const data: IniData = {};
  let section = '';
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      section = trimmed.slice(1, -1).trim();
      data[section] ||= {};
      continue;
    }
    const eq = trimmed.indexOf('=');
    if (eq > 0 && section) {
      data[section][trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    }
  }
  return data;
}

function sanitizeCustomPresets(raw: unknown): CustomLightingPreset[] {
  if (!Array.isArray(raw)) return [];
  const result: CustomLightingPreset[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 18) : '';
    const dots = Array.isArray(obj.dots)
      ? obj.dots.filter((d): d is string => typeof d === 'string' && /^#[\da-f]{6}$/i.test(d)).slice(0, 3)
      : [];
    if (!name || !obj.ini || typeof obj.ini !== 'object') continue;
    const iniObj = obj.ini as Record<string, unknown>;
    const cleanIni: IniData = {};
    for (const sec of ['disk_colors', 'disk_brightness', 'netdev_colors', 'netdev_brightness', 'power'] as const) {
      const secVal = iniObj[sec];
      if (!secVal || typeof secVal !== 'object') continue;
      const validators = ALLOWED_VALIDATORS[sec];
      const cleanSec: Record<string, string> = {};
      for (const [k, v] of Object.entries(secVal as Record<string, unknown>)) {
        if (typeof v !== 'string') continue;
        const validator = validators[k];
        if (validator && validator(v.trim())) {
          cleanSec[k] = v.trim();
        }
      }
      if (Object.keys(cleanSec).length > 0) cleanIni[sec] = cleanSec;
    }
    if (Object.keys(cleanIni).length === 0) continue;
    result.push({
      id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 48) : `custom-${Date.now()}-${result.length}`,
      name,
      dots: dots.length === 3 ? dots : ['#409eff', '#22d3ee', '#337ecc'],
      ini: cleanIni,
    });
    if (result.length >= 12) break;
  }
  return result;
}

export function buildConfigBackup(params: {
  settings: IniData;
  hardware?: Record<string, unknown>;
  customPresets?: CustomLightingPreset[];
  exportedAt?: string;
}): ConfigBackupPayload {
  const portableSettings: IniData = {};
  for (const [section, validators] of Object.entries(ALLOWED_VALIDATORS)) {
    const src = params.settings[section];
    if (!src) continue;
    const out: Record<string, string> = {};
    for (const [key, validator] of Object.entries(validators)) {
      const val = src[key];
      if (typeof val === 'string' && validator(val.trim())) {
        out[key] = val.trim();
      }
    }
    if (Object.keys(out).length > 0) {
      portableSettings[section] = out;
    }
  }

  return {
    schema: 'ugreen-toolbox-config',
    version: 1,
    exported_at: params.exportedAt || new Date().toISOString(),
    source_profile: params.hardware?.profile ? String(params.hardware.profile) : undefined,
    source_product: params.hardware?.product_name
      ? String(params.hardware.product_name)
      : params.hardware?.profile_name
        ? String(params.hardware.profile_name)
        : undefined,
    settings: portableSettings,
    custom_lighting_presets: sanitizeCustomPresets(params.customPresets),
  };
}

export function parseConfigImportText(rawText: string): ParsedConfigImport {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('配置文件为空，请选择有效的导出文件');
  }
  if (trimmed.length > 256 * 1024) {
    throw new Error('配置文件体积超过 256 KB 上限');
  }

  let format: 'json' | 'ini' = 'json';
  let sourceProfile: string | undefined;
  let sourceProduct: string | undefined;
  let exportedAt: string | undefined;
  let rawSettings: Record<string, unknown> = {};
  let customPresets: CustomLightingPreset[] = [];

  if (trimmed.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('JSON 配置文件格式解析失败，请确认文件未被损坏');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('JSON 配置文件结构无效');
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.schema !== undefined && obj.schema !== 'ugreen-toolbox-config') {
      throw new Error('该文件不是 UGREEN工具箱 导出的配置文件');
    }
    if (obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)) {
      rawSettings = obj.settings as Record<string, unknown>;
    } else {
      throw new Error('配置文件中缺少 settings 字段');
    }
    if (typeof obj.source_profile === 'string') sourceProfile = obj.source_profile;
    if (typeof obj.source_product === 'string') sourceProduct = obj.source_product;
    if (typeof obj.exported_at === 'string') exportedAt = obj.exported_at;
    customPresets = sanitizeCustomPresets(obj.custom_lighting_presets);
  } else if (/^\[[a-zA-Z0-9_-]+\]/m.test(trimmed)) {
    format = 'ini';
    rawSettings = parseIniText(trimmed);
  } else {
    throw new Error('无法识别的配置文件格式（支持 .json 备份文件或 settings.conf）');
  }

  const lines: string[] = [];
  const sectionCounts: Record<string, number> = {};
  let ignoredCount = 0;

  for (const [section, entries] of Object.entries(rawSettings)) {
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
    const validators = ALLOWED_VALIDATORS[section];
    for (const [key, rawVal] of Object.entries(entries as Record<string, unknown>)) {
      const value = typeof rawVal === 'string' ? rawVal.trim() : typeof rawVal === 'number' || typeof rawVal === 'boolean' ? String(rawVal) : '';
      const validator = validators?.[key];
      if (!validator || !validator(value)) {
        ignoredCount += 1;
        continue;
      }
      lines.push(`${section}.${key}=${value}`);
      sectionCounts[section] = (sectionCounts[section] || 0) + 1;
    }
  }

  if (lines.length === 0 && customPresets.length === 0) {
    throw new Error('配置文件中没有检测到可导入的有效配置项');
  }

  return {
    format,
    sourceProfile,
    sourceProduct,
    exportedAt,
    lines,
    sectionCounts,
    ignoredCount,
    customPresets,
  };
}

export function mergeCustomLightingPresets(
  existing: CustomLightingPreset[],
  incoming: CustomLightingPreset[],
): CustomLightingPreset[] {
  const byName = new Map<string, CustomLightingPreset>();
  for (const item of existing) {
    byName.set(item.name, item);
  }
  for (const item of incoming) {
    byName.set(item.name, item);
  }
  return [...byName.values()].slice(0, 12);
}
