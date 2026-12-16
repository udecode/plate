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

function serializeFrontmatterBlock(
  fm: MarkdownFrontmatter,
  eol = '\n'
): string {
  const fence = fm.format === 'toml' ? '+++' : '---';
  const value = fm.value.replace(/\r?\n/g, eol);
  return `${fence}${eol}${value}${eol}${fence}${eol}`;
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

function serializeMarkdownString(
  source: DocumentValue | readonly Descendant[],
  projection?: string
): string {
  const projected = projectMarkdownSource(source, projection);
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
  if (!frontmatter) return body;
  const fmBlock = serializeFrontmatterBlock(frontmatter);
  return body.length > 0 ? `${fmBlock}\n${body}` : fmBlock;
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
    const nl = markdown.indexOf('\n', pos);
    if (nl === -1) {
      const end = n;
      const text =
        end > pos && markdown[end - 1] === '\r'
          ? markdown.slice(pos, end - 1)
          : markdown.slice(pos, end);
      lines.push({ end: pos + text.length, start: pos, text });
      break;
    }
    const textEnd = nl > pos && markdown[nl - 1] === '\r' ? nl - 1 : nl;
    lines.push({
      end: textEnd,
      start: pos,
      text: markdown.slice(pos, textEnd),
    });
    pos = nl + 1;
    if (pos === n) break;
  }
  return lines;
}

function isMarkdownTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);
}

