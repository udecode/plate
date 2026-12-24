import React, {
  useContext,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  type CompiledPlugins,
  type CompiledSchema,
  componentFacet,
  type Descendant,
  DOMHostPort,
  type Editor,
  type ElementNode,
  facet,
  isEditorFocused,
  isElementNode,
  isTextNode,
  nodeGet,
  type NodeKey,
  nodeKey as plateNodeKey,
  type Path,
  pathEquals,
  pathStartsWith,
  renderStaticFacet,
  selectionGet,
  subscribeEditorViewState,
} from '../../../core';
import type { WidgetHoleInfo } from '../../../dom';
import {
  ADAPTED_REGISTRY_WIDGETS,
  collectNodeWrapperDescriptors,
  componentDomSpec,
  HIDDEN_BOUNDARY_DETACH_COUNTS,
  isBlockElementNode,
  isOwnEditableActive,
  isUnknownPreservedElement,
  isValidReactComponent,
  normalizeRoot,
  hasAnyNodeWrappers,
  hasDOMSelectionInEl,
  PlateViewRenderersContext,
  PortalContainerContext,
  PortalPlaceholderContext,
  PortalReadOnlyContext,
  type PortalViewDispatcher,
  PortalViewDispatcherContext,
  resolveNodePath,
  subscribeRootFocus,
  TABLE_INLINE_CHILD_TYPES,
  TABLE_ROW_TYPES,
  ViewAttributesContext,
} from '../../../react/plate-view-shared';
import { adaptUnknownWidget } from '../../../react/unknown-widget';
import {
  createPortalViewDispatcher,
  useLiveNodePath,
} from '../../../react/widget-subscriptions';
import type {
  BoundWidgetConfig,
  WidgetComponentProps,
} from '../../../react/widgets';
import {
  getAdaptedNodeMeta,
  DefaultPromotedElement,
  renderAdaptedWidgetBody,
} from './component';
import {
  detachHiddenTableWrapper,
  invertWidgetChromeEditable,
  isEditableFocusedElement,
  retainHiddenContentDOMDetach,
} from './content-hole';
import {
  buildElementSpecFn,
  buildLeafSpecFn,
  hasDynamicDomSpecRegistryComponent,
  isRegistryWidgetElement,
} from './dom-spec';
import { syncRegistryHost, syncWidgetVoidHostEffect, widgetHost } from './host';
import { hasReactMarks, isCodeBoundary, ReactMarkPortals } from './marks';
import {
  isPathCoveredBySelectionInRoot,
  matchesWrapperDesc,
  subscribeWrappers,
  voidWidgetBody,
} from './renderers';

function ownsPlaceholder(component: object): boolean {
  return ADAPTED_REGISTRY_WIDGETS.has(component);
}

const CACHE_KIT =
  /*#__PURE__*/
  new WeakMap<object, React.ComponentType<WidgetComponentProps<any>>>();
const CACHE_SLICE =
  /*#__PURE__*/
  new WeakMap<object, React.ComponentType<WidgetComponentProps<any>>>();
const CACHE_VOID =
  /*#__PURE__*/
  new WeakMap<object, React.ComponentType<WidgetComponentProps<any>>>();
const ADAPTER_CACHES = [CACHE_KIT, CACHE_SLICE, CACHE_VOID] as const;

function subscribeEmptyBlockInjects(
  editor: Editor,
  dispatcher: PortalViewDispatcher | null,
  nodeKey: NodeKey,
  bump: () => void
): () => void {
  const stopNode = dispatcher
    ? dispatcher.subscribeKey(nodeKey, bump)
    : editor.subscribe((commit) => {
        if (commit.selectionChanged || commit.docChanged) bump();
      });
  const stopFocus = dispatcher
    ? dispatcher.subscribeFocus(bump)
    : subscribeEditorViewState(editor, bump);
  const stopRoot = subscribeRootFocus(editor, bump);
  return () => {
    stopNode();
    stopFocus();
    stopRoot();
  };
}

function attachTableWidgetDetachEffect(
  editor: Editor,
  contentDOM: HTMLElement | null,
  isTableWidget: boolean,
  tableRef: React.RefObject<{ readonly path: Path; readonly readOnly: boolean }>
): (() => void) | undefined {
  if (!isTableWidget || !contentDOM) return undefined;
  const release = retainHiddenContentDOMDetach(contentDOM);
  const sel = selectionGet(editor);
  if (
    sel?.kind === 'text' &&
    !tableRef.current.readOnly &&
    pathStartsWith(sel.anchor.path, tableRef.current.path)
  ) {
    const domHost = editor.getPort(DOMHostPort);
    const editableEl = domHost?.editable?.() ?? null;
    if (
      editableEl instanceof HTMLElement &&
      isEditableFocusedElement(editableEl)
    ) {
      domHost?.focus?.({ preventScroll: true });
    }
  }
  return release;
}

