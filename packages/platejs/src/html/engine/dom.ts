import { words } from '../../core/render-values';
import { utf8ByteLength } from '../../core/utf8';

const INLINE_UPPER =
  /*#__PURE__*/
  words(
    'A ABBR ACRONYM B BDI BDO BIG BR BUTTON CANVAS CITE CODE CONTENT DATA DATALIST DEL DFN EM EMBED FONT I IFRAME IMG INPUT INS KBD LABEL MAP MARK MARQUEE MENUITEM METER NOBR NOSCRIPT OBJECT OUTPUT PICTURE PORTAL PROGRESS Q RP RT RUBY S SAMP SELECT SHADOW SLOT SMALL SOURCE SPAN STRIKE STRONG SUB SUP svg TEXTAREA TIME TRACK TT U VAR VIDEO WBR'
  );
export const MATHML_ELEMENTS: ReadonlySet<string> =
  /*#__PURE__*/
  words(
    'annotation annotation-xml maction math menclose merror mfenced mfrac mglyph mi mlabeledtr mlongdiv mmultiscripts mn mo mover mpadded mphantom mprescripts mroot mrow ms mscarries mscarry msgroup msline mspace msqrt msrow mstack mstyle msub msubsup msup mtable mtd mtext mtr munder munderover none semantics'
  );
export const MATHML_FIRST_CHILD_DRAWN: ReadonlySet<string> =
  /*#__PURE__*/
  words('maction semantics');
export const getHtmlByteLength = (source: string) => utf8ByteLength(source);

const guard: ProxyHandler<object> = {
  get(node, key) {
    const proto = Object.getPrototypeOf(node) as object;
    const value: unknown = Reflect.get(key in proto ? proto : node, key, node);
    return typeof value === 'function' ? value.bind(node) : value;
  },
};

/** Safe read wrapper preventing DOM clobbering on `<form>`, `Document`, and shadowed nodes. */
export const real = <T extends Node>(node: T): T => {
  if ('nextIn' in node) return node;
  return node.nodeType === 9 ||
    (node as Node & { localName?: unknown }).localName === 'form' ||
    Object.getOwnPropertyNames(node).length ||
    (typeof HTMLFormElement !== 'undefined' && node instanceof HTMLFormElement)
    ? new Proxy<T>(node, guard)
    : node;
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
  const safe = trustedDom === 'no-form' ? <T extends Node>(n: T) => n : real;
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
