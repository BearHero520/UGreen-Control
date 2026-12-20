import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  parseInlineMarkdown,
  parseMarkdownBlocks,
  type BlockNode,
  type InlineNode,
} from '../src/lib/readmeMarkdown.ts';

function collectText(nodes: InlineNode[]): string {
  return nodes
    .map((node) => {
      if (node.type === 'text' || node.type === 'code') return node.text;
      if (node.type === 'strong' || node.type === 'em' || node.type === 'sub' || node.type === 'link') {
        return collectText(node.children);
      }
      return '';
    })
    .join('');
}

function walkBlocks(blocks: BlockNode[], visit: (block: BlockNode) => void) {
  for (const block of blocks) {
    visit(block);
    if (block.type === 'center' || block.type === 'blockquote' || block.type === 'details') {
      walkBlocks(block.blocks, visit);
    }
  }
}

test('parseInlineMarkdown handles linked shields.io badges without leaking raw URL text', () => {
  const line =
    '[![Version](https://img.shields.io/badge/Version-v4.0.0-409EFF?style=flat-square)](https://github.com/BearHero520/LLLED_FPK/releases) ' +
    '[![Platform](https://img.shields.io/badge/Platform-x86__64-6366F1?style=flat-square)](#requirements)';
  const nodes = parseInlineMarkdown(line);
  const links = nodes.filter((node) => node.type === 'link');
  assert.equal(links.length, 2);
  assert.equal(links[0].href, 'https://github.com/BearHero520/LLLED_FPK/releases');
  assert.equal(links[0].children[0].type, 'image');
  assert.equal(links[0].children[0].isBadge, true);
  assert.equal(links[1].anchorId, 'requirements');
  assert.equal(links[1].href, '#readme-requirements');
  assert.doesNotMatch(collectText(nodes), /https?:\/\/|!\[/);
});

test('parseMarkdownBlocks renders full repository README.md with zero leaked HTML tags', () => {
  const readmePath = path.resolve(import.meta.dirname, '../../README.md');
  const raw = fs.readFileSync(readmePath, 'utf8');
  const blocks = parseMarkdownBlocks(raw);

  let centers = 0;
  let anchors = 0;
  let alerts = 0;
  let tables = 0;
  let details = 0;
  let images = 0;
  const leakedText: string[] = [];

  const inspectInlines = (nodes: InlineNode[]) => {
    for (const node of nodes) {
      if (node.type === 'image') images += 1;
      if (node.type === 'text') {
        if (/<(?:div|\/div|img|table|tr|td|th|details|summary|sub|a\s+id=)/i.test(node.text)) {
          leakedText.push(node.text.trim());
        }
        if (/^\s*!\[[^\]]*\]\(/.test(node.text)) {
          leakedText.push(node.text.trim());
        }
      }
      if (node.type === 'strong' || node.type === 'em' || node.type === 'sub' || node.type === 'link') {
        inspectInlines(node.children);
      }
    }
  };

  walkBlocks(blocks, (block) => {
    if (block.type === 'center') centers += 1;
    if (block.type === 'anchor') anchors += 1;
    if (block.type === 'blockquote' && block.alert) alerts += 1;
    if (block.type === 'table') {
      tables += 1;
      for (const cell of block.header) inspectInlines(cell.children);
      for (const row of block.rows) {
        for (const cell of row) inspectInlines(cell.children);
      }
    }
    if (block.type === 'details') {
      details += 1;
      inspectInlines(block.summary);
    }
    if (block.type === 'paragraph' || block.type === 'heading') {
      inspectInlines(block.children);
    }
    if (block.type === 'list') {
      for (const item of block.items) inspectInlines(item.children);
    }
  });

  assert.equal(leakedText.length, 0, `Leaked raw HTML/Markdown text: ${leakedText.join(' | ')}`);
  assert.ok(centers >= 2, 'expected centered header and donate sections');
  assert.ok(anchors >= 6, 'expected section anchors');
  assert.ok(alerts >= 3, 'expected GitHub alert callouts');
  assert.ok(tables >= 6, 'expected Markdown and HTML tables');
  assert.ok(details >= 1, 'expected collapsible changelog details');
  assert.ok(images >= 10, 'expected badges, screenshots, and logo images');
});
