import React, {
  createElement,
  Fragment,
  useContext,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  type Commit,
  type CompiledKit,
  type Descendant,
  type DOMElementSpecHint,
  DOMHostPort,
  type DOMLeafSpecHint,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  pathStartsWith,
  sanitizeHtmlFragment,
  subscribeEditorViewState,
  type Selection,
  type TextNode,
} from '../core';
import { escapeHtmlAttr } from '../core/html';
import {
  type DOMSpec,
  getMountedViewsForEditor,
  type MountedBlockSlotView,
  type WidgetHoleInfo,
} from '../dom';
import { toDOMPoint } from '../dom/reconciler';
import {
  writeDOMSelectionPoints,
  writeEditableDOMSelection,
} from '../dom/selection-writes';
import { useEditor } from './context';
import type {
  ExternalTextAdapter,
  ExternalTextOptions,
} from './external-text-host';
import {
  defaultRenderPlaceholder,
  PlaceholderPortalWrapper,
} from './plate-view-overlay-primitives';
import {
  ADAPTED_REGISTRY_WIDGETS,
  clearAttrs,
  clearWidgetContentDOMLogicalParent,
  collectNodeWrapperDescriptors,
  comparePoints,
  ContentBoundaryOwnerContext,
  type ContentRootSlotOptions,
  ElementContext,
  EXPLICIT_CONTENT_BOUNDARY_DOMS,
  getDocumentSelection,
  getLoadedCrossRootRuntimeModule,
  getLoadedExternalTextHostModule,
  getRegisteredPlateViewComponent,
  getRenderElementDomSpecFn,
  hasDOMSelectionInEl,
  HIDDEN_BOUNDARY_DETACH_COUNTS,
  HIDDEN_BOUNDARY_RESTORE_INFO,
  type HiddenBoundaryEntry,
  HiddenBoundaryRegistryContext,
  isBlockElementNode,
  isInjectEntryDisabledInReadOnly,
  isInsideNonEditableDescendant,
  isNativeTextControlElement,
  isOwnEditableActive,
  isSetContentRootSlot,
  isUnknownPreservedElement,
  isValidReactComponent,
  LazyExternalTextBridgeContext,
  linkWidgetContentDOM,
  loadCrossRootRuntimeModule,
  loadExternalTextHostModule,
  matchesInjectTargetPlugin,
  MOUNTED_HANDLE_BY_EDITABLE,
  type NodeWrapperDescriptor,
  normalizeRoot,
  PlateViewRenderersContext,
  type PlateViewRenderersContextValue,
  PortalContainerContext,
  PortalPlaceholderContext,
  PortalReadOnlyContext,
  type PortalViewDispatcher,
  PortalViewDispatcherContext,
  resolveNodePath,
  restoreDOMSelectionIfDisturbed,
  setElementDisplay,
  snapshotDOMSelectionInSubtree,
  subscribeRootFocus,
  subscribeSet,
  syncAttr,
  syncAttrs,
  TABLE_INLINE_CHILD_TYPES,
  TABLE_ROW_TYPES,
  useLazyModule,
} from './plate-view-shared';
import type { BoundWidgetConfig, WidgetComponentProps } from './widgets';

export { isUnknownPreservedElement };

const REGISTRY_ADAPTER_CACHE =
  /*#__PURE__*/
  new WeakMap<object, React.ComponentType<WidgetComponentProps<any>>>();
const REGISTRY_SLICE_ADAPTER_CACHE =
  /*#__PURE__*/
  new WeakMap<object, React.ComponentType<WidgetComponentProps<any>>>();
const REACT_MEMO_TYPE = Symbol.for('react.memo');
const REACT_FORWARD_REF_TYPE = Symbol.for('react.forward_ref');
const LEAF_CHILD_SENTINEL = Symbol('editor.leaf.child');

function wrapElementContext(
  element: ElementNode,
  nodeKey: NodeKey,
  path: Path,
  root: string | undefined,
  children: React.ReactNode,
  key?: string
): React.ReactElement {
  return createElement(
    ElementContext.Provider,
    { ...(key ? { key } : {}), value: { element, nodeKey, path, root } },
    children
  );
}

function reinsertBeforeSibling(
  parent: ParentNode,
  target: Node,
  nextSibling: ChildNode | null
): void {
  if (nextSibling?.parentNode === parent && 'before' in nextSibling) {
    nextSibling.before(target);
  } else {
    parent.appendChild(target);
  }
}

function getHiddenTableWrapper(contentDOM: HTMLElement): HTMLElement | null {
  const rawParent = contentDOM.parentNode;
  return rawParent instanceof HTMLElement &&
    rawParent.tagName === 'TABLE' &&
    rawParent.parentElement?.hasAttribute('data-widget-key')
    ? rawParent
    : null;
}

const PATH_KEY_CACHE =
  /*#__PURE__*/
  new Map<string, Path>();

function parsePathKey(key: string): Path {
  if (!key) return [];
  let cached = PATH_KEY_CACHE.get(key);
  if (!cached) {
    if (PATH_KEY_CACHE.size >= 512) PATH_KEY_CACHE.clear();
    cached = key.split(',').map(Number);
    PATH_KEY_CACHE.set(key, cached);
  }
  return cached;
}

function getPluginInstance(editor: Editor, key: string): unknown {
  const entry = editor.kit.pluginsByKey.get(key);
  return entry ? editor.plugin(entry.handle) : undefined;
}

function useLiveNodePath(
  editor: Editor,
  dispatcher: PortalViewDispatcher | null,
  node: ElementNode,
  nodeKey: NodeKey,
  root: string | undefined,
  fallbackPath?: Path
): Path {
  const fallbackKey = fallbackPath ? fallbackPath.join(',') : '0';
  const livePathKey = useSyncExternalStore(
    (onChange) =>
      dispatcher
        ? dispatcher.subscribePath(onChange)
        : editor.subscribe(onChange),
    () =>
      (
        resolveNodePath(editor, node, nodeKey, root) ??
        fallbackPath ?? [0]
      ).join(','),
    () => fallbackKey
  );
  return parsePathKey(livePathKey);
}

function resolveWidgetHostEl(
  portalContainer: HTMLElement | null,
  contentDOM: HTMLElement | null
): HTMLElement | null {
  return (
    portalContainer?.parentElement ??
    (contentDOM?.closest?.('[data-widget-key]') as HTMLElement | null) ??
    null
  );
}

function attachVoidHostDragGuard(hostEl: HTMLElement): () => void {
  const onPointerDownCapture = (event: PointerEvent) => {
    const { target } = event;
    const pressInEditable =
      target instanceof HTMLElement &&
      (isNativeTextControlElement(target) ||
        Boolean(target.closest('input, textarea, select')) ||
        Boolean(
          target.isContentEditable &&
          (() => {
            const nearestEd = target.closest('[data-editor="true"]');
            return (
              nearestEd !== null &&
              nearestEd !== hostEl &&
              hostEl.contains(nearestEd)
            );
          })()
        ));
    hostEl.style.setProperty(
      '-webkit-user-drag',
      pressInEditable ? 'none' : ''
    );
  };
  hostEl.addEventListener('pointerdown', onPointerDownCapture, true);
  return () => {
    hostEl.removeEventListener('pointerdown', onPointerDownCapture, true);
    hostEl.style.removeProperty('-webkit-user-drag');
  };
}

function recordHiddenRestore(
  contentDOM: HTMLElement,
  widgetHost: HTMLElement,
  target: HTMLElement
): void {
  if (!HIDDEN_BOUNDARY_RESTORE_INFO.has(contentDOM)) {
    HIDDEN_BOUNDARY_RESTORE_INFO.set(contentDOM, {
      nextSibling: target.nextSibling,
      parent: widgetHost,
      target,
    });
  }
  linkWidgetContentDOM(contentDOM, widgetHost);
}

function setCE(el: Element, readOnly: boolean): void {
  if (readOnly) {
    if (el.getAttribute('contenteditable') === 'true') {
      el.removeAttribute('contenteditable');
    }
  } else {
    el.setAttribute('contenteditable', 'true');
  }
}

function isEditableFocusedElement(editable: HTMLElement | null): boolean {
  if (!editable) return false;
  const activeEl = editable.ownerDocument.activeElement;
  if (activeEl === editable) return true;
  if (
    !isOwnEditableActive(editable, activeEl) ||
    !activeEl ||
    isInsideNonEditableDescendant(editable, activeEl) ||
    activeEl.closest('[data-foreign-surface]')
  ) {
    return false;
  }
  return !(
    activeEl instanceof HTMLElement && isNativeTextControlElement(activeEl)
  );
}

function syncContentDOMEditable(
  host: HTMLElement | null,
  contentDOM: HTMLElement,
  readOnly: boolean
): void {
  if (readOnly) {
    setCE(contentDOM, true);
    return;
  }
  if (contentDOM.hasAttribute('data-editor-spacer')) {
    if (contentDOM.hasAttribute('contenteditable')) {
      contentDOM.removeAttribute('contenteditable');
    }
    return;
  }
  let insideNonEditable = false;
  for (
    let p = host?.parentElement ?? null;
    p && p.getAttribute('data-editor') !== 'true';
    p = p.parentElement
  ) {
    const ce = p.getAttribute('contenteditable');
    if (ce === 'false') {
      insideNonEditable = true;
      break;
    }
    if (ce === 'true' || ce === '') break;
  }
  if (insideNonEditable) {
    setCE(contentDOM, false);
  } else if (contentDOM.hasAttribute('contenteditable')) {
    contentDOM.removeAttribute('contenteditable');
  }
}

export function detachHiddenTableWrapper(contentDOM: HTMLElement): void {
  const tableWrapper = getHiddenTableWrapper(contentDOM);
  if (!tableWrapper?.parentElement) return;
  recordHiddenRestore(contentDOM, tableWrapper.parentElement, tableWrapper);
  tableWrapper.remove();
}

function retainHiddenContentDOMDetach(contentDOM: HTMLElement): () => void {
  HIDDEN_BOUNDARY_DETACH_COUNTS.set(
    contentDOM,
    (HIDDEN_BOUNDARY_DETACH_COUNTS.get(contentDOM) ?? 0) + 1
  );
  EXPLICIT_CONTENT_BOUNDARY_DOMS.add(contentDOM);
  const rawParent = contentDOM.parentNode;
  const existingRestore = HIDDEN_BOUNDARY_RESTORE_INFO.get(contentDOM);
  if (
    rawParent &&
    !(
      existingRestore?.target !== undefined &&
      existingRestore.target === rawParent &&
      !existingRestore.target.parentNode
    )
  ) {
    const tableWrapper = getHiddenTableWrapper(contentDOM);
    const detachTarget = tableWrapper ?? contentDOM;
    const widgetHost = tableWrapper
      ? tableWrapper.parentElement
      : rawParent instanceof HTMLElement &&
          rawParent.hasAttribute('data-widget-key')
        ? rawParent
        : null;
    if (widgetHost) recordHiddenRestore(contentDOM, widgetHost, detachTarget);
    detachTarget.remove();
  }
  return () => {
    const next = (HIDDEN_BOUNDARY_DETACH_COUNTS.get(contentDOM) ?? 1) - 1;
    if (next > 0) {
      HIDDEN_BOUNDARY_DETACH_COUNTS.set(contentDOM, next);
      return;
    }
    HIDDEN_BOUNDARY_DETACH_COUNTS.delete(contentDOM);
    EXPLICIT_CONTENT_BOUNDARY_DOMS.delete(contentDOM);
    const info = HIDDEN_BOUNDARY_RESTORE_INFO.get(contentDOM);
    HIDDEN_BOUNDARY_RESTORE_INFO.delete(contentDOM);
    const sliceState = (
      contentDOM as {
        readonly __edSliceState?: { readonly slices: ReadonlySet<unknown> };
      }
    ).__edSliceState;
    const restoreTarget = info?.target ?? contentDOM;
    if (
      !restoreTarget.parentNode &&
      !(sliceState && sliceState.slices.size > 0) &&
      info &&
      info.parent instanceof HTMLElement &&
      info.parent.isConnected
    ) {
      reinsertBeforeSibling(info.parent, restoreTarget, info.nextSibling);
    }
  };
}

