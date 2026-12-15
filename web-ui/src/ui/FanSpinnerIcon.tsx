import type { CSSProperties } from 'react';

export function fanSpinDuration(rpm?: number, pwm?: number): string | null {
  const numericRpm = Number(rpm);
  if (Number.isFinite(numericRpm) && numericRpm > 0) {
    const seconds = Math.max(0.24, Math.min(2.1, 1080 / Math.max(numericRpm, 420)));
    return `${seconds.toFixed(2)}s`;
  }
  const numericPwm = Number(pwm);
  if (Number.isFinite(numericPwm) && numericPwm > 0) {
    const ratio = Math.max(0.15, Math.min(1, numericPwm / 255));
    const seconds = 1.85 - ratio * 1.45;
    return `${seconds.toFixed(2)}s`;
  }
  return null;
}

const BLADE_ANGLES = [0, 51.4, 102.8, 154.2, 205.7, 257.1, 308.5];

export function FanSpinnerIcon({
  rpm,
  pwm,
  size = 34,
  active = true,
  className = '',
}: {
  rpm?: number;
  pwm?: number;
  size?: number;
  active?: boolean;
  className?: string;
}) {
  const duration = fanSpinDuration(rpm, pwm) || (active ? '1.3s' : null);
  const style = duration ? ({ '--fan-duration': duration } as CSSProperties) : undefined;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {/* Subtle static turbine shroud ticks */}
      <circle cx="24" cy="24" r="22" stroke="currentColor" strokeOpacity="0.18" strokeWidth="1.2" strokeDasharray="3 4" />
      {/* 7-blade aerodynamic spinning impeller */}
      <g className={`pro-fan-rotor${!duration ? ' is-paused' : ''}`} style={style}>
        {BLADE_ANGLES.map((angle) => (
          <path
            key={angle}
            d="M 24 21 C 22 14, 25.5 7.5, 31 8.5 C 33.8 9, 34 13.4, 30.2 17.5 C 28 19.8, 25.8 21.3, 24 21 Z"
            fill="currentColor"
            fillOpacity="0.92"
            transform={`rotate(${angle} 24 24)`}
          />
        ))}
        <circle cx="24" cy="24" r="6.2" fill="currentColor" />
        <circle cx="24" cy="24" r="3.1" fill="var(--bg-surface-solid, #121926)" />
        <circle cx="24" cy="24" r="1.2" fill="currentColor" opacity="0.85" />
      </g>
    </svg>
  );
}
