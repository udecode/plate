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
import type { WidgetHoleHooks, WidgetHoleInfo } from '../dom/types';
import { nativeWidgetHostHooks } from './content-hole';
import { editableChromeAdapter } from './editable-chrome';
import type { EditorElementProps } from './element';
import {
  applyStaticFallback,
  clearStaticFallbackNodes,
} from './node-view-host-sync';
import {
  createHydrationController,
  NativeHydrationSync,
} from './node-view-hydration';
import { nativeNodeViewHost } from './node-view-registry';
import { mountNodeViewComponent } from './node-view-render';
import {
  componentDomSpec,
  type NativeHydrationControllerLike,
  type NativeViewFacetCtx,
  VIEW_FACET_KIND,
} from './plate-view-shared';
import type { WidgetComponentProps } from './widgets';

export { nativeNodeViewHost };

/** HTML attributes spread onto the root element of a React `nodeView` component. */
export type ElementAttributes = Readonly<Record<string, unknown>>;

/** Props received by a React component registered via `nodeView(...)`, aligned with `EditorElementProps`. */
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

/** Progressive hydration strategy for a React `nodeView` component. */
export type NodeViewHydrateMode = 'eager' | 'interact' | 'viewport';

/** Viewport hydration and off-screen parking options for `hydrate: 'viewport'`. */
export interface NodeViewViewportOptions {
  /** Park (unmount) off-screen idle portals when not focused, selected, composing, or dirty. */
  readonly parkOffscreen?: boolean;
  /** `IntersectionObserver` rootMargin (defaults to `'200px 0px'`). */
  readonly rootMargin?: string;
}

type NodeViewComponent<T extends ElementNode = ElementNode> =
  | ComponentType<NodeViewProps<T>>
  | ComponentType<
      Omit<NodeViewProps<T>, 'children'> & { readonly children?: ReactNode }
    >;

/** Declarative 3-tier node view contract (`spec`-only, progressive `hydrate: 'viewport' | 'interact'`, or `hydrate: 'eager'`). */
export interface NodeViewSpec<T extends ElementNode = ElementNode> {
  readonly component?: NodeViewComponent<T>;
  /** Thin shorthand for `hydrate: 'eager'`. Prefer `hydrate: 'eager'` for new code. */
  readonly eager?: boolean;
  /**
   * Canonical hydration tier when `component` is provided (`'viewport' | 'interact' | 'eager'`).
   * Defaults to `'viewport'` when omitted and `eager` is not `true`.
   */
  readonly hydrate?: NodeViewHydrateMode;
  /** Optional predicate preventing off-screen parking while the node holds unsaved local state. */
  readonly isDirty?: (node: T, nodeKey: NodeKey) => boolean;
  readonly renderStatic?: (node: T, childrenHtml: string) => string;
  readonly spec?: (
    node: T,
    path: Path
  ) => DOMElementSpecHint | null | undefined;
  readonly type: string;
  readonly viewport?: NodeViewViewportOptions;
}

/** Resolved hydration tier for a compiled node view entry. */
export type ResolvedNodeViewTier = 'dom' | 'eager' | 'interact' | 'viewport';

/** Runtime controller coordinating progressive viewport/interaction hydration for `nodeView` portals. */
export interface ProgressiveHydrationController extends NativeHydrationControllerLike {
  readonly hydrateKey: (key: NodeKey) => void;
  readonly isHydratedEntry: (
    key: NodeKey,
    entry: CompiledNodeViewEntry<any>
  ) => boolean;
}

interface NodeViewRuntime {
  readonly applyStaticFallback: NonNullable<
    WidgetHoleHooks['applyStaticFallback']
  >;
  readonly compileFacetEntries: (
    entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>,
    dom: Record<string, (n: any, p: Path) => any>,
    widgetConfigs: Map<
      string,
      {
        readonly component: ComponentType<any>;
        readonly eager?: boolean;
        readonly renderStatic?: (node: any, html: string) => string;
      }
    >,
    editor?: Editor
  ) => void;
  readonly createHydrationController: typeof createHydrationController;
  readonly hostHooks: Partial<WidgetHoleHooks>;
  readonly isHoleHydrated: (
    ctrl: NativeHydrationControllerLike | null,
    entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>,
    hole: WidgetHoleInfo
  ) => boolean;
}

/** Compiled node view entry stored inside `nodeViewFacet`. */
export interface CompiledNodeViewEntry<T extends ElementNode = ElementNode> {
  readonly component?: NodeViewComponent<T>;
  readonly eager: boolean;
  readonly hydrate?: NodeViewHydrateMode;
  readonly isDirty?: (node: T, nodeKey: NodeKey) => boolean;
  readonly parkOffscreen: boolean;
  readonly renderStatic?: (node: T, childrenHtml: string) => string;
  readonly rootMargin: string;
  readonly runtime: NodeViewRuntime;
  readonly spec?: (
    node: T,
    path: Path
  ) => DOMElementSpecHint | null | undefined;
  readonly tier: ResolvedNodeViewTier;
  readonly type: string;
  readonly widgetComponent?: ComponentType<WidgetComponentProps<T>>;
}

