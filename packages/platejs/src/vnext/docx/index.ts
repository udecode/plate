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

function stripIllegalXml10(value: string): string {
  let out = '';
  let last = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    const illegal =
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

function renderDocxCellParagraphs(children: readonly Descendant[]): string {
  if (children.length === 0) return '<w:p/>';
  const hasBlockKids = children.some(
    (c) => isElementNode(c) && c.type !== 'link' && c.type !== 'a'
  );
  if (!hasBlockKids) {
    return `<w:p>${renderDocxRuns(children)}</w:p>`;
  }
  let out = '';
  for (const child of children) {
    if (isElementNode(child)) {
      out += `<w:p>${renderDocxRuns(child.children)}</w:p>`;
    } else {
      out += `<w:p>${renderDocxRuns([child])}</w:p>`;
    }
  }
  return out || '<w:p/>';
}

function isDocxTableRowType(type: string): boolean {
  return type === 'tr' || type === 'tableRow' || type === 'table-row';
}

function collectDocxTableRows(table: ElementNode): ElementNode[] {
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
  return rows;
}

function renderDocxTable(table: ElementNode): string {
  const map = TableMap.get(table);
  const gridCols = Array.from(
    { length: Math.max(1, Math.min(MAX_DOCX_COL_SPAN, map.width)) },
    () => '<w:gridCol w:w="2400"/>'
  ).join('');
  const tableRows = collectDocxTableRows(table);
  const activeVSpans = new Map<
    number,
    { readonly colSpan: number; remaining: number }
  >();
  let rowsXml = '';

  const emitContinuationAt = (
    col: number
  ): { readonly advance: number; readonly xml: string } | null => {
    const span = activeVSpans.get(col);
    if (!span) return null;
    const gridSpanXml =
      span.colSpan > 1 ? `<w:gridSpan w:val="${span.colSpan}"/>` : '';
    span.remaining -= 1;
    if (span.remaining <= 0) activeVSpans.delete(col);
    return {
      advance: span.colSpan,
      xml: `<w:tc><w:tcPr>${gridSpanXml}<w:vMerge/></w:tcPr><w:p/></w:tc>`,
    };
  };

  for (const row of tableRows) {
    let cellsXml = '';
    let col = 0;

    for (const cell of row.children) {
      if (!isElementNode(cell)) continue;
      let cont = emitContinuationAt(col);
      while (cont) {
        cellsXml += cont.xml;
        col += cont.advance;
        cont = emitContinuationAt(col);
      }

      const rawCs =
        typeof cell.colSpan === 'number' && Number.isFinite(cell.colSpan)
          ? Math.floor(cell.colSpan)
          : 1;
      const cs = Math.max(1, Math.min(MAX_DOCX_COL_SPAN, rawCs));
      const rawRs =
        typeof cell.rowSpan === 'number' && Number.isFinite(cell.rowSpan)
          ? Math.floor(cell.rowSpan)
          : 1;
      const rs = Math.max(1, Math.min(MAX_DOCX_COL_SPAN, rawRs));

      const prParts: string[] = [];
      if (cs > 1) prParts.push(`<w:gridSpan w:val="${cs}"/>`);
      if (rs > 1) {
        prParts.push('<w:vMerge w:val="restart"/>');
        activeVSpans.set(col, { colSpan: cs, remaining: rs - 1 });
      }
      const tcPr =
        prParts.length > 0 ? `<w:tcPr>${prParts.join('')}</w:tcPr>` : '';
      cellsXml += `<w:tc>${tcPr}${renderDocxCellParagraphs(cell.children)}</w:tc>`;
      col += cs;
    }

    const trailingCols = [...activeVSpans.keys()]
      .filter((c) => c >= col)
      .sort((a, b) => a - b);
    for (const tc of trailingCols) {
      const cont = emitContinuationAt(tc);
      if (cont) cellsXml += cont.xml;
    }

    if (cellsXml.length === 0) cellsXml = '<w:tc><w:p/></w:tc>';
    rowsXml += `<w:tr>${cellsXml}</w:tr>`;
  }
  if (rowsXml.length === 0) {
    rowsXml = '<w:tr><w:tc><w:p/></w:tc></w:tr>';
  }
  return `<w:tbl><w:tblGrid>${gridCols}</w:tblGrid>${rowsXml}</w:tbl>`;
}

// O(n) linear stripper for Word HTML comments and downlevel-revealed conditionals (<![if ...]>).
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
      const endComment = raw.indexOf('-->', idx + 4);
      const endIf = raw.indexOf('<![endif]-->', idx + 4);
      // Downlevel-revealed conditional (e.g. <!--[if !mso]><!--><p>...</p><!--<![endif]-->):
      // strip only the opening comment tag so visible HTML inside is preserved.
      if (endComment !== -1 && (endIf === -1 || endComment < endIf)) {
        i = endComment + 3;
        continue;
      }
      if (endIf !== -1) {
        i = endIf + '<![endif]-->'.length;
        continue;
      }
      i = endComment === -1 ? n : endComment + 3;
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
      body += renderDocxTable(block);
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
