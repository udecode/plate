const INLINE_TAG_NAMES =
  /*#__PURE__*/
  new Set(
    'A ABBR ACRONYM B BDI BDO BIG BR BUTTON CANVAS CITE CODE CONTENT DATA DATALIST DEL DFN EM EMBED FONT I IFRAME IMG INPUT INS KBD LABEL MAP MARK MARQUEE MENUITEM METER NOBR NOSCRIPT OBJECT OUTPUT PICTURE PORTAL PROGRESS Q RP RT RUBY S SAMP SELECT SHADOW SLOT SMALL SOURCE SPAN STRIKE STRONG SUB SUP svg TEXTAREA TIME TRACK TT U VAR VIDEO WBR'.split(
      ' '
    )
  );

export const MATHML_ELEMENTS: ReadonlySet<string> =
  /*#__PURE__*/
  new Set(
    'annotation annotation-xml maction math menclose merror mfenced mfrac mglyph mi mlabeledtr mlongdiv mmultiscripts mn mo mover mpadded mphantom mprescripts mroot mrow ms mscarries mscarry msgroup msline mspace msqrt msrow mstack mstyle msub msubsup msup mtable mtd mtext mtr munder munderover none semantics'.split(
      ' '
    )
  );

type AnyFn = (...args: never[]) => unknown;
const DOM_INTRINSICS =
  /*#__PURE__*/
  new WeakMap<object, Map<string, AnyFn | null>>();

const getIntrinsic = (
  target: object,
  key: string,
  isGetter: boolean
): AnyFn | undefined => {
  const proto = Object.getPrototypeOf(target) as object | null;
  if (!proto) return undefined;
  let map = DOM_INTRINSICS.get(proto);
  if (!map) DOM_INTRINSICS.set(proto, (map = new Map()));
  const cacheKey = (isGetter ? 'g:' : 'm:') + key;
  if (map.has(cacheKey)) return map.get(cacheKey) ?? undefined;
  let fn: AnyFn | null = null;
  for (
    let cursor: object | null = proto;
    cursor !== null;
    cursor = Object.getPrototypeOf(cursor) as object | null
  ) {
    const desc = Object.getOwnPropertyDescriptor(cursor, key);
    if (desc) {
      const candidate: unknown = isGetter
        ? Reflect.get(desc, 'get')
        : desc.value;
      if (typeof candidate === 'function') fn = candidate as AnyFn;
      break;
    }
  }
  map.set(cacheKey, fn);
  return fn ?? undefined;
};

const domGet =
  <T extends object, R>(key: string) =>
  (target: T): R => {
    const fn = getIntrinsic(target, key, true);
    return (fn ? Reflect.apply(fn, target, []) : Reflect.get(target, key)) as R;
  };

const domCall =
  <T extends object, A extends readonly unknown[], R>(key: string) =>
  (target: T, ...args: A): R => {
    const fn = getIntrinsic(target, key, false);
    if (fn) return Reflect.apply(fn, target, args) as R;
    return Reflect.apply(Reflect.get(target, key) as AnyFn, target, args) as R;
  };

const domDocFactory =
  <R>(key: 'createElement' | 'createTextNode') =>
  (doc: Document, arg: string): R => {
    const own = Object.getOwnPropertyDescriptor(doc, key)?.value as unknown;
    const fn =
      typeof own === 'function'
        ? (own as AnyFn)
        : (getIntrinsic(doc, key, false) ?? Reflect.get(doc, key));
    return Reflect.apply(fn, doc, [arg]) as R;
  };

export const domNodeType =
  /*#__PURE__*/
  domGet<Node, number>('nodeType');
export const domParentElement =
  /*#__PURE__*/
  domGet<Node, Element | null>('parentElement');
export const domParentNode =
  /*#__PURE__*/
  domGet<Node, ParentNode | null>('parentNode');
