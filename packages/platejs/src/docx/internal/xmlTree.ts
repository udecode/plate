import {
  scanXml,
  XMLNS_NAMESPACE,
  type XmlAttribute,
} from './xmlParser.internal';

export { XMLNS_NAMESPACE };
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

export const NS = {
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  cdr: 'http://schemas.openxmlformats.org/drawingml/2006/chartDrawing',
  coreProperties:
    'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
  corePropertiesRelation:
    'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
  customXml: 'http://schemas.openxmlformats.org/officeDocument/2006/customXml',
  dc: 'http://purl.org/dc/elements/1.1/',
  dcmitype: 'http://purl.org/dc/dcmitype/',
  dcterms: 'http://purl.org/dc/terms/',
  footers: `${RELATIONSHIPS_NAMESPACE}/footer`,
  hyperlinks: `${RELATIONSHIPS_NAMESPACE}/hyperlink`,
  images: `${RELATIONSHIPS_NAMESPACE}/image`,
  m: WORD_MATH_NAMESPACE,
  o: 'urn:schemas-microsoft-com:office:office',
  officeDocumentRelation: `${RELATIONSHIPS_NAMESPACE}/officeDocument`,
  pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
  r: RELATIONSHIPS_NAMESPACE,
  sl: 'http://schemas.openxmlformats.org/schemaLibrary/2006/main',
  v: 'urn:schemas-microsoft-com:vml',
  ve: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
  vt: 'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes',
  w: WORD_MAIN_NAMESPACE,
  w10: 'urn:schemas-microsoft-com:office:word',
  w14: 'http://schemas.microsoft.com/office/word/2010/wordml',
  w15: 'http://schemas.microsoft.com/office/word/2012/wordml',
  w16cex: 'http://schemas.microsoft.com/office/word/2018/wordml/cex',
  w16cid: 'http://schemas.microsoft.com/office/word/2016/wordml/cid',
  wne: 'http://schemas.microsoft.com/office/word/2006/wordml',
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  xsi: 'http://www.w3.org/2001/XMLSchema-instance',
} as const;

type XmlTextNode = {
  kind: 'text';
  parent: XmlElement | null;
  value: string;
};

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

export type XmlDocument = {
  declaration?: string;
  root: XmlElement;
};

/** Whether `uri` is a Transitional or Strict WordprocessingML namespace. */
export const isWordNamespace = (uri: string | null | undefined): boolean =>
  uri === WORD_MAIN_NAMESPACE || uri === STRICT_WORD_MAIN_NAMESPACE;

/** Whether `uri` is a Transitional or Strict Office Math namespace. */
export const isMathNamespace = (uri: string | null | undefined): boolean =>
  uri === WORD_MATH_NAMESPACE || uri === STRICT_WORD_MATH_NAMESPACE;

/** Whether `uri` is a Transitional or Strict OPC Relationships namespace. */
export const isRelationshipNamespace = (
  uri: string | null | undefined
): boolean =>
  uri === RELATIONSHIPS_NAMESPACE || uri === STRICT_RELATIONSHIPS_NAMESPACE;

/** Whether `element` is in a WordprocessingML namespace (and optionally matches `local`). */
export const isWordElement = (
  element: XmlElement | undefined,
  local?: string
): boolean =>
  element !== undefined &&
  isWordNamespace(element.uri) &&
  (local === undefined || element.local === local);

/** Pre-order walk of every element under a document or element (inclusive). */
export const xmlElements = (target: XmlDocument | XmlElement): XmlElement[] => {
  const result: XmlElement[] = [];
  const root = 'root' in target ? target.root : target;
  const visit = (element: XmlElement) => {
    result.push(element);
    for (const child of element.children) {
      if (child.kind === 'element') visit(child);
    }
  };

  visit(root);

  return result;
};

/** Direct child elements of `element`. */
export const xmlChildElements = (
  element: XmlElement | undefined
): XmlElement[] => {
  if (!element) return [];
  const result: XmlElement[] = [];

  for (const child of element.children) {
    if (child.kind === 'element') result.push(child);
  }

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
): RevisionWrapperKind | undefined => {
  if (!isWordElement(node)) return undefined;
  const tag = node.local;
  return (
    revisionTags.insert.find((t) => t === tag) ??
    revisionTags.delete.find((t) => t === tag)
  );
};
export const revisionMode = (tag: RevisionWrapperKind) =>
  tag === revisionTags.insert[0] || tag === revisionTags.insert[1]
    ? 'insert'
    : 'delete';

