import type {
  XmlAttribute,
  XmlDocument,
  XmlElement,
} from './xmlDomOps.internal';
import { XmlStreamParser as SaxesParser } from './xmlParser.internal';
import { escapeXml, XML_DECLARATION } from './xmlWriter';

export {
  isMathNamespace,
  isRelationshipNamespace,
  isToggleDisabled,
  isWordElement,
  isWordNamespace,
  RELATIONSHIPS_NAMESPACE,
  STRICT_RELATIONSHIPS_NAMESPACE,
  STRICT_WORD_MAIN_NAMESPACE,
  STRICT_WORD_MATH_NAMESPACE,
  WORD_MAIN_NAMESPACE,
  WORD_MATH_NAMESPACE,
  wordAttr,
  wordChild,
  wordElements,
  XMLNS_NAMESPACE,
  xmlAppendChild,
  xmlAttr,
  xmlChildElements,
  xmlCloneElement,
  xmlCreateElement,
  xmlElements,
  xmlFindChild,
  xmlFindChildren,
  xmlGetAttribute,
  xmlInsertBefore,
  xmlNextElementSibling,
  xmlRemoveNode,
  xmlReplaceNode,
  xmlSetAttribute,
  xmlTextContent,
  type XmlDocument,
  type XmlElement,
  type XmlNode,
} from './xmlDomOps.internal';

/** Start code-unit offset of the open tag ending near `position` in `xml`. */
export const xmlStartCodeUnit = (xml: string, position: number): number =>
  Math.max(0, xml.lastIndexOf('<', Math.max(0, position - 1)));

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
