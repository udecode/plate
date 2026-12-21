import React, {
  useContext,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from 'react';

import {
  type CompiledKit,
  type Descendant,
  DOMHostPort,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathEquals,
  pathStartsWith,
  subscribeEditorViewState,
} from '../core';
import type { WidgetHoleInfo } from '../dom';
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
} from '../react/plate-view-shared';
import { adaptUnknownWidget } from '../react/unknown-widget';
import { useLiveNodePath } from '../react/widget-subscriptions';
import type { BoundWidgetConfig, WidgetComponentProps } from '../react/widgets';
import {
  getAdaptedNodeMeta,
  DefaultPromotedElement,
  renderAdaptedWidgetBody,
} from './registry-component';
import {
  detachHiddenTableWrapper,
  invertWidgetChromeEditable,
  isEditableFocusedElement,
  retainHiddenContentDOMDetach,
} from './registry-content';
import {
  buildElementSpecFn,
  buildLeafSpecFn,
  hasDynamicDomSpecRegistryComponent,
  isRegistryWidgetElement,
} from './registry-dom-spec';
import { syncWidgetVoidHostEffect } from './registry-host';
import { adaptVoidComponent, matchesWrapperDesc } from './registry-renderers';

export function ownsPlaceholder(component: object): boolean {
  return ADAPTED_REGISTRY_WIDGETS.has(component);
}

const REGISTRY_ADAPTER_CACHE =
  /*#__PURE__*/
  new WeakMap<object, React.ComponentType<WidgetComponentProps<any>>>();
const REGISTRY_SLICE_ADAPTER_CACHE =
  /*#__PURE__*/
  new WeakMap<object, React.ComponentType<WidgetComponentProps<any>>>();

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
  const sel = editor.read.selection();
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