export const wordChild = (
  element: XmlElement | undefined,
  local: string
): XmlElement | undefined => {
  if (!element) return undefined;
  for (const node of element.children) {
    if (node.kind === 'element' && isWordElement(node, local)) return node;
  }
  return undefined;
};

/** First direct child element matching `local` and optional namespace `uri`. */
export const xmlFindChild = (
  element: XmlElement | undefined,
  local: string,
  uri?: string
): XmlElement | undefined => {
  if (!element) return undefined;

  for (const child of element.children) {
    if (
      child.kind === 'element' &&
      child.local === local &&
      (uri === undefined || child.uri === uri)
    ) {
      return child;
    }
  }

  return undefined;
};

/** All direct child elements matching `local` and optional namespace `uri`. */
export const xmlFindChildren = (
  element: XmlElement | undefined,
  local: string,
  uri?: string
): XmlElement[] => {
  if (!element) return [];
  const result: XmlElement[] = [];

  for (const child of element.children) {
    if (
      child.kind === 'element' &&
      child.local === local &&
      (uri === undefined || child.uri === uri)
    ) {
      result.push(child);
    }
  }

  return result;
};

/**
 * Read an attribute by local name and optional namespace URI.
 * When `uri` is omitted, prefers an unnamespaced attribute and falls back to
 * any non-`xmlns` attribute with the same local name.
 */
export const xmlGetAttribute = (
  element: XmlElement | undefined,
  local: string,
  uri?: string
): string | undefined => {
  if (!element) return undefined;

  if (uri !== undefined) {
    return element.attributes.find(
      (attribute) => attribute.uri === uri && attribute.local === local
    )?.value;
  }

  let fallback: string | undefined;

  for (const attribute of element.attributes) {
    if (attribute.uri === XMLNS_NAMESPACE) continue;
    if (attribute.local !== local) continue;
    if (attribute.uri === '') return attribute.value;
    fallback ??= attribute.value;
  }

  return fallback;
};

/** Whether an OOXML toggle attribute value explicitly disables the flag (`0`, `false`, `off`). */
export const isToggleDisabled = (value: string | undefined): boolean => {
  if (value === undefined) return false;
  const lower = value.trim().toLowerCase();

  return lower === '0' || lower === 'false' || lower === 'off';
};

/** Read a WordprocessingML attribute (transitional, strict, or unprefixed). */
export const wordAttr = (
  element: XmlElement | undefined,
  local: string
): string | undefined => {
  if (!element) return undefined;

  return (
    xmlGetAttribute(element, local, WORD_MAIN_NAMESPACE) ??
    xmlGetAttribute(element, local, STRICT_WORD_MAIN_NAMESPACE) ??
    xmlGetAttribute(element, local, '')
  );
};

/** Pre-order WordprocessingML elements matching `local`. */
export const wordElements = (
  target: XmlDocument | XmlElement,
  local: string
): XmlElement[] =>
  xmlElements(target).filter(
    (element) =>
      element.local === local &&
      (element.uri === WORD_MAIN_NAMESPACE ||
        element.uri === STRICT_WORD_MAIN_NAMESPACE ||
        element.uri === '')
  );

/** Concatenate all descendant text nodes in document order. */
export const xmlTextContent = (element: XmlElement): string => {
  let result = '';
  const visit = (node: XmlElement) => {
    for (const child of node.children) {
      if (child.kind === 'text') {
        result += child.value;
      } else {
        visit(child);
      }
    }
  };

  visit(element);

  return result;
};

/** Next sibling element of `element`, or null. */
export const xmlNextElementSibling = (
  element: XmlElement
): XmlElement | null => {
  const { parent } = element;

  if (!parent) return null;
  const index = parent.children.indexOf(element);

  if (index === -1) return null;
  for (let i = index + 1; i < parent.children.length; i += 1) {
    const sibling = parent.children[i];

    if (sibling?.kind === 'element') return sibling;
  }

  return null;
};

/** Create a detached XML element node. */
export const xmlCreateElement = (
  name: string,
  uri: string,
  attributes: readonly XmlAttribute[] = [],
  children: readonly XmlNode[] = []
): XmlElement => {
  const colon = name.indexOf(':');
  const prefix = colon === -1 ? '' : name.slice(0, colon);
  const local = colon === -1 ? name : name.slice(colon + 1);
  const element: XmlElement = {
    attributes: attributes.map((attribute) => ({ ...attribute })),
    children: [],
    kind: 'element',
    local,
    name,
    parent: null,
    prefix,
    uri,
  };

  for (const child of children) {
    xmlAppendChild(element, child);
  }

  return element;
};

