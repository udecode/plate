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
  isValidReactComponent,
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
  if (!cfg?.renderStatic) return undefined;
  return includeEager || isLazyWidget(cfg)
    ? cfg.renderStatic(el, childrenHtml)
    : undefined;
};

function sameElementOwnProps(a: ElementNode, b: ElementNode): boolean {
  if (a === b) return true;
  if (a.type !== b.type) return false;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  for (const k of aKeys) {
    if (
      k !== 'children' &&
      (!Object.hasOwn(bRec, k) || !Object.is(aRec[k], bRec[k]))
    ) {
      return false;
    }
  }
  return true;
}

export function isCleanContentWidgetStable(
  prevHole: WidgetHoleInfo | undefined,
  nextHole: WidgetHoleInfo,
  liveWidgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  hasCustomRendering: boolean
): boolean {
  if (!prevHole || hasCustomRendering) return false;
  if (
    prevHole.container !== nextHole.container ||
    prevHole.contentDOM === null ||
    prevHole.contentDOM !== nextHole.contentDOM
  ) {
    return false;
  }
  const cfg = liveWidgetMap.get(nextHole.node.type);
  if (!cfg || isLazyWidget(cfg)) {
    return false;
  }
  return (
    prevHole.node.children.length === nextHole.node.children.length &&
    sameElementOwnProps(prevHole.node, nextHole.node)
  );
}

export function composePlateDomSpec(
  editor: Editor,
  hasCustomLeaf: boolean,
  getProps: () => ResolvedViewProps
): DOMSpec {
  const { domSpec, registry } = getProps();
  if (!registry || !hasCustomLeaf) return { ...domSpec };
  return {
    ...domSpec,
    leaf: registry.buildLeafSpecFn(editor, () => getProps().domSpec?.leaf),
  };
}

export function compileWidgetMap(
  kit: CompiledKit,
  registry: ResolvedViewProps['registry'],
  widgets: PlateViewProps['widgets'],
  components: ResolvedViewProps['components']
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  const kitMap = getBoundWidgetMap(kit);
  const widgetEntries = widgets ? Object.entries(widgets) : [];
  if (
    widgetEntries.length === 0 &&
    !(registry && (kit.components?.size || components))
  ) {
    return kitMap;
  }

  const merged = new Map<string, BoundWidgetConfig<any>>(kitMap);
  registry?.mergeKitComponentsIntoWidgetMap(kit, merged);
  if (registry && components) {
    for (const [type, component] of Object.entries(components)) {
      merged.set(type, {
        component: kit.schema.isVoid(type)
          ? registry.adaptVoidComponent(component)
          : registry.adaptRegistryComponent(component, true),
        eager: true,
      });
    }
  }
  for (const [type, component] of widgetEntries) {
    const existing = merged.get(type);
    merged.set(type, {
      component,
      eager: existing?.eager ?? true,
      renderStatic: existing?.renderStatic,
    });
  }
  return merged;
}

export function shallowEqualWidgets(
  a: PlateViewProps['widgets'] | ResolvedViewProps['components'],
  b: PlateViewProps['widgets'] | ResolvedViewProps['components']
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  return (
    aKeys.length === Object.keys(b).length &&
    aKeys.every((k) => Object.hasOwn(b, k) && a[k] === b[k])
  );
}

export function widgetOptions(
  props: ResolvedViewProps,
  decoratedBlockIndices: ReadonlySet<number>,
  hasRenderPlaceholder: boolean,
  hasWrapNode: boolean
) {
  return {
    registry: props.registry,
    baseElementSpec: props.domSpec?.element,
    decoratedBlockIndices,
    hasRenderPlaceholder,
    wildcard: Boolean(props.components?.['*']),
    hasUnknownRenderer: Boolean(props.unknownWidget),
    hasWrapNode,
  };
}

type WidgetOptions = ReturnType<typeof widgetOptions>;

function matchesWidgetElementPred(
  editor: Editor,
  root: string | undefined,
  el: ElementNode,
  path: Path,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  opts: WidgetOptions
): boolean {
  if (
    opts.registry?.shouldSkipTableChildWidgetHole(
      editor,
      el,
      path,
      root,
      widgetMap.has('table') || opts.wildcard
    )
  ) {
    return false;
  }
  if (
    widgetMap.has(el.type) ||
    (opts.wildcard && opts.baseElementSpec?.(el, path) == null) ||
    (opts.hasRenderPlaceholder &&
      path.length === 1 &&
      path[0] === 0 &&
      !opts.baseElementSpec &&
      isSingleEmptyDefaultBlock(editor, root) &&
      !el.children.some(isElementNode)) ||
    (opts.hasUnknownRenderer && isUnknownPreservedElement(editor, el)) ||
    (path.length === 1 && opts.decoratedBlockIndices.has(path[0])) ||
    (opts.hasWrapNode &&
      opts.registry?.hasMatchingNodeWrapper(editor, el, path))
  ) {
    return true;
  }
  return opts.registry?.isRegistryWidgetElement(editor, el, path) ?? false;
}

