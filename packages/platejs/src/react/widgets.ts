import type { ComponentType, RefCallback } from 'react';

import {
  type CompiledPlugins,
  defineFacet,
  definePlugin,
  type DOMElementSpecHint,
  type Editor,
  type ElementNode,
  type Facet,
  type NodeKey,
  type Path,
  type Plugin,
  type PluginHandle,
  type PluginNode,
  provide,
  renderStaticFacet,
} from '../core';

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

const boundWidgetFacet: Facet<
  {
    readonly config: BoundWidgetConfig<any>;
    readonly key: string;
    readonly type: string;
  },
  ReadonlyMap<
    string,
    { readonly config: BoundWidgetConfig<any>; readonly key: string }
  >
> =
  /*#__PURE__*/
  defineFacet('platejs/react:boundWidget', (values) => {
    const map = new Map<
      string,
      { readonly config: BoundWidgetConfig<any>; readonly key: string }
    >();
    for (const v of values) map.set(v.type, v);
    return map;
  });

const WIDGET_REGISTRY =
  /*#__PURE__*/
  new WeakMap<object, BoundWidgetConfig<any>>();

/** Binds a React widget component onto a fresh derived plugin (Layer 4 `/react`). */
export function bindWidget<THandle extends PluginHandle<any> & PluginNode>(
  handle: THandle,
  component: ComponentType<WidgetComponentProps<any>>,
  options?: {
    readonly eager?: boolean;
    readonly renderStatic?: (node: ElementNode, childrenHtml: string) => string;
  }
): PluginNode & PluginHandle<any> {
  const renderStatic = options?.renderStatic;
  if (!renderStatic && options?.eager !== true) {
    throw new Error(
      `bindWidget("${handle.key}") requires renderStatic unless eager: true is set`
    );
  }
  const type = (handle as { readonly type?: string }).type ?? handle.key;
  const config: BoundWidgetConfig<any> = {
    component,
    eager: options?.eager === true,
    renderStatic,
  };
  const bound = definePlugin({
    build: (): readonly Plugin[] => [
      provide(boundWidgetFacet, { config, key: handle.key, type }),
      ...(renderStatic
        ? [
            provide(renderStaticFacet, {
              options: {},
              render: (node, html, opts) =>
                (
                  renderStatic as (
                    node: ElementNode,
                    html: string,
                    opts?: any
                  ) => string
                )(node as ElementNode, html, opts),
              type,
            }),
          ]
        : []),
    ],
    key: `${handle.key}:widget`,
    requires: [handle],
  });
  WIDGET_REGISTRY.set(bound, config);
  return bound;
}

/** Returns the bound React widget configuration for a plugin handle. */
export function getBoundWidget(
  handle: PluginHandle<any> | object
): BoundWidgetConfig<any> | undefined {
  return WIDGET_REGISTRY.get(handle);
}

const EMPTY_WIDGET_MAP: ReadonlyMap<string, BoundWidgetConfig<any>> =
  /*#__PURE__*/
  new Map();

/** Compiled O(1) Map<nodeType, BoundWidgetConfig> for a `CompiledPlugins` set. */
export function getBoundWidgetMap(
  plugins: CompiledPlugins
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  const raw = plugins.getFacet(boundWidgetFacet);
  if (!raw.size) return EMPTY_WIDGET_MAP;
  const out = new Map<string, BoundWidgetConfig<any>>();
  for (const [type, { config, key }] of raw) {
    const fn = config.renderStatic as
      | ((node: ElementNode, html: string, options?: unknown) => string)
      | undefined;
    const opts = fn && plugins.pluginOptions.get(key);
    out.set(
      type,
      fn && opts
        ? { ...config, renderStatic: (n, h) => fn(n, h, opts) }
        : config
    );
  }
  return out;
}
