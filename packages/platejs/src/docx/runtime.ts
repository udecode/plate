import {
  buildLeafProposedSegments,
  projectAuthoredDocument,
  readSuggestionsFromRecords,
  readSuggestionsFromValue,
  type SuggestionRecord,
} from '../authored/projection';
import {
  cloneValue,
  decodeHtmlEntities,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  type Point,
  type Range,
  type TextNode,
} from '../core';
import { TableMap } from '../features/table';
import { compileHtmlToNodes } from '../html';
import { sanitizeInterchangeUrl } from '../interchange/policy';
import {
  isCanonicalBlobUri,
  isSafeRasterDataImageUrl,
} from '../interchange/url-policy';

const HTTP_SCHEME_RE = /^https?:\/\//i;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function parseIpv4Octets(
  host: string
): readonly [number, number, number, number] | null {
  const m = IPV4_RE.exec(host);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return null;
  return [a, b, c, d];
}

function isPrivateOrSpecialIpv4(
  a: number,
  b: number,
  c: number,
  _d: number
): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function parseIpv6Groups(raw: string): number[] | null {
  if (raw.includes('%')) return null;
  const halves = raw.split('::');
  if (halves.length > 2) return null;

  const parsePart = (part: string, allowIpv4Tail: boolean): number[] | null => {
    if (part === '') return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (allowIpv4Tail && i === tokens.length - 1 && tok.includes('.')) {
        const ipv4 = parseIpv4Octets(tok);
        if (!ipv4) return null;
        out.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  if (halves.length === 1) {
    const groups = parsePart(halves[0], true);
    return groups && groups.length === 8 ? groups : null;
  }
  const left = parsePart(halves[0], false);
  const right = parsePart(halves[1], true);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function hasAuthorityCredentials(url: string): boolean {
  const schemeEnd = url.indexOf('://');
  if (schemeEnd === -1) return false;
  const authStart = schemeEnd + 3;
  let authEnd = url.length;
  for (let i = authStart; i < url.length; i += 1) {
    const ch = url[i];
    if (ch === '/' || ch === '?' || ch === '#') {
      authEnd = i;
      break;
    }
    if (ch === '@') return true;
  }
  return authEnd < authStart;
}

const BLOCKED_HOST_SUFFIXES = [
  'localhost',
  'local',
  'localdomain',
  'localdomain6',
  'internal',
  'svc',
  'home.arpa',
  'metadata.goog',
  'metadata.tencentyun.com',
  'metadata.azure.com',
  'metadata.packet.net',
] as const;

function isPrivateOrMetadataHost(rawHostname: string): boolean {
  const lower = rawHostname.toLowerCase();
  if (!lower || lower.includes('%')) return true;

  if (lower.startsWith('[') || lower.includes(':')) {
    const ipv6 = lower.replace(/^\[|\]$/g, '');
    const g = parseIpv6Groups(ipv6);
    if (!g) return true;
    // Allowlist strictly global unicast 2000::/3, minus IANA special-purpose sub-ranges.
    if ((g[0] & 0xe0_00) !== 0x20_00) return true;
    // 2001::/23 (IETF protocol assignments: Teredo 2001:0::/32, PCP 2001:1::/48,
    // Benchmarking 2001:2::/48, AMT 2001:3::/32, ORCHID 2001:10::/28, ORCHIDv2 2001:20::/28, etc.)
    if (g[0] === 0x20_01 && (g[1] & 0xfe_00) === 0x00_00) return true;
    // 2001:db8::/32 (documentation)
    if (g[0] === 0x20_01 && g[1] === 0x0d_b8) return true;
    // 2002::/16 (6to4)
    if (g[0] === 0x20_02) return true;
    // 3fff::/20 (RFC 9637 documentation)
    if (g[0] === 0x3f_ff && (g[1] & 0xf0_00) === 0x00_00) return true;
    return false;
  }

  if (lower.startsWith('.') || lower.includes('..')) return true;
  const host = lower.endsWith('.') ? lower.slice(0, -1) : lower;
  if (!host || !host.includes('.')) return true;

  for (const suffix of BLOCKED_HOST_SUFFIXES) {
    if (host === suffix || host.endsWith(`.${suffix}`)) return true;
  }

  const ipv4 = parseIpv4Octets(host);
  if (ipv4) {
    return isPrivateOrSpecialIpv4(ipv4[0], ipv4[1], ipv4[2], ipv4[3]);
  }
  return false;
}

/** Validates a DOCX navigation hyperlink URL against the canonical interchange URL policy. */
export function sanitizeDocxNavigationUrl(raw: string): string | null {
  return sanitizeInterchangeUrl(raw, 'navigation');
}

/** Validates a DOCX image URL (raster data URIs, canonical blobs, or opted-in public http(s)). */
export function sanitizeDocxImageUrl(
  raw: string,
  options?: Readonly<{ allowExternal?: boolean }>
): string | null {
  const safe = sanitizeInterchangeUrl(raw, 'image');
  if (!safe) return null;
  if (isSafeRasterDataImageUrl(safe) || isCanonicalBlobUri(safe)) {
    return safe;
  }
  if (options?.allowExternal !== true || !HTTP_SCHEME_RE.test(safe)) {
    return null;
  }
  if (hasAuthorityCredentials(safe)) return null;
  try {
    const parsed = new URL(safe);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      isPrivateOrMetadataHost(parsed.hostname)
    ) {
      return null;
    }
    return safe;
  } catch {
    return null;
  }
}

const MAX_DOCX_COL_SPAN = 1000;
const MAX_NESTED_TABLE_DEPTH = 16;

function stripIllegalXml10(value: string): string {
  let out = '';
  let last = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        i += 1;
        continue;
      }
      if (i > last) out += value.slice(last, i);
      last = i + 1;
      continue;
    }
    const illegal =
      (code >= 0xdc_00 && code <= 0xdf_ff) ||
      (code <= 0x08 && code >= 0x00) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0xff_fe ||
      code === 0xff_ff;
    if (illegal) {
      if (i > last) out += value.slice(last, i);
      last = i + 1;
    }
  }
  return last === 0 ? value : out + value.slice(last);
}

export function escapeXml(value: string): string {
  return stripIllegalXml10(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export interface DocxExportCommentSpan {
  readonly endBlock: number;
  readonly endOffset: number;
  readonly endPoint?: Point;
  readonly id: string;
  readonly startBlock: number;
  readonly startOffset: number;
  readonly startPoint?: Point;
}

export interface DocxExportImageRef {
  readonly ext: string;
  readonly mime: string;
  readonly rId: string;
  readonly target: string;
}

export interface DocxPageSectionOptions {
  readonly margins?: Readonly<{
    bottom?: number;
    left?: number;
    right?: number;
    top?: number;
  }>;
  readonly orientation?: 'landscape' | 'portrait';
  readonly pageSize?: Readonly<{
    height?: number;
    width?: number;
  }>;
}

interface DocxParsedPageSettings {
  readonly margins: Readonly<{
    bottom: number;
    left: number;
    right: number;
    top: number;
  }>;
  readonly orientation: 'landscape' | 'portrait';
  readonly preset: 'a4' | 'letter';
}

export interface DocxExportXmlOptions {
  readonly commentSpans?: readonly DocxExportCommentSpan[];
  readonly databaseSnapshots?: Readonly<Record<string, unknown>> | null;
  readonly docxEncoders?: ReadonlyMap<
    string,
    (node: ElementNode) => unknown
  > | null;
  readonly getAuthor?: (
    userId: string
  ) => { readonly name?: string } | null | undefined;
  readonly hyperlinks?: Map<string, string>;
  readonly images?: ReadonlyMap<string, DocxExportImageRef>;
  readonly onUnsupportedBlock?: (type: string, blockIndex: number) => void;
  readonly pageSection?: DocxPageSectionOptions;
  readonly projection?: 'accepted' | 'proposed' | 'review';
}

function renderRunXml(n: TextNode, text: string, deleted = false): string {
  const rPr: string[] = [];
  if (n.bold) rPr.push('<w:b/>');
  if (n.italic) rPr.push('<w:i/>');
  if (n.underline) rPr.push('<w:u w:val="single"/>');
  if (n.strikethrough) rPr.push('<w:strike/>');
  const props = rPr.length > 0 ? `<w:rPr>${rPr.join('')}</w:rPr>` : '';
  const tag = deleted ? 'w:delText' : 'w:t';
  return `<w:r>${props}<${tag} xml:space="preserve">${escapeXml(text)}</${tag}></w:r>`;
}

interface ReviewExportState {
  nextRevisionId: number;
  readonly getAuthor?: (
    userId: string
  ) => { readonly name?: string } | null | undefined;
  readonly suggestionsByPath: ReadonlyMap<string, readonly SuggestionRecord[]>;
}

function formatDocxReviewDate(createdAt: number): string {
  const ms = Number.isFinite(createdAt) && createdAt > 0 ? createdAt : 0;
  return new Date(ms).toISOString();
}

function renderReviewLeafXml(
  leaf: TextNode,
  sugs: readonly SuggestionRecord[],
  review: ReviewExportState
): string {
  const baseText = leaf.text;
  const len = baseText.length;
  const inserts: Array<{
    readonly offset: number;
    readonly sug: SuggestionRecord;
  }> = [];
  const deletes: Array<{
    readonly end: number;
    readonly start: number;
    readonly sug: SuggestionRecord;
  }> = [];

  for (const sug of sugs) {
    const start = Math.max(0, Math.min(Math.floor(sug.offset), len));
    if (sug.kind === 'insert' && sug.text.length > 0) {
      inserts.push({ offset: start, sug });
    } else if (sug.kind === 'delete' && sug.text.length > 0) {
      const end = Math.max(start, Math.min(start + sug.text.length, len));
      if (end > start) {
        deletes.push({ end, start, sug });
      }
    }
  }

  inserts.sort(
    (a, b) => a.offset - b.offset || a.sug.createdAt - b.sug.createdAt
  );
  deletes.sort((a, b) => a.start - b.start || a.end - b.end);

  const authorOf = (sug: SuggestionRecord): string =>
    review.getAuthor?.(sug.authorId)?.name?.trim() || sug.authorId || 'unknown';

  let out = '';
  let pos = 0;
  let insIdx = 0;
  let delIdx = 0;

  while (pos <= len) {
    while (insIdx < inserts.length && inserts[insIdx].offset === pos) {
      const { sug } = inserts[insIdx];
      const revId = review.nextRevisionId;
      review.nextRevisionId += 1;
      out += `<w:ins w:id="${revId}" w:author="${escapeXml(authorOf(sug))}" w:date="${escapeXml(formatDocxReviewDate(sug.createdAt))}">${renderRunXml(leaf, sug.text)}</w:ins>`;
      insIdx += 1;
    }
    if (pos === len) break;

    while (delIdx < deletes.length && deletes[delIdx].end <= pos) {
      delIdx += 1;
    }
    const activeDel = deletes[delIdx];
    const nextIns = insIdx < inserts.length ? inserts[insIdx].offset : len;

    if (activeDel && activeDel.start <= pos && pos < activeDel.end) {
      const stop = Math.min(activeDel.end, nextIns);
      const revId = review.nextRevisionId;
      review.nextRevisionId += 1;
      out += `<w:del w:id="${revId}" w:author="${escapeXml(authorOf(activeDel.sug))}" w:date="${escapeXml(formatDocxReviewDate(activeDel.sug.createdAt))}">${renderRunXml(leaf, baseText.slice(pos, stop), true)}</w:del>`;
      pos = stop;
    } else {
      const nextDelStart = activeDel ? activeDel.start : len;
      const stop = Math.min(len, nextIns, nextDelStart);
      if (stop > pos) {
        out += renderRunXml(leaf, baseText.slice(pos, stop));
        pos = stop;
      } else {
        pos += 1;
      }
    }
  }

  return out;
}

interface InlineAuthoredReview {
  readonly authorId: string;
  readonly createdAt: number;
  readonly kind: 'delete' | 'insert';
}

function readInlineAuthoredReview(
  node: Descendant
): InlineAuthoredReview | undefined {
  const raw = (node as Record<string, unknown>).authored;
  if (!Array.isArray(raw)) return undefined;
  let ins: InlineAuthoredReview | undefined;
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const { kind } = rec;
    if (kind !== 'insert' && kind !== 'delete') continue;
    const authorId =
      typeof rec.authorId === 'string' && rec.authorId.length > 0
        ? rec.authorId
        : typeof rec.author === 'string' && rec.author.length > 0
          ? rec.author
          : 'unknown';
    const createdAt =
      typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
        ? rec.createdAt
        : typeof rec.at === 'number' && Number.isFinite(rec.at)
          ? rec.at
          : typeof rec.createdAt === 'string'
            ? parseDocxReviewTimestamp(rec.createdAt)
            : 0;
    if (kind === 'delete') {
      return { authorId, createdAt, kind: 'delete' };
    }
    ins ??= { authorId, createdAt, kind: 'insert' };
  }
  return ins;
}

function renderInlineReviewRunXml(
  leaf: TextNode,
  mark: InlineAuthoredReview,
  review: ReviewExportState
): string {
  const revId = review.nextRevisionId;
  review.nextRevisionId += 1;
  const author =
    review.getAuthor?.(mark.authorId)?.name?.trim() ||
    mark.authorId ||
    'unknown';
  const dateAttr = escapeXml(formatDocxReviewDate(mark.createdAt));
  if (mark.kind === 'delete') {
    return `<w:del w:id="${revId}" w:author="${escapeXml(author)}" w:date="${dateAttr}">${renderRunXml(leaf, leaf.text, true)}</w:del>`;
  }
  return `<w:ins w:id="${revId}" w:author="${escapeXml(author)}" w:date="${dateAttr}">${renderRunXml(leaf, leaf.text)}</w:ins>`;
}

function renderDocxRunsWithReview(
  nodes: readonly Descendant[],
  parentPath: readonly number[],
  review: ReviewExportState,
  hyperlinks?: Map<string, string>,
  inheritedInline?: InlineAuthoredReview
): string {
  let out = '';
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    const curPath = [...parentPath, i];
    const inlineMark = readInlineAuthoredReview(n) ?? inheritedInline;
    if (isTextNode(n)) {
      const sugs = review.suggestionsByPath.get(curPath.join(','));
      if (sugs && sugs.length > 0) {
        out += renderReviewLeafXml(n, sugs, review);
      } else if (inlineMark) {
        out += renderInlineReviewRunXml(n, inlineMark, review);
      } else {
        out += renderRunXml(n, n.text);
      }
    } else if (isElementNode(n)) {
      if (
        n.type === 'field' &&
        typeof (n as Record<string, unknown>).value === 'string'
      ) {
        const fieldText = (n as Record<string, unknown>).value as string;
        if (fieldText.length > 0) {
          const fakeLeaf: TextNode = { text: fieldText };
          out += inlineMark
            ? renderInlineReviewRunXml(fakeLeaf, inlineMark, review)
            : renderRunXml(fakeLeaf, fieldText);
        }
      } else if (
        (n.type === 'link' || n.type === 'a') &&
        typeof n.url === 'string'
      ) {
        const rId = registerHyperlink(n.url, hyperlinks);
        const inner = renderDocxRunsWithReview(
          n.children,
          curPath,
          review,
          hyperlinks,
          inlineMark
        );
        out += rId
          ? `<w:hyperlink r:id="${rId}">${inner}</w:hyperlink>`
          : inner;
      } else {
        out += renderDocxRunsWithReview(
          n.children,
          curPath,
          review,
          hyperlinks,
          inlineMark
        );
      }
    }
  }
  return out;
}

