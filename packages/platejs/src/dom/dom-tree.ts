export const ATTR_NODE = 'data-editor-node';
export const ATTR_NODE_KEY = 'data-editor-node-key';
export const ATTR_WIDGET = 'data-editor-widget';
export const ATTR_TYPE = 'data-node-type';
export const ATTR_WIDGET_KEY = 'data-widget-key';
export const ATTR_WIDGET_PORTAL = 'data-widget-portal';
export const ATTR_WIDGET_CONTENT = 'data-widget-content';
export const ATTR_DECORATED_BLOCK = 'data-editor-decorated-block';
export const ATTR_DECORATED_CONTENT = 'data-editor-decorated-content';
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
export const clampOffset = (offset: number, length: number) =>
  Math.max(0, Math.min(offset, length));

export function isReparentedCellContent(el: HTMLElement): boolean {
  const lp = (el as { readonly __edLogicalParent?: HTMLElement | null })
    .__edLogicalParent;
  return Boolean(lp && !lp.contains(el));
}

export function isEditorElementHost(el: Element): boolean {
  return (
    getAttr(el, ATTR_FOREIGN) !== 'sliced-slot' &&
    (isElDom(el) || isWidgetHost(el))
  );
}

export function isDecorationChrome(el: Element): boolean {
  return (
    hasAttr(el, ATTR_DECORATION_WIDGET) ||
    hasAttr(el, ATTR_DECORATION_REPLACE) ||
    hasAttr(el, ATTR_FOREIGN) ||
    hasAttr(el, 'data-editor-spacer')
  );
}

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
  const stringSpan =
    isZeroWidth(el) || getAttr(el, 'data-editor-string') === 'true'
      ? el
      : isTextHost(el)
        ? stringHost(el)
        : null;
  if (!stringSpan) {
    if (!isTextHost(el)) return null;
    const hostBr = allowInlineVoidEscape ? el.querySelector('br') : null;
    return [hostBr ?? el, 0];
  }
  const first = stringSpan.firstChild;
  if (isTextDOM(first) && first.length && isZeroWidth(stringSpan)) {
    if (
      allowInlineVoidEscape &&
      finalContainer &&
      hasAttr(finalContainer, ATTR_WIDGET_CONTENT)
    ) {
      const voidHost = finalContainer.closest<HTMLElement>(
        '[data-editor-void="true"]'
      );
      if (
        voidHost &&
        (hasAttr(voidHost, 'data-editor-inline') ||
          finalContainer.tagName === 'SPAN') &&
        voidHost.parentNode
      ) {
        const nextSib = voidHost.nextSibling;
        if (nextSib?.nodeType === 3) return [nextSib, 0];
        if (nextSib?.nodeType === 1 && isTextHost(nextSib as Element)) {
          const s = stringHost(nextSib as Element);
          if (s && isTextDOM(s.firstChild)) {
            return [s.firstChild, isZeroWidth(s) ? 1 : 0];
          }
        }
        const idxInParent = Array.prototype.indexOf.call(
          voidHost.parentNode.childNodes,
          voidHost
        );
        if (idxInParent >= 0) return [voidHost.parentNode, idxInParent + 1];
      }
    }
    return [first, 1];
  }
  if (isTextDOM(first)) return [first, clampOffset(offset, first.length)];
  const br = allowInlineVoidEscape && stringSpan.querySelector('br');
  if (br) return [br, 0];
  return [stringSpan, 0];
}

export function resolveContainerPoint(
  finalContainer: HTMLElement,
  offset: number
): readonly [Node, number] {
  const directTextHost = finalContainer.querySelector<HTMLElement>(
    ':scope > [data-editor-node="text"]'
  );
  const hit = resolveTextHostPoint(
    directTextHost,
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
  const fallbackBr = finalContainer.querySelector('br');
  if (
    fallbackBr &&
    !fallbackBr.closest(
      '[data-editor-root], [data-foreign-surface], [data-editor-void="true"]'
    )
  ) {
    return [fallbackBr, 0];
  }
  return [finalContainer, offset === 0 ? 0 : finalContainer.childNodes.length];
}
