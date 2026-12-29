import {
  ErrorCodes,
  html,
  parse,
  parseFragment,
  type ParserError,
  type Token,
  type TreeAdapter,
  type TreeAdapterTypeMap,
} from 'parse5';

import { LightDocument, LightNode } from '../engine/node';
import { HtmlLimitError, type HtmlTreeReader, sourceLocation } from '../tree';
import type { HtmlWarningDiagnostic } from '../types';

type LightTree = TreeAdapterTypeMap<
  LightNode,
  LightNode,
  LightNode,
  LightNode,
  LightNode,
  LightNode,
  LightNode,
  LightNode,
  LightNode,
  LightNode
>;

const [TEXT, COMMENT, DOCTYPE] = [3, 8, 10];
/** Nodes that the parser makes for itself, such as the context of a fragment. */
const SPARE = 8;
const nameOf = ({ name, prefix }: Token.Attribute) =>
  prefix ? `${prefix}:${name}` : name;

/** Lets the parser build the tree that the reader walks, so there is no second one. */
const createAdapter = (
  page: LightDocument,
  maxNodes: number
): TreeAdapter<LightTree> => {
  let made = 0;
  let mode = html.DOCUMENT_MODE.NO_QUIRKS;
  /** The place of the last text, which the parser asks for after each one. */
  let placed: { nodes: LightNode[]; parent: LightNode } | null = null;
  const make = (
    type: number,
    value?: string,
    name?: string,
    namespace?: string
  ): LightNode => {
    made += 1;
    if (made > maxNodes + SPARE) {
      throw new HtmlLimitError('maxNodes', maxNodes, maxNodes + 1);
    }
    return new LightNode({ document: page, name, namespace, type, value });
  };
  const addText = (
    parent: LightNode,
    text: string,
    next: LightNode | null
  ): void => {
    const before = next ? next.previousSibling : parent.lastChild;
    let node = before;
    if (node?.nodeType === TEXT) node.data += text;
    else {
      node = make(TEXT, text);
      parent.place([node], next);
    }
    placed = { nodes: next ? [node, next] : [node], parent };
  };
  return {
    adoptAttributes: (element, attributes) => {
      for (const attribute of attributes) {
        const name = nameOf(attribute);
        if (!element.hasAttribute(name)) {
          element.setAttribute(name, attribute.value);
        }
      }
    },
    appendChild: (parent, node) => {
      parent.appendChild(node);
    },
    createCommentNode: (data) => make(COMMENT, data),
    createDocument: () => page,
    createDocumentFragment: () => page.createDocumentFragment(),
    createElement: (name, namespace, attributes) => {
      const element = make(1, undefined, name, namespace);
      for (const attribute of attributes) {
        element.setAttribute(nameOf(attribute), attribute.value);
      }
      return element;
    },
    createTextNode: (value) => make(TEXT, value),
    detachNode: (node) => node.remove(),
    getAttrList: (element) => element.attributes,
    getChildNodes: (parent) => {
      const known = placed?.parent === parent ? placed.nodes : null;
      placed = null;
      return known ?? parent.childNodes;
    },
    getCommentNodeContent: (node) => node.data,
    getDocumentMode: () => mode,
    getDocumentTypeNodeName: () => '',
    getDocumentTypeNodePublicId: () => '',
    getDocumentTypeNodeSystemId: () => '',
    getFirstChild: (parent) => parent.firstChild,
    getNamespaceURI: (element) => element.namespaceURI as html.NS,
    getNodeSourceCodeLocation: (node) =>
      node.location as Token.ElementLocation | null,
    getParentNode: (node) => node.parentNode,
    getTagName: (element) => element.localName ?? '',
    getTemplateContent: (template) => template.content ?? template,
    getTextNodeContent: (node) => node.data,
    insertBefore: (parent, node, next) => parent.place([node], next),
    insertText: (parent, text) => addText(parent, text, null),
    insertTextBefore: addText,
    isCommentNode: (node): node is LightNode => node.nodeType === COMMENT,
    isDocumentTypeNode: (node): node is LightNode => node.nodeType === DOCTYPE,
    isElementNode: (node): node is LightNode => node.nodeType === 1,
    isTextNode: (node): node is LightNode => node.nodeType === TEXT,
    setDocumentMode: (_, next) => {
      mode = next;
    },
    setDocumentType: (parent) => {
      parent.appendChild(make(DOCTYPE));
    },
    setNodeSourceCodeLocation: (node, location) => {
      node.location = location;
    },
    setTemplateContent: (template, content) => {
      template.content = content;
    },
    updateNodeSourceCodeLocation: (node, location) => {
      node.location = {
        ...node.location,
        ...location,
      } as LightNode['location'];
    },
  };
};

/** Parses with `parse5`. */
export const readServerTree: HtmlTreeReader = (
  source,
  kind,
  { limits, recovery }
) => {
  const page = new LightDocument();
  const recovered: HtmlWarningDiagnostic[] = [];
  const onParseError = ({ code, endOffset, startOffset }: ParserError) => {
    if (code === ErrorCodes.missingDoctype) return;
    recovered.push({
      code: 'html-parser-recovery',
      impact: 'lossless',
      message: `The HTML parser recovered from ${code}.`,
      parserCode: code,
      severity: 'warning',
      source: sourceLocation(source, startOffset, endOffset),
    });
  };
  const options = {
    onParseError: recovery ? onParseError : null,
    scriptingEnabled: false,
    sourceCodeLocationInfo: true,
    treeAdapter: createAdapter(page, limits.maxNodes),
  };
  if (kind === 'document') parse(source, options);
  else {
    const body = page.createElement('body');
    body.append(parseFragment(source, options));
    const root = page.createElement('html');
    root.append(page.createElement('head'), body);
    page.append(root);
  }
  return {
    document: page as unknown as Document,
    locate: (element) => {
      const { localName, location } = element as unknown as LightNode;
      return location
        ? sourceLocation(
            source,
            location.startOffset,
            location.endOffset,
            localName
          )
        : null;
    },
    recovery: recovered,
  };
};
