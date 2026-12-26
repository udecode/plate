import type { NodeKey } from '../core';
import {
  ATTR_CE,
  ATTR_FOREIGN,
  ATTR_WIDGET_CONTENT,
  ATTR_WIDGET_KEY,
  ATTR_WIDGET_PORTAL,
  elOf,
  getAttr,
  hasAttr,
  syncAttr,
} from './dom-tree';
import { getActiveElement } from './platform';
import type { ForeignSurfaceRegistry, WidgetHoleInfo } from './types';

export const FORM_CONTROL_TAGS =
  /*#__PURE__*/
  new Set(['INPUT', 'SELECT', 'TEXTAREA']);

export type EditableTargetKind =
  | 'editable'
  | 'foreign'
  | 'nested-control'
  | 'nested-editor'
  | 'non-editable-child'
  | 'outside';

const ATTR_EDITOR = 'data-editor';

export const isOwnEditableActive = (
  editable: HTMLElement,
  active: Element | null | undefined
): boolean =>
  Boolean(
    active &&
    (active === editable ||
      (editable.contains(active) &&
        active.closest(`[${ATTR_EDITOR}="true"]`) === editable))
  );

export const isInsideNonEditableDescendant = (
  editable: HTMLElement,
  active: Element
): boolean => {
  const ce = active.closest(`[${ATTR_CE}]`);
  return Boolean(
    ce && ce !== editable && getAttr(ce, ATTR_CE)?.toLowerCase() === 'false'
  );
};

export function isOwnedBlockVoidContentNode(
  editable: HTMLElement,
  node: Node,
  foreignSurfaces?: ForeignSurfaceRegistry
): boolean {
  const el = editable.contains(node) ? elOf(node) : null;
  const content = el?.closest<HTMLElement>(`[${ATTR_WIDGET_CONTENT}="true"]`);
  const voidHost = content?.closest<HTMLElement>('[data-editor-void="true"]');
  if (!content || !voidHost || !editable.contains(voidHost)) return false;
  for (
    let cur = el, reached = false;
    cur && cur !== editable;
    cur = cur.parentElement
  ) {
    if (
      hasAttr(cur, 'data-editor-root') ||
      getAttr(cur, ATTR_EDITOR) === 'true' ||
      FORM_CONTROL_TAGS.has(cur.tagName) ||
      (!reached && hasAttr(cur, ATTR_FOREIGN))
    ) {
      return false;
    }
    if (cur === content) reached = true;
  }
  const entry = foreignSurfaces?.contains(node);
  return (
    !entry ||
    (entry.kind === 'foreign-widget' &&
      entry.element !== content &&
      entry.element.contains(content))
  );
}

export function classifyEditableTarget(
  editable: HTMLElement,
  target: EventTarget | null | undefined,
  foreignSurfaces?: ForeignSurfaceRegistry
): EditableTargetKind {
  if (target === editable) return 'editable';
  const el = elOf(target);
  if (!el || !editable.contains(el)) return 'outside';
  let ctrl = false;
  let ceState: -1 | 0 | 1 = 0;
  let sawForeign = false;
  for (
    let cur: HTMLElement | null = el;
    cur && cur !== editable;
    cur = cur.parentElement
  ) {
    if (getAttr(cur, ATTR_EDITOR) === 'true') return 'nested-editor';
    if (hasAttr(cur, ATTR_FOREIGN)) sawForeign = true;
    if (
      FORM_CONTROL_TAGS.has(cur.tagName) ||
      cur.tagName === 'BUTTON' ||
      getAttr(cur, 'role') === 'button'
    ) {
      ctrl = true;
    }
    if (!ceState) {
      const ce = getAttr(cur, ATTR_CE)?.toLowerCase();
      if (ce === 'false') ceState = -1;
      else if (ce === 'true' || ce === '') ceState = 1;
    }
  }
  if (
    (sawForeign || foreignSurfaces?.contains(el)) &&
    !isOwnedBlockVoidContentNode(editable, el, foreignSurfaces)
  ) {
    return 'foreign';
  }
  return ctrl
    ? 'nested-control'
    : ceState < 0
      ? 'non-editable-child'
      : 'editable';
}

export const isEditableActiveTarget = (
  editable: HTMLElement,
  active: Element | null | undefined,
  foreignSurfaces?: ForeignSurfaceRegistry
): boolean =>
  classifyEditableTarget(editable, active, foreignSurfaces) === 'editable';

/** Returns true when `editable` or an editable descendant inside it currently owns document focus. */
export const isEditableFocusedElement = (
  editable: HTMLElement | null,
  foreignSurfaces?: ForeignSurfaceRegistry
): boolean =>
  Boolean(
    editable &&
    isEditableActiveTarget(
      editable,
      getActiveElement(editable.ownerDocument),
      foreignSurfaces
    )
  );