function registerHyperlink(
  url: string,
  hyperlinks: Map<string, string> | undefined
): string | null {
  if (!hyperlinks) return null;
  const safe = sanitizeDocxNavigationUrl(url);
  if (!safe) return null;
  const existing = hyperlinks.get(safe);
  if (existing) return existing;
  const rId = `rIdLink${hyperlinks.size + 1}`;
  hyperlinks.set(safe, rId);
  return rId;
}

function renderDocxRuns(
  nodes: readonly Descendant[],
  hyperlinks?: Map<string, string>
): string {
  let out = '';
  for (const n of nodes) {
    if (isTextNode(n)) {
      out += renderRunXml(n, n.text);
    } else if (isElementNode(n)) {
      if (
        n.type === 'field' &&
        typeof (n as Record<string, unknown>).value === 'string'
      ) {
        const fieldText = (n as Record<string, unknown>).value as string;
        if (fieldText.length > 0) {
          out += renderRunXml({ text: fieldText }, fieldText);
        }
      } else if (
        (n.type === 'link' || n.type === 'a') &&
        typeof n.url === 'string'
      ) {
        const rId = registerHyperlink(n.url, hyperlinks);
        const inner = renderDocxRuns(n.children, hyperlinks);
        out += rId
          ? `<w:hyperlink r:id="${rId}">${inner}</w:hyperlink>`
          : inner;
      } else {
        out += renderDocxRuns(n.children, hyperlinks);
      }
    }
  }
  return out;
}

function renderDocxRunsWithComments(
  nodes: readonly Descendant[],
  blockIdx: number,
  commentSpans: readonly DocxExportCommentSpan[],
  hyperlinks?: Map<string, string>
): string {
  const startsAt = new Map<number, string[]>();
  const endsAt = new Map<number, string[]>();
  const collapsedAt = new Map<number, string[]>();
  const totalLen = getPlainText(nodes).length;

  for (const span of commentSpans) {
    const isCollapsedInBlock =
      span.startBlock === blockIdx &&
      span.endBlock === blockIdx &&
      Math.max(0, Math.min(span.startOffset, totalLen)) ===
        Math.max(0, Math.min(span.endOffset, totalLen));
    if (isCollapsedInBlock) {
      const off = Math.max(0, Math.min(span.startOffset, totalLen));
      const list = collapsedAt.get(off) ?? [];
      list.push(span.id);
      collapsedAt.set(off, list);
      continue;
    }
    if (span.startBlock === blockIdx) {
      const off = Math.max(0, Math.min(span.startOffset, totalLen));
      const list = startsAt.get(off) ?? [];
      list.push(span.id);
      startsAt.set(off, list);
    }
    if (span.endBlock === blockIdx) {
      const off = Math.max(0, Math.min(span.endOffset, totalLen));
      const list = endsAt.get(off) ?? [];
      list.push(span.id);
      endsAt.set(off, list);
    }
  }

  if (startsAt.size === 0 && endsAt.size === 0 && collapsedAt.size === 0) {
    return renderDocxRuns(nodes, hyperlinks);
  }

  const emittedBoundaries = new Set<number>();
  const emitBoundary = (off: number): string => {
    if (emittedBoundaries.has(off)) return '';
    emittedBoundaries.add(off);
    let chunk = '';
    const ends = endsAt.get(off);
    if (ends) {
      for (const id of ends) {
        const esc = escapeXml(id);
        chunk += `<w:commentRangeEnd w:id="${esc}"/><w:r><w:commentReference w:id="${esc}"/></w:r>`;
      }
    }
    const starts = startsAt.get(off);
    if (starts) {
      for (const id of starts) {
        chunk += `<w:commentRangeStart w:id="${escapeXml(id)}"/>`;
      }
    }
    const collapsed = collapsedAt.get(off);
    if (collapsed) {
      for (const id of collapsed) {
        const esc = escapeXml(id);
        chunk += `<w:commentRangeStart w:id="${esc}"/><w:commentRangeEnd w:id="${esc}"/><w:r><w:commentReference w:id="${esc}"/></w:r>`;
      }
    }
    return chunk;
  };

  let cursor = 0;
  const renderList = (list: readonly Descendant[]): string => {
    let out = '';
    for (const n of list) {
      if (isTextNode(n)) {
        const { text } = n;
        const startCursor = cursor;
        const endCursor = cursor + text.length;
        const cuts = new Set<number>([startCursor, endCursor]);
        for (const off of startsAt.keys()) {
          if (off >= startCursor && off <= endCursor) cuts.add(off);
        }
        for (const off of endsAt.keys()) {
          if (off >= startCursor && off <= endCursor) cuts.add(off);
        }
        for (const off of collapsedAt.keys()) {
          if (off >= startCursor && off <= endCursor) cuts.add(off);
        }
        const sorted = [...cuts].sort((a, b) => a - b);
        for (let i = 0; i < sorted.length; i += 1) {
          const pos = sorted[i];
          out += emitBoundary(pos);
          if (i + 1 < sorted.length) {
            const nextPos = sorted[i + 1];
            const slice = text.slice(pos - startCursor, nextPos - startCursor);
            if (slice.length > 0) {
              out += renderRunXml(n, slice);
            }
          }
        }
        if (text.length === 0) {
          out += renderRunXml(n, '');
        }
        cursor = endCursor;
      } else if (isElementNode(n)) {
        if (
          (n.type === 'link' || n.type === 'a') &&
          typeof n.url === 'string'
        ) {
          const rId = registerHyperlink(n.url, hyperlinks);
          const inner = renderList(n.children);
          out += rId
            ? `<w:hyperlink r:id="${rId}">${inner}</w:hyperlink>`
            : inner;
        } else {
          out += renderList(n.children);
        }
      }
    }
    return out;
  };

  let out = emitBoundary(0);
  out += renderList(nodes);
  out += emitBoundary(totalLen);
  return out;
}

interface TableParagraphSlot {
  readonly nodes: readonly Descendant[];
  readonly path: readonly number[];
  readonly textLen: number;
}

interface TableRenderContext {
  readonly blockIdx: number;
  readonly hyperlinks?: Map<string, string>;
  readonly review?: ReviewExportState;
  slotCursor: number;
  readonly slotSpans: ReadonlyMap<number, readonly DocxExportCommentSpan[]>;
}

function isPathPrefix(
  prefix: readonly number[],
  path: readonly number[]
): boolean {
  if (prefix.length > path.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (prefix[i] !== path[i]) return false;
  }
  return true;
}

function comparePaths(a: readonly number[], b: readonly number[]): number {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

function resolveInlinePointOffset(
  nodes: readonly Descendant[],
  rest: readonly number[],
  pointOffset: number
): number {
  let offsetSum = 0;
  const walk = (
    list: readonly Descendant[],
    target: readonly number[]
  ): boolean => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (target.length === 1 && i === target[0]) {
        if (isTextNode(node)) {
          offsetSum += Math.max(0, Math.min(pointOffset, node.text.length));
          return true;
        }
        if (isElementNode(node)) {
          offsetSum += Math.max(
            0,
            Math.min(pointOffset, getPlainText(node.children).length)
          );
          return true;
        }
      }
      if (target.length > 1 && i === target[0] && isElementNode(node)) {
        return walk(node.children, target.slice(1));
      }
      offsetSum += getPlainText([node]).length;
    }
    return false;
  };
  walk(nodes, rest);
  return offsetSum;
}

function collectFlatTableCellsWithPaths(
  table: ElementNode,
  tablePath: readonly number[],
  map: TableMap
): Array<{ readonly cell: ElementNode; readonly path: readonly number[] }> {
  const rows: Array<{
    readonly path: readonly number[];
    readonly row: ElementNode;
  }> = [];
  for (let i = 0; i < table.children.length; i += 1) {
    const child = table.children[i];
    if (!isElementNode(child)) continue;
    if (isDocxTableRowType(child.type)) {
      rows.push({ path: [...tablePath, i], row: child });
    } else if (
      child.type === 'tbody' ||
      child.type === 'thead' ||
      child.type === 'tfoot'
    ) {
      for (let j = 0; j < child.children.length; j += 1) {
        const sub = child.children[j];
        if (isElementNode(sub) && isDocxTableRowType(sub.type)) {
          rows.push({ path: [...tablePath, i, j], row: sub });
        }
      }
    }
  }
  if (rows.length === 0 || map.cellCount === 0) return [];
  const cellsByRow = rows.map(({ path: rowPath, row }) => {
    const rowCells: Array<{
      readonly cell: ElementNode;
      readonly path: readonly number[];
    }> = [];
    for (let k = 0; k < row.children.length; k += 1) {
      const child = row.children[k];
      if (isElementNode(child)) {
        rowCells.push({ cell: child, path: [...rowPath, k] });
      }
    }
    return rowCells;
  });
  const rowCursors = new Int32Array(rows.length);
  const cells: Array<{
    readonly cell: ElementNode;
    readonly path: readonly number[];
  }> = [];
  for (let ord = 0; ord < map.cellCount; ord += 1) {
    const r = map.cellRows[ord];
    const rowCells = cellsByRow[r];
    const idx = rowCursors[r];
    if (!rowCells || idx >= rowCells.length) break;
    rowCursors[r] = idx + 1;
    cells.push(rowCells[idx]);
  }
  return cells;
}

function collectCellBodySlots(
  children: readonly Descendant[],
  cellPath: readonly number[],
  depth: number,
  out: TableParagraphSlot[]
): void {
  if (children.length === 0) {
    out.push({ nodes: [], path: cellPath, textLen: 0 });
    return;
  }
  const hasBlockKids = children.some(
    (c) => isElementNode(c) && c.type !== 'link' && c.type !== 'a'
  );
  if (!hasBlockKids) {
    out.push({
      nodes: children,
      path: cellPath,
      textLen: getPlainText(children).length,
    });
    return;
  }
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    const childPath = [...cellPath, i];
    if (isElementNode(child) && child.type === 'table') {
      if (depth < MAX_NESTED_TABLE_DEPTH) {
        collectTableParagraphSlots(child, childPath, depth + 1, out);
      }
    } else if (isElementNode(child)) {
      out.push({
        nodes: child.children,
        path: childPath,
        textLen: getPlainText(child.children).length,
      });
    } else {
      const single = [child];
      out.push({
        nodes: single,
        path: childPath,
        textLen: getPlainText(single).length,
      });
    }
  }
}

