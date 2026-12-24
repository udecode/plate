import { renderViewMarkup } from '#react-markup-source';

import {
  type CompiledPlugins,
  type CompiledSchema,
  componentFacet,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeKey,
  type Path,
  childrenGet,
  nodeKey,
} from '../core';
import type { DOMSpec, WidgetHoleInfo } from '../dom';
import {
  isUnknownPreservedElement,
  type PlateViewProps,
  type ResolvedViewProps,
} from './plate-view-shared';
import { type BoundWidgetConfig, getBoundWidgetMap } from './widgets';

export function shallowEqualObj(
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined,
  skip?: string
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (k) => k === skip || (Object.hasOwn(b, k) && Object.is(a[k], b[k]))
    )
  );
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
  const entries = widgets ? Object.entries(widgets) : [];
  if (
    !entries.length &&
    !widgetConfigs?.size &&
    !(registry && (kit.getFacet(componentFacet).size || components))
  ) {
    return kitMap;
  }
  const merged = new Map(kitMap);
  registry?.mergeComponentsIntoWidgetMap(kit, schema, merged, components);
  if (widgetConfigs) {
    for (const [type, cfg] of widgetConfigs) merged.set(type, cfg);
  }
  for (const [type, component] of entries) {
    const prev = merged.get(type);
    merged.set(type, {
      component,
      eager: prev?.eager ?? true,
      renderStatic: prev?.renderStatic,
    });
  }
  return merged;
}

export const widgetOptions = (
  props: ResolvedViewProps,
  decoratedBlockIndices: ReadonlySet<number> | undefined,
  hasRenderPlaceholder: boolean,
  hasWrapNode: boolean
): readonly [
  NonNullable<ResolvedViewProps['domSpec']>['element'] | undefined,
  ReadonlySet<number> | undefined,
  boolean,
  boolean,
  boolean,
  ResolvedViewProps['registry'],
  boolean,
  NonNullable<ResolvedViewProps['editableChrome']>[4] | undefined,
] => [
  props.domSpec?.element,
  decoratedBlockIndices,
  hasRenderPlaceholder,
  Boolean(props.unknownWidget),
  hasWrapNode,
  props.registry,
  Boolean(props.components?.['*']),
  props.editableChrome?.[4],
];

type WidgetOptions = ReturnType<typeof widgetOptions>;

// Decoration-only portals leave the editable children in their DOM host.
export const NativeBlockContent = () => null;

export const buildSharedWidgetHookPreds = (
  editor: Editor,
  root: string | undefined,
  getMap: () => ReadonlyMap<string, BoundWidgetConfig<any>>,
  getOpts: () => WidgetOptions,
  isFast?: () => boolean
) => {
  const isUnk = (el: ElementNode, hasUnk: boolean) =>
    hasUnk && isUnknownPreservedElement(editor, el);
  return {
    hasWidgetComponent: (el: ElementNode) => {
      const cfg = getMap().get(el.type);
      const has = Boolean(cfg && cfg.eager !== false);
      if (isFast?.()) return has;
      const o = getOpts();
      return Boolean(
        o[6] ||
        o[2] ||
        has ||
        isUnk(el, o[3]) ||
        o[5]?.hasRegistryComponent(editor, el, o[3])
      );
    },
    isWidgetElement: (el: ElementNode, path: Path = [0]) => {
      const m = getMap();
      const [baseEl, decos, hasPh, hasUnk, hasWrap, reg, wild, isEmpty] =
        getOpts();
      if (isFast?.()) {
        if (!m.has(el.type)) return false;
        if (!reg) return true;
      }
      const regRes = reg?.isRegistryHole(
        editor,
        el,
        path,
        root,
        m.has('table') || wild,
        hasUnk,
        hasWrap
      );
      if (regRes === 'skip') return false;
      return Boolean(
        regRes ||
        m.has(el.type) ||
        isUnk(el, hasUnk) ||
        (wild && baseEl?.(el, path) == null) ||
        (path.length === 1 && decos?.has(path[0])) ||
        (hasPh &&
          path.length === 1 &&
          !path[0] &&
          !baseEl &&
          isEmpty?.(editor, root) &&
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
  decoratedBlockIndices: ReadonlySet<number> | undefined,
  hasRenderPlaceholder: boolean
): { readonly __html: string } {
  const predOpts = widgetOptions(
    props,
    decoratedBlockIndices,
    hasRenderPlaceholder,
    props.registry?.hasAnyNodeWrappers(editor) ?? false
  );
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
  // The HTML and DOM backends can omit different compact leaves.
  const tokens = new Map<Descendant, string>();
  const visit = (n: Descendant) => {
    const t = `ssr-${tokens.size}`;
    tokens.set(n, t);
    hydrationKeys.set(t, nodeKey(editor, n, root) ?? '0');
    if (isElementNode(n)) n.children.forEach(visit);
  };
  children.forEach(visit);
  return {
    __html: renderViewMarkup(
      children,
      0,
      rtDeco ? { ...domSpec, decorateTextLeaf: rtDeco } : domSpec,
      widgetMap.size || dynamic
        ? {
            externalTextLabels: props.externalTextLabels,
            hasWidgetComponent: preds.hasWidgetComponent,
            hasWidgets: () => true,
            isWidgetElement: dynamic ? preds.isWidgetElement : undefined,
            renderWidgetStatic: (el, html) =>
              widgetMap.get(el.type)?.renderStatic?.(el, html),
            widgetTypes: () => types,
          }
        : undefined,
      (n) => tokens.get(n) ?? nodeKey(editor, n, root) ?? '0',
      editor.state.schema,
      editor.state.plugins,
      readOnly,
      editor
    ),
  };
}

export function classifyHoleWidget(
  editor: Editor,
  hole: WidgetHoleInfo,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  hasUnknownWidget: boolean
) {
  const isUnknown = Boolean(
    hasUnknownWidget && isUnknownPreservedElement(editor, hole.node)
  );
  return [
    isUnknown
      ? undefined
      : (widgetMap.get(hole.node.type) ?? widgetMap.get('*')),
    isUnknown,
  ] as const;
}

export const hasDynamicWidgetPreds = (
  editor: Editor,
  [, decos, hasPh, hasUnk, hasWrap, reg, wild]: WidgetOptions
): boolean =>
  Boolean(
    wild ||
    reg?.hasDynamicDomSpecRegistryComponent(editor.state.plugins) ||
    hasPh ||
    hasUnk ||
    decos?.size ||
    hasWrap
  );
