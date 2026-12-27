import type { Editor } from '../core';
import {
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_TYPE,
  ATTR_WIDGET,
  ATTR_WIDGET_KEY,
  hasAttr,
} from '../dom/dom-tree';
import type { EditorDomElement, WidgetHoleInfo } from '../dom/types';
import { syncAttr, type SyncRegistryHostFn } from './plate-view-shared';

const REACT_OWNED_NODES =
  /*#__PURE__*/
  new WeakSet<Node>();

export const markReactOwnedDomNode = (node: Node | null | undefined): void => {
  if (node) REACT_OWNED_NODES.add(node);
};

export const markReactOwnedSubtree = (
  container: HTMLElement | null | undefined
): void => {
  if (!container) return;
  const walk = (parent: Node) => {
    for (let ch = parent.firstChild; ch; ch = ch.nextSibling) {
      if (ch.nodeType === 1) {
        const el = ch as EditorDomElement;
        if (
          el.__edKey !== undefined ||
          el.__edNode !== undefined ||
          el.matches(
            `[data-widget-content],[${ATTR_WIDGET_KEY}],[${ATTR_NODE}="text"],[data-editor-leaf],[data-editor-string],[data-editor-zero-width],[data-editor-root],[data-editor="true"]`
          )
        ) {
          continue;
        }
        REACT_OWNED_NODES.add(el);
        if (
          !hasAttr(el, 'data-editor-content-host') &&
          !hasAttr(el, 'data-editor-content-slice')
        ) {
          walk(el);
        }
      } else {
        REACT_OWNED_NODES.add(ch);
      }
    }
  };
  walk(container);
};

export const isReactOwnedDomNode = (node: Node): boolean =>
  REACT_OWNED_NODES.has(node) ||
  (node.nodeType === 1 &&
    (hasAttr(node as Element, 'data-editor-content-host') ||
      hasAttr(node as Element, 'data-editor-deco-portal') ||
      hasAttr(node as Element, 'data-editor-placeholder') ||
      hasAttr(node as Element, 'data-editor-placeholder-anchor')));

export const syncHostNodeKey = (host: HTMLElement, key: string): void => {
  syncAttr(host, ATTR_NODE, 'element');
  syncAttr(host, ATTR_NODE_KEY, key);
  syncAttr(host, 'data-node-key', key);
};

export function syncWidgetHostElementAttr(
  hole: WidgetHoleInfo,
  editor: Editor,
  syncRegistry?: SyncRegistryHostFn,
  readOnly?: boolean
): void {
  const host = hole.container.parentElement;
  if (!host || !hasAttr(host, ATTR_WIDGET_KEY)) return;
  const key = String(hole.key);
  const { type } = hole.node;
  const { schema } = editor.state;
  const isVoid = schema.isVoid(type);
  const isInline = schema.isInline(type);
  const s = (k: string, v: string | null) => syncAttr(host, k, v);
  s(ATTR_WIDGET, 'element');
  s('data-editor-void', isVoid ? 'true' : null);
  s('data-editor-inline', isInline ? 'true' : null);
  if (readOnly !== undefined) {
    s('draggable', isVoid && !isInline && !readOnly ? 'true' : null);
  }
  if (type) s(ATTR_TYPE, type);
  if (syncRegistry) syncRegistry(hole, host, key, isInline, isVoid);
  else syncHostNodeKey(host, key);
}
