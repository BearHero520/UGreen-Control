import { useState } from 'react';
import { boundedInt, mergeIni, type IniData } from '../lib/ini';

type Toast = (message: string, type?: 'ok' | 'err') => void;

export function ActivityPage({
  hidden,
  settings,
  diskLedAvailable = true,
  networkLedAvailable = true,
  onSettingsChange,
  onSave,
  onToast,
}: {
  hidden: boolean;
  settings: IniData;
  diskLedAvailable?: boolean;
  networkLedAvailable?: boolean;
  onSettingsChange: (settings: IniData) => void;
  onSave: (lines: string[], successMessage: string) => Promise<void>;
  onToast: Toast;
}) {
  const [saving, setSaving] = useState(false);
  const diskBlink = diskLedAvailable && settings.activity?.disk_blink === 'true';
  const networkBlink = networkLedAvailable && settings.activity?.network_blink === 'true';
  const diskThreshold = boundedInt(settings.activity?.disk_threshold_kbps, 1, 1048576, 128);
  const networkThreshold = boundedInt(settings.activity?.network_threshold_kbps, 1, 1048576, 32);

  const update = (patch: Record<string, string>) => onSettingsChange(mergeIni(settings, { activity: patch }));

  const save = async () => {
    setSaving(true);
    try {
      await onSave(
        [
          `activity.disk_blink=${diskLedAvailable && diskBlink}`,
          `activity.network_blink=${networkLedAvailable && networkBlink}`,
          `activity.disk_threshold_kbps=${diskThreshold}`,
          `activity.network_threshold_kbps=${networkThreshold}`,
        ],
        '活动闪烁设置已保存',
      );
    } catch (error) {
      onToast(error instanceof Error ? error.message : '保存活动设置失败', 'err');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="pro-view" hidden={hidden} aria-label="活动闪烁提示">
      <div className="activity-pro-grid">
        {diskLedAvailable ? (
        <article className="pro-card">
          <div className="pro-card-header">
            <div className="pro-card-title">
              <i className="bi bi-device-hdd-fill" aria-hidden="true" />
              <div>
                <span className="pro-kicker">DISK IO BLINK</span>
                <h2>磁盘读写闪动</h2>
              </div>
            </div>
            <label className="el-switch">
              <input
                type="checkbox"
                role="switch"
                checked={diskBlink}
                onChange={(event) => update({ disk_blink: String(event.target.checked) })}
              />
              <span className="el-switch-core" />
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>{diskBlink ? '已启用' : '已关闭'}</span>
            </label>
          </div>
          <p className="pro-help">
            当任意已映射硬盘的实时读写总速率超过触发阈值时，对应盘位指示灯将按吞吐量三档自动闪动。
          </p>
          <div className="threshold-box">
            <div>
              <strong style={{ display: 'block', fontSize: 13 }}>磁盘触发阈值</strong>
              <small style={{ color: 'var(--text-secondary)' }}>默认 128 KB/s，低于阈值保持常亮</small>
            </div>
            <div className="threshold-input-group">
              <input
                className="el-input"
                type="number"
                min="1"
                max="1048576"
                step="1"
                disabled={!diskBlink}
                value={diskThreshold}
                onChange={(event) =>
                  update({ disk_threshold_kbps: String(boundedInt(event.target.value, 1, 1048576, 128)) })
                }
              />
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>KB/s</span>
            </div>
          </div>
        </article>
        ) : null}

        {networkLedAvailable ? (
          <article className="pro-card">
            <div className="pro-card-header">
              <div className="pro-card-title">
                <i className="bi bi-wifi" aria-hidden="true" />
                <div>
                  <span className="pro-kicker">NETWORK FLOW BLINK</span>
                  <h2>网络流量闪动</h2>
                </div>
              </div>
              <label className="el-switch">
                <input
                  type="checkbox"
                  role="switch"
                  checked={networkBlink}
                  onChange={(event) => update({ network_blink: String(event.target.checked) })}
                />
                <span className="el-switch-core" />
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>{networkBlink ? '已启用' : '已关闭'}</span>
              </label>
            </div>
            <p className="pro-help">
              当 NAS 上传与下载总网速超过阈值时，前置网络指示灯会同步加速闪动以直观反映实时流量。
            </p>
            <div className="threshold-box">
              <div>
                <strong style={{ display: 'block', fontSize: 13 }}>网络触发阈值</strong>
                <small style={{ color: 'var(--text-secondary)' }}>默认 32 KB/s，可按宽带负载微调</small>
              </div>
              <div className="threshold-input-group">
                <input
                  className="el-input"
                  type="number"
                  min="1"
                  max="1048576"
                  step="1"
                  disabled={!networkBlink}
                  value={networkThreshold}
                  onChange={(event) =>
                    update({ network_threshold_kbps: String(boundedInt(event.target.value, 1, 1048576, 32)) })
                  }
                />
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>KB/s</span>
              </div>
            </div>
          </article>
        ) : null}
      </div>

      {/* Live Animated 3-Tier Blink Physics Visualizer */}
      <article className="pro-card">
        <div className="pro-card-header">
          <div className="pro-card-title">
            <i className="bi bi-lightning-fill" aria-hidden="true" />
            <div>
              <span className="pro-kicker">THREE-TIER BLINK FREQUENCY</span>
              <h2>三档闪动节奏实时演示</h2>
            </div>
          </div>
          <button type="button" className="el-btn el-btn-primary" disabled={saving} onClick={() => void save()}>
            <i className="bi bi-floppy-fill" aria-hidden="true" />
            {saving ? '正在保存…' : '保存活动设置'}
          </button>
        </div>

        <p className="pro-help">系统依据实时吞吐量相对阈值的倍率，自动在以下三种实体灯闪烁节奏之间平滑切换：</p>

        <div className="blink-tier-grid">
          <div className="blink-tier-card">
            <span className="blink-demo-orb led-fx-blink-low" style={{ backgroundColor: '#67c23a', boxShadow: '0 0 10px rgba(103, 194, 58, 0.72)' }} />
            <div className="blink-tier-copy">
              <div className="blink-tier-head">
                <strong>低频舒缓闪动</strong>
                <span className="el-tag is-success">≥ 1× 阈值 ({diskThreshold} KB/s)</span>
              </div>
              <small style={{ color: 'var(--text-secondary)' }}>轻度文件访问 / 后台索引</small>
            </div>
          </div>
          <div className="blink-tier-card">
            <span className="blink-demo-orb led-fx-blink-mid" style={{ backgroundColor: '#409eff', boxShadow: '0 0 10px rgba(64, 158, 255, 0.72)' }} />
            <div className="blink-tier-copy">
              <div className="blink-tier-head">
                <strong>中频律动闪动</strong>
                <span className="el-tag">≥ 4× 阈值 ({diskThreshold * 4} KB/s)</span>
              </div>
              <small style={{ color: 'var(--text-secondary)' }}>影音串流 / 常规备份读写</small>
            </div>
          </div>
          <div className="blink-tier-card">
            <span className="blink-demo-orb led-fx-blink-high" style={{ backgroundColor: '#22d3ee', boxShadow: '0 0 12px rgba(34, 211, 238, 0.78)' }} />
            <div className="blink-tier-copy">
              <div className="blink-tier-head">
                <strong>高频急促闪烁</strong>
                <span className="el-tag is-warning">≥ 16× 阈值 ({diskThreshold * 16} KB/s)</span>
              </div>
              <small style={{ color: 'var(--text-secondary)' }}>高速大文件拷贝 / RAID 同步</small>
            </div>
          </div>
        </div>
      </article>
    </section>
  );
}
