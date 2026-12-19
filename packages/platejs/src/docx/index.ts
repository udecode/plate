import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isTextNode,
} from '../core';
import { compileHtmlToNodes } from '../core/html-parse';

/** Checks whether the host runtime provides a browser `DOMParser`. */
export const hasDocxDomParser = (): boolean => typeof DOMParser !== 'undefined';

/** Parses a Word clipboard HTML string into a browser DOM `Document`. */
export const parseDocxHtml = (source: string): Document =>
  new DOMParser().parseFromString(source, 'text/html');

function escapeXmlText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0xff_fe ||
      code === 0xff_ff
    ) {
      continue;
    }
    const ch = text[i];
    if (ch === '&') out += '&amp;';
    else if (ch === '<') out += '&lt;';
    else if (ch === '>') out += '&gt;';
    else out += ch;
  }
  return out;
}

function serializeRunsXml(children: readonly Descendant[]): string {
  let out = '';
  for (const child of children) {
    if (isTextNode(child)) {
      const cleaned = escapeXmlText(child.text);
      const rPr: string[] = [];
      if (child.bold) rPr.push('<w:b/>');
      if (child.italic) rPr.push('<w:i/>');
      if (child.underline) rPr.push('<w:u w:val="single"/>');
      if (child.strikethrough) rPr.push('<w:strike/>');
      const rPrXml = rPr.length > 0 ? `<w:rPr>${rPr.join('')}</w:rPr>` : '';
      out += `<w:r>${rPrXml}<w:t xml:space="preserve">${cleaned}</w:t></w:r>`;
    } else if (isElementNode(child)) {
      out += serializeRunsXml(child.children);
    }
  }
  return out;
}

function serializeBlockXml(node: Descendant): string {
  if (isTextNode(node)) {
    return `<w:p>${serializeRunsXml([node])}</w:p>`;
  }
  if (node.type === 'table') {
    let rows = '';
    for (const row of node.children) {
      if (!isElementNode(row)) continue;
      let cells = '';
      for (const cell of row.children) {
        if (!isElementNode(cell)) continue;
        const inner = cell.children.map(serializeBlockXml).join('');
        cells += `<w:tc>${inner || '<w:p/>'}</w:tc>`;
      }
      rows += `<w:tr>${cells}</w:tr>`;
    }
    return `<w:tbl>${rows}</w:tbl>`;
  }
  return `<w:p>${serializeRunsXml(node.children)}</w:p>`;
}

/** Serializes a Plate document or node array into minimal WordprocessingML XML. */
export function exportDocxXml(
  source: DocumentValue | readonly Descendant[]
): string {
  const blocks: readonly Descendant[] = Array.isArray(source)
    ? source
    : (source as DocumentValue).children;
  const body = blocks.map(serializeBlockXml).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
}

/** Strips MS Office downlevel-hidden conditionals while preserving downlevel-revealed HTML content. */
function stripWordConditionalComments(html: string): string {
  return html
    .replace(/<!--\[if\s+!mso\]><!-->([\s\S]*?)<!--<!\[endif\]-->/gi, '$1')
    .replace(/<!\[if[^\]]*\]>/gi, '')
    .replace(/<!\[endif\]>/gi, '')
    .replace(/<!--\[if[^\]]*\]>[\s\S]*?<!\[endif\]-->/gi, '');
}

/** Imports Word HTML clipboard markup into Plate descendant nodes. */
export function importDocxHtml(html: string): readonly Descendant[] {
  return compileHtmlToNodes(stripWordConditionalComments(html));
}