function adaptRegistryComponent(
  TargetComponent: React.ComponentType<any>,
  sliceBlockChildren = false,
  voidOnly = false
): React.ComponentType<WidgetComponentProps<any>> {
  const cache = ADAPTER_CACHES[voidOnly ? 2 : sliceBlockChildren ? 1 : 0];
  const cached = cache.get(TargetComponent as object);
  if (cached) return cached;

  const AdaptedComponent: React.ComponentType<WidgetComponentProps<any>> = (
    props
  ) => {
    const { contentDOM, editor, node, nodeKey } = props;
    const attrs = useContext(ViewAttributesContext);
    const inheritedRenderers = useContext(PlateViewRenderersContext);
    const portalContainer = useContext(PortalContainerContext);
    const placeholderConfig = useContext(PortalPlaceholderContext);
    const readOnly = useContext(PortalReadOnlyContext);
    const dispatcher = useContext(PortalViewDispatcherContext);
    const { root } = inheritedRenderers;
    const [access] = useState(() => {
      let observed = false;
      return {
        observe: () => {
          observed = true;
        },
        isObserved: () => observed,
      };
    });
    const trackPath =
      !voidOnly &&
      node.children.every(isTextNode) &&
      !editor.state.schema.isVoid(node.type) &&
      node.type !== 'codeBlock';
    const path = useLiveNodePath(
      editor,
      dispatcher,
      node,
      nodeKey,
      root,
      undefined,
      trackPath ? access.isObserved : undefined
    );
    const focused = useSyncExternalStore(
      (onChange) => {
        if (!voidOnly) return () => {};
        if (dispatcher) return dispatcher.subscribeFocus(onChange);
        const u1 = subscribeEditorViewState(editor, onChange);
        const u2 = editor.subscribe(onChange);
        return () => {
          u1();
          u2();
        };
      },
      () => (voidOnly ? Boolean(isEditorFocused(editor)) : false),
      () => false
    );
    const selected = useSyncExternalStore(
      (onChange) =>
        !voidOnly
          ? () => {}
          : dispatcher
            ? dispatcher.subscribeSelectionForKey(nodeKey, onChange)
            : editor.subscribe(onChange),
      () =>
        voidOnly
          ? isPathCoveredBySelectionInRoot(path, root, selectionGet(editor))
          : false,
      () => false
    );
    const [preservedContentDOM, setPreservedContentDOM] =
      useState<HTMLElement | null>(contentDOM);
    if (!voidOnly && contentDOM && contentDOM !== preservedContentDOM) {
      setPreservedContentDOM(contentDOM);
    }
    const meta = getAdaptedNodeMeta(editor, node, contentDOM);
    const [injectVersion, bumpInjectTick] = useReducer((t: number) => t + 1, 0);
    useLayoutEffect(
      () =>
        !voidOnly && meta.watchEmptyInjects
          ? subscribeEmptyBlockInjects(
              editor,
              dispatcher,
              nodeKey,
              bumpInjectTick
            )
          : undefined,
      [dispatcher, editor, meta.watchEmptyInjects, nodeKey]
    );
    useLayoutEffect(() => {
      if (!voidOnly && !meta.isVoid && contentDOM) {
        invertWidgetChromeEditable(portalContainer, contentDOM, readOnly);
      }
      return syncWidgetVoidHostEffect(
        portalContainer,
        contentDOM,
        voidOnly ? 'void' : 'registry',
        meta.isInline,
        readOnly,
        voidOnly || meta.isVoid
      );
    }, [contentDOM, meta.isInline, meta.isVoid, portalContainer, readOnly]);
    const tableRef = useRef({ path, readOnly });
    useLayoutEffect(() => {
      tableRef.current = { path, readOnly };
    });
    useLayoutEffect(
      () =>
        !voidOnly
          ? attachTableWidgetDetachEffect(
              editor,
              contentDOM,
              meta.isTableWidget,
              tableRef
            )
          : undefined,
      [contentDOM, editor, meta.isTableWidget]
    );
    if (voidOnly) {
      return voidWidgetBody(
        TargetComponent,
        editor,
        node,
        nodeKey,
        path,
        root,
        meta.isInline,
        readOnly,
        focused,
        selected,
        inheritedRenderers
      );
    }
    return renderAdaptedWidgetBody(
      TargetComponent,
      sliceBlockChildren,
      props,
      meta,
      path,
      () => {
        access.observe();
        if (plateNodeKey(editor, path, root) === nodeKey) return path;
        return resolveNodePath(editor, node, nodeKey, root) ?? path;
      },
      contentDOM ?? preservedContentDOM,
      readOnly,
      // React Compiler must invalidate the body when only injected props change.
      injectVersion,
      attrs?.get(nodeKey),
      inheritedRenderers,
      placeholderConfig
    );
  };
  if (!voidOnly) ADAPTED_REGISTRY_WIDGETS.add(AdaptedComponent);
  cache.set(TargetComponent as object, AdaptedComponent);
  return AdaptedComponent;
}

