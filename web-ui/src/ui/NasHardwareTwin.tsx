import { useId, useMemo, useState, type CSSProperties } from 'react';
import {
  buildPhysicalLeds,
  effectLabel,
  type LedEffect,
  type PhysicalLedState,
  type SimulationPreset,
} from '../lib/ledPhysics';
import { formatRate, rgbToHex, type IniData } from '../lib/ini';
import type { MappingItem, StatusData } from './OverviewPage';
import { FanSpinnerIcon, fanSpinDuration } from './FanSpinnerIcon';

export type LightingFocusPreview = {
  section: 'disk' | 'network' | 'power';
  key: string;
  label: string;
} | null;

const SIM_OPTIONS: Array<{ id: SimulationPreset; label: string }> = [
  { id: 'live', label: '实机实时' },
  { id: 'smart_mix', label: '智能混态' },
  { id: 'active_io', label: '满载闪烁' },
  { id: 'night_standby', label: '夜间休眠' },
  { id: 'net_alert', label: '断网告警' },
];

const DISK_STATE_LABELS: Record<string, string> = {
  active: '活动读写',
  idle: '空闲待命',
  standby: '节能休眠',
  deep_sleep: '深度睡眠',
  offline: '离线 / 空槽',
  unknown: '未知',
};

function ledFxClass(led: PhysicalLedState) {
  if (!led.on || led.effect === 'off') return 'led-fx-off';
  return `led-fx-${led.effect}`;
}

function ledGlowOpacity(led: PhysicalLedState) {
  if (!led.on || led.effect === 'off') return 0;
  return Math.max(0.12, Math.min(1, led.brightness / 170));
}

function ledCoreOpacity(led: PhysicalLedState) {
  if (!led.on || led.effect === 'off') return 0.2;
  return Math.max(0.32, Math.min(1, 0.25 + (led.brightness / 255) * 0.85));
}

