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

  const element = node;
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

  let child = domFirstChild(node);

  while (child) {
    const currentChild = child;
    const previousChild = domPreviousSibling(child);
    child = domNextSibling(child);

    traverseHtmlNode(currentChild, callback);

    const currentDetached =
      !domPreviousSibling(currentChild) &&
      !domNextSibling(currentChild) &&
      !domParentNode(currentChild);

    if (
      currentDetached &&
      child &&
      previousChild !== domPreviousSibling(child) &&
      domParentNode(child)
    ) {
      child = previousChild
        ? domNextSibling(previousChild)
        : domFirstChild(node);
    } else if (
      currentDetached &&
      child &&
      !domPreviousSibling(child) &&
      !domNextSibling(child) &&
      !domParentNode(child)
    ) {
      if (previousChild) {
        const nextAfterPrevious = domNextSibling(previousChild);

        child = nextAfterPrevious ? domNextSibling(nextAfterPrevious) : null;
      } else {
        const firstChild = domFirstChild(node);

        if (firstChild) child = domNextSibling(firstChild);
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
      let sibling = domNextSibling(node);

      domRemove(node);

      while (sibling && !isClosingComment(sibling)) {
        const next = domNextSibling(sibling);

        domRemove(sibling);
        sibling = next;
      }

      if (sibling && isClosingComment(sibling)) domRemove(sibling);
    }

    return true;
  });
};

/** Trim HTML, remove zero-width spaces, and wrap it with a body element. */
export const postCleanHtml = (html: string): string =>
  `<body>${html.trim().replaceAll('\u200B', '')}</body>`;

