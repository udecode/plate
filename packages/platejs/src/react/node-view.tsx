import type { ComponentType, ReactNode } from 'react';

import {
  componentFacet,
  defineFacet,
  domElementSpecFacet,
  type DOMElementSpecHint,
  type Editor,
  type ElementNode,
  type Facet,
  NODE_VIEW_FACET_NAME,
  type NodeKey,
  type Path,
  type Plugin,
  pluginElementType,
  type Precedence,
  provide,
  renderStaticFacet,
} from '../core';
import type { BlockProps } from '../core/contracts';
import type { WidgetHoleInfo } from '../dom/types';
import { blockViewPlugin, isBlockViewSpec } from './block-slots';
import { nativeWidgetHostHooks } from './content-hole';
import type { BlockViewSpec } from './contracts';
import { editableChromeAdapter } from './editable-chrome';
import type { EditorElementProps } from './element';
import { ensureConfiguredBridge } from './legacy-configured';
import {
  applyStaticFallback,
  clearStaticFallbackNodes,
} from './node-view-host-sync';
import { NativeHydrationSync } from './node-view-hydration';
import { nativeNodeViewHost } from './node-view-registry';
import { mountNodeViewComponent } from './node-view-render';
import {
  componentDomSpec,
  type NativeHydrationControllerLike,
  withViewFacetKind,
} from './plate-view-shared';
import type { WidgetComponentProps } from './widgets';

export { nativeNodeViewHost };

/** Readonly DOM attributes map passed to React node view components. */
export type ElementAttributes = Readonly<Record<string, unknown>>;
/** Hydration timing mode for a React node view component. */
export type NodeViewHydrateMode = 'eager' | 'interact' | 'viewport';
/** Resolved rendering tier for a compiled node view entry. */
export type ResolvedNodeViewTier = 'dom' | 'eager' | 'interact' | 'viewport';

/** Props passed to a custom React node view component. */
export interface NodeViewProps<T extends ElementNode = ElementNode> {
  readonly attributes: ElementAttributes;
  readonly children: ReactNode;
  readonly editor: Editor;
  readonly element: T;
  readonly node?: T;
  readonly nodeKey?: NodeKey;
  readonly nodeProps?: ElementAttributes;
  readonly path?: Path;
  readonly plugin?: any;
  readonly slots: EditorElementProps['slots'];
}

/** Viewport hydration and offscreen parking options for a node view. */
export interface NodeViewViewportOptions {
  readonly parkOffscreen?: boolean;
  readonly rootMargin?: string;
}

type NodeViewComponent<T extends ElementNode = ElementNode> =
  | ComponentType<NodeViewProps<T>>
  | ComponentType<
      Omit<NodeViewProps<T>, 'children'> & { readonly children?: ReactNode }
    >;

/** Configuration for a DOM, static, or progressive React node view. */
export interface NodeViewSpec<T extends ElementNode = ElementNode> {
  readonly component?: NodeViewComponent<T>;
  readonly eager?: boolean;
  readonly hydrate?: NodeViewHydrateMode;
  readonly isDirty?: (node: T, nodeKey: NodeKey) => boolean;
  readonly renderStatic?: (node: T, childrenHtml: string) => string;
  readonly spec?: (
    node: T,
    path: Path
  ) => DOMElementSpecHint | null | undefined;
  readonly type: string;
  readonly viewport?: NodeViewViewportOptions;
}

/** Controller managing viewport and interaction hydration for node views. */
export interface ProgressiveHydrationController extends NativeHydrationControllerLike {
  readonly hydrateKey: (key: NodeKey) => void;
  readonly isHydratedEntry: (
    key: NodeKey,
    entry: CompiledNodeViewEntry<any>
  ) => boolean;
}

/** Compiled node view entry stored in nodeViewFacet. */
export interface CompiledNodeViewEntry<T extends ElementNode = ElementNode> {
  readonly component?: NodeViewComponent<T>;
  readonly eager: boolean;
  readonly hydrate?: NodeViewHydrateMode;
  readonly isDirty?: (node: T, nodeKey: NodeKey) => boolean;
  readonly parkOffscreen: boolean;
  readonly renderStatic?: (node: T, childrenHtml: string) => string;
  readonly rootMargin: string;
  readonly spec?: (
    node: T,
    path: Path
  ) => DOMElementSpecHint | null | undefined;
  readonly tier: ResolvedNodeViewTier;
  readonly type: string;
  readonly widgetComponent?: ComponentType<WidgetComponentProps<T>>;
}

const isHoleHydrated = (
  ctrl: NativeHydrationControllerLike | null,
  entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>,
  hole: WidgetHoleInfo
) => {
  const entry = entries.get(hole.node.type);
  if (!entry || entry.tier === 'eager' || entry.tier === 'dom') return true;
  return ctrl ? ctrl.isHydrated(hole) : false;
};

/** Facet collecting compiled node view entries contributed by plugins. */
export const nodeViewFacet: Facet<
  CompiledNodeViewEntry<any>,
  ReadonlyMap<string, CompiledNodeViewEntry<any>>
