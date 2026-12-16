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

const escapeMarkdownText = (raw: string): string =>
  raw.replace(/[\\`<>[\]]/g, '\\$&');

const unescapeMarkdownText = (raw: string): string =>
  raw.replace(/\\([\s\S])/g, '$1');

const escapeMarkdownLinkUrl = (raw: string): string =>
  raw.replace(
    /[\\()[\]<> ]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );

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

function extractRawCodeText(nodes: readonly Descendant[]): string {
  const hasLineElements = nodes.some(
    (n) =>
      isElementNode(n) &&
      (n.type === 'code_line' ||
        n.type === 'code-line' ||
        n.type === 'p' ||
        n.type === 'paragraph')
  );
  return nodes
    .map((n) =>
      isTextNode(n)
        ? n.text
        : isElementNode(n)
          ? extractRawCodeText(n.children)
          : ''
    )
    .join(hasLineElements ? '\n' : '');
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
          const fence = '`'.repeat(maxBacktickRun(node.text) + 1);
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

function collectTableRows(table: ElementNode): ElementNode[] {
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
      for (const sub of child.children) if (isElementNode(sub)) rows.push(sub);
    }
  }
  return rows;
}

function resolveHeadingLevel(el: ElementNode): number | null {
  if (/^h[1-6]$/.test(el.type)) return Number(el.type.slice(1));
  if (el.type === 'heading') {
    const raw = Number(el.level);
    return Number.isFinite(raw) ? Math.min(6, Math.max(1, Math.floor(raw))) : 1;
  }
  return null;
}

function serializeTableMarkdown(table: ElementNode): string {
  const rows = collectTableRows(table);
  if (rows.length === 0) return '';
  const rowCells = rows.map((row) =>
    row.children
      .filter(isElementNode)
      .map((cell) => serializeInline(cell.children).replaceAll('|', '\\|'))
  );
  const colCount = Math.max(1, ...rowCells.map((r) => r.length));
  const formatRow = (cells: readonly string[]) =>
    `| ${Array.from({ length: colCount }, (_, idx) => cells[idx] ?? '').join(' | ')} |`;
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
  return [
    formatRow(rowCells[0]),
    sep,
    ...rowCells.slice(1).map(formatRow),
  ].join('\n');
}

function serializeSingleBlock(block: Descendant): string {
  if (isTextNode(block)) return escapeMarkdownText(block.text);
  const el = block;
  const hLvl = resolveHeadingLevel(el);
  if (hLvl !== null) {
    return `${'#'.repeat(hLvl)} ${serializeInline(el.children)}`;
  }
  if (el.type === 'blockquote') return `> ${serializeInline(el.children)}`;
  if (el.type === 'code-block' || el.type === 'code_block') {
    const lang =
      typeof el.lang === 'string' ? sanitizeCodeFenceLang(el.lang) : '';
    const body = extractRawCodeText(el.children);
    const fence = '`'.repeat(Math.max(3, maxBacktickRun(body) + 1));
    return `${fence}${lang}\n${body}\n${fence}`;
  }
  if (el.type === 'hr') return '---';
  if (el.type === 'table') return serializeTableMarkdown(el);
  if (el.type === 'bulleted-list' || el.type === 'ul') {
    return el.children
      .filter(isElementNode)
      .map((item) => {
        const prefix =
          item.checked === true
            ? '- [x] '
            : item.checked === false
              ? '- [ ] '
              : '- ';
        return `${prefix}${serializeInline(item.children)}`;
      })
      .join('\n');
  }
  if (el.type === 'numbered-list' || el.type === 'ol') {
    return el.children
      .filter(isElementNode)
      .map((item, idx) => `${idx + 1}. ${serializeInline(item.children)}`)
      .join('\n');
  }
  return escapeLeadingParagraphSyntax(serializeInline(el.children));
}

