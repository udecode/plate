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

const PROTOTYPE_GETTER_MISS = Symbol('prototypeGetterMiss');

const readPrototypeGetter = <TObject extends object, TResult>(
  target: TObject,
  key: string
): TResult | typeof PROTOTYPE_GETTER_MISS => {
  for (
    let proto = Object.getPrototypeOf(target) as object | null;
    proto !== null;
    proto = Object.getPrototypeOf(proto) as object | null
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, key);

    if (!descriptor) continue;
    const getter: unknown = Reflect.get(descriptor, 'get');

    return typeof getter === 'function'
      ? (Reflect.apply(getter, target, []) as TResult)
      : PROTOTYPE_GETTER_MISS;
  }

  return PROTOTYPE_GETTER_MISS;
};

const isClobberableFormElement = (node: Node): boolean => {
  const formCtor = (globalThis as { HTMLFormElement?: typeof HTMLFormElement })
    .HTMLFormElement;

  return typeof formCtor === 'function' && node instanceof formCtor;
};

const isClobberableNode = (node: Node): boolean => {
  if (isClobberableFormElement(node)) return true;
  const docCtor = (globalThis as { Document?: typeof Document }).Document;

  return typeof docCtor === 'function' && node instanceof docCtor;
};

/**
 * Read `node.firstChild` via its prototype getter when `node` can shadow DOM
 * traversal with named elements (`<form>` or `Document`).
 */
export const getDomFirstChild = (node: Node): ChildNode | null => {
  if (isClobberableNode(node)) {
    const value = readPrototypeGetter<Node, ChildNode | null>(
      node,
      'firstChild'
    );

    if (value !== PROTOTYPE_GETTER_MISS) return value;
  }

  return node.firstChild;
};

/**
 * Read `node.nextSibling` via its prototype getter when `node` can shadow DOM
 * traversal with named elements (`<form>` or `Document`).
 */
export const getDomNextSibling = (node: Node): ChildNode | null => {
  if (isClobberableNode(node)) {
    const value = readPrototypeGetter<Node, ChildNode | null>(
      node,
      'nextSibling'
    );

    if (value !== PROTOTYPE_GETTER_MISS) return value;
  }

  return node.nextSibling;
};

/**
 * Read `node.childNodes` via its prototype getter when `node` can shadow child
 * iteration with named elements (`<form>` or `Document`).
 */
export const getDomChildNodes = (node: Node): NodeListOf<ChildNode> => {
  if (isClobberableNode(node)) {
    const value = readPrototypeGetter<Node, NodeListOf<ChildNode>>(
      node,
      'childNodes'
    );

    if (value !== PROTOTYPE_GETTER_MISS) return value;
  }

  return node.childNodes;
};

/**
 * Read `element.attributes` via its prototype getter when `element` is a
 * `<form>` whose named controls can shadow attribute inspection.
 */
export const getDomAttributes = (element: Element): NamedNodeMap => {
  if (isClobberableFormElement(element)) {
    const value = readPrototypeGetter<Element, NamedNodeMap>(
      element,
      'attributes'
    );

    if (value !== PROTOTYPE_GETTER_MISS) return value;
  }

  return element.attributes;
};

/**
 * Read attribute names via `Element.prototype.getAttributeNames` or
 * `getDomAttributes`, immune to `<form>` control clobbering.
 */
export const getDomAttributeNames = (element: Element): string[] => {
  const elementCtor = (globalThis as { Element?: typeof Element }).Element;

  if (
    typeof elementCtor === 'function' &&
    element instanceof elementCtor &&
    typeof elementCtor.prototype.getAttributeNames === 'function'
  ) {
    return elementCtor.prototype.getAttributeNames.call(element);
  }

  const attrs = getDomAttributes(element);
  const names: string[] = [];

  for (const attr of attrs) {
    names.push(attr.name);
  }

  return names;
};

export const getDomDocumentBody = (doc: Document): HTMLElement | null => {
  const value = readPrototypeGetter<Document, HTMLElement | null>(doc, 'body');

  return value === PROTOTYPE_GETTER_MISS ? doc.body : value;
};

export const getDomDocumentHead = (doc: Document): HTMLHeadElement | null => {
  const value = readPrototypeGetter<Document, HTMLHeadElement | null>(
    doc,
    'head'
  );

  return value === PROTOTYPE_GETTER_MISS ? doc.head : value;
};

export const getDomDocumentElement = (doc: Document): HTMLElement | null => {
  const value = readPrototypeGetter<Document, HTMLElement | null>(
    doc,
    'documentElement'
  );

  return value === PROTOTYPE_GETTER_MISS ? doc.documentElement : value;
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