function collectTableParagraphSlots(
  table: ElementNode,
  tablePath: readonly number[],
  depth: number,
  out: TableParagraphSlot[]
): void {
  const map = TableMap.get(table);
  const flatCells = collectFlatTableCellsWithPaths(table, tablePath, map);
  if (map.height === 0 || map.width === 0) {
    out.push({ nodes: [], path: tablePath, textLen: 0 });
    return;
  }
  for (let r = 0; r < map.height; r += 1) {
    let c = 0;
    while (c < map.width) {
      const idx = map.grid[r * map.width + c];
      if (idx < 0 || idx >= flatCells.length) {
        c += 1;
        continue;
      }
      let cs = 1;
      while (c + cs < map.width && map.grid[r * map.width + c + cs] === idx) {
        cs += 1;
      }
      if (map.cellRows[idx] === r && map.cellCols[idx] === c) {
        collectCellBodySlots(
          flatCells[idx].cell.children,
          flatCells[idx].path,
          depth,
          out
        );
      }
      c += cs;
    }
  }
}

function resolvePointToTableSlot(
  slots: readonly TableParagraphSlot[],
  point: Point,
  isEnd: boolean,
  isCollapsed: boolean
): { readonly localOffset: number; readonly slotIdx: number } {
  for (let idx = 0; idx < slots.length; idx += 1) {
    const slot = slots[idx];
    if (isPathPrefix(slot.path, point.path)) {
      const rest = point.path.slice(slot.path.length);
      const localOffset =
        rest.length === 0
          ? Math.max(0, Math.min(point.offset, slot.textLen))
          : Math.min(
              resolveInlinePointOffset(slot.nodes, rest, point.offset),
              slot.textLen
            );
      return { localOffset, slotIdx: idx };
    }
  }

  const matching: number[] = [];
  for (let idx = 0; idx < slots.length; idx += 1) {
    if (isPathPrefix(point.path, slots[idx].path)) {
      matching.push(idx);
    }
  }
  if (matching.length > 0) {
    let remaining = Math.max(0, point.offset);
    for (let m = 0; m < matching.length; m += 1) {
      const slotIdx = matching[m];
      const len = slots[slotIdx].textLen;
      const isLast = m === matching.length - 1;
      if (
        isCollapsed || isEnd
          ? remaining <= len || isLast
          : remaining < len || isLast
      ) {
        return { localOffset: Math.min(remaining, len), slotIdx };
      }
      remaining -= len;
    }
  }

  if (!isEnd) {
    for (let idx = 0; idx < slots.length; idx += 1) {
      if (comparePaths(slots[idx].path, point.path) >= 0) {
        return { localOffset: 0, slotIdx: idx };
      }
    }
    const lastIdx = slots.length - 1;
    return { localOffset: slots[lastIdx].textLen, slotIdx: lastIdx };
  }
  for (let idx = slots.length - 1; idx >= 0; idx -= 1) {
    if (comparePaths(slots[idx].path, point.path) <= 0) {
      return { localOffset: slots[idx].textLen, slotIdx: idx };
    }
  }
  return { localOffset: 0, slotIdx: 0 };
}

function resolveFlatOffsetToTableSlot(
  slots: readonly TableParagraphSlot[],
  flatOffset: number,
  isEnd: boolean,
  isCollapsed: boolean
): { readonly localOffset: number; readonly slotIdx: number } {
  const off = Math.max(0, flatOffset);
  let cursor = 0;
  for (let idx = 0; idx < slots.length; idx += 1) {
    const len = slots[idx].textLen;
    const end = cursor + len;
    const isLast = idx === slots.length - 1;
    if (isCollapsed) {
      if (off <= end || isLast) {
        return { localOffset: Math.min(off - cursor, len), slotIdx: idx };
      }
    } else if (!isEnd) {
      if (off < end || isLast) {
        return { localOffset: Math.min(off - cursor, len), slotIdx: idx };
      }
    } else if (
      (off <= end && (off > cursor || (off === 0 && cursor === 0))) ||
      isLast
    ) {
      return { localOffset: Math.min(off - cursor, len), slotIdx: idx };
    }
    cursor = end;
  }
  const lastIdx = slots.length - 1;
  return { localOffset: slots[lastIdx].textLen, slotIdx: lastIdx };
}

function buildTableSlotSpans(
  table: ElementNode,
  blockIdx: number,
  tableSpans: readonly DocxExportCommentSpan[]
): Map<number, DocxExportCommentSpan[]> {
  const slotSpans = new Map<number, DocxExportCommentSpan[]>();
  if (tableSpans.length === 0) return slotSpans;

  const slots: TableParagraphSlot[] = [];
  collectTableParagraphSlots(table, [blockIdx], 0, slots);
  if (slots.length === 0) return slotSpans;

  const pushSpan = (slotIdx: number, localSpan: DocxExportCommentSpan) => {
    let list = slotSpans.get(slotIdx);
    if (!list) {
      list = [];
      slotSpans.set(slotIdx, list);
    }
    list.push(localSpan);
  };

  for (const span of tableSpans) {
    const hasStart = span.startBlock === blockIdx;
    const hasEnd = span.endBlock === blockIdx;
    const isCollapsed =
      hasStart &&
      hasEnd &&
      (span.startPoint && span.endPoint
        ? comparePoints(span.startPoint, span.endPoint) === 0
        : span.startOffset === span.endOffset);

    let startPos = hasStart
      ? span.startPoint
        ? resolvePointToTableSlot(slots, span.startPoint, false, isCollapsed)
        : resolveFlatOffsetToTableSlot(
            slots,
            span.startOffset,
            false,
            isCollapsed
          )
      : null;
    let endPos = hasEnd
      ? isCollapsed && startPos
        ? startPos
        : span.endPoint
          ? resolvePointToTableSlot(slots, span.endPoint, true, false)
          : resolveFlatOffsetToTableSlot(slots, span.endOffset, true, false)
      : null;

    if (
      startPos &&
      endPos &&
      (endPos.slotIdx < startPos.slotIdx ||
        (endPos.slotIdx === startPos.slotIdx &&
          endPos.localOffset < startPos.localOffset))
    ) {
      if (span.startPoint && span.endPoint) {
        startPos = resolvePointToTableSlot(slots, span.endPoint, false, false);
        endPos = resolvePointToTableSlot(slots, span.startPoint, true, false);
      } else {
        const tmp = startPos;
        startPos = endPos;
        endPos = tmp;
      }
    }

    if (startPos && endPos && startPos.slotIdx === endPos.slotIdx) {
      pushSpan(startPos.slotIdx, {
        endBlock: blockIdx,
        endOffset: endPos.localOffset,
        id: span.id,
        startBlock: blockIdx,
        startOffset: startPos.localOffset,
      });
    } else {
      if (startPos) {
        pushSpan(startPos.slotIdx, {
          endBlock: -1,
          endOffset: 0,
          id: span.id,
          startBlock: blockIdx,
          startOffset: startPos.localOffset,
        });
      }
      if (endPos) {
        pushSpan(endPos.slotIdx, {
          endBlock: blockIdx,
          endOffset: endPos.localOffset,
          id: span.id,
          startBlock: -1,
          startOffset: 0,
        });
      }
    }
  }

  return slotSpans;
}

function renderDocxTableParagraphRuns(
  nodes: readonly Descendant[],
  paraPath: readonly number[],
  ctx: TableRenderContext,
  inheritedInline?: InlineAuthoredReview
): string {
  const slotIdx = ctx.slotCursor;
  ctx.slotCursor += 1;
  if (ctx.review) {
    return renderDocxRunsWithReview(
      nodes,
      paraPath,
      ctx.review,
      ctx.hyperlinks,
      inheritedInline
    );
  }
  const localSpans = ctx.slotSpans.get(slotIdx);
  if (!localSpans || localSpans.length === 0) {
    return renderDocxRuns(nodes, ctx.hyperlinks);
  }
  return renderDocxRunsWithComments(
    nodes,
    ctx.blockIdx,
    localSpans,
    ctx.hyperlinks
  );
}

function renderDocxCellBody(
  children: readonly Descendant[],
  cellPath: readonly number[],
  depth: number,
  ctx: TableRenderContext,
  inheritedInline?: InlineAuthoredReview
): string {
  if (children.length === 0) {
    const runs = renderDocxTableParagraphRuns(
      [],
      cellPath,
      ctx,
      inheritedInline
    );
    return runs.length > 0 ? `<w:p>${runs}</w:p>` : '<w:p/>';
  }
  const hasBlockKids = children.some(
    (c) => isElementNode(c) && c.type !== 'link' && c.type !== 'a'
  );
  if (!hasBlockKids) {
    return `<w:p>${renderDocxTableParagraphRuns(children, cellPath, ctx, inheritedInline)}</w:p>`;
  }
  let out = '';
  let endedWithTable = false;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    const childPath = [...cellPath, i];
    const childInline = readInlineAuthoredReview(child) ?? inheritedInline;
    if (isElementNode(child) && child.type === 'table') {
      if (depth < MAX_NESTED_TABLE_DEPTH) {
        out += renderDocxTable(child, childPath, depth + 1, ctx, childInline);
        endedWithTable = true;
      }
    } else if (
      isElementNode(child) &&
      child.type !== 'link' &&
      child.type !== 'a'
    ) {
      out += `<w:p>${renderDocxTableParagraphRuns(child.children, childPath, ctx, childInline)}</w:p>`;
      endedWithTable = false;
    } else {
      out += `<w:p>${renderDocxTableParagraphRuns([child], cellPath, ctx, childInline)}</w:p>`;
      endedWithTable = false;
    }
  }
  // OOXML requires a trailing <w:p/> after a nested <w:tbl> inside <w:tc>.
  if (endedWithTable) out += '<w:p/>';
  return out || '<w:p/>';
}

function isDocxTableRowType(type: string): boolean {
  return type === 'tr' || type === 'tableRow' || type === 'table-row';
}

function collectFlatTableRowsWithPaths(
  table: ElementNode,
  tablePath: readonly number[]
): Array<{ readonly path: readonly number[]; readonly row: ElementNode }> {
  const rows: Array<{
    readonly path: readonly number[];
    readonly row: ElementNode;
  }> = [];
  for (let i = 0; i < table.children.length; i += 1) {
    const child = table.children[i];
    if (!isElementNode(child)) continue;
    if (isDocxTableRowType(child.type)) {
      rows.push({ path: [...tablePath, i], row: child });
    } else if (
      child.type === 'tbody' ||
      child.type === 'thead' ||
      child.type === 'tfoot'
    ) {
      for (let j = 0; j < child.children.length; j += 1) {
        const sub = child.children[j];
        if (isElementNode(sub) && isDocxTableRowType(sub.type)) {
          rows.push({ path: [...tablePath, i, j], row: sub });
        }
      }
    }
  }
  return rows;
}

function renderRowRevisionPrXml(
  mark: InlineAuthoredReview | undefined,
  review: ReviewExportState | undefined
): string {
  if (!mark || !review) return '';
  const revId = review.nextRevisionId;
  review.nextRevisionId += 1;
  const author =
    review.getAuthor?.(mark.authorId)?.name?.trim() ||
    mark.authorId ||
    'unknown';
  const dateAttr = escapeXml(formatDocxReviewDate(mark.createdAt));
  const tag = mark.kind === 'delete' ? 'w:del' : 'w:ins';
  return `<w:trPr><${tag} w:id="${revId}" w:author="${escapeXml(author)}" w:date="${dateAttr}"/></w:trPr>`;
}

