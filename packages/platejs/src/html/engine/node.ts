import { createMatcher, parseSelector } from './selector';

const HTML_NS = 'http://www.w3.org/1999/xhtml';
const [ELEMENT, TEXT, DOCUMENT, FRAGMENT] = [1, 3, 9, 11];
const NAMES = new Map([
  [TEXT, '#text'],
  [DOCUMENT, '#document'],
  [FRAGMENT, '#document-fragment'],
]);

type Child = LightNode | string;
type LightElement = LightNode & Readonly<{ localName: string }>;
type NodeInit = Readonly<{
  document?: LightDocument;
  name?: string;
  namespace?: string;
  type: number;
  value?: string;
}>;

/** The parts of a selector list, for `matches` and its relatives. */
const readList = (list: string) => {
  const parts = list.match(/(?:\[(?:"[^"]*"|'[^']*'|[^\]"'])*\]|[^,[])+/g);
  const all = (parts ?? []).map(parseSelector);
  return all.flatMap((selector) => (selector ? [createMatcher(selector)] : []));
};
const isElement = (node: LightNode | null): node is LightElement =>
  node?.nodeType === ELEMENT;
const VOID =
  /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;
const ESCAPES: Readonly<Record<string, string>> = {
  '"': '&quot;',
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '\u00A0': '&nbsp;',
};
const escape = (text: string, unsafe: RegExp) =>
  text.replace(unsafe, (char) => ESCAPES[char]);
const markup = (node: LightNode): string => {
  if (node.nodeType === TEXT) return escape(node.data, /[&<>\u00A0]/g);
  if (!isElement(node)) return node.nodeType === FRAGMENT ? node.innerHTML : '';
  const attributes = node.attributes.map(
    ({ name, value }) => ` ${name}="${escape(value, /["&<>\u00A0]/g)}"`
  );
  const open = `<${node.localName}${attributes.join('')}>`;
  return VOID.test(node.localName)
    ? open
    : `${open}${node.innerHTML}</${node.localName}>`;
};
const asElement = (node: LightNode) => node as unknown as Element;

/**
 * A small DOM, for places that have none. Siblings are linked, so each step of a walk
 * takes the same time however many there are.
 */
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
  /** What a template holds. Its own children are none. */
  content: LightNode | null = null;
  /** The place in the source, when a parser made the node. */
  location: { endOffset: number; startOffset: number } | null = null;
  private attrs: Map<string, string> | null = null;

  constructor({ document, name, namespace, type, value }: NodeInit) {
    this.localName = name;
    this.namespaceURI = type === ELEMENT ? (namespace ?? HTML_NS) : null;
    this.nodeType = type;
    this.nodeValue = value ?? null;
    this.ownerDocument = document ?? null;
  }

  get attributes(): Array<{ name: string; value: string }> {
    return Array.from(this.attrs ?? [], ([name, value]) => ({ name, value }));
  }

  get childNodes(): LightNode[] {
    const all: LightNode[] = [];
    for (let kid = this.firstChild; kid; kid = kid.nextSibling) all.push(kid);
    return all;
  }

  get children(): LightNode[] {
    return this.childNodes.filter(isElement);
  }

  get className(): string {
    return this.getAttribute('class') ?? '';
  }

  set className(value: string) {
    this.setAttribute('class', value);
  }

  get data(): string {
    return this.nodeValue ?? '';
  }

  set data(value: string) {
    this.nodeValue = value;
  }

  get firstElementChild(): LightNode | null {
    let kid = this.firstChild;
    while (kid && !isElement(kid)) kid = kid.nextSibling;
    return kid;
  }

  get id(): string {
    return this.getAttribute('id') ?? '';
  }

  set id(value: string) {
    this.setAttribute('id', value);
  }

  get innerHTML(): string {
    return (this.content ?? this).childNodes.map(markup).join('');
  }

  get lastElementChild(): LightNode | null {
    let kid = this.lastChild;
    while (kid && !isElement(kid)) kid = kid.previousSibling;
    return kid;
  }

  get nextElementSibling(): LightNode | null {
    let next = this.nextSibling;
    while (next && !isElement(next)) next = next.nextSibling;
    return next;
  }

  get nodeName(): string {
    return NAMES.get(this.nodeType) ?? this.tagName ?? '#comment';
  }

  get outerHTML(): string {
    return markup(this);
  }

  get parentElement(): LightNode | null {
    return isElement(this.parentNode) ? this.parentNode : null;
  }

  get previousElementSibling(): LightNode | null {
    let previous = this.previousSibling;
    while (previous && !isElement(previous)) {
      previous = previous.previousSibling;
    }
    return previous;
  }

  get tagName(): string | undefined {
    return this.namespaceURI === HTML_NS
      ? this.localName?.toUpperCase()
      : this.localName;
  }

  get textContent(): string {
    if (this.nodeType !== ELEMENT && this.nodeType !== FRAGMENT) {
      return this.nodeValue ?? '';
    }
    let all = '';
    for (let node = this.firstChild; node; node = node.nextIn(this)) {
      if (node.nodeType === TEXT) all += node.nodeValue ?? '';
    }
    return all;
  }

  set textContent(value: string) {
    if (this.nodeType === ELEMENT || this.nodeType === FRAGMENT) {
      this.replaceChildren(...(value ? [value] : []));
    } else {
      this.nodeValue = value;
    }
  }

  after(...nodes: Child[]): void {
    const next = this.nextBut(nodes);
    if (this.parentNode) this.parentNode.place(nodes, next);
  }

  append(...nodes: Child[]): void {
    this.place(nodes, null);
  }

  appendChild<T extends LightNode>(node: T): T {
    this.place([node], null);
    return node;
  }

  before(...nodes: Child[]): void {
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
    if (deep) copy.append(...this.childNodes.map((kid) => kid.cloneNode(true)));
    return copy;
  }

  closest(selectors: string): LightElement | null {
    if (isElement(this) && this.matches(selectors)) return this;
    for (let node = this.parentNode; node; node = node.parentNode) {
      if (isElement(node) && node.matches(selectors)) return node;
    }
    return null;
  }

  contains(other: LightNode | null): boolean {
    let node = other;
    while (node && node !== this) node = node.parentNode;
    return node !== null;
  }

  getAttribute(name: string): string | null {
    if (!this.attrs) return null;
    return this.attrs.get(name) ?? this.attrs.get(name.toLowerCase()) ?? null;
  }

  getAttributeNames(): string[] {
    return this.attrs ? [...this.attrs.keys()] : [];
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  hasAttributes(): boolean {
    return Boolean(this.attrs?.size);
  }

  insertBefore<T extends LightNode>(node: T, next: LightNode | null): T {
    this.place([node], next);
    return node;
  }

  isSameNode(other: unknown): boolean {
    return other === this;
  }

  matches(selectors: string): boolean {
    return readList(selectors).some((matches) => matches(asElement(this)));
  }

  prepend(...nodes: Child[]): void {
    this.place(nodes, this.firstChild);
  }

  querySelector(selectors: string): LightNode | null {
    return this.find(selectors, 1)[0] ?? null;
  }

  querySelectorAll(selectors: string): LightNode[] {
    return this.find(selectors, Number.POSITIVE_INFINITY);
  }

  remove(): void {
    const { nextSibling: next, parentNode, previousSibling: previous } = this;
    if (!parentNode) return;
    if (previous) previous.nextSibling = next;
    else parentNode.firstChild = next;
    if (next) next.previousSibling = previous;
    else parentNode.lastChild = previous;
    this.nextSibling = null;
    this.parentNode = null;
    this.previousSibling = null;
  }

  removeAttribute(name: string): void {
    if (!this.attrs?.delete(name)) this.attrs?.delete(name.toLowerCase());
  }

  replaceChildren(...nodes: Child[]): void {
    while (this.firstChild) this.firstChild.remove();
    this.place(nodes, null);
  }

  replaceWith(...nodes: Child[]): void {
    const { parentNode } = this;
    const next = this.nextBut(nodes);
    if (!parentNode) return;
    this.remove();
    parentNode.place(nodes, next);
  }

  setAttribute(name: string, value: string): void {
    this.attrs ??= new Map();
    const isHtml = this.namespaceURI === HTML_NS;
    this.attrs.set(isHtml ? name.toLowerCase() : name, String(value));
  }

  /** Puts nodes in front of a child, or at the end. */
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
      const previous = next ? next.previousSibling : this.lastChild;
      node.nextSibling = next;
      node.parentNode = this;
      node.previousSibling = previous;
      if (previous) previous.nextSibling = node;
      else this.firstChild = node;
      if (next) next.previousSibling = node;
      else this.lastChild = node;
    }
  }

  /** The node that comes after this one in the source, inside of a node around it. */
  nextIn(root: LightNode): LightNode | null {
    if (this.firstChild) return this.firstChild;
    if (this === root) return null;
    let next = this.nextSibling;
    let parent = this.parentNode;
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
    for (let node = this.firstChild; node; node = node.nextIn(this)) {
      if (!isElement(node)) continue;
      const element = asElement(node);
      if (list.some((matches) => matches(element))) found.push(node);
      if (found.length === limit) break;
    }
    return found;
  }

  private nextBut(nodes: readonly Child[]): LightNode | null {
    let next = this.nextSibling;
    while (next && nodes.includes(next)) next = next.nextSibling;
    return next;
  }
}

/** The document of light nodes. It makes them, and finds them by id. */
export class LightDocument extends LightNode {
  constructor() {
    super({ type: DOCUMENT });
  }

  get body(): LightNode | null {
    return this.section(/^(?:body|frameset)$/);
  }

  get documentElement(): LightNode | null {
    return this.firstElementChild;
  }

  get head(): LightNode | null {
    return this.section(/^head$/);
  }

  createDocumentFragment(): LightNode {
    return new LightNode({ document: this, type: FRAGMENT });
  }

  createElement(name: string, namespace?: string): LightNode {
    return new LightNode({
      document: this,
      name: namespace ? name : name.toLowerCase(),
      namespace,
      type: ELEMENT,
    });
  }

  createTextNode(value: string): LightNode {
    return new LightNode({ document: this, type: TEXT, value });
  }

  getElementById(id: string): LightNode | null {
    for (let node = this.firstChild; node; node = node.nextIn(this)) {
      if (id && isElement(node) && node.getAttribute('id') === id) return node;
    }
    return null;
  }

  private section(name: RegExp): LightNode | null {
    let kid = this.documentElement?.firstElementChild ?? null;
    while (kid && !name.test(kid.localName ?? '')) kid = kid.nextElementSibling;
    return kid;
  }
}
