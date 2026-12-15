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

function escapeXml(value: string): string {
  return value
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

function renderDocxTable(table: ElementNode): string {
  const map = TableMap.get(table);
  const gridCols = Array.from(
    { length: Math.max(1, map.width) },
    () => '<w:gridCol w:w="2400"/>'
  ).join('');
  let rowsXml = '';
  for (const row of table.children) {
    if (!isElementNode(row)) continue;
    let cellsXml = '';
    for (const cell of row.children) {
      if (!isElementNode(cell)) continue;
      const cs =
        typeof cell.colSpan === 'number' && cell.colSpan > 1 ? cell.colSpan : 1;
      const tcPr = cs > 1 ? `<w:tcPr><w:gridSpan w:val="${cs}"/></w:tcPr>` : '';
      cellsXml += `<w:tc>${tcPr}<w:p>${renderDocxRuns(cell.children)}</w:p></w:tc>`;
    }
    rowsXml += `<w:tr>${cellsXml}</w:tr>`;
  }
  return `<w:tbl><w:tblGrid>${gridCols}</w:tblGrid>${rowsXml}</w:tbl>`;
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
  const cleaned = wordHtml.replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, '');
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