function syncWidgetVoidHostEffect(
  portalContainer: HTMLElement | null,
  contentDOM: HTMLElement | null,
  mode: 'registry' | 'unknown' | 'void',
  inline: boolean,
  readOnly: boolean,
  isVoid: boolean
): () => void {
  const hostEl = resolveWidgetHostEl(portalContainer, contentDOM);
  const prevContentDisplay = contentDOM?.style.display ?? '';
  const prevHostDisplay = hostEl?.style.display ?? '';
  const prevPortalDisplay = portalContainer?.style.display ?? '';
  let detachDragGuard: (() => void) | null = null;
  if (mode === 'unknown' && contentDOM) {
    setElementDisplay(contentDOM, 'none');
    syncAttrs(contentDOM, [
      ['contenteditable', 'false'],
      ['aria-hidden', 'true'],
    ]);
  }
  if (hostEl) {
    syncAttr(
      hostEl,
      'data-editor-void',
      mode !== 'registry' || isVoid ? 'true' : null
    );
    if (mode !== 'registry') {
      syncAttr(
        hostEl,
        'contenteditable',
        mode === 'unknown' || inline || readOnly ? 'false' : null
      );
      if (inline) setElementDisplay(hostEl, 'inline');
    }
    if (mode !== 'unknown') {
      const draggable = (mode === 'void' || isVoid) && !inline && !readOnly;
      syncAttr(hostEl, 'draggable', draggable ? 'true' : null);
      if (draggable) detachDragGuard = attachVoidHostDragGuard(hostEl);
    }
  }
  if (mode !== 'registry' && portalContainer && inline) {
    setElementDisplay(portalContainer, 'inline');
  }
  if (mode === 'registry' && isVoid && !inline && contentDOM) {
    const hasEditable =
      (contentDOM.textContent ?? '').replaceAll('\uFEFF', '').length > 0 ||
      contentDOM.querySelector(
        '[data-editor-node="element"], [data-widget-key]'
      ) !== null;
    if (!hasEditable) {
      const zw = contentDOM.querySelector<HTMLElement>(
        '[data-editor-zero-width]'
      );
      if (
        !zw ||
        zw.getAttribute('data-editor-zero-width') !== 'z' ||
        zw.querySelector('br') !== null
      ) {
        ensureBlockVoidZeroWidthText(contentDOM);
      }
    }
  }
  return () => {
    detachDragGuard?.();
    if (mode === 'unknown') {
      if (contentDOM) {
        setElementDisplay(contentDOM, prevContentDisplay);
        contentDOM.removeAttribute('aria-hidden');
      }
      if (hostEl) {
        clearAttrs(hostEl, ['contenteditable', 'data-editor-void']);
        if (inline) setElementDisplay(hostEl, prevHostDisplay);
      }
    } else if (mode === 'void' && hostEl) {
      if (inline) setElementDisplay(hostEl, prevHostDisplay);
      else syncAttr(hostEl, 'draggable', null);
    }
    if (mode !== 'registry' && portalContainer && inline) {
      setElementDisplay(portalContainer, prevPortalDisplay);
    }
  };
}

function renderUnknownElementBody(
  renderUnknownElement: (props: any) => React.ReactNode,
  node: ElementNode,
  nodeKey: NodeKey,
  path: Path,
  root: string | undefined,
  inline: boolean
): React.ReactElement {
  return wrapElementContext(
    node,
    nodeKey,
    path,
    root,
    createElement(
      Fragment,
      null,
      renderUnknownElement({
        attributes: {
          contentEditable: false,
          ...(inline ? { 'data-editor-inline': true } : {}),
          'data-editor-node': 'element',
          'data-editor-node-key': String(nodeKey),
          'data-editor-void': 'true',
          'data-node-key': String(nodeKey),
          'data-node-type': node.type,
          'data-unknown-element': node.type,
        },
        children: null,
        element: node,
        inline,
      })
    )
  );
}

export function adaptUnknownElementComponent(
  renderUnknownElement: (props: any) => React.ReactNode,
  root: string | undefined
): React.ComponentType<WidgetComponentProps<any>> {
  return ({ contentDOM, editor, node, nodeKey }) => {
    const portalContainer = useContext(PortalContainerContext);
    const path = resolveNodePath(editor, node, nodeKey, root) ?? [0];
    const parent =
      path.length > 1 ? editor.read.node(path.slice(0, -1), root) : null;
    const inline = Boolean(
      parent && isElementNode(parent) && parent.children.some(isTextNode)
    );
    useLayoutEffect(
      () =>
        syncWidgetVoidHostEffect(
          portalContainer,
          contentDOM,
          'unknown',
          inline,
          false,
          true
        ),
      [contentDOM, inline, portalContainer]
    );
    return renderUnknownElementBody(
      renderUnknownElement,
      node,
      nodeKey,
      path,
      root,
      inline
    );
  };
}

function LazyNestedContentRootSlot(props: {
  readonly attrs: Record<string, string | undefined>;
  readonly editor: Editor;
  readonly inheritedRenderers: PlateViewRenderersContextValue;
  readonly ownerPath?: Path;
  readonly ownerRoot?: string;
  readonly rootKey: string;
  readonly rootOpts?: ContentRootSlotOptions;
  readonly slotName: string;
}): React.ReactElement | null {
  const mod = useLazyModule(
    getLoadedCrossRootRuntimeModule,
    loadCrossRootRuntimeModule
  );
  const PlateViewComponent = mod ? getRegisteredPlateViewComponent() : null;
  return mod && PlateViewComponent
    ? createElement(mod.NestedContentRootSlot, { ...props, PlateViewComponent })
    : null;
}

function createContentRootSlot(
  editor: Editor,
  node: ElementNode,
  inheritedRenderers: PlateViewRenderersContextValue,
  fallbackSlot: React.ReactNode,
  ownerPath?: Path,
  ownerRoot?: string
) {
  return (slotName?: string, rootOpts?: ContentRootSlotOptions) => {
    if (!slotName) return fallbackSlot;
    const nodeRec = node as Record<string, unknown>;
    const readMap = (field: 'childRoots' | 'contentRoots') => {
      const m = nodeRec[field] as Record<string, unknown> | undefined;
      return m &&
        typeof m === 'object' &&
        Object.hasOwn(m, slotName) &&
        typeof m[slotName] === 'string'
        ? m[slotName]
        : undefined;
    };
    const rootKey =
      readMap('childRoots') ??
      readMap('contentRoots') ??
      (slotName === 'default' && typeof nodeRec.childRoot === 'string'
        ? nodeRec.childRoot
        : undefined) ??
      slotName;
    const attrs: Record<string, string | undefined> = {
      'data-editor-owner-root': ownerRoot ?? 'main',
      'data-editor-owner-slot': slotName,
      ...(rootOpts?.ariaLabel ? { 'aria-label': rootOpts.ariaLabel } : {}),
      ...(rootOpts?.id ? { id: rootOpts.id } : {}),
      ...(isSetContentRootSlot(editor, node.type, slotName)
        ? { 'data-editor-root-structure': 'set' }
        : {}),
      ...(ownerPath ? { 'data-editor-owner-path': ownerPath.join(',') } : {}),
    };
    return createElement(LazyNestedContentRootSlot, {
      attrs,
      editor,
      inheritedRenderers,
      key: `slot-${slotName}`,
      ownerPath,
      ownerRoot,
      rootKey,
      rootOpts,
      slotName,
    });
  };
}

function isSelectionInTargetRoot(
  sel: Selection | null,
  root: string | undefined
): sel is Exclude<Selection, { readonly kind: 'record' }> {
  return Boolean(
    sel &&
    sel.kind !== 'record' &&
    normalizeRoot(sel.root) === normalizeRoot(root)
  );
}

function isPathCoveredBySelectionInRoot(
  path: Path,
  root: string | undefined,
  sel: Selection | null
): boolean {
  if (!isSelectionInTargetRoot(sel, root)) return false;
  if (sel.kind === 'node') return sel.paths.some((p) => pathEquals(p, path));
  if (sel.kind === 'text') {
    const cmp = pathCompare(sel.anchor.path, sel.focus.path);
    const startPath = cmp <= 0 ? sel.anchor.path : sel.focus.path;
    const endPath = cmp <= 0 ? sel.focus.path : sel.anchor.path;
    return (
      pathCompare(startPath.slice(0, path.length), path) <= 0 &&
      pathCompare(path, endPath.slice(0, path.length)) <= 0
    );
  }
  if (sel.kind === 'multi-range') {
    return sel.ranges.some((r) =>
      isPathCoveredBySelectionInRoot(path, root, {
        anchor: r.anchor,
        focus: r.focus,
        kind: 'text',
        ...(sel.root !== undefined ? { root: sel.root } : {}),
      })
    );
  }
  return false;
}

function renderVoidWidgetBody(
  renderVoid: (props: any) => React.ReactNode,
  editor: Editor,
  node: ElementNode,
  nodeKey: NodeKey,
  path: Path,
  root: string | undefined,
  inline: boolean,
  readOnly: boolean,
  focused: boolean,
  selected: boolean,
  inheritedRenderers: PlateViewRenderersContextValue
): React.ReactElement | null {
  const attributes: Record<string, unknown> = {
    contentEditable: false,
    ...(inline
      ? { 'data-editor-inline': true }
      : {
          draggable: !readOnly,
          onPointerDownCapture: (event: React.PointerEvent<HTMLElement>) => {
            if (readOnly || inline) return;
            const { target } = event;
            const pressInEditable =
              target instanceof HTMLElement &&
              (isNativeTextControlElement(target) || target.isContentEditable);
            event.currentTarget.style.setProperty(
              '-webkit-user-drag',
              pressInEditable ? 'none' : ''
            );
          },
        }),
    'data-node-key': String(nodeKey),
    'data-node-type': node.type,
    suppressContentEditableWarning: true,
  };
  const rendered = renderVoid({
    attributes,
    children: null,
    editor,
    element: node,
    focused,
    path,
    selected,
    slots: {
      contentRoot: createContentRootSlot(
        editor,
        node,
        inheritedRenderers,
        null,
        path,
        root
      ),
    },
  });
  if (rendered === null || rendered === undefined) return null;
  const rp = React.isValidElement(rendered)
    ? (rendered.props as Record<string, unknown> | null)
    : null;
  const hasVoidAttr = Boolean(
    rp &&
    (rp['data-editor-void'] === 'true' ||
      rp['data-node-key'] === String(nodeKey))
  );
  return wrapElementContext(
    node,
    nodeKey,
    path,
    root,
    hasVoidAttr
      ? rendered
      : createElement(inline ? 'span' : 'div', attributes, rendered)
  );
}

export function adaptVoidComponent(
  renderVoid: (props: any) => React.ReactNode,
  root: string | undefined
): React.ComponentType<WidgetComponentProps<any>> {
  return ({ contentDOM, editor, node, nodeKey }) => {
    const inheritedRenderers = useContext(PlateViewRenderersContext);
    const portalContainer = useContext(PortalContainerContext);
    const readOnly = useContext(PortalReadOnlyContext);
    const dispatcher = useContext(PortalViewDispatcherContext);
    const path = useLiveNodePath(editor, dispatcher, node, nodeKey, root);
    const inline = editor.kit.schema.isInline(node.type);

    const focused = useSyncExternalStore(
      (onChange) => {
        if (dispatcher) return dispatcher.subscribeFocus(onChange);
        const u1 = subscribeEditorViewState(editor, onChange);
        const u2 = editor.subscribe(onChange);
        return () => {
          u1();
          u2();
        };
      },
      () => Boolean(editor.api?.dom?.isFocused?.()),
      () => false
    );
    const selected = useSyncExternalStore(
      (onChange) =>
        dispatcher
          ? dispatcher.subscribeSelectionForKey(nodeKey, onChange)
          : editor.subscribe(onChange),
      () => isPathCoveredBySelectionInRoot(path, root, editor.read.selection()),
      () => false
    );

    useLayoutEffect(
      () =>
        syncWidgetVoidHostEffect(
          portalContainer,
          contentDOM,
          'void',
          inline,
          readOnly,
          true
        ),
      [contentDOM, inline, portalContainer, readOnly]
    );

    return renderVoidWidgetBody(
      renderVoid,
      editor,
      node,
      nodeKey,
      path,
      root,
      inline,
      readOnly,
      focused,
      selected,
      inheritedRenderers
    );
  };
}

const SKIP_LEAF_ATTRS =
  /*#__PURE__*/
  new Set(
    'children dangerouslySetInnerHTML data-editor-dom-sync data-editor-dom-sync-reason data-editor-leaf data-editor-node data-editor-node-key key ref suppressContentEditableWarning'.split(
      ' '
    )
  );

function containsLeafSentinel(node: unknown, depth = 0): boolean {
  if (node === LEAF_CHILD_SENTINEL) return true;
  if (depth > 16 || !node || typeof node !== 'object') return false;
  if (Array.isArray(node)) {
    return node.some((item) => containsLeafSentinel(item, depth + 1));
  }
  if (React.isValidElement(node)) {
    if (
      containsLeafSentinel(
        (node.props as { readonly children?: unknown } | null)?.children,
        depth + 1
      )
    ) {
      return true;
    }
    if (typeof node.type !== 'string') {
      const unwrapped = unwrapReactElement(node, depth);
      if (unwrapped !== null && unwrapped !== undefined) {
        return containsLeafSentinel(unwrapped, depth + 1);
      }
    }
  }
  return false;
}

interface ExtractedTagLayer {
  readonly attrs?: Record<string, string | undefined>;
  readonly className?: string;
  readonly style?: Record<string, string | number | undefined>;
  readonly tag: string;
}

function unwrapReactElement(
  el: React.ReactElement,
  depth: number
): React.ReactNode {
  if (depth > 16) return null;
  const elType = el.type as unknown;
  if (elType === Fragment) {
    return (el.props as { readonly children?: React.ReactNode }).children;
  }
  try {
    if (typeof elType === 'function') {
      if (
        (elType as { prototype?: { isReactComponent?: unknown } }).prototype
          ?.isReactComponent
      ) {
        return null;
      }
      return (elType as (p: unknown) => React.ReactNode)(el.props);
    }
    if (elType && typeof elType === 'object') {
      const rec = elType as {
        readonly $$typeof?: symbol;
        readonly render?: (props: unknown, ref: unknown) => React.ReactNode;
        readonly type?: unknown;
      };
      if (rec.$$typeof === REACT_MEMO_TYPE && typeof rec.type === 'function') {
        return (rec.type as (p: unknown) => React.ReactNode)(el.props);
      }
      if (
        rec.$$typeof === REACT_FORWARD_REF_TYPE &&
        typeof rec.render === 'function'
      ) {
        return rec.render(el.props, null);
      }
    }
  } catch {
    return null;
  }
  return null;
}

