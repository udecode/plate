import type { EditorDomElement } from './types';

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
export const isElDom = (el: Element): boolean =>
  getAttr(el, ATTR_NODE) === 'element';

export const getDirectEditorElements = (
  container: HTMLElement
): EditorDomElement[] => {
  const out: EditorDomElement[] = [];
  for (const ch of container.children as unknown as Iterable<HTMLElement>) {
    if (isEditorElementHost(ch)) out.push(ch);
  }
  return out;
};

export function isReparentedCellContent(el: HTMLElement): boolean {
  const lp = (el as { readonly __edLogicalParent?: HTMLElement | null })
    .__edLogicalParent;
  return Boolean(lp && !lp.contains(el));
}

export function isEditorElementHost(el: Element): boolean {
  if (el.getAttribute(ATTR_FOREIGN) === 'sliced-slot') return false;
  return (
    el.getAttribute('data-editor-node') === 'element' ||
    el.getAttribute(ATTR_WIDGET) === 'element' ||
    el.hasAttribute('data-widget-key')
  );
}

export function isDecorationChrome(el: Element): boolean {
  return (
    hasAttr(el, ATTR_DECORATION_WIDGET) ||
    hasAttr(el, ATTR_DECORATION_REPLACE) ||
    hasAttr(el, ATTR_FOREIGN)
  );
}

export function collectTextNodesInSubtree(
  root: Node,
  out: globalThis.Text[]
): void {
  for (const child of root.childNodes as unknown as Iterable<Node>) {
    if (child.nodeType === 3) {
      out.push(child as globalThis.Text);
    } else if (child.nodeType === 1) {
      const el = child as HTMLElement;
      if (
        (isEditorElementHost(el) && !isReparentedCellContent(el)) ||
        getAttr(el, 'data-editor-void') === 'true' ||
        hasAttr(el, ATTR_WIDGET_PORTAL) ||
        hasAttr(el, 'data-editor-root') ||
        isDecorationChrome(el)
      ) {
        continue;
      }
      collectTextNodesInSubtree(el, out);
    }
  }
}

export function resolveTextHostPoint(
  node: Node | null,
  offset: number,
  allowInlineVoidEscape = false,
  finalContainer?: HTMLElement
): readonly [Node, number] | null {
  if (!node) return null;
  if (node.nodeType === 3) {
    const tn = node as globalThis.Text;
    return [tn, Math.max(0, Math.min(offset, tn.data.length))];
  }
  if (node.nodeType !== 1) return null;
  const el = node as HTMLElement;
  if (isEditorElementHost(el) || getAttr(el, 'data-editor-void') === 'true') {
    return null;
  }
  const stringSpan =
    hasAttr(el, 'data-editor-zero-width') ||
    getAttr(el, 'data-editor-string') === 'true'
      ? el
      : getAttr(el, ATTR_NODE) === 'text'
        ? el.querySelector<HTMLElement>(
            '[data-editor-string="true"], [data-editor-zero-width]'
          )
        : null;
  if (!stringSpan) {
    if (getAttr(el, ATTR_NODE) !== 'text') return null;
    const hostBr = allowInlineVoidEscape ? el.querySelector('br') : null;
    return [hostBr ?? el, 0];
  }
  if (
    hasAttr(stringSpan, 'data-editor-zero-width') &&
    stringSpan.firstChild?.nodeType === 3 &&
    (stringSpan.firstChild as globalThis.Text).data.length > 0
  ) {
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
        if (
          nextSib?.nodeType === 1 &&
          getAttr(nextSib as HTMLElement, ATTR_NODE) === 'text'
        ) {
          const s = (nextSib as HTMLElement).querySelector<HTMLElement>(
            '[data-editor-string="true"], [data-editor-zero-width]'
          );
          if (s?.firstChild?.nodeType === 3) {
            return [s.firstChild, hasAttr(s, 'data-editor-zero-width') ? 1 : 0];
          }
        }
        const idxInParent = Array.prototype.indexOf.call(
          voidHost.parentNode.childNodes,
          voidHost
        );
        if (idxInParent >= 0) return [voidHost.parentNode, idxInParent + 1];
      }
    }
    return [stringSpan.firstChild, 1];
  }
  if (stringSpan.firstChild?.nodeType === 3) {
    const tn = stringSpan.firstChild as globalThis.Text;
    return [tn, Math.max(0, Math.min(offset, tn.data.length))];
  }
  if (allowInlineVoidEscape) {
    const br =
      stringSpan.firstChild?.nodeType === 1 &&
      (stringSpan.firstChild as HTMLElement).tagName === 'BR'
        ? stringSpan.firstChild
        : stringSpan.querySelector('br');
    if (br) return [br, 0];
  }
  return [stringSpan, 0];
}

export function resolveContainerPoint(
  finalContainer: HTMLElement,
  offset: number
): readonly [Node, number] {
  const directTextHost = finalContainer.querySelector<HTMLElement>(
    ':scope > [data-editor-node="text"]'
  );
  if (directTextHost) {
    const hit = resolveTextHostPoint(
      directTextHost,
      offset,
      true,
      finalContainer
    );
    if (hit) return hit;
  }
  const fallbackTexts: globalThis.Text[] = [];
  collectTextNodesInSubtree(finalContainer, fallbackTexts);
  if (fallbackTexts.length > 0) {
    const ftn = offset === 0 ? fallbackTexts[0] : fallbackTexts.at(-1);
    if (ftn) {
      if (
        ftn.parentElement &&
        hasAttr(ftn.parentElement, 'data-editor-zero-width') &&
        ftn.data.length > 0
      ) {
        return [ftn, 1];
      }
      return [ftn, Math.max(0, Math.min(offset, ftn.data.length))];
    }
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
