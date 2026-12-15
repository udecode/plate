import {
  decodeHtmlEntities,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
} from '../core';
import { sanitizeInterchangeUrl } from '../interchange';

function escapeMarkdownText(raw: string): string {
  return raw
    .replaceAll('\\', '\\\\')
    .replaceAll('<', '\\<')
    .replaceAll('>', '\\>')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]')
    .replaceAll('*', '\\*')
    .replaceAll('`', '\\`')
    .replaceAll('~', '\\~')
    .replaceAll('\n', '\\\n');
}

function escapeBlockStart(line: string): string {
  if (/^\s*#{1,6}\s/.test(line)) {
    return line.replace(/^(\s*)(#{1,6}\s)/, '$1\\$2');
  }
  if (/^\s*-(?:\s|-+)/.test(line)) {
    return line.replace(/^(\s*)-/, '$1\\-');
  }
  if (/^\s*\d+\.\s/.test(line)) {
    return line.replace(/^(\s*\d+)\.(\s)/, '$1\\.$2');
  }
  return line;
}

function unescapeMarkdown(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '\\' && i + 1 < raw.length) {
      out += raw[i + 1];
      i += 1;
    } else {
      out += raw[i];
    }
  }
  return out;
}

function findUnescaped(raw: string, needle: string, from: number): number {
  const n = raw.length;
  for (let i = from; i < n; i += 1) {
    if (raw[i] === '\\' && i + 1 < n) {
      i += 1;
      continue;
    }
    if (raw.startsWith(needle, i)) {
      return i;
    }
  }
  return -1;
}

function hasOddTrailingBackslashes(line: string): boolean {
  let count = 0;
  for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i -= 1) {
    count += 1;
  }
  return count % 2 === 1;
}

function escapeMarkdownLinkUrl(raw: string): string {
  return raw
    .replaceAll('\\', '%5C')
    .replaceAll('(', '%28')
    .replaceAll(')', '%29')
    .replaceAll('[', '%5B')
    .replaceAll(']', '%5D')
    .replaceAll('<', '%3C')
    .replaceAll('>', '%3E')
    .replaceAll(' ', '%20');
}

function sanitizeCodeFenceLang(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_+#.-]/g, '').slice(0, 32);
}

function maxBacktickRun(body: string): number {
  let maxRun = 0;
  let cur = 0;
  for (let i = 0; i < body.length; i += 1) {
    if (body.charCodeAt(i) === 96) {
      cur += 1;
      if (cur > maxRun) maxRun = cur;
    } else {
      cur = 0;
    }
  }
  return maxRun;
}

function computeSafeFence(body: string): string {
  return '`'.repeat(Math.max(3, maxBacktickRun(body) + 1));
}

function computeInlineCodeFence(body: string): string {
  return '`'.repeat(maxBacktickRun(body) + 1);
}

function extractRawCodeText(nodes: readonly Descendant[]): string {
  let out = '';
  for (const node of nodes) {
    if (isTextNode(node)) {
      out += node.text;
    } else if (isElementNode(node)) {
      out += extractRawCodeText(node.children);
    }
  }
  return out;
}

function serializeInline(nodes: readonly Descendant[]): string {
  let out = '';
  for (const node of nodes) {
    if (isTextNode(node)) {
      let s: string;
      if (node.code) {
        const fence = computeInlineCodeFence(node.text);
        const needsPad =
          node.text.startsWith('`') ||
          node.text.endsWith('`') ||
          (node.text.startsWith(' ') &&
            node.text.endsWith(' ') &&
            node.text.trim().length > 0);
        const pad = needsPad ? ' ' : '';
        s = `${fence}${pad}${node.text}${pad}${fence}`;
      } else {
        s = escapeMarkdownText(node.text);
      }
      if (node.bold) s = `**${s}**`;
      if (node.italic) s = `*${s}*`;
      if (node.strikethrough) s = `~~${s}~~`;
      out += s;
    } else if (isElementNode(node)) {
      if (node.type === 'link' || node.type === 'a') {
        const href =
          typeof node.url === 'string'
            ? sanitizeInterchangeUrl(node.url)
            : null;
        const label = serializeInline(node.children);
        out += href ? `[${label}](${escapeMarkdownLinkUrl(href)})` : label;
      } else if (node.type === 'img' || node.type === 'image') {
        const src =
          typeof node.url === 'string'
            ? sanitizeInterchangeUrl(node.url)
            : null;
        const alt =
          typeof node.alt === 'string' ? escapeMarkdownText(node.alt) : '';
        if (src) out += `![${alt}](${escapeMarkdownLinkUrl(src)})`;
      } else {
        out += serializeInline(node.children);
      }
    }
  }
  return out;
}

