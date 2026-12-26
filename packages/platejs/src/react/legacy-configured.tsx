import {
  type ComponentType,
  createElement,
  type ReactElement,
  type ReactNode,
  Suspense,
  useContext,
  useLayoutEffect,
  useState,
} from 'react';

import {
  componentFacet,
  type Editor,
  type ElementNode,
  isElementNode,
  nodeKey,
  type Path,
  pathEquals,
  renderStaticFacet,
} from '../core';
import { getPluginStore, getPluginViewStore } from '../core/plugin-stores';
import { getOrInit, isFunction } from '../core/plugin-utils';
import { ATTR_NODE, ATTR_NODE_KEY } from '../dom/dom-tree';
import { ContentHole } from './content-hole';
import {
  buildNativeLeafSpecFn,
  hasReactMarks,
  MarkPortalsBody,
  readRenderAttrs,
} from './marks';
import {
  applyInjectNodeProps,
  collectNodeWrapperDescriptors,
  ElementProvider,
  isUnknownPreservedElement,
  isValidReactComponent,
  type NodeWrapperDescriptor,
  PlateViewRenderersContext,
  PortalContainerContext,
  PortalPlaceholderContext,
  PortalReadOnlyContext,
  type ResolvedViewProps,
  resolveNodePath,
} from './plate-view-shared';
import {
  type ConfiguredHostBridge,
  registerConfiguredBridge,
} from './widget-map';
import { WidgetErrorBoundary, wrapProviders } from './widget-portals';
import { getPluginInstance } from './widget-subscriptions';
import type { WidgetComponentProps } from './widgets';

const CACHE =
  /*#__PURE__*/
  new WeakMap<object, ComponentType<WidgetComponentProps<any>>>();
const DEFAULT_PATH: Path = [0];
const REACT_LAZY_TYPE =
  /*#__PURE__*/
  Symbol.for('react.lazy');

const mkSlots = (fn: () => ReactNode) => ({
  children: fn,
  contentBoundary: fn,
  contentRoot: fn,
  externalText: fn,
});

export const matchesWrapperDesc = (
  d: NodeWrapperDescriptor,
  editor: Editor,
  node: ElementNode,
  path: Path
): boolean => {
  try {
    return (
      !d.match ||
      Boolean(d.match({ editor, element: node, node, path, renderPath: path }))
    );
  } catch {
    return false;
  }
};

export const hasMatchingNodeWrapper = (
  editor: Editor,
  el: ElementNode,
  path: Path
): boolean =>
  (['wrapNode', 'wrapNodeChildren'] as const).some((slot) =>
    collectNodeWrapperDescriptors(editor, slot).some((d) => {
      const fn =
        slot === 'wrapNodeChildren' &&
        (d.component as { readonly domSpec?: (c: any) => unknown })?.domSpec;
      if (!isFunction(fn)) return matchesWrapperDesc(d, editor, el, path);
      try {
        return fn({ editor, element: el, path }) === null;
      } catch {
        return false;
      }
    })
  );

export const StableNodeWrapperProxy = ({
  impl,
  wrapperProps,
  ...extra
}: {
  readonly impl: (p: any) => ReactNode;
  readonly wrapperProps: Record<string, unknown>;
  readonly [key: string]: unknown;
}): ReactNode =>
  impl(
    Object.defineProperties(
      {},
      {
        ...Object.getOwnPropertyDescriptors(wrapperProps),
        ...Object.getOwnPropertyDescriptors(extra),
      }
    )
  );