function extractDomProps(
  props: Record<string, unknown>,
  skipSet: ReadonlySet<string>,
  strict: boolean
): Omit<ExtractedTagLayer, 'tag'> | null {
  let className: string | undefined;
  let style: Record<string, string | number | undefined> | undefined;
  let attrs: Record<string, string | undefined> | undefined;
  for (const [k, v] of Object.entries(props)) {
    if (skipSet.has(k) || v === undefined || v === null) continue;
    if (strict) {
      if (
        k === 'ref' ||
        k === 'dangerouslySetInnerHTML' ||
        /^on[A-Z]/.test(k)
      ) {
        return null;
      }
      if (k === 'contentEditable') {
        if (v === false || v === 'false') return null;
        continue;
      }
    } else if (v === false || /^on[A-Z]/.test(k)) {
      continue;
    }
    if (k === 'className') {
      if (typeof v !== 'string') {
        if (strict) return null;
        continue;
      }
      const trimmed = v.trim();
      if (trimmed) className = trimmed;
      continue;
    }
    if (k === 'style') {
      if (typeof v !== 'object' || Array.isArray(v)) {
        if (strict) return null;
        continue;
      }
      for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
        if (sv === undefined || sv === null) continue;
        if (typeof sv === 'string') {
          style ??= {};
          style[sk] = sv;
        } else if (typeof sv === 'number' && (!strict || Number.isFinite(sv))) {
          style ??= {};
          style[sk] =
            !strict ||
            sv === 0 ||
            sk.startsWith('--') ||
            UNITLESS_CSS_RE.test(sk)
              ? sv
              : `${sv}px`;
        } else if (strict) {
          return null;
        }
      }
      continue;
    }
    if (
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean'
    ) {
      if (strict && v === false && k !== 'spellCheck' && k !== 'draggable') {
        continue;
      }
      const attrName = strict
        ? k === 'spellCheck'
          ? 'spellcheck'
          : k === 'tabIndex'
            ? 'tabindex'
            : k
        : k;
      attrs ??= {};
      attrs[attrName] = v === true ? 'true' : String(v);
      continue;
    }
    if (strict) return null;
  }
  return {
    ...(attrs ? { attrs } : {}),
    ...(className ? { className } : {}),
    ...(style ? { style } : {}),
  };
}

function extractLeafChain(
  node: unknown,
  out: ExtractedTagLayer[],
  depth = 0
): void {
  if (depth > 20 || node === LEAF_CHILD_SENTINEL || !node) return;
  if (Array.isArray(node)) {
    for (const child of node) {
      if (containsLeafSentinel(child)) {
        extractLeafChain(child, out, depth + 1);
        return;
      }
    }
    return;
  }
  if (!React.isValidElement(node)) return;
  if (typeof node.type !== 'string') {
    const unwrapped = unwrapReactElement(node, depth);
    if (unwrapped !== null && unwrapped !== undefined) {
      extractLeafChain(unwrapped, out, depth + 1);
    }
    return;
  }
  const props = (node.props ?? {}) as Record<string, unknown>;
  out.push({
    ...extractDomProps(props, SKIP_LEAF_ATTRS, false),
    tag: node.type.toLowerCase(),
  });
  extractLeafChain(props.children, out, depth + 1);
}

function extractLeafSpecFromRenderers(
  leaf: TextNode,
  path: Path,
  renderLeaf?: (props: any) => React.ReactNode,
  renderText?: (props: any) => React.ReactNode
): DOMLeafSpecHint {
  let tree: React.ReactNode = LEAF_CHILD_SENTINEL as unknown as React.ReactNode;
  try {
    if (typeof renderLeaf === 'function') {
      tree = renderLeaf({
        attributes: { 'data-editor-leaf': true },
        children: tree,
        leaf,
        path,
        text: leaf,
      });
    }
    if (typeof renderText === 'function') {
      tree = renderText({
        attributes: { 'data-editor-node': 'text' },
        children: tree,
        text: leaf,
      });
    }
  } catch {
    return {};
  }

  const chain: ExtractedTagLayer[] = [];
  extractLeafChain(tree, chain);
  if (chain.length === 0) return {};

  let className = '';
  let style: Record<string, string | number | undefined> | undefined;
  let attrs: Record<string, string | undefined> | undefined;
  let i = 0;
  for (; i < chain.length && chain[i].tag === 'span'; i += 1) {
    const layer = chain[i];
    if (layer.className) {
      className = className
        ? `${className} ${layer.className}`
        : layer.className;
    }
    if (layer.style) style = Object.assign(style ?? {}, layer.style);
    if (layer.attrs) attrs = Object.assign(attrs ?? {}, layer.attrs);
  }
  const tags: Array<
    | string
    | {
        readonly attrs?: Readonly<Record<string, string | undefined>>;
        readonly className?: string;
        readonly style?: Readonly<Record<string, string | number | undefined>>;
        readonly tag: string;
      }
  > = [];
  for (let j = chain.length - 1; j >= i; j -= 1) {
    const l = chain[j];
    tags.push(!l.attrs && !l.className && !l.style ? l.tag : l);
  }
  return {
    ...(attrs ? { attrs } : {}),
    ...(className ? { className } : {}),
    ...(style ? { style } : {}),
    ...(tags.length > 0 ? { tags } : {}),
  };
}

const ELEMENT_CHILD_SENTINEL = Symbol('editor.element.child');
const ELEMENT_PROBE_ATTR = 'data-editor-element-probe';
const ELEMENT_PROBE_ABORT =
  /*#__PURE__*/
  new Error('editor.element.probe.abort');
const EDITOR_ELEMENT_WRAPPER_SYMBOL = Symbol.for('editor.element.wrapper');
const NON_NATIVE_ELEMENT_TAGS =
  /*#__PURE__*/
  new Set(
    'audio br button canvas embed hr iframe img input select svg table tbody td textarea tfoot th thead tr video'.split(
      ' '
    )
  );
const SKIP_ELEMENT_PROBE_ATTRS =
  /*#__PURE__*/
  new Set(
    `children data-editor-node data-editor-node-key data-node-key data-node-type ${ELEMENT_PROBE_ATTR} key suppressContentEditableWarning`.split(
      ' '
    )
  );
const EDITOR_ELEMENT_WRAPPER_SKIP_PROPS =
  /*#__PURE__*/
  new Set(
    'as attributes children className editor element inline node nodeKey nodeProps path plugin ref slots style'.split(
      ' '
    )
  );

export function canProbeRenderElementPurely(
  renderElement: ((props: any) => React.ReactNode) | undefined
): renderElement is (props: any) => React.ReactNode {
  if (typeof renderElement !== 'function') return false;
  return !(renderElement as { prototype?: { isReactComponent?: unknown } })
    .prototype?.isReactComponent;
}

function resolveRenderElementStaticSpec(
  el: ElementNode,
  path: Path,
  renderElement: ((props: any) => React.ReactNode) | undefined,
  editor: Editor
): DOMElementSpecHint | null {
  const domSpecFn = getRenderElementDomSpecFn(renderElement);
  if (domSpecFn) {
    try {
      const spec = domSpecFn({ editor, element: el, path });
      return spec ?? null;
    } catch {
      return null;
    }
  }
  return extractStaticElementSpec(el, path, renderElement, editor);
}

const UNITLESS_CSS_RE =
  /^(animationIterationCount|aspectRatio|borderImage(Outset|Slice|Width)|box(Flex|FlexGroup|OrdinalGroup)|column(Count|s)|fillOpacity|flex(Grow|Negative|Order|Positive|Shrink)?|floodOpacity|fontWeight|grid(Area|(Column|Row)(End|Span|Start)?)|line(Clamp|Height)|opacity|order|orphans|scale|stopOpacity|stroke(Dashoffset|Miterlimit|Opacity|Width)|tabSize|widows|zIndex|zoom)$/;

function makeElementProbeArgs(
  el: ElementNode,
  path: Path,
  editor: Editor,
  extraAttrs: Record<string, string>,
  children: unknown,
  slots: Record<string, unknown>
) {
  return {
    attributes: { 'data-editor-node': 'element', ...extraAttrs },
    children,
    editor,
    element: el,
    node: el,
    path,
    slots,
  };
}

function extractStaticElementSpec(
  el: ElementNode,
  path: Path,
  renderElement: ((props: any) => React.ReactNode) | undefined,
  editor: Editor
): DOMElementSpecHint | null {
  if (
    !canProbeRenderElementPurely(renderElement) ||
    editor.kit.schema.isVoid(el.type) ||
    el.type === 'table' ||
    TABLE_INLINE_CHILD_TYPES.has(el.type)
  ) {
    return null;
  }
  const probeSlots = new Proxy(
    {},
    {
      get(_, prop) {
        if (prop !== 'children') throw ELEMENT_PROBE_ABORT;
        return (range?: { readonly from?: number; readonly to?: number }) => {
          if (range?.from !== undefined || range?.to !== undefined) {
            throw ELEMENT_PROBE_ABORT;
          }
          return ELEMENT_CHILD_SENTINEL;
        };
      },
    }
  );
  let tree: React.ReactNode;
  try {
    let out: React.ReactNode = renderElement(
      makeElementProbeArgs(
        el,
        path,
        editor,
        { [ELEMENT_PROBE_ATTR]: '1' },
        ELEMENT_CHILD_SENTINEL,
        probeSlots
      )
    );
    for (
      let depth = 0;
      depth < 4 && React.isValidElement(out) && typeof out.type === 'function';
      depth += 1
    ) {
      const fn = out.type as ((props: any) => React.ReactNode) & {
        readonly prototype?: { readonly isReactComponent?: unknown };
      };
      if (fn.prototype?.isReactComponent) return null;
      if (
        fn.name === 'EditorElement' ||
        (fn as unknown as Record<symbol, unknown>)[
          EDITOR_ELEMENT_WRAPPER_SYMBOL
        ] === true
      ) {
        const wp = (out.props ?? {}) as Record<string, unknown>;
        const attrObj = wp.attributes as Record<string, unknown> | undefined;
        if (
          wp.ref !== undefined ||
          wp.children !== ELEMENT_CHILD_SENTINEL ||
          !attrObj ||
          typeof attrObj !== 'object'
        ) {
          return null;
        }
        const nextProps: Record<string, unknown> = { ...attrObj };
        for (const [wk, wv] of Object.entries(wp)) {
          if (!EDITOR_ELEMENT_WRAPPER_SKIP_PROPS.has(wk)) nextProps[wk] = wv;
        }
        nextProps.className = [
          `editor-${el.type.replace(/_/g, '-')}`,
          attrObj.className,
          wp.className,
        ]
          .filter((c): c is string => typeof c === 'string' && c.length > 0)
          .join(' ');
        const asObj = (v: unknown) =>
          v && typeof v === 'object' && !Array.isArray(v)
            ? (v as Record<string, unknown>)
            : undefined;
        const aStyle = asObj(attrObj.style);
        const wStyle = asObj(wp.style);
        if (aStyle || wStyle) nextProps.style = { ...aStyle, ...wStyle };
        out = createElement(
          typeof wp.as === 'string' && wp.as ? wp.as : 'div',
          nextProps,
          ELEMENT_CHILD_SENTINEL as unknown as React.ReactNode
        );
      } else {
        const curProps = out.props;
        out = fn(curProps);
      }
    }
    tree = out;
  } catch {
    return null;
  }
  if (!React.isValidElement(tree) || typeof tree.type !== 'string') {
    return null;
  }
  const tag = tree.type.toLowerCase();
  const props = (tree.props ?? {}) as Record<string, unknown>;
  if (
    NON_NATIVE_ELEMENT_TAGS.has(tag) ||
    props[ELEMENT_PROBE_ATTR] !== '1' ||
    props.children !== ELEMENT_CHILD_SENTINEL
  ) {
    return null;
  }
  const extracted = extractDomProps(props, SKIP_ELEMENT_PROBE_ATTRS, true);
  return extracted ? { ...extracted, tag } : null;
}

function mergeLeafSpecs(
  a: DOMLeafSpecHint,
  b: DOMLeafSpecHint
): DOMLeafSpecHint {
  const tags =
    a.tags || b.tags ? [...(a.tags ?? []), ...(b.tags ?? [])] : undefined;
  const className =
    a.className && b.className
      ? `${a.className} ${b.className}`
      : (a.className ?? b.className);
  const attrs = a.attrs || b.attrs ? { ...a.attrs, ...b.attrs } : undefined;
  const style = a.style || b.style ? { ...a.style, ...b.style } : undefined;
  return {
    ...(attrs ? { attrs } : {}),
    ...(className ? { className } : {}),
    ...(style ? { style } : {}),
    ...(tags ? { tags } : {}),
  };
}

const MEDIA_CAPTION_HOST_TYPES =
  /*#__PURE__*/
  new Set('image video audio file mediaEmbed'.split(' '));