export function serializeMarkdown(
  source: DocumentValue | readonly Descendant[]
): string {
  const blocks = Array.isArray(source)
    ? source
    : (source as DocumentValue).children;
  const lines: string[] = [];

  for (const block of blocks) {
    if (isTextNode(block)) {
      lines.push(escapeMarkdownText(block.text));
      continue;
    }
    const el = block as ElementNode;
    if (/^h[1-6]$/.test(el.type)) {
      const lvl = Number(el.type.slice(1));
      lines.push(`${'#'.repeat(lvl)} ${serializeInline(el.children)}`);
    } else if (el.type === 'heading') {
      const rawLvl = Number(el.level);
      const lvl = Number.isFinite(rawLvl)
        ? Math.min(6, Math.max(1, Math.floor(rawLvl)))
        : 1;
      lines.push(`${'#'.repeat(lvl)} ${serializeInline(el.children)}`);
    } else if (el.type === 'blockquote') {
      lines.push(`> ${serializeInline(el.children)}`);
    } else if (el.type === 'code-block' || el.type === 'code_block') {
      const lang =
        typeof el.lang === 'string' ? sanitizeCodeFenceLang(el.lang) : '';
      const body = extractRawCodeText(el.children);
      const fence = computeSafeFence(body);
      lines.push(`${fence}${lang}\n${body}\n${fence}`);
    } else if (el.type === 'hr') {
      lines.push('---');
    } else if (el.type === 'bulleted-list' || el.type === 'ul') {
      const listLines: string[] = [];
      for (const item of el.children) {
        if (isElementNode(item)) {
          listLines.push(`- ${serializeInline(item.children)}`);
        }
      }
      if (listLines.length > 0) lines.push(listLines.join('\n'));
    } else if (el.type === 'numbered-list' || el.type === 'ol') {
      let idx = 1;
      const listLines: string[] = [];
      for (const item of el.children) {
        if (isElementNode(item)) {
          listLines.push(`${idx}. ${serializeInline(item.children)}`);
          idx += 1;
        }
      }
      if (listLines.length > 0) lines.push(listLines.join('\n'));
    } else {
      lines.push(escapeBlockStart(serializeInline(el.children)));
    }
  }

  return lines.join('\n\n');
}

