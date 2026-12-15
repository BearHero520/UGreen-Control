import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { boundedInt, hexToRgb, mergeIni, rgbToHex, type IniData } from '../lib/ini';
import { resolveLedCapability, type LedControlCapability } from '../lib/ledPhysics';
import { ColorPicker } from './ColorPicker';
import { ElSelect, type ElSelectOption } from './ElSelect';
import { NasHardwareTwin, type LightingFocusPreview } from './NasHardwareTwin';
import type { MappingItem, StatusData } from './OverviewPage';

const NIGHT_MODE_OPTIONS: ElSelectOption[] = [
  { value: 'off', label: '关闭夜间降亮', description: '全天按上方设定的正常亮度运行', icon: 'bi-sun-fill' },
  { value: 'on', label: '立即夜间低亮', description: '立刻按比例降低全部灯位亮度', icon: 'bi-moon-stars-fill', badge: '低亮' },
  { value: 'schedule', label: '定时夜间降亮', description: '在设定时间段内自动降亮（支持跨午夜）', icon: 'bi-clock-history', badge: '定时' },
];

type ColorSetting = { key: string; label: string; def: string; brightness: number; off?: boolean };

const diskStates: ColorSetting[] = [
  { key: 'active', label: '活动读写', def: '0 255 0', brightness: 128 },
  { key: 'idle', label: '空闲待命', def: '255 255 0', brightness: 64 },
  { key: 'standby', label: '节能休眠', def: '0 100 255', brightness: 40 },
  { key: 'deep_sleep', label: '深度睡眠', def: '40 0 80', brightness: 24 },
  { key: 'offline', label: '离线 / 空槽', def: 'off', brightness: 0, off: true },
];

const networkStates: ColorSetting[] = [
  { key: 'disconnected', label: '断网告警', def: '255 0 0', brightness: 64 },
  { key: 'connected', label: '联网正常', def: '0 80 255', brightness: 48 },
  { key: 'vpn', label: '外网 / 代理', def: '160 0 255', brightness: 64 },
];

type CustomPreset = {
  id: string;
  name: string;
  dots: string[];
  ini: IniData;
};

const CUSTOM_PRESETS_STORAGE_KEY = 'ugreen-custom-lighting-presets-v1';

function extractLightingIni(settings: IniData): IniData {
  const diskColors: Record<string, string> = {};
  const diskBrightness: Record<string, string> = {};
  for (const item of diskStates) {
    diskColors[item.key] = item.off ? 'off' : settings.disk_colors?.[item.key] || item.def;
    diskBrightness[item.key] = String(boundedInt(settings.disk_brightness?.[item.key], 0, 255, item.brightness));
  }
  const netColors: Record<string, string> = {};
  const netBrightness: Record<string, string> = {};
  for (const item of networkStates) {
    netColors[item.key] = settings.netdev_colors?.[item.key] || item.def;
    netBrightness[item.key] = String(boundedInt(settings.netdev_brightness?.[item.key], 0, 255, item.brightness));
  }
  return {
    disk_colors: diskColors,
    disk_brightness: diskBrightness,
    netdev_colors: netColors,
    netdev_brightness: netBrightness,
    power: {
      smart_color: settings.power?.smart_color || '100 100 100',
      all_on_color: settings.power?.all_on_color || '180 180 180',
      brightness: String(boundedInt(settings.power?.brightness, 0, 255, 40)),
    },
  };
}

function previewDotsForIni(ini: IniData): string[] {
  return [
    rgbToHex(ini.disk_colors?.active || '64 158 255'),
    rgbToHex(ini.disk_colors?.idle || '34 211 238'),
    rgbToHex(ini.netdev_colors?.connected || ini.power?.smart_color || '0 100 255'),
  ];
}

function loadCustomPresets(): CustomPreset[] {
  try {
    const raw = localStorage.getItem(CUSTOM_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is CustomPreset =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          typeof item.name === 'string' &&
          Array.isArray(item.dots) &&
          typeof item.ini === 'object' &&
          item.ini !== null,
      )
      .slice(0, 12);
  } catch {
    return [];
  }
}

function saveCustomPresets(list: CustomPreset[]) {
  try {
    localStorage.setItem(CUSTOM_PRESETS_STORAGE_KEY, JSON.stringify(list.slice(0, 12)));
  } catch {
    /* ignore storage quota or private-mode restrictions */
  }
}

