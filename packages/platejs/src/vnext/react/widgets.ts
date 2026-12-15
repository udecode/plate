import type { ComponentType } from 'react';

import type {
  AnyPluginHandle,
  CompiledKit,
  Editor,
  ElementNode,
  NodeKey,
  Path,
} from '../core';

export interface WidgetComponentProps<TNode extends ElementNode = ElementNode> {
  readonly contentDOM: HTMLElement | null;
  readonly editor: Editor;
  readonly node: TNode;
  readonly nodeKey: NodeKey;
  readonly path: Path;
}

export interface BoundWidgetConfig<TNode extends ElementNode = ElementNode> {
  readonly component: ComponentType<WidgetComponentProps<TNode>>;
  readonly renderStatic?: (node: TNode, childrenHtml: string) => string;
}

const WIDGET_REGISTRY = new WeakMap<AnyPluginHandle, BoundWidgetConfig<any>>();

/**
 * Binds a React.memo widget component onto a headless PluginHandle (Layer 4 `/react`).
 * Scoped strictly per PluginHandle (never leaks across independent editors/kits)
 * and wires optional `renderStatic` onto the returned plugin handle for `platejs/static`.
 */
export function bindWidget<THandle extends AnyPluginHandle>(
  handle: THandle,
  component: ComponentType<WidgetComponentProps<any>>,
  options?: {
    readonly renderStatic?: (node: ElementNode, childrenHtml: string) => string;
  }
): THandle {
  const cfg: BoundWidgetConfig<any> = {
    component,
    renderStatic: options?.renderStatic,
  };
  const staticRenderer = options?.renderStatic;
  const boundHandle = (
    staticRenderer
      ? handle.extend({
          renderStatic: (node, childrenHtml) =>
            staticRenderer(node as ElementNode, childrenHtml),
        })
      : handle
  ) as THandle;
  WIDGET_REGISTRY.set(boundHandle, cfg);
  if (boundHandle !== handle) {
    WIDGET_REGISTRY.set(handle, cfg);
  }
  return boundHandle;
}

export function getBoundWidget(
  handle: AnyPluginHandle
): BoundWidgetConfig<any> | undefined {
  return WIDGET_REGISTRY.get(handle);
}

export function resolveBoundWidgetInKit(
  kit: CompiledKit,
  nodeType: string
): BoundWidgetConfig<any> | undefined {
  for (const entry of kit.pluginsOrdered) {
    const type = entry.handle.spec.node?.type ?? entry.handle.key;
    if (type !== nodeType) continue;
    const bound = WIDGET_REGISTRY.get(entry.handle);
    if (bound) return bound;
  }
  return undefined;
}