// O(n) linear inline Markdown parser immune to quadratic regex backtracking.
function parseInlineMarkdown(raw: string): Descendant[] {
  const out: Descendant[] = [];
  let textBuf = '';
  const flush = () => {
    if (textBuf.length > 0) {
      out.push({ text: textBuf });
      textBuf = '';
    }
  };

  let i = 0;
  const n = raw.length;
  let noMoreBacktick = false;
  let noMoreCloseBracket = false;
  let noMoreCloseParen = false;
  let noMoreBold = false;
  let noMoreStrike = false;
  let noMoreItalic = false;

  while (i < n) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < n) {
      textBuf += raw[i + 1];
      i += 2;
      continue;
    }

    if (ch === '`' && !noMoreBacktick) {
      let fenceEnd = i + 1;
      while (fenceEnd < n && raw[fenceEnd] === '`') fenceEnd += 1;
      const fenceLen = fenceEnd - i;
      const fenceStr = raw.slice(i, fenceEnd);
      let searchFrom = fenceEnd;
      let matchIdx = -1;
      while (searchFrom < n) {
        const cand = raw.indexOf(fenceStr, searchFrom);
        if (cand === -1) break;
        const prevIsTick = cand > fenceEnd && raw[cand - 1] === '`';
        const nextIsTick = cand + fenceLen < n && raw[cand + fenceLen] === '`';
        if (!prevIsTick && !nextIsTick) {
          matchIdx = cand;
          break;
        }
        searchFrom = cand + 1;
      }
      if (matchIdx !== -1 && matchIdx > fenceEnd) {
        let codeText = raw.slice(fenceEnd, matchIdx);
        if (
          codeText.length >= 2 &&
          codeText.startsWith(' ') &&
          codeText.endsWith(' ') &&
          codeText.trim().length > 0
        ) {
          codeText = codeText.slice(1, -1);
        }
        flush();
        out.push({ code: true, text: codeText });
        i = matchIdx + fenceLen;
        continue;
      }
      if (fenceLen === 1 && !raw.includes('`', fenceEnd)) {
        noMoreBacktick = true;
      }
      textBuf += fenceStr;
      i = fenceEnd;
      continue;
    }

    if (
      ch === '!' &&
      raw[i + 1] === '[' &&
      !noMoreCloseBracket &&
      !noMoreCloseParen
    ) {
      const closeBracket = findUnescaped(raw, ']', i + 2);
      if (closeBracket === -1) {
        noMoreCloseBracket = true;
      } else if (raw[closeBracket + 1] === '(') {
        const closeParen = raw.indexOf(')', closeBracket + 2);
        if (closeParen === -1) {
          noMoreCloseParen = true;
        } else if (closeParen > closeBracket + 2) {
          const alt = unescapeMarkdown(raw.slice(i + 2, closeBracket));
          const rawUrl = decodeHtmlEntities(
            raw.slice(closeBracket + 2, closeParen).trim()
          );
          const safe = sanitizeInterchangeUrl(rawUrl);
          flush();
          if (safe) {
            out.push({
              alt,
              children: [{ text: '' }],
              type: 'img',
              url: safe,
            });
          } else if (alt.length > 0) {
            out.push({ text: alt });
          }
          i = closeParen + 1;
          continue;
        }
      }
      textBuf += ch;
      i += 1;
      continue;
    }

    if (ch === '[' && !noMoreCloseBracket && !noMoreCloseParen) {
      const closeBracket = findUnescaped(raw, ']', i + 1);
      if (closeBracket === -1) {
        noMoreCloseBracket = true;
      } else if (closeBracket > i + 1 && raw[closeBracket + 1] === '(') {
        const closeParen = raw.indexOf(')', closeBracket + 2);
        if (closeParen === -1) {
          noMoreCloseParen = true;
        } else if (closeParen > closeBracket + 2) {
          const label = unescapeMarkdown(raw.slice(i + 1, closeBracket));
          const rawUrl = decodeHtmlEntities(
            raw.slice(closeBracket + 2, closeParen).trim()
          );
          const safe = sanitizeInterchangeUrl(rawUrl);
          flush();
          if (safe) {
            out.push({
              children: [{ text: label }],
              type: 'link',
              url: safe,
            });
          } else {
            out.push({ text: label });
          }
          i = closeParen + 1;
          continue;
        }
      }
      textBuf += ch;
      i += 1;
      continue;
    }

    if (
      ch === '*' &&
      raw[i + 1] === '*' &&
      raw[i + 2] === '*' &&
      !noMoreBold &&
      !noMoreItalic
    ) {
      const end = findUnescaped(raw, '***', i + 3);
      if (end !== -1 && end > i + 3) {
        flush();
        out.push({
          bold: true,
          italic: true,
          text: unescapeMarkdown(raw.slice(i + 3, end)),
        });
        i = end + 3;
        continue;
      }
    }

    if (ch === '*' && raw[i + 1] === '*' && !noMoreBold) {
      const end = findUnescaped(raw, '**', i + 2);
      if (end !== -1 && end > i + 2) {
        flush();
        out.push({
          bold: true,
          text: unescapeMarkdown(raw.slice(i + 2, end)),
        });
        i = end + 2;
        continue;
      }
      if (end === -1) noMoreBold = true;
      textBuf += '**';
      i += 2;
      continue;
    }

    if (ch === '~' && raw[i + 1] === '~' && !noMoreStrike) {
      const end = findUnescaped(raw, '~~', i + 2);
      if (end !== -1 && end > i + 2) {
        flush();
        out.push({
          strikethrough: true,
          text: unescapeMarkdown(raw.slice(i + 2, end)),
        });
        i = end + 2;
        continue;
      }
      if (end === -1) noMoreStrike = true;
      textBuf += '~~';
      i += 2;
      continue;
    }

    if (ch === '*' && !noMoreItalic) {
      const end = findUnescaped(raw, '*', i + 1);
      if (end !== -1 && end > i + 1) {
        flush();
        out.push({
          italic: true,
          text: unescapeMarkdown(raw.slice(i + 1, end)),
        });
        i = end + 1;
        continue;
      }
      if (end === -1) noMoreItalic = true;
      textBuf += ch;
      i += 1;
      continue;
    }

    textBuf += ch;
    i += 1;
  }

  flush();
  return out.length > 0 ? out : [{ text: '' }];
}

