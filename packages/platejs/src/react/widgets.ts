import type { ComponentType, RefCallback } from 'react';

import type {
  AnyPluginHandle,
  CompiledKit,
  DOMElementSpecHint,
  Editor,
  ElementNode,
  NodeKey,
  Path,
} from '../core';
import { getPluginParent } from '../core/plugins';

/** Props passed to a React widget component rendered inside an editor portal hole. */
export interface WidgetComponentProps<TNode extends ElementNode = ElementNode> {
  readonly contentDOM: HTMLElement | null;
  readonly contentRef?: RefCallback<HTMLElement>;
  readonly editor: Editor;
  readonly node: TNode;
  readonly nodeKey: NodeKey;
}

/** Declarative native rendering contract for an editor element: pure-DOM `spec` plus optional keyed `chrome` portal. */
export interface NodeViewSpec<TNode extends ElementNode = ElementNode> {
  readonly chrome?: ComponentType<WidgetComponentProps<TNode>>;
  readonly eager?: boolean;
  readonly node: string | { readonly key: string };
  readonly renderStatic?: (node: TNode, childrenHtml: string) => string;
  readonly spec: (node: TNode, path: Path) => DOMElementSpecHint;
}

/** Defines a frozen declarative NodeViewSpec for native PlateView rendering. */
export const defineNodeView = <TNode extends ElementNode = ElementNode>(
  view: NodeViewSpec<TNode>
): NodeViewSpec<TNode> => Object.freeze(view);

/** Configuration binding a React widget component and optional static renderer to a node type. */
export interface BoundWidgetConfig<TNode extends ElementNode = ElementNode> {
  readonly component: ComponentType<WidgetComponentProps<TNode>>;
  readonly eager?: boolean;
  readonly renderStatic?: (node: TNode, childrenHtml: string) => string;
}

const WIDGET_REGISTRY =
  /*#__PURE__*/
  new WeakMap<AnyPluginHandle, BoundWidgetConfig<any>>();
const KIT_WIDGET_MAP_CACHE =
  /*#__PURE__*/
  new WeakMap<CompiledKit, ReadonlyMap<string, BoundWidgetConfig<any>>>();

/** Binds a React widget component onto a fresh derived PluginHandle (Layer 4 `/react`). */
export function bindWidget<THandle extends AnyPluginHandle>(
  handle: THandle,
  component: ComponentType<WidgetComponentProps<any>>,
  options?: {
    readonly eager?: boolean;
    readonly renderStatic?: (node: ElementNode, childrenHtml: string) => string;
  }
): THandle {
  const renderStatic = options?.renderStatic;
  if (!renderStatic && options?.eager !== true) {
    throw new Error(
      `bindWidget("${handle.key}") requires renderStatic unless eager: true is set`
    );
  }
  // Always derive a fresh handle so the shared base handle is never polluted across kits.
  const bound = handle.extend(
    renderStatic
      ? {
          renderStatic: (node, html) => renderStatic(node as ElementNode, html),
        }
      : {}
  ) as THandle;
  WIDGET_REGISTRY.set(bound, {
    component,
    eager: options?.eager === true,
    renderStatic,
  });
  return bound;
}

/** Returns the bound React widget configuration for a plugin handle, walking its inheritance chain. */
export function getBoundWidget(
  handle: AnyPluginHandle,
  resolvedOptions?: Record<string, unknown>
): BoundWidgetConfig<any> | undefined {
  let cur: AnyPluginHandle | undefined = handle;
  while (cur) {
    const cfg = WIDGET_REGISTRY.get(cur);
    if (cfg) {
      const specRender = handle.spec.renderStatic;
      if (specRender && (cur !== handle || resolvedOptions)) {
        const opts =
          resolvedOptions ?? (handle.defaultOptions as Record<string, unknown>);
        return {
          ...cfg,
          renderStatic: (node, html) => specRender(node, html, opts),
        };
      }
      return cfg;
    }
    cur = getPluginParent(cur);
  }
  return undefined;
}

/** Compiled O(1) Map<nodeType, BoundWidgetConfig> cached per CompiledKit. */
export function getBoundWidgetMap(
  kit: CompiledKit
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  let compiled = KIT_WIDGET_MAP_CACHE.get(kit);
  if (!compiled) {
    const map = new Map<string, BoundWidgetConfig<any>>();
    for (const entry of kit.pluginsOrdered) {
      const bound = getBoundWidget(entry.handle, entry.options);
      if (bound) {
        map.set(entry.handle.spec.node?.type ?? entry.handle.key, bound);
      }
    }
    KIT_WIDGET_MAP_CACHE.set(kit, (compiled = map));
  }
  return compiled;
}
