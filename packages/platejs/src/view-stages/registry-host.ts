import type { WidgetHoleInfo } from '../dom';
import {
  clearAttrs,
  syncAttr,
  syncAttrs,
  isNativeTextControlElement,
  setElementDisplay,
} from '../react/plate-view-shared';
import { syncHostNodeKey, resolveWidgetHostEl } from '../react/widget-host';

const AUTHORED_WIDGET_HOST_ATTRS =
  /*#__PURE__*/
  'data-editor-authored-change data-editor-authored-kind data-editor-authored-groups data-editor-authored-author data-editor-authored-color'.split(
    ' '
  );

const PORTAL_BOUNDARY_ATTRS =
  /*#__PURE__*/
  'data-widget-key data-widget-content data-editor data-editor-content-host data-editor-content-slice data-editor-dom-coverage-boundary data-editor-root data-foreign-surface'.split(
    ' '
  );

const PRIMARY_PORTAL_ELEMENTS =
  /*#__PURE__*/
  new WeakMap<HTMLElement, { readonly el: Element; readonly key: string }>();

export function syncRegistryHost(
  hole: WidgetHoleInfo,
  hostEl: HTMLElement,
  keyStr: string,
  isInlineHost: boolean,
  isVoidHost: boolean
): void {
  let found: Element | null = null;
  let fallbackElem: Element | null = null;
  let dataNodeKeyEl: Element | null = null;
  const visited: Element[] = [];
  const stack: Element[] = Array.from(hole.container.children).reverse();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || PORTAL_BOUNDARY_ATTRS.some((a) => cur.hasAttribute(a))) {
      continue;
    }
    visited.push(cur);
    const t = cur.getAttribute('data-editor-node');
    const k = cur.getAttribute('data-editor-node-key');
    if (!found && t !== 'text' && k === keyStr) found = cur;
    else if (!fallbackElem && t === 'element' && (k === null || k === keyStr)) {
      fallbackElem = cur;
    }
    if (!dataNodeKeyEl && cur.getAttribute('data-node-key') === keyStr) {
      dataNodeKeyEl = cur;
    }
    for (let i = cur.children.length - 1; i >= 0; i -= 1) {
      stack.push(cur.children[i]);
    }
  }
  let portalInnerEl: Element | null = found ?? fallbackElem;
  if (portalInnerEl) {
    PRIMARY_PORTAL_ELEMENTS.set(hole.container, {
      el: portalInnerEl,
      key: keyStr,
    });
  } else {
    const cached = PRIMARY_PORTAL_ELEMENTS.get(hole.container);
    if (cached && cached.key === keyStr && hole.container.contains(cached.el)) {
      portalInnerEl = cached.el;
    }
  }

  const preserveEl =
    !hostEl.dataset.virtualSlot &&
    !(isInlineHost && isVoidHost) &&
    portalInnerEl;
  for (const cur of visited) {
    if (cur === preserveEl) continue;
    const t = cur.getAttribute('data-editor-node');
    const k = cur.getAttribute('data-editor-node-key');
    if (t === 'element' && (k === null || k === keyStr)) {
      cur.removeAttribute('data-editor-node');
    }
    if (t !== 'text' && k === keyStr) {
      cur.removeAttribute('data-editor-node-key');
    }
  }

  if (preserveEl) {
    syncAttrs(preserveEl, [
      ['data-editor-node', 'element'],
      ['data-editor-node-key', keyStr],
      ['data-editor-void', isVoidHost ? 'true' : null],
    ]);
    clearAttrs(hostEl, [
      'data-editor-node',
      'data-editor-node-key',
      'data-node-key',
      ...AUTHORED_WIDGET_HOST_ATTRS,
    ]);
  } else {
    syncHostNodeKey(hostEl, keyStr);
  }

  const innerEl =
    portalInnerEl ?? dataNodeKeyEl ?? hole.container.firstElementChild;
  if (!innerEl) return;

  for (const attrName of 'data-probe-read-only data-node-selection-highlight data-editor-selected data-editor-selection-mode'.split(
    ' '
  )) {
    syncAttr(hostEl, attrName, innerEl.getAttribute(attrName));
  }
  if (
    !portalInnerEl &&
    (innerEl.hasAttribute('data-editor-authored-change') ||
      innerEl.hasAttribute('data-editor-authored-kind'))
  ) {
    clearAttrs(hostEl, AUTHORED_WIDGET_HOST_ATTRS);
  }
}

