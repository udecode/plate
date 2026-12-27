import { words } from '../../core/render-values';
import { parseStyleDeclarations } from '../../html/html-parse.rules.internal';
import { VOID_HTML_TAGS } from '../../html/html-scan';
import {
  type MathmlElementLike,
  type MathmlAttrLike,
  MATHML_ELEMENTS,
} from './mathmlTex.internal';
import { once } from './mathmlTexSymbols.internal';

const HTML_RAW_TEXT_TAGS = words(
  'iframe noembed noframes noscript script style xmp'
);

const HTML_RCDATA_TAGS = words('textarea title');

const HTML_HEAD_TAGS = words(
  'base link meta noscript script style template title'
);

const HTML_P_CLOSING_TAGS = words(
  'address article aside blockquote details dialog dir div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr main menu nav ol p pre search section table ul'
);

const HTML_SCOPE_BOUNDARIES = words(
  'applet caption marquee math object svg table td template th'
);

export class HtmlTreeText {
  nodeValue: string;
  readonly nodeType: number;
  constructor(value: string, type = 3) {
    this.nodeValue = value;
    this.nodeType = type;
  }
  get textContent() {
    return this.nodeValue;
  }
}
export type HtmlTreeNode = HtmlTreeText | HtmlTreeElement;
type Predicate = (el: HtmlTreeElement) => boolean;
export class HtmlTreeElement implements MathmlElementLike {
  readonly nodeType = 1;
  readonly attrs: Record<string, string> = Object.create(null);
  readonly nodes: HtmlTreeNode[] = [];
  parentElement: HtmlTreeElement | null = null;
  index = 0;
  private originalPath?: number[];
  private elements?: HtmlTreeElement[];
  private style?: Record<string, string>;
  readonly localName: string;
  constructor(localName: string, attrs: readonly MathmlAttrLike[] = []) {
    this.localName = localName;
    for (const { name, value } of attrs) this.attrs[name] ??= value;
  }
  get tagName() {
    return MATHML_ELEMENTS.has(this.localName)
      ? this.localName
      : this.localName.toUpperCase();
  }
  get attributes() {
    return Object.entries(this.attrs).map(([name, value]) => ({ name, value }));
  }
  get childNodes() {
    return this.nodes;
  }
  get children() {
    return (this.elements ??= this.nodes.filter(isElement));
  }
  get firstElementChild() {
    return this.children[0] ?? null;
  }
  get textContent(): string {
    return this.nodes
      .map((n) => (n.nodeType === 8 ? '' : n.textContent))
      .join('');
  }
  get path(): number[] {
    return (
      this.originalPath ??
      (this.parentElement && this.parentElement.localName !== 'head'
        ? [...this.parentElement.path, this.index]
        : [])
    );
  }
  get classList() {
    return {
      contains: (name: string) =>
        this.attrs.class?.split(/[\t\n\f\r ]+/u).includes(name) ?? false,
    };
  }
  getStyleMap() {
    return (this.style ??= parseStyleDeclarations(this.attrs.style));
  }
  getAttribute(name: string) {
    return this.attrs[name.toLowerCase()] ?? null;
  }
  hasAttribute(name: string) {
    return name.toLowerCase() in this.attrs;
  }
  replaceWith(...nodes: HtmlTreeNode[]) {
    const parent = this.parentElement;
    if (!parent) return;
    const index = parent.nodes.indexOf(this);
    if (index === -1) return;
    for (const n of nodes) {
      if (isElement(n)) {
        n.originalPath = n.path;
        n.parentElement = parent;
      }
    }
    parent.nodes.splice(index, 1, ...nodes);
    parent.elements = undefined;
    this.parentElement = null;
  }
  closest(test: Predicate): HtmlTreeElement | null {
    if (test(this)) return this;
    for (let n = this.parentElement; n; n = n.parentElement) {
      if (test(n)) return n;
    }
    return null;
  }
  queryAll(test: Predicate, out: HtmlTreeElement[] = []) {
    for (const el of this.nodes) {
      if (isElement(el)) {
        if (test(el)) out.push(el);
        el.queryAll(test, out);
      }
    }
    return out;
  }
}
export const isElement = (node: HtmlTreeNode): node is HtmlTreeElement =>
  node instanceof HtmlTreeElement;

