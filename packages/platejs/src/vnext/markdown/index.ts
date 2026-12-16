import { projectAuthoredDocument } from '../authored/projection';
import {
  decodeHtmlEntities,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type EditorDocumentRecords,
  type ElementNode,
  isElementNode,
  isTextNode,
  sameValue,
} from '../core';
import { decideInterchangeUrl, sanitizeInterchangeUrl } from '../interchange';

function sanitizeMarkdownImageUrl(raw: string): string | null {
  const decision = decideInterchangeUrl('image', raw);
  return decision.ok ? decision.url : null;
}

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
  const hasLineElements = nodes.some(
    (n) =>
      isElementNode(n) &&
      (n.type === 'code_line' ||
        n.type === 'code-line' ||
        n.type === 'p' ||
        n.type === 'paragraph')
  );
  if (hasLineElements) {
    const lines: string[] = [];
    for (const node of nodes) {
      if (isTextNode(node)) {
        lines.push(node.text);
      } else if (isElementNode(node)) {
        lines.push(extractRawCodeText(node.children));
      }
    }
    return lines.join('\n');
  }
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
            ? sanitizeMarkdownImageUrl(node.url)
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

function projectMarkdownSource(
  source: DocumentValue | readonly Descendant[],
  projection?: string
): DocumentValue | readonly Descendant[] {
  const normalized =
    projection === 'rejected'
      ? 'accepted'
      : projection === 'accepted' || projection === 'proposed'
        ? projection
        : null;
  if (!normalized) return source;
  const doc: DocumentValue = Array.isArray(source)
    ? { children: source }
    : (source as DocumentValue);
  return projectAuthoredDocument(doc, { projection: normalized }).document;
}

function frontmatterContainsClosingFence(fm: MarkdownFrontmatter): boolean {
  const fence = fm.format === 'toml' ? '+++' : '---';
  const lines = fm.value.replace(/\r\n?/g, '\n').split('\n');
  for (const line of lines) {
    if (line.replace(/[ \t]+$/, '') === fence) return true;
  }
  return false;
}

function serializeFrontmatterBlock(
  fm: MarkdownFrontmatter,
  eol = '\n'
): { readonly ok: true; readonly text: string } | { readonly ok: false } {
  if (frontmatterContainsClosingFence(fm)) {
    return { ok: false };
  }
  const fence = fm.format === 'toml' ? '+++' : '---';
  const value = fm.value.replace(/\r\n?/g, eol);
  const text =
    value.length === 0
      ? `${fence}${eol}${fence}${eol}`
      : `${fence}${eol}${value}${eol}${fence}${eol}`;
  return { ok: true, text };
}

function serializeTableMarkdown(table: ElementNode): string {
  const rows: ElementNode[] = [];
  for (const child of table.children) {
    if (!isElementNode(child)) continue;
    if (
      child.type === 'tr' ||
      child.type === 'tableRow' ||
      child.type === 'table-row'
    ) {
      rows.push(child);
    } else if (
      child.type === 'thead' ||
      child.type === 'tbody' ||
      child.type === 'tfoot'
    ) {
      for (const sub of child.children) {
        if (isElementNode(sub)) rows.push(sub);
      }
    }
  }
  if (rows.length === 0) return '';
  const rowCells = rows.map((row) =>
    row.children
      .filter(isElementNode)
      .map((cell) => serializeInline(cell.children).replaceAll('|', '\\|'))
  );
  const colCount = Math.max(1, ...rowCells.map((r) => r.length));
  const formatRow = (cells: readonly string[]) => {
    const padded = Array.from(
      { length: colCount },
      (_, idx) => cells[idx] ?? ''
    );
    return `| ${padded.join(' | ')} |`;
  };
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
  const lines = [formatRow(rowCells[0]), sep];
  for (let i = 1; i < rowCells.length; i += 1) {
    lines.push(formatRow(rowCells[i]));
  }
  return lines.join('\n');
}

function serializeSingleBlock(block: Descendant): string {
  if (isTextNode(block)) {
    return escapeMarkdownText(block.text);
  }
  const el = block;
  if (/^h[1-6]$/.test(el.type)) {
    const lvl = Number(el.type.slice(1));
    return `${'#'.repeat(lvl)} ${serializeInline(el.children)}`;
  }
  if (el.type === 'heading') {
    const rawLvl = Number(el.level);
    const lvl = Number.isFinite(rawLvl)
      ? Math.min(6, Math.max(1, Math.floor(rawLvl)))
      : 1;
    return `${'#'.repeat(lvl)} ${serializeInline(el.children)}`;
  }
  if (el.type === 'blockquote') {
    return `> ${serializeInline(el.children)}`;
  }
  if (el.type === 'code-block' || el.type === 'code_block') {
    const lang =
      typeof el.lang === 'string' ? sanitizeCodeFenceLang(el.lang) : '';
    const body = extractRawCodeText(el.children);
    const fence = computeSafeFence(body);
    return `${fence}${lang}\n${body}\n${fence}`;
  }
  if (el.type === 'hr') {
    return '---';
  }
  if (el.type === 'table') {
    return serializeTableMarkdown(el);
  }
  if (el.type === 'bulleted-list' || el.type === 'ul') {
    const listLines: string[] = [];
    for (const item of el.children) {
      if (isElementNode(item)) {
        const prefix =
          item.checked === true
            ? '- [x] '
            : item.checked === false
              ? '- [ ] '
              : '- ';
        listLines.push(`${prefix}${serializeInline(item.children)}`);
      }
    }
    return listLines.join('\n');
  }
  if (el.type === 'numbered-list' || el.type === 'ol') {
    const listLines: string[] = [];
    let idx = 1;
    for (const item of el.children) {
      if (isElementNode(item)) {
        listLines.push(`${idx}. ${serializeInline(item.children)}`);
        idx += 1;
      }
    }
    return listLines.join('\n');
  }
  return escapeLeadingParagraphSyntax(serializeInline(el.children));
}

function serializeMarkdownWithDiagnostics(
  source: DocumentValue | readonly Descendant[],
  options?: Pick<MarkdownSerializeOptions, 'lossPolicy' | 'projection'>
): MarkdownSerializeResult {
  const projected = projectMarkdownSource(source, options?.projection);
  const frontmatter = !Array.isArray(projected)
    ? getMarkdownFrontmatter(projected as DocumentValue)
    : undefined;
  const blocks = Array.isArray(projected)
    ? projected
    : (projected as DocumentValue).children;
  const sections: string[] = [];

  for (const block of blocks) {
    const serialized = serializeSingleBlock(block);
    if (
      serialized.length > 0 ||
      (isElementNode(block) &&
        block.type !== 'bulleted-list' &&
        block.type !== 'ul' &&
        block.type !== 'numbered-list' &&
        block.type !== 'ol' &&
        block.type !== 'table')
    ) {
      sections.push(serialized);
    }
  }

  const body = sections.join('\n\n');
  if (!frontmatter) {
    return { data: body, diagnostics: [], ok: true };
  }
  const fmRes = serializeFrontmatterBlock(frontmatter);
  if (!fmRes.ok) {
    const lossPolicy = options?.lossPolicy ?? 'allow';
    const message = `Frontmatter value contains a closing "${frontmatter.format === 'toml' ? '+++' : '---'}" delimiter line and cannot be safely serialized.`;
    if (lossPolicy === 'reject') {
      return {
        diagnostics: [
          {
            code: 'markdown-frontmatter-omitted',
            impact: 'lossy',
            message,
            reason: 'unreadable',
            severity: 'error',
          },
        ],
        ok: false,
      };
    }
    return {
      data: body,
      diagnostics: [
        {
          code: 'markdown-frontmatter-omitted',
          impact: 'lossy',
          message,
          reason: 'unreadable',
          severity: 'warning',
        },
      ],
      ok: true,
    };
  }
  return {
    data: body.length > 0 ? `${fmRes.text}\n${body}` : fmRes.text,
    diagnostics: [],
    ok: true,
  };
}