function renderDocxTable(
  table: ElementNode,
  tablePath: readonly number[],
  depth: number,
  ctx: TableRenderContext,
  inheritedInline?: InlineAuthoredReview
): string {
  const map = TableMap.get(table);
  const flatRows = collectFlatTableRowsWithPaths(table, tablePath);
  const flatCells = collectFlatTableCellsWithPaths(table, tablePath, map);
  const tableInline = readInlineAuthoredReview(table) ?? inheritedInline;
  const gridWidth = Math.max(1, Math.min(MAX_DOCX_COL_SPAN, map.width));
  const gridCols = Array.from(
    { length: gridWidth },
    () => '<w:gridCol w:w="2400"/>'
  ).join('');

  if (map.height === 0 || map.width === 0) {
    const runs = renderDocxTableParagraphRuns([], tablePath, ctx, tableInline);
    const pXml = runs.length > 0 ? `<w:p>${runs}</w:p>` : '<w:p/>';
    const trPr = renderRowRevisionPrXml(tableInline, ctx.review);
    return `<w:tbl><w:tblGrid>${gridCols}</w:tblGrid><w:tr>${trPr}<w:tc>${pXml}</w:tc></w:tr></w:tbl>`;
  }

  let rowsXml = '';
  for (let r = 0; r < map.height; r += 1) {
    const rowEntry = flatRows[r];
    const rowInline =
      (rowEntry ? readInlineAuthoredReview(rowEntry.row) : undefined) ??
      tableInline;
    const trPr = renderRowRevisionPrXml(rowInline, ctx.review);
    let cellsXml = '';
    let c = 0;
    while (c < map.width) {
      const idx = map.grid[r * map.width + c];
      if (idx < 0 || idx >= flatCells.length) {
        cellsXml += '<w:tc><w:p/></w:tc>';
        c += 1;
        continue;
      }
      let cs = 1;
      while (c + cs < map.width && map.grid[r * map.width + c + cs] === idx) {
        cs += 1;
      }
      const isOrigin = map.cellRows[idx] === r && map.cellCols[idx] === c;
      const rs = map.cellRowSpans[idx];
      const prParts: string[] = [];
      if (cs > 1) prParts.push(`<w:gridSpan w:val="${cs}"/>`);
      if (isOrigin) {
        if (rs > 1) prParts.push('<w:vMerge w:val="restart"/>');
        const tcPr =
          prParts.length > 0 ? `<w:tcPr>${prParts.join('')}</w:tcPr>` : '';
        const cellEntry = flatCells[idx];
        const cellInline =
          readInlineAuthoredReview(cellEntry.cell) ?? rowInline;
        cellsXml += `<w:tc>${tcPr}${renderDocxCellBody(cellEntry.cell.children, cellEntry.path, depth, ctx, cellInline)}</w:tc>`;
      } else {
        prParts.push('<w:vMerge/>');
        cellsXml += `<w:tc><w:tcPr>${prParts.join('')}</w:tcPr><w:p/></w:tc>`;
      }
      c += cs;
    }
    if (cellsXml.length === 0) cellsXml = '<w:tc><w:p/></w:tc>';
    rowsXml += `<w:tr>${trPr}${cellsXml}</w:tr>`;
  }

  return `<w:tbl><w:tblGrid>${gridCols}</w:tblGrid>${rowsXml}</w:tbl>`;
}

// Strictly O(n) linear stripper for Word HTML comments and both downlevel-hidden and downlevel-revealed conditionals.
function stripWordConditionalsLinear(raw: string): string {
  const parts: string[] = [];
  let i = 0;
  const n = raw.length;
  let noMoreGt = false;
  let noMoreCommentClose = false;
  let noMoreEndIf = false;

  while (i < n) {
    const idx = raw.indexOf('<!', i);
    if (idx === -1) {
      if (i < n) parts.push(raw.slice(i));
      break;
    }
    if (idx > i) parts.push(raw.slice(i, idx));

    if (raw.startsWith('<!--[if', idx) || raw.startsWith('<!-- [if', idx)) {
      const gt = noMoreGt ? -1 : raw.indexOf('>', idx + 4);
      if (gt === -1) noMoreGt = true;
      const commentClose = noMoreCommentClose
        ? -1
        : raw.indexOf('-->', idx + 4);
      if (commentClose === -1) noMoreCommentClose = true;

      // Downlevel-revealed conditional (`<!--[if ...]><!-->`): advance cursor without slicing remainder.
      if (gt !== -1) {
        let wsPos = gt + 1;
        while (wsPos < n) {
          const cc = raw.charCodeAt(wsPos);
          if (cc === 32 || cc === 9 || cc === 10 || cc === 13 || cc === 12) {
            wsPos += 1;
          } else {
            break;
          }
        }
        if (raw.startsWith('<!-->', wsPos)) {
          i = wsPos + 5;
          continue;
        }
      }
      if (commentClose !== -1 && gt !== -1 && commentClose + 2 === gt) {
        i = commentClose + 3;
        continue;
      }
      const endIf = noMoreEndIf ? -1 : raw.indexOf('<![endif]-->', idx + 4);
      if (endIf === -1) noMoreEndIf = true;
      if (endIf !== -1) {
        i = endIf + 12;
        continue;
      }
      i = commentClose === -1 ? n : commentClose + 3;
      continue;
    }
    if (raw.startsWith('<!--', idx)) {
      const endComment = noMoreCommentClose ? -1 : raw.indexOf('-->', idx + 4);
      if (endComment === -1) {
        noMoreCommentClose = true;
        i = n;
      } else {
        i = endComment + 3;
      }
      continue;
    }
    if (raw.startsWith('<![if', idx) || raw.startsWith('<![endif', idx)) {
      const gt = noMoreGt ? -1 : raw.indexOf('>', idx + 3);
      if (gt === -1) {
        noMoreGt = true;
        i = n;
      } else {
        i = gt + 1;
      }
      continue;
    }
    parts.push('<!');
    i = idx + 2;
  }
  return parts.join('');
}

/** Projects a document for DOCX export (`'accepted'` drops unaccepted suggestions, `'proposed'` applies them). */
export function projectDocxDocument(
  source: DocumentValue | readonly Descendant[],
  projection?: 'accepted' | 'proposed' | 'review'
): DocumentValue {
  const doc: DocumentValue = Array.isArray(source)
    ? { children: cloneValue(source) }
    : cloneValue(source as DocumentValue);

  if (projection === 'accepted' || projection === 'proposed') {
    return projectAuthoredDocument(doc, { projection }).document;
  }
  return doc;
}

function getLeafAtPath(
  children: readonly Descendant[],
  path: readonly number[]
): TextNode | null {
  let list: readonly Descendant[] = children;
  for (let i = 0; i < path.length; i += 1) {
    const idx = path[i];
    if (!Number.isSafeInteger(idx) || idx < 0 || idx >= list.length) {
      return null;
    }
    const node = list[idx];
    if (i === path.length - 1) {
      return isTextNode(node) ? node : null;
    }
    if (!isElementNode(node)) return null;
    list = node.children;
  }
  return null;
}

function comparePoints(a: Point, b: Point): number {
  const minLen = Math.min(a.path.length, b.path.length);
  for (let i = 0; i < minLen; i += 1) {
    if (a.path[i] !== b.path[i]) return a.path[i] - b.path[i];
  }
  if (a.path.length !== b.path.length) return a.path.length - b.path.length;
  return a.offset - b.offset;
}

/** Remaps a stored document range onto projected `'proposed'` offsets when suggestions exist. */
export function remapDocxRangeForProposed(
  source: DocumentValue | readonly Descendant[],
  range: Range
): Range {
  if (Array.isArray(source)) return range;
  const doc = source as DocumentValue;
  const allSugs = readSuggestionsFromValue(doc);
  if (allSugs.length === 0) return range;

  const isSamePath = (a: readonly number[], b: readonly number[]) =>
    a.length === b.length && a.every((v, idx) => v === b[idx]);

  const mapPoint = (point: Point, isEnd: boolean): Point => {
    if (!Array.isArray(point.path) || point.path.length === 0) return point;
    if (!Number.isSafeInteger(point.offset) || point.offset < 0) return point;
    const leaf = getLeafAtPath(doc.children, point.path);
    if (!leaf || point.offset > leaf.text.length) return point;
    const matching = allSugs.filter(
      (s) => s.root === undefined && isSamePath(s.path, point.path)
    );
    if (matching.length === 0) return point;
    const segments = buildLeafProposedSegments(leaf.text, matching);
    const { offset } = point;
    if (!isEnd) {
      for (const seg of segments) {
        if (seg.kind === 'base' && offset < seg.baseEnd) {
          return {
            offset: seg.propStart + Math.max(0, offset - seg.baseStart),
            path: point.path,
          };
        }
      }
      let lastEnd = 0;
      for (const seg of segments) {
        if (seg.kind === 'base' && seg.baseEnd <= offset) {
          lastEnd = seg.propEnd;
        }
      }
      return { offset: lastEnd, path: point.path };
    }
    let mapped = 0;
    for (const seg of segments) {
      if (seg.kind === 'base') {
        if (offset <= seg.baseStart) break;
        if (offset <= seg.baseEnd) {
          return {
            offset: seg.propStart + (offset - seg.baseStart),
            path: point.path,
          };
        }
        mapped = seg.propEnd;
      }
    }
    return { offset: mapped, path: point.path };
  };

  const order = comparePoints(range.anchor, range.focus);
  if (order === 0) {
    const pt = mapPoint(range.anchor, false);
    return { anchor: pt, focus: pt };
  }
  const anchorIsEnd = order > 0;
  return {
    anchor: mapPoint(range.anchor, anchorIsEnd),
    focus: mapPoint(range.focus, !anchorIsEnd),
  };
}

const SUPPORTED_DOCX_BLOCK_TYPES = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'heading',
  'p',
  'paragraph',
  'table',
]);

/**
 * Pure WordprocessingML (OOXML document.xml) exporter + Word HTML paste importer.
 * Imports acyclic Layer 4 peer `table` only.
 */
