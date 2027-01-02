import {
  type DocumentJSON,
  type EditorSchema,
  isElementNode,
  type NodeJSON,
} from '../../core';
import { DOCX_REVIEW_RECORD_COLLECTION } from './types';
import { fnv1a64Hex } from './units';
import {
  isMathNamespace,
  isWordElement,
  readRevisionWrapperKind,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlElements,
  xmlGetAttribute,
  xmlNextElementSibling,
  xmlTextContent,
  type XmlDocument,
  type XmlElement,
} from './xmlTree';

export const REVIEW_PART_NAMESPACE = 'urn:platejs:docx:review:1';
export const REVIEW_DOCUMENT_BINDING_NAME = 'review-document';

const REVIEW_RECORD_SETS: ReadonlySet<string> = new Set([
  DOCX_REVIEW_RECORD_COLLECTION,
]);

type DocxRecords = NonNullable<DocumentJSON['records']>;

type ReviewPartBinding = Readonly<{
  fingerprint: string;
  name: string;
  nodes: readonly NodeJSON[];
}>;

export type ReviewPart = Readonly<{
  bindings: readonly ReviewPartBinding[];
  layout?: Readonly<Record<string, string>>;
  records?: DocxRecords;
  version: 1;
}>;

const encodeLayoutNodes = (
  nodes: readonly NodeJSON[],
  schema: EditorSchema,
  out: string[]
): number => {
  let total = 0;
  let pendingText = 0;
  const flushText = () => {
    if (pendingText > 0) {
      out.push(`T:${pendingText}`);
      pendingText = 0;
    }
  };
  for (const node of nodes) {
    if (isElementNode(node)) {
      flushText();
      if (schema.nodes.get(node.type)?.void) {
        out.push('V:1');
        total += 1;
      } else {
        const inner: string[] = [];
        const innerWidth = encodeLayoutNodes(node.children, schema, inner);
        const w = innerWidth + 2;
        out.push(`E:${w}(${inner.join(',')})`);
        total += w;
      }
    } else {
      pendingText += node.text.length;
      total += node.text.length;
    }
  }
  flushText();
  return total;
};

/** Structural width fingerprint per root so sidecar review offsets are only applied when coordinates match. */
export const computeReviewLayoutMap = (
  document: DocumentJSON,
  schema: EditorSchema
): Readonly<Record<string, string>> => {
  const layout: Record<string, string> = {};
  const hashNodes = (nodes: readonly NodeJSON[]): string => {
    const tokens: string[] = [];
    encodeLayoutNodes(nodes, schema, tokens);
    return fnv1a64Hex(tokens.join(','));
  };
  layout.main = hashNodes(document.children);
  if (document.roots) {
    for (const [name, nodes] of Object.entries(document.roots)) {
      layout[name] = hashNodes(nodes);
    }
  }
  return Object.freeze(layout);
};

export const isCustomXmlItem = (part: string) =>
  /^customXml\/item\d+\.xml$/.test(part);

export const filterAuthoredReviewRecords = (
  records: DocxRecords | undefined
): DocxRecords | undefined => {
  if (!records) return undefined;
  const filtered: Record<string, DocxRecords[string]> = {};
  let hasEntries = false;
  for (const [key, value] of Object.entries(records)) {
    if (!REVIEW_RECORD_SETS.has(key)) continue;
    filtered[key] = value;
    hasEntries = true;
  }
  return hasEntries ? filtered : undefined;
};

export const reviewPackageKeys = (
  _document: XmlDocument,
  _parts?: Readonly<{
    numbering?: XmlDocument;
    relationships?: XmlDocument;
    styles?: XmlDocument;
  }>,
  _readPart?: (path: string) => Uint8Array | undefined
): ReadonlyMap<string, string> => new Map();

const RUN_PROP_NAMES = [
  'b',
  'i',
  'u',
  'strike',
  'dstrike',
  'color',
  'shd',
  'highlight',
  'sz',
  'rStyle',
  'vertAlign',
] as const;