function mountContentDOMHost(
  host: HTMLElement | null,
  contentDOM: HTMLElement | null,
  editor: Editor,
  isCodeHost: boolean,
  stateRef: React.RefObject<{
    readonly path?: Path;
    readonly readOnly: boolean;
    readonly root?: string;
  }>
): (() => void) | undefined {
  if (!host || !contentDOM) return undefined;
  const prevParent = contentDOM.parentNode;
  const prevNextSibling = contentDOM.nextSibling;
  const restoreParent =
    prevParent && prevParent !== host
      ? prevParent
      : contentDOM.closest?.('[data-widget-key]');
  const editable = host.isConnected
    ? host.closest<HTMLElement>('[data-editor="true"]')
    : null;
  const wasEditableFocused = isEditableFocusedElement(editable);
  const savedSel =
    host.isConnected && prevParent !== host
      ? snapshotDOMSelectionInSubtree(contentDOM)
      : null;
  if (
    restoreParent instanceof HTMLElement &&
    restoreParent.hasAttribute('data-widget-key')
  ) {
    linkWidgetContentDOM(contentDOM, restoreParent);
  }
  if (prevParent !== host) host.appendChild(contentDOM);
  const prevDisplay = contentDOM.style.display;
  const changedDisplay =
    (isCodeHost || host.parentElement?.tagName === 'CODE') &&
    prevDisplay === 'contents';
  if (changedDisplay) setElementDisplay(contentDOM, 'inline');
  syncContentDOMEditable(host, contentDOM, stateRef.current.readOnly);
  const restored = host.isConnected
    ? restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel)
    : false;
  if (
    host.isConnected &&
    (wasEditableFocused || isEditableFocusedElement(editable)) &&
    !stateRef.current.readOnly &&
    editable
  ) {
    const sel = editor.read.selection();
    const { path: widgetPath, root: curRoot } = stateRef.current;
    if (
      sel?.kind === 'text' &&
      isSelectionInTargetRoot(sel, curRoot) &&
      widgetPath
    ) {
      const aIn = pathStartsWith(sel.anchor.path, widgetPath);
      const fIn = pathStartsWith(sel.focus.path, widgetPath);
      if (aIn || fIn) {
        const domSel = getDocumentSelection(contentDOM.ownerDocument);
        const domMatches = Boolean(
          domSel?.rangeCount &&
          domSel.anchorNode &&
          domSel.focusNode &&
          (!aIn || contentDOM.contains(domSel.anchorNode)) &&
          (!fIn || contentDOM.contains(domSel.focusNode))
        );
        if (prevParent !== host || restored || changedDisplay || !domMatches) {
          const domHost = editor.getPort(DOMHostPort);
          if (domHost?.editable() === editable) {
            domHost.focus({ preventScroll: true });
          }
          if (editable.isConnected) {
            const handle = MOUNTED_HANDLE_BY_EDITABLE.get(editable);
            const suppressed = Boolean(
              (editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
                .__edVirtualHideSuppress
            );
            const syncFn = !suppressed
              ? (handle?.syncSelectionToDOM ??
                getMountedViewsForEditor(editor).find(
                  (entry) => entry.editable === editable
                )?.syncSelectionToDOM)
              : undefined;
            if (typeof syncFn === 'function') {
              (
                syncFn as (
                  track?: undefined,
                  forceResetRanges?: boolean
                ) => void
              )(undefined, true);
            } else if (domSel) {
              const normRoot = curRoot === 'main' ? undefined : curRoot;
              const slotView = {
                getBlockElement: (idx: number) =>
                  handle
                    ? handle.getBlockElement(idx)
                    : ((editable.children[idx] as HTMLElement | undefined) ??
                      null),
              } as unknown as MountedBlockSlotView;
              const getBlock = (idx: number) =>
                editor.read.blockAt(idx, normRoot);
              const aDom = toDOMPoint(slotView, sel.anchor, null, getBlock);
              const fDom = toDOMPoint(slotView, sel.focus, null, getBlock);
              if (
                aDom &&
                fDom &&
                aDom[0].isConnected &&
                fDom[0].isConnected &&
                editable.contains(aDom[0]) &&
                editable.contains(fDom[0])
              ) {
                const backward = comparePoints(sel.anchor, sel.focus) > 0;
                try {
                  if (
                    !writeEditableDOMSelection(
                      editable,
                      aDom[0],
                      aDom[1],
                      fDom[0],
                      fDom[1],
                      {
                        backward,
                        foreignSurfaces: handle?.foreignSurfaces,
                        resetRanges: true,
                      }
                    )
                  ) {
                    writeDOMSelectionPoints(
                      domSel,
                      aDom[0],
                      aDom[1],
                      fDom[0],
                      fDom[1],
                      { backward, doc: editable.ownerDocument }
                    );
                  }
                } catch {
                  // ignore detached DOM selection write errors
                }
              }
            }
          }
        }
      }
    }
  }
  return () => {
    if (changedDisplay) setElementDisplay(contentDOM, prevDisplay);
    if (
      contentDOM.parentNode === host &&
      restoreParent &&
      restoreParent !== host
    ) {
      const cleanupSavedSel = snapshotDOMSelectionInSubtree(contentDOM);
      clearWidgetContentDOMLogicalParent(contentDOM, restoreParent);
      reinsertBeforeSibling(restoreParent, contentDOM, prevNextSibling);
      if (restoreParent.isConnected) {
        restoreDOMSelectionIfDisturbed(
          contentDOM.ownerDocument,
          cleanupSavedSel
        );
      }
    }
  };
}

function ContentDOMHost({
  contentDOM,
  nodeType,
  path,
}: {
  readonly contentDOM: HTMLElement | null;
  readonly nodeType?: string;
  readonly path?: Path;
}): React.ReactElement | null {
  const hostRef = useRef<HTMLElement | null>(null);
  const readOnly = useContext(PortalReadOnlyContext);
  const editor = useEditor();
  const elementCtx = useContext(ElementContext);
  const effectivePath = path ?? elementCtx?.path;
  const root = elementCtx?.root;
  const stateRef = useRef({ path: effectivePath, readOnly, root });
  const isCodeHost = nodeType === 'codeBlock' || nodeType === 'code_block';

  useLayoutEffect(() => {
    stateRef.current = { path: effectivePath, readOnly, root };
    if (contentDOM) {
      syncContentDOMEditable(hostRef.current, contentDOM, readOnly);
    }
  });
  useLayoutEffect(
    () =>
      mountContentDOMHost(
        hostRef.current,
        contentDOM,
        editor,
        isCodeHost,
        stateRef
      ),
    [contentDOM, editor, isCodeHost]
  );

  if (!contentDOM) return null;
  return React.createElement(
    nodeType === 'ul' || nodeType === 'ol' ? 'li' : 'span',
    {
      contentEditable: readOnly ? 'false' : undefined,
      'data-editor-content-host': 'true',
      ref: hostRef,
      style:
        isCodeHost ||
        (nodeType !== undefined && MEDIA_CAPTION_HOST_TYPES.has(nodeType))
          ? undefined
          : { display: 'contents' },
      suppressContentEditableWarning: true,
    }
  );
}

interface ContentBoundarySlotProps {
  readonly boundaryId?: string;
  readonly children?: React.ReactNode;
  readonly copyPolicy?: 'exclude' | 'model' | (string & {});
  readonly mounted?: boolean;
  readonly onMaterialize?: HiddenBoundaryEntry['onMaterialize'];
  readonly renderPlaceholder?: () => React.ReactNode;
  readonly scope?: {
    readonly from?: number;
    readonly to?: number;
    readonly type?: 'children' | 'self';
  };
  readonly selectionPolicy?: 'materialize' | 'model' | 'skip' | (string & {});
}

function getContentBoundaryBounds(
  props: ContentBoundarySlotProps,
  ownerCtx:
    | import('./plate-view-shared').ContentBoundaryOwnerContextValue
    | null
) {
  const ownerPath = ownerCtx?.ownerPath ?? [];
  const isChildScope = (props.scope?.type ?? 'self') === 'children';
  const maxIdx = Math.max(0, (ownerCtx?.childCount ?? 0) - 1);
  const fromIdx = isChildScope
    ? Math.max(0, props.scope?.from ?? 0)
    : undefined;
  const toIdx = isChildScope
    ? Math.max(
        fromIdx ?? 0,
        Math.min(maxIdx, props.scope?.to ?? props.scope?.from ?? maxIdx)
      )
    : undefined;
  const id =
    props.boundaryId ??
    `boundary:${ownerPath.join('.')}:${isChildScope ? `${fromIdx}-${toIdx}` : 'self'}`;
  return { fromIdx, id, isChildScope, ownerPath, toIdx };
}

function getContentBoundaryRegKey(
  props: ContentBoundarySlotProps,
  ownerCtx:
    | import('./plate-view-shared').ContentBoundaryOwnerContextValue
    | null
): string {
  if (props.mounted !== false) return '';
  const { fromIdx, id, ownerPath, toIdx } = getContentBoundaryBounds(
    props,
    ownerCtx
  );
  const cp = props.copyPolicy === 'exclude' ? 'exclude' : 'model';
  const sp =
    props.selectionPolicy === 'materialize'
      ? 'materialize'
      : props.selectionPolicy === 'model'
        ? 'model'
        : 'skip';
  return `${id}\0${ownerPath.join(',')}\0${fromIdx ?? ''}\0${toIdx ?? ''}\0${cp}\0${sp}`;
}

function registerContentBoundaryKey(
  registry: import('./plate-view-shared').HiddenBoundaryRegistry,
  regKey: string,
  onMaterializeRef: React.RefObject<HiddenBoundaryEntry['onMaterialize']>
): () => void {
  const [
    boundaryId,
    ownerPathKey,
    fromStr,
    toStr,
    copyPolicy,
    selectionPolicy,
  ] = regKey.split('\0');
  const basePath = parsePathKey(ownerPathKey);
  return registry.register(
    `${boundaryId}:${ownerPathKey}:${fromStr}:${toStr}`,
    {
      boundaryId,
      copyPolicy: copyPolicy as 'exclude' | 'model',
      fromPath: fromStr ? [...basePath, Number(fromStr)] : basePath,
      onMaterialize: (payload) => onMaterializeRef.current?.(payload),
      ownerPath: basePath,
      selectionPolicy: selectionPolicy as 'materialize' | 'model' | 'skip',
      toPath: toStr ? [...basePath, Number(toStr)] : basePath,
    }
  );
}

function renderContentBoundaryBody(
  props: ContentBoundarySlotProps,
  ownerCtx:
    | import('./plate-view-shared').ContentBoundaryOwnerContextValue
    | null
): React.ReactElement | null {
  const { fromIdx, id, isChildScope, toIdx } = getContentBoundaryBounds(
    props,
    ownerCtx
  );
  if (props.mounted === false) {
    const slotCount =
      isChildScope && fromIdx !== undefined && toIdx !== undefined
        ? Math.max(0, toIdx - fromIdx + 1)
        : 0;
    const explicitCp =
      props.copyPolicy === 'exclude' || props.copyPolicy === 'model'
        ? props.copyPolicy
        : undefined;
    return createElement(
      'span',
      {
        contentEditable: false,
        'data-editor-dom-coverage-boundary': id,
        ...(explicitCp
          ? { 'data-editor-dom-coverage-copy-policy': explicitCp }
          : {}),
        'data-editor-dom-coverage-edge': isChildScope ? 'anchor' : 'owner',
        suppressContentEditableWarning: true,
      },
      ...Array.from({ length: slotCount }, (_, i) =>
        createElement('span', {
          'data-editor-hidden-slot': 'true',
          key: `hs-${(fromIdx ?? 0) + i}`,
          style: { display: 'none' },
        })
      ),
      typeof props.renderPlaceholder === 'function'
        ? props.renderPlaceholder()
        : null
    );
  }
  if (props.children !== undefined) {
    return createElement(Fragment, null, props.children);
  }
  return isChildScope
    ? createElement(
        Fragment,
        null,
        ownerCtx?.renderChildrenRange({
          from: props.scope?.from,
          to: props.scope?.to,
        }) ?? null
      )
    : (ownerCtx?.wrappedContentSlot ?? null);
}

function ContentBoundaryHost(
  props: ContentBoundarySlotProps
): React.ReactElement | null {
  const registry = useContext(HiddenBoundaryRegistryContext);
  const ownerCtx = useContext(ContentBoundaryOwnerContext);
  const onMaterializeRef = useRef(props.onMaterialize);
  useLayoutEffect(() => {
    onMaterializeRef.current = props.onMaterialize;
  });
  const hiddenContentDOM =
    props.mounted === false ? (ownerCtx?.contentDOM ?? null) : null;
  useLayoutEffect(
    () =>
      hiddenContentDOM
        ? retainHiddenContentDOMDetach(hiddenContentDOM)
        : undefined,
    [hiddenContentDOM]
  );
  const regKey = getContentBoundaryRegKey(props, ownerCtx);
  useLayoutEffect(
    () =>
      regKey && registry
        ? registerContentBoundaryKey(registry, regKey, onMaterializeRef)
        : undefined,
    [regKey, registry]
  );
  return renderContentBoundaryBody(props, ownerCtx);
}

function StableNodeWrapperProxy({
  __wrapperImpl: Impl,
  ...innerProps
}: any): React.ReactNode {
  return Impl ? Impl(innerProps) : innerProps.children;
}

function ensureBlockVoidZeroWidthText(contentDOM: HTMLElement): void {
  const doc = contentDOM.ownerDocument;
  contentDOM.textContent = '';
  const textSpan = doc.createElement('span');
  textSpan.setAttribute('data-editor-node', 'text');
  const zw = doc.createElement('span');
  zw.setAttribute('data-editor-zero-width', 'z');
  zw.textContent = '\uFEFF';
  textSpan.appendChild(zw);
  contentDOM.appendChild(textSpan);
}

const stableContentBoundarySlot = (opts?: ContentBoundarySlotProps) =>
  React.createElement(ContentBoundaryHost, { ...opts });

