import { words } from '../core/render-values';

const INLINE =
  /*#__PURE__*/
  words(
    'A ABBR ACRONYM B BDI BDO BIG BR BUTTON CANVAS CITE CODE CONTENT DATA DATALIST DEL DFN EM EMBED FONT I IFRAME IMG INPUT INS KBD LABEL MAP MARK MARQUEE MENUITEM METER NOBR NOSCRIPT OBJECT OUTPUT PICTURE PORTAL PROGRESS Q RP RT RUBY S SAMP SELECT SHADOW SLOT SMALL SOURCE SPAN STRIKE STRONG SUB SUP svg TEXTAREA TIME TRACK TT U VAR VIDEO WBR'
  );
export const MATHML_ELEMENTS: ReadonlySet<string> =
  /*#__PURE__*/
  words(
    'annotation annotation-xml maction math menclose merror mfenced mfrac mglyph mi mlabeledtr mlongdiv mmultiscripts mn mo mover mpadded mphantom mprescripts mroot mrow ms mscarries mscarry msgroup msline mspace msqrt msrow mstack mstyle msub msubsup msup mtable mtd mtext mtr munder munderover none semantics'
  );

type Fn = (...a: never[]) => unknown;
const prop = (t: object, k: string, g: boolean): Fn | undefined => {
  for (
    let p = Object.getPrototypeOf(t) as object | null;
    p;
    p = Object.getPrototypeOf(p) as object | null
  ) {
    const d = Object.getOwnPropertyDescriptor(p, k);
    if (d) {
      const f: unknown = Reflect.get(d, g ? 'get' : 'value');
      return typeof f === 'function' ? (f as Fn) : undefined;
    }
  }
  return undefined;
};
export const domGet = <R>(t: object, k: string): R => {
  const f = prop(t, k, true);
  return (f ? Reflect.apply(f, t, []) : Reflect.get(t, k)) as R;
};
export const domCall = <R>(t: object, k: string, ...a: unknown[]): R =>
  Reflect.apply(prop(t, k, false) ?? (Reflect.get(t, k) as Fn), t, a) as R;

export const domNodeType = (t: Node) => domGet<number>(t, 'nodeType');
export const domParentElement = (t: Node) =>
  domGet<Element | null>(t, 'parentElement');
export const domFirstChild = (t: Node) =>
  domGet<ChildNode | null>(t, 'firstChild');
export const domNextSibling = (t: Node) =>
  domGet<ChildNode | null>(t, 'nextSibling');
export const domPreviousElementSibling = (t: Element) =>
  domGet<Element | null>(t, 'previousElementSibling');
export const domTextContent = (t: Node) =>
  domGet<string | null>(t, 'textContent');
export const domTagName = (t: Element) => domGet<string>(t, 'tagName');
export const domNamespaceURI = (t: Element) =>
  domGet<string | null>(t, 'namespaceURI');
export const domDocumentBody = (t: Document) =>
  domGet<Element | null>(t, 'body');
export const domDocumentElement = (t: Document) =>
  domGet<Element | null>(t, 'documentElement');

export const domGetAttribute = (t: Element, k: string) =>
  domCall<string | null>(t, 'getAttribute', k);
export const domSetAttribute = (t: Element, k: string, v: string) =>
  domCall<void>(t, 'setAttribute', k, v);
export const domRemoveAttribute = (t: Element, k: string) => {
  try {
    domCall<void>(t, 'removeAttribute', k);
  } catch {
    /* ignore */
  }
};
export const domRemove = (t: ChildNode) => domCall<void>(t, 'remove');
export const domReplaceChildren = (t: Element, ...n: Array<Node | string>) =>
  domCall<void>(t, 'replaceChildren', ...n);
export const domQuerySelectorAll = <T extends Element = Element>(
  r: ParentNode,
  s: string
) => domCall<NodeListOf<T>>(r, 'querySelectorAll', s);
export const domImportNode = (d: Document, n: Node) =>
  domCall<Node>(d, 'importNode', n, true);
export const domCreateElement = (d: Document, t: string) =>
  domCall<Element>(d, 'createElement', t);
export const domCreateTextNode = (d: Document, t: string) =>
  domCall<Text>(d, 'createTextNode', t);
export const domAttributeNames = (el: Element): string[] => {
  const f = prop(el, 'getAttributeNames', false);
  return f
    ? (Reflect.apply(f, el, []) as string[])
    : Array.from(domGet<NamedNodeMap>(el, 'attributes'), (a) => a.name);
};

export const isHtmlComment = (n: Node): n is Comment => domNodeType(n) === 8;
export const isHtmlText = (n: Node): n is Text => domNodeType(n) === 3;
export const hasMathAncestor = (el: Element | null): boolean => {
  for (let c = el; c; c = domParentElement(c)) {
    if (domTagName(c).toLowerCase() === 'math') return true;
  }
  return false;
};

