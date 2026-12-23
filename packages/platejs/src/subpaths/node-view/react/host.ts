import React, { createElement } from 'react';

import {
  type CompiledSchema,
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
} from '../../../core';
import type {
  EditorDomElement,
  WidgetHoleHooks,
  WidgetHoleInfo,
  WidgetHoleTracker,
} from '../../../dom';
import {
  ATTR_CE,
  ATTR_DECORATED_CONTENT,
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_WIDGET_CONTENT,
  ATTR_WIDGET_KEY,
  getAttr,
  hasAttr,
  isTextDOM,
  isWidgetHost,
} from '../../../dom/dom-tree';
import {
  createMinimalHoleTracker,
  extractWidgetParts,
  findWidgetChild,
} from '../../../dom/hole-tracker.internal';
import {
  collectContentDOMChildren,
  collectOwnLeafTextNodes,
  createEmptyTextSpan,
  ensureMixedEmptyTextSpacers,
  findDescendantEl,
  isEditorChrome,
  safeRemoveNode,
  type SlicedContentDOM,
  wrapTrailingSoftBreak,
} from '../../../dom/reconciler';
import {
  clearAttrs,
  ElementProvider,
  isNativeTextControlElement,
  setElementDisplay,
  syncAttr,
  syncAttrs,
} from '../../../react/plate-view-shared';
import {
  isReactOwnedDomNode,
  syncHostNodeKey,
} from '../../../react/widget-host';

type LogicalEl = HTMLElement & { __edLogicalParent?: HTMLElement | null };

const AUTHORED_HOST_ATTRS = [
  'data-editor-authored-change',
  'data-editor-authored-kind',
  'data-editor-authored-groups',
  'data-editor-authored-author',
  'data-editor-authored-color',
];
const PORTAL_BOUNDARY_ATTRS = [
  'data-widget-key',
  'data-widget-content',
  'data-editor',
  'data-editor-content-host',
  'data-editor-content-slice',
  'data-editor-dom-coverage-boundary',
  'data-editor-root',
  'data-foreign-surface',
];
const PROPAGATED_ATTRS = [
  'data-probe-read-only',
  'data-node-selection-highlight',
  'data-editor-selected',
  'data-editor-selection-mode',
];
const PRIMARY_PORTAL_ELS =
  /*#__PURE__*/
  new WeakMap<HTMLElement, { readonly el: Element; readonly key: string }>();

export function wrapElementContext(
  element: ElementNode,
  nodeKey: NodeKey,
  path: Path,
  root: string | undefined,
  children: React.ReactNode,
  key?: string
): React.ReactElement {
  return createElement(
    ElementProvider,
    { ...(key ? { key } : {}), value: { element, nodeKey, path, root } },
    children
  );
}

function findReparentedContent(
  parent: HTMLElement,
  owner?: HTMLElement
): HTMLElement | null {
  const ownerKey = owner && getAttr(owner, ATTR_WIDGET_KEY);
  return findDescendantEl(
    parent,
    (sub) =>
      isWidgetHost(sub) ||
      getAttr(sub, ATTR_DECORATED_CONTENT) === 'true' ||
      hasAttr(sub, 'data-editor-root') ||
      getAttr(sub, 'data-editor') === 'true',
    (sub) => {
      if (getAttr(sub, ATTR_WIDGET_CONTENT) !== 'true') return false;
      const lp = (sub as LogicalEl).__edLogicalParent;
      return (
        !owner ||
        !lp ||
        lp === owner ||
        (Boolean(ownerKey) && getAttr(lp, ATTR_WIDGET_KEY) === ownerKey)
      );
    }
  );
}

const isLogicallyConnected = (el: HTMLElement) => {
  for (
    let cur: HTMLElement | null | undefined = el, d = 0;
    cur && d < 64;
    d += 1
  ) {
    if (cur.isConnected) return true;
    cur = cur.parentElement ?? (cur as LogicalEl).__edLogicalParent;
  }
  return false;
};