function getTableChildContainer(el: HTMLElement | null): HTMLElement | null {
  if (!el) return null;
  const tracked = (el as { readonly __edWidgetContent?: HTMLElement | null })
    .__edWidgetContent;
  if (tracked) return tracked;
  for (const ch of el.children as unknown as Iterable<HTMLElement>) {
    if (ch.getAttribute('data-widget-content') === 'true') return ch;
  }
  const tableBody = el.querySelector<HTMLElement>(
    ':scope > table > tbody[data-widget-content="true"]'
  );
  if (tableBody) return tableBody;
  return el;
}

interface SlicedContentEntry {
  childKey?: string;
  from: number;
  readonly host: HTMLElement;
  logicalParent?: HTMLElement | null;
  stripNodeKey?: boolean;
  to: number;
}

const isSlicePlaceholder = (ch: Element): boolean =>
  ch.getAttribute('data-foreign-surface') === 'sliced-slot';

const isSliceableElement = (ch: Element, includeWidgetAttr: boolean): boolean =>
  !isSlicePlaceholder(ch) &&
  (ch.getAttribute('data-editor-node') === 'element' ||
    (includeWidgetAttr &&
      ch.getAttribute('data-editor-widget') === 'element') ||
    ch.hasAttribute('data-widget-key'));

function syncChildrenOrder(
  parent: HTMLElement,
  expected: readonly HTMLElement[],
  removeStalePlaceholders: boolean
): void {
  if (
    parent.children.length === expected.length &&
    expected.every((el, i) => parent.children[i] === el)
  ) {
    return;
  }
  if (removeStalePlaceholders) {
    for (const ch of Array.from(parent.children)) {
      if (
        isSlicePlaceholder(ch) &&
        !expected.includes(ch as HTMLElement) &&
        ch.parentNode === parent
      ) {
        ch.remove();
      }
    }
  }
  for (const child of expected) {
    if (child !== parent && !child.contains(parent)) {
      parent.appendChild(child);
    }
  }
}

interface SlicedContentState {
  ordered: HTMLElement[];
  readonly reslice: () => void;
  readonly restore: () => void;
  readonly slices: Set<SlicedContentEntry>;
}

function ensureSlicedContentState(contentDOM: HTMLElement): SlicedContentState {
  const host = contentDOM as HTMLElement & {
    __edSliceState?: SlicedContentState;
  };
  if (host.__edSliceState) return host.__edSliceState;
  const slices = new Set<SlicedContentEntry>();
  const initialDisplay = contentDOM.style.display;
  const placeholdersByChild = new WeakMap<HTMLElement, HTMLSpanElement>();
  const getSlicePlaceholder = (child: HTMLElement): HTMLSpanElement => {
    let ph = placeholdersByChild.get(child);
    if (!ph) {
      ph = contentDOM.ownerDocument.createElement('span');
      syncAttrs(ph, [
        ['data-editor-node', 'element'],
        ['data-foreign-surface', 'sliced-slot'],
      ]);
      ph.style.display = 'none';
      placeholdersByChild.set(child, ph);
    }
    return ph;
  };
  const withPreservedSelection = (fn: () => void) => {
    const savedSel = snapshotDOMSelectionInSubtree(contentDOM, state.ordered);
    fn();
    restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel);
  };
  const state: SlicedContentState = {
    ordered: Array.from(contentDOM.children).filter(
      (ch): ch is HTMLElement =>
        ch instanceof HTMLElement && isSliceableElement(ch, false)
    ),
    reslice: () =>
      withPreservedSelection(() => {
        if (slices.size > 0) {
          const parent = contentDOM.parentNode;
          const isWidgetParent =
            parent instanceof HTMLElement &&
            parent.hasAttribute('data-widget-key');
          if (
            parent &&
            (isWidgetParent || contentDOM.hasAttribute('data-widget-content'))
          ) {
            if (isWidgetParent) {
              recordHiddenRestore(contentDOM, parent, contentDOM);
            } else if (!HIDDEN_BOUNDARY_RESTORE_INFO.has(contentDOM)) {
              HIDDEN_BOUNDARY_RESTORE_INFO.set(contentDOM, {
                nextSibling: contentDOM.nextSibling,
                parent,
              });
            }
            contentDOM.remove();
          }
          contentDOM.style.display = 'none';
        } else {
          contentDOM.style.display = initialDisplay;
        }
        const claimed = new Set<HTMLElement>();
        for (const slice of slices) {
          const start = Math.max(0, slice.from);
          const end = Math.min(state.ordered.length - 1, slice.to);
          const matched =
            slice.childKey !== undefined && start === end
              ? state.ordered.find(
                  (ch) =>
                    ch.getAttribute('data-widget-key') === slice.childKey ||
                    ch.getAttribute('data-editor-node-key') ===
                      slice.childKey ||
                    String((ch as { readonly __edKey?: unknown }).__edKey) ===
                      slice.childKey
                )
              : undefined;
          const desired = matched
            ? [matched]
            : state.ordered.slice(start, end + 1).filter(Boolean);
          for (const child of desired) {
            claimed.add(child);
            if (slice.logicalParent) {
              (
                child as { __edLogicalParent?: HTMLElement | null }
              ).__edLogicalParent = slice.logicalParent;
            }
            if (slice.stripNodeKey) {
              clearAttrs(child, ['data-editor-node-key', 'data-node-key']);
            }
          }
          let idx = 0;
          let ok = true;
          for (const ch of slice.host
            .children as unknown as Iterable<HTMLElement>) {
            if (desired[idx] === ch) idx += 1;
            else if (claimed.has(ch)) {
              ok = false;
              break;
            }
          }
          if (!ok || idx !== desired.length) {
            for (const child of desired) {
              if (child !== slice.host && !child.contains(slice.host)) {
                slice.host.appendChild(child);
              }
            }
          }
        }
        syncChildrenOrder(
          contentDOM,
          state.ordered.flatMap((child) =>
            claimed.has(child)
              ? slices.size > 0
                ? [getSlicePlaceholder(child)]
                : []
              : [child]
          ),
          true
        );
      }),
    restore: () =>
      withPreservedSelection(() => {
        state.ordered = state.ordered.filter((ch) =>
          isSliceableElement(ch, true)
        );
        syncChildrenOrder(contentDOM, state.ordered, true);
      }),
    slices,
  };
  host.__edSliceState = state;
  return state;
}

interface ContentDOMSliceHostProps {
  readonly childCount: number;
  readonly childKey?: string;
  readonly contentDOM: HTMLElement | null;
  readonly direct?: boolean;
  readonly from?: number;
  readonly logicalParent?: HTMLElement | null;
  readonly stripNodeKey?: boolean;
  readonly to?: number;
}