export const domFirstChild =
  /*#__PURE__*/
  domGet<Node, ChildNode | null>('firstChild');
export const domNextSibling =
  /*#__PURE__*/
  domGet<Node, ChildNode | null>('nextSibling');
const domPreviousSibling =
  /*#__PURE__*/
  domGet<Node, ChildNode | null>('previousSibling');
export const domChildNodes =
  /*#__PURE__*/
  domGet<Node, NodeListOf<ChildNode>>('childNodes');
export const domPreviousElementSibling =
  /*#__PURE__*/
  domGet<Element, Element | null>('previousElementSibling');
export const domTextContent =
  /*#__PURE__*/
  domGet<Node, string | null>('textContent');
export const domTagName =
  /*#__PURE__*/
  domGet<Element, string>('tagName');
const domLocalName =
  /*#__PURE__*/
  domGet<Element, string>('localName');
export const domNamespaceURI =
  /*#__PURE__*/
  domGet<Element, string | null>('namespaceURI');
export const domOwnerDocument =
  /*#__PURE__*/
  domGet<Node, Document | null>('ownerDocument');
export const domStyle =
  /*#__PURE__*/
  domGet<
    Element & Partial<ElementCSSInlineStyle>,
    CSSStyleDeclaration | undefined
  >('style');
export const domAttributes =
  /*#__PURE__*/
  domGet<Element, NamedNodeMap>('attributes');
export const domDocumentBody =
  /*#__PURE__*/
  domGet<Document, Element | null>('body');
export const domDocumentElement =
  /*#__PURE__*/
  domGet<Document, Element | null>('documentElement');

export const domGetAttribute =
  /*#__PURE__*/
  domCall<Element, [string], string | null>('getAttribute');
export const domSetAttribute =
  /*#__PURE__*/
  domCall<Element, [string, string], void>('setAttribute');
export const domRemoveAttribute =
  /*#__PURE__*/
  domCall<Element, [string], void>('removeAttribute');
export const domRemove =
  /*#__PURE__*/
  domCall<ChildNode, [], void>('remove');
export const domReplaceWith =
  /*#__PURE__*/
  domCall<ChildNode, Array<Node | string>, void>('replaceWith');
export const domReplaceChildren =
  /*#__PURE__*/
  domCall<Element, Array<Node | string>, void>('replaceChildren');
const domQuerySelectorAllRaw =
  /*#__PURE__*/
  domCall<ParentNode, [string], NodeListOf<Element>>('querySelectorAll');
export const domQuerySelectorAll = <T extends Element = Element>(
  root: ParentNode,
  selectors: string
): NodeListOf<T> => domQuerySelectorAllRaw(root, selectors) as NodeListOf<T>;
const domImportNodeRaw =
  /*#__PURE__*/
  domCall<Document, [Node, boolean], Node>('importNode');
export const domImportNode = (doc: Document, node: Node): Node =>
  domImportNodeRaw(doc, node, true);
export const domCreateElement =
  /*#__PURE__*/
  domDocFactory<Element>('createElement');
export const domCreateTextNode =
  /*#__PURE__*/
  domDocFactory<Text>('createTextNode');

export const domAttributeNames = (element: Element): string[] => {
  const method = getIntrinsic(element, 'getAttributeNames', false);
  if (method) return Reflect.apply(method, element, []) as string[];
  const names: string[] = [];
  for (const attr of domAttributes(element)) names.push(attr.name);
  return names;
};

export const isHtmlComment = (node: Node): node is Comment =>
  domNodeType(node) === 8;

export const isHtmlElement = (node: Node): node is Element =>
  domNodeType(node) === 1;

export const isHtmlText = (node: Node): node is Text => domNodeType(node) === 3;

export const hasMathAncestor = (element: Element | null): boolean => {
  for (
    let current: Element | null = element;
    current;
    current = domParentElement(current)
  ) {
    if (domTagName(current).toLowerCase() === 'math') return true;
  }
  return false;
};

