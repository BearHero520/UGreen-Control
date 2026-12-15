import { useMemo, useState } from 'react';
import { formatRate, type IniData } from '../lib/ini';
import {
  buildPhysicalLeds,
  effectLabel,
  resolveLedCapability,
  type LedControlCapability,
  type PhysicalLedState,
} from '../lib/ledPhysics';
import { ElSelect, type ElSelectOption } from './ElSelect';
import { FanTurbineCard, type FanChannelVisual } from './FanVisualPanel';
import { NasHardwareTwin } from './NasHardwareTwin';
import { NetSparkline, type NetSamplePoint } from './NetSparkline';

export type StatusData = {
  daemon?: string;
  mode?: string;
  night_mode?: string;
  night_active?: boolean;
  night_brightness_percent?: number;
  network?: string;
  network_label?: string;
  net_rx_kbps?: number;
  net_tx_kbps?: number;
  net_domestic?: number;
  net_overseas?: number;
  led_status?: string;
};

export type MappingItem = {
  device?: string;
  led?: string;
  transport?: string;
  slot_name?: string;
  mapping_source?: string;
  state?: string;
  read_kbps?: number;
  write_kbps?: number;
};

const mappingSourceLabels: Record<string, string> = {
  'verified-topology': '物理拓扑',
  'compat-fallback': '兼容顺序',
  'saved-auto': '缓存映射',
  'manual-position': '手动槽位',
  'manual-disk': '手动序列号',
};

export function mappingSourceLabel(source?: string) {
  return source ? mappingSourceLabels[source] || '' : '';
}

export function diskLedLabel(item: MappingItem) {
  if (item.led) return item.transport === 'u2' ? `${item.led} · U.2` : item.led;
  return item.transport === 'nvme' ? '无独立灯' : '未映射';
}

export function sortMappingItems(items: MappingItem[]) {
  const diskNumber = (led?: string) => {
    const match = /^disk(\d+)$/.exec(led || '');
    return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
  };
  return [...items].sort((a, b) => {
    const numA = diskNumber(a.led);
    const numB = diskNumber(b.led);
    if (numA !== numB) return numA - numB;
    if (Boolean(a.led) !== Boolean(b.led)) return a.led ? -1 : 1;
    if ((a.transport === 'nvme') !== (b.transport === 'nvme')) return a.transport === 'nvme' ? -1 : 1;
    return String(a.device || '').localeCompare(String(b.device || ''), undefined, { numeric: true });
  });
}

const networkLabels: Record<string, string> = { disconnected: '断网', connected: '联网', vpn: '外网' };
const diskStateLabels: Record<string, string> = {
  active: '活动',
  idle: '空闲',
  standby: '休眠',
  deep_sleep: '深度睡眠',
  offline: '离线',
  unknown: '未知',
  error: '异常',
  '?': '未知',
};

function formatUptime(value: unknown) {
  const total = Math.max(0, Math.floor(Number(value) || 0));
  if (!total) return '—';
  const hours = total / 3600;
  if (hours >= 48) {
    const days = Math.floor(total / 86400);
    const remHours = Math.floor((total % 86400) / 3600);
    return `${days}天 ${remHours}小时`;
  }
  return `${hours.toFixed(1)} 小时`;
}

function formatMem(usedMb: unknown, totalMb: unknown) {
  const total = Number(totalMb) || 0;
  const used = Number(usedMb) || 0;
  if (!total) return '—';
  const freeGb = Math.max(0, (total - used) / 1024);
  return `可用 ${freeGb.toFixed(2)} GB`;
}

function clampPct(value: number) {
  return Math.max(0, Math.min(100, Math.round(value)));
}

const LED_MODE_OPTIONS: ElSelectOption[] = [
  { value: 'smart', label: '智能模式', description: '按硬盘与网络实时活动动态配色与闪烁', icon: 'bi-stars', badge: '推荐' },
  { value: 'on', label: '开启全部', description: '所有可用指示灯保持常亮', icon: 'bi-brightness-high-fill' },
  { value: 'off', label: '关闭全部', description: '夜间熄灭所有指示灯', icon: 'bi-power' },
];

