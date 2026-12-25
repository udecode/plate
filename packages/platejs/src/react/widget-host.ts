import type { Editor } from '../core';
import {
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_TYPE,
  ATTR_WIDGET,
  ATTR_WIDGET_KEY,
  hasAttr,
} from '../dom/dom-tree';
import type { WidgetHoleInfo } from '../dom/types';
import {
  syncAttr,
  syncAttrs,
  type SyncRegistryHostFn,
} from './plate-view-shared';

export const isReactOwnedDomNode = (node: Node): boolean =>
  Object.keys(node).some((key) =>
    /^__react(Fiber|Props|InternalInstance)\$/.test(key)
  );

export const syncHostNodeKey = (host: HTMLElement, key: string) =>
  syncAttrs(host, [
    [ATTR_NODE, 'element'],
    [ATTR_NODE_KEY, key],
    ['data-node-key', key],
  ]);

export function syncWidgetHostElementAttr(
  hole: WidgetHoleInfo,
  editor: Editor,
  syncRegistry?: SyncRegistryHostFn,
  readOnly?: boolean
): void {
  const host = hole.container.parentElement;
  if (!host || !hasAttr(host, ATTR_WIDGET_KEY)) return;
  const keyStr = String(hole.key);
  const { type } = hole.node;
  const { schema } = editor.state;
  const isVoid = schema.isVoid(type);
  const isInline = schema.isInline(type);
  syncAttrs(host, [
    [ATTR_WIDGET, 'element'],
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
  if (type) syncAttr(host, ATTR_TYPE, type);
  if (syncRegistry) syncRegistry(hole, host, keyStr, isInline, isVoid);
  else syncHostNodeKey(host, keyStr);
}
