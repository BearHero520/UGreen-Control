import { useId, useMemo } from 'react';
import { formatRate } from '../lib/ini';

export type NetSamplePoint = {
  at: number;
  rx: number;
  tx: number;
};

function buildSmoothPath(values: number[], maxVal: number, w: number, h: number, padY = 8) {
  if (!values.length) return { line: '', area: '', lastX: w, lastY: h - padY };
  const span = Math.max(1, values.length - 1);
  const usableH = h - padY * 2;
  const pts = values.map((v, idx) => {
    const x = (idx / span) * w;
    const ratio = Math.max(0, Math.min(1, v / maxVal));
    const y = h - padY - ratio * usableH;
    return [x, y] as const;
  });

  if (pts.length === 1) {
    const [x, y] = pts[0];
    return {
      line: `M 0 ${y.toFixed(1)} L ${w} ${y.toFixed(1)}`,
      area: `M 0 ${y.toFixed(1)} L ${w} ${y.toFixed(1)} L ${w} ${h} L 0 ${h} Z`,
      lastX: w,
      lastY: y,
    };
  }

  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    const cx = ((x0 + x1) / 2).toFixed(1);
    d += ` C ${cx} ${y0.toFixed(1)}, ${cx} ${y1.toFixed(1)}, ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  const area = `${d} L ${last[0].toFixed(1)} ${h} L 0 ${h} Z`;
  return { line: d, area, lastX: last[0], lastY: last[1] };
}

export function NetSparkline({ samples }: { samples: NetSamplePoint[] }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const w = 360;
  const h = 76;

  const { rxPath, txPath, peak } = useMemo(() => {
    const padded = samples.length >= 2
      ? samples
      : samples.length === 1
        ? [{ ...samples[0], at: samples[0].at - 10 }, samples[0]]
        : [
            { at: 0, rx: 0, tx: 0 },
            { at: 1, rx: 0, tx: 0 },
          ];
    const peakVal = Math.max(64, ...padded.flatMap((s) => [s.rx, s.tx])) * 1.15;
    return {
      rxPath: buildSmoothPath(padded.map((s) => s.rx), peakVal, w, h),
      txPath: buildSmoothPath(padded.map((s) => s.tx), peakVal, w, h),
      peak: peakVal,
    };
  }, [samples]);

  return (
    <div className="net-sparkline-box" aria-label="实时网络吞吐波形图">
      <div className="net-sparkline-meta">
        <span>
          <i className="net-legend-dot is-down" /> 下载曲线
          <i className="net-legend-dot is-up" style={{ marginLeft: 12 }} /> 上传曲线
        </span>
        <span style={{ fontFamily: 'var(--font-mono)' }}>峰值参考 {formatRate(peak)}</span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="net-sparkline-svg" aria-hidden="true">
        <defs>
          <linearGradient id={`${uid}-rxFill`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#409EFF" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#409EFF" stopOpacity="0.01" />
          </linearGradient>
          <linearGradient id={`${uid}-txFill`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#22D3EE" stopOpacity="0.26" />
            <stop offset="100%" stopColor="#22D3EE" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Subtle horizontal reference gridlines */}
        <line x1="0" y1="22" x2={w} y2="22" stroke="rgba(140,174,218,0.12)" strokeDasharray="4 4" />
        <line x1="0" y1="48" x2={w} y2="48" stroke="rgba(140,174,218,0.12)" strokeDasharray="4 4" />

        <path d={rxPath.area} fill={`url(#${uid}-rxFill)`} />
        <path d={txPath.area} fill={`url(#${uid}-txFill)`} />
        <path d={rxPath.line} fill="none" stroke="#409EFF" strokeWidth="2.2" strokeLinecap="round" />
        <path d={txPath.line} fill="none" stroke="#22D3EE" strokeWidth="1.9" strokeLinecap="round" strokeDasharray="4 2" />

        <circle cx={rxPath.lastX} cy={rxPath.lastY} r="3.4" fill="#409EFF" />
        <circle cx={txPath.lastX} cy={txPath.lastY} r="3" fill="#22D3EE" />
      </svg>
    </div>
  );
}
