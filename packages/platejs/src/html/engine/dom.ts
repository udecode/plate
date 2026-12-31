import { words } from '../../core/render-values';
import { utf8ByteLength } from '../../core/utf8';

/*#__PURE__*/
const INLINE_UPPER = words(
  'A ABBR ACRONYM B BDI BDO BIG BR BUTTON CANVAS CITE CODE CONTENT DATA DATALIST DEL DFN EM EMBED FONT I IFRAME IMG INPUT INS KBD LABEL MAP MARK MARQUEE MENUITEM METER NOBR NOSCRIPT OBJECT OUTPUT PICTURE PORTAL PROGRESS Q RP RT RUBY S SAMP SELECT SHADOW SLOT SMALL SOURCE SPAN STRIKE STRONG SUB SUP svg TEXTAREA TIME TRACK TT U VAR VIDEO WBR'
);
/*#__PURE__*/
export const MATHML_ELEMENTS: ReadonlySet<string> = words(
  'annotation annotation-xml maction math menclose merror mfenced mfrac mglyph mi mlabeledtr mlongdiv mmultiscripts mn mo mover mpadded mphantom mprescripts mroot mrow ms mscarries mscarry msgroup msline mspace msqrt msrow mstack mstyle msub msubsup msup mtable mtd mtext mtr munder munderover none semantics'
);
/*#__PURE__*/
export const MATHML_FIRST_CHILD_DRAWN: ReadonlySet<string> =
  words('maction semantics');
export const getHtmlByteLength = (source: string) => utf8ByteLength(source);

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

const guard: ProxyHandler<object> = {
  get(node, key) {
    if (typeof key !== 'string') return Reflect.get(node, key, node);
    const g = prop(node, key, true);
    if (g) return Reflect.apply(g, node, []);
    const m = prop(node, key, false) ?? Reflect.get(node, key, node);
    return typeof m === 'function' ? m.bind(node) : m;
  },
  set: (node, key, value) => Reflect.set(node, key, value, node),
};

/** Safe read wrapper preventing DOM clobbering on `<form>`, `Document`, and shadowed nodes. */
export const real = <T extends Node>(node: T): T => {
  if ('nextIn' in node) return node;
  const { localName, nodeType } = node as Node & { localName?: unknown };
  const clean = Object.getOwnPropertyNames(node).length === 0;
  return clean &&
    (nodeType === 3 ||
      (nodeType === 1 && typeof localName === 'string' && localName !== 'form'))
    ? node
    : new Proxy<T>(node, guard);
};

const isFormDomNode = (node: Node): boolean =>
  typeof HTMLFormElement !== 'undefined' && node instanceof HTMLFormElement;

/** Fast DOM clobbering guard for freshly parsed inert browser trees where only `Document` and `<form>` can clobber. */
export const realParsed = <T extends Node>(node: T): T => {
  if ('nextIn' in node) return node;
  if (isFormDomNode(node)) return new Proxy<T>(node, guard);
  const { nodeType } = node;
  if (nodeType === 3 || nodeType === 8) return node;
  if (nodeType === 1 && (node as unknown as Element).localName !== 'form') {
    return node;
  }
  return real(node);
};

export const isHtmlComment = (n: Node): n is Comment => real(n).nodeType === 8;
export const isHtmlText = (n: Node): n is Text => real(n).nodeType === 3;

const isInlineEl = (n: Node): boolean => {
  const r = real(n);
  if (r.nodeType !== 1) return false;
  const el = r as Element & Partial<ElementCSSInlineStyle>;
  const t = el.tagName;
  if (MATHML_ELEMENTS.has(t.toLowerCase())) {
    for (let c: Element | null = el; c; c = real(c).parentElement) {
      if (real(c).tagName.toLowerCase() === 'math') return true;
    }
  }
  const d = (el.style?.display ?? '').split(' ')[0];
  if (!d || /^(?:contents|initial|none|revert(?:-layer)?|unset)$/.test(d)) {
    return INLINE_UPPER.has(t) || /[-:]/.test(t);
  }
  const p = d === 'inherit' ? el.parentElement : null;
  return d.startsWith('inline') || (p !== null && isInlineEl(p));
};

