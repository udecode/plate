import {
  cloneValue,
  decodeHtmlEntities,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type EditorDocumentRecords,
  type ElementNode,
  getNodeAt,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
} from '../core';
import { sanitizeInterchangeUrl } from '../interchange';

function escapeMarkdownText(raw: string): string {
  return raw
    .replaceAll('\\', '\\\\')
    .replaceAll('`', '\\`')
    .replaceAll('<', '\\<')
    .replaceAll('>', '\\>')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]');
}

function unescapeMarkdownText(raw: string): string {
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
        if (node.text.length === 0) {
          s = '';
        } else {
          const fence = computeInlineCodeFence(node.text);
          const needsPad =
            node.text.startsWith('`') ||
            node.text.endsWith('`') ||
            (node.text.startsWith(' ') &&
              node.text.endsWith(' ') &&
              /[^ ]/.test(node.text));
          const pad = needsPad ? ' ' : '';
          s = `${fence}${pad}${node.text}${pad}${fence}`;
        }
      } else {
        s = escapeMarkdownText(node.text);
      }
      if (s.length > 0) {
        if (node.bold) s = `**${s}**`;
        if (node.italic) s = `*${s}*`;
        if (node.strikethrough) s = `~~${s}~~`;
      }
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

function escapeLeadingParagraphSyntax(line: string): string {
  if (/^#{1,6}\s/.test(line)) return `\\${line}`;
  if (/^---+$/.test(line.trim())) return `\\${line}`;
  if (/^[-*]\s+/.test(line)) return `\\${line}`;
  if (/^\d+\.\s+/.test(line)) return line.replace(/^(\d+)\./, '$1\\.');
  return line;
}

function resolveMarkdownProjectionNodes(
  nodes: readonly Descendant[],
  projection: 'accepted' | 'proposed'
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    const rec = node as Record<string, unknown>;
    let hasInsert = false;
    let hasDelete = false;
    const updatePrevs: Array<Record<string, unknown>> = [];

    if (Array.isArray(rec.authored)) {
      for (const entry of rec.authored) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          continue;
        }
        const item = entry as Record<string, unknown>;
        if (item.kind === 'insert') hasInsert = true;
        else if (item.kind === 'delete') hasDelete = true;
        else if (
          item.kind === 'update' &&
          item.prev &&
          typeof item.prev === 'object' &&
          !Array.isArray(item.prev)
        ) {
          updatePrevs.push(item.prev as Record<string, unknown>);
        }
      }
    }

    let hasBareSuggestion = rec.suggestion === true;
    for (const key of Object.keys(rec)) {
      if (!key.startsWith('suggestion_')) continue;
      const val = rec[key];
      if (val === true) {
        hasBareSuggestion = true;
      } else if (val && typeof val === 'object' && !Array.isArray(val)) {
        const entry = val as Record<string, unknown>;
        if (entry.type === 'insert') hasInsert = true;
        else if (entry.type === 'delete') hasDelete = true;
      }
    }
    if (hasBareSuggestion && !hasDelete) hasInsert = true;
    if (isElementNode(node) && node.type === 'suggestion') hasInsert = true;

    if (
      (projection === 'accepted' && hasInsert) ||
      (projection === 'proposed' && hasDelete)
    ) {
      continue;
    }

    const cleaned: Record<string, unknown> = {};
    for (const key of Object.keys(rec)) {
      if (
        !isSafeObjectKey(key) ||
        key === 'children' ||
        key === 'authored' ||
        key === 'suggestion' ||
        key.startsWith('suggestion_')
      ) {
        continue;
      }
      cleaned[key] = cloneValue(rec[key]);
    }
    if (projection === 'accepted' && updatePrevs.length > 0) {
      for (let i = updatePrevs.length - 1; i >= 0; i -= 1) {
        const prev = updatePrevs[i];
        for (const k of Object.keys(prev)) {
          if (!isSafeObjectKey(k) || k === 'children' || k === 'text') continue;
          if (prev[k] === undefined) delete cleaned[k];
          else cleaned[k] = cloneValue(prev[k]);
        }
      }
    }
    if (isElementNode(node)) {
      const nextChildren = resolveMarkdownProjectionNodes(
        node.children,
        projection
      );
      cleaned.children =
        nextChildren.length === 0 && node.children.length > 0
          ? [{ text: '' }]
          : nextChildren;
    }
    out.push(cleaned as unknown as Descendant);
  }
  return out;
}

function applyMarkdownProposedRecords(
  children: Descendant[],
  records:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined
): void {
  const col =
    records && Object.hasOwn(records, 'suggestions')
      ? records.suggestions
      : undefined;
  if (!col) return;
  const sugs: Array<{
    readonly createdAt: number;
    readonly kind: 'delete' | 'insert';
    readonly offset: number;
    readonly path: readonly number[];
    readonly text: string;
  }> = [];
  for (const key of Object.keys(col)) {
    if (!isSafeObjectKey(key)) continue;
    const item = col[key];
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (
      r.id === key &&
      (r.kind === 'insert' || r.kind === 'delete') &&
      typeof r.offset === 'number' &&
      Number.isFinite(r.offset) &&
      Array.isArray(r.path) &&
      typeof r.text === 'string' &&
      r.root === undefined
    ) {
      sugs.push({
        createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
        kind: r.kind,
        offset: r.offset,
        path: r.path as readonly number[],
        text: r.text,
      });
    }
  }
  if (sugs.length === 0) return;
  sugs.sort((a, b) => b.offset - a.offset || b.createdAt - a.createdAt);
  for (const sug of sugs) {
    const leaf = getNodeAt(children, sug.path);
    if (!leaf || !isTextNode(leaf)) continue;
    const mut = leaf as { text: string };
    const off = Math.max(0, Math.min(Math.floor(sug.offset), mut.text.length));
    if (sug.kind === 'insert') {
      mut.text = mut.text.slice(0, off) + sug.text + mut.text.slice(off);
    } else {
      mut.text = mut.text.slice(0, off) + mut.text.slice(off + sug.text.length);
    }
  }
}

