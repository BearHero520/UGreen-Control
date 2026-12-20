export const README_REPO_URL = 'https://github.com/BearHero520/LLLED_FPK';
export const README_RAW_BASE = 'https://raw.githubusercontent.com/BearHero520/LLLED_FPK/main';

export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'code'; text: string }
  | { type: 'sub'; children: InlineNode[] }
  | { type: 'break' }
  | { type: 'link'; href: string; anchorId?: string; children: InlineNode[] }
  | { type: 'image'; src: string; alt: string; width?: string; isBadge?: boolean };

export type AlertKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';

export type TableCell = {
  align?: 'left' | 'center' | 'right';
  width?: string;
  children: InlineNode[];
};

export type BlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; children: InlineNode[] }
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'hr' }
  | { type: 'anchor'; id: string }
  | { type: 'code'; lang: string; text: string }
  | { type: 'list'; ordered: boolean; items: Array<{ children: InlineNode[]; indent: number }> }
  | { type: 'blockquote'; alert?: AlertKind; blocks: BlockNode[] }
  | { type: 'table'; header: TableCell[]; rows: TableCell[][] }
  | { type: 'center'; blocks: BlockNode[] }
  | { type: 'details'; summary: InlineNode[]; blocks: BlockNode[] };

export function resolveReadmeHref(raw: string): { href: string; anchorId?: string } {
  const value = raw.trim();
  if (value.startsWith('#')) {
    const id = value.slice(1).trim();
    return { href: `#readme-${id}`, anchorId: id };
  }
  if (/^https?:\/\//i.test(value)) {
    return { href: value };
  }
  return { href: `${README_REPO_URL}/blob/main/${value.replace(/^\.\//, '')}` };
}

export function resolveReadmeImageSrc(raw: string): string {
  const value = raw.trim();
  if (/^https?:\/\//i.test(value)) return value;
  const cleaned = value.replace(/^\.\//, '');
  if (cleaned === 'App.Native.UGreenLED/ICON_256.PNG' || cleaned === 'App.Native.UGreenLED/ICON.PNG') {
    return './images/logo.png?v=2.1.0-toolbox';
  }
  return `${README_RAW_BASE}/${cleaned}`;
}

function parseHtmlAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(raw)) !== null) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return attrs;
}

function isBadgeUrl(src: string): boolean {
  return /img\.shields\.io|badgen\.net|badge/i.test(src);
}

