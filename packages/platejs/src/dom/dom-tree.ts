export const ATTR_NODE = 'data-editor-node';
export const ATTR_NODE_KEY = 'data-editor-node-key';
export const ATTR_WIDGET = 'data-editor-widget';
export const ATTR_TYPE = 'data-node-type';
export const ATTR_WIDGET_KEY = 'data-widget-key';
export const ATTR_WIDGET_PORTAL = 'data-widget-portal';
export const ATTR_WIDGET_CONTENT = 'data-widget-content';
export const ATTR_LEAF_SLICE = 'data-editor-leaf-slice';
export const ATTR_DECORATION_WIDGET = 'data-editor-decoration-widget';
export const ATTR_DECORATION_REPLACE = 'data-editor-decoration-replace';
export const ATTR_FOREIGN = 'data-foreign-surface';
export const ATTR_WRAPPERS = 'data-dom-wrappers';
export const ATTR_CE = 'contenteditable';

export const getAttr = (el: Element, k: string): string | null =>
  el.getAttribute(k);
export const hasAttr = (el: Element, k: string): boolean =>
  getAttr(el, k) !== null;
export function syncAttr(el: Element, name: string, value: string | null) {
  if (getAttr(el, name) === value) return;
  if (value !== null) el.setAttribute(name, value);
  else el.removeAttribute(name);
}

export const isElDom = (el: Element): boolean =>
  getAttr(el, ATTR_NODE) === 'element';
export const isWidgetHost = (el: Element) =>
  hasAttr(el, ATTR_WIDGET_KEY) || getAttr(el, ATTR_WIDGET) === 'element';
export const isTextHost = (el: Element) => getAttr(el, ATTR_NODE) === 'text';
export const isZeroWidth = (el: Element) =>
  hasAttr(el, 'data-editor-zero-width');
const isVoidHost = (el: Element) => getAttr(el, 'data-editor-void') === 'true';
export const isTextDOM = (node: Node | null | undefined): node is Text =>
  node?.nodeType === 3;
export const getSingleTextChild = (el: Element) =>
  el.childNodes.length === 1 && isTextDOM(el.firstChild)
    ? el.firstChild
    : undefined;
export const childIndex = (parent: Node, child: Node) =>
  Array.prototype.indexOf.call(parent.childNodes, child);
export const clampOffset = (offset: number, length: number) =>
  Math.max(0, Math.min(offset, length));

export function isReparentedCellContent(el: HTMLElement): boolean {
  const lp = (el as { readonly __edLogicalParent?: HTMLElement | null })
    .__edLogicalParent;
  return Boolean(lp && !lp.contains(el));
}

export const isEditorElementHost = (el: Element): boolean =>
  getAttr(el, ATTR_FOREIGN) !== 'sliced-slot' &&
  (isElDom(el) || isWidgetHost(el));

export const isDecorationChrome = (el: Element): boolean =>
  hasAttr(el, ATTR_DECORATION_WIDGET) ||
  hasAttr(el, ATTR_DECORATION_REPLACE) ||
  hasAttr(el, ATTR_FOREIGN) ||
  hasAttr(el, 'data-editor-spacer');

export const isOutsideContent = (el: Element) =>
  hasAttr(el, ATTR_WIDGET_PORTAL) ||
  hasAttr(el, 'data-editor-root') ||
  isDecorationChrome(el);

export function collectTextNodesInSubtree(
  root: Node,
  initial: Text[],
  segments?: Text[][]
): Text[] {
  let out = initial;
  for (const child of root.childNodes) {
    if (isTextDOM(child)) out.push(child);
    else if (child.nodeType === 1) {
      const el = child as HTMLElement;
      if (isOutsideContent(el)) continue;
      if (segments && isReparentedCellContent(el)) {
        out = collectTextNodesInSubtree(el, out, segments);
      } else if (
        isEditorElementHost(el) &&
        (segments || !isReparentedCellContent(el))
      ) {
        if (segments) segments.push((out = []));
      } else if (!isVoidHost(el)) collectTextNodesInSubtree(el, out);
    }
  }
  return out;
}

const stringHost = (el: Element) =>
  el.querySelector<HTMLElement>(
    '[data-editor-string="true"],[data-editor-zero-width]'
  );

export function resolveTextHostPoint(
  node: Node | null,
  offset: number,
  allowInlineVoidEscape = false,
  finalContainer?: HTMLElement
): readonly [Node, number] | null {
  if (!node) return null;
  if (isTextDOM(node)) return [node, clampOffset(offset, node.length)];
  if (node.nodeType !== 1) return null;
  const el = node as HTMLElement;
  if (isEditorElementHost(el) || isVoidHost(el)) return null;
  const brOr = (x: HTMLElement): readonly [Node, number] => [
    (allowInlineVoidEscape && x.querySelector('br')) || x,
    0,
  ];
  const span =
    isZeroWidth(el) || getAttr(el, 'data-editor-string') === 'true'
      ? el
      : isTextHost(el)
        ? stringHost(el)
        : null;
  if (!span) return isTextHost(el) ? brOr(el) : null;
  const first = span.firstChild;
  if (!isTextDOM(first)) return brOr(span);
  if (!first.length || !isZeroWidth(span)) {
    return [first, clampOffset(offset, first.length)];
  }
  const vh =
    allowInlineVoidEscape &&
    finalContainer &&
    hasAttr(finalContainer, ATTR_WIDGET_CONTENT)
      ? finalContainer.closest<HTMLElement>('[data-editor-void="true"]')
      : null;
  if (
    vh?.parentNode &&
    (hasAttr(vh, 'data-editor-inline') || finalContainer?.tagName === 'SPAN')
  ) {
    const next = vh.nextSibling;
    if (isTextDOM(next)) return [next, 0];
    const s =
      next?.nodeType === 1 && isTextHost(next as Element)
        ? stringHost(next as Element)
        : null;
    if (s && isTextDOM(s.firstChild)) {
      return [s.firstChild, isZeroWidth(s) ? 1 : 0];
    }
    return [vh.parentNode, childIndex(vh.parentNode, vh) + 1];
  }
  return [first, 1];
}