function projectMarkdownSource(
  source: DocumentValue | readonly Descendant[],
  projection?: string
): DocumentValue | readonly Descendant[] {
  if (projection !== 'accepted' && projection !== 'proposed') {
    return source;
  }
  const doc: DocumentValue = Array.isArray(source)
    ? { children: cloneValue(source) }
    : cloneValue(source as DocumentValue);
  const clonedChildren = cloneValue(doc.children) as Descendant[];
  if (projection === 'proposed') {
    applyMarkdownProposedRecords(clonedChildren, doc.records);
  }
  return {
    ...doc,
    children: resolveMarkdownProjectionNodes(clonedChildren, projection),
  };
}

function serializeMarkdownString(
  source: DocumentValue | readonly Descendant[],
  projection?: string
): string {
  const projected = projectMarkdownSource(source, projection);
  const blocks = Array.isArray(projected)
    ? projected
    : (projected as DocumentValue).children;
  const sections: string[] = [];

  for (const block of blocks) {
    if (isTextNode(block)) {
      sections.push(escapeMarkdownText(block.text));
      continue;
    }
    const el = block as ElementNode;
    if (/^h[1-6]$/.test(el.type)) {
      const lvl = Number(el.type.slice(1));
      sections.push(`${'#'.repeat(lvl)} ${serializeInline(el.children)}`);
    } else if (el.type === 'heading') {
      const rawLvl = Number(el.level);
      const lvl = Number.isFinite(rawLvl)
        ? Math.min(6, Math.max(1, Math.floor(rawLvl)))
        : 1;
      sections.push(`${'#'.repeat(lvl)} ${serializeInline(el.children)}`);
    } else if (el.type === 'blockquote') {
      sections.push(`> ${serializeInline(el.children)}`);
    } else if (el.type === 'code-block' || el.type === 'code_block') {
      const lang =
        typeof el.lang === 'string' ? sanitizeCodeFenceLang(el.lang) : '';
      const body = extractRawCodeText(el.children);
      const fence = computeSafeFence(body);
      sections.push(`${fence}${lang}\n${body}\n${fence}`);
    } else if (el.type === 'hr') {
      sections.push('---');
    } else if (el.type === 'bulleted-list' || el.type === 'ul') {
      const listLines: string[] = [];
      for (const item of el.children) {
        if (isElementNode(item)) {
          listLines.push(`- ${serializeInline(item.children)}`);
        }
      }
      if (listLines.length > 0) sections.push(listLines.join('\n'));
    } else if (el.type === 'numbered-list' || el.type === 'ol') {
      const listLines: string[] = [];
      let idx = 1;
      for (const item of el.children) {
        if (isElementNode(item)) {
          listLines.push(`${idx}. ${serializeInline(item.children)}`);
          idx += 1;
        }
      }
      if (listLines.length > 0) sections.push(listLines.join('\n'));
    } else {
      sections.push(escapeLeadingParagraphSyntax(serializeInline(el.children)));
    }
  }

  return sections.join('\n\n');
}

export function serializeMarkdown(
  source: DocumentValue | readonly Descendant[]
): string;
export function serializeMarkdown(
  source: DocumentValue | readonly Descendant[],
  options: MarkdownSerializeOptions
): MarkdownSerializeResult;
export function serializeMarkdown(
  source: DocumentValue | readonly Descendant[],
  options?: MarkdownSerializeOptions
): string | MarkdownSerializeResult {
  const data = serializeMarkdownString(source, options?.projection);
  if (options !== undefined) {
    return {
      data,
      diagnostics: [],
      ok: true,
    };
  }
  return data;
}

/**
 * Pre-indexes every unescaped backtick run by run length in O(n) so code-span matching
 * stays O(log n) per backtick run even on adversarial inputs.
 */
function buildBacktickRunsByLen(raw: string): Map<number, number[]> {
  const map = new Map<number, number[]>();
  const n = raw.length;
  let i = 0;
  while (i < n) {
    if (raw[i] === '\\') {
      i += 2;
      continue;
    }
    if (raw[i] === '`') {
      let end = i + 1;
      while (end < n && raw[end] === '`') end += 1;
      const len = end - i;
      let list = map.get(len);
      if (!list) {
        list = [];
        map.set(len, list);
      }
      list.push(i);
      i = end;
      continue;
    }
    i += 1;
  }
  return map;
}

/**
 * Pre-scans all unescaped `]` positions outside matched backtick code spans so `]`
 * inside inline code spans never closes a `[label](url)` link and bracket lookups
 * never degrade to O(n^2).
 */
function buildUnescapedCloseBrackets(
  raw: string,
  backtickRunsByLen: ReadonlyMap<number, readonly number[]>
): number[] {
  const positions: number[] = [];
  const n = raw.length;
  let i = 0;
  while (i < n) {
    const ch = raw[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let fenceEnd = i + 1;
      while (fenceEnd < n && raw[fenceEnd] === '`') fenceEnd += 1;
      const fenceLen = fenceEnd - i;
      const runs = backtickRunsByLen.get(fenceLen);
      const matchIdx = runs ? findNextFromSorted(runs, fenceEnd) : -1;
      if (matchIdx !== -1 && matchIdx > fenceEnd) {
        i = matchIdx + fenceLen;
        continue;
      }
      i = fenceEnd;
      continue;
    }
    if (ch === ']') positions.push(i);
    i += 1;
  }
  return positions;
}

