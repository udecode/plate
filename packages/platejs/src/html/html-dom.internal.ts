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

const guard: ProxyHandler<object> = {
  get(node, key) {
    if (typeof key !== 'string') return Reflect.get(node, key, node);
    const getter = prop(node, key, true);
    if (getter) return Reflect.apply(getter, node, []);
    const method = prop(node, key, false) ?? Reflect.get(node, key, node);
    return typeof method === 'function' ? method.bind(node) : method;
  },
  set: (node, key, value) => Reflect.set(node, key, value, node),
};
/**
 * The same node, safe to read. A form and a document show their named children as
 * properties of their own, so hostile HTML can hide `firstChild` behind an input.
 */
export const real = <T extends Node>(node: T): T => {
  const { localName, nodeType } = node as Node & { localName?: unknown };
  const isPlain =
    nodeType === 3 ||
    (nodeType === 1 && typeof localName === 'string' && localName !== 'form');
  return isPlain ? node : new Proxy<T>(node, guard);
};

const domNodeType = (t: Node) => domGet<number>(t, 'nodeType');
const domParentElement = (t: Node) =>
  domGet<Element | null>(t, 'parentElement');
const domFirstChild = (t: Node) => domGet<ChildNode | null>(t, 'firstChild');
const domNextSibling = (t: Node) => domGet<ChildNode | null>(t, 'nextSibling');
const domTextContent = (t: Node) => domGet<string | null>(t, 'textContent');
const domTagName = (t: Element) => domGet<string>(t, 'tagName');
export const domDocumentBody = (t: Document) =>
  domGet<Element | null>(t, 'body');
export const domRemove = (t: ChildNode) => domCall<void>(t, 'remove');
const domQuerySelectorAll = <T extends Element = Element>(
  r: ParentNode,
  s: string
) => domCall<NodeListOf<T>>(r, 'querySelectorAll', s);
const domCreateTextNode = (d: Document, t: string) =>
  domCall<Text>(d, 'createTextNode', t);
export const isHtmlComment = (n: Node): n is Comment => domNodeType(n) === 8;
export const isHtmlText = (n: Node): n is Text => domNodeType(n) === 3;
const hasMathAncestor = (el: Element | null): boolean => {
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
/** What a template holds. In an image, an element of this name holds nothing. */
export const templateContent = (element: Element): Node | null =>
  element.localName === 'template'
    ? ((element as Partial<HTMLTemplateElement>).content ?? null)
    : null;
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
  const walk = (parent: Node, depth: number): boolean => {
    if (depth > maxDepth) return fail('maxDepth', depth);
    let kid: Node | null = real(parent).firstChild;
    while (kid) {
      const node = real(kid);
      nodes += 1;
      if (nodes > maxNodes) return fail('maxNodes', nodes);
      if (depth + 1 > maxDepth) return fail('maxDepth', depth + 1);
      if (node.nodeType === 1) {
        if (!walk(kid, depth + 1)) return false;
        const content = templateContent(node as Element);
        if (content) {
          nodes += 1;
          if (nodes > maxNodes) return fail('maxNodes', nodes);
          if (!walk(content, depth + 2)) return false;
        }
      }
      kid = node.nextSibling;
    }
    return true;
  };
  return roots.every((root) => !root || walk(root, 0));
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