function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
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
      while (i < lines.length && !lines[i].text.startsWith(fence)) {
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

export function parseMarkdownDocument(
  markdown: string,
  _options?: MarkdownParseOptions
): MarkdownDocumentParseResult {
  const { frontmatter, frontmatterEndOffset } =
    splitMarkdownFrontmatter(markdown);
  const { children } = parseBlocksWithExactSpans(
    markdown,
    frontmatterEndOffset
  );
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
  const { frontmatter, frontmatterEndOffset } =
    splitMarkdownFrontmatter(markdown);
  const { blockSpans, children } = parseBlocksWithExactSpans(
    markdown,
    frontmatterEndOffset
  );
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
    let prefix = '';
    let frontmatterSpan: MarkdownTextSourceSpan | undefined;
    if (nextFm) {
      if (
        baseFmInfo.frontmatter &&
        baseFmInfo.frontmatter.format === nextFm.format &&
        baseFmInfo.frontmatter.value === nextFm.value
      ) {
        prefix = baseText.slice(0, baseFmInfo.frontmatterEndOffset);
      } else {
        prefix = serializeFrontmatterBlock(nextFm, eol);
      }
      frontmatterSpan = { endOffset: prefix.length, startOffset: 0 };
    }

    type BaseEntry = {
      readonly block: Descendant;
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
        const entry: BaseEntry = { block: b, index: i, span };
        if (id) baseById.set(id, entry);
        baseByIndex.set(i, entry);
        validBaseSpans.push(span);
      }
    }

    let leadingGap = '';
    if (nextFm && projectedNext.children.length > 0) {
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
      !nextFm &&
      !baseFmInfo.frontmatter &&
      validBaseSpans.length > 0 &&
      validBaseSpans[0].startOffset > 0
    ) {
      leadingGap = baseText.slice(0, validBaseSpans[0].startOffset);
    }

    let out = prefix + leadingGap;
    let preservedSpanCount = 0;
    let rewrittenSpanCount = 0;
    const outSpans: ParsedMarkdownBlockSpan[] = [];
    let prevBaseEntry: BaseEntry | null = null;

    for (let j = 0; j < projectedNext.children.length; j += 1) {
      const nextBlock = projectedNext.children[j];
      const nextId =
        isElementNode(nextBlock) &&
        typeof nextBlock.id === 'string' &&
        nextBlock.id.length > 0
          ? nextBlock.id
          : null;
      const matched =
        (nextId ? baseById.get(nextId) : undefined) ?? baseByIndex.get(j);

      if (j > 0) {
        let sep = `${eol}${eol}`;
        if (
          prevBaseEntry &&
          matched &&
          matched.index === prevBaseEntry.index + 1 &&
          matched.span.startOffset >= prevBaseEntry.span.endOffset
        ) {
          sep = baseText.slice(
            prevBaseEntry.span.endOffset,
            matched.span.startOffset
          );
        }
        out += sep;
      }

      const startOffset = out.length;
      const encodedText = serializeSingleBlock(nextBlock).replaceAll('\n', eol);
      let blockText: string;
      if (matched && blocksMatchForSpanReuse(matched.block, nextBlock)) {
        blockText = baseText.slice(
          matched.span.startOffset,
          matched.span.endOffset
        );
        preservedSpanCount += 1;
      } else {
        blockText = encodedText;
        rewrittenSpanCount += 1;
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
      prevBaseEntry = matched ?? null;
    }

    const lastBaseSpan = validBaseSpans.at(-1);
    if (
      lastBaseSpan &&
      projectedNext.children.length > 0 &&
      lastBaseSpan.endOffset < baseText.length
    ) {
      out += baseText.slice(lastBaseSpan.endOffset);
    }

    return {
      blockSpans: outSpans,
      diagnostics: [],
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
      const text = serializeMarkdownString(document, serializeOpts.projection);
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

const UTF8_ENCODER = new TextEncoder();

export function createMarkdownStream(
  options?: MarkdownStreamOptions
): MarkdownStream {
  let buffer = '';
  const maxBytes = options?.limits?.maxBytes;
  const parseCurrent = (): Descendant[] =>
    options?.mode === 'inline'
      ? parseInlineMarkdown(buffer)
      : deserializeMarkdown(buffer);

  const checkLimit = (): MarkdownErrorDiagnostic | null => {
    if (maxBytes === undefined || !Number.isFinite(maxBytes)) return null;
    const actual = UTF8_ENCODER.encode(buffer).byteLength;
    if (actual > maxBytes) {
      return {
        actual,
        code: 'markdown-limit-exceeded',
        limit: 'maxBytes',
        maximum: maxBytes,
        message: `Markdown stream size (${actual} bytes) exceeds maxBytes (${maxBytes}).`,
        severity: 'error',
      };
    }
    return null;
  };

  const buildSnapshot = (): MarkdownStreamSnapshot => {
    const err = checkLimit();
    if (err) return { diagnostics: [err], ok: false };
    return {
      diagnostics: [],
      nodes: parseCurrent(),
      ok: true,
    };
  };
  return {
    append: (chunk) => {
      buffer += chunk;
      return buildSnapshot();
    },
    finish: () => {
      const err = checkLimit();
      if (err) return { diagnostics: [err], ok: false };
      return {
        diagnostics: [],
        ok: true,
        slice: {
          content: parseCurrent(),
          openEnd: 0,
          openStart: 0,
        },
      };
    },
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
            ? sanitizeInterchangeUrl(node.url)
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
      typeof el.url === 'string' ? sanitizeInterchangeUrl(el.url) : null;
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

function decodeMdastPhrasing(
  nodes: readonly MdNode[] | undefined,
  marks: InlineMarks = {}
): Descendant[] {
  if (!nodes || nodes.length === 0) return [{ text: '' }];
  const out: Descendant[] = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'text') {
      const text = typeof node.value === 'string' ? node.value : '';
      out.push({ ...marks, text });
    } else if (node.type === 'inlineCode') {
      const text = typeof node.value === 'string' ? node.value : '';
      out.push({ ...marks, code: true, text });
    } else if (node.type === 'strong') {
      out.push(...decodeMdastPhrasing(node.children, { ...marks, bold: true }));
    } else if (node.type === 'emphasis') {
      out.push(
        ...decodeMdastPhrasing(node.children, { ...marks, italic: true })
      );
    } else if (node.type === 'delete') {
      out.push(
        ...decodeMdastPhrasing(node.children, { ...marks, strikethrough: true })
      );
    } else if (node.type === 'break') {
      out.push({ ...marks, text: '\n' });
    } else if (node.type === 'link') {
      const safe =
        typeof node.url === 'string' ? sanitizeInterchangeUrl(node.url) : null;
      const children = decodeMdastPhrasing(node.children, marks);
      if (safe) {
        out.push({ children, type: 'link', url: safe });
      } else {
        out.push(...children);
      }
    } else if (node.type === 'image') {
      const safe =
        typeof node.url === 'string' ? sanitizeInterchangeUrl(node.url) : null;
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
      out.push(...decodeMdastPhrasing(node.children, marks));
    } else if (typeof node.value === 'string') {
      out.push({ ...marks, text: node.value });
    }
  }
  return out.length > 0 ? out : [{ text: '' }];
}

function decodeMdastBlock(node: MdNode): ElementNode | null {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'heading') {
    const rawDepth = typeof node.depth === 'number' ? node.depth : 1;
    const depth = Math.min(6, Math.max(1, Math.floor(rawDepth)));
    return {
      children: decodeMdastPhrasing(node.children),
      type: `h${depth}`,
    };
  }
  if (node.type === 'paragraph') {
    return {
      children: decodeMdastPhrasing(node.children),
      type: 'paragraph',
    };
  }
  if (node.type === 'blockquote') {
    const kids = node.children ?? [];
    if (kids.length === 1 && kids[0]?.type === 'paragraph') {
      return {
        children: decodeMdastPhrasing(kids[0].children),
        type: 'blockquote',
      };
    }
    const decoded: Descendant[] = [];
    for (const child of kids) {
      if (child.type === 'paragraph') {
        decoded.push(...decodeMdastPhrasing(child.children));
      } else {
        const blk = decodeMdastBlock(child);
        if (blk) decoded.push(blk);
      }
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
    for (const child of node.children ?? []) {
      if (!child || child.type !== 'listItem') continue;
      const itemKids = child.children ?? [];
      let children: Descendant[];
      if (itemKids.length === 1 && itemKids[0]?.type === 'paragraph') {
        children = decodeMdastPhrasing(itemKids[0].children);
      } else {
        const out: Descendant[] = [];
        for (const sub of itemKids) {
          if (sub.type === 'paragraph') {
            out.push(...decodeMdastPhrasing(sub.children));
          } else {
            const blk = decodeMdastBlock(sub);
            if (blk) out.push(blk);
          }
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
    const rawRows = node.children ?? [];
    for (let rIdx = 0; rIdx < rawRows.length; rIdx += 1) {
      const row = rawRows[rIdx];
      if (!row || row.type !== 'tableRow') continue;
      const cellType = rIdx === 0 ? 'th' : 'td';
      const cells: ElementNode[] = (row.children ?? []).map((cell) => ({
        children: decodeMdastPhrasing(cell.children),
        type: cellType,
      }));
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
      children: decodeMdastPhrasing(node.children),
      type: 'paragraph',
    };
  }
  return null;
}

function validateMdastLimits(
  root: MdRoot,
  limits: Partial<MarkdownAstDecodeLimits> | undefined
): MarkdownErrorDiagnostic | null {
  if (!limits) return null;
  let nodeCount = 0;
  let charCount = 0;
  let maxDepth = 0;
  const walk = (
    node: MdNode,
    depth: number
  ): MarkdownErrorDiagnostic | null => {
    nodeCount += 1;
    if (depth > maxDepth) maxDepth = depth;
    if (limits.maxNodes !== undefined && nodeCount > limits.maxNodes) {
      return {
        actual: nodeCount,
        code: 'markdown-limit-exceeded',
        limit: 'maxNodes',
        maximum: limits.maxNodes,
        message: `Markdown AST node count (${nodeCount}) exceeds maxNodes (${limits.maxNodes}).`,
        severity: 'error',
      };
    }
    if (limits.maxDepth !== undefined && maxDepth > limits.maxDepth) {
      return {
        actual: maxDepth,
        code: 'markdown-limit-exceeded',
        limit: 'maxDepth',
        maximum: limits.maxDepth,
        message: `Markdown AST depth (${maxDepth}) exceeds maxDepth (${limits.maxDepth}).`,
        severity: 'error',
      };
    }
    if (typeof node.value === 'string') {
      charCount += node.value.length;
      if (
        limits.maxCharacters !== undefined &&
        charCount > limits.maxCharacters
      ) {
        return {
          actual: charCount,
          code: 'markdown-limit-exceeded',
          limit: 'maxCharacters',
          maximum: limits.maxCharacters,
          message: `Markdown AST character count (${charCount}) exceeds maxCharacters (${limits.maxCharacters}).`,
          severity: 'error',
        };
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        const err = walk(child, depth + 1);
        if (err) return err;
      }
    }
    return null;
  };
  return walk(root as unknown as MdNode, 1);
}

export function decodeMdast(
  ast: MdRoot | MarkdownAstEncodeResult,
  options?: MarkdownAstDecodeOptions
): MarkdownDocumentParseResult {
  const root: MdRoot =
    ast &&
    typeof ast === 'object' &&
    'ast' in ast &&
    ast.ast &&
    typeof ast.ast === 'object'
      ? ast.ast
      : (ast as MdRoot);

  const limitErr = validateMdastLimits(root, options?.limits);
  if (limitErr) {
    return {
      diagnostics: [limitErr],
      ok: false,
    };
  }

  const rawChildren = Array.isArray(root?.children)
    ? (root.children as readonly MdNode[])
    : [];
  let frontmatter: MarkdownFrontmatter | null = null;
  const blocks: ElementNode[] = [];

  for (let i = 0; i < rawChildren.length; i += 1) {
    const child = rawChildren[i];
    if (
      i === 0 &&
      child &&
      (child.type === 'yaml' || child.type === 'toml') &&
      typeof child.value === 'string'
    ) {
      frontmatter = { format: child.type, value: child.value };
      continue;
    }
    const decoded = decodeMdastBlock(child);
    if (decoded) blocks.push(decoded);
  }

  return {
    diagnostics: [],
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
        _options?: MarkdownParsePolicy
      ): MarkdownSliceParseResult => ({
        diagnostics: [],
        ok: true,
        slice: {
          content: parseInlineMarkdown(source),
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
      stream: (options?: MarkdownStreamOptions) =>
        createMarkdownStream(options),
    };
    const apiNs = (
      editor as unknown as { api?: { markdown?: Record<string, unknown> } }
    ).api?.markdown;
    if (
      apiNs &&
      typeof apiNs === 'object' &&
      typeof apiNs.stream !== 'function'
    ) {
      Object.assign(apiNs, api);
    }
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