/** Create an attribute descriptor for `xmlCreateElement` or `xmlSetAttribute`. */
export const xmlAttr = (
  name: string,
  value: string,
  uri = ''
): XmlAttribute => {
  const colon = name.indexOf(':');
  const prefix = colon === -1 ? '' : name.slice(0, colon);
  const local = colon === -1 ? name : name.slice(colon + 1);

  return { local, name, prefix, uri, value };
};

/** Set or replace an attribute matching `(uri, local)` on `element`. */
export const xmlSetAttribute = (
  element: XmlElement,
  attribute: XmlAttribute
): void => {
  const existing = element.attributes.find(
    (candidate) =>
      candidate.uri === attribute.uri && candidate.local === attribute.local
  );

  if (existing) {
    existing.name = attribute.name;
    existing.prefix = attribute.prefix;
    existing.value = attribute.value;

    return;
  }
  element.attributes.push({ ...attribute });
};

/** Detach `node` from its current parent, if any. */
export const xmlRemoveNode = (node: XmlNode): void => {
  const { parent } = node;

  if (!parent) return;
  const index = parent.children.indexOf(node);

  if (index !== -1) parent.children.splice(index, 1);
  node.parent = null;
};

/** Append `child` to `parent`, detaching it from any previous parent. */
export const xmlAppendChild = (parent: XmlElement, child: XmlNode): void => {
  xmlRemoveNode(child);
  child.parent = parent;
  parent.children.push(child);
};

/** Insert `child` before `reference` (or append when `reference` is null). */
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
  const index = parent.children.indexOf(reference);

  child.parent = parent;
  if (index === -1) {
    parent.children.push(child);
  } else {
    parent.children.splice(index, 0, child);
  }
};

/** Replace `target` in its parent with zero or more replacement nodes. */
export const xmlReplaceNode = (
  target: XmlNode,
  ...replacements: XmlNode[]
): void => {
  const { parent } = target;

  if (!parent) return;
  const index = parent.children.indexOf(target);

  if (index === -1) return;
  for (const replacement of replacements) {
    xmlRemoveNode(replacement);
    replacement.parent = parent;
  }
  target.parent = null;
  parent.children.splice(index, 1, ...replacements);
};

/** Deep-clone an XML element and its descendants into a detached subtree. */
export const xmlCloneElement = (element: XmlElement): XmlElement => {
  const clone: XmlElement = {
    attributes: element.attributes.map((attribute) => ({ ...attribute })),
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
      const clonedChild = xmlCloneElement(child);

      clonedChild.parent = clone;
      clone.children.push(clonedChild);
    }
  }

  return clone;
};

const XML_DECLARATION =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// XML 1.0 forbids C0 control characters other than tab, LF, and CR, FFFE/FFFF,
// and unpaired UTF-16 surrogates.
const ILLEGAL_XML_CHARS =
  // eslint-disable-next-line no-control-regex -- XML 1.0 forbids these control characters.
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Strip characters that are illegal in XML 1.0 documents. */
export const stripIllegalXmlChars = (value: string): string =>
  value.replace(ILLEGAL_XML_CHARS, '');

/** Strip illegal XML 1.0 characters and escape XML markup delimiters. */
export const escapeXml = (value: string): string =>
  stripIllegalXmlChars(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

export type XmlRaw = Readonly<{
  __xmlRaw: true;
  xml: string;
}>;

export type XmlChild = XmlRaw | false | string | null | undefined;

export type XmlAttributes = Readonly<
  Record<string, boolean | number | string | undefined>
>;

/** Wrap pre-serialized XML markup so `el` splices it without escaping. */
export const raw = (xml: string): XmlRaw => ({ __xmlRaw: true, xml });

const serializeAttributes = (attrs?: XmlAttributes): string => {
  if (!attrs) return '';
  let result = '';

  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    const text = value === true ? '1' : String(value);

    result += ` ${name}="${escapeXml(text)}"`;
  }

  return result;
};

const serializeChild = (child: XmlChild): string =>
  typeof child === 'string' ? escapeXml(child) : child ? child.xml : '';