/**
 * Removes `contenteditable="false"` from an ancestor of an editable content hole
 * and marks sibling chrome nodes non-editable individually so the single editing host stays intact.
 */
export function invertNonEditableAncestor(
  ancestor: HTMLElement,
  contentEl: HTMLElement
): void {
  if (getAttr(ancestor, 'data-editor-void') === 'true') return;
  ancestor.removeAttribute(ATTR_CE);
  for (const sibling of [...ancestor.childNodes]) {
    if (sibling === contentEl || sibling.contains(contentEl)) continue;
    if (sibling instanceof HTMLElement) {
      if (!hasAttr(sibling, ATTR_CE)) sibling.setAttribute(ATTR_CE, 'false');
    } else if (sibling.nodeType === 3 && sibling.textContent?.trim()) {
      const wrap = ancestor.ownerDocument.createElement('span');
      wrap.setAttribute(ATTR_CE, 'false');
      wrap.setAttribute('data-editor-chrome-wrap', 'true');
      sibling.before(wrap);
      wrap.append(sibling);
    }
  }
}

const invertFalseAncestors = (
  start: HTMLElement | null,
  stop: HTMLElement | null,
  contentEl: HTMLElement,
  stopAtRoot: boolean
) => {
  for (let cur = start; cur && cur !== stop; cur = cur.parentElement) {
    if (
      stopAtRoot &&
      (hasAttr(cur, 'data-editor-root') ||
        hasAttr(cur, 'data-editor-content-root-key') ||
        getAttr(cur, 'data-editor-void') === 'true')
    ) {
      break;
    }
    if (getAttr(cur, ATTR_CE) === 'false') {
      invertNonEditableAncestor(cur, contentEl);
    }
  }
};

/**
 * Strips any `contenteditable="false"` between `portalContainer` and `contentDOM`,
 * and marks sibling chrome elements non-editable individually.
 */
export function invertWidgetChromeEditable(
  portalContainer: HTMLElement | null,
  contentDOM: HTMLElement | null,
  readOnly: boolean
): void {
  if (
    !portalContainer ||
    !contentDOM ||
    readOnly ||
    !portalContainer.contains(contentDOM)
  ) {
    return;
  }
  invertFalseAncestors(
    contentDOM.parentElement,
    portalContainer.parentElement,
    contentDOM,
    true
  );
  if (getAttr(contentDOM, ATTR_CE) === 'true') {
    contentDOM.removeAttribute(ATTR_CE);
  }
}

/** Syncs `contenteditable` inheritance on a mounted widget content hole for `readOnly` or editable mode. */
export function syncContentDOMEditable(
  host: HTMLElement | null,
  contentDOM: HTMLElement,
  readOnly: boolean
): void {
  if (readOnly) {
    if (getAttr(contentDOM, ATTR_CE) === 'true') {
      contentDOM.removeAttribute(ATTR_CE);
    }
    return;
  }
  invertWidgetChromeEditable(host, contentDOM, false);
}

/** Synchronizes `contenteditable` and chrome inversion across all widget content holes inside `editable`. */
export function syncWidgetContentReadOnly(
  editable: HTMLElement,
  readOnly: boolean,
  activeHoles?: ReadonlyMap<NodeKey, WidgetHoleInfo>,
  initialMount = false,
  onStaticPortal?: (
    portal: HTMLElement,
    contentDOM: HTMLElement,
    readOnly: boolean
  ) => boolean
): void {
  if (
    activeHoles &&
    (!activeHoles.size ||
      (initialMount && ![...activeHoles.values()].some((h) => h.contentDOM)))
  ) {
    return;
  }
  for (const el of editable.querySelectorAll<HTMLElement>(
    `[${ATTR_WIDGET_CONTENT}="true"]`
  )) {
    const parent = el.parentElement;
    const blocker = parent?.closest(`[${ATTR_FOREIGN}],[data-editor-root]`);
    if (
      !parent ||
      (blocker && blocker !== editable && editable.contains(blocker))
    ) {
      continue;
    }
    if (onStaticPortal) {
      const staticPortal = el
        .closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`)
        ?.querySelector<HTMLElement>(
          `:scope > [${ATTR_WIDGET_PORTAL}="true"][data-widget-static="true"]`
        );
      if (staticPortal && onStaticPortal(staticPortal, el, readOnly)) continue;
    }
    const inlineVoid =
      getAttr(parent, 'data-editor-void') === 'true' &&
      (hasAttr(parent, 'data-editor-inline') || el.tagName === 'SPAN');
    if (!inlineVoid && !readOnly) {
      invertFalseAncestors(parent, editable, el, false);
    }
    syncAttr(el, ATTR_CE, inlineVoid || readOnly ? 'false' : null);
  }
}
