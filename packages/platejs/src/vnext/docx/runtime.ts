import {
  buildLeafProposedSegments,
  projectAuthoredDocument,
  readSuggestionsFromValue,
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
  sanitizeUrl,
  type TextNode,
} from '../core';
import { TableMap } from '../features/table';
import { compileHtmlToNodes } from '../html';

const RASTER_DATA_IMAGE_RE =
  /^data:image\/(?:avif|bmp|gif|jpeg|jpg|png|webp|x-icon);base64,[a-z0-9+/]*={0,2}$/i;
const CANONICAL_BLOB_URI_RE = /^blob:[0-9a-f]{64}$/;
const HTTP_SCHEME_RE = /^https?:\/\//i;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function trimAsciiSpaces(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === 0x20) start += 1;
  while (end > start && value.charCodeAt(end - 1) === 0x20) end -= 1;
  return start === 0 && end === value.length ? value : value.slice(start, end);
}

function hasMalformedUrlChars(url: string): boolean {
  for (let i = 0; i < url.length; i += 1) {
    const code = url.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x5c) {
      return true;
    }
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < url.length ? url.charCodeAt(i + 1) : 0;
      if (next < 0xdc_00 || next > 0xdf_ff) return true;
      i += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      return true;
    }
  }
  return url.startsWith('//');
}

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

/** Validates a DOCX navigation hyperlink URL against the strict core allowlist. */
export function sanitizeDocxNavigationUrl(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = trimAsciiSpaces(raw);
  if (!trimmed || hasMalformedUrlChars(trimmed)) return null;
  const safe = sanitizeUrl(trimmed);
  if (!safe || hasMalformedUrlChars(safe)) return null;
  if (HTTP_SCHEME_RE.test(safe)) {
    try {
      const parsed = new URL(safe);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
    } catch {
      return null;
    }
  }
  return safe;
}

/** Validates a DOCX image URL (raster data URIs, canonical blobs, or opted-in public http(s)). */
export function sanitizeDocxImageUrl(
  raw: string,
  options?: Readonly<{ allowExternal?: boolean }>
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = trimAsciiSpaces(raw);
  if (!trimmed || hasMalformedUrlChars(trimmed)) return null;
  if (RASTER_DATA_IMAGE_RE.test(trimmed)) return trimmed;
  if (CANONICAL_BLOB_URI_RE.test(trimmed)) return trimmed;
  if (options?.allowExternal === true && HTTP_SCHEME_RE.test(trimmed)) {
    const safe = sanitizeUrl(trimmed);
    if (!safe || hasMalformedUrlChars(safe) || hasAuthorityCredentials(safe)) {
      return null;
    }
    try {
      const parsed = new URL(safe);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      if (parsed.username !== '' || parsed.password !== '') {
        return null;
      }
      if (isPrivateOrMetadataHost(parsed.hostname)) return null;
      return safe;
    } catch {
      return null;
    }
  }
  return null;
}

const MAX_DOCX_COL_SPAN = 1000;
const MAX_TABLE_GRID_CELLS = 250_000;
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

export interface DocxExportXmlOptions {
  readonly commentSpans?: readonly DocxExportCommentSpan[];
  readonly hyperlinks?: Map<string, string>;
  readonly onUnsupportedBlock?: (type: string, blockIndex: number) => void;
}