function serializeMarkdownString(
  source: DocumentValue | readonly Descendant[],
  projection?: string
): string {
  const res = serializeMarkdownWithDiagnostics(source, {
    lossPolicy: 'allow',
    projection,
  });
  return res.ok ? res.data : '';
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
  if (options !== undefined) {
    return serializeMarkdownWithDiagnostics(source, options);
  }
  return serializeMarkdownString(source);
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

const MAX_LINK_PAREN_DEPTH = 32;

/**
 * Parses a CommonMark link/image destination starting at `openParenIdx` (`(`),
 * supporting balanced parentheses, `<angle>` URLs, and optional titles.
 */
function parseLinkDestination(
  raw: string,
  openParenIdx: number,
  lastCloseParen: number,
  lastGt: number
): { readonly closeParen: number; readonly url: string } | null {
  if (openParenIdx >= lastCloseParen) return null;
  const n = raw.length;
  let i = openParenIdx + 1;
  while (i < n && (raw[i] === ' ' || raw[i] === '\t')) i += 1;
  if (i >= lastCloseParen) return null;

  let url = '';
  if (raw[i] === '<') {
    if (i >= lastGt) return null;
    i += 1;
    const start = i;
    while (i < n && raw[i] !== '>') {
      const ch = raw[i];
      if (ch === '<' || ch === '\n' || ch === '\r') return null;
      if (ch === '\\' && i + 1 < n) i += 2;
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
        if (parenDepth > MAX_LINK_PAREN_DEPTH) return null;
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
    if (parenDepth !== 0 || i > lastCloseParen) return null;
    url = unescapeMarkdownText(raw.slice(start, i));
  }

  while (i < n && (raw[i] === ' ' || raw[i] === '\t')) i += 1;
  // Optional quoted title ("..." or '...')
  if (i < n && (raw[i] === '"' || raw[i] === "'")) {
    const quote = raw[i];
    i += 1;
    while (i < lastCloseParen && raw[i] !== quote) {
      if (raw[i] === '\\' && i + 1 < lastCloseParen) i += 2;
      else i += 1;
    }
    if (i >= lastCloseParen || raw[i] !== quote) return null;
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
  const lastCloseParen = raw.lastIndexOf(')');
  const lastGt = raw.lastIndexOf('>');
  const linkDestCache = new Map<
    number,
    { readonly closeParen: number; readonly url: string } | null
  >();
  const getLinkDestination = (openParenIdx: number) => {
    if (openParenIdx >= lastCloseParen) return null;
    const cached = linkDestCache.get(openParenIdx);
    if (cached !== undefined) return cached;
    const parsed = parseLinkDestination(
      raw,
      openParenIdx,
      lastCloseParen,
      lastGt
    );
    linkDestCache.set(openParenIdx, parsed);
    return parsed;
  };
  let i = 0;
  let noMoreBoldItalic = false;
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
        const dest = getLinkDestination(closeBracket + 1);
        if (dest) {
          const alt = unescapeMarkdownText(raw.slice(i + 2, closeBracket));
          const safe = sanitizeMarkdownImageUrl(decodeHtmlEntities(dest.url));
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
        const dest = getLinkDestination(closeBracket + 1);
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

    if (
      ch === '*' &&
      raw[i + 1] === '*' &&
      raw[i + 2] === '*' &&
      !noMoreBoldItalic
    ) {
      const end = raw.indexOf('***', i + 3);
      if (end !== -1 && end > i + 3) {
        flush();
        out.push({
          bold: true,
          italic: true,
          text: unescapeMarkdownText(raw.slice(i + 3, end)),
        });
        i = end + 3;
        continue;
      }
      if (end === -1) noMoreBoldItalic = true;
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
  return parseBlocksWithExactSpans(markdown, 0).children;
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

function findNextLineBreak(
  text: string,
  from: number
): { readonly breakEnd: number; readonly lineEnd: number } | null {
  const n = text.length;
  for (let i = from; i < n; i += 1) {
    const ch = text[i];
    if (ch === '\n') return { breakEnd: i + 1, lineEnd: i };
    if (ch === '\r') {
      return {
        breakEnd: i + 1 < n && text[i + 1] === '\n' ? i + 2 : i + 1,
        lineEnd: i,
      };
    }
  }
  return null;
}

function splitMarkdownFrontmatter(markdown: string): {
  readonly body: string;
  readonly frontmatter: MarkdownFrontmatter | null;
  readonly frontmatterEndOffset: number;
} {
  const start = markdown.charCodeAt(0) === 0xfe_ff ? 1 : 0;
  const firstBreak = findNextLineBreak(markdown, start);
  if (!firstBreak) {
    return { body: markdown, frontmatter: null, frontmatterEndOffset: 0 };
  }
  const opener = markdown
    .slice(start, firstBreak.lineEnd)
    .replace(/[ \t]+$/, '');
  const format: 'toml' | 'yaml' | null =
    opener === '---' ? 'yaml' : opener === '+++' ? 'toml' : null;
  if (!format) {
    return { body: markdown, frontmatter: null, frontmatterEndOffset: 0 };
  }

  const contentStart = firstBreak.breakEnd;
  let pos = contentStart;
  let prevLineEnd = contentStart;
  const n = markdown.length;
  while (pos <= n) {
    const br = findNextLineBreak(markdown, pos);
    const lineEnd = br ? br.lineEnd : n;
    const line = markdown.slice(pos, lineEnd).replace(/[ \t]+$/, '');
    if (line === opener) {
      const valueEnd = pos === contentStart ? contentStart : prevLineEnd;
      const fmEnd = br ? br.breakEnd : n;
      const rawValue = markdown.slice(contentStart, valueEnd);
      const value = rawValue.includes('\r')
        ? rawValue.replace(/\r\n?/g, '\n')
        : rawValue;
      return {
        body: markdown.slice(fmEnd),
        frontmatter: {
          format,
          value,
        },
        frontmatterEndOffset: fmEnd,
      };
    }
    if (!br) break;
    prevLineEnd = br.lineEnd;
    pos = br.breakEnd;
  }
  return { body: markdown, frontmatter: null, frontmatterEndOffset: 0 };
}

function hashSpanText(value: string): string {
  let h1 = 0x81_1c_9d_c5;
  let h2 = 0x05_0c_5d_1f;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01_00_01_93) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x01_00_01_93) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

interface SourceLine {
  readonly end: number;
  readonly start: number;
  readonly text: string;
}

function splitSourceLines(markdown: string, fromOffset: number): SourceLine[] {
  const lines: SourceLine[] = [];
  const n = markdown.length;
  let pos = fromOffset;
  while (pos <= n) {
    const br = findNextLineBreak(markdown, pos);
    if (!br) {
      lines.push({ end: n, start: pos, text: markdown.slice(pos, n) });
      break;
    }
    lines.push({
      end: br.lineEnd,
      start: pos,
      text: markdown.slice(pos, br.lineEnd),
    });
    pos = br.breakEnd;
    if (pos === n) break;
  }
  return lines;
}

function isMarkdownTableSeparator(line: string): boolean {
  let trimmed = line.trim();
  if (trimmed.length === 0) return false;
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  if (trimmed.length === 0) return false;
  for (const rawCell of trimmed.split('|')) {
    const cell = rawCell.trim();
    let start = 0;
    let end = cell.length;
    if (start < end && cell[start] === ':') start += 1;
    if (end > start && cell[end - 1] === ':') end -= 1;
    if (end - start < 3) return false;
    for (let i = start; i < end; i += 1) {
      if (cell[i] !== '-') return false;
    }
  }
  return true;
}

function splitMarkdownTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  // Strip trailing pipe only when unescaped (preceded by even number of backslashes).
  if (trimmed.endsWith('|')) {
    let bs = 0;
    for (let k = trimmed.length - 2; k >= 0 && trimmed[k] === '\\'; k -= 1) {
      bs += 1;
    }
    if (bs % 2 === 0) {
      trimmed = trimmed.slice(0, -1);
    }
  }
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length) {
      cur += ch + trimmed[i + 1];
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function isClosingCodeFence(lineText: string, fenceLen: number): boolean {
  let i = 0;
  while (i < lineText.length && i < 3 && lineText[i] === ' ') i += 1;
  let ticks = 0;
  while (i < lineText.length && lineText[i] === '`') {
    ticks += 1;
    i += 1;
  }
  if (ticks < fenceLen) return false;
  while (i < lineText.length) {
    if (lineText[i] !== ' ' && lineText[i] !== '\t') return false;
    i += 1;
  }
  return true;
}

function parseBlocksWithExactSpans(
  markdown: string,
  bodyStartOffset: number
): {
  readonly blockSpans: readonly ParsedMarkdownBlockSpan[];
  readonly children: Descendant[];
} {
  const lines = splitSourceLines(markdown, bodyStartOffset);
  const children: Descendant[] = [];
  const spans: ParsedMarkdownBlockSpan[] = [];

  const pushBlock = (
    block: Descendant,
    startOffset: number,
    endOffset: number
  ) => {
    const blockIndex = children.length;
    const rawSlice = markdown.slice(startOffset, endOffset);
    const encoded = serializeSingleBlock(block);
    children.push(block);
    spans.push({
      blockIndex,
      encodedHash: hashSpanText(encoded),
      endOffset,
      fidelity: 'exact',
      groupEndOffset: endOffset,
      groupStartOffset: startOffset,
      rawHash: hashSpanText(rawSlice),
      startOffset,
    });
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.text.trim() === '') {
      i += 1;
      continue;
    }

    const fenceMatch = /^(`{3,})([^`]*)$/.exec(line.text);
    if (fenceMatch) {
      const startOffset = line.start;
      const fence = fenceMatch[1];
      const lang = sanitizeCodeFenceLang(fenceMatch[2].trim());
      const codeLines: string[] = [];
      i += 1;
      let endOffset = line.end;
      while (
        i < lines.length &&
        !isClosingCodeFence(lines[i].text, fence.length)
      ) {
        codeLines.push(lines[i].text);
        endOffset = lines[i].end;
        i += 1;
      }
      if (i < lines.length) {
        endOffset = lines[i].end;
        i += 1;
      }
      pushBlock(
        {
          children: [{ text: codeLines.join('\n') }],
          ...(lang ? { lang } : {}),
          type: 'code-block',
        },
        startOffset,
        endOffset
      );
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line.text);
    if (headingMatch) {
      pushBlock(
        {
          children: parseInlineMarkdown(headingMatch[2]),
          type: `h${headingMatch[1].length}`,
        },
        line.start,
        line.end
      );
      i += 1;
      continue;
    }

    if (/^---+$/.test(line.text.trim())) {
      pushBlock({ children: [{ text: '' }], type: 'hr' }, line.start, line.end);
      i += 1;
      continue;
    }

    if (line.text.startsWith('> ')) {
      pushBlock(
        {
          children: parseInlineMarkdown(line.text.slice(2)),
          type: 'blockquote',
        },
        line.start,
        line.end
      );
      i += 1;
      continue;
    }

    if (
      line.text.includes('|') &&
      i + 1 < lines.length &&
      isMarkdownTableSeparator(lines[i + 1].text)
    ) {
      const startOffset = line.start;
      const headerCells = splitMarkdownTableRow(line.text);
      const rows: ElementNode[] = [
        {
          children: headerCells.map((cell) => ({
            children: parseInlineMarkdown(cell),
            type: 'th',
          })),
          type: 'tr',
        },
      ];
      let endOffset = lines[i + 1].end;
      i += 2;
      while (
        i < lines.length &&
        lines[i].text.trim() !== '' &&
        lines[i].text.includes('|')
      ) {
        const bodyCells = splitMarkdownTableRow(lines[i].text);
        rows.push({
          children: bodyCells.map((cell) => ({
            children: parseInlineMarkdown(cell),
            type: 'td',
          })),
          type: 'tr',
        });
        endOffset = lines[i].end;
        i += 1;
      }
      pushBlock({ children: rows, type: 'table' }, startOffset, endOffset);
      continue;
    }

    if (/^[-*]\s+/.test(line.text)) {
      const startOffset = line.start;
      let endOffset = line.end;
      const items: ElementNode[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].text)) {
        const body = lines[i].text.replace(/^[-*]\s+/, '');
        const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(body);
        items.push({
          ...(taskMatch ? { checked: taskMatch[1].toLowerCase() === 'x' } : {}),
          children: parseInlineMarkdown(taskMatch ? taskMatch[2] : body),
          type: 'li',
        });
        endOffset = lines[i].end;
        i += 1;
      }
      pushBlock(
        { children: items, type: 'bulleted-list' },
        startOffset,
        endOffset
      );
      continue;
    }

    if (/^\d+\.\s+/.test(line.text)) {
      const startOffset = line.start;
      let endOffset = line.end;
      const items: ElementNode[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].text)) {
        items.push({
          children: parseInlineMarkdown(lines[i].text.replace(/^\d+\.\s+/, '')),
          type: 'li',
        });
        endOffset = lines[i].end;
        i += 1;
      }
      pushBlock(
        { children: items, type: 'numbered-list' },
        startOffset,
        endOffset
      );
      continue;
    }

    pushBlock(
      {
        children: parseInlineMarkdown(line.text),
        type: 'paragraph',
      },
      line.start,
      line.end
    );
    i += 1;
  }

  if (children.length === 0) {
    const emptyBlock: ElementNode = {
      children: [{ text: '' }],
      type: 'paragraph',
    };
    return {
      blockSpans: [
        {
          blockIndex: 0,
          encodedHash: hashSpanText(''),
          endOffset: markdown.length,
          fidelity: 'exact',
          groupEndOffset: markdown.length,
          groupStartOffset: bodyStartOffset,
          rawHash: hashSpanText(markdown.slice(bodyStartOffset)),
          startOffset: bodyStartOffset,
        },
      ],
      children: [emptyBlock],
    };
  }

  return { blockSpans: spans, children };
}