const POWER26_MODE_OPTIONS: ElSelectOption[] = [
  { value: 'on', label: '开启电源灯', description: '按 480T 电源灯设置常亮或闪烁', icon: 'bi-brightness-high-fill', badge: '480T' },
  { value: 'off', label: '关闭电源灯', description: '熄灭前置电源指示灯', icon: 'bi-power' },
];

const FAN_MODE_OPTIONS: ElSelectOption[] = [
  { value: 'auto', label: '自动温控', description: '按 CPU / HDD / NVMe 温度曲线动态调速', icon: 'bi-cpu-fill', badge: '智能' },
  { value: 'quiet', label: '静音巡航', description: '低噪固定转速（约 40% PWM）', icon: 'bi-volume-mute-fill' },
  { value: 'balanced', label: '均衡散热', description: '中等风量固定转速（约 65% PWM）', icon: 'bi-wind' },
  { value: 'full', label: '全速强冷', description: '最高允许 PWM 强力排风降温', icon: 'bi-lightning-charge-fill' },
];

export function OverviewPage({
  hidden,
  status,
  mapping,
  settings,
  hardware,
  bios,
  ledCapability,
  currentMode,
  netHistory,
  onModeChange,
  onNightModeChange,
  onQuickFanMode,
  onApplyFanPwm,
  onDevices,
  onLighting,
  onBios,
  onLocateLed,
}: {
  hidden: boolean;
  status: StatusData | null;
  mapping: MappingItem[];
  settings: IniData;
  hardware: Record<string, unknown>;
  bios: Record<string, unknown> | null;
  ledCapability?: LedControlCapability;
  currentMode: string;
  netHistory: NetSamplePoint[];
  onModeChange: (mode: string) => void;
  onNightModeChange: (mode: 'off' | 'on' | 'schedule') => Promise<void>;
  onQuickFanMode: (mode: 'auto' | 'quiet' | 'balanced' | 'full') => Promise<void>;
  onApplyFanPwm: (channel: 'cpu' | 'sys' | 'all', pwm: number) => Promise<void>;
  onDevices: () => void;
  onLighting: () => void;
  onBios: () => void;
  onLocateLed: (led: PhysicalLedState) => Promise<void>;
}) {
  const [selectedLedId, setSelectedLedId] = useState<string | null>(null);
  const [mobileSheetLedId, setMobileSheetLedId] = useState<string | null>(null);
  const [fanBusy, setFanBusy] = useState(false);
  const [nightBusy, setNightBusy] = useState(false);

  const running = status?.daemon === 'running';
  const ledCap = useMemo(
    () => ledCapability ?? resolveLedCapability(hardware),
    [ledCapability, hardware],
  );
  const orderedMapping = useMemo(() => sortMappingItems(mapping), [mapping]);
  const liveLeds = useMemo(
    () => buildPhysicalLeds({ status, mapping, settings, hardware }),
    [status, mapping, settings, hardware],
  );

  const network = status?.network_label || networkLabels[status?.network || ''] || status?.network || '检测中';
  const telemetry = ((bios?.telemetry || {}) as Record<string, unknown>);
  const sysCpuTemp = Number(hardware.system_cpu_temp_c);
  const biosCpuTemp = Number(telemetry.cpu);
  const cpuTemp =
    Number.isFinite(sysCpuTemp) && sysCpuTemp > 0
      ? sysCpuTemp
      : Number.isFinite(biosCpuTemp) && biosCpuTemp > 0
        ? biosCpuTemp
        : 0;
  const cpuTempPct = clampPct(cpuTemp);
  const memPct = clampPct(Number(hardware.system_memory_percent) || 0);
  const load1 = Number(hardware.system_load_1) || 0;
  const cpuThreads = Math.max(1, Number(hardware.system_cpu_threads) || 4);
  const loadPct = clampPct((load1 / cpuThreads) * 100);

  const biosSupported = Boolean(bios?.supported);
  const fanCurve = ((bios?.fan_curve || {}) as Record<string, unknown>);
  const cpuRpm = Number(telemetry.cpuRpm ?? bios?.cpu_rpm);
  const sysRpm = Number(telemetry.sysRpm ?? bios?.sys_rpm);
  const sys2Rpm = Number(telemetry.sys2Rpm ?? bios?.sys2_rpm);
  const cpuPwm = Number(bios?.cpu_pwm);
  const sysPwm = Number(bios?.sys_pwm);
  const maxPwm = Math.min(255, Number(bios?.max_pwm) || 255);

  const fanModeBadge = fanCurve.running
    ? '自动温控'
    : bios?.sys_manual || bios?.cpu_manual
      ? '手动固定'
      : '系统自动';

  const currentFanQuickValue = useMemo(() => {
    if (fanCurve.running || (!bios?.sys_manual && !bios?.cpu_manual)) return 'auto';
    const refPwm = Number.isFinite(sysPwm) && sysPwm > 0 ? sysPwm : cpuPwm;
    const ratio = refPwm / maxPwm;
    if (ratio >= 0.9) return 'full';
    if (ratio >= 0.55) return 'balanced';
    return 'quiet';
  }, [fanCurve.running, bios?.sys_manual, bios?.cpu_manual, sysPwm, cpuPwm, maxPwm]);

  const visualFans = useMemo<FanChannelVisual[]>(() => {
    const minPwm = Math.max(40, Number(bios?.min_pwm) || 40);
    const tunable = Boolean(bios?.available);
    const sysChannel = bios?.fan_write_target === 'all' ? 'all' : 'sys';
    const list: FanChannelVisual[] = [];
    if (bios?.cpu_fan_present !== false) {
      list.push({
        id: 'cpu-fan',
        channel: 'cpu',
        label: 'CPU 风扇',
        subtitle: cpuTemp > 0 ? `CPU ${cpuTemp.toFixed(1)}°C` : '核心散热',
        rpm: cpuRpm,
        pwm: cpuPwm,
        minPwm,
        maxPwm,
        tone: 'amber',
        modeLabel: fanModeBadge,
        tunable,
      });
    }
    list.push({
      id: 'sys-fan',
      channel: sysChannel,
      label: '系统风扇',
      subtitle:
        Number(telemetry.hdd) > 0
          ? `盘位 ${Math.round(Number(telemetry.hdd))}°C`
          : Number(telemetry.ssd) > 0
            ? `NVMe ${Math.round(Number(telemetry.ssd))}°C`
            : '机箱风道',
      rpm: sysRpm,
      pwm: sysPwm,
      minPwm,
      maxPwm,
      tone: 'blue',
      modeLabel: fanModeBadge,
      tunable,
    });
    if (Number.isFinite(sys2Rpm) && sys2Rpm >= 0) {
      list.push({
        id: 'sys2-fan',
        channel: sysChannel,
        label: '系统风扇 2',
        subtitle: Number(telemetry.ssd) > 0 ? `NVMe ${Math.round(Number(telemetry.ssd))}°C` : '辅助风道',
        rpm: sys2Rpm,
        pwm: sysPwm,
        minPwm,
        maxPwm,
        tone: 'blue',
        modeLabel: fanModeBadge,
        tunable,
      });
    }
    return list;
  }, [bios?.available, bios?.cpu_fan_present, bios?.fan_write_target, bios?.min_pwm, cpuTemp, cpuRpm, cpuPwm, sysRpm, sysPwm, sys2Rpm, maxPwm, fanModeBadge, telemetry.hdd, telemetry.ssd]);

  const mobileSheetLed = useMemo(() => {
    if (!mobileSheetLedId) return null;
    return [liveLeds.power, ...(liveLeds.network ? [liveLeds.network] : []), ...liveLeds.disks].find(
      (item) => item.id === mobileSheetLedId,
    ) || null;
  }, [liveLeds, mobileSheetLedId]);

  const diskBlinkOn = settings.activity?.disk_blink === 'true';
  const netBlinkOn = settings.activity?.network_blink === 'true';

  return (
    <section className="pro-view" hidden={hidden} aria-label="系统概览">
      <div className="cockpit-grid">
        {/* LEFT COLUMN: Physical NAS Digital Twin + 2x3 System Telemetry Cards */}
        <div className="cockpit-left">
          <NasHardwareTwin
            status={status}
            mapping={mapping}
            settings={settings}
            hardware={hardware}
            bios={bios}
            selectedId={selectedLedId}
            onSelectId={setSelectedLedId}
            onLocateLed={onLocateLed}
            onGoLighting={onLighting}
          />

          <div className="sys-metrics-grid" aria-label="系统核心指标">
            <div className="sys-metric-tile">
              <div className="sys-metric-top">
                <span className="sys-metric-icon is-cyan">
                  <i className="bi bi-clock-history" aria-hidden="true" />
                </span>
                <div className="sys-metric-copy">
                  <small>运行时间</small>
                  <strong>{formatUptime(hardware.system_uptime_seconds)}</strong>
                </div>
              </div>
            </div>

            <div className="sys-metric-tile">
              <div className="sys-metric-top">
                <span className="sys-metric-icon">
                  <i className="bi bi-pc-display-horizontal" aria-hidden="true" />
                </span>
                <div className="sys-metric-copy">
                  <small>设备名称</small>
                  <strong title={String(hardware.system_hostname || hardware.product_name || 'UGREEN NAS')}>
                    {String(hardware.system_hostname || hardware.product_name || 'UGREEN NAS')}
                  </strong>
                </div>
              </div>
            </div>

            <div className="sys-metric-tile">
              <div className="sys-metric-top">
                <span className="sys-metric-icon is-cyan">
                  <i className="bi bi-hdd-network" aria-hidden="true" />
                </span>
                <div className="sys-metric-copy">
                  <small>系统版本</small>
                  <strong title={String(hardware.system_os || hardware.kernel || 'fnOS')}>
                    {String(hardware.system_os || hardware.kernel || 'fnOS')}
                  </strong>
                </div>
              </div>
            </div>

            <div className="sys-metric-tile">
              <div className="sys-metric-top">
                <span
                  className={`sys-metric-icon ${cpuTemp >= 75 ? 'is-danger' : cpuTemp >= 60 ? 'is-warn' : ''}`}
                >
                  <i className="bi bi-thermometer-half" aria-hidden="true" />
                </span>
                <div className="sys-metric-copy">
                  <small>CPU 温度</small>
                  <strong>{cpuTemp > 0 ? `${cpuTemp.toFixed(1)} °C` : '—'}</strong>
                </div>
              </div>
              <div className="pro-progress-track">
                <div
                  className={`pro-progress-fill ${cpuTemp >= 75 ? 'is-danger' : cpuTemp >= 60 ? 'is-warning' : ''}`}
                  style={{ width: `${Math.max(8, cpuTempPct)}%` }}
                />
              </div>
            </div>

            <div className="sys-metric-tile">
              <div className="sys-metric-top">
                <span className="sys-metric-icon is-green">
                  <i className="bi bi-memory" aria-hidden="true" />
                </span>
                <div className="sys-metric-copy">
                  <small>内存状态</small>
                  <strong>
                    {formatMem(hardware.system_memory_used_mb, hardware.system_memory_total_mb)}
                  </strong>
                </div>
              </div>
              <div className="pro-progress-track">
                <div className="pro-progress-fill is-success" style={{ width: `${Math.max(10, memPct)}%` }} />
              </div>
            </div>

            <div className="sys-metric-tile">
              <div className="sys-metric-top">
                <span className="sys-metric-icon">
                  <i className="bi bi-speedometer2" aria-hidden="true" />
                </span>
                <div className="sys-metric-copy">
                  <small>系统负载 / 盘位</small>
                  <strong>
                    {load1.toFixed(2)} · {mapping.filter((item) => item.led).length} 盘位
                  </strong>
                </div>
              </div>
              <div className="pro-progress-track">
                <div className="pro-progress-fill" style={{ width: `${Math.max(12, loadPct)}%` }} />
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: Live Controls + Spinning Fans + Network + Interactive Disks */}
        <div className="cockpit-right">
          {/* Running & Control Card (Mirrors top-right of reference screenshot) */}
          <article className="pro-card">
            <div className="pro-card-header">
              <div className="pro-card-title">
                <i className="bi bi-sliders" aria-hidden="true" />
                <div>
                  <span className="pro-kicker">RUNTIME &amp; CONTROL</span>
                  <h2>运行与控制</h2>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <span className={`el-tag${running ? ' is-success' : ' is-danger'}`}>
                  <span className={`pro-pulse-dot${running ? ' online' : ' offline'}`} />
                  {status ? (running ? '灯控守护在线' : '守护已停止') : '连接中'}
                </span>
                {ledCap.available ? (
                  <button type="button" className="el-btn el-btn-sm" onClick={onLighting}>
                    <i className={`bi ${ledCap.power26 ? 'bi-lightning-charge-fill' : 'bi-palette2'}`} aria-hidden="true" />
                    {ledCap.power26 ? '电源灯设置' : '灯光方案'}
                  </button>
                ) : null}
              </div>
            </div>

            <div className="quick-control-stack">
              <div className="control-dropdown-row">
                {ledCap.supportsThreeModes ? (
                  <div className="control-field-box">
                    <label htmlFor="proQuickLedMode">
                      <i className="bi bi-stars" aria-hidden="true" />
                      灯光运行模式
                    </label>
                    <ElSelect
                      id="proQuickLedMode"
                      ariaLabel="灯光运行模式"
                      value={currentMode}
                      options={LED_MODE_OPTIONS}
                      onChange={(next) => onModeChange(next)}
                    />
                  </div>
                ) : ledCap.available && ledCap.power26 ? (
                  <div className="control-field-box">
                    <label htmlFor="proQuickPower26Mode">
                      <i className="bi bi-lightning-charge-fill" aria-hidden="true" />
                      电源灯开关（480T 专用）
                    </label>
                    <ElSelect
                      id="proQuickPower26Mode"
                      ariaLabel="电源灯开关"
                      value={currentMode === 'off' ? 'off' : 'on'}
                      options={POWER26_MODE_OPTIONS}
                      onChange={(next) => onModeChange(next)}
                    />
                  </div>
                ) : (
                  <div className="control-field-box">
                    <label>
                      <i className="bi bi-lightbulb-off" aria-hidden="true" />
                      LED 控制状态
                    </label>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 40, flexWrap: 'wrap' }}>
                      <span className="el-tag is-info">当前机型无可用 LED 控制后端</span>
                      <button type="button" className="el-btn el-btn-text el-btn-sm" onClick={onDevices}>
                        硬件诊断 <i className="bi bi-chevron-right" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}

                {biosSupported ? (
                  <div className="control-field-box">
                    <label htmlFor="proQuickFanMode">
                      <i className="bi bi-fan" aria-hidden="true" />
                      风扇控制模式
                    </label>
                    <ElSelect
                      id="proQuickFanMode"
                      ariaLabel="风扇控制模式"
                      value={currentFanQuickValue}
                      disabled={fanBusy}
                      options={FAN_MODE_OPTIONS}
                      onChange={(next) => {
                        setFanBusy(true);
                        void onQuickFanMode(next as 'auto' | 'quiet' | 'balanced' | 'full').finally(() => setFanBusy(false));
                      }}
                    />
                  </div>
                ) : ledCap.supportsActivityPage ? (
                  <div className="control-field-box">
                    <label>
                      <i className="bi bi-activity" aria-hidden="true" />
                      活动闪烁触发状态
                    </label>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', minHeight: 40 }}>
                      {ledCap.hasDiskLeds ? (
                        <span className={`el-tag${diskBlinkOn ? '' : ' is-info'}`}>
                          <i className="bi bi-hdd-fill" aria-hidden="true" />
                          硬盘闪动：{diskBlinkOn ? '已开启' : '未开启'}
                        </span>
                      ) : null}
                      {ledCap.hasNetworkLed ? (
                        <span className={`el-tag${netBlinkOn ? '' : ' is-info'}`}>
                          <i className="bi bi-wifi" aria-hidden="true" />
                          网络闪动：{netBlinkOn ? '已开启' : '未开启'}
                        </span>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Quick Night Dimming Strip — only shown when hardware supports brightness scaling */}
              {ledCap.supportsNightDimming ? (
                <div
                  className="control-field-box"
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <span
                      className="sys-metric-icon"
                      style={{
                        width: 34,
                        height: 34,
                        background: liveLeds.nightActive ? 'rgba(167,139,250,0.2)' : 'var(--el-primary-soft)',
                        color: liveLeds.nightActive ? '#a78bfa' : 'var(--el-primary)',
                      }}
                    >
                      <i className="bi bi-moon-stars-fill" aria-hidden="true" />
                    </span>
                    <div>
                      <strong style={{ display: 'block', fontSize: 13 }}>
                        灯光夜间模式
                        {liveLeds.nightActive ? (
                          <span className="el-tag" style={{ marginLeft: 8, padding: '1px 7px', fontSize: 10.5 }}>
                            亮度 {liveLeds.nightPercent}%
                          </span>
                        ) : null}
                      </strong>
                      <small style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                        {liveLeds.nightMode === 'schedule'
                          ? `定时降亮（${settings.night?.start || '22:00'}–${settings.night?.end || '07:00'}）`
                          : liveLeds.nightMode === 'on'
                            ? `已强制降低全部灯位亮度至 ${liveLeds.nightPercent}%`
                            : '开启后自动降低全部 LED 亮度，柔和不刺眼'}
                      </small>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <div className="nas-segmented" role="group" aria-label="灯光夜间三态模式">
                      {(
                        [
                          ['off', '关闭'],
                          ['schedule', '定时'],
                          ['on', '立即低亮'],
                        ] as const
                      ).map(([modeVal, label]) => (
                        <button
                          key={modeVal}
                          type="button"
                          disabled={nightBusy}
                          aria-pressed={liveLeds.nightMode === modeVal}
                          className={liveLeds.nightMode === modeVal ? 'active' : ''}
                          onClick={() => {
                            if (liveLeds.nightMode === modeVal) return;
                            setNightBusy(true);
                            void onNightModeChange(modeVal).finally(() => setNightBusy(false));
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <button type="button" className="el-btn el-btn-text el-btn-sm" onClick={onLighting}>
                      比例/时段 <i className="bi bi-chevron-right" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ) : null}

              {/* Interactive Visual Fan Turbine Panel */}
              {biosSupported ? (
                <div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: 10,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 12.5,
                        fontWeight: 650,
                        color: 'var(--text-regular)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <i className="bi bi-fan" style={{ color: 'var(--el-primary)' }} />
                      实时涡轮风扇可视化 · {fanModeBadge}
                    </span>
                    <button type="button" className="el-btn el-btn-text el-btn-sm" onClick={onBios}>
                      自定义温控曲线 <i className="bi bi-chevron-right" aria-hidden="true" />
                    </button>
                  </div>
                  <div className="fan-visual-grid">
                    {visualFans.map((fan) => (
                      <FanTurbineCard key={fan.id} fan={fan} onApplyPwm={onApplyFanPwm} />
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </article>

          {/* Network Telemetry Card */}
          <article className="pro-card">
            <div className="pro-card-header">
              <div className="pro-card-title">
                <i className="bi bi-broadcast" aria-hidden="true" />
                <div>
                  <span className="pro-kicker">LIVE NETWORK TELEMETRY</span>
                  <h2>网络吞吐与指示灯</h2>
                </div>
              </div>
              {liveLeds.network ? (
                <button
                  type="button"
                  className="el-tag"
                  style={{ cursor: 'pointer' }}
                  onClick={() => setSelectedLedId(selectedLedId === 'netdev' ? null : 'netdev')}
                >
                  <span
                    className={`disk-led-dot ${liveLeds.network.on ? `led-fx-${liveLeds.network.effect}` : 'led-fx-off'}`}
                    style={{
                      backgroundColor: liveLeds.network.on ? liveLeds.network.color : '#475569',
                      boxShadow: liveLeds.network.on ? `0 0 8px ${liveLeds.network.color}` : 'none',
                    }}
                  />
                  {network} · {effectLabel(liveLeds.network.effect)}
                </button>
              ) : (
                <span className="el-tag is-info">{network}</span>
              )}
            </div>

            <div className="net-flow-grid">
              <div className="net-flow-box">
                <span className="net-flow-icon down">
                  <i className="bi bi-arrow-down-circle-fill" aria-hidden="true" />
                </span>
                <div>
                  <small>实时下载</small>
                  <strong>{formatRate(status?.net_rx_kbps)}</strong>
                </div>
              </div>
              <div className="net-flow-box">
                <span className="net-flow-icon up">
                  <i className="bi bi-arrow-up-circle-fill" aria-hidden="true" />
                </span>
                <div>
                  <small>实时上传</small>
                  <strong>{formatRate(status?.net_tx_kbps)}</strong>
                </div>
              </div>
            </div>

            <NetSparkline samples={netHistory} />

            <div className="net-reach-row">
              <span>
                国内网络：
                <strong style={{ color: Number(status?.net_domestic) ? 'var(--el-success)' : 'var(--text-secondary)' }}>
                  {status ? (Number(status.net_domestic) ? '可达' : '不可达') : '检测中'}
                </strong>
                {' · '}外网探测：
                <strong style={{ color: Number(status?.net_overseas) ? 'var(--el-primary-light-3)' : 'var(--text-secondary)' }}>
                  {status ? (Number(status.net_overseas) ? '可达' : '不可达') : '检测中'}
                </strong>
              </span>
              <span style={{ fontSize: 11.5 }}>每 10 秒自动同步</span>
            </div>
          </article>

          {/* Interactive Drive & LED Activity Cards (Mirrors bottom-right of reference screenshot) */}
          <article className="pro-card">
            <div className="pro-card-header">
              <div className="pro-card-title">
                <i className="bi bi-device-hdd-fill" aria-hidden="true" />
                <div>
                  <span className="pro-kicker">STORAGE &amp; LED SYNC</span>
                  <h2>硬盘与盘位指示灯</h2>
                </div>
              </div>
              <button type="button" className="el-btn el-btn-text el-btn-sm" onClick={onDevices}>
                映射与高级管理 <i className="bi bi-chevron-right" aria-hidden="true" />
              </button>
            </div>

            {orderedMapping.length > 0 ? (
              <div className="disk-cards-grid">
                {orderedMapping.map((item, idx) => {
                  const ledObj = liveLeds.disks.find((d) => d.id === item.led);
                  const ledId = ledObj?.id || item.led || `unmapped-${idx}`;
                  const isSelected = selectedLedId === ledId;
                  const stateKey = String(item.state || 'unknown');
                  const totalKbps = (Number(item.read_kbps) || 0) + (Number(item.write_kbps) || 0);
                  const activityPct = totalKbps > 0 ? Math.min(100, Math.max(18, Math.log10(totalKbps + 10) * 22)) : stateKey === 'active' ? 40 : 12;
                  const strokeDash = 113.1;
                  const dashOffset = strokeDash * (1 - activityPct / 100);
                  const ringColor = ledObj?.on ? ledObj.color : '#409EFF';

                  return (
                    <button
                      key={`${item.device || 'disk'}-${idx}`}
                      type="button"
                      className={`disk-ring-card${isSelected ? ' is-selected' : ''}`}
                      onClick={() => {
                        if (ledObj) {
                          setSelectedLedId(isSelected ? null : ledObj.id);
                          if (window.innerWidth <= 767) {
                            setMobileSheetLedId(ledObj.id);
                          }
                        }
                      }}
                    >
                      <div className="disk-gauge">
                        <svg viewBox="0 0 44 44" aria-hidden="true">
                          <circle cx="22" cy="22" r="18" fill="none" stroke="rgba(124,144,173,0.22)" strokeWidth="3.2" />
                          <circle
                            cx="22"
                            cy="22"
                            r="18"
                            fill="none"
                            stroke={ringColor}
                            strokeWidth="3.2"
                            strokeLinecap="round"
                            strokeDasharray={strokeDash}
                            strokeDashoffset={dashOffset}
                            style={{ transition: 'stroke-dashoffset 450ms ease, stroke 250ms ease' }}
                          />
                        </svg>
                        <div className="disk-gauge-center">
                          <span
                            className={`disk-led-dot ${ledObj ? (ledObj.on ? `led-fx-${ledObj.effect}` : 'led-fx-off') : ''}`}
                            style={{
                              backgroundColor: ledObj?.on ? ledObj.color : '#475569',
                              boxShadow: ledObj?.on ? `0 0 10px ${ledObj.color}` : 'none',
                            }}
                          />
                        </div>
                      </div>

                      <div className="disk-card-copy">
                        <div className="disk-card-head">
                          <strong>{item.device || '—'}</strong>
                          <span className={`el-tag ${stateKey === 'active' ? 'is-success' : stateKey === 'offline' ? 'is-danger' : 'is-info'}`} style={{ padding: '1px 7px', fontSize: 10.5 }}>
                            {diskLedLabel(item)}
                          </span>
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                          {diskStateLabels[stateKey] || stateKey}
                          {ledObj ? ` · ${effectLabel(ledObj.effect)}` : ''}
                        </div>
                        <div className="disk-card-io">
                          <span>R {formatRate(item.read_kbps)}</span>
                          <span>W {formatRate(item.write_kbps)}</span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="pro-alert-banner">
                <i className="bi bi-hdd" aria-hidden="true" />
                <span>暂未检测到已映射硬盘。可点击实体机上方“智能混态预览”体验实时闪烁效果，或前往“设备与高级”重新检测盘位映射。</span>
              </div>
            )}
          </article>
        </div>
      </div>

      {/* Mobile Bottom Sheet Inspector when tapping a disk card on phones */}
      {mobileSheetLed ? (
        <div
          className="pro-mobile-sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="移动端盘位详情抽屉"
          onClick={() => setMobileSheetLedId(null)}
        >
          <div className="pro-mobile-sheet" onClick={(event) => event.stopPropagation()}>
            <div className="pro-mobile-sheet-handle" />
            <div className="nas-inspector-head" style={{ marginBottom: 12 }}>
              <div className="nas-inspector-title">
                <span
                  className={`nas-live-lamp ${mobileSheetLed.on ? `led-fx-${mobileSheetLed.effect}` : 'led-fx-off'}`}
                  style={{
                    backgroundColor: mobileSheetLed.on ? mobileSheetLed.color : '#3a4659',
                    color: mobileSheetLed.on ? mobileSheetLed.color : 'transparent',
                  }}
                />
                <div>
                  <strong style={{ fontSize: 15 }}>
                    {mobileSheetLed.label}
                    {mobileSheetLed.device ? ` · ${mobileSheetLed.device}` : ''}
                  </strong>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{mobileSheetLed.reason}</div>
                </div>
              </div>
              <button
                type="button"
                className="el-btn el-btn-sm"
                aria-label="关闭抽屉"
                onClick={() => setMobileSheetLedId(null)}
              >
                <i className="bi bi-x-lg" />
              </button>
            </div>
            <div className="nas-inspector-metrics" style={{ marginBottom: 14 }}>
              <div className="nas-inspector-kv">
                <small>灯效状态</small>
                <strong>{effectLabel(mobileSheetLed.effect)}</strong>
              </div>
              <div className="nas-inspector-kv">
                <small>亮度级别</small>
                <strong>{mobileSheetLed.brightness} / 255</strong>
              </div>
              {mobileSheetLed.readKbps !== undefined ? (
                <div className="nas-inspector-kv is-wide">
                  <small>实时磁盘读写</small>
                  <strong>
                    读取 {formatRate(mobileSheetLed.readKbps)} · 写入 {formatRate(mobileSheetLed.writeKbps)}
                  </strong>
                </div>
              ) : null}
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                className="el-btn el-btn-primary"
                style={{ flex: 1 }}
                onClick={() => {
                  void onLocateLed(mobileSheetLed);
                  setMobileSheetLedId(null);
                }}
              >
                <i className="bi bi-broadcast" /> 实机闪烁定位
              </button>
              <button
                type="button"
                className="el-btn"
                style={{ flex: 1 }}
                onClick={() => {
                  setMobileSheetLedId(null);
                  onLighting();
                }}
              >
                <i className="bi bi-palette" /> 调整配色
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
