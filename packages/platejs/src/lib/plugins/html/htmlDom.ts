const INLINE_TAG_NAMES = new Set([
  'A',
  'ABBR',
  'ACRONYM',
  'B',
  'BDI',
  'BDO',
  'BIG',
  'BR',
  'BUTTON',
  'CANVAS',
  'CITE',
  'CODE',
  'CONTENT',
  'DATA',
  'DATALIST',
  'DEL',
  'DFN',
  'EM',
  'EMBED',
  'FONT',
  'I',
  'IFRAME',
  'IMG',
  'INPUT',
  'INS',
  'KBD',
  'LABEL',
  'MAP',
  'MARK',
  'MARQUEE',
  'MENUITEM',
  'METER',
  'NOBR',
  'NOSCRIPT',
  'OBJECT',
  'OUTPUT',
  'PICTURE',
  'PORTAL',
  'PROGRESS',
  'Q',
  'RP',
  'RT',
  'RUBY',
  'S',
  'SAMP',
  'SELECT',
  'SHADOW',
  'SLOT',
  'SMALL',
  'SOURCE',
  'SPAN',
  'STRIKE',
  'STRONG',
  'SUB',
  'SUP',
  'svg',
  'TEXTAREA',
  'TIME',
  'TRACK',
  'TT',
  'U',
  'VAR',
  'VIDEO',
  'WBR',
]);

const MATHML_ELEMENT_NAMES = [
  'annotation',
  'annotation-xml',
  'maction',
  'math',
  'menclose',
  'merror',
  'mfenced',
  'mfrac',
  'mglyph',
  'mi',
  'mlabeledtr',
  'mlongdiv',
  'mmultiscripts',
  'mn',
  'mo',
  'mover',
  'mpadded',
  'mphantom',
  'mprescripts',
  'mroot',
  'mrow',
  'ms',
  'mscarries',
  'mscarry',
  'msgroup',
  'msline',
  'mspace',
  'msqrt',
  'msrow',
  'mstack',
  'mstyle',
  'msub',
  'msubsup',
  'msup',
  'mtable',
  'mtd',
  'mtext',
  'mtr',
  'munder',
  'munderover',
  'none',
  'semantics',
] as const;

export type MathmlElementName = (typeof MATHML_ELEMENT_NAMES)[number];

export const MATHML_ELEMENTS: ReadonlySet<string> = new Set(
  MATHML_ELEMENT_NAMES
);

export const isHtmlComment = (node: Node): node is Comment =>
  node.nodeType === 8;

export const isHtmlElement = (node: Node): node is Element =>
  node.nodeType === 1;

export const isHtmlText = (node: Node): node is Text => node.nodeType === 3;

/**
 * Return whether a DOM node participates in an inline formatting context.
 *
 * The fallback tag list mirrors browser defaults, except that it leaves out
 * `audio`.
 */
const isHtmlInlineElement = (node: Node): boolean => {
  if (!isHtmlElement(node)) return false;

  const element = node as HTMLElement;

  if (
    MATHML_ELEMENTS.has(element.tagName.toLowerCase()) &&
    element.closest('math')
  ) {
    return true;
  }
  // Browsers lay out custom and namespaced elements inline by default.
  const tagNameIsInline =
    INLINE_TAG_NAMES.has(element.tagName) || /[-:]/.test(element.tagName);
  const display = (element.style?.display ?? '').split(' ')[0];

  if (display === '') return tagNameIsInline;
  if (display.startsWith('inline')) return true;
  if (display === 'inherit' && element.parentElement) {
    return isHtmlInlineElement(element.parentElement);
  }
  if (
    ['contents', 'initial', 'none', 'revert', 'revert-layer', 'unset'].includes(
      display
    )
  ) {
    return tagNameIsInline;
  }

  return false;
};

export const isHtmlBlockElement = (node: Node): boolean =>
  isHtmlElement(node) && !isHtmlInlineElement(node);

/**
 * Traverse a DOM tree depth-first while remaining stable when callbacks unwrap
 * nodes or replace sibling lists.
 */