function attachVoidHostDragGuard(hostEl: HTMLElement): () => void {
  const onPointerDownCapture = (event: PointerEvent) => {
    const { target } = event;
    const pressInEditable =
      target instanceof HTMLElement &&
      (isNativeTextControlElement(target) ||
        Boolean(target.closest('input, textarea, select')) ||
        Boolean(
          target.isContentEditable &&
          (() => {
            const nearestEd = target.closest('[data-editor="true"]');
            return (
              nearestEd !== null &&
              nearestEd !== hostEl &&
              hostEl.contains(nearestEd)
            );
          })()
        ));
    hostEl.style.setProperty(
      '-webkit-user-drag',
      pressInEditable ? 'none' : ''
    );
  };
  hostEl.addEventListener('pointerdown', onPointerDownCapture, true);
  return () => {
    hostEl.removeEventListener('pointerdown', onPointerDownCapture, true);
    hostEl.style.removeProperty('-webkit-user-drag');
  };
}

export function syncWidgetVoidHostEffect(
  portalContainer: HTMLElement | null,
  contentDOM: HTMLElement | null,
  mode: 'registry' | 'void',
  inline: boolean,
  readOnly: boolean,
  isVoid: boolean
): () => void {
  const hostEl = resolveWidgetHostEl(portalContainer, contentDOM);
  const prevHostDisplay = hostEl?.style.display ?? '';
  const prevPortalDisplay = portalContainer?.style.display ?? '';
  let detachDragGuard: (() => void) | null = null;
  if (hostEl) {
    syncAttr(
      hostEl,
      'data-editor-void',
      mode !== 'registry' || isVoid ? 'true' : null
    );
    if (mode !== 'registry') {
      syncAttr(hostEl, 'contenteditable', inline || readOnly ? 'false' : null);
      if (inline) setElementDisplay(hostEl, 'inline');
    }
    {
      const draggable = (mode === 'void' || isVoid) && !inline && !readOnly;
      syncAttr(hostEl, 'draggable', draggable ? 'true' : null);
      if (draggable) detachDragGuard = attachVoidHostDragGuard(hostEl);
    }
  }
  if (mode !== 'registry' && portalContainer && inline) {
    setElementDisplay(portalContainer, 'inline');
  }
  if (mode === 'registry' && isVoid && !inline && contentDOM) {
    const hasEditable =
      (contentDOM.textContent ?? '').replaceAll('\uFEFF', '').length > 0 ||
      contentDOM.querySelector(
        '[data-editor-node="element"], [data-widget-key]'
      ) !== null;
    if (!hasEditable) {
      const zw = contentDOM.querySelector<HTMLElement>(
        '[data-editor-zero-width]'
      );
      if (
        !zw ||
        zw.getAttribute('data-editor-zero-width') !== 'z' ||
        zw.querySelector('br') !== null
      ) {
        ensureBlockVoidZeroWidthText(contentDOM);
      }
    }
  }
  return () => {
    detachDragGuard?.();
    if (mode === 'void' && hostEl) {
      if (inline) setElementDisplay(hostEl, prevHostDisplay);
      else syncAttr(hostEl, 'draggable', null);
    }
    if (mode !== 'registry' && portalContainer && inline) {
      setElementDisplay(portalContainer, prevPortalDisplay);
    }
  };
}

function ensureBlockVoidZeroWidthText(contentDOM: HTMLElement): void {
  const doc = contentDOM.ownerDocument;
  contentDOM.textContent = '';
  const textSpan = doc.createElement('span');
  textSpan.setAttribute('data-editor-node', 'text');
  const zw = doc.createElement('span');
  zw.setAttribute('data-editor-zero-width', 'z');
  zw.textContent = '\uFEFF';
  textSpan.appendChild(zw);
  contentDOM.appendChild(textSpan);
}