export function exportDocxXml(
  source: DocumentValue | readonly Descendant[],
  options?: DocxExportXmlOptions
): string {
  const blocks = Array.isArray(source)
    ? source
    : (source as DocumentValue).children;
  const commentSpans = options?.commentSpans ?? [];
  const hyperlinks = options?.hyperlinks;
  const images = options?.images;
  let reviewState: ReviewExportState | undefined;
  if (options?.projection === 'review') {
    const byPath = new Map<string, SuggestionRecord[]>();
    if (!Array.isArray(source)) {
      const rawSugs = readSuggestionsFromRecords(
        (source as DocumentValue).records
      );
      for (const sug of rawSugs) {
        if (sug.root && sug.root !== 'main') continue;
        const key = sug.path.join(',');
        const list = byPath.get(key);
        if (list) list.push(sug);
        else byPath.set(key, [sug]);
      }
    }
    reviewState = {
      getAuthor: options.getAuthor,
      nextRevisionId: 1,
      suggestionsByPath: byPath,
    };
  }
  const INLINE_ELEMENT_TYPES = new Set([
    'a',
    'date',
    'equation',
    'field',
    'footnote_ref',
    'footnoteReference',
    'inline_equation',
    'inlineEquation',
    'link',
    'mention',
    'smart_chip',
    'smartChip',
    'tag',
  ]);
  const isBlockContainer = (el: ElementNode): boolean =>
    el.type !== 'table' &&
    el.type !== 'image' &&
    el.type !== 'img' &&
    el.children.length > 0 &&
    el.children.some(
      (child) => isElementNode(child) && !INLINE_ELEMENT_TYPES.has(child.type)
    );
  const headingStyleFor = (el: ElementNode): string => {
    if (/^h[1-6]$/.test(el.type)) {
      return `<w:pPr><w:pStyle w:val="Heading${el.type.slice(1)}"/></w:pPr>`;
    }
    if (el.type === 'heading') {
      const raw = Number((el as Record<string, unknown>).level);
      const lvl = Number.isFinite(raw)
        ? Math.min(6, Math.max(1, Math.floor(raw)))
        : 1;
      return `<w:pPr><w:pStyle w:val="Heading${lvl}"/></w:pPr>`;
    }
    return '';
  };

  const renderDocxDatabaseSnapshot = (snapshot: unknown): string | null => {
    if (!snapshot || typeof snapshot !== 'object') return null;
    const snap = snapshot as {
      readonly properties?: ReadonlyArray<{
        readonly id?: string;
        readonly name?: string;
        readonly options?: ReadonlyArray<{
          readonly id?: string;
          readonly name?: string;
        }>;
        readonly type?: string;
      }>;
      readonly rows?: ReadonlyArray<{
        readonly cells?: Readonly<Record<string, unknown>>;
        readonly title?: string | null;
      }>;
    };
    const rows = Array.isArray(snap.rows) ? snap.rows : [];
    const propList = (
      Array.isArray(snap.properties) ? snap.properties : []
    ).flatMap((p) =>
      p && typeof p.id === 'string' && p.type !== 'title'
        ? [{ ...p, id: p.id }]
        : []
    );
    const headers = [
      'Title',
      ...propList.map((p) =>
        typeof p.name === 'string' && p.name ? p.name : p.id
      ),
    ];
    const formatCell = (
      raw: unknown,
      prop?: (typeof propList)[number]
    ): string => {
      if (raw === null || raw === undefined) return '';
      if (typeof raw === 'string') {
        const opt = prop?.options?.find(
          (o: { readonly id?: string; readonly name?: string }) => o.id === raw
        );
        return opt?.name ?? raw;
      }
      if (typeof raw === 'number' || typeof raw === 'boolean') {
        return String(raw);
      }
      if (Array.isArray(raw)) {
        return raw.map((item) => formatCell(item, prop)).join(', ');
      }
      if (
        typeof raw === 'object' &&
        'label' in raw &&
        typeof (raw as { label?: unknown }).label === 'string'
      ) {
        return (raw as { label: string }).label;
      }
      return JSON.stringify(raw);
    };
    const gridCols = headers.map(() => '<w:gridCol w:w="2400"/>').join('');
    const headerCells = headers
      .map(
        (h) =>
          `<w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${escapeXml(h)}</w:t></w:r></w:p></w:tc>`
      )
      .join('');
    const bodyRows = rows
      .map((row) => {
        const values = [
          row.title ?? '',
          ...propList.map((prop) => formatCell(row.cells?.[prop.id], prop)),
        ];
        const cellsXml = values
          .map(
            (v) =>
              `<w:tc><w:p><w:r><w:t xml:space="preserve">${escapeXml(v)}</w:t></w:r></w:p></w:tc>`
          )
          .join('');
        return `<w:tr>${cellsXml}</w:tr>`;
      })
      .join('');
    return `<w:tbl><w:tblGrid>${gridCols}</w:tblGrid><w:tr>${headerCells}</w:tr>${bodyRows}</w:tbl>`;
  };

  let imageSeq = 0;
  let body = '';
  const emitBlock = (
    block: Descendant,
    path: readonly number[],
    topIndex: number,
    inheritedInline?: InlineAuthoredReview
  ): void => {
    if (isElementNode(block) && block.type === 'table') {
      const tableSpans = commentSpans.filter(
        (s) => s.startBlock === topIndex || s.endBlock === topIndex
      );
      body += renderDocxTable(
        block,
        path,
        0,
        {
          blockIdx: topIndex,
          hyperlinks,
          ...(reviewState ? { review: reviewState } : {}),
          slotCursor: 0,
          slotSpans: buildTableSlotSpans(block, topIndex, tableSpans),
        },
        inheritedInline
      );
      return;
    }
    const renderCustomDocxBlocks = (encoded: unknown): string | null => {
      if (!encoded) return null;
      const list = Array.isArray(encoded) ? encoded : [encoded];
      const renderInlineNode = (item: unknown): string => {
        if (!item || typeof item !== 'object') return '';
        const rec = item as Record<string, unknown>;
        if (rec.kind === 'text' && typeof rec.text === 'string') {
          return renderRunXml(
            {
              ...(rec.bold ? { bold: true } : {}),
              ...(rec.italic ? { italic: true } : {}),
              ...(rec.strikethrough ? { strikethrough: true } : {}),
              ...(rec.underline ? { underline: true } : {}),
              text: rec.text,
            },
            rec.text
          );
        }
        if (rec.kind === 'link' && typeof rec.url === 'string') {
          const inner = Array.isArray(rec.children)
            ? rec.children.map(renderInlineNode).join('')
            : '';
          if (hyperlinks) {
            let rId = hyperlinks.get(rec.url);
            if (!rId) {
              rId = `rIdLink${hyperlinks.size + 1}`;
              hyperlinks.set(rec.url, rId);
            }
            return `<w:hyperlink r:id="${escapeXml(rId)}">${inner}</w:hyperlink>`;
          }
          return inner;
        }
        return '';
      };
      const renderOne = (item: unknown): string => {
        if (!item || typeof item !== 'object') return '';
        const rec = item as Record<string, unknown>;
        if (rec.kind === 'paragraph') {
          const styleXml =
            typeof rec.style === 'string' && rec.style.length > 0
              ? `<w:pPr><w:pStyle w:val="${escapeXml(rec.style)}"/></w:pPr>`
              : '';
          const runs = Array.isArray(rec.children)
            ? rec.children.map(renderInlineNode).join('')
            : '';
          return `<w:p>${styleXml}${runs}</w:p>`;
        }
        if (rec.kind === 'table' && Array.isArray(rec.rows)) {
          const tblPr =
            '<w:tblPr><w:tblBorders>' +
            '<w:top w:val="single" w:sz="4" w:space="0" w:color="D0D7DE"/>' +
            '<w:left w:val="single" w:sz="4" w:space="0" w:color="D0D7DE"/>' +
            '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="D0D7DE"/>' +
            '<w:right w:val="single" w:sz="4" w:space="0" w:color="D0D7DE"/>' +
            '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="D0D7DE"/>' +
            '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="D0D7DE"/>' +
            '</w:tblBorders></w:tblPr>';
          const rowsXml = rec.rows
            .map((row) => {
              if (!row || typeof row !== 'object') return '';
              const rowRec = row as {
                readonly cells?: readonly unknown[];
                readonly header?: boolean;
              };
              const trPr = rowRec.header
                ? '<w:trPr><w:tblHeader/></w:trPr>'
                : '';
              const cellsXml = Array.isArray(rowRec.cells)
                ? rowRec.cells
                    .map((cell) => {
                      const cellChildren =
                        cell &&
                        typeof cell === 'object' &&
                        Array.isArray((cell as { children?: unknown }).children)
                          ? (cell as { children: unknown[] }).children
                              .map(renderOne)
                              .join('')
                          : '<w:p/>';
                      return `<w:tc>${cellChildren || '<w:p/>'}</w:tc>`;
                    })
                    .join('')
                : '';
              return `<w:tr>${trPr}${cellsXml}</w:tr>`;
            })
            .join('');
          return `<w:tbl>${tblPr}${rowsXml}</w:tbl>`;
        }
        return '';
      };
      const rendered = list.map(renderOne).join('');
      return rendered.length > 0 ? rendered : null;
    };

    const customEncoder = isElementNode(block)
      ? options?.docxEncoders?.get(block.type)
      : undefined;
    if (customEncoder && isElementNode(block)) {
      const encoded = customEncoder(block);
      const rendered = renderCustomDocxBlocks(encoded);
      if (rendered !== null) {
        body += rendered;
        return;
      }
    }
    if (isElementNode(block) && block.type === 'database') {
      const databaseId =
        typeof (block as Record<string, unknown>).databaseId === 'string'
          ? ((block as Record<string, unknown>).databaseId as string)
          : '';
      const snap =
        databaseId && options?.databaseSnapshots
          ? options.databaseSnapshots[databaseId]
          : undefined;
      const rendered = snap ? renderDocxDatabaseSnapshot(snap) : null;
      if (rendered) {
        body += rendered;
      } else {
        options?.onUnsupportedBlock?.(block.type, topIndex);
        body += `<w:p>${renderDocxRuns(block.children, hyperlinks)}</w:p>`;
      }
    } else if (
      isElementNode(block) &&
      (block.type === 'image' || block.type === 'img')
    ) {
      const rec = block as Record<string, unknown>;
      const rawUrl =
        typeof rec.url === 'string'
          ? rec.url
          : typeof rec.src === 'string'
            ? rec.src
            : '';
      const imgRef = rawUrl ? images?.get(rawUrl) : undefined;
      if (imgRef) {
        imageSeq += 1;
        const alt =
          typeof rec.alt === 'string' && rec.alt.length > 0 ? rec.alt : '';
        const descrAttr = alt ? ` descr="${escapeXml(alt)}"` : '';
        body +=
          `<w:p><w:r><w:drawing>` +
          `<wp:inline distT="0" distB="0" distL="0" distR="0">` +
          `<wp:extent cx="914400" cy="914400"/>` +
          `<wp:docPr id="${imageSeq}" name="Image ${imageSeq}"${descrAttr}/>` +
          `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
          `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
          `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
          `<pic:nvPicPr><pic:cNvPr id="${imageSeq}" name="Image ${imageSeq}"${descrAttr}/><pic:cNvPicPr/></pic:nvPicPr>` +
          `<pic:blipFill><a:blip r:embed="${escapeXml(imgRef.rId)}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
          `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
          `</pic:pic></a:graphicData></a:graphic></wp:inline>` +
          `</w:drawing></w:r></w:p>`;
      } else {
        body += `<w:p>${renderDocxRuns(block.children, hyperlinks)}</w:p>`;
      }
    } else if (isElementNode(block)) {
      if (!SUPPORTED_DOCX_BLOCK_TYPES.has(block.type)) {
        options?.onUnsupportedBlock?.(block.type, topIndex);
      }
      const nextInline = readInlineAuthoredReview(block) ?? inheritedInline;
      if (isBlockContainer(block)) {
        for (let i = 0; i < block.children.length; i += 1) {
          emitBlock(block.children[i], [...path, i], topIndex, nextInline);
        }
        return;
      }
      const style = headingStyleFor(block);
      const runs = reviewState
        ? renderDocxRunsWithReview(
            block.children,
            path,
            reviewState,
            hyperlinks,
            nextInline
          )
        : commentSpans.length > 0 && path.length === 1
          ? renderDocxRunsWithComments(
              block.children,
              topIndex,
              commentSpans,
              hyperlinks
            )
          : renderDocxRuns(block.children, hyperlinks);
      body += `<w:p>${style}${runs}</w:p>`;
    } else {
      body += `<w:p><w:r><w:t>${escapeXml(getPlainText([block]))}</w:t></w:r></w:p>`;
    }
  };
  for (let blockIdx = 0; blockIdx < blocks.length; blockIdx += 1) {
    emitBlock(blocks[blockIdx], [blockIdx], blockIdx);
  }
  const sectPrXml = renderDocxSectPrXml(options?.pageSection);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body}${sectPrXml}</w:body></w:document>`;
}

function renderDocxSectPrXml(section?: DocxPageSectionOptions): string {
  if (!section) return '';
  const parts: string[] = [];
  if (section.pageSize || section.orientation) {
    const rawW = section.pageSize?.width ?? 12_240;
    const rawH = section.pageSize?.height ?? 15_840;
    const isLandscape = section.orientation === 'landscape';
    const w = Math.round(
      isLandscape ? Math.max(rawW, rawH) : Math.min(rawW, rawH)
    );
    const h = Math.round(
      isLandscape ? Math.min(rawW, rawH) : Math.max(rawW, rawH)
    );
    parts.push(
      `<w:pgSz w:w="${w}" w:h="${h}"${isLandscape ? ' w:orient="landscape"' : ''}/>`
    );
  }
  if (section.margins) {
    const attrs: string[] = [];
    if (section.margins.top !== undefined) {
      attrs.push(`w:top="${Math.round(section.margins.top)}"`);
    }
    if (section.margins.right !== undefined) {
      attrs.push(`w:right="${Math.round(section.margins.right)}"`);
    }
    if (section.margins.bottom !== undefined) {
      attrs.push(`w:bottom="${Math.round(section.margins.bottom)}"`);
    }
    if (section.margins.left !== undefined) {
      attrs.push(`w:left="${Math.round(section.margins.left)}"`);
    }
    if (attrs.length > 0) {
      parts.push(`<w:pgMar ${attrs.join(' ')}/>`);
    }
  }
  return parts.length > 0 ? `<w:sectPr>${parts.join('')}</w:sectPr>` : '';
}

export interface DocxXmlImportLimits {
  readonly maxXmlDepth?: number;
  readonly maxXmlNodes?: number;
}

interface DocxImportLossyEvent {
  readonly action?: 'dropped' | 'replaced' | 'unwrapped';
  readonly feature: string;
  readonly kind: 'property-dropped' | 'unsupported-content';
  readonly message: string;
}

export interface DocxImportXmlContext {
  readonly images?: ReadonlyMap<string, string>;
  readonly links?: ReadonlyMap<string, string>;
  readonly omittedImages?: ReadonlySet<string>;
  readonly onLossy?: (event: DocxImportLossyEvent) => void;
  readonly preserveSuggestions?: boolean;
}

export type DocxXmlImportResult =
  | Readonly<{
      commentRanges: ReadonlyMap<string, Range>;
      ok: true;
      pageSettings?: DocxParsedPageSettings;
      suggestions?: Readonly<Record<string, SuggestionRecord>>;
      value: Descendant[];
    }>
  | Readonly<{
      actual: number;
      code: 'limit-exceeded';
      limit: 'maxXmlDepth' | 'maxXmlNodes';
      maximum: number;
      message: string;
      ok: false;
    }>
  | Readonly<{
      code: 'decode-failed' | 'invalid-package';
      message: string;
      ok: false;
    }>;

export interface XmlNode {
  readonly attrs: Record<string, string>;
  readonly children: Array<XmlNode | string>;
  readonly name: string;
  readonly qName?: string;
}

function emptyXmlAttrs(): Record<string, string> {
  return Object.create(null) as Record<string, string>;
}

function localXmlName(qName: string): string {
  const colon = qName.indexOf(':');
  return colon === -1 ? qName : qName.slice(colon + 1);
}

function parseXmlAttrs(rawAttrs: string): Record<string, string> {
  const attrs = emptyXmlAttrs();
  const n = rawAttrs.length;
  let i = 0;
  while (i < n) {
    while (i < n && rawAttrs.charCodeAt(i) <= 32) i += 1;
    if (i >= n) break;
    const nameStart = i;
    while (i < n && rawAttrs.charCodeAt(i) > 32 && rawAttrs[i] !== '=') i += 1;
    const rawName = rawAttrs.slice(nameStart, i);
    while (i < n && rawAttrs.charCodeAt(i) <= 32) i += 1;
    if (i >= n || rawAttrs[i] !== '=') continue;
    i += 1;
    while (i < n && rawAttrs.charCodeAt(i) <= 32) i += 1;
    if (i >= n) break;
    const quote = rawAttrs[i];
    if (quote !== '"' && quote !== "'") {
      while (i < n && rawAttrs.charCodeAt(i) > 32) i += 1;
      continue;
    }
    i += 1;
    const valStart = i;
    const valEnd = rawAttrs.indexOf(quote, valStart);
    if (valEnd === -1) break;
    const value = decodeHtmlEntities(rawAttrs.slice(valStart, valEnd));
    attrs[rawName] = value;
    const local = localXmlName(rawName);
    if (local !== rawName && !Object.hasOwn(attrs, local)) {
      attrs[local] = value;
    }
    i = valEnd + 1;
  }
  return attrs;
}

function findUnquotedTagEnd(xml: string, fromIndex: number): number {
  const n = xml.length;
  let quote = '';
  for (let pos = fromIndex; pos < n; pos += 1) {
    const ch = xml[pos];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return pos;
    }
  }
  return -1;
}

export function parseBoundedXml(
  xml: string,
  maxDepth: number,
  maxNodes: number
):
  | { readonly ok: true; readonly root: XmlNode }
  | {
      readonly actual: number;
      readonly code: 'limit-exceeded';
      readonly limit: 'maxXmlDepth' | 'maxXmlNodes';
      readonly maximum: number;
      readonly message: string;
      readonly ok: false;
    }
  | {
      readonly code: 'decode-failed';
      readonly message: string;
      readonly ok: false;
    } {
  const rootContainer: XmlNode = {
    attrs: emptyXmlAttrs(),
    children: [],
    name: '#root',
    qName: '#root',
  };
  const stack: XmlNode[] = [rootContainer];
  const n = xml.length;
  let i = 0;
  let nodeCount = 0;

  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      if (i < n) {
        const text = decodeHtmlEntities(xml.slice(i));
        if (text.length > 0) stack.at(-1)?.children.push(text);
      }
      break;
    }
    if (lt > i) {
      const text = decodeHtmlEntities(xml.slice(i, lt));
      if (text.length > 0) stack.at(-1)?.children.push(text);
    }

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) {
        return {
          code: 'decode-failed',
          message: 'Unterminated XML comment in DOCX part.',
          ok: false,
        };
      }
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) {
        return {
          code: 'decode-failed',
          message: 'Unterminated XML CDATA section in DOCX part.',
          ok: false,
        };
      }
      stack.at(-1)?.children.push(xml.slice(lt + 9, end));
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) {
        return {
          code: 'decode-failed',
          message: 'Unterminated XML processing instruction in DOCX part.',
          ok: false,
        };
      }
      i = end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const declHead = xml.slice(lt, lt + 9).toUpperCase();
      if (declHead.startsWith('<!DOCTYPE') || declHead.startsWith('<!ENTITY')) {
        return {
          code: 'decode-failed',
          message: 'Forbidden XML DOCTYPE/ENTITY declaration in DOCX part.',
          ok: false,
        };
      }
      return {
        code: 'decode-failed',
        message: 'Unsupported XML declaration in DOCX part.',
        ok: false,
      };
    }

    const gt = findUnquotedTagEnd(xml, lt + 1);
    if (gt === -1) {
      return {
        code: 'decode-failed',
        message: 'Unterminated XML tag in DOCX part.',
        ok: false,
      };
    }

    if (xml[lt + 1] === '/') {
      const rawCloseName = xml.slice(lt + 2, gt).trim();
      const top = stack.at(-1);
      if (stack.length <= 1 || !top || top.qName !== rawCloseName) {
        return {
          code: 'decode-failed',
          message: `Mismatched XML closing tag "</${rawCloseName}>" in DOCX part.`,
          ok: false,
        };
      }
      stack.pop();
      i = gt + 1;
      continue;
    }

    let trimEnd = gt;
    while (trimEnd > lt + 1 && xml.charCodeAt(trimEnd - 1) <= 32) {
      trimEnd -= 1;
    }
    const selfClosing = trimEnd > lt + 1 && xml[trimEnd - 1] === '/';
    const inner = xml.slice(lt + 1, selfClosing ? trimEnd - 1 : trimEnd).trim();
    if (inner.length === 0) {
      return {
        code: 'decode-failed',
        message: 'Empty XML tag in DOCX part.',
        ok: false,
      };
    }

    let spaceIdx = -1;
    for (let k = 0; k < inner.length; k += 1) {
      if (inner.charCodeAt(k) <= 32) {
        spaceIdx = k;
        break;
      }
    }
    const rawTagName = spaceIdx === -1 ? inner : inner.slice(0, spaceIdx);
    const rawAttrs = spaceIdx === -1 ? '' : inner.slice(spaceIdx + 1);
    const name = localXmlName(rawTagName);

    nodeCount += 1;
    if (nodeCount > maxNodes) {
      return {
        actual: nodeCount,
        code: 'limit-exceeded',
        limit: 'maxXmlNodes',
        maximum: maxNodes,
        message: `DOCX XML node count (${nodeCount}) exceeds maxXmlNodes (${maxNodes}).`,
        ok: false,
      };
    }

    // rootContainer occupies stack[0], so the document root element is depth 1.
    const nextDepth = stack.length;
    if (nextDepth > maxDepth) {
      return {
        actual: nextDepth,
        code: 'limit-exceeded',
        limit: 'maxXmlDepth',
        maximum: maxDepth,
        message: `DOCX XML nesting depth (${nextDepth}) exceeds maxXmlDepth (${maxDepth}).`,
        ok: false,
      };
    }

    const node: XmlNode = {
      attrs: rawAttrs ? parseXmlAttrs(rawAttrs) : emptyXmlAttrs(),
      children: [],
      name,
      qName: rawTagName,
    };
    stack.at(-1)?.children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
    i = gt + 1;
  }

  if (stack.length !== 1) {
    return {
      code: 'decode-failed',
      message: `Unclosed XML element "<${stack.at(-1)?.qName ?? stack.at(-1)?.name ?? 'unknown'}>" in DOCX part.`,
      ok: false,
    };
  }

  const rootEl = rootContainer.children.find(
    (child): child is XmlNode => typeof child !== 'string'
  );
  if (!rootEl) {
    return {
      code: 'decode-failed',
      message: 'DOCX XML part contains no root element.',
      ok: false,
    };
  }
  return { ok: true, root: rootEl };
}