function renderRunXml(n: TextNode, text: string): string {
  const rPr: string[] = [];
  if (n.bold) rPr.push('<w:b/>');
  if (n.italic) rPr.push('<w:i/>');
  if (n.underline) rPr.push('<w:u w:val="single"/>');
  if (n.strikethrough) rPr.push('<w:strike/>');
  const props = rPr.length > 0 ? `<w:rPr>${rPr.join('')}</w:rPr>` : '';
  return `<w:r>${props}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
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
      if ((n.type === 'link' || n.type === 'a') && typeof n.url === 'string') {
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
  tablePath: readonly number[]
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
  if (rows.length === 0) return [];
  const maxColsAllowed = Math.max(
    1,
    Math.min(MAX_DOCX_COL_SPAN, Math.floor(MAX_TABLE_GRID_CELLS / rows.length))
  );
  const cells: Array<{
    readonly cell: ElementNode;
    readonly path: readonly number[];
  }> = [];
  for (const { path: rowPath, row } of rows) {
    let added = 0;
    for (let k = 0; k < row.children.length; k += 1) {
      const child = row.children[k];
      if (!isElementNode(child)) continue;
      if (added >= maxColsAllowed) break;
      cells.push({ cell: child, path: [...rowPath, k] });
      added += 1;
    }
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
  const flatCells = collectFlatTableCellsWithPaths(table, tablePath);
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
  isEnd: boolean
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
      if (remaining <= len || m === matching.length - 1) {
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

    const startPos = hasStart
      ? span.startPoint
        ? resolvePointToTableSlot(slots, span.startPoint, false)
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
          ? resolvePointToTableSlot(slots, span.endPoint, true)
          : resolveFlatOffsetToTableSlot(slots, span.endOffset, true, false)
      : null;

    if (
      startPos &&
      endPos &&
      (endPos.slotIdx < startPos.slotIdx ||
        (endPos.slotIdx === startPos.slotIdx &&
          endPos.localOffset < startPos.localOffset))
    ) {
      endPos = startPos;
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
  ctx: TableRenderContext
): string {
  const slotIdx = ctx.slotCursor;
  ctx.slotCursor += 1;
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
  depth: number,
  ctx: TableRenderContext
): string {
  if (children.length === 0) {
    const runs = renderDocxTableParagraphRuns([], ctx);
    return runs.length > 0 ? `<w:p>${runs}</w:p>` : '<w:p/>';
  }
  const hasBlockKids = children.some(
    (c) => isElementNode(c) && c.type !== 'link' && c.type !== 'a'
  );
  if (!hasBlockKids) {
    return `<w:p>${renderDocxTableParagraphRuns(children, ctx)}</w:p>`;
  }
  let out = '';
  let endedWithTable = false;
  for (const child of children) {
    if (isElementNode(child) && child.type === 'table') {
      if (depth < MAX_NESTED_TABLE_DEPTH) {
        out += renderDocxTable(child, depth + 1, ctx);
        endedWithTable = true;
      }
    } else if (isElementNode(child)) {
      out += `<w:p>${renderDocxTableParagraphRuns(child.children, ctx)}</w:p>`;
      endedWithTable = false;
    } else {
      out += `<w:p>${renderDocxTableParagraphRuns([child], ctx)}</w:p>`;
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

function renderDocxTable(
  table: ElementNode,
  depth: number,
  ctx: TableRenderContext
): string {
  const map = TableMap.get(table);
  const flatCells = collectFlatTableCellsWithPaths(table, []);
  const gridWidth = Math.max(1, Math.min(MAX_DOCX_COL_SPAN, map.width));
  const gridCols = Array.from(
    { length: gridWidth },
    () => '<w:gridCol w:w="2400"/>'
  ).join('');

  if (map.height === 0 || map.width === 0) {
    const runs = renderDocxTableParagraphRuns([], ctx);
    const pXml = runs.length > 0 ? `<w:p>${runs}</w:p>` : '<w:p/>';
    return `<w:tbl><w:tblGrid>${gridCols}</w:tblGrid><w:tr><w:tc>${pXml}</w:tc></w:tr></w:tbl>`;
  }

  let rowsXml = '';
  for (let r = 0; r < map.height; r += 1) {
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
        cellsXml += `<w:tc>${tcPr}${renderDocxCellBody(flatCells[idx].cell.children, depth, ctx)}</w:tc>`;
      } else {
        prParts.push('<w:vMerge/>');
        cellsXml += `<w:tc><w:tcPr>${prParts.join('')}</w:tcPr><w:p/></w:tc>`;
      }
      c += cs;
    }
    if (cellsXml.length === 0) cellsXml = '<w:tc><w:p/></w:tc>';
    rowsXml += `<w:tr>${cellsXml}</w:tr>`;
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
  let body = '';
  for (let blockIdx = 0; blockIdx < blocks.length; blockIdx += 1) {
    const block = blocks[blockIdx];
    if (isElementNode(block) && block.type === 'table') {
      const tableSpans = commentSpans.filter(
        (s) => s.startBlock === blockIdx || s.endBlock === blockIdx
      );
      body += renderDocxTable(block, 0, {
        blockIdx,
        hyperlinks,
        slotCursor: 0,
        slotSpans: buildTableSlotSpans(block, blockIdx, tableSpans),
      });
    } else if (isElementNode(block)) {
      if (!SUPPORTED_DOCX_BLOCK_TYPES.has(block.type)) {
        options?.onUnsupportedBlock?.(block.type, blockIdx);
      }
      let style = '';
      if (/^h[1-6]$/.test(block.type)) {
        style = `<w:pPr><w:pStyle w:val="Heading${block.type.slice(1)}"/></w:pPr>`;
      } else if (block.type === 'heading') {
        const rawLvl = Number(block.level);
        const lvl = Number.isFinite(rawLvl)
          ? Math.min(6, Math.max(1, Math.floor(rawLvl)))
          : 1;
        style = `<w:pPr><w:pStyle w:val="Heading${lvl}"/></w:pPr>`;
      }
      const runs =
        commentSpans.length > 0
          ? renderDocxRunsWithComments(
              block.children,
              blockIdx,
              commentSpans,
              hyperlinks
            )
          : renderDocxRuns(block.children, hyperlinks);
      body += `<w:p>${style}${runs}</w:p>`;
    } else {
      body += `<w:p><w:r><w:t>${escapeXml(getPlainText([block]))}</w:t></w:r></w:p>`;
    }
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`;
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
  readonly onLossy?: (event: DocxImportLossyEvent) => void;
}