export const traverseHtmlNode = (
  node: Node,
  callback: (node: Node) => boolean
): void => {
  if (!callback(node)) return;

  let child = node.firstChild;

  while (child) {
    const currentChild = child;
    const previousChild = child.previousSibling;
    child = child.nextSibling;

    traverseHtmlNode(currentChild, callback);

    if (
      !currentChild.previousSibling &&
      !currentChild.nextSibling &&
      !currentChild.parentNode &&
      child &&
      previousChild !== child.previousSibling &&
      child.parentNode
    ) {
      child = previousChild ? previousChild.nextSibling : node.firstChild;
    } else if (
      !currentChild.previousSibling &&
      !currentChild.nextSibling &&
      !currentChild.parentNode &&
      child &&
      !child.previousSibling &&
      !child.nextSibling &&
      !child.parentNode
    ) {
      if (previousChild) {
        child = previousChild.nextSibling
          ? previousChild.nextSibling.nextSibling
          : null;
      } else if (node.firstChild) {
        child = node.firstChild.nextSibling;
      }
    }
  }
};

export const traverseHtmlElements = (
  rootNode: Node,
  callback: (node: Element) => boolean
): void => {
  traverseHtmlNode(rootNode, (node) =>
    isHtmlElement(node) ? callback(node) : true
  );
};

export const getHtmlComments = (node: Node): string[] => {
  const comments: string[] = [];

  traverseHtmlNode(node, (currentNode) => {
    if (isHtmlComment(currentNode) && currentNode.nodeValue) {
      comments.push(currentNode.nodeValue);
    }

    return true;
  });

  return comments;
};

/** Remove each range delimited by matching HTML comments. */
export const removeHtmlNodesBetweenComments = (
  rootNode: Node,
  start: string,
  end: string
): void => {
  const isClosingComment = (node: Node) =>
    isHtmlComment(node) && node.data === end;

  traverseHtmlNode(rootNode, (node) => {
    if (!isHtmlComment(node)) return true;

    if (node.data === start) {
      let sibling = node.nextSibling;

      node.remove();

      while (sibling && !isClosingComment(sibling)) {
        const { nextSibling } = sibling;

        sibling.remove();
        sibling = nextSibling;
      }

      if (sibling && isClosingComment(sibling)) sibling.remove();
    }

    return true;
  });
};

/** Trim HTML, remove zero-width spaces, and wrap it with a body element. */
export const postCleanHtml = (html: string): string =>
  `<body>${html.trim().replaceAll('\u200B', '')}</body>`;

const readIntrinsicGetter = <TObject extends object, TResult>(
  proto: object | undefined,
  key: string
): ((target: TObject) => TResult) | null => {
  if (!proto) return null;
  const descriptor = Object.getOwnPropertyDescriptor(proto, key);
  const getter: unknown = descriptor ? Reflect.get(descriptor, 'get') : null;

  return typeof getter === 'function'
    ? (target: TObject) => Reflect.apply(getter, target, []) as TResult
    : null;
};

const getGlobalNodeCtor = () => (globalThis as { Node?: typeof Node }).Node;

let cachedNodeFirstChild: ((node: Node) => ChildNode | null) | null | undefined;
let cachedNodeNextSibling:
  | ((node: Node) => ChildNode | null)
  | null
  | undefined;
let cachedNodeChildNodes:
  | ((node: Node) => NodeListOf<ChildNode>)
  | null
  | undefined;
let cachedElementAttributes:
  | ((element: Element) => NamedNodeMap)
  | null
  | undefined;
let cachedDocumentBody:
  | ((doc: Document) => HTMLElement | null)
  | null
  | undefined;
let cachedDocumentHead:
  | ((doc: Document) => HTMLHeadElement | null)
  | null
  | undefined;
let cachedDocumentElement:
  | ((doc: Document) => HTMLElement | null)
  | null
  | undefined;