function ContentDOMSliceHost(
  props: ContentDOMSliceHostProps
): React.ReactElement | null {
  const {
    childCount,
    childKey,
    contentDOM,
    direct,
    from = 0,
    logicalParent,
    stripNodeKey,
    to = Number.MAX_SAFE_INTEGER,
  } = props;
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const entryRef = useRef<{
    readonly contentDOM: HTMLElement;
    readonly entry: SlicedContentEntry;
    readonly state: SlicedContentState;
  } | null>(null);

  useLayoutEffect(() => {
    const host = direct
      ? (hostRef.current?.parentElement ?? null)
      : hostRef.current;
    if (!host || !contentDOM) return undefined;
    const state = ensureSlicedContentState(contentDOM);
    const entry: SlicedContentEntry = {
      ...(childKey !== undefined ? { childKey } : {}),
      from,
      host,
      ...(logicalParent !== undefined ? { logicalParent } : {}),
      ...(stripNodeKey ? { stripNodeKey: true } : {}),
      to,
    };
    state.slices.add(entry);
    entryRef.current = { contentDOM, entry, state };
    return () => {
      if (entryRef.current?.entry === entry) entryRef.current = null;
      state.slices.delete(entry);
      state.reslice();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Only register/unregister slice entry on mount/contentDOM change; next effect updates range fields in place.
  }, [contentDOM]);

  useLayoutEffect(() => {
    const active = entryRef.current;
    if (!active || active.contentDOM !== contentDOM || !contentDOM) return;
    const { entry, state } = active;
    if (state.ordered.length !== childCount) {
      const seen = new Set(state.ordered);
      for (const ch of contentDOM.children as unknown as Iterable<HTMLElement>) {
        if (isSliceableElement(ch, true) && !seen.has(ch)) {
          state.ordered.push(ch);
          seen.add(ch);
        }
      }
    }
    entry.from = from;
    entry.to = to;
    entry.childKey = childKey;
    entry.logicalParent = logicalParent;
    entry.stripNodeKey = stripNodeKey ? true : undefined;
    state.reslice();
  }, [childCount, childKey, contentDOM, from, logicalParent, stripNodeKey, to]);

  if (!contentDOM) return null;
  return createElement('span', {
    ...(direct
      ? { 'data-editor-cell-slice-marker': 'true', style: { display: 'none' } }
      : {
          'data-editor-content-slice': `${from}-${to}`,
          style: { display: 'contents' },
        }),
    ref: hostRef,
  });
}

function getDirectTableDomChildren(parent: HTMLElement | null): HTMLElement[] {
  if (!parent) return [];
  const sliceState = (
    parent as {
      readonly __edSliceState?: { readonly ordered: HTMLElement[] };
    }
  ).__edSliceState;
  const out =
    sliceState && sliceState.ordered.length > 0 ? sliceState.ordered : [];
  const seen = out.length > 0 ? new Set(out) : null;
  for (const ch of parent.children as unknown as Iterable<HTMLElement>) {
    if (isSliceableElement(ch, false) && (!seen || !seen.has(ch))) {
      out.push(ch);
      seen?.add(ch);
    }
  }
  return out;
}

function matchesWrapperDesc(
  descriptor: NodeWrapperDescriptor,
  editor: Editor,
  node: ElementNode,
  path: Path
): boolean {
  if (!descriptor.match) return true;
  try {
    return Boolean(
      descriptor.match({
        editor,
        element: node,
        node,
        path,
        renderPath: path,
      })
    );
  } catch {
    return false;
  }
}

interface NodeWrapperApplierProps {
  readonly children?: React.ReactElement;
  readonly descriptor: NodeWrapperDescriptor;
  readonly editor: Editor;
  readonly node: ElementNode;
  readonly nodeKey: NodeKey;
  readonly path: Path;
  readonly root?: string;
  readonly slots?: Readonly<Record<string, unknown>>;
}

function renderNodeWrapperBody(
  props: NodeWrapperApplierProps,
  livePath: Path
): React.ReactElement {
  const { children, descriptor, editor, node, nodeKey, root, slots } = props;
  if (!children || !matchesWrapperDesc(descriptor, editor, node, livePath)) {
    return children ?? createElement(Fragment);
  }
  const wrapperProps = {
    children,
    editor,
    element: node,
    node,
    nodeKey,
    path: livePath,
    renderPath: livePath,
    ...(slots ? { slots } : {}),
  };
  let out: React.ReactElement = children;
  if (descriptor.isFactory && typeof descriptor.component === 'function') {
    const res = (descriptor.component as (p: typeof wrapperProps) => unknown)(
      wrapperProps
    );
    if (typeof res === 'function') {
      const rawListType = (node as Record<string, unknown>).listType;
      const listTypeKey =
        typeof rawListType === 'string' ||
        typeof rawListType === 'number' ||
        typeof rawListType === 'boolean'
          ? String(rawListType)
          : '';
      out = createElement(
        StableNodeWrapperProxy,
        {
          ...wrapperProps,
          __wrapperImpl: res as (props: any) => React.ReactNode,
          key: `factory:${res.name || 'anon'}:${listTypeKey}`,
        },
        children
      );
    } else if (React.isValidElement(res)) {
      out = res;
    }
  } else {
    out = createElement(descriptor.component, wrapperProps, children);
  }
  return wrapElementContext(node, nodeKey, livePath, root, out);
}

function NodeWrapperApplier(
  props: NodeWrapperApplierProps
): React.ReactElement {
  const { descriptor, editor, node, nodeKey, path, root } = props;
  const dispatcher = useContext(PortalViewDispatcherContext);
  const getSnapshot = () => {
    const entry = editor.kit.pluginsByKey.get(descriptor.pluginKey);
    return entry ? editor.use(entry.handle).state.snapshot() : null;
  };
  const wrapSnapshot = useSyncExternalStore(
    (onChange) => {
      const entry = editor.kit.pluginsByKey.get(descriptor.pluginKey);
      const unsubStore = entry
        ? editor.use(entry.handle).state.subscribe(onChange)
        : () => {};
      const unsubEd = dispatcher
        ? dispatcher.subscribeKey(nodeKey, onChange)
        : editor.subscribe(onChange);
      return () => {
        unsubStore();
        unsubEd();
      };
    },
    getSnapshot,
    getSnapshot
  );
  void wrapSnapshot;
  const livePath = useLiveNodePath(
    editor,
    dispatcher,
    node,
    nodeKey,
    root,
    path
  );
  return renderNodeWrapperBody(props, livePath);
}

function applyInjectNodeProps(
  editor: Editor,
  node: ElementNode,
  path: readonly number[],
  attrs: Record<string, unknown>,
  readOnly?: boolean
): void {
  if (!editor.kit.injects?.length) return;
  const isReadOnly = Boolean(readOnly || editor.read.readOnly?.());
  for (const entry of editor.kit.injects) {
    if (
      (isReadOnly &&
        isInjectEntryDisabledInReadOnly(editor, entry.pluginKey)) ||
      !matchesInjectTargetPlugin(
        entry.targetPlugins ??
          (entry.inject.targetPlugins as readonly unknown[] | undefined),
        node.type
      )
    ) {
      continue;
    }
    const cfg = entry.inject.nodeProps as
      | {
          readonly nodeKey?: string;
          readonly query?: (ctx: Record<string, unknown>) => boolean;
          readonly transformProps?: (ctx: Record<string, unknown>) => unknown;
        }
      | undefined;
    if (typeof cfg?.transformProps !== 'function') continue;
    const propKey = typeof cfg.nodeKey === 'string' ? cfg.nodeKey : undefined;
    const nodeValue = propKey !== undefined ? node[propKey] : undefined;
    if (propKey !== undefined && nodeValue === undefined) continue;
    const ctx = {
      editor,
      element: node,
      node,
      nodeProps: { ...attrs, element: node, node, path },
      nodeValue,
      ...(entry.options ? { options: entry.options } : {}),
      path,
      props: attrs,
    };
    try {
      if (typeof cfg.query === 'function' && !cfg.query(ctx)) continue;
      const extra = cfg.transformProps(ctx);
      if (!extra || typeof extra !== 'object') continue;
      for (const [k, v] of Object.entries(extra as Record<string, unknown>)) {
        if (v === undefined) continue;
        if (k === 'style' && v && typeof v === 'object' && !Array.isArray(v)) {
          attrs.style = {
            ...(attrs.style && typeof attrs.style === 'object'
              ? attrs.style
              : undefined),
            ...(v as Record<string, unknown>),
          };
        } else if (k === 'className' && typeof v === 'string') {
          const prev =
            typeof attrs.className === 'string' ? attrs.className : '';
          attrs.className = !prev
            ? v
            : v === prev || v.startsWith(`${prev} `)
              ? v
              : prev.includes(v)
                ? prev
                : `${prev} ${v}`;
        } else {
          attrs[k] = v;
        }
      }
    } catch {
      // Isolate third-party query/transformProps errors
    }
  }
}

function createExternalTextSlot(
  editor: Editor,
  element: ElementNode,
  elementKey: NodeKey,
  path: Path,
  root: string | undefined,
  contentDOM: HTMLElement | null,
  renderFallbackChildren: () => React.ReactNode
) {
  return <TConfig = undefined,>(opts: ExternalTextOptions<TConfig>) =>
    React.createElement(LazyEditableExternalText<TConfig>, {
      adapter: opts.adapter,
      ariaLabel: opts.ariaLabel,
      config: (opts as { readonly config?: TConfig }).config as TConfig,
      contentDOM,
      editor,
      element,
      elementKey,
      fallback: opts.fallback,
      path,
      renderFallbackChildren,
      root,
    });
}

function renderTablePart(
  editor: Editor,
  node: ElementNode,
  nodeKey: NodeKey,
  path: Path,
  root: string | undefined,
  readOnly: boolean,
  Comp: React.ComponentType<any> | undefined,
  fallbackTag: string,
  keyPrefix: string,
  plugin: unknown,
  contentDOM: HTMLElement | null,
  childrenOut: React.ReactNode
): React.ReactElement {
  const attrs: Record<string, unknown> = {
    'data-editor-node': 'element',
    'data-editor-node-key': String(nodeKey),
    'data-node-key': String(nodeKey),
    'data-node-type': node.type,
  };
  applyInjectNodeProps(editor, node, path, attrs, readOnly);
  const key = `${keyPrefix}-${String(nodeKey)}`;
  if (!Comp) {
    return createElement(fallbackTag, { ...attrs, key }, childrenOut);
  }
  const slot = () => childrenOut;
  return wrapElementContext(
    node,
    nodeKey,
    path,
    root,
    createElement(
      Comp,
      {
        attributes: attrs,
        editor,
        element: node,
        node,
        nodeKey,
        nodeProps: attrs,
        path,
        plugin,
        slots: {
          children: slot,
          contentBoundary: slot,
          contentRoot: slot,
          externalText: createExternalTextSlot(
            editor,
            node,
            nodeKey,
            path,
            root,
            contentDOM,
            slot
          ),
        },
      },
      childrenOut
    ),
    key
  );
}

function resolveTableComp(
  editor: Editor,
  type: string
): React.ComponentType<any> | undefined {
  const comps = editor.kit.components;
  if (!comps) return undefined;
  const direct = comps.get(type);
  if (isValidReactComponent(direct)) return direct;
  const aliasKey = TABLE_ROW_TYPES.has(type)
    ? 'tr'
    : TABLE_INLINE_CHILD_TYPES.has(type)
      ? 'td'
      : null;
  const alias = aliasKey ? comps.get(aliasKey) : undefined;
  return isValidReactComponent(alias) ? alias : undefined;
}

function renderTableRowsRange(
  editor: Editor,
  node: ElementNode,
  path: Path,
  root: string | undefined,
  readOnly: boolean,
  contentDOM: HTMLElement | null,
  inheritedRenderers: PlateViewRenderersContextValue,
  from: number,
  to: number
): React.ReactNode {
  if (!contentDOM) return null;
  const rowDoms = getDirectTableDomChildren(contentDOM);
  const fallbackRenderElement = isValidReactComponent(
    inheritedRenderers.renderElement
  )
    ? (inheritedRenderers.renderElement as React.ComponentType<any>)
    : undefined;
  const defaultRowComp =
    resolveTableComp(editor, 'tr') ?? fallbackRenderElement;
  const defaultCellComp =
    resolveTableComp(editor, 'td') ?? fallbackRenderElement;
  const rowPlugin = getPluginInstance(editor, 'tr');
  const cellPlugin = getPluginInstance(editor, 'td');
  const rowsOut: React.ReactElement[] = [];
  const start = Math.max(0, from);
  const end = Math.min(node.children.length - 1, to);
  for (let r = start; r <= end; r += 1) {
    const rowNode = node.children[r];
    if (!isElementNode(rowNode)) continue;
    const rowPath = [...path, r];
    const rowKey = editor.read.key(rowNode) ?? (r as unknown as NodeKey);
    const rowContainer = getTableChildContainer(rowDoms[r] ?? null);
    const cellDoms = getDirectTableDomChildren(rowContainer);
    const RowComp = resolveTableComp(editor, rowNode.type) ?? defaultRowComp;
    const cellsOut: React.ReactElement[] = [];
    for (let c = 0; c < rowNode.children.length; c += 1) {
      const cellNode = rowNode.children[c];
      if (!isElementNode(cellNode)) continue;
      const cellPath = [...rowPath, c];
      const cellKey = editor.read.key(cellNode) ?? (c as unknown as NodeKey);
      const cellDom = cellDoms[c] ?? null;
      const cellContent = getTableChildContainer(cellDom);
      const CellComp =
        resolveTableComp(editor, cellNode.type) ?? defaultCellComp;
      const cellHasBlockChildren =
        cellContent !== null &&
        cellNode.children.length > 0 &&
        cellNode.children.every((ch: Descendant) =>
          isBlockElementNode(editor, ch)
        );
      const cellSlot = cellHasBlockChildren
        ? createElement(ContentDOMSliceHost, {
            childCount: cellNode.children.length,
            contentDOM: cellContent,
            direct: true,
          })
        : rowContainer !== null && cellDom !== null && cellContent === cellDom
          ? createElement(ContentDOMSliceHost, {
              childCount: rowNode.children.length,
              childKey: String(cellKey),
              contentDOM: rowContainer,
              from: c,
              logicalParent: contentDOM,
              stripNodeKey: true,
              to: c,
            })
          : createElement(ContentDOMHost, {
              contentDOM: cellContent,
              nodeType: cellNode.type,
              path: cellPath,
            });
      const cellTag =
        cellNode.header === true ||
        cellNode.type === 'th' ||
        cellNode.type === 'tableHeaderCell'
          ? 'th'
          : 'td';
      cellsOut.push(
        renderTablePart(
          editor,
          cellNode,
          cellKey,
          cellPath,
          root,
          readOnly,
          CellComp,
          cellTag,
          'tc',
          cellPlugin,
          cellContent,
          cellSlot
        )
      );
    }
    rowsOut.push(
      renderTablePart(
        editor,
        rowNode,
        rowKey,
        rowPath,
        root,
        readOnly,
        RowComp,
        'tr',
        'tr',
        rowPlugin,
        rowContainer,
        cellsOut
      )
    );
  }
  return rowsOut;
}

interface AdaptedNodeMeta {
  readonly isInline: boolean;
  readonly isTableWidget: boolean;
  readonly isVoid: boolean;
  readonly watchEmptyInjects: boolean;
}

function getAdaptedNodeMeta(
  editor: Editor,
  node: ElementNode,
  contentDOM: HTMLElement | null
): AdaptedNodeMeta {
  const isVoid = editor.kit.schema.isVoid(node.type);
  const isInline = editor.kit.schema.isInline(node.type);
  return {
    isInline,
    isTableWidget:
      node.type === 'table' &&
      contentDOM !== null &&
      Array.isArray(node.children) &&
      node.children.length > 0,
    isVoid,
    watchEmptyInjects: Boolean(
      editor.kit.injects?.length &&
      !isVoid &&
      !isInline &&
      node.children.length === 1 &&
      isTextNode(node.children[0]) &&
      node.children[0].text.length === 0
    ),
  };
}

function renderAdaptedWidgetBody(
  TargetComponent: React.ComponentType<any>,
  sliceBlockChildren: boolean,
  props: WidgetComponentProps<any>,
  meta: AdaptedNodeMeta,
  path: Path,
  effectiveContentDOM: HTMLElement | null,
  readOnly: boolean,
  injectTick: number,
  inheritedRenderers: PlateViewRenderersContextValue,
  placeholderConfig:
    | import('./plate-view-shared').PlaceholderSlotConfig
    | undefined
): React.ReactElement {
  const { contentDOM, editor, node, nodeKey } = props;
  const { isInline, isTableWidget, isVoid } = meta;
  const { root } = inheritedRenderers;
  const rawContentSlot =
    isVoid && isInline
      ? null
      : createElement(ContentDOMHost, {
          contentDOM: effectiveContentDOM,
          nodeType: node.type,
          path,
        });
  const contentSlot =
    !isVoid && placeholderConfig
      ? createElement(
          PlaceholderPortalWrapper,
          {
            disableDefaultStyles: placeholderConfig.disableDefaultStyles,
            placeholder: placeholderConfig.placeholder,
            renderPlaceholder:
              placeholderConfig.renderPlaceholder ?? defaultRenderPlaceholder,
            showPlaceholder: placeholderConfig.showPlaceholder,
          },
          rawContentSlot
        )
      : rawContentSlot;
  const baseAttrs: Record<string, unknown> = {
    ...(isVoid
      ? {
          contentEditable: false,
          ...(isInline ? { 'data-editor-inline': true } : {}),
          suppressContentEditableWarning: true,
        }
      : {}),
    'data-node-key': String(nodeKey),
    'data-node-type': node.type,
  };
  if (injectTick >= 0) {
    applyInjectNodeProps(editor, node, path, baseAttrs, readOnly);
  }
  const plugin = getPluginInstance(editor, node.type);
  const applyWrappers = <T extends React.ReactElement | null>(
    wrappers: readonly NodeWrapperDescriptor[],
    prefix: string,
    slotsObj: Readonly<Record<string, unknown>>,
    inner: T
  ): T => {
    let out: React.ReactElement | null = inner;
    for (let i = wrappers.length - 1; i >= 0 && out; i -= 1) {
      out = createElement(
        NodeWrapperApplier,
        {
          descriptor: wrappers[i],
          editor,
          key: `${prefix}-${wrappers[i].pluginKey}-${i}`,
          node,
          nodeKey,
          path,
          root,
          slots: slotsObj,
        },
        out
      );
    }
    return out as T;
  };
  const makeContentRoot = (fallback: React.ReactNode) =>
    createContentRootSlot(
      editor,
      node,
      inheritedRenderers,
      fallback,
      path,
      root
    );
  const childWrappers = isVoid
    ? []
    : collectNodeWrapperDescriptors(editor, 'wrapNodeChildren');
  const wrappedContentSlot = applyWrappers(
    childWrappers,
    'wnc',
    {
      contentBoundary: stableContentBoundarySlot,
      contentRoot: makeContentRoot(contentSlot),
    },
    contentSlot
  );
  const childCount = Array.isArray(node.children) ? node.children.length : 0;
  const renderChildrenRange = (range?: {
    readonly from?: number;
    readonly to?: number;
  }): React.ReactNode => {
    if (
      !isTableWidget &&
      (!range || (range.from === undefined && range.to === undefined))
    ) {
      return wrappedContentSlot;
    }
    const from = range?.from ?? 0;
    const to = range?.to ?? Math.max(0, childCount - 1);
    if (to < from || childCount === 0) return null;
    return isTableWidget
      ? renderTableRowsRange(
          editor,
          node,
          path,
          root,
          readOnly,
          contentDOM,
          inheritedRenderers,
          from,
          to
        )
      : createElement(ContentDOMSliceHost, {
          childCount,
          contentDOM,
          from,
          key: `slice-${from}`,
          to,
        });
  };
  const slots = {
    children: renderChildrenRange,
    contentBoundary: stableContentBoundarySlot,
    contentRoot: makeContentRoot(wrappedContentSlot),
    externalText: createExternalTextSlot(
      editor,
      node,
      nodeKey,
      path,
      root,
      effectiveContentDOM,
      () => wrappedContentSlot
    ),
  };
  const shouldSliceChildren =
    sliceBlockChildren &&
    !isVoid &&
    !isTableWidget &&
    contentDOM !== null &&
    childWrappers.length === 0 &&
    childCount > 1 &&
    node.children.every((ch: Descendant) => isBlockElementNode(editor, ch));
  const renderedChildren = isTableWidget
    ? renderChildrenRange()
    : shouldSliceChildren
      ? node.children.map((ch: Descendant, idx: number) => {
          const chKey = editor.read.key(ch, root);
          return createElement(ContentDOMSliceHost, {
            childCount,
            ...(chKey !== null ? { childKey: String(chKey) } : {}),
            contentDOM,
            from: idx,
            key: `ch-${String(chKey ?? idx)}`,
            to: idx,
          });
        })
      : wrappedContentSlot;
  const rendered = applyWrappers(
    collectNodeWrapperDescriptors(editor, 'wrapNode'),
    'wn',
    slots,
    createElement(
      TargetComponent,
      {
        attributes: baseAttrs,
        editor,
        element: node,
        node,
        nodeKey,
        nodeProps: baseAttrs,
        path,
        plugin,
        slots,
      },
      renderedChildren
    )
  );
  return createElement(
    ContentBoundaryOwnerContext.Provider,
    {
      value: {
        childCount,
        contentDOM: effectiveContentDOM,
        ownerPath: path,
        renderChildrenRange,
        wrappedContentSlot,
      },
    },
    wrapElementContext(node, nodeKey, path, root, rendered)
  );
}

function subscribeEmptyBlockInjects(
  editor: Editor,
  dispatcher: PortalViewDispatcher | null,
  nodeKey: NodeKey,
  bump: () => void
): () => void {
  if (dispatcher) {
    const u1 = dispatcher.subscribeKey(nodeKey, bump);
    const u2 = dispatcher.subscribeFocus(bump);
    return () => {
      u1();
      u2();
    };
  }
  const u1 = editor.subscribe((c) => {
    if (c.selectionChanged || c.docChanged) bump();
  });
  const u2 = subscribeEditorViewState(editor, bump);
  const u3 = subscribeRootFocus(editor, bump);
  return () => {
    u1();
    u2();
    u3();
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
    const inheritedRenderers = useContext(PlateViewRenderersContext);
    const portalContainer = useContext(PortalContainerContext);
    const placeholderConfig = useContext(PortalPlaceholderContext);
    const readOnly = useContext(PortalReadOnlyContext);
    const dispatcher = useContext(PortalViewDispatcherContext);
    const path = useLiveNodePath(
      editor,
      dispatcher,
      node,
      nodeKey,
      inheritedRenderers.root
    );
    const [preservedContentDOM, setPreservedContentDOM] =
      useState<HTMLElement | null>(contentDOM);
    if (contentDOM && contentDOM !== preservedContentDOM) {
      setPreservedContentDOM(contentDOM);
    }
    const meta = getAdaptedNodeMeta(editor, node, contentDOM);
    const [injectTick, bumpInjectTick] = useReducer((t: number) => t + 1, 0);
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
    useLayoutEffect(
      () =>
        syncWidgetVoidHostEffect(
          portalContainer,
          contentDOM,
          'registry',
          meta.isInline,
          readOnly,
          meta.isVoid
        ),
      [contentDOM, meta.isInline, meta.isVoid, portalContainer, readOnly]
    );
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
      contentDOM ?? preservedContentDOM,
      readOnly,
      injectTick,
      inheritedRenderers,
      placeholderConfig
    );
  };
  ADAPTED_REGISTRY_WIDGETS.add(AdaptedComponent);
  cache.set(TargetComponent as object, AdaptedComponent);
  return AdaptedComponent;
}

