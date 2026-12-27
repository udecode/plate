import type { ComponentType } from 'react';

import {
  type CompiledPlugins,
  type CompiledSchema,
  componentFacet,
  domElementSpecFacet,
  editingRuleFacet,
  type Editor,
  editOnlyFacet,
  type ElementNode,
  facet,
  injectFacet,
  isElementNode,
  NODE_VIEW_FACET_NAME,
  type Path,
  pluginElementType,
  renderStaticFacet,
} from '../core';
import { editOnly } from '../core/edit-only';
import { isObj } from '../core/plugin-utils';
import { VOID_TAGS } from '../core/render-spec';
import type { DOMSpec } from '../dom';
import {
  componentDomSpec,
  hasMatchingNodeWrapper,
  isUnknownPreservedElement,
  isValidReactComponent,
  type PlateViewProps,
  type ResolvedViewProps,
  TABLE_CHILD_TYPES,
  toLeafSpecHint,
} from './plate-view-shared';
import { type ReactRenderEntry, reactRenderFacet } from './react-facets';
import { type BoundWidgetConfig, getBoundWidgetMap } from './widgets';

const EMPTY_STRING_SET: ReadonlySet<string> =
  /*#__PURE__*/
  new Set();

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

export const NativeBlockContent = () => null;

export const getPluginRender = (
  plugins: CompiledPlugins,
  typeOrKey: string
): ReactRenderEntry | undefined =>
  plugins
    .getFacet(reactRenderFacet)
    .find((r) => r.type === typeOrKey || r.pluginKey === typeOrKey);

const getNodeViewFacetMap = (
  plugins: CompiledPlugins
): ReadonlyMap<string, any> | undefined => {
  for (const tok of plugins.facetValues.keys()) {
    if (tok.name === NODE_VIEW_FACET_NAME) return plugins.getFacet(tok);
  }
  return undefined;
};

const findNodeViewEntry = (
  plugins: CompiledPlugins,
  type: string,
  editor?: Editor
): any => {
  const map = getNodeViewFacetMap(plugins);
  if (!map) return undefined;
  return (
    map.get(type) ??
    (editor
      ? [...map.values()].findLast(
          (e) => pluginElementType(editor, e.type) === type
        )
      : undefined)
  );
};

export const findNodeViewComp = (
  plugins: CompiledPlugins,
  type: string,
  editor?: Editor,
  withoutSpec = false
): ComponentType<any> | undefined => {
  const e = findNodeViewEntry(plugins, type, editor);
  return e && isValidReactComponent(e.component) && !(withoutSpec && e.spec)
    ? e.component
    : undefined;
};

const hasDynamicDomSpecComponent = (plugins: CompiledPlugins): boolean =>
  [...plugins.getFacet(componentFacet).values()].some(componentDomSpec) ||
  [...(getNodeViewFacetMap(plugins)?.values() ?? [])].some(
    (e) => e.component && !e.spec && componentDomSpec(e.component)
  );

export const hasRegistryComponent = (
  editor: Editor,
  el: ElementNode,
  hasUnknown: boolean
): boolean =>
  Boolean(
    (hasUnknown && isUnknownPreservedElement(editor, el)) ||
    isValidReactComponent(facet(editor, componentFacet).get(el.type)) ||
    findNodeViewComp(editor.state.plugins, el.type, editor, true)
  );

