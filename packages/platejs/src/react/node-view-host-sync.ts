import type { ElementNode } from '../core';
import { SAFE_HTML_TAGS } from '../core/render-spec';
import { applyAttrs } from '../dom/create-leaf';
import { toTrustedHtml } from '../dom/trusted-html';
import type { WidgetHoleInfo } from '../dom/types';
import {
  syncContentDOMEditable,
  syncStaticPortalEditable,
} from './content-hole';
import {
  clearAttrs,
  isNativeTextControlElement,
  linkWidgetContentDOM,
  restoreDOMSelectionIfDisturbed,
  revealStaticHiddenContentDOM,
  setElementDisplay,
  snapshotDOMSelectionInSubtree,
  syncAttr,
  syncAttrs,
} from './plate-view-shared';
import { isReactOwnedDomNode, syncHostNodeKey } from './widget-host';

const AUTHORED_HOST_ATTRS = 'change kind groups author color'
  .split(' ')
  .map((s) => `data-editor-authored-${s}`);
const PORTAL_BOUNDARY_ATTRS =
  'data-widget-key data-widget-content data-editor data-editor-content-host data-editor-content-slice data-editor-dom-coverage-boundary data-editor-root data-foreign-surface'.split(
    ' '
  );
const PROPAGATED_ATTRS =
  'data-probe-read-only data-node-selection-highlight data-editor-selected data-editor-selection-mode'.split(
    ' '
  );
const PRIMARY_PORTAL_ELS =
  /*#__PURE__*/
  new WeakMap<HTMLElement, { readonly el: Element; readonly key: string }>();
const STATIC_SLOT_MARKER = '<span data-static-content-slot="true"></span>';

/** Removes non-React static fallback nodes from a portal container and reveals hidden contentDOM. */
export function clearStaticFallbackNodes(c: HTMLElement): void {
  const host = c.parentElement;
  if (c.getAttribute('data-widget-static') === 'true') {
    for (const ch of [...c.childNodes]) {
      if (isReactOwnedDomNode(ch)) continue;
      if (host && ch.nodeType === 1) {
        const emb = (ch as HTMLElement).querySelector<HTMLElement>(
          '[data-widget-content="true"]'
        );
        if (emb && emb.closest('[data-widget-key]') === host) {
          const sel = snapshotDOMSelectionInSubtree(emb);
          const p = emb.parentElement;
          host.appendChild(
            emb.tagName === 'TBODY' &&
              p?.tagName === 'TABLE' &&
              (ch as HTMLElement).contains(p)
              ? p
              : emb
          );
          restoreDOMSelectionIfDisturbed(emb.ownerDocument, sel);
        }
      }
      ch.remove();
    }
    c.removeAttribute('data-widget-static');
    if (c.getAttribute('data-widget-static-ce') === 'true') {
      clearAttrs(c, ['contenteditable', 'data-widget-static-ce']);
    }
  }
  if (!host) return;
  for (const el of host.querySelectorAll<HTMLElement>(
    '[data-widget-static-hidden="true"]'
  )) {
    if (el.closest('[data-widget-key]') === host) {
      revealStaticHiddenContentDOM(el, true);
    }
  }
}