const isInlineEl = (n: Node): boolean => {
  if (domNodeType(n) !== 1) return false;
  const el = n as Element & Partial<ElementCSSInlineStyle>;
  const t = domTagName(el);
  if (MATHML_ELEMENTS.has(t.toLowerCase()) && hasMathAncestor(el)) return true;
  const d = (
    domGet<CSSStyleDeclaration | undefined>(el, 'style')?.display ?? ''
  ).split(' ')[0];
  if (!d || /^(?:contents|initial|none|revert(?:-layer)?|unset)$/.test(d)) {
    return INLINE.has(t) || /[-:]/.test(t);
  }
  const parent = d === 'inherit' ? domParentElement(el) : null;
  return d.startsWith('inline') || (parent !== null && isInlineEl(parent));
};
export const isHtmlBlockElement = (n: Node): boolean =>
  domNodeType(n) === 1 && !isInlineEl(n);

export const traverseHtmlNode = (
  node: Node,
  cb: (n: Node) => boolean
): void => {
  if (!cb(node)) return;
  for (let ch = domFirstChild(node); ch;) {
    const cur = ch;
    const prev = domGet<ChildNode | null>(ch, 'previousSibling');
    ch = domNextSibling(ch);
    traverseHtmlNode(cur, cb);
    if (
      !domGet(cur, 'previousSibling') &&
      !domNextSibling(cur) &&
      !domGet(cur, 'parentNode') &&
      ch
    ) {
      if (prev !== domGet(ch, 'previousSibling') && domGet(ch, 'parentNode')) {
        ch = prev ? domNextSibling(prev) : domFirstChild(node);
      } else if (
        !domGet(ch, 'previousSibling') &&
        !domNextSibling(ch) &&
        !domGet(ch, 'parentNode')
      ) {
        const a = prev ? domNextSibling(prev) : domFirstChild(node);
        ch = a ? domNextSibling(a) : null;
      }
    }
  }
};
export const traverseHtmlElements = (r: Node, cb: (n: Element) => boolean) =>
  traverseHtmlNode(r, (n) => (domNodeType(n) === 1 ? cb(n as Element) : true));
export const getHtmlComments = (node: Node): string[] => {
  const out: string[] = [];
  traverseHtmlNode(node, (n) => {
    if (isHtmlComment(n) && n.nodeValue) out.push(n.nodeValue);
    return true;
  });
  return out;
};
export const removeHtmlNodesBetweenComments = (
  root: Node,
  start: string,
  end: string
) => {
  traverseHtmlNode(root, (n) => {
    if (!isHtmlComment(n) || n.data !== start) return true;
    let s = domNextSibling(n);
    domRemove(n);
    while (s && !(isHtmlComment(s) && s.data === end)) {
      const nx = domNextSibling(s);
      domRemove(s);
      s = nx;
    }
    if (s) domRemove(s);
    return true;
  });
};
export const postCleanHtml = (html: string) =>
  `<body>${html.trim().replaceAll('\u200B', '')}</body>`;
export const restoreAppleConvertedSpaces = (root: Element, src?: string) => {
  if (src !== undefined && !/apple|&#/i.test(src)) return;
  const d = domGet<Document | null>(root, 'ownerDocument');
  if (d) {
    for (const s of domQuerySelectorAll(root, 'span.Apple-converted-space')) {
      if (
        domGet<NodeListOf<ChildNode>>(s, 'childNodes').length === 1 &&
        domTextContent(s) === '\u00A0'
      ) {
        domCall<void>(s, 'replaceWith', domCreateTextNode(d, ' '));
      }
    }
  }
};
export const withinDomParseLimits = (
  roots: ReadonlyArray<Node | null>,
  maxNodes: number,
  maxDepth: number,
  exceeded?: (n: 'maxNodes' | 'maxDepth', a: number) => void
): boolean => {
  let nodes = 1;
  const fail = (n: 'maxNodes' | 'maxDepth', a: number) => {
    exceeded?.(n, a);
    return false;
  };
  if (nodes > maxNodes) return fail('maxNodes', nodes);
  const w = (p: Node, d: number): boolean => {
    if (d > maxDepth) return fail('maxDepth', d);
    for (let c = domFirstChild(p); c; c = domNextSibling(c)) {
      nodes += 1;
      if (nodes > maxNodes) return fail('maxNodes', nodes);
      if (d + 1 > maxDepth) return fail('maxDepth', d + 1);
      if (domNodeType(c) === 1) {
        if (!w(c, d + 1)) return false;
        if (domGet<string>(c, 'localName') === 'template' && 'content' in c) {
          nodes += 1;
          if (nodes > maxNodes) return fail('maxNodes', nodes);
          if (!w((c as HTMLTemplateElement).content, d + 2)) return false;
        }
      }
    }
    return true;
  };
  return roots.every((r) => !r || w(r, 0));
};
export const getDomPlainText = (root: Element): string | null => {
  let out = '';
  for (let c = domFirstChild(root); c; c = domNextSibling(c)) {
    const t = domNodeType(c);
    if (t === 8) continue;
    if (t !== 3) return null;
    out += c.nodeValue ?? '';
  }
  return out;
};