function findChildEl(parent: XmlNode, name: string): XmlNode | undefined {
  for (const child of parent.children) {
    if (typeof child !== 'string' && child.name === name) return child;
  }
  return undefined;
}

function collectXmlText(node: XmlNode): string {
  let out = '';
  for (const child of node.children) {
    if (typeof child === 'string') out += child;
    else out += collectXmlText(child);
  }
  return out;
}

function findDescendantEl(node: XmlNode, name: string): XmlNode | undefined {
  for (const child of node.children) {
    if (typeof child === 'string') continue;
    if (child.name === name) return child;
    const nested = findDescendantEl(child, name);
    if (nested) return nested;
  }
  return undefined;
}

function isEnabledWordToggle(el: XmlNode | undefined): boolean {
  if (!el) return false;
  const val = el.attrs['w:val'] ?? el.attrs.val;
  return val !== '0' && val !== 'false' && val !== 'none';
}

const SUPPORTED_RUN_PROPS = new Set([
  'b',
  'bCs',
  'i',
  'iCs',
  'lang',
  'noProof',
  'rStyle',
  'strike',
  'u',
]);

const HARMLESS_RUN_CHILDREN = new Set(['lastRenderedPageBreak', 'rPr']);

const HARMLESS_TABLE_CHILDREN = new Set([
  'bookmarkEnd',
  'bookmarkStart',
  'commentRangeEnd',
  'commentRangeStart',
  'permEnd',
  'permStart',
  'proofErr',
  'tblGrid',
  'tblPr',
]);

const HARMLESS_ROW_CHILDREN = new Set([
  'bookmarkEnd',
  'bookmarkStart',
  'commentRangeEnd',
  'commentRangeStart',
  'permEnd',
  'permStart',
  'proofErr',
  'tblPrEx',
  'trPr',
]);

const HARMLESS_CELL_CHILDREN = new Set([
  'bookmarkEnd',
  'bookmarkStart',
  'commentRangeEnd',
  'commentRangeStart',
  'permEnd',
  'permStart',
  'proofErr',
  'tcPr',
]);

const HARMLESS_PARAGRAPH_CHILDREN = new Set([
  'bookmarkEnd',
  'bookmarkStart',
  'commentRangeEnd',
  'commentRangeStart',
  'permEnd',
  'permStart',
  'pPr',
  'proofErr',
]);

const HARMLESS_BODY_CHILDREN = new Set([
  'bookmarkEnd',
  'bookmarkStart',
  'commentRangeEnd',
  'commentRangeStart',
  'proofErr',
  'sectPr',
]);

function parseWordRun(
  runEl: XmlNode,
  context?: DocxImportXmlContext,
  onCommentRef?: (id: string) => void
): Descendant[] {
  const rPr = findChildEl(runEl, 'rPr');
  if (rPr && context?.onLossy) {
    for (const prop of rPr.children) {
      if (typeof prop !== 'string' && !SUPPORTED_RUN_PROPS.has(prop.name)) {
        context.onLossy({
          feature: prop.name,
          kind: 'property-dropped',
          message: `Dropped unsupported Word run property <w:${prop.name}>.`,
        });
      }
    }
  }
  const bold = rPr ? isEnabledWordToggle(findChildEl(rPr, 'b')) : false;
  const italic = rPr ? isEnabledWordToggle(findChildEl(rPr, 'i')) : false;
  const underline = rPr ? isEnabledWordToggle(findChildEl(rPr, 'u')) : false;
  const strikethrough = rPr
    ? isEnabledWordToggle(findChildEl(rPr, 'strike'))
    : false;

  const out: Descendant[] = [];
  let text = '';
  const flushText = () => {
    if (text.length === 0) return;
    const leaf: TextNode = {
      ...(bold ? { bold: true } : {}),
      ...(italic ? { italic: true } : {}),
      ...(strikethrough ? { strikethrough: true } : {}),
      text,
      ...(underline ? { underline: true } : {}),
    };
    out.push(leaf);
    text = '';
  };

  for (const child of runEl.children) {
    if (typeof child === 'string') continue;
    if (child.name === 't' || child.name === 'delText') {
      text += collectXmlText(child);
    } else if (child.name === 'tab') {
      text += '\t';
    } else if (child.name === 'br' || child.name === 'cr') {
      text += '\n';
    } else if (child.name === 'commentReference') {
      const commentId = child.attrs['w:id'] ?? child.attrs.id;
      if (commentId) onCommentRef?.(commentId);
    } else if (child.name === 'drawing' || child.name === 'pict') {
      const blip = findDescendantEl(child, 'blip');
      const imgData = blip ? undefined : findDescendantEl(child, 'imagedata');
      const rId =
        blip?.attrs['r:embed'] ??
        blip?.attrs.embed ??
        blip?.attrs['r:link'] ??
        blip?.attrs.link ??
        imgData?.attrs['r:id'] ??
        imgData?.attrs.id ??
        imgData?.attrs['o:relid'] ??
        imgData?.attrs.relid;
      const src = rId ? context?.images?.get(rId) : undefined;
      if (src) {
        const docPr = findDescendantEl(child, 'docPr');
        const alt = docPr?.attrs.descr || docPr?.attrs.name;
        flushText();
        out.push({
          ...(alt ? { alt } : {}),
          children: [{ text: '' }],
          type: 'image',
          url: src,
        });
      } else if (!rId || !context?.omittedImages?.has(rId)) {
        context?.onLossy?.({
          action: 'dropped',
          feature: child.name,
          kind: 'unsupported-content',
          message: `Dropped unsupported Word run element <w:${child.name}>.`,
        });
      }
    } else if (!HARMLESS_RUN_CHILDREN.has(child.name)) {
      context?.onLossy?.({
        action: 'dropped',
        feature: child.name,
        kind: 'unsupported-content',
        message: `Dropped unsupported Word run element <${child.qName ?? child.name}>.`,
      });
    }
  }
  flushText();
  return out;
}

interface CommentTracker {
  readonly blockPath: readonly number[];
  readonly endPoints: Map<string, Point>;
  readonly refPoints: Map<string, Point>;
  readonly startPoints: Map<string, Point>;
}

