import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { updateState } from '../lib/version';

export type AboutInfo = {
  display_name?: string;
  version?: string;
  maintainer?: string;
  license?: string;
  repository_url?: string;
  readme_url?: string;
  qq_group?: string;
};

type UpdateData = {
  reachable?: boolean;
  current_version?: string;
  latest_version?: string;
  release_url?: string;
  download_url?: string;
  checked_at?: number;
};

type ReadmeData = {
  content?: string;
  source_url?: string;
  reachable?: boolean;
  cached?: boolean;
  fetched_at?: number;
};

type Toast = (message: string, type?: 'ok' | 'err') => void;

const repositoryUrl = 'https://github.com/BearHero520/LLLED_FPK';

function readmeHref(value: string) {
  if (/^(https?:|#)/i.test(value)) return value;
  return `${repositoryUrl}/blob/main/${value.replace(/^\.\//, '')}`;
}

function InlineMarkdown({ text }: { text: string }) {
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g).filter(Boolean);
  return (
    <>
      {tokens.map((token, index) => {
        if (token.startsWith('**') && token.endsWith('**')) return <strong key={index}>{token.slice(2, -2)}</strong>;
        if (token.startsWith('`') && token.endsWith('`')) return <code key={index}>{token.slice(1, -1)}</code>;
        const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
        if (link)
          return (
            <a key={index} href={readmeHref(link[2])} target="_blank" rel="noopener noreferrer">
              {link[1]}
            </a>
          );
        return <Fragment key={index}>{token}</Fragment>;
      })}
    </>
  );
}

function MarkdownDocument({ content }: { content: string }) {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }
    if (line.startsWith('```')) {
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].startsWith('```')) code.push(lines[index++]);
      index += 1;
      blocks.push(
        <pre key={`code-${index}`}>
          <code>{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const children = <InlineMarkdown text={heading[2]} />;
      blocks.push(
        level === 1 ? (
          <h1 key={index}>{children}</h1>
        ) : level === 2 ? (
          <h2 key={index}>{children}</h2>
        ) : level === 3 ? (
          <h3 key={index}>{children}</h3>
        ) : (
          <h4 key={index}>{children}</h4>
        ),
      );
      index += 1;
      continue;
    }
    if (/^\|.*\|$/.test(line) && /^\|?[\s:|-]+\|?$/.test(lines[index + 1] || '')) {
      const rows: string[][] = [];
      const header = line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim());
      index += 2;
      while (index < lines.length && /^\|.*\|$/.test(lines[index]))
        rows.push(
          lines[index++]
            .split('|')
            .slice(1, -1)
            .map((cell) => cell.trim()),
        );
      blocks.push(
        <div className="readme-table-wrap" key={`table-${index}`}>
          <table>
            <thead>
              <tr>
                {header.map((cell, cellIndex) => (
                  <th key={cellIndex}>
                    <InlineMarkdown text={cell} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex}>
                      <InlineMarkdown text={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^[-*]\s+/.test(lines[index])) items.push(lines[index++].replace(/^[-*]\s+/, ''));
      blocks.push(
        <ul key={`list-${index}`}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>
              <InlineMarkdown text={item} />
            </li>
          ))}
        </ul>,
      );
      continue;
    }
    if (/^\d+[.]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\d+[.]\s+/.test(lines[index]))
        items.push(lines[index++].replace(/^\d+[.]\s+/, ''));
      blocks.push(
        <ol key={`ordered-${index}`}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>
              <InlineMarkdown text={item} />
            </li>
          ))}
        </ol>,
      );
      continue;
    }
    const paragraph = [line.trim()];
    index += 1;
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^(#{1,4})\s+|^```|^[-*]\s+|^\d+[.]\s+|^\|.*\|$/.test(lines[index])
    )
      paragraph.push(lines[index++].trim());
    blocks.push(
      <p key={`paragraph-${index}`}>
        <InlineMarkdown text={paragraph.join(' ')} />
      </p>,
    );
  }
  return <div className="readme-document">{blocks}</div>;
}