const presets: Record<string, { name: string; dots: string[]; ini: IniData }> = {
  elementBlue: {
    name: 'Element 科技蓝',
    dots: ['#409eff', '#22d3ee', '#337ecc'],
    ini: {
      disk_colors: { active: '64 158 255', idle: '34 211 238', standby: '32 94 180', deep_sleep: '20 40 90', offline: 'off' },
      disk_brightness: { active: '148', idle: '72', standby: '42', deep_sleep: '24', offline: '0' },
      netdev_colors: { disconnected: '245 108 108', connected: '64 158 255', vpn: '103 194 58' },
      netdev_brightness: { disconnected: '110', connected: '84', vpn: '96' },
      power: { smart_color: '64 158 255', all_on_color: '121 187 255', brightness: '80' },
    },
  },
  classic: {
    name: '经典指示',
    dots: ['#00ff00', '#ffff00', '#0064ff'],
    ini: {
      disk_colors: { active: '0 255 0', idle: '255 255 0', standby: '0 100 255', deep_sleep: '40 0 80', offline: 'off' },
      disk_brightness: { active: '128', idle: '64', standby: '40', deep_sleep: '24', offline: '0' },
      netdev_colors: { disconnected: '255 0 0', connected: '0 80 255', vpn: '160 0 255' },
      netdev_brightness: { disconnected: '64', connected: '48', vpn: '64' },
      power: { smart_color: '100 100 100', all_on_color: '180 180 180', brightness: '40' },
    },
  },
  minimal: {
    name: '极简蓝灰',
    dots: ['#50a0ff', '#3c3c50', '#1e325a'],
    ini: {
      disk_colors: { active: '80 160 255', idle: '60 60 80', standby: '30 50 90', deep_sleep: '20 30 50', offline: 'off' },
      disk_brightness: { active: '96', idle: '32', standby: '24', deep_sleep: '16', offline: '0' },
      netdev_colors: { disconnected: '80 40 40', connected: '0 120 200', vpn: '100 80 220' },
      netdev_brightness: { disconnected: '48', connected: '40', vpn: '48' },
      power: { smart_color: '70 75 85', all_on_color: '140 145 155', brightness: '32' },
    },
  },
  vivid: {
    name: '醒目警示',
    dots: ['#00ff00', '#ffc800', '#ff5000'],
    ini: {
      disk_colors: { active: '0 255 0', idle: '255 200 0', standby: '255 80 0', deep_sleep: '128 0 128', offline: 'off' },
      disk_brightness: { active: '160', idle: '96', standby: '64', deep_sleep: '32', offline: '0' },
      netdev_colors: { disconnected: '255 0 0', connected: '0 255 128', vpn: '255 0 255' },
      netdev_brightness: { disconnected: '128', connected: '80', vpn: '96' },
      power: { smart_color: '255 255 255', all_on_color: '255 220 120', brightness: '64' },
    },
  },
  soft: {
    name: '柔和护眼',
    dots: ['#64c878', '#c8b450', '#648cb4'],
    ini: {
      disk_colors: { active: '100 200 120', idle: '200 180 80', standby: '100 140 180', deep_sleep: '80 60 100', offline: 'off' },
      disk_brightness: { active: '64', idle: '40', standby: '28', deep_sleep: '20', offline: '0' },
      netdev_colors: { disconnected: '180 80 80', connected: '80 140 180', vpn: '140 100 180' },
      netdev_brightness: { disconnected: '40', connected: '36', vpn: '40' },
      power: { smart_color: '90 90 95', all_on_color: '150 150 140', brightness: '28' },
    },
  },
  white: {
    name: '纯净白光',
    dots: ['#ffffff', '#dcdcdc', '#a0a0a0'],
    ini: {
      disk_colors: { active: '255 255 255', idle: '220 220 220', standby: '160 160 160', deep_sleep: '90 90 90', offline: 'off' },
      disk_brightness: { active: '72', idle: '48', standby: '32', deep_sleep: '18', offline: '0' },
      netdev_colors: { disconnected: '120 120 120', connected: '255 255 255', vpn: '255 255 255' },
      netdev_brightness: { disconnected: '32', connected: '48', vpn: '64' },
      power: { smart_color: '200 200 200', all_on_color: '255 255 255', brightness: '40' },
    },
  },
};

function dualColorChoiceFromRaw(raw: string, brightness: number, secondaryRgb: string): 'white' | 'secondary' | 'off' {
  if (!raw || raw === 'off' || brightness <= 0) return 'off';
  const parts = raw.trim().split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some((v) => !Number.isFinite(v))) return 'white';
  const [r, g, b] = parts;
  if (r === 0 && g === 0 && b === 0) return 'off';
  if (raw.trim() === secondaryRgb || (r >= 180 && b <= 60)) return 'secondary';
  return 'white';
}