export function adaptRegistryComponent(
  TargetComponent: React.ComponentType<any>,
  sliceBlockChildren = false
): React.ComponentType<WidgetComponentProps<any>> {
  const cache = sliceBlockChildren
    ? REGISTRY_SLICE_ADAPTER_CACHE
    : REGISTRY_ADAPTER_CACHE;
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
    // A sibling insertion changes every following path. Text blocks that never
    // read their path can keep their existing render and subscribe via usePath.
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
      node.children.every(isTextNode) &&
      !editor.kit.schema.isVoid(node.type) &&
      node.type !== 'codeBlock';
    const path = useLiveNodePath(
      editor,
      dispatcher,
      node,
      nodeKey,
      inheritedRenderers.root,
      undefined,
      trackPath ? access.isObserved : undefined
    );
    const [preservedContentDOM, setPreservedContentDOM] =
      useState<HTMLElement | null>(contentDOM);
    if (contentDOM && contentDOM !== preservedContentDOM) {
      setPreservedContentDOM(contentDOM);
    }
    const meta = getAdaptedNodeMeta(editor, node, contentDOM);
    const [injectVersion, bumpInjectTick] = useReducer((t: number) => t + 1, 0);
    useLayoutEffect(
      () =>
        meta.watchEmptyInjects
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
      if (!meta.isVoid && contentDOM) {
        invertWidgetChromeEditable(portalContainer, contentDOM, readOnly);
      }
      return syncWidgetVoidHostEffect(
        portalContainer,
        contentDOM,
        'registry',
        meta.isInline,
        readOnly,
        meta.isVoid
      );
    }, [contentDOM, meta.isInline, meta.isVoid, portalContainer, readOnly]);
    const tableRef = useRef({ path, readOnly });
    useLayoutEffect(() => {
      tableRef.current = { path, readOnly };
    });
    useLayoutEffect(
      () =>
        attachTableWidgetDetachEffect(
          editor,
          contentDOM,
          meta.isTableWidget,
          tableRef
        ),
      [contentDOM, editor, meta.isTableWidget]
    );
    return renderAdaptedWidgetBody(
      TargetComponent,
      sliceBlockChildren,
      props,
      meta,
      path,
      () => {
        access.observe();
        if (editor.read.key(path, inheritedRenderers.root) === nodeKey) {
          return path;
        }
        return (
          resolveNodePath(editor, node, nodeKey, inheritedRenderers.root) ??
          path
        );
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
  ADAPTED_REGISTRY_WIDGETS.add(AdaptedComponent);
  cache.set(TargetComponent as object, AdaptedComponent);
  return AdaptedComponent;
}

export const DefaultPromotedWidget =
  /*#__PURE__*/
  adaptRegistryComponent(DefaultPromotedElement);

export function hasMatchingNodeWrapper(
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

export function mergeKitComponentsIntoWidgetMap(
  kit: CompiledKit,
  merged: Map<string, BoundWidgetConfig<any>>
): void {
  if (!kit.components?.size) return;
  for (const [type, rawComp] of kit.components) {
    if (
      merged.has(type) ||
      !isValidReactComponent(rawComp) ||
      componentDomSpec(rawComp)
    ) {
      continue;
    }
    const kitStatic = kit.renderStaticByType.get(type);
    merged.set(type, {
      component: adaptRegistryComponent(rawComp),
      eager: true,
      ...(kitStatic
        ? {
            renderStatic: (el: ElementNode, childrenHtml: string) =>
              kitStatic.render(el, childrenHtml, kitStatic.options),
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
export function shouldSkipTableChildWidgetHole(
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
    const ancestor = editor.read.node(path.slice(0, len), root);
    if (ancestor && isElementNode(ancestor) && ancestor.type === 'table') {
      return true;
    }
  }
  return false;
}

export function shouldSkipTableInlineChildHole(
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

export {
  buildElementSpecFn,
  buildLeafSpecFn,
  hasDynamicDomSpecRegistryComponent,
  isRegistryWidgetElement,
};
export { adaptVoidComponent } from './registry-renderers';
export {
  isCodeBoundary,
  hasReactMarks,
  ReactMarkPortals,
} from './registry-marks';
export { createPortalViewDispatcher } from '../react/widget-subscriptions';
export { detachHiddenTableWrapper } from './registry-content';
export { hasAnyNodeWrappers } from '../react/plate-view-shared';
export { subscribeWrappers } from './registry-wrappers';

export function detachTableHoleIfMounted(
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

export function mergeComponentsIntoWidgetMap(
  kit: CompiledKit,
  merged: Map<string, BoundWidgetConfig<any>>,
  components: Readonly<Record<string, React.ComponentType<any>>> | undefined
): void {
  mergeKitComponentsIntoWidgetMap(kit, merged);
  if (!components) return;
  for (const [type, comp] of Object.entries(components)) {
    merged.set(type, {
      component: kit.schema.isVoid(type)
        ? adaptVoidComponent(comp)
        : adaptRegistryComponent(comp, true),
      eager: true,
    });
  }
}

export function resolveFallbackWidget(
  activeKit: CompiledKit,
  type: string,
  needsRegistry: boolean,
  hasRenderPlaceholder: boolean
): React.ComponentType<WidgetComponentProps<any>> | null {
  const raw = activeKit.components?.get(type);
  if (isValidReactComponent(raw)) return adaptRegistryComponent(raw);
  return needsRegistry || hasRenderPlaceholder ? DefaultPromotedWidget : null;
}

export function syncPortalMountSelection(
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
  const sel = editor.read.selection();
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

export function hasRegistryComponent(
  editor: Editor,
  el: ElementNode,
  hasUnknown: boolean
): boolean {
  return Boolean(
    (hasUnknown && isUnknownPreservedElement(editor, el)) ||
    isValidReactComponent(editor.kit.components?.get(el.type))
  );
}

export function isRegistryHole(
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

export { adaptUnknownWidget, isUnknownPreservedElement };
export { syncRegistryHost } from './registry-host';
