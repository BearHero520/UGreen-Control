import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import {
  parseMarkdownBlocks,
  README_REPO_URL,
  type AlertKind,
  type BlockNode,
  type InlineNode,
} from '../lib/readmeMarkdown';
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

const repositoryUrl = README_REPO_URL;

const ALERT_META: Record<AlertKind, { label: string; icon: string }> = {
  note: { label: '说明', icon: 'bi-info-circle-fill' },
  tip: { label: '提示', icon: 'bi-lightbulb-fill' },
  important: { label: '重要说明', icon: 'bi-stars' },
  warning: { label: '注意事项', icon: 'bi-exclamation-triangle-fill' },
  caution: { label: '风险警告', icon: 'bi-shield-exclamation' },
};

function scrollToReadmeAnchor(anchorId: string) {
  const target = document.getElementById(`readme-${anchorId}`);
  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function renderInlineNodes(nodes: InlineNode[]): ReactNode {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'text':
        return <Fragment key={index}>{node.text}</Fragment>;
      case 'strong':
        return <strong key={index}>{renderInlineNodes(node.children)}</strong>;
      case 'em':
        return <em key={index}>{renderInlineNodes(node.children)}</em>;
      case 'code':
        return <code key={index}>{node.text}</code>;
      case 'sub':
        return <sub key={index}>{renderInlineNodes(node.children)}</sub>;
      case 'break':
        return <br key={index} />;
      case 'image': {
        const numericWidth = node.width && /^\d+$/.test(node.width) ? Number(node.width) : undefined;
        return (
          <img
            key={index}
            src={node.src}
            alt={node.alt}
            loading="lazy"
            className={node.isBadge ? 'readme-badge' : 'readme-img'}
            style={numericWidth ? { maxWidth: `min(100%, ${numericWidth}px)` } : undefined}
          />
        );
      }
      case 'link': {
        const isBadgeLink = node.children.length === 1 && node.children[0].type === 'image' && node.children[0].isBadge;
        if (node.anchorId) {
          const anchorId = node.anchorId;
          return (
            <a
              key={index}
              href={node.href}
              className={isBadgeLink ? 'readme-badge-link' : undefined}
              onClick={(event) => {
                event.preventDefault();
                scrollToReadmeAnchor(anchorId);
              }}
            >
              {renderInlineNodes(node.children)}
            </a>
          );
        }
        return (
          <a
            key={index}
            href={node.href}
            className={isBadgeLink ? 'readme-badge-link' : undefined}
            target="_blank"
            rel="noopener noreferrer"
          >
            {renderInlineNodes(node.children)}
          </a>
        );
      }
    }
  });
}

function isBadgeOnlyParagraph(children: InlineNode[]): boolean {
  let hasBadge = false;
  for (const node of children) {
    if (node.type === 'text' && !node.text.trim()) continue;
    if (node.type === 'image' && node.isBadge) {
      hasBadge = true;
      continue;
    }
    if (node.type === 'link' && node.children.length === 1 && node.children[0].type === 'image' && node.children[0].isBadge) {
      hasBadge = true;
      continue;
    }
    return false;
  }
  return hasBadge;
}

function renderBlocks(blocks: BlockNode[]): ReactNode {
  return blocks.map((block, index) => {
    switch (block.type) {
      case 'anchor':
        return <span key={`anchor-${block.id}-${index}`} id={`readme-${block.id}`} className="readme-anchor" />;
      case 'hr':
        return <hr key={`hr-${index}`} />;
      case 'code':
        return (
          <pre key={`code-${index}`}>
            <code>{block.text}</code>
          </pre>
        );
      case 'heading': {
        const content = renderInlineNodes(block.children);
        if (block.level === 1) return <h1 key={index}>{content}</h1>;
        if (block.level === 2) return <h2 key={index}>{content}</h2>;
        if (block.level === 3) return <h3 key={index}>{content}</h3>;
        return <h4 key={index}>{content}</h4>;
      }
      case 'paragraph':
        if (isBadgeOnlyParagraph(block.children)) {
          return (
            <div key={`badges-${index}`} className="readme-badges">
              {renderInlineNodes(block.children)}
            </div>
          );
        }
        return <p key={`p-${index}`}>{renderInlineNodes(block.children)}</p>;
      case 'list': {
        const Tag = block.ordered ? 'ol' : 'ul';
        return (
          <Tag key={`list-${index}`}>
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex} className={item.indent > 0 ? `readme-li-indent-${item.indent}` : undefined}>
                {renderInlineNodes(item.children)}
              </li>
            ))}
          </Tag>
        );
      }
      case 'blockquote':
        if (block.alert) {
          const meta = ALERT_META[block.alert];
          return (
            <blockquote key={`alert-${index}`} className={`readme-alert is-${block.alert}`}>
              <div className="readme-alert-title">
                <i className={`bi ${meta.icon}`} aria-hidden="true" />
                <span>{meta.label}</span>
              </div>
              {renderBlocks(block.blocks)}
            </blockquote>
          );
        }
        return <blockquote key={`quote-${index}`}>{renderBlocks(block.blocks)}</blockquote>;
      case 'table':
        return (
          <div className="readme-table-wrap" key={`table-${index}`}>
            <table>
              {block.header.length > 0 ? (
                <thead>
                  <tr>
                    {block.header.map((cell, cellIndex) => (
                      <th
                        key={cellIndex}
                        style={{
                          textAlign: cell.align,
                          width: cell.width,
                        }}
                      >
                        {renderInlineNodes(cell.children)}
                      </th>
                    ))}
                  </tr>
                </thead>
              ) : null}
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((cell, cellIndex) => (
                      <td key={cellIndex} style={{ textAlign: cell.align }}>
                        {renderInlineNodes(cell.children)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case 'center':
        return (
          <div key={`center-${index}`} className="readme-center">
            {renderBlocks(block.blocks)}
          </div>
        );
      case 'details':
        return (
          <details key={`details-${index}`} className="readme-details">
            <summary>{renderInlineNodes(block.summary)}</summary>
            <div className="readme-details-body">{renderBlocks(block.blocks)}</div>
          </details>
        );
    }
  });
}

function MarkdownDocument({ content }: { content: string }) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);
  return <div className="readme-document">{renderBlocks(blocks)}</div>;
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
              <img src="./images/logo.png?v=4.0.4-ug" alt="UG工具箱" style={{ width: 48, height: 48, borderRadius: 12 }} />
            </div>
            <div>
              <span className="pro-kicker">UG NAS SYSTEM TOOLBOX</span>
              <h2 style={{ margin: '2px 0 4px', fontSize: 22 }}>{info?.display_name || 'UG工具箱'}</h2>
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