function ThermalChassisView({
  uid,
  modelLabel,
  isAllFlash,
  bios,
  hardware,
}: {
  uid: string;
  modelLabel: string;
  isAllFlash: boolean;
  bios: Record<string, unknown> | null;
  hardware: Record<string, unknown>;
}) {
  const telemetry = (bios?.telemetry || {}) as Record<string, unknown>;
  const cpuTemp = Number(telemetry.cpu ?? hardware.system_cpu_temp_c) || 0;
  const hddTemp = Number(telemetry.hdd) || 0;
  const ssdTemp = Number(telemetry.ssd) || 0;
  const cpuRpm = Number(telemetry.cpuRpm ?? bios?.cpu_rpm) || 0;
  const sysRpm = Number(telemetry.sysRpm ?? bios?.sys_rpm) || 0;
  const cpuPwm = Number(bios?.cpu_pwm) || 0;
  const sysPwm = Number(bios?.sys_pwm) || 0;
  const flowDuration = fanSpinDuration(sysRpm || cpuRpm, sysPwm || cpuPwm) || '1.15s';

  return (
    <svg
      viewBox="0 0 500 286"
      className="nas-svg-chassis"
      role="img"
      aria-label={`${modelLabel} 散热风道与风扇实时可视化`}
    >
      <defs>
        <linearGradient id={`${uid}-xrayShell`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#1b263b" />
          <stop offset="100%" stopColor="#0e1522" />
        </linearGradient>
        <linearGradient id={`${uid}-airflowGrad`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#409EFF" stopOpacity="0.9" />
          <stop offset="50%" stopColor="#22D3EE" stopOpacity="0.85" />
          <stop offset="100%" stopColor="#E6A23C" stopOpacity="0.9" />
        </linearGradient>
        <radialGradient id={`${uid}-fanHaloBlue`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#409EFF" stopOpacity="0.34" />
          <stop offset="100%" stopColor="#409EFF" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${uid}-fanHaloAmber`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#E6A23C" stopOpacity="0.32" />
          <stop offset="100%" stopColor="#E6A23C" stopOpacity="0" />
        </radialGradient>
      </defs>

      <rect
        x="24"
        y="16"
        width="452"
        height="240"
        rx="22"
        fill={`url(#${uid}-xrayShell)`}
        stroke="#409EFF"
        strokeOpacity="0.45"
        strokeWidth="1.6"
      />
      <rect
        x="38"
        y="30"
        width="424"
        height="212"
        rx="14"
        fill="none"
        stroke="#409EFF"
        strokeOpacity="0.16"
        strokeDasharray="6 6"
      />

      {/* Clean airflow channels above, middle, and below cards */}
      {[44, 128, 228].map((y, idx) => (
        <path
          key={y}
          d={`M 54 ${y} C 155 ${y - 6}, 260 ${y + 6}, 446 ${y}`}
          fill="none"
          stroke={`url(#${uid}-airflowGrad)`}
          strokeOpacity="0.54"
          strokeWidth="2.2"
          strokeLinecap="round"
          className="pro-airflow-line"
          style={{ '--flow-duration': flowDuration, animationDelay: `${idx * 0.22}s` } as CSSProperties}
        />
      ))}

      {/* Drive Bay Thermal Block */}
      <rect x="54" y="60" width="126" height="154" rx="12" fill="rgba(16,24,38,0.9)" stroke="rgba(64,158,255,0.34)" />
      {isAllFlash ? (
        <>
          <text x="117" y="88" textAnchor="middle" fill="#22D3EE" fontSize="11" fontWeight="700">
            全闪 NVMe 温区
          </text>
          <text x="117" y="138" textAnchor="middle" fill="#67C23A" fontSize="26" fontWeight="800" fontFamily="var(--font-mono)">
            {ssdTemp > 0 ? `${Math.round(ssdTemp)}°C` : '—'}
          </text>
          <text x="117" y="160" textAnchor="middle" fill="#7C90AD" fontSize="10.5">
            M.2 NVMe 最高温度
          </text>
          <text x="117" y="188" textAnchor="middle" fill="#79BBFF" fontSize="10" fontWeight="600">
            纯固态架构 · 无机械盘
          </text>
        </>
      ) : (
        <>
          <text x="117" y="83" textAnchor="middle" fill="#79BBFF" fontSize="11" fontWeight="700">
            硬盘阵列温区
          </text>
          <text x="117" y="120" textAnchor="middle" fill="#EEF5FF" fontSize="22" fontWeight="800" fontFamily="var(--font-mono)">
            {hddTemp > 0 ? `${Math.round(hddTemp)}°C` : '—'}
          </text>
          <text x="117" y="138" textAnchor="middle" fill="#7C90AD" fontSize="10.5">
            {hddTemp > 0 ? 'HDD 最高温度' : 'HDD 未安装'}
          </text>
          <line x1="74" y1="152" x2="160" y2="152" stroke="rgba(140,174,218,0.18)" />
          <text x="117" y="180" textAnchor="middle" fill="#67C23A" fontSize="19" fontWeight="700" fontFamily="var(--font-mono)">
            {ssdTemp > 0 ? `${Math.round(ssdTemp)}°C` : '—'}
          </text>
          <text x="117" y="198" textAnchor="middle" fill="#7C90AD" fontSize="10.5">
            NVMe 缓存温度
          </text>
        </>
      )}

      {/* CPU Turbine */}
      <g transform="translate(262, 124)">
        <circle r="52" fill={`url(#${uid}-fanHaloAmber)`} />
        <circle r="38" fill="#131c2b" stroke="#E6A23C" strokeOpacity="0.65" strokeWidth="1.6" />
        <g transform="translate(-27, -27)" color="#E6A23C">
          <FanSpinnerIcon rpm={cpuRpm || 1200} pwm={cpuPwm || 110} size={54} />
        </g>
        <rect x="-48" y="45" width="96" height="38" rx="8" fill="rgba(16,24,38,0.92)" stroke="rgba(230,162,60,0.3)" />
        <text y="61" textAnchor="middle" fill="#EEF5FF" fontSize="11.5" fontWeight="700">
          CPU {cpuTemp > 0 ? `${Math.round(cpuTemp)}°C` : '—'}
        </text>
        <text y="76" textAnchor="middle" fill="#E6A23C" fontSize="10.5" fontFamily="var(--font-mono)">
          {cpuRpm > 0 ? `${Math.round(cpuRpm)} RPM` : cpuPwm > 0 ? `PWM ${cpuPwm}` : '自动温控'}
        </text>
      </g>

      {/* Rear Exhaust System Turbine */}
      <g transform="translate(392, 124)">
        <circle r="54" fill={`url(#${uid}-fanHaloBlue)`} />
        <circle r="41" fill="#131c2b" stroke="#409EFF" strokeOpacity="0.72" strokeWidth="1.8" />
        <g transform="translate(-30, -30)" color="#409EFF">
          <FanSpinnerIcon rpm={sysRpm || 1100} pwm={sysPwm || 100} size={60} />
        </g>
        <rect x="-50" y="45" width="100" height="38" rx="8" fill="rgba(16,24,38,0.92)" stroke="rgba(64,158,255,0.32)" />
        <text y="61" textAnchor="middle" fill="#EEF5FF" fontSize="11.5" fontWeight="700">
          后置系统风扇
        </text>
        <text y="76" textAnchor="middle" fill="#79BBFF" fontSize="10.5" fontFamily="var(--font-mono)">
          {sysRpm > 0 ? `${Math.round(sysRpm)} RPM` : sysPwm > 0 ? `PWM ${sysPwm}` : '待命'}
        </text>
      </g>

      <text x="250" y="274" textAnchor="middle" fill="#7C90AD" fontSize="11" fontWeight="600">
        {modelLabel} · 冷风直吹盘位 → CPU 散热 → 后置高速排风
      </text>
    </svg>
  );
}

export function NasHardwareTwin({
  status,
  mapping,
  settings,
  hardware,
  bios,
  selectedId,
  onSelectId,
  onLocateLed,
  onGoLighting,
  compact = false,
  forcedSimulation,
  focusPreview = null,
}: {
  status: StatusData | null;
  mapping: MappingItem[];
  settings: IniData;
  hardware: Record<string, unknown>;
  bios?: Record<string, unknown> | null;
  selectedId: string | null;
  onSelectId?: (id: string | null) => void;
  onLocateLed?: (led: PhysicalLedState) => Promise<void>;
  onGoLighting?: () => void;
  compact?: boolean;
  forcedSimulation?: SimulationPreset;
  focusPreview?: LightingFocusPreview;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [viewMode, setViewMode] = useState<'front' | 'thermal'>('front');
  const [simulation, setSimulation] = useState<SimulationPreset>('live');
  const [locatingLed, setLocatingLed] = useState<string | null>(null);

  const effectiveSim = forcedSimulation ?? simulation;

  const baseModel = useMemo(
    () =>
      buildPhysicalLeds({
        status,
        mapping,
        settings,
        hardware,
        simulation: effectiveSim,
        locatingLed,
      }),
    [status, mapping, settings, hardware, effectiveSim, locatingLed],
  );

  // In Lighting Studio, highlight & preview the exact state the user is currently editing
  const model = useMemo(() => {
    if (!focusPreview) return baseModel;
    const dim = (br: number) =>
      baseModel.nightActive && br > 0 ? Math.max(1, Math.round((br * baseModel.nightPercent) / 100)) : br;
    if (focusPreview.section === 'disk') {
      const rawColor = settings.disk_colors?.[focusPreview.key] || '0 255 0';
      const rawBr = Number(settings.disk_brightness?.[focusPreview.key] ?? 96);
      const isOff = rawColor === 'off' || rawBr <= 0;
      const hex = isOff ? '#2b3446' : rgbToHex(rawColor, '#409eff');
      return {
        ...baseModel,
        disks: baseModel.disks.map((d, idx) =>
          idx === 0 || idx === 1
            ? {
                ...d,
                on: !isOff,
                color: hex,
                brightness: isOff ? 0 : dim(rawBr),
                effect: (isOff ? 'off' : focusPreview.key === 'active' ? 'blink-mid' : focusPreview.key === 'deep_sleep' ? 'breathe' : 'steady') as LedEffect,
                reason: `实时预览：硬盘「${focusPreview.label}」`,
              }
            : d,
        ),
      };
    }
    if (focusPreview.section === 'network' && baseModel.network) {
      const rawColor = settings.netdev_colors?.[focusPreview.key] || '0 80 255';
      const rawBr = Number(settings.netdev_brightness?.[focusPreview.key] ?? 64);
      const hex = rgbToHex(rawColor, '#409eff');
      return {
        ...baseModel,
        network: {
          ...baseModel.network,
          on: rawBr > 0,
          color: hex,
          brightness: dim(rawBr),
          effect: (focusPreview.key === 'disconnected' ? 'blink-high' : 'blink-low') as LedEffect,
          reason: `实时预览：网络「${focusPreview.label}」`,
        },
      };
    }
    if (focusPreview.section === 'power') {
      const rawColor =
        focusPreview.key === 'all_on_color'
          ? settings.power?.all_on_color || '180 180 180'
          : settings.power?.smart_color || '100 100 100';
      const rawBr = Number(settings.power?.brightness ?? 64);
      return {
        ...baseModel,
        power: {
          ...baseModel.power,
          on: rawBr > 0,
          color: rgbToHex(rawColor, '#409eff'),
          brightness: dim(rawBr),
          effect: 'steady' as LedEffect,
          reason: `实时预览：电源「${focusPreview.label}」`,
        },
      };
    }
    return baseModel;
  }, [baseModel, focusPreview, settings]);

  const nvmeDrives = useMemo(
    () => mapping.filter((item) => item.transport === 'nvme' && !item.led),
    [mapping],
  );

  const allLeds = useMemo(() => {
    const list: PhysicalLedState[] = [model.power];
    if (model.network) list.push(model.network);
    list.push(...model.disks);
    return list;
  }, [model]);

  const activeSelection = useMemo(() => {
    if (!selectedId) return null;
    return allLeds.find((item) => item.id === selectedId) || null;
  }, [allLeds, selectedId]);

  const blinkingCount = useMemo(
    () =>
      allLeds.filter(
        (l) =>
          l.on &&
          (l.effect === 'blink-low' || l.effect === 'blink-mid' || l.effect === 'blink-high' || l.effect === 'locate'),
      ).length,
    [allLeds],
  );

  const litCount = useMemo(() => allLeds.filter((l) => l.on && l.effect !== 'off').length, [allLeds]);

  const handleLocate = async (led: PhysicalLedState) => {
    setLocatingLed(led.id);
    try {
      if (onLocateLed) await onLocateLed(led);
    } finally {
      window.setTimeout(() => {
        setLocatingLed((curr) => (curr === led.id ? null : curr));
      }, 2400);
    }
  };

  // Straight-on Orthographic Front Panel Geometry
  const is480t = model.chassis.form === '480t';
  const bayCount = model.disks.length;
  const cavityX = 52;
  const cavityW = 396;
  const innerPad = 14;
  const bayGap = bayCount >= 8 ? 6 : bayCount >= 6 ? 8 : 11;
  const usableW = cavityW - innerPad * 2;
  const bayW = (usableW - bayGap * (bayCount - 1)) / Math.max(1, bayCount);

  return (
    <article className="pro-card nas-stage-card">
      <div className="nas-stage-toolbar">
        <div className="pro-card-title">
          <i className="bi bi-hdd-rack-fill" aria-hidden="true" />
          <div>
            <span className="pro-kicker">FRONT PANEL DIGITAL TWIN</span>
            <h2>{model.chassis.modelLabel}</h2>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {focusPreview ? (
            <span className="el-tag is-success">
              <i className="bi bi-eye-fill" aria-hidden="true" />
              正在预览：{focusPreview.label}
            </span>
          ) : null}
          {model.nightActive ? (
            <span className="el-tag" style={{ borderColor: 'rgba(167,139,250,0.48)', background: 'rgba(167,139,250,0.16)', color: '#c4b5fd' }}>
              <i className="bi bi-moon-stars-fill" aria-hidden="true" />
              夜间降亮 {model.nightPercent}%
            </span>
          ) : null}
          <span className={`el-tag${blinkingCount > 0 ? '' : ' is-info'}`}>
            <i className="bi bi-lightbulb-fill" aria-hidden="true" />
            {litCount} 亮 · {blinkingCount} 闪烁
          </span>
          {!compact ? (
            <div className="nas-segmented" role="tablist" aria-label="实体机视图">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'front'}
                className={viewMode === 'front' ? 'active' : ''}
                onClick={() => setViewMode('front')}
              >
                <i className="bi bi-box" aria-hidden="true" />
                正面面板
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'thermal'}
                className={viewMode === 'thermal' ? 'active' : ''}
                onClick={() => setViewMode('thermal')}
              >
                <i className="bi bi-wind" aria-hidden="true" />
                风道透视
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <div className="nas-viewport">
        {viewMode === 'thermal' && !compact ? (
          <ThermalChassisView
            uid={uid}
            modelLabel={model.chassis.modelLabel}
            isAllFlash={is480t}
            bios={bios || null}
            hardware={hardware}
          />
        ) : is480t ? (
          /* Straight-on Front Panel for DXP480T Plus All-Flash */
          <svg
            viewBox="0 0 500 185"
            className="nas-svg-chassis"
            role="img"
            aria-label="UGREEN DXP480T Plus 正面面板实时灯效"
          >
            <defs>
              <linearGradient id={`${uid}-t480Frame`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#69758d" />
                <stop offset="48%" stopColor="#32394a" />
                <stop offset="100%" stopColor="#1b202c" />
              </linearGradient>
              <filter id={`${uid}-t480Glow`} x="-140%" y="-140%" width="380%" height="380%">
                <feGaussianBlur stdDeviation="6" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>
            <ellipse cx="250" cy="162" rx="196" ry="12" fill="rgba(0,0,0,0.45)" />
            <rect x="44" y="36" width="412" height="114" rx="20" fill={`url(#${uid}-t480Frame)`} stroke="#9aa8c2" strokeOpacity="0.4" strokeWidth="1.6" />
            <rect x="56" y="48" width="388" height="90" rx="13" fill="#121722" stroke="#2c3547" />
            <text x="250" y="84" textAnchor="middle" fill="#8192ae" fontSize="13" fontWeight="700" letterSpacing="2.4">
              UGREEN · DXP480T PLUS ALL-FLASH
            </text>
            <g className="nas-led-hit" onClick={() => onSelectId?.(selectedId === 'power' ? null : 'power')}>
              <g className={ledFxClass(model.power)}>
                <rect
                  x="195"
                  y="108"
                  width="110"
                  height="9"
                  rx="4.5"
                  fill={model.power.on ? model.power.color : '#2c3547'}
                  opacity={ledCoreOpacity(model.power)}
                  filter={model.power.on ? `url(#${uid}-t480Glow)` : undefined}
                />
              </g>
              <text x="250" y="130" textAnchor="middle" fill="#6f809c" fontSize="9.5" fontWeight="700">
                POWER STATUS LED
              </text>
            </g>
          </svg>
        ) : (
          /* Clean Straight-On Front Face Only — Symmetrical Industrial Titanium Panel */
          <svg
            viewBox="0 0 500 302"
            className="nas-svg-chassis"
            role="img"
            aria-label={`${model.chassis.modelLabel} 正面实体面板，点击任意盘位或底部指示灯查看详情`}
          >
            <defs>
              <linearGradient id={`${uid}-frameOuter`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#8592aa" />
                <stop offset="16%" stopColor="#525c70" />
                <stop offset="78%" stopColor="#2c3342" />
                <stop offset="100%" stopColor="#1b202b" />
              </linearGradient>
              <linearGradient id={`${uid}-faceInner`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#19202e" />
                <stop offset="100%" stopColor="#0f141e" />
              </linearGradient>
              <linearGradient id={`${uid}-bayMetal`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#cfd8e8" />
                <stop offset="18%" stopColor="#a3afc4" />
                <stop offset="74%" stopColor="#6f7b92" />
                <stop offset="100%" stopColor="#4c5568" />
              </linearGradient>
              <linearGradient id={`${uid}-bayMetalSelected`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#e8f4ff" />
                <stop offset="32%" stopColor="#9ecbff" />
                <stop offset="100%" stopColor="#409eff" />
              </linearGradient>
              <linearGradient id={`${uid}-bayLatch`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#262e3d" />
                <stop offset="100%" stopColor="#121722" />
              </linearGradient>
              <linearGradient id={`${uid}-chinBar`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#242c3b" />
                <stop offset="100%" stopColor="#131823" />
              </linearGradient>
              <filter id={`${uid}-ledGlow`} x="-140%" y="-140%" width="380%" height="380%">
                <feGaussianBlur stdDeviation="2.8" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
              <filter id={`${uid}-ledSpill`} x="-180%" y="-180%" width="460%" height="460%">
                <feGaussianBlur stdDeviation="5.5" />
              </filter>
            </defs>

            {/* Clean Ambient Desk Underglow Shadow */}
            <ellipse cx="250" cy="284" rx="204" ry="13" fill="rgba(0,0,0,0.48)" />
            <ellipse cx="250" cy="283" rx="156" ry="7" fill="rgba(64,158,255,0.16)" />

            {/* Symmetrical Rubber Feet */}
            <rect x="76" y="266" width="38" height="12" rx="4" fill="#10141d" />
            <rect x="386" y="266" width="38" height="12" rx="4" fill="#10141d" />

            {/* Straight-On Outer Anodized Aluminum Chassis Bezel */}
            <rect
              x="34"
              y="14"
              width="432"
              height="258"
              rx="24"
              fill={`url(#${uid}-frameOuter)`}
              stroke="#b7c4dc"
              strokeOpacity="0.42"
              strokeWidth="1.6"
            />
            {/* Top Machined Highlight Line */}
            <line x1="60" y1="16.5" x2="440" y2="16.5" stroke="#ffffff" strokeOpacity="0.28" strokeWidth="1.2" />

            {/* Recessed Front Panel */}
            <rect
              x="44"
              y="24"
              width="412"
              height="238"
              rx="17"
              fill={`url(#${uid}-faceInner)`}
              stroke="#0a0e16"
              strokeWidth="2"
            />

            {/* Drive Bay Cavity */}
            <rect
              x={cavityX}
              y="32"
              width={cavityW}
              height="168"
              rx="11"
              fill="#0a0e16"
              stroke="#2a354a"
              strokeWidth="1"
            />

            {/* Interactive Drive Bays (01 .. 0N) */}
            {model.disks.map((disk, idx) => {
              const x = cavityX + innerPad + idx * (bayW + bayGap);
              const y = 39;
              const h = 154;
              const cx = x + bayW / 2;
              const isSelected = selectedId === disk.id;
              const isActive = disk.on && disk.effect !== 'off';
              const isBlinking =
                disk.on &&
                (disk.effect === 'blink-low' ||
                  disk.effect === 'blink-mid' ||
                  disk.effect === 'blink-high' ||
                  disk.effect === 'locate');

              return (
                <g
                  key={disk.id}
                  className={`nas-bay-hit${isSelected ? ' is-selected' : ''}`}
                  transform={isSelected ? 'translate(0, -3)' : undefined}
                  onClick={() => onSelectId?.(isSelected ? null : disk.id)}
                >
                  <title>{`${disk.label}${disk.device ? ` (${disk.device})` : ''} · ${effectLabel(disk.effect)}`}</title>

                  {/* Satin Metallic Drive Door */}
                  <rect
                    x={x}
                    y={y}
                    width={bayW}
                    height={h - 40}
                    rx="7"
                    fill={isSelected ? `url(#${uid}-bayMetalSelected)` : `url(#${uid}-bayMetal)`}
                    stroke={isSelected ? '#409EFF' : '#3a455a'}
                    strokeWidth={isSelected ? 1.8 : 1}
                  />

                  {/* Top Dynamic Light Bar on Bay Face */}
                  <g className={isBlinking ? ledFxClass(disk) : undefined}>
                    <rect
                      x={x + 8}
                      y={y + 7}
                      width={bayW - 16}
                      height="4"
                      rx="2"
                      fill={isActive ? disk.color : '#2c3547'}
                      opacity={isActive ? ledCoreOpacity(disk) : 0.42}
                      filter={isActive ? `url(#${uid}-ledGlow)` : undefined}
                    />
                  </g>

                  {/* Bay Index Number */}
                  <text
                    x={cx}
                    y={y + 42}
                    textAnchor="middle"
                    fill={isSelected ? '#0b1a30' : '#161d29'}
                    fontSize={bayCount >= 8 ? 14 : bayCount >= 6 ? 16 : 21}
                    fontWeight="800"
                    fontFamily="var(--font-mono)"
                  >
                    {String(idx + 1).padStart(2, '0')}
                  </text>

                  {/* Subtle Device Tag or Throughput Pill inside Bay */}
                  {disk.throughputKbps && disk.throughputKbps > 0 ? (
                    <g>
                      <rect
                        x={x + 6}
                        y={y + 84}
                        width={bayW - 12}
                        height="20"
                        rx="5"
                        fill="rgba(11, 18, 30, 0.72)"
                      />
                      <text
                        x={cx}
                        y={y + 97.5}
                        textAnchor="middle"
                        fill="#79BBFF"
                        fontSize={bayCount >= 6 ? 8 : 9.5}
                        fontWeight="700"
                        fontFamily="var(--font-mono)"
                      >
                        {formatRate(disk.throughputKbps)}
                      </text>
                    </g>
                  ) : disk.device && bayCount <= 4 ? (
                    <text
                      x={cx}
                      y={y + 98}
                      textAnchor="middle"
                      fill={isSelected ? '#102440' : '#2c3648'}
                      fontSize="9.5"
                      fontWeight="700"
                      fontFamily="var(--font-mono)"
                    >
                      {disk.device.replace('/dev/', '')}
                    </text>
                  ) : null}

                  {/* Lower Dark Latch Handle + Lock Keyhole */}
                  <rect
                    x={x}
                    y={y + h - 37}
                    width={bayW}
                    height="37"
                    rx="6"
                    fill={`url(#${uid}-bayLatch)`}
                    stroke={isSelected ? '#409EFF' : '#2a3447'}
                    strokeWidth={isSelected ? 1.5 : 0.9}
                  />
                  <circle
                    cx={cx}
                    cy={y + h - 18.5}
                    r={bayCount >= 6 ? 5 : 6.5}
                    fill="#141a26"
                    stroke="#48556e"
                    strokeWidth="1.2"
                  />
                  <rect x={cx - 1} y={y + h - 21.5} width="2" height="6" rx="1" fill="#637391" />

                  {isSelected ? (
                    <rect
                      x={x - 2.5}
                      y={y - 2.5}
                      width={bayW + 5}
                      height={h + 5}
                      rx="9"
                      fill="none"
                      stroke="#409EFF"
                      strokeWidth="2"
                      strokeDasharray="6 3"
                    />
                  ) : null}
                </g>
              );
            })}

            {/* Lower Front Control Chin (Aligned LEDs + Power + Ports) */}
            <rect
              x={cavityX}
              y="208"
              width={cavityW}
              height="44"
              rx="10"
              fill={`url(#${uid}-chinBar)`}
              stroke="#354158"
              strokeOpacity="0.65"
            />

            {/* Power Button + LED (Left) */}
            <g className="nas-led-hit" onClick={() => onSelectId?.(selectedId === 'power' ? null : 'power')}>
              <title>{`电源指示灯 · ${model.power.reason}`}</title>
              <rect
                x="64"
                y="216"
                width="34"
                height="20"
                rx="6"
                fill="#0e141f"
                stroke={selectedId === 'power' ? '#409EFF' : '#4a5872'}
                strokeWidth={selectedId === 'power' ? 1.6 : 1}
              />
              <g className={ledFxClass(model.power)}>
                {model.power.on ? (
                  <circle
                    cx="81"
                    cy="226"
                    r="9"
                    fill={model.power.color}
                    opacity={ledGlowOpacity(model.power) * 0.36}
                    filter={`url(#${uid}-ledSpill)`}
                  />
                ) : null}
                <circle
                  cx="81"
                  cy="226"
                  r="4.2"
                  fill={model.power.on ? model.power.color : '#333f54'}
                  opacity={ledCoreOpacity(model.power)}
                  filter={model.power.on ? `url(#${uid}-ledGlow)` : undefined}
                />
                {model.power.on ? <circle cx="81" cy="226" r="1.5" fill="#ffffff" opacity="0.88" /> : null}
              </g>
              <text x="81" y="246" textAnchor="middle" fill="#6f82a0" fontSize="7.5" fontWeight="700">
                PWR
              </text>
            </g>

            {/* Network LED */}
            {model.network ? (
              <g className="nas-led-hit" onClick={() => onSelectId?.(selectedId === 'netdev' ? null : 'netdev')}>
                <title>{`网络指示灯 · ${model.network.reason}`}</title>
                <g className={ledFxClass(model.network)}>
                  {model.network.on ? (
                    <circle
                      cx="120"
                      cy="226"
                      r="8.5"
                      fill={model.network.color}
                      opacity={ledGlowOpacity(model.network) * 0.38}
                      filter={`url(#${uid}-ledSpill)`}
                    />
                  ) : null}
                  <rect
                    x="113"
                    y="223"
                    width="14"
                    height="6"
                    rx="3"
                    fill={model.network.on ? model.network.color : '#2c3547'}
                    opacity={ledCoreOpacity(model.network)}
                    stroke={selectedId === 'netdev' ? '#409EFF' : 'none'}
                    strokeWidth="1.4"
                    filter={model.network.on ? `url(#${uid}-ledGlow)` : undefined}
                  />
                  {model.network.on ? (
                    <rect x="116.5" y="224.8" width="7" height="2.4" rx="1.2" fill="#ffffff" opacity="0.86" />
                  ) : null}
                </g>
                <text x="120" y="246" textAnchor="middle" fill="#6f82a0" fontSize="7.5" fontWeight="700">
                  NET
                </text>
              </g>
            ) : null}

            {/* Disk 1..N Indicator LEDs — Spacious & Clearly Labeled D1..DN */}
            {model.disks.map((disk, idx) => {
              const startX = model.network ? 152 : 124;
              const maxSpan = 192;
              const step = bayCount > 1 ? Math.min(34, maxSpan / (bayCount - 1)) : 0;
              const cx = startX + idx * step;
              const isSelected = selectedId === disk.id;

              return (
                <g
                  key={`led-${disk.id}`}
                  className="nas-led-hit"
                  onClick={() => onSelectId?.(isSelected ? null : disk.id)}
                >
                  <title>{`${disk.label} 指示灯 · ${effectLabel(disk.effect)}`}</title>
                  <g className={ledFxClass(disk)}>
                    {disk.on ? (
                      <circle
                        cx={cx}
                        cy="226"
                        r="8.5"
                        fill={disk.color}
                        opacity={ledGlowOpacity(disk) * 0.38}
                        filter={`url(#${uid}-ledSpill)`}
                      />
                    ) : null}
                    <rect
                      x={cx - 6.5}
                      y="223"
                      width="13"
                      height="6"
                      rx="3"
                      fill={disk.on ? disk.color : '#2b3446'}
                      opacity={ledCoreOpacity(disk)}
                      stroke={isSelected ? '#409EFF' : 'none'}
                      strokeWidth="1.4"
                      filter={disk.on ? `url(#${uid}-ledGlow)` : undefined}
                    />
                    {disk.on ? (
                      <rect
                        x={cx - 3.2}
                        y="224.8"
                        width="6.4"
                        height="2.4"
                        rx="1.2"
                        fill="#ffffff"
                        opacity="0.86"
                      />
                    ) : null}
                  </g>
                  <text
                    x={cx}
                    y="246"
                    textAnchor="middle"
                    fill={isSelected ? '#79BBFF' : '#6f82a0'}
                    fontSize="7.5"
                    fontWeight="700"
                    fontFamily="var(--font-mono)"
                  >
                    D{idx + 1}
                  </text>
                </g>
              );
            })}

            {/* Right Front I/O Ports (SD + USB-C + USB 3.2 Blue) */}
            <rect x="352" y="224" width="26" height="4.5" rx="1.5" fill="#0b1019" stroke="#414d66" strokeWidth="0.8" />
            <rect x="386" y="223" width="14" height="6.5" rx="3" fill="#0b1019" stroke="#5c6b88" strokeWidth="0.9" />
            <rect x="408" y="221" width="26" height="10.5" rx="2.5" fill="#0c121e" stroke="#51607c" strokeWidth="1" />
            <rect x="411" y="223.8" width="20" height="4.2" rx="1" fill="#409EFF" opacity="0.9" />
            <text x="394" y="246" textAnchor="middle" fill="#5e708e" fontSize="7" fontWeight="700" letterSpacing="0.8">
              FRONT I/O
            </text>

            {/* Centered Bottom Model Engraving */}
            <text
              x="250"
              y="269"
              textAnchor="middle"
              fill="#8395b2"
              fontSize="8.5"
              fontWeight="700"
              letterSpacing="1.8"
            >
              {model.chassis.modelLabel.toUpperCase()}
            </text>
          </svg>
        )}
      </div>

      {/* Internal M.2 NVMe Cache Slots Strip (for drives without physical front LED) */}
      {nvmeDrives.length > 0 && !compact ? (
        <div className="nvme-strip" aria-label="内置 M.2 NVMe 缓存槽">
          <div className="nvme-strip-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, color: 'var(--text-secondary)' }}>
              <i className="bi bi-nvme-fill" style={{ color: 'var(--el-cyan)' }} />
              内置 M.2 NVMe 槽位（无实体灯 · 实时读写遥测）
            </span>
            <span className="el-tag is-info" style={{ padding: '1px 7px', fontSize: 10 }}>
              {nvmeDrives.length} 槽在线
            </span>
          </div>
          <div className="nvme-slots-grid">
            {nvmeDrives.map((nvme, idx) => {
              const total = (Number(nvme.read_kbps) || 0) + (Number(nvme.write_kbps) || 0);
              const isHot = total >= 128;
              return (
                <div key={`${nvme.device || 'nvme'}-${idx}`} className="nvme-slot-pill">
                  <span
                    className={`disk-led-dot ${isHot ? 'led-fx-blink-mid' : 'led-fx-steady'}`}
                    style={{
                      backgroundColor: isHot ? '#22d3ee' : '#409eff',
                      boxShadow: `0 0 8px ${isHot ? '#22d3ee' : '#409eff'}`,
                    }}
                  />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <strong style={{ display: 'block', fontSize: 12, fontFamily: 'var(--font-mono)' }}>
                      {nvme.slot_name || `M.2 #${idx + 1}`} · {(nvme.device || '').replace('/dev/', '')}
                    </strong>
                    <small style={{ fontSize: 10.5, fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                      R {formatRate(nvme.read_kbps)} · W {formatRate(nvme.write_kbps)}
                    </small>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Interactive Bay / LED Inspector Drawer */}
      {activeSelection ? (
        <div className="nas-inspector" role="region" aria-label="所选指示灯详情">
          <div className="nas-inspector-head">
            <div className="nas-inspector-title">
              <span
                className={`nas-live-lamp ${ledFxClass(activeSelection)}`}
                style={{
                  backgroundColor: activeSelection.on ? activeSelection.color : '#3a4659',
                  color: activeSelection.on ? activeSelection.color : 'transparent',
                }}
              />
              <div>
                <strong style={{ fontSize: 14 }}>
                  {activeSelection.label}
                  {activeSelection.device ? ` · ${activeSelection.device}` : ''}
                </strong>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{activeSelection.reason}</div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {onLocateLed && !model.isSimulating ? (
                <button
                  type="button"
                  className="el-btn el-btn-primary el-btn-sm"
                  disabled={locatingLed === activeSelection.id}
                  onClick={() => void handleLocate(activeSelection)}
                >
                  <i className="bi bi-broadcast" aria-hidden="true" />
                  {locatingLed === activeSelection.id ? '定位闪烁中…' : '实机闪烁定位'}
                </button>
              ) : null}
              {onGoLighting ? (
                <button type="button" className="el-btn el-btn-sm" onClick={onGoLighting}>
                  <i className="bi bi-palette" aria-hidden="true" />
                  调整配色
                </button>
              ) : null}
              <button
                type="button"
                className="el-btn el-btn-sm"
                aria-label="关闭指示灯详情"
                onClick={() => onSelectId?.(null)}
              >
                <i className="bi bi-x-lg" aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="nas-inspector-metrics">
            <div className="nas-inspector-kv">
              <small>灯效状态</small>
              <strong>{effectLabel(activeSelection.effect)}</strong>
            </div>
            <div className="nas-inspector-kv">
              <small>RGB 色值</small>
              <strong style={{ color: activeSelection.on ? activeSelection.color : undefined }}>
                {activeSelection.on ? activeSelection.color.toUpperCase() : 'OFF'}
              </strong>
            </div>
            <div className="nas-inspector-kv">
              <small>亮度级别</small>
              <strong>{activeSelection.brightness} / 255</strong>
            </div>
            {activeSelection.bayIndex ? (
              <div className="nas-inspector-kv">
                <small>硬盘状态</small>
                <strong>{DISK_STATE_LABELS[activeSelection.stateKey || ''] || activeSelection.stateKey || '—'}</strong>
              </div>
            ) : null}
            {activeSelection.readKbps !== undefined ? (
              <div className="nas-inspector-kv is-wide">
                <small>实时磁盘读写吞吐</small>
                <strong>
                  读取 {formatRate(activeSelection.readKbps)} · 写入 {formatRate(activeSelection.writeKbps)}
                </strong>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div style={{ textAlign: 'center', fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
          <i className="bi bi-hand-index-thumb" style={{ color: 'var(--el-primary)', marginRight: 6 }} />
          点击正面任意盘位、电源键或底部 D1–D{bayCount} 指示灯，查看闪烁原因或触发硬件定位
        </div>
      )}

      {!forcedSimulation ? (
        <div className="nas-sim-bar">
          <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <i className="bi bi-magic" style={{ color: 'var(--el-primary)' }} />
            {model.isSimulating ? '正在演示预览（不改动实体机）' : '灯效演练'}
          </span>
          <div className="nas-sim-pills">
            {SIM_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`nas-sim-pill${simulation === opt.id ? ' active' : ''}`}
                onClick={() => setSimulation(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </article>
  );
}
