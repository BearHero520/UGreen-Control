import { Dialog } from '@base-ui/react/dialog';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import {
  buildConfigBackup,
  CUSTOM_PRESETS_STORAGE_KEY,
  IMPORT_SECTION_LABELS,
  mergeCustomLightingPresets,
  parseConfigImportText,
  type CustomLightingPreset,
  type ParsedConfigImport,
} from '../lib/configBackup';
import { boundedInt, formatRate, mergeIni, type IniData } from '../lib/ini';
import { ElSelect, type ElSelectOption } from './ElSelect';
import { diskLedLabel, mappingSourceLabel, sortMappingItems, type MappingItem } from './OverviewPage';

type HardwareData = Record<string, unknown>;
type LogData = {
  content?: string;
  write_level?: string;
  requested_lines?: number;
  size_bytes?: number;
  updated_at?: number;
  clipped?: boolean;
};
type Toast = (message: string, type?: 'ok' | 'err') => void;

const profiles = [
  ['auto', '自动识别'],
  ['dh2300', 'UGREEN DH2300（实验性）'],
  ['dh2600', 'UGREEN DH2600（实验性）'],
  ['dh4300_plus', 'UGREEN DH4300 Plus（实验性）'],
  ['dx4600', 'UGREEN DX4600 / Plus / Pro'],
  ['dx4700', 'UGREEN DX4700+'],
  ['dxp2800', 'UGREEN DXP2800'],
  ['dxp2800s', 'UGREEN DXP2800S（实验性）'],
  ['dxp2800_gt', 'UGREEN DXP2800 GT（待验证）'],
  ['dxp4800', 'UGREEN DXP4800'],
  ['dxp4800_plus', 'UGREEN DXP4800 Plus'],
  ['dxp4800_pro', 'UGREEN DXP4800 Pro（待验证）'],
  ['dxp4800s', 'UGREEN DXP4800S（BIOS 控制固件逆向）'],
  ['dxp4800_gt', 'UGREEN DXP4800 GT（实验性）'],
  ['dxp4900', 'UGREEN DXP4900（实验性）'],
  ['dxp6800', 'UGREEN DXP6800 / Plus / Pro / S'],
  ['dxp8800', 'UGREEN DXP8800 / Plus / Pro / S'],
  ['dxp480t_plus', 'UGREEN DXP480T / Plus（仅电源灯）'],
  ['idx6011', 'UGREEN iDX6011（实验性）'],
  ['idx6011_pro', 'UGREEN iDX6011 Pro（实验性）'],
  ['idx6012', 'UGREEN iDX6012（实验性）'],
  ['idx6021', 'UGREEN iDX6021（实验性）'],
] as const;

const diskLabels: Record<string, string> = {
  active: '活动',
  idle: '空闲',
  standby: '休眠',
  deep_sleep: '深度睡眠',
  offline: '离线',
  unknown: '未知',
  error: '异常',
  '?': '未知',
};

const supportLabels: Record<string, string> = {
  stable: '已验证',
  experimental: '实验性',
  unverified: '待验证',
  limited: '受限支持',
  unsupported: '暂不支持',
  unknown: '未知机型',
};

function downloadText(content: string, filename: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function bytes(value: unknown) {
  const size = Math.max(0, Number(value) || 0);
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(2)} MiB`;
  if (size >= 1024) return `${(size / 1024).toFixed(1)} KiB`;
  return `${size} B`;
}

function loadStoredCustomPresets(): CustomLightingPreset[] {
  try {
    const raw = localStorage.getItem(CUSTOM_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CustomLightingPreset[]) : [];
  } catch {
    return [];
  }
}

function backupFilename() {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `ugreen-toolbox-config-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;
}

function StateTag({ state }: { state?: string }) {
  const key = String(state || 'unknown').trim();
  const cls =
    key === 'active'
      ? 'is-success'
      : key === 'idle'
        ? 'is-warning'
        : key === 'offline' || key === 'error'
          ? 'is-danger'
          : key === 'deep_sleep'
            ? 'is-deep-sleep'
            : key === 'standby'
              ? 'is-info'
              : 'is-muted';
  return <span className={`el-tag is-solid ${cls}`}>{diskLabels[key] || key || '未知'}</span>;
}

