import {
  definePlugin,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
} from '../core';
import { sanitizeInterchangeUrl } from '../interchange';

function serializeInline(nodes: readonly Descendant[]): string {
  let out = '';
  for (const node of nodes) {
    if (isTextNode(node)) {
      let s = node.text;
      if (node.code) s = `\`${s}\``;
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
        out += href ? `[${label}](${href})` : label;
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
      lines.push(block.text);
      continue;
    }
    const el = block as ElementNode;
    if (/^h[1-6]$/.test(el.type)) {
      const lvl = Number(el.type.slice(1));
      lines.push(`${'#'.repeat(lvl)} ${serializeInline(el.children)}`);
    } else if (el.type === 'heading') {
      const lvl = Math.min(6, Math.max(1, Number(el.level) || 1));
      lines.push(`${'#'.repeat(lvl)} ${serializeInline(el.children)}`);
    } else if (el.type === 'blockquote') {
      lines.push(`> ${serializeInline(el.children)}`);
    } else if (el.type === 'code-block' || el.type === 'code_block') {
      const lang = typeof el.lang === 'string' ? el.lang : '';
      lines.push(`\`\`\`${lang}\n${serializeInline(el.children)}\n\`\`\``);
    } else if (el.type === 'hr') {
      lines.push('---');
    } else if (el.type === 'bulleted-list' || el.type === 'ul') {
      for (const item of el.children) {
        if (isElementNode(item)) {
          lines.push(`- ${serializeInline(item.children)}`);
        }
      }
    } else if (el.type === 'numbered-list' || el.type === 'ol') {
      let idx = 1;
      for (const item of el.children) {
        if (isElementNode(item)) {
          lines.push(`${idx}. ${serializeInline(item.children)}`);
          idx += 1;
        }
      }
    } else {
      lines.push(serializeInline(el.children));
    }
  }

  return lines.join('\n\n');
}

function parseInlineMarkdown(raw: string): Descendant[] {
  const out: Descendant[] = [];
  const tokenRe =
    /\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*]+)\*|`([^`]+)`/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(raw)) !== null) {
    if (match.index > last) {
      out.push({ text: raw.slice(last, match.index) });
    }
    if (match[1] !== undefined && match[2] !== undefined) {
      const safe = sanitizeInterchangeUrl(match[2]);
      if (safe) {
        out.push({
          children: [{ text: match[1] }],
          type: 'link',
          url: safe,
        });
      } else {
        out.push({ text: match[1] });
      }
    } else if (match[3] !== undefined) {
      out.push({ bold: true, text: match[3] });
    } else if (match[4] !== undefined) {
      out.push({ strikethrough: true, text: match[4] });
    } else if (match[5] !== undefined) {
      out.push({ italic: true, text: match[5] });
    } else if (match[6] !== undefined) {
      out.push({ code: true, text: match[6] });
    }
    last = match.index + match[0].length;
  }
  if (last < raw.length) {
    out.push({ text: raw.slice(last) });
  }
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
    if (line.startsWith('```')) {
      const lang = line.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < rawLines.length && !rawLines[i].startsWith('```')) {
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
    blocks.push({
      children: parseInlineMarkdown(line),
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
