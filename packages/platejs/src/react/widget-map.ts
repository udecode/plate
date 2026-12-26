import {
  type ComponentType,
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { jsx } from 'react/jsx-runtime';

import { renderViewMarkup } from '#react-markup-source';

import {
  childrenGet,
  type CompiledPlugins,
  type CompiledSchema,
  componentFacet,
  type Descendant,
  type Editor,
  editOnlyFacet,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  nodeGet,
  nodeKey,
  nodesPath,
  type Path,
  pathEquals,
  renderStaticFacet,
} from '../core';
import { isSafeObjectKey } from '../core/clone';
import { editOnly } from '../core/edit-only';
import { getPluginStore, getPluginViewStore } from '../core/plugin-stores';
import { getOrInit, isFunction, isObj, isString } from '../core/plugin-utils';
import {
  forEachInjectProp,
  isUnsafeReactAttr,
  mergeClassName,
  sanitizeReactStyle,
  sanitizeUrlAttrValue,
} from '../core/render-spec';
import type { DOMSpec } from '../dom';
import {
  ATTR_CE,
  ATTR_NODE,
  ATTR_NODE_KEY,
  ATTR_WIDGET_CONTENT,
  ATTR_WIDGET_KEY,
  ATTR_WIDGET_PORTAL,
  getAttr,
  hasAttr,
  isIdleEl,
} from '../dom/dom-tree';
import { writeDOMSelectionPoints } from '../dom/selection-writes';
import {
  assignRef,
  clearWidgetContentDOMLogicalParent,
  collectNodeWrapperDescriptors,
  ElementProvider,
  hasAnyNodeWrappers,
  isUnknownPreservedElement,
  isValidReactComponent,
  linkWidgetContentDOM,
  type MarkHostStoreLike,
  type NodeWrapperDescriptor,
  type PlateViewProps,
  PlateViewRenderersContext,
  PortalReadOnlyContext,
  type ResolvedViewProps,
  resolveNodePath,
} from './plate-view-shared';
import { reactRenderFacet } from './react-facets';
import { isReactOwnedDomNode } from './widget-host';
import {
  type BoundWidgetConfig,
  getBoundWidgetMap,
  type WidgetComponentProps,
} from './widgets';

export function shallowEqualObj(
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined,
  skip?: string,
  skip2?: string
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ks = Object.keys(a);
  return (
    ks.length === Object.keys(b).length &&
    ks.every(
      (k) =>
        k === skip ||
        k === skip2 ||
        (Object.hasOwn(b, k) && Object.is(a[k], b[k]))
    )
  );
}

const WIDGET_CACHE =
  /*#__PURE__*/
  new WeakMap<object, ComponentType<WidgetComponentProps<any>>>();
const DEFAULT_PATH: Path = [0];
const WRAP_SLOTS = ['wrapNode', 'wrapNodeChildren'] as const;

type LogicalHost = HTMLElement & {
  __edLogicalParent?: HTMLElement | null;
  __edWidgetContent?: HTMLElement | null;
};

const moveWithSel = (p: Node, el: HTMLElement, before?: ChildNode | null) => {
  const doc = el.ownerDocument;
  const s = doc.getSelection?.();
  const sv =
    s?.rangeCount &&
    s.anchorNode &&
    s.focusNode &&
    (el.contains(s.anchorNode) || el.contains(s.focusNode))
      ? ([s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset] as const)
      : null;
  if (before?.parentNode === p) before.before(el);
  else if (el.parentNode !== p) p.appendChild(el);
  if (sv && s && sv[0].isConnected && sv[2].isConnected) {
    const a = doc.activeElement;
    if (isIdleEl(a, doc) || a?.contains(sv[0]) || (a && el.contains(a))) {
      writeDOMSelectionPoints(s, sv[0], sv[1], sv[2], sv[3], {
        collapseWhenEqual: true,
        doc,
      });
    }
  }
};

function mountHole(
  h: HTMLSpanElement,
  dom: HTMLElement | null,
  readOnly?: boolean
): (() => void) | undefined {
  const t: LogicalHost | null = dom;
  if (!t || t.contains(h)) return undefined;
  const prevParent = t.parentNode;
  const prevNext = t.nextSibling;
  const portal = h.closest<HTMLElement>(`[${ATTR_WIDGET_PORTAL}="true"]`);
  const w =
    getAttr(t, ATTR_WIDGET_CONTENT) === 'true'
      ? (t.__edLogicalParent ??
        t.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`) ??
        portal?.parentElement)
      : null;
  if (w && hasAttr(w, ATTR_WIDGET_KEY)) linkWidgetContentDOM(t, w);
  if (hasAttr(t, 'data-editor-spacer') && !t.style.height) {
    t.style.cssText =
      'height:0;overflow:hidden;font-size:0;caret-color:transparent;color:transparent;pointer-events:none';
  }
  moveWithSel(h, t);
  if (portal || w) {
    if (readOnly) t.removeAttribute(ATTR_CE);
    else {
      const lim = portal ?? h;
      for (
        let c = t.parentElement;
        c && c !== lim.parentElement;
        c = c.parentElement
      ) {
        if (
          hasAttr(c, 'data-editor-root') ||
          getAttr(c, 'data-editor-void') === 'true'
        ) {
          break;
        }
        if (getAttr(c, ATTR_CE) === 'false') {
          c.removeAttribute(ATTR_CE);
          for (const ch of c.children) {
            if (ch !== t && !ch.contains(t) && !hasAttr(ch, ATTR_CE)) {
              ch.setAttribute(ATTR_CE, 'false');
            }
          }
        }
        if (c === lim) break;
      }
    }
  }
  return () => {
    if (t.parentNode !== h || !prevParent || prevParent === h) return;
    if (w) clearWidgetContentDOMLogicalParent(t, w);
    moveWithSel(prevParent, t, prevNext);
  };
}

function ConfiguredContentHole({
  dom,
  readOnly,
}: {
  readonly dom: HTMLElement | null;
  readonly readOnly?: boolean;
}): ReactElement {
  const ref = useCallback(
    (h: HTMLSpanElement | null) =>
      h ? mountHole(h, dom, readOnly) : undefined,
    [dom, readOnly]
  );
  return createElement('span', {
    'data-editor-content-host': 'true',
    ref,
    style: { display: 'contents' },
  });
}

const createPathTracker = (init: Path) => {
  let cur = init;
  let obs = 0;
  return {
    r: (
      ed: Editor,
      n: ElementNode,
      nk: NodeKey,
      r: string | undefined,
      fb: Path
    ) => {
      obs = 1;
      return nodeKey(ed, cur, r) === nk
        ? cur
        : (cur = resolveNodePath(ed, n, nk, r) ?? fb);
    },
    s: (
      ed: Editor,
      n: ElementNode,
      nk: NodeKey,
      r: string | undefined,
      np: Path,
      cb: () => void
    ) => {
      cur = np;
      return ed.subscribe(() => {
        const nx = obs ? resolveNodePath(ed, n, nk, r) : null;
        if (nx && !pathEquals(cur, nx)) {
          cur = nx;
          cb();
        }
      });
    },
  };
};

type AnyRef = ((node: unknown) => (() => void) | void) | { current: unknown };
const REF_CACHE =
  /*#__PURE__*/
  new WeakMap<object, WeakMap<object, AnyRef>>();
const isRef = (v: unknown): v is AnyRef =>
  isFunction(v) || (isObj(v) && 'current' in v);
const composeRefs = (a: AnyRef, b: AnyRef) =>
  getOrInit(
    getOrInit(REF_CACHE, a, () => new WeakMap()),
    b,
    () => (n: unknown) => {
      const ra = assignRef(a, n);
      const rb = assignRef(b, n);
      return isFunction(ra) || isFunction(rb)
        ? () => {
            for (const [r, c] of [
              [b, rb],
              [a, ra],
            ] as const) {
              if (isFunction(c)) c();
              else assignRef(r, null);
            }
          }
        : undefined;
    }
  );

const mergeAttr = (t: Record<string, unknown>, k: string, v: unknown): void => {
  if (v === undefined) return;
  const lower = k.toLowerCase();
  if (
    !isSafeObjectKey(lower) ||
    lower === 'dangerouslysetinnerhtml' ||
    lower === 'srcdoc' ||
    (lower.startsWith('on') && !isFunction(v))
  ) {
    return;
  }
  if (k === 'className' && isString(v)) {
    t.className = mergeClassName(isString(t.className) ? t.className : '', v);
  } else if (k === 'style' && isObj(v) && !Array.isArray(v)) {
    const safe = sanitizeReactStyle(v);
    if (Object.keys(safe).length) {
      t.style = isObj(t.style) ? { ...t.style, ...safe } : safe;
    }
  } else if (k === 'ref') {
    if (isRef(v)) t.ref = isRef(t.ref) ? composeRefs(t.ref, v) : v;
  } else if (isString(v)) {
    const safe = sanitizeUrlAttrValue(lower, v);
    if (safe !== null) t[k] = safe;
  } else t[k] = v;
};

export const mergeNodeAttrs = (
  t: Record<string, unknown>,
  extra: unknown
): void => {
  if (isObj(extra)) {
    for (const [k, v] of Object.entries(extra)) mergeAttr(t, k, v);
  }
};

const pluginInfo = (editor: Editor, key: string) => {
  const { plugins } = editor.state;
  if (!plugins.pluginKeys.has(key)) return undefined;
  const store = getPluginStore(editor, key);
  return {
    key,
    options: plugins.pluginOptions.get(key) ?? {},
    state: store,
    store,
    viewStore: getPluginViewStore(editor, key),
  };
};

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
  WRAP_SLOTS.some((slot) =>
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

export function StableNodeWrapperProxy({
  impl,
  wrapperProps,
  ...extra
}: {
  readonly impl: (p: any) => ReactNode;
  readonly wrapperProps: Record<string, unknown>;
  readonly [key: string]: unknown;
}): ReactNode {
  return impl(
    Object.defineProperties(
      {},
      {
        ...Object.getOwnPropertyDescriptors(wrapperProps),
        ...Object.getOwnPropertyDescriptors(extra),
      }
    )
  );
}

export const readRenderAttrs = (
  plugins: CompiledPlugins,
  key: string,
  ctx: Record<string, unknown>,
  target: Record<string, unknown>,
  ro = false
): void => {
  const eo = eoOf(plugins, ro);
  for (const re of plugins.getFacet(reactRenderFacet)) {
    if (
      (re.type === key || re.pluginKey === key) &&
      !(eo && editOnly(eo, re.pluginKey, 'render'))
    ) {
      const raw = re.render?.attributes;
      mergeNodeAttrs(target, isFunction(raw) ? raw(ctx) : raw);
    }
  }
};

const makeSlots = (fn: () => ReactNode) => ({
  children: fn,
  contentBoundary: fn,
  contentRoot: fn,
  externalText: fn,
});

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
  const [pt] = useState(() => createPathTracker(path));
  useLayoutEffect(
    () => pt.s(editor, node, nk, root, path, () => bump((v) => v + 1)),
    [editor, node, nk, path, pt, root]
  );
  const readPath = () => pt.r(editor, node, nk, root, path);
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
  const liveProps = <T extends Record<string, unknown>>(
    extra: T
  ): typeof base & { path: Path } & T =>
    Object.defineProperty({ ...base, ...extra }, 'path', {
      configurable: true,
      enumerable: true,
      get: readPath,
    }) as typeof base & { path: Path } & T;
  const wrapWith = (
    slotName: 'wrapNode' | 'wrapNodeChildren',
    slots: Readonly<Record<string, unknown>>,
    inner: ReactNode
  ): ReactNode => {
    const descs = collectNodeWrapperDescriptors(editor, slotName, ro);
    let out = inner;
    for (let i = descs.length - 1; i >= 0; i -= 1) {
      const d = descs[i];
      if (!matchesWrapperDesc(d, editor, node, path)) continue;
      const Comp = d.component;
      const k = `${slotName}-${d.pluginKey}-${i}`;
      const wp = liveProps({
        children: out,
        plugin: pluginInfo(editor, d.pluginKey),
        renderPath: path,
        slots,
      });
      if (d.isFactory && isFunction(Comp)) {
        const res = (Comp as (p: any) => unknown)(wp);
        out = isFunction(res)
          ? jsx(
              StableNodeWrapperProxy,
              {
                children: out,
                impl: res as (p: any) => ReactNode,
                wrapperProps: wp,
              },
              k
            )
          : isValidElement(res)
            ? res
            : out;
      } else out = jsx(Comp, wp, k);
    }
    return out;
  };
  readRenderAttrs(plugins, node.type, { ...base, path }, attrs);
  forEachInjectProp(
    plugins,
    schema,
    node,
    path,
    true,
    ro,
    editor,
    () => attrs,
    (k, v) => {
      if (!isUnsafeReactAttr(k)) mergeAttr(attrs, k, v);
    }
  );
  const rawHole =
    isVoid && isInline
      ? null
      : createElement(ConfiguredContentHole, { dom: contentDOM, readOnly: ro });
  const content = isVoid
    ? rawHole
    : wrapWith(
        'wrapNodeChildren',
        makeSlots(() => rawHole),
        rawHole
      );
  const slots = makeSlots(() => content);
  const body = Target
    ? jsx(
        Target,
        liveProps({
          children: content,
          plugin: pluginInfo(editor, node.type),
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
    wrapWith('wrapNode', slots, body)
  );
}

export function ConfiguredWrapWidget(
  props: WidgetComponentProps<any>
): ReactElement {
  return createElement(ConfiguredElementHost, { Target: null, props });
}

const adaptConfigured = (Target: ComponentType<any>) =>
  getOrInit(
    WIDGET_CACHE,
    Target as object,
    () =>
      function ConfiguredElementWidget(props: WidgetComponentProps<any>) {
        return createElement(ConfiguredElementHost, { Target, props });
      }
  );

export function subscribeConfiguredWrappers(
  editor: Editor,
  onCleanup: (fn: () => void) => void,
  flush: () => void
): void {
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
  for (const slot of WRAP_SLOTS) {
    for (const { pluginKey: k } of collectNodeWrapperDescriptors(
      editor,
      slot
    )) {
      if (seen.has(k)) continue;
      seen.add(k);
      for (const get of [getPluginStore, getPluginViewStore]) {
        onCleanup(get(editor, k).subscribe(run));
      }
    }
  }
}

const eoOf = (plugins: CompiledPlugins, ro: boolean) =>
  ro ? plugins.getFacet(editOnlyFacet) : undefined;

export function attachConfiguredMarks(
  kit: CompiledPlugins,
  editor: Editor,
  ensure: () => import('./plate-view-shared').NativeViewFacetCtx
): void {
  const { nodes } = editor.state.schema;
  const marks: Array<readonly [string, ComponentType<any> | null, unknown?]> =
    [];
  for (const [k, raw] of kit.getFacet(componentFacet)) {
    if (!nodes.has(k) && isValidReactComponent(raw)) marks.push([k, raw]);
  }
  for (const r of kit.getFacet(reactRenderFacet)) {
    const fn = r.render?.mark?.leafAttributes ?? r.render?.mark?.textAttributes;
    if (fn) marks.push([r.pluginKey, null, fn]);
  }
  if (!marks.length) return;
  const ctx = ensure();
  const prevLeaf = ctx.leaf;
  ctx.leaf = (lm, leaf, path) => {
    const base = prevLeaf?.(lm, leaf, path);
    const eo = eoOf(editor.state.plugins, editor.state.readOnly);
    return marks.some(([k]) => activeMark(leaf, eo, k))
      ? { ...base, placement: 'custom-leaf', textKey: nodeKey(editor, leaf) }
      : (base ?? {});
  };
  ctx.portals.push((p) =>
    createElement(ConfiguredMarkPortals, { ...p, key: 'cm', marks })
  );
}

const activeMark = (
  leaf: Record<string, unknown>,
  eo: ReadonlyMap<string, any> | undefined,
  k: string
) => leaf[k] != null && leaf[k] !== false && !(eo && editOnly(eo, k, 'render'));

export const findLeafDom = (host: HTMLElement): HTMLElement | null => {
  for (const list of [
    host.querySelectorAll('[data-editor-leaf],[data-editor-zero-width]'),
    host.children,
  ]) {
    for (const el of list) {
      if (el instanceof HTMLElement && !isReactOwnedDomNode(el)) return el;
    }
  }
  return null;
};

function ConfiguredMarkPortals({
  editor,
  markHostStore,
  marks,
  readOnly,
  root,
}: {
  readonly editor: Editor;
  readonly markHostStore: MarkHostStoreLike;
  readonly marks: ReadonlyArray<
    readonly [string, ComponentType<any> | null, unknown?]
  >;
  readonly readOnly: boolean;
  readonly root?: string;
}): ReactNode {
  const { hosts } = useSyncExternalStore(
    markHostStore.subscribe,
    markHostStore.getSnapshot,
    markHostStore.getSnapshot
  );
  if (!hosts.length) return null;
  const { plugins } = editor.state;
  const eo = eoOf(plugins, readOnly);
  return hosts.map((host) => {
    const key = host.dataset.editorNodeKey;
    const path = key ? nodesPath(editor, key, root) : null;
    const cur = path?.length ? nodeGet(editor, path, root) : null;
    if (!cur || !isTextNode(cur) || !path || !key) return null;
    const dom = findLeafDom(host);
    if (!dom) return null;
    let child: ReactNode = createElement(ConfiguredContentHole, {
      dom,
      readOnly,
    });
    let hit = false;
    const sa: Record<string, unknown> = {};
    for (const [k, Comp, fn] of marks) {
      if (!activeMark(cur, eo, k)) continue;
      hit = true;
      const m = { editor, leaf: cur, path, text: cur };
      if (Comp) {
        const attrs: Record<string, unknown> = {};
        readRenderAttrs(plugins, k, m, attrs);
        child = createElement(
          Comp,
          { attributes: attrs, ...m, key: k, nodeProps: attrs, value: cur[k] },
          child
        );
      } else {
        mergeNodeAttrs(sa, isFunction(fn) ? fn({ ...m, attributes: sa }) : fn);
      }
    }
    if (Object.keys(sa).length) child = createElement('span', sa, child);
    return hit ? createPortal(child, host, key) : null;
  });
}

export function compileWidgetMap(
  kit: CompiledPlugins,
  schema: CompiledSchema,
  registry: ResolvedViewProps['registry'],
  widgets: PlateViewProps['widgets'],
  components: ResolvedViewProps['components'],
  widgetConfigs?: ResolvedViewProps['widgetConfigs']
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  const kitMap = getBoundWidgetMap(kit);
  const statics = kit.getFacet(renderStaticFacet);
  const configured = kit.getFacet(componentFacet);
  const entries = widgets ? Object.entries(widgets) : [];
  if (
    !entries.length &&
    !widgetConfigs?.size &&
    !statics.size &&
    !configured.size &&
    !components
  ) {
    return kitMap;
  }
  const merged = new Map(kitMap);
  widgetConfigs?.forEach((cfg, type) => merged.set(type, cfg));
  if (registry) {
    registry.mergeComponentsIntoWidgetMap(kit, schema, merged, components);
  } else {
    const bind = (type: string, comp: ComponentType<any>) =>
      merged.set(type, {
        component: adaptConfigured(comp),
        eager: true,
        renderStatic: merged.get(type)?.renderStatic,
      });
    for (const [type, raw] of configured) {
      if (schema.nodes.has(type) && isValidReactComponent(raw)) bind(type, raw);
    }
    for (const [type, comp] of components ? Object.entries(components) : []) {
      bind(type, comp);
    }
  }
  for (const [type, component] of entries) {
    const prev = merged.get(type);
    merged.set(type, {
      component,
      eager: prev?.eager ?? true,
      renderStatic: prev?.renderStatic,
    });
  }
  for (const [type, cfg] of statics.size ? merged : []) {
    const stat = cfg.renderStatic ? undefined : statics.get(type);
    if (!stat) continue;
    const opts =
      stat.options && Object.keys(stat.options).length
        ? stat.options
        : kit.pluginOptions.get(type);
    merged.set(type, {
      ...cfg,
      renderStatic: (node, html) => stat.render(node, html, opts),
    });
  }
  return merged;
}

export interface WidgetPredOpts {
  readonly decos?: ReadonlySet<number>;
  readonly hasPh: boolean;
  readonly hasWrap: boolean;
  readonly props: ResolvedViewProps;
}

// Decoration-only portals leave the editable children in their DOM host.
export const NativeBlockContent = () => null;

export const hasDynamicWidgetPreds = (
  editor: Editor,
  { decos, hasPh, hasWrap, props: p }: WidgetPredOpts
): boolean =>
  Boolean(
    p.components?.['*'] ||
    p.registry?.hasDynamicDomSpecRegistryComponent(editor.state.plugins) ||
    hasPh ||
    p.unknownWidget ||
    decos?.size ||
    hasWrap
  );

export const buildSharedWidgetHookPreds = (
  editor: Editor,
  root: string | undefined,
  getMap: () => ReadonlyMap<string, BoundWidgetConfig<any>>,
  getOpts: () => WidgetPredOpts,
  isFast?: () => boolean
) => {
  const isUnk = (el: ElementNode, p: ResolvedViewProps) =>
    Boolean(p.unknownWidget) && isUnknownPreservedElement(editor, el);
  return {
    hasWidgetComponent: (el: ElementNode) => {
      const cfg = getMap().get(el.type);
      if (cfg) return cfg.eager !== false;
      if (isFast?.()) return false;
      const { hasPh, hasWrap, props: p } = getOpts();
      return Boolean(
        p.components?.['*'] ||
        hasPh ||
        hasWrap ||
        isUnk(el, p) ||
        p.registry?.hasRegistryComponent(editor, el, Boolean(p.unknownWidget))
      );
    },
    renderWidgetStatic: (el: ElementNode, html: string) =>
      getMap().get(el.type)?.renderStatic?.(el, html),
    isWidgetElement: (el: ElementNode, path: Path = [0]) => {
      const m = getMap();
      const { decos, hasPh, hasWrap, props: p } = getOpts();
      const reg = p.registry;
      if (isFast?.()) return m.has(el.type) && !reg;
      const wild = Boolean(p.components?.['*']);
      const baseEl = p.domSpec?.element;
      const regRes = reg?.isRegistryHole(
        editor,
        el,
        path,
        root,
        m.has('table') || wild,
        Boolean(p.unknownWidget),
        hasWrap,
        p.tableView ?? reg.tableView
      );
      if (regRes === 'skip') return false;
      return Boolean(
        regRes ||
        (!reg && hasWrap && hasMatchingNodeWrapper(editor, el, path)) ||
        m.has(el.type) ||
        isUnk(el, p) ||
        (wild && baseEl?.(el, path) == null) ||
        (path.length === 1 && decos?.has(path[0])) ||
        (hasPh &&
          path.length === 1 &&
          !path[0] &&
          !baseEl &&
          p.editableChrome?.[3]?.(editor, root) &&
          !el.children.some(isElementNode))
      );
    },
  };
};

export function renderInitialEditableHtml(
  editor: Editor,
  root: string | undefined,
  domSpec: DOMSpec | undefined,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  hydrationKeys: Map<string, NodeKey>,
  props: ResolvedViewProps,
  readOnly: boolean,
  decos: ReadonlySet<number> | undefined,
  hasPh: boolean
): { readonly __html: string } {
  const predOpts: WidgetPredOpts = {
    decos,
    hasPh,
    hasWrap: hasAnyNodeWrappers(editor),
    props,
  };
  const rtDeco = domSpec?.decorateTextLeaf
    ? undefined
    : props.overlayHost?.createPlateRuntimeDecorateTextLeaf(editor, root);
  const dynamic =
    hasDynamicWidgetPreds(editor, predOpts) ||
    Boolean(props.registry && widgetMap.has('table'));
  const types =
    !dynamic && widgetMap.size ? new Set(widgetMap.keys()) : undefined;
  const preds = buildSharedWidgetHookPreds(
    editor,
    root,
    () => widgetMap,
    () => predOpts
  );
  const children = childrenGet(editor, root);
  const tokens = new Map<Descendant, string>();
  return {
    __html: renderViewMarkup(
      children,
      0,
      rtDeco ? { ...domSpec, decorateTextLeaf: rtDeco } : domSpec,
      widgetMap.size || dynamic
        ? {
            ...preds,
            externalTextLabels: props.externalTextLabels,
            hasWidgets: () => true,
            isWidgetElement: dynamic ? preds.isWidgetElement : undefined,
            widgetTypes: () => types,
          }
        : undefined,
      (n) =>
        getOrInit(tokens, n, () => {
          const t = `ssr-${tokens.size}`;
          hydrationKeys.set(t, nodeKey(editor, n, root) ?? '0');
          return t;
        }),
      editor.state.schema,
      editor.state.plugins,
      readOnly,
      editor
    ),
  };
}
