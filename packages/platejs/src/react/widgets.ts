import type { ComponentType, RefCallback } from 'react';

import {
  type CompiledPlugins,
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
import { defineRunnerFacet } from '../core/facet';
import { createBaseHoleTracker } from '../dom/hole-tracker.internal';
import { registerFullPlateView, withViewHost } from './view-facet-kind';

/** Props passed to a React widget component rendered inside an editor portal hole. */
export interface WidgetComponentProps<TNode extends ElementNode = ElementNode> {
  readonly contentDOM: HTMLElement | null;
  readonly contentRef?: RefCallback<HTMLElement>;
  readonly editor: Editor;
  readonly node: TNode;
  readonly nodeKey: NodeKey;
}

/** Legacy declarative native rendering contract; prefer `defineBlockView`. */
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
): NodeViewSpec<TNode> => {
  registerFullPlateView();
  return Object.freeze(view);
};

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
  withViewHost(
    /*#__PURE__*/
    defineRunnerFacet(
      'platejs/react:boundWidget',
      createBaseHoleTracker,
      (values) => {
        const map = new Map<
          string,
          { readonly config: BoundWidgetConfig<any>; readonly key: string }
        >();
        for (const v of values) map.set(v.type, v);
        return map;
      }
    )
  );

const WIDGET_REGISTRY =
  /*#__PURE__*/
  new WeakMap<object, BoundWidgetConfig<any>>();

/** Binds a React widget component onto a fresh derived plugin (compat wrapper over boundWidgetFacet). */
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
              render: (n, h, o) =>
                (
                  renderStatic as (n: ElementNode, h: string, o?: any) => string
                )(n as ElementNode, h, o),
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
export const getBoundWidget = (
  handle: PluginHandle<any> | object
): BoundWidgetConfig<any> | undefined => WIDGET_REGISTRY.get(handle);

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
  for (const [t, { config: c, key }] of raw) {
    const fn = c.renderStatic as
      | ((n: ElementNode, h: string, o?: unknown) => string)
      | undefined;
    const o = fn && plugins.pluginOptions.get(key);
    out.set(t, o ? { ...c, renderStatic: (n, h) => fn(n, h, o) } : c);
  }
  return out;
}