export function deserializeMarkdown(markdown: string): Descendant[] {
  const rawLines = markdown.replaceAll('\r\n', '\n').split('\n');
  const blocks: Descendant[] = [];
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i];
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    // CommonMark §4.5: backtick code-fence info strings cannot contain backticks.
    const fenceMatch = /^(`{3,})([^`]*)$/.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const lang = sanitizeCodeFenceLang(fenceMatch[2].trim());
      const codeLines: string[] = [];
      i += 1;
      while (
        i < rawLines.length &&
        !(rawLines[i].startsWith(fence) && /^`{3,}\s*$/.test(rawLines[i]))
      ) {
        codeLines.push(rawLines[i]);
        i += 1;
      }
      if (i < rawLines.length) i += 1;
      blocks.push({
        children: [{ text: codeLines.join('\n') }],
        ...(lang ? { lang } : {}),
        type: 'code-block',
      });
      continue;
    }
    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
    if (headingMatch) {
      blocks.push({
        children: parseInlineMarkdown(headingMatch[2]),
        type: `h${headingMatch[1].length}`,
      });
      i += 1;
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      blocks.push({ children: [{ text: '' }], type: 'hr' });
      i += 1;
      continue;
    }
    if (line.startsWith('> ')) {
      blocks.push({
        children: parseInlineMarkdown(line.slice(2)),
        type: 'blockquote',
      });
      i += 1;
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      const items: ElementNode[] = [];
      while (i < rawLines.length && /^[-*]\s+/.test(rawLines[i])) {
        items.push({
          children: parseInlineMarkdown(rawLines[i].replace(/^[-*]\s+/, '')),
          type: 'li',
        });
        i += 1;
      }
      blocks.push({ children: items, type: 'bulleted-list' });
      continue;
    }
    if (/^\d+\.\s+/.test(line)) {
      const items: ElementNode[] = [];
      while (i < rawLines.length && /^\d+\.\s+/.test(rawLines[i])) {
        items.push({
          children: parseInlineMarkdown(rawLines[i].replace(/^\d+\.\s+/, '')),
          type: 'li',
        });
        i += 1;
      }
      blocks.push({ children: items, type: 'numbered-list' });
      continue;
    }
    let paraLine = line;
    while (hasOddTrailingBackslashes(paraLine) && i + 1 < rawLines.length) {
      i += 1;
      paraLine = `${paraLine}\n${rawLines[i]}`;
    }
    blocks.push({
      children: parseInlineMarkdown(paraLine),
      type: 'paragraph',
    });
    i += 1;
  }

  return blocks.length > 0
    ? blocks
    : [{ children: [{ text: '' }], type: 'paragraph' }];
}

export const MarkdownPlugin = definePlugin({
  api: () => ({
    deserialize: (md: string) => deserializeMarkdown(md),
    serialize: (source: DocumentValue | readonly Descendant[]) =>
      serializeMarkdown(source),
  }),
  formats: {
    markdown: {
      deserialize: (input) =>
        typeof input === 'string' ? deserializeMarkdown(input) : [],
      serialize: (node) =>
        serializeMarkdown(
          Array.isArray(node) ? (node as Descendant[]) : [node as Descendant]
        ),
    },
  },
  key: 'markdown',
});
