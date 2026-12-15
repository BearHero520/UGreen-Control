import { Dialog } from '@base-ui/react/dialog';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { boundedInt, hexToRgb, parseIni, type IniData } from '../lib/ini';
import { resolveLedCapability, type PhysicalLedState } from '../lib/ledPhysics';
import { settledValues, singleFlight } from '../lib/singleFlight';
import { AboutPage, type AboutInfo } from './AboutPage';
import { ActivityPage } from './ActivityPage';
import { BiosPage } from './BiosPage';
import { DevicesPage } from './DevicesPage';
import { LightingPage } from './LightingPage';
import type { NetSamplePoint } from './NetSparkline';
import { OverviewPage, type MappingItem, type StatusData } from './OverviewPage';

type Route = 'overview' | 'lighting' | 'activity' | 'devices' | 'bios' | 'about';
type Toast = { message: string; type: 'ok' | 'err' } | null;
type HardwareData = Record<string, unknown>;
type BiosData = Record<string, unknown>;
type ThemeMode = 'dark' | 'light';

const routeInfo: Record<Route, { title: string; description: string; icon: string }> = {
  overview: { title: '实体机概览', description: '实时查看 NAS 实体机灯位闪烁状态、散热风道、网速与硬盘活动。', icon: 'bi-grid-1x2-fill' },
  lighting: { title: '灯光工作室', description: '实时预览实体机灯效，定制硬盘、网络与电源指示灯 RGB 配色。', icon: 'bi-lightbulb-fill' },
  activity: { title: '活动闪烁提示', description: '配置磁盘读写与网络流量三档闪动阈值与频率。', icon: 'bi-activity' },
  devices: { title: '设备与诊断', description: '管理盘位映射、机型后端、低唤醒频率与应用诊断日志。', icon: 'bi-hdd-rack-fill' },
  bios: { title: 'BIOS 温控与电源', description: '安全管理已支持机型的风扇曲线、来电启动、网络唤醒与定时开关机。', icon: 'bi-motherboard-fill' },
  about: { title: '关于工具箱', description: '查看应用版本、在线更新检查、测试交流群与项目说明。', icon: 'bi-info-circle-fill' },
};

const navItems: Array<{ route: Route; label: string; shortLabel: string; icon: string }> = [
  { route: 'overview', label: '实体机概览', shortLabel: '概览', icon: 'bi-grid-1x2-fill' },
  { route: 'lighting', label: '灯光工作室', shortLabel: '灯光', icon: 'bi-lightbulb-fill' },
  { route: 'activity', label: '活动闪烁', shortLabel: '闪动', icon: 'bi-activity' },
  { route: 'devices', label: '设备与诊断', shortLabel: '设备', icon: 'bi-hdd-rack-fill' },
  { route: 'bios', label: 'BIOS 温控', shortLabel: 'BIOS', icon: 'bi-motherboard-fill' },
  { route: 'about', label: '关于项目', shortLabel: '关于', icon: 'bi-info-circle-fill' },
];

const diskStates = [
  { key: 'active', color: '0 255 0', brightness: 128 },
  { key: 'idle', color: '255 255 0', brightness: 64 },
  { key: 'standby', color: '0 100 255', brightness: 40 },
  { key: 'deep_sleep', color: '40 0 80', brightness: 24 },
  { key: 'offline', color: 'off', brightness: 0 },
];

const networkStates = [
  { key: 'disconnected', color: '255 0 0', brightness: 64 },
  { key: 'connected', color: '0 80 255', brightness: 48 },
  { key: 'vpn', color: '160 0 255', brightness: 64 },
];

const modeLabels: Record<string, string> = { off: '关闭全部', on: '开启全部', smart: '智能模式' };

function normalizeRoute(value: string): Route {
  return value in routeInfo ? (value as Route) : 'overview';
}

