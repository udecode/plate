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
export const hasAttr = (el: Element, k: string): boolean => el.hasAttribute(k);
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
        if (segments) {
          out = [];
          segments.push(out);
        }
      } else if (!isVoidHost(el)) collectTextNodesInSubtree(el, out);
    }
  }
  return out;
}

const stringHost = (el: Element) =>
  el.querySelector<HTMLElement>(
    '[data-editor-string="true"], [data-editor-zero-width]'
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
  const span =
    isZeroWidth(el) || getAttr(el, 'data-editor-string') === 'true'
      ? el
      : isTextHost(el)
        ? stringHost(el)
        : null;
  if (!span) {
    return isTextHost(el)
      ? [(allowInlineVoidEscape ? el.querySelector('br') : null) ?? el, 0]
      : null;
  }
  const first = span.firstChild;
  if (isTextDOM(first)) {
    if (first.length && isZeroWidth(span)) {
      if (
        allowInlineVoidEscape &&
        finalContainer &&
        hasAttr(finalContainer, ATTR_WIDGET_CONTENT)
      ) {
        const vh = finalContainer.closest<HTMLElement>(
          '[data-editor-void="true"]'
        );
        if (
          vh &&
          (hasAttr(vh, 'data-editor-inline') ||
            finalContainer.tagName === 'SPAN') &&
          vh.parentNode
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
          const idx = childIndex(vh.parentNode, vh);
          if (idx >= 0) return [vh.parentNode, idx + 1];
        }
      }
      return [first, 1];
    }
    return [first, clampOffset(offset, first.length)];
  }
  return [(allowInlineVoidEscape ? span.querySelector('br') : null) ?? span, 0];
}

export function resolveContainerPoint(
  finalContainer: HTMLElement,
  offset: number
): readonly [Node, number] {
  const hit = resolveTextHostPoint(
    finalContainer.querySelector<HTMLElement>(
      ':scope > [data-editor-node="text"]'
    ),
    offset,
    true,
    finalContainer
  );
  if (hit) return hit;
  const texts: Text[] = [];
  collectTextNodesInSubtree(finalContainer, texts);
  const text = texts.at(offset === 0 ? 0 : -1);
  if (text) {
    return [
      text,
      text.length && text.parentElement && isZeroWidth(text.parentElement)
        ? 1
        : clampOffset(offset, text.length),
    ];
  }
  const br = finalContainer.querySelector('br');
  if (
    br &&
    !br.closest(
      '[data-editor-root], [data-foreign-surface], [data-editor-void="true"]'
    )
  ) {
    return [br, 0];
  }
  return [finalContainer, offset === 0 ? 0 : finalContainer.childNodes.length];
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

/** Ownership layer for runtime-applied inline styles preserved across DOM reconciliation. */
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

/** Registers and applies runtime-owned inline CSS properties so DOM reconciliation preserves them. */
export function setRuntimeStyle(
  el: HTMLElement,
  layer: RuntimeStyleLayer,
  props: Readonly<Record<string, string | null | undefined>>
): void {
  const li = layer === 'virtual' ? 2 : layer === 'pagination' ? 1 : 0;
  const { style } = el;
  let m = RUNTIME_STYLES.get(el);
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
    if (eff) style.setProperty(p, eff);
    else {
      style.removeProperty(p);
      if (m) delete m[p];
    }
  }
}

/** Copies active runtime-owned styles from `el` onto `next` before attribute diffing. */
export function preserveRuntimeStyles(
  el: HTMLElement,
  next: HTMLElement,
  virtual: boolean
): void {
  const m = RUNTIME_STYLES.get(el);
  const ns = next.style;
  const copy = (p: string, v: string | undefined, force: boolean) => {
    if (v && (force || !ns.getPropertyValue(p))) ns.setProperty(p, v);
  };
  for (let i = 0; i < (virtual ? 9 : 2); i += 1) {
    const p = VIRT_PROPS[i];
    const s = m?.[p];
    copy(
      p,
      s ? topStyle(s) : el.style.getPropertyValue(p),
      virtual || Boolean(s?.[2])
    );
  }
  if (m) {
    for (const [p, s] of Object.entries(m)) copy(p, topStyle(s), Boolean(s[2]));
  }
}
