import { Dialog } from '@base-ui/react/dialog';
import { useEffect, useId, useState, type CSSProperties } from 'react';
import { FanSpinnerIcon, fanSpinDuration } from './FanSpinnerIcon';

export type FanChannelVisual = {
  id: string;
  channel: 'cpu' | 'sys' | 'all';
  label: string;
  subtitle: string;
  rpm?: number;
  pwm?: number;
  minPwm?: number;
  maxPwm?: number;
  tone: 'amber' | 'blue';
  modeLabel: string;
  tunable?: boolean;
};

function airflowLevelLabel(pct: number | null, rpm?: number) {
  if (pct !== null) {
    if (pct >= 75) return '强劲排风';
    if (pct >= 45) return '均衡散热';
    return '静音巡航';
  }
  if (rpm && rpm >= 2000) return '强劲排风';
  if (rpm && rpm >= 1100) return '均衡散热';
  return '静音巡航';
}

const QUICK_PWM_PRESETS = [
  { label: '静音', ratio: 0.4 },
  { label: '均衡', ratio: 0.6 },
  { label: '凉爽', ratio: 0.8 },
  { label: '满速', ratio: 1.0 },
] as const;

export function FanTurbineCard({
  fan,
  onApplyPwm,
}: {
  fan: FanChannelVisual;
  onApplyPwm?: (channel: 'cpu' | 'sys' | 'all', pwm: number) => Promise<void>;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const minPwm = Math.max(40, fan.minPwm || 40);
  const maxPwm = Math.min(255, fan.maxPwm || 255);
  const hasPwm = Number.isFinite(Number(fan.pwm)) && Number(fan.pwm) >= 0;
  const hasRpm = Number.isFinite(Number(fan.rpm)) && Number(fan.rpm) >= 0;
  const [open, setOpen] = useState(false);
  const [draftPwm, setDraftPwm] = useState(() =>
    hasPwm ? Math.max(minPwm, Math.min(maxPwm, Math.round(Number(fan.pwm)))) : Math.round(maxPwm * 0.5),
  );
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (!open && hasPwm) {
      setDraftPwm(Math.max(minPwm, Math.min(maxPwm, Math.round(Number(fan.pwm)))));
    }
  }, [open, fan.pwm, hasPwm, minPwm, maxPwm]);

  const pwmPct = hasPwm ? Math.max(0, Math.min(100, Math.round((Number(fan.pwm) / maxPwm) * 100))) : null;
  const displayPct = pwmPct ?? (hasRpm ? Math.min(100, Math.max(15, Math.round((Number(fan.rpm) / 2800) * 100))) : 35);
  const radius = 33;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - displayPct / 100);
  const accent = fan.tone === 'amber' ? '#E6A23C' : '#409EFF';
  const accentLight = fan.tone === 'amber' ? '#F5C469' : '#22D3EE';
  const flowDuration = fanSpinDuration(fan.rpm, fan.pwm) || '1.2s';

  const draftPct = Math.max(0, Math.min(100, Math.round((draftPwm / maxPwm) * 100)));
  const modalRadius = 48;
  const modalCircumference = 2 * Math.PI * modalRadius;
  const modalDashOffset = modalCircumference * (1 - draftPct / 100);

  const applyDraft = async () => {
    if (!onApplyPwm) return;
    setApplying(true);
    try {
      await onApplyPwm(fan.channel, draftPwm);
      setOpen(false);
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="fan-turbine-card">
      <div className="fan-turbine-top">
        <div className="fan-turbine-gauge" aria-hidden="true">
          <svg viewBox="0 0 78 78" className="fan-turbine-ring">
            <defs>
              <linearGradient id={`${uid}-ring`} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={accent} />
                <stop offset="100%" stopColor={accentLight} />
              </linearGradient>
            </defs>
            <circle cx="39" cy="39" r={radius} fill="none" stroke="rgba(140,174,218,0.16)" strokeWidth="5" />
            <circle
              cx="39"
              cy="39"
              r={radius}
              fill="none"
              stroke={`url(#${uid}-ring)`}
              strokeWidth="5"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              style={{ transition: 'stroke-dashoffset 450ms cubic-bezier(0.22, 1, 0.36, 1)' }}
            />
          </svg>
          <div className={`fan-turbine-core ${fan.tone === 'amber' ? 'is-amber' : 'is-blue'}`}>
            <FanSpinnerIcon rpm={fan.rpm} pwm={fan.pwm} size={40} />
          </div>
        </div>

        <div className="fan-turbine-info">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <small style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{fan.label}</small>
            {fan.tunable && onApplyPwm ? (
              <Dialog.Root
                open={open}
                onOpenChange={(next) => {
                  if (next && hasPwm) {
                    setDraftPwm(Math.max(minPwm, Math.min(maxPwm, Math.round(Number(fan.pwm)))));
                  }
                  setOpen(next);
                }}
              >
                <Dialog.Trigger className="fan-tune-trigger" aria-label={`调节 ${fan.label} 转速`}>
                  <i className="bi bi-sliders2" aria-hidden="true" />
                  <span>调速</span>
                </Dialog.Trigger>
                <Dialog.Portal>
                  <Dialog.Backdrop className="pro-dialog-backdrop" />
                  <Dialog.Popup className="pro-dialog-popup fan-tune-dialog">
                    <Dialog.Title>{fan.label} · PWM 调速</Dialog.Title>
                    <Dialog.Description>
                      拖动滑块或点击下方挡位可实时预览涡轮转速，点击应用后将切换为固定 PWM 并执行回读校验。
                    </Dialog.Description>

                    <div className="fan-tune-hero">
                      <div className="fan-tune-big-gauge" aria-hidden="true">
                        <svg viewBox="0 0 112 112" className="fan-tune-big-ring">
                          <circle cx="56" cy="56" r={modalRadius} fill="none" stroke="rgba(140,174,218,0.18)" strokeWidth="6" />
                          <circle
                            cx="56"
                            cy="56"
                            r={modalRadius}
                            fill="none"
                            stroke={accent}
                            strokeWidth="6"
                            strokeLinecap="round"
                            strokeDasharray={modalCircumference}
                            strokeDashoffset={modalDashOffset}
                            style={{ transition: 'stroke-dashoffset 220ms ease' }}
                          />
                        </svg>
                        <div className={`fan-turbine-core ${fan.tone === 'amber' ? 'is-amber' : 'is-blue'}`} style={{ width: 76, height: 76 }}>
                          <FanSpinnerIcon pwm={draftPwm} size={58} />
                        </div>
                      </div>
                      <div className="fan-tune-hero-stats">
                        <span className={`el-tag${fan.tone === 'amber' ? ' is-warning' : ''}`}>
                          {airflowLevelLabel(draftPct)}
                        </span>
                        <div className="fan-tune-hero-val">
                          <strong>{draftPct}%</strong>
                          <span>PWM {draftPwm} / {maxPwm}</span>
                        </div>
                        <small style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
                          当前实测：{hasRpm ? `${Math.round(Number(fan.rpm))} RPM` : '—'} · {fan.subtitle}
                        </small>
                      </div>
                    </div>

                    <div className="fan-tune-presets" role="group" aria-label="快捷风速挡位">
                      {QUICK_PWM_PRESETS.map((preset) => {
                        const presetPwm = Math.max(minPwm, Math.min(maxPwm, Math.round(maxPwm * preset.ratio)));
                        const active = Math.abs(draftPwm - presetPwm) <= 3;
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            className={`nas-sim-pill${active ? ' active' : ''}`}
                            style={{ flex: 1, padding: '7px 8px', textAlign: 'center' }}
                            onClick={() => setDraftPwm(presetPwm)}
                          >
                            {preset.label} {Math.round(preset.ratio * 100)}%
                          </button>
                        );
                      })}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 14 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-secondary)' }}>
                        <span>安全最低 PWM {minPwm}</span>
                        <span>最高 PWM {maxPwm}</span>
                      </div>
                      <input
                        className="el-slider"
                        type="range"
                        min={minPwm}
                        max={maxPwm}
                        step="1"
                        value={draftPwm}
                        aria-label={`${fan.label}目标 PWM`}
                        onChange={(event) => setDraftPwm(Number(event.target.value))}
                      />
                    </div>

                    <div className="pro-dialog-actions">
                      <Dialog.Close className="el-btn">取消</Dialog.Close>
                      <button
                        type="button"
                        className="el-btn el-btn-primary"
                        disabled={applying}
                        onClick={() => void applyDraft()}
                      >
                        <i className="bi bi-check2-circle" aria-hidden="true" />
                        {applying ? '正在写入…' : `应用 PWM ${draftPwm}`}
                      </button>
                    </div>
                  </Dialog.Popup>
                </Dialog.Portal>
              </Dialog.Root>
            ) : (
              <span className={`el-tag${fan.tone === 'amber' ? ' is-warning' : ''}`} style={{ padding: '1px 7px', fontSize: 10 }}>
                {fan.modeLabel}
              </span>
            )}
          </div>
          <div className="fan-turbine-rpm">
            <strong>{hasRpm ? Math.round(Number(fan.rpm)) : '—'}</strong>
            <span>RPM</span>
          </div>
          <div className="fan-turbine-sub">
            <span>{fan.subtitle}</span>
            <strong style={{ color: accent, fontFamily: 'var(--font-mono)' }}>
              {pwmPct !== null ? `${pwmPct}% PWM` : 'AUTO'}
            </strong>
          </div>
        </div>
      </div>

      {/* Live Airflow Velocity Wave Strip */}
      <div className="fan-airflow-strip">
        <span className="fan-airflow-label">风道 · {airflowLevelLabel(pwmPct, fan.rpm)}</span>
        <svg viewBox="0 0 110 16" preserveAspectRatio="none" className="fan-airflow-wave" aria-hidden="true">
          <path
            d="M 2 8 Q 16 3, 30 8 T 58 8 T 86 8 T 108 8"
            fill="none"
            stroke={accent}
            strokeWidth="1.8"
            strokeLinecap="round"
            className="pro-airflow-line"
            style={{ '--flow-duration': flowDuration } as CSSProperties}
          />
        </svg>
        <span className="fan-airflow-label" style={{ color: accent, fontWeight: 700 }}>
          {hasPwm ? `PWM ${Math.round(Number(fan.pwm))}` : `${displayPct}%`}
        </span>
      </div>
    </div>
  );
}