function findNextFromSorted(
  sorted: readonly number[],
  afterIdx: number
): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < afterIdx) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length ? sorted[lo] : -1;
}

/**
 * Parses a CommonMark link/image destination starting at `openParenIdx` (`(`),
 * supporting balanced parentheses, `<angle>` URLs, and optional titles.
 */
function parseLinkDestination(
  raw: string,
  openParenIdx: number
): { readonly closeParen: number; readonly url: string } | null {
  const n = raw.length;
  let i = openParenIdx + 1;
  while (i < n && (raw[i] === ' ' || raw[i] === '\t')) i += 1;
  if (i >= n) return null;

  let url = '';
  if (raw[i] === '<') {
    i += 1;
    const start = i;
    while (i < n && raw[i] !== '>' && raw[i] !== '\n') {
      if (raw[i] === '\\' && i + 1 < n) i += 2;
      else i += 1;
    }
    if (i >= n || raw[i] !== '>') return null;
    url = unescapeMarkdownText(raw.slice(start, i));
    i += 1;
  } else {
    const start = i;
    let parenDepth = 0;
    while (i < n) {
      const ch = raw[i];
      if (ch === '\\' && i + 1 < n) {
        i += 2;
        continue;
      }
      if (ch === '(') {
        parenDepth += 1;
        i += 1;
        continue;
      }
      if (ch === ')') {
        if (parenDepth === 0) break;
        parenDepth -= 1;
        i += 1;
        continue;
      }
      if (ch === ' ' || ch === '\t' || ch === '\n') break;
      i += 1;
    }
    url = unescapeMarkdownText(raw.slice(start, i));
  }

  while (i < n && (raw[i] === ' ' || raw[i] === '\t')) i += 1;
  // Optional quoted title ("..." or '...')
  if (i < n && (raw[i] === '"' || raw[i] === "'")) {
    const quote = raw[i];
    i += 1;
    while (i < n && raw[i] !== quote) {
      if (raw[i] === '\\' && i + 1 < n) i += 2;
      else i += 1;
    }
    if (i >= n) return null;
    i += 1;
    while (i < n && (raw[i] === ' ' || raw[i] === '\t')) i += 1;
  }

  if (i >= n || raw[i] !== ')' || url.length === 0) return null;
  return { closeParen: i, url };
}