export const isHtmlBlockElement = (n: Node) =>
  real(n).nodeType === 1 && !isInlineEl(n);

export const traverseHtmlNode = (
  node: Node,
  cb: (n: Node) => boolean
): void => {
  if (!cb(node)) return;
  for (let ch = real(node).firstChild; ch;) {
    const [cur, prev] = [ch, real(ch).previousSibling];
    ch = real(ch).nextSibling;
    traverseHtmlNode(cur, cb);
    if (!real(cur).parentNode && ch) {
      const reset = prev ? real(prev).nextSibling : real(node).firstChild;
      if (!real(ch).parentNode) ch = reset ? real(reset).nextSibling : null;
      else if (prev !== real(ch).previousSibling) ch = reset;
    }
  }
};

export const traverseHtmlElements = (r: Node, cb: (n: Element) => boolean) =>
  traverseHtmlNode(r, (n) =>
    real(n).nodeType === 1 ? cb(n as Element) : true
  );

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
) =>
  traverseHtmlNode(root, (n) => {
    if (!isHtmlComment(n) || n.data !== start) return true;
    let s = real(n).nextSibling;
    real(n).remove();
    while (s && !(isHtmlComment(s) && s.data === end)) {
      const nx = real(s).nextSibling;
      real(s).remove();
      s = nx;
    }
    if (s) real(s).remove();
    return true;
  });

export const postCleanHtml = (html: string) =>
  `<body>${html.trim().replaceAll('\u200B', '')}</body>`;
export const templateContent = (el: Element): Node | null =>
  el.localName === 'template'
    ? ((el as Partial<HTMLTemplateElement>).content ?? null)
    : null;

export const restoreAppleConvertedSpaces = (root: Element, src?: string) => {
  if (src !== undefined && !/apple|&#/i.test(src)) return;
  const doc = real(root).ownerDocument;
  if (!doc) return;
  for (const span of real(root).querySelectorAll(
    'span.Apple-converted-space'
  )) {
    const s = real(span);
    if (s.childNodes.length === 1 && s.textContent === '\u00A0') {
      s.replaceWith(real(doc).createTextNode(' '));
    }
  }
};

export const withinDomParseLimits = (
  roots: ReadonlyArray<Node | null>,
  maxNodes: number,
  maxDepth: number,
  exceeded?: (n: 'maxNodes' | 'maxDepth', a: number) => void,
  trustedDom: boolean | 'no-form' = false
): boolean => {
  const safe =
    trustedDom === 'no-form'
      ? <T extends Node>(n: T) => n
      : trustedDom
        ? realParsed
        : real;
  let nodes = 1;
  const fail = (n: 'maxNodes' | 'maxDepth', a: number) => {
    exceeded?.(n, a);
    return false;
  };
  if (nodes > maxNodes) return fail('maxNodes', nodes);
  const walk = (parent: Node, depth: number): boolean => {
    if (depth > maxDepth) return fail('maxDepth', depth);
    for (let kid = parent.firstChild; kid;) {
      const node = safe(kid);
      kid = node.nextSibling;
      if ((nodes += 1) > maxNodes) return fail('maxNodes', nodes);
      if (depth + 1 > maxDepth) return fail('maxDepth', depth + 1);
      if (node.nodeType === 1) {
        const c = templateContent(node as Element);
        if (!walk(node, depth + 1)) return false;
        if (
          c &&
          ((nodes += 1) > maxNodes
            ? !fail('maxNodes', nodes)
            : !walk(safe(c), depth + 2))
        ) {
          return false;
        }
      }
    }
    return true;
  };
  return roots.every((root) => !root || walk(real(root), 0));
};

export const getDomPlainText = (root: Element): string | null => {
  let out = '';
  for (let c = real(root).firstChild; c; c = real(c).nextSibling) {
    const t = real(c).nodeType;
    if (t === 8) continue;
    if (t !== 3) return null;
    out += c.nodeValue ?? '';
  }
  return out;
};