function normalizeBlockForSpanCompare(node: Descendant): unknown {
  if (isTextNode(node)) return node;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(node)) {
    if (key === 'id') continue;
    if (key === 'children') {
      out.children = node.children.map(normalizeBlockForSpanCompare);
    } else {
      out[key] = (node as Record<string, unknown>)[key];
    }
  }
  return out;
}

function blocksMatchForSpanReuse(a: Descendant, b: Descendant): boolean {
  return sameValue(
    normalizeBlockForSpanCompare(a),
    normalizeBlockForSpanCompare(b)
  );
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

const UTF8_ENCODER = new TextEncoder();

function markdownLimitError(
  limit: 'maxBytes' | 'maxCharacters' | 'maxDepth' | 'maxNodes',
  actual: number,
  maximum: number,
  message: string
): MarkdownErrorDiagnostic {
  return {
    actual,
    code: 'markdown-limit-exceeded',
    limit,
    maximum,
    message,
    severity: 'error',
  };
}

function checkByteCountLimit(
  candidateBytes: number,
  limits?: Partial<MarkdownParseLimits>,
  label = 'Markdown input size'
): MarkdownErrorDiagnostic | null {
  if (!limits || limits.maxBytes === undefined) return null;
  const { maxBytes } = limits;
  if (
    typeof maxBytes !== 'number' ||
    !Number.isFinite(maxBytes) ||
    maxBytes < 0
  ) {
    return markdownLimitError(
      'maxBytes',
      candidateBytes,
      0,
      `Invalid maxBytes limit (${String(maxBytes)}).`
    );
  }
  if (candidateBytes > maxBytes) {
    return markdownLimitError(
      'maxBytes',
      candidateBytes,
      maxBytes,
      `${label} (${candidateBytes} bytes) exceeds maxBytes (${maxBytes}).`
    );
  }
  return null;
}

function checkMarkdownSourceByteLimit(
  source: string,
  limits?: Partial<MarkdownParseLimits>
): MarkdownErrorDiagnostic | null {
  if (!limits || limits.maxBytes === undefined) return null;
  // UTF-8 byte length is always >= UTF-16 code unit length, so length > maxBytes fast-rejects without encoding.
  const fastErr = checkByteCountLimit(source.length, limits);
  if (fastErr) return fastErr;
  return checkByteCountLimit(UTF8_ENCODER.encode(source).byteLength, limits);
}

function checkParsedNodesLimits(
  nodes: readonly Descendant[],
  limits?: Partial<MarkdownParseLimits>,
  counter?: { count: number }
): MarkdownErrorDiagnostic | null {
  if (!limits) return null;
  const { maxDepth, maxNodes } = limits;
  if (
    maxNodes !== undefined &&
    (typeof maxNodes !== 'number' || !Number.isFinite(maxNodes) || maxNodes < 0)
  ) {
    return markdownLimitError(
      'maxNodes',
      0,
      0,
      `Invalid maxNodes limit (${String(maxNodes)}).`
    );
  }
  if (
    maxDepth !== undefined &&
    (typeof maxDepth !== 'number' || !Number.isFinite(maxDepth) || maxDepth < 0)
  ) {
    return markdownLimitError(
      'maxDepth',
      0,
      0,
      `Invalid maxDepth limit (${String(maxDepth)}).`
    );
  }
  if (maxNodes === undefined && maxDepth === undefined) return null;

  let count = counter?.count ?? 0;
  const stack: Array<{ readonly depth: number; readonly node: Descendant }> =
    [];
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    stack.push({ depth: 1, node: nodes[i] });
  }
  while (stack.length > 0) {
    const item = stack.pop();
    if (!item) break;
    count += 1;
    if (counter) counter.count = count;
    if (maxNodes !== undefined && count > maxNodes) {
      return markdownLimitError(
        'maxNodes',
        count,
        maxNodes,
        `Markdown node count (${count}) exceeds maxNodes (${maxNodes}).`
      );
    }
    if (maxDepth !== undefined && item.depth > maxDepth) {
      return markdownLimitError(
        'maxDepth',
        item.depth,
        maxDepth,
        `Markdown depth (${item.depth}) exceeds maxDepth (${maxDepth}).`
      );
    }
    if (isElementNode(item.node) && Array.isArray(item.node.children)) {
      for (let i = item.node.children.length - 1; i >= 0; i -= 1) {
        stack.push({ depth: item.depth + 1, node: item.node.children[i] });
      }
    }
  }
  return null;
}

function normalizeStandaloneCr(source: string): string {
  return source.includes('\r') ? source.replace(/\r(?!\n)/gu, '\n') : source;
}

function isAsciiPunctuation(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 0x21 && code <= 0x2f) ||
    (code >= 0x3a && code <= 0x40) ||
    (code >= 0x5b && code <= 0x60) ||
    (code >= 0x7b && code <= 0x7e)
  );
}

