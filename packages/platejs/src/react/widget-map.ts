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
  hasStaticElement: boolean,
  hasCustomLeaf: boolean,
  getProps: () => ResolvedViewProps
): DOMSpec {
  const { domSpec: baseDomSpec, registry } = getProps();
  if (!registry) return { ...baseDomSpec };
  return {
    ...baseDomSpec,
    ...(hasStaticElement && !baseDomSpec?.element
      ? {
          element: registry.buildElementSpecFn(
            editor,
            () => getProps().renderElement
          ),
        }
      : {}),
    ...(hasCustomLeaf
      ? {
          leaf: registry.buildLeafSpecFn(
            editor,
            () => getProps().domSpec?.leaf,
            () => getProps().renderLeaf,
            () => getProps().renderText
          ),
        }
      : {}),
  };
}

export function compileWidgetMap(
  kit: CompiledKit,
  registry: ResolvedViewProps['registry'],
  widgets?: PlateViewProps['widgets']
): ReadonlyMap<string, BoundWidgetConfig<any>> {
  const kitMap = getBoundWidgetMap(kit);
  const widgetEntries = widgets ? Object.entries(widgets) : [];
  if (widgetEntries.length === 0 && !(registry && kit.components?.size)) {
    return kitMap;
  }

  const merged = new Map<string, BoundWidgetConfig<any>>(kitMap);
  registry?.mergeKitComponentsIntoWidgetMap(kit, merged);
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
  a: PlateViewProps['widgets'],
  b: PlateViewProps['widgets']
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
    hasRenderVoid: Boolean(props.renderVoid),
    hasUnknownRenderer: Boolean(props.unknownWidget),
    hasWrapNode,
    renderElement: props.renderElement,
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
      widgetMap.has('table') || Boolean(opts.renderElement)
    )
  ) {
    return false;
  }
  if (
    widgetMap.has(el.type) ||
    (opts.hasRenderVoid && editor.kit.schema.isVoid(el.type)) ||
    (opts.hasRenderPlaceholder &&
      path.length === 1 &&
      path[0] === 0 &&
      isSingleEmptyDefaultBlock(editor, root) &&
      !el.children.some(isElementNode)) ||
    (opts.hasUnknownRenderer && isUnknownPreservedElement(editor, el)) ||
    (path.length === 1 && opts.decoratedBlockIndices.has(path[0])) ||
    (opts.hasWrapNode &&
      opts.registry?.hasMatchingNodeWrapper(editor, el, path))
  ) {
    return true;
  }
  return (
    opts.registry?.isRegistryWidgetElement(
      editor,
      el,
      path,
      opts.renderElement,
      opts.baseElementSpec
    ) ?? false
  );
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
        isValidReactComponent(opts.renderElement) ||
        opts.hasRenderPlaceholder ||
        (opts.hasRenderVoid && editor.kit.schema.isVoid(el.type)) ||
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
  if (virtualize || (!hydrationKeys && !props.registry)) return { __html: '' };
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
  const ssrExternalMarkers: Array<{
    readonly html: string;
    readonly marker: string;
  }> = [];
  const sharedPreds = buildSharedWidgetHookPreds(
    editor,
    root,
    () => widgetMap,
    () => predOpts
  );
  const widgetHooks =
    widgetMap.size > 0 || needsPerElementCheck
      ? {
          hasWidgetComponent: sharedPreds.hasWidgetComponent,
          hasWidgets: () => true,
          isWidgetElement: needsPerElementCheck
            ? sharedPreds.isWidgetElement
            : undefined,
          renderWidgetStatic: (el: ElementNode, childrenHtml: string) =>
            renderStaticWidget(widgetMap, el, childrenHtml, true) ??
            props.registry?.probeSsrExternalWidget(
              editor,
              root,
              el,
              props.renderElement,
              ssrExternalMarkers
            ),
          widgetTypes: () => widgetTypes,
        }
      : undefined;
  const render = props.registry?.renderViewMarkup ?? renderViewMarkup;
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
  let renderedHtml = render(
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
  for (const item of ssrExternalMarkers) {
    renderedHtml = renderedHtml.replace(item.marker, () => item.html);
  }
  return { __html: renderedHtml };
}

export function classifyHoleWidget(
  editor: Editor,
  hole: WidgetHoleInfo,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  hasUnknownWidget: boolean,
  hasVoidWidget: boolean
) {
  const isUnknown =
    hasUnknownWidget && isUnknownPreservedElement(editor, hole.node);
  const isVoidNode =
    !isUnknown && hasVoidWidget && editor.kit.schema.isVoid(hole.node.type);
  const cfg =
    isUnknown || isVoidNode ? undefined : widgetMap.get(hole.node.type);
  return { cfg, isUnknown, isVoidNode };
}

export function hasDynamicWidgetPreds(
  editor: Editor,
  opts: WidgetOptions
): boolean {
  return Boolean(
    isValidReactComponent(opts.renderElement) ||
    (!opts.baseElementSpec &&
      opts.registry?.hasPureStaticRegistryComponent(editor.kit)) ||
    opts.registry?.hasDynamicDomSpecRegistryComponent(editor.kit) ||
    opts.hasRenderVoid ||
    opts.hasRenderPlaceholder ||
    opts.hasUnknownRenderer ||
    opts.decoratedBlockIndices.size ||
    opts.hasWrapNode
  );
}