/** Synchronizes node-key, selection, and authored attributes between a widget host and its portal root. */
export function syncNodeViewHost(
  hole: WidgetHoleInfo,
  hostEl: HTMLElement,
  keyStr: string,
  isInlineHost: boolean,
  isVoidHost: boolean
): void {
  let found: Element | null = null;
  let fallback: Element | null = null;
  let dataNodeKeyEl: Element | null = null;
  const visited: Element[] = [];
  const stack = Array.from(hole.container.children).reverse();
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || PORTAL_BOUNDARY_ATTRS.some((a) => cur.hasAttribute(a))) {
      continue;
    }
    visited.push(cur);
    const t = cur.getAttribute('data-editor-node');
    const k = cur.getAttribute('data-editor-node-key');
    if (!found && t !== 'text' && k === keyStr) found = cur;
    else if (!fallback && t === 'element' && (k === null || k === keyStr)) {
      fallback = cur;
    }
    if (!dataNodeKeyEl && cur.getAttribute('data-node-key') === keyStr) {
      dataNodeKeyEl = cur;
    }
    for (let i = cur.children.length - 1; i >= 0; i -= 1) {
      stack.push(cur.children[i]);
    }
  }
  let portalInner = found ?? fallback;
  if (portalInner) {
    PRIMARY_PORTAL_ELS.set(hole.container, { el: portalInner, key: keyStr });
  } else {
    const cached = PRIMARY_PORTAL_ELS.get(hole.container);
    if (cached && cached.key === keyStr && hole.container.contains(cached.el)) {
      portalInner = cached.el;
    }
  }
  const preserveEl =
    !hostEl.dataset.virtualSlot && !(isInlineHost && isVoidHost) && portalInner;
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
      ['data-editor-inline', isInlineHost ? 'true' : null],
      ['data-editor-void', isVoidHost ? 'true' : null],
    ]);
    clearAttrs(hostEl, [
      'data-editor-node',
      'data-editor-node-key',
      'data-node-key',
      ...AUTHORED_HOST_ATTRS,
    ]);
  } else syncHostNodeKey(hostEl, keyStr);

  const inner =
    portalInner ?? dataNodeKeyEl ?? hole.container.firstElementChild;
  if (!inner) return;
  for (const attr of PROPAGATED_ATTRS) {
    syncAttr(hostEl, attr, inner.getAttribute(attr));
  }
  if (
    !portalInner &&
    (inner.hasAttribute('data-editor-authored-change') ||
      inner.hasAttribute('data-editor-authored-kind'))
  ) {
    clearAttrs(hostEl, AUTHORED_HOST_ATTRS);
  }
}

/** Syncs void/draggable host attributes and temporarily suspends drag when interacting with nested inputs. */
export function syncWidgetVoidHostEffect(
  portalContainer: HTMLElement | null,
  contentDOM: HTMLElement | null,
  mode: 'nodeView' | 'void',
  inline: boolean,
  readOnly: boolean,
  isVoid: boolean
): () => void {
  const hostEl =
    portalContainer?.parentElement ??
    (contentDOM?.closest?.('[data-widget-key]') as HTMLElement | null) ??
    null;
  const prevHostDisplay = hostEl?.style.display ?? '';
  const prevPortalDisplay = portalContainer?.style.display ?? '';
  let detachDrag: (() => void) | null = null;
  if (hostEl) {
    syncAttr(
      hostEl,
      'data-editor-void',
      mode !== 'nodeView' || isVoid ? 'true' : null
    );
    if (mode !== 'nodeView') {
      syncAttr(hostEl, 'contenteditable', inline || readOnly ? 'false' : null);
      if (inline) setElementDisplay(hostEl, 'inline');
    }
    const draggable = (mode === 'void' || isVoid) && !inline && !readOnly;
    syncAttr(hostEl, 'draggable', draggable ? 'true' : null);
    if (draggable) {
      const suspended: HTMLElement[] = [];
      const restore = () => {
        for (const el of suspended) {
          if (el.isConnected && el.getAttribute('draggable') === 'false') {
            el.setAttribute('draggable', 'true');
          }
        }
        suspended.length = 0;
      };
      const onDown = (ev: PointerEvent) => {
        restore();
        const raw = ev.target;
        const t =
          raw instanceof HTMLElement
            ? raw
            : raw instanceof Node
              ? raw.parentElement
              : null;
        const near = t?.closest<HTMLElement>('[data-editor="true"]') ?? null;
        const inEd = Boolean(
          t &&
          (isNativeTextControlElement(t) ||
            t.closest('input, textarea, select') ||
            (t.isContentEditable &&
              near &&
              near !== hostEl &&
              hostEl.contains(near)))
        );
        hostEl.style.setProperty('-webkit-user-drag', inEd ? 'none' : '');
        if (!inEd || !t) return;
        for (
          let cur: HTMLElement | null = near ?? t;
          cur;
          cur = cur === hostEl ? null : cur.parentElement
        ) {
          if (cur.getAttribute('draggable') === 'true') {
            cur.setAttribute('draggable', 'false');
            suspended.push(cur);
          }
        }
        if (suspended.length) {
          for (const type of ['pointerup', 'pointercancel'] as const) {
            hostEl.ownerDocument.addEventListener(type, restore, {
              capture: true,
              once: true,
            });
          }
        }
      };
      hostEl.addEventListener('pointerdown', onDown, true);
      detachDrag = () => {
        restore();
        hostEl.removeEventListener('pointerdown', onDown, true);
        hostEl.style.removeProperty('-webkit-user-drag');
      };
    }
  }
  if (mode !== 'nodeView' && portalContainer && inline) {
    setElementDisplay(portalContainer, 'inline');
  }
  if (mode === 'nodeView' && isVoid && !inline && contentDOM) {
    const hasEditable = Boolean(
      portalContainer?.querySelector(
        '[data-editor="true"],[contenteditable="true"],input,textarea'
      )
    );
    syncAttr(
      contentDOM,
      'contenteditable',
      readOnly || hasEditable ? 'false' : null
    );
  }
  return () => {
    detachDrag?.();
    if (mode !== 'nodeView' && inline) {
      if (hostEl) hostEl.style.display = prevHostDisplay;
      if (portalContainer) portalContainer.style.display = prevPortalDisplay;
    }
  };
}