function lightingSettingsLines(settings: IniData, diskLedAvailable: boolean, networkLedAvailable: boolean) {
  const lines: string[] = [];
  if (diskLedAvailable) {
    for (const state of diskStates) {
      lines.push(`disk_colors.${state.key}=${state.key === 'offline' ? 'off' : settings.disk_colors?.[state.key] || state.color}`);
      lines.push(`disk_brightness.${state.key}=${boundedInt(settings.disk_brightness?.[state.key], 0, 255, state.brightness)}`);
    }
  }
  if (networkLedAvailable) {
    for (const state of networkStates) {
      lines.push(`netdev_colors.${state.key}=${settings.netdev_colors?.[state.key] || state.color}`);
      lines.push(`netdev_brightness.${state.key}=${boundedInt(settings.netdev_brightness?.[state.key], 0, 255, state.brightness)}`);
    }
  }
  const power = settings.power || {};
  lines.push(
    `power.smart_color=${power.smart_color || '100 100 100'}`,
    `power.all_on_color=${power.all_on_color || '180 180 180'}`,
    `power.brightness=${boundedInt(power.brightness, 0, 255, 40)}`,
  );
  const night = settings.night || {};
  const nightMode = ['off', 'on', 'schedule'].includes(night.mode || '') ? night.mode : 'off';
  lines.push(
    `night.mode=${nightMode}`,
    `night.start=${night.start || '22:00'}`,
    `night.end=${night.end || '07:00'}`,
    `night.brightness_percent=${boundedInt(night.brightness_percent, 5, 80, 25)}`,
  );
  return lines;
}