function extractReactWidgetContainers(widgetEl: EditorDomElement) {
  const { contentDOM: raw, portalEl } = extractWidgetParts(widgetEl);
  let contentDOM = raw;
  if (!contentDOM) {
    const t = widgetEl.__edWidgetContent;
    if (
      t &&
      (widgetEl.contains(t) ||
        ((t as LogicalEl).__edLogicalParent === widgetEl &&
          (t.isConnected ||
            (isLogicallyConnected(widgetEl) &&
              (Boolean((t as SlicedContentDOM).__edSliceState) ||
                (hasAttr(t, ATTR_WIDGET_CONTENT) &&
                  !hasAttr(widgetEl, 'data-editor-void')))))))
    ) {
      contentDOM = t;
    } else if (portalEl !== widgetEl) {
      contentDOM = findReparentedContent(portalEl, widgetEl);
    }
  }
  if (contentDOM) {
    widgetEl.__edWidgetContent = contentDOM;
    (contentDOM as LogicalEl).__edLogicalParent = widgetEl;
  }
  return { contentDOM, portalEl };
}

const holeChildren = (el: HTMLElement): Iterable<Element> =>
  (el as SlicedContentDOM).__edSliceState
    ? collectContentDOMChildren(el)
    : el.children;

function createWidgetHoleTracker(ctx: {
  readonly getSchema: () => CompiledSchema | undefined;
  readonly hooks: WidgetHoleHooks;
  readonly isReadOnly: () => boolean;
}): WidgetHoleTracker {
  const { getSchema, hooks, isReadOnly } = ctx;
  return createMinimalHoleTracker(hooks, holeChildren, {
    extract: extractReactWidgetContainers,
    resolve: (el, matched, key, prev, cache, resolveKey) => {
      const { contentDOM: rawContent, portalEl } =
        extractReactWidgetContainers(el);
      stripStrayWidgetHostChildren(el, portalEl);
      const cachedPortal =
        cache.get(key) ??
        (prev && prev.container !== portalEl && !el.contains(prev.container)
          ? prev.container
          : undefined);
      const swapPortal = cachedPortal && cachedPortal !== portalEl;
      const reparented = swapPortal
        ? findReparentedContent(cachedPortal, el)
        : null;
      let contentDOM = rawContent ?? reparented;
      const ro = isReadOnly();
      if (hasAttr(el, 'data-editor-void')) {
        contentDOM =
          hooks.ensureVoidSpacer?.(
            getSchema()?.isInline(matched.type) ?? false,
            ro,
            el,
            portalEl,
            contentDOM,
            matched,
            resolveKey
          ) ?? contentDOM;
      } else if (contentDOM) {
        if (ro) syncAttr(contentDOM, ATTR_CE, 'false');
        else if (
          getAttr(contentDOM, ATTR_CE) === 'false' ||
          hasAttr(contentDOM, 'data-editor-spacer')
        ) {
          contentDOM.removeAttribute(ATTR_CE);
        }
        if (contentDOM === reparented) {
          (contentDOM as LogicalEl).__edLogicalParent = el;
          el.__edWidgetContent = contentDOM;
        }
      }
      let container = portalEl;
      if (swapPortal && !hasAttr(cachedPortal, 'data-widget-static')) {
        if (contentDOM && reparented && reparented !== contentDOM) {
          reparented.replaceWith(contentDOM);
        }
        portalEl.replaceWith(cachedPortal);
        container = cachedPortal;
      }
      if (container !== el) {
        hooks.stripPortalText?.(container, contentDOM);
        (container as LogicalEl).__edLogicalParent = el;
      }
      return {
        container,
        contentDOM,
        recurse:
          contentDOM && matched.children.some(isElementNode)
            ? contentDOM
            : null,
      };
    },
  });
}

function openWidgetSliceCursor(
  target: HTMLElement,
  detach: (child: ChildNode) => void
) {
  const slices = (target as SlicedContentDOM).__edSliceState;
  if (!slices) return undefined;
  const order: HTMLElement[] = [];
  const previous = new Map(
    slices.ordered.map((item: EditorDomElement) => [item.__edKey, item])
  );
  return {
    finish() {
      for (const old of previous.values()) detach(old);
      slices.ordered = order;
      slices.reslice();
    },
    place(child: Node) {
      order.push(child as HTMLElement);
      previous.delete((child as EditorDomElement).__edKey);
    },
    take: (key: NodeKey) => previous.get(key),
  };
}

function stripStrayWidgetHostChildren(
  widgetEl: HTMLElement,
  portalEl: HTMLElement
): void {
  if (portalEl === widgetEl) return;
  for (const child of [...widgetEl.childNodes]) {
    const el = child.nodeType === 1 ? (child as HTMLElement) : null;
    if (
      el &&
      (el === portalEl ||
        getAttr(el, ATTR_WIDGET_CONTENT) === 'true' ||
        isEditorChrome(el) ||
        (el.tagName === 'TABLE' &&
          Boolean(findWidgetChild(el, ATTR_WIDGET_CONTENT))))
    ) {
      continue;
    }
    safeRemoveNode(child);
  }
}

