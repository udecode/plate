import {
  definePlugin,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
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

// O(n) linear stripper for Word HTML comments and both downlevel-hidden and downlevel-revealed conditionals.
function stripWordConditionalsLinear(raw: string): string {
  let out = '';
  let i = 0;
  const n = raw.length;
  while (i < n) {
    const idx = raw.indexOf('<!', i);
    if (idx === -1) {
      out += raw.slice(i);
      break;
    }
    out += raw.slice(i, idx);
    if (raw.startsWith('<!--[if', idx) || raw.startsWith('<!-- [if', idx)) {
      const gt = raw.indexOf('>', idx + 4);
      const commentClose = raw.indexOf('-->', idx + 4);
      // Downlevel-revealed conditional (`<!--[if ...]><!-->`): strip opener only, keep inner HTML.
      if (gt !== -1) {
        const afterGt = raw.slice(gt + 1);
        const trimmedAfterGt = afterGt.trimStart();
        if (trimmedAfterGt.startsWith('<!-->')) {
          const leadWs = afterGt.length - trimmedAfterGt.length;
          i = gt + 1 + leadWs + '<!-->'.length;
          continue;
        }
      }
      if (commentClose !== -1 && gt !== -1 && commentClose + 2 === gt) {
        i = commentClose + 3;
        continue;
      }
      const endIf = raw.indexOf('<![endif]-->', idx + 4);
      if (endIf !== -1) {
        i = endIf + '<![endif]-->'.length;
        continue;
      }
      i = commentClose === -1 ? n : commentClose + 3;
      continue;
    }
    if (raw.startsWith('<!--', idx)) {
      const endComment = raw.indexOf('-->', idx + 4);
      i = endComment === -1 ? n : endComment + 3;
      continue;
    }
    if (raw.startsWith('<![if', idx) || raw.startsWith('<![endif', idx)) {
      const gt = raw.indexOf('>', idx + 3);
      i = gt === -1 ? n : gt + 1;
      continue;
    }
    out += '<!';
    i = idx + 2;
  }
  return out;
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

export function importDocxHtml(wordHtml: string): Descendant[] {
  const cleaned = stripWordConditionalsLinear(wordHtml);
  return compileHtmlToNodes(cleaned);
}

export const DocxPlugin = definePlugin({
  api: () => ({
    exportXml: (source: DocumentValue | readonly Descendant[]) =>
      exportDocxXml(source),
    importHtml: (html: string) => importDocxHtml(html),
  }),
  key: 'docx',
});
