import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { boundedInt } from '../lib/ini';
import { ElSelect } from './ElSelect';
import type { StockFanCurveData } from './FanCurveCharts';
import { FanSpinnerIcon } from './FanSpinnerIcon';

const FanCurveEditor = lazy(async () => ({
  default: (await import('./FanCurveCharts')).FanCurveEditor,
}));
const FanTelemetryChart = lazy(async () => ({
  default: (await import('./FanCurveCharts')).FanTelemetryChart,
}));
const StockFanCurve = lazy(async () => ({
  default: (await import('./FanCurveCharts')).StockFanCurve,
}));

type BiosData = Record<string, unknown>;
type FanCurve = Record<string, unknown>;
type Toast = (message: string, type?: 'ok' | 'err') => void;
type FanMode = 'custom' | 'fixed' | 'stock';

const policyLabels: Record<string, string> = {
  on: '自动开机',
  off: '保持关机',
  last: '恢复断电前状态',
};

const defaultCurve = {
  interval: 10,
  downshift: 60,
  minimum: 64,
  cpu: '50,55,75,80,90',
  hdd: '40,45,50,55,70',
  ssd: '45,50,60,65,70',
  pwm: '64,128,204,255',
  requireStorage: false,
};

const curveStages = ['停转', '启动', '中速', '全速', '安全满速'] as const;

function curveFields(value: string, count: number, fallback: string) {
  const fallbackValues = fallback.split(',');
  const values = value.split(',').map((item) => item.trim()).slice(0, count);
  while (values.length < count) values.push(fallbackValues[values.length] || '0');
  return values;
}

function updateCurveField(
  value: string,
  index: number,
  next: string,
  count: number,
  fallback: string,
  min: number,
  max: number,
) {
  const values = curveFields(value, count, fallback);
  const previous = Number(values[index]);
  values[index] = String(boundedInt(next, min, max, Number.isFinite(previous) ? previous : min));
  return values.join(',');
}

function clampCurvePwmFloor(value: string, minimum: number, max: number) {
  let floor = boundedInt(minimum, 40, max, minimum);
  return curveFields(value, 4, defaultCurve.pwm)
    .map((item) => {
      const next = boundedInt(item, floor, max, floor);
      floor = next;
      return String(next);
    })
    .join(',');
}

function uptime(value: unknown) {
  const total = Math.max(0, Math.floor(Number(value) || 0));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return days ? `${days} 天 ${hours} 小时 ${minutes} 分钟` : hours ? `${hours} 小时 ${minutes} 分钟` : `${minutes} 分钟`;
}

function memory(total: unknown, used: unknown, percent: unknown) {
  const totalMb = Number(total) || 0;
  const usedMb = Number(used) || 0;
  const usedText = usedMb >= 1024 ? `${(usedMb / 1024).toFixed(1)} GB` : `${Math.round(usedMb)} MB`;
  const totalText = totalMb >= 1024 ? `${(totalMb / 1024).toFixed(1)} GB` : `${Math.round(totalMb)} MB`;
  return `${usedText} / ${totalText}${Number.isFinite(Number(percent)) ? `（${percent}%）` : ''}`;
}

function PolicyChoice({
  checked,
  value,
  title,
  copy,
  icon,
  onChange,
}: {
  checked: boolean;
  value: string;
  title: string;
  copy: string;
  icon: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className={`policy-radio-item${checked ? ' active' : ''}`}>
      <input type="radio" value={value} checked={checked} onChange={() => onChange(value)} />
      <span className="policy-radio-dot" aria-hidden="true" />
      <span className="policy-radio-icon" aria-hidden="true">
        <i className={`bi ${icon}`} />
      </span>
      <span className="policy-radio-copy">
        <strong>{title}</strong>
        <small>{copy}</small>
      </span>
      {checked ? <i className="bi bi-check-circle-fill policy-radio-check" aria-hidden="true" /> : null}
    </label>
  );
}

function NumberField({
  label,
  value,
  min,
  max,
  disabled = false,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <div className="control-field-box">
      <label>{label}</label>
      <input
        className="el-input"
        type="number"
        min={min}
        max={max}
        step="1"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(boundedInt(event.target.value, min, max, value))}
      />
    </div>
  );
}

function metric(value: unknown) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? String(Math.round(numeric)) : '—';
}

