import type { ComponentType } from 'react';

import type {
  AnyPluginHandle,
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
const WIDGET_BY_TYPE = new Map<string, BoundWidgetConfig<any>>();

/**
 * Binds a React.memo widget component onto a headless PluginHandle (Layer 4 `/react`).
 * Keeps headless plugin descriptors 100% React-free.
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
  WIDGET_REGISTRY.set(handle, cfg);
  const nodeType = handle.spec.node?.type ?? handle.key;
  WIDGET_BY_TYPE.set(nodeType, cfg);
  return handle;
}

export function getBoundWidget(
  handle: AnyPluginHandle
): BoundWidgetConfig<any> | undefined {
  return WIDGET_REGISTRY.get(handle);
}

export function getBoundWidgetByType(
  nodeType: string
): BoundWidgetConfig<any> | undefined {
  return WIDGET_BY_TYPE.get(nodeType);
}
