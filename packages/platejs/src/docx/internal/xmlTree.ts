const XML_NS = 'http://www.w3.org/XML/1998/namespace';
export const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';
export const WORD_MAIN_NAMESPACE =
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const STRICT_WORD_MAIN_NAMESPACE =
  'http://purl.oclc.org/ooxml/wordprocessingml/main';
export const WORD_MATH_NAMESPACE =
  'http://schemas.openxmlformats.org/officeDocument/2006/math';
export const STRICT_WORD_MATH_NAMESPACE =
  'http://purl.oclc.org/ooxml/officeDocument/math';
export const RELATIONSHIPS_NAMESPACE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const STRICT_RELATIONSHIPS_NAMESPACE =
  'http://purl.oclc.org/ooxml/officeDocument/relationships';

const OOX = 'http://schemas.openxmlformats.org';
const MS = 'http://schemas.microsoft.com/office/word';
export const NS = {
  a: `${OOX}/drawingml/2006/main`,
  cdr: `${OOX}/drawingml/2006/chartDrawing`,
  coreProperties: `${OOX}/package/2006/metadata/core-properties`,
  corePropertiesRelation: `${OOX}/package/2006/relationships/metadata/core-properties`,
  customXml: `${OOX}/officeDocument/2006/customXml`,
  dc: 'http://purl.org/dc/elements/1.1/',
  dcmitype: 'http://purl.org/dc/dcmitype/',
  dcterms: 'http://purl.org/dc/terms/',
  footers: `${RELATIONSHIPS_NAMESPACE}/footer`,
  hyperlinks: `${RELATIONSHIPS_NAMESPACE}/hyperlink`,
  images: `${RELATIONSHIPS_NAMESPACE}/image`,
  m: WORD_MATH_NAMESPACE,
  o: 'urn:schemas-microsoft-com:office:office',
  officeDocumentRelation: `${RELATIONSHIPS_NAMESPACE}/officeDocument`,
  pic: `${OOX}/drawingml/2006/picture`,
  r: RELATIONSHIPS_NAMESPACE,
  sl: `${OOX}/schemaLibrary/2006/main`,
  v: 'urn:schemas-microsoft-com:vml',
  ve: `${OOX}/markup-compatibility/2006`,
  vt: `${OOX}/officeDocument/2006/docPropsVTypes`,
  w: WORD_MAIN_NAMESPACE,
  w10: 'urn:schemas-microsoft-com:office:word',
  w14: `${MS}/2010/wordml`,
  w15: `${MS}/2012/wordml`,
  w16cex: `${MS}/2018/wordml/cex`,
  w16cid: `${MS}/2016/wordml/cid`,
  wne: `${MS}/2006/wordml`,
  wp: `${OOX}/drawingml/2006/wordprocessingDrawing`,
  xsi: 'http://www.w3.org/2001/XMLSchema-instance',
} as const;

export type XmlAttribute = {
  local: string;
  name: string;
  prefix: string;
  uri: string;
  value: string;
};
export type XmlTag = {
  attributes: Record<string, XmlAttribute>;
  isSelfClosing: boolean;
  local: string;
  name: string;
  ns: Record<string, string>;
  prefix: string;
  uri: string;
};
type XmlEventMap = {
  cdata: (value: string) => void;
  closetag: (tag: XmlTag, position: number) => void;
  comment: (value: string) => void;
  doctype: (value: string) => void;
  opentag: (tag: XmlTag, position: number) => void;
  processinginstruction: (pi: { body: string; target: string }) => void;
  text: (value: string) => void;
};
type XmlTextNode = { kind: 'text'; parent: XmlElement | null; value: string };
export type XmlElement = {
  attributes: XmlAttribute[];
  children: XmlNode[];
  kind: 'element';
  local: string;
  name: string;
  parent: XmlElement | null;
  prefix: string;
  startCodeUnit?: number;
  uri: string;
};
export type XmlNode = XmlElement | XmlTextNode;
export type XmlDocument = { declaration?: string; root: XmlElement };
export type XmlRaw = Readonly<{ __xmlRaw: true; xml: string }>;
export type XmlChild = XmlRaw | false | string | null | undefined;
export type XmlAttributes = Readonly<
  Record<string, boolean | number | string | undefined>
>;

const XML_DECL_BODY_RE =
  /^version\s*=\s*(?:"1\.[0-9]+"|'1\.[0-9]+')(?:\s+encoding\s*=\s*(?:"[A-Za-z][A-Za-z0-9._-]*"|'[A-Za-z][A-Za-z0-9._-]*'))?(?:\s+standalone\s*=\s*(?:"(?:yes|no)"|'(?:yes|no)'))?$/;