const baseNodeViewFacet =
  /*#__PURE__*/
  defineFacet<
    CompiledNodeViewEntry<any>,
    ReadonlyMap<string, CompiledNodeViewEntry<any>>
  >(
    NODE_VIEW_FACET_NAME,
    (entries) => new Map(entries.map((e) => [e.type, e]))
  );

/** AX-W3 facet collecting `nodeView(...)` declarations keyed by element type. */
export const nodeViewFacet: Facet<
  CompiledNodeViewEntry<any>,
  ReadonlyMap<string, CompiledNodeViewEntry<any>>
> =
  /*#__PURE__*/
  Object.freeze({
    ...baseNodeViewFacet,
    [VIEW_FACET_KIND]: (
      entries: ReadonlyMap<string, CompiledNodeViewEntry<any>>,
      ctx: NativeViewFacetCtx,
      editor?: Editor
    ) => {
      const rt = entries.values().next().value?.runtime;
      if (!rt) return;
      let resolvedEntries = entries;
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
        if (changed) resolvedEntries = next;
      }
      rt.compileFacetEntries(resolvedEntries, ctx.dom, ctx.widgets, editor);
      ctx.applyStatic = rt.applyStaticFallback;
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
      ctx.hooks = rt.hostHooks;
      ctx.registry = nativeNodeViewHost;
      ctx.hydration = {
        Sync: NativeHydrationSync,
        entries: resolvedEntries,
        isHoleHydrated: rt.isHoleHydrated,
      };
    },
  });

const NATIVE_NODE_VIEW_RUNTIME: NodeViewRuntime = {
  applyStaticFallback,
  compileFacetEntries: (entries, dom, widgetConfigs, editor) => {
    const compMap = new Map<string, ComponentType<any>>();
    for (const [t, entry] of entries) {
      if (entry.component) compMap.set(t, entry.component);
    }
    const hasTablePartComps = [
      'tr',
      'td',
      'th',
      'table-row',
      'table-cell',
    ].some((k) => compMap.has(k));
    for (const [t, entry] of entries) {
      const cfgComp = editor?.state.plugins.getFacet(componentFacet).get(t);
      const cfgDomSpec = cfgComp ? componentDomSpec(cfgComp) : null;
      if (cfgDomSpec && editor) {
        dom[t] = (n, p) => cfgDomSpec({ editor, element: n, path: p });
        continue;
      }
      if (entry.spec) dom[t] = entry.spec;
      else if (entry.component) {
        const dynSpec = componentDomSpec(entry.component);
        if (dynSpec && editor) {
          dom[t] = (n, p) => dynSpec({ editor, element: n, path: p });
          continue;
        }
      }
      if (entry.component) {
        widgetConfigs.set(t, {
          component:
            t === 'table'
              ? mountNodeViewComponent(
                  entry.component,
                  false,
                  false,
                  compMap,
                  Boolean(entry.spec && !hasTablePartComps)
                )
              : (entry.widgetComponent ??
                mountNodeViewComponent(entry.component)),
          eager: entry.tier === 'eager' || !entry.spec,
          ...(entry.renderStatic ? { renderStatic: entry.renderStatic } : {}),
        });
      }
    }
  },
  createHydrationController,
  hostHooks: nativeWidgetHostHooks,
  isHoleHydrated: (ctrl, entries, hole) => {
    const entry = entries.get(hole.node.type);
    if (!entry || entry.tier === 'eager' || entry.tier === 'dom') return true;
    return ctrl ? ctrl.isHydrated(hole) : false;
  },
};

const isDevEnv = () => {
  try {
    return (
      typeof process === 'undefined' || process.env?.NODE_ENV !== 'production'
    );
  } catch {
    return true;
  }
};

/** Declares a 3-tier native node view extension via `nodeViewFacet`. */
export function nodeView<T extends ElementNode = ElementNode>(
  view: NodeViewSpec<T>,
  options?: { readonly precedence?: Precedence }
): Plugin {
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
          widgetComponent: mountNodeViewComponent<T>(component),
        }),
        eager: tier === 'eager',
        ...(hydrate !== undefined && { hydrate }),
        ...(isDirty && { isDirty }),
        parkOffscreen: viewport?.parkOffscreen === true,
        ...(renderStatic && { renderStatic }),
        rootMargin: viewport?.rootMargin ?? '200px 0px',
        runtime: NATIVE_NODE_VIEW_RUNTIME,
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