> =
  /*#__PURE__*/
  withViewFacetKind(
    /*#__PURE__*/
    defineFacet<
      CompiledNodeViewEntry<any>,
      ReadonlyMap<string, CompiledNodeViewEntry<any>>
    >(
      NODE_VIEW_FACET_NAME,
      (entries) => new Map(entries.map((e) => [e.type, e]))
    ),
    (entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>, ctx, editor) => {
      if (!entries.size) return;
      let resolved = entries;
      if (editor) {
        const next = new Map(entries);
        let changed = false;
        for (const [t, entry] of entries) {
          const elType = pluginElementType(editor, t);
          if (elType && elType !== t && !next.has(elType)) {
            next.set(elType, entry);
            changed = true;
          }
        }
        if (changed) resolved = next;
      }
      const compMap = new Map<string, ComponentType<any>>();
      for (const [t, e] of resolved) {
        if (e.component) compMap.set(t, e.component);
      }
      const hasTableParts = ['tr', 'td', 'th', 'table-row', 'table-cell'].some(
        (k) => compMap.has(k)
      );
      for (const [t, e] of resolved) {
        const cfg = editor?.state.plugins.getFacet(componentFacet).get(t);
        const cfgSpec = cfg ? componentDomSpec(cfg) : null;
        if (cfgSpec && editor) {
          ctx.dom[t] = (n, p) => cfgSpec({ editor, element: n, path: p });
          continue;
        }
        if (e.spec) ctx.dom[t] = e.spec;
        else if (e.component && editor) {
          const dyn = componentDomSpec(e.component);
          if (dyn) {
            ctx.dom[t] = (n, p) => dyn({ editor, element: n, path: p });
            continue;
          }
        }
        if (e.component) {
          ctx.widgets.set(t, {
            component:
              t === 'table'
                ? mountNodeViewComponent(
                    e.component,
                    false,
                    false,
                    compMap,
                    Boolean(e.spec && !hasTableParts)
                  )
                : (e.widgetComponent ?? mountNodeViewComponent(e.component)),
            eager: e.tier === 'eager' || !e.spec,
            ...(e.renderStatic && { renderStatic: e.renderStatic }),
          });
        }
      }
      ctx.applyStatic = applyStaticFallback;
      ctx.clearStatic = clearStaticFallbackNodes;
      ctx.features.push({
        mount: () => () => {},
        mountOptions: {
          editableChrome: editableChromeAdapter,
          registry: nativeNodeViewHost,
        },
        name: 'nodeViewHost',
        optionsKey: 'default',
      });
      ctx.hooks = nativeWidgetHostHooks;
      ctx.registry = nativeNodeViewHost;
      ctx.hydration = {
        Sync: NativeHydrationSync,
        entries: resolved,
        isHoleHydrated,
      };
    }
  );

const isDevEnv = () => {
  try {
    return (
      typeof process === 'undefined' || process.env?.NODE_ENV !== 'production'
    );
  } catch {
    return true;
  }
};

/** Declares a unified Shell + DOMSlot Island (`BlockViewSpec`) or 3-tier native `NodeViewSpec` plugin. */
export function nodeView<TProps extends BlockProps = BlockProps>(
  view: BlockViewSpec<TProps>,
  options?: { readonly precedence?: Precedence }
): Plugin;
export function nodeView<T extends ElementNode = ElementNode>(
  view: NodeViewSpec<T>,
  options?: { readonly precedence?: Precedence }
): Plugin;
export function nodeView(
  view: BlockViewSpec<any> | NodeViewSpec<any>,
  options?: { readonly precedence?: Precedence }
): Plugin {
  if (isBlockViewSpec(view)) return blockViewPlugin(view, options);
  ensureConfiguredBridge();
  const {
    component,
    eager,
    hydrate,
    isDirty,
    renderStatic,
    spec,
    type,
    viewport,
  } = view;
  if (!type) throw new Error('nodeView() requires a non-empty element `type`.');
  if (!component && !spec) {
    throw new Error(
      `nodeView("${type}") requires at least a \`spec\` or a \`component\`.`
    );
  }
  if (eager === true && hydrate !== undefined && hydrate !== 'eager') {
    throw new Error(
      `nodeView("${type}") cannot combine \`eager: true\` with \`hydrate: "${hydrate}"\`.`
    );
  }
  if (
    component &&
    !spec &&
    !renderStatic &&
    eager !== true &&
    hydrate !== 'eager' &&
    isDevEnv()
  ) {
    throw new Error(
      `nodeView("${type}") with \`component\` requires \`spec\`, \`renderStatic\`, or \`eager: true\` so SSR never silently drops markup.`
    );
  }
  const tier: ResolvedNodeViewTier = !component
    ? 'dom'
    : eager === true || hydrate === 'eager'
      ? 'eager'
      : hydrate === 'interact'
        ? 'interact'
        : 'viewport';
  const out: Plugin[] = [
    provide(
      nodeViewFacet,
      Object.freeze({
        ...(component && {
          component,
          widgetComponent: mountNodeViewComponent<any>(component),
        }),
        eager: tier === 'eager',
        ...(hydrate !== undefined && { hydrate }),
        ...(isDirty && { isDirty }),
        parkOffscreen: viewport?.parkOffscreen === true,
        ...(renderStatic && { renderStatic }),
        rootMargin: viewport?.rootMargin ?? '200px 0px',
        ...(spec && { spec }),
        tier,
        type,
      }),
      options
    ),
  ];
  if (spec) {
    out.push(
      provide(domElementSpecFacet, { renderer: spec as any, type }, options)
    );
  }
  if (renderStatic) {
    out.push(
      provide(
        renderStaticFacet,
        { options: {}, render: renderStatic as any, type },
        options
      )
    );
  }
  return out.length === 1 ? out[0] : out;
}