export function isNodeViewWidgetElement(
  editor: Editor,
  nodeEl: ElementNode,
  resolvedPath: Path
): boolean {
  const regComp = facet(editor, componentFacet).get(nodeEl.type);
  const domSpec = componentDomSpec(regComp);
  const needsFb = (spec: ReturnType<typeof componentDomSpec>) => {
    try {
      return spec?.({ editor, element: nodeEl, path: resolvedPath }) === null;
    } catch {
      return true;
    }
  };
  if (needsFb(domSpec)) return true;
  const nv = findNodeViewEntry(editor.state.plugins, nodeEl.type, editor);
  if (nv?.component && !nv.spec) {
    const nvSpec = componentDomSpec(nv.component);
    if (!nvSpec || needsFb(nvSpec)) return true;
  }
  const ra = getPluginRender(editor.state.plugins, nodeEl.type)?.render
    ?.attributes;
  if (
    nodeEl.childRoots ||
    nodeEl.contentRoots ||
    (isValidReactComponent(regComp) && !domSpec) ||
    editOnly(facet(editor, editOnlyFacet), nodeEl.type, 'render') ||
    Boolean(ra && (typeof regComp !== 'string' || typeof ra === 'function')) ||
    facet(editor, editingRuleFacet).some(
      (r) => r.type === nodeEl.type && Boolean(r.selection)
    ) ||
    facet(editor, injectFacet).some(
      ({ inject, pluginKey, targetPlugins }) =>
        inject.isElement === true &&
        (!targetPlugins?.length ||
          targetPlugins.some(
            (t: any) =>
              t === nodeEl.type ||
              (isObj(t) &&
                ((t.node as { type?: unknown } | undefined)?.type ===
                  nodeEl.type ||
                  t.key === nodeEl.type))
          )) &&
        editOnly(editor, pluginKey, 'inject')
    )
  ) {
    return true;
  }
  const hint = facet(editor, domElementSpecFacet).get(nodeEl.type)?.(
    nodeEl,
    resolvedPath
  );
  return Boolean(
    hint && VOID_TAGS.has(hint.tag) && !editor.state.schema.isVoid(nodeEl.type)
  );
}

export const buildElementSpecFn =
  (editor: Editor): NonNullable<DOMSpec['element']> =>
  (elNode, path) => {
    const nv = findNodeViewEntry(editor.state.plugins, elNode.type, editor);
    const nvSpec =
      nv?.component && !nv.spec
        ? (componentDomSpec(nv.component)?.({
            editor,
            element: elNode,
            path,
          }) ?? undefined)
        : undefined;
    const spec = nvSpec ??
      facet(editor, domElementSpecFacet).get(elNode.type)?.(elNode, path) ?? {
        tag: editor.state.schema.isInline(elNode.type) ? 'span' : 'div',
      };
    const rawAttrs =
      typeof facet(editor, componentFacet).get(elNode.type) === 'string'
        ? getPluginRender(editor.state.plugins, elNode.type)?.render?.attributes
        : undefined;
    const sa = isObj(rawAttrs) ? toLeafSpecHint(rawAttrs) : undefined;
    const cls = `editor-${elNode.type.replaceAll('_', '-')}`;
    const style =
      spec.style || sa?.style ? { ...spec.style, ...sa?.style } : undefined;
    return {
      ...spec,
      attrs:
        spec.attrs || sa?.attrs ? { ...spec.attrs, ...sa?.attrs } : undefined,
      className: [
        spec.className?.split(' ').includes(cls) ? undefined : cls,
        spec.className,
        sa?.className,
      ]
        .filter(Boolean)
        .join(' '),
      style: editor.state.schema.isInline(elNode.type)
        ? style
        : { position: 'relative', ...style },
      wrappers: spec.wrappers,
    };
  };

const hasUntargetedNodeViewPromotion = (editor: Editor): boolean => {
  const eo = facet(editor, editOnlyFacet);
  if (editOnly(eo, '*', 'render')) return true;
  for (const { inject, pluginKey, targetPlugins } of facet(
    editor,
    injectFacet
  )) {
    if (
      inject.isElement === true &&
      !targetPlugins?.length &&
      editOnly(editor, pluginKey, 'inject')
    ) {
      return true;
    }
  }
  return false;
};

