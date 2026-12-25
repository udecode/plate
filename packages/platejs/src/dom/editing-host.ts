import type { NodeKey } from '../core';
import { ATTR_CE, getAttr, hasAttr, syncAttr } from './dom-tree';
import { getActiveElement } from './platform';
import {
  isInsideNonEditableDescendant,
  isOwnEditableActive,
} from './roots/state';
import type { WidgetHoleInfo } from './types';

/** Tag names of native form controls whose focus must not be stolen by editor selection sync. */
export const FORM_CONTROL_TAGS =
  /*#__PURE__*/
  new Set(['INPUT', 'SELECT', 'TEXTAREA']);

/** Returns true when `node` is a native HTML form control that owns its own text selection. */
export function isNativeTextControlElement(
  node: Node | null | undefined
): node is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
  return Boolean(
    node &&
    node.nodeType === 1 &&
    FORM_CONTROL_TAGS.has((node as Element).tagName)
  );
}

/** Returns true when `active` is `editable` or an editable descendant owned by it rather than a form control, foreign surface, nested editor, or non-editable subtree. */
export function isEditableActiveTarget(
  editable: HTMLElement,
  active: Element | null | undefined
): boolean {
  return Boolean(
    active &&
    (active === editable ||
      (isOwnEditableActive(editable, active) &&
        !isInsideNonEditableDescendant(editable, active) &&
        !active.closest('[data-foreign-surface]') &&
        !FORM_CONTROL_TAGS.has(active.tagName)))
  );
}

/** Returns true when `editable` or an editable descendant inside it currently owns document focus. */
export function isEditableFocusedElement(
  editable: HTMLElement | null
): boolean {
  return Boolean(
    editable &&
    isEditableActiveTarget(editable, getActiveElement(editable.ownerDocument))
  );
}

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

/**
 * Chrome inversion for the single-editing-host invariant (SAT-06, WG-05):
 * keeps `contentDOM` naturally editable by inheritance from the single host,
 * strips any `contenteditable="false"` between `portalContainer` and `contentDOM`,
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
  for (
    let cur = contentDOM.parentElement;
    cur && cur !== portalContainer.parentElement;
    cur = cur.parentElement
  ) {
    if (
      cur.hasAttribute('data-editor-root') ||
      cur.hasAttribute('data-editor-content-root-key') ||
      cur.getAttribute('data-editor-void') === 'true'
    ) {
      break;
    }
    if (cur.getAttribute(ATTR_CE) === 'false') {
      invertNonEditableAncestor(cur, contentDOM);
    }
    if (cur === portalContainer) break;
  }
  if (contentDOM.getAttribute(ATTR_CE) === 'true') {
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
    if (contentDOM.getAttribute(ATTR_CE) === 'true') {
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
    '[data-widget-content="true"]'
  )) {
    const parent = el.parentElement;
    const blocker = parent?.closest(
      '[data-foreign-surface],[data-editor-root]'
    );
    if (
      !parent ||
      (blocker && blocker !== editable && editable.contains(blocker))
    ) {
      continue;
    }
    if (onStaticPortal) {
      const widgetHost = el.closest<HTMLElement>('[data-widget-key]');
      const staticPortal = widgetHost?.querySelector<HTMLElement>(
        ':scope > [data-widget-portal="true"][data-widget-static="true"]'
      );
      if (staticPortal && onStaticPortal(staticPortal, el, readOnly)) {
        continue;
      }
    }
    const inlineVoid =
      parent.getAttribute('data-editor-void') === 'true' &&
      (hasAttr(parent, 'data-editor-inline') || el.tagName === 'SPAN');
    if (!inlineVoid && !readOnly) {
      for (
        let anc: HTMLElement | null = parent;
        anc && anc !== editable;
        anc = anc.parentElement
      ) {
        if (getAttr(anc, ATTR_CE) === 'false') {
          invertNonEditableAncestor(anc, el);
        }
      }
    }
    syncAttr(el, ATTR_CE, inlineVoid || readOnly ? 'false' : null);
  }
}