/** Build a serialized XML element, self-closing when it has no children. */
export const el = (
  name: string,
  attrs?: XmlAttributes,
  children?: readonly XmlChild[] | XmlChild
): XmlRaw => {
  const open = `${name}${serializeAttributes(attrs)}`;

  let content = '';
  if (Array.isArray(children)) {
    for (const child of children) content += serializeChild(child);
  } else content = serializeChild(children as XmlChild);

  if (content.length === 0) {
    return raw(`<${open}/>`);
  }

  return raw(`<${open}>${content}</${name}>`);
};

/** Serialize a root XML element with the standard UTF-8 XML declaration. */
export const xmlDocument = (root: XmlRaw): string =>
  `${XML_DECLARATION}${root.xml}`;

/** Start code-unit offset of the open tag ending near `position` in `xml`. */
export const xmlStartCodeUnit = (xml: string, position: number): number =>
  Math.max(0, xml.lastIndexOf('<', Math.max(0, position - 1)));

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

const XML_DECLARATION_PREFIX = /^\s*(<\?xml[^?]*\?>\r?\n?)/;

export const parseXmlTree = (
  xml: string,
  createError: () => Error = () => new Error('Invalid XML document.')
): XmlDocument => {
  const declaration = XML_DECLARATION_PREFIX.exec(xml)?.[1];
  let root: XmlElement | undefined;
  let parent: XmlElement | null = null;
  const text = (value: string) => {
    if (!parent || !value) return;
    const previous = parent.children.at(-1);
    if (previous?.kind === 'text') previous.value += value;
    else parent.children.push({ kind: 'text', parent, value });
  };
  try {
    scanXml(xml, {
      doctype() {
        throw new Error('Unexpected XML document type');
      },
      opentag(tag, position) {
        const { local, name, prefix, uri } = tag;
        const node: XmlElement = {
          attributes: Object.values(tag.attributes),
          children: [],
          kind: 'element',
          local,
          name,
          parent,
          prefix,
          startCodeUnit: xmlStartCodeUnit(xml, position),
          uri,
        };
        if (parent) parent.children.push(node);
        else if (root) throw new Error('Multiple XML roots');
        else root = node;
        parent = node;
      },
      closetag() {
        parent = parent?.parent ?? null;
      },
      text,
      cdata: text,
    });
  } catch {
    throw createError();
  }
  if (!root || parent) throw createError();
  return declaration ? { declaration, root } : { root };
};

/** Serialize an XML element and its descendants back to XML. */
const serializeXmlElement = (element: XmlElement): string => {
  let attrs = '';

  for (const attribute of element.attributes) {
    attrs += ` ${attribute.name}="${escapeXml(attribute.value)}"`;
  }
  if (element.children.length === 0) {
    return `<${element.name}${attrs}/>`;
  }
  let inner = '';

  for (const child of element.children) {
    inner +=
      child.kind === 'text'
        ? escapeXml(child.value)
        : serializeXmlElement(child);
  }

  return `<${element.name}${attrs}>${inner}</${element.name}>`;
};

/** Serialize a parsed `XmlDocument`, preserving its declaration if present. */
export const serializeXmlTree = (
  document: XmlDocument,
  includeDeclaration = false
): string => {
  const prefix =
    document.declaration ?? (includeDeclaration ? XML_DECLARATION : '');

  return `${prefix}${serializeXmlElement(document.root)}`;
};

const serializeXmlElementCanonical = (element: XmlElement): string => {
  const attrs = element.attributes
    .filter((attr) => attr.prefix !== 'xmlns' && attr.name !== 'xmlns')
    .map((attr) => `${attr.uri}:${attr.local}=${attr.value}`)
    .sort()
    .join(',');
  const children = xmlChildElements(element)
    .map(serializeXmlElementCanonical)
    .join('');

  return `<${element.uri}:${element.local}[${attrs}]>${children}</>`;
};

export const xmlSubsetSignature = (
  parent: XmlElement | undefined,
  excludedLocals: ReadonlySet<string>
): string => {
  if (!parent) return '';

  return xmlChildElements(parent)
    .filter((child) => !excludedLocals.has(child.local))
    .map(serializeXmlElementCanonical)
    .join('');
};

export const relIdAttr = (node: XmlElement): string | undefined =>
  xmlGetAttribute(node, 'id', RELATIONSHIPS_NAMESPACE) ??
  xmlGetAttribute(node, 'id', STRICT_RELATIONSHIPS_NAMESPACE) ??
  xmlGetAttribute(node, 'id');
