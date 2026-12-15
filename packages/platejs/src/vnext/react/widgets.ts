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
 * Binds a React.memo widget component onto a fresh derived PluginHandle (Layer 4 `/react`).
 * Never mutates the shared base PluginHandle so independent kits stay strictly isolated.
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
  // Always derive a fresh handle so the shared base handle is never polluted across kits.
  const boundHandle = handle.extend(
    staticRenderer
      ? {
          renderStatic: (node, childrenHtml) =>
            staticRenderer(node as ElementNode, childrenHtml),
        }
      : {}
  ) as THandle;
  WIDGET_REGISTRY.set(boundHandle, cfg);
  return boundHandle;
}

export function getBoundWidget(
  handle: AnyPluginHandle
): BoundWidgetConfig<any> | undefined {
  return WIDGET_REGISTRY.get(handle);
}

export function hasAnyBoundWidgetInKit(kit: CompiledKit): boolean {
  for (const entry of kit.pluginsOrdered) {
    if (WIDGET_REGISTRY.has(entry.handle)) return true;
  }
  return false;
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