type DomProtoIntrinsics = Readonly<{
  attributes?: () => NamedNodeMap;
  body?: () => Element | null;
  childNodes?: () => NodeListOf<ChildNode>;
  createElement?: (tagName: string) => Element;
  createTextNode?: (data: string) => Text;
  documentElement?: () => Element | null;
  firstChild?: () => ChildNode | null;
  getAttribute?: (name: string) => string | null;
  getAttributeNames?: () => string[];
  importNode?: (node: Node, deep: boolean) => Node;
  localName?: () => string;
  namespaceURI?: () => string | null;
  nextSibling?: () => ChildNode | null;
  nodeType?: () => number;
  ownerDocument?: () => Document | null;
  parentElement?: () => Element | null;
  parentNode?: () => ParentNode | null;
  previousElementSibling?: () => Element | null;
  previousSibling?: () => ChildNode | null;
  querySelectorAll?: (selectors: string) => NodeListOf<Element>;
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
      body: getProtoGetter<Element | null>(proto, 'body'),
      childNodes: getProtoGetter<NodeListOf<ChildNode>>(proto, 'childNodes'),
      createElement: getProtoMethod<(tagName: string) => Element>(
        proto,
        'createElement'
      ),
      createTextNode: getProtoMethod<(data: string) => Text>(
        proto,
        'createTextNode'
      ),
      documentElement: getProtoGetter<Element | null>(proto, 'documentElement'),
      firstChild: getProtoGetter<ChildNode | null>(proto, 'firstChild'),
      getAttribute: getProtoMethod<(name: string) => string | null>(
        proto,
        'getAttribute'
      ),
      getAttributeNames: getProtoMethod<() => string[]>(
        proto,
        'getAttributeNames'
      ),
      importNode: getProtoMethod<(node: Node, deep: boolean) => Node>(
        proto,
        'importNode'
      ),
      localName: getProtoGetter<string>(proto, 'localName'),
      namespaceURI: getProtoGetter<string | null>(proto, 'namespaceURI'),
      nextSibling: getProtoGetter<ChildNode | null>(proto, 'nextSibling'),
      nodeType: getProtoGetter<number>(proto, 'nodeType'),
      ownerDocument: getProtoGetter<Document | null>(proto, 'ownerDocument'),
      parentElement: getProtoGetter<Element | null>(proto, 'parentElement'),
      parentNode: getProtoGetter<ParentNode | null>(proto, 'parentNode'),
      previousElementSibling: getProtoGetter<Element | null>(
        proto,
        'previousElementSibling'
      ),
      previousSibling: getProtoGetter<ChildNode | null>(
        proto,
        'previousSibling'
      ),
      querySelectorAll: getProtoMethod<
        (selectors: string) => NodeListOf<Element>
      >(proto, 'querySelectorAll'),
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

export const domParentElement = (node: Node): Element | null => {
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

const domPreviousSibling = (node: Node): ChildNode | null => {
  const getter = getDomIntrinsics(node).previousSibling;

  return getter ? Reflect.apply(getter, node, []) : node.previousSibling;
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

export const domStyle = (
  element: Element & Partial<ElementCSSInlineStyle>
): CSSStyleDeclaration | undefined => {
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

export const domQuerySelectorAll = <T extends Element = Element>(
  root: ParentNode,
  selectors: string
): NodeListOf<T> => {
  const method = getDomIntrinsics(root).querySelectorAll;

  return (
    method
      ? Reflect.apply(method, root, [selectors])
      : root.querySelectorAll(selectors)
  ) as NodeListOf<T>;
};

export const domDocumentBody = (doc: Document): Element | null => {
  const getter = getDomIntrinsics(doc).body;

  return getter ? Reflect.apply(getter, doc, []) : doc.body;
};

export const domDocumentElement = (doc: Document): Element | null => {
  const getter = getDomIntrinsics(doc).documentElement;
  return getter ? Reflect.apply(getter, doc, []) : doc.documentElement;
};

export const domImportNode = (doc: Document, node: Node): Node => {
  const method = getDomIntrinsics(doc).importNode;
  return method
    ? Reflect.apply(method, doc, [node, true])
    : doc.importNode(node, true);
};

const getOwnDocumentFactory = <T>(
  doc: Document,
  key: 'createElement' | 'createTextNode'
): T | undefined => {
  const descriptor = Object.getOwnPropertyDescriptor(doc, key);

  return typeof descriptor?.value === 'function'
    ? (descriptor.value as T)
    : undefined;
};

export const domCreateElement = (doc: Document, tagName: string): Element => {
  const ownCreateElement = getOwnDocumentFactory<(tagName: string) => Element>(
    doc,
    'createElement'
  );

  if (ownCreateElement) {
    return Reflect.apply(ownCreateElement, doc, [tagName]);
  }
  const method = getDomIntrinsics(doc).createElement;

  return method
    ? Reflect.apply(method, doc, [tagName])
    : doc.createElement(tagName);
};

export const domCreateTextNode = (doc: Document, data: string): Text => {
  const ownCreateTextNode = getOwnDocumentFactory<(data: string) => Text>(
    doc,
    'createTextNode'
  );

  if (ownCreateTextNode) {
    return Reflect.apply(ownCreateTextNode, doc, [data]);
  }
  const method = getDomIntrinsics(doc).createTextNode;

  return method ? Reflect.apply(method, doc, [data]) : doc.createTextNode(data);
};

const APPLE_SPACE_HINT_RE = /apple|&#/i;

export const restoreAppleConvertedSpaces = (
  root: Element,
  sourceHtml?: string
) => {
  if (sourceHtml !== undefined && !APPLE_SPACE_HINT_RE.test(sourceHtml)) {
    return;
  }
  const ownerDocument = domOwnerDocument(root);

  if (!ownerDocument) return;
  domQuerySelectorAll(root, 'span.Apple-converted-space').forEach((span) => {
    if (domChildNodes(span).length !== 1 || domTextContent(span) !== '\u00A0') {
      return;
    }

    domReplaceWith(span, domCreateTextNode(ownerDocument, ' '));
  });
};

export const withinDomParseLimits = (
  roots: ReadonlyArray<Node | null>,
  maxNodes: number,
  maxDepth: number,
  exceeded?: (name: 'maxNodes' | 'maxDepth', actual: number) => void
): boolean => {
  let nodes = 1;
  const overLimit = (name: 'maxNodes' | 'maxDepth', actual: number) => {
    exceeded?.(name, actual);
    return false;
  };

  if (nodes > maxNodes) return overLimit('maxNodes', nodes);
  const walk = (parent: Node, depth: number): boolean => {
    if (depth > maxDepth) return overLimit('maxDepth', depth);

    for (
      let child = domFirstChild(parent);
      child;
      child = domNextSibling(child)
    ) {
      nodes += 1;
      if (nodes > maxNodes) return overLimit('maxNodes', nodes);
      const nextDepth = depth + 1;

      if (nextDepth > maxDepth) return overLimit('maxDepth', nextDepth);

      if (domNodeType(child) === 1) {
        if (!walk(child, nextDepth)) return false;
        if (
          domLocalName(child as Element) === 'template' &&
          'content' in child
        ) {
          nodes += 1;
          if (nodes > maxNodes) return overLimit('maxNodes', nodes);
          if (!walk((child as HTMLTemplateElement).content, nextDepth + 1)) {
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

export const getDomPlainText = (root: Element): string | null => {
  let text = '';

  for (let child = domFirstChild(root); child; child = domNextSibling(child)) {
    const type = domNodeType(child);

    if (type === 8) continue;
    if (type !== 3) return null;
    text += child.nodeValue ?? '';
  }

  return text;
};