export function BiosPage({
  hidden,
  bios,
  hardware,
  onRefresh,
  onToast,
}: {
  hidden: boolean;
  bios: BiosData | null;
  hardware: Record<string, unknown>;
  onRefresh: () => Promise<void>;
  onToast: Toast;
}) {
  const [fanCurve, setFanCurve] = useState<FanCurve | null>(null);
  const [mode, setMode] = useState<FanMode>('custom');
  const [curve, setCurve] = useState(defaultCurve);
  const [cpuPwm, setCpuPwm] = useState(120);
  const [sysPwm, setSysPwm] = useState(100);
  const [startup, setStartup] = useState('');
  const [wol, setWol] = useState('');
  const [wolInterface, setWolInterface] = useState('');
  const [schedule, setSchedule] = useState({
    enabled: false,
    days: new Set<string>(),
    wake: '07:00',
    shutdown: '23:00',
  });
  const [riskAccepted, setRiskAccepted] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const info = bios || {};
  const system = hardware;
  const minPwm = Math.max(40, Number(info.min_pwm) || 40);
  const maxPwm = Math.min(255, Number(info.max_pwm) || 255);
  const writeRequired = Boolean(info.write_confirmation_required);
  const writeReady = !writeRequired || riskAccepted || Boolean(info.write_confirmation_acknowledged);
  const available = Boolean(info.available);
  const supported = Boolean(info.supported);
  const wolInterfaces = Array.isArray(info.wol_interfaces) ? info.wol_interfaces.map(String) : [];
  const wolNeedsInterface =
    info.wol_interface_required && wolInterfaces.length > 0 && !wolInterfaces.includes(String(info.wol_interface || ''));
  const startupLabel = info.startup_available ? policyLabels[String(info.startup)] || '当前策略未知' : '不可用';
  const telemetry = (info.telemetry || {}) as Record<string, unknown>;
  const reportedFanCurve = (info.fan_curve || {}) as FanCurve;
  const effectiveFanCurve = fanCurve || reportedFanCurve;
  const stockCurve = (effectiveFanCurve.stock_curve || {}) as StockFanCurveData;
  const proCompatibleCurve = ['stock-6800', 'stock-6800plus', 'stock-idx6012-compat'].includes(String(stockCurve.profile));
  const isGt = info.model === 'dxp4800gt';
  const isIdx6012 = info.model === 'idx6012';
  const isAllFlash =
    info.model === 'dxp480t_plus' ||
    hardware.profile === 'dxp480t_plus' ||
    /480t/i.test(String(info.product_name || hardware.product_name || '')) ||
    (hardware.disk_count !== undefined && Number(hardware.disk_count) === 0);
  const hddAbsent = !isAllFlash && telemetry.hdd !== undefined && Number(telemetry.hdd) < 0;
  const effectiveCurveMinPwm = Math.max(minPwm, curve.minimum);
  const curveEditable = available && writeReady && !isGt && mode === 'custom';

  useEffect(() => {
    if (isGt) setMode('stock');
  }, [isGt]);

  useEffect(() => {
    if (hidden) return;
    void api<FanCurve>('/bios/fan-curve')
      .then(setFanCurve)
      .catch(() => setFanCurve(null));
  }, [hidden]);

  useEffect(() => {
    if (!bios) return;
    setCpuPwm(boundedInt(info.cpu_pwm as string | number, minPwm, maxPwm, 120));
    setSysPwm(boundedInt(info.sys_pwm as string | number, minPwm, maxPwm, 100));
    const remote = (info.power_schedule || {}) as Record<string, unknown>;
    setSchedule({
      enabled: Boolean(remote.enabled),
      days: new Set(String(remote.days || '').split(',').filter(Boolean)),
      wake: String(remote.wake_time || '07:00'),
      shutdown: String(remote.shutdown_time || '23:00'),
    });
  }, [bios, info.cpu_pwm, info.power_schedule, info.startup, info.sys_pwm, minPwm, maxPwm]);

  useEffect(() => setWolInterface(String(info.wol_interface || '')), [info.wol_interface, info.product_name]);
  useEffect(() => {
    const policy = info.wol;
    setWol(policy === 'on' || policy === 'off' ? policy : '');
  }, [info.wol, info.wol_interface, info.product_name]);

  useEffect(() => {
    const policy = String(info.startup || '');
    setStartup(Object.hasOwn(policyLabels, policy) ? policy : '');
  }, [info.startup, info.product_name]);

  useEffect(() => {
    if (!fanCurve) return;
    setCurve({
      interval: boundedInt(fanCurve.interval_seconds as string | number, 2, 300, defaultCurve.interval),
      downshift: boundedInt(fanCurve.downshift_delay_seconds as string | number, 0, 3600, defaultCurve.downshift),
      minimum: boundedInt(fanCurve.minimum_pwm as string | number, minPwm, maxPwm, defaultCurve.minimum),
      cpu: String(fanCurve.cpu_curve || defaultCurve.cpu),
      hdd: String(fanCurve.hdd_curve || defaultCurve.hdd),
      ssd: String(fanCurve.ssd_curve || defaultCurve.ssd),
      pwm: String(fanCurve.pwm_curve || defaultCurve.pwm),
      requireStorage: Boolean(fanCurve.require_storage_sensor),
    });
  }, [fanCurve, minPwm, maxPwm, isGt]);

  useEffect(() => {
    if (fanCurve?.running) {
      setMode(String(fanCurve.profile || '').startsWith('stock-') ? 'stock' : 'custom');
    } else if (info.sys_manual || info.cpu_manual) {
      setMode('fixed');
    }
  }, [
    Boolean(fanCurve?.running),
    fanCurve?.running ? fanCurve.profile : '',
    Boolean(info.sys_manual),
    Boolean(info.cpu_manual),
  ]);

  const run = async (name: string, action: () => Promise<void>) => {
    setBusy(name);
    try {
      await action();
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'BIOS 操作失败', 'err');
    } finally {
      setBusy(null);
    }
  };

  const confirmation = () => (writeReady ? 'confirm=firmware-reversed' : '');
  const guarded = async (action: () => Promise<void>) => {
    if (!writeReady) {
      onToast('请先确认受保护 BIOS 写入风险', 'err');
      return;
    }
    await action();
  };

  const sync = async (message?: string) => {
    await onRefresh();
    const next = await api<FanCurve>('/bios/fan-curve');
    setFanCurve(next);
    if (message) onToast(message);
  };

  const curveQuery = useMemo(
    () =>
      new URLSearchParams({
        action: 'start',
        mode: mode === 'stock' ? String(stockCurve.profile || 'custom') : 'custom',
        interval: String(curve.interval),
        downshift: String(curve.downshift),
        minimum: String(curve.minimum),
        cpu: curve.cpu,
        hdd: curve.hdd,
        ssd: curve.ssd,
        pwm: curve.pwm,
        require_storage: curve.requireStorage ? 'true' : 'false',
        ...(writeReady ? { confirm: 'firmware-reversed' } : {}),
      }).toString(),
    [curve, mode, stockCurve.profile, writeReady],
  );

  const toggleDay = (day: string) =>
    setSchedule((current) => {
      const days = new Set(current.days);
      days.has(day) ? days.delete(day) : days.add(day);
      return { ...current, days };
    });

  if (!supported) {
    return (
      <section className="pro-view" hidden={hidden} aria-label="BIOS 温控与电源">
        <article className="pro-card">
          <div className="pro-card-header">
            <div className="pro-card-title">
              <i className="bi bi-shield-lock-fill" aria-hidden="true" />
              <div>
                <span className="pro-kicker">MODEL GUARD</span>
                <h2>BIOS 控制不可用</h2>
              </div>
            </div>
            <span className="el-tag is-info">非适用机型</span>
          </div>
          <p className="pro-help">
            此入口支持 DXP2800 EM26 风扇，以及已验证映射的 DXP4800 系列、DXP480T Plus、DXP6800 / Plus / Pro 与 DXP8800 / Pro 开放。当前机型不会执行 BIOS 写入。
          </p>
        </article>
      </section>
    );
  }

  return (
    <section className="pro-view" hidden={hidden} aria-label="BIOS 温控与电源">
      <div className="bios-pro-grid">
        {/* Controller Status + Model Guard */}
        <div className="bios-top-split">
          <article className="pro-card">
            <div className="pro-card-header">
              <div className="pro-card-title">
                <i className="bi bi-motherboard-fill" aria-hidden="true" />
                <div>
                  <span className="pro-kicker">
                    {String(info.model || 'SUPPORTED MODEL').toUpperCase()} ·{' '}
                    {isIdx6012 ? 'ITE5571 EC' : isGt ? 'IT55xx EC' : 'IT8613'}
                  </span>
                  <h2>BIOS 控制器状态</h2>
                </div>
              </div>
              <span className={`el-tag${available ? ' is-success' : ' is-warning'}`}>
                {available ? '风扇 hwmon 就绪' : info.startup_available ? '仅来电启动就绪' : '控制器不可用'}
              </span>
            </div>

            <p className="pro-help" role="status">
              {available
                ? isGt
                  ? '已检测到 GT 实验性控制接口。风扇写后回读；来电启动仅确认命令状态，持久化策略未知。'
                  : '已检测到可用控制接口。写入由 UGREEN-NAS-Hardware 负责，所有变更都会进行保护和回读校验。'
                : String(info.fan_error || info.error || '没有找到可用的 BIOS 控制接口。')}
            </p>

            <div className="pro-facts-grid">
              <div className="pro-fact-box">
                <small>设备型号</small>
                <strong>{String(info.product_name || '未读取到')}</strong>
              </div>
              <div className="pro-fact-box">
                <small>控制芯片</small>
                <strong>{info.chip_id ? `${String(info.chip_id)} · Rev ${String(info.revision ?? 0)}` : '未读取'}</strong>
              </div>
              <div className="pro-fact-box">
                <small>访问后端</small>
                <strong>{String(info.backend === 'ugreenctl' ? 'UGREEN-NAS-Hardware' : info.backend || '不可用')}</strong>
              </div>
              <div className="pro-fact-box">
                <small>来电启动</small>
                <strong>{startupLabel}</strong>
              </div>
            </div>
          </article>

          <article className="pro-card">
            <div className="pro-card-header">
              <div className="pro-card-title">
                <i className="bi bi-shield-check" aria-hidden="true" />
                <div>
                  <span className="pro-kicker">MODEL GUARD</span>
                  <h2>支持机型写入保护</h2>
                </div>
              </div>
            </div>
            <p className="pro-help">
              写入仅由 UGREEN-NAS-Hardware{' '}
              {isGt
                ? 'GT 使用精确机型和稳定 EC 版本检查，保留冲突检查、锁和风扇回读。'
                : '在模型、芯片、锁与回读校验均通过时执行。'}
              前端不会直接访问寄存器或硬件接口。
            </p>
            {writeRequired && !riskAccepted && !info.write_confirmation_acknowledged ? (
              <label className="choice-card active">
                <input
                  type="checkbox"
                  checked={riskAccepted}
                  onChange={(event) => {
                    const next = event.target.checked;
                    setRiskAccepted(next);
                    if (next)
                      void api<{ write_confirmation_acknowledged?: boolean }>('/bios/confirmation', {
                        method: 'POST',
                        query: 'confirm=firmware-reversed',
                        body: '',
                      })
                        .then((data) => {
                          setRiskAccepted(Boolean(data.write_confirmation_acknowledged));
                          onToast('已确认受保护写入风险');
                        })
                        .catch((error) => {
                          setRiskAccepted(false);
                          onToast(error instanceof Error ? error.message : '无法确认写入风险', 'err');
                        });
                  }}
                />
                <span>
                  <strong>我已了解固件逆向写入风险</strong>
                  <small>已准备独立温度监控与恢复原厂控制的方案。</small>
                </span>
              </label>
            ) : (
              <div className="pro-alert-banner">
                <i className="bi bi-check-circle-fill" aria-hidden="true" />
                <span>{writeReady ? '受保护写入已确认就绪。' : '当前机型无需额外风险确认。'}</span>
              </div>
            )}
          </article>
        </div>

        {/* System Telemetry Read-only */}
        <article className="pro-card">
          <div className="pro-card-header">
            <div className="pro-card-title">
              <i className="bi bi-activity" aria-hidden="true" />
              <div>
                <span className="pro-kicker">SYSTEM TELEMETRY</span>
                <h2>Linux 系统只读遥测</h2>
              </div>
            </div>
            <span className="el-tag is-info">实时只读</span>
          </div>
          <div className="pro-facts-grid">
            <div className="pro-fact-box">
              <small><i className="bi bi-pc-display-horizontal" /> 主机名</small>
              <strong>{String(system.system_hostname || '未读取到')}</strong>
            </div>
            <div className="pro-fact-box">
              <small><i className="bi bi-box" /> 系统版本</small>
              <strong>{String(system.system_os || '未读取到')}</strong>
            </div>
            <div className="pro-fact-box">
              <small><i className="bi bi-terminal" /> 内核版本</small>
              <strong>{String(system.kernel || '未读取到')}</strong>
            </div>
            <div className="pro-fact-box">
              <small><i className="bi bi-clock-history" /> 运行时间</small>
              <strong>{uptime(system.system_uptime_seconds)}</strong>
            </div>
            <div className="pro-fact-box">
              <small><i className="bi bi-cpu" /> 处理器</small>
              <strong>{String(system.system_cpu_model || '未读取到')}</strong>
            </div>
            <div className="pro-fact-box">
              <small><i className="bi bi-diagram-3" /> 逻辑线程 / 温度</small>
              <strong>
                {String(system.system_cpu_threads || '—')} 线程 ·{' '}
                {Number(system.system_cpu_temp_c) ? `${system.system_cpu_temp_c} °C` : '—'}
              </strong>
            </div>
            <div className="pro-fact-box">
              <small><i className="bi bi-memory" /> 内存使用</small>
              <strong>
                {memory(system.system_memory_total_mb, system.system_memory_used_mb, system.system_memory_percent)}
              </strong>
            </div>
            <div className="pro-fact-box">
              <small><i className="bi bi-speedometer2" /> 1/5/15m 负载</small>
              <strong>
                {[system.system_load_1, system.system_load_5, system.system_load_15]
                  .map((v) => Number(v || 0).toFixed(2))
                  .join(' / ')}
              </strong>
            </div>
          </div>
        </article>

        {/* Fan Operation Mode + Curves + History */}
        <article className="pro-card">
          <div className="pro-card-header">
            <div className="pro-card-title">
              <i className="bi bi-fan" aria-hidden="true" />
              <div>
                <span className="pro-kicker">FAN OPERATION MODE</span>
                <h2>风扇温控与转速曲线</h2>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {isAllFlash ? (
                <span className="el-tag" style={{ borderColor: 'rgba(34,211,238,0.42)', background: 'rgba(34,211,238,0.14)', color: 'var(--el-cyan)' }}>
                  <i className="bi bi-nvme-fill" aria-hidden="true" />
                  全闪 NVMe 机型
                </span>
              ) : null}
              <span className={`el-tag${fanCurve?.running ? ' is-success' : ''}`}>
                {isIdx6012 && !info.sys_manual && !info.sys2_manual
                  ? '设备智能模式'
                  : fanCurve?.running
                    ? '自动温控运行中'
                    : mode === 'fixed'
                      ? '固定转速'
                      : '未启动'}
              </span>
            </div>
          </div>

          <p className="pro-help">
            {isAllFlash
              ? '当前为纯固态全闪机型（无机械硬盘位），温控曲线自动聚焦 CPU 与 NVMe 温度源；后台仍保持完整安全保护。'
              : isIdx6012
                ? '两路风扇同步调速，PWM 范围 40–198。自定义自动按下方温度曲线调速，固定转速保持指定 PWM。'
                : '风扇控制通过受保护的硬件服务完成。固定转速不看温度；两种自动模式按下方温度—PWM 参数调速。'}
          </p>

          <div className="bios-live-strip">
            <div className="bios-live-chip">
              <span>CPU</span>
              <strong>{metric(telemetry.cpu ?? system.system_cpu_temp_c)}</strong>
              <small>°C</small>
            </div>
            {Number(effectiveFanCurve.cpu_peak_celsius) >= 0 &&
            Math.round(Number(effectiveFanCurve.cpu_peak_celsius)) !== Math.round(Number(telemetry.cpu)) ? (
              <div className="bios-live-chip">
                <span>CPU 峰值</span>
                <strong>{metric(effectiveFanCurve.cpu_peak_celsius)}</strong>
                <small>°C</small>
              </div>
            ) : null}
            {!isAllFlash ? (
              <div className="bios-live-chip">
                <span>HDD</span>
                <strong>{hddAbsent ? '—' : metric(telemetry.hdd)}</strong>
                <small>{hddAbsent ? '未安装机械盘' : '°C'}</small>
              </div>
            ) : null}
            <div className="bios-live-chip">
              <span>NVMe</span>
              <strong>{metric(telemetry.ssd)}</strong>
              <small>°C</small>
            </div>
            <div className="bios-live-chip">
              <span>目标 PWM</span>
              <strong>{metric(effectiveFanCurve.desired_pwm)}</strong>
              <small>{effectiveFanCurve.running ? '自动调速' : '未写入'}</small>
            </div>
            {info.cpu_fan_present !== false ? (
              <div className="bios-live-chip">
                <span>CPU 风扇</span>
                <strong>{metric(telemetry.cpuRpm ?? info.cpu_rpm)}</strong>
                <small>RPM</small>
              </div>
            ) : null}
            <div className="bios-live-chip">
              <span>系统风扇</span>
              <strong>{metric(telemetry.sysRpm ?? info.sys_rpm)}</strong>
              <small>RPM</small>
            </div>
            {Number(telemetry.sys2Rpm ?? info.sys2_rpm) >= 0 ? (
              <div className="bios-live-chip">
                <span>系统风扇 2</span>
                <strong>{metric(telemetry.sys2Rpm ?? info.sys2_rpm)}</strong>
                <small>RPM</small>
              </div>
            ) : null}
          </div>

          {!hidden ? (
            <Suspense fallback={null}>
              <FanTelemetryChart hidden={hidden} allFlash={isAllFlash} />
            </Suspense>
          ) : null}

          <fieldset className="choice-grid">
            <legend style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 6 }}>
              选择运行模式
            </legend>
            <label className={`choice-card${mode === 'stock' ? ' active' : ''}`}>
              <input
                type="radio"
                name="reactFanMode"
                checked={mode === 'stock'}
                disabled={!stockCurve.available}
                onChange={() => setMode('stock')}
              />
              <i className="bi bi-cpu-fill" aria-hidden="true" />
              <span>
                <strong>{proCompatibleCurve ? '原厂兼容自动（Pro 参数）' : '原厂兼容自动'}</strong>
                <small>
                  {stockCurve.available
                    ? proCompatibleCurve
                      ? '采用 DXP6800 Pro 温度曲线，保留本机保护。'
                      : '使用已恢复机型的安全温度—PWM 参数。'
                    : '当前机型尚未接入原厂曲线。'}
                </small>
              </span>
            </label>
            <label className={`choice-card${mode === 'custom' ? ' active' : ''}`}>
              <input
                type="radio"
                name="reactFanMode"
                checked={mode === 'custom'}
                disabled={isGt}
                onChange={() => setMode('custom')}
              />
              <i className="bi bi-bezier2" aria-hidden="true" />
              <span>
                <strong>自定义温控曲线</strong>
                <small>{isGt ? 'GT 自动模式使用官方八点曲线。' : '按下方可拖拽曲线参数自动调速。'}</small>
              </span>
            </label>
            <label className={`choice-card${mode === 'fixed' ? ' active' : ''}`}>
              <input
                type="radio"
                name="reactFanMode"
                checked={mode === 'fixed'}
                onChange={() => setMode('fixed')}
              />
              <i className="bi bi-sliders" aria-hidden="true" />
              <span>
                <strong>固定转速 PWM</strong>
                <small>不看温度，按指定 PWM 持续运行。</small>
              </span>
            </label>
          </fieldset>

          {mode === 'fixed' ? (
            <div style={{ marginTop: 14 }}>
              <div className="pro-alert-banner is-warn">
                <i className="bi bi-exclamation-triangle-fill" aria-hidden="true" />
                <span>固定转速不会按温度变化。应用固定转速会先停止自动温控，并要求已确认写入风险（PWM {minPwm}–{maxPwm}）。</span>
              </div>
              <div className="activity-pro-grid" style={{ marginTop: 12 }}>
                {info.cpu_fan_present !== false ? (
                  <div className="control-field-box">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                        <span className="fan-spinner-badge is-amber" style={{ width: 34, height: 34 }}>
                          <FanSpinnerIcon rpm={Number(info.cpu_rpm)} pwm={cpuPwm} size={20} />
                        </span>
                        CPU 风扇 · {String(info.cpu_rpm ?? '—')} RPM
                      </span>
                      <span className="el-tag">PWM {cpuPwm}</span>
                    </div>
                    <input
                      className="el-slider"
                      type="range"
                      min={minPwm}
                      max={maxPwm}
                      value={cpuPwm}
                      disabled={!writeReady || info.cpu_fan_present === false}
                      onChange={(event) => setCpuPwm(boundedInt(event.target.value, minPwm, maxPwm, cpuPwm))}
                    />
                  </div>
                ) : null}

                <div className="control-field-box">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                      <span className="fan-spinner-badge" style={{ width: 34, height: 34 }}>
                        <FanSpinnerIcon rpm={Number(info.sys_rpm)} pwm={sysPwm} size={20} />
                      </span>
                      系统风扇{info.fan_write_target === 'all' ? '（成对）' : ''} · {String(info.sys_rpm ?? '—')} RPM
                    </span>
                    <span className="el-tag">PWM {sysPwm}</span>
                  </div>
                  <input
                    className="el-slider"
                    type="range"
                    min={minPwm}
                    max={maxPwm}
                    value={sysPwm}
                    disabled={!writeReady}
                    onChange={(event) => setSysPwm(boundedInt(event.target.value, minPwm, maxPwm, sysPwm))}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
                <button
                  type="button"
                  className="el-btn el-btn-primary"
                  disabled={busy === 'fixed' || !writeReady}
                  onClick={() =>
                    void run('fixed', () =>
                      guarded(async () => {
                        if (fanCurve?.running)
                          await api('/bios/fan-curve', {
                            method: 'POST',
                            query: `action=stop&${confirmation()}`,
                            body: '',
                          });
                        if (info.cpu_fan_present !== false)
                          await api('/bios/fan', {
                            method: 'POST',
                            query: `channel=cpu&pwm=${cpuPwm}&${confirmation()}`,
                            body: '',
                          });
                        await api('/bios/fan', {
                          method: 'POST',
                          query: `channel=${info.fan_write_target === 'all' ? 'all' : 'sys'}&pwm=${sysPwm}&${confirmation()}`,
                          body: '',
                        });
                        await sync('固定转速已应用');
                      }),
                    )
                  }
                >
                  <i className="bi bi-check2-circle" aria-hidden="true" />
                  应用固定转速
                </button>
              </div>
            </div>
          ) : mode === 'stock' ? (
            <div style={{ marginTop: 14 }}>
              {!hidden ? (
                <Suspense fallback={null}>
                  <StockFanCurve stock={stockCurve} allFlash={isAllFlash} />
                </Suspense>
              ) : null}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 14 }}>
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {effectiveFanCurve.running
                    ? proCompatibleCurve
                      ? '兼容自动温控正在运行（采用 Pro 参数）。'
                      : '原厂自动温控正在运行。'
                    : proCompatibleCurve
                      ? '将采用 DXP6800 Pro 参数启动兼容自动温控。'
                      : '将按当前机型的原厂恢复曲线启动自动温控。'}
                </span>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="el-btn"
                    disabled={busy === 'stop' || !effectiveFanCurve.running}
                    onClick={() =>
                      void run('stop', () =>
                        guarded(async () => {
                          await api('/bios/fan-curve', { method: 'POST', query: `action=stop&${confirmation()}`, body: '' });
                          await sync('兼容自动温控已停止');
                        }),
                      )
                    }
                  >
                    <i className="bi bi-stop-circle" /> 停止自动温控
                  </button>
                  <button
                    type="button"
                    className="el-btn el-btn-primary"
                    disabled={busy === 'curve' || !writeReady || !stockCurve.available}
                    onClick={() =>
                      void run('curve', () =>
                        guarded(async () => {
                          await api('/bios/fan-curve', { method: 'POST', query: curveQuery, body: '' });
                          await sync(proCompatibleCurve ? '兼容自动温控已启动（采用 Pro 参数）' : '原厂自动温控已启动');
                        }),
                      )
                    }
                  >
                    <i className="bi bi-play-circle-fill" /> {proCompatibleCurve ? '按 Pro 兼容曲线启动' : '按原厂曲线启动'}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div style={{ marginTop: 14 }}>
              <div className="control-dropdown-row">
                <NumberField
                  label="检测间隔（秒）"
                  min={2}
                  max={300}
                  value={curve.interval}
                  disabled={!curveEditable}
                  onChange={(value) => setCurve((current) => ({ ...current, interval: value }))}
                />
                <NumberField
                  label="降速保持（秒）"
                  min={0}
                  max={3600}
                  value={curve.downshift}
                  disabled={!curveEditable}
                  onChange={(value) => setCurve((current) => ({ ...current, downshift: value }))}
                />
                <NumberField
                  label="最低 PWM"
                  min={minPwm}
                  max={maxPwm}
                  value={curve.minimum}
                  disabled={!curveEditable}
                  onChange={(value) =>
                    setCurve((current) => ({
                      ...current,
                      minimum: value,
                      pwm: clampCurvePwmFloor(current.pwm, value, maxPwm),
                    }))
                  }
                />
              </div>

              {!hidden ? (
                <Suspense fallback={null}>
                  <FanCurveEditor
                    draft={curve}
                    minPwm={minPwm}
                    maxPwm={maxPwm}
                    disabled={!curveEditable}
                    allFlash={isAllFlash}
                    onChange={(next) =>
                      setCurve((current) => ({
                        ...current,
                        ...next,
                        pwm: clampCurvePwmFloor(next.pwm, Math.max(minPwm, next.minimum), maxPwm),
                      }))
                    }
                  />
                </Suspense>
              ) : null}

              <div className="fan-curve-table-wrap">
                <table className="fan-curve-table">
                  <thead>
                    <tr>
                      <th>温度源</th>
                      {curveStages.map((stage) => (
                        <th key={stage}>{stage}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      (isAllFlash
                        ? [
                            ['CPU', 'cpu'],
                            ['NVMe', 'ssd'],
                          ]
                        : [
                            ['CPU', 'cpu'],
                            ['HDD', 'hdd'],
                            ['NVMe', 'ssd'],
                          ]) as ReadonlyArray<readonly [string, 'cpu' | 'hdd' | 'ssd']>
                    ).map(([label, key]) => (
                      <tr key={key}>
                        <th>{label}</th>
                        {curveFields(curve[key], 5, defaultCurve[key]).map((value, index) => (
                          <td key={`${key}-${curveStages[index]}`}>
                            <label className="curve-stage-input">
                              <input
                                type="number"
                                min="0"
                                max="120"
                                step="1"
                                value={value}
                                aria-label={`${label} ${curveStages[index]}温度`}
                                disabled={!curveEditable}
                                onChange={(event) =>
                                  setCurve((current) => ({
                                    ...current,
                                    [key]: updateCurveField(current[key], index, event.target.value, 5, defaultCurve[key], 0, 120),
                                  }))
                                }
                              />
                              <span>°C</span>
                            </label>
                          </td>
                        ))}
                      </tr>
                    ))}
                    <tr>
                      <th>PWM 档位</th>
                      <td>—</td>
                      {curveFields(curve.pwm, 4, defaultCurve.pwm).map((value, index) => (
                        <td key={`pwm-${curveStages[index + 1]}`}>
                          <label className="curve-stage-input">
                            <input
                              type="number"
                              min={effectiveCurveMinPwm}
                              max={maxPwm}
                              step="1"
                              value={value}
                              aria-label={`${curveStages[index + 1]} PWM`}
                              disabled={!curveEditable}
                              onChange={(event) =>
                                setCurve((current) => ({
                                  ...current,
                                  pwm: updateCurveField(
                                    current.pwm,
                                    index,
                                    event.target.value,
                                    4,
                                    defaultCurve.pwm,
                                    effectiveCurveMinPwm,
                                    maxPwm,
                                  ),
                                }))
                              }
                            />
                          </label>
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>

              <label className="choice-card" style={{ marginTop: 10 }}>
                <input
                  type="checkbox"
                  checked={curve.requireStorage}
                  disabled={!curveEditable}
                  onChange={(event) => setCurve((current) => ({ ...current, requireStorage: event.target.checked }))}
                />
                <span>
                  <strong>存储温度缺失时保护性满速</strong>
                  <small>
                    {isAllFlash
                      ? `开启后，未读取到 NVMe 固态温度时会写入 PWM ${maxPwm}。`
                      : `开启后，未读取到任意 HDD/NVMe 温度时会写入 PWM ${maxPwm}。`}
                  </small>
                </span>
              </label>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 14 }}>
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {fanCurve?.running ? '自动温控正在运行。' : '尚未启用自动温控。'}
                </span>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="el-btn"
                    disabled={busy === 'stop' || !fanCurve?.running}
                    onClick={() =>
                      void run('stop', () =>
                        guarded(async () => {
                          await api('/bios/fan-curve', { method: 'POST', query: `action=stop&${confirmation()}`, body: '' });
                          await sync('自动温控已停止');
                        }),
                      )
                    }
                  >
                    <i className="bi bi-stop-circle" /> 停止自动温控
                  </button>
                  <button
                    type="button"
                    className="el-btn el-btn-primary"
                    disabled={isGt || busy === 'curve' || !writeReady}
                    onClick={() =>
                      void run('curve', () =>
                        guarded(async () => {
                          await api('/bios/fan-curve', { method: 'POST', query: curveQuery, body: '' });
                          await sync('自动温控曲线已启动');
                        }),
                      )
                    }
                  >
                    <i className="bi bi-play-circle-fill" /> 应用并启动自动
                  </button>
                </div>
              </div>
            </div>
          )}
        </article>

        {/* Bottom Power Management Cards: AC Power Recovery + WOL + Scheduled Power */}
        <div className="bios-bottom-grid">
          <article className="pro-card bios-policy-card">
            <div className="pro-card-header">
              <div className="pro-card-title">
                <i className="bi bi-lightning-charge-fill" aria-hidden="true" />
                <div>
                  <span className="pro-kicker">AC POWER RECOVERY</span>
                  <h2>来电启动策略</h2>
                </div>
              </div>
              <span className="el-tag">{startupLabel}</span>
            </div>
            <p className="pro-help bios-policy-desc">设置交流电恢复后设备的启动行为，由 UGREEN-NAS-Hardware 单独保护。</p>
            {info.startup_available && info.startup === 'unknown' ? (
              <div className="pro-alert-banner is-warn" role="status">
                <i className="bi bi-info-circle-fill" />
                <span>
                  {info.startup_readback === false
                    ? '此机型可发送来电开机／关机命令，但无法读取持久化策略。保存后仍显示未知，实际效果需断电验证。'
                    : '当前策略未识别，但来电启动可以设置。请选择所需策略并保存。'}
                </span>
              </div>
            ) : !info.startup_available ? (
              <div className="pro-alert-banner is-warn" role="status">
                <i className="bi bi-exclamation-circle-fill" />
                <span>{String(info.startup_error || '来电启动接口暂不可用，请刷新后重试。')}</span>
              </div>
            ) : null}

            <div className="policy-radio-list" role="radiogroup" aria-label="来电启动策略">
              <PolicyChoice checked={startup === 'on'} value="on" title="自动开机" copy="供电恢复后立即启动" icon="bi-power" onChange={setStartup} />
              <PolicyChoice checked={startup === 'off'} value="off" title="保持关机" copy="供电恢复后等待手动开机" icon="bi-moon" onChange={setStartup} />
              {info.startup_restore_supported !== false ? (
                <PolicyChoice checked={startup === 'last'} value="last" title="恢复断电前状态" copy="按断电前状态恢复" icon="bi-arrow-repeat" onChange={setStartup} />
              ) : null}
            </div>

            <div className="bios-policy-footer">
              <button
                type="button"
                className="el-btn el-btn-primary"
                disabled={busy === 'startup' || !info.startup_available || !writeReady || !Object.hasOwn(policyLabels, startup)}
                onClick={() =>
                  void run('startup', () =>
                    guarded(async () => {
                      await api('/bios/startup', { method: 'POST', query: `policy=${startup}&${confirmation()}`, body: '' });
                      await sync('来电启动策略已更新');
                    }),
                  )
                }
              >
                <i className="bi bi-floppy-fill" /> 保存来电启动策略
              </button>
            </div>
          </article>

          <article className="pro-card bios-policy-card">
            <div className="pro-card-header">
              <div className="pro-card-title">
                <i className="bi bi-broadcast-pin" aria-hidden="true" />
                <div>
                  <span className="pro-kicker">WAKE-ON-LAN</span>
                  <h2>网络唤醒 (WOL)</h2>
                </div>
              </div>
              <span className={`el-tag${info.wol_available && String(info.wol) === 'on' ? ' is-success' : ' is-info'}`}>
                {info.wol_available ? (String(info.wol) === 'on' ? '已启用' : '已关闭') : wolNeedsInterface ? '待选择网口' : '不可用'}
              </span>
            </div>
            <p className="pro-help bios-policy-desc">
              {info.wol_interface_required
                ? '选择连接网线的物理网口和唤醒策略，保存后会回读该网口的设置。'
                : '网络唤醒会按经过验证的网卡拓扑配置魔术包唤醒并回读确认。'}
            </p>
            {info.wol_interface_required ? (
              <div className="control-field-box" style={{ marginBottom: 12 }}>
                <label>
                  <i className="bi bi-ethernet" /> 唤醒网卡
                </label>
                <ElSelect
                  ariaLabel="用于网络唤醒的物理有线网卡"
                  value={wolInterface}
                  placeholder="请选择物理有线网卡"
                  disabled={busy === 'wol'}
                  options={wolInterfaces.map((name) => ({ value: name, label: name, icon: 'bi-ethernet' }))}
                  onChange={setWolInterface}
                />
              </div>
            ) : null}
            {info.wol_error ? <p className="pro-help">{String(info.wol_error)}</p> : null}

            <div className="policy-radio-list" role="radiogroup" aria-label="网络唤醒策略">
              <PolicyChoice checked={wol === 'on'} value="on" title="允许魔术包唤醒" copy="关机后接收网卡魔术包启动" icon="bi-broadcast-pin" onChange={setWol} />
              <PolicyChoice
                checked={wol === 'off'}
                value="off"
                title="关闭网络唤醒"
                copy={info.wol_interface_required ? '禁用所选网口的魔术包唤醒' : '禁用板载网口的魔术包唤醒'}
                icon="bi-broadcast"
                onChange={setWol}
              />
            </div>

            <div className="bios-policy-footer">
              <button
                type="button"
                className="el-btn el-btn-primary"
                disabled={
                  busy === 'wol' ||
                  !writeReady ||
                  (wol !== 'on' && wol !== 'off') ||
                  (info.wol_interface_required ? !wolInterfaces.includes(wolInterface) : !info.wol_available)
                }
                onClick={() =>
                  void run('wol', () =>
                    guarded(async () => {
                      await api('/bios/wol', {
                        method: 'POST',
                        query: `policy=${wol}&${info.wol_interface_required ? `interface=${encodeURIComponent(wolInterface)}&` : ''}${confirmation()}`,
                        body: '',
                      });
                      await sync('网络唤醒策略已更新');
                    }),
                  )
                }
              >
                <i className="bi bi-floppy-fill" /> 保存网络唤醒策略
              </button>
            </div>
          </article>

          {Boolean((info.power_schedule as Record<string, unknown> | undefined)?.available) ? (
            <article className="pro-card" style={{ gridColumn: '1 / -1' }}>
              <div className="pro-card-header">
                <div className="pro-card-title">
                  <i className="bi bi-calendar2-check-fill" aria-hidden="true" />
                  <div>
                    <span className="pro-kicker">SCHEDULED POWER</span>
                    <h2>RTC 定时开关机</h2>
                  </div>
                </div>
                <span className={`el-tag${schedule.enabled ? ' is-success' : ' is-info'}`}>
                  {schedule.enabled ? '已启用' : '已关闭'}
                </span>
              </div>
              <p className="pro-help">定时关机前会自动设置下一次 RTC 唤醒时间，再执行安全关机。</p>

              <div className="control-dropdown-row">
                <div className="control-field-box" style={{ justifyContent: 'center' }}>
                  <label className="el-switch">
                    <input
                      type="checkbox"
                      checked={schedule.enabled}
                      onChange={(event) => setSchedule((current) => ({ ...current, enabled: event.target.checked }))}
                    />
                    <span className="el-switch-core" />
                    <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>启用定时开关机计划</span>
                  </label>
                </div>
                <div className="control-field-box">
                  <label><i className="bi bi-sunrise" /> 定时开机时间</label>
                  <input
                    className="el-input"
                    type="time"
                    value={schedule.wake}
                    onChange={(event) => setSchedule((current) => ({ ...current, wake: event.target.value }))}
                  />
                </div>
                <div className="control-field-box">
                  <label><i className="bi bi-power" /> 定时关机时间</label>
                  <input
                    className="el-input"
                    type="time"
                    value={schedule.shutdown}
                    onChange={(event) => setSchedule((current) => ({ ...current, shutdown: event.target.value }))}
                  />
                </div>
              </div>

              <div className="nas-sim-pills" style={{ marginTop: 14 }}>
                {[
                  ['1', '周一'],
                  ['2', '周二'],
                  ['3', '周三'],
                  ['4', '周四'],
                  ['5', '周五'],
                  ['6', '周六'],
                  ['7', '周日'],
                ].map(([day, label]) => (
                  <button
                    key={day}
                    type="button"
                    className={`nas-sim-pill${schedule.days.has(day) ? ' active' : ''}`}
                    style={{ padding: '7px 14px', fontSize: 12.5 }}
                    onClick={() => toggleDay(day)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
                <button
                  type="button"
                  className="el-btn el-btn-primary"
                  disabled={busy === 'schedule' || !writeReady}
                  onClick={() =>
                    void run('schedule', () =>
                      guarded(async () => {
                        if (schedule.enabled && (!schedule.days.size || !schedule.wake || !schedule.shutdown))
                          throw new Error('启用定时开关机前，请选择重复日期、开机时间和关机时间');
                        const query = new URLSearchParams({
                          enabled: String(schedule.enabled),
                          days: [...schedule.days].sort().join(','),
                          wake_time: schedule.wake,
                          shutdown_time: schedule.shutdown,
                          ...(writeReady ? { confirm: 'firmware-reversed' } : {}),
                        }).toString();
                        await api('/bios/power-schedule', { method: 'POST', query, body: '' });
                        await sync('定时开关机计划已更新');
                      }),
                    )
                  }
                >
                  <i className="bi bi-calendar2-check" /> 保存定时开关机计划
                </button>
              </div>
            </article>
          ) : null}
        </div>
      </div>
    </section>
  );
}
