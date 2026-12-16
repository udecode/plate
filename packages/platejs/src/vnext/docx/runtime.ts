import {
  cloneValue,
  decodeHtmlEntities,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  getNodeAt,
  getPlainText,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type TextNode,
} from '../core';
import { TableMap } from '../features/table';
import { compileHtmlToNodes } from '../html';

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

function escapeXml(value: string): string {
  return stripIllegalXml10(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function renderDocxRuns(nodes: readonly Descendant[]): string {
  let out = '';
  for (const n of nodes) {
    if (isTextNode(n)) {
      const rPr: string[] = [];
      if (n.bold) rPr.push('<w:b/>');
      if (n.italic) rPr.push('<w:i/>');
      if (n.underline) rPr.push('<w:u w:val="single"/>');
      if (n.strikethrough) rPr.push('<w:strike/>');
      const props = rPr.length > 0 ? `<w:rPr>${rPr.join('')}</w:rPr>` : '';
      out += `<w:r>${props}<w:t xml:space="preserve">${escapeXml(n.text)}</w:t></w:r>`;
    } else if (isElementNode(n)) {
      out += renderDocxRuns(n.children);
    }
  }
  return out;
}

function renderDocxCellBody(
  children: readonly Descendant[],
  depth: number
): string {
  if (children.length === 0) return '<w:p/>';
  const hasBlockKids = children.some(
    (c) => isElementNode(c) && c.type !== 'link' && c.type !== 'a'
  );
  if (!hasBlockKids) {
    return `<w:p>${renderDocxRuns(children)}</w:p>`;
  }
  let out = '';
  let endedWithTable = false;
  for (const child of children) {
    if (isElementNode(child) && child.type === 'table') {
      if (depth < MAX_NESTED_TABLE_DEPTH) {
        out += renderDocxTable(child, depth + 1);
        endedWithTable = true;
      }
    } else if (isElementNode(child)) {
      out += `<w:p>${renderDocxRuns(child.children)}</w:p>`;
      endedWithTable = false;
    } else {
      out += `<w:p>${renderDocxRuns([child])}</w:p>`;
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

function renderDocxTable(table: ElementNode, depth = 0): string {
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
        cellsXml += `<w:tc>${tcPr}${renderDocxCellBody(flatCells[idx].children, depth)}</w:tc>`;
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

function resolveDocxProjectionNodes(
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
      const nextChildren = resolveDocxProjectionNodes(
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

function applyDocxProposedRecords(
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

/** Projects a document for DOCX export (`'accepted'` drops unaccepted suggestions, `'proposed'` applies them). */
export function projectDocxDocument(
  source: DocumentValue | readonly Descendant[],
  projection?: 'accepted' | 'proposed' | 'review'
): DocumentValue {
  const doc: DocumentValue = Array.isArray(source)
    ? { children: cloneValue(source) }
    : cloneValue(source as DocumentValue);

  if (projection === 'accepted' || projection === 'proposed') {
    const clonedChildren = cloneValue(doc.children) as Descendant[];
    if (projection === 'proposed') {
      applyDocxProposedRecords(clonedChildren, doc.records);
    }
    return {
      ...doc,
      children: resolveDocxProjectionNodes(clonedChildren, projection),
    };
  }
  return doc;
}

/**
 * Pure WordprocessingML (OOXML document.xml) exporter + Word HTML paste importer.
 * Imports acyclic Layer 4 peer `table` only.
 */
export function exportDocxXml(
  source: DocumentValue | readonly Descendant[]
): string {
  const blocks = Array.isArray(source)
    ? source
    : (source as DocumentValue).children;
  let body = '';
  for (const block of blocks) {
    if (isElementNode(block) && block.type === 'table') {
      body += renderDocxTable(block, 0);
    } else if (isElementNode(block)) {
      const style = /^h[1-6]$/.test(block.type)
        ? `<w:pPr><w:pStyle w:val="Heading${block.type.slice(1)}"/></w:pPr>`
        : '';
      body += `<w:p>${style}${renderDocxRuns(block.children)}</w:p>`;
    } else {
      body += `<w:p><w:r><w:t>${escapeXml(getPlainText([block]))}</w:t></w:r></w:p>`;
    }
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
}

export interface DocxXmlImportLimits {
  readonly maxXmlDepth?: number;
  readonly maxXmlNodes?: number;
}

export type DocxXmlImportResult =
  | Readonly<{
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

interface XmlNode {
  readonly attrs: Record<string, string>;
  readonly children: Array<XmlNode | string>;
  readonly name: string;
}

function localXmlName(qName: string): string {
  const colon = qName.indexOf(':');
  return colon === -1 ? qName : qName.slice(colon + 1);
}

function parseXmlAttrs(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;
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
    attrs[localXmlName(rawName)] = value;
    i = valEnd + 1;
  }
  return attrs;
}

function parseBoundedXml(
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
  const upperCheck = xml.slice(0, Math.min(xml.length, 4096)).toUpperCase();
  if (upperCheck.includes('<!DOCTYPE') || upperCheck.includes('<!ENTITY')) {
    return {
      code: 'decode-failed',
      message: 'Forbidden XML DOCTYPE/ENTITY declaration in DOCX part.',
      ok: false,
    };
  }

  const rootContainer: XmlNode = { attrs: {}, children: [], name: '#root' };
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
      return {
        code: 'decode-failed',
        message: 'Unsupported XML declaration in DOCX part.',
        ok: false,
      };
    }

    const gt = xml.indexOf('>', lt + 1);
    if (gt === -1) {
      return {
        code: 'decode-failed',
        message: 'Unterminated XML tag in DOCX part.',
        ok: false,
      };
    }

    if (xml[lt + 1] === '/') {
      const closeName = localXmlName(xml.slice(lt + 2, gt).trim());
      if (stack.length <= 1 || stack.at(-1)?.name !== closeName) {
        return {
          code: 'decode-failed',
          message: `Mismatched XML closing tag "</${closeName}>" in DOCX part.`,
          ok: false,
        };
      }
      stack.pop();
      i = gt + 1;
      continue;
    }

    const selfClosing = xml[gt - 1] === '/';
    const inner = xml.slice(lt + 1, selfClosing ? gt - 1 : gt).trim();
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
      attrs: rawAttrs ? parseXmlAttrs(rawAttrs) : {},
      children: [],
      name,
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
      message: `Unclosed XML element "<${stack.at(-1)?.name ?? 'unknown'}>" in DOCX part.`,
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

function isEnabledWordToggle(el: XmlNode | undefined): boolean {
  if (!el) return false;
  const { val } = el.attrs;
  return val !== '0' && val !== 'false' && val !== 'none';
}

function parseWordRun(runEl: XmlNode): TextNode[] {
  const rPr = findChildEl(runEl, 'rPr');
  const bold = rPr ? isEnabledWordToggle(findChildEl(rPr, 'b')) : false;
  const italic = rPr ? isEnabledWordToggle(findChildEl(rPr, 'i')) : false;
  const underline = rPr ? isEnabledWordToggle(findChildEl(rPr, 'u')) : false;
  const strikethrough = rPr
    ? isEnabledWordToggle(findChildEl(rPr, 'strike'))
    : false;

  let text = '';
  for (const child of runEl.children) {
    if (typeof child === 'string') continue;
    if (child.name === 't' || child.name === 'delText') {
      text += collectXmlText(child);
    } else if (child.name === 'tab') {
      text += '\t';
    } else if (child.name === 'br' || child.name === 'cr') {
      text += '\n';
    }
  }
  if (text.length === 0) return [];
  const leaf: TextNode = {
    ...(bold ? { bold: true } : {}),
    ...(italic ? { italic: true } : {}),
    ...(strikethrough ? { strikethrough: true } : {}),
    text,
    ...(underline ? { underline: true } : {}),
  };
  return [leaf];
}

function parseWordParagraph(pEl: XmlNode): ElementNode {
  let type = 'paragraph';
  const pPr = findChildEl(pEl, 'pPr');
  const pStyle = pPr ? findChildEl(pPr, 'pStyle') : undefined;
  const styleVal = pStyle?.attrs.val;
  if (styleVal) {
    const headingMatch = /^Heading([1-6])$/i.exec(styleVal);
    if (headingMatch) {
      type = `h${headingMatch[1]}`;
    }
  }

  const leaves: Descendant[] = [];
  const collectRuns = (parent: XmlNode) => {
    for (const child of parent.children) {
      if (typeof child === 'string') continue;
      if (child.name === 'r') {
        leaves.push(...parseWordRun(child));
      } else if (child.name === 'hyperlink' || child.name === 'ins') {
        collectRuns(child);
      }
    }
  };
  collectRuns(pEl);

  return {
    children: leaves.length > 0 ? leaves : [{ text: '' }],
    type,
  };
}

function parseWordTable(tblEl: XmlNode): ElementNode {
  const rows: ElementNode[] = [];
  for (const child of tblEl.children) {
    if (typeof child === 'string' || child.name !== 'tr') continue;
    const cells: ElementNode[] = [];
    for (const tc of child.children) {
      if (typeof tc === 'string' || tc.name !== 'tc') continue;
      const tcPr = findChildEl(tc, 'tcPr');
      const gridSpanEl = tcPr ? findChildEl(tcPr, 'gridSpan') : undefined;
      const rawSpan = gridSpanEl?.attrs.val
        ? Number.parseInt(gridSpanEl.attrs.val, 10)
        : 1;
      const colSpan =
        Number.isFinite(rawSpan) && rawSpan > 1
          ? Math.min(MAX_DOCX_COL_SPAN, rawSpan)
          : 1;
      const cellBlocks: Descendant[] = [];
      for (const block of tc.children) {
        if (typeof block === 'string') continue;
        if (block.name === 'p') cellBlocks.push(parseWordParagraph(block));
        else if (block.name === 'tbl') cellBlocks.push(parseWordTable(block));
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
  limits?: DocxXmlImportLimits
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
  for (const child of body.children) {
    if (typeof child === 'string') continue;
    if (child.name === 'p') {
      blocks.push(parseWordParagraph(child));
    } else if (child.name === 'tbl') {
      blocks.push(parseWordTable(child));
    }
  }
  return {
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