interface CommentStreamState {
  readonly endPoints: Map<string, Point>;
  lastEndPoint: Point | null;
  readonly pendingEnds: Set<string>;
  readonly pendingStarts: Set<string>;
  readonly refPoints: Map<string, Point>;
  readonly startPoints: Map<string, Point>;
}

function deepestFirstLeafPoint(
  nodes: readonly Descendant[],
  basePath: readonly number[]
): Point {
  if (nodes.length === 0) {
    return { offset: 0, path: [...basePath, 0] };
  }
  const first = nodes[0];
  if (isTextNode(first)) {
    return { offset: 0, path: [...basePath, 0] };
  }
  if (isElementNode(first)) {
    return deepestFirstLeafPoint(first.children, [...basePath, 0]);
  }
  return { offset: 0, path: [...basePath, 0] };
}

function deepestLastLeafPoint(
  nodes: readonly Descendant[],
  basePath: readonly number[]
): Point {
  if (nodes.length === 0) {
    return { offset: 0, path: [...basePath, 0] };
  }
  const lastIdx = nodes.length - 1;
  const last = nodes[lastIdx];
  if (isTextNode(last)) {
    return { offset: last.text.length, path: [...basePath, lastIdx] };
  }
  if (isElementNode(last)) {
    return deepestLastLeafPoint(last.children, [...basePath, lastIdx]);
  }
  return { offset: 0, path: [...basePath, lastIdx] };
}

function recordParagraphInStream(
  stream: CommentStreamState | undefined,
  paragraph: ElementNode,
  blockPath: readonly number[]
): void {
  if (!stream) return;
  const firstPt = deepestFirstLeafPoint(paragraph.children, blockPath);
  const lastPt = deepestLastLeafPoint(paragraph.children, blockPath);
  if (stream.pendingStarts.size > 0) {
    for (const id of stream.pendingStarts) {
      if (!stream.startPoints.has(id)) {
        stream.startPoints.set(id, firstPt);
      }
    }
    stream.pendingStarts.clear();
  }
  if (stream.pendingEnds.size > 0) {
    for (const id of stream.pendingEnds) {
      stream.endPoints.set(id, firstPt);
    }
    stream.pendingEnds.clear();
  }
  stream.lastEndPoint = lastPt;
}

function handleContainerCommentMarker(
  el: XmlNode,
  stream: CommentStreamState | undefined
): boolean {
  if (!stream) return false;
  if (el.name === 'commentRangeStart') {
    const id = el.attrs['w:id'] ?? el.attrs.id;
    if (id && !stream.startPoints.has(id)) {
      stream.pendingStarts.add(id);
    }
    return true;
  }
  if (el.name === 'commentRangeEnd') {
    const id = el.attrs['w:id'] ?? el.attrs.id;
    if (id) {
      if (stream.pendingStarts.has(id)) {
        stream.pendingEnds.add(id);
      } else if (stream.lastEndPoint) {
        stream.endPoints.set(id, stream.lastEndPoint);
      } else {
        stream.pendingEnds.add(id);
      }
    }
    return true;
  }
  return false;
}

function resolveToTextNodePoint(
  rootNodes: readonly Descendant[],
  point: Point
): Point {
  let list: readonly Descendant[] = rootNodes;
  for (let i = 0; i < point.path.length; i += 1) {
    const idx = point.path[i];
    if (!Number.isSafeInteger(idx) || idx < 0 || idx >= list.length) {
      return point;
    }
    const node = list[idx];
    if (i === point.path.length - 1) {
      if (isTextNode(node)) {
        return {
          offset: Math.max(0, Math.min(point.offset, node.text.length)),
          path: point.path,
        };
      }
      if (isElementNode(node)) {
        if (point.offset <= 0) {
          return deepestFirstLeafPoint(node.children, point.path);
        }
        let remaining = point.offset;
        const findInSubtree = (
          children: readonly Descendant[],
          prefix: readonly number[]
        ): Point | null => {
          for (let j = 0; j < children.length; j += 1) {
            const c = children[j];
            const p = [...prefix, j];
            if (isTextNode(c)) {
              if (remaining <= c.text.length) {
                return { offset: remaining, path: p };
              }
              remaining -= c.text.length;
            } else if (isElementNode(c)) {
              const hit = findInSubtree(c.children, p);
              if (hit) return hit;
            }
          }
          return null;
        };
        return (
          findInSubtree(node.children, point.path) ??
          deepestLastLeafPoint(node.children, point.path)
        );
      }
      return point;
    }
    if (!isElementNode(node)) return point;
    list = node.children;
  }
  return point;
}

interface DocxSuggestionTracker {
  nextGroupId: number;
  nextSugId: number;
  readonly blockPath: readonly number[];
  readonly suggestions: Record<string, SuggestionRecord>;
}

function sameTextMarks(a: TextNode, b: TextNode): boolean {
  return (
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.underline) === Boolean(b.underline) &&
    Boolean(a.strikethrough) === Boolean(b.strikethrough)
  );
}

function pushMergedRuns(
  target: Descendant[],
  runs: readonly Descendant[]
): void {
  for (const run of runs) {
    const prev = target.at(-1);
    if (
      isTextNode(run) &&
      prev &&
      isTextNode(prev) &&
      sameTextMarks(prev, run)
    ) {
      target[target.length - 1] = {
        ...prev,
        text: prev.text + run.text,
      };
    } else {
      target.push(run);
    }
  }
}

