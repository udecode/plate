import type { ComponentType } from 'react';

import type {
  AnyPluginHandle,
  CompiledKit,
  Editor,
  ElementNode,
  NodeKey,
} from '../core';

export interface WidgetComponentProps<TNode extends ElementNode = ElementNode> {
  readonly contentDOM: HTMLElement | null;
  readonly editor: Editor;
  readonly node: TNode;
  readonly nodeKey: NodeKey;
}

export interface BoundWidgetConfig<TNode extends ElementNode = ElementNode> {
  readonly component: ComponentType<WidgetComponentProps<TNode>>;
  readonly eager?: boolean;
  readonly renderStatic?: (node: TNode, childrenHtml: string) => string;
}

const WIDGET_REGISTRY = new WeakMap<AnyPluginHandle, BoundWidgetConfig<any>>();
const KIT_WIDGET_MAP_CACHE = new WeakMap<
  CompiledKit,
  ReadonlyMap<string, BoundWidgetConfig<any>>
>();
const KIT_WIDGET_TYPE_SET_CACHE = new WeakMap<
  CompiledKit,
  ReadonlySet<string>
>();

/**
 * Binds a React.memo widget component onto a fresh derived PluginHandle (Layer 4 `/react`).
 * Requires `renderStatic` unless `eager: true` so offscreen widgets paint static HTML without portals.
 */
export function bindWidget<THandle extends AnyPluginHandle>(
  handle: THandle,
  component: ComponentType<WidgetComponentProps<any>>,
  options?: {
    readonly eager?: boolean;
    readonly renderStatic?: (node: ElementNode, childrenHtml: string) => string;
  }
): THandle {
  if (!options?.renderStatic && options?.eager !== true) {
    throw new Error(
      `bindWidget("${handle.key}") requires renderStatic unless eager: true is set`
    );
  }
  const cfg: BoundWidgetConfig<any> = {
    component,
    eager: options?.eager === true,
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

/** Compiled O(1) Map<nodeType, BoundWidgetConfig> cached per CompiledKit. */
export function getBoundWidgetMap(
  kit: CompiledKit
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  let compiled = KIT_WIDGET_MAP_CACHE.get(kit);
  if (!compiled) {
    const map = new Map<string, BoundWidgetConfig<any>>();
    for (const entry of kit.pluginsOrdered) {
      const bound = WIDGET_REGISTRY.get(entry.handle);
      if (bound) {
        const type = entry.handle.spec.node?.type ?? entry.handle.key;
        map.set(type, bound);
      }
    }
    compiled = map;
    KIT_WIDGET_MAP_CACHE.set(kit, compiled);
  }
  return compiled;
}

/** Compiled O(1) ReadonlySet<nodeType> cached per CompiledKit to eliminate the one-widget cliff. */
export function getBoundWidgetTypes(kit: CompiledKit): ReadonlySet<string> {
  let set = KIT_WIDGET_TYPE_SET_CACHE.get(kit);
  if (!set) {
    set = new Set(getBoundWidgetMap(kit).keys());
    KIT_WIDGET_TYPE_SET_CACHE.set(kit, set);
  }
  return set;
}

export function hasAnyBoundWidgetInKit(kit: CompiledKit): boolean {
  return getBoundWidgetMap(kit).size > 0;
}

export function resolveBoundWidgetInKit(
  kit: CompiledKit,
  nodeType: string
): BoundWidgetConfig<any> | undefined {
  return getBoundWidgetMap(kit).get(nodeType);
}
