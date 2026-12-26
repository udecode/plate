import {
  type CompiledPlugins,
  type CompiledSchema,
  type Editor,
  type ElementNode,
  isElementNode,
  type Path,
  type RenderStaticEntry,
} from '../core';
import { getFacetByName } from '../core/plugin-core';
import { isFunction, isString } from '../core/plugin-utils';
import {
  isUnknownPreservedElement,
  type PlateViewProps,
  type ResolvedViewProps,
} from './plate-view-shared';
import type { BoundWidgetConfig } from './widgets';

const EMPTY_WIDGET_MAP: ReadonlyMap<string, BoundWidgetConfig<any>> =
  /*#__PURE__*/
  new Map();

const readBoundWidgetMap = (
  kit: CompiledPlugins
): ReadonlyMap<string, BoundWidgetConfig<any>> => {
  const raw = getFacetByName<
    ReadonlyMap<
      string,
      { readonly config: BoundWidgetConfig<any>; readonly key: string }
    >
  >(kit, 'platejs/react:boundWidget');
  if (!raw?.size) return EMPTY_WIDGET_MAP;
  const out = new Map<string, BoundWidgetConfig<any>>();
  for (const [t, { config: c, key }] of raw) {
    const fn = c.renderStatic as
      | ((n: ElementNode, h: string, o?: unknown) => string)
      | undefined;
    const o = fn && kit.pluginOptions.get(key);
    out.set(t, o ? { ...c, renderStatic: (n, h) => fn(n, h, o) } : c);
  }
  return out;
};

const readStaticMap = (kit: CompiledPlugins) => {
  const base = getFacetByName<ReadonlyMap<string, RenderStaticEntry>>(
    kit,
    'platejs:renderStatic'
  );
  let out: Map<string, RenderStaticEntry> | undefined;
  for (const key of kit.pluginOrder) {
    const opts = kit.pluginOptions.get(key);
    if (opts && isFunction(opts.renderStatic)) {
      out ??= new Map(base);
      const type = isString(opts.type) ? opts.type : key;
      out.set(type, {
        options: opts,
        render: opts.renderStatic as RenderStaticEntry['render'],
        type,
      });
    }
  }
  return out ?? base;
};

const hasConfiguredComponents = (kit: CompiledPlugins): boolean => {
  if (
    getFacetByName<ReadonlyMap<string, unknown>>(kit, 'platejs:component')?.size
  ) {
    return true;
  }
  for (const k of kit.pluginOrder) {
    if (kit.pluginOptions.get(k)?.component != null) return true;
  }
  return false;
};

export function shallowEqualObj(
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined,
  s1?: string,
  s2?: string
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ks = Object.keys(a);
  return (
    ks.length === Object.keys(b).length &&
    ks.every((k) => k === s1 || k === s2 || (k in b && Object.is(a[k], b[k])))
  );
}

export interface WidgetPredOpts {
  readonly decos?: ReadonlySet<number>;
  readonly hasPh: boolean;
  readonly hasWrap: boolean;
  readonly props: ResolvedViewProps;
}

export const NativeBlockContent = () => null;

export function compileWidgetMap(
  kit: CompiledPlugins,
  schema: CompiledSchema,
  registry: ResolvedViewProps['registry'],
  widgets: PlateViewProps['widgets'],
  components: ResolvedViewProps['components'],
  widgetConfigs?: ResolvedViewProps['widgetConfigs']
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  const base = readBoundWidgetMap(kit);
  const statics = readStaticMap(kit);
  const hasComp = hasConfiguredComponents(kit);
  if (
    !widgetConfigs?.size &&
    !statics?.size &&
    !hasComp &&
    !components &&
    !widgets
  ) {
    return base;
  }
  const merged = new Map(base);
  widgetConfigs?.forEach((c, t) => merged.set(t, c));
  registry?.mergeComponentsIntoWidgetMap(kit, schema, merged, components);
  for (const [t, w] of Object.entries(widgets ?? {})) {
    const p = merged.get(t);
    merged.set(t, {
      component: w,
      eager: p?.eager ?? true,
      renderStatic: p?.renderStatic,
    });
  }
  if (statics?.size) {
    for (const [t, cfg] of merged) {
      const st = cfg.renderStatic ? undefined : statics.get(t);
      if (!st) continue;
      const opts =
        st.options && Object.keys(st.options).length
          ? st.options
          : kit.pluginOptions.get(t);
      merged.set(t, { ...cfg, renderStatic: (n, h) => st.render(n, h, opts) });
    }
  }
  return merged;
}

export const hasDynamicWidgetPreds = (
  editor: Editor,
  { decos, hasPh, hasWrap, props: p }: WidgetPredOpts
): boolean =>
  Boolean(
    p.unknownWidget ||
    decos?.size ||
    p.components?.['*'] ||
    p.registry?.hasDynamicDomSpecRegistryComponent(editor.state.plugins) ||
    hasPh ||
    hasWrap
  );

export function buildSharedWidgetHookPreds(
  editor: Editor,
  root: string | undefined,
  getMap: () => ReadonlyMap<string, BoundWidgetConfig<any>>,
  getOpts: () => WidgetPredOpts,
  isFast?: () => boolean
) {
  const unk = (el: ElementNode, p: ResolvedViewProps) =>
    Boolean(p.unknownWidget) && isUnknownPreservedElement(editor, el);
  return {
    hasWidgetComponent: (el: ElementNode) => {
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
    isWidgetElement: (el: ElementNode, path: Path = [0]) => {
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
    renderWidgetStatic: (el: ElementNode, html: string) =>
      getMap().get(el.type)?.renderStatic?.(el, html),
  };
}