export function parseInlineMarkdown(input: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let cursor = 0;

  const pushText = (text: string) => {
    if (!text) return;
    const prev = nodes[nodes.length - 1];
    if (prev && prev.type === 'text') {
      prev.text += text;
    } else {
      nodes.push({ type: 'text', text });
    }
  };

  while (cursor < input.length) {
    const rest = input.slice(cursor);

    // 1. Linked image / badge: [![alt](imgSrc)](href)
    const linkedImg = rest.match(/^\[!\[([^\]]*)\]\(([^)\s]+)\)\]\(([^)\s]+)\)/);
    if (linkedImg) {
      const imgSrc = resolveReadmeImageSrc(linkedImg[2]);
      const { href, anchorId } = resolveReadmeHref(linkedImg[3]);
      nodes.push({
        type: 'link',
        href,
        anchorId,
        children: [{ type: 'image', src: imgSrc, alt: linkedImg[1], isBadge: isBadgeUrl(imgSrc) }],
      });
      cursor += linkedImg[0].length;
      continue;
    }

    // 2. Standalone Markdown image: ![alt](src)
    const mdImg = rest.match(/^!\[([^\]]*)\]\(([^)\s]+)\)/);
    if (mdImg) {
      const imgSrc = resolveReadmeImageSrc(mdImg[2]);
      nodes.push({
        type: 'image',
        src: imgSrc,
        alt: mdImg[1],
        isBadge: isBadgeUrl(imgSrc),
      });
      cursor += mdImg[0].length;
      continue;
    }

    // 3. Inline HTML <img ... />
    const htmlImg = rest.match(/^<img\s+([^>]*?)\/?\s*>/i);
    if (htmlImg) {
      const attrs = parseHtmlAttrs(htmlImg[1]);
      if (attrs.src) {
        const imgSrc = resolveReadmeImageSrc(attrs.src);
        nodes.push({
          type: 'image',
          src: imgSrc,
          alt: attrs.alt || '',
          width: attrs.width,
          isBadge: isBadgeUrl(imgSrc),
        });
      }
      cursor += htmlImg[0].length;
      continue;
    }

    // 4. Inline HTML <br> / <br/>
    const brMatch = rest.match(/^<br\s*\/?>/i);
    if (brMatch) {
      nodes.push({ type: 'break' });
      cursor += brMatch[0].length;
      continue;
    }

    // 5. Inline HTML <sub>...</sub>
    const subMatch = rest.match(/^<sub>([\s\S]*?)<\/sub>/i);
    if (subMatch) {
      nodes.push({ type: 'sub', children: parseInlineMarkdown(subMatch[1]) });
      cursor += subMatch[0].length;
      continue;
    }

    // 6. Inline HTML <a ...>...</a>
    const htmlAnchor = rest.match(/^<a\s+([^>]*?)>([\s\S]*?)<\/a>/i);
    if (htmlAnchor) {
      const attrs = parseHtmlAttrs(htmlAnchor[1]);
      const inner = htmlAnchor[2];
      if (attrs.href) {
        const { href, anchorId } = resolveReadmeHref(attrs.href);
        nodes.push({ type: 'link', href, anchorId, children: parseInlineMarkdown(inner) });
      } else if (inner.trim()) {
        nodes.push(...parseInlineMarkdown(inner));
      }
      cursor += htmlAnchor[0].length;
      continue;
    }

    // 7. Inline code: `...`
    const codeMatch = rest.match(/^`([^`]+)`/);
    if (codeMatch) {
      nodes.push({ type: 'code', text: codeMatch[1] });
      cursor += codeMatch[0].length;
      continue;
    }

    // 8. Bold: **...**
    const boldMatch = rest.match(/^\*\*([\s\S]+?)\*\*/);
    if (boldMatch) {
      nodes.push({ type: 'strong', children: parseInlineMarkdown(boldMatch[1]) });
      cursor += boldMatch[0].length;
      continue;
    }

    // 9. Markdown link: [label](href)
    const linkMatch = rest.match(/^\[([^\]]+)\]\(([^)\s]+)\)/);
    if (linkMatch) {
      const { href, anchorId } = resolveReadmeHref(linkMatch[2]);
      nodes.push({ type: 'link', href, anchorId, children: parseInlineMarkdown(linkMatch[1]) });
      cursor += linkMatch[0].length;
      continue;
    }

    // 10. Italic: *...* (single asterisk, not whitespace-padded)
    const italicMatch = rest.match(/^\*([^\s*](?:[^*]*?[^\s*])?)\*/);
    if (italicMatch) {
      nodes.push({ type: 'em', children: parseInlineMarkdown(italicMatch[1]) });
      cursor += italicMatch[0].length;
      continue;
    }

    // Advance to next potential syntax character
    const nextSpecial = rest.slice(1).search(/[![`<*]/);
    if (nextSpecial === -1) {
      pushText(rest);
      break;
    }
    pushText(rest.slice(0, nextSpecial + 1));
    cursor += nextSpecial + 1;
  }

  return nodes;
}

function parseHtmlTable(html: string): BlockNode | null {
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  const cellRe = /<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  const header: TableCell[] = [];
  const rows: TableCell[][] = [];
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRe.exec(html)) !== null) {
    const rowHtml = trMatch[1];
    const cells: TableCell[] = [];
    let isHeaderRow = false;
    let cellMatch: RegExpExecArray | null;
    cellRe.lastIndex = 0;
    while ((cellMatch = cellRe.exec(rowHtml)) !== null) {
      const tag = cellMatch[1].toLowerCase();
      if (tag === 'th') isHeaderRow = true;
      const attrs = parseHtmlAttrs(cellMatch[2]);
      const align =
        attrs.align === 'center' || attrs.align === 'right' || attrs.align === 'left'
          ? attrs.align
          : undefined;
      cells.push({
        align,
        width: attrs.width,
        children: parseInlineMarkdown(cellMatch[3].trim()),
      });
    }
    if (!cells.length) continue;
    if (isHeaderRow && !header.length) {
      header.push(...cells);
    } else {
      rows.push(cells);
    }
  }
  if (!header.length && !rows.length) return null;
  return { type: 'table', header, rows };
}