export function App() {
  const [route, setRoute] = useState<Route>(() => normalizeRoute(location.hash.slice(1)));
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      return localStorage.getItem('ugreen-ui-pro-theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  const [status, setStatus] = useState<StatusData | null>(null);
  const [netHistory, setNetHistory] = useState<NetSamplePoint[]>([]);
  const [mapping, setMapping] = useState<MappingItem[]>([]);
  const [settings, setSettings] = useState<IniData>({});
  const [savedSettings, setSavedSettings] = useState<IniData>({});
  const [hardware, setHardware] = useState<HardwareData>({});
  const [bios, setBios] = useState<BiosData | null>(null);
  const [aboutInfo, setAboutInfo] = useState<AboutInfo | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<Toast>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const navRef = useRef<HTMLElement | null>(null);
  const mobileNavRef = useRef<HTMLElement | null>(null);
  const [navIndicator, setNavIndicator] = useState<{ x: number; y: number; width: number; height: number; visible: boolean }>({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    visible: false,
  });
  const [mobileIndicator, setMobileIndicator] = useState<{ x: number; y: number; width: number; height: number; visible: boolean }>({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    visible: false,
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('ugreen-ui-pro-theme', theme);
    } catch {
      /* ignore storage restrictions */
    }
  }, [theme]);

  const showToast = useCallback((message: string, type: 'ok' | 'err' = 'ok') => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ message, type });
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const [refreshOnce] = useState(() =>
    singleFlight(async () => {
      setRefreshing(true);
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 30000);
      const options = { signal: controller.signal };
      try {
        const [nextStatus, nextMapping, nextHardware, nextBios] = await settledValues([
          api<StatusData>('/status', options),
          api<{ mapping?: MappingItem[] }>('/mapping', options),
          api<HardwareData>('/hardware/status', options),
          api<BiosData>('/bios/status', options),
        ] as const);
        setStatus(nextStatus);
        setNetHistory((prev) => {
          const rx = Math.max(0, Number(nextStatus.net_rx_kbps) || 0);
          const tx = Math.max(0, Number(nextStatus.net_tx_kbps) || 0);
          const next = [...prev, { at: Date.now(), rx, tx }];
          return next.slice(-24);
        });
        setMapping(nextMapping.mapping || []);
        setHardware(nextHardware);
        setBios(nextBios);
      } finally {
        window.clearTimeout(timeout);
        setRefreshing(false);
      }
    }),
  );

  const refresh = useCallback(
    async (notifyOnError = false) => {
      try {
        await refreshOnce();
      } catch (error) {
        if (notifyOnError) showToast(error instanceof Error ? error.message : '状态刷新失败', 'err');
      }
    },
    [refreshOnce, showToast],
  );

  const loadSettings = useCallback(async () => {
    const data = await api<{ raw?: string }>('/settings');
    const parsed = parseIni(data.raw || '');
    setSettings(parsed);
    setSavedSettings(parsed);
  }, []);

  useEffect(() => {
    const syncRoute = () => setRoute(normalizeRoute(location.hash.slice(1)));
    window.addEventListener('hashchange', syncRoute);
    return () => window.removeEventListener('hashchange', syncRoute);
  }, []);

  useEffect(() => {
    void loadSettings().catch((error) => showToast(error instanceof Error ? error.message : '读取设置失败', 'err'));
    void refresh();
    const interval = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 10000);
    const onVisible = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadSettings, refresh, showToast]);

  useEffect(() => {
    void api<AboutInfo>('/about/info').then(setAboutInfo).catch(() => setAboutInfo(null));
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
  }, []);

  const navigate = useCallback((next: Route) => {
    setRoute(next);
    if (location.hash !== `#${next}`) location.hash = next;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const saveSettings = useCallback(
    async (lines: string[], successMessage: string) => {
      await api('/settings', { method: 'POST', body: lines.join('\n') });
      await api('/daemon/start', { method: 'POST', body: '' });
      await Promise.all([loadSettings(), refresh()]);
      showToast(successMessage);
    },
    [loadSettings, refresh, showToast],
  );

  const setMode = useCallback(
    async (mode: string) => {
      if (!modeLabels[mode]) return;
      try {
        const data = await api<{ mode?: string }>('/mode', {
          method: 'POST',
          query: `mode=${encodeURIComponent(mode)}`,
          body: '',
        });
        setStatus((current) => ({ ...current, mode: data.mode || mode }));
        showToast(`已切换到${modeLabels[data.mode || mode] || mode}`);
        await refresh();
      } catch (error) {
        showToast(error instanceof Error ? error.message : '模式切换失败', 'err');
      }
    },
    [refresh, showToast],
  );

  const quickFanMode = useCallback(
    async (mode: 'auto' | 'quiet' | 'balanced' | 'full') => {
      if (!bios?.supported) return;
      const writeRequired = Boolean(bios.write_confirmation_required);
      const writeReady = !writeRequired || Boolean(bios.write_confirmation_acknowledged);
      if (!writeReady) {
        showToast('请先在「BIOS 温控」页确认受保护写入风险后再调整风扇', 'err');
        navigate('bios');
        return;
      }
      const confirmQ = 'confirm=firmware-reversed';
      const minPwm = Math.max(40, Number(bios.min_pwm) || 40);
      const maxPwm = Math.min(255, Number(bios.max_pwm) || 255);
      try {
        if (mode === 'auto') {
          const stock = ((bios.fan_curve as Record<string, unknown> | undefined)?.stock_curve || {}) as Record<string, unknown>;
          const curveMode = stock.available ? String(stock.profile || 'custom') : 'custom';
          await api('/bios/fan-curve', {
            method: 'POST',
            query: `action=start&mode=${encodeURIComponent(curveMode)}&${confirmQ}`,
            body: '',
          });
          showToast('已切换风扇为自动温控模式');
        } else {
          const ratio = mode === 'quiet' ? 0.4 : mode === 'balanced' ? 0.65 : 1;
          const targetPwm = Math.max(minPwm, Math.min(maxPwm, Math.round(maxPwm * ratio)));
          await api('/bios/fan-curve', { method: 'POST', query: `action=stop&${confirmQ}`, body: '' }).catch(() => {});
          if (bios.cpu_fan_present !== false) {
            await api('/bios/fan', { method: 'POST', query: `channel=cpu&pwm=${targetPwm}&${confirmQ}`, body: '' });
          }
          await api('/bios/fan', {
            method: 'POST',
            query: `channel=${bios.fan_write_target === 'all' ? 'all' : 'sys'}&pwm=${targetPwm}&${confirmQ}`,
            body: '',
          });
          const labels = { quiet: '静音巡航', balanced: '均衡散热', full: '全速强冷' };
          showToast(`风扇已切换为${labels[mode]}（PWM ${targetPwm}）`);
        }
        await refresh();
      } catch (error) {
        showToast(error instanceof Error ? error.message : '风扇模式切换失败', 'err');
      }
    },
    [bios, navigate, refresh, showToast],
  );

  const applyFanPwm = useCallback(
    async (channel: 'cpu' | 'sys' | 'all', pwm: number) => {
      if (!bios?.supported) return;
      const writeRequired = Boolean(bios.write_confirmation_required);
      const writeReady = !writeRequired || Boolean(bios.write_confirmation_acknowledged);
      if (!writeReady) {
        showToast('请先在「BIOS 温控」页确认受保护写入风险后再调整风扇', 'err');
        navigate('bios');
        return;
      }
      const confirmQ = 'confirm=firmware-reversed';
      try {
        await api('/bios/fan-curve', { method: 'POST', query: `action=stop&${confirmQ}`, body: '' }).catch(() => {});
        await api('/bios/fan', {
          method: 'POST',
          query: `channel=${channel}&pwm=${Math.round(pwm)}&${confirmQ}`,
          body: '',
        });
        const label = channel === 'cpu' ? 'CPU 风扇' : '系统风扇';
        showToast(`${label}已微调至 PWM ${Math.round(pwm)}`);
        await refresh();
      } catch (error) {
        showToast(error instanceof Error ? error.message : '风扇微调失败', 'err');
      }
    },
    [bios, navigate, refresh, showToast],
  );

  const toggleNightQuick = useCallback(
    async (nextMode: 'off' | 'on' | 'schedule') => {
      const start = settings.night?.start || '22:00';
      const end = settings.night?.end || '07:00';
      const pct = boundedInt(settings.night?.brightness_percent, 5, 80, 25);
      try {
        await saveSettings(
          [
            `night.mode=${nextMode}`,
            `night.start=${start}`,
            `night.end=${end}`,
            `night.brightness_percent=${pct}`,
          ],
          nextMode === 'on'
            ? `已开启夜间低亮模式（亮度降至 ${pct}%）`
            : nextMode === 'schedule'
              ? `已启用定时夜间降亮（${start}–${end}，亮度 ${pct}%）`
              : '已关闭夜间低亮模式，恢复正常亮度',
        );
      } catch (error) {
        showToast(error instanceof Error ? error.message : '切换夜间模式失败', 'err');
      }
    },
    [saveSettings, settings.night, showToast],
  );

  const locateLed = useCallback(
    async (led: PhysicalLedState) => {
      // Uses existing CGI /led/set endpoint -> bundled ugreen_leds_cli
      const [r, g, b] = hexToRgb('#409eff');
      try {
        await api('/led/set', {
          method: 'POST',
          query: `led=${encodeURIComponent(led.id)}&r=${r}&g=${g}&b=${b}&brightness=220`,
          body: '',
        });
        showToast(`已向 ${led.label} 发送 Element Blue 高亮定位脉冲`);
      } catch (error) {
        showToast(error instanceof Error ? error.message : '定位指示灯失败', 'err');
      }
    },
    [showToast],
  );

  const ledCap = useMemo(() => resolveLedCapability(hardware), [hardware]);
  const diskLedAvailable = ledCap.hasDiskLeds;
  const networkLedAvailable = ledCap.hasNetworkLed;
  const lightingDirty = useMemo(() => {
    const draftLines = lightingSettingsLines(settings, diskLedAvailable, networkLedAvailable).join('\n');
    const savedLines = lightingSettingsLines(savedSettings, diskLedAvailable, networkLedAvailable).join('\n');
    return Object.keys(savedSettings).length > 0 && draftLines !== savedLines;
  }, [settings, savedSettings, diskLedAvailable, networkLedAvailable]);

  useEffect(() => {
    if (route === 'activity' && !ledCap.supportsActivityPage) {
      navigate(ledCap.power26 ? 'lighting' : 'overview');
    }
  }, [route, ledCap.supportsActivityPage, ledCap.power26, navigate]);

  const revertLighting = useCallback(() => {
    setSettings(savedSettings);
    showToast('已撤销未保存的灯光修改');
  }, [savedSettings, showToast]);

  const saveLighting = useCallback(
    () => saveSettings(lightingSettingsLines(settings, diskLedAvailable, networkLedAvailable), '灯光设置已保存'),
    [saveSettings, settings, diskLedAvailable, networkLedAvailable],
  );

  const applyPower26 = useCallback(
    async (color: string, effect: string, threshold: number, off: boolean) => {
      const data = await api<{ message?: string; mode?: string }>('/power26/apply', {
        method: 'POST',
        query: `color=${encodeURIComponent(color)}&effect=${encodeURIComponent(off ? 'off' : effect)}&threshold=${threshold}`,
        body: '',
      });
      setStatus((current) => ({ ...current, mode: data.mode || (off ? 'off' : 'on') }));
      await Promise.all([loadSettings(), refresh()]);
      showToast(data.message || (off ? '电源灯已关闭' : '480T 电源灯设置已应用'));
    },
    [loadSettings, refresh, showToast],
  );

  const power26 = ledCap.power26;
  const running = status ? status.daemon === 'running' : null;
  const currentMode = status?.mode || settings.mode?.global || 'smart';
  const meta = routeInfo[route];
  const isLedRoute = route === 'overview' || route === 'lighting' || route === 'activity';
  const isNavItemAvailable = useCallback(
    (itemRoute: Route) => {
      if (itemRoute === 'bios') return Boolean(bios?.supported);
      if (itemRoute === 'activity') return ledCap.supportsActivityPage;
      return true;
    },
    [bios?.supported, ledCap.supportsActivityPage],
  );

  const syncNavIndicators = useCallback(() => {
    const measure = (container: HTMLElement | null, selector: string) => {
      if (!container) return { x: 0, y: 0, width: 0, height: 0, visible: false };
      const activeEl = container.querySelector<HTMLElement>(selector);
      if (!activeEl || activeEl.offsetWidth === 0 || activeEl.offsetHeight === 0) {
        return { x: 0, y: 0, width: 0, height: 0, visible: false };
      }
      return {
        x: activeEl.offsetLeft,
        y: activeEl.offsetTop,
        width: activeEl.offsetWidth,
        height: activeEl.offsetHeight,
        visible: true,
      };
    };
    setNavIndicator(measure(navRef.current, '.pro-nav-item.active'));
    setMobileIndicator(measure(mobileNavRef.current, '.pro-mobile-tab.active'));
  }, []);

  useLayoutEffect(() => {
    syncNavIndicators();
    const raf = window.requestAnimationFrame(syncNavIndicators);
    window.addEventListener('resize', syncNavIndicators);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncNavIndicators) : null;
    if (ro && navRef.current) ro.observe(navRef.current);
    if (ro && mobileNavRef.current) ro.observe(mobileNavRef.current);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', syncNavIndicators);
      ro?.disconnect();
    };
  }, [route, bios?.supported, ledCap.supportsActivityPage, syncNavIndicators]);

  return (
    <div className="pro-shell">
      {/* Left Element Plus Blue Navigation Rail */}
      <aside className="pro-rail" aria-label="主导航">
        <div className="pro-brand">
          <div className="pro-brand-logo-wrap">
            <img src="./images/logo.png?v=2.1.0-toolbox" alt="UGREEN工具箱" className="pro-brand-logo" />
          </div>
          <div className="pro-brand-text">
            <strong>UGREEN工具箱</strong>
            <span>BearHero · fnOS</span>
          </div>
        </div>

        <nav className="pro-nav" ref={navRef}>
          <span
            className={`pro-nav-indicator${navIndicator.visible ? ' is-visible' : ''}`}
            aria-hidden="true"
            style={{
              width: `${navIndicator.width}px`,
              height: `${navIndicator.height}px`,
              transform: `translate3d(${navIndicator.x}px, ${navIndicator.y}px, 0)`,
            }}
          />
          {navItems.map((item) => {
            const available = isNavItemAvailable(item.route);
            const active = item.route === route;
            return (
              <button
                key={item.route}
                type="button"
                className={`pro-nav-item${active ? ' active' : ''}`}
                aria-current={active ? 'page' : undefined}
                hidden={!available}
                onClick={() => navigate(item.route)}
              >
                <i className={`bi ${item.icon}`} aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="pro-rail-footer">
          <div className="pro-service-pill">
            <span className={`pro-pulse-dot${running === true ? ' online' : running === false ? ' offline' : ''}`} />
            <span>{running === null ? '正在连接守护…' : running ? '灯控服务运行中' : '后台服务已停止'}</span>
          </div>
          <div className="pro-rail-meta">
            <span>v{aboutInfo?.version || '—'}</span>
            <span>BearHero</span>
          </div>
        </div>
      </aside>

      {/* Main Workspace */}
      <main className="pro-main" id="appMain">
        <header className="pro-topbar">
          <div className="pro-topbar-title" key={route}>
            <span className="pro-topbar-icon">
              <i className={`bi ${meta.icon}`} aria-hidden="true" />
            </span>
            <div className="pro-topbar-copy">
              <h1>{meta.title}</h1>
              <p>{meta.description}</p>
            </div>
          </div>

          <div className="pro-topbar-actions">
            {/* Quick Mode Glowing Pill Orbs — only on LED routes and when supported by hardware */}
            {isLedRoute && ledCap.supportsThreeModes ? (
              <div className="pro-mode-orbs" role="group" aria-label="全局灯光模式">
                {(
                  [
                    ['smart', 'bi-stars', '智能', 'is-smart'],
                    ['on', 'bi-brightness-high-fill', '常亮', 'is-on'],
                    ['off', 'bi-power', '关灯', 'is-off'],
                  ] as const
                ).map(([value, icon, label, cls]) => (
                  <button
                    key={value}
                    type="button"
                    className={`pro-orb-btn ${cls}${currentMode === value ? ' active' : ''}`}
                    aria-pressed={currentMode === value}
                    onClick={() => void setMode(value)}
                  >
                    <i className={`bi ${icon}`} aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            ) : isLedRoute && ledCap.available && ledCap.power26 ? (
              <div className="pro-mode-orbs" role="group" aria-label="电源灯开关">
                <button
                  type="button"
                  className={`pro-orb-btn is-on${currentMode !== 'off' ? ' active' : ''}`}
                  aria-pressed={currentMode !== 'off'}
                  onClick={() => void setMode('on')}
                >
                  <i className="bi bi-brightness-high-fill" aria-hidden="true" />
                  <span>开启电源灯</span>
                </button>
                <button
                  type="button"
                  className={`pro-orb-btn is-off${currentMode === 'off' ? ' active' : ''}`}
                  aria-pressed={currentMode === 'off'}
                  onClick={() => void setMode('off')}
                >
                  <i className="bi bi-power" aria-hidden="true" />
                  <span>关灯</span>
                </button>
              </div>
            ) : null}

            <div className="pro-topbar-tools">
              <button
                type="button"
                className="pro-icon-btn"
                title={theme === 'dark' ? '切换 Element 亮蓝模式' : '切换暗夜硬件驾驶舱'}
                aria-label="切换明暗主题"
                onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              >
                <i className={`bi ${theme === 'dark' ? 'bi-sun-fill' : 'bi-moon-stars-fill'}`} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="pro-icon-btn"
                title="刷新实时状态"
                aria-label="刷新实时状态"
                disabled={refreshing}
                onClick={() => void refresh(true)}
              >
                <i className={`bi bi-arrow-clockwise${refreshing ? ' pro-refresh-spin' : ''}`} aria-hidden="true" />
              </button>

              <Dialog.Root>
                <Dialog.Trigger className="pro-icon-btn" title="硬件安全说明" aria-label="硬件安全说明">
                  <i className="bi bi-shield-check" aria-hidden="true" />
                </Dialog.Trigger>
                <Dialog.Portal>
                  <Dialog.Backdrop className="pro-dialog-backdrop" />
                  <Dialog.Popup className="pro-dialog-popup">
                    <Dialog.Title>UGREEN工具箱</Dialog.Title>
                    <Dialog.Description>
                      所有灯光控制均经由 CGI API 转交应用内置 ugreen_leds_cli 执行；BIOS 风扇与电源控制严格由 UGREEN-NAS-Hardware 受保护后端完成，界面绝不绕过硬件安全保护。
                    </Dialog.Description>
                    <div className="pro-dialog-actions">
                      <Dialog.Close className="el-btn el-btn-primary">知道了</Dialog.Close>
                    </div>
                  </Dialog.Popup>
                </Dialog.Portal>
              </Dialog.Root>
            </div>
          </div>
        </header>

        {toast ? (
          <div className={`pro-toast ${toast.type}`} role="status" aria-live="polite">
            <i className={`bi ${toast.type === 'ok' ? 'bi-check-circle-fill' : 'bi-exclamation-triangle-fill'}`} aria-hidden="true" />
            <span>{toast.message}</span>
          </div>
        ) : null}

        <OverviewPage
          hidden={route !== 'overview'}
          status={status}
          mapping={mapping}
          settings={settings}
          hardware={hardware}
          bios={bios}
          ledCapability={ledCap}
          currentMode={currentMode}
          netHistory={netHistory}
          onModeChange={(mode) => void setMode(mode)}
          onNightModeChange={toggleNightQuick}
          onQuickFanMode={quickFanMode}
          onApplyFanPwm={applyFanPwm}
          onDevices={() => navigate('devices')}
          onLighting={() => navigate('lighting')}
          onBios={() => navigate('bios')}
          onLocateLed={locateLed}
        />

        <LightingPage
          hidden={route !== 'lighting'}
          status={status}
          mapping={mapping}
          hardware={hardware}
          settings={settings}
          dirty={lightingDirty}
          ledCapability={ledCap}
          power26={power26}
          n76Direct={hardware.backend_active === 'n76-direct'}
          networkLedAvailable={networkLedAvailable}
          onSettingsChange={setSettings}
          onRevert={revertLighting}
          onSave={saveLighting}
          onPower26Apply={applyPower26}
          onToast={showToast}
        />

        <ActivityPage
          hidden={route !== 'activity'}
          settings={settings}
          diskLedAvailable={diskLedAvailable}
          networkLedAvailable={networkLedAvailable}
          onSettingsChange={setSettings}
          onSave={saveSettings}
          onToast={showToast}
        />

        <DevicesPage
          hidden={route !== 'devices'}
          mapping={mapping}
          hardware={hardware}
          settings={settings}
          onSettingsChange={setSettings}
          onSaveSettings={saveSettings}
          onRefresh={refresh}
          onToast={showToast}
        />

        <BiosPage
          hidden={route !== 'bios'}
          bios={bios}
          hardware={hardware}
          onRefresh={refresh}
          onToast={showToast}
        />

        <AboutPage hidden={route !== 'about'} info={aboutInfo} onToast={showToast} />
      </main>

      {/* Mobile Bottom App Tab Bar (visible on <= 767px) */}
      <nav className="pro-mobile-tabbar" ref={mobileNavRef} aria-label="移动端底部导航">
        <span
          className={`pro-mobile-tab-indicator${mobileIndicator.visible ? ' is-visible' : ''}`}
          aria-hidden="true"
          style={{
            width: `${mobileIndicator.width}px`,
            height: `${mobileIndicator.height}px`,
            transform: `translate3d(${mobileIndicator.x}px, ${mobileIndicator.y}px, 0)`,
          }}
        />
        {navItems.map((item) => {
          const available = isNavItemAvailable(item.route);
          if (!available) return null;
          const active = item.route === route;
          return (
            <button
              key={`m-${item.route}`}
              type="button"
              className={`pro-mobile-tab${active ? ' active' : ''}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => navigate(item.route)}
            >
              <i className={`bi ${item.icon}`} aria-hidden="true" />
              <span>{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