export const addNodeViewWidgetTypes = (
  editor: Editor,
  out: Set<string>
): void => {
  const { plugins, schema } = editor.state;
  const compMap = facet(editor, componentFacet);
  for (const [type, def] of schema.nodes) {
    if (def.contentRoots) out.add(type);
  }
  for (const r of plugins.getFacet(reactRenderFacet)) {
    const ra = r.render?.attributes;
    if (!ra) continue;
    const t = r.type ?? r.pluginKey;
    if (t && (typeof compMap.get(t) !== 'string' || typeof ra === 'function')) {
      out.add(t);
    }
  }
  const eo = facet(editor, editOnlyFacet);
  for (const key of eo.keys()) {
    const t = pluginElementType(editor, key) ?? key;
    if (t !== '*' && editOnly(eo, t, 'render')) out.add(t);
  }
  for (const r of facet(editor, editingRuleFacet)) {
    if (r.selection && r.type) out.add(r.type);
  }
  for (const [key, entry] of getNodeViewFacetMap(plugins) ?? []) {
    if (entry.component && !entry.spec && !componentDomSpec(entry.component)) {
      out.add(pluginElementType(editor, entry.type) ?? key);
    }
  }
  for (const { inject, pluginKey, targetPlugins } of facet(
    editor,
    injectFacet
  )) {
    if (
      inject.isElement === true &&
      targetPlugins?.length &&
      editOnly(editor, pluginKey, 'inject')
    ) {
      for (const t of targetPlugins as readonly unknown[]) {
        if (typeof t === 'string') out.add(t);
        else if (isObj(t)) {
          const nt = (t.node as { type?: unknown } | undefined)?.type;
          if (typeof nt === 'string') out.add(nt);
          else if (typeof t.key === 'string') out.add(t.key);
        }
      }
    }
  }
};

export const hasDynamicNodeViewPreds = (editor: Editor): boolean =>
  hasDynamicDomSpecComponent(editor.state.plugins) ||
  hasUntargetedNodeViewPromotion(editor);

export const computeWidgetTypes = (
  map: ReadonlyMap<string, BoundWidgetConfig<any>>,
  hasTableView: boolean,
  editor?: Editor,
  hasNodeViewHost = false,
  addTypes?: (editor: Editor, out: Set<string>) => void
): ReadonlySet<string> => {
  const out = new Set<string>(map.keys());
  if (hasNodeViewHost && editor) {
    (addTypes ?? addNodeViewWidgetTypes)(editor, out);
  }
  if (!out.size) return EMPTY_STRING_SET;
  if (hasTableView && out.has('table')) {
    for (const k of TABLE_CHILD_TYPES) out.delete(k);
  }
  return out;
};

export const computeLiteWidgetTypes = (
  map: ReadonlyMap<string, BoundWidgetConfig<any>>,
  hasTableView: boolean,
  editor?: Editor,
  addTypes?: (editor: Editor, out: Set<string>) => void
): ReadonlySet<string> => {
  const out = new Set<string>(map.keys());
  if (addTypes && editor) addTypes(editor, out);
  if (!out.size) return EMPTY_STRING_SET;
  if (hasTableView && out.has('table')) {
    for (const k of TABLE_CHILD_TYPES) out.delete(k);
  }
  return out;
};

export interface WidgetPredOpts {
  readonly decos?: ReadonlySet<number>;
  readonly hasPh: boolean;
  readonly hasWrap: boolean;
  readonly isEmptyBlock?: (editor: Editor, root?: string) => boolean;
  readonly props: ResolvedViewProps;
}