const DefaultPromotedElement: React.ComponentType<any> = ({
  attributes,
  children,
  nodeKey,
}) =>
  React.createElement(
    'div',
    {
      ...attributes,
      'data-editor-node': 'element',
      ...(nodeKey !== undefined && nodeKey !== null
        ? { 'data-editor-node-key': String(nodeKey) }
        : {}),
      style: {
        display: 'contents',
        ...(attributes?.style && typeof attributes.style === 'object'
          ? attributes.style
          : undefined),
      },
    },
    children
  );

export const DefaultPromotedWidget =
  /*#__PURE__*/
  adaptRegistryComponent(DefaultPromotedElement);

function isPureStaticRegistryComponent(
  kit: CompiledKit,
  type: string,
  rawComp: unknown
): rawComp is (props: any) => React.ReactNode {
  return (
    !TABLE_INLINE_CHILD_TYPES.has(type) &&
    !kit.schema.isVoid(type) &&
    isValidReactComponent(rawComp) &&
    typeof (rawComp as { readonly domSpec?: unknown }).domSpec !== 'function' &&
    canProbeRenderElementPurely(rawComp as any)
  );
}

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

export function hasPureStaticRegistryComponent(kit: CompiledKit): boolean {
  if (!kit.components?.size) return false;
  for (const [type, rawComp] of kit.components) {
    if (isPureStaticRegistryComponent(kit, type, rawComp)) return true;
  }
  return false;
}

function probeRegistryStaticElementSpec(
  el: ElementNode,
  path: Path,
  editor: Editor
): DOMElementSpecHint | null {
  const rawComp = editor.kit.components?.get(el.type);
  if (!isPureStaticRegistryComponent(editor.kit, el.type, rawComp)) {
    return null;
  }
  return extractStaticElementSpec(el, path, rawComp, editor);
}

type ExternalTextHostModule = typeof import('./external-text-host');

function renderLazyExternalTextBody<TConfig>(
  props: {
    readonly adapter: ExternalTextAdapter<TConfig>;
    readonly ariaLabel: string;
    readonly config: TConfig;
    readonly contentDOM: HTMLElement | null;
    readonly editor: Editor;
    readonly element: ElementNode;
    readonly elementKey: NodeKey;
    readonly fallback?: (children: React.ReactNode) => React.ReactNode;
    readonly path: Path;
    readonly renderFallbackChildren: () => React.ReactNode;
    readonly root: string | undefined;
  },
  mod: ExternalTextHostModule | null,
  bridge: import('./plate-view-shared').ExternalTextBridgeLike | null
): React.ReactNode {
  const realRuntime = bridge?.getReal() ?? null;
  if (!mod || (bridge && !realRuntime)) {
    const fallbackChildren = props.renderFallbackChildren();
    return props.fallback ? props.fallback(fallbackChildren) : fallbackChildren;
  }
  const node = createElement(
    mod.EditableExternalText as React.ComponentType<any>,
    props
  );
  return realRuntime
    ? createElement(
        mod.ExternalTextRuntimeContext.Provider,
        { value: realRuntime },
        node
      )
    : node;
}

function LazyEditableExternalText<TConfig = undefined>(props: {
  readonly adapter: ExternalTextAdapter<TConfig>;
  readonly ariaLabel: string;
  readonly config: TConfig;
  readonly contentDOM: HTMLElement | null;
  readonly editor: Editor;
  readonly element: ElementNode;
  readonly elementKey: NodeKey;
  readonly fallback?: (children: React.ReactNode) => React.ReactNode;
  readonly path: Path;
  readonly renderFallbackChildren: () => React.ReactNode;
  readonly root: string | undefined;
}): React.ReactNode {
  const bridge = useContext(LazyExternalTextBridgeContext);
  const mod = useLazyModule(
    () =>
      bridge && !bridge.getReal() ? null : getLoadedExternalTextHostModule(),
    bridge ? bridge.ensureLoaded : loadExternalTextHostModule
  );
  return renderLazyExternalTextBody(props, mod, bridge);
}

const NON_STRUCTURAL_STEPS =
  /*#__PURE__*/
  new Set([
    'spliceText',
    'setLeafMarks',
    'setSelection',
    'setMeta',
    'recordOp',
  ]);

function isStructuralCommitStep(step: Commit['steps'][number]): boolean {
  return !NON_STRUCTURAL_STEPS.has(step.kind ?? '');
}

function collectSelectionAncestryKeys(
  editor: Editor,
  root: string | undefined,
  sel: Selection | null
): Set<NodeKey> {
  const out = new Set<NodeKey>();
  if (!isSelectionInTargetRoot(sel, root)) return out;
  const addAncestry = (p: Path) => {
    for (let len = 1; len <= p.length; len += 1) {
      const k = editor.read.key(p.slice(0, len), root);
      if (k !== null) out.add(k);
    }
  };
  if (sel.kind === 'node') {
    for (const p of sel.paths) addAncestry(p);
  } else if (sel.kind === 'text') {
    addAncestry(sel.anchor.path);
    if (!pathEquals(sel.anchor.path, sel.focus.path)) {
      addAncestry(sel.focus.path);
      const aTop = sel.anchor.path[0] ?? 0;
      const fTop = sel.focus.path[0] ?? 0;
      const lo = Math.min(aTop, fTop);
      const hi = Math.max(aTop, fTop);
      if (hi - lo <= 64) {
        for (let bi = lo; bi <= hi; bi += 1) {
          const k = editor.read.key([bi], root);
          if (k !== null) out.add(k);
        }
      }
    }
  } else if (sel.kind === 'multi-range') {
    for (const r of sel.ranges) {
      addAncestry(r.anchor.path);
      addAncestry(r.focus.path);
    }
  }
  return out;
}

export function createPortalViewDispatcher(
  editor: Editor,
  root: string | undefined
): PortalViewDispatcher {
  const pathListeners = new Set<() => void>();
  const focusListeners = new Set<() => void>();
  const selKeyListeners = new Map<NodeKey, Set<() => void>>();
  const keyListeners = new Map<NodeKey, Set<() => void>>();
  let unsubEditor: (() => void) | null = null;
  let unsubFocusView: (() => void) | null = null;
  let unsubFocusRoot: (() => void) | null = null;
  let lastFocused = false;
  let prevSelKeys = new Set<NodeKey>();
  let prevSelectionWasWideRange = false;

  const isWideRange = (sel: Selection | null): boolean =>
    Boolean(
      sel?.kind === 'text' &&
      Math.abs((sel.focus.path[0] ?? 0) - (sel.anchor.path[0] ?? 0)) > 64
    );

  const fireSet = (set: ReadonlySet<() => void> | undefined) => {
    if (set) for (const l of [...set]) l();
  };

  const forEachDiffKey = (
    a: ReadonlySet<NodeKey>,
    b: ReadonlySet<NodeKey>,
    cb: (k: NodeKey) => void
  ) => {
    for (const k of a) if (!b.has(k)) cb(k);
    for (const k of b) if (!a.has(k)) cb(k);
  };

  const notifyFocusIfChanged = () => {
    const nextFocused = Boolean(editor.api?.dom?.isFocused?.());
    if (nextFocused !== lastFocused) {
      lastFocused = nextFocused;
      fireSet(focusListeners);
    }
  };

  const syncSubscriptions = () => {
    const needsEditor =
      pathListeners.size > 0 ||
      focusListeners.size > 0 ||
      selKeyListeners.size > 0 ||
      keyListeners.size > 0;
    if (needsEditor && !unsubEditor) {
      lastFocused = Boolean(editor.api?.dom?.isFocused?.());
      const curSel = editor.read.selection();
      prevSelKeys = collectSelectionAncestryKeys(editor, root, curSel);
      prevSelectionWasWideRange = isWideRange(curSel);
      unsubEditor = editor.subscribe((commit) => {
        const structural =
          commit.sessionSwapped ||
          (commit.docChanged &&
            (commit.steps.length === 0 ||
              commit.steps.some(isStructuralCommitStep)));
        if (structural) fireSet(pathListeners);
        if (focusListeners.size > 0) notifyFocusIfChanged();
        if (
          (selKeyListeners.size > 0 || keyListeners.size > 0) &&
          (commit.selectionChanged ||
            commit.docChanged ||
            commit.sessionSwapped)
        ) {
          const cur = editor.read.selection();
          const nextWide = isWideRange(cur);
          const nextSelKeys = collectSelectionAncestryKeys(editor, root, cur);
          if (commit.sessionSwapped || nextWide || prevSelectionWasWideRange) {
            prevSelKeys = nextSelKeys;
            prevSelectionWasWideRange = nextWide;
            for (const map of [selKeyListeners, keyListeners]) {
              for (const set of [...map.values()]) fireSet(set);
            }
            return;
          }
          if (selKeyListeners.size > 0) {
            forEachDiffKey(prevSelKeys, nextSelKeys, (k) =>
              fireSet(selKeyListeners.get(k))
            );
          }
          if (keyListeners.size > 0) {
            const notified = new Set<NodeKey>();
            const fireKey = (k: NodeKey) => {
              if (!notified.has(k) && keyListeners.has(k)) {
                notified.add(k);
                fireSet(keyListeners.get(k));
              }
            };
            forEachDiffKey(prevSelKeys, nextSelKeys, fireKey);
            if (commit.docChanged && commit.changed?.nodeKeys) {
              for (const k of commit.changed.nodeKeys()) fireKey(k);
            }
            if (structural) {
              for (const k of keyListeners.keys()) fireKey(k);
            }
          }
          prevSelKeys = nextSelKeys;
          prevSelectionWasWideRange = false;
        }
      });
    } else if (!needsEditor && unsubEditor) {
      unsubEditor();
      unsubEditor = null;
      prevSelKeys.clear();
    }

    const needsFocus = focusListeners.size > 0;
    if (needsFocus && !unsubFocusView) {
      lastFocused = Boolean(editor.api?.dom?.isFocused?.());
      unsubFocusView = subscribeEditorViewState(editor, notifyFocusIfChanged);
      unsubFocusRoot = subscribeRootFocus(editor, notifyFocusIfChanged);
    } else if (!needsFocus && unsubFocusView) {
      unsubFocusView();
      unsubFocusRoot?.();
      unsubFocusView = null;
      unsubFocusRoot = null;
    }
  };

  const subscribeSimple = (
    set: Set<() => void>,
    listener: () => void,
    onEmpty?: () => void
  ) => {
    const unsub = subscribeSet(set, listener);
    syncSubscriptions();
    return () => {
      unsub();
      if (set.size === 0) onEmpty?.();
      syncSubscriptions();
    };
  };

  const subscribeMapKey = (
    map: Map<NodeKey, Set<() => void>>,
    key: NodeKey,
    listener: () => void
  ) => {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    return subscribeSimple(set, listener, () => map.delete(key));
  };

  return {
    subscribeFocus: (listener) => subscribeSimple(focusListeners, listener),
    subscribeKey: (key, listener) =>
      subscribeMapKey(keyListeners, key, listener),
    subscribePath: (listener) => subscribeSimple(pathListeners, listener),
    subscribeSelectionForKey: (key, listener) =>
      subscribeMapKey(selKeyListeners, key, listener),
  };
}