// Decoration-only portals leave the editable children in their DOM host.
export const NativeBlockContent = () => null;

export function buildSharedWidgetHookPreds(
  editor: Editor,
  root: string | undefined,
  getWidgetMap: () => ReadonlyMap<string, BoundWidgetConfig<any>>,
  getOpts: () => WidgetOptions,
  isFast?: () => boolean
) {
  return {
    hasWidgetComponent: (el: ElementNode) => {
      const m = getWidgetMap();
      if (isFast?.()) return m.has(el.type);
      const opts = getOpts();
      return (
        opts.wildcard ||
        opts.hasRenderPlaceholder ||
        m.has(el.type) ||
        (opts.hasUnknownRenderer && isUnknownPreservedElement(editor, el)) ||
        Boolean(
          opts.registry &&
          isValidReactComponent(editor.kit.components?.get(el.type))
        )
      );
    },
    isWidgetElement: (el: ElementNode, path?: Path) => {
      const m = getWidgetMap();
      if (isFast?.()) {
        if (!m.has(el.type)) return false;
        if (!getOpts().registry) return true;
      }
      return matchesWidgetElementPred(
        editor,
        root,
        el,
        path ?? [0],
        m,
        getOpts()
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
  decoratedBlockIndices: ReadonlySet<number>,
  hasRenderPlaceholder: boolean
): { readonly __html: string } {
  if (virtualize || !hydrationKeys) return { __html: '' };
  const predOpts = widgetOptions(
    props,
    decoratedBlockIndices,
    hasRenderPlaceholder,
    props.registry?.hasAnyNodeWrappers(editor) ?? false
  );
  const runtimeDecorateTextLeaf = domSpec?.decorateTextLeaf
    ? undefined
    : props.overlayHost?.createPlateRuntimeDecorateTextLeaf(editor, root);
  const needsPerElementCheck = hasDynamicWidgetPreds(editor, predOpts);
  const widgetTypes: ReadonlySet<string> | undefined =
    !needsPerElementCheck && widgetMap.size > 0
      ? new Set(widgetMap.keys())
      : undefined;
  const sharedPreds = buildSharedWidgetHookPreds(
    editor,
    root,
    () => widgetMap,
    () => predOpts
  );
  const widgetHooks =
    widgetMap.size > 0 || needsPerElementCheck
      ? {
          externalTextLabels: props.externalTextLabels,
          hasWidgetComponent: sharedPreds.hasWidgetComponent,
          hasWidgets: () => true,
          isWidgetElement: needsPerElementCheck
            ? sharedPreds.isWidgetElement
            : undefined,
          renderWidgetStatic: (el: ElementNode, childrenHtml: string) =>
            renderStaticWidget(widgetMap, el, childrenHtml, true),
          widgetTypes: () => widgetTypes,
        }
      : undefined;

  const children = editor.read.children(root);
  // The HTML and DOM backends can omit different compact leaves.
  const tokens = new Map<Descendant, string>();
  if (hydrationKeys) {
    const visit = (node: Descendant) => {
      const token = `ssr-${tokens.size}`;
      tokens.set(node, token);
      hydrationKeys.set(token, editor.read.key(node, root) ?? '0');
      if (isElementNode(node)) node.children.forEach(visit);
    };
    children.forEach(visit);
  }
  const renderedHtml = renderViewMarkup(
    children,
    0,
    runtimeDecorateTextLeaf
      ? { ...domSpec, decorateTextLeaf: runtimeDecorateTextLeaf }
      : domSpec,
    widgetHooks,
    (n: Descendant) => tokens.get(n) ?? editor.read.key(n, root) ?? '0',
    editor.kit.schema,
    editor.kit,
    readOnly,
    editor
  );
  return { __html: renderedHtml };
}

export function classifyHoleWidget(
  editor: Editor,
  hole: WidgetHoleInfo,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  hasUnknownWidget: boolean
) {
  const isUnknown =
    hasUnknownWidget && isUnknownPreservedElement(editor, hole.node);
  const cfg = isUnknown
    ? undefined
    : (widgetMap.get(hole.node.type) ?? widgetMap.get('*'));
  return { cfg, isUnknown };
}

export function hasDynamicWidgetPreds(
  editor: Editor,
  opts: WidgetOptions
): boolean {
  return Boolean(
    opts.wildcard ||
    opts.registry?.hasDynamicDomSpecRegistryComponent(editor.kit) ||
    opts.hasRenderPlaceholder ||
    opts.hasUnknownRenderer ||
    opts.decoratedBlockIndices.size ||
    opts.hasWrapNode
  );
}