function isTagNameStart(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isTagNameChar(code: number): boolean {
  return (
    isTagNameStart(code) ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0x2d ||
    code === 0x5f
  );
}

function isAttrNameStart(code: number): boolean {
  return isTagNameStart(code) || code === 0x5f || code === 0x3a;
}

function isAttrNameChar(code: number): boolean {
  return isTagNameChar(code) || code === 0x3a || code === 0x2e;
}

function isInlineWs(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n';
}

function matchListMarkerAt(
  source: string,
  pos: number,
  lineEnd: number
): number {
  if (pos >= lineEnd) return -1;
  const c = source[pos];
  if (c === '-' || c === '*' || c === '+') {
    const next = pos + 1;
    if (next === lineEnd || source[next] === ' ' || source[next] === '\t') {
      return next;
    }
    return -1;
  }
  if (c >= '0' && c <= '9') {
    let i = pos;
    while (i < lineEnd && i - pos < 9 && source[i] >= '0' && source[i] <= '9') {
      i += 1;
    }
    if (i < lineEnd && (source[i] === '.' || source[i] === ')')) {
      const next = i + 1;
      if (next === lineEnd || source[next] === ' ' || source[next] === '\t') {
        return next;
      }
    }
  }
  return -1;
}

function matchFenceOpen(
  source: string,
  pos: number,
  lineEnd: number
): { readonly char: string; readonly len: number } | null {
  if (pos >= lineEnd) return null;
  const ch = source[pos];
  if (ch !== '`' && ch !== '~') return null;
  let end = pos;
  while (end < lineEnd && source[end] === ch) end += 1;
  const runLen = end - pos;
  if (runLen < 3) return null;
  if (ch === '`' && source.slice(end, lineEnd).includes('`')) return null;
  return { char: ch, len: runLen };
}

function isFenceClose(
  source: string,
  pos: number,
  lineEnd: number,
  fenceChar: string,
  fenceLen: number
): boolean {
  if (pos >= lineEnd || source[pos] !== fenceChar) return false;
  let end = pos;
  while (end < lineEnd && source[end] === fenceChar) end += 1;
  if (end - pos < fenceLen) return false;
  while (end < lineEnd) {
    if (source[end] !== ' ' && source[end] !== '\t') return false;
    end += 1;
  }
  return true;
}

function isAtxHeadingOrThematicBreak(
  source: string,
  pos: number,
  lineEnd: number
): boolean {
  if (pos >= lineEnd) return false;
  const ch = source[pos];
  if (ch === '#') {
    let end = pos;
    while (end < lineEnd && end - pos < 6 && source[end] === '#') end += 1;
    return end === lineEnd || source[end] === ' ' || source[end] === '\t';
  }
  if (ch === '-' || ch === '*' || ch === '_') {
    let count = 0;
    for (let i = pos; i < lineEnd; i += 1) {
      if (source[i] === ch) count += 1;
      else if (source[i] !== ' ' && source[i] !== '\t') return false;
    }
    return count >= 3;
  }
  return false;
}

function collectExcludedCodeBlockRanges(
  source: string,
  startOffset: number
): Array<{ readonly end: number; readonly start: number }> {
  const ranges: Array<{ readonly end: number; readonly start: number }> = [];
  const pushRange = (start: number, end: number) => {
    const last = ranges.at(-1);
    if (last && last.end === start) {
      ranges[ranges.length - 1] = { end, start: last.start };
    } else {
      ranges.push({ end, start });
    }
  };

  let fenceChar = '';
  let fenceLen = 0;
  let fenceBqDepth = 0;
  let prevLineWasBlankOrBreak = true;
  let inIndentedCode = false;
  let activeListIndent = 0;

  let lineStart = startOffset;
  const len = source.length;
  while (lineStart < len) {
    const nl = source.indexOf('\n', lineStart);
    const lineEnd = nl === -1 ? len : nl;
    const nextLineStart = nl === -1 ? len : nl + 1;

    // Strip blockquote prefixes (`> ` with up to 3 leading spaces each).
    let p = lineStart;
    let bqDepth = 0;
    while (p < lineEnd) {
      let sp = p;
      while (sp < lineEnd && sp - p < 3 && source[sp] === ' ') sp += 1;
      if (sp < lineEnd && source[sp] === '>') {
        bqDepth += 1;
        p = sp + 1;
        if (p < lineEnd && source[p] === ' ') p += 1;
      } else {
        break;
      }
    }

    // Measure leading indentation columns after blockquote prefix.
    let col = 0;
    let contentStart = p;
    while (contentStart < lineEnd) {
      const ch = source[contentStart];
      if (ch === ' ') {
        col += 1;
        contentStart += 1;
      } else if (ch === '\t') {
        col += 4 - (col % 4);
        contentStart += 1;
      } else {
        break;
      }
    }

    if (contentStart === lineEnd) {
      if (fenceChar !== '') {
        if (bqDepth < fenceBqDepth) {
          fenceChar = '';
          fenceLen = 0;
          fenceBqDepth = 0;
          prevLineWasBlankOrBreak = true;
        } else {
          pushRange(lineStart, nextLineStart);
        }
      } else {
        prevLineWasBlankOrBreak = true;
      }
      lineStart = nextLineStart;
      continue;
    }

    if (fenceChar !== '') {
      if (bqDepth < fenceBqDepth) {
        fenceChar = '';
        fenceLen = 0;
        fenceBqDepth = 0;
        prevLineWasBlankOrBreak = true;
        activeListIndent = 0;
      } else {
        pushRange(lineStart, nextLineStart);
        if (
          col <= activeListIndent + 3 &&
          isFenceClose(source, contentStart, lineEnd, fenceChar, fenceLen)
        ) {
          fenceChar = '';
          fenceLen = 0;
          fenceBqDepth = 0;
          prevLineWasBlankOrBreak = true;
        }
        lineStart = nextLineStart;
        continue;
      }
    }

    // Check list marker (may immediately precede a fence, e.g. `- ``` `).
    if (col <= 3 || (activeListIndent > 0 && col < activeListIndent + 4)) {
      const afterMarker = matchListMarkerAt(source, contentStart, lineEnd);
      if (afterMarker !== -1) {
        let mCol = col + (afterMarker - contentStart);
        let afterWs = afterMarker;
        if (afterWs < lineEnd && source[afterWs] === ' ') {
          mCol += 1;
          afterWs += 1;
        } else if (afterWs < lineEnd && source[afterWs] === '\t') {
          mCol += 4 - (mCol % 4);
          afterWs += 1;
        }
        activeListIndent = mCol;
        inIndentedCode = false;
        prevLineWasBlankOrBreak = true;

        let fPos = afterWs;
        while (fPos < lineEnd && fPos - afterWs < 3 && source[fPos] === ' ') {
          fPos += 1;
        }
        const inlineFence = matchFenceOpen(source, fPos, lineEnd);
        if (inlineFence) {
          fenceChar = inlineFence.char;
          fenceLen = inlineFence.len;
          fenceBqDepth = bqDepth;
          pushRange(lineStart, nextLineStart);
        }
        lineStart = nextLineStart;
        continue;
      }
    }

    // Check fenced code opener (top-level, blockquote, or indented inside active list item).
    if (col <= 3 || (activeListIndent > 0 && col <= activeListIndent + 3)) {
      const opened = matchFenceOpen(source, contentStart, lineEnd);
      if (opened) {
        fenceChar = opened.char;
        fenceLen = opened.len;
        fenceBqDepth = bqDepth;
        inIndentedCode = false;
        pushRange(lineStart, nextLineStart);
        lineStart = nextLineStart;
        continue;
      }
    }

    // Check 4-space / tab indented code block (outside list continuation indent).
    const codeIndentThreshold = activeListIndent > 0 ? activeListIndent + 4 : 4;
    if (
      col >= codeIndentThreshold &&
      (prevLineWasBlankOrBreak || inIndentedCode)
    ) {
      inIndentedCode = true;
      pushRange(lineStart, nextLineStart);
      lineStart = nextLineStart;
      continue;
    }

    if (col < activeListIndent) {
      activeListIndent = 0;
    }
    inIndentedCode = false;
    prevLineWasBlankOrBreak = isAtxHeadingOrThematicBreak(
      source,
      contentStart,
      lineEnd
    );
    lineStart = nextLineStart;
  }

  return ranges;
}

function computeParagraphBoundary(
  source: string,
  from: number,
  nextExcludedStart: number
): number {
  const limit = Math.min(source.length, nextExcludedStart);
  let pos = from;
  while (pos < limit) {
    const nl = source.indexOf('\n', pos);
    if (nl === -1 || nl >= limit) return limit;
    let p = nl + 1;
    while (p < limit && (source[p] === ' ' || source[p] === '\t')) p += 1;
    if (p < limit && source[p] === '\n') return nl;
    pos = nl + 1;
  }
  return limit;
}

function scanPlaceholderTags(
  source: string,
  tag: string
): Array<{
  readonly end: number;
  readonly ref: string;
  readonly start: number;
}> {
  const matches: Array<{
    readonly end: number;
    readonly ref: string;
    readonly start: number;
  }> = [];
  const len = source.length;
  const { frontmatterEndOffset } = splitMarkdownFrontmatter(source);
  const excludedRanges = collectExcludedCodeBlockRanges(
    source,
    frontmatterEndOffset
  );

  let exIdx = 0;
  let pos = frontmatterEndOffset;
  let paraEnd = -1;
  const failedTickLens = new Set<number>();
  let failedLinkEnd = -1;

  const ensureParaEnd = (at: number): number => {
    if (at >= paraEnd) {
      failedTickLens.clear();
      failedLinkEnd = -1;
      const nextExStart =
        exIdx < excludedRanges.length ? excludedRanges[exIdx].start : len;
      paraEnd = computeParagraphBoundary(source, at, nextExStart);
    }
    return paraEnd;
  };

  while (pos < len) {
    while (exIdx < excludedRanges.length && excludedRanges[exIdx].end <= pos) {
      exIdx += 1;
    }
    if (exIdx < excludedRanges.length && pos >= excludedRanges[exIdx].start) {
      pos = excludedRanges[exIdx].end;
      exIdx += 1;
      paraEnd = -1;
      failedTickLens.clear();
      failedLinkEnd = -1;
      continue;
    }

    const ch = source[pos];

    // 1. Backslash escape of ASCII punctuation (e.g. \`<Slot ref="a" />\`).
    if (ch === '\\' && pos + 1 < len && isAsciiPunctuation(source[pos + 1])) {
      pos += 2;
      continue;
    }

    // 2. Single- and multi-backtick inline code spans (CommonMark exact).
    if (ch === '`') {
      let tickEnd = pos;
      while (tickEnd < len && source[tickEnd] === '`') tickEnd += 1;
      const tickLen = tickEnd - pos;
      const limit = ensureParaEnd(pos);
      if (!failedTickLens.has(tickLen)) {
        let j = tickEnd;
        let matchedEnd = -1;
        while (j < limit) {
          const nextTick = source.indexOf('`', j);
          if (nextTick === -1 || nextTick >= limit) break;
          let runEnd = nextTick;
          while (runEnd < limit && source[runEnd] === '`') runEnd += 1;
          if (runEnd - nextTick === tickLen) {
            matchedEnd = runEnd;
            break;
          }
          j = runEnd;
        }
        if (matchedEnd !== -1) {
          pos = matchedEnd;
          continue;
        }
        failedTickLens.add(tickLen);
      }
      pos = tickEnd;
      continue;
    }

    // 3. Markdown link/image destination `](url "title")`.
    if (ch === ']' && pos + 1 < len && source[pos + 1] === '(') {
      const limit = ensureParaEnd(pos);
      if (pos >= failedLinkEnd) {
        let j = pos + 2;
        let depth = 1;
        let quote = '';
        let inAngle = false;
        let closedAt = -1;
        while (j < limit) {
          const c = source[j];
          if (c === '\\' && j + 1 < limit) {
            j += 2;
            continue;
          }
          if (quote) {
            if (c === quote) quote = '';
          } else if (inAngle) {
            if (c === '>') inAngle = false;
            else if (c === '\n') inAngle = false;
          } else if (c === '"' || c === "'") {
            quote = c;
          } else if (c === '<' && j === pos + 2) {
            inAngle = true;
          } else if (c === '(') {
            depth += 1;
          } else if (c === ')') {
            depth -= 1;
            if (depth === 0) {
              closedAt = j;
              break;
            }
          }
          j += 1;
        }
        if (closedAt !== -1) {
          pos = closedAt + 1;
          continue;
        }
        failedLinkEnd = limit;
      }
      pos += 1;
      continue;
    }

    // 4. HTML tags & self-closing placeholder tags (supports multi-line attributes).
    if (
      ch === '<' &&
      pos + 1 < len &&
      isTagNameStart(source.charCodeAt(pos + 1))
    ) {
      let nameEnd = pos + 2;
      while (nameEnd < len && isTagNameChar(source.charCodeAt(nameEnd))) {
        nameEnd += 1;
      }
      const afterNameChar = nameEnd < len ? source[nameEnd] : '';
      if (
        afterNameChar === ' ' ||
        afterNameChar === '\t' ||
        afterNameChar === '\n' ||
        afterNameChar === '/' ||
        afterNameChar === '>'
      ) {
        const tagName = source.slice(pos + 1, nameEnd);
        const limit = ensureParaEnd(pos);
        let j = nameEnd;
        let valid = false;
        let selfClosing = false;
        let closedAt = -1;
        let foundRef: string | null = null;
        let firstNestedLt = -1;

        while (j < limit) {
          while (j < limit && isInlineWs(source[j])) j += 1;
          if (j >= limit) break;
          const c = source[j];
          if (c === '>') {
            valid = true;
            selfClosing = false;
            closedAt = j;
            break;
          }
          if (c === '/' && j + 1 < limit && source[j + 1] === '>') {
            valid = true;
            selfClosing = true;
            closedAt = j + 1;
            break;
          }
          if (!isAttrNameStart(source.charCodeAt(j))) {
            break;
          }
          const attrStart = j;
          j += 1;
          while (j < limit && isAttrNameChar(source.charCodeAt(j))) j += 1;
          const attrName = source.slice(attrStart, j);

          while (j < limit && isInlineWs(source[j])) j += 1;
          if (j < limit && source[j] === '=') {
            j += 1;
            while (j < limit && isInlineWs(source[j])) j += 1;
            if (j >= limit) break;
            const valStartChar = source[j];
            if (valStartChar === '"' || valStartChar === "'") {
              const q = valStartChar;
              j += 1;
              const valStart = j;
              while (j < limit && source[j] !== q) {
                if (firstNestedLt === -1 && source[j] === '<') {
                  firstNestedLt = j;
                }
                j += 1;
              }
              if (j >= limit) break;
              const val = source.slice(valStart, j);
              j += 1;
              // Closing quote must be followed by whitespace, '/', or '>' in a well-formed tag.
              if (
                j < limit &&
                !isInlineWs(source[j]) &&
                source[j] !== '/' &&
                source[j] !== '>'
              ) {
                break;
              }
              if (attrName === 'ref' && val.length > 0 && foundRef === null) {
                foundRef = val;
              }
            } else {
              const valStart = j;
              while (
                j < limit &&
                !isInlineWs(source[j]) &&
                source[j] !== '>' &&
                source[j] !== '/' &&
                source[j] !== '<' &&
                source[j] !== '"' &&
                source[j] !== "'" &&
                source[j] !== '=' &&
                source[j] !== '`'
              ) {
                j += 1;
              }
              if (j === valStart) break;
            }
          }
        }

        if (valid && closedAt !== -1) {
          if (tagName === tag && selfClosing && foundRef !== null) {
            matches.push({ end: closedAt + 1, ref: foundRef, start: pos });
          }
          pos = closedAt + 1;
          continue;
        }
        pos = firstNestedLt !== -1 ? firstNestedLt : pos + 1;
        continue;
      }
    }

    pos += 1;
  }

  return matches;
}

export function parseMarkdownDocument(
  markdown: string,
  options?: MarkdownParseOptions
): MarkdownDocumentParseResult {
  const byteErr = checkMarkdownSourceByteLimit(markdown, options?.limits);
  if (byteErr) {
    return { diagnostics: [byteErr], ok: false };
  }
  const normalized = normalizeStandaloneCr(markdown);
  const { frontmatter, frontmatterEndOffset } =
    splitMarkdownFrontmatter(normalized);
  const { children } = parseBlocksWithExactSpans(
    normalized,
    frontmatterEndOffset
  );
  const treeErr = checkParsedNodesLimits(children, options?.limits);
  if (treeErr) {
    return { diagnostics: [treeErr], ok: false };
  }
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
  options?: MarkdownParseOptions
): MarkdownSpanParseResult {
  const byteErr = checkMarkdownSourceByteLimit(markdown, options?.limits);
  if (byteErr) {
    return { diagnostics: [byteErr], ok: false };
  }
  const normalized = normalizeStandaloneCr(markdown);
  const { frontmatter, frontmatterEndOffset } =
    splitMarkdownFrontmatter(normalized);
  const { blockSpans, children } = parseBlocksWithExactSpans(
    normalized,
    frontmatterEndOffset
  );
  const treeErr = checkParsedNodesLimits(children, options?.limits);
  if (treeErr) {
    return { diagnostics: [treeErr], ok: false };
  }
  const rawLineEnding: '\n' | '\r\n' = markdown.includes('\r\n')
    ? '\r\n'
    : '\n';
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
    const { baseDoc, baseSpans, baseText, options } = input;
    const projectedNext = projectMarkdownSource(
      input.nextDoc,
      options?.projection
    ) as DocumentValue;
    const eol = baseText.includes('\r\n') ? '\r\n' : '\n';

    const baseFmInfo = splitMarkdownFrontmatter(baseText);
    const nextFm = getMarkdownFrontmatter(projectedNext);
    const diagnostics: MarkdownWarningDiagnostic[] = [];
    let prefix = '';
    let frontmatterSpan: MarkdownTextSourceSpan | undefined;
    let hasEmittedFrontmatter = false;
    if (nextFm) {
      if (frontmatterContainsClosingFence(nextFm)) {
        const message = `Frontmatter value contains a closing "${nextFm.format === 'toml' ? '+++' : '---'}" delimiter line and cannot be safely serialized.`;
        if (options?.lossPolicy === 'reject') {
          return {
            diagnostics: [
              {
                code: 'markdown-frontmatter-omitted',
                impact: 'lossy',
                message,
                reason: 'unreadable',
                severity: 'error',
              },
            ],
            ok: false,
          };
        }
        diagnostics.push({
          code: 'markdown-frontmatter-omitted',
          impact: 'lossy',
          message,
          reason: 'unreadable',
          severity: 'warning',
        });
      } else if (
        baseFmInfo.frontmatter &&
        baseFmInfo.frontmatter.format === nextFm.format &&
        baseFmInfo.frontmatter.value === nextFm.value.replace(/\r\n?/g, '\n')
      ) {
        prefix = baseText.slice(0, baseFmInfo.frontmatterEndOffset);
        frontmatterSpan = { endOffset: prefix.length, startOffset: 0 };
        hasEmittedFrontmatter = true;
      } else {
        const fmRes = serializeFrontmatterBlock(nextFm, eol);
        if (fmRes.ok) {
          prefix = fmRes.text;
          frontmatterSpan = { endOffset: prefix.length, startOffset: 0 };
          hasEmittedFrontmatter = true;
        }
      }
    }

    type BaseEntry = {
      readonly block: Descendant;
      readonly id: string | null;
      readonly index: number;
      readonly span: MarkdownTextSourceSpan;
    };
    const baseById = new Map<string, BaseEntry>();
    const baseByIndex = new Map<number, BaseEntry>();
    const validBaseSpans: MarkdownTextSourceSpan[] = [];

    for (let i = 0; i < baseDoc.children.length; i += 1) {
      const b = baseDoc.children[i];
      const id =
        isElementNode(b) && typeof b.id === 'string' && b.id.length > 0
          ? b.id
          : null;
      const spanById =
        id && Object.hasOwn(baseSpans, id) ? baseSpans[id] : undefined;
      const spanByIdx = Object.hasOwn(baseSpans, String(i))
        ? baseSpans[String(i)]
        : undefined;
      const span = spanById ?? spanByIdx;
      if (
        span &&
        span.startOffset >= 0 &&
        span.endOffset >= span.startOffset &&
        span.endOffset <= baseText.length
      ) {
        const entry: BaseEntry = { block: b, id, index: i, span };
        if (id) baseById.set(id, entry);
        baseByIndex.set(i, entry);
        validBaseSpans.push(span);
      }
    }

    let leadingGap = '';
    if (hasEmittedFrontmatter && projectedNext.children.length > 0) {
      if (
        baseFmInfo.frontmatter &&
        validBaseSpans.length > 0 &&
        validBaseSpans[0].startOffset >= baseFmInfo.frontmatterEndOffset
      ) {
        leadingGap = baseText.slice(
          baseFmInfo.frontmatterEndOffset,
          validBaseSpans[0].startOffset
        );
      } else {
        leadingGap = eol;
      }
    } else if (
      !hasEmittedFrontmatter &&
      !baseFmInfo.frontmatter &&
      validBaseSpans.length > 0 &&
      validBaseSpans[0].startOffset > 0
    ) {
      const gap = baseText.slice(0, validBaseSpans[0].startOffset);
      if (/^[\r\n \t]*$/.test(gap)) {
        leadingGap = gap;
      }
    }

    const hasNonEmptyBody =
      projectedNext.children.length > 1 ||
      (projectedNext.children.length === 1 &&
        serializeSingleBlock(projectedNext.children[0]).length > 0);
    if (
      hasEmittedFrontmatter &&
      hasNonEmptyBody &&
      !prefix.endsWith('\n') &&
      !leadingGap.startsWith('\n') &&
      !leadingGap.startsWith('\r\n')
    ) {
      prefix = prefix.endsWith('\r')
        ? `${prefix.slice(0, -1)}${eol}`
        : `${prefix}${eol}`;
      frontmatterSpan = { endOffset: prefix.length, startOffset: 0 };
      if (leadingGap.length === 0) {
        leadingGap = eol;
      }
    }

    let out = prefix + leadingGap;
    let preservedSpanCount = 0;
    let rewrittenSpanCount = 0;
    const outSpans: ParsedMarkdownBlockSpan[] = [];
    let prevPreservedEntry: BaseEntry | null = null;

    for (let j = 0; j < projectedNext.children.length; j += 1) {
      const nextBlock = projectedNext.children[j];
      const nextId =
        isElementNode(nextBlock) &&
        typeof nextBlock.id === 'string' &&
        nextBlock.id.length > 0
          ? nextBlock.id
          : null;
      let matched: BaseEntry | undefined;
      if (nextId) {
        matched = baseById.get(nextId);
        if (!matched) {
          const byIdx = baseByIndex.get(j);
          if (byIdx && byIdx.id === null) {
            matched = byIdx;
          }
        }
      } else {
        matched = baseByIndex.get(j);
      }

      const canPreserve = Boolean(
        matched && blocksMatchForSpanReuse(matched.block, nextBlock)
      );

      if (j > 0) {
        let sep = `${eol}${eol}`;
        if (
          prevPreservedEntry &&
          canPreserve &&
          matched &&
          matched.index === prevPreservedEntry.index + 1 &&
          matched.span.startOffset >= prevPreservedEntry.span.endOffset
        ) {
          sep = baseText.slice(
            prevPreservedEntry.span.endOffset,
            matched.span.startOffset
          );
        }
        out += sep;
      }

      const startOffset = out.length;
      const encodedText = serializeSingleBlock(nextBlock).replaceAll('\n', eol);
      let blockText: string;
      if (canPreserve && matched) {
        blockText = baseText.slice(
          matched.span.startOffset,
          matched.span.endOffset
        );
        preservedSpanCount += 1;
        prevPreservedEntry = matched;
      } else {
        blockText = encodedText;
        rewrittenSpanCount += 1;
        prevPreservedEntry = null;
      }
      out += blockText;
      const endOffset = out.length;
      outSpans.push({
        blockIndex: j,
        encodedHash: hashSpanText(encodedText),
        endOffset,
        fidelity: 'exact',
        groupEndOffset: endOffset,
        groupStartOffset: startOffset,
        rawHash: hashSpanText(blockText),
        startOffset,
      });
    }

    const lastBaseSpan = validBaseSpans.at(-1);
    if (
      lastBaseSpan &&
      prevPreservedEntry &&
      prevPreservedEntry.index === baseDoc.children.length - 1 &&
      lastBaseSpan.endOffset < baseText.length
    ) {
      const trailing = baseText.slice(lastBaseSpan.endOffset);
      if (/^[\r\n \t]*$/.test(trailing)) {
        out += trailing;
      }
    }

    return {
      blockSpans: outSpans,
      diagnostics,
      fellBackToFresh:
        preservedSpanCount === 0 && Object.keys(baseSpans).length === 0,
      ...(frontmatterSpan ? { frontmatterSpan } : {}),
      ok: true,
      preservedSpanCount,
      rewrittenSpanCount,
      text: out,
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
      const serialized = serializeMarkdownWithDiagnostics(
        document,
        serializeOpts
      );
      if (!serialized.ok) {
        return {
          message: serialized.diagnostics[0].message,
          ok: false,
        };
      }
      const text = serialized.data;
      const parsed = parseMarkdownWithSpans(text, parseOpts);
      return {
        blockSpans: parsed.ok ? parsed.blockSpans : [],
        fellBackToFresh: true,
        ...(parsed.ok && parsed.frontmatterSpan
          ? { frontmatterSpan: parsed.frontmatterSpan }
          : {}),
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
  options?: MarkdownStreamOptions
): MarkdownStream {
  let buffer = '';
  let bufferBytes = 0;
  const limits = options?.limits;

  const parseSource = (src: string): Descendant[] => {
    if (options?.mode === 'inline') {
      return parseInlineMarkdown(src);
    }
    const { frontmatterEndOffset } = splitMarkdownFrontmatter(src);
    return parseBlocksWithExactSpans(src, frontmatterEndOffset).children;
  };

  const evaluateCandidate = (
    candidateSource: string,
    candidateBytes: number
  ): MarkdownStreamSnapshot => {
    const err = checkByteCountLimit(
      candidateBytes,
      limits,
      'Markdown stream size'
    );
    if (err) return { diagnostics: [err], ok: false };
    const nodes = parseSource(candidateSource);
    const treeErr = checkParsedNodesLimits(nodes, limits);
    if (treeErr) return { diagnostics: [treeErr], ok: false };
    return {
      diagnostics: [],
      nodes,
      ok: true,
    };
  };

  return {
    append: (chunk) => {
      const joinsSurrogatePair =
        buffer.length > 0 &&
        chunk.length > 0 &&
        buffer.charCodeAt(buffer.length - 1) >= 0xd8_00 &&
        buffer.charCodeAt(buffer.length - 1) <= 0xdb_ff &&
        chunk.charCodeAt(0) >= 0xdc_00 &&
        chunk.charCodeAt(0) <= 0xdf_ff;
      if (limits?.maxBytes !== undefined) {
        const fastErr = checkByteCountLimit(
          bufferBytes + chunk.length,
          limits,
          'Markdown stream size'
        );
        if (fastErr) return { diagnostics: [fastErr], ok: false };
      }
      const nextBytes =
        bufferBytes +
        UTF8_ENCODER.encode(chunk).byteLength -
        (joinsSurrogatePair ? 2 : 0);
      const snap = evaluateCandidate(buffer + chunk, nextBytes);
      if (!snap.ok) return snap;
      buffer += chunk;
      bufferBytes = nextBytes;
      return snap;
    },
    finish: () => {
      const snap = evaluateCandidate(buffer, bufferBytes);
      if (!snap.ok) return snap;
      return {
        diagnostics: [],
        ok: true,
        slice: {
          content: snap.nodes,
          openEnd: 0,
          openStart: 0,
        },
      };
    },
    reset: () => {
      buffer = '';
      bufferBytes = 0;
    },
    set: (source) => {
      const byteErr = checkMarkdownSourceByteLimit(source, limits);
      if (byteErr) return { diagnostics: [byteErr], ok: false };
      const nextBytes = UTF8_ENCODER.encode(source).byteLength;
      const snap = evaluateCandidate(source, nextBytes);
      if (!snap.ok) return snap;
      buffer = source;
      bufferBytes = nextBytes;
      return snap;
    },
    snapshot: () => evaluateCandidate(buffer, bufferBytes),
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
      children: readonly unknown[];
      diagnostics: readonly MarkdownWarningDiagnostic[];
      ok: true;
      type: 'root';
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

interface MdNode {
  readonly alt?: string | null;
  readonly checked?: boolean | null;
  readonly children?: readonly MdNode[];
  readonly depth?: number;
  readonly lang?: string | null;
  readonly ordered?: boolean | null;
  readonly start?: number | null;
  readonly title?: string | null;
  readonly type: string;
  readonly url?: string;
  readonly value?: string;
}

function encodeInlineToMdast(nodes: readonly Descendant[]): MdNode[] {
  const out: MdNode[] = [];
  for (const node of nodes) {
    if (isTextNode(node)) {
      if (node.text.length === 0) continue;
      let cur: MdNode = node.code
        ? { type: 'inlineCode', value: node.text }
        : { type: 'text', value: node.text };
      if (node.strikethrough) cur = { children: [cur], type: 'delete' };
      if (node.italic) cur = { children: [cur], type: 'emphasis' };
      if (node.bold) cur = { children: [cur], type: 'strong' };
      out.push(cur);
    } else if (isElementNode(node)) {
      if (node.type === 'link' || node.type === 'a') {
        const href =
          typeof node.url === 'string'
            ? sanitizeInterchangeUrl(node.url)
            : null;
        const inner = encodeInlineToMdast(node.children);
        if (href) {
          out.push({ children: inner, type: 'link', url: href });
        } else {
          out.push(...inner);
        }
      } else if (node.type === 'img' || node.type === 'image') {
        const src =
          typeof node.url === 'string'
            ? sanitizeMarkdownImageUrl(node.url)
            : null;
        if (src) {
          out.push({
            ...(typeof node.alt === 'string' ? { alt: node.alt } : {}),
            type: 'image',
            url: src,
          });
        }
      } else {
        out.push(...encodeInlineToMdast(node.children));
      }
    }
  }
  return out;
}

function encodeBlockToMdast(node: Descendant): MdNode {
  if (isTextNode(node)) {
    return {
      children: node.text.length > 0 ? encodeInlineToMdast([node]) : [],
      type: 'paragraph',
    };
  }
  const el = node;
  if (/^h[1-6]$/.test(el.type)) {
    return {
      children: encodeInlineToMdast(el.children),
      depth: Number(el.type.slice(1)),
      type: 'heading',
    };
  }
  if (el.type === 'heading') {
    const rawLvl = Number(el.level);
    const depth = Number.isFinite(rawLvl)
      ? Math.min(6, Math.max(1, Math.floor(rawLvl)))
      : 1;
    return {
      children: encodeInlineToMdast(el.children),
      depth,
      type: 'heading',
    };
  }
  if (el.type === 'blockquote') {
    const hasBlockKids = el.children.some(
      (c) =>
        isElementNode(c) &&
        c.type !== 'link' &&
        c.type !== 'a' &&
        c.type !== 'img'
    );
    return {
      children: hasBlockKids
        ? el.children.map(encodeBlockToMdast)
        : [{ children: encodeInlineToMdast(el.children), type: 'paragraph' }],
      type: 'blockquote',
    };
  }
  if (el.type === 'code-block' || el.type === 'code_block') {
    const lang =
      typeof el.lang === 'string' ? sanitizeCodeFenceLang(el.lang) : null;
    return {
      ...(lang ? { lang } : { lang: null }),
      type: 'code',
      value: extractRawCodeText(el.children),
    };
  }
  if (el.type === 'hr') {
    return { type: 'thematicBreak' };
  }
  if (
    el.type === 'bulleted-list' ||
    el.type === 'ul' ||
    el.type === 'numbered-list' ||
    el.type === 'ol'
  ) {
    const ordered = el.type === 'numbered-list' || el.type === 'ol';
    const items: MdNode[] = [];
    for (const child of el.children) {
      if (!isElementNode(child)) continue;
      const hasBlockKids = child.children.some(
        (c) =>
          isElementNode(c) &&
          c.type !== 'link' &&
          c.type !== 'a' &&
          c.type !== 'img'
      );
      items.push({
        ...(typeof child.checked === 'boolean'
          ? { checked: child.checked }
          : {}),
        children: hasBlockKids
          ? child.children.map(encodeBlockToMdast)
          : [
              {
                children: encodeInlineToMdast(child.children),
                type: 'paragraph',
              },
            ],
        type: 'listItem',
      });
    }
    return {
      children: items,
      ordered,
      ...(ordered ? { start: 1 } : {}),
      type: 'list',
    };
  }
  if (el.type === 'table') {
    const rows: MdNode[] = [];
    const pushRow = (row: ElementNode) => {
      const cells: MdNode[] = [];
      for (const cell of row.children) {
        if (!isElementNode(cell)) continue;
        cells.push({
          children: encodeInlineToMdast(cell.children),
          type: 'tableCell',
        });
      }
      rows.push({ children: cells, type: 'tableRow' });
    };
    for (const child of el.children) {
      if (!isElementNode(child)) continue;
      if (
        child.type === 'tr' ||
        child.type === 'tableRow' ||
        child.type === 'table-row'
      ) {
        pushRow(child);
      } else if (
        child.type === 'thead' ||
        child.type === 'tbody' ||
        child.type === 'tfoot'
      ) {
        for (const sub of child.children) {
          if (isElementNode(sub)) pushRow(sub);
        }
      }
    }
    return { children: rows, type: 'table' };
  }
  if (el.type === 'img' || el.type === 'image') {
    const src =
      typeof el.url === 'string' ? sanitizeMarkdownImageUrl(el.url) : null;
    if (src) {
      return {
        children: [
          {
            ...(typeof el.alt === 'string' ? { alt: el.alt } : {}),
            type: 'image',
            url: src,
          },
        ],
        type: 'paragraph',
      };
    }
  }
  return {
    children: encodeInlineToMdast(el.children),
    type: 'paragraph',
  };
}

interface InlineMarks {
  readonly bold?: true;
  readonly italic?: true;
  readonly strikethrough?: true;
}

interface MdastDecodeState {
  readonly lossPolicy: 'allow' | 'reject';
  readonly unsafeErrors: MarkdownErrorDiagnostic[];
  readonly warnings: MarkdownWarningDiagnostic[];
}

function recordUnsafeMdastHtml(state: MdastDecodeState): void {
  const message = 'Raw HTML node in mdast was omitted for safety.';
  if (state.lossPolicy === 'reject') {
    state.unsafeErrors.push({
      code: 'markdown-unsafe-content',
      impact: 'lossy',
      message,
      nodeType: 'html',
      phase: 'parse',
      severity: 'error',
    });
  } else {
    state.warnings.push({
      code: 'markdown-unsafe-content',
      impact: 'lossy',
      message,
      nodeType: 'html',
      phase: 'parse',
      severity: 'warning',
    });
  }
}

function decodeMdastPhrasing(
  nodes: readonly MdNode[] | undefined,
  marks: InlineMarks = {},
  state?: MdastDecodeState
): Descendant[] {
  if (!Array.isArray(nodes) || nodes.length === 0) return [{ text: '' }];
  const out: Descendant[] = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'html') {
      if (state) recordUnsafeMdastHtml(state);
      continue;
    }
    if (node.type === 'text') {
      const text = typeof node.value === 'string' ? node.value : '';
      out.push({ ...marks, text });
    } else if (node.type === 'inlineCode') {
      const text = typeof node.value === 'string' ? node.value : '';
      out.push({ ...marks, code: true, text });
    } else if (node.type === 'strong') {
      out.push(
        ...decodeMdastPhrasing(node.children, { ...marks, bold: true }, state)
      );
    } else if (node.type === 'emphasis') {
      out.push(
        ...decodeMdastPhrasing(node.children, { ...marks, italic: true }, state)
      );
    } else if (node.type === 'delete') {
      out.push(
        ...decodeMdastPhrasing(
          node.children,
          { ...marks, strikethrough: true },
          state
        )
      );
    } else if (node.type === 'break') {
      out.push({ ...marks, text: '\n' });
    } else if (node.type === 'link') {
      const safe =
        typeof node.url === 'string' ? sanitizeInterchangeUrl(node.url) : null;
      const children = decodeMdastPhrasing(node.children, marks, state);
      if (safe) {
        out.push({ children, type: 'link', url: safe });
      } else {
        out.push(...children);
      }
    } else if (node.type === 'image') {
      const safe =
        typeof node.url === 'string'
          ? sanitizeMarkdownImageUrl(node.url)
          : null;
      if (safe) {
        out.push({
          ...(typeof node.alt === 'string' ? { alt: node.alt } : {}),
          children: [{ text: '' }],
          type: 'img',
          url: safe,
        });
      } else if (typeof node.alt === 'string' && node.alt.length > 0) {
        out.push({ ...marks, text: node.alt });
      }
    } else if (Array.isArray(node.children)) {
      out.push(...decodeMdastPhrasing(node.children, marks, state));
    } else if (typeof node.value === 'string') {
      out.push({ ...marks, text: node.value });
    }
  }
  return out.length > 0 ? out : [{ text: '' }];
}

function decodeMdastBlock(
  node: MdNode,
  state?: MdastDecodeState
): ElementNode | null {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'html') {
    if (state) recordUnsafeMdastHtml(state);
    return null;
  }
  if (node.type === 'heading') {
    const rawDepth =
      typeof node.depth === 'number' && Number.isFinite(node.depth)
        ? node.depth
        : 1;
    const depth = Math.min(6, Math.max(1, Math.floor(rawDepth)));
    return {
      children: decodeMdastPhrasing(node.children, {}, state),
      type: `h${depth}`,
    };
  }
  if (node.type === 'paragraph') {
    return {
      children: decodeMdastPhrasing(node.children, {}, state),
      type: 'paragraph',
    };
  }
  if (node.type === 'blockquote') {
    const kids = Array.isArray(node.children) ? node.children : [];
    const validKids = kids.filter(
      (c): c is MdNode => Boolean(c) && typeof c === 'object'
    );
    if (validKids.length === 1 && validKids[0].type === 'paragraph') {
      return {
        children: decodeMdastPhrasing(validKids[0].children, {}, state),
        type: 'blockquote',
      };
    }
    const decoded: Descendant[] = [];
    for (const child of validKids) {
      const blk = decodeMdastBlock(child, state);
      if (blk) decoded.push(blk);
    }
    return {
      children: decoded.length > 0 ? decoded : [{ text: '' }],
      type: 'blockquote',
    };
  }
  if (node.type === 'code') {
    const lang =
      typeof node.lang === 'string' ? sanitizeCodeFenceLang(node.lang) : '';
    return {
      children: [{ text: typeof node.value === 'string' ? node.value : '' }],
      ...(lang ? { lang } : {}),
      type: 'code-block',
    };
  }
  if (node.type === 'thematicBreak') {
    return { children: [{ text: '' }], type: 'hr' };
  }
  if (node.type === 'list') {
    const items: ElementNode[] = [];
    const rawItems = Array.isArray(node.children) ? node.children : [];
    for (const child of rawItems) {
      if (!child || typeof child !== 'object' || child.type !== 'listItem') {
        continue;
      }
      const itemKids = Array.isArray(child.children)
        ? child.children.filter(
            (s: unknown): s is MdNode => Boolean(s) && typeof s === 'object'
          )
        : [];
      let children: Descendant[];
      if (itemKids.length === 1 && itemKids[0].type === 'paragraph') {
        children = decodeMdastPhrasing(itemKids[0].children, {}, state);
      } else {
        const out: Descendant[] = [];
        for (const sub of itemKids) {
          const blk = decodeMdastBlock(sub, state);
          if (blk) out.push(blk);
        }
        children = out.length > 0 ? out : [{ text: '' }];
      }
      items.push({
        ...(typeof child.checked === 'boolean'
          ? { checked: child.checked }
          : {}),
        children,
        type: 'li',
      });
    }
    return {
      children:
        items.length > 0 ? items : [{ children: [{ text: '' }], type: 'li' }],
      type: node.ordered ? 'numbered-list' : 'bulleted-list',
    };
  }
  if (node.type === 'table') {
    const rows: ElementNode[] = [];
    const rawRows = Array.isArray(node.children) ? node.children : [];
    for (let rIdx = 0; rIdx < rawRows.length; rIdx += 1) {
      const row = rawRows[rIdx];
      if (!row || typeof row !== 'object' || row.type !== 'tableRow') continue;
      const cellType = rIdx === 0 ? 'th' : 'td';
      const rawCells = Array.isArray(row.children) ? row.children : [];
      const cells: ElementNode[] = [];
      for (const cell of rawCells) {
        if (!cell || typeof cell !== 'object') continue;
        cells.push({
          children: decodeMdastPhrasing(cell.children, {}, state),
          type: cellType,
        });
      }
      rows.push({
        children:
          cells.length > 0
            ? cells
            : [{ children: [{ text: '' }], type: cellType }],
        type: 'tr',
      });
    }
    return {
      children:
        rows.length > 0
          ? rows
          : [
              {
                children: [{ children: [{ text: '' }], type: 'td' }],
                type: 'tr',
              },
            ],
      type: 'table',
    };
  }
  if (typeof node.value === 'string') {
    return { children: [{ text: node.value }], type: 'paragraph' };
  }
  if (Array.isArray(node.children)) {
    return {
      children: decodeMdastPhrasing(node.children, {}, state),
      type: 'paragraph',
    };
  }
  return null;
}

const DEFAULT_MDAST_MAX_DEPTH = 256;
const DEFAULT_MDAST_MAX_NODES = 100_000;
const DEFAULT_MDAST_MAX_CHARACTERS = 2_000_000;

function validateMdastLimits(
  root: MdRoot,
  limits: Partial<MarkdownAstDecodeLimits> | undefined
): MarkdownErrorDiagnostic | null {
  const resolveBound = (
    raw: number | undefined,
    fallback: number,
    limitName: keyof MarkdownAstDecodeLimits
  ): { readonly err?: MarkdownErrorDiagnostic; readonly value: number } => {
    if (raw === undefined) return { value: fallback };
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
      return {
        err: markdownLimitError(
          limitName,
          0,
          0,
          `Invalid ${limitName} limit (${String(raw)}).`
        ),
        value: 0,
      };
    }
    return { value: Math.floor(raw) };
  };

  const nodesBound = resolveBound(
    limits?.maxNodes,
    DEFAULT_MDAST_MAX_NODES,
    'maxNodes'
  );
  if (nodesBound.err) return nodesBound.err;
  const depthBound = resolveBound(
    limits?.maxDepth,
    DEFAULT_MDAST_MAX_DEPTH,
    'maxDepth'
  );
  if (depthBound.err) return depthBound.err;
  const charsBound = resolveBound(
    limits?.maxCharacters,
    DEFAULT_MDAST_MAX_CHARACTERS,
    'maxCharacters'
  );
  if (charsBound.err) return charsBound.err;

  const maxNodes = nodesBound.value;
  const maxDepth = depthBound.value;
  const maxCharacters = charsBound.value;

  let seenCount = 1;
  let charCount = 0;
  if (seenCount > maxNodes) {
    return markdownLimitError(
      'maxNodes',
      seenCount,
      maxNodes,
      `Markdown AST node count (${seenCount}) exceeds maxNodes (${maxNodes}).`
    );
  }
  if (maxDepth < 1) {
    return markdownLimitError(
      'maxDepth',
      1,
      maxDepth,
      `Markdown AST depth (1) exceeds maxDepth (${maxDepth}).`
    );
  }

  const ancestors = new Set<object>([root]);
  const stack: Array<{
    readonly depth: number;
    index: number;
    readonly items: readonly unknown[];
    readonly parent: object;
  }> = [];

  if (root.children.length > 0) {
    seenCount += root.children.length;
    if (seenCount > maxNodes) {
      return markdownLimitError(
        'maxNodes',
        seenCount,
        maxNodes,
        `Markdown AST node count (${seenCount}) exceeds maxNodes (${maxNodes}).`
      );
    }
    stack.push({ depth: 2, index: 0, items: root.children, parent: root });
  }

  while (stack.length > 0) {
    const frame = stack.at(-1);
    if (!frame) break;
    if (frame.index >= frame.items.length) {
      ancestors.delete(frame.parent);
      stack.pop();
      continue;
    }
    const raw = frame.items[frame.index];
    frame.index += 1;
    if (!raw || typeof raw !== 'object') continue;
    if (ancestors.has(raw)) {
      return {
        code: 'markdown-schema-invalid',
        message: 'Cyclic mdast structure detected.',
        severity: 'error',
      };
    }
    if (frame.depth > maxDepth) {
      return markdownLimitError(
        'maxDepth',
        frame.depth,
        maxDepth,
        `Markdown AST depth (${frame.depth}) exceeds maxDepth (${maxDepth}).`
      );
    }
    const node = raw as MdNode;
    if (typeof node.value === 'string') charCount += node.value.length;
    if (typeof node.url === 'string') charCount += node.url.length;
    if (typeof node.alt === 'string') charCount += node.alt.length;
    if (typeof node.title === 'string') charCount += node.title.length;
    if (typeof node.lang === 'string') charCount += node.lang.length;
    if (charCount > maxCharacters) {
      return markdownLimitError(
        'maxCharacters',
        charCount,
        maxCharacters,
        `Markdown AST character count (${charCount}) exceeds maxCharacters (${maxCharacters}).`
      );
    }

    if (Array.isArray(node.children) && node.children.length > 0) {
      seenCount += node.children.length;
      if (seenCount > maxNodes) {
        return markdownLimitError(
          'maxNodes',
          seenCount,
          maxNodes,
          `Markdown AST node count (${seenCount}) exceeds maxNodes (${maxNodes}).`
        );
      }
      ancestors.add(raw);
      stack.push({
        depth: frame.depth + 1,
        index: 0,
        items: node.children,
        parent: raw,
      });
    }
  }
  return null;
}

export function decodeMdast(
  ast: MdRoot | MarkdownAstEncodeResult,
  options?: MarkdownAstDecodeOptions
): MarkdownDocumentParseResult {
  if (!ast || typeof ast !== 'object') {
    return {
      diagnostics: [
        {
          code: 'markdown-schema-invalid',
          message: 'Markdown AST root must be a non-null object.',
          severity: 'error',
        },
      ],
      ok: false,
    };
  }
  if ('ok' in ast && !ast.ok) {
    const failed = ast as {
      readonly diagnostics?: readonly [
        MarkdownErrorDiagnostic,
        ...MarkdownDiagnostic[],
      ];
    };
    return {
      diagnostics:
        Array.isArray(failed.diagnostics) && failed.diagnostics.length > 0
          ? failed.diagnostics
          : [
              {
                code: 'markdown-schema-invalid',
                message: 'Cannot decode failed mdast encode result.',
                severity: 'error',
              },
            ],
      ok: false,
    };
  }
  const root: MdRoot =
    'ast' in ast && ast.ast && typeof ast.ast === 'object' ? ast.ast : ast;

  if (root.type !== 'root' || !Array.isArray(root.children)) {
    return {
      diagnostics: [
        {
          code: 'markdown-schema-invalid',
          message:
            'Markdown AST root must have type "root" and an array of children.',
          severity: 'error',
        },
      ],
      ok: false,
    };
  }

  const limitErr = validateMdastLimits(root, options?.limits);
  if (limitErr) {
    return {
      diagnostics: [limitErr],
      ok: false,
    };
  }

  const state: MdastDecodeState = {
    lossPolicy: options?.lossPolicy ?? 'allow',
    unsafeErrors: [],
    warnings: [],
  };

  const rawChildren = root.children as readonly MdNode[];
  let frontmatter: MarkdownFrontmatter | null = null;
  const blocks: ElementNode[] = [];

  for (let i = 0; i < rawChildren.length; i += 1) {
    const child = rawChildren[i];
    if (!child || typeof child !== 'object') continue;
    if (
      i === 0 &&
      (child.type === 'yaml' || child.type === 'toml') &&
      typeof child.value === 'string'
    ) {
      frontmatter = { format: child.type, value: child.value };
      continue;
    }
    const decoded = decodeMdastBlock(child, state);
    if (decoded) blocks.push(decoded);
  }

  if (state.unsafeErrors.length > 0) {
    return {
      diagnostics: [
        state.unsafeErrors[0],
        ...state.unsafeErrors.slice(1),
        ...state.warnings,
      ],
      ok: false,
    };
  }

  return {
    diagnostics: state.warnings,
    document: {
      children:
        blocks.length > 0
          ? blocks
          : [{ children: [{ text: '' }], type: 'paragraph' }],
      ...(frontmatter ? { meta: { 'markdown.frontmatter': frontmatter } } : {}),
    },
    ok: true,
  };
}

export function encodeMdast(
  source: DocumentValue | readonly Descendant[],
  options?: MarkdownAstEncodeOptions
): MarkdownAstEncodeResult {
  const projected = projectMarkdownSource(source, options?.projection);
  const frontmatter = !Array.isArray(projected)
    ? getMarkdownFrontmatter(projected as DocumentValue)
    : undefined;
  const blocks = Array.isArray(projected)
    ? projected
    : (projected as DocumentValue).children;

  const mdChildren: MdNode[] = [];
  if (frontmatter) {
    mdChildren.push({
      type: frontmatter.format,
      value: frontmatter.value,
    });
  }
  for (const block of blocks) {
    mdChildren.push(encodeBlockToMdast(block));
  }

  const ast: MdRoot = { children: mdChildren, type: 'root' };
  return {
    ast,
    children: ast.children,
    diagnostics: [],
    ok: true,
    type: 'root',
  };
}

const defaultMarkdownPluginOptions: MarkdownPluginOptions = {};

export const MarkdownPlugin = definePlugin({
  api: ({ editor }): MarkdownApi => {
    const api: MarkdownApi = {
      decodeMdast: (ast: MdRoot, options?: MarkdownAstDecodePolicy) =>
        decodeMdast(ast, options),
      deserialize: (md: string) => deserializeMarkdown(md),
      encodeMdast: (options?: MarkdownAstEditorEncodeOptions) =>
        encodeMdast(options?.document ?? editor.read.value(), options),
      parse: (source: string, options?: MarkdownParsePolicy) =>
        parseMarkdownDocument(source, options),
      parseInline: (
        source: string,
        options?: MarkdownParsePolicy
      ): MarkdownSliceParseResult => {
        const byteErr = checkMarkdownSourceByteLimit(source, options?.limits);
        if (byteErr) return { diagnostics: [byteErr], ok: false };
        const content = parseInlineMarkdown(source);
        const treeErr = checkParsedNodesLimits(content, options?.limits);
        if (treeErr) return { diagnostics: [treeErr], ok: false };
        return {
          diagnostics: [],
          ok: true,
          slice: {
            content,
            openEnd: 0,
            openStart: 0,
          },
        };
      },
      parsePlaceholders: (
        source: string,
        options: MarkdownPlaceholderParseOptions
      ): MarkdownPlaceholderParseResult => {
        const byteErr = checkMarkdownSourceByteLimit(source, options?.limits);
        if (byteErr) return { diagnostics: [byteErr], ok: false };
        const nodeCounter = { count: 0 };
        const limitErr = checkParsedNodesLimits(
          [],
          options?.limits,
          nodeCounter
        );
        if (limitErr) return { diagnostics: [limitErr], ok: false };
        const normalizedSource = source.includes('\r')
          ? source.replace(/\r\n?/gu, '\n')
          : source;
        const tag = (options?.tag ?? options?.tagName ?? '').trim();
        if (!tag || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(tag)) {
          const nodes = deserializeMarkdown(normalizedSource);
          const treeErr = checkParsedNodesLimits(
            nodes,
            options?.limits,
            nodeCounter
          );
          if (treeErr) return { diagnostics: [treeErr], ok: false };
          return {
            diagnostics: [],
            ok: true,
            segments: [{ kind: 'nodes', nodes }],
          };
        }
        const matches = scanPlaceholderTags(normalizedSource, tag);
        const segments: MarkdownPlaceholderSegment[] = [];
        let cursor = 0;
        for (const match of matches) {
          const before = normalizedSource.slice(cursor, match.start);
          if (before.trim().length > 0) {
            const nodes = deserializeMarkdown(before);
            const treeErr = checkParsedNodesLimits(
              nodes,
              options?.limits,
              nodeCounter
            );
            if (treeErr) return { diagnostics: [treeErr], ok: false };
            segments.push({ kind: 'nodes', nodes });
          }
          nodeCounter.count += 1;
          if (
            options?.limits?.maxNodes !== undefined &&
            nodeCounter.count > options.limits.maxNodes
          ) {
            return {
              diagnostics: [
                markdownLimitError(
                  'maxNodes',
                  nodeCounter.count,
                  options.limits.maxNodes,
                  `Markdown node count (${nodeCounter.count}) exceeds maxNodes (${options.limits.maxNodes}).`
                ),
              ],
              ok: false,
            };
          }
          segments.push({
            kind: 'placeholder',
            ref: match.ref,
          });
          cursor = match.end;
        }
        const tail = normalizedSource.slice(cursor);
        if (tail.trim().length > 0 || segments.length === 0) {
          const nodes = deserializeMarkdown(tail);
          const treeErr = checkParsedNodesLimits(
            nodes,
            options?.limits,
            nodeCounter
          );
          if (treeErr) return { diagnostics: [treeErr], ok: false };
          segments.push({ kind: 'nodes', nodes });
        }
        return {
          diagnostics: [],
          ok: true,
          segments,
        };
      },
      parseSlice: (
        source: string,
        options?: MarkdownParsePolicy
      ): MarkdownSliceParseResult => {
        const byteErr = checkMarkdownSourceByteLimit(source, options?.limits);
        if (byteErr) return { diagnostics: [byteErr], ok: false };
        const content = deserializeMarkdown(source);
        const treeErr = checkParsedNodesLimits(content, options?.limits);
        if (treeErr) return { diagnostics: [treeErr], ok: false };
        return {
          diagnostics: [],
          ok: true,
          slice: {
            content,
            openEnd: 0,
            openStart: 0,
          },
        };
      },
      serialize: (
        sourceOrOptions?:
          | DocumentValue
          | readonly Descendant[]
          | MarkdownSerializeOptions
      ): MarkdownSerializeResult => {
        const isDirectSource =
          sourceOrOptions !== undefined &&
          sourceOrOptions !== null &&
          (Array.isArray(sourceOrOptions) ||
            (typeof sourceOrOptions === 'object' &&
              'children' in sourceOrOptions));
        const opts =
          isDirectSource || sourceOrOptions === null
            ? undefined
            : (sourceOrOptions as MarkdownSerializeOptions | undefined);
        const target = isDirectSource
          ? (sourceOrOptions as DocumentValue | readonly Descendant[])
          : (opts?.document ?? editor.read.value());
        return serializeMarkdownWithDiagnostics(target, opts);
      },
      stream: (options?: MarkdownStreamOptions) =>
        createMarkdownStream(options),
    };
    return api;
  },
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