export function buildLegacyElementSpecFn(
  editor: Editor,
  getRenderElement: () => ((props: any) => React.ReactNode) | undefined
): NonNullable<DOMSpec['element']> {
  return (elNode, path) =>
    probeRegistryStaticElementSpec(elNode, path, editor) ??
    resolveRenderElementStaticSpec(elNode, path, getRenderElement(), editor) ??
    editor.kit.domElementSpecs.get(elNode.type)?.(elNode, path) ?? {
      tag: editor.kit.schema.isInline(elNode.type) ? 'span' : 'div',
    };
}

export function buildLegacyLeafSpecFn(
  getBaseLeaf: () => DOMSpec['leaf'] | undefined,
  getRenderLeaf: () => ((props: any) => React.ReactNode) | undefined,
  getRenderText: () => ((props: any) => React.ReactNode) | undefined
): NonNullable<DOMSpec['leaf']> {
  return (marks, text, path) => {
    const baseLeaf = getBaseLeaf();
    const curRenderLeaf = getRenderLeaf();
    const curRenderText = getRenderText();
    const fromReact =
      curRenderLeaf || curRenderText
        ? extractLeafSpecFromRenderers(text, path, curRenderLeaf, curRenderText)
        : {};
    return baseLeaf
      ? mergeLeafSpecs(baseLeaf(marks, text, path), fromReact)
      : fromReact;
  };
}

export function isLegacyRegistryOrRenderWidgetElement(
  editor: Editor,
  nodeEl: ElementNode,
  resolvedPath: Path,
  renderElement: ((props: any) => React.ReactNode) | undefined,
  hasBaseElementSpec: boolean
): boolean {
  const regComp = editor.kit.components?.get(nodeEl.type);
  if (isPureStaticRegistryComponent(editor.kit, nodeEl.type, regComp)) {
    return (
      extractStaticElementSpec(nodeEl, resolvedPath, regComp, editor) === null
    );
  }
  if (!isValidReactComponent(renderElement)) return false;
  if (hasBaseElementSpec) return true;
  return (
    resolveRenderElementStaticSpec(
      nodeEl,
      resolvedPath,
      renderElement,
      editor
    ) === null
  );
}

export function probeLegacySsrExternalWidget(
  editor: Editor,
  root: string | undefined,
  el: ElementNode,
  renderElement: ((props: any) => React.ReactNode) | undefined,
  ssrExternalMarkers: Array<{ readonly html: string; readonly marker: string }>
): string | undefined {
  if (
    !canProbeRenderElementPurely(renderElement) ||
    el.children.length !== 1 ||
    !isTextNode(el.children[0])
  ) {
    return undefined;
  }
  const behavior = editor.kit.schema.getElementBehavior(el.type);
  if (behavior.void || behavior.inline) return undefined;
  const elPath = editor.read.nodes.path(el, root) ?? [0];
  let ariaLabel: string | null = null;
  const noop = () => null;
  try {
    void renderElement(
      makeElementProbeArgs(el, elPath, editor, {}, null, {
        children: noop,
        contentBoundary: noop,
        contentRoot: noop,
        externalText: (opts?: { readonly ariaLabel?: unknown }) => {
          const { ariaLabel: label } = opts ?? {};
          if (typeof label === 'string' && label.trim()) ariaLabel = label;
          return null;
        },
      })
    );
  } catch {
    // ignore partial probe throw if externalText already captured ariaLabel
  }
  if (!ariaLabel) return undefined;
  const marker = `<span data-ext-ssr="${ssrExternalMarkers.length}"></span>`;
  ssrExternalMarkers.push({
    html: `<span data-widget-static="true" aria-label="${escapeHtmlAttr(ariaLabel)}" contenteditable="false" data-editor-external-text="" data-editor-external-text-path="${escapeHtmlAttr(elPath.join(','))}" data-foreign-surface="external-text" role="group" style="display:block"></span>`,
    marker,
  });
  return marker;
}

export function buildPreRenderedLegacyHoles(
  editor: Editor,
  root: string | undefined,
  renderElement?: (props: any) => React.ReactNode
): Map<NodeKey, WidgetHoleInfo> | null {
  const blocks = editor.read.children(root);
  if (blocks.length === 0 || blocks.length > 64) return null;
  const canProbeStatic = canProbeRenderElementPurely(renderElement);
  const map = new Map<NodeKey, WidgetHoleInfo>();
  for (let i = 0; i < blocks.length; i += 1) {
    const node = blocks[i];
    if (!isElementNode(node)) continue;
    if (
      editor.kit.schema.isVoid(node.type) ||
      'childRoots' in node ||
      'contentRoots' in node ||
      (canProbeStatic &&
        renderElement &&
        extractStaticElementSpec(node, [i], renderElement, editor) !== null)
    ) {
      continue;
    }
    const key = editor.read.key(node, root);
    if (key === null) continue;
    const container = document.createElement(
      editor.kit.schema.isInline(node.type) ? 'span' : 'div'
    );
    container.setAttribute('data-widget-portal', 'true');
    container.style.display = 'contents';
    map.set(key, {
      container,
      contentDOM: null,
      key,
      node,
    });
  }
  return map.size > 0 ? map : null;
}

const AUTHORED_WIDGET_HOST_ATTRS =
  /*#__PURE__*/
  'data-editor-authored-change data-editor-authored-kind data-editor-authored-groups data-editor-authored-author data-editor-authored-color'.split(
    ' '
  );

const PORTAL_BOUNDARY_ATTRS =
  /*#__PURE__*/
  'data-widget-key data-widget-content data-editor data-editor-content-host data-editor-content-slice data-editor-dom-coverage-boundary data-editor-root data-foreign-surface'.split(
    ' '
  );

const PRIMARY_PORTAL_ELEMENTS =
  /*#__PURE__*/
  new WeakMap<HTMLElement, { readonly el: Element; readonly key: string }>();

export function syncWidgetHostElementAttr(
  hole: WidgetHoleInfo,
  editor?: Editor
): void {
  const hostEl = hole.container.parentElement;
  if (!hostEl || !hostEl.hasAttribute('data-widget-key')) return;
  const keyStr = String(hole.key);
  const nodeType = hole.node.type;
  const isVoidHost =
    editor !== undefined
      ? editor.kit.schema.isVoid(nodeType)
      : hostEl.getAttribute('data-editor-void') === 'true';
  const isInlineHost =
    editor !== undefined
      ? editor.kit.schema.isInline(nodeType)
      : hostEl.getAttribute('data-editor-inline') === 'true';

  syncAttrs(hostEl, [
    ['data-editor-widget', 'element'],
    ...(nodeType ? ([['data-node-type', nodeType]] as const) : []),
    ...(isVoidHost || editor !== undefined
      ? ([['data-editor-void', isVoidHost ? 'true' : null]] as const)
      : []),
    ...(isInlineHost || editor !== undefined
      ? ([['data-editor-inline', isInlineHost ? 'true' : null]] as const)
      : []),
  ]);

  let found: Element | null = null;
  let fallbackElem: Element | null = null;
  let dataNodeKeyEl: Element | null = null;
  const visited: Element[] = [];
  const stack: Element[] = Array.from(hole.container.children).reverse();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || PORTAL_BOUNDARY_ATTRS.some((a) => cur.hasAttribute(a))) {
      continue;
    }
    visited.push(cur);
    const t = cur.getAttribute('data-editor-node');
    const k = cur.getAttribute('data-editor-node-key');
    if (!found && t !== 'text' && k === keyStr) found = cur;
    else if (!fallbackElem && t === 'element' && (k === null || k === keyStr)) {
      fallbackElem = cur;
    }
    if (!dataNodeKeyEl && cur.getAttribute('data-node-key') === keyStr) {
      dataNodeKeyEl = cur;
    }
    for (let i = cur.children.length - 1; i >= 0; i -= 1) {
      stack.push(cur.children[i]);
    }
  }
  let portalInnerEl: Element | null = found ?? fallbackElem;
  if (portalInnerEl) {
    PRIMARY_PORTAL_ELEMENTS.set(hole.container, {
      el: portalInnerEl,
      key: keyStr,
    });
  } else {
    const cached = PRIMARY_PORTAL_ELEMENTS.get(hole.container);
    if (cached && cached.key === keyStr && hole.container.contains(cached.el)) {
      portalInnerEl = cached.el;
    }
  }

  const preserveEl =
    portalInnerEl && !(isInlineHost && isVoidHost) ? portalInnerEl : null;
  for (const cur of visited) {
    if (cur === preserveEl) continue;
    const t = cur.getAttribute('data-editor-node');
    const k = cur.getAttribute('data-editor-node-key');
    if (t === 'element' && (k === null || k === keyStr)) {
      cur.removeAttribute('data-editor-node');
    }
    if (t !== 'text' && k === keyStr) {
      cur.removeAttribute('data-editor-node-key');
    }
  }

  if (preserveEl) {
    syncAttrs(preserveEl, [
      ['data-editor-node', 'element'],
      ['data-editor-node-key', keyStr],
      ...(isVoidHost || editor !== undefined
        ? ([['data-editor-void', isVoidHost ? 'true' : null]] as const)
        : []),
    ]);
    clearAttrs(hostEl, [
      'data-editor-node',
      'data-editor-node-key',
      'data-node-key',
      ...AUTHORED_WIDGET_HOST_ATTRS,
    ]);
  } else {
    syncAttrs(hostEl, [
      ['data-editor-node', 'element'],
      ['data-editor-node-key', keyStr],
      ['data-node-key', keyStr],
    ]);
  }

  const innerEl =
    portalInnerEl ?? dataNodeKeyEl ?? hole.container.firstElementChild;
  if (!innerEl) return;

  for (const attrName of 'data-probe-read-only data-node-selection-highlight data-editor-selected data-editor-selection-mode'.split(
    ' '
  )) {
    syncAttr(hostEl, attrName, innerEl.getAttribute(attrName));
  }
  if (
    !portalInnerEl &&
    (innerEl.hasAttribute('data-editor-authored-change') ||
      innerEl.hasAttribute('data-editor-authored-kind'))
  ) {
    clearAttrs(hostEl, AUTHORED_WIDGET_HOST_ATTRS);
  }
}

export function restoreStaticHole(
  hole: WidgetHoleInfo,
  cfg: BoundWidgetConfig<any>,
  key: NodeKey,
  toKey: WeakMap<Element, NodeKey>,
  observed: Set<Element>,
  io: IntersectionObserver | null,
  mountedPortalContainers?: WeakSet<HTMLElement>
): void {
  if (
    !hole.container.isConnected ||
    cfg.eager ||
    !cfg.renderStatic ||
    mountedPortalContainers?.has(hole.container) ||
    (hole.contentDOM && hole.container.contains(hole.contentDOM))
  ) {
    return;
  }
  hole.container.innerHTML = sanitizeHtmlFragment(
    cfg.renderStatic(hole.node, '')
  );
  toKey.set(hole.container, key);
  if (io) {
    observed.add(hole.container);
    io.observe(hole.container);
  }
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
  const curSel = editor.read.selection();
  if (
    !curSel ||
    curSel.kind !== 'text' ||
    normalizeRoot(curSel.root) !== normalizeRoot(root) ||
    (pathEquals(curSel.anchor.path, curSel.focus.path) &&
      curSel.anchor.offset === curSel.focus.offset)
  ) {
    return;
  }
  if (!hasDOMSelectionInEl(el, true)) syncSelectionToDOM?.();
}

export function mergeLegacyKitComponentsIntoWidgetMap(
  kit: CompiledKit,
  merged: Map<string, BoundWidgetConfig<any>>
): void {
  if (!kit.components?.size) return;
  for (const [type, rawComp] of kit.components) {
    if (
      merged.has(type) ||
      !isValidReactComponent(rawComp) ||
      typeof (rawComp as { readonly domSpec?: unknown }).domSpec ===
        'function' ||
      isPureStaticRegistryComponent(kit, type, rawComp)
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