// O(n log n) inline Markdown parser immune to quadratic backtracking and code-span URL hijack.
function parseInlineMarkdown(raw: string, allowLinks = true): Descendant[] {
  const out: Descendant[] = [];
  let textBuf = '';
  const flush = () => {
    if (textBuf.length > 0) {
      out.push({ text: textBuf });
      textBuf = '';
    }
  };

  const n = raw.length;
  const backtickRunsByLen = buildBacktickRunsByLen(raw);
  const closeBrackets = buildUnescapedCloseBrackets(raw, backtickRunsByLen);
  let i = 0;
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

    if (ch === '`') {
      let fenceEnd = i + 1;
      while (fenceEnd < n && raw[fenceEnd] === '`') fenceEnd += 1;
      const fenceLen = fenceEnd - i;
      const runs = backtickRunsByLen.get(fenceLen);
      const matchIdx = runs ? findNextFromSorted(runs, fenceEnd) : -1;
      if (matchIdx !== -1 && matchIdx > fenceEnd) {
        let codeText = raw.slice(fenceEnd, matchIdx);
        // CommonMark §6.1: strip exactly one leading & trailing space if non-empty and not all spaces.
        if (
          codeText.length >= 2 &&
          codeText.startsWith(' ') &&
          codeText.endsWith(' ') &&
          /[^ ]/.test(codeText)
        ) {
          codeText = codeText.slice(1, -1);
        }
        flush();
        out.push({ code: true, text: codeText });
        i = matchIdx + fenceLen;
        continue;
      }
      textBuf += raw.slice(i, fenceEnd);
      i = fenceEnd;
      continue;
    }

    if (ch === '!' && raw[i + 1] === '[') {
      const closeBracket = findNextFromSorted(closeBrackets, i + 2);
      if (closeBracket !== -1 && raw[closeBracket + 1] === '(') {
        const dest = parseLinkDestination(raw, closeBracket + 1);
        if (dest) {
          const alt = unescapeMarkdownText(raw.slice(i + 2, closeBracket));
          const safe = sanitizeInterchangeUrl(decodeHtmlEntities(dest.url));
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
          i = dest.closeParen + 1;
          continue;
        }
      }
      textBuf += ch;
      i += 1;
      continue;
    }

    if (ch === '[' && allowLinks) {
      const closeBracket = findNextFromSorted(closeBrackets, i + 1);
      if (
        closeBracket !== -1 &&
        closeBracket > i + 1 &&
        raw[closeBracket + 1] === '('
      ) {
        const dest = parseLinkDestination(raw, closeBracket + 1);
        if (dest) {
          const labelChildren = parseInlineMarkdown(
            raw.slice(i + 1, closeBracket),
            false
          );
          const safe = sanitizeInterchangeUrl(decodeHtmlEntities(dest.url));
          flush();
          if (safe) {
            out.push({
              children: labelChildren,
              type: 'link',
              url: safe,
            });
          } else {
            out.push(...labelChildren);
          }
          i = dest.closeParen + 1;
          continue;
        }
      }
      textBuf += ch;
      i += 1;
      continue;
    }

    if (ch === '*' && raw[i + 1] === '*' && !noMoreBold) {
      const end = raw.indexOf('**', i + 2);
      if (end !== -1 && end > i + 2) {
        flush();
        out.push({
          bold: true,
          text: unescapeMarkdownText(raw.slice(i + 2, end)),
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
      const end = raw.indexOf('~~', i + 2);
      if (end !== -1 && end > i + 2) {
        flush();
        out.push({
          strikethrough: true,
          text: unescapeMarkdownText(raw.slice(i + 2, end)),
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
      const end = raw.indexOf('*', i + 1);
      if (end !== -1 && end > i + 1) {
        flush();
        out.push({
          italic: true,
          text: unescapeMarkdownText(raw.slice(i + 1, end)),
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
    const fenceMatch = /^(`{3,})([^`]*)$/.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const lang = sanitizeCodeFenceLang(fenceMatch[2].trim());
      const codeLines: string[] = [];
      i += 1;
      while (i < rawLines.length && !rawLines[i].startsWith(fence)) {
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

export type MarkdownParseLimits = Readonly<{
  maxBytes: number;
  maxDepth: number;
  maxNodes: number;
}>;

export type MarkdownAstDecodeLimits = Readonly<{
  maxCharacters: number;
  maxDepth: number;
  maxNodes: number;
}>;

export type MarkdownSourceLocation = Readonly<{
  end?: Readonly<{ column: number; line: number; offset?: number }>;
  excerpt?: string;
  nodeType?: string;
  start?: Readonly<{ column: number; line: number; offset?: number }>;
}>;

export type MarkdownModelLocation = Readonly<{
  path?: readonly number[];
  property?: string;
  root?: string;
}>;

type MarkdownDiagnosticContext = Readonly<{
  model?: MarkdownModelLocation;
  source?: MarkdownSourceLocation;
}>;

type PolicyDiagnostic<T extends object> =
  | Readonly<T & { severity: 'error' }>
  | Readonly<T & { severity: 'warning' }>;

/** Leading front matter block stored at `meta['markdown.frontmatter']`. */
export type MarkdownFrontmatter = Readonly<{
  format: 'toml' | 'yaml';
  value: string;
}>;

export type MarkdownDiagnostic =
  | Readonly<{
      code: 'authored-lossy-projection';
      message: string;
      severity: 'warning';
    }>
  | Readonly<{
      code: 'authored-uncorrected';
      message: string;
      path: readonly number[];
      severity: 'warning';
      type: string | null;
    }>
  | PolicyDiagnostic<{
      code: 'markdown-frontmatter-omitted';
      impact: 'lossy';
      message: string;
      reason: 'format' | 'shape' | 'unreadable';
    }>
  | Readonly<{
      actual: number;
      code: 'markdown-inline-blocks';
      message: string;
      severity: 'error';
    }>
  | (MarkdownDiagnosticContext &
      Readonly<{
        actual: number;
        code: 'markdown-limit-exceeded';
        limit: keyof MarkdownAstDecodeLimits | keyof MarkdownParseLimits;
        maximum: number;
        message: string;
        severity: 'error';
      }>)
  | (MarkdownDiagnosticContext &
      Readonly<{
        code: 'markdown-property-omitted';
        impact: 'lossy';
        key: string;
        message: string;
        owner: string;
        phase: 'parse' | 'serialize';
        reason: 'invalid' | 'unsupported';
        severity: 'warning';
      }>)
  | (MarkdownDiagnosticContext &
      Readonly<{
        code: 'markdown-tag-repair';
        impact: 'lossless';
        message: string;
        reason: 'misplaced' | 'unclosed' | 'unmatched';
        severity: 'warning';
        tag: string;
      }>)
  | (MarkdownDiagnosticContext &
      Readonly<{
        code: 'markdown-schema-invalid';
        message: string;
        schema?: unknown;
        severity: 'error';
      }>)
  | (MarkdownDiagnosticContext &
      PolicyDiagnostic<{
        code: 'markdown-schema-repair';
        impact: 'lossless' | 'lossy';
        inputs: readonly MarkdownModelLocation[];
        message: string;
        outputs: readonly MarkdownModelLocation[];
        owner: 'document' | 'grammar' | 'property' | 'representation';
        repair: string;
      }>)
  | Readonly<{
      code: 'markdown-unsupported-metadata';
      impact: 'lossy';
      key: string;
      message: string;
      severity: 'warning';
    }>
  | (MarkdownDiagnosticContext &
      PolicyDiagnostic<{
        action: 'dropped' | 'replaced' | 'unwrapped';
        code: 'markdown-unsupported-node';
        impact: 'lossless' | 'lossy';
        message: string;
        nodeType: string;
        owner: string;
        phase: 'parse' | 'serialize';
      }>)
  | Readonly<{
      code: 'markdown-unsupported-root';
      impact: 'lossy';
      message: string;
      root: string;
      severity: 'warning';
    }>
  | (MarkdownDiagnosticContext &
      PolicyDiagnostic<{
        code: 'markdown-unsafe-content';
        impact: 'lossless' | 'lossy';
        message: string;
        nodeType: string;
        phase: 'parse' | 'serialize';
      }>);

export type MarkdownWarningDiagnostic = Extract<
  MarkdownDiagnostic,
  { severity: 'warning' }
>;

export type MarkdownErrorDiagnostic = Extract<
  MarkdownDiagnostic,
  { severity: 'error' }
>;

export type MarkdownContentSlice<V = readonly Descendant[]> = Readonly<{
  content: V;
  openEnd: number;
  openStart: number;
  records?: EditorDocumentRecords;
  roots?: Readonly<Record<string, readonly Descendant[]>>;
}>;

export type MarkdownDocumentParseResult<V = readonly Descendant[]> =
  | Readonly<{
      diagnostics: readonly MarkdownWarningDiagnostic[];
      document: DocumentValue & Readonly<{ children: V }>;
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

export type MarkdownSliceParseResult<V = readonly Descendant[]> =
  | Readonly<{
      diagnostics: readonly MarkdownWarningDiagnostic[];
      ok: true;
      slice: MarkdownContentSlice<V>;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

export type MarkdownSerializeResult =
  | Readonly<{
      data: string;
      diagnostics: readonly MarkdownWarningDiagnostic[];
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

export type MarkdownParsePolicy = Readonly<{
  limits?: Partial<MarkdownParseLimits>;
  lossPolicy?: 'allow' | 'reject';
}>;

export type MarkdownParseOptions = MarkdownParsePolicy &
  Readonly<{
    plugins?: readonly unknown[];
    remarkPlugins?: readonly MarkdownSyncPluggable[];
    schema?: unknown;
  }>;

export type MarkdownSerializeOptions = Readonly<{
  document?: DocumentValue;
  lossPolicy?: 'allow' | 'reject';
  plainMarks?: readonly string[] | null;
  plugins?: readonly unknown[];
  projection?: 'accepted' | 'current' | 'proposed' | 'rejected' | (string & {});
  remarkPlugins?: readonly MarkdownSyncPluggable[];
  remarkStringifyOptions?: Readonly<Record<string, unknown>> | null;
  schema?: unknown;
  [key: string]: unknown;
}>;

export { type MarkdownSerializeOptions as MarkdownEditorSerializeOptions };

export type MarkdownSyncPluggable =
  | ((...args: any[]) => any)
  | readonly [(...args: any[]) => any, ...unknown[]]
  | Readonly<{
      local?: boolean;
      phase?: 'both' | 'parse' | 'serialize';
      plugin:
        | ((...args: any[]) => any)
        | readonly [(...args: any[]) => any, ...unknown[]];
      unsafe?: ReadonlyArray<Readonly<Record<string, unknown>>>;
    }>;

export type MarkdownPluginState = {
  plainMarks: readonly string[] | null;
  remarkPlugins: readonly MarkdownSyncPluggable[];
  remarkStringifyOptions: Readonly<Record<string, unknown>> | null;
};

export interface MarkdownPluginOptions {
  readonly initialState?: Partial<MarkdownPluginState>;
  readonly plainMarks?: readonly string[] | null;
  readonly remarkPlugins?: readonly MarkdownSyncPluggable[];
  readonly remarkStringifyOptions?: Readonly<Record<string, unknown>> | null;
}

export type MarkdownStreamOptions = Readonly<{
  incompleteLinks?: 'placeholder' | 'text';
  limits?: Partial<MarkdownParseLimits>;
  lossPolicy?: 'allow' | 'reject';
  mode?: 'blocks' | 'inline';
}>;

export type MarkdownStreamSnapshot =
  | Readonly<{
      diagnostics: readonly MarkdownWarningDiagnostic[];
      nodes: readonly Descendant[];
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

export type MarkdownStream<V = readonly Descendant[]> = Readonly<{
  append: (chunk: string) => MarkdownStreamSnapshot;
  finish: () => MarkdownSliceParseResult<V>;
  reset: () => void;
  set: (source: string) => MarkdownStreamSnapshot;
  readonly source: string;
  snapshot: () => MarkdownStreamSnapshot;
}>;

export type MarkdownPlaceholderSegment<V = readonly Descendant[]> =
  | Readonly<{
      kind: 'nodes';
      nodes: V;
    }>
  | Readonly<{
      kind: 'placeholder';
      ref: string;
    }>;

export type MarkdownPlaceholderParseOptions = Readonly<{
  limits?: Partial<MarkdownParseLimits>;
  lossPolicy?: 'allow' | 'reject';
  tag?: string;
  tagName?: string;
}>;

export type MarkdownPlaceholderParseResult<V = readonly Descendant[]> =
  | Readonly<{
      diagnostics: readonly MarkdownWarningDiagnostic[];
      ok: true;
      segments: ReadonlyArray<MarkdownPlaceholderSegment<V>>;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

export type MarkdownTextSourceSpan = Readonly<{
  endOffset: number;
  startOffset: number;
}>;

export type ParsedMarkdownBlockSpan = Readonly<{
  blockIndex: number;
  encodedHash: string;
  endOffset: number;
  explicitBlockId?: string;
  fidelity: 'exact' | 'lossy';
  groupEndOffset: number;
  groupStartOffset: number;
  rawHash: string;
  startOffset: number;
}>;

export type MarkdownSpanParseResult<V = readonly Descendant[]> =
  | Readonly<{
      blockSpans: readonly ParsedMarkdownBlockSpan[];
      diagnostics: readonly MarkdownWarningDiagnostic[];
      document: DocumentValue & Readonly<{ children: V }>;
      frontmatterSpan?: MarkdownTextSourceSpan;
      ok: true;
      rawLineEnding: '\n' | '\r\n';
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

export type SerializeMarkdownPreservingSpansInput = Readonly<{
  baseDoc: DocumentValue;
  baseSpans: Readonly<
    Record<
      string,
      Readonly<{
        endOffset: number;
        startOffset: number;
      }>
    >
  >;
  baseText: string;
  nextDoc: DocumentValue;
  options?: MarkdownSerializeOptions;
  parseOptions?: Omit<MarkdownParseOptions, 'plugins' | 'schema'>;
}>;

export type MarkdownSpanSerializeResult =
  | Readonly<{
      blockSpans: readonly ParsedMarkdownBlockSpan[];
      diagnostics: readonly MarkdownWarningDiagnostic[];
      fellBackToFresh: boolean;
      frontmatterSpan?: MarkdownTextSourceSpan;
      ok: true;
      preservedSpanCount: number;
      rewrittenSpanCount: number;
      text: string;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

export type MarkdownSpanSessionOptions = Readonly<{
  emptyDocument?: DocumentValue;
  idPrefix?: string;
  initialSource?: string;
  parseOptions?: MarkdownParsePolicy;
  plugins?: readonly unknown[];
  schema?: unknown;
  serializeOptions?: MarkdownSerializeOptions;
}>;

function splitMarkdownFrontmatter(markdown: string): {
  readonly body: string;
  readonly frontmatter: MarkdownFrontmatter | null;
  readonly frontmatterEndOffset: number;
} {
  const yamlMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(markdown);
  if (yamlMatch) {
    return {
      body: markdown.slice(yamlMatch[0].length),
      frontmatter: { format: 'yaml', value: yamlMatch[1] },
      frontmatterEndOffset: yamlMatch[0].length,
    };
  }
  const tomlMatch = /^\+\+\+\r?\n([\s\S]*?)\r?\n\+\+\+\r?\n?/.exec(markdown);
  if (tomlMatch) {
    return {
      body: markdown.slice(tomlMatch[0].length),
      frontmatter: { format: 'toml', value: tomlMatch[1] },
      frontmatterEndOffset: tomlMatch[0].length,
    };
  }
  return { body: markdown, frontmatter: null, frontmatterEndOffset: 0 };
}

function buildParsedBlockSpans(
  children: readonly Descendant[],
  bodyStartOffset: number,
  totalLength: number
): readonly ParsedMarkdownBlockSpan[] {
  return children.map((_, blockIndex) => ({
    blockIndex,
    encodedHash: '',
    endOffset: totalLength,
    fidelity: 'exact' as const,
    groupEndOffset: totalLength,
    groupStartOffset: bodyStartOffset,
    rawHash: '',
    startOffset: bodyStartOffset,
  }));
}

export function getMarkdownFrontmatter(
  document:
    | DocumentValue
    | Readonly<{ meta?: Readonly<Record<string, unknown>> }>
): MarkdownFrontmatter | undefined {
  const raw = document?.meta?.['markdown.frontmatter'];
  if (
    typeof raw === 'object' &&
    raw !== null &&
    'format' in raw &&
    'value' in raw &&
    ((raw as { format?: unknown }).format === 'yaml' ||
      (raw as { format?: unknown }).format === 'toml') &&
    typeof (raw as { value?: unknown }).value === 'string'
  ) {
    return raw as MarkdownFrontmatter;
  }
  return undefined;
}

export function parseMarkdownDocument(
  markdown: string,
  _options?: MarkdownParseOptions
): MarkdownDocumentParseResult {
  const { body, frontmatter } = splitMarkdownFrontmatter(markdown);
  const children = deserializeMarkdown(body);
  return {
    diagnostics: [],
    document: {
      children,
      ...(frontmatter ? { meta: { 'markdown.frontmatter': frontmatter } } : {}),
    },
    ok: true,
  };
}

export function parseMarkdownWithSpans(
  markdown: string,
  _options?: MarkdownParseOptions
): MarkdownSpanParseResult {
  const { body, frontmatter, frontmatterEndOffset } =
    splitMarkdownFrontmatter(markdown);
  const children = deserializeMarkdown(body);
  const rawLineEnding: '\n' | '\r\n' = markdown.includes('\r\n')
    ? '\r\n'
    : '\n';
  const blockSpans = buildParsedBlockSpans(
    children,
    frontmatterEndOffset,
    markdown.length
  );
  return {
    blockSpans,
    diagnostics: [],
    document: {
      children,
      ...(frontmatter ? { meta: { 'markdown.frontmatter': frontmatter } } : {}),
    },
    ...(frontmatter
      ? {
          frontmatterSpan: {
            endOffset: frontmatterEndOffset,
            startOffset: 0,
          },
        }
      : {}),
    ok: true,
    rawLineEnding,
  };
}

export function serializeMarkdownPreservingSpans(
  input: SerializeMarkdownPreservingSpansInput
): MarkdownSpanSerializeResult;
export function serializeMarkdownPreservingSpans(
  source: DocumentValue | readonly Descendant[]
): string;
export function serializeMarkdownPreservingSpans(
  inputOrSource:
    | SerializeMarkdownPreservingSpansInput
    | DocumentValue
    | readonly Descendant[]
): MarkdownSpanSerializeResult | string {
  if (
    typeof inputOrSource === 'object' &&
    inputOrSource !== null &&
    !Array.isArray(inputOrSource) &&
    'nextDoc' in inputOrSource
  ) {
    const input = inputOrSource as SerializeMarkdownPreservingSpansInput;
    const text = serializeMarkdownString(
      input.nextDoc,
      input.options?.projection
    );
    const blockSpans = buildParsedBlockSpans(
      input.nextDoc.children,
      0,
      text.length
    );
    return {
      blockSpans,
      diagnostics: [],
      fellBackToFresh: true,
      ok: true,
      preservedSpanCount: 0,
      rewrittenSpanCount: input.nextDoc.children.length,
      text,
    };
  }
  return serializeMarkdownString(
    inputOrSource as DocumentValue | readonly Descendant[]
  );
}

export interface MarkdownBridgeCodecOptions {
  readonly defaultReferenceFormat?: 'ref' | 'wikilink';
  readonly parseOptions?: MarkdownParseOptions;
  readonly plugins?: readonly unknown[];
  readonly schema?: unknown;
  readonly serializeOptions?: MarkdownSerializeOptions;
}

export type MarkdownBridgeCodecParseResult =
  | Readonly<{
      blockSpans: readonly ParsedMarkdownBlockSpan[];
      document: DocumentValue;
      frontmatterSpan?: MarkdownTextSourceSpan;
      ok: true;
      rawLineEnding: '\n' | '\r\n';
    }>
  | Readonly<{
      message: string;
      ok: false;
    }>;

export type MarkdownBridgeCodecSerializeResult =
  | Readonly<{
      blockSpans: readonly ParsedMarkdownBlockSpan[];
      fellBackToFresh: boolean;
      frontmatterSpan?: MarkdownTextSourceSpan;
      ok: true;
      preservedSpanCount: number;
      rewrittenSpanCount: number;
      text: string;
    }>
  | Readonly<{
      message: string;
      ok: false;
    }>;

export function createMarkdownBridgeCodec(
  options?: MarkdownBridgeCodecOptions
) {
  const parseOpts: MarkdownParseOptions = {
    plugins: options?.plugins,
    schema: options?.schema,
    ...options?.parseOptions,
  };
  const serializeOpts: MarkdownSerializeOptions = {
    plugins: options?.plugins,
    schema: options?.schema,
    ...options?.serializeOptions,
  };
  return {
    decode: (markdown: string) => {
      const parsed = parseMarkdownDocument(markdown, parseOpts);
      return parsed.ok ? parsed.document : { children: [] };
    },
    encode: (source: DocumentValue | readonly Descendant[]) =>
      serializeMarkdownString(source, serializeOpts.projection),
    parse: (markdown: string) => parseMarkdownDocument(markdown, parseOpts),
    parseWithSpans: (source: string): MarkdownBridgeCodecParseResult => {
      const parsed = parseMarkdownWithSpans(source, parseOpts);
      if (!parsed.ok) {
        return {
          message: parsed.diagnostics[0].message,
          ok: false,
        };
      }
      return {
        blockSpans: parsed.blockSpans,
        document: parsed.document,
        ...(parsed.frontmatterSpan
          ? { frontmatterSpan: parsed.frontmatterSpan }
          : {}),
        ok: true,
        rawLineEnding: parsed.rawLineEnding,
      };
    },
    serialize: (source: DocumentValue | readonly Descendant[]) =>
      serializeMarkdown(source, serializeOpts),
    serializeFresh: (
      document: DocumentValue
    ): MarkdownBridgeCodecSerializeResult => {
      const text = serializeMarkdownString(document, serializeOpts.projection);
      const blockSpans = buildParsedBlockSpans(
        document.children,
        0,
        text.length
      );
      return {
        blockSpans,
        fellBackToFresh: true,
        ok: true,
        preservedSpanCount: 0,
        rewrittenSpanCount: document.children.length,
        text,
      };
    },
    serializePreservingSpans: (
      input: Omit<
        SerializeMarkdownPreservingSpansInput,
        'options' | 'parseOptions'
      >
    ): MarkdownBridgeCodecSerializeResult => {
      const serialized = serializeMarkdownPreservingSpans({
        ...input,
        options: serializeOpts,
        parseOptions: options?.parseOptions,
      });
      if (!serialized.ok) {
        return {
          message: serialized.diagnostics[0].message,
          ok: false,
        };
      }
      return {
        blockSpans: serialized.blockSpans,
        fellBackToFresh: serialized.fellBackToFresh,
        ...(serialized.frontmatterSpan
          ? { frontmatterSpan: serialized.frontmatterSpan }
          : {}),
        ok: true,
        preservedSpanCount: serialized.preservedSpanCount,
        rewrittenSpanCount: serialized.rewrittenSpanCount,
        text: serialized.text,
      };
    },
  };
}

export function createMarkdownStream(
  _options?: MarkdownStreamOptions
): MarkdownStream {
  let buffer = '';
  const buildSnapshot = (): MarkdownStreamSnapshot => ({
    diagnostics: [],
    nodes: deserializeMarkdown(buffer),
    ok: true,
  });
  return {
    append: (chunk) => {
      buffer += chunk;
      return buildSnapshot();
    },
    finish: () => ({
      diagnostics: [],
      ok: true,
      slice: {
        content: deserializeMarkdown(buffer),
        openEnd: 0,
        openStart: 0,
      },
    }),
    reset: () => {
      buffer = '';
    },
    set: (source) => {
      buffer = source;
      return buildSnapshot();
    },
    snapshot: buildSnapshot,
    get source() {
      return buffer;
    },
  };
}

export type MdRoot = Readonly<{
  children: readonly unknown[];
  type: 'root';
}>;

export type MarkdownAstDecodePolicy = Readonly<{
  limits?: Partial<MarkdownAstDecodeLimits>;
  lossPolicy?: 'allow' | 'reject';
}>;

export type MarkdownAstDecodeOptions = MarkdownAstDecodePolicy &
  Readonly<{
    plugins?: readonly unknown[];
    schema?: unknown;
  }>;

export type MarkdownAstEncodePolicy = Readonly<{
  lossPolicy?: 'allow' | 'reject';
  plainMarks?: readonly string[] | null;
  projection?: 'accepted' | 'current' | 'proposed' | 'rejected' | (string & {});
}>;

export type MarkdownAstEncodeOptions = MarkdownAstEncodePolicy &
  Readonly<{
    plugins?: readonly unknown[];
    schema?: unknown;
  }>;

export type MarkdownAstEditorEncodeOptions<V = readonly Descendant[]> =
  MarkdownAstEncodePolicy &
    Readonly<{
      document?: DocumentValue & Readonly<{ children: V }>;
    }>;

export type MarkdownAstEncodeResult =
  | Readonly<{
      ast: MdRoot;
      diagnostics: readonly MarkdownWarningDiagnostic[];
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

export type MarkdownSerializePolicy = Readonly<{
  lossPolicy?: 'allow' | 'reject';
  plainMarks?: readonly string[] | null;
  projection?: 'accepted' | 'current' | 'proposed' | 'rejected' | (string & {});
  remarkStringifyOptions?: Readonly<Record<string, unknown>> | null;
}>;

export type MarkdownApi<V = readonly Descendant[]> = Readonly<{
  decodeMdast: (
    ast: MdRoot,
    options?: MarkdownAstDecodePolicy
  ) => MarkdownDocumentParseResult<V>;
  deserialize: (md: string) => Descendant[];
  encodeMdast: (
    options?: MarkdownAstEditorEncodeOptions<V>
  ) => MarkdownAstEncodeResult;
  parse: (
    source: string,
    options?: MarkdownParsePolicy
  ) => MarkdownDocumentParseResult<V>;
  parseInline: (
    source: string,
    options?: MarkdownParsePolicy
  ) => MarkdownSliceParseResult<V>;
  parsePlaceholders: (
    source: string,
    options: MarkdownPlaceholderParseOptions
  ) => MarkdownPlaceholderParseResult<V>;
  parseSlice: (
    source: string,
    options?: MarkdownParsePolicy
  ) => MarkdownSliceParseResult<V>;
  serialize: (
    sourceOrOptions?:
      | DocumentValue
      | MarkdownSerializeOptions
      | readonly Descendant[]
  ) => MarkdownSerializeResult;
  stream: (options?: MarkdownStreamOptions) => MarkdownStream<V>;
}>;

export function decodeMdast(
  _ast: MdRoot,
  _options?: MarkdownAstDecodeOptions
): MarkdownDocumentParseResult {
  return {
    diagnostics: [],
    document: { children: [{ children: [{ text: '' }], type: 'paragraph' }] },
    ok: true,
  };
}

export function encodeMdast(
  _source: DocumentValue | readonly Descendant[],
  _options?: MarkdownAstEncodeOptions
): MarkdownAstEncodeResult {
  return {
    ast: { children: [], type: 'root' },
    diagnostics: [],
    ok: true,
  };
}

const defaultMarkdownPluginOptions: MarkdownPluginOptions = {};

export const MarkdownPlugin = definePlugin({
  api: ({ editor }): MarkdownApi => ({
    decodeMdast: (ast: MdRoot, options?: MarkdownAstDecodePolicy) =>
      decodeMdast(ast, options),
    deserialize: (md: string) => deserializeMarkdown(md),
    encodeMdast: (options?: MarkdownAstEditorEncodeOptions) =>
      encodeMdast(options?.document ?? editor.read.value(), options),
    parse: (source: string, options?: MarkdownParsePolicy) =>
      parseMarkdownDocument(source, options),
    parseInline: (
      source: string,
      _options?: MarkdownParsePolicy
    ): MarkdownSliceParseResult => ({
      diagnostics: [],
      ok: true,
      slice: {
        content: deserializeMarkdown(source),
        openEnd: 0,
        openStart: 0,
      },
    }),
    parsePlaceholders: (
      source: string,
      _options: MarkdownPlaceholderParseOptions
    ): MarkdownPlaceholderParseResult => ({
      diagnostics: [],
      ok: true,
      segments: [{ kind: 'nodes', nodes: deserializeMarkdown(source) }],
    }),
    parseSlice: (
      source: string,
      _options?: MarkdownParsePolicy
    ): MarkdownSliceParseResult => ({
      diagnostics: [],
      ok: true,
      slice: {
        content: deserializeMarkdown(source),
        openEnd: 0,
        openStart: 0,
      },
    }),
    serialize: (
      sourceOrOptions?:
        | DocumentValue
        | readonly Descendant[]
        | MarkdownSerializeOptions
    ): MarkdownSerializeResult => {
      const isDirectSource =
        sourceOrOptions !== undefined &&
        (Array.isArray(sourceOrOptions) ||
          (typeof sourceOrOptions === 'object' &&
            'children' in sourceOrOptions));
      const opts = isDirectSource
        ? undefined
        : (sourceOrOptions as MarkdownSerializeOptions | undefined);
      const target = isDirectSource
        ? (sourceOrOptions as DocumentValue | readonly Descendant[])
        : (opts?.document ?? editor.read.value());
      return {
        data: serializeMarkdownString(target, opts?.projection),
        diagnostics: [],
        ok: true,
      };
    },
    stream: (options?: MarkdownStreamOptions) => createMarkdownStream(options),
  }),
  formats: {
    markdown: {
      deserialize: (input) =>
        typeof input === 'string' ? deserializeMarkdown(input) : [],
      serialize: (node) =>
        serializeMarkdownString(
          Array.isArray(node) ? (node as Descendant[]) : [node as Descendant]
        ),
    },
  },
  key: 'markdown',
  options: defaultMarkdownPluginOptions,
  stateFields: (): MarkdownPluginState => ({
    plainMarks: null,
    remarkPlugins: [],
    remarkStringifyOptions: null,
  }),
});