const summarizeRunPr = (rPr: XmlElement | undefined): string => {
  if (!rPr) return '';
  const parts: string[] = [];
  for (const name of RUN_PROP_NAMES) {
    const child = wordChild(rPr, name);
    if (!child) continue;
    const val = wordAttr(child, name === 'shd' ? 'fill' : 'val') ?? '1';
    parts.push(`${name}=${val}`);
  }
  const change = wordChild(rPr, 'rPrChange');
  if (change) {
    parts.push(
      `rPrChange:${wordAttr(change, 'author') ?? ''}(${summarizeRunPr(wordChild(change, 'rPr'))})`
    );
  }
  return parts.join(',');
};

const summarizePPr = (pPr: XmlElement | undefined): string => {
  if (!pPr) return '';
  const parts: string[] = [];
  const pStyle = wordChild(pPr, 'pStyle');
  if (pStyle) parts.push(`s=${wordAttr(pStyle, 'val') ?? ''}`);
  const jc = wordChild(pPr, 'jc');
  if (jc) parts.push(`jc=${wordAttr(jc, 'val') ?? ''}`);
  const numPr = wordChild(pPr, 'numPr');
  if (numPr) {
    parts.push(
      `num=${wordAttr(wordChild(numPr, 'numId'), 'val') ?? ''}:${wordAttr(wordChild(numPr, 'ilvl'), 'val') ?? ''}`
    );
  }
  const ind = wordChild(pPr, 'ind');
  if (ind) {
    parts.push(
      `ind=${wordAttr(ind, 'left') ?? wordAttr(ind, 'start') ?? ''}:${wordAttr(ind, 'right') ?? wordAttr(ind, 'end') ?? ''}:${wordAttr(ind, 'firstLine') ?? ''}:${wordAttr(ind, 'hanging') ?? ''}`
    );
  }
  const spacing = wordChild(pPr, 'spacing');
  if (spacing) {
    parts.push(
      `sp=${wordAttr(spacing, 'before') ?? ''}:${wordAttr(spacing, 'after') ?? ''}:${wordAttr(spacing, 'line') ?? ''}`
    );
  }
  if (wordChild(pPr, 'keepNext')) parts.push('kn=1');
  if (wordChild(pPr, 'keepLines')) parts.push('kl=1');
  const tabs = wordChild(pPr, 'tabs');
  if (tabs) {
    const tabParts = xmlChildElements(tabs)
      .filter((c) => isWordElement(c, 'tab'))
      .map((c) => `${wordAttr(c, 'val') ?? ''}:${wordAttr(c, 'pos') ?? ''}`);
    if (tabParts.length > 0) parts.push(`tabs=${tabParts.join(';')}`);
  }
  const rPr = wordChild(pPr, 'rPr');
  if (rPr) {
    for (const c of xmlChildElements(rPr)) {
      if (readRevisionWrapperKind(c)) {
        parts.push(`pb:${c.local}:${wordAttr(c, 'author') ?? ''}`);
      }
    }
  }
  const pPrChange = wordChild(pPr, 'pPrChange');
  if (pPrChange) {
    parts.push(
      `pPrChange:${wordAttr(pPrChange, 'author') ?? ''}(${summarizePPr(wordChild(pPrChange, 'pPr'))})`
    );
  }
  return parts.join(',');
};

