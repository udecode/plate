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
  domNodeType(node) === 8;

export const isHtmlElement = (node: Node): node is Element =>
  domNodeType(node) === 1;

export const isHtmlText = (node: Node): node is Text => domNodeType(node) === 3;

const hasMathAncestor = (element: Element): boolean => {
  for (
    let current: Element | null = element;
    current;
    current = domParentElement(current)
  ) {
    if (domTagName(current).toLowerCase() === 'math') return true;
  }

  return false;
};

/**
 * Return whether a DOM node participates in an inline formatting context.
 *
 * The fallback tag list mirrors browser defaults, except that it leaves out
 * `audio`.
 */
const isHtmlInlineElement = (node: Node): boolean => {
  if (!isHtmlElement(node)) return false;

  const element = node as HTMLElement;
  const tagName = domTagName(element);

  if (MATHML_ELEMENTS.has(tagName.toLowerCase()) && hasMathAncestor(element)) {
    return true;
  }
  // Browsers lay out custom and namespaced elements inline by default.
  const tagNameIsInline = INLINE_TAG_NAMES.has(tagName) || /[-:]/.test(tagName);
  const display = (domStyle(element)?.display ?? '').split(' ')[0];

  if (display === '') return tagNameIsInline;
  if (display.startsWith('inline')) return true;
  if (display === 'inherit') {
    const parent = domParentElement(element);

    if (parent) return isHtmlInlineElement(parent);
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

type DomProtoIntrinsics = Readonly<{
  attributes?: () => NamedNodeMap;
  body?: () => HTMLElement | null;
  childNodes?: () => NodeListOf<ChildNode>;
  createElement?: (tagName: string) => HTMLElement;
  createTextNode?: (data: string) => Text;
  firstChild?: () => ChildNode | null;
  getAttribute?: (name: string) => string | null;
  getAttributeNames?: () => string[];
  localName?: () => string;
  namespaceURI?: () => string | null;
  nextSibling?: () => ChildNode | null;
  nodeType?: () => number;
  ownerDocument?: () => Document | null;
  parentElement?: () => HTMLElement | null;
  parentNode?: () => ParentNode | null;
  previousElementSibling?: () => Element | null;
  remove?: () => void;
  removeAttribute?: (name: string) => void;
  replaceChildren?: (...nodes: Array<Node | string>) => void;
  replaceWith?: (...nodes: Array<Node | string>) => void;
  setAttribute?: (name: string, value: string) => void;
  style?: () => CSSStyleDeclaration | undefined;
  tagName?: () => string;
  textContent?: () => string | null;
}>;

const DOM_PROTO_INTRINSICS = new WeakMap<object, DomProtoIntrinsics>();
const EMPTY_DOM_INTRINSICS: DomProtoIntrinsics = Object.freeze({});

const findProtoDescriptor = (
  proto: object,
  key: string
): PropertyDescriptor | undefined => {
  for (
    let cursor: object | null = proto;
    cursor !== null;
    cursor = Object.getPrototypeOf(cursor) as object | null
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(cursor, key);

    if (descriptor) return descriptor;
  }

  return undefined;
};

const getProtoGetter = <T>(
  proto: object,
  key: string
): (() => T) | undefined => {
  const descriptor = findProtoDescriptor(proto, key);
  const getter: unknown = descriptor
    ? Reflect.get(descriptor, 'get')
    : undefined;

  return typeof getter === 'function' ? (getter as () => T) : undefined;
};

const getProtoMethod = <T>(proto: object, key: string): T | undefined => {
  const value: unknown = findProtoDescriptor(proto, key)?.value;

  return typeof value === 'function' ? (value as T) : undefined;
};

const getDomIntrinsics = (target: object): DomProtoIntrinsics => {
  const proto = Object.getPrototypeOf(target) as object | null;

  if (!proto) return EMPTY_DOM_INTRINSICS;
  let cached = DOM_PROTO_INTRINSICS.get(proto);

  if (!cached) {
    cached = Object.freeze({
      attributes: getProtoGetter<NamedNodeMap>(proto, 'attributes'),
      body: getProtoGetter<HTMLElement | null>(proto, 'body'),
      childNodes: getProtoGetter<NodeListOf<ChildNode>>(proto, 'childNodes'),
      createElement: getProtoMethod<(tagName: string) => HTMLElement>(
        proto,
        'createElement'
      ),
      createTextNode: getProtoMethod<(data: string) => Text>(
        proto,
        'createTextNode'
      ),
      firstChild: getProtoGetter<ChildNode | null>(proto, 'firstChild'),
      getAttribute: getProtoMethod<(name: string) => string | null>(
        proto,
        'getAttribute'
      ),
      getAttributeNames: getProtoMethod<() => string[]>(
        proto,
        'getAttributeNames'
      ),
      localName: getProtoGetter<string>(proto, 'localName'),
      namespaceURI: getProtoGetter<string | null>(proto, 'namespaceURI'),
      nextSibling: getProtoGetter<ChildNode | null>(proto, 'nextSibling'),
      nodeType: getProtoGetter<number>(proto, 'nodeType'),
      ownerDocument: getProtoGetter<Document | null>(proto, 'ownerDocument'),
      parentElement: getProtoGetter<HTMLElement | null>(proto, 'parentElement'),
      parentNode: getProtoGetter<ParentNode | null>(proto, 'parentNode'),
      previousElementSibling: getProtoGetter<Element | null>(
        proto,
        'previousElementSibling'
      ),
      remove: getProtoMethod<() => void>(proto, 'remove'),
      removeAttribute: getProtoMethod<(name: string) => void>(
        proto,
        'removeAttribute'
      ),
      replaceChildren: getProtoMethod<(...nodes: Array<Node | string>) => void>(
        proto,
        'replaceChildren'
      ),
      replaceWith: getProtoMethod<(...nodes: Array<Node | string>) => void>(
        proto,
        'replaceWith'
      ),
      setAttribute: getProtoMethod<(name: string, value: string) => void>(
        proto,
        'setAttribute'
      ),
      style: getProtoGetter<CSSStyleDeclaration | undefined>(proto, 'style'),
      tagName: getProtoGetter<string>(proto, 'tagName'),
      textContent: getProtoGetter<string | null>(proto, 'textContent'),
    });
    DOM_PROTO_INTRINSICS.set(proto, cached);
  }

  return cached;
};

export const domNodeType = (node: Node): number => {
  const getter = getDomIntrinsics(node).nodeType;

  return getter ? Reflect.apply(getter, node, []) : node.nodeType;
};

export const domParentElement = (node: Node): HTMLElement | null => {
  const getter = getDomIntrinsics(node).parentElement;

  return getter ? Reflect.apply(getter, node, []) : node.parentElement;
};

export const domParentNode = (node: Node): ParentNode | null => {
  const getter = getDomIntrinsics(node).parentNode;

  return getter ? Reflect.apply(getter, node, []) : node.parentNode;
};

export const domFirstChild = (node: Node): ChildNode | null => {
  const getter = getDomIntrinsics(node).firstChild;

  return getter ? Reflect.apply(getter, node, []) : node.firstChild;
};

export const domNextSibling = (node: Node): ChildNode | null => {
  const getter = getDomIntrinsics(node).nextSibling;

  return getter ? Reflect.apply(getter, node, []) : node.nextSibling;
};

export const domChildNodes = (node: Node): NodeListOf<ChildNode> => {
  const getter = getDomIntrinsics(node).childNodes;

  return getter ? Reflect.apply(getter, node, []) : node.childNodes;
};

export const domPreviousElementSibling = (element: Element): Element | null => {
  const getter = getDomIntrinsics(element).previousElementSibling;

  return getter
    ? Reflect.apply(getter, element, [])
    : element.previousElementSibling;
};

export const domTextContent = (node: Node): string | null => {
  const getter = getDomIntrinsics(node).textContent;

  return getter ? Reflect.apply(getter, node, []) : node.textContent;
};

export const domTagName = (element: Element): string => {
  const getter = getDomIntrinsics(element).tagName;

  return getter ? Reflect.apply(getter, element, []) : element.tagName;
};

const domLocalName = (element: Element): string => {
  const getter = getDomIntrinsics(element).localName;

  return getter ? Reflect.apply(getter, element, []) : element.localName;
};

export const domNamespaceURI = (element: Element): string | null => {
  const getter = getDomIntrinsics(element).namespaceURI;

  return getter ? Reflect.apply(getter, element, []) : element.namespaceURI;
};

export const domOwnerDocument = (node: Node): Document | null => {
  const getter = getDomIntrinsics(node).ownerDocument;

  return getter ? Reflect.apply(getter, node, []) : node.ownerDocument;
};

const domStyle = (element: HTMLElement): CSSStyleDeclaration | undefined => {
  const getter = getDomIntrinsics(element).style;

  return getter ? Reflect.apply(getter, element, []) : element.style;
};

export const domAttributes = (element: Element): NamedNodeMap => {
  const getter = getDomIntrinsics(element).attributes;

  return getter ? Reflect.apply(getter, element, []) : element.attributes;
};

export const domAttributeNames = (element: Element): string[] => {
  const method = getDomIntrinsics(element).getAttributeNames;

  if (method) return Reflect.apply(method, element, []);

  const names: string[] = [];

  for (const attr of domAttributes(element)) {
    names.push(attr.name);
  }

  return names;
};

export const domGetAttribute = (
  element: Element,
  name: string
): string | null => {
  const method = getDomIntrinsics(element).getAttribute;

  return method
    ? Reflect.apply(method, element, [name])
    : element.getAttribute(name);
};

export const domSetAttribute = (
  element: Element,
  name: string,
  value: string
): void => {
  const method = getDomIntrinsics(element).setAttribute;

  if (method) {
    Reflect.apply(method, element, [name, value]);
  } else {
    element.setAttribute(name, value);
  }
};

export const domRemoveAttribute = (element: Element, name: string): void => {
  const method = getDomIntrinsics(element).removeAttribute;

  if (method) {
    Reflect.apply(method, element, [name]);
  } else {
    element.removeAttribute(name);
  }
};

export const domRemove = (node: ChildNode): void => {
  const method = getDomIntrinsics(node).remove;

  if (method) {
    Reflect.apply(method, node, []);
  } else {
    node.remove();
  }
};

export const domReplaceWith = (
  node: ChildNode,
  ...nodes: Array<Node | string>
): void => {
  const method = getDomIntrinsics(node).replaceWith;

  if (method) {
    Reflect.apply(method, node, nodes);
  } else {
    node.replaceWith(...nodes);
  }
};

export const domReplaceChildren = (
  node: Element,
  ...nodes: Array<Node | string>
): void => {
  const method = getDomIntrinsics(node).replaceChildren;

  if (method) {
    Reflect.apply(method, node, nodes);
  } else {
    node.replaceChildren(...nodes);
  }
};

export const domDocumentBody = (doc: Document): HTMLElement | null => {
  const getter = getDomIntrinsics(doc).body;

  return getter ? Reflect.apply(getter, doc, []) : doc.body;
};

export const domCreateElement = (
  doc: Document,
  tagName: string
): HTMLElement => {
  const ownCreateElement: unknown = Reflect.get(doc, 'createElement');

  if (typeof ownCreateElement === 'function') {
    return Reflect.apply(ownCreateElement, doc, [tagName]) as HTMLElement;
  }
  const method = getDomIntrinsics(doc).createElement;

  return method
    ? Reflect.apply(method, doc, [tagName])
    : doc.createElement(tagName);
};

export const domCreateTextNode = (doc: Document, data: string): Text => {
  if (typeof doc.createTextNode === 'function') {
    return doc.createTextNode(data);
  }
  const method = getDomIntrinsics(doc).createTextNode;

  return method ? Reflect.apply(method, doc, [data]) : doc.createTextNode(data);
};

const APPLE_SPACE_HINT_RE = /apple|&#/i;

export const restoreAppleConvertedSpaces = (
  root: HTMLElement,
  sourceHtml?: string
) => {
  if (sourceHtml !== undefined && !APPLE_SPACE_HINT_RE.test(sourceHtml)) {
    return;
  }
  root.querySelectorAll('span.Apple-converted-space').forEach((span) => {
    if (span.childNodes.length !== 1 || span.textContent !== '\u00A0') {
      return;
    }

    span.replaceWith(domCreateTextNode(root.ownerDocument, ' '));
  });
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
      let child = domFirstChild(parent);
      child;
      child = domNextSibling(child)
    ) {
      nodes += 1;
      if (nodes > maxNodes) return false;

      if (domNodeType(child) === 1) {
        const nextDepth = depth + 1;

        if (!walk(child, nextDepth)) return false;
        if (
          domLocalName(child as Element) === 'template' &&
          'content' in child
        ) {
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

  for (let child = domFirstChild(root); child; child = domNextSibling(child)) {
    const type = domNodeType(child);

    if (type === 8) continue;
    if (type !== 3) return null;
    text += child.nodeValue ?? '';
  }

  return text;
};
