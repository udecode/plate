import React, { createElement } from 'react';

import {
  type Descendant,
  type Editor,
  type ElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathEquals,
  SAFE_HTML_TAGS,
} from '../core';
import type { WidgetHoleInfo } from '../dom';
import { applyAttrs } from '../dom/create-leaf';
import {
  ATTR_CE,
  ATTR_NODE_KEY,
  ATTR_WIDGET_CONTENT,
  getAttr,
  isTextDOM,
} from '../dom/dom-tree';
import {
  createEmptyTextSpan,
  isEditorChrome,
  isReactOwnedNode,
  safeRemoveNode,
} from '../dom/reconciler';
import {
  ElementProvider,
  hasDOMSelectionInEl,
  isOwnEditableActive,
  normalizeRoot,
  syncAttr,
  syncAttrs,
} from './plate-view-shared';
import type { BoundWidgetConfig } from './widgets';

function appendStaticContent(source: Node, target: HTMLElement) {
  for (const child of source.childNodes) {
    if (child.nodeType === 3) target.append(child.textContent ?? '');
    if (child.nodeType !== 1) continue;
    const element = child as Element;
    const tag = element.localName;
    if (
      /^(iframe|math|noembed|noframes|noscript|object|plaintext|script|style|svg|template|textarea|title|xmp)$/.test(
        tag
      )
    ) {
      continue;
    }
    let parent = target;
    if (SAFE_HTML_TAGS.has(tag)) {
      parent = target.ownerDocument.createElement(tag);
      applyAttrs(parent, {
        attrs: Object.fromEntries(
          Array.from(element.attributes, (a) => [a.name, a.value])
        ),
      });
      target.append(parent);
    }
    appendStaticContent(child, parent);
  }
}

export function setStaticContent(portal: HTMLElement, html: string) {
  const template = portal.ownerDocument.createElement('template');
  template.innerHTML = html;
  portal.replaceChildren();
  appendStaticContent(template.content, portal);
  if (portal.hasChildNodes()) {
    portal.setAttribute('data-widget-static', 'true');
  }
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
  const hostEl = hole.container.parentElement;
  if (!hostEl || !hostEl.hasAttribute('data-widget-key')) return;
  const keyStr = String(hole.key);
  const nodeType = hole.node.type;
  const isVoidHost = editor.kit.schema.isVoid(nodeType);
  const isInlineHost = editor.kit.schema.isInline(nodeType);
  if (readOnly !== undefined) {
    syncAttr(
      hostEl,
      'draggable',
      isVoidHost && !isInlineHost && !readOnly ? 'true' : null
    );
  }
  syncAttrs(hostEl, [
    ['data-editor-widget', 'element'],
    ['data-editor-void', isVoidHost ? 'true' : null],
    ['data-editor-inline', isInlineHost ? 'true' : null],
  ]);
  if (nodeType) syncAttr(hostEl, 'data-node-type', nodeType);
  if (!syncRegistry) {
    syncHostNodeKey(hostEl, keyStr);
    return;
  }

  syncRegistry(hole, hostEl, keyStr, isInlineHost, isVoidHost);
}

export function restoreStaticHole(
  hole: WidgetHoleInfo,
  cfg: BoundWidgetConfig<any>,
  key: NodeKey,
  toKey: WeakMap<Element, NodeKey>,
  observed: Set<Element>,
  io: IntersectionObserver | null,
  mountedPortalContainers?: WeakSet<HTMLElement>
): void {
  if (
    !hole.container.isConnected ||
    cfg.eager ||
    !cfg.renderStatic ||
    mountedPortalContainers?.has(hole.container) ||
    (hole.contentDOM && hole.container.contains(hole.contentDOM))
  ) {
    return;
  }
  setStaticContent(hole.container, cfg.renderStatic(hole.node, ''));
  toKey.set(hole.container, key);
  if (io) {
    observed.add(hole.container);
    io.observe(hole.container);
  }
}