function sanitizeStaticFragment(root: ParentNode): void {
  for (const child of [...root.childNodes]) {
    if (child.nodeType === 8) child.remove();
    else if (child.nodeType === 1) {
      const el = child as HTMLElement;
      if (!SAFE_HTML_TAGS.has(el.tagName.toLowerCase())) {
        el.remove();
        continue;
      }
      const attrs: Record<string, string> = {};
      for (const attr of [...el.attributes]) {
        attrs[attr.name] = attr.value;
        el.removeAttribute(attr.name);
      }
      applyAttrs(el, { attrs });
      sanitizeStaticFragment(el);
    }
  }
}

function replaceStaticPortalHtml(portal: HTMLElement, html: string): void {
  for (const ch of [...portal.childNodes]) {
    if (!isReactOwnedDomNode(ch)) ch.remove();
  }
  const tpl = portal.ownerDocument.createElement('template');
  tpl.innerHTML = toTrustedHtml(html, portal.ownerDocument.defaultView);
  sanitizeStaticFragment(tpl.content);
  portal.append(tpl.content);
}

/** Applies sanitized static HTML fallback markup into an unhydrated widget portal. */
export function applyStaticFallback(
  portal: HTMLElement,
  host: HTMLElement,
  contentDOM: HTMLElement | null,
  node: ElementNode,
  isVoid: boolean,
  readOnly: boolean,
  renderStatic: (node: ElementNode, childrenHtml: string) => string | undefined
): void {
  const savedSel = contentDOM
    ? snapshotDOMSelectionInSubtree(contentDOM)
    : null;
  if (contentDOM && portal.contains(contentDOM) && host !== portal) {
    host.appendChild(contentDOM);
  }
  const canEmbed = Boolean(!isVoid && contentDOM);
  const raw = renderStatic(
    node,
    canEmbed ? STATIC_SLOT_MARKER : isVoid ? '' : (contentDOM?.innerHTML ?? '')
  );
  if (!raw) return;
  portal.setAttribute('data-widget-static', 'true');
  replaceStaticPortalHtml(portal, raw);

  if (canEmbed && contentDOM) {
    const slotEls = Array.from(
      portal.querySelectorAll<HTMLElement>('[data-static-content-slot="true"]')
    );
    if (slotEls.length) {
      revealStaticHiddenContentDOM(contentDOM);
      const moveTarget =
        contentDOM.tagName === 'TBODY' &&
        contentDOM.parentElement?.tagName === 'TABLE' &&
        contentDOM.parentElement.parentElement === host
          ? contentDOM.parentElement
          : contentDOM;
      slotEls[0].replaceWith(moveTarget);
      for (let i = 1; i < slotEls.length; i += 1) {
        const frag = portal.ownerDocument.createDocumentFragment();
        for (const child of [...contentDOM.childNodes]) {
          frag.appendChild(child.cloneNode(true));
        }
        slotEls[i].replaceWith(frag);
      }
      linkWidgetContentDOM(contentDOM, host);
      syncContentDOMEditable(portal, contentDOM, readOnly);
      syncStaticPortalEditable(portal, contentDOM, readOnly);
      restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel);
      return;
    }
    const fallbackRaw = renderStatic(node, contentDOM.innerHTML);
    if (fallbackRaw) replaceStaticPortalHtml(portal, fallbackRaw);
  }
  if (contentDOM) {
    if (contentDOM.getAttribute('data-widget-static-hidden') !== 'true') {
      syncAttrs(contentDOM, [
        ['data-widget-static-prev-display', contentDOM.style.display],
        ['data-widget-static-hidden', 'true'],
      ]);
    }
    contentDOM.hidden = true;
    contentDOM.style.display = 'none';
    syncStaticPortalEditable(portal, contentDOM, readOnly);
  }
}