export function DevicesPage({
  hidden,
  mapping,
  hardware,
  settings,
  onSettingsChange,
  onSaveSettings,
  onRefresh,
  onToast,
}: {
  hidden: boolean;
  mapping: MappingItem[];
  hardware: HardwareData;
  settings: IniData;
  onSettingsChange: (settings: IniData) => void;
  onSaveSettings: (lines: string[], successMessage: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onToast: Toast;
}) {
  const [logs, setLogs] = useState<LogData | null>(null);
  const [filter, setFilter] = useState('all');
  const [lineCount, setLineCount] = useState('500');
  const [writeLevel, setWriteLevel] = useState('info');
  const [logWrap, setLogWrap] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingImport, setPendingImport] = useState<{ fileName: string; data: ParsedConfigImport } | null>(null);
  const [importPresets, setImportPresets] = useState(true);

  const settingsHardware = settings.hardware || {};
  const profile = settingsHardware.profile || 'auto';
  const backend = settingsHardware.backend || 'cli';
  const protocol = 'auto';
  const probeInterval = boundedInt(settings.daemon?.disk_power_probe_interval, 10, 3600, 60);
  const hotplugInterval = boundedInt(settings.daemon?.hotplug_check_interval, 5, 3600, 30);

  const loadLogs = useCallback(async () => {
    const data = await api<LogData>('/logs', {
      query: `source=application&level=${encodeURIComponent(filter)}&lines=${encodeURIComponent(lineCount)}`,
    });
    setLogs(data);
    setWriteLevel(String(data.write_level || 'info'));
  }, [filter, lineCount]);

  useEffect(() => {
    if (!hidden) void loadLogs().catch(() => {});
  }, [hidden, loadLogs]);

  const withBusy = async (name: string, action: () => Promise<void>) => {
    setBusy(name);
    try {
      await action();
    } catch (error) {
      onToast(error instanceof Error ? error.message : '操作失败', 'err');
    } finally {
      setBusy(null);
    }
  };

  const updateSettings = (section: string, patch: Record<string, string>) =>
    onSettingsChange(mergeIni(settings, { [section]: patch }));

  const exportConfig = () => {
    const storedPresets = loadStoredCustomPresets();
    const payload = buildConfigBackup({
      settings,
      hardware,
      customPresets: storedPresets,
    });
    downloadText(`${JSON.stringify(payload, null, 2)}\n`, backupFilename());
    onToast(
      `已导出配置备份（${Object.keys(payload.settings).length} 类设置${
        storedPresets.length ? `，含 ${storedPresets.length} 套自定义配色` : ''
      }）`,
    );
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseConfigImportText(text);
      setImportPresets(parsed.customPresets.length > 0);
      setPendingImport({ fileName: file.name, data: parsed });
    } catch (error) {
      onToast(error instanceof Error ? error.message : '读取配置文件失败', 'err');
    }
  };

  const confirmImport = async () => {
    if (!pendingImport) return;
    const { data } = pendingImport;
    await withBusy('config-import', async () => {
      if (data.lines.length > 0) {
        await onSaveSettings(data.lines, `配置已导入并应用（共 ${data.lines.length} 项）`);
      }
      if (importPresets && data.customPresets.length > 0) {
        const merged = mergeCustomLightingPresets(loadStoredCustomPresets(), data.customPresets);
        try {
          localStorage.setItem(CUSTOM_PRESETS_STORAGE_KEY, JSON.stringify(merged));
          window.dispatchEvent(new CustomEvent('ugreen-custom-presets-updated'));
        } catch {
          /* ignore storage restrictions */
        }
        if (data.lines.length === 0) {
          onToast(`已合并导入 ${data.customPresets.length} 套自定义配色方案`);
        }
      }
      setPendingImport(null);
    });
  };

  const saveHardware = async () => {
    if (backend === 'cli' && Boolean(hardware.driver_conflict)) {
      onToast('内核驱动仍在占用 MCU，请先卸载驱动并切回 CLI', 'err');
      return;
    }
    await onSaveSettings(
      [`hardware.backend=${backend}`, `hardware.profile=${profile}`, `hardware.write_protocol=${protocol}`],
      '硬件设置已保存',
    );
  };

  const profileOptions = useMemo<ElSelectOption[]>(
    () => profiles.map(([value, label]) => ({ value, label })),
    [],
  );
  const backendOptions: ElSelectOption[] = [
    { value: 'auto', label: '自动选择（推荐）', icon: 'bi-stars' },
    { value: 'cli', label: '内置 CLI', icon: 'bi-terminal-fill' },
  ];
  const protocolOptions: ElSelectOption[] = [{ value: 'auto', label: '上游自动识别', icon: 'bi-shield-check' }];
  const filterOptions: ElSelectOption[] = [
    { value: 'all', label: '全部级别' },
    { value: 'error', label: '仅 ERROR' },
    { value: 'warn', label: '仅 WARN' },
    { value: 'info', label: '仅 INFO' },
    { value: 'debug', label: '仅 DEBUG' },
  ];
  const lineCountOptions: ElSelectOption[] = [
    { value: '200', label: '200 行' },
    { value: '500', label: '500 行' },
    { value: '1000', label: '1000 行' },
  ];
  const writeLevelOptions: ElSelectOption[] = [
    { value: 'info', label: 'INFO（日常）' },
    { value: 'debug', label: 'DEBUG（排错）' },
    { value: 'warn', label: 'WARN' },
    { value: 'error', label: 'ERROR' },
  ];

  const is480tDirect = hardware.backend_active === 'n76-direct' && hardware.profile === 'dxp480t_plus';
  const orderedMapping = sortMappingItems(mapping);
  const currentBackend =
    hardware.backend_active === 'sysfs'
      ? '内核驱动 / sysfs'
      : hardware.backend_active === 'n76-direct'
        ? is480tDirect
          ? 'DXP480T N76 直控'
          : 'DH2600 N76 直控'
        : hardware.backend_active === 'power-0x26'
          ? 'N76E003 电源灯控制'
          : hardware.backend_active === 'cli'
            ? '内置 CLI'
            : '不可用';

  const hardwareMessage = [
    Number(hardware.netdev_count) === 0 ? '当前机型没有实体网络指示灯，网络状态与实时网速仍可在概览中查看。' : '',
    hardware.led_plugin_conflict
      ? `检测到可能占用 LED 控制器的模块：${hardware.led_plugin_modules || '未知模块'}。请停用后重启灯光服务。`
      : '',
    hardware.driver_conflict ? '检测到厂商 LED 内核模块，可能与内置 CLI 争用控制器。' : '',
    ['experimental', 'unverified'].includes(String(hardware.support))
      ? '该机型需要实机验证，请确认检测到的机型及盘位映射。'
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section className="pro-view" hidden={hidden} aria-label="设备与诊断">
      {/* Drive Mapping Table */}
      <article className="pro-card">
        <div className="pro-card-header">
          <div className="pro-card-title">
            <i className="bi bi-diagram-3-fill" aria-hidden="true" />
            <div>
              <span className="pro-kicker">DRIVE TO LED TOPOLOGY</span>
              <h2>硬盘与 LED 盘位映射</h2>
            </div>
          </div>
          <button
            type="button"
            className="el-btn el-btn-primary el-btn-sm"
            disabled={busy === 'remap'}
            onClick={() =>
              void withBusy('remap', async () => {
                const result = await api<{ message?: string }>('/remap', { method: 'POST', body: '' });
                onToast(result.message || '硬盘映射已更新');
                await onRefresh();
              })
            }
          >
            <i className="bi bi-arrow-repeat" aria-hidden="true" />
            重新检测映射
          </button>
        </div>

        <div className="pro-table-wrap">
          <table className="pro-table">
            <thead>
              <tr>
                <th>设备路径</th>
                <th>映射盘位 / LED</th>
                <th>当前状态</th>
                <th>实时读取</th>
                <th>实时写入</th>
              </tr>
            </thead>
            <tbody>
              {orderedMapping.length ? (
                orderedMapping.map((item, index) => {
                  const sourceText = mappingSourceLabel(item.mapping_source);
                  return (
                    <tr key={`${item.device || 'disk'}-${index}`}>
                      <td>{item.device || '—'}</td>
                      <td>
                        <span>{diskLedLabel(item)}</span>
                        {sourceText ? (
                          <span className="el-tag is-info" style={{ marginLeft: 8, padding: '1px 7px', fontSize: 10.5 }}>
                            {sourceText}
                          </span>
                        ) : null}
                      </td>
                      <td>
                        <StateTag state={item.state} />
                      </td>
                      <td>{formatRate(item.read_kbps)}</td>
                      <td>{formatRate(item.write_kbps)}</td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-secondary)', padding: 24 }}>
                    暂未检测到硬盘映射
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </article>

      {/* Hardware Backend & Profile */}
      <article className="pro-card">
        <div className="pro-card-header">
          <div className="pro-card-title">
            <i className="bi bi-cpu-fill" aria-hidden="true" />
            <div>
              <span className="pro-kicker">HARDWARE BACKEND</span>
              <h2>机型档案与 LED 控制后端</h2>
            </div>
          </div>
          <span className="el-tag">{supportLabels[String(hardware.support)] || String(hardware.support || '检测中')}</span>
        </div>

        <div className="pro-facts-grid" style={{ marginBottom: 16 }}>
          <div className="pro-fact-box">
            <small>
              <i className="bi bi-pc-display-horizontal" /> DMI 机型
            </small>
            <strong>{String(hardware.product_name || '未读取到')}</strong>
          </div>
          <div className="pro-fact-box">
            <small>
              <i className="bi bi-grid-3x3-gap" /> 识别档案
            </small>
            <strong>{String(hardware.profile_name || hardware.profile || '未知')}</strong>
          </div>
          <div className="pro-fact-box">
            <small>
              <i className="bi bi-terminal" /> CLI 版本
            </small>
            <strong>{String(hardware.cli_version || '未知')}</strong>
          </div>
          <div className="pro-fact-box">
            <small>
              <i className="bi bi-diagram-3" /> 当前路径
            </small>
            <strong>{currentBackend}</strong>
          </div>
          <div className="pro-fact-box">
            <small>
              <i className="bi bi-lightbulb" /> 灯位布局
            </small>
            <strong>
              {Number(hardware.netdev_count ?? 0)} 网络灯 · {Number(hardware.disk_count || 0)} 硬盘灯
            </strong>
          </div>
          <div className="pro-fact-box">
            <small>
              <i className="bi bi-hdd-stack" /> 系统内核
            </small>
            <strong>{String(hardware.kernel || '未知')}</strong>
          </div>
        </div>

        <div className="control-dropdown-row" style={{ marginBottom: 14 }}>
          <div className="control-field-box">
            <label htmlFor="proProfileSelect">
              <i className="bi bi-box-seam" /> 机型档案
            </label>
            <ElSelect
              id="proProfileSelect"
              ariaLabel="机型档案"
              value={profile}
              options={profileOptions}
              onChange={(next) => updateSettings('hardware', { profile: next })}
            />
          </div>
          <div className="control-field-box">
            <label htmlFor="proBackendSelect">
              <i className="bi bi-terminal-fill" /> 控制后端
            </label>
            <ElSelect
              id="proBackendSelect"
              ariaLabel="控制后端"
              value={backend}
              options={backendOptions}
              onChange={(next) => updateSettings('hardware', { backend: next })}
            />
          </div>
          <div className="control-field-box">
            <label htmlFor="proProtocolSelect">
              <i className="bi bi-shield-lock" /> 写入协议
            </label>
            <ElSelect
              id="proProtocolSelect"
              ariaLabel="写入协议"
              value="auto"
              options={protocolOptions}
              disabled
              onChange={() => {}}
            />
          </div>
        </div>

        {hardwareMessage ? (
          <div className="pro-alert-banner is-warn" role="status">
            <i className="bi bi-exclamation-triangle-fill" aria-hidden="true" />
            <span>{hardwareMessage}</span>
          </div>
        ) : null}

        <div className="pro-alert-banner">
          <i className="bi bi-shield-check" aria-hidden="true" />
          <span>
            所有 LED 写入统一交给应用内置 <strong>ugreen_leds_cli</strong>；上层界面仅保存应用机型档案，不直接访问 I²C 或硬件寄存器。
          </span>
        </div>

        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 14, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="el-btn"
            disabled={busy === 'reprobe'}
            onClick={() =>
              void withBusy('reprobe', async () => {
                const result = await api<{ message?: string }>('/hardware/reprobe', { method: 'POST', body: '' });
                onToast(result.message || '硬件后端已重新探测');
                await onRefresh();
              })
            }
          >
            <i className="bi bi-arrow-repeat" aria-hidden="true" />
            重新探测硬件
          </button>
          <button
            type="button"
            className="el-btn el-btn-primary"
            disabled={busy === 'hardware'}
            onClick={() => void withBusy('hardware', saveHardware)}
          >
            <i className="bi bi-floppy-fill" aria-hidden="true" />
            保存硬件设置
          </button>
        </div>
      </article>

      {/* Low-Wake Monitoring Intervals */}
      <article className="pro-card">
        <div className="pro-card-header">
          <div className="pro-card-title">
            <i className="bi bi-moon-stars-fill" aria-hidden="true" />
            <div>
              <span className="pro-kicker">LOW WAKE INTERVALS</span>
              <h2>监测频率（防频繁唤醒）</h2>
            </div>
          </div>
          <button
            type="button"
            className="el-btn el-btn-primary el-btn-sm"
            disabled={busy === 'monitor'}
            onClick={() =>
              void withBusy('monitor', async () =>
                onSaveSettings(
                  [`daemon.disk_power_probe_interval=${probeInterval}`, `daemon.hotplug_check_interval=${hotplugInterval}`],
                  '监测频率已保存',
                ),
              )
            }
          >
            <i className="bi bi-floppy-fill" aria-hidden="true" />
            保存频率
          </button>
        </div>
        <div className="activity-pro-grid">
          <div className="threshold-box">
            <div>
              <strong style={{ display: 'block', fontSize: 13 }}>硬盘电源状态探测</strong>
              <small style={{ color: 'var(--text-secondary)' }}>建议 60 秒（范围 10–3600 秒）</small>
            </div>
            <div className="threshold-input-group">
              <input
                className="el-input"
                type="number"
                min="10"
                max="3600"
                value={probeInterval}
                onChange={(event) =>
                  updateSettings('daemon', {
                    disk_power_probe_interval: String(boundedInt(event.target.value, 10, 3600, 60)),
                  })
                }
              />
              <span>秒</span>
            </div>
          </div>
          <div className="threshold-box">
            <div>
              <strong style={{ display: 'block', fontSize: 13 }}>热插拔盘位扫描</strong>
              <small style={{ color: 'var(--text-secondary)' }}>建议 30 秒（范围 5–3600 秒）</small>
            </div>
            <div className="threshold-input-group">
              <input
                className="el-input"
                type="number"
                min="5"
                max="3600"
                value={hotplugInterval}
                onChange={(event) =>
                  updateSettings('daemon', {
                    hotplug_check_interval: String(boundedInt(event.target.value, 5, 3600, 30)),
                  })
                }
              />
              <span>秒</span>
            </div>
          </div>
        </div>
      </article>

      {/* Config Backup & Restore (Export / Import) */}
      <article className="pro-card">
        <div className="pro-card-header">
          <div className="pro-card-title">
            <i className="bi bi-arrow-left-right" aria-hidden="true" />
            <div>
              <span className="pro-kicker">CONFIG BACKUP &amp; RESTORE</span>
              <h2>配置导入与导出</h2>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              ref={importInputRef}
              type="file"
              accept=".json,.conf,.ini,application/json,text/plain"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0] || null;
                event.target.value = '';
                void handleImportFile(file);
              }}
            />
            <button
              type="button"
              className="el-btn el-btn-sm"
              disabled={busy === 'config-import'}
              onClick={() => importInputRef.current?.click()}
            >
              <i className="bi bi-upload" aria-hidden="true" />
              导入配置
            </button>
            <button type="button" className="el-btn el-btn-primary el-btn-sm" onClick={exportConfig}>
              <i className="bi bi-download" aria-hidden="true" />
              导出配置 (.json)
            </button>
          </div>
        </div>

        <p className="pro-help" style={{ marginBottom: 12 }}>
          一键备份或恢复灯光配色、亮度、夜间护眼模式、活动闪烁阈值、低唤醒监测频率及本地自定义配色方案；支持导入本工具导出的
          <code>.json</code> 文件或旧版 <code>settings.conf</code>。
        </p>

        <div className="pro-alert-banner" style={{ marginBottom: 0 }}>
          <i className="bi bi-shield-check" aria-hidden="true" />
          <span>
            跨机安全保护：导入导出自动排除本机硬件档案、硬盘序列号映射、BIOS 风险确认与温控曲线，避免将其他机型的底层硬件绑定误写到当前 NAS。
          </span>
        </div>

        <Dialog.Root
          open={Boolean(pendingImport)}
          onOpenChange={(next) => {
            if (!next && busy !== 'config-import') setPendingImport(null);
          }}
        >
          <Dialog.Portal>
            <Dialog.Backdrop className="pro-dialog-backdrop" />
            <Dialog.Popup className="pro-dialog-popup">
              <Dialog.Title>确认导入配置</Dialog.Title>
              <Dialog.Description>
                文件：{pendingImport?.fileName}（{pendingImport?.data.format === 'json' ? 'JSON 备份' : 'INI 配置'}）
              </Dialog.Description>

              {pendingImport ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {pendingImport.data.sourceProduct || pendingImport.data.exportedAt ? (
                    <div className="pro-facts-grid">
                      {pendingImport.data.sourceProduct ? (
                        <div className="pro-fact-box">
                          <small>来源机型</small>
                          <strong>{pendingImport.data.sourceProduct}</strong>
                        </div>
                      ) : null}
                      {pendingImport.data.exportedAt ? (
                        <div className="pro-fact-box">
                          <small>导出时间</small>
                          <strong>{new Date(pendingImport.data.exportedAt).toLocaleString()}</strong>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {pendingImport.data.sourceProfile &&
                  hardware.profile &&
                  pendingImport.data.sourceProfile !== String(hardware.profile) ? (
                    <div className="pro-alert-banner is-warn" style={{ margin: 0 }}>
                      <i className="bi bi-info-circle-fill" aria-hidden="true" />
                      <span>
                        备份来源机型（{pendingImport.data.sourceProfile}）与当前机型不同，导入时将仅恢复通用灯光与监测偏好，保留本机硬件配置。
                      </span>
                    </div>
                  ) : null}

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {Object.entries(pendingImport.data.sectionCounts).map(([sec, count]) => (
                      <span key={sec} className="el-tag">
                        {IMPORT_SECTION_LABELS[sec] || sec} · {count} 项
                      </span>
                    ))}
                    {pendingImport.data.customPresets.length > 0 ? (
                      <span className="el-tag is-success">
                        自定义配色 · {pendingImport.data.customPresets.length} 套
                      </span>
                    ) : null}
                    {pendingImport.data.ignoredCount > 0 ? (
                      <span className="el-tag is-info">
                        已跳过保护/无效项 · {pendingImport.data.ignoredCount} 项
                      </span>
                    ) : null}
                  </div>

                  {pendingImport.data.customPresets.length > 0 ? (
                    <label className="choice-card" style={{ margin: 0, padding: '10px 12px' }}>
                      <input
                        type="checkbox"
                        checked={importPresets}
                        onChange={(event) => setImportPresets(event.target.checked)}
                      />
                      <span>
                        <strong>同时合并导入 {pendingImport.data.customPresets.length} 套自定义配色方案</strong>
                        <small>同名方案将更新为备份中的配色，其余本地方案保留</small>
                      </span>
                    </label>
                  ) : null}
                </div>
              ) : null}

              <div className="pro-dialog-actions">
                <button
                  type="button"
                  className="el-btn"
                  disabled={busy === 'config-import'}
                  onClick={() => setPendingImport(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="el-btn el-btn-primary"
                  disabled={busy === 'config-import'}
                  onClick={() => void confirmImport()}
                >
                  <i className="bi bi-check2-circle" aria-hidden="true" />
                  {busy === 'config-import' ? '正在导入…' : '确认导入并应用'}
                </button>
              </div>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      </article>

      {/* Diagnostics Log Console */}
      <article className="pro-card">
        <div className="pro-card-header">
          <div className="pro-card-title">
            <i className="bi bi-terminal-fill" aria-hidden="true" />
            <div>
              <span className="pro-kicker">TROUBLESHOOTING LOG</span>
              <h2>应用诊断日志</h2>
            </div>
          </div>
          <span className="el-tag is-info">
            {String(logs?.write_level || 'info').toUpperCase()} · {logs?.requested_lines || lineCount} 行上限
          </span>
        </div>

        <div className="log-filter-grid">
          <div className="log-filter-item">
            <label htmlFor="proLogFilter">查看级别</label>
            <ElSelect id="proLogFilter" size="sm" ariaLabel="查看日志级别" value={filter} options={filterOptions} onChange={setFilter} />
          </div>
          <div className="log-filter-item">
            <label htmlFor="proLogLines">最近行数</label>
            <ElSelect id="proLogLines" size="sm" ariaLabel="日志行数" value={lineCount} options={lineCountOptions} onChange={setLineCount} />
          </div>
          <div className="log-filter-item">
            <label htmlFor="proLogWriteLevel">记录级别</label>
            <ElSelect id="proLogWriteLevel" size="sm" ariaLabel="记录日志级别" value={writeLevel} options={writeLevelOptions} onChange={setWriteLevel} />
          </div>
        </div>

        <div className="log-action-bar">
          <button
            type="button"
            className="el-btn el-btn-sm"
            disabled={busy === 'log-level'}
            onClick={() =>
              void withBusy('log-level', async () => {
                const result = await api<{ message?: string }>('/logs/config', {
                  method: 'POST',
                  query: `level=${encodeURIComponent(writeLevel)}`,
                  body: '',
                });
                onToast(result.message || `日志级别已切换为 ${writeLevel.toUpperCase()}`);
                await loadLogs();
              })
            }
          >
            <i className="bi bi-sliders" /> 应用级别
          </button>

          <button type="button" className="el-btn el-btn-sm" disabled={busy === 'logs'} onClick={() => void withBusy('logs', loadLogs)}>
            <i className="bi bi-arrow-clockwise" /> 刷新
          </button>

          <button
            type="button"
            className="el-btn el-btn-sm"
            onClick={() => {
              if (!logs?.content) {
                onToast('当前没有可复制的日志', 'err');
                return;
              }
              void navigator.clipboard
                ?.writeText(logs.content)
                .then(() => onToast('日志已复制到剪贴板'))
                .catch(() => onToast('复制日志失败', 'err'));
            }}
          >
            <i className="bi bi-clipboard" /> 复制
          </button>

          <button
            type="button"
            className="el-btn el-btn-sm"
            onClick={() => {
              if (!logs?.content) {
                onToast('当前没有可下载的日志', 'err');
                return;
              }
              downloadText(`${logs.content}\n`, `ugreen-led-application-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
            }}
          >
            <i className="bi bi-download" /> 下载日志
          </button>

          <button
            type="button"
            className={`el-btn el-btn-sm${logWrap ? ' is-active-toggle' : ''}`}
            aria-pressed={logWrap}
            onClick={() => setLogWrap((prev) => !prev)}
          >
            <i className="bi bi-text-wrap" /> {logWrap ? '取消换行' : '自动换行'}
          </button>

          <button
            type="button"
            className="el-btn el-btn-primary el-btn-sm"
            disabled={busy === 'diagnostics'}
            onClick={() =>
              void withBusy('diagnostics', async () => {
                const data = await api<{ content?: string; filename?: string }>('/hardware/diagnostics');
                if (!data.content) throw new Error('诊断包内容为空');
                downloadText(`${data.content}\n`, data.filename || 'ugreen-led-diagnostics.txt');
                onToast('硬件诊断包已生成并开始下载');
              })
            }
          >
            <i className="bi bi-file-earmark-arrow-down-fill" /> 一键诊断包
          </button>

          <button
            type="button"
            className="el-btn el-btn-danger el-btn-sm"
            disabled={busy === 'clear'}
            onClick={() => {
              if (window.confirm('确定清空 app.log 及其轮转历史吗？此操作无法撤销。'))
                void withBusy('clear', async () => {
                  const result = await api<{ message?: string }>('/logs/clear', {
                    method: 'POST',
                    query: 'confirm=clear-logs',
                    body: '',
                  });
                  onToast(result.message || '应用诊断日志已清空');
                  await loadLogs();
                });
            }}
          >
            <i className="bi bi-trash3" /> 清空
          </button>
        </div>

        <pre className={`pro-log-console${logWrap ? ' is-wrap' : ''}`} tabIndex={0}>
          {logs?.content || '正在读取应用日志…'}
        </pre>

        <div className="net-reach-row">
          <span>
            app.log · {bytes(logs?.size_bytes)} ·{' '}
            {logs?.updated_at ? `更新于 ${new Date(Number(logs.updated_at) * 1000).toLocaleString()}` : '尚无日志'}
            {logs?.clipped ? ' · 输出已截断' : ''}
          </span>
          <span>DEBUG 排错完成后建议切回 INFO</span>
        </div>
      </article>
    </section>
  );
}