const isHtmlInlineElement = (node: Node): boolean => {
  if (!isHtmlElement(node)) return false;
  const tagName = domTagName(node);
  if (MATHML_ELEMENTS.has(tagName.toLowerCase()) && hasMathAncestor(node)) {
    return true;
  }
  const tagNameIsInline = INLINE_TAG_NAMES.has(tagName) || /[-:]/.test(tagName);
  const display = (domStyle(node)?.display ?? '').split(' ')[0];
  if (display === '') return tagNameIsInline;
  if (display.startsWith('inline')) return true;
  if (display === 'inherit') {
    const parent = domParentElement(node);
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
    if (!currentDetached || !child) continue;
    if (previousChild !== domPreviousSibling(child) && domParentNode(child)) {
      child = previousChild
        ? domNextSibling(previousChild)
        : domFirstChild(node);
    } else if (
      !domPreviousSibling(child) &&
      !domNextSibling(child) &&
      !domParentNode(child)
    ) {
      const nextAnchor = previousChild
        ? domNextSibling(previousChild)
        : domFirstChild(node);
      child = nextAnchor ? domNextSibling(nextAnchor) : null;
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
  traverseHtmlNode(rootNode, (node) => {
    if (!isHtmlComment(node) || node.data !== start) return true;
    let sibling = domNextSibling(node);
    domRemove(node);
    while (sibling && !(isHtmlComment(sibling) && sibling.data === end)) {
      const next = domNextSibling(sibling);
      domRemove(sibling);
      sibling = next;
    }
    if (sibling) domRemove(sibling);
    return true;
  });
};

/** Trim HTML, remove zero-width spaces, and wrap it with a body element. */
export const postCleanHtml = (html: string): string =>
  `<body>${html.trim().replaceAll('\u200B', '')}</body>`;

const APPLE_SPACE_HINT_RE = /apple|&#/i;

export const restoreAppleConvertedSpaces = (
  root: Element,
  sourceHtml?: string
) => {
  if (sourceHtml !== undefined && !APPLE_SPACE_HINT_RE.test(sourceHtml)) return;
  const ownerDocument = domOwnerDocument(root);
  if (!ownerDocument) return;
  domQuerySelectorAll(root, 'span.Apple-converted-space').forEach((span) => {
    if (domChildNodes(span).length === 1 && domTextContent(span) === '\u00A0') {
      domReplaceWith(span, domCreateTextNode(ownerDocument, ' '));
    }
  });
};

export const withinDomParseLimits = (
  roots: ReadonlyArray<Node | null>,
  maxNodes: number,
  maxDepth: number,
  exceeded?: (name: 'maxNodes' | 'maxDepth', actual: number) => void
): boolean => {
  let nodes = 1;
  const fail = (name: 'maxNodes' | 'maxDepth', actual: number) => {
    exceeded?.(name, actual);
    return false;
  };
  if (nodes > maxNodes) return fail('maxNodes', nodes);
  const walk = (parent: Node, depth: number): boolean => {
    if (depth > maxDepth) return fail('maxDepth', depth);
    for (
      let child = domFirstChild(parent);
      child;
      child = domNextSibling(child)
    ) {
      nodes += 1;
      if (nodes > maxNodes) return fail('maxNodes', nodes);
      const nextDepth = depth + 1;
      if (nextDepth > maxDepth) return fail('maxDepth', nextDepth);
      if (domNodeType(child) === 1) {
        if (!walk(child, nextDepth)) return false;
        if (
          domLocalName(child as Element) === 'template' &&
          'content' in child
        ) {
          nodes += 1;
          if (nodes > maxNodes) return fail('maxNodes', nodes);
          if (!walk((child as HTMLTemplateElement).content, nextDepth + 1)) {
            return false;
          }
        }
      }
    }
    return true;
  };
  return roots.every((root) => !root || walk(root, 0));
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