const adaptVoidComponent = (comp: React.ComponentType<any>) =>
  adaptRegistryComponent(comp, false, true);

const DefaultPromotedWidget =
  /*#__PURE__*/
  adaptRegistryComponent(DefaultPromotedElement);

function hasMatchingNodeWrapper(
  editor: Editor,
  element: ElementNode,
  path: Path
): boolean {
  for (const desc of collectNodeWrapperDescriptors(editor, 'wrapNode')) {
    if (matchesWrapperDesc(desc, editor, element, path)) return true;
  }
  for (const desc of collectNodeWrapperDescriptors(
    editor,
    'wrapNodeChildren'
  )) {
    const domSpecFn = (
      desc.component as unknown as {
        readonly domSpec?: (ctx: {
          readonly editor: Editor;
          readonly element: ElementNode;
          readonly path: Path;
        }) => unknown;
      }
    )?.domSpec;
    if (typeof domSpecFn === 'function') {
      try {
        if (domSpecFn({ editor, element, path }) === null) return true;
      } catch {
        // ignore domSpec errors
      }
      continue;
    }
    if (matchesWrapperDesc(desc, editor, element, path)) return true;
  }
  return false;
}

function mergePluginComponentsIntoWidgetMap(
  plugins: CompiledPlugins,
  merged: Map<string, BoundWidgetConfig<any>>
): void {
  const components = plugins.getFacet(componentFacet);
  if (!components.size) return;
  const renderStaticByType = plugins.getFacet(renderStaticFacet);
  for (const [type, rawComp] of components) {
    if (
      merged.has(type) ||
      !isValidReactComponent(rawComp) ||
      componentDomSpec(rawComp)
    ) {
      continue;
    }
    const staticEntry = renderStaticByType.get(type);
    merged.set(type, {
      component: adaptRegistryComponent(rawComp),
      eager: true,
      ...(staticEntry
        ? {
            renderStatic: (el: ElementNode, childrenHtml: string) =>
              staticEntry.render(el, childrenHtml, staticEntry.options),
          }
        : {}),
    });
  }
  for (const group of [
    ['td', 'tableCell', 'th', 'tableHeaderCell'],
    ['image', 'img'],
  ] as const) {
    const cfg = merged.get(group[0]) ?? merged.get(group[1]);
    if (cfg) {
      for (const k of group) if (!merged.has(k)) merged.set(k, cfg);
    }
  }
}
function shouldSkipTableChildWidgetHole(
  editor: Editor,
  el: ElementNode,
  path: Path | null | undefined,
  root: string | undefined,
  hasTableWidget: boolean
): boolean {
  if (
    !hasTableWidget ||
    !TABLE_INLINE_CHILD_TYPES.has(el.type) ||
    !hasModelTableAncestorPath(editor, path, root)
  ) {
    return false;
  }
  if (TABLE_ROW_TYPES.has(el.type)) {
    return true;
  }
  return (
    el.children.length > 0 &&
    el.children.every((ch: Descendant) => isBlockElementNode(editor, ch))
  );
}

function hasLogicalTableAncestor(node: HTMLElement | null): boolean {
  let cur: HTMLElement | null = node;
  let depth = 0;
  while (cur && depth < 64) {
    if (
      cur.tagName === 'TABLE' ||
      cur.getAttribute('data-node-type') === 'table'
    ) {
      return true;
    }
    cur =
      cur.parentElement ??
      (cur as { readonly __edLogicalParent?: HTMLElement | null })
        .__edLogicalParent ??
      null;
    depth += 1;
  }
  return false;
}

function hasModelTableAncestorPath(
  editor: Editor,
  path: Path | null | undefined,
  root: string | undefined
): boolean {
  if (!path || path.length <= 1) return false;
  for (let len = path.length - 1; len >= 1; len -= 1) {
    const ancestor = nodeGet(editor, path.slice(0, len), root);
    if (ancestor && isElementNode(ancestor) && ancestor.type === 'table') {
      return true;
    }
  }
  return false;
}

