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
  /^data:image\/(?:avif|bmp|gif|jpeg|jpg|png|webp);base64,[a-z0-9+/]*={0,2}$/i;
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

function isPrivateOrMetadataHost(rawHostname: string): boolean {
  const host = rawHostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4 = IPV4_RE.exec(host);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
    return false;
  }
  if (host.includes(':')) {
    return (
      host === '::' ||
      host === '::1' ||
      host.startsWith('fe80:') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('::ffff:')
    );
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
    if (!safe || hasMalformedUrlChars(safe)) return null;
    try {
      const parsed = new URL(safe);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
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
  readonly id: string;
  readonly startBlock: number;
  readonly startOffset: number;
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

interface TableRenderContext {
  readonly blockIdx: number;
  readonly commentSpans: readonly DocxExportCommentSpan[];
  readonly hyperlinks?: Map<string, string>;
  textOffset: number;
}

function renderDocxTableParagraphRuns(
  nodes: readonly Descendant[],
  ctx: TableRenderContext
): string {
  const len = getPlainText(nodes).length;
  const startOff = ctx.textOffset;
  const endOff = startOff + len;
  ctx.textOffset = endOff;

  if (ctx.commentSpans.length === 0) {
    return renderDocxRuns(nodes, ctx.hyperlinks);
  }

  const localSpans: DocxExportCommentSpan[] = [];
  for (const span of ctx.commentSpans) {
    const startsHere =
      span.startBlock === ctx.blockIdx &&
      span.startOffset >= startOff &&
      span.startOffset <= endOff;
    const endsHere =
      span.endBlock === ctx.blockIdx &&
      span.endOffset >= startOff &&
      span.endOffset <= endOff;
    if (startsHere || endsHere) {
      localSpans.push({
        endBlock: endsHere ? ctx.blockIdx : -1,
        endOffset: endsHere ? span.endOffset - startOff : 0,
        id: span.id,
        startBlock: startsHere ? ctx.blockIdx : -1,
        startOffset: startsHere ? span.startOffset - startOff : 0,
      });
    }
  }
  if (localSpans.length === 0) {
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
  if (children.length === 0) return '<w:p/>';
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
      } else {
        ctx.textOffset += getPlainText([child]).length;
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

function collectFlatTableCells(table: ElementNode): ElementNode[] {
  const rows: ElementNode[] = [];
  for (const child of table.children) {
    if (!isElementNode(child)) continue;
    if (isDocxTableRowType(child.type)) {
      rows.push(child);
    } else if (
      child.type === 'tbody' ||
      child.type === 'thead' ||
      child.type === 'tfoot'
    ) {
      for (const sub of child.children) {
        if (isElementNode(sub) && isDocxTableRowType(sub.type)) rows.push(sub);
      }
    }
  }
  if (rows.length === 0) return [];
  const maxColsAllowed = Math.max(
    1,
    Math.min(MAX_DOCX_COL_SPAN, Math.floor(MAX_TABLE_GRID_CELLS / rows.length))
  );
  const cells: ElementNode[] = [];
  for (const row of rows) {
    let added = 0;
    for (const child of row.children) {
      if (!isElementNode(child)) continue;
      if (added >= maxColsAllowed) break;
      cells.push(child);
      added += 1;
    }
  }
  return cells;
}

function renderDocxTable(
  table: ElementNode,
  depth: number,
  ctx: TableRenderContext
): string {
  const map = TableMap.get(table);
  const flatCells = collectFlatTableCells(table);
  const gridWidth = Math.max(1, Math.min(MAX_DOCX_COL_SPAN, map.width));
  const gridCols = Array.from(
    { length: gridWidth },
    () => '<w:gridCol w:w="2400"/>'
  ).join('');

  if (map.height === 0 || map.width === 0) {
    return `<w:tbl><w:tblGrid>${gridCols}</w:tblGrid><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>`;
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
        cellsXml += `<w:tc>${tcPr}${renderDocxCellBody(flatCells[idx].children, depth, ctx)}</w:tc>`;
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
    if (!leaf) return point;
    const matching = allSugs.filter(
      (s) =>
        (s.root === undefined || s.root === 'main') &&
        isSamePath(s.path, point.path)
    );
    if (matching.length === 0) return point;
    const segments = buildLeafProposedSegments(leaf.text, matching);
    const offset = Math.min(point.offset, leaf.text.length);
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

  const collapsed =
    isSamePath(range.anchor.path, range.focus.path) &&
    range.anchor.offset === range.focus.offset;
  if (collapsed) {
    const pt = mapPoint(range.anchor, false);
    return { anchor: pt, focus: pt };
  }
  return {
    anchor: mapPoint(range.anchor, false),
    focus: mapPoint(range.focus, true),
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
        commentSpans: tableSpans,
        hyperlinks,
        textOffset: 0,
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
        imgData?.attrs['r:id'] ??
        imgData?.attrs.id;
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
  sharedPoints?: Pick<CommentTracker, 'endPoints' | 'refPoints' | 'startPoints'>
): ElementNode {
  const rows: ElementNode[] = [];
  for (const child of tblEl.children) {
    if (typeof child === 'string' || child.name !== 'tr') continue;
    const rowIdx = rows.length;
    const cells: ElementNode[] = [];
    for (const tc of child.children) {
      if (typeof tc === 'string' || tc.name !== 'tc') continue;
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
        const cellBlockPath =
          tablePath && sharedPoints
            ? [...tablePath, rowIdx, cellIdx, cellBlocks.length]
            : undefined;
        if (block.name === 'p') {
          cellBlocks.push(
            parseWordParagraph(
              block,
              context,
              cellBlockPath && sharedPoints
                ? { blockPath: cellBlockPath, ...sharedPoints }
                : undefined
            )
          );
        } else if (block.name === 'tbl') {
          cellBlocks.push(
            parseWordTable(block, context, cellBlockPath, sharedPoints)
          );
        }
      }
      cells.push({
        children:
          cellBlocks.length > 0
            ? cellBlocks
            : [{ children: [{ text: '' }], type: 'paragraph' }],
        ...(colSpan > 1 ? { colSpan } : {}),
        type: 'td',
      });
    }
    rows.push({
      children:
        cells.length > 0
          ? cells
          : [
              {
                children: [{ children: [{ text: '' }], type: 'paragraph' }],
                type: 'td',
              },
            ],
      type: 'tr',
    });
  }
  return {
    children:
      rows.length > 0
        ? rows
        : [
            {
              children: [
                {
                  children: [{ children: [{ text: '' }], type: 'paragraph' }],
                  type: 'td',
                },
              ],
              type: 'tr',
            },
          ],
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
  const startPoints = new Map<string, Point>();
  const endPoints = new Map<string, Point>();
  const refPoints = new Map<string, Point>();
  const sharedPoints = { endPoints, refPoints, startPoints };

  for (const child of body.children) {
    if (typeof child === 'string') continue;
    if (child.name === 'p') {
      const blockIdx = blocks.length;
      blocks.push(
        parseWordParagraph(child, context, {
          blockPath: [blockIdx],
          ...sharedPoints,
        })
      );
    } else if (child.name === 'tbl') {
      const blockIdx = blocks.length;
      blocks.push(parseWordTable(child, context, [blockIdx], sharedPoints));
    } else if (!HARMLESS_BODY_CHILDREN.has(child.name)) {
      context?.onLossy?.({
        action: 'dropped',
        feature: child.name,
        kind: 'unsupported-content',
        message: `Dropped unsupported Word body element <w:${child.name}>.`,
      });
    }
  }

  const commentRanges = new Map<string, Range>();
  const allIds = new Set<string>([
    ...startPoints.keys(),
    ...endPoints.keys(),
    ...refPoints.keys(),
  ]);
  for (const id of allIds) {
    const start = startPoints.get(id) ?? refPoints.get(id) ?? endPoints.get(id);
    const end = endPoints.get(id) ?? refPoints.get(id) ?? startPoints.get(id);
    if (start && end) {
      commentRanges.set(id, { anchor: start, focus: end });
    }
  }

  return {
    commentRanges,
    ok: true,
    value:
      blocks.length > 0
        ? blocks
        : [{ children: [{ text: '' }], type: 'paragraph' }],
  };
}

export function importDocxHtml(wordHtml: string): Descendant[] {
  const cleaned = stripWordConditionalsLinear(wordHtml);
  return compileHtmlToNodes(cleaned);
}