function parseDocxReviewTimestamp(rawDate: string | undefined): number {
  if (!rawDate) return 0;
  const parsed = Date.parse(rawDate);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function parseWordParagraph(
  pEl: XmlNode,
  context?: DocxImportXmlContext,
  tracker?: CommentTracker,
  suggestionTracker?: DocxSuggestionTracker
): ElementNode {
  let type = 'paragraph';
  let level: number | undefined;
  const pPr = findChildEl(pEl, 'pPr');
  const pStyle = pPr ? findChildEl(pPr, 'pStyle') : undefined;
  const styleVal = pStyle?.attrs['w:val'] ?? pStyle?.attrs.val;
  if (styleVal) {
    const headingMatch = /^Heading([1-6])$/i.exec(styleVal);
    if (headingMatch) {
      type = 'heading';
      level = Number(headingMatch[1]);
    }
  }

  const leaves: Descendant[] = [];

  let activeRevAuthor: string | null = null;
  let activeRevGroupId: string | null = null;

  const resolveRevGroup = (authorId: string): string => {
    if (activeRevAuthor === authorId && activeRevGroupId) {
      return activeRevGroupId;
    }
    let groupSeq = 1;
    if (suggestionTracker) {
      groupSeq = suggestionTracker.nextGroupId;
      suggestionTracker.nextGroupId += 1;
    }
    const gid = `grp_docx_${groupSeq}`;
    activeRevAuthor = authorId;
    activeRevGroupId = gid;
    return gid;
  };

  const ensureTextLeafAnchor = (
    target: Descendant[],
    basePath: readonly number[]
  ): { readonly offset: number; readonly path: readonly number[] } => {
    const last = target.at(-1);
    if (last && isTextNode(last)) {
      return {
        offset: last.text.length,
        path: [...basePath, target.length - 1],
      };
    }
    target.push({ text: '' });
    return {
      offset: 0,
      path: [...basePath, target.length - 1],
    };
  };

  const collectRuns = (
    parent: XmlNode,
    target: Descendant[],
    basePath: readonly number[]
  ) => {
    const currentPoint = (): Point => {
      if (!tracker) return { offset: 0, path: [0, 0] };
      return deepestLastLeafPoint(target, basePath);
    };
    const onCommentRef = tracker
      ? (id: string) => {
          if (!tracker.refPoints.has(id)) {
            tracker.refPoints.set(id, currentPoint());
          }
        }
      : undefined;

    for (const child of parent.children) {
      if (typeof child === 'string') continue;
      if (child.name === 'commentRangeStart' && tracker) {
        const commentId = child.attrs['w:id'] ?? child.attrs.id;
        if (commentId && !tracker.startPoints.has(commentId)) {
          tracker.startPoints.set(commentId, currentPoint());
        }
      } else if (child.name === 'commentRangeEnd' && tracker) {
        const commentId = child.attrs['w:id'] ?? child.attrs.id;
        if (commentId) {
          tracker.endPoints.set(commentId, currentPoint());
        }
      } else if (child.name === 'r') {
        activeRevAuthor = null;
        activeRevGroupId = null;
        pushMergedRuns(target, parseWordRun(child, context, onCommentRef));
      } else if (child.name === 'hyperlink') {
        activeRevAuthor = null;
        activeRevGroupId = null;
        const rId = child.attrs['r:id'] ?? child.attrs.id;
        const anchor = child.attrs['w:anchor'] ?? child.attrs.anchor;
        const resolvedUrl = rId
          ? context?.links?.get(rId)
          : anchor
            ? (sanitizeDocxNavigationUrl(`#${anchor}`) ?? undefined)
            : undefined;
        if (resolvedUrl) {
          const linkChildren: Descendant[] = [];
          const linkIdx = target.length;
          target.push({
            children: linkChildren,
            type: 'link',
            url: resolvedUrl,
          });
          collectRuns(child, linkChildren, [...basePath, linkIdx]);
          if (linkChildren.length === 0) {
            linkChildren.push({ text: '' });
          }
        } else {
          collectRuns(child, target, basePath);
        }
      } else if (child.name === 'ins') {
        if (suggestionTracker && context?.preserveSuggestions !== false) {
          const insRuns: Descendant[] = [];
          for (const sub of child.children) {
            if (typeof sub === 'string') continue;
            if (sub.name === 'r') {
              pushMergedRuns(insRuns, parseWordRun(sub, context, onCommentRef));
            } else if (!HARMLESS_PARAGRAPH_CHILDREN.has(sub.name)) {
              context?.onLossy?.({
                action: 'dropped',
                feature: sub.name,
                kind: 'unsupported-content',
                message: `Dropped unsupported Word element <${sub.qName ?? sub.name}> inside tracked insertion <w:ins>.`,
              });
            }
          }
          if (insRuns.some((node) => !isTextNode(node))) {
            context?.onLossy?.({
              action: 'dropped',
              feature: 'tracked-revision',
              kind: 'unsupported-content',
              message:
                'Dropped non-text content inside tracked insertion <w:ins>.',
            });
          }
          const insText = getPlainText(insRuns);
          if (insText.length > 0) {
            const authorId = child.attrs.author?.trim() || 'word';
            const createdAt = parseDocxReviewTimestamp(child.attrs.date);
            const groupId = resolveRevGroup(authorId);
            const anchor = ensureTextLeafAnchor(target, basePath);
            const insSugSeq = suggestionTracker.nextSugId;
            suggestionTracker.nextSugId += 1;
            const id = `sug_docx_${insSugSeq}`;
            suggestionTracker.suggestions[id] = {
              authorId,
              createdAt,
              groupId,
              id,
              kind: 'insert',
              offset: anchor.offset,
              path: anchor.path,
              text: insText,
            };
          }
        } else {
          context?.onLossy?.({
            action: 'unwrapped',
            feature: 'tracked-revision',
            kind: 'unsupported-content',
            message:
              'DOCX tracked insertion <w:ins> requires AuthoredPlugin and was flattened.',
          });
          collectRuns(child, target, basePath);
        }
      } else if (child.name === 'del') {
        if (suggestionTracker && context?.preserveSuggestions !== false) {
          const delRuns: Descendant[] = [];
          for (const sub of child.children) {
            if (typeof sub === 'string') continue;
            if (sub.name === 'r') {
              pushMergedRuns(delRuns, parseWordRun(sub, context, onCommentRef));
            } else if (!HARMLESS_PARAGRAPH_CHILDREN.has(sub.name)) {
              context?.onLossy?.({
                action: 'dropped',
                feature: sub.name,
                kind: 'unsupported-content',
                message: `Dropped unsupported Word element <${sub.qName ?? sub.name}> inside tracked deletion <w:del>.`,
              });
            }
          }
          if (delRuns.some((node) => !isTextNode(node))) {
            context?.onLossy?.({
              action: 'dropped',
              feature: 'tracked-revision',
              kind: 'unsupported-content',
              message:
                'Dropped non-text content inside tracked deletion <w:del>.',
            });
          }
          const delText = getPlainText(delRuns);
          if (delText.length > 0) {
            const authorId = child.attrs.author?.trim() || 'word';
            const createdAt = parseDocxReviewTimestamp(child.attrs.date);
            const groupId = resolveRevGroup(authorId);
            for (const run of delRuns) {
              if (!isTextNode(run) || run.text.length === 0) continue;
              const prev = target.at(-1);
              let leafIdx: number;
              let offset: number;
              if (prev && isTextNode(prev) && sameTextMarks(prev, run)) {
                leafIdx = target.length - 1;
                offset = prev.text.length;
                target[leafIdx] = { ...prev, text: prev.text + run.text };
              } else {
                leafIdx = target.length;
                offset = 0;
                target.push(run);
              }
              const delSugSeq = suggestionTracker.nextSugId;
              suggestionTracker.nextSugId += 1;
              const id = `sug_docx_${delSugSeq}`;
              suggestionTracker.suggestions[id] = {
                authorId,
                createdAt,
                groupId,
                id,
                kind: 'delete',
                offset,
                path: [...basePath, leafIdx],
                text: run.text,
              };
            }
          }
        } else {
          context?.onLossy?.({
            action: 'dropped',
            feature: 'tracked-revision',
            kind: 'unsupported-content',
            message:
              'DOCX tracked deletion <w:del> requires AuthoredPlugin and was dropped.',
          });
        }
      } else if (!HARMLESS_PARAGRAPH_CHILDREN.has(child.name)) {
        context?.onLossy?.({
          action: 'dropped',
          feature: child.name,
          kind: 'unsupported-content',
          message: `Dropped unsupported Word paragraph element <w:${child.name}>.`,
        });
      }
    }
  };
  collectRuns(
    pEl,
    leaves,
    tracker?.blockPath ?? suggestionTracker?.blockPath ?? [0]
  );

  return {
    children: leaves.length > 0 ? leaves : [{ text: '' }],
    ...(level !== undefined ? { level } : {}),
    type,
  };
}

function parseWordTable(
  tblEl: XmlNode,
  context?: DocxImportXmlContext,
  tablePath?: readonly number[],
  stream?: CommentStreamState
): ElementNode {
  const rows: ElementNode[] = [];
  for (const child of tblEl.children) {
    if (typeof child === 'string') continue;
    if (handleContainerCommentMarker(child, stream)) continue;
    if (child.name !== 'tr') {
      if (!HARMLESS_TABLE_CHILDREN.has(child.name)) {
        context?.onLossy?.({
          action: 'dropped',
          feature: child.name,
          kind: 'unsupported-content',
          message: `Dropped unsupported Word table element <${child.qName ?? child.name}>.`,
        });
      }
      continue;
    }
    const rowIdx = rows.length;
    const cells: ElementNode[] = [];
    for (const tc of child.children) {
      if (typeof tc === 'string') continue;
      if (handleContainerCommentMarker(tc, stream)) continue;
      if (tc.name !== 'tc') {
        if (!HARMLESS_ROW_CHILDREN.has(tc.name)) {
          context?.onLossy?.({
            action: 'dropped',
            feature: tc.name,
            kind: 'unsupported-content',
            message: `Dropped unsupported Word table row element <${tc.qName ?? tc.name}>.`,
          });
        }
        continue;
      }
      const cellIdx = cells.length;
      const tcPr = findChildEl(tc, 'tcPr');
      const gridSpanEl = tcPr ? findChildEl(tcPr, 'gridSpan') : undefined;
      const rawSpanVal = gridSpanEl?.attrs['w:val'] ?? gridSpanEl?.attrs.val;
      const rawSpan = rawSpanVal ? Number.parseInt(rawSpanVal, 10) : 1;
      const colSpan =
        Number.isFinite(rawSpan) && rawSpan > 1
          ? Math.min(MAX_DOCX_COL_SPAN, rawSpan)
          : 1;
      const cellBlocks: Descendant[] = [];
      for (const block of tc.children) {
        if (typeof block === 'string') continue;
        if (handleContainerCommentMarker(block, stream)) continue;
        const cellBlockPath =
          tablePath && stream
            ? [...tablePath, rowIdx, cellIdx, cellBlocks.length]
            : undefined;
        if (block.name === 'p') {
          const para = parseWordParagraph(
            block,
            context,
            cellBlockPath && stream
              ? {
                  blockPath: cellBlockPath,
                  endPoints: stream.endPoints,
                  refPoints: stream.refPoints,
                  startPoints: stream.startPoints,
                }
              : undefined
          );
          if (cellBlockPath) {
            recordParagraphInStream(stream, para, cellBlockPath);
          }
          cellBlocks.push(para);
        } else if (block.name === 'tbl') {
          cellBlocks.push(
            parseWordTable(block, context, cellBlockPath, stream)
          );
        } else if (!HARMLESS_CELL_CHILDREN.has(block.name)) {
          context?.onLossy?.({
            action: 'dropped',
            feature: block.name,
            kind: 'unsupported-content',
            message: `Dropped unsupported Word table cell element <${block.qName ?? block.name}>.`,
          });
        }
      }
      if (cellBlocks.length === 0) {
        const emptyPara: ElementNode = {
          children: [{ text: '' }],
          type: 'paragraph',
        };
        if (tablePath && stream) {
          recordParagraphInStream(stream, emptyPara, [
            ...tablePath,
            rowIdx,
            cellIdx,
            0,
          ]);
        }
        cellBlocks.push(emptyPara);
      }
      cells.push({
        children: cellBlocks,
        ...(colSpan > 1 ? { colSpan } : {}),
        type: 'td',
      });
    }
    if (cells.length === 0) {
      const emptyPara: ElementNode = {
        children: [{ text: '' }],
        type: 'paragraph',
      };
      if (tablePath && stream) {
        recordParagraphInStream(stream, emptyPara, [
          ...tablePath,
          rowIdx,
          0,
          0,
        ]);
      }
      cells.push({ children: [emptyPara], type: 'td' });
    }
    rows.push({
      children: cells,
      type: 'tr',
    });
  }
  if (rows.length === 0) {
    const emptyPara: ElementNode = {
      children: [{ text: '' }],
      type: 'paragraph',
    };
    if (tablePath && stream) {
      recordParagraphInStream(stream, emptyPara, [...tablePath, 0, 0, 0]);
    }
    rows.push({
      children: [{ children: [emptyPara], type: 'td' }],
      type: 'tr',
    });
  }
  return {
    children: rows,
    type: 'table',
  };
}

/** Parses bounded OOXML WordprocessingML (`word/document.xml`) into Plate nodes. */
export function importDocxXml(
  xml: string,
  limits?: DocxXmlImportLimits,
  context?: DocxImportXmlContext
): DocxXmlImportResult {
  const maxDepth = limits?.maxXmlDepth ?? 64;
  const maxNodes = limits?.maxXmlNodes ?? 100_000;
  const parsed = parseBoundedXml(xml, maxDepth, maxNodes);
  if (!parsed.ok) return parsed;
  if (parsed.root.name !== 'document') {
    return {
      code: 'invalid-package',
      message: `Expected WordprocessingML root <w:document>, found <${parsed.root.name}>.`,
      ok: false,
    };
  }
  const body = findChildEl(parsed.root, 'body');
  if (!body) {
    return {
      code: 'invalid-package',
      message: 'WordprocessingML document is missing <w:body>.',
      ok: false,
    };
  }
  const blocks: Descendant[] = [];
  const stream: CommentStreamState = {
    endPoints: new Map<string, Point>(),
    lastEndPoint: null,
    pendingEnds: new Set<string>(),
    pendingStarts: new Set<string>(),
    refPoints: new Map<string, Point>(),
    startPoints: new Map<string, Point>(),
  };
  const suggestions: Record<string, SuggestionRecord> = {};
  const sharedSugState = { nextGroupId: 1, nextSugId: 1 };

  for (const child of body.children) {
    if (typeof child === 'string') continue;
    if (handleContainerCommentMarker(child, stream)) continue;
    if (child.name === 'p') {
      const blockIdx = blocks.length;
      const sugTracker: DocxSuggestionTracker = {
        blockPath: [blockIdx],
        get nextGroupId() {
          return sharedSugState.nextGroupId;
        },
        set nextGroupId(v: number) {
          sharedSugState.nextGroupId = v;
        },
        get nextSugId() {
          return sharedSugState.nextSugId;
        },
        set nextSugId(v: number) {
          sharedSugState.nextSugId = v;
        },
        suggestions,
      };
      const para = parseWordParagraph(
        child,
        context,
        {
          blockPath: [blockIdx],
          endPoints: stream.endPoints,
          refPoints: stream.refPoints,
          startPoints: stream.startPoints,
        },
        sugTracker
      );
      recordParagraphInStream(stream, para, [blockIdx]);
      if (
        para.type === 'paragraph' &&
        para.children.length === 1 &&
        isElementNode(para.children[0]) &&
        (para.children[0].type === 'image' || para.children[0].type === 'img')
      ) {
        blocks.push(para.children[0]);
      } else {
        blocks.push(para);
      }
    } else if (child.name === 'tbl') {
      const blockIdx = blocks.length;
      blocks.push(parseWordTable(child, context, [blockIdx], stream));
    } else if (!HARMLESS_BODY_CHILDREN.has(child.name)) {
      context?.onLossy?.({
        action: 'dropped',
        feature: child.name,
        kind: 'unsupported-content',
        message: `Dropped unsupported Word body element <w:${child.name}>.`,
      });
    }
  }

  const finalValue: Descendant[] =
    blocks.length > 0
      ? blocks
      : [{ children: [{ text: '' }], type: 'paragraph' }];

  const fallbackPoint = stream.lastEndPoint ?? { offset: 0, path: [0, 0] };
  for (const id of stream.pendingStarts) {
    if (!stream.startPoints.has(id)) {
      stream.startPoints.set(id, fallbackPoint);
    }
  }
  for (const id of stream.pendingEnds) {
    stream.endPoints.set(id, fallbackPoint);
  }

  const commentRanges = new Map<string, Range>();
  const allIds = new Set<string>([
    ...stream.startPoints.keys(),
    ...stream.endPoints.keys(),
    ...stream.refPoints.keys(),
  ]);
  for (const id of allIds) {
    const rawStart =
      stream.startPoints.get(id) ??
      stream.refPoints.get(id) ??
      stream.endPoints.get(id);
    const rawEnd =
      stream.endPoints.get(id) ??
      stream.refPoints.get(id) ??
      stream.startPoints.get(id);
    if (rawStart && rawEnd) {
      const anchor = resolveToTextNodePoint(finalValue, rawStart);
      const focus = resolveToTextNodePoint(finalValue, rawEnd);
      commentRanges.set(
        id,
        comparePoints(anchor, focus) <= 0
          ? { anchor, focus }
          : { anchor, focus: anchor }
      );
    }
  }

  let sectPrEl = findChildEl(body, 'sectPr');
  if (!sectPrEl) {
    for (let idx = body.children.length - 1; idx >= 0; idx -= 1) {
      const child = body.children[idx];
      if (typeof child === 'string' || child.name !== 'p') continue;
      const pPr = findChildEl(child, 'pPr');
      const found = pPr ? findChildEl(pPr, 'sectPr') : undefined;
      if (found) {
        sectPrEl = found;
        break;
      }
    }
  }
  const pageSettings = sectPrEl ? parseWordSectPr(sectPrEl) : undefined;

  return {
    commentRanges,
    ok: true,
    ...(pageSettings ? { pageSettings } : {}),
    ...(Object.keys(suggestions).length > 0 ? { suggestions } : {}),
    value: finalValue,
  };
}

function parseWordSectPr(sectPr: XmlNode): DocxParsedPageSettings | undefined {
  const pgSz = findChildEl(sectPr, 'pgSz');
  const pgMar = findChildEl(sectPr, 'pgMar');
  if (!pgSz && !pgMar) return undefined;

  const parseTwips = (raw: string | undefined): number | undefined => {
    if (!raw) return undefined;
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };

  const rawW = parseTwips(pgSz?.attrs.w);
  const rawH = parseTwips(pgSz?.attrs.h);
  const orientAttr = pgSz?.attrs.orient?.toLowerCase();
  const orientation: 'landscape' | 'portrait' =
    orientAttr === 'landscape' ||
    (rawW !== undefined && rawH !== undefined && rawW > rawH)
      ? 'landscape'
      : 'portrait';

  let preset: 'a4' | 'letter' = 'letter';
  if (rawW !== undefined && rawH !== undefined) {
    const shortSide = Math.min(rawW, rawH);
    const longSide = Math.max(rawW, rawH);
    if (
      Math.abs(shortSide - 11_906) <= 120 &&
      Math.abs(longSide - 16_838) <= 120
    ) {
      preset = 'a4';
    }
  }

  const toPx = (twips: number | undefined, fallback: number): number =>
    twips !== undefined ? Math.round(twips / 15) : fallback;

  return {
    margins: {
      bottom: toPx(parseTwips(pgMar?.attrs.bottom), 96),
      left: toPx(parseTwips(pgMar?.attrs.left), 96),
      right: toPx(parseTwips(pgMar?.attrs.right), 96),
      top: toPx(parseTwips(pgMar?.attrs.top), 96),
    },
    orientation,
    preset,
  };
}

export function importDocxHtml(wordHtml: string): Descendant[] {
  const cleaned = stripWordConditionalsLinear(wordHtml);
  return compileHtmlToNodes(cleaned);
}