function ConfiguredElementHost({
  Target,
  props: { contentDOM, editor, node, nodeKey: nk },
}: {
  readonly Target: ComponentType<any> | null;
  readonly props: WidgetComponentProps<any>;
}): ReactElement {
  const ro = useContext(PortalReadOnlyContext);
  const { root } = useContext(PlateViewRenderersContext);
  const [, bump] = useState(0);
  const path = resolveNodePath(editor, node, nk, root) ?? DEFAULT_PATH;
  const [tr] = useState(() => {
    let cur = path;
    let obs = false;
    return [
      () => cur,
      () => obs,
      () => {
        obs = true;
      },
      (p: Path) => {
        cur = p;
      },
    ] as const;
  });
  useLayoutEffect(() => {
    tr[3](path);
    return editor.subscribe(() => {
      const nx = tr[1]() ? resolveNodePath(editor, node, nk, root) : null;
      if (nx && !pathEquals(tr[0](), nx)) {
        tr[3](nx);
        bump((v) => v + 1);
      }
    });
  }, [editor, node, nk, path, root, tr]);
  const { plugins, schema } = editor.state;
  const isVoid = schema.isVoid(node.type);
  const isInline = schema.isInline(node.type);
  const attrs: Record<string, unknown> = {
    [ATTR_NODE]: 'element',
    [ATTR_NODE_KEY]: String(nk),
    ...(isInline && { 'data-editor-inline': true }),
    ...(isVoid && {
      contentEditable: false,
      suppressContentEditableWarning: true,
    }),
  };
  const base = {
    attributes: attrs,
    editor,
    element: node,
    node,
    nodeKey: nk,
    nodeProps: attrs,
  };
  const lp = <T extends Record<string, unknown>>(x: T) =>
    Object.defineProperty({ ...base, ...x }, 'path', {
      configurable: true,
      enumerable: true,
      get: () => {
        tr[2]();
        const cur = tr[0]();
        if (nodeKey(editor, cur, root) === nk) return cur;
        const next = resolveNodePath(editor, node, nk, root) ?? path;
        tr[3](next);
        return next;
      },
    });
  readRenderAttrs(plugins, node.type, { ...base, path }, attrs);
  applyInjectNodeProps(editor, node, path, attrs, ro);
  const rawHole =
    isVoid && isInline
      ? null
      : createElement(ContentHole, {
          contentDOM,
          nodeType: node.type,
          path,
          readOnly: ro,
          root,
        });
  const wrap = (
    slotName: 'wrapNode' | 'wrapNodeChildren',
    slots: Record<string, unknown>,
    inner: ReactNode
  ) =>
    collectNodeWrapperDescriptors(editor, slotName, ro).reduceRight(
      (out, d, i) => {
        if (!matchesWrapperDesc(d, editor, node, path)) return out;
        const wp = lp({
          children: out,
          plugin: getPluginInstance(editor, d.pluginKey),
          renderPath: path,
          slots,
        });
        const key = `${slotName}-${d.pluginKey}-${i}`;
        if (!d.isFactory || !isFunction(d.component)) {
          return createElement(d.component, { ...wp, key });
        }
        const res = (d.component as (p: any) => unknown)(wp);
        return isFunction(res)
          ? createElement(
              StableNodeWrapperProxy,
              { impl: res as (p: any) => ReactNode, key, wrapperProps: wp },
              out
            )
          : (res as ReactNode) || out;
      },
      inner
    );
  const content = isVoid
    ? rawHole
    : wrap(
        'wrapNodeChildren',
        mkSlots(() => rawHole),
        rawHole
      );
  const slots = mkSlots(() => content);
  const body = Target
    ? createElement(
        Target,
        lp({
          children: content,
          plugin: getPluginInstance(editor, node.type),
          slots,
        })
      )
    : createElement(
        'div',
        { ...attrs, style: { display: 'contents', ...(attrs.style as any) } },
        content
      );
  return createElement(
    ElementProvider,
    {
      value: {
        element: node,
        nodeKey: nk,
        path,
        ...(root !== undefined && { root }),
      },
    },
    wrap('wrapNode', slots, body)
  );
}

const adapt = (Target: ComponentType<any>) =>
  getOrInit(
    CACHE,
    Target as object,
    () => (props: WidgetComponentProps<any>) =>
      createElement(ConfiguredElementHost, { Target, props })
  );