export function AboutPage({ hidden, info, onToast }: { hidden: boolean; info: AboutInfo | null; onToast: Toast }) {
  const [update, setUpdate] = useState<UpdateData | null>(null);
  const [readme, setReadme] = useState<ReadmeData | null>(null);
  const [readmeError, setReadmeError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const checkUpdate = useCallback(async (force = false) => {
    const data = await api<UpdateData>('/update/check', { query: force ? 'force=1' : '' });
    setUpdate(data);
    return data;
  }, []);

  const loadReadme = useCallback(async (force = false) => {
    try {
      const data = await api<ReadmeData>('/about/readme', { query: force ? 'force=1' : '' });
      setReadme(data);
      setReadmeError('');
      return data;
    } catch (error) {
      setReadmeError(error instanceof Error ? error.message : '无法从 GitHub 获取 README.md');
      throw error;
    }
  }, []);

  useEffect(() => {
    if (hidden) return;
    void checkUpdate().catch(() => {});
    void loadReadme().catch(() => {});
  }, [checkUpdate, hidden, loadReadme]);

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

  const currentVersion = String(update?.current_version || info?.version || '—').replace(/^v/i, '');
  const updateStatus = updateState(currentVersion, update?.latest_version, update?.reachable);
  const sourceUrl = readme?.source_url || info?.readme_url || `${repositoryUrl}/blob/main/README.md`;

  return (
    <section className="pro-view" hidden={hidden} aria-label="关于项目">
      <div className="about-pro-grid">
        <article className="pro-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <div className="pro-brand-logo-wrap" style={{ width: 68, height: 68, borderRadius: 18 }}>
              <img src="./images/logo.png?v=2.1.0-toolbox" alt="UGREEN工具箱" style={{ width: 48, height: 48, borderRadius: 12 }} />
            </div>
            <div>
              <span className="pro-kicker">UGREEN NAS SYSTEM TOOLBOX</span>
              <h2 style={{ margin: '2px 0 4px', fontSize: 22 }}>{info?.display_name || 'UGREEN工具箱'}</h2>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <span className="el-tag">v{currentVersion}</span>
                <span className="el-tag is-info">{info?.license || 'AGPL-3.0'}</span>
                <span className="el-tag is-success">BearHero</span>
              </div>
            </div>
          </div>
          <p className="pro-help" style={{ marginBottom: 0 }}>
            面向飞牛 fnOS 的绿联 NAS 实体机交互式灯光、硬件监控与 BIOS 温控管理工具。
          </p>
          <div className="pro-alert-banner" style={{ marginTop: 'auto', marginBottom: 0 }}>
            <i className="bi bi-people-fill" aria-hidden="true" />
            <div>
              <strong style={{ color: 'var(--text-primary)' }}>测试交流 QQ 群：{info?.qq_group || '1108837172'}</strong>
              <div style={{ fontSize: 11.5 }}>欢迎反馈机型兼容性与实机测试记录</div>
            </div>
          </div>
        </article>

        <article className="pro-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="pro-card-header" style={{ marginBottom: 0 }}>
            <div className="pro-card-title">
              <i className="bi bi-cloud-arrow-down-fill" aria-hidden="true" />
              <div>
                <span className="pro-kicker">APPLICATION UPDATE</span>
                <h2>应用版本与更新</h2>
              </div>
            </div>
            <span className={`el-tag${updateStatus.available ? ' is-success' : ' is-info'}`}>{updateStatus.badge}</span>
          </div>

          <div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>当前运行版本</div>
            <strong style={{ fontSize: 24, fontFamily: 'var(--font-mono)', color: 'var(--el-primary-light-3)' }}>
              v{currentVersion}
            </strong>
            <div style={{ marginTop: 6, fontSize: 14, fontWeight: 600 }}>{updateStatus.title}</div>
            <p className="pro-help" style={{ marginTop: 4, marginBottom: 0 }}>
              {update?.checked_at
                ? `上次检查：${new Date(Number(update.checked_at) * 1000).toLocaleString()}`
                : '发现新版本后可下载安装包并在 fnOS 应用中心手动升级，不会静默更新。'}
            </p>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 'auto' }}>
            <button
              type="button"
              className="el-btn"
              disabled={busy === 'update'}
              onClick={() =>
                void withBusy('update', async () => {
                  const data = await checkUpdate(true);
                  onToast(
                    data.reachable === false ? '暂时无法连接 GitHub Release' : '更新检查完成',
                    data.reachable === false ? 'err' : 'ok',
                  );
                })
              }
            >
              <i className="bi bi-arrow-clockwise" /> 检查更新
            </button>
            {update?.release_url ? (
              <a className="el-btn" href={String(update.release_url)} target="_blank" rel="noopener noreferrer">
                <i className="bi bi-card-text" /> 更新说明
              </a>
            ) : null}
            {updateStatus.available && update?.download_url ? (
              <a className="el-btn el-btn-primary" href={String(update.download_url)} target="_blank" rel="noopener noreferrer">
                <i className="bi bi-download" /> 下载升级包
              </a>
            ) : null}
          </div>
        </article>
      </div>

      <article className="pro-card">
        <div className="pro-card-header">
          <div className="pro-card-title">
            <i className="bi bi-github" aria-hidden="true" />
            <div>
              <span className="pro-kicker">GITHUB README</span>
              <h2>项目说明文档</h2>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="el-tag is-info">
              {readmeError ? '获取失败' : readme?.cached ? '缓存内容' : readme?.content ? 'GitHub 最新' : '加载中'}
            </span>
            <a className="el-btn el-btn-sm" href={sourceUrl} target="_blank" rel="noopener noreferrer">
              <i className="bi bi-box-arrow-up-right" /> 打开 GitHub
            </a>
            <button
              type="button"
              className="el-btn el-btn-sm"
              disabled={busy === 'readme'}
              onClick={() =>
                void withBusy('readme', async () => {
                  await loadReadme(true);
                  onToast('README 已从 GitHub 刷新');
                })
              }
            >
              <i className="bi bi-arrow-clockwise" /> 刷新
            </button>
          </div>
        </div>

        {readme?.content ? (
          <MarkdownDocument content={readme.content} />
        ) : (
          <div className={`pro-alert-banner${readmeError ? ' is-warn' : ''}`}>
            <i className={`bi ${readmeError ? 'bi-cloud-slash' : 'bi-cloud-download'}`} aria-hidden="true" />
            <span>{readmeError || '正在从 GitHub 获取 README.md…'}</span>
          </div>
        )}
      </article>
    </section>
  );
}