function parsePipeAlignments(separatorLine: string): Array<'left' | 'center' | 'right' | undefined> {
  return separatorLine
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => {
      const trimmed = cell.trim();
      const left = trimmed.startsWith(':');
      const right = trimmed.endsWith(':');
      if (left && right) return 'center';
      if (right) return 'right';
      if (left) return 'left';
      return undefined;
    });
}

function splitPipeRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isBlockStarter(line: string, nextLine: string | undefined): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^```/.test(trimmed)) return true;
  if (/^(#{1,4})\s+/.test(trimmed)) return true;
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (/^(\s*)[-*]\s+/.test(line)) return true;
  if (/^(\s*)\d+[.]\s+/.test(line)) return true;
  if (/^\|.*\|$/.test(trimmed) && /^\|?[\s:|-]+\|?$/.test((nextLine || '').trim())) return true;
  if (/^<(div|p)\b[^>]*align\s*=\s*["']?center["']?[^>]*>/i.test(trimmed)) return true;
  if (/^<\/(div|p)>$/i.test(trimmed)) return true;
  if (/^<a\s+id=["'][^"']+["']\s*><\/a>$/i.test(trimmed)) return true;
  if (/^<table\b/i.test(trimmed)) return true;
  if (/^<details\b/i.test(trimmed)) return true;
  if (/^<img\b/i.test(trimmed)) return true;
  return false;
}

export function parseMarkdownBlocks(content: string): BlockNode[] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const blocks: BlockNode[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();

    if (!trimmed) {
      index += 1;
      continue;
    }

    // Anchor marker: <a id="..."></a>
    const anchorMatch = trimmed.match(/^<a\s+id=["']([^"']+)["']\s*><\/a>$/i);
    if (anchorMatch) {
      blocks.push({ type: 'anchor', id: anchorMatch[1] });
      index += 1;
      continue;
    }

    // Centered container: <div align="center">...</div> or <p align="center">...</p>
    const centerOpen = trimmed.match(/^<(div|p)\b[^>]*align\s*=\s*["']?center["']?[^>]*>([\s\S]*)$/i);
    if (centerOpen) {
      const tag = centerOpen[1].toLowerCase();
      const closeRe = new RegExp(`<\\/${tag}>`, 'i');
      const innerLines: string[] = [];
      let remainder = centerOpen[2];
      if (closeRe.test(remainder)) {
        innerLines.push(remainder.replace(closeRe, ''));
        index += 1;
      } else {
        if (remainder.trim()) innerLines.push(remainder);
        index += 1;
        let depth = 1;
        const openRe = new RegExp(`<${tag}\\b`, 'i');
        while (index < lines.length && depth > 0) {
          const cur = lines[index];
          if (openRe.test(cur)) depth += 1;
          if (closeRe.test(cur)) {
            depth -= 1;
            if (depth === 0) {
              const before = cur.replace(closeRe, '');
              if (before.trim()) innerLines.push(before);
              index += 1;
              break;
            }
          }
          innerLines.push(cur);
          index += 1;
        }
      }
      const innerBlocks = parseMarkdownBlocks(innerLines.join('\n'));
      if (innerBlocks.length) {
        blocks.push({ type: 'center', blocks: innerBlocks });
      }
      continue;
    }

    // Stray closing </div> or </p>
    if (/^<\/(div|p)>$/i.test(trimmed)) {
      index += 1;
      continue;
    }

    // Collapsible <details>...</details>
    if (/^<details\b/i.test(trimmed)) {
      const detailsLines: string[] = [line];
      index += 1;
      while (index < lines.length && !/<\/details>/i.test(lines[index])) {
        detailsLines.push(lines[index++]);
      }
      if (index < lines.length) {
        detailsLines.push(lines[index++]);
      }
      const rawDetails = detailsLines.join('\n');
      const summaryMatch = rawDetails.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i);
      const summaryNodes = parseInlineMarkdown((summaryMatch?.[1] || '查看详情').trim());
      const bodyRaw = rawDetails
        .replace(/^[\s\S]*?<details\b[^>]*>/i, '')
        .replace(/<summary[^>]*>[\s\S]*?<\/summary>/i, '')
        .replace(/<\/details>[\s\S]*$/i, '');
      blocks.push({
        type: 'details',
        summary: summaryNodes,
        blocks: parseMarkdownBlocks(bodyRaw),
      });
      continue;
    }

    // HTML <table>...</table>
    if (/^<table\b/i.test(trimmed)) {
      const tableLines: string[] = [line];
      index += 1;
      while (index < lines.length && !/<\/table>/i.test(lines[index])) {
        tableLines.push(lines[index++]);
      }
      if (index < lines.length) {
        tableLines.push(lines[index++]);
      }
      const parsedTable = parseHtmlTable(tableLines.join('\n'));
      if (parsedTable) blocks.push(parsedTable);
      continue;
    }

    // Multi-line or single-line standalone <img ... />
    if (/^<img\b/i.test(trimmed)) {
      const imgParts: string[] = [trimmed];
      index += 1;
      while (!imgParts[imgParts.length - 1].includes('>') && index < lines.length) {
        imgParts.push(lines[index++].trim());
      }
      const joined = imgParts.join(' ');
      blocks.push({ type: 'paragraph', children: parseInlineMarkdown(joined) });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      index += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith('```')) {
        code.push(lines[index++]);
      }
      if (index < lines.length) index += 1;
      blocks.push({ type: 'code', lang, text: code.join('\n') });
      continue;
    }

    // Heading
    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1].length as 1 | 2 | 3 | 4,
        children: parseInlineMarkdown(heading[2].trim()),
      });
      index += 1;
      continue;
    }

    // Blockquote / GitHub Alert (> [!IMPORTANT] etc.)
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (index < lines.length && /^>\s?/.test(lines[index].trim())) {
        quoteLines.push(lines[index++].trim().replace(/^>\s?/, ''));
      }
      let alert: AlertKind | undefined;
      const alertMatch = quoteLines[0]?.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i);
      if (alertMatch) {
        alert = alertMatch[1].toLowerCase() as AlertKind;
        quoteLines.shift();
      }
      blocks.push({
        type: 'blockquote',
        alert,
        blocks: parseMarkdownBlocks(quoteLines.join('\n')),
      });
      continue;
    }

    // Pipe Markdown table
    if (/^\|.*\|$/.test(trimmed) && /^\|?[\s:|-]+\|?$/.test((lines[index + 1] || '').trim())) {
      const alignments = parsePipeAlignments(lines[index + 1]);
      const header = splitPipeRow(line).map((cell, i) => ({
        align: alignments[i],
        children: parseInlineMarkdown(cell),
      }));
      const rows: TableCell[][] = [];
      index += 2;
      while (index < lines.length && /^\|.*\|$/.test(lines[index].trim())) {
        rows.push(
          splitPipeRow(lines[index++]).map((cell, i) => ({
            align: alignments[i],
            children: parseInlineMarkdown(cell),
          })),
        );
      }
      blocks.push({ type: 'table', header, rows });
      continue;
    }

    // Unordered list (supports indented sub-items)
    if (/^(\s*)[-*]\s+/.test(line)) {
      const items: Array<{ children: InlineNode[]; indent: number }> = [];
      while (index < lines.length) {
        const m = lines[index].match(/^(\s*)[-*]\s+(.*)$/);
        if (!m) break;
        items.push({ indent: Math.min(2, Math.floor(m[1].length / 2)), children: parseInlineMarkdown(m[2].trim()) });
        index += 1;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^(\s*)\d+[.]\s+/.test(line)) {
      const items: Array<{ children: InlineNode[]; indent: number }> = [];
      while (index < lines.length) {
        const m = lines[index].match(/^(\s*)\d+[.]\s+(.*)$/);
        if (!m) break;
        items.push({ indent: Math.min(2, Math.floor(m[1].length / 2)), children: parseInlineMarkdown(m[2].trim()) });
        index += 1;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    // Paragraph (coalesce contiguous lines that don't start another block)
    const paragraph = [trimmed];
    index += 1;
    while (index < lines.length && !isBlockStarter(lines[index], lines[index + 1])) {
      paragraph.push(lines[index++].trim());
    }
    blocks.push({
      type: 'paragraph',
      children: parseInlineMarkdown(paragraph.join(' ')),
    });
  }

  return blocks;
}