function frontmatterOmittedDiag<S extends 'error' | 'warning'>(
  fm: MarkdownFrontmatter,
  severity: S
) {
  return {
    code: 'markdown-frontmatter-omitted' as const,
    impact: 'lossy' as const,
    message: `Frontmatter value contains a closing "${fm.format === 'toml' ? '+++' : '---'}" delimiter line and cannot be safely serialized.`,
    reason: 'unreadable' as const,
    severity,
  };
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
  if (!frontmatter) return { data: body, diagnostics: [], ok: true };
  const fmRes = serializeFrontmatterBlock(frontmatter);
  if (!fmRes.ok) {
    return (options?.lossPolicy ?? 'allow') === 'reject'
      ? {
          diagnostics: [frontmatterOmittedDiag(frontmatter, 'error')],
          ok: false,
        }
      : {
          data: body,
          diagnostics: [frontmatterOmittedDiag(frontmatter, 'warning')],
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
): readonly [closeParen: number, url: string] | null {
  if (openParenIdx >= lastCloseParen) return null;
  const n = raw.length;
  let i = openParenIdx + 1;
  const skipWs = () => {
    while (i < n && isInlineWs(raw[i])) i += 1;
  };
  skipWs();
  if (i >= lastCloseParen) return null;

  let url = '';
  if (raw[i] === '<') {
    if (i >= lastGt) return null;
    i += 1;
    const start = i;
    while (i < n && raw[i] !== '>') {
      if (raw[i] === '<' || raw[i] === '\n' || raw[i] === '\r') return null;
      i +=
        raw[i] === '\\' && i + 1 < n && isAsciiPunct(raw.charCodeAt(i + 1))
          ? 2
          : 1;
    }
    if (i >= n || raw[i] !== '>') return null;
    url = unescapeMarkdownText(raw.slice(start, i));
    i += 1;
  } else {
    const start = i;
    let parenDepth = 0;
    while (i < n) {
      const ch = raw[i];
      if (ch === '\\' && i + 1 < n && isAsciiPunct(raw.charCodeAt(i + 1))) {
        i += 2;
        continue;
      }
      if (ch === '\r') return null;
      if (ch === '(') {
        if ((parenDepth += 1) > MAX_LINK_PAREN_DEPTH) return null;
      } else if (ch === ')') {
        if (parenDepth === 0) break;
        parenDepth -= 1;
      } else if (isInlineWs(ch)) break;
      i += 1;
    }
    if (parenDepth !== 0 || i > lastCloseParen) return null;
    url = unescapeMarkdownText(raw.slice(start, i));
  }

  skipWs();
  if (i < n && (raw[i] === '"' || raw[i] === "'" || raw[i] === '(')) {
    const close = raw[i] === '(' ? ')' : raw[i];
    i += 1;
    while (i < lastCloseParen && raw[i] !== close) {
      if (close === ')' && raw[i] === '(') return null;
      i += raw[i] === '\\' && i + 1 < lastCloseParen ? 2 : 1;
    }
    if (i >= lastCloseParen || raw[i] !== close) return null;
    i += 1;
    skipWs();
  }

  return i < n && raw[i] === ')' && url.length > 0 ? [i, url] : null;
}

type PlaceholderMatch = readonly [start: number, end: number, ref: string];

const RAW_HTML_TAGS = new Set(['pre', 'script', 'style', 'textarea']);
const isAsciiPunct = (c: number) =>
  (c >= 0x21 && c <= 0x2f) ||
  (c >= 0x3a && c <= 0x40) ||
  (c >= 0x5b && c <= 0x60) ||
  (c >= 0x7b && c <= 0x7e);
const isInlineWs = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n';

const INLINE_MARKS: ReadonlyArray<readonly [string, Record<string, true>]> = [
  ['***', { bold: true, italic: true }],
  ['**', { bold: true }],
  ['~~', { strikethrough: true }],
  ['*', { italic: true }],
];

// O(n log n) inline Markdown parser shared by AST parsing and placeholder extraction.
function parseInlineMarkdown(
  raw: string,
  allowLinks = true,
  phTag?: string,
  phBase = 0,
  phOut?: PlaceholderMatch[]
): Descendant[] {
  const n = raw.length;
  const lastGt = raw.lastIndexOf('>');
  if (phTag && (lastGt === -1 || !raw.includes(`<${phTag}`))) return [];

  const out: Descendant[] = [];
  let textBuf = '';
  const flush = () => {
    if (textBuf.length > 0) {
      out.push({ text: textBuf });
      textBuf = '';
    }
  };

  const backtickRunsByLen = raw.includes('`')
    ? buildBacktickRunsByLen(raw)
    : null;
  const hasLinks = (allowLinks || raw.includes('![')) && raw.includes('](');
  const closeBrackets = hasLinks
    ? buildUnescapedCloseBrackets(raw, backtickRunsByLen ?? new Map())
    : null;
  const lastCloseParen = hasLinks ? raw.lastIndexOf(')') : -1;
  const linkDestCache = new Map<number, readonly [number, string] | null>();
  const getLinkDest = (openParenIdx: number) => {
    if (openParenIdx >= lastCloseParen) return null;
    let parsed = linkDestCache.get(openParenIdx);
    if (parsed === undefined) {
      parsed = parseLinkDestination(raw, openParenIdx, lastCloseParen, lastGt);
      linkDestCache.set(openParenIdx, parsed);
    }
    return parsed;
  };

  let i = 0;
  let lowerRaw: string | null = null;
  const noMore: Record<string, boolean> = {};

  while (i < n) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < n) {
      if (!phTag) {
        textBuf += raw[i + 1];
        i += 2;
      } else {
        i += isAsciiPunct(raw.charCodeAt(i + 1)) ? 2 : 1;
      }
      continue;
    }

    if (ch === '`' && backtickRunsByLen) {
      let fenceEnd = i + 1;
      while (fenceEnd < n && raw[fenceEnd] === '`') fenceEnd += 1;
      const fenceLen = fenceEnd - i;
      const runs = backtickRunsByLen.get(fenceLen);
      const matchIdx = runs ? findNextFromSorted(runs, fenceEnd) : -1;
      if (matchIdx !== -1 && matchIdx > fenceEnd) {
        if (!phTag) {
          let codeText = raw.slice(fenceEnd, matchIdx);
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
        }
        i = matchIdx + fenceLen;
        continue;
      }
      if (!phTag) textBuf += raw.slice(i, fenceEnd);
      i = fenceEnd;
      continue;
    }

    if (
      closeBrackets &&
      ((ch === '!' && raw[i + 1] === '[') || (ch === '[' && allowLinks))
    ) {
      const isImg = ch === '!';
      const labelStart = isImg ? i + 2 : i + 1;
      const closeBracket = findNextFromSorted(closeBrackets, labelStart);
      if (
        closeBracket !== -1 &&
        (isImg || closeBracket > labelStart) &&
        raw[closeBracket + 1] === '('
      ) {
        const dest = getLinkDest(closeBracket + 1);
        if (dest) {
          if (phTag) {
            if (!isImg) {
              parseInlineMarkdown(
                raw.slice(labelStart, closeBracket),
                false,
                phTag,
                phBase + labelStart,
                phOut
              );
            }
          } else if (isImg) {
            const alt = unescapeMarkdownText(
              raw.slice(labelStart, closeBracket)
            );
            const safe = sanitizeMarkdownImageUrl(decodeHtmlEntities(dest[1]));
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
          } else {
            const labelChildren = parseInlineMarkdown(
              raw.slice(labelStart, closeBracket),
              false
            );
            const safe = sanitizeInterchangeUrl(decodeHtmlEntities(dest[1]));
            flush();
            if (safe) {
              out.push({ children: labelChildren, type: 'link', url: safe });
            } else out.push(...labelChildren);
          }
          i = dest[0] + 1;
          continue;
        }
      }
      if (!phTag) textBuf += ch;
      i += 1;
      continue;
    }

    if (phTag) {
      if (ch === '<' && raw.startsWith('<!--', i)) {
        const endIdx = noMore['-->'] ? -1 : raw.indexOf('-->', i + 2);
        if (endIdx !== -1) {
          i = endIdx + 3;
          continue;
        }
        noMore['-->'] = true;
        i += 4;
        continue;
      }
      if (ch === '<' && i < lastGt) {
        const isAlpha = (c: number) =>
          (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
        const isIdent = (c: number) =>
          isAlpha(c) || (c >= 48 && c <= 57) || c === 45 || c === 95;
        let nameEnd = i + 1;
        if (isAlpha(raw.charCodeAt(nameEnd))) {
          nameEnd += 1;
          while (nameEnd < n && isIdent(raw.charCodeAt(nameEnd))) nameEnd += 1;
        }
        const afterName = nameEnd > i + 1 && nameEnd < n ? raw[nameEnd] : '';
        if (isInlineWs(afterName) || afterName === '/' || afterName === '>') {
          const tagName = raw.slice(i + 1, nameEnd);
          let j = nameEnd;
          let closedAt = -1;
          let selfClosing = false;
          let foundRef: string | null = null;
          let firstSpecial = -1;
          while (j <= lastGt) {
            while (j <= lastGt && isInlineWs(raw[j])) j += 1;
            if (j > lastGt) break;
            if (raw[j] === '>') {
              closedAt = j;
              break;
            }
            if (raw[j] === '/' && raw[j + 1] === '>') {
              selfClosing = true;
              closedAt = j + 1;
              break;
            }
            const c0 = raw.charCodeAt(j);
            if (!isAlpha(c0) && c0 !== 95 && c0 !== 58) break;
            const attrStart = j;
            j += 1;
            while (
              j <= lastGt &&
              (isIdent(raw.charCodeAt(j)) ||
                raw.charCodeAt(j) === 58 ||
                raw.charCodeAt(j) === 46)
            ) {
              j += 1;
            }
            const attrName = raw.slice(attrStart, j);
            while (j <= lastGt && isInlineWs(raw[j])) j += 1;
            if (j <= lastGt && raw[j] === '=') {
              j += 1;
              while (j <= lastGt && isInlineWs(raw[j])) j += 1;
              if (j > lastGt) break;
              const vc = raw[j];
              if (vc === '"' || vc === "'") {
                const qEnd = noMore[vc] ? -1 : raw.indexOf(vc, j + 1);
                if (qEnd === -1 || qEnd > lastGt) {
                  if (qEnd === -1) noMore[vc] = true;
                  break;
                }
                const val = raw.slice(j + 1, qEnd);
                if (firstSpecial === -1) {
                  const sp = val.search(/[<`[!\\]/);
                  if (sp !== -1) firstSpecial = j + 1 + sp;
                }
                j = qEnd + 1;
                if (
                  j <= lastGt &&
                  !isInlineWs(raw[j]) &&
                  raw[j] !== '/' &&
                  raw[j] !== '>'
                ) {
                  break;
                }
                if (attrName === 'ref' && val.length > 0 && foundRef === null) {
                  foundRef = val;
                }
              } else {
                const valStart = j;
                while (
                  j <= lastGt &&
                  !isInlineWs(raw[j]) &&
                  !'><"=\'`/'.includes(raw[j])
                ) {
                  if (firstSpecial === -1 && '[!\\'.includes(raw[j])) {
                    firstSpecial = j;
                  }
                  j += 1;
                }
                if (j === valStart) break;
              }
            }
          }
          if (closedAt !== -1) {
            const lowerTag = tagName.toLowerCase();
            if (!selfClosing && RAW_HTML_TAGS.has(lowerTag)) {
              const closeTag = `</${lowerTag}>`;
              if (!noMore[closeTag]) {
                lowerRaw ??= raw.toLowerCase();
                const endIdx = lowerRaw.indexOf(closeTag, closedAt + 1);
                if (endIdx !== -1) {
                  i = endIdx + closeTag.length;
                  continue;
                }
                noMore[closeTag] = true;
              }
            } else if (tagName === phTag && selfClosing && foundRef !== null) {
              phOut?.push([phBase + i, phBase + closedAt + 1, foundRef]);
            }
            i = closedAt + 1;
            continue;
          }
          i = firstSpecial !== -1 ? firstSpecial : Math.max(i + 1, j);
          continue;
        }
      }
      i += 1;
      continue;
    }

    if (ch === '*' || ch === '~') {
      let matched = false;
      for (const [delim, mark] of INLINE_MARKS) {
        if (noMore[delim] || !raw.startsWith(delim, i)) continue;
        const end = raw.indexOf(delim, i + delim.length);
        if (end !== -1 && end > i + delim.length) {
          flush();
          out.push({
            ...mark,
            text: unescapeMarkdownText(raw.slice(i + delim.length, end)),
          });
          i = end + delim.length;
          matched = true;
          break;
        }
        if (end === -1) noMore[delim] = true;
      }
      if (matched) continue;
    }

    textBuf += ch;
    i += 1;
  }

  if (phTag) return [];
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
): readonly [lineEnd: number, breakEnd: number] | null {
  const n = text.length;
  for (let i = from; i < n; i += 1) {
    const ch = text[i];
    if (ch === '\n') return [i, i + 1];
    if (ch === '\r') {
      return [i, i + 1 < n && text[i + 1] === '\n' ? i + 2 : i + 1];
    }
  }
  return null;
}

function splitMarkdownFrontmatter(
  markdown: string
): readonly [
  body: string,
  frontmatter: MarkdownFrontmatter | null,
  fmEnd: number,
] {
  const start = markdown.charCodeAt(0) === 0xfe_ff ? 1 : 0;
  const firstBreak = findNextLineBreak(markdown, start);
  if (!firstBreak) return [markdown, null, 0];
  const opener = markdown.slice(start, firstBreak[0]).replace(/[ \t]+$/, '');
  const format: 'toml' | 'yaml' | null =
    opener === '---' ? 'yaml' : opener === '+++' ? 'toml' : null;
  if (!format) return [markdown, null, 0];

  const contentStart = firstBreak[1];
  let pos = contentStart;
  let prevLineEnd = contentStart;
  const n = markdown.length;
  while (pos <= n) {
    const br = findNextLineBreak(markdown, pos);
    const lineEnd = br ? br[0] : n;
    if (markdown.slice(pos, lineEnd).replace(/[ \t]+$/, '') === opener) {
      const valueEnd = pos === contentStart ? contentStart : prevLineEnd;
      const fmEnd = br ? br[1] : n;
      const rawValue = markdown.slice(contentStart, valueEnd);
      const value = rawValue.includes('\r')
        ? rawValue.replace(/\r\n?/g, '\n')
        : rawValue;
      return [markdown.slice(fmEnd), { format, value }, fmEnd];
    }
    if (!br) break;
    prevLineEnd = br[0];
    pos = br[1];
  }
  return [markdown, null, 0];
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

function makeBlockSpan(
  blockIndex: number,
  startOffset: number,
  endOffset: number,
  rawText: string,
  encodedText: string
): ParsedMarkdownBlockSpan {
  return {
    blockIndex,
    encodedHash: hashSpanText(encodedText),
    endOffset,
    fidelity: 'exact',
    groupEndOffset: endOffset,
    groupStartOffset: startOffset,
    rawHash: hashSpanText(rawText),
    startOffset,
  };
}

type SourceLine = readonly [start: number, end: number, text: string];

function splitSourceLines(markdown: string, fromOffset: number): SourceLine[] {
  const lines: SourceLine[] = [];
  const n = markdown.length;
  let pos = fromOffset;
  while (pos <= n) {
    const br = findNextLineBreak(markdown, pos);
    if (!br) {
      lines.push([pos, n, markdown.slice(pos, n)]);
      break;
    }
    lines.push([pos, br[0], markdown.slice(pos, br[0])]);
    pos = br[1];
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

// Single shared CommonMark block parser powering both AST+span parsing and
// inline-span collection for placeholder extraction.
function parseBlocksWithExactSpans(
  markdown: string,
  bodyStartOffset: number,
  maxNodes?: number,
  inlineSpans?: Array<[number, number]>
): {
  readonly blockSpans: readonly ParsedMarkdownBlockSpan[];
  readonly children: Descendant[];
} {
  const lines = splitSourceLines(markdown, bodyStartOffset);
  const children: Descendant[] = [];
  const spans: ParsedMarkdownBlockSpan[] = [];
  const collectOnly = inlineSpans !== undefined;
  const blockLimit =
    maxNodes !== undefined && Number.isFinite(maxNodes) && maxNodes >= 0
      ? maxNodes
      : Number.POSITIVE_INFINITY;

  // Cursor tuple: [pos, col, vSpaces]
  const measure = (
    text: string,
    c: [number, number, number]
  ): [number, number, number] => {
    let indent = c[2];
    let col = c[1] + indent;
    let pos = c[0];
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === ' ') {
        indent += 1;
        col += 1;
        pos += 1;
      } else if (ch === '\t') {
        const w = 4 - (col % 4);
        indent += w;
        col += w;
        pos += 1;
      } else break;
    }
    return [pos, col, indent];
  };
  const consume = (
    text: string,
    c: [number, number, number],
    maxCols: number
  ) => {
    let rem = maxCols;
    if (c[2] > 0) {
      const take = Math.min(rem, c[2]);
      c[2] -= take;
      c[1] += take;
      rem -= take;
    }
    while (rem > 0 && c[0] < text.length) {
      const ch = text[c[0]];
      if (ch === ' ') {
        c[0] += 1;
        c[1] += 1;
        rem -= 1;
      } else if (ch === '\t') {
        const w = 4 - (c[1] % 4);
        c[0] += 1;
        if (w <= rem) {
          c[1] += w;
          rem -= w;
        } else {
          c[1] += rem;
          c[2] = w - rem;
          rem = 0;
        }
      } else break;
    }
  };
  const stripCols = (text: string, n: number) => {
    if (n <= 0) return text;
    const c: [number, number, number] = [0, 0, 0];
    consume(text, c, n);
    return ' '.repeat(c[2]) + text.slice(c[0]);
  };
  const pushBlock = (
    block: Descendant,
    startOffset: number,
    endOffset: number
  ) => {
    const blockIndex = children.length;
    children.push(block);
    spans.push(
      makeBlockSpan(
        blockIndex,
        startOffset,
        endOffset,
        markdown.slice(startOffset, endOffset),
        serializeSingleBlock(block)
      )
    );
  };

  // Container stack: -1 = blockquote, >= 0 = list contentCol
  const containers: number[] = [];
  // Raw leaf state: 0=none, 1=fence, 2=indented_code, 3=html
  let leafKind = 0;
  let leafDepth = 0;
  let leafChar = '';
  let leafLen = 0;
  let leafIndent = 0;
  let leafLang = '';
  let leafEndTag = '';
  let leafStart = 0;
  let leafEnd = 0;
  let leafLines: string[] = [];

  let activePara: [number, number] | null = null;
  let listItems: ElementNode[] | null = null;
  let listOrdered = false;
  let listStart = 0;
  let listEnd = 0;

  const flushList = () => {
    if (!listItems) return;
    pushBlock(
      {
        children: listItems,
        type: listOrdered ? 'numbered-list' : 'bulleted-list',
      },
      listStart,
      listEnd
    );
    listItems = null;
  };
  const flushLeaf = () => {
    if (leafKind === 0) return;
    if (!collectOnly && (leafKind === 1 || leafKind === 2)) {
      if (leafKind === 2) {
        while (leafLines.length > 0 && leafLines.at(-1) === '') leafLines.pop();
      }
      pushBlock(
        {
          children: [{ text: leafLines.join('\n') }],
          ...(leafLang ? { lang: leafLang } : {}),
          type: 'code-block',
        },
        leafStart,
        leafEnd
      );
    }
    leafKind = 0;
  };
  const htmlEnds = (text: string, from: number) =>
    leafEndTag
      ? text.slice(from).toLowerCase().includes(leafEndTag)
      : text.includes('-->', from);

  for (let i = 0; i < lines.length; i += 1) {
    if (!collectOnly && children.length > blockLimit) break;
    const [lineStart, lineEnd, lineText] = lines[i];
    const cur: [number, number, number] = [0, 0, 0];

    let matched = 0;
    for (const cc of containers) {
      const [pos, col, ind] = measure(lineText, cur);
      if (cc < 0) {
        if (ind <= 3 && pos < lineText.length && lineText[pos] === '>') {
          cur[0] = pos + 1;
          cur[1] = col + 1;
          cur[2] = 0;
          consume(lineText, cur, 1);
          matched += 1;
        } else break;
      } else if (pos >= lineText.length || ind >= cc) {
        consume(lineText, cur, cc);
        matched += 1;
      } else break;
    }

    if (leafKind !== 0) {
      if (matched < leafDepth) {
        flushLeaf();
        containers.length = matched;
        activePara = null;
      } else if (leafKind === 1) {
        const [pos, , ind] = measure(lineText, cur);
        const tail = lineText.slice(pos).trimEnd();
        if (
          ind <= 3 &&
          tail.length >= leafLen &&
          tail.startsWith(leafChar) &&
          tail.replaceAll(leafChar, '') === ''
        ) {
          leafEnd = lineEnd;
          flushLeaf();
        } else if (!collectOnly) {
          leafLines.push(stripCols(lineText, leafIndent));
          leafEnd = lineEnd;
        }
        continue;
      } else if (leafKind === 2) {
        const [pos, , ind] = measure(lineText, cur);
        if (pos >= lineText.length) {
          if (!collectOnly) leafLines.push('');
          continue;
        }
        if (ind >= 4) {
          if (!collectOnly) {
            consume(lineText, cur, 4);
            leafLines.push(' '.repeat(cur[2]) + lineText.slice(cur[0]));
            leafEnd = lineEnd;
          }
          continue;
        }
        flushLeaf();
      } else {
        if (htmlEnds(lineText, cur[0])) leafKind = 0;
        continue;
      }
    }

    if (measure(lineText, cur)[0] >= lineText.length) {
      flushList();
      containers.length = matched;
      activePara = null;
      continue;
    }
    if (matched < containers.length) {
      containers.length = matched;
      activePara = null;
    }

    while (true) {
      const [pos, col, ind] = measure(lineText, cur);
      if (pos >= lineText.length) {
        activePara = null;
        break;
      }
      if (ind >= 4 && activePara === null && !listItems) {
        leafKind = 2;
        leafDepth = containers.length;
        leafLang = '';
        leafStart = lineStart;
        leafEnd = lineEnd;
        leafLines = collectOnly
          ? []
          : [stripCols(lineText.slice(cur[0]), 4 - cur[2])];
        break;
      }
      if (ind <= 3) {
        const rest = lineText.slice(pos);
        if (rest.startsWith('>')) {
          activePara = null;
          if (!collectOnly) {
            flushList();
            if (lineText.startsWith('> ')) {
              pushBlock(
                {
                  children: parseInlineMarkdown(lineText.slice(2)),
                  type: 'blockquote',
                },
                lineStart,
                lineEnd
              );
              break;
            }
          } else {
            containers.push(-1);
            cur[0] = pos + 1;
            cur[1] = col + 1;
            cur[2] = 0;
            consume(lineText, cur, 1);
            continue;
          }
        }
        const fm = /^(`{3,}|~{3,})(.*)$/.exec(rest);
        if (fm && (!fm[1].startsWith('`') || !fm[2].includes('`'))) {
          flushList();
          activePara = null;
          leafKind = 1;
          leafDepth = containers.length;
          leafChar = fm[1][0];
          leafLen = fm[1].length;
          leafIndent = ind;
          leafLang = sanitizeCodeFenceLang(fm[2].trim());
          leafStart = lineStart;
          leafEnd = lineEnd;
          leafLines = [];
          break;
        }
        if (/^([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(rest)) {
          flushList();
          activePara = null;
          if (!collectOnly) {
            pushBlock(
              { children: [{ text: '' }], type: 'hr' },
              lineStart,
              lineEnd
            );
          }
          break;
        }
        const hm = /^(#{1,6})(?:[ \t]+|$)/.exec(rest);
        if (hm) {
          flushList();
          activePara = null;
          const cPos = pos + hm[0].length;
          if (collectOnly) {
            if (cPos < lineText.length) {
              inlineSpans.push([lineStart + cPos, lineEnd]);
            }
          } else if (cPos > pos + hm[1].length) {
            pushBlock(
              {
                children: parseInlineMarkdown(lineText.slice(cPos)),
                type: `h${hm[1].length}`,
              },
              lineStart,
              lineEnd
            );
          } else {
            pushBlock(
              { children: parseInlineMarkdown(lineText), type: 'paragraph' },
              lineStart,
              lineEnd
            );
          }
          break;
        }
        const htmlM = collectOnly
          ? /^(?:(<!--)|<(pre|script|style|textarea)(?=[\s>]|$))/iu.exec(rest)
          : null;
        if (htmlM) {
          activePara = null;
          leafEndTag = htmlM[2] ? `</${htmlM[2].toLowerCase()}>` : '';
          if (!htmlEnds(lineText, leafEndTag ? pos : pos + 2)) {
            leafKind = 3;
            leafDepth = containers.length;
          }
          break;
        }
        if (
          !collectOnly &&
          lineText.includes('|') &&
          i + 1 < lines.length &&
          isMarkdownTableSeparator(lines[i + 1][2])
        ) {
          flushList();
          activePara = null;
          const makeRow = (t: string, cellType: 'td' | 'th'): ElementNode => ({
            children: splitMarkdownTableRow(t).map((c) => ({
              children: parseInlineMarkdown(c),
              type: cellType,
            })),
            type: 'tr',
          });
          const rows: ElementNode[] = [makeRow(lineText, 'th')];
          let endOffset = lines[i + 1][1];
          i += 1;
          while (
            i + 1 < lines.length &&
            lines[i + 1][2].trim() !== '' &&
            lines[i + 1][2].includes('|')
          ) {
            i += 1;
            rows.push(makeRow(lines[i][2], 'td'));
            endOffset = lines[i][1];
          }
          pushBlock({ children: rows, type: 'table' }, lineStart, endOffset);
          break;
        }
        if (collectOnly) {
          const lm = /^(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)/.exec(rest);
          if (lm) {
            activePara = null;
            const mw = lm[0].length;
            cur[0] = pos + mw;
            cur[1] = col + mw;
            cur[2] = 0;
            const [ap, , ai] = measure(lineText, cur);
            const sp = ap >= lineText.length || ai >= 5 ? 1 : ai;
            consume(lineText, cur, sp);
            containers.push(ind + mw + sp);
            continue;
          }
        } else if (/^[-*]\s+/.test(lineText) || /^\d+\.\s+/.test(lineText)) {
          const ordered = /^\d+\.\s+/.test(lineText);
          if (listItems && listOrdered !== ordered) flushList();
          if (!listItems) {
            listItems = [];
            listOrdered = ordered;
            listStart = lineStart;
          }
          const body = lineText.replace(ordered ? /^\d+\.\s+/ : /^[-*]\s+/, '');
          const tm = !ordered ? /^\[( |x|X)\]\s+(.*)$/.exec(body) : null;
          listItems.push({
            ...(tm ? { checked: tm[1].toLowerCase() === 'x' } : {}),
            children: parseInlineMarkdown(tm ? tm[2] : body),
            type: 'li',
          });
          listEnd = lineEnd;
          activePara = null;
          break;
        }
      }

      if (collectOnly) {
        if (activePara !== null) activePara[1] = lineEnd;
        else {
          activePara = [lineStart + cur[0], lineEnd];
          inlineSpans.push(activePara);
        }
      } else {
        flushList();
        pushBlock(
          { children: parseInlineMarkdown(lineText), type: 'paragraph' },
          lineStart,
          lineEnd
        );
        activePara = [lineStart, lineEnd];
      }
      break;
    }
  }

  flushList();
  flushLeaf();

  if (!collectOnly && children.length === 0) {
    return {
      blockSpans: [
        makeBlockSpan(
          0,
          bodyStartOffset,
          markdown.length,
          markdown.slice(bodyStartOffset),
          ''
        ),
      ],
      children: [{ children: [{ text: '' }], type: 'paragraph' }],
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

const isInvalidLimit = (v: unknown): boolean =>
  typeof v !== 'number' || !Number.isFinite(v) || v < 0;

function checkByteCountLimit(
  candidateBytes: number,
  limits?: Partial<MarkdownParseLimits>,
  label = 'Markdown input size'
): MarkdownErrorDiagnostic | null {
  if (!limits || limits.maxBytes === undefined) return null;
  const { maxBytes } = limits;
  if (isInvalidLimit(maxBytes)) {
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
  return (
    checkByteCountLimit(source.length, limits) ??
    checkByteCountLimit(UTF8_ENCODER.encode(source).byteLength, limits)
  );
}

function checkParsedNodesLimits(
  nodes: readonly Descendant[],
  limits?: Partial<MarkdownParseLimits>,
  counter?: { count: number }
): MarkdownErrorDiagnostic | null {
  if (!limits) return null;
  const { maxDepth, maxNodes } = limits;
  if (maxNodes !== undefined && isInvalidLimit(maxNodes)) {
    return markdownLimitError(
      'maxNodes',
      0,
      0,
      `Invalid maxNodes limit (${String(maxNodes)}).`
    );
  }
  if (maxDepth !== undefined && isInvalidLimit(maxDepth)) {
    return markdownLimitError(
      'maxDepth',
      0,
      0,
      `Invalid maxDepth limit (${String(maxDepth)}).`
    );
  }
  if (maxNodes === undefined && maxDepth === undefined) return null;

  let count = counter?.count ?? 0;
  const stack: Array<[number, Descendant]> = [];
  for (let i = nodes.length - 1; i >= 0; i -= 1) stack.push([1, nodes[i]]);
  while (stack.length > 0) {
    const entry = stack.pop();
    if (!entry) break;
    const [depth, node] = entry;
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
    if (maxDepth !== undefined && depth > maxDepth) {
      return markdownLimitError(
        'maxDepth',
        depth,
        maxDepth,
        `Markdown depth (${depth}) exceeds maxDepth (${maxDepth}).`
      );
    }
    if (isElementNode(node) && Array.isArray(node.children)) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        stack.push([depth + 1, node.children[i]]);
      }
    }
  }
  return null;
}

function normalizeStandaloneCr(source: string): string {
  return source.includes('\r') ? source.replace(/\r(?!\n)/gu, '\n') : source;
}

function extractPlaceholdersFromBody(
  body: string,
  tag: string
): PlaceholderMatch[] {
  if (!body.includes(`<${tag}`) || !body.includes('>')) return [];
  const inlineSpans: Array<[number, number]> = [];
  parseBlocksWithExactSpans(body, 0, undefined, inlineSpans);
  const matches: PlaceholderMatch[] = [];
  for (const [start, end] of inlineSpans) {
    parseInlineMarkdown(body.slice(start, end), true, tag, start, matches);
  }
  return matches;
}

export function parseMarkdownDocument(
  markdown: string,
  options?: MarkdownParseOptions
): MarkdownDocumentParseResult {
  const res = parseMarkdownWithSpans(markdown, options);
  return res.ok
    ? { diagnostics: res.diagnostics, document: res.document, ok: true }
    : res;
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
  const [, frontmatter, frontmatterEndOffset] =
    splitMarkdownFrontmatter(normalized);
  const { blockSpans, children } = parseBlocksWithExactSpans(
    normalized,
    frontmatterEndOffset,
    options?.limits?.maxNodes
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

    const [, baseFm, baseFmEnd] = splitMarkdownFrontmatter(baseText);
    const nextFm = getMarkdownFrontmatter(projectedNext);
    const diagnostics: MarkdownWarningDiagnostic[] = [];
    let prefix = '';
    let frontmatterSpan: MarkdownTextSourceSpan | undefined;
    let hasEmittedFrontmatter = false;
    if (nextFm) {
      if (frontmatterContainsClosingFence(nextFm)) {
        if (options?.lossPolicy === 'reject') {
          return {
            diagnostics: [frontmatterOmittedDiag(nextFm, 'error')],
            ok: false,
          };
        }
        diagnostics.push(frontmatterOmittedDiag(nextFm, 'warning'));
      } else if (
        baseFm &&
        baseFm.format === nextFm.format &&
        baseFm.value === nextFm.value.replace(/\r\n?/g, '\n')
      ) {
        prefix = baseText.slice(0, baseFmEnd);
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

    type BaseEntry = readonly [
      block: Descendant,
      id: string | null,
      index: number,
      span: MarkdownTextSourceSpan,
    ];
    const baseById = new Map<string, BaseEntry>();
    const baseByIndex = new Map<number, BaseEntry>();
    const validBaseSpans: MarkdownTextSourceSpan[] = [];

    for (let i = 0; i < baseDoc.children.length; i += 1) {
      const b = baseDoc.children[i];
      const id =
        isElementNode(b) && typeof b.id === 'string' && b.id.length > 0
          ? b.id
          : null;
      const span =
        (id && Object.hasOwn(baseSpans, id) ? baseSpans[id] : undefined) ??
        (Object.hasOwn(baseSpans, String(i))
          ? baseSpans[String(i)]
          : undefined);
      if (
        span &&
        span.startOffset >= 0 &&
        span.endOffset >= span.startOffset &&
        span.endOffset <= baseText.length
      ) {
        const entry: BaseEntry = [b, id, i, span];
        if (id) baseById.set(id, entry);
        baseByIndex.set(i, entry);
        validBaseSpans.push(span);
      }
    }

    let leadingGap = '';
    if (hasEmittedFrontmatter && projectedNext.children.length > 0) {
      if (
        baseFm &&
        validBaseSpans.length > 0 &&
        validBaseSpans[0].startOffset >= baseFmEnd
      ) {
        leadingGap = baseText.slice(baseFmEnd, validBaseSpans[0].startOffset);
      } else {
        leadingGap = eol;
      }
    } else if (
      !hasEmittedFrontmatter &&
      !baseFm &&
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
      !prefix.endsWith('\r') &&
      !leadingGap.startsWith('\n') &&
      !leadingGap.startsWith('\r')
    ) {
      prefix = `${prefix}${eol}`;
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
          if (byIdx && byIdx[1] === null) matched = byIdx;
        }
      } else {
        matched = baseByIndex.get(j);
      }

      const canPreserve = Boolean(
        matched && blocksMatchForSpanReuse(matched[0], nextBlock)
      );

      if (j > 0) {
        let sep = `${eol}${eol}`;
        if (
          prevPreservedEntry &&
          canPreserve &&
          matched &&
          matched[2] === prevPreservedEntry[2] + 1 &&
          matched[3].startOffset >= prevPreservedEntry[3].endOffset
        ) {
          sep = baseText.slice(
            prevPreservedEntry[3].endOffset,
            matched[3].startOffset
          );
        }
        out += sep;
      }

      const startOffset = out.length;
      const encodedText = serializeSingleBlock(nextBlock).replaceAll('\n', eol);
      let blockText: string;
      if (canPreserve && matched) {
        blockText = baseText.slice(
          matched[3].startOffset,
          matched[3].endOffset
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
      outSpans.push(
        makeBlockSpan(j, startOffset, endOffset, blockText, encodedText)
      );
    }

    const lastBaseSpan = validBaseSpans.at(-1);
    if (
      lastBaseSpan &&
      prevPreservedEntry &&
      prevPreservedEntry[2] === baseDoc.children.length - 1 &&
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
  const fail = (r: {
    readonly diagnostics: readonly [{ readonly message: string }, ...unknown[]];
  }) => ({ message: r.diagnostics[0].message, ok: false as const });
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
      if (!parsed.ok) return fail(parsed);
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
      if (!serialized.ok) return fail(serialized);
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
      if (!serialized.ok) return fail(serialized);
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
    const frontmatterEndOffset = splitMarkdownFrontmatter(src)[2];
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

const encodeContainerKids = (kids: readonly Descendant[]): MdNode[] =>
  kids.some(
    (c) =>
      isElementNode(c) &&
      c.type !== 'link' &&
      c.type !== 'a' &&
      c.type !== 'img'
  )
    ? kids.map(encodeBlockToMdast)
    : [{ children: encodeInlineToMdast(kids), type: 'paragraph' }];

function encodeBlockToMdast(node: Descendant): MdNode {
  if (isTextNode(node)) {
    return {
      children: node.text.length > 0 ? encodeInlineToMdast([node]) : [],
      type: 'paragraph',
    };
  }
  const el = node;
  const hLvl = resolveHeadingLevel(el);
  if (hLvl !== null) {
    return {
      children: encodeInlineToMdast(el.children),
      depth: hLvl,
      type: 'heading',
    };
  }
  if (el.type === 'blockquote') {
    return { children: encodeContainerKids(el.children), type: 'blockquote' };
  }
  if (el.type === 'code-block' || el.type === 'code_block') {
    const lang =
      typeof el.lang === 'string' ? sanitizeCodeFenceLang(el.lang) : null;
    return {
      lang: lang || null,
      type: 'code',
      value: extractRawCodeText(el.children),
    };
  }
  if (el.type === 'hr') return { type: 'thematicBreak' };
  if (
    el.type === 'bulleted-list' ||
    el.type === 'ul' ||
    el.type === 'numbered-list' ||
    el.type === 'ol'
  ) {
    const ordered = el.type === 'numbered-list' || el.type === 'ol';
    const items: MdNode[] = el.children.filter(isElementNode).map((child) => ({
      ...(typeof child.checked === 'boolean' ? { checked: child.checked } : {}),
      children: encodeContainerKids(child.children),
      type: 'listItem',
    }));
    return {
      children: items,
      ordered,
      ...(ordered ? { start: 1 } : {}),
      type: 'list',
    };
  }
  if (el.type === 'table') {
    return {
      children: collectTableRows(el).map((row) => ({
        children: row.children.filter(isElementNode).map((cell) => ({
          children: encodeInlineToMdast(cell.children),
          type: 'tableCell',
        })),
        type: 'tableRow',
      })),
      type: 'table',
    };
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
  const base = {
    code: 'markdown-unsafe-content' as const,
    impact: 'lossy' as const,
    message: 'Raw HTML node in mdast was omitted for safety.',
    nodeType: 'html',
    phase: 'parse' as const,
  };
  if (state.lossPolicy === 'reject') {
    state.unsafeErrors.push({ ...base, severity: 'error' });
  } else {
    state.warnings.push({ ...base, severity: 'warning' });
  }
}

const MDAST_PHRASING_MARKS: Readonly<Record<string, InlineMarks>> = {
  delete: { strikethrough: true },
  emphasis: { italic: true },
  strong: { bold: true },
};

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
    const extraMark = MDAST_PHRASING_MARKS[node.type];
    if (extraMark) {
      out.push(
        ...decodeMdastPhrasing(node.children, { ...marks, ...extraMark }, state)
      );
    } else if (node.type === 'text' || node.type === 'inlineCode') {
      const text = typeof node.value === 'string' ? node.value : '';
      out.push(
        node.type === 'inlineCode'
          ? { ...marks, code: true, text }
          : { ...marks, text }
      );
    } else if (node.type === 'break') {
      out.push({ ...marks, text: '\n' });
    } else if (node.type === 'link') {
      const safe =
        typeof node.url === 'string' ? sanitizeInterchangeUrl(node.url) : null;
      const children = decodeMdastPhrasing(node.children, marks, state);
      if (safe) out.push({ children, type: 'link', url: safe });
      else out.push(...children);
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

function decodeMdastContainerKids(
  rawKids: readonly MdNode[] | undefined,
  state?: MdastDecodeState
): Descendant[] {
  const valid = Array.isArray(rawKids)
    ? rawKids.filter((c): c is MdNode => Boolean(c) && typeof c === 'object')
    : [];
  if (valid.length === 1 && valid[0].type === 'paragraph') {
    return decodeMdastPhrasing(valid[0].children, {}, state);
  }
  const out: Descendant[] = [];
  for (const child of valid) {
    const blk = decodeMdastBlock(child, state);
    if (blk) out.push(blk);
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
    const raw =
      typeof node.depth === 'number' && Number.isFinite(node.depth)
        ? node.depth
        : 1;
    return {
      children: decodeMdastPhrasing(node.children, {}, state),
      type: `h${Math.min(6, Math.max(1, Math.floor(raw)))}`,
    };
  }
  if (node.type === 'paragraph') {
    return {
      children: decodeMdastPhrasing(node.children, {}, state),
      type: 'paragraph',
    };
  }
  if (node.type === 'blockquote') {
    return {
      children: decodeMdastContainerKids(node.children, state),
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
    const items: ElementNode[] = (
      Array.isArray(node.children) ? node.children : []
    )
      .filter(
        (c): c is MdNode =>
          Boolean(c) && typeof c === 'object' && c.type === 'listItem'
      )
      .map((child) => ({
        ...(typeof child.checked === 'boolean'
          ? { checked: child.checked }
          : {}),
        children: decodeMdastContainerKids(child.children, state),
        type: 'li',
      }));
    return {
      children:
        items.length > 0 ? items : [{ children: [{ text: '' }], type: 'li' }],
      type: node.ordered ? 'numbered-list' : 'bulleted-list',
    };
  }
  if (node.type === 'table') {
    const rows: ElementNode[] = (
      Array.isArray(node.children) ? node.children : []
    )
      .filter(
        (r): r is MdNode =>
          Boolean(r) && typeof r === 'object' && r.type === 'tableRow'
      )
      .map((row, rIdx) => {
        const cellType = rIdx === 0 ? 'th' : 'td';
        const cells = (Array.isArray(row.children) ? row.children : [])
          .filter((c): c is MdNode => Boolean(c) && typeof c === 'object')
          .map((cell) => ({
            children: decodeMdastPhrasing(cell.children, {}, state),
            type: cellType,
          }));
        return {
          children:
            cells.length > 0
              ? cells
              : [{ children: [{ text: '' }], type: cellType }],
          type: 'tr',
        };
      });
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
  const bounds: Record<keyof MarkdownAstDecodeLimits, number> = {
    maxCharacters: DEFAULT_MDAST_MAX_CHARACTERS,
    maxDepth: DEFAULT_MDAST_MAX_DEPTH,
    maxNodes: DEFAULT_MDAST_MAX_NODES,
  };
  for (const key of ['maxNodes', 'maxDepth', 'maxCharacters'] as const) {
    const raw = limits?.[key];
    if (raw === undefined) continue;
    if (isInvalidLimit(raw)) {
      return markdownLimitError(
        key,
        0,
        0,
        `Invalid ${key} limit (${String(raw)}).`
      );
    }
    bounds[key] = Math.floor(raw);
  }
  const { maxCharacters, maxDepth, maxNodes } = bounds;
  const astErr = (
    limit: keyof MarkdownAstDecodeLimits,
    actual: number,
    max: number,
    label: string
  ) =>
    markdownLimitError(
      limit,
      actual,
      max,
      `Markdown AST ${label} (${actual}) exceeds ${limit} (${max}).`
    );

  let seenCount = 1;
  let charCount = 0;
  if (seenCount > maxNodes) {
    return astErr('maxNodes', seenCount, maxNodes, 'node count');
  }
  if (maxDepth < 1) return astErr('maxDepth', 1, maxDepth, 'depth');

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
      return astErr('maxNodes', seenCount, maxNodes, 'node count');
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
      return astErr('maxDepth', frame.depth, maxDepth, 'depth');
    }
    const node = raw as MdNode;
    for (const v of [node.value, node.url, node.alt, node.title, node.lang]) {
      if (typeof v === 'string') charCount += v.length;
    }
    if (charCount > maxCharacters) {
      return astErr(
        'maxCharacters',
        charCount,
        maxCharacters,
        'character count'
      );
    }

    if (Array.isArray(node.children) && node.children.length > 0) {
      seenCount += node.children.length;
      if (seenCount > maxNodes) {
        return astErr('maxNodes', seenCount, maxNodes, 'node count');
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
  const schemaInvalid = (message: string): MarkdownDocumentParseResult => ({
    diagnostics: [
      { code: 'markdown-schema-invalid', message, severity: 'error' },
    ],
    ok: false,
  });
  if (!ast || typeof ast !== 'object') {
    return schemaInvalid('Markdown AST root must be a non-null object.');
  }
  if ('ok' in ast && !ast.ok) {
    const failed = ast as {
      readonly diagnostics?: readonly [
        MarkdownErrorDiagnostic,
        ...MarkdownDiagnostic[],
      ];
    };
    return Array.isArray(failed.diagnostics) && failed.diagnostics.length > 0
      ? { diagnostics: failed.diagnostics, ok: false }
      : schemaInvalid('Cannot decode failed mdast encode result.');
  }
  const root: MdRoot =
    'ast' in ast && ast.ast && typeof ast.ast === 'object' ? ast.ast : ast;

  if (root.type !== 'root' || !Array.isArray(root.children)) {
    return schemaInvalid(
      'Markdown AST root must have type "root" and an array of children.'
    );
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
        const [body] = splitMarkdownFrontmatter(normalizedSource);
        const tag = (options?.tag ?? options?.tagName ?? '').trim();
        const maxNodes = options?.limits?.maxNodes;
        const maxDepth = options?.limits?.maxDepth;
        const segments: MarkdownPlaceholderSegment[] = [];
        const pushNodes = (chunk: string): MarkdownErrorDiagnostic | null => {
          const nodes = parseBlocksWithExactSpans(
            chunk,
            0,
            maxNodes !== undefined
              ? Math.max(0, maxNodes - nodeCounter.count)
              : undefined
          ).children;
          const err = checkParsedNodesLimits(
            nodes,
            options?.limits,
            nodeCounter
          );
          if (err) return err;
          segments.push({ kind: 'nodes', nodes });
          return null;
        };

        if (!tag || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(tag)) {
          const err = pushNodes(body);
          return err
            ? { diagnostics: [err], ok: false }
            : { diagnostics: [], ok: true, segments };
        }
        let cursor = 0;
        for (const [start, end, ref] of extractPlaceholdersFromBody(
          body,
          tag
        )) {
          const before = body.slice(cursor, start);
          if (before.trim().length > 0) {
            const err = pushNodes(before);
            if (err) return { diagnostics: [err], ok: false };
          }
          if (maxDepth !== undefined && maxDepth < 1) {
            return {
              diagnostics: [
                markdownLimitError(
                  'maxDepth',
                  1,
                  maxDepth,
                  `Markdown depth (1) exceeds maxDepth (${maxDepth}).`
                ),
              ],
              ok: false,
            };
          }
          nodeCounter.count += 1;
          if (maxNodes !== undefined && nodeCounter.count > maxNodes) {
            return {
              diagnostics: [
                markdownLimitError(
                  'maxNodes',
                  nodeCounter.count,
                  maxNodes,
                  `Markdown node count (${nodeCounter.count}) exceeds maxNodes (${maxNodes}).`
                ),
              ],
              ok: false,
            };
          }
          segments.push({ kind: 'placeholder', ref });
          cursor = end;
        }
        const tail = body.slice(cursor);
        if (tail.trim().length > 0 || segments.length === 0) {
          const err = pushNodes(tail);
          if (err) return { diagnostics: [err], ok: false };
        }
        return { diagnostics: [], ok: true, segments };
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