function shouldSkipTableInlineChildHole(
  editor: Editor,
  hole: WidgetHoleInfo,
  root: string | undefined
): boolean {
  return (
    TABLE_INLINE_CHILD_TYPES.has(hole.node.type) &&
    (hasLogicalTableAncestor(hole.container) ||
      hasModelTableAncestorPath(
        editor,
        resolveNodePath(editor, hole.node, hole.key, root),
        root
      ))
  );
}

function detachTableHoleIfMounted(
  hole: WidgetHoleInfo,
  mounted: boolean
): void {
  if (
    hole.node.type === 'table' &&
    hole.contentDOM &&
    hole.node.children.length > 0 &&
    (mounted || (HIDDEN_BOUNDARY_DETACH_COUNTS.get(hole.contentDOM) ?? 0) > 0)
  ) {
    detachHiddenTableWrapper(hole.contentDOM);
  }
}

function mergeComponentsIntoWidgetMap(
  plugins: CompiledPlugins,
  schema: CompiledSchema,
  merged: Map<string, BoundWidgetConfig<any>>,
  components: Readonly<Record<string, React.ComponentType<any>>> | undefined
): void {
  mergePluginComponentsIntoWidgetMap(plugins, merged);
  if (!components) return;
  for (const [type, comp] of Object.entries(components)) {
    merged.set(type, {
      component: schema.isVoid(type)
        ? adaptVoidComponent(comp)
        : adaptRegistryComponent(comp, true),
      eager: true,
    });
  }
}

function resolveFallbackWidget(
  activePlugins: CompiledPlugins,
  type: string,
  needsRegistry: boolean,
  hasRenderPlaceholder: boolean
): React.ComponentType<WidgetComponentProps<any>> | null {
  const raw = activePlugins.getFacet(componentFacet).get(type);
  if (isValidReactComponent(raw)) return adaptRegistryComponent(raw);
  return needsRegistry || hasRenderPlaceholder ? DefaultPromotedWidget : null;
}

function syncPortalMountSelection(
  el: HTMLElement,
  editor: Editor,
  root: string | undefined,
  pointerDownInEditable: boolean,
  syncSelectionToDOM: (() => void) | undefined
): void {
  if (
    pointerDownInEditable ||
    !isOwnEditableActive(el, el.ownerDocument?.activeElement)
  ) {
    return;
  }
  const sel = selectionGet(editor);
  if (
    sel?.kind !== 'text' ||
    normalizeRoot(sel.root) !== normalizeRoot(root) ||
    (sel.anchor.offset === sel.focus.offset &&
      pathEquals(sel.anchor.path, sel.focus.path))
  ) {
    return;
  }
  if (!hasDOMSelectionInEl(el, true)) syncSelectionToDOM?.();
}

function hasRegistryComponent(
  editor: Editor,
  el: ElementNode,
  hasUnknown: boolean
): boolean {
  return Boolean(
    (hasUnknown && isUnknownPreservedElement(editor, el)) ||
    isValidReactComponent(facet(editor, componentFacet).get(el.type))
  );
}

function isRegistryHole(
  editor: Editor,
  el: ElementNode,
  path: Path,
  root: string | undefined,
  hasTable: boolean,
  hasUnknown: boolean,
  hasWrapNode: boolean
): boolean | 'skip' {
  if (shouldSkipTableChildWidgetHole(editor, el, path, root, hasTable)) {
    return 'skip';
  }
  return Boolean(
    (hasUnknown && isUnknownPreservedElement(editor, el)) ||
    (hasWrapNode && hasMatchingNodeWrapper(editor, el, path)) ||
    isRegistryWidgetElement(editor, el, path)
  );
}

export const registryHost = {
  DefaultPromotedWidget,
  ReactMarkPortals,
  adaptRegistryComponent,
  adaptUnknownWidget,
  adaptVoidComponent,
  buildElementSpecFn,
  buildLeafSpecFn,
  createPortalViewDispatcher,
  detachHiddenTableWrapper,
  detachTableHoleIfMounted,
  hasAnyNodeWrappers,
  hasDynamicDomSpecRegistryComponent,
  hasMatchingNodeWrapper,
  hasReactMarks,
  hasRegistryComponent,
  isCodeBoundary,
  isRegistryHole,
  isRegistryWidgetElement,
  isUnknownPreservedElement,
  mergeComponentsIntoWidgetMap,
  ownsPlaceholder,
  resolveFallbackWidget,
  shouldSkipTableInlineChildHole,
  subscribeWrappers,
  syncPortalMountSelection,
  syncRegistryHost,
  widgetHost,
};
