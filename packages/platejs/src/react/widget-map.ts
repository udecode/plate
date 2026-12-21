import { renderViewMarkup } from '#react-markup-source';

import {
  type CompiledKit,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeKey,
  type Path,
} from '../core';
import type { DOMSpec, WidgetHoleInfo } from '../dom';
import {
  isSingleEmptyDefaultBlock,
  isUnknownPreservedElement,
  type PlateViewProps,
} from './plate-view-shared';
import type { ResolvedViewProps } from './view-stages';
import { type BoundWidgetConfig, getBoundWidgetMap } from './widgets';

export const isLazyWidget = (
  cfg: BoundWidgetConfig<any> | undefined
): cfg is BoundWidgetConfig<any> & {
  readonly renderStatic: NonNullable<BoundWidgetConfig<any>['renderStatic']>;
} => Boolean(cfg && !cfg.eager && cfg.renderStatic);

export const renderStaticWidget = (
  map: ReadonlyMap<string, BoundWidgetConfig<any>>,
  el: ElementNode,
  childrenHtml: string,
  includeEager = false
): string | undefined => {
  const cfg = map.get(el.type);
  return cfg?.renderStatic && (includeEager || !cfg.eager)
    ? cfg.renderStatic(el, childrenHtml)
    : undefined;
};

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

export function isCleanContentWidgetStable(
  prev: WidgetHoleInfo | undefined,
  next: WidgetHoleInfo,
  liveWidgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  hasCustomRendering: boolean
): boolean {
  if (
    !prev ||
    hasCustomRendering ||
    prev.container !== next.container ||
    !prev.contentDOM ||
    prev.contentDOM !== next.contentDOM
  ) {
    return false;
  }
  const cfg = liveWidgetMap.get(next.node.type);
  return Boolean(
    cfg &&
    !isLazyWidget(cfg) &&
    prev.node.type === next.node.type &&
    prev.node.children.length === next.node.children.length &&
    shallowEqualObj(
      prev.node as Record<string, unknown>,
      next.node as Record<string, unknown>,
      'children'
    )
  );
}

export function composePlateDomSpec(
  editor: Editor,
  hasCustomLeaf: boolean,
  getProps: () => ResolvedViewProps
): DOMSpec {
  const { domSpec, registry } = getProps();
  return registry && hasCustomLeaf
    ? {
        ...domSpec,
        leaf: registry.buildLeafSpecFn(editor, () => getProps().domSpec?.leaf),
      }
    : { ...domSpec };
}

export function compileWidgetMap(
  kit: CompiledKit,
  registry: ResolvedViewProps['registry'],
  widgets: PlateViewProps['widgets'],
  components: ResolvedViewProps['components']
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  const kitMap = getBoundWidgetMap(kit);
  const entries = widgets ? Object.entries(widgets) : [];
  if (!entries.length && !(registry && (kit.components?.size || components))) {
    return kitMap;
  }
  const merged = new Map<string, BoundWidgetConfig<any>>(kitMap);
  registry?.mergeComponentsIntoWidgetMap(kit, merged, components);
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

export const shallowEqualWidgets = shallowEqualObj as (
  a: PlateViewProps['widgets'] | ResolvedViewProps['components'],
  b: PlateViewProps['widgets'] | ResolvedViewProps['components']
) => boolean;

export function widgetOptions(
  props: ResolvedViewProps,
  decoratedBlockIndices: ReadonlySet<number> | undefined,
  hasRenderPlaceholder: boolean,
  hasWrapNode: boolean
) {
  return [
    props.domSpec?.element,
    decoratedBlockIndices,
    hasRenderPlaceholder,
    Boolean(props.unknownWidget),
    hasWrapNode,
    props.registry,
    Boolean(props.components?.['*']),
  ] as const;
}

type WidgetOptions = ReturnType<typeof widgetOptions>;

// Decoration-only portals leave the editable children in their DOM host.
export const NativeBlockContent = () => null;

export function buildSharedWidgetHookPreds(
  editor: Editor,
  root: string | undefined,
  getMap: () => ReadonlyMap<string, BoundWidgetConfig<any>>,
  getOpts: () => WidgetOptions,
  isFast?: () => boolean
) {
  return {
    hasWidgetComponent: (el: ElementNode) => {
      const m = getMap();
      if (isFast?.()) return m.has(el.type);
      const opts = getOpts();
      return (
        opts[6] ||
        opts[2] ||
        m.has(el.type) ||
        (opts[3] && isUnknownPreservedElement(editor, el)) ||
        Boolean(opts[5]?.hasRegistryComponent(editor, el, opts[3]))
      );
    },
    isWidgetElement: (el: ElementNode, path: Path = [0]) => {
      const m = getMap();
      const [baseEl, decos, hasPh, hasUnk, hasWrap, reg, wild] = getOpts();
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
        (hasUnk && isUnknownPreservedElement(editor, el)) ||
        (wild && baseEl?.(el, path) == null) ||
        (path.length === 1 && decos?.has(path[0])) ||
        (hasPh &&
          path.length === 1 &&
          path[0] === 0 &&
          !baseEl &&
          isSingleEmptyDefaultBlock(editor, root) &&
          !el.children.some(isElementNode))
      );
    },
  };
}