export function syncPortalMountSelection(
  el: HTMLElement,
  editor: Editor,
  root: string | undefined,
  pointerDownInEditable: boolean,
  syncSelectionToDOM: (() => void) | undefined
): void {
  if (
    pointerDownInEditable ||
    !isOwnEditableActive(el, el.ownerDocument?.activeElement)
  ) {
    return;
  }
  const curSel = editor.read.selection();
  if (
    !curSel ||
    curSel.kind !== 'text' ||
    normalizeRoot(curSel.root) !== normalizeRoot(root) ||
    (pathEquals(curSel.anchor.path, curSel.focus.path) &&
      curSel.anchor.offset === curSel.focus.offset)
  ) {
    return;
  }
  if (!hasDOMSelectionInEl(el, true)) syncSelectionToDOM?.();
}

export function stripStrayWidgetPortalTextNodes(
  portalEl: HTMLElement,
  contentDOM: HTMLElement | null
): void {
  if (!contentDOM || !portalEl.contains(contentDOM)) return;
  for (
    let parent = contentDOM === portalEl ? portalEl : contentDOM.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    const host =
      parent !== portalEl &&
      getAttr(parent, 'data-editor-content-host') === 'true';
    for (const child of Array.from(parent.childNodes)) {
      if (
        child === contentDOM ||
        (!host && !isTextDOM(child)) ||
        isReactOwnedNode(child) ||
        (child.nodeType === 1 && isEditorChrome(child as Element))
      ) {
        continue;
      }
      safeRemoveNode(child);
    }
    if (parent === portalEl) break;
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
  contentEl.style.cssText = isInline
    ? 'display:inline;color:transparent;outline:none;pointer-events:none'
    : 'display:block;height:0px;overflow:hidden;line-height:0;font-size:0;caret-color:transparent;color:transparent;outline:none;pointer-events:none';
  syncAttr(contentEl, ATTR_CE, isInline || readOnly ? 'false' : null);
  syncAttr(contentEl, 'data-editor-spacer', isInline ? null : 'true');
  contentEl.removeAttribute('aria-hidden');
  const leaf = modelNode.children[0];
  let host = contentEl.querySelector<HTMLElement>(
    ':scope > [data-editor-node="text"]'
  );
  if (!host) {
    host = createEmptyTextSpan(doc, { text: '' });
    contentEl.prepend(host);
  }
  if (
    !isInline &&
    !contentEl.lastElementChild?.hasAttribute('data-editor-slot')
  ) {
    const end = doc.createElement('span');
    end.setAttribute('data-editor-slot', 'end');
    end.setAttribute('aria-hidden', 'true');
    end.contentEditable = 'false';
    end.style.cssText =
      'display:inline-block;position:absolute;width:0;height:0;pointer-events:none';
    contentEl.append(end);
  }
  if (modelNode.children.length === 1 && isTextNode(leaf)) {
    syncAttr(host, ATTR_NODE_KEY, String(resolveKey(leaf)));
  }
  const zw = host.querySelector<HTMLElement>('[data-editor-zero-width]');
  if (zw) {
    if (zw.style.caretColor !== 'transparent') {
      zw.style.caretColor = 'transparent';
    }
    if (zw.style.userSelect !== 'text') {
      zw.style.userSelect = 'text';
      zw.style.setProperty('-webkit-user-select', 'text');
    }
  }
  return isInline ? null : contentEl;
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
  for (const el of editable.querySelectorAll('[data-widget-content="true"]')) {
    let cur = el.parentElement;
    let nonEditableAnc: boolean | undefined;
    while (cur && cur !== editable) {
      if (
        cur.hasAttribute('data-foreign-surface') ||
        cur.hasAttribute('data-editor-root')
      ) {
        cur = null;
        break;
      }
      if (nonEditableAnc === undefined) {
        const ce = cur.getAttribute('contenteditable');
        if (ce === 'false') nonEditableAnc = true;
        else if (ce === 'true' || ce === '') nonEditableAnc = false;
      }
      cur = cur.parentElement;
    }
    if (cur !== editable) continue;
    const p = el.parentElement;
    const isInlineVoid = Boolean(
      p?.getAttribute('data-editor-void') === 'true' &&
      (p.hasAttribute('data-editor-inline') || el.tagName === 'SPAN')
    );
    const nextCe =
      isInlineVoid || ro
        ? 'false'
        : el.getAttribute('data-editor-spacer') === 'true'
          ? null
          : nonEditableAnc
            ? 'true'
            : null;
    if (nextCe === null) el.removeAttribute('contenteditable');
    else if (el.getAttribute('contenteditable') !== nextCe) {
      el.setAttribute('contenteditable', nextCe);
    }
  }
}