const XML_DECLARATION =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const XML_DECLARATION_PREFIX = /^\s*(<\?xml[^?]*\?>\r?\n?)/;
const ILLEGAL_XML_RE =
  // eslint-disable-next-line no-control-regex -- XML 1.0 forbids these control characters.
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const ESCAPE_TEXT_FAST = /[&<>"]/;
const ESCAPE_ATTR_FAST = /[&<>"\t\n\r]/;
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  quot: '"',
};

// Bitmask LUT for ASCII 0..127: 1 = ws, 2 = NCNameStart, 4 = NameStart, 8 = NameChar.
const ASCII_LUT = new Uint8Array(128);
for (const c of [0x20, 0x09, 0x0a, 0x0d]) ASCII_LUT[c] |= 1;
for (let c = 0x41; c <= 0x5a; c += 1) ASCII_LUT[c] |= 14;
for (let c = 0x61; c <= 0x7a; c += 1) ASCII_LUT[c] |= 14;
ASCII_LUT[0x5f] |= 14;
ASCII_LUT[0x3a] |= 12;
for (let c = 0x30; c <= 0x39; c += 1) ASCII_LUT[c] |= 8;
ASCII_LUT[0x2d] |= 8;
ASCII_LUT[0x2e] |= 8;

const NC_RANGES = [
  0xc0, 0xd6, 0xd8, 0xf6, 0xf8, 0x2_ff, 0x3_70, 0x3_7d, 0x3_7f, 0x1f_ff,
  0x20_0c, 0x20_0d, 0x20_70, 0x21_8f, 0x2c_00, 0x2f_ef, 0x30_01, 0xd7_ff,
  0xf9_00, 0xfd_cf, 0xfd_f0, 0xff_fd, 0x1_00_00, 0xe_ff_ff,
];

const isNcNameStart = (cp: number) => {
  if (cp < 128) return (ASCII_LUT[cp] & 2) !== 0;
  for (let i = 0; i < NC_RANGES.length; i += 2) {
    if (cp >= NC_RANGES[i] && cp <= NC_RANGES[i + 1]) return true;
  }
  return false;
};
const isNameChar = (cp: number) =>
  cp < 128
    ? (ASCII_LUT[cp] & 8) !== 0
    : cp === 0xb7 ||
      (cp >= 0x03_00 && cp <= 0x03_6f) ||
      (cp >= 0x20_3f && cp <= 0x20_40) ||
      isNcNameStart(cp);
const isValidXmlChar = (cp: number) =>
  cp === 0x09 ||
  cp === 0x0a ||
  cp === 0x0d ||
  (cp >= 0x20 && cp <= 0xd7_ff) ||
  (cp >= 0xe0_00 && cp <= 0xff_fd) ||
  (cp >= 0x1_00_00 && cp <= 0x10_ff_ff);

const normEol = (v: string) =>
  v.includes('\r') ? v.replaceAll('\r\n', '\n').replaceAll('\r', '\n') : v;

const decodeXmlEntities = (raw: string, attrWs: boolean): string | null => {
  const norm = normEol(raw);
  if (!norm.includes('&')) {
    return attrWs && (norm.includes('\t') || norm.includes('\n'))
      ? norm.replaceAll(/[\t\n]/g, ' ')
      : norm;
  }
  let out = '';
  let seg = 0;
  for (let i = 0; i < norm.length;) {
    const ch = norm.charCodeAt(i);
    if (ch === 0x26) {
      if (i > seg) out += norm.slice(seg, i);
      const semi = norm.indexOf(';', i + 1);
      if (semi <= i + 1) return null;
      const ent = norm.slice(i + 1, semi);
      if (Object.hasOwn(NAMED_ENTITIES, ent)) out += NAMED_ENTITIES[ent];
      else if (ent.startsWith('#')) {
        const hex = ent[1] === 'x' || ent[1] === 'X';
        const d = hex ? ent.slice(2) : ent.slice(1);
        if (!(hex ? /^[0-9a-fA-F]+$/ : /^[0-9]+$/).test(d)) return null;
        const cp = hex ? Number.parseInt(d, 16) : Number.parseInt(d, 10);
        if (!Number.isSafeInteger(cp) || !isValidXmlChar(cp)) return null;
        out += String.fromCodePoint(cp);
      } else return null;
      i = semi + 1;
      seg = i;
    } else if (attrWs && (ch === 0x09 || ch === 0x0a)) {
      if (i > seg) out += norm.slice(seg, i);
      out += ' ';
      i += 1;
      seg = i;
    } else {
      i += 1;
    }
  }
  return seg < norm.length ? out + norm.slice(seg) : out;
};

const splitQName = (name: string) => {
  const colon = name.indexOf(':');
  if (colon === -1) {
    const c = name.codePointAt(0);
    return c !== undefined && isNcNameStart(c)
      ? { local: name, prefix: '' }
      : null;
  }
  if (
    colon === 0 ||
    colon === name.length - 1 ||
    name.includes(':', colon + 1)
  ) {
    return null;
  }
  const prefix = name.slice(0, colon);
  const local = name.slice(colon + 1);
  const pf = prefix.codePointAt(0);
  const lf = local.codePointAt(0);
  return pf !== undefined &&
    isNcNameStart(pf) &&
    lf !== undefined &&
    isNcNameStart(lf)
    ? { local, prefix }
    : null;
};

const resolveTagAttributes = (
  tagName: string,
  tagParts: { local: string; prefix: string },
  rawAttrs: ReadonlyArray<{ name: string; value: string }>,
  parentNs: Record<string, string>
) => {
  let ns = parentNs;
  let copied = false;
  const copyNs = () => {
    if (!copied) {
      ns = Object.assign(Object.create(null), parentNs);
      copied = true;
    }
  };
  for (const attr of rawAttrs) {
    if (attr.name === 'xmlns') {
      if (attr.value === XML_NS || attr.value === XMLNS_NAMESPACE) {
        return { error: 'Illegal default namespace URI.', ok: false as const };
      }
      copyNs();
      ns[''] = attr.value;
    } else if (attr.name.startsWith('xmlns:')) {
      const p = attr.name.slice(6);
      const pf = p.codePointAt(0);
      if (
        !p ||
        pf === undefined ||
        !isNcNameStart(pf) ||
        p.includes(':') ||
        p === 'xmlns' ||
        (p === 'xml' && attr.value !== XML_NS) ||
        (p !== 'xml' && attr.value === XML_NS) ||
        attr.value === XMLNS_NAMESPACE ||
        attr.value === ''
      ) {
        return {
          error: `Invalid namespace binding "${attr.name}".`,
          ok: false as const,
        };
      }
      copyNs();
      ns[p] = attr.value;
    }
  }
  const tagUri = tagParts.prefix ? ns[tagParts.prefix] : ns[''];
  if (tagParts.prefix && tagUri === undefined) {
    return {
      error: `Unbound namespace prefix "${tagParts.prefix}" on <${tagName}>.`,
      ok: false as const,
    };
  }
  const attributes: Record<string, XmlAttribute> = Object.create(null);
  const seen = new Set<string>();
  for (const attr of rawAttrs) {
    if (attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) {
      const pref = attr.name.length > 5;
      attributes[attr.name] = {
        local: pref ? attr.name.slice(6) : 'xmlns',
        name: attr.name,
        prefix: pref ? 'xmlns' : '',
        uri: XMLNS_NAMESPACE,
        value: attr.value,
      };
      continue;
    }
    const parts = splitQName(attr.name);
    if (!parts) {
      return {
        error: `Invalid attribute name "${attr.name}".`,
        ok: false as const,
      };
    }
    const uri = parts.prefix ? ns[parts.prefix] : '';
    if (parts.prefix && uri === undefined) {
      return {
        error: `Unbound prefix "${parts.prefix}" on "${attr.name}".`,
        ok: false as const,
      };
    }
    const key = `${uri}\0${parts.local}`;
    if (seen.has(key)) {
      return {
        error: `Duplicate expanded attribute "${attr.name}" in <${tagName}>.`,
        ok: false as const,
      };
    }
    seen.add(key);
    attributes[attr.name] = {
      local: parts.local,
      name: attr.name,
      prefix: parts.prefix,
      uri: uri ?? '',
      value: attr.value,
    };
  }
  return { attributes, ns, ok: true as const, uri: tagUri ?? '' };
};

export function scanXml(xml: string, listeners: Partial<XmlEventMap>): void {
  if (ILLEGAL_XML_RE.test(xml)) {
    ILLEGAL_XML_RE.lastIndex = 0;
    throw new Error('XML contains illegal XML 1.0 characters.');
  }
  ILLEGAL_XML_RE.lastIndex = 0;

  const len = xml.length;
  let pos = len > 0 && xml.charCodeAt(0) === 0xfe_ff ? 1 : 0;
  const stack: XmlTag[] = [];
  const baseNs: Record<string, string> = Object.assign(Object.create(null), {
    '': '',
    xml: XML_NS,
    xmlns: XMLNS_NAMESPACE,
  });
  let sawRoot = false;
  let sawDoctype = false;
  let sawContentBeforeDecl = false;

  const readName = (): string | null => {
    if (pos >= len) return null;
    const start = pos;
    const c0 = xml.charCodeAt(pos);
    if (c0 < 128) {
      if ((ASCII_LUT[c0] & 4) === 0) return null;
      pos += 1;
    } else {
      const first = xml.codePointAt(pos);
      if (first === undefined || !(first === 0x3a || isNcNameStart(first))) {
        return null;
      }
      pos += first > 0xff_ff ? 2 : 1;
    }
    while (pos < len) {
      const ch = xml.charCodeAt(pos);
      if (ch < 128) {
        if ((ASCII_LUT[ch] & 8) === 0) break;
        pos += 1;
      } else {
        const cp = xml.codePointAt(pos);
        if (cp === undefined || !isNameChar(cp)) break;
        pos += cp > 0xff_ff ? 2 : 1;
      }
    }
    return xml.slice(start, pos);
  };
  const skipWs = () => {
    const start = pos;
    while (pos < len) {
      const c = xml.charCodeAt(pos);
      if (c >= 128 || (ASCII_LUT[c] & 1) === 0) break;
      pos += 1;
    }
    return pos - start;
  };

  while (pos < len) {
    const nextTag = xml.indexOf('<', pos);
    const lt = nextTag === -1 ? len : nextTag;
    if (lt > pos) {
      const rawText = xml.slice(pos, lt);
      pos = lt;
      if (stack.length === 0) {
        if (rawText.trim().length > 0) {
          throw new Error('Unexpected text outside root element.');
        }
        sawContentBeforeDecl = true;
      } else {
        if (rawText.includes(']]>')) {
          throw new Error('Unexpected "]]>" in character data.');
        }
        const decoded = decodeXmlEntities(rawText, false);
        if (decoded === null) throw new Error('Malformed entity reference.');
        if (decoded.length > 0) listeners.text?.(decoded);
      }
    }
    if (pos === len) break;
    if (pos + 1 >= len) throw new Error('Unexpected end of XML after "<".');
    const next = xml.charCodeAt(pos + 1);

    if (next === 0x3f) {
      const end = xml.indexOf('?>', pos + 2);
      if (end === -1) throw new Error('Unterminated processing instruction.');
      pos += 2;
      const target = readName();
      if (!target || target.includes(':')) {
        throw new Error('Invalid processing instruction target.');
      }
      if (pos < end) {
        const wc = xml.charCodeAt(pos);
        if (wc >= 128 || (ASCII_LUT[wc] & 1) === 0) {
          throw new Error('Expected whitespace after PI target.');
        }
      }
      const body = xml.slice(pos, end).trim();
      pos = end + 2;
      if (target.toLowerCase() === 'xml') {
        if (
          target !== 'xml' ||
          sawContentBeforeDecl ||
          sawRoot ||
          stack.length > 0 ||
          !XML_DECL_BODY_RE.test(body)
        ) {
          throw new Error('Invalid XML declaration.');
        }
        sawContentBeforeDecl = true;
      } else {
        sawContentBeforeDecl = true;
        listeners.processinginstruction?.({ body, target });
      }
      continue;
    }

    if (next === 0x21) {
      sawContentBeforeDecl = true;
      if (xml.startsWith('<!--', pos)) {
        const end = xml.indexOf('-->', pos + 4);
        if (end === -1) throw new Error('Unterminated XML comment.');
        const content = xml.slice(pos + 4, end);
        if (content.includes('--') || content.endsWith('-')) {
          throw new Error('Invalid "--" inside XML comment.');
        }
        pos = end + 3;
        listeners.comment?.(normEol(content));
        continue;
      }
      if (xml.startsWith('<![CDATA[', pos)) {
        if (stack.length === 0) throw new Error('CDATA outside root element.');
        const end = xml.indexOf(']]>', pos + 9);
        if (end === -1) throw new Error('Unterminated CDATA section.');
        const content = normEol(xml.slice(pos + 9, end));
        pos = end + 3;
        listeners.cdata?.(content);
        continue;
      }
      if (xml.startsWith('<!DOCTYPE', pos)) {
        const ws = pos + 9 < len ? xml.charCodeAt(pos + 9) : 0;
        if (
          stack.length > 0 ||
          sawRoot ||
          sawDoctype ||
          ws >= 128 ||
          (ASCII_LUT[ws] & 1) === 0
        ) {
          throw new Error('Invalid DOCTYPE declaration.');
        }
        sawDoctype = true;
        let depth = 1;
        let inQuote = 0;
        let cursor = pos + 9;
        while (cursor < len && depth > 0) {
          if (inQuote === 0 && xml.startsWith('<!--', cursor)) {
            const cEnd = xml.indexOf('-->', cursor + 4);
            if (cEnd === -1) throw new Error('Unterminated DOCTYPE comment.');
            cursor = cEnd + 3;
            continue;
          }
          const c = xml.charCodeAt(cursor);
          cursor += 1;
          if (inQuote !== 0) {
            if (c === inQuote) inQuote = 0;
          } else if (c === 0x22 || c === 0x27) inQuote = c;
          else if (c === 0x3c) depth += 1;
          else if (c === 0x3e) depth -= 1;
        }
        listeners.doctype?.(xml.slice(pos + 9, Math.max(pos + 9, cursor - 1)));
        pos = cursor;
        if (depth !== 0) throw new Error('Unterminated DOCTYPE declaration.');
        continue;
      }
      throw new Error('Unsupported XML markup declaration.');
    }

    if (next === 0x2f) {
      pos += 2;
      const closeName = readName();
      if (!closeName) throw new Error('Invalid closing tag name.');
      skipWs();
      if (pos >= len || xml.charCodeAt(pos) !== 0x3e) {
        throw new Error(`Expected ">" to close </${closeName}>.`);
      }
      pos += 1;
      const openTag = stack.pop();
      if (!openTag || openTag.name !== closeName) {
        throw new Error(`Mismatched closing tag </${closeName}>.`);
      }
      listeners.closetag?.(openTag, pos);
      continue;
    }

    sawContentBeforeDecl = true;
    if (stack.length === 0 && sawRoot) throw new Error('Multiple XML roots.');
    pos += 1;
    const tagName = readName();
    const tagParts = tagName ? splitQName(tagName) : null;
    if (!tagName || !tagParts) throw new Error('Invalid opening tag name.');

    const rawAttrs: Array<{ name: string; value: string }> = [];
    const seenRaw = new Set<string>();
    let isSelfClosing = false;
    for (;;) {
      const ws = skipWs();
      if (pos >= len) throw new Error(`Unterminated tag <${tagName}>.`);
      const ch = xml.charCodeAt(pos);
      if (ch === 0x3e) {
        pos += 1;
        break;
      }
      if (ch === 0x2f) {
        if (pos + 1 >= len || xml.charCodeAt(pos + 1) !== 0x3e) {
          throw new Error(`Expected "/>" in <${tagName}>.`);
        }
        isSelfClosing = true;
        pos += 2;
        break;
      }
      if (ws === 0) throw new Error(`Missing whitespace in <${tagName}>.`);
      const attrName = readName();
      if (!attrName || seenRaw.has(attrName)) {
        throw new Error(`Invalid or duplicate attribute in <${tagName}>.`);
      }
      seenRaw.add(attrName);
      skipWs();
      if (pos >= len || xml.charCodeAt(pos) !== 0x3d) {
        throw new Error(`Expected "=" after "${attrName}".`);
      }
      pos += 1;
      skipWs();
      const quote = pos < len ? xml.charCodeAt(pos) : 0;
      if (quote !== 0x22 && quote !== 0x27) {
        throw new Error(`Attribute "${attrName}" must be quoted.`);
      }
      pos += 1;
      const valEnd = xml.indexOf(quote === 0x22 ? '"' : "'", pos);
      if (valEnd === -1) throw new Error(`Unterminated "${attrName}" value.`);
      const rawVal = xml.slice(pos, valEnd);
      if (rawVal.includes('<')) {
        throw new Error(`Unescaped "<" in "${attrName}".`);
      }
      const decodedVal = decodeXmlEntities(rawVal, true);
      if (decodedVal === null) throw new Error(`Bad entity in "${attrName}".`);
      rawAttrs.push({ name: attrName, value: decodedVal });
      pos = valEnd + 1;
    }

    const resolved = resolveTagAttributes(
      tagName,
      tagParts,
      rawAttrs,
      stack.at(-1)?.ns ?? baseNs
    );
    if (!resolved.ok) throw new Error(resolved.error);
    const tag: XmlTag = {
      attributes: resolved.attributes,
      isSelfClosing,
      local: tagParts.local,
      name: tagName,
      ns: resolved.ns,
      prefix: tagParts.prefix,
      uri: resolved.uri,
    };
    sawRoot = true;
    listeners.opentag?.(tag, pos);
    if (isSelfClosing) listeners.closetag?.(tag, pos);
    else stack.push(tag);
  }
  if (!sawRoot || stack.length > 0) throw new Error('Unclosed XML document.');
}

export const isWordNamespace = (uri: string | null | undefined) =>
  uri === WORD_MAIN_NAMESPACE || uri === STRICT_WORD_MAIN_NAMESPACE;
export const isMathNamespace = (uri: string | null | undefined) =>
  uri === WORD_MATH_NAMESPACE || uri === STRICT_WORD_MATH_NAMESPACE;
export const isRelationshipNamespace = (uri: string | null | undefined) =>
  uri === RELATIONSHIPS_NAMESPACE || uri === STRICT_RELATIONSHIPS_NAMESPACE;
export const isWordElement = (el: XmlElement | undefined, local?: string) =>
  el !== undefined &&
  isWordNamespace(el.uri) &&
  (local === undefined || el.local === local);

export const xmlElements = (target: XmlDocument | XmlElement): XmlElement[] => {
  const result: XmlElement[] = [];
  const visit = (node: XmlElement) => {
    result.push(node);
    for (const c of node.children) if (c.kind === 'element') visit(c);
  };
  visit('root' in target ? target.root : target);
  return result;
};

export const xmlChildElements = (
  element: XmlElement | undefined
): XmlElement[] => {
  if (!element) return [];
  const result: XmlElement[] = [];
  for (const c of element.children) if (c.kind === 'element') result.push(c);
  return result;
};

export const revisionTags = {
  delete: ['del', 'moveFrom'],
  insert: ['ins', 'moveTo'],
} as const;
export type RevisionWrapperKind =
  (typeof revisionTags)[keyof typeof revisionTags][number];
export const readRevisionWrapperKind = (
  node: XmlElement
): RevisionWrapperKind | undefined =>
  isWordElement(node)
    ? (revisionTags.insert.find((t) => t === node.local) ??
      revisionTags.delete.find((t) => t === node.local))
    : undefined;
export const revisionMode = (tag: RevisionWrapperKind) =>
  tag === 'ins' || tag === 'moveTo' ? 'insert' : 'delete';

export const wordChild = (
  element: XmlElement | undefined,
  local: string
): XmlElement | undefined => {
  if (!element) return undefined;
  for (const n of element.children) {
    if (n.kind === 'element' && isWordElement(n, local)) return n;
  }
  return undefined;
};

export const xmlFindChild = (
  element: XmlElement | undefined,
  local: string,
  uri?: string
): XmlElement | undefined => {
  if (!element) return undefined;
  for (const c of element.children) {
    if (
      c.kind === 'element' &&
      c.local === local &&
      (uri === undefined || c.uri === uri)
    ) {
      return c;
    }
  }
  return undefined;
};

export const xmlFindChildren = (
  element: XmlElement | undefined,
  local: string,
  uri?: string
): XmlElement[] => {
  if (!element) return [];
  const out: XmlElement[] = [];
  for (const c of element.children) {
    if (
      c.kind === 'element' &&
      c.local === local &&
      (uri === undefined || c.uri === uri)
    ) {
      out.push(c);
    }
  }
  return out;
};

export const xmlGetAttribute = (
  element: XmlElement | undefined,
  local: string,
  uri?: string
): string | undefined => {
  if (!element) return undefined;
  if (uri !== undefined) {
    return element.attributes.find((a) => a.uri === uri && a.local === local)
      ?.value;
  }
  let fallback: string | undefined;
  for (const a of element.attributes) {
    if (a.uri === XMLNS_NAMESPACE || a.local !== local) continue;
    if (a.uri === '') return a.value;
    fallback ??= a.value;
  }
  return fallback;
};

export const isToggleDisabled = (value: string | undefined): boolean => {
  if (value === undefined) return false;
  const lower = value.trim().toLowerCase();
  return lower === '0' || lower === 'false' || lower === 'off';
};

export const wordAttr = (
  element: XmlElement | undefined,
  local: string
): string | undefined =>
  element
    ? (xmlGetAttribute(element, local, WORD_MAIN_NAMESPACE) ??
      xmlGetAttribute(element, local, STRICT_WORD_MAIN_NAMESPACE) ??
      xmlGetAttribute(element, local, ''))
    : undefined;

export const wordElements = (
  target: XmlDocument | XmlElement,
  local: string
): XmlElement[] =>
  xmlElements(target).filter(
    (e) =>
      e.local === local &&
      (e.uri === WORD_MAIN_NAMESPACE ||
        e.uri === STRICT_WORD_MAIN_NAMESPACE ||
        e.uri === '')
  );

export const xmlTextContent = (element: XmlElement): string => {
  let result = '';
  const visit = (node: XmlElement) => {
    for (const c of node.children) {
      if (c.kind === 'text') result += c.value;
      else visit(c);
    }
  };
  visit(element);
  return result;
};

export const xmlNextElementSibling = (
  element: XmlElement
): XmlElement | null => {
  const { parent } = element;
  if (!parent) return null;
  const idx = parent.children.indexOf(element);
  if (idx === -1) return null;
  for (let i = idx + 1; i < parent.children.length; i += 1) {
    const s = parent.children[i];
    if (s?.kind === 'element') return s;
  }
  return null;
};

export const xmlCreateElement = (
  name: string,
  uri: string,
  attributes: readonly XmlAttribute[] = [],
  children: readonly XmlNode[] = []
): XmlElement => {
  const colon = name.indexOf(':');
  const element: XmlElement = {
    attributes: attributes.map((a) => ({ ...a })),
    children: [],
    kind: 'element',
    local: colon === -1 ? name : name.slice(colon + 1),
    name,
    parent: null,
    prefix: colon === -1 ? '' : name.slice(0, colon),
    uri,
  };
  for (const child of children) xmlAppendChild(element, child);
  return element;
};

export const xmlAttr = (
  name: string,
  value: string,
  uri = ''
): XmlAttribute => {
  const colon = name.indexOf(':');
  return {
    local: colon === -1 ? name : name.slice(colon + 1),
    name,
    prefix: colon === -1 ? '' : name.slice(0, colon),
    uri,
    value,
  };
};

export const xmlSetAttribute = (
  element: XmlElement,
  attribute: XmlAttribute
): void => {
  const existing = element.attributes.find(
    (a) => a.uri === attribute.uri && a.local === attribute.local
  );
  if (existing) {
    existing.name = attribute.name;
    existing.prefix = attribute.prefix;
    existing.value = attribute.value;
  } else {
    element.attributes.push({ ...attribute });
  }
};

export const xmlRemoveNode = (node: XmlNode): void => {
  const { parent } = node;
  if (!parent) return;
  const idx = parent.children.indexOf(node);
  if (idx !== -1) parent.children.splice(idx, 1);
  node.parent = null;
};

export const xmlAppendChild = (parent: XmlElement, child: XmlNode): void => {
  xmlRemoveNode(child);
  child.parent = parent;
  parent.children.push(child);
};

export const xmlInsertBefore = (
  parent: XmlElement,
  child: XmlNode,
  reference: XmlNode | null
): void => {
  if (!reference) {
    xmlAppendChild(parent, child);
    return;
  }
  xmlRemoveNode(child);
  const idx = parent.children.indexOf(reference);
  child.parent = parent;
  if (idx === -1) parent.children.push(child);
  else parent.children.splice(idx, 0, child);
};

export const xmlReplaceNode = (
  target: XmlNode,
  ...replacements: XmlNode[]
): void => {
  const { parent } = target;
  if (!parent) return;
  const idx = parent.children.indexOf(target);
  if (idx === -1) return;
  for (const r of replacements) {
    xmlRemoveNode(r);
    r.parent = parent;
  }
  target.parent = null;
  parent.children.splice(idx, 1, ...replacements);
};

export const xmlCloneElement = (element: XmlElement): XmlElement => {
  const clone: XmlElement = {
    attributes: element.attributes.map((a) => ({ ...a })),
    children: [],
    kind: 'element',
    local: element.local,
    name: element.name,
    parent: null,
    prefix: element.prefix,
    uri: element.uri,
  };
  for (const child of element.children) {
    if (child.kind === 'text') {
      clone.children.push({ kind: 'text', parent: clone, value: child.value });
    } else {
      const copy = xmlCloneElement(child);
      copy.parent = clone;
      clone.children.push(copy);
    }
  }
  return clone;
};

export const stripIllegalXmlChars = (value: string): string =>
  value.replace(ILLEGAL_XML_RE, '');

export const escapeXml = (value: string): string => {
  const clean = stripIllegalXmlChars(value);
  return ESCAPE_TEXT_FAST.test(clean)
    ? clean
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
    : clean;
};

// XML 1.0 attribute-value normalization converts raw CR/LF/TAB into spaces unless escaped.
export const escapeXmlAttr = (value: string): string => {
  const clean = stripIllegalXmlChars(value);
  return ESCAPE_ATTR_FAST.test(clean)
    ? clean
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll('\t', '&#9;')
        .replaceAll('\n', '&#10;')
        .replaceAll('\r', '&#13;')
    : clean;
};

export const raw = (xml: string): XmlRaw => ({ __xmlRaw: true, xml });

const serializeAttributes = (attrs?: XmlAttributes): string => {
  if (!attrs) return '';
  let result = '';
  for (const name of Object.keys(attrs)) {
    const value = attrs[name];
    if (value === undefined || value === false) continue;
    result += ` ${name}="${escapeXmlAttr(value === true ? '1' : String(value))}"`;
  }
  return result;
};

const serializeChild = (child: XmlChild): string =>
  typeof child === 'string' ? escapeXml(child) : child ? child.xml : '';

export const el = (
  name: string,
  attrs?: XmlAttributes,
  children?: readonly XmlChild[] | XmlChild
): XmlRaw => {
  const open = attrs ? `${name}${serializeAttributes(attrs)}` : name;
  let content = '';
  if (Array.isArray(children)) {
    for (const child of children) content += serializeChild(child);
  } else if (children) {
    content = serializeChild(children as XmlChild);
  }
  return {
    __xmlRaw: true,
    xml: content.length === 0 ? `<${open}/>` : `<${open}>${content}</${name}>`,
  };
};

export const xmlDocument = (root: XmlRaw): string =>
  `${XML_DECLARATION}${root.xml}`;
export const xmlStartCodeUnit = (xml: string, pos: number): number =>
  Math.max(0, xml.lastIndexOf('<', Math.max(0, pos - 1)));

export type DocxRow<Read, Write, Args extends unknown[] = []> = readonly [
  tag: string,
  decode: ((element: XmlElement, out: Read, ...args: Args) => void) | null,
  encode: ((values: Write, tag: string) => XmlRaw | undefined) | null,
];

export function decodeRows<R, W, A extends unknown[]>(
  rows: ReadonlyArray<DocxRow<R, W, A>>,
  parent: XmlElement | undefined,
  out: NoInfer<R>,
  ...args: A
): R {
  if (parent) {
    for (const [tag, decode] of rows) {
      if (!decode) continue;
      const node = wordChild(parent, tag);
      if (node) decode(node, out, ...args);
    }
  }
  return out;
}

export function encodeRows<R, W, A extends unknown[]>(
  rows: ReadonlyArray<DocxRow<R, W, A>>,
  values: W
) {
  const result: XmlRaw[] = [];
  for (const [tag, , encode] of rows) {
    const node = encode?.(values, `w:${tag}`);
    if (node) result.push(node);
  }
  return result;
}

export const wordValue = (parent: XmlElement | undefined, name: string) =>
  wordAttr(wordChild(parent, name), 'val');
export const wordVal = (local: string, value: string | number) =>
  el(`w:${local}`, { 'w:val': value });

export const createXmlTreeBuilder = (xml: string) => {
  const declaration = XML_DECLARATION_PREFIX.exec(xml)?.[1];
  let root: XmlElement | undefined;
  let parent: XmlElement | null = null;
  let multipleRoots = false;
  const text = (value: string) => {
    if (!parent || !value) return;
    const prev = parent.children.at(-1);
    if (prev?.kind === 'text') prev.value += value;
    else parent.children.push({ kind: 'text', parent, value });
  };
  return {
    closetag: () => {
      parent = parent?.parent ?? null;
    },
    finish: (): XmlDocument | undefined => {
      if (!root || parent || multipleRoots) return undefined;
      return declaration ? { declaration, root } : { root };
    },
    opentag: (tag: XmlTag, position: number) => {
      const node: XmlElement = {
        attributes: Object.values(tag.attributes),
        children: [],
        kind: 'element',
        local: tag.local,
        name: tag.name,
        parent,
        prefix: tag.prefix,
        startCodeUnit: xmlStartCodeUnit(xml, position),
        uri: tag.uri,
      };
      if (parent) parent.children.push(node);
      else if (root) multipleRoots = true;
      else root = node;
      parent = node;
    },
    text,
  };
};

export const parseXmlTree = (
  xml: string,
  createError: () => Error = () => new Error('Invalid XML document.')
): XmlDocument => {
  const builder = createXmlTreeBuilder(xml);
  try {
    scanXml(xml, {
      cdata: builder.text,
      closetag: builder.closetag,
      doctype: () => {
        throw new Error('Unexpected XML document type');
      },
      opentag: builder.opentag,
      text: builder.text,
    });
  } catch {
    throw createError();
  }
  const doc = builder.finish();
  if (!doc) throw createError();
  return doc;
};

const serializeXmlElement = (element: XmlElement): string => {
  let attrs = '';
  for (const attr of element.attributes) {
    attrs += ` ${attr.name}="${escapeXmlAttr(attr.value)}"`;
  }
  if (element.children.length === 0) return `<${element.name}${attrs}/>`;
  let inner = '';
  for (const c of element.children) {
    inner += c.kind === 'text' ? escapeXml(c.value) : serializeXmlElement(c);
  }
  return `<${element.name}${attrs}>${inner}</${element.name}>`;
};

export const serializeXmlTree = (
  document: XmlDocument,
  includeDeclaration = false
): string =>
  `${document.declaration ?? (includeDeclaration ? XML_DECLARATION : '')}${serializeXmlElement(document.root)}`;

const serializeCanonical = (element: XmlElement): string => {
  const attrs = element.attributes
    .filter((a) => a.prefix !== 'xmlns' && a.name !== 'xmlns')
    .map((a) => `${a.uri}:${a.local}=${a.value}`)
    .sort()
    .join(',');
  return `<${element.uri}:${element.local}[${attrs}]>${xmlChildElements(element).map(serializeCanonical).join('')}</>`;
};

export const xmlSubsetSignature = (
  parent: XmlElement | undefined,
  excludedLocals: ReadonlySet<string>
): string =>
  parent
    ? xmlChildElements(parent)
        .filter((c) => !excludedLocals.has(c.local))
        .map(serializeCanonical)
        .join('')
    : '';

export const relIdAttr = (node: XmlElement): string | undefined =>
  xmlGetAttribute(node, 'id', RELATIONSHIPS_NAMESPACE) ??
  xmlGetAttribute(node, 'id', STRICT_RELATIONSHIPS_NAMESPACE) ??
  xmlGetAttribute(node, 'id');
