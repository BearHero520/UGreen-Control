import { Dialog } from '@base-ui/react/dialog';
import { useCallback, useRef, useState } from 'react';
import {
  clamp01,
  clampByte,
  hexToHsv,
  hexToRgbTuple,
  hsvToHex,
  hsvToRgb,
  rgbToHsv,
  rgbTupleToHex,
  type HsvColor,
} from '../lib/colorMath';

const QUICK_COLORS = [
  '#409eff',
  '#00ff00',
  '#67c23a',
  '#ffff00',
  '#e6a23c',
  '#f56c6c',
  '#0064ff',
  '#22d3ee',
  '#a000ff',
  '#ff00ff',
  '#ffffff',
  '#280050',
];

export function ColorPicker({
  value,
  label,
  onChange,
}: {
  value: string;
  label: string;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [hsv, setHsv] = useState<HsvColor>(() => hexToHsv(value));
  const [hexInput, setHexInput] = useState(value);
  const initialRef = useRef(value);
  const svRef = useRef<HTMLDivElement | null>(null);
  const hueRef = useRef<HTMLDivElement | null>(null);

  const [r, g, b] = hsvToRgb(hsv.h, hsv.s, hsv.v);
  const currentHex = hsvToHex(hsv);
  const validHex = /^#[\da-f]{6}$/i.test(hexInput.trim());

  const applyHsv = useCallback(
    (next: HsvColor) => {
      setHsv(next);
      const nextHex = hsvToHex(next);
      setHexInput(nextHex);
      onChange(nextHex);
    },
    [onChange],
  );

  const updateSvFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      const box = svRef.current?.getBoundingClientRect();
      if (!box || box.width <= 0 || box.height <= 0) return;
      const s = clamp01((clientX - box.left) / box.width);
      const v = clamp01(1 - (clientY - box.top) / box.height);
      applyHsv({ h: hsv.h, s, v });
    },
    [applyHsv, hsv.h],
  );

  const updateHueFromPointer = useCallback(
    (clientX: number) => {
      const box = hueRef.current?.getBoundingClientRect();
      if (!box || box.width <= 0) return;
      const ratio = clamp01((clientX - box.left) / box.width);
      const h = Math.min(359.9, ratio * 360);
      applyHsv({ h, s: hsv.s, v: hsv.v });
    },
    [applyHsv, hsv.s, hsv.v],
  );

  const updateRgbChannel = (channel: 0 | 1 | 2, raw: string) => {
    const parsed = Number.parseInt(raw, 10);
    const val = Number.isFinite(parsed) ? clampByte(parsed) : 0;
    const nextRgb: [number, number, number] = [r, g, b];
    nextRgb[channel] = val;
    const nextHsv = rgbToHsv(nextRgb[0], nextRgb[1], nextRgb[2]);
    // Keep current hue if monochrome so dragging stays natural
    if (nextHsv.s === 0) nextHsv.h = hsv.h;
    setHsv(nextHsv);
    const nextHex = rgbTupleToHex(nextRgb[0], nextRgb[1], nextRgb[2]);
    setHexInput(nextHex);
    onChange(nextHex);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      initialRef.current = value;
      setHsv(hexToHsv(value));
      setHexInput(value);
    }
    setOpen(nextOpen);
  };

  const handleCancel = () => {
    onChange(initialRef.current);
    setOpen(false);
  };

  const huePureHex = hsvToHex({ h: hsv.h, s: 1, v: 1 });

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Trigger
        className="color-swatch-trigger"
        aria-label={`${label}，当前 ${value}`}
        title={`点击拖拽调色 (${value.toUpperCase()})`}
        style={{ backgroundColor: value }}
      />
      <Dialog.Portal>
        <Dialog.Backdrop className="pro-dialog-backdrop" onClick={handleCancel} />
        <Dialog.Popup className="pro-dialog-popup color-picker-popup">
          <Dialog.Title>{label}</Dialog.Title>
          <Dialog.Description>
            直接拖拽色板与色相条即可实时调色，左侧实体机灯效同步预览，点击“使用此颜色”确认。
          </Dialog.Description>

          {/* 2D Saturation / Brightness Draggable Canvas */}
          <div
            ref={svRef}
            className="hsv-sv-board"
            role="slider"
            tabIndex={0}
            aria-label="拖拽选择饱和度与明度"
            aria-valuetext={`${currentHex.toUpperCase()}`}
            style={{ backgroundColor: huePureHex }}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              updateSvFromPointer(event.clientX, event.clientY);
            }}
            onPointerMove={(event) => {
              if (event.buttons === 0 && event.pointerType === 'mouse') return;
              if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                updateSvFromPointer(event.clientX, event.clientY);
              }
            }}
            onKeyDown={(event) => {
              const step = event.shiftKey ? 0.1 : 0.03;
              if (event.key === 'ArrowRight') {
                event.preventDefault();
                applyHsv({ h: hsv.h, s: clamp01(hsv.s + step), v: hsv.v });
              } else if (event.key === 'ArrowLeft') {
                event.preventDefault();
                applyHsv({ h: hsv.h, s: clamp01(hsv.s - step), v: hsv.v });
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                applyHsv({ h: hsv.h, s: hsv.s, v: clamp01(hsv.v + step) });
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                applyHsv({ h: hsv.h, s: hsv.s, v: clamp01(hsv.v - step) });
              }
            }}
          >
            <span
              className="hsv-sv-puck"
              style={{
                left: `${hsv.s * 100}%`,
                top: `${(1 - hsv.v) * 100}%`,
                backgroundColor: currentHex,
              }}
            />
          </div>

          {/* Draggable Full-Spectrum Rainbow Hue Slider */}
          <div
            ref={hueRef}
            className="hsv-hue-bar"
            role="slider"
            tabIndex={0}
            aria-label="拖拽选择色相"
            aria-valuemin={0}
            aria-valuemax={360}
            aria-valuenow={Math.round(hsv.h)}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              updateHueFromPointer(event.clientX);
            }}
            onPointerMove={(event) => {
              if (event.buttons === 0 && event.pointerType === 'mouse') return;
              if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                updateHueFromPointer(event.clientX);
              }
            }}
            onKeyDown={(event) => {
              const step = event.shiftKey ? 15 : 5;
              if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
                event.preventDefault();
                applyHsv({ h: (hsv.h + step) % 360, s: hsv.s, v: hsv.v });
              } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
                event.preventDefault();
                applyHsv({ h: (hsv.h - step + 360) % 360, s: hsv.s, v: hsv.v });
              }
            }}
          >
            <span
              className="hsv-hue-thumb"
              style={{
                left: `${(hsv.h / 360) * 100}%`,
                backgroundColor: huePureHex,
              }}
            />
          </div>

          {/* Live Orb + HEX + R/G/B Fine Inputs */}
          <div className="hsv-inputs-row">
            <span
              className="hsv-live-orb"
              style={{
                backgroundColor: currentHex,
                boxShadow: `0 0 18px ${currentHex}`,
              }}
            />
            <label className="hsv-field hsv-field-hex">
              <span>HEX</span>
              <input
                className="el-input"
                value={hexInput}
                maxLength={7}
                spellCheck={false}
                autoComplete="off"
                aria-label="HEX 色值"
                aria-invalid={!validHex}
                onChange={(event) => {
                  const raw = event.target.value;
                  setHexInput(raw);
                  const rgb = hexToRgbTuple(raw);
                  if (rgb) {
                    const nextHsv = rgbToHsv(rgb[0], rgb[1], rgb[2]);
                    if (nextHsv.s === 0) nextHsv.h = hsv.h;
                    setHsv(nextHsv);
                    onChange(rgbTupleToHex(rgb[0], rgb[1], rgb[2]));
                  }
                }}
              />
            </label>
            <label className="hsv-field">
              <span>R</span>
              <input
                className="el-input"
                type="number"
                min={0}
                max={255}
                value={r}
                aria-label="红色通道 R"
                onChange={(event) => updateRgbChannel(0, event.target.value)}
              />
            </label>
            <label className="hsv-field">
              <span>G</span>
              <input
                className="el-input"
                type="number"
                min={0}
                max={255}
                value={g}
                aria-label="绿色通道 G"
                onChange={(event) => updateRgbChannel(1, event.target.value)}
              />
            </label>
            <label className="hsv-field">
              <span>B</span>
              <input
                className="el-input"
                type="number"
                min={0}
                max={255}
                value={b}
                aria-label="蓝色通道 B"
                onChange={(event) => updateRgbChannel(2, event.target.value)}
              />
            </label>
          </div>

          {/* Curated Quick Swatches */}
          <div className="color-swatches-grid" aria-label="快捷灯色">
            {QUICK_COLORS.map((color) => (
              <button
                type="button"
                key={color}
                aria-label={color}
                aria-pressed={currentHex.toLowerCase() === color}
                style={{ backgroundColor: color }}
                onClick={() => {
                  const nextHsv = hexToHsv(color);
                  setHsv(nextHsv);
                  setHexInput(color);
                  onChange(color);
                }}
              >
                {currentHex.toLowerCase() === color ? '✓' : ''}
              </button>
            ))}
          </div>

          <div className="pro-dialog-actions">
            <button type="button" className="el-btn" onClick={handleCancel}>
              取消
            </button>
            <button
              type="button"
              className="el-btn el-btn-primary"
              disabled={!validHex}
              onClick={() => {
                onChange(currentHex.toLowerCase());
                setOpen(false);
              }}
            >
              使用此颜色
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