function stripStrayWidgetPortalTextNodes(
  portalEl: HTMLElement,
  contentDOM: HTMLElement | null
): void {
  if (!contentDOM || !portalEl.contains(contentDOM)) return;
  for (
    let p = contentDOM === portalEl ? portalEl : contentDOM.parentElement;
    p;
    p = p.parentElement
  ) {
    const host =
      p !== portalEl && getAttr(p, 'data-editor-content-host') === 'true';
    for (const ch of [...p.childNodes]) {
      if (
        ch !== contentDOM &&
        (host || isTextDOM(ch)) &&
        !isReactOwnedDomNode(ch) &&
        !(ch.nodeType === 1 && isEditorChrome(ch as Element))
      ) {
        safeRemoveNode(ch);
      }
    }
    if (p === portalEl) break;
  }
}

function ensureVoidWidgetSpacer(
  isInline: boolean,
  readOnly: boolean,
  widgetEl: HTMLElement,
  portalEl: HTMLElement,
  existing: HTMLElement | null,
  modelNode: ElementNode,
  resolveKey: (node: Descendant) => NodeKey
): HTMLElement | null {
  const doc = widgetEl.ownerDocument;
  if (isInline) syncAttr(widgetEl, ATTR_CE, 'false');
  if (portalEl !== widgetEl) {
    syncAttr(portalEl, ATTR_CE, 'false');
    if (!isInline) {
      if (portalEl.style.display === 'contents') portalEl.style.display = '';
      if (!readOnly && getAttr(widgetEl, ATTR_CE) === 'false') {
        widgetEl.removeAttribute(ATTR_CE);
      }
    }
  }
  const contentEl = existing ?? doc.createElement(isInline ? 'span' : 'div');
  if (!existing) {
    contentEl.setAttribute(ATTR_WIDGET_CONTENT, 'true');
    widgetEl.appendChild(contentEl);
  }
  contentEl.style.cssText = `${isInline ? 'display:inline' : 'display:block;height:0px;overflow:hidden;line-height:0;font-size:0;caret-color:transparent'};color:transparent;outline:none;pointer-events:none`;
  syncAttrs(contentEl, [
    [ATTR_CE, isInline || readOnly ? 'false' : null],
    ['data-editor-spacer', isInline ? null : 'true'],
    ['aria-hidden', null],
  ]);
  let host = contentEl.querySelector<HTMLElement>(
    ':scope > [data-editor-node="text"]'
  );
  if (!host) contentEl.prepend((host = createEmptyTextSpan(doc, { text: '' })));
  if (
    !isInline &&
    !contentEl.lastElementChild?.hasAttribute('data-editor-slot')
  ) {
    const end = doc.createElement('span');
    syncAttrs(end, [
      ['data-editor-slot', 'end'],
      ['aria-hidden', 'true'],
      [ATTR_CE, 'false'],
    ]);
    end.style.cssText =
      'display:inline-block;position:absolute;width:0;height:0;pointer-events:none';
    contentEl.append(end);
  }
  const leaf = modelNode.children[0];
  if (modelNode.children.length === 1 && isTextNode(leaf)) {
    syncAttr(host, ATTR_NODE_KEY, String(resolveKey(leaf)));
  }
  const zw = host.querySelector<HTMLElement>('[data-editor-zero-width]');
  if (zw) {
    zw.style.caretColor = 'transparent';
    if (zw.style.userSelect !== 'text') {
      zw.style.userSelect = 'text';
      zw.style.setProperty('-webkit-user-select', 'text');
    }
  }
  return isInline ? null : contentEl;
}