function DualColorGrid({
  items,
  colorSection,
  brightnessSection,
  focusSection,
  secondaryLabel,
  secondaryRgb,
  secondaryHex,
  settings,
  onChange,
  onFocusItem,
}: {
  items: ColorSetting[];
  colorSection: string;
  brightnessSection: string;
  focusSection: 'disk' | 'network';
  secondaryLabel: string;
  secondaryRgb: string;
  secondaryHex: string;
  settings: IniData;
  onChange: (next: IniData) => void;
  onFocusItem: (focus: LightingFocusPreview) => void;
}) {
  const selectChoice = (key: string, label: string, choice: 'white' | 'secondary' | 'off') => {
    const color = choice === 'off' ? 'off' : choice === 'secondary' ? secondaryRgb : '255 255 255';
    const brightness = choice === 'off' ? '0' : '128';
    onFocusItem({ section: focusSection, key, label });
    onChange(
      mergeIni(settings, {
        [colorSection]: { [key]: color },
        [brightnessSection]: { [key]: brightness },
      }),
    );
  };

  return (
    <div className="color-list">
      {items.map((item) => {
        if (item.off) {
          return (
            <div
              className="color-item-row is-dual"
              key={item.key}
              onMouseEnter={() => onFocusItem({ section: focusSection, key: item.key, label: item.label })}
            >
              <label>{item.label}</label>
              <span className="el-tag is-info">自动熄灭</span>
            </div>
          );
        }
        const rawColor = settings[colorSection]?.[item.key] || item.def;
        const brightness = boundedInt(settings[brightnessSection]?.[item.key], 0, 255, item.brightness);
        const current = dualColorChoiceFromRaw(rawColor, brightness, secondaryRgb);
        return (
          <div
            className="color-item-row is-dual"
            key={item.key}
            onMouseEnter={() => onFocusItem({ section: focusSection, key: item.key, label: item.label })}
          >
            <label>{item.label}</label>
            <div className="dual-color-pills" role="group" aria-label={`${item.label}硬件灯色`}>
              <button
                type="button"
                className={`dual-color-pill${current === 'white' ? ' active' : ''}`}
                aria-pressed={current === 'white'}
                onClick={() => selectChoice(item.key, item.label, 'white')}
              >
                <span className="dual-dot" style={{ backgroundColor: '#f8fafc' }} />
                白光
              </button>
              <button
                type="button"
                className={`dual-color-pill${current === 'secondary' ? ' active' : ''}`}
                aria-pressed={current === 'secondary'}
                onClick={() => selectChoice(item.key, item.label, 'secondary')}
              >
                <span className="dual-dot" style={{ backgroundColor: secondaryHex }} />
                {secondaryLabel}
              </button>
              <button
                type="button"
                className={`dual-color-pill${current === 'off' ? ' active' : ''}`}
                aria-pressed={current === 'off'}
                onClick={() => selectChoice(item.key, item.label, 'off')}
              >
                <span className="dual-dot is-off" />
                熄灭
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ColorGrid({
  items,
  colorSection,
  brightnessSection,
  focusSection,
  settings,
  onChange,
  onFocusItem,
}: {
  items: ColorSetting[];
  colorSection: string;
  brightnessSection: string;
  focusSection: 'disk' | 'network';
  settings: IniData;
  onChange: (next: IniData) => void;
  onFocusItem: (focus: LightingFocusPreview) => void;
}) {
  const update = (key: string, label: string, color?: string, brightness?: number) => {
    const next = mergeIni(settings, {
      [colorSection]: color === undefined ? {} : { [key]: color },
      [brightnessSection]: brightness === undefined ? {} : { [key]: String(brightness) },
    });
    onFocusItem({ section: focusSection, key, label });
    onChange(next);
  };

  return (
    <div className="color-list">
      {items.map((item) => {
        if (item.off) {
          return (
            <div
              className="color-item-row"
              key={item.key}
              onMouseEnter={() => onFocusItem({ section: focusSection, key: item.key, label: item.label })}
            >
              <label>{item.label}</label>
              <span className="el-tag is-info" style={{ gridColumn: '2 / -1', justifySelf: 'start' }}>
                自动熄灭
              </span>
            </div>
          );
        }
        const rawColor = settings[colorSection]?.[item.key] || item.def;
        const brightness = boundedInt(settings[brightnessSection]?.[item.key], 0, 255, item.brightness);
        return (
          <div
            className="color-item-row"
            key={item.key}
            onMouseEnter={() => onFocusItem({ section: focusSection, key: item.key, label: item.label })}
          >
            <label>{item.label}</label>
            <ColorPicker
              value={rgbToHex(rawColor)}
              label={`${item.label}颜色`}
              onChange={(value) => {
                const [r, g, b] = hexToRgb(value);
                update(item.key, item.label, `${r} ${g} ${b}`);
              }}
            />
            <input
              className="el-slider"
              type="range"
              min="0"
              max="255"
              step="1"
              value={brightness}
              aria-label={`${item.label}亮度`}
              onChange={(event) =>
                update(item.key, item.label, undefined, boundedInt(event.target.value, 0, 255, item.brightness))
              }
            />
            <output>{brightness}</output>
          </div>
        );
      })}
    </div>
  );
}

function StandardLighting({
  visible,
  status,
  mapping,
  hardware,
  settings,
  dirty,
  ledCap,
  diskLedAvailable = true,
  networkLedAvailable = true,
  onChange,
  onRevert,
  onSave,
  onToast,
}: {
  visible: boolean;
  status: StatusData | null;
  mapping: MappingItem[];
  hardware: Record<string, unknown>;
  settings: IniData;
  dirty: boolean;
  ledCap: LedControlCapability;
  diskLedAvailable?: boolean;
  networkLedAvailable?: boolean;
  onChange: (next: IniData) => void;
  onRevert: () => void;
  onSave: () => Promise<void>;
  onToast: (message: string, type?: 'ok' | 'err') => void;
}) {
  const [panel, setPanel] = useState<'disk' | 'network' | 'power'>(() =>
    diskLedAvailable ? 'disk' : networkLedAvailable ? 'network' : 'power',
  );
  const [selectedPreview, setSelectedPreview] = useState<string | null>(null);
  const [focusPreview, setFocusPreview] = useState<LightingFocusPreview>(null);
  const [customPresets, setCustomPresets] = useState<CustomPreset[]>(() => loadCustomPresets());
  const [customName, setCustomName] = useState('');
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const [tabIndicator, setTabIndicator] = useState<{ x: number; y: number; width: number; height: number; visible: boolean }>({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    visible: false,
  });

  useEffect(() => {
    const onUpdated = () => setCustomPresets(loadCustomPresets());
    window.addEventListener('ugreen-custom-presets-updated', onUpdated);
    return () => window.removeEventListener('ugreen-custom-presets-updated', onUpdated);
  }, []);

  const availableTabs = [
    ...(diskLedAvailable ? ([['disk', 'bi-device-hdd', '硬盘灯']] as const) : []),
    ...(networkLedAvailable ? ([['network', 'bi-wifi', '网络灯']] as const) : []),
    ['power', 'bi-power', '电源灯'] as const,
  ] as const;

  const selectedPanel: 'disk' | 'network' | 'power' =
    (panel === 'disk' && !diskLedAvailable) || (panel === 'network' && !networkLedAvailable)
      ? diskLedAvailable
        ? 'disk'
        : networkLedAvailable
          ? 'network'
          : 'power'
      : panel;
  const [saving, setSaving] = useState(false);

  const syncTabIndicator = useCallback(() => {
    const container = tabsRef.current;
    if (!container) return;
    const activeBtn = container.querySelector<HTMLElement>('.lighting-tab.active');
    if (!activeBtn || activeBtn.offsetWidth === 0 || activeBtn.offsetHeight === 0) {
      setTabIndicator((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }
    setTabIndicator({
      x: activeBtn.offsetLeft,
      y: activeBtn.offsetTop,
      width: activeBtn.offsetWidth,
      height: activeBtn.offsetHeight,
      visible: true,
    });
  }, []);

  useLayoutEffect(() => {
    if (!visible) return;
    syncTabIndicator();
    const raf = window.requestAnimationFrame(syncTabIndicator);
    window.addEventListener('resize', syncTabIndicator);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncTabIndicator) : null;
    if (ro && tabsRef.current) ro.observe(tabsRef.current);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', syncTabIndicator);
      ro?.disconnect();
    };
  }, [visible, selectedPanel, diskLedAvailable, networkLedAvailable, syncTabIndicator]);

  const isDualColor =
    ledCap.colorCapability === 'dual-white-orange' || ledCap.colorCapability === 'dual-white-red';
  const secondaryLabel = ledCap.colorCapability === 'dual-white-red' ? '红光' : '橙光';
  const secondaryRgb = ledCap.colorCapability === 'dual-white-red' ? '255 0 0' : '255 128 0';
  const secondaryHex = ledCap.colorCapability === 'dual-white-red' ? '#f56c6c' : '#ff9900';

  const save = async () => {
    setSaving(true);
    try {
      await onSave();
    } catch {
      /* caller handles toast */
    } finally {
      setSaving(false);
    }
  };

  const setPowerColor = (key: 'smart_color' | 'all_on_color', label: string, value: string) => {
    const [r, g, b] = hexToRgb(value);
    setFocusPreview({ section: 'power', key, label });
    onChange(mergeIni(settings, { power: { [key]: `${r} ${g} ${b}` } }));
  };

  const addCustomPreset = () => {
    const trimmed = customName.trim() || `自定义配色 ${customPresets.length + 1}`;
    if (customPresets.length >= 12) {
      onToast('最多保存 12 套自定义配色，请先删除不常用的方案', 'err');
      return;
    }
    const ini = extractLightingIni(settings);
    const nextItem: CustomPreset = {
      id: `custom-${Date.now()}`,
      name: trimmed.slice(0, 18),
      dots: previewDotsForIni(ini),
      ini,
    };
    const nextList = [nextItem, ...customPresets];
    setCustomPresets(nextList);
    saveCustomPresets(nextList);
    setCustomName('');
    onToast(`已保存自定义配色「${nextItem.name}」`);
  };

  const overwriteCustomPreset = (id: string, name: string) => {
    const ini = extractLightingIni(settings);
    const nextList = customPresets.map((item) =>
      item.id === id ? { ...item, dots: previewDotsForIni(ini), ini } : item,
    );
    setCustomPresets(nextList);
    saveCustomPresets(nextList);
    onToast(`已用当前调色更新「${name}」`);
  };

  const removeCustomPreset = (id: string, name: string) => {
    const nextList = customPresets.filter((item) => item.id !== id);
    setCustomPresets(nextList);
    saveCustomPresets(nextList);
    onToast(`已删除自定义配色「${name}」`);
  };

  const powerBrightness = boundedInt(settings.power?.brightness, 0, 255, 40);
  const nightMode = ['off', 'on', 'schedule'].includes(settings.night?.mode || '') ? settings.night?.mode || 'off' : 'off';
  const nightPercent = boundedInt(settings.night?.brightness_percent, 5, 80, 25);
  const nightStart = settings.night?.start || '22:00';
  const nightEnd = settings.night?.end || '07:00';
  const updateNight = (patch: Record<string, string>) => onChange(mergeIni(settings, { night: patch }));

  return (
    <>
      {dirty ? (
        <div className="pro-dirty-bar" role="status">
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <i className="bi bi-pencil-square" style={{ color: 'var(--el-primary)', fontSize: 16 }} />
            <span>你有未保存的灯光设置修改，当前仅在左侧实体机实时预览。</span>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="el-btn el-btn-sm" disabled={saving} onClick={onRevert}>
              <i className="bi bi-arrow-counterclockwise" /> 撤销
            </button>
            <button type="button" className="el-btn el-btn-primary el-btn-sm" disabled={saving} onClick={() => void save()}>
              <i className="bi bi-floppy-fill" /> {saving ? '保存中…' : '立即保存'}
            </button>
          </div>
        </div>
      ) : null}

      <div className="lighting-pro-grid">
        {/* Live Synchronized Physical NAS Preview + Presets & Custom Schemes */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <NasHardwareTwin
            status={status}
            mapping={mapping}
            settings={settings}
            hardware={hardware}
            selectedId={selectedPreview}
            onSelectId={setSelectedPreview}
            compact
            forcedSimulation="smart_mix"
            focusPreview={focusPreview}
          />

          {ledCap.supportsCustomRgb ? (
            <article className="pro-card">
              <div className="pro-card-header">
                <div className="pro-card-title">
                  <i className="bi bi-palette-fill" aria-hidden="true" />
                  <div>
                    <span className="pro-kicker">PRESETS &amp; CUSTOM SCHEMES</span>
                    <h2>主题与自定义配色</h2>
                  </div>
                </div>
                <span className="el-tag is-info">{customPresets.length}/12 自定义</span>
              </div>

              <p className="pro-help">点击任意方案即可在上方实体机实时预览；在右侧拖拽调好专属颜色后，可一键存为自定义方案随时复用。</p>

              <div className="preset-chips">
                {Object.entries(presets).map(([key, preset]) => (
                  <button
                    key={key}
                    type="button"
                    className="preset-chip"
                    onClick={() => {
                      onChange(mergeIni(settings, preset.ini));
                      onToast(`已套用「${preset.name}」，点击保存后写入实机`);
                    }}
                  >
                    <span className="preset-dots">
                      {preset.dots.map((dot) => (
                        <i key={dot} style={{ backgroundColor: dot }} />
                      ))}
                    </span>
                    {preset.name}
                  </button>
                ))}
              </div>

              {/* Save & Manage Custom User Color Schemes */}
              <div className="custom-presets-section">
                <div className="custom-preset-creator">
                  <input
                    className="el-input"
                    type="text"
                    maxLength={18}
                    placeholder="输入自定义配色名称，如：深夜极客蓝"
                    aria-label="自定义配色名称"
                    value={customName}
                    onChange={(event) => setCustomName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        addCustomPreset();
                      }
                    }}
                  />
                  <button type="button" className="el-btn el-btn-primary el-btn-sm" onClick={addCustomPreset}>
                    <i className="bi bi-bookmark-plus-fill" aria-hidden="true" />
                    存为自定义配色
                  </button>
                </div>

                {customPresets.length > 0 ? (
                  <div className="custom-preset-list" aria-label="已保存的自定义配色">
                    {customPresets.map((item) => (
                      <div key={item.id} className="custom-preset-pill">
                        <button
                          type="button"
                          className="custom-preset-apply"
                          onClick={() => {
                            onChange(mergeIni(settings, item.ini));
                            onToast(`已套用自定义配色「${item.name}」，点击保存后写入实机`);
                          }}
                        >
                          <span className="preset-dots">
                            {item.dots.map((dot, idx) => (
                              <i key={`${item.id}-${idx}`} style={{ backgroundColor: dot }} />
                            ))}
                          </span>
                          <span>{item.name}</span>
                        </button>
                        <button
                          type="button"
                          className="custom-preset-icon"
                          title={`用当前配色更新「${item.name}」`}
                          aria-label={`更新 ${item.name}`}
                          onClick={() => overwriteCustomPreset(item.id, item.name)}
                        >
                          <i className="bi bi-arrow-repeat" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="custom-preset-icon is-danger"
                          title={`删除「${item.name}」`}
                          aria-label={`删除 ${item.name}`}
                          onClick={() => removeCustomPreset(item.id, item.name)}
                        >
                          <i className="bi bi-x-lg" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="pro-help" style={{ marginTop: 8, marginBottom: 0 }}>
                    暂无自定义配色：在右侧点击任意色块拖拽调色后，点击上方「存为自定义配色」即可收藏。
                  </p>
                )}
              </div>
            </article>
          ) : (
            <article className="pro-card">
              <div className="pro-card-header">
                <div className="pro-card-title">
                  <i className="bi bi-info-circle-fill" aria-hidden="true" />
                  <div>
                    <span className="pro-kicker">HARDWARE COLOR CAPABILITY</span>
                    <h2>当前机型灯色硬件限制</h2>
                  </div>
                </div>
                <span className="el-tag is-warning">非全彩 RGB</span>
              </div>
              <p className="pro-help" style={{ marginBottom: 0 }}>
                当前机型（{String(hardware.profile_name || hardware.product_name || '双色机型')}）配备硬件双色指示灯，仅支持
                <strong>白光 / {secondaryLabel} / 熄灭</strong>切换，不支持全彩 RGB 自定义配色与多级 PWM 亮度调节。
              </p>
            </article>
          )}
        </div>

        {/* Color & Brightness Controls */}
        <article className="pro-card">
          <div className="pro-card-header">
            <div className="pro-card-title">
              <i className="bi bi-sliders2" aria-hidden="true" />
              <div>
                <span className="pro-kicker">
                  {ledCap.supportsCustomRgb ? 'RGB & BRIGHTNESS STUDIO' : 'DUAL-COLOR LED STUDIO'}
                </span>
                <h2>{ledCap.supportsCustomRgb ? '状态灯色配置' : '硬件双色状态配置'}</h2>
              </div>
            </div>
            <button
              type="button"
              className="el-btn el-btn-primary"
              disabled={saving}
              aria-busy={saving}
              onClick={() => void save()}
            >
              <i className="bi bi-floppy-fill" aria-hidden="true" />
              {saving ? '正在写入实机…' : '保存灯光设置'}
            </button>
          </div>

          {isDualColor ? (
            <div className="pro-alert-banner is-warn" role="status" style={{ marginBottom: 14 }}>
              <i className="bi bi-exclamation-circle-fill" aria-hidden="true" />
              <span>该机型硬件不支持任意 RGB 颜色和亮度调节，下方已自动切换为硬件支持的「白光 / {secondaryLabel} / 熄灭」选项。</span>
            </div>
          ) : null}

          <div className="lighting-tabs" ref={tabsRef} role="tablist" aria-label="灯光设置分类">
            <span
              className={`lighting-tab-indicator${tabIndicator.visible ? ' is-visible' : ''}`}
              aria-hidden="true"
              style={{
                width: `${tabIndicator.width}px`,
                height: `${tabIndicator.height}px`,
                transform: `translate3d(${tabIndicator.x}px, ${tabIndicator.y}px, 0)`,
              }}
            />
            {availableTabs.map(([key, icon, label]) => (
              <button
                key={key}
                type="button"
                className={`lighting-tab${selectedPanel === key ? ' active' : ''}`}
                role="tab"
                aria-selected={selectedPanel === key}
                onClick={() => setPanel(key)}
              >
                <i className={`bi ${icon}`} aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          <div className="lighting-tab-panel" key={selectedPanel}>
          {diskLedAvailable && selectedPanel === 'disk' ? (
          <div>
            <p className="pro-help">
              {ledCap.supportsCustomRgb
                ? '点击任意色块即可直接拖拽选色，悬停或拖动亮度条时左侧实体机实时同步预览。'
                : `为不同硬盘状态选择硬件支持的白光、${secondaryLabel}或熄灭。`}
            </p>
            {isDualColor ? (
              <DualColorGrid
                items={diskStates}
                colorSection="disk_colors"
                brightnessSection="disk_brightness"
                focusSection="disk"
                secondaryLabel={secondaryLabel}
                secondaryRgb={secondaryRgb}
                secondaryHex={secondaryHex}
                settings={settings}
                onChange={onChange}
                onFocusItem={setFocusPreview}
              />
            ) : (
              <ColorGrid
                items={diskStates}
                colorSection="disk_colors"
                brightnessSection="disk_brightness"
                focusSection="disk"
                settings={settings}
                onChange={onChange}
                onFocusItem={setFocusPreview}
              />
            )}
          </div>
          ) : null}

          {networkLedAvailable && selectedPanel === 'network' ? (
            <div>
              <p className="pro-help">
                {ledCap.supportsCustomRgb
                  ? '点击色块拖拽调色，左侧实体机 NET 指示灯将实时同步预览。'
                  : `为不同网络状态选择硬件支持的白光、${secondaryLabel}或熄灭。`}
              </p>
              {isDualColor ? (
                <DualColorGrid
                  items={networkStates}
                  colorSection="netdev_colors"
                  brightnessSection="netdev_brightness"
                  focusSection="network"
                  secondaryLabel={secondaryLabel}
                  secondaryRgb={secondaryRgb}
                  secondaryHex={secondaryHex}
                  settings={settings}
                  onChange={onChange}
                  onFocusItem={setFocusPreview}
                />
              ) : (
                <ColorGrid
                  items={networkStates}
                  colorSection="netdev_colors"
                  brightnessSection="netdev_brightness"
                  focusSection="network"
                  settings={settings}
                  onChange={onChange}
                  onFocusItem={setFocusPreview}
                />
              )}
            </div>
          ) : null}

          {selectedPanel === 'power' ? (
          <div>
            <p className="pro-help">
              {ledCap.supportsCustomRgb
                ? '设置智能模式与全局常亮模式下的电源按键灯颜色及亮度。'
                : `当前机型电源灯仅支持硬件白光 / ${secondaryLabel}，不支持亮度滑块。`}
            </p>
            {isDualColor ? (
              <div className="color-list">
                {(
                  [
                    ['smart_color', '智能模式', '255 255 255'],
                    ['all_on_color', '开启全部', '255 255 255'],
                  ] as const
                ).map(([key, label, def]) => {
                  const raw = settings.power?.[key] || def;
                  const current = dualColorChoiceFromRaw(raw, 128, secondaryRgb);
                  return (
                    <div
                      key={key}
                      className="color-item-row is-dual"
                      onMouseEnter={() => setFocusPreview({ section: 'power', key, label })}
                    >
                      <label>{label}</label>
                      <div className="dual-color-pills" role="group" aria-label={`${label}电源灯色`}>
                        <button
                          type="button"
                          className={`dual-color-pill${current !== 'secondary' ? ' active' : ''}`}
                          aria-pressed={current !== 'secondary'}
                          onClick={() => {
                            setFocusPreview({ section: 'power', key, label });
                            onChange(mergeIni(settings, { power: { [key]: '255 255 255' } }));
                          }}
                        >
                          <span className="dual-dot" style={{ backgroundColor: '#f8fafc' }} />
                          白光
                        </button>
                        <button
                          type="button"
                          className={`dual-color-pill${current === 'secondary' ? ' active' : ''}`}
                          aria-pressed={current === 'secondary'}
                          onClick={() => {
                            setFocusPreview({ section: 'power', key, label });
                            onChange(mergeIni(settings, { power: { [key]: secondaryRgb } }));
                          }}
                        >
                          <span className="dual-dot" style={{ backgroundColor: secondaryHex }} />
                          {secondaryLabel}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="color-list">
                <div
                  className="color-item-row"
                  onMouseEnter={() => setFocusPreview({ section: 'power', key: 'smart_color', label: '智能模式' })}
                >
                  <label>智能模式</label>
                  <ColorPicker
                    value={rgbToHex(settings.power?.smart_color || '100 100 100')}
                    label="智能模式电源灯颜色"
                    onChange={(value) => setPowerColor('smart_color', '智能模式', value)}
                  />
                  <span style={{ gridColumn: '3 / -1', fontSize: 12, color: 'var(--text-secondary)' }}>
                    日常运行默认灯色
                  </span>
                </div>
                <div
                  className="color-item-row"
                  onMouseEnter={() => setFocusPreview({ section: 'power', key: 'all_on_color', label: '开启全部' })}
                >
                  <label>开启全部</label>
                  <ColorPicker
                    value={rgbToHex(settings.power?.all_on_color || '180 180 180')}
                    label="全部开启电源灯颜色"
                    onChange={(value) => setPowerColor('all_on_color', '开启全部', value)}
                  />
                  <span style={{ gridColumn: '3 / -1', fontSize: 12, color: 'var(--text-secondary)' }}>
                    全亮模式灯色
                  </span>
                </div>
                <div
                  className="color-item-row"
                  onMouseEnter={() => setFocusPreview({ section: 'power', key: 'smart_color', label: '电源灯亮度' })}
                >
                  <label>电源灯亮度</label>
                  <span className="el-tag is-info">PWM</span>
                  <input
                    className="el-slider"
                    type="range"
                    min="0"
                    max="255"
                    step="1"
                    value={powerBrightness}
                    aria-label="电源灯亮度"
                    onChange={(event) => {
                      setFocusPreview({ section: 'power', key: 'smart_color', label: '电源灯亮度' });
                      onChange(mergeIni(settings, { power: { brightness: String(boundedInt(event.target.value, 0, 255, 40)) } }));
                    }}
                  />
                  <output>{powerBrightness}</output>
                </div>
              </div>
            )}
          </div>
          ) : null}
          </div>

          {/* Dedicated Night Dimming Mode Panel — only on models with PWM brightness */}
          {ledCap.supportsNightDimming ? (
            <div
              style={{
                marginTop: 22,
                paddingTop: 18,
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div className="pro-card-title">
                  <i className="bi bi-moon-stars-fill" aria-hidden="true" />
                  <div>
                    <span className="pro-kicker">NIGHT DIMMING MODE</span>
                    <h3>夜间护眼模式（自动降低亮度）</h3>
                  </div>
                </div>
                <span className={`el-tag${nightMode !== 'off' ? '' : ' is-info'}`}>
                  {nightMode === 'on' ? `已强制降亮至 ${nightPercent}%` : nightMode === 'schedule' ? `定时 ${nightStart}–${nightEnd}` : '未启用'}
                </span>
              </div>

              <p className="pro-help" style={{ marginBottom: 0 }}>
                开启后按百分比统一缩放硬盘灯、网络灯与电源灯亮度（保留灯色与闪烁提示），拖动下方滑块可在左侧实体机实时预览降亮效果。
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="control-field-box">
                  <label htmlFor="proNightModeSelect">
                    <i className="bi bi-moon-fill" aria-hidden="true" /> 夜间模式策略
                  </label>
                  <ElSelect
                    id="proNightModeSelect"
                    ariaLabel="夜间模式策略"
                    value={nightMode}
                    options={NIGHT_MODE_OPTIONS}
                    onChange={(next) => updateNight({ mode: next })}
                  />
                </div>

                {nightMode === 'schedule' ? (
                  <div className="control-field-box">
                    <label>
                      <i className="bi bi-clock-history" aria-hidden="true" /> 夜间生效时段
                    </label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input
                        className="el-input"
                        type="time"
                        aria-label="夜间开始时间"
                        value={nightStart}
                        onChange={(event) => updateNight({ start: event.target.value })}
                        style={{ flex: 1 }}
                      />
                      <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>至</span>
                      <input
                        className="el-input"
                        type="time"
                        aria-label="夜间结束时间"
                        value={nightEnd}
                        onChange={(event) => updateNight({ end: event.target.value })}
                        style={{ flex: 1 }}
                      />
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="color-item-row">
                <label>夜间亮度比例</label>
                <span className="el-tag">{nightPercent}%</span>
                <input
                  className="el-slider"
                  type="range"
                  min="5"
                  max="80"
                  step="5"
                  value={nightPercent}
                  disabled={nightMode === 'off'}
                  aria-label="夜间亮度比例"
                  onChange={(event) =>
                    updateNight({ brightness_percent: String(boundedInt(event.target.value, 5, 80, 25)) })
                  }
                />
                <output>{nightPercent}%</output>
              </div>
            </div>
          ) : null}
        </article>
      </div>
    </>
  );
}

function Power26Lighting({
  settings,
  n76Direct = false,
  onApply,
}: {
  settings: IniData;
  n76Direct?: boolean;
  onApply: (color: string, effect: string, threshold: number, off: boolean) => Promise<void>;
}) {
  const savedColor = settings.power26?.color || '';
  const [selectedColor, setSelectedColor] = useState(['white', 'orange', 'preserve'].includes(savedColor) ? savedColor : 'white');
  const color = n76Direct ? selectedColor : 'preserve';
  const [effect, setEffect] = useState(['steady', 'fast', 'slow', 'network'].includes(settings.power26?.effect || '') ? settings.power26?.effect || 'steady' : 'steady');
  const [threshold, setThreshold] = useState(boundedInt(settings.power26?.network_threshold_kbps, 1, 1048576, 32));
  const [busy, setBusy] = useState(false);

  const apply = async (off: boolean) => {
    setBusy(true);
    try {
      await onApply(color, effect, threshold, off);
    } finally {
      setBusy(false);
    }
  };

  const effectClass =
    effect === 'fast' ? 'led-fx-blink-high' : effect === 'slow' ? 'led-fx-blink-low' : effect === 'network' ? 'led-fx-blink-mid' : 'led-fx-steady';
  const previewHex = color === 'orange' ? '#ff9900' : '#eaf4ff';

  return (
    <div className="lighting-pro-grid">
      <article className="pro-card">
        <div className="pro-card-header">
          <div className="pro-card-title">
            <i className="bi bi-lightning-charge-fill" aria-hidden="true" />
            <div>
              <span className="pro-kicker">DXP480T POWER LED</span>
              <h2>电源灯专用控制</h2>
            </div>
          </div>
          <span className="el-tag">{n76Direct ? 'N76 官方协议直控' : '专用 N76E003 控制器'}</span>
        </div>

        <p className="pro-help">
          {n76Direct
            ? '当前系统无原厂 LED 驱动，已启用官方 N76 协议直控开关、闪烁与白/橙灯色（不支持全彩 RGB）。'
            : '新版后端通过原厂 N76 驱动控制开关与闪烁，该模式下不支持改色，颜色保持设备当前值。'}
        </p>

        <div className="nas-inspector" style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <span
              className={`nas-live-lamp ${effectClass}`}
              style={{ width: 22, height: 22, backgroundColor: previewHex, color: previewHex }}
            />
            <div>
              <small style={{ color: 'var(--text-secondary)' }}>实时灯效预览</small>
              <strong style={{ display: 'block', fontSize: 15 }}>
                {color === 'orange' ? '橙光' : n76Direct ? '白光' : '保持当前灯色'} ·{' '}
                {({ steady: '常亮', fast: '快闪', slow: '慢闪', network: '网络活动闪动' } as Record<string, string>)[effect]}
              </strong>
            </div>
          </div>
        </div>

        {n76Direct ? (
          <div className="choice-grid">
            {(
              [
                ['white', 'bi-circle-fill', '白光', '正常运行指示'],
                ['orange', 'bi-exclamation-circle-fill', '橙光', '醒目提示色'],
              ] as const
            ).map(([value, icon, label, detail]) => (
              <label key={value} className={`choice-card${(selectedColor === 'preserve' ? 'white' : selectedColor) === value ? ' active' : ''}`}>
                <input
                  type="radio"
                  name="reactPower26Color"
                  value={value}
                  checked={(selectedColor === 'preserve' ? 'white' : selectedColor) === value}
                  onChange={() => setSelectedColor(value)}
                />
                <i className={`bi ${icon}`} aria-hidden="true" />
                <span>
                  <strong>{label}</strong>
                  <small>{detail}</small>
                </span>
              </label>
            ))}
          </div>
        ) : null}

        <div className="choice-grid">
          {(
            [
              ['steady', 'bi-brightness-high', '常亮', '持续点亮'],
              ['fast', 'bi-lightning-charge', '快闪', '快速闪烁'],
              ['slow', 'bi-clock', '慢闪', '缓慢闪烁'],
              ['network', 'bi-activity', '网络活动', '按网速闪动'],
            ] as const
          ).map(([value, icon, label, detail]) => (
            <label key={value} className={`choice-card${effect === value ? ' active' : ''}`}>
              <input type="radio" name="reactPower26Effect" value={value} checked={effect === value} onChange={() => setEffect(value)} />
              <i className={`bi ${icon}`} aria-hidden="true" />
              <span>
                <strong>{label}</strong>
                <small>{detail}</small>
              </span>
            </label>
          ))}
        </div>

        {effect === 'network' ? (
          <div className="threshold-box" style={{ marginTop: 12 }}>
            <div>
              <strong style={{ display: 'block', fontSize: 13 }}>网络闪动阈值</strong>
              <small style={{ color: 'var(--text-secondary)' }}>总上传与下载速度超过此值后开始闪动</small>
            </div>
            <div className="threshold-input-group">
              <input
                className="el-input"
                type="number"
                min="1"
                max="1048576"
                step="1"
                value={threshold}
                onChange={(event) => setThreshold(boundedInt(event.target.value, 1, 1048576, 32))}
              />
              <span>KB/s</span>
            </div>
          </div>
        ) : null}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 18 }}>
          <button type="button" className="el-btn" disabled={busy} onClick={() => void apply(true)}>
            <i className="bi bi-power" aria-hidden="true" />
            关闭灯光
          </button>
          <button type="button" className="el-btn el-btn-primary" disabled={busy} onClick={() => void apply(false)}>
            <i className="bi bi-check2-circle" aria-hidden="true" />
            {busy ? '正在应用…' : '应用灯光'}
          </button>
        </div>
      </article>

      <article className="pro-card">
        <div className="pro-card-header">
          <div className="pro-card-title">
            <i className="bi bi-info-circle-fill" aria-hidden="true" />
            <div>
              <span className="pro-kicker">480T ONLY</span>
              <h2>当前机型硬件规格</h2>
            </div>
          </div>
        </div>
        <p className="pro-help">DXP480T / Plus 仅配备单颗前端电源指示灯，无独立硬盘灯与网络灯。</p>
        <div className="pro-facts-grid">
          <div className="pro-fact-box">
            <small>控制后端</small>
            <strong>{n76Direct ? 'N76 官方直控' : 'Almighty N76'}</strong>
          </div>
          <div className="pro-fact-box">
            <small>运行要求</small>
            <strong>{n76Direct ? 'i2c-dev（免驱动）' : '原厂 N76 驱动'}</strong>
          </div>
          <div className="pro-fact-box">
            <small>颜色能力</small>
            <strong>{n76Direct ? '白光 / 橙光' : '保持当前颜色（不可改色）'}</strong>
          </div>
          <div className="pro-fact-box">
            <small>硬盘/网络灯</small>
            <strong>无实体灯</strong>
          </div>
        </div>
      </article>
    </div>
  );
}

export function LightingPage({
  hidden,
  status,
  mapping,
  hardware,
  settings,
  dirty,
  ledCapability,
  power26,
  n76Direct = false,
  networkLedAvailable = true,
  onSettingsChange,
  onRevert,
  onSave,
  onPower26Apply,
  onToast,
}: {
  hidden: boolean;
  status: StatusData | null;
  mapping: MappingItem[];
  hardware: Record<string, unknown>;
  settings: IniData;
  dirty: boolean;
  ledCapability?: LedControlCapability;
  power26: boolean;
  n76Direct?: boolean;
  networkLedAvailable?: boolean;
  onSettingsChange: (next: IniData) => void;
  onRevert: () => void;
  onSave: () => Promise<void>;
  onPower26Apply: (color: string, effect: string, threshold: number, off: boolean) => Promise<void>;
  onToast: (message: string, type?: 'ok' | 'err') => void;
}) {
  const ledCap = ledCapability ?? resolveLedCapability(hardware);

  return (
    <section className="pro-view" hidden={hidden} aria-label="灯光工作室">
      {!ledCap.available ? (
        <article className="pro-card">
          <div className="pro-card-header">
            <div className="pro-card-title">
              <i className="bi bi-lightbulb-off-fill" aria-hidden="true" />
              <div>
                <span className="pro-kicker">LED BACKEND UNAVAILABLE</span>
                <h2>当前机型无可用 LED 控制后端</h2>
              </div>
            </div>
            <span className="el-tag is-info">暂不可调色</span>
          </div>
          <p className="pro-help" style={{ marginBottom: 0 }}>
            当前环境未能探测到受支持的 LED 控制器（例如缺少原厂 N76 驱动或非受支持机型），灯光配色与亮度调节已自动停用；可前往「设备与诊断」查看后端状态或重新探测硬件。
          </p>
        </article>
      ) : power26 ? (
        <Power26Lighting settings={settings} n76Direct={n76Direct} onApply={onPower26Apply} />
      ) : (
        <StandardLighting
          visible={!hidden}
          status={status}
          mapping={mapping}
          hardware={hardware}
          settings={settings}
          dirty={dirty}
          ledCap={ledCap}
          diskLedAvailable={ledCap.hasDiskLeds}
          networkLedAvailable={networkLedAvailable}
          onChange={onSettingsChange}
          onRevert={onRevert}
          onSave={onSave}
          onToast={onToast}
        />
      )}
    </section>
  );
}