const fingerprintElement = (el: XmlElement, out: string[]): void => {
  if (isMathNamespace(el.uri)) {
    if (el.local === 't') out.push(`mt:${xmlTextContent(el)}`);
    else {
      out.push(`<m:${el.local}>`);
      for (const c of xmlChildElements(el)) fingerprintElement(c, out);
      out.push(`</m:${el.local}>`);
    }
    return;
  }
  if (!isWordElement(el)) return;
  if (el.local === 'bookmarkStart' || el.local === 'bookmarkEnd') return;
  if (readRevisionWrapperKind(el)) {
    out.push(`<${el.local}:${wordAttr(el, 'author') ?? ''}>`);
    for (const c of xmlChildElements(el)) fingerprintElement(c, out);
    out.push(`</${el.local}>`);
    return;
  }
  if (el.local === 'p') {
    out.push(`<p:${summarizePPr(wordChild(el, 'pPr'))}>`);
    for (const c of xmlChildElements(el)) {
      if (!isWordElement(c, 'pPr')) fingerprintElement(c, out);
    }
    out.push('</p>');
    return;
  }
  if (el.local === 'r') {
    out.push(`<r:${summarizeRunPr(wordChild(el, 'rPr'))}>`);
    for (const c of xmlChildElements(el)) {
      if (!isWordElement(c, 'rPr')) fingerprintElement(c, out);
    }
    out.push('</r>');
    return;
  }
  if (
    el.local === 't' ||
    el.local === 'delText' ||
    el.local === 'instrText' ||
    el.local === 'delInstrText'
  ) {
    out.push(`${el.local}:${xmlTextContent(el)}`);
    return;
  }
  if (el.local === 'br' || el.local === 'tab') {
    out.push(`${el.local}:${wordAttr(el, 'type') ?? ''}`);
    return;
  }
  if (el.local === 'hyperlink') {
    out.push(
      `<link:${wordAttr(el, 'anchor') ?? ''}:${xmlGetAttribute(el, 'id') ?? ''}>`
    );
    for (const c of xmlChildElements(el)) fingerprintElement(c, out);
    out.push('</link>');
    return;
  }
  if (el.local === 'fldSimple') {
    out.push(`<fld:${wordAttr(el, 'instr') ?? ''}>`);
    for (const c of xmlChildElements(el)) fingerprintElement(c, out);
    out.push('</fld>');
    return;
  }
  if (
    el.local === 'tblPrChange' ||
    el.local === 'tblGridChange' ||
    el.local === 'trPrChange' ||
    el.local === 'tcPrChange' ||
    el.local === 'cellIns' ||
    el.local === 'cellDel'
  ) {
    out.push(`trev:${el.local}:${wordAttr(el, 'author') ?? ''}`);
    return;
  }
  if (el.local === 'trPr') {
    for (const c of xmlChildElements(el)) {
      if (readRevisionWrapperKind(c) || isWordElement(c, 'trPrChange')) {
        out.push(`trrev:${c.local}:${wordAttr(c, 'author') ?? ''}`);
      }
    }
    return;
  }
  if (el.local === 'tbl' || el.local === 'tr' || el.local === 'tc') {
    out.push(`<${el.local}>`);
    for (const c of xmlChildElements(el)) fingerprintElement(c, out);
    out.push(`</${el.local}>`);
    return;
  }
  for (const c of xmlChildElements(el)) fingerprintElement(c, out);
};

const fingerprintNumbering = (
  numbering: XmlDocument | undefined,
  out: string[]
): void => {
  if (!numbering) return;
  for (const child of xmlChildElements(numbering.root)) {
    if (isWordElement(child, 'abstractNum')) {
      const id = wordAttr(child, 'abstractNumId') ?? '';
      const lvls = xmlChildElements(child)
        .filter((c) => isWordElement(c, 'lvl'))
        .map((lvl) => {
          const ilvl = wordAttr(lvl, 'ilvl') ?? '';
          const fmt = wordAttr(wordChild(lvl, 'numFmt'), 'val') ?? '';
          const txt = wordAttr(wordChild(lvl, 'lvlText'), 'val') ?? '';
          const start = wordAttr(wordChild(lvl, 'start'), 'val') ?? '';
          const restart = wordAttr(wordChild(lvl, 'lvlRestart'), 'val') ?? '';
          return `${ilvl}:${fmt}:${txt}:${start}:${restart}`;
        });
      out.push(`anum:${id}(${lvls.join('|')})`);
    } else if (isWordElement(child, 'num')) {
      const id = wordAttr(child, 'numId') ?? '';
      const abs = wordAttr(wordChild(child, 'abstractNumId'), 'val') ?? '';
      out.push(`num:${id}=${abs}`);
    }
  }
};