export function compileWidgetMap(
  kit: CompiledPlugins,
  schema: CompiledSchema,
  adaptComponent:
    | ((
        comp: ComponentType<any>,
        slice?: boolean,
        voidOnly?: boolean
      ) => ComponentType<any>)
    | undefined,
  widgets: PlateViewProps['widgets'],
  components: ResolvedViewProps['components'],
  widgetConfigs?: ResolvedViewProps['widgetConfigs']
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  const base = getBoundWidgetMap(kit);
  const statics = kit.getFacet(renderStaticFacet);
  const configured = kit.getFacet(componentFacet);
  if (
    !widgetConfigs?.size &&
    !statics.size &&
    !configured.size &&
    !components &&
    !widgets
  ) {
    return base;
  }
  const merged = new Map(base);
  widgetConfigs?.forEach((c, t) => merged.set(t, c));
  if (adaptComponent) {
    for (const [type, raw] of configured) {
      if (!isValidReactComponent(raw)) continue;
      if (componentDomSpec(raw)) {
        merged.delete(type);
        continue;
      }
      const st = statics.get(type);
      const renderStatic = st?.render
        ? (node: any, html: string) => st.render(node, html, st.options)
        : merged.get(type)?.renderStatic;
      merged.set(type, {
        component: adaptComponent(raw),
        eager: true,
        ...(renderStatic && { renderStatic }),
      });
    }
    for (const [type, comp] of Object.entries(components ?? {})) {
      merged.set(type, {
        component: schema.isVoid(type)
          ? adaptComponent(comp, false, true)
          : adaptComponent(comp, true),
        eager: true,
      });
    }
  }
  for (const [t, w] of Object.entries(widgets ?? {})) {
    const p = merged.get(t);
    merged.set(t, {
      component: w,
      eager: p?.eager ?? true,
      renderStatic: p?.renderStatic,
    });
  }
  if (statics.size) {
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
    (p.hasNodeViewHost &&
      (p.nodeViewHost
        ? p.nodeViewHost.hasDynamicNodeViewPreds(editor)
        : hasDynamicNodeViewPreds(editor))) ||
    hasPh ||
    hasWrap
  );

export const hasDynamicLiteWidgetPreds = (
  editor: Editor,
  { decos, hasPh, hasWrap, props: p }: WidgetPredOpts
): boolean =>
  Boolean(
    p.unknownWidget ||
    decos?.size ||
    p.components?.['*'] ||
    (p.hasNodeViewHost && p.nodeViewHost?.hasDynamicNodeViewPreds(editor)) ||
    hasPh ||
    hasWrap
  );

export function buildLiteWidgetHookPreds(
  editor: Editor,
  root: string | undefined,
  getMap: () => ReadonlyMap<string, BoundWidgetConfig<any>>,
  getOpts: () => WidgetPredOpts,
  isFast?: () => boolean,
  fallback?: Readonly<{
    readonly hasMatchingNodeWrapper: typeof hasMatchingNodeWrapper;
    readonly hasRegistryComponent: typeof hasRegistryComponent;
    readonly isNodeViewWidgetElement: typeof isNodeViewWidgetElement;
  }>
) {
  const unk = (el: ElementNode, p: ResolvedViewProps) =>
    Boolean(p.unknownWidget) && isUnknownPreservedElement(editor, el);
  return {
    hasWidgetComponent: (el: ElementNode) => {
      const c = getMap().get(el.type);
      if (c) return c.eager !== false;
      if (isFast?.()) return false;
      const { hasPh, hasWrap, props: p } = getOpts();
      const nvh = p.nodeViewHost ?? fallback;
      return Boolean(
        p.components?.['*'] ||
        hasPh ||
        hasWrap ||
        unk(el, p) ||
        (p.hasNodeViewHost &&
          nvh?.hasRegistryComponent(editor, el, Boolean(p.unknownWidget)))
      );
    },
    isWidgetElement: (el: ElementNode, path: Path = [0]) => {
      const m = getMap();
      const { decos, hasPh, hasWrap, isEmptyBlock, props: p } = getOpts();
      if (isFast?.()) return m.has(el.type) && !p.hasNodeViewHost;
      const w = Boolean(p.components?.['*']);
      const be = p.domSpec?.element;
      if (
        p.tableView?.shouldSkipTableChildWidgetHole(
          editor,
          el,
          path,
          root,
          m.has('table') || w
        )
      ) {
        return false;
      }
      const nvh = p.nodeViewHost ?? fallback;
      const regMatch =
        p.hasNodeViewHost &&
        Boolean(
          unk(el, p) ||
          (hasWrap && nvh?.hasMatchingNodeWrapper(editor, el, path)) ||
          nvh?.isNodeViewWidgetElement(editor, el, path)
        );
      return Boolean(
        regMatch ||
        m.has(el.type) ||
        unk(el, p) ||
        (w && be?.(el, path) == null) ||
        (path.length === 1 && decos?.has(path[0])) ||
        (hasPh &&
          path.length === 1 &&
          !path[0] &&
          !be &&
          isEmptyBlock?.(editor, root) &&
          !el.children.some(isElementNode))
      );
    },
    renderWidgetStatic: (el: ElementNode, html: string) =>
      getMap().get(el.type)?.renderStatic?.(el, html),
  };
}

export function buildSharedWidgetHookPreds(
  editor: Editor,
  root: string | undefined,
  getMap: () => ReadonlyMap<string, BoundWidgetConfig<any>>,
  getOpts: () => WidgetPredOpts,
  isFast?: () => boolean
) {
  return buildLiteWidgetHookPreds(editor, root, getMap, getOpts, isFast, {
    hasMatchingNodeWrapper,
    hasRegistryComponent,
    isNodeViewWidgetElement,
  });
}