const getNodeFirstChildGetter = () => {
  if (cachedNodeFirstChild === undefined) {
    const nodeCtor = getGlobalNodeCtor();

    cachedNodeFirstChild =
      typeof nodeCtor === 'function'
        ? readIntrinsicGetter<Node, ChildNode | null>(
            nodeCtor.prototype,
            'firstChild'
          )
        : null;
  }

  return cachedNodeFirstChild;
};

const getNodeNextSiblingGetter = () => {
  if (cachedNodeNextSibling === undefined) {
    const nodeCtor = getGlobalNodeCtor();

    cachedNodeNextSibling =
      typeof nodeCtor === 'function'
        ? readIntrinsicGetter<Node, ChildNode | null>(
            nodeCtor.prototype,
            'nextSibling'
          )
        : null;
  }

  return cachedNodeNextSibling;
};

const getNodeChildNodesGetter = () => {
  if (cachedNodeChildNodes === undefined) {
    const nodeCtor = getGlobalNodeCtor();

    cachedNodeChildNodes =
      typeof nodeCtor === 'function'
        ? readIntrinsicGetter<Node, NodeListOf<ChildNode>>(
            nodeCtor.prototype,
            'childNodes'
          )
        : null;
  }

  return cachedNodeChildNodes;
};

const getElementAttributesGetter = () => {
  if (cachedElementAttributes === undefined) {
    cachedElementAttributes =
      typeof Element === 'function'
        ? readIntrinsicGetter<Element, NamedNodeMap>(
            Element.prototype,
            'attributes'
          )
        : null;
  }

  return cachedElementAttributes;
};

/**
 * Read `node.firstChild` via the intrinsic `Node.prototype` getter so named
 * `<form>` controls cannot shadow DOM traversal.
 */
export const getDomFirstChild = (node: Node): ChildNode | null => {
  const getter = getNodeFirstChildGetter();

  if (getter && typeof Node === 'function' && node instanceof Node) {
    return getter(node);
  }

  return node.firstChild;
};

/**
 * Read `node.nextSibling` via the intrinsic `Node.prototype` getter so named
 * `<form>` controls cannot shadow DOM traversal.
 */
export const getDomNextSibling = (node: Node): ChildNode | null => {
  const getter = getNodeNextSiblingGetter();

  if (getter && typeof Node === 'function' && node instanceof Node) {
    return getter(node);
  }

  return node.nextSibling;
};

/**
 * Read `node.childNodes` via the intrinsic `Node.prototype` getter so named
 * `<form>` controls cannot shadow child iteration.
 */
export const getDomChildNodes = (node: Node): NodeListOf<ChildNode> => {
  const getter = getNodeChildNodesGetter();

  if (getter && typeof Node === 'function' && node instanceof Node) {
    return getter(node);
  }

  return node.childNodes;
};

/**
 * Read `element.attributes` via the intrinsic `Element.prototype` getter so
 * named `<form>` controls cannot shadow attribute inspection.
 */
export const getDomAttributes = (element: Element): NamedNodeMap => {
  const getter = getElementAttributesGetter();

  if (getter && typeof Element === 'function' && element instanceof Element) {
    return getter(element);
  }

  return element.attributes;
};

/**
 * Read attribute names via the intrinsic `Element.prototype.getAttributeNames`
 * or `getDomAttributes`, immune to `<form>` control clobbering.
 */
export const getDomAttributeNames = (element: Element): string[] => {
  if (
    typeof Element === 'function' &&
    element instanceof Element &&
    typeof Element.prototype.getAttributeNames === 'function'
  ) {
    return Element.prototype.getAttributeNames.call(element);
  }

  const attrs = getDomAttributes(element);
  const names: string[] = [];

  for (const attr of attrs) {
    names.push(attr.name);
  }

  return names;
};

export const getDomDocumentBody = (doc: Document): HTMLElement | null => {
  if (cachedDocumentBody === undefined) {
    cachedDocumentBody =
      typeof Document === 'function'
        ? readIntrinsicGetter<Document, HTMLElement | null>(
            Document.prototype,
            'body'
          )
        : null;
  }

  if (
    cachedDocumentBody &&
    typeof Document === 'function' &&
    doc instanceof Document
  ) {
    return cachedDocumentBody(doc);
  }

  return doc.body;
};

