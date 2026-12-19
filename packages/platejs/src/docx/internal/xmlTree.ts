import { XmlStreamParser as SaxesParser } from './xmlParser.internal';
import { escapeXml, XML_DECLARATION } from './xmlWriter';

export const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';
export const WORD_MAIN_NAMESPACE =
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STRICT_WORD_MAIN_NAMESPACE =
  'http://purl.oclc.org/ooxml/wordprocessingml/main';
export const WORD_MATH_NAMESPACE =
  'http://schemas.openxmlformats.org/officeDocument/2006/math';
export const STRICT_WORD_MATH_NAMESPACE =
  'http://purl.oclc.org/ooxml/officeDocument/math';
const RELATIONSHIPS_NAMESPACE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STRICT_RELATIONSHIPS_NAMESPACE =
  'http://purl.oclc.org/ooxml/officeDocument/relationships';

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

/** First direct WordprocessingML child element matching `local`. */
export const wordChild = (
  element: XmlElement | undefined,
  local: string
): XmlElement | undefined =>
  element
    ? xmlChildElements(element).find((child) => isWordElement(child, local))
    : undefined;

/** Start code-unit offset of the open tag ending near `position` in `xml`. */
export const xmlStartCodeUnit = (xml: string, position: number): number =>
  Math.max(0, xml.lastIndexOf('<', Math.max(0, position - 1)));

export type XmlAttribute = {
  local: string;
  name: string;
  prefix: string;
  uri: string;
  value: string;
};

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

const XML_DECLARATION_PREFIX = /^\s*(<\?xml[^?]*\?>\r?\n?)/;

/** Parse an XML string into a namespace-URI-aware element tree using `saxes`. */
export const parseXmlTree = (
  xml: string,
  createError: () => Error = () => new Error('Invalid XML document.')
): XmlDocument => {
  const declarationMatch = XML_DECLARATION_PREFIX.exec(xml);
  const declaration = declarationMatch?.[1];
  const parser = new SaxesParser();
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;
  let failed = false;

  parser.on('doctype', () => {
    failed = true;
  });
  parser.on('error', () => {
    failed = true;
  });
  parser.on('opentag', (tag) => {
    if (failed) return;
    const attributes: XmlAttribute[] = Object.values(tag.attributes).map(
      (attribute) => ({
        local: attribute.local,
        name: attribute.name,
        prefix: attribute.prefix,
        uri: attribute.uri,
        value: attribute.value,
      })
    );
    const parent = stack.at(-1) ?? null;
    const element: XmlElement = {
      attributes,
      children: [],
      kind: 'element',
      local: tag.local,
      name: tag.name,
      parent,
      prefix: tag.prefix,
      startCodeUnit: xmlStartCodeUnit(xml, parser.position),
      uri: tag.uri,
    };

    if (parent) {
      parent.children.push(element);
    } else if (root) {
      failed = true;

      return;
    } else {
      root = element;
    }
    stack.push(element);
  });
  parser.on('closetag', () => {
    if (failed) return;
    stack.pop();
  });
  const appendText = (value: string) => {
    if (failed || value.length === 0) return;
    const parent = stack.at(-1);

    if (!parent) return;
    const previous = parent.children.at(-1);

    if (previous?.kind === 'text') {
      previous.value += value;
    } else {
      parent.children.push({ kind: 'text', parent, value });
    }
  };

  parser.on('text', appendText);
  parser.on('cdata', appendText);

  try {
    parser.write(xml).close();
  } catch {
    failed = true;
  }

  if (failed || !root || stack.length > 0) {
    throw createError();
  }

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
