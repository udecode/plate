import React, { createElement } from 'react';

import {
  type CompiledSchema,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  SAFE_HTML_TAGS,
} from '../core';
import type {
  EditorDomElement,
  WidgetHoleHooks,
  WidgetHoleInfo,
  WidgetHoleTracker,
} from '../dom';
import { applyAttrs } from '../dom/create-leaf';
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
} from '../dom/dom-tree';
import {
  createMinimalHoleTracker,
  extractWidgetParts,
  findWidgetChild,
} from '../dom/hole-tracker.internal';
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
} from '../dom/reconciler';
import { toTrustedHtml } from '../dom/trusted-html';
import { ElementProvider, syncAttr, syncAttrs } from './plate-view-shared';
import type { BoundWidgetConfig } from './widgets';

type LogicalEl = HTMLElement & { __edLogicalParent?: HTMLElement | null };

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

export function createWidgetHoleTracker(ctx: {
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

export function isReactOwnedDomNode(node: Node): boolean {
  return Object.keys(node).some((key) =>
    /^__react(Fiber|Props|InternalInstance)\$/.test(key)
  );
}

export function openWidgetSliceCursor(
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

export function stripStrayWidgetHostChildren(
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

const SKIP_STATIC_TAG =
  /^(iframe|math|noembed|noframes|noscript|object|plaintext|script|style|svg|template|textarea|title|xmp)$/;

function appendStaticContent(source: Node, target: HTMLElement) {
  for (const child of source.childNodes) {
    if (child.nodeType === 3) target.append(child.textContent ?? '');
    else if (child.nodeType === 1) {
      const el = child as Element;
      const tag = el.localName;
      if (SKIP_STATIC_TAG.test(tag)) continue;
      let parent = target;
      if (SAFE_HTML_TAGS.has(tag)) {
        parent = target.ownerDocument.createElement(tag);
        const attrs: Record<string, string> = {};
        for (const a of el.attributes) attrs[a.name] = a.value;
        applyAttrs(parent, { attrs });
        target.append(parent);
      }
      appendStaticContent(child, parent);
    }
  }
}

export function setStaticContent(portal: HTMLElement, html: string) {
  const tpl = portal.ownerDocument.createElement('template');
  tpl.innerHTML = toTrustedHtml(html, portal.ownerDocument.defaultView);
  portal.replaceChildren();
  appendStaticContent(tpl.content, portal);
  if (portal.hasChildNodes()) portal.setAttribute('data-widget-static', 'true');
}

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

export function resolveWidgetHostEl(
  portalContainer: HTMLElement | null,
  contentDOM: HTMLElement | null
): HTMLElement | null {
  return (
    portalContainer?.parentElement ??
    (contentDOM?.closest?.('[data-widget-key]') as HTMLElement | null) ??
    null
  );
}

export function syncHostNodeKey(host: HTMLElement, key: string) {
  syncAttrs(host, [
    ['data-editor-node', 'element'],
    ['data-editor-node-key', key],
    ['data-node-key', key],
  ]);
}

export function syncWidgetHostElementAttr(
  hole: WidgetHoleInfo,
  editor: Editor,
  syncRegistry?: typeof import('../view-stages/registry-host').syncRegistryHost,
  readOnly?: boolean
): void {
  const host = hole.container.parentElement;
  if (!host || !hasAttr(host, ATTR_WIDGET_KEY)) return;
  const keyStr = String(hole.key);
  const { type } = hole.node;
  const { schema } = editor.kit;
  const isVoid = schema.isVoid(type);
  const isInline = schema.isInline(type);
  syncAttrs(host, [
    ['data-editor-widget', 'element'],
    ['data-editor-void', isVoid ? 'true' : null],
    ['data-editor-inline', isInline ? 'true' : null],
  ]);
  if (readOnly !== undefined) {
    syncAttr(
      host,
      'draggable',
      isVoid && !isInline && !readOnly ? 'true' : null
    );
  }
  if (type) syncAttr(host, 'data-node-type', type);
  if (syncRegistry) syncRegistry(hole, host, keyStr, isInline, isVoid);
  else syncHostNodeKey(host, keyStr);
}

export function restoreStaticHole(
  hole: WidgetHoleInfo,
  cfg: BoundWidgetConfig<any>,
  key: NodeKey,
  toKey: WeakMap<Element, NodeKey>,
  observed: Set<Element>,
  io: IntersectionObserver | null,
  mountedPortals?: WeakSet<HTMLElement>
): void {
  const { container, contentDOM } = hole;
  if (
    !container.isConnected ||
    cfg.eager ||
    !cfg.renderStatic ||
    mountedPortals?.has(container) ||
    (contentDOM && container.contains(contentDOM))
  ) {
    return;
  }
  setStaticContent(container, cfg.renderStatic(hole.node, ''));
  toKey.set(container, key);
  if (io) {
    observed.add(container);
    io.observe(container);
  }
}

export function stripStrayWidgetPortalTextNodes(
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

export function ensureVoidWidgetSpacer(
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

export function adoptReactElement({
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

export function syncWidgetContentReadOnly(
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