export type DocxXmlImportResult =
  | Readonly<{
      commentRanges: ReadonlyMap<string, Range>;
      ok: true;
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
          type: 'img',
          url: src,
        });
      }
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

export function parseWordParagraph(
  pEl: XmlNode,
  context?: DocxImportXmlContext,
  tracker?: CommentTracker
): ElementNode {
  let type = 'paragraph';
  const pPr = findChildEl(pEl, 'pPr');
  const pStyle = pPr ? findChildEl(pPr, 'pStyle') : undefined;
  const styleVal = pStyle?.attrs['w:val'] ?? pStyle?.attrs.val;
  if (styleVal) {
    const headingMatch = /^Heading([1-6])$/i.exec(styleVal);
    if (headingMatch) {
      type = `h${headingMatch[1]}`;
    }
  }

  const leaves: Descendant[] = [];

  const collectRuns = (
    parent: XmlNode,
    target: Descendant[],
    pathPrefix: readonly number[]
  ) => {
    const currentPoint = (): Point => {
      if (!tracker) return { offset: 0, path: [0, 0] };
      return deepestLastLeafPoint(target, [
        ...tracker.blockPath,
        ...pathPrefix,
      ]);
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
        target.push(...parseWordRun(child, context, onCommentRef));
      } else if (child.name === 'hyperlink') {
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
          collectRuns(child, linkChildren, [...pathPrefix, linkIdx]);
          if (linkChildren.length === 0) {
            linkChildren.push({ text: '' });
          }
        } else {
          collectRuns(child, target, pathPrefix);
        }
      } else if (child.name === 'ins') {
        collectRuns(child, target, pathPrefix);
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
  collectRuns(pEl, leaves, []);

  return {
    children: leaves.length > 0 ? leaves : [{ text: '' }],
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
    if (child.name !== 'tr') continue;
    const rowIdx = rows.length;
    const cells: ElementNode[] = [];
    for (const tc of child.children) {
      if (typeof tc === 'string') continue;
      if (handleContainerCommentMarker(tc, stream)) continue;
      if (tc.name !== 'tc') continue;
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

  for (const child of body.children) {
    if (typeof child === 'string') continue;
    if (handleContainerCommentMarker(child, stream)) continue;
    if (child.name === 'p') {
      const blockIdx = blocks.length;
      const para = parseWordParagraph(child, context, {
        blockPath: [blockIdx],
        endPoints: stream.endPoints,
        refPoints: stream.refPoints,
        startPoints: stream.startPoints,
      });
      recordParagraphInStream(stream, para, [blockIdx]);
      blocks.push(para);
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
      commentRanges.set(id, {
        anchor: resolveToTextNodePoint(finalValue, rawStart),
        focus: resolveToTextNodePoint(finalValue, rawEnd),
      });
    }
  }

  return {
    commentRanges,
    ok: true,
    value: finalValue,
  };
}

export function importDocxHtml(wordHtml: string): Descendant[] {
  const cleaned = stripWordConditionalsLinear(wordHtml);
  return compileHtmlToNodes(cleaned);
}
