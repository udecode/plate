import { decodeHtmlEntities, words } from '../../core/render-values';
import { createMatcher, parseSelector } from './selector';
import { parseStyleDeclarations } from './spec';
import { parseHtmlAttrs, RAW_SKIP_HTML_TAGS, scanHtmlTokens } from './write';

const HTML_NS = 'http://www.w3.org/1999/xhtml';
const [ELEMENT, TEXT, DOCUMENT, FRAGMENT] = [1, 3, 9, 11];
const NAMES = new Map([
  [TEXT, '#text'],
  [DOCUMENT, '#document'],
  [FRAGMENT, '#document-fragment'],
]);
const VOID =
  /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;
const ESC: Readonly<Record<string, string>> = {
  '"': '&quot;',
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '\u00A0': '&nbsp;',
};

type Child = LightNode | string;
type LightElement = LightNode & Readonly<{ localName: string }>;
type NodeInit = Readonly<{
  document?: LightDocument;
  name?: string;
  namespace?: string;
  type: number;
  value?: string;
}>;

const readList = (list: string) =>
  (list.match(/(?:\[(?:"[^"]*"|'[^']*'|[^\]"'])*\]|[^,[])+/g) ?? [])
    .map(parseSelector)
    .flatMap((s) => (s ? [createMatcher(s)] : []));
const isElement = (node: LightNode | null): node is LightElement =>
  node?.nodeType === ELEMENT;
const esc = (text: string, re: RegExp) => text.replace(re, (c) => ESC[c]);
const markup = (node: LightNode): string => {
  if (node.nodeType === TEXT) return esc(node.data, /[&<>\u00A0]/g);
  if (!isElement(node)) return node.nodeType === FRAGMENT ? node.innerHTML : '';
  const attrs = node.attributes
    .map(({ name, value }) => ` ${name}="${esc(value, /["&<>\u00A0]/g)}"`)
    .join('');
  return VOID.test(node.localName)
    ? `<${node.localName}${attrs}>`
    : `<${node.localName}${attrs}>${node.innerHTML}</${node.localName}>`;
};

/** Lightweight linked-sibling DOM used by server parsing and DOM-free HTML readers. */
export class LightNode {
  readonly localName: string | undefined;
  readonly namespaceURI: string | null;
  readonly nodeType: number;
  readonly ownerDocument: LightDocument | null;
  firstChild: LightNode | null = null;
  lastChild: LightNode | null = null;
  nextSibling: LightNode | null = null;
  nodeValue: string | null;
  parentNode: LightNode | null = null;
  previousSibling: LightNode | null = null;
  content: LightNode | null = null;
  location: { endOffset: number; startOffset: number } | null = null;
  private attrs: Map<string, string> | null = null;

  constructor({ document, name, namespace, type, value }: NodeInit) {
    this.localName = name;
    this.namespaceURI = type === ELEMENT ? (namespace ?? HTML_NS) : null;
    this.nodeType = type;
    this.nodeValue = value ?? null;
    this.ownerDocument = document ?? null;
  }

  get style() {
    const css = parseStyleDeclarations(this.getAttribute('style') ?? undefined);
    const style: Record<string, unknown> = {
      getPropertyValue: (k: string) => css[k.toLowerCase()] ?? '',
    };
    for (const [k, v] of Object.entries(css)) {
      style[k] = v;
      style[k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = v;
    }
    return style;
  }
  get attributes() {
    return Array.from(this.attrs ?? [], ([name, value]) => ({ name, value }));
  }
  get childNodes(): LightNode[] {
    const out: LightNode[] = [];
    for (let k = this.firstChild; k; k = k.nextSibling) out.push(k);
    return out;
  }
  get children() {
    return this.childNodes.filter(isElement);
  }
  get className() {
    return this.getAttribute('class') ?? '';
  }
  set className(v: string) {
    this.setAttribute('class', v);
  }
  get data() {
    return this.nodeValue ?? '';
  }
  set data(v: string) {
    this.nodeValue = v;
  }
  get dataset(): Record<string, string | undefined> {
    const out: Record<string, string | undefined> = {};
    for (const [k, v] of this.attrs ?? []) {
      if (k.startsWith('data-')) {
        out[
          k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
        ] = v;
      }
    }
    return out;
  }
  get firstElementChild(): LightNode | null {
    let k = this.firstChild;
    while (k && !isElement(k)) k = k.nextSibling;
    return k;
  }
  get id(): string {
    return this.getAttribute('id') ?? '';
  }
  set id(v: string) {
    this.setAttribute('id', v);
  }
  get innerHTML(): string {
    return (this.content ?? this).childNodes.map(markup).join('');
  }
  get nextElementSibling(): LightNode | null {
    let k = this.nextSibling;
    while (k && !isElement(k)) k = k.nextSibling;
    return k;
  }
  get nodeName(): string {
    return NAMES.get(this.nodeType) ?? this.tagName ?? '#comment';
  }
  get outerHTML(): string {
    return markup(this);
  }
  get parentElement(): LightElement | null {
    return isElement(this.parentNode) ? this.parentNode : null;
  }
  get previousElementSibling(): LightNode | null {
    let k = this.previousSibling;
    while (k && !isElement(k)) k = k.previousSibling;
    return k;
  }
  get tagName() {
    return this.namespaceURI === HTML_NS
      ? this.localName?.toUpperCase()
      : this.localName;
  }
  get textContent(): string {
    if (this.nodeType !== ELEMENT && this.nodeType !== FRAGMENT) {
      return this.nodeValue ?? '';
    }
    let all = '';
    for (let n = this.firstChild; n; n = n.nextIn(this)) {
      if (n.nodeType === TEXT) all += n.nodeValue ?? '';
    }
    return all;
  }
  set textContent(v: string) {
    if (this.nodeType === ELEMENT || this.nodeType === FRAGMENT) {
      this.replaceChildren(...(v ? [v] : []));
    } else this.nodeValue = v;
  }

  after(...nodes: Child[]) {
    if (this.parentNode) this.parentNode.place(nodes, this.nextBut(nodes));
  }
  append(...nodes: Child[]) {
    this.place(nodes, null);
  }
  appendChild<T extends LightNode>(node: T): T {
    this.place([node], null);
    return node;
  }
  before(...nodes: Child[]) {
    if (this.parentNode) this.parentNode.place(nodes, this);
  }
  cloneNode(deep = false): LightNode {
    const copy = new LightNode({
      document: this.ownerDocument ?? undefined,
      name: this.localName,
      namespace: this.namespaceURI ?? undefined,
      type: this.nodeType,
      value: this.nodeValue ?? undefined,
    });
    if (this.attrs) copy.attrs = new Map(this.attrs);
    copy.content = this.content?.cloneNode(deep) ?? null;
    if (deep) copy.append(...this.childNodes.map((k) => k.cloneNode(true)));
    return copy;
  }
  closest(selectors: string): LightElement | null {
    if (isElement(this) && this.matches(selectors)) return this;
    for (let n: LightNode | null = this.parentNode; n; n = n.parentNode) {
      if (isElement(n) && n.matches(selectors)) return n;
    }
    return null;
  }
  contains(other: LightNode | null) {
    for (let n = other; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  getAttribute(name: string) {
    return this.attrs?.get(name) ?? this.attrs?.get(name.toLowerCase()) ?? null;
  }
  getAttributeNames() {
    return this.attrs ? [...this.attrs.keys()] : [];
  }
  hasAttribute(name: string) {
    return this.getAttribute(name) !== null;
  }
  hasAttributes() {
    return Boolean(this.attrs?.size);
  }
  insertBefore<T extends LightNode>(node: T, next: LightNode | null): T {
    this.place([node], next);
    return node;
  }
  matches(selectors: string) {
    return readList(selectors).some((m) => m(this as unknown as Element));
  }
  prepend(...nodes: Child[]) {
    this.place(nodes, this.firstChild);
  }
  querySelector(selectors: string) {
    return this.find(selectors, 1)[0] ?? null;
  }
  querySelectorAll(selectors: string) {
    return this.find(selectors, Number.POSITIVE_INFINITY);
  }
  remove(): void {
    const { nextSibling: next, parentNode, previousSibling: prev } = this;
    if (!parentNode) return;
    if (prev) prev.nextSibling = next;
    else parentNode.firstChild = next;
    if (next) next.previousSibling = prev;
    else parentNode.lastChild = prev;
    this.nextSibling = null;
    this.parentNode = null;
    this.previousSibling = null;
  }
  removeAttribute(name: string) {
    if (!this.attrs?.delete(name)) this.attrs?.delete(name.toLowerCase());
  }
  replaceChildren(...nodes: Child[]) {
    while (this.firstChild) this.firstChild.remove();
    this.place(nodes, null);
  }
  replaceWith(...nodes: Child[]) {
    const { parentNode } = this;
    if (!parentNode) return;
    const next = this.nextBut(nodes);
    this.remove();
    parentNode.place(nodes, next);
  }
  setAttribute(name: string, value: string) {
    (this.attrs ??= new Map()).set(
      this.namespaceURI === HTML_NS ? name.toLowerCase() : name,
      String(value)
    );
  }
  place(nodes: readonly Child[], next: LightNode | null): void {
    for (const item of nodes) {
      const node =
        typeof item === 'string'
          ? new LightNode({
              document: this.ownerDocument ?? undefined,
              type: TEXT,
              value: item,
            })
          : item;
      if (node === next) continue;
      if (node.firstChild && node.contains(this)) {
        throw new Error('A node cannot stand inside itself.');
      }
      if (node.nodeType === FRAGMENT) {
        this.place(node.childNodes, next);
        continue;
      }
      node.remove();
      const prev = next ? next.previousSibling : this.lastChild;
      node.nextSibling = next;
      node.parentNode = this;
      node.previousSibling = prev;
      if (prev) prev.nextSibling = node;
      else this.firstChild = node;
      if (next) next.previousSibling = node;
      else this.lastChild = node;
    }
  }
  nextIn(root: LightNode): LightNode | null {
    if (this.firstChild) return this.firstChild;
    if (this === root) return null;
    let [next, parent] = [this.nextSibling, this.parentNode];
    while (!next && parent && parent !== root) {
      next = parent.nextSibling;
      parent = parent.parentNode;
    }
    return next;
  }
  private find(selectors: string, limit: number): LightNode[] {
    const list = readList(selectors);
    const found: LightNode[] = [];
    if (!list.length) return found;
    for (let n = this.firstChild; n; n = n.nextIn(this)) {
      if (isElement(n) && list.some((m) => m(n as unknown as Element))) {
        found.push(n);
        if (found.length === limit) break;
      }
    }
    return found;
  }
  private nextBut(nodes: readonly Child[]) {
    let next = this.nextSibling;
    while (next && nodes.includes(next)) next = next.nextSibling;
    return next;
  }
}

/** Lightweight document container for server-side `parse5` trees. */
export class LightDocument extends LightNode {
  constructor() {
    super({ type: DOCUMENT });
  }
  get body() {
    return this.section(/^(?:body|frameset)$/);
  }
  get documentElement() {
    return this.firstElementChild;
  }
  get head() {
    return this.section(/^head$/);
  }
  createDocumentFragment() {
    return new LightNode({ document: this, type: FRAGMENT });
  }
  createElement(name: string, namespace?: string) {
    return new LightNode({
      document: this,
      name: namespace ? name : name.toLowerCase(),
      namespace,
      type: ELEMENT,
    });
  }
  createTextNode(value: string) {
    return new LightNode({ document: this, type: TEXT, value });
  }
  getElementById(id: string) {
    for (let n = this.firstChild; n; n = n.nextIn(this)) {
      if (id && isElement(n) && n.getAttribute('id') === id) return n;
    }
    return null;
  }
  private section(name: RegExp) {
    let kid = this.documentElement?.firstElementChild ?? null;
    while (kid && !name.test(kid.localName ?? '')) kid = kid.nextElementSibling;
    return kid;
  }
}

const ENDS: ReadonlyMap<string, readonly [RegExp, RegExp]> = new Map([
  ['li', [/^li$/, /^(?:ol|ul)$/]],
  ['p', [/^p$/, /^(?!p$)/]],
  ['td', [/^t[dh]$/, /^t(?:able|r)$/]],
  ['th', [/^t[dh]$/, /^t(?:able|r)$/]],
  ['tr', [/^tr$/, /^table$/]],
]);
/*#__PURE__*/
const BLOCK_PLAIN = words(
  'address article aside blockquote body caption center col colgroup dd details dialog dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr html legend li listing main menu nav ol optgroup option p plaintext pre search section summary table tbody td tfoot th thead tr ul xmp'
);
const decodeText = (raw: string) =>
  decodeHtmlEntities(raw.replace(/&nbsp;?/g, '\u00A0'));

/** Builds a lightweight DOM body without `DOMParser` or `parse5`. */
export const readHtmlTree = (
  html: string,
  { decode = decodeText, maxDepth = 256, readsMathml = false } = {}
): Element => {
  const page = new LightDocument();
  const open: LightNode[] = [page.createElement('body')];
  page.append(page.createElement('html'));
  page.documentElement?.append(open[0]);
  const end = (
    isEnded: (t: string) => boolean,
    isWall?: (t: string) => boolean
  ) => {
    for (let n = open.length - 1; n > 0; n -= 1) {
      const tag = open[n].localName ?? '';
      if (isEnded(tag)) {
        open.length = n;
        return;
      }
      if (isWall?.(tag)) return;
    }
  };
  const add = (tag: string, rawAttrs: string, isEmpty: boolean) => {
    const el = page.createElement(tag);
    for (const [k, v] of Object.entries(parseHtmlAttrs(rawAttrs))) {
      el.setAttribute(k, v);
    }
    open.at(-1)?.append(el);
    if (!isEmpty && open.length < maxDepth) open.push(el);
  };
  scanHtmlTokens(html, {
    onSkipRawTag: (tag, rawAttrs, isClose) => {
      if (tag === 'iframe' && !isClose) add(tag, rawAttrs, true);
    },
    onTag: (tag, rawAttrs, isClose, isVoid, isClosed) => {
      if (isClose) {
        end((own) => own === tag);
        return;
      }
      const ends = ENDS.get(tag);
      if (ends) {
        end(
          (o) => ends[0].test(o),
          (o) => BLOCK_PLAIN.has(o) && ends[1].test(o)
        );
      }
      add(
        tag,
        rawAttrs,
        isVoid ||
          (isClosed === true &&
            open.some(({ localName }) => localName === 'math'))
      );
    },
    onText: (text) => {
      open.at(-1)?.append(page.createTextNode(decode(text)));
    },
    ...(readsMathml && {
      skipRawTags: new Set(
        Array.from(RAW_SKIP_HTML_TAGS).filter((t) => t !== 'math')
      ),
    }),
  });
  return open[0] as unknown as Element;
};