const BRIDGE: ConfiguredHostBridge = {
  WrapWidget: (props) =>
    createElement(ConfiguredElementHost, { Target: null, props }),
  attachMarks(kit, editor, ensure) {
    if (!hasReactMarks(kit)) return;
    const ctx = ensure();
    const prev = ctx.leaf;
    ctx.leaf = buildNativeLeafSpecFn(editor, () => prev);
    ctx.portals.push((p) =>
      createElement(MarkPortalsBody, { ...p, key: 'cm' })
    );
  },
  compile(base, kit, schema, registry, widgets, components) {
    const statics = kit.getFacet(renderStaticFacet);
    const configured = kit.getFacet(componentFacet);
    if (!statics.size && !configured.size && !components && !widgets) {
      return null;
    }
    const merged = new Map(base);
    if (registry) {
      registry.mergeComponentsIntoWidgetMap(kit, schema, merged, components);
    } else {
      const bind = (t: string, c: ComponentType<any>) =>
        merged.set(t, {
          component: adapt(c),
          eager: true,
          renderStatic: merged.get(t)?.renderStatic,
        });
      for (const [t, raw] of configured) {
        if (schema.nodes.has(t) && isValidReactComponent(raw)) bind(t, raw);
      }
      for (const [t, c] of Object.entries(components ?? {})) bind(t, c);
    }
    for (const [t, w] of Object.entries(widgets ?? {})) {
      const p = merged.get(t);
      merged.set(t, {
        component: w,
        eager: p?.eager ?? true,
        renderStatic: p?.renderStatic,
      });
    }
    for (const [t, cfg] of statics.size ? merged : []) {
      const st = cfg.renderStatic ? undefined : statics.get(t);
      if (!st) continue;
      const opts =
        st.options && Object.keys(st.options).length
          ? st.options
          : kit.pluginOptions.get(t);
      merged.set(t, { ...cfg, renderStatic: (n, h) => st.render(n, h, opts) });
    }
    return merged;
  },
  hasDynamic: (editor, { hasPh, hasWrap, props: p }) =>
    Boolean(
      p.components?.['*'] ||
      p.registry?.hasDynamicDomSpecRegistryComponent(editor.state.plugins) ||
      hasPh ||
      hasWrap
    ),
  portal(hole, { comp: C, deco, editor, env, gen, idx, ownsPh, ph, reg, ro }) {
    const [Deco, chrome] = [env[2], env[4]];
    let node: ReactNode =
      deco && Deco
        ? createElement(Deco, {
            WidgetComponent: C,
            blockDeco: deco,
            blockIndex: idx ?? 0,
            editor,
            hole,
            readOnly: ro,
            redrawGen: gen,
          })
        : createElement(C, {
            contentDOM: hole.contentDOM,
            editor,
            node: hole.node,
            nodeKey: hole.key,
          });
    if (ph && !ownsPh && chrome?.[8]) {
      node = createElement(
        chrome[8],
        { ...ph, renderPlaceholder: ph.renderPlaceholder ?? chrome[2] },
        node
      );
    }
    if (
      reg ||
      ph !== undefined ||
      (C as { $$typeof?: symbol } | null)?.$$typeof === REACT_LAZY_TYPE
    ) {
      node = createElement(Suspense, { fallback: null }, node);
    }
    return wrapProviders(
      [
        (reg || deco !== undefined) && [
          PortalContainerContext.Provider,
          hole.container,
        ],
        ownsPh && ph !== undefined && [PortalPlaceholderContext.Provider, ph],
      ],
      createElement(WidgetErrorBoundary, null, node)
    );
  },
  preds(editor, root, getMap, getOpts, isFast) {
    const unk = (el: ElementNode, p: ResolvedViewProps) =>
      Boolean(p.unknownWidget) && isUnknownPreservedElement(editor, el);
    return {
      hasWidgetComponent: (el) => {
        const c = getMap().get(el.type);
        if (c) return c.eager !== false;
        if (isFast?.()) return false;
        const { hasPh, hasWrap, props: p } = getOpts();
        return Boolean(
          p.components?.['*'] ||
          hasPh ||
          hasWrap ||
          unk(el, p) ||
          p.registry?.hasRegistryComponent(editor, el, Boolean(p.unknownWidget))
        );
      },
      isWidgetElement: (el, path = [0]) => {
        const m = getMap();
        const { decos, hasPh, hasWrap, props: p } = getOpts();
        const reg = p.registry;
        if (isFast?.()) return m.has(el.type) && !reg;
        const w = Boolean(p.components?.['*']);
        const be = p.domSpec?.element;
        const rr = reg?.isRegistryHole(
          editor,
          el,
          path,
          root,
          m.has('table') || w,
          Boolean(p.unknownWidget),
          hasWrap,
          p.tableView ?? reg.tableView
        );
        return (
          rr !== 'skip' &&
          Boolean(
            rr ||
            (!reg && hasWrap && hasMatchingNodeWrapper(editor, el, path)) ||
            m.has(el.type) ||
            unk(el, p) ||
            (w && be?.(el, path) == null) ||
            (path.length === 1 && decos?.has(path[0])) ||
            (hasPh &&
              path.length === 1 &&
              !path[0] &&
              !be &&
              p.editableChrome?.[3]?.(editor, root) &&
              !el.children.some(isElementNode))
          )
        );
      },
      renderWidgetStatic: (el, html) =>
        getMap().get(el.type)?.renderStatic?.(el, html),
    };
  },
  subscribeWrappers(editor, onCleanup, flush) {
    const seen = new Set<string>();
    let busy = 0;
    const run = () => {
      if (busy) return;
      busy = 1;
      try {
        flush();
      } finally {
        busy = 0;
      }
    };
    for (const slot of ['wrapNode', 'wrapNodeChildren'] as const) {
      for (const { pluginKey: k } of collectNodeWrapperDescriptors(
        editor,
        slot
      )) {
        if (seen.has(k)) continue;
        seen.add(k);
        onCleanup(getPluginStore(editor, k).subscribe(run));
        onCleanup(getPluginViewStore(editor, k).subscribe(run));
      }
    }
  },
};

let wired = false;
export function ensureConfiguredBridge(): void {
  if (!wired) {
    wired = true;
    registerConfiguredBridge(BRIDGE);
  }
}