export function renderInitialEditableHtml(
  editor: Editor,
  root: string | undefined,
  virtualize: boolean,
  domSpec: DOMSpec | undefined,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  hydrationKeys: Map<string, NodeKey> | undefined,
  props: ResolvedViewProps,
  readOnly: boolean,
  decoratedBlockIndices: ReadonlySet<number> | undefined,
  hasRenderPlaceholder: boolean
): { readonly __html: string } {
  if (virtualize || !hydrationKeys) return { __html: '' };
  const predOpts = widgetOptions(
    props,
    decoratedBlockIndices,
    hasRenderPlaceholder,
    props.registry?.hasAnyNodeWrappers(editor) ?? false
  );
  const runtimeDeco = domSpec?.decorateTextLeaf
    ? undefined
    : props.overlayHost?.createPlateRuntimeDecorateTextLeaf(editor, root);
  const dynamic = hasDynamicWidgetPreds(editor, predOpts);
  const widgetTypes =
    !dynamic && widgetMap.size ? new Set(widgetMap.keys()) : undefined;
  const preds = buildSharedWidgetHookPreds(
    editor,
    root,
    () => widgetMap,
    () => predOpts
  );
  const children = editor.read.children(root);
  // The HTML and DOM backends can omit different compact leaves.
  const tokens = new Map<Descendant, string>();
  const visit = (node: Descendant) => {
    const token = `ssr-${tokens.size}`;
    tokens.set(node, token);
    hydrationKeys.set(token, editor.read.key(node, root) ?? '0');
    if (isElementNode(node)) node.children.forEach(visit);
  };
  children.forEach(visit);
  return {
    __html: renderViewMarkup(
      children,
      0,
      runtimeDeco ? { ...domSpec, decorateTextLeaf: runtimeDeco } : domSpec,
      widgetMap.size || dynamic
        ? {
            externalTextLabels: props.externalTextLabels,
            hasWidgetComponent: preds.hasWidgetComponent,
            hasWidgets: () => true,
            isWidgetElement: dynamic ? preds.isWidgetElement : undefined,
            renderWidgetStatic: (el, html) =>
              renderStaticWidget(widgetMap, el, html, true),
            widgetTypes: () => widgetTypes,
          }
        : undefined,
      (n) => tokens.get(n) ?? editor.read.key(n, root) ?? '0',
      editor.kit.schema,
      editor.kit,
      readOnly,
      editor
    ),
  };
}

export function classifyHoleWidget(
  editor: Editor,
  hole: WidgetHoleInfo,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  hasUnknownWidget: boolean,
  _registry?: ResolvedViewProps['registry']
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

export function hasDynamicWidgetPreds(
  editor: Editor,
  [, decos, hasPh, hasUnk, hasWrap, reg, wild]: WidgetOptions
): boolean {
  return Boolean(
    wild ||
    reg?.hasDynamicDomSpecRegistryComponent(editor.kit) ||
    hasPh ||
    hasUnk ||
    decos?.size ||
    hasWrap
  );
}
