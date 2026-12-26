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
export const findWidgetChild = (
  el: HTMLElement,
  attr: string
): HTMLElement | null => {
  for (const c of el.children) {
    if (getAttr(c, attr) === 'true') return c as HTMLElement;
  }
  return null;
};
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
  return WIDGET_DOM_HOOKS.isReparentedCell?.(el) ?? false;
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
  if (allowInlineVoidEscape && finalContainer) {
    const escaped = WIDGET_DOM_HOOKS.resolveInlineVoidEscape?.(finalContainer);
    if (escaped) return escaped;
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

export const RUNTIME_STYLE_HOOK: {
  preserve?: (el: HTMLElement, next: HTMLElement, virtual: boolean) => void;
  sync?: (el: HTMLElement, virtual: boolean, spec?: string) => boolean;
} = {};

export const WIDGET_DOM_HOOKS: {
  buildRichContainer?: (
    doc: Document,
    el: HTMLElement,
    hostTag: string,
    spec: any,
    figure: boolean,
    plugins: any
  ) => HTMLElement;
  createWidgetSlots?: (
    el: HTMLElement,
    doc: Document,
    hostTag: string,
    specTag: string,
    node: any,
    kids: readonly any[],
    phrasing: boolean,
    isVoid: boolean,
    bv: boolean,
    ios: boolean,
    tablePart: boolean,
    readOnly: boolean
  ) => readonly [HTMLElement, HTMLElement];
  findWidgetParts?: (
    el: any
  ) => readonly [HTMLElement | null, HTMLElement | null];
  holeChildren?: (el: HTMLElement) => Iterable<Element>;
  isReparentedCell?: (el: HTMLElement) => boolean;
  isSelfHostKey?: (el: HTMLElement, hostEl?: HTMLElement) => boolean;
  isTableSection?: (tag: string) => boolean;
  nonWidgetContentContainer?: (el: HTMLElement) => HTMLElement;
  openWidgetPatch?: (
    el: HTMLElement,
    shell: HTMLElement,
    content: HTMLElement,
    target: HTMLElement,
    widget: boolean,
    wrapped: boolean,
    syncAttrFn: (e: Element, k: string, v: string | null) => void,
    patchAttrsFn: (e: HTMLElement, n: HTMLElement) => void,
    openTarget: () => any
  ) => any;
  openWrappedPatch?: (
    el: HTMLElement,
    shell: HTMLElement,
    content: HTMLElement,
    target: HTMLElement
  ) => boolean;
  resolveCoveragePoint?: (
    editable: HTMLElement,
    node: Node,
    chain: (startEl: HTMLElement | null) => any
  ) => any;
  resolveDomChain?: (
    blockEl: HTMLElement,
    blockNode: any,
    blockIdx: number,
    startEl: HTMLElement,
    isElOrWidgetDom: (el: Element) => boolean,
    elemIdx: (children: readonly any[], ord: number) => number,
    getContentContainer: (el: HTMLElement) => HTMLElement,
    collectDirectChildElements: (
      container: HTMLElement,
      hostEl?: HTMLElement
    ) => HTMLElement[]
  ) => { domEl: HTMLElement; model: any; path: number[] } | null;
  resolveInlineVoidEscape?: (
    finalContainer: HTMLElement
  ) => readonly [Node, number] | null;
} = {};