export const computeReviewDocumentFingerprint = (
  document: XmlDocument,
  numbering?: XmlDocument
): string => {
  const body = wordChild(document.root, 'body') ?? document.root;
  const tokens: string[] = [];
  for (const c of xmlChildElements(body)) {
    if (!isWordElement(c, 'sectPr')) fingerprintElement(c, tokens);
  }
  fingerprintNumbering(numbering, tokens);
  return fnv1a64Hex(tokens.join('\0'));
};

export const reviewBindingBookmarks = (
  document: XmlDocument,
  names: ReadonlySet<string>
): ReadonlyMap<string, Readonly<{ end?: XmlElement; start: XmlElement }>> => {
  const byId = new Map<string, string>();
  const out = new Map<string, { end?: XmlElement; start: XmlElement }>();
  for (const el of xmlElements(document)) {
    if (!isWordElement(el)) continue;
    if (el.local === 'bookmarkStart') {
      const id = wordAttr(el, 'id');
      const name = wordAttr(el, 'name');
      if (id && name && names.has(name)) {
        byId.set(id, name);
        out.set(name, { start: el });
      }
    } else if (el.local === 'bookmarkEnd') {
      const id = wordAttr(el, 'id');
      const name = id ? byId.get(id) : undefined;
      const entry = name ? out.get(name) : undefined;
      if (entry && !entry.end) entry.end = el;
    }
  }
  return out;
};

const topLevelBlockOf = (el: XmlElement): XmlElement | null => {
  let cur: XmlElement | null = el;
  while (
    cur?.parent &&
    !(isWordElement(cur.parent) && cur.parent.local === 'body')
  ) {
    cur = cur.parent;
  }
  return cur;
};

export const reviewBindingFingerprints = (
  bookmarks: ReadonlyMap<
    string,
    Readonly<{ end?: XmlElement; start: XmlElement }>
  >,
  _keys: ReadonlyMap<string, string>
): ReadonlyMap<string, string> => {
  const fps = new Map<string, string>();
  for (const [name, { end, start }] of bookmarks) {
    if (!end) continue;
    const last = topLevelBlockOf(end);
    const tokens: string[] = [];
    let cur = topLevelBlockOf(start);
    let matched = false;
    while (cur) {
      fingerprintElement(cur, tokens);
      if (cur === last) {
        matched = true;
        break;
      }
      cur = xmlNextElementSibling(cur);
    }
    if (matched) fps.set(name, fnv1a64Hex(tokens.join('\0')));
  }
  return fps;
};

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const parseReviewPart = (source: string): ReviewPart | null => {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return null;
  }
  if (
    !isRec(value) ||
    value.version !== 1 ||
    !Array.isArray(value.bindings) ||
    !value.bindings.every(
      (b) =>
        isRec(b) &&
        typeof b.name === 'string' &&
        typeof b.fingerprint === 'string' &&
        Array.isArray(b.nodes) &&
        b.nodes.length > 0
    )
  ) {
    return null;
  }
  const layout =
    value.layout !== undefined &&
    isRec(value.layout) &&
    Object.values(value.layout).every((v) => typeof v === 'string')
      ? Object.freeze({ ...(value.layout as Record<string, string>) })
      : undefined;
  const records =
    value.records !== undefined && isRec(value.records)
      ? filterAuthoredReviewRecords(value.records as DocxRecords)
      : undefined;
  return Object.freeze({
    bindings: Object.freeze(value.bindings as ReviewPartBinding[]),
    ...(layout ? { layout } : {}),
    ...(records ? { records } : {}),
    version: 1,
  });
};