export const getDomDocumentHead = (doc: Document): HTMLHeadElement | null => {
  if (cachedDocumentHead === undefined) {
    cachedDocumentHead =
      typeof Document === 'function'
        ? readIntrinsicGetter<Document, HTMLHeadElement | null>(
            Document.prototype,
            'head'
          )
        : null;
  }

  if (
    cachedDocumentHead &&
    typeof Document === 'function' &&
    doc instanceof Document
  ) {
    return cachedDocumentHead(doc);
  }

  return doc.head;
};

export const getDomDocumentElement = (doc: Document): HTMLElement | null => {
  if (cachedDocumentElement === undefined) {
    cachedDocumentElement =
      typeof Document === 'function'
        ? readIntrinsicGetter<Document, HTMLElement | null>(
            Document.prototype,
            'documentElement'
          )
        : null;
  }

  if (
    cachedDocumentElement &&
    typeof Document === 'function' &&
    doc instanceof Document
  ) {
    return cachedDocumentElement(doc);
  }

  return doc.documentElement;
};

const APPLE_SPACE_HINT_RE = /apple|&#/i;
const SIMPLE_BODY_DOCUMENT_RE =
  /^\s*(?:<!doctype\s+html\s*>\s*)?(?:<html\s*>\s*)?(?:<head\s*>\s*(?:<meta\b[^>]*>\s*)*<\/head>\s*)?<body\s*>([\s\S]*)<\/body>\s*(?:<\/html>\s*)?$/i;

export const DOCUMENT_WRAPPER_HTML_RE = /<(?:!doctype|html|head|body)\b/i;

export const restoreAppleConvertedSpaces = (
  root: HTMLElement,
  sourceHtml?: string
) => {
  if (sourceHtml !== undefined && !APPLE_SPACE_HINT_RE.test(sourceHtml)) {
    return;
  }
  root.querySelectorAll('span.Apple-converted-space').forEach((span) => {
    if (getDomChildNodes(span).length !== 1 || span.textContent !== '\u00A0') {
      return;
    }

    span.replaceWith(root.ownerDocument.createTextNode(' '));
  });
};

export const unwrapSimpleBodyHtml = (html: string): string | null => {
  if (!DOCUMENT_WRAPPER_HTML_RE.test(html)) return html;

  const match = SIMPLE_BODY_DOCUMENT_RE.exec(html);

  if (!match || DOCUMENT_WRAPPER_HTML_RE.test(match[1])) return null;

  return match[1];
};

export const withinDomParseLimits = (
  roots: ReadonlyArray<Node | null>,
  maxNodes: number,
  maxDepth: number
): boolean => {
  let nodes = 1;

  if (nodes > maxNodes) return false;
  const walk = (parent: Node, depth: number): boolean => {
    if (depth > maxDepth) return false;

    for (
      let child = getDomFirstChild(parent);
      child;
      child = getDomNextSibling(child)
    ) {
      nodes += 1;
      if (nodes > maxNodes) return false;

      if (child.nodeType === 1) {
        const nextDepth = depth + 1;

        if (!walk(child, nextDepth)) return false;
        if ((child as Element).localName === 'template' && 'content' in child) {
          nodes += 1;
          if (
            nodes > maxNodes ||
            !walk((child as HTMLTemplateElement).content, nextDepth + 1)
          ) {
            return false;
          }
        }
      }
    }

    return true;
  };

  for (const root of roots) {
    if (root && !walk(root, 0)) return false;
  }

  return true;
};

export const getDomPlainText = (root: HTMLElement): string | null => {
  let text = '';

  for (
    let child = getDomFirstChild(root);
    child;
    child = getDomNextSibling(child)
  ) {
    if (child.nodeType === 8) continue;
    if (child.nodeType !== 3) return null;
    text += child.nodeValue ?? '';
  }

  return text;
};