export function resolveContainerPoint(
  finalContainer: HTMLElement,
  offset: number
): readonly [Node, number] {
  const hit = resolveTextHostPoint(
    finalContainer.querySelector<HTMLElement>(`:scope > [${ATTR_NODE}="text"]`),
    offset,
    true,
    finalContainer
  );
  if (hit) return hit;
  const text = collectTextNodesInSubtree(finalContainer, []).at(
    offset ? -1 : 0
  );
  if (text) {
    return [
      text,
      text.length && text.parentElement && isZeroWidth(text.parentElement)
        ? 1
        : clampOffset(offset, text.length),
    ];
  }
  const br = finalContainer.querySelector('br');
  return br &&
    !br.closest(
      `[data-editor-root],[${ATTR_FOREIGN}],[data-editor-void="true"]`
    )
    ? [br, 0]
    : [finalContainer, offset ? finalContainer.childNodes.length : 0];
}

export const isNode = (t: EventTarget | null | undefined): t is Node =>
  typeof (t as Node | null | undefined)?.nodeType === 'number';
export const elOf = (t: EventTarget | null | undefined): HTMLElement | null =>
  isNode(t) ? (t.nodeType === 1 ? (t as HTMLElement) : t.parentElement) : null;
export const isIdleEl = (
  el: EventTarget | null | undefined,
  doc?: Document | null
) => !el || el === doc?.body || el === doc?.documentElement;

export const withClass = (cls: string, className?: string) =>
  !className
    ? cls
    : className.split(/\s+/).includes(cls)
      ? className
      : `${cls} ${className}`;
export const withEditorClass = (className?: string) =>
  withClass('editor-editor', className);

export type RuntimeStyleLayer = 'chrome' | 'pagination' | 'virtual';

const VIRT_PROPS =
  /*#__PURE__*/
  'position --editor-page-gap left right top margin-top margin-bottom transform inset-inline'.split(
    ' '
  );
const RUNTIME_STYLES =
  /*#__PURE__*/
  new WeakMap<HTMLElement, Record<string, Array<string | undefined>>>();
const topStyle = (s: Array<string | undefined> | undefined) =>
  s?.[2] ?? s?.[1] ?? s?.[0];

export function setRuntimeStyle(
  el: HTMLElement,
  layer: RuntimeStyleLayer,
  props: Readonly<Record<string, string | null | undefined>>
): void {
  const li = layer === 'virtual' ? 2 : layer === 'pagination' ? 1 : 0;
  let m = RUNTIME_STYLES.get(el);
  const st = el.style;
  for (const [p, raw] of Object.entries(props)) {
    let s = m?.[p];
    if (raw) {
      if (!m) {
        m = {};
        RUNTIME_STYLES.set(el, m);
      }
      if (!s) {
        s = [];
        m[p] = s;
      }
      s[li] = raw;
    } else if (s) s[li] = undefined;
    const eff = topStyle(s);
    if (eff) st.setProperty(p, eff);
    else {
      st.removeProperty(p);
      if (m) delete m[p];
    }
  }
}

const collectRuntimeStyles = (
  el: HTMLElement,
  virtual: boolean,
  onEntry: (p: string, v: string, force: boolean) => void
) => {
  const m = RUNTIME_STYLES.get(el);
  const st = el.style;
  for (let i = 0; i < (virtual ? 9 : 2); i += 1) {
    const p = VIRT_PROPS[i];
    const v = !m?.[p] && st.getPropertyValue(p);
    if (v) onEntry(p, v, virtual);
  }
  if (m) {
    for (const [p, s] of Object.entries(m)) {
      const v = topStyle(s);
      if (v) onEntry(p, v, virtual || Boolean(s[2]));
    }
  }
};

export function syncRuntimeStyle(
  el: HTMLElement,
  virtual: boolean,
  spec?: string
): boolean {
  const st = el.style;
  let n = 0;
  let same = !spec;
  collectRuntimeStyles(el, virtual, (p, v) => {
    n += 1;
    if (same && st.getPropertyValue(p) !== v) same = false;
  });
  if (!n) {
    if (spec !== undefined) syncAttr(el, 'style', spec);
    return false;
  }
  if (same && st.length === n) return true;
  const s = el.ownerDocument.createElement('div');
  if (spec) s.setAttribute('style', spec);
  preserveRuntimeStyles(el, s, virtual);
  syncAttr(el, 'style', getAttr(s, 'style'));
  return true;
}

export function preserveRuntimeStyles(
  el: HTMLElement,
  next: HTMLElement,
  virtual: boolean
): void {
  const ns = next.style;
  collectRuntimeStyles(el, virtual, (p, v, force) => {
    if (force || !ns.getPropertyValue(p)) ns.setProperty(p, v);
  });
}