function adoptReactElement({
  el,
  node,
  resolveKey,
  widget,
}: Parameters<NonNullable<WidgetHoleHooks['adoptElement']>>[0]): void {
  if (widget && el.__edKey != null) {
    const key = String(el.__edKey);
    if (
      extractReactWidgetContainers(el).portalEl.querySelector(
        `[${ATTR_NODE_KEY}="${key}"]:not([data-editor-node="text"])`
      )
    ) {
      for (const a of [ATTR_NODE_KEY, ATTR_NODE, 'data-node-key']) {
        el.removeAttribute(a);
      }
    }
  }
  const kids = node.children;
  const last = kids.findLast((k) => !isTextNode(k) || k.text);
  if (last && isTextNode(last) && last.text.endsWith('\n')) {
    const tn = collectOwnLeafTextNodes(el).at(-1);
    if (tn) {
      if (tn.data === last.text) tn.appendData('\n');
      wrapTrailingSoftBreak(tn, last.text);
    }
  }
  if (kids.some(isElementNode) && kids.some((k) => isTextNode(k) && !k.text)) {
    ensureMixedEmptyTextSpacers(el, node, resolveKey, isReactOwnedDomNode);
  }
}

export function invertNonEditableAncestor(
  anc: HTMLElement,
  contentEl: HTMLElement
): void {
  if (getAttr(anc, 'data-editor-void') === 'true') return;
  anc.removeAttribute(ATTR_CE);
  for (const s of [...anc.childNodes]) {
    if (s === contentEl || s.contains(contentEl)) continue;
    if (s instanceof HTMLElement) {
      if (!hasAttr(s, ATTR_CE)) s.setAttribute(ATTR_CE, 'false');
    } else if (s.nodeType === 3 && s.textContent?.trim()) {
      const w = anc.ownerDocument.createElement('span');
      syncAttrs(w, [
        [ATTR_CE, 'false'],
        ['data-editor-chrome-wrap', 'true'],
      ]);
      s.before(w);
      w.append(s);
    }
  }
}

function syncWidgetContentReadOnly(
  editable: HTMLElement,
  ro: boolean,
  activeHoles?: ReadonlyMap<NodeKey, WidgetHoleInfo>,
  initialMount = false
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
    const p = el.parentElement;
    const blocker = p?.closest('[data-foreign-surface],[data-editor-root]');
    if (!p || (blocker && blocker !== editable && editable.contains(blocker))) {
      continue;
    }
    const inlineVoid =
      p.getAttribute('data-editor-void') === 'true' &&
      (hasAttr(p, 'data-editor-inline') || el.tagName === 'SPAN');
    if (!inlineVoid && !ro) {
      for (
        let a: HTMLElement | null = p;
        a && a !== editable;
        a = a.parentElement
      ) {
        if (getAttr(a, ATTR_CE) === 'false') invertNonEditableAncestor(a, el);
      }
    }
    syncAttr(el, ATTR_CE, inlineVoid || ro ? 'false' : null);
  }
}

export const widgetHost: Partial<WidgetHoleHooks> = {
  adoptElement: adoptReactElement,
  createHoleTracker: createWidgetHoleTracker,
  ensureVoidSpacer: ensureVoidWidgetSpacer,
  openSliceCursor: openWidgetSliceCursor,
  stripHostChildren: stripStrayWidgetHostChildren,
  stripPortalText: stripStrayWidgetPortalTextNodes,
  syncContentReadOnly: syncWidgetContentReadOnly,
};

export function syncRegistryHost(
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
      ['data-editor-void', isVoidHost ? 'true' : null],
    ]);
    clearAttrs(hostEl, [
      'data-editor-node',
      'data-editor-node-key',
      'data-node-key',
      ...AUTHORED_HOST_ATTRS,
    ]);
  } else {
    syncHostNodeKey(hostEl, keyStr);
  }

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

export function syncWidgetVoidHostEffect(
  portalContainer: HTMLElement | null,
  contentDOM: HTMLElement | null,
  mode: 'registry' | 'void',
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
      mode !== 'registry' || isVoid ? 'true' : null
    );
    if (mode !== 'registry') {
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
        zw.querySelector('br')
      ) {
        const doc = contentDOM.ownerDocument;
        contentDOM.textContent = '';
        const textSpan = doc.createElement('span');
        textSpan.setAttribute('data-editor-node', 'text');
        const z = doc.createElement('span');
        z.setAttribute('data-editor-zero-width', 'z');
        z.textContent = '\uFEFF';
        textSpan.appendChild(z);
        contentDOM.appendChild(textSpan);
      }
    }
  }
  return () => {
    detachDrag?.();
    if (mode === 'void' && hostEl) {
      if (inline) setElementDisplay(hostEl, prevHostDisplay);
      else syncAttr(hostEl, 'draggable', null);
    }
    if (mode !== 'registry' && portalContainer && inline) {
      setElementDisplay(portalContainer, prevPortalDisplay);
    }
  };
}