const entities =
  /*#__PURE__*/
  once(() => {
    const names: Record<string, string> = Object.create(null);
    for (const entry of 'Alpha=\u0391 ApplyFunction=\u2061 Beta=\u0392 Chi=\u03A7 Delta=\u0394 Epsilon=\u0395 Eta=\u0397 Gamma=\u0393 Im=\u2111 InvisibleComma=\u2063 InvisibleTimes=\u2062 Iota=\u0399 Kappa=\u039A Lambda=\u039B MediumSpace=\u205F Mu=\u039C NegativeMediumSpace=\u200B NegativeThickSpace=\u200B NegativeThinSpace=\u200B NegativeVeryThinSpace=\u200B NoBreak=\u2060 Nu=\u039D Omega=\u03A9 Omicron=\u039F Phi=\u03A6 Pi=\u03A0 Prime=\u2033 Psi=\u03A8 Re=\u211C Rho=\u03A1 Sigma=\u03A3 Tau=\u03A4 Theta=\u0398 ThickSpace=\u205F\u200A ThinSpace=\u2009 Upsilon=\u03A5 VeryThinSpace=\u200A Xi=\u039E Zeta=\u0396 af=\u2061 aleph=\u2135 alpha=\u03B1 amp=& and=\u2227 ang=\u2220 apos=\' approx=\u2248 asymp=\u2248 beta=\u03B2 bull=\u2022 cap=\u2229 chi=\u03C7 cong=\u2245 copy=\u00A9 cup=\u222A dagger=\u2020 darr=\u2193 deg=\u00B0 delta=\u03B4 divide=\u00F7 empty=\u2205 emsp=\u2003 ensp=\u2002 epsilon=\u03B5 equiv=\u2261 eta=\u03B7 exist=\u2203 forall=\u2200 gamma=\u03B3 ge=\u2265 gt=> hArr=\u21D4 harr=\u2194 hellip=\u2026 ic=\u2063 infin=\u221E int=\u222B iota=\u03B9 isin=\u2208 it=\u2062 kappa=\u03BA lArr=\u21D0 lambda=\u03BB larr=\u2190 ldquo=\u201C le=\u2264 lrm=\u200E lsquo=\u2018 lt=< mdash=\u2014 middot=\u00B7 minus=\u2212 mu=\u03BC nabla=\u2207 nbsp=\u00A0 ndash=\u2013 ne=\u2260 not=\u00AC notin=\u2209 nu=\u03BD omega=\u03C9 omicron=\u03BF oplus=\u2295 or=\u2228 otimes=\u2297 part=\u2202 perp=\u22A5 phi=\u03C6 pi=\u03C0 plusmn=\u00B1 prime=\u2032 prod=\u220F prop=\u221D psi=\u03C8 quot=" rArr=\u21D2 radic=\u221A rarr=\u2192 rdquo=\u201D reg=\u00AE rho=\u03C1 rlm=\u200F rsquo=\u2019 sdot=\u22C5 shy=\u00AD sigma=\u03C3 sim=\u223C sub=\u2282 sube=\u2286 sum=\u2211 sup=\u2283 supe=\u2287 tau=\u03C4 theta=\u03B8 thinsp=\u2009 times=\u00D7 trade=\u2122 uarr=\u2191 upsilon=\u03C5 xi=\u03BE zeta=\u03B6 zwj=\u200D zwnj=\u200C'.split(
      ' '
    )) {
      const [name, value] = entry.split('=');
      names[name] = value;
    }
    return names;
  });
