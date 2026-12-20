import React, { createElement } from 'react';

import {
  type Editor,
  type ElementNode,
  type NodeKey,
  type Path,
  pathEquals,
} from '../core';
import type { WidgetHoleInfo } from '../dom';
import { setStaticContent } from '../dom/create-dom';
import {
  ElementProvider,
  hasDOMSelectionInEl,
  isOwnEditableActive,
  normalizeRoot,
  syncAttr,
  syncAttrs,
} from './plate-view-shared';
import type { BoundWidgetConfig } from './widgets';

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
