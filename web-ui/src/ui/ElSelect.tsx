import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type ElSelectOption = {
  value: string;
  label: string;
  description?: string;
  icon?: string;
  badge?: string;
  disabled?: boolean;
};

export function ElSelect({
  value,
  options,
  onChange,
  placeholder = '请选择',
  disabled = false,
  ariaLabel,
  id,
  size = 'default',
  className = '',
}: {
  value: string;
  options: readonly ElSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  id?: string;
  size?: 'default' | 'sm';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const [menuStyle, setMenuStyle] = useState<{ top: number; left: number; width: number; openUp: boolean }>({
    top: 0,
    left: 0,
    width: 220,
    openUp: false,
  });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();

  const selected = useMemo(() => options.find((opt) => opt.value === value) || null, [options, value]);

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const desiredWidth = Math.min(Math.max(rect.width, 184), vw - 16);
    const estimatedHeight = Math.min(280, options.length * 46 + 16);
    const spaceBelow = vh - rect.bottom - (vw <= 767 ? 74 : 12);
    const openUp = spaceBelow < estimatedHeight && rect.top > estimatedHeight;
    const clampedLeft = Math.max(8, Math.min(rect.left, vw - desiredWidth - 8));
    setMenuStyle({
      top: openUp ? rect.top - 6 : rect.bottom + 6,
      left: clampedLeft,
      width: desiredWidth,
      openUp,
    });
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const currentIndex = options.findIndex((o) => o.value === value && !o.disabled);
    setHighlighted(currentIndex >= 0 ? currentIndex : options.findIndex((o) => !o.disabled));

    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onScrollOrResize = () => updatePosition();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, options, value]);

  const moveHighlight = (delta: number) => {
    if (!options.length) return;
    let next = highlighted;
    for (let step = 0; step < options.length; step += 1) {
      next = (next + delta + options.length) % options.length;
      if (!options[next].disabled) {
        setHighlighted(next);
        break;
      }
    }
  };

  const commit = (opt: ElSelectOption) => {
    if (opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div className={`el-dropdown-root${size === 'sm' ? ' is-sm' : ''}${className ? ` ${className}` : ''}`}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        disabled={disabled}
        className={`el-dropdown-trigger${open ? ' is-open' : ''}${size === 'sm' ? ' is-sm' : ''}`}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            if (!open) setOpen(true);
            else moveHighlight(1);
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) setOpen(true);
            else moveHighlight(-1);
          } else if (event.key === 'Enter' || event.key === ' ') {
            if (open && highlighted >= 0 && options[highlighted]) {
              event.preventDefault();
              commit(options[highlighted]);
            }
          }
        }}
      >
        <span className="el-dropdown-value">
          {selected?.icon ? <i className={`bi ${selected.icon}`} aria-hidden="true" /> : null}
          <span className={selected ? '' : 'is-placeholder'}>{selected ? selected.label : placeholder}</span>
          {selected?.badge ? <span className="el-dropdown-inline-badge">{selected.badge}</span> : null}
        </span>
        <i className={`bi bi-chevron-down el-dropdown-arrow${open ? ' is-open' : ''}`} aria-hidden="true" />
      </button>

      {open
        ? createPortal(
            <div
              ref={menuRef}
              id={listId}
              role="listbox"
              aria-label={ariaLabel || placeholder}
              className={`el-dropdown-popper${menuStyle.openUp ? ' is-up' : ''}`}
              style={{
                top: menuStyle.top,
                left: menuStyle.left,
                minWidth: menuStyle.width,
                maxWidth: 'calc(100vw - 16px)',
              }}
            >
              <div className="el-dropdown-scroll">
                {options.map((opt, idx) => {
                  const isSelected = opt.value === value;
                  const isHighlighted = idx === highlighted;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      disabled={opt.disabled}
                      className={`el-dropdown-option${isSelected ? ' is-selected' : ''}${isHighlighted ? ' is-highlighted' : ''}`}
                      onMouseEnter={() => {
                        if (!opt.disabled) setHighlighted(idx);
                      }}
                      onClick={() => commit(opt)}
                    >
                      <span className="el-dropdown-option-main">
                        {opt.icon ? <i className={`bi ${opt.icon}`} aria-hidden="true" /> : null}
                        <span className="el-dropdown-option-copy">
                          <strong>{opt.label}</strong>
                          {opt.description ? <small>{opt.description}</small> : null}
                        </span>
                      </span>
                      <span className="el-dropdown-option-right">
                        {opt.badge ? <span className="el-dropdown-inline-badge">{opt.badge}</span> : null}
                        {isSelected ? <i className="bi bi-check2 el-dropdown-check" aria-hidden="true" /> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