const c1 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ';
const decode = (s: string, warn: () => void) =>
  s.replace(
    /&(?:#([xX][\da-fA-F]+|\d+)|([a-zA-Z]\w*));/gu,
    (raw, num, name) => {
      if (!num) return entities()[name] ?? raw;
      const cp = Number(num.replace(/^x/i, '0x'));
      if (!cp || cp > 0x10_ff_ff || (cp >= 0xd8_00 && cp <= 0xdf_ff)) {
        return '\uFFFD';
      }
      if (
        cp <= 8 ||
        cp === 11 ||
        (cp >= 13 && cp <= 31) ||
        (cp >= 127 && cp <= 159)
      ) {
        warn();
      }
      return c1[cp - 128] ?? String.fromCodePoint(cp);
    }
  );
const implied: Record<string, readonly [string, string]> = {
  li: ['li', 'dir menu ol ul'],
  dt: ['dt dd', 'dl'],
  dd: ['dt dd', 'dl'],
  tr: ['td th tr', 'table tbody tfoot thead'],
  td: ['td th', 'table tbody tfoot thead tr'],
  th: ['td th', 'table tbody tfoot thead tr'],
};

// Preserve comment slots for diagnostics, CDATA, and raw TeX before entity decoding.
export function readTree(source: string, warn = () => {}, limit = 256) {
  const html = source.replace(/\r\n?/gu, '\n');
  const head = new HtmlTreeElement('head');
  const body = new HtmlTreeElement('body');
  let root = head;
  let foreign = 0;
  let depth = 0;
  let first: HtmlTreeElement | null = null;
  const stack: HtmlTreeElement[] = [];
  const parent = () => stack.at(-1) ?? root;
  const pop = () => {
    if (/^(math|svg)$/.test(stack.pop()?.localName ?? '')) foreign -= 1;
  };
  const enterBody = () => {
    if (root === head) {
      stack.length = 0;
      foreign = 0;
      root = body;
    }
  };
  const text = (value: string) => {
    if (!value) return;
    if (!stack.length && root === head) {
      if (!/[^\t\n\f\r ]/u.test(value)) return;
      enterBody();
    }
    const { nodes } = parent();
    const last = nodes.at(-1);
    if (last instanceof HtmlTreeText && last.nodeType === 3) {
      last.nodeValue += value;
    } else nodes.push(new HtmlTreeText(value));
  };
  const token =
    /([^<]+)|<!--([\s\S]*?)(?:-->|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<[!?][^>]*>?|<\/([^>]*)>?|<([\w:-]+)|</gy;
  const attr =
    /[\t\n\f\r ]*(?:(\/?>)|([^ \t\n\f\r=/>]+)[ \t\n\f\r]*(?:=[ \t\n\f\r]*(?:"([^"]*)"?|'([^']*)'?|([^ \t\n\f\r>]*)))?|[=/])/gy;
  let m: RegExpExecArray | null;
  while ((m = token.exec(html))) {
    const [raw, plain, comment, cdata, close, open] = m;
    if (plain || raw === '<') {
      text(decode(raw, warn));
      continue;
    }
    if (comment !== undefined) {
      parent().nodes.push(new HtmlTreeText(comment, 8));
      continue;
    }
    if (cdata !== undefined) {
      text(cdata);
      continue;
    }
    if (close !== undefined) {
      const tag = close.trim().split(/[\s/]/u)[0].toLowerCase();
      if (tag === 'head') enterBody();
      else {
        for (let i = stack.length - 1; i >= 0; i--) {
          const name = stack[i].localName;
          if (name === tag) {
            while (stack.length > i) pop();
            break;
          }
          if (
            !foreign &&
            HTML_SCOPE_BOUNDARIES.has(name) &&
            !HTML_SCOPE_BOUNDARIES.has(tag)
          ) {
            break;
          }
        }
      }
      continue;
    }
    if (!open) continue;
    const tag = open.toLowerCase();
    const el = new HtmlTreeElement(tag);
    attr.lastIndex = token.lastIndex;
    while ((m = attr.exec(html))) {
      token.lastIndex = attr.lastIndex;
      if (m[1]) break;
      if (m[2]) {
        const value = decode(m[3] ?? m[4] ?? m[5] ?? '', warn);
        el.attrs[m[2].toLowerCase()] ??= value;
      }
    }
    if (tag === 'html' || tag === 'head') continue;
    if (tag === 'body' || (!stack.length && !HTML_HEAD_TAGS.has(tag))) {
      enterBody();
    }
    if (tag === 'body') continue;
    if (!foreign) {
      const rule = HTML_P_CLOSING_TAGS.has(tag)
        ? ['p', '']
        : /^(tbody|thead|tfoot)$/.test(tag)
          ? ['tbody td tfoot th thead tr', 'table']
          : Object.hasOwn(implied, tag)
            ? implied[tag]
            : undefined;
      if (rule) {
        const [targets, stop] = rule;
        for (let i = stack.length - 1; i >= 0; i--) {
          const name = stack[i].localName;
          if (targets.split(' ').includes(name)) {
            stack.length = i;
            break;
          }
          if (
            stop.split(' ').includes(name) ||
            (!stop.includes('table') && HTML_SCOPE_BOUNDARIES.has(name))
          ) {
            break;
          }
        }
      }
    }
    depth = Math.max(depth, stack.length + 1);
    if (depth > limit) break;
    el.parentElement = parent();
    el.index = parent().nodes.push(el) - 1;
    if (tag === 'math' && root === body) first ??= el;
    const boundary = tag === 'math' || tag === 'svg';
    if (foreign || boundary) {
      if (m?.[1] === '/>') continue;
    } else if (VOID_HTML_TAGS.has(tag)) continue;
    else if (HTML_RAW_TEXT_TAGS.has(tag) || HTML_RCDATA_TAGS.has(tag)) {
      const end = new RegExp(`</${tag}(?=[\\s/>])[^>]*>`, 'igu');
      end.lastIndex = token.lastIndex;
      const content = html.slice(token.lastIndex, end.exec(html)?.index);
      if (content) {
        el.nodes.push(
          new HtmlTreeText(
            HTML_RCDATA_TAGS.has(tag) ? decode(content, warn) : content
          )
        );
      }
      token.lastIndex = end.lastIndex || html.length;
      continue;
    } else if (
      (tag === 'pre' || tag === 'listing') &&
      html[token.lastIndex] === '\n'
    ) {
      token.lastIndex += 1;
    }
    stack.push(el);
    if (boundary) foreign += 1;
  }
  return { head, body, depth, first };
}
