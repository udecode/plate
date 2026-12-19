import React, {
  createElement,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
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
  sanitizeHtmlFragment,
  subscribeEditorViewState,
  type Selection,
  type TextNode,
} from '../core';
import { escapeHtmlAttr } from '../core/html';
import type { DOMSpec, WidgetHoleInfo } from '../dom';
import { useEditor } from './context';
import type {
  ExternalTextAdapter,
  ExternalTextOptions,
} from './external-text-host';
import {
  ADAPTED_REGISTRY_WIDGETS,
  clearWidgetContentDOMLogicalParent,
  collectNodeWrapperDescriptors,
  ContentBoundaryOwnerContext,
  type ContentRootSlotOptions,
  ElementContext,
  EXPLICIT_CONTENT_BOUNDARY_DOMS,
  getDocumentSelection,
  LazyExternalTextBridgeContext,
  loadExternalTextHostModule,
  getRegisteredPlateViewComponent,
  HIDDEN_BOUNDARY_DETACH_COUNTS,
  HIDDEN_BOUNDARY_RESTORE_INFO,
  getRenderElementDomSpecFn,
  type HiddenBoundaryEntry,
  HiddenBoundaryRegistryContext,
  isInjectEntryDisabledInReadOnly,
  isInsideNonEditableDescendant,
  isNativeTextControlElement,
  isSetContentRootSlot,
  isUnknownPreservedElement,
  isValidReactComponent,
  linkWidgetContentDOM,
  matchesInjectTargetPlugin,
  type NodeWrapperDescriptor,
  PlateViewRenderersContext,
  type PlateViewRenderersContextValue,
  PortalContainerContext,
  PortalPlaceholderContext,
  PortalReadOnlyContext,
  type PortalViewDispatcher,
  PortalViewDispatcherContext,
  restoreDOMSelectionIfDisturbed,
  setElementDisplay,
  snapshotDOMSelectionInSubtree,
  subscribeRootFocus,
  TABLE_INLINE_CHILD_TYPES,
  writeSelectionToMountedEditable,
} from './plate-view-lazy-shared';
import {
  ContentDOMSliceHost,
  defaultRenderPlaceholder,
  DirectCellContentHost,
  PlaceholderPortalWrapper,
} from './view-overlays';
import type { BoundWidgetConfig, WidgetComponentProps } from './widgets';

export { isUnknownPreservedElement };

const REGISTRY_ADAPTER_CACHE = new WeakMap<
  object,
  React.ComponentType<WidgetComponentProps<any>>
>();
const REGISTRY_SLICE_ADAPTER_CACHE = new WeakMap<
  object,
  React.ComponentType<WidgetComponentProps<any>>
>();
const REACT_MEMO_TYPE = Symbol.for('react.memo');
const REACT_FORWARD_REF_TYPE = Symbol.for('react.forward_ref');
const LEAF_CHILD_SENTINEL = Symbol('editor.leaf.child');

type CrossRootRuntimeModule = typeof import('./cross-root-runtime');
let loadedCrossRootModLocal: CrossRootRuntimeModule | null = null;
let loadingCrossRootPromiseLocal: Promise<CrossRootRuntimeModule> | null = null;
function loadCrossRootForLegacy(): Promise<CrossRootRuntimeModule> {
  if (loadedCrossRootModLocal) return Promise.resolve(loadedCrossRootModLocal);
  if (!loadingCrossRootPromiseLocal) {
    loadingCrossRootPromiseLocal = import('./cross-root-runtime').then(
      (mod) => {
        loadedCrossRootModLocal = mod;
        return mod;
      }
    );
  }
  return loadingCrossRootPromiseLocal;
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
  if (!activeEl || !editable.contains(activeEl)) return false;
  if (activeEl.closest('[data-editor="true"]') !== editable) return false;
  if (isInsideNonEditableDescendant(editable, activeEl)) return false;
  if (activeEl.closest('[data-foreign-surface]')) return false;
  return !(
    activeEl instanceof HTMLElement && isNativeTextControlElement(activeEl)
  );
}

function isPathPrefix(prefix: Path, target: Path): boolean {
  if (prefix.length > target.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (prefix[i] !== target[i]) return false;
  }
  return true;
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
  const rawParent = contentDOM.parentNode;
  if (
    !(rawParent instanceof HTMLElement) ||
    rawParent.tagName !== 'TABLE' ||
    !rawParent.parentElement?.hasAttribute('data-widget-key')
  ) {
    return;
  }
  const widgetHost = rawParent.parentElement;
  if (!HIDDEN_BOUNDARY_RESTORE_INFO.has(contentDOM)) {
    HIDDEN_BOUNDARY_RESTORE_INFO.set(contentDOM, {
      nextSibling: rawParent.nextSibling,
      parent: widgetHost,
      target: rawParent,
    });
  }
  (contentDOM as { __edLogicalParent?: HTMLElement | null }).__edLogicalParent =
    widgetHost;
  (widgetHost as { __edWidgetContent?: HTMLElement | null }).__edWidgetContent =
    contentDOM;
  rawParent.remove();
}

function retainHiddenContentDOMDetach(contentDOM: HTMLElement): () => void {
  const count = (HIDDEN_BOUNDARY_DETACH_COUNTS.get(contentDOM) ?? 0) + 1;
  HIDDEN_BOUNDARY_DETACH_COUNTS.set(contentDOM, count);
  EXPLICIT_CONTENT_BOUNDARY_DOMS.add(contentDOM);
  const rawParent = contentDOM.parentNode;
  const existingRestore = HIDDEN_BOUNDARY_RESTORE_INFO.get(contentDOM);
  const alreadyDetachedViaWrapper =
    existingRestore?.target !== undefined &&
    existingRestore.target === rawParent &&
    !existingRestore.target.parentNode;
  if (rawParent && !alreadyDetachedViaWrapper) {
    const isTableWrapper =
      rawParent instanceof HTMLElement &&
      rawParent.tagName === 'TABLE' &&
      rawParent.parentElement !== null &&
      rawParent.parentElement.hasAttribute('data-widget-key');
    const detachTarget = isTableWrapper ? rawParent : contentDOM;
    const widgetHost = isTableWrapper
      ? rawParent.parentElement
      : rawParent instanceof HTMLElement &&
          rawParent.hasAttribute('data-widget-key')
        ? rawParent
        : null;
    if (widgetHost) {
      if (!HIDDEN_BOUNDARY_RESTORE_INFO.has(contentDOM)) {
        HIDDEN_BOUNDARY_RESTORE_INFO.set(contentDOM, {
          nextSibling: detachTarget.nextSibling,
          parent: widgetHost,
          target: detachTarget,
        });
      }
      (
        contentDOM as { __edLogicalParent?: HTMLElement | null }
      ).__edLogicalParent = widgetHost;
      (
        widgetHost as { __edWidgetContent?: HTMLElement | null }
      ).__edWidgetContent = contentDOM;
    }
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
      if (
        info.nextSibling &&
        info.nextSibling.parentNode === info.parent &&
        'before' in info.nextSibling
      ) {
        info.nextSibling.before(restoreTarget);
      } else {
        info.parent.appendChild(restoreTarget);
      }
    }
  };
}

export function adaptUnknownElementComponent(
  renderUnknownElement: (props: any) => React.ReactNode,
  root: string | undefined
): React.ComponentType<WidgetComponentProps<any>> {
  const UnknownElementWidget: React.ComponentType<
    WidgetComponentProps<any>
  > = ({ contentDOM, editor, node, nodeKey }) => {
    const portalContainer = useContext(PortalContainerContext);
    const path = editor.read.nodes.path(node, root) ??
      editor.read.nodes.path(nodeKey, root) ?? [0];
    let inline = false;
    if (path.length > 1) {
      const parent = editor.read.node(path.slice(0, -1), root);
      if (parent && isElementNode(parent) && parent.children.some(isTextNode)) {
        inline = true;
      }
    }

    useLayoutEffect(() => {
      const hostEl =
        portalContainer?.parentElement ??
        (contentDOM?.closest?.('[data-widget-key]') as HTMLElement | null) ??
        null;
      const prevContentDisplay = contentDOM?.style.display ?? '';
      if (contentDOM) {
        setElementDisplay(contentDOM, 'none');
        contentDOM.setAttribute('contenteditable', 'false');
        contentDOM.setAttribute('aria-hidden', 'true');
      }
      const prevHostDisplay = hostEl?.style.display ?? '';
      const prevPortalDisplay = portalContainer?.style.display ?? '';
      if (hostEl) {
        hostEl.setAttribute('contenteditable', 'false');
        hostEl.setAttribute('data-editor-void', 'true');
        if (inline) setElementDisplay(hostEl, 'inline');
      }
      if (portalContainer && inline) {
        setElementDisplay(portalContainer, 'inline');
      }
      return () => {
        if (contentDOM) {
          setElementDisplay(contentDOM, prevContentDisplay);
          contentDOM.removeAttribute('aria-hidden');
        }
        if (hostEl) {
          hostEl.removeAttribute('contenteditable');
          hostEl.removeAttribute('data-editor-void');
          if (inline) setElementDisplay(hostEl, prevHostDisplay);
        }
        if (portalContainer && inline) {
          setElementDisplay(portalContainer, prevPortalDisplay);
        }
      };
    }, [contentDOM, inline, portalContainer]);

    const attributes: Record<string, unknown> = {
      contentEditable: false,
      ...(inline ? { 'data-editor-inline': true } : {}),
      'data-editor-node': 'element',
      'data-editor-node-key': String(nodeKey),
      'data-editor-void': 'true',
      'data-node-key': String(nodeKey),
      'data-node-type': node.type,
      'data-unknown-element': node.type,
    };

    return createElement(
      ElementContext.Provider,
      { value: { element: node, nodeKey, path, root } },
      createElement(
        Fragment,
        null,
        renderUnknownElement({
          attributes,
          children: null,
          element: node,
          inline,
        })
      )
    );
  };
  return UnknownElementWidget;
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
  const [mod, setMod] = useState<CrossRootRuntimeModule | null>(
    () => loadedCrossRootModLocal
  );
  useEffect(() => {
    if (mod) return undefined;
    let active = true;
    void loadCrossRootForLegacy().then((loaded) => {
      if (active) setMod(loaded);
    });
    return () => {
      active = false;
    };
  }, [mod]);
  if (!mod) return null;
  const PlateViewComponent = getRegisteredPlateViewComponent();
  if (!PlateViewComponent) return null;
  return React.createElement(mod.NestedContentRootSlot, {
    ...props,
    PlateViewComponent,
  });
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
    const childRoots =
      nodeRec.childRoots && typeof nodeRec.childRoots === 'object'
        ? (nodeRec.childRoots as Record<string, unknown>)
        : undefined;
    const contentRoots =
      nodeRec.contentRoots && typeof nodeRec.contentRoots === 'object'
        ? (nodeRec.contentRoots as Record<string, unknown>)
        : undefined;
    const rootKey =
      (childRoots &&
      Object.hasOwn(childRoots, slotName) &&
      typeof childRoots[slotName] === 'string'
        ? childRoots[slotName]
        : undefined) ??
      (contentRoots &&
      Object.hasOwn(contentRoots, slotName) &&
      typeof contentRoots[slotName] === 'string'
        ? contentRoots[slotName]
        : undefined) ??
      (slotName === 'default' && typeof nodeRec.childRoot === 'string'
        ? nodeRec.childRoot
        : undefined) ??
      slotName;
    const isSetRoot = isSetContentRootSlot(editor, node.type, slotName);
    const attrs: Record<string, string | undefined> = {};
    if (rootOpts?.ariaLabel) attrs['aria-label'] = rootOpts.ariaLabel;
    if (rootOpts?.id) attrs.id = rootOpts.id;
    if (isSetRoot) attrs['data-editor-root-structure'] = 'set';
    if (ownerPath) attrs['data-editor-owner-path'] = ownerPath.join(',');
    attrs['data-editor-owner-root'] = ownerRoot ?? 'main';
    attrs['data-editor-owner-slot'] = slotName;
    return React.createElement(LazyNestedContentRootSlot, {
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

function isPathCoveredBySelectionInRoot(
  path: Path,
  root: string | undefined,
  sel: import('../core').Selection | null
): boolean {
  if (!sel || sel.kind === 'record') return false;
  const selRoot = sel.root === 'main' ? undefined : sel.root;
  const targetRoot = root === 'main' ? undefined : root;
  if (selRoot !== targetRoot) return false;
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

export function adaptVoidComponent(
  renderVoid: (props: any) => React.ReactNode,
  root: string | undefined
): React.ComponentType<WidgetComponentProps<any>> {
  const VoidElementWidget: React.ComponentType<WidgetComponentProps<any>> = ({
    contentDOM,
    editor,
    node,
    nodeKey,
  }) => {
    const inheritedRenderers = useContext(PlateViewRenderersContext);
    const portalContainer = useContext(PortalContainerContext);
    const readOnly = useContext(PortalReadOnlyContext);
    const dispatcher = useContext(PortalViewDispatcherContext);
    const subscribePath = useCallback(
      (onChange: () => void) =>
        dispatcher
          ? dispatcher.subscribePath(onChange)
          : editor.subscribe(onChange),
      [dispatcher, editor]
    );
    const livePathKey = useSyncExternalStore(
      subscribePath,
      () =>
        (
          editor.read.nodes.path(node, root) ??
          editor.read.nodes.path(nodeKey, root) ?? [0]
        ).join(','),
      () => '0'
    );
    const path = useMemo(
      () => livePathKey.split(',').map(Number),
      [livePathKey]
    );
    const inline = editor.kit.schema.isInline(node.type);

    const subscribeFocus = useCallback(
      (onChange: () => void) => {
        if (dispatcher) return dispatcher.subscribeFocus(onChange);
        const unsubView = subscribeEditorViewState(editor, onChange);
        const unsubEd = editor.subscribe(onChange);
        return () => {
          unsubView();
          unsubEd();
        };
      },
      [dispatcher, editor]
    );
    const focused = useSyncExternalStore(
      subscribeFocus,
      () => Boolean(editor.api?.dom?.isFocused?.()),
      () => false
    );
    const subscribeSelected = useCallback(
      (onChange: () => void) =>
        dispatcher
          ? dispatcher.subscribeSelectionForKey(nodeKey, onChange)
          : editor.subscribe(onChange),
      [dispatcher, editor, nodeKey]
    );
    const selected = useSyncExternalStore(
      subscribeSelected,
      () => isPathCoveredBySelectionInRoot(path, root, editor.read.selection()),
      () => false
    );

    useLayoutEffect(() => {
      const hostEl =
        portalContainer?.parentElement ??
        (contentDOM?.closest?.('[data-widget-key]') as HTMLElement | null) ??
        null;
      const prevHostDisplay = hostEl?.style.display ?? '';
      const prevPortalDisplay = portalContainer?.style.display ?? '';
      let onHostPointerDownCapture: ((event: PointerEvent) => void) | null =
        null;
      if (hostEl) {
        if (inline || readOnly) {
          hostEl.setAttribute('contenteditable', 'false');
        } else if (hostEl.hasAttribute('contenteditable')) {
          hostEl.removeAttribute('contenteditable');
        }
        hostEl.setAttribute('data-editor-void', 'true');
        if (inline) {
          setElementDisplay(hostEl, 'inline');
          if (hostEl.hasAttribute('draggable')) {
            hostEl.removeAttribute('draggable');
          }
        } else if (!readOnly) {
          hostEl.setAttribute('draggable', 'true');
          onHostPointerDownCapture = (event: PointerEvent) => {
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
          hostEl.addEventListener(
            'pointerdown',
            onHostPointerDownCapture,
            true
          );
        } else if (hostEl.hasAttribute('draggable')) {
          hostEl.removeAttribute('draggable');
        }
      }
      if (portalContainer && inline) {
        setElementDisplay(portalContainer, 'inline');
      }
      return () => {
        if (hostEl) {
          if (onHostPointerDownCapture) {
            hostEl.removeEventListener(
              'pointerdown',
              onHostPointerDownCapture,
              true
            );
            hostEl.style.removeProperty('-webkit-user-drag');
          }
          if (inline) setElementDisplay(hostEl, prevHostDisplay);
          else if (hostEl.hasAttribute('draggable')) {
            hostEl.removeAttribute('draggable');
          }
        }
        if (portalContainer && inline) {
          setElementDisplay(portalContainer, prevPortalDisplay);
        }
      };
    }, [contentDOM, inline, portalContainer, readOnly]);

    const handleVoidPointerDownCapture = useCallback(
      (event: React.PointerEvent<HTMLElement>) => {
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
      [inline, readOnly]
    );

    const attributes: Record<string, unknown> = {
      contentEditable: false,
      ...(inline
        ? { 'data-editor-inline': true }
        : {
            draggable: !readOnly,
            onPointerDownCapture: handleVoidPointerDownCapture,
          }),
      'data-editor-void': 'true',
      'data-node-key': String(nodeKey),
      'data-node-type': node.type,
      suppressContentEditableWarning: true,
    };

    const slots = {
      contentRoot: createContentRootSlot(
        editor,
        node,
        inheritedRenderers,
        null,
        path,
        root
      ),
    };

    const rendered = renderVoid({
      attributes,
      children: null,
      editor,
      element: node,
      focused,
      path,
      selected,
      slots,
    });

    if (rendered === null || rendered === undefined) return null;

    const renderedProps = React.isValidElement(rendered)
      ? (rendered.props as Record<string, unknown> | null)
      : null;
    const hasVoidAttr = Boolean(
      renderedProps &&
      (renderedProps['data-editor-void'] === 'true' ||
        renderedProps['data-node-key'] === String(nodeKey))
    );

    const body = hasVoidAttr
      ? rendered
      : createElement(inline ? 'span' : 'div', attributes, rendered);

    return createElement(
      ElementContext.Provider,
      { value: { element: node, nodeKey, path, root } },
      body
    );
  };
  return VoidElementWidget;
}

const SKIP_LEAF_ATTRS = new Set([
  'children',
  'dangerouslySetInnerHTML',
  'data-editor-dom-sync',
  'data-editor-dom-sync-reason',
  'data-editor-leaf',
  'data-editor-node',
  'data-editor-node-key',
  'key',
  'ref',
  'suppressContentEditableWarning',
]);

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
  if (typeof elType === 'function') {
    if (
      (elType as { prototype?: { isReactComponent?: unknown } }).prototype
        ?.isReactComponent
    ) {
      return null;
    }
    try {
      return (elType as (p: unknown) => React.ReactNode)(el.props);
    } catch {
      return null;
    }
  }
  if (elType && typeof elType === 'object') {
    const rec = elType as {
      readonly $$typeof?: symbol;
      readonly render?: (props: unknown, ref: unknown) => React.ReactNode;
      readonly type?: unknown;
    };
    if (rec.$$typeof === REACT_MEMO_TYPE && typeof rec.type === 'function') {
      try {
        return (rec.type as (p: unknown) => React.ReactNode)(el.props);
      } catch {
        return null;
      }
    }
    if (
      rec.$$typeof === REACT_FORWARD_REF_TYPE &&
      typeof rec.render === 'function'
    ) {
      try {
        return rec.render(el.props, null);
      } catch {
        return null;
      }
    }
  }
  return null;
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
  let className: string | undefined;
  let style: Record<string, string | number | undefined> | undefined;
  let attrs: Record<string, string | undefined> | undefined;
  for (const [k, v] of Object.entries(props)) {
    if (
      SKIP_LEAF_ATTRS.has(k) ||
      v === undefined ||
      v === null ||
      v === false
    ) {
      continue;
    }
    if (k === 'className' && typeof v === 'string') {
      if (v.trim()) className = v.trim();
      continue;
    }
    if (k === 'style' && typeof v === 'object' && !Array.isArray(v)) {
      for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
        if (typeof sv === 'string' || typeof sv === 'number') {
          style ??= {};
          style[sk] = sv;
        }
      }
      continue;
    }
    if (/^on[A-Z]/.test(k)) continue;
    if (
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean'
    ) {
      attrs ??= {};
      attrs[k] = v === true ? 'true' : String(v);
    }
  }
  out.push({
    ...(attrs ? { attrs } : {}),
    ...(className ? { className } : {}),
    ...(style ? { style } : {}),
    tag: node.type.toLowerCase(),
  });
  extractLeafChain(props.children, out, depth + 1);
}

export function extractLeafSpecFromRenderers(
  leaf: TextNode,
  path: Path,
  renderLeaf?: (props: any) => React.ReactNode,
  renderText?: (props: any) => React.ReactNode
): DOMLeafSpecHint {
  let tree: React.ReactNode = LEAF_CHILD_SENTINEL as unknown as React.ReactNode;
  try {
    let current: React.ReactNode = tree;
    if (typeof renderLeaf === 'function') {
      current = renderLeaf({
        attributes: { 'data-editor-leaf': true },
        children: current,
        leaf,
        path,
        text: leaf,
      });
    }
    if (typeof renderText === 'function') {
      current = renderText({
        attributes: { 'data-editor-node': 'text' },
        children: current,
        text: leaf,
      });
    }
    tree = current;
  } catch {
    return {};
  }

  const chain: ExtractedTagLayer[] = [];
  extractLeafChain(tree, chain);
  if (chain.length === 0) return {};

  let className = '';
  let style: Record<string, string | number | undefined> | undefined;
  let attrs: Record<string, string | undefined> | undefined;
  let firstNonSpanIdx = 0;

  while (
    firstNonSpanIdx < chain.length &&
    chain[firstNonSpanIdx].tag === 'span'
  ) {
    const layer = chain[firstNonSpanIdx];
    if (layer.className) {
      className = className
        ? `${className} ${layer.className}`
        : layer.className;
    }
    if (layer.style) {
      style = Object.assign(style ?? {}, layer.style);
    }
    if (layer.attrs) {
      attrs = Object.assign(attrs ?? {}, layer.attrs);
    }
    firstNonSpanIdx += 1;
  }

  const innerLayers = chain.slice(firstNonSpanIdx);
  const tags: Array<
    | string
    | {
        readonly attrs?: Readonly<Record<string, string | undefined>>;
        readonly className?: string;
        readonly style?: Readonly<Record<string, string | number | undefined>>;
        readonly tag: string;
      }
  > = [];
  for (let i = innerLayers.length - 1; i >= 0; i -= 1) {
    const layer = innerLayers[i];
    if (!layer.attrs && !layer.className && !layer.style) {
      tags.push(layer.tag);
    } else {
      tags.push({
        ...(layer.attrs ? { attrs: layer.attrs } : {}),
        ...(layer.className ? { className: layer.className } : {}),
        ...(layer.style ? { style: layer.style } : {}),
        tag: layer.tag,
      });
    }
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
const ELEMENT_PROBE_ABORT = new Error('editor.element.probe.abort');
const EDITOR_ELEMENT_WRAPPER_SYMBOL = Symbol.for('editor.element.wrapper');
const NON_NATIVE_ELEMENT_TAGS = new Set([
  'audio',
  'br',
  'button',
  'canvas',
  'embed',
  'hr',
  'iframe',
  'img',
  'input',
  'select',
  'svg',
  'table',
  'tbody',
  'td',
  'textarea',
  'tfoot',
  'th',
  'thead',
  'tr',
  'video',
]);
const TABLE_WIDGET_TYPES = new Set([
  'table',
  'table-cell',
  'table-row',
  'tableCell',
  'tableHeader',
  'tableHeaderCell',
  'tableRow',
  'td',
  'th',
  'tr',
]);
const SKIP_ELEMENT_PROBE_ATTRS = new Set([
  'children',
  'data-editor-node',
  'data-editor-node-key',
  'data-node-key',
  'data-node-type',
  ELEMENT_PROBE_ATTR,
  'key',
  'suppressContentEditableWarning',
]);

export function canProbeRenderElementPurely(
  renderElement: ((props: any) => React.ReactNode) | undefined
): renderElement is (props: any) => React.ReactNode {
  if (typeof renderElement !== 'function') return false;
  if (
    (renderElement as { prototype?: { isReactComponent?: unknown } }).prototype
      ?.isReactComponent
  ) {
    return false;
  }
  return Boolean(
    (renderElement as { readonly __platePureSpec?: boolean }).__platePureSpec
  );
}

export function resolveRenderElementStaticSpec(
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

const UNITLESS_CSS_PROPS = new Set([
  'animationIterationCount',
  'aspectRatio',
  'borderImageOutset',
  'borderImageSlice',
  'borderImageWidth',
  'boxFlex',
  'boxFlexGroup',
  'boxOrdinalGroup',
  'columnCount',
  'columns',
  'fillOpacity',
  'flex',
  'flexGrow',
  'flexNegative',
  'flexOrder',
  'flexPositive',
  'flexShrink',
  'floodOpacity',
  'fontWeight',
  'gridArea',
  'gridColumn',
  'gridColumnEnd',
  'gridColumnSpan',
  'gridColumnStart',
  'gridRow',
  'gridRowEnd',
  'gridRowSpan',
  'gridRowStart',
  'lineClamp',
  'lineHeight',
  'opacity',
  'order',
  'orphans',
  'scale',
  'stopOpacity',
  'strokeDashoffset',
  'strokeMiterlimit',
  'strokeOpacity',
  'strokeWidth',
  'tabSize',
  'widows',
  'zIndex',
  'zoom',
]);

function isEditorElementWrapperComponent(
  fn: (...args: any[]) => unknown
): boolean {
  return (
    fn.name === 'EditorElement' ||
    (fn as unknown as Record<symbol, unknown>)[
      EDITOR_ELEMENT_WRAPPER_SYMBOL
    ] === true
  );
}

export function extractStaticElementSpec(
  el: ElementNode,
  path: Path,
  renderElement: ((props: any) => React.ReactNode) | undefined,
  editor: Editor
): DOMElementSpecHint | null {
  if (
    !canProbeRenderElementPurely(renderElement) ||
    editor.kit.schema.isVoid(el.type) ||
    TABLE_WIDGET_TYPES.has(el.type)
  ) {
    return null;
  }
  const probeSlots = new Proxy(
    {
      children: (range?: { readonly from?: number; readonly to?: number }) => {
        if (range && (range.from !== undefined || range.to !== undefined)) {
          throw ELEMENT_PROBE_ABORT;
        }
        return ELEMENT_CHILD_SENTINEL;
      },
    },
    {
      get(target, prop) {
        if (prop === 'children') return target.children;
        throw ELEMENT_PROBE_ABORT;
      },
    }
  );
  let tree: React.ReactNode;
  try {
    tree = (() => {
      let out: React.ReactNode = renderElement({
        attributes: {
          'data-editor-node': 'element',
          [ELEMENT_PROBE_ATTR]: '1',
        },
        children: ELEMENT_CHILD_SENTINEL,
        editor,
        element: el,
        node: el,
        path,
        slots: probeSlots,
      });
      let depth = 0;
      while (
        React.isValidElement(out) &&
        typeof out.type === 'function' &&
        depth < 4
      ) {
        const fn = out.type as ((props: any) => React.ReactNode) & {
          readonly prototype?: { readonly isReactComponent?: unknown };
        };
        if (fn.prototype?.isReactComponent) return null;
        if (isEditorElementWrapperComponent(fn)) {
          const wp = (out.props ?? {}) as Record<string, unknown>;
          if (
            wp.ref !== undefined ||
            wp.children !== ELEMENT_CHILD_SENTINEL ||
            !wp.attributes ||
            typeof wp.attributes !== 'object'
          ) {
            return null;
          }
          const asTag =
            typeof wp.as === 'string' && wp.as.length > 0 ? wp.as : 'div';
          const attrObj = wp.attributes as Record<string, unknown>;
          const nextProps: Record<string, unknown> = { ...attrObj };
          for (const [wk, wv] of Object.entries(wp)) {
            if (
              wk === 'as' ||
              wk === 'attributes' ||
              wk === 'children' ||
              wk === 'className' ||
              wk === 'editor' ||
              wk === 'element' ||
              wk === 'inline' ||
              wk === 'node' ||
              wk === 'nodeKey' ||
              wk === 'nodeProps' ||
              wk === 'path' ||
              wk === 'plugin' ||
              wk === 'ref' ||
              wk === 'slots' ||
              wk === 'style'
            ) {
              continue;
            }
            nextProps[wk] = wv;
          }
          const typeClass = `editor-${el.type.replace(/_/g, '-')}`;
          const mergedCls = [
            typeClass,
            typeof attrObj.className === 'string'
              ? attrObj.className
              : undefined,
            typeof wp.className === 'string' ? wp.className : undefined,
          ]
            .filter((c): c is string => typeof c === 'string' && c.length > 0)
            .join(' ');
          if (mergedCls) nextProps.className = mergedCls;
          const attrStyle =
            attrObj.style &&
            typeof attrObj.style === 'object' &&
            !Array.isArray(attrObj.style)
              ? (attrObj.style as Record<string, unknown>)
              : undefined;
          const wpStyle =
            wp.style && typeof wp.style === 'object' && !Array.isArray(wp.style)
              ? (wp.style as Record<string, unknown>)
              : undefined;
          if (attrStyle && wpStyle) {
            nextProps.style = { ...attrStyle, ...wpStyle };
          } else if (wpStyle ?? attrStyle) {
            nextProps.style = wpStyle ?? attrStyle;
          }
          out = createElement(
            asTag,
            nextProps,
            ELEMENT_CHILD_SENTINEL as unknown as React.ReactNode
          );
          depth += 1;
          continue;
        }
        out = fn(out.props);
        depth += 1;
      }
      return out;
    })();
  } catch {
    return null;
  }
  if (!React.isValidElement(tree) || typeof tree.type !== 'string') {
    return null;
  }
  const tag = tree.type.toLowerCase();
  if (NON_NATIVE_ELEMENT_TAGS.has(tag)) return null;
  const props = (tree.props ?? {}) as Record<string, unknown>;
  if (
    props[ELEMENT_PROBE_ATTR] !== '1' ||
    props.children !== ELEMENT_CHILD_SENTINEL
  ) {
    return null;
  }
  let className: string | undefined;
  let style: Record<string, string | number | undefined> | undefined;
  let attrs: Record<string, string | undefined> | undefined;
  for (const [k, v] of Object.entries(props)) {
    if (SKIP_ELEMENT_PROBE_ATTRS.has(k) || v === undefined || v === null) {
      continue;
    }
    if (k === 'ref' || k === 'dangerouslySetInnerHTML' || /^on[A-Z]/.test(k)) {
      return null;
    }
    if (k === 'contentEditable') {
      if (v === false || v === 'false') return null;
      continue;
    }
    if (k === 'className') {
      if (typeof v !== 'string') return null;
      const trimmed = v.trim();
      if (trimmed) className = trimmed;
      continue;
    }
    if (k === 'style') {
      if (typeof v !== 'object' || Array.isArray(v)) return null;
      for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
        if (sv === undefined || sv === null) continue;
        if (typeof sv === 'string') {
          style ??= {};
          style[sk] = sv;
          continue;
        }
        if (typeof sv === 'number' && Number.isFinite(sv)) {
          style ??= {};
          style[sk] =
            sv === 0 || sk.startsWith('--') || UNITLESS_CSS_PROPS.has(sk)
              ? sv
              : `${sv}px`;
          continue;
        }
        return null;
      }
      continue;
    }
    if (
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean'
    ) {
      if (v === false && k !== 'spellCheck' && k !== 'draggable') continue;
      const attrName =
        k === 'spellCheck' ? 'spellcheck' : k === 'tabIndex' ? 'tabindex' : k;
      attrs ??= {};
      attrs[attrName] = v === true ? 'true' : String(v);
      continue;
    }
    return null;
  }
  return {
    ...(attrs ? { attrs } : {}),
    ...(className ? { className } : {}),
    ...(style ? { style } : {}),
    tag,
  };
}

export function mergeLeafSpecs(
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
  const readOnlyRef = useRef(readOnly);
  const pathRef = useRef(effectivePath);
  const rootRef = useRef(root);

  useLayoutEffect(() => {
    readOnlyRef.current = readOnly;
    pathRef.current = effectivePath;
    rootRef.current = root;
  });

  useLayoutEffect(() => {
    const host = hostRef.current;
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
    const isInlineCodeHost =
      nodeType === 'codeBlock' ||
      nodeType === 'code_block' ||
      host.parentElement?.tagName === 'CODE';
    const prevDisplay = contentDOM.style.display;
    let changedDisplay = false;
    if (isInlineCodeHost && contentDOM.style.display === 'contents') {
      setElementDisplay(contentDOM, 'inline');
      changedDisplay = true;
    }
    syncContentDOMEditable(host, contentDOM, readOnlyRef.current);
    const restored = host.isConnected
      ? restoreDOMSelectionIfDisturbed(contentDOM.ownerDocument, savedSel)
      : false;
    const isFocused =
      host.isConnected &&
      (wasEditableFocused || isEditableFocusedElement(editable));
    if (isFocused && !readOnlyRef.current && editable) {
      const sel = editor.read.selection();
      const viewRoot = rootRef.current === 'main' ? undefined : rootRef.current;
      const selRoot =
        sel && 'root' in sel
          ? sel.root === 'main'
            ? undefined
            : sel.root
          : undefined;
      const widgetPath = pathRef.current;
      const anchorInWidget = Boolean(
        sel?.kind === 'text' &&
        selRoot === viewRoot &&
        widgetPath &&
        isPathPrefix(widgetPath, sel.anchor.path)
      );
      const focusInWidget = Boolean(
        sel?.kind === 'text' &&
        selRoot === viewRoot &&
        widgetPath &&
        isPathPrefix(widgetPath, sel.focus.path)
      );
      if (anchorInWidget || focusInWidget) {
        const domSel = getDocumentSelection(contentDOM.ownerDocument);
        const domMatchesWidget = Boolean(
          domSel &&
          domSel.rangeCount > 0 &&
          domSel.anchorNode &&
          domSel.focusNode &&
          (!anchorInWidget || contentDOM.contains(domSel.anchorNode)) &&
          (!focusInWidget || contentDOM.contains(domSel.focusNode))
        );
        if (restored || changedDisplay || !domMatchesWidget) {
          const domHost = editor.getPort(DOMHostPort);
          if (domHost?.editable() === editable) {
            domHost.focus({ preventScroll: true });
          }
          if (sel) {
            writeSelectionToMountedEditable(
              editor,
              viewRoot ?? 'main',
              editable,
              sel
            );
          }
        }
      }
    }
    return () => {
      if (changedDisplay) {
        setElementDisplay(contentDOM, prevDisplay);
      }
      if (
        contentDOM.parentNode === host &&
        restoreParent &&
        restoreParent !== host
      ) {
        const cleanupSavedSel = snapshotDOMSelectionInSubtree(contentDOM);
        clearWidgetContentDOMLogicalParent(contentDOM, restoreParent);
        if (
          prevNextSibling?.parentNode === restoreParent &&
          'before' in prevNextSibling
        ) {
          prevNextSibling.before(contentDOM);
        } else {
          restoreParent.appendChild(contentDOM);
        }
        if (restoreParent.isConnected) {
          restoreDOMSelectionIfDisturbed(
            contentDOM.ownerDocument,
            cleanupSavedSel
          );
        }
      }
    };
  }, [contentDOM, editor, nodeType]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!contentDOM) return;
    syncContentDOMEditable(host, contentDOM, readOnly);
  }, [contentDOM, readOnly]);

  if (!contentDOM) return null;
  const isCodeHost = nodeType === 'codeBlock' || nodeType === 'code_block';
  const isMediaCaptionHost =
    nodeType === 'image' ||
    nodeType === 'video' ||
    nodeType === 'audio' ||
    nodeType === 'file' ||
    nodeType === 'mediaEmbed';
  const hostTag = nodeType === 'ul' || nodeType === 'ol' ? 'li' : 'span';
  return React.createElement(hostTag, {
    contentEditable: readOnly ? 'false' : undefined,
    'data-editor-content-host': 'true',
    ref: hostRef,
    style:
      isCodeHost || isMediaCaptionHost ? undefined : { display: 'contents' },
    suppressContentEditableWarning: true,
  });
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

function ContentBoundaryHost({
  boundaryId,
  childCount: propChildCount,
  children,
  contentDOM: propContentDOM,
  copyPolicy,
  mounted,
  onMaterialize,
  ownerPath: propOwnerPath,
  renderChildrenRange: propRenderChildrenRange,
  renderPlaceholder,
  scope,
  selectionPolicy,
  wrappedContentSlot: propWrappedContentSlot,
}: ContentBoundarySlotProps & {
  readonly childCount: number;
  readonly contentDOM: HTMLElement | null;
  readonly ownerPath: Path;
  readonly renderChildrenRange: (range?: {
    readonly from?: number;
    readonly to?: number;
  }) => React.ReactNode;
  readonly wrappedContentSlot: React.ReactElement | null;
}): React.ReactElement | null {
  const registry = useContext(HiddenBoundaryRegistryContext);
  const ownerCtx = useContext(ContentBoundaryOwnerContext);
  const childCount = ownerCtx?.childCount ?? propChildCount;
  const contentDOM = ownerCtx?.contentDOM ?? propContentDOM;
  const ownerPath = ownerCtx?.ownerPath ?? propOwnerPath;
  const renderChildrenRange =
    ownerCtx?.renderChildrenRange ?? propRenderChildrenRange;
  const wrappedContentSlot =
    ownerCtx?.wrappedContentSlot ?? propWrappedContentSlot;
  const isHidden = mounted === false;
  const scopeType = scope?.type ?? 'self';
  const fromIdx =
    scopeType === 'children' ? Math.max(0, scope?.from ?? 0) : undefined;
  const toIdx =
    scopeType === 'children'
      ? Math.max(
          fromIdx ?? 0,
          Math.min(
            Math.max(0, childCount - 1),
            scope?.to ?? scope?.from ?? Math.max(0, childCount - 1)
          )
        )
      : undefined;
  const resolvedBoundaryId =
    boundaryId ??
    `boundary:${ownerPath.join('.')}:${
      scopeType === 'children' ? `${fromIdx}-${toIdx}` : 'self'
    }`;
  const explicitCopyPolicy: 'exclude' | 'model' | undefined =
    copyPolicy === 'exclude'
      ? 'exclude'
      : copyPolicy === 'model'
        ? 'model'
        : undefined;
  const resolvedCopyPolicy: 'exclude' | 'model' =
    copyPolicy === 'exclude' ? 'exclude' : 'model';
  const resolvedSelectionPolicy: 'materialize' | 'model' | 'skip' =
    selectionPolicy === 'materialize'
      ? 'materialize'
      : selectionPolicy === 'model'
        ? 'model'
        : 'skip';
  const onMaterializeRef = useRef(onMaterialize);
  onMaterializeRef.current = onMaterialize;
  const ownerPathKey = ownerPath.join(',');

  useLayoutEffect(() => {
    if (!isHidden || !contentDOM) return undefined;
    return retainHiddenContentDOMDetach(contentDOM);
  }, [contentDOM, isHidden]);

  useLayoutEffect(() => {
    if (!isHidden || !registry) return undefined;
    const basePath =
      ownerPathKey.length > 0 ? ownerPathKey.split(',').map(Number) : [];
    const fromPath =
      scopeType === 'children' && fromIdx !== undefined
        ? [...basePath, fromIdx]
        : basePath;
    const toPath =
      scopeType === 'children' && toIdx !== undefined
        ? [...basePath, toIdx]
        : basePath;
    const regKey = `${resolvedBoundaryId}:${ownerPathKey}:${fromIdx ?? ''}:${toIdx ?? ''}`;
    return registry.register(regKey, {
      boundaryId: resolvedBoundaryId,
      copyPolicy: resolvedCopyPolicy,
      fromPath,
      onMaterialize: (payload) => onMaterializeRef.current?.(payload),
      ownerPath: basePath,
      selectionPolicy: resolvedSelectionPolicy,
      toPath,
    });
  }, [
    fromIdx,
    isHidden,
    ownerPathKey,
    registry,
    resolvedBoundaryId,
    resolvedCopyPolicy,
    resolvedSelectionPolicy,
    scopeType,
    toIdx,
  ]);

  if (isHidden) {
    const baseFrom = fromIdx ?? 0;
    const slotCount =
      scopeType === 'children' && fromIdx !== undefined && toIdx !== undefined
        ? Math.max(0, toIdx - fromIdx + 1)
        : 0;
    const hiddenSlots: React.ReactElement[] = [];
    for (let i = 0; i < slotCount; i += 1) {
      hiddenSlots.push(
        React.createElement('span', {
          'data-editor-hidden-slot': 'true',
          key: `hs-${baseFrom + i}`,
          style: { display: 'none' },
        })
      );
    }
    return React.createElement(
      'span',
      {
        contentEditable: false,
        'data-editor-dom-coverage-boundary': resolvedBoundaryId,
        ...(explicitCopyPolicy
          ? { 'data-editor-dom-coverage-copy-policy': explicitCopyPolicy }
          : {}),
        'data-editor-dom-coverage-edge':
          scopeType === 'self' ? 'owner' : 'anchor',
        suppressContentEditableWarning: true,
      },
      ...hiddenSlots,
      typeof renderPlaceholder === 'function' ? renderPlaceholder() : null
    );
  }
  if (children !== undefined) {
    return React.createElement(Fragment, null, children);
  }
  if (scopeType === 'children') {
    return React.createElement(
      Fragment,
      null,
      renderChildrenRange({ from: scope?.from, to: scope?.to })
    );
  }
  return wrappedContentSlot;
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

const DEFAULT_CONTENT_BOUNDARY_OWNER_PROPS = {
  childCount: 0,
  contentDOM: null as HTMLElement | null,
  ownerPath: [] as Path,
  renderChildrenRange: () => null as React.ReactNode,
  wrappedContentSlot: null as React.ReactElement | null,
};

const stableContentBoundarySlot = (opts?: ContentBoundarySlotProps) =>
  React.createElement(ContentBoundaryHost, {
    ...DEFAULT_CONTENT_BOUNDARY_OWNER_PROPS,
    ...opts,
  });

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

function getDirectTableDomChildren(parent: HTMLElement | null): HTMLElement[] {
  if (!parent) return [];
  const sliceState = (
    parent as {
      readonly __edSliceState?: { readonly ordered: HTMLElement[] };
    }
  ).__edSliceState;
  if (sliceState && sliceState.ordered.length > 0) {
    const seen = new Set(sliceState.ordered);
    for (const ch of parent.children as unknown as Iterable<HTMLElement>) {
      if (
        ch.getAttribute('data-foreign-surface') !== 'sliced-slot' &&
        (ch.getAttribute('data-editor-node') === 'element' ||
          ch.hasAttribute('data-widget-key')) &&
        !seen.has(ch)
      ) {
        sliceState.ordered.push(ch);
        seen.add(ch);
      }
    }
    return sliceState.ordered;
  }
  const out: HTMLElement[] = [];
  for (const ch of parent.children as unknown as Iterable<HTMLElement>) {
    if (
      ch.getAttribute('data-foreign-surface') !== 'sliced-slot' &&
      (ch.getAttribute('data-editor-node') === 'element' ||
        ch.hasAttribute('data-widget-key'))
    ) {
      out.push(ch);
    }
  }
  return out;
}

function NodeWrapperApplier({
  children,
  descriptor,
  editor,
  node,
  nodeKey,
  path,
  root,
  slots,
}: {
  readonly children: React.ReactElement;
  readonly descriptor: NodeWrapperDescriptor;
  readonly editor: Editor;
  readonly node: ElementNode;
  readonly nodeKey: NodeKey;
  readonly path: Path;
  readonly root?: string;
  readonly slots?: Readonly<Record<string, unknown>>;
}): React.ReactElement {
  const dispatcher = useContext(PortalViewDispatcherContext);
  const subscribe = useCallback(
    (onChange: () => void) => {
      const entry = editor.kit.pluginsByKey.get(descriptor.pluginKey);
      const unsubStore = entry
        ? // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- useSyncExternalStore subscribe callback returns cleanup unsubscribing both listeners
          editor.use(entry.handle).state.subscribe(onChange)
        : () => {};
      const unsubEd = dispatcher
        ? dispatcher.subscribeKey(nodeKey, onChange)
        : editor.subscribe(onChange);
      return () => {
        unsubStore();
        unsubEd();
      };
    },
    [descriptor.pluginKey, dispatcher, editor, nodeKey]
  );
  const subscribePath = useCallback(
    (onChange: () => void) =>
      dispatcher
        ? dispatcher.subscribePath(onChange)
        : editor.subscribe(onChange),
    [dispatcher, editor]
  );
  const getSnapshot = () => {
    const entry = editor.kit.pluginsByKey.get(descriptor.pluginKey);
    return entry ? editor.use(entry.handle).state.snapshot() : null;
  };
  const wrapSnapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getSnapshot
  );
  if (wrapSnapshot === undefined) {
    // keep snapshot read live for React Compiler
  }
  const fallbackPathKey = path.join(',');
  const livePathKey = useSyncExternalStore(
    subscribePath,
    () =>
      (
        editor.read.nodes.path(node, root) ??
        editor.read.nodes.path(nodeKey, root) ??
        path
      ).join(','),
    () => fallbackPathKey
  );
  const livePath = useMemo(
    () => livePathKey.split(',').map(Number),
    [livePathKey]
  );

  if (descriptor.match) {
    try {
      if (
        !descriptor.match({
          editor,
          element: node,
          node,
          path: livePath,
          renderPath: livePath,
        })
      ) {
        return children;
      }
    } catch {
      return children;
    }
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
      out = React.createElement(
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
    const Wrapper = descriptor.component;
    out = React.createElement(Wrapper, wrapperProps, children);
  }
  return createElement(
    ElementContext.Provider,
    { value: { element: node, nodeKey, path: livePath, root } },
    out
  );
}

function applyInjectNodeProps(
  editor: Editor,
  node: ElementNode,
  path: readonly number[],
  attrs: Record<string, unknown>,
  readOnly?: boolean
): void {
  if (!editor.kit.injects || editor.kit.injects.length === 0) return;
  const isReadOnly = Boolean(readOnly || editor.read.readOnly?.());
  for (const entry of editor.kit.injects) {
    if (
      isReadOnly &&
      isInjectEntryDisabledInReadOnly(editor, entry.pluginKey)
    ) {
      continue;
    }
    const rawInject = entry.inject;
    const targetPlugins =
      entry.targetPlugins ??
      (rawInject.targetPlugins as readonly unknown[] | undefined);
    if (!matchesInjectTargetPlugin(targetPlugins, node.type)) {
      continue;
    }
    const nodePropsCfg = rawInject.nodeProps as
      | {
          readonly nodeKey?: string;
          readonly query?: (ctx: Record<string, unknown>) => boolean;
          readonly transformProps?: (ctx: Record<string, unknown>) => unknown;
        }
      | undefined;
    if (typeof nodePropsCfg?.transformProps !== 'function') continue;
    const propKey =
      typeof nodePropsCfg.nodeKey === 'string'
        ? nodePropsCfg.nodeKey
        : undefined;
    const nodeValue = propKey !== undefined ? node[propKey] : undefined;
    if (propKey !== undefined && nodeValue === undefined) continue;
    const injectCtx = {
      editor,
      element: node,
      node,
      nodeProps: { ...attrs, element: node, node, path },
      nodeValue,
      ...(entry.options ? { options: entry.options } : {}),
      path,
      props: attrs,
    };
    if (typeof nodePropsCfg.query === 'function') {
      let matched = false;
      try {
        matched = Boolean(nodePropsCfg.query(injectCtx));
      } catch {
        matched = false;
      }
      if (!matched) continue;
    }
    try {
      const extra = nodePropsCfg.transformProps(injectCtx);
      if (extra && typeof extra === 'object') {
        for (const [k, v] of Object.entries(extra as Record<string, unknown>)) {
          if (v === undefined) continue;
          if (
            k === 'style' &&
            v &&
            typeof v === 'object' &&
            !Array.isArray(v)
          ) {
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
      }
    } catch {
      // Isolate third-party transformProps errors
    }
  }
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

  const AdaptedComponent: React.ComponentType<WidgetComponentProps<any>> = ({
    contentDOM,
    editor,
    node,
    nodeKey,
  }) => {
    const inheritedRenderers = React.useContext(PlateViewRenderersContext);
    const portalContainer = useContext(PortalContainerContext);
    const placeholderConfig = useContext(PortalPlaceholderContext);
    const readOnly = useContext(PortalReadOnlyContext);
    const dispatcher = useContext(PortalViewDispatcherContext);
    const { root } = inheritedRenderers;
    const subscribeLivePath = useCallback(
      (onChange: () => void) =>
        dispatcher
          ? dispatcher.subscribePath(onChange)
          : editor.subscribe(onChange),
      [dispatcher, editor]
    );
    const livePathKey = useSyncExternalStore(
      subscribeLivePath,
      () =>
        (
          editor.read.nodes.path(node, root) ??
          editor.read.nodes.path(nodeKey, root) ?? [0]
        ).join(','),
      () => '0'
    );
    const path = useMemo(
      () => livePathKey.split(',').map(Number),
      [livePathKey]
    );
    const [preservedContentDOM, setPreservedContentDOM] =
      useState<HTMLElement | null>(contentDOM);
    if (contentDOM && contentDOM !== preservedContentDOM) {
      setPreservedContentDOM(contentDOM);
    }
    const effectiveContentDOM = contentDOM ?? preservedContentDOM;
    const isVoid = editor.kit.schema.isVoid(node.type);
    const isInline = editor.kit.schema.isInline(node.type);
    const isBlockVoid = isVoid && !isInline;
    const hasInjects = Boolean(
      editor.kit.injects && editor.kit.injects.length > 0
    );
    const isEmptyBlock =
      !isVoid &&
      !isInline &&
      node.children.length === 1 &&
      isTextNode(node.children[0]) &&
      node.children[0].text.length === 0;
    const [injectTick, bumpInjectTick] = useReducer((t: number) => t + 1, 0);
    useLayoutEffect(() => {
      if (!hasInjects || !isEmptyBlock) return undefined;
      const bump = () => bumpInjectTick();
      if (dispatcher) {
        const unsubKey = dispatcher.subscribeKey(nodeKey, bump);
        const unsubFocus = dispatcher.subscribeFocus(bump);
        return () => {
          unsubKey();
          unsubFocus();
        };
      }
      const unsubCommit = editor.subscribe((commit) => {
        if (commit.selectionChanged || commit.docChanged) bump();
      });
      const unsubFlags = subscribeEditorViewState(editor, bump);
      const unsubFocus = subscribeRootFocus(editor, bump);
      return () => {
        unsubCommit();
        unsubFlags();
        unsubFocus();
      };
    }, [dispatcher, editor, hasInjects, isEmptyBlock, nodeKey]);
    useLayoutEffect(() => {
      const hostEl =
        portalContainer?.parentElement ??
        (contentDOM?.closest?.('[data-widget-key]') as HTMLElement | null) ??
        null;
      let onHostPointerDownCapture: ((event: PointerEvent) => void) | null =
        null;
      if (hostEl) {
        if (isVoid) {
          if (hostEl.getAttribute('data-editor-void') !== 'true') {
            hostEl.setAttribute('data-editor-void', 'true');
          }
        } else if (hostEl.hasAttribute('data-editor-void')) {
          hostEl.removeAttribute('data-editor-void');
        }
        if (isBlockVoid && !readOnly) {
          if (hostEl.getAttribute('draggable') !== 'true') {
            hostEl.setAttribute('draggable', 'true');
          }
          onHostPointerDownCapture = (event: PointerEvent) => {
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
          hostEl.addEventListener(
            'pointerdown',
            onHostPointerDownCapture,
            true
          );
        } else if (hostEl.hasAttribute('draggable')) {
          hostEl.removeAttribute('draggable');
        }
      }
      if (isVoid && contentDOM && isBlockVoid) {
        const hasEditableContent =
          (contentDOM.textContent ?? '').replaceAll('\uFEFF', '').length > 0 ||
          contentDOM.querySelector(
            '[data-editor-node="element"], [data-widget-key]'
          ) !== null;
        if (!hasEditableContent) {
          const existingZw = contentDOM.querySelector<HTMLElement>(
            '[data-editor-zero-width]'
          );
          if (
            !existingZw ||
            existingZw.getAttribute('data-editor-zero-width') !== 'z' ||
            existingZw.querySelector('br') !== null
          ) {
            ensureBlockVoidZeroWidthText(contentDOM);
          }
        }
      }
      return () => {
        if (hostEl && onHostPointerDownCapture) {
          hostEl.removeEventListener(
            'pointerdown',
            onHostPointerDownCapture,
            true
          );
          hostEl.style.removeProperty('-webkit-user-drag');
        }
      };
    }, [contentDOM, isBlockVoid, isVoid, portalContainer, readOnly]);
    const rawContentSlot =
      isVoid && isInline
        ? null
        : React.createElement(ContentDOMHost, {
            contentDOM: effectiveContentDOM,
            nodeType: node.type,
            path,
          });
    const contentSlot =
      !isVoid && placeholderConfig
        ? React.createElement(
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

    const pluginEntry = editor.kit.pluginsByKey.get(node.type);
    const plugin = pluginEntry ? editor.plugin(pluginEntry.handle) : undefined;
    const earlyChildWrapperSlots = {
      contentBoundary: stableContentBoundarySlot,
      contentRoot: createContentRootSlot(
        editor,
        node,
        inheritedRenderers,
        contentSlot,
        path,
        root
      ),
    };
    const childWrappers = isVoid
      ? []
      : collectNodeWrapperDescriptors(editor, 'wrapNodeChildren');
    let wrappedContentSlot: React.ReactElement | null = contentSlot;
    for (
      let i = childWrappers.length - 1;
      i >= 0 && wrappedContentSlot;
      i -= 1
    ) {
      wrappedContentSlot = (
        <NodeWrapperApplier
          key={`wnc-${childWrappers[i].pluginKey}-${i}`}
          descriptor={childWrappers[i]}
          editor={editor}
          node={node}
          nodeKey={nodeKey}
          path={path}
          root={root}
          slots={earlyChildWrapperSlots}
        >
          {wrappedContentSlot}
        </NodeWrapperApplier>
      );
    }
    const isTableWidget =
      node.type === 'table' &&
      contentDOM !== null &&
      Array.isArray(node.children) &&
      node.children.length > 0;

    const tablePathRef = useRef(path);
    const tableReadOnlyRef = useRef(readOnly);
    useLayoutEffect(() => {
      tablePathRef.current = path;
      tableReadOnlyRef.current = readOnly;
    }, [path, readOnly]);
    useLayoutEffect(() => {
      if (!isTableWidget || !contentDOM) return undefined;
      const release = retainHiddenContentDOMDetach(contentDOM);
      const sel = editor.read.selection();
      if (
        sel?.kind === 'text' &&
        !tableReadOnlyRef.current &&
        isPathPrefix(tablePathRef.current, sel.anchor.path)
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
    }, [contentDOM, editor, isTableWidget]);

    const resolveTableComp = (
      type: string
    ): React.ComponentType<any> | undefined => {
      const comps = editor.kit.components;
      if (!comps) return undefined;
      const direct = comps.get(type);
      if (isValidReactComponent(direct)) return direct;
      if (type === 'tableRow' || type === 'table-row') {
        const alias = comps.get('tr');
        if (isValidReactComponent(alias)) return alias;
      }
      if (
        type === 'tableCell' ||
        type === 'table-cell' ||
        type === 'th' ||
        type === 'tableHeaderCell' ||
        type === 'tableHeader'
      ) {
        const alias = comps.get('td');
        if (isValidReactComponent(alias)) return alias;
      }
      return undefined;
    };

    const renderTableRowsRange = (
      from: number,
      to: number
    ): React.ReactNode => {
      if (!contentDOM) return null;
      const rowDoms = getDirectTableDomChildren(contentDOM);
      const fallbackRenderElement = isValidReactComponent(
        inheritedRenderers.renderElement
      )
        ? (inheritedRenderers.renderElement as React.ComponentType<any>)
        : undefined;
      const defaultRowComp = resolveTableComp('tr') ?? fallbackRenderElement;
      const defaultCellComp = resolveTableComp('td') ?? fallbackRenderElement;
      const rowPluginEntry = editor.kit.pluginsByKey.get('tr');
      const rowPlugin = rowPluginEntry
        ? editor.plugin(rowPluginEntry.handle)
        : undefined;
      const cellPluginEntry = editor.kit.pluginsByKey.get('td');
      const cellPlugin = cellPluginEntry
        ? editor.plugin(cellPluginEntry.handle)
        : undefined;
      const rowsOut: React.ReactElement[] = [];
      const start = Math.max(0, from);
      const end = Math.min(node.children.length - 1, to);
      for (let r = start; r <= end; r += 1) {
        const rowNode = node.children[r];
        if (!isElementNode(rowNode)) continue;
        const rowPath = [...path, r];
        const rowKey = editor.read.key(rowNode) ?? (r as unknown as NodeKey);
        const rowDom = rowDoms[r] ?? null;
        const rowContainer = getTableChildContainer(rowDom);
        const cellDoms = getDirectTableDomChildren(rowContainer);
        const RowComp = resolveTableComp(rowNode.type) ?? defaultRowComp;
        const cellsOut: React.ReactElement[] = [];
        for (let c = 0; c < rowNode.children.length; c += 1) {
          const cellNode = rowNode.children[c];
          if (!isElementNode(cellNode)) continue;
          const cellPath = [...rowPath, c];
          const cellKey =
            editor.read.key(cellNode) ?? (c as unknown as NodeKey);
          const cellDom = cellDoms[c] ?? null;
          const cellContent = getTableChildContainer(cellDom);
          const CellComp = resolveTableComp(cellNode.type) ?? defaultCellComp;
          const cellHasBlockChildren =
            cellContent !== null &&
            cellNode.children.length > 0 &&
            cellNode.children.every(
              (ch: Descendant) =>
                isElementNode(ch) && !editor.kit.schema.isInline(ch.type)
            );
          const cellSlot = cellHasBlockChildren
            ? React.createElement(DirectCellContentHost, {
                childCount: cellNode.children.length,
                contentDOM: cellContent,
              })
            : rowContainer !== null &&
                cellDom !== null &&
                cellContent === cellDom
              ? React.createElement(ContentDOMSliceHost, {
                  childCount: rowNode.children.length,
                  childKey: String(cellKey),
                  contentDOM: rowContainer,
                  from: c,
                  logicalParent: contentDOM,
                  stripNodeKey: true,
                  to: c,
                })
              : React.createElement(ContentDOMHost, {
                  contentDOM: cellContent,
                  nodeType: cellNode.type,
                  path: cellPath,
                });
          const cellAttrs: Record<string, unknown> = {
            'data-editor-node': 'element',
            'data-editor-node-key': String(cellKey),
            'data-node-key': String(cellKey),
            'data-node-type': cellNode.type,
          };
          applyInjectNodeProps(editor, cellNode, cellPath, cellAttrs, readOnly);
          const cellTag =
            cellNode.header === true ||
            cellNode.type === 'th' ||
            cellNode.type === 'tableHeaderCell'
              ? 'th'
              : 'td';
          if (CellComp) {
            cellsOut.push(
              createElement(
                ElementContext.Provider,
                {
                  key: `tc-${String(cellKey)}`,
                  value: {
                    element: cellNode,
                    nodeKey: cellKey,
                    path: cellPath,
                    root,
                  },
                },
                React.createElement(
                  CellComp,
                  {
                    attributes: cellAttrs,
                    editor,
                    element: cellNode,
                    node: cellNode,
                    nodeKey: cellKey,
                    nodeProps: cellAttrs,
                    path: cellPath,
                    plugin: cellPlugin,
                    slots: {
                      children: () => cellSlot,
                      contentBoundary: () => cellSlot,
                      contentRoot: () => cellSlot,
                      externalText: <TConfig = undefined,>(
                        opts: ExternalTextOptions<TConfig>
                      ) =>
                        React.createElement(LazyEditableExternalText<TConfig>, {
                          adapter: opts.adapter,
                          ariaLabel: opts.ariaLabel,
                          config: (opts as { readonly config?: TConfig })
                            .config as TConfig,
                          contentDOM: cellContent,
                          editor,
                          element: cellNode,
                          elementKey: cellKey,
                          fallback: opts.fallback,
                          path: cellPath,
                          renderFallbackChildren: () => cellSlot,
                          root,
                        }),
                    },
                  },
                  cellSlot
                )
              )
            );
          } else {
            cellsOut.push(
              React.createElement(
                cellTag,
                { ...cellAttrs, key: `tc-${String(cellKey)}` },
                cellSlot
              )
            );
          }
        }
        const rowAttrs: Record<string, unknown> = {
          'data-editor-node': 'element',
          'data-editor-node-key': String(rowKey),
          'data-node-key': String(rowKey),
          'data-node-type': rowNode.type,
        };
        applyInjectNodeProps(editor, rowNode, rowPath, rowAttrs, readOnly);
        if (RowComp) {
          rowsOut.push(
            createElement(
              ElementContext.Provider,
              {
                key: `tr-${String(rowKey)}`,
                value: {
                  element: rowNode,
                  nodeKey: rowKey,
                  path: rowPath,
                  root,
                },
              },
              React.createElement(
                RowComp,
                {
                  attributes: rowAttrs,
                  editor,
                  element: rowNode,
                  node: rowNode,
                  nodeKey: rowKey,
                  nodeProps: rowAttrs,
                  path: rowPath,
                  plugin: rowPlugin,
                  slots: {
                    children: () => cellsOut,
                    contentBoundary: () => cellsOut,
                    contentRoot: () => cellsOut,
                    externalText: <TConfig = undefined,>(
                      opts: ExternalTextOptions<TConfig>
                    ) =>
                      React.createElement(LazyEditableExternalText<TConfig>, {
                        adapter: opts.adapter,
                        ariaLabel: opts.ariaLabel,
                        config: (opts as { readonly config?: TConfig })
                          .config as TConfig,
                        contentDOM: rowContainer,
                        editor,
                        element: rowNode,
                        elementKey: rowKey,
                        fallback: opts.fallback,
                        path: rowPath,
                        renderFallbackChildren: () => cellsOut,
                        root,
                      }),
                  },
                },
                cellsOut
              )
            )
          );
        } else {
          rowsOut.push(
            React.createElement(
              'tr',
              { ...rowAttrs, key: `tr-${String(rowKey)}` },
              cellsOut
            )
          );
        }
      }
      return rowsOut;
    };

    const childCount = Array.isArray(node.children) ? node.children.length : 0;
    const renderChildrenRange = (range?: {
      readonly from?: number;
      readonly to?: number;
    }): React.ReactNode => {
      if (isTableWidget) {
        const from = range?.from ?? 0;
        const to = range?.to ?? Math.max(0, childCount - 1);
        if (to < from || childCount === 0) return null;
        return renderTableRowsRange(from, to);
      }
      if (!range || (range.from === undefined && range.to === undefined)) {
        return wrappedContentSlot;
      }
      const from = range.from ?? 0;
      const to = range.to ?? Math.max(0, childCount - 1);
      if (to < from || childCount === 0) return null;
      return React.createElement(ContentDOMSliceHost, {
        childCount,
        contentDOM,
        from,
        key: `slice-${from}`,
        to,
      });
    };

    const boundaryOwnerCtx = {
      childCount,
      contentDOM: effectiveContentDOM,
      ownerPath: path,
      renderChildrenRange,
      wrappedContentSlot,
    };

    const slots = {
      children: renderChildrenRange,
      contentBoundary: stableContentBoundarySlot,
      contentRoot: createContentRootSlot(
        editor,
        node,
        inheritedRenderers,
        wrappedContentSlot,
        path,
        root
      ),
      externalText: <TConfig = undefined,>(
        opts: ExternalTextOptions<TConfig>
      ) =>
        React.createElement(LazyEditableExternalText<TConfig>, {
          adapter: opts.adapter,
          ariaLabel: opts.ariaLabel,
          config: (opts as { readonly config?: TConfig }).config as TConfig,
          contentDOM: effectiveContentDOM,
          editor,
          element: node,
          elementKey: nodeKey,
          fallback: opts.fallback,
          path,
          renderFallbackChildren: () => wrappedContentSlot,
          root,
        }),
    };

    const shouldSliceChildren =
      sliceBlockChildren &&
      !isVoid &&
      !isTableWidget &&
      contentDOM !== null &&
      childWrappers.length === 0 &&
      childCount > 1 &&
      node.children.every(
        (ch: Descendant) =>
          isElementNode(ch) && !editor.kit.schema.isInline(ch.type)
      );
    const renderedChildren = isTableWidget
      ? renderTableRowsRange(0, Math.max(0, childCount - 1))
      : shouldSliceChildren
        ? node.children.map((ch: Descendant, idx: number) => {
            const chKey = editor.read.key(ch, root);
            return React.createElement(ContentDOMSliceHost, {
              childCount,
              ...(chKey !== null ? { childKey: String(chKey) } : {}),
              contentDOM,
              from: idx,
              key: `ch-${String(chKey ?? idx)}`,
              to: idx,
            });
          })
        : wrappedContentSlot;

    let rendered: React.ReactElement = React.createElement(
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
    );

    const nodeWrappers = collectNodeWrapperDescriptors(editor, 'wrapNode');
    for (let i = nodeWrappers.length - 1; i >= 0; i -= 1) {
      rendered = (
        <NodeWrapperApplier
          key={`wn-${nodeWrappers[i].pluginKey}-${i}`}
          descriptor={nodeWrappers[i]}
          editor={editor}
          node={node}
          nodeKey={nodeKey}
          path={path}
          root={root}
          slots={slots}
        >
          {rendered}
        </NodeWrapperApplier>
      );
    }

    return createElement(
      ContentBoundaryOwnerContext.Provider,
      { value: boundaryOwnerCtx },
      createElement(
        ElementContext.Provider,
        { value: { element: node, nodeKey, path, root } },
        rendered
      )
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

export const DefaultPromotedWidget = adaptRegistryComponent(
  DefaultPromotedElement
);

export function hasMatchingNodeWrapper(
  editor: Editor,
  element: ElementNode,
  path: Path
): boolean {
  const wrappers = collectNodeWrapperDescriptors(editor, 'wrapNode');
  for (const desc of wrappers) {
    if (!desc.match) return true;
    try {
      if (
        desc.match({
          editor,
          element,
          node: element,
          path,
          renderPath: path,
        })
      ) {
        return true;
      }
    } catch {
      // ignore predicate errors
    }
  }
  const childWrappers = collectNodeWrapperDescriptors(
    editor,
    'wrapNodeChildren'
  );
  for (const desc of childWrappers) {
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
    if (!desc.match) return true;
    try {
      if (
        desc.match({
          editor,
          element,
          node: element,
          path,
          renderPath: path,
        })
      ) {
        return true;
      }
    } catch {
      // ignore predicate errors
    }
  }
  return false;
}

export function hasPureStaticRegistryComponent(kit: CompiledKit): boolean {
  if (!kit.components?.size) return false;
  for (const [type, rawComp] of kit.components) {
    if (
      !TABLE_INLINE_CHILD_TYPES.has(type) &&
      !kit.schema.isVoid(type) &&
      isValidReactComponent(rawComp) &&
      typeof (rawComp as { readonly domSpec?: unknown }).domSpec !==
        'function' &&
      canProbeRenderElementPurely(rawComp as any)
    ) {
      return true;
    }
  }
  return false;
}

export function probeRegistryStaticElementSpec(
  el: ElementNode,
  path: Path,
  editor: Editor
): DOMElementSpecHint | null {
  if (
    TABLE_INLINE_CHILD_TYPES.has(el.type) ||
    editor.kit.schema.isVoid(el.type)
  ) {
    return null;
  }
  const rawComp = editor.kit.components?.get(el.type);
  if (
    !isValidReactComponent(rawComp) ||
    typeof (rawComp as { readonly domSpec?: unknown }).domSpec === 'function' ||
    !canProbeRenderElementPurely(rawComp as any)
  ) {
    return null;
  }
  return extractStaticElementSpec(
    el,
    path,
    rawComp as (props: any) => React.ReactNode,
    editor
  );
}

type ExternalTextHostModule = typeof import('./external-text-host');

export function probeExternalTextSlot(
  el: ElementNode,
  path: Path,
  renderElement: ((props: any) => React.ReactNode) | undefined,
  editor: Editor
): { readonly ariaLabel: string } | null {
  if (typeof renderElement !== 'function') return null;
  if (el.children.length !== 1 || !isTextNode(el.children[0])) return null;
  const behavior = editor.kit.schema.getElementBehavior(el.type);
  if (behavior.void || behavior.inline) return null;

  let captured: { readonly ariaLabel: string } | null = null;
  const probeSlots = {
    children: () => null,
    contentBoundary: () => null,
    contentRoot: () => null,
    externalText: (opts: { readonly ariaLabel?: unknown }) => {
      if (
        typeof opts?.ariaLabel === 'string' &&
        opts.ariaLabel.trim().length > 0
      ) {
        captured = { ariaLabel: opts.ariaLabel };
      }
      return null;
    },
  };
  try {
    void renderElement({
      attributes: { 'data-editor-node': 'element' },
      children: null,
      editor,
      element: el,
      node: el,
      path,
      slots: probeSlots,
    });
  } catch {
    return captured;
  }
  return captured;
}

export function renderExternalTextStaticPlaceholder(
  ariaLabel: string,
  path?: Path
): string {
  const pathAttr = path
    ? ` data-editor-external-text-path="${escapeHtmlAttr(path.join(','))}"`
    : '';
  return `<span aria-label="${escapeHtmlAttr(ariaLabel)}" contenteditable="false" data-editor-external-text=""${pathAttr} data-foreign-surface="external-text" role="group" style="display:block"></span>`;
}

export function LazyEditableExternalText<TConfig = undefined>(props: {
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
  const [mod, setMod] = useState<ExternalTextHostModule | null>(() => null);
  const [, bumpReady] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    let cancelled = false;
    const unsub = bridge?.subscribeReady(() => {
      if (!cancelled) bumpReady();
    });
    const p = bridge ? bridge.ensureLoaded() : loadExternalTextHostModule();
    void p.then((loaded) => {
      if (!cancelled) {
        setMod((prev) => (prev === loaded ? prev : loaded));
      }
    });
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, [bridge]);

  const realRuntime = bridge?.getReal() ?? null;
  if (!mod || (bridge && !realRuntime)) {
    const fallbackChildren = props.renderFallbackChildren();
    return props.fallback ? props.fallback(fallbackChildren) : fallbackChildren;
  }
  const Comp = mod.EditableExternalText as React.ComponentType<any>;
  const node = React.createElement(Comp, props);
  if (realRuntime) {
    return React.createElement(
      mod.ExternalTextRuntimeContext.Provider,
      { value: realRuntime },
      node
    );
  }
  return node;
}

function isStructuralCommitStep(step: Commit['steps'][number]): boolean {
  return (
    step.kind !== 'spliceText' &&
    step.kind !== 'setLeafMarks' &&
    step.kind !== 'setSelection' &&
    step.kind !== 'setMeta' &&
    step.kind !== 'recordOp'
  );
}

function collectSelectionAncestryKeys(
  editor: Editor,
  root: string | undefined,
  sel: Selection | null
): Set<NodeKey> {
  const out = new Set<NodeKey>();
  if (!sel || sel.kind === 'record') return out;
  const selRoot = sel.root === 'main' ? undefined : sel.root;
  const targetRoot = root === 'main' ? undefined : root;
  if (selRoot !== targetRoot) return out;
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

  const isWideRange = (sel: Selection | null): boolean => {
    if (!sel || sel.kind !== 'text') return false;
    const aTop = sel.anchor.path[0] ?? 0;
    const fTop = sel.focus.path[0] ?? 0;
    return Math.abs(fTop - aTop) > 64;
  };

  const notifyFocusIfChanged = () => {
    const nextFocused = Boolean(editor.api?.dom?.isFocused?.());
    if (nextFocused === lastFocused) return;
    lastFocused = nextFocused;
    for (const l of [...focusListeners]) l();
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
        if (structural && pathListeners.size > 0) {
          for (const l of [...pathListeners]) l();
        }
        if (focusListeners.size > 0) {
          notifyFocusIfChanged();
        }
        if (selKeyListeners.size > 0 || keyListeners.size > 0) {
          const selOrDoc =
            commit.selectionChanged ||
            commit.docChanged ||
            commit.sessionSwapped;
          if (selOrDoc) {
            const cur = editor.read.selection();
            const nextWide = isWideRange(cur);
            if (
              commit.sessionSwapped ||
              nextWide ||
              prevSelectionWasWideRange
            ) {
              prevSelKeys = collectSelectionAncestryKeys(editor, root, cur);
              prevSelectionWasWideRange = nextWide;
              for (const set of [...selKeyListeners.values()]) {
                for (const l of [...set]) l();
              }
              for (const set of [...keyListeners.values()]) {
                for (const l of [...set]) l();
              }
              return;
            }
            const nextSelKeys = collectSelectionAncestryKeys(editor, root, cur);
            if (selKeyListeners.size > 0) {
              for (const k of prevSelKeys) {
                if (!nextSelKeys.has(k)) {
                  const set = selKeyListeners.get(k);
                  if (set) for (const l of [...set]) l();
                }
              }
              for (const k of nextSelKeys) {
                if (!prevSelKeys.has(k)) {
                  const set = selKeyListeners.get(k);
                  if (set) for (const l of [...set]) l();
                }
              }
            }
            if (keyListeners.size > 0) {
              const notifiedKeys = new Set<NodeKey>();
              const fireKey = (k: NodeKey) => {
                if (notifiedKeys.has(k)) return;
                const set = keyListeners.get(k);
                if (!set) return;
                notifiedKeys.add(k);
                for (const l of [...set]) l();
              };
              for (const k of prevSelKeys) {
                if (!nextSelKeys.has(k)) fireKey(k);
              }
              for (const k of nextSelKeys) {
                if (!prevSelKeys.has(k)) fireKey(k);
              }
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

  return {
    subscribeFocus: (listener) => {
      focusListeners.add(listener);
      syncSubscriptions();
      return () => {
        focusListeners.delete(listener);
        syncSubscriptions();
      };
    },
    subscribeKey: (key, listener) => {
      let set = keyListeners.get(key);
      if (!set) {
        set = new Set();
        keyListeners.set(key, set);
      }
      set.add(listener);
      syncSubscriptions();
      return () => {
        const cur = keyListeners.get(key);
        if (cur) {
          cur.delete(listener);
          if (cur.size === 0) keyListeners.delete(key);
        }
        syncSubscriptions();
      };
    },
    subscribePath: (listener) => {
      pathListeners.add(listener);
      syncSubscriptions();
      return () => {
        pathListeners.delete(listener);
        syncSubscriptions();
      };
    },
    subscribeSelectionForKey: (key, listener) => {
      let set = selKeyListeners.get(key);
      if (!set) {
        set = new Set();
        selKeyListeners.set(key, set);
      }
      set.add(listener);
      syncSubscriptions();
      return () => {
        const cur = selKeyListeners.get(key);
        if (cur) {
          cur.delete(listener);
          if (cur.size === 0) selKeyListeners.delete(key);
        }
        syncSubscriptions();
      };
    },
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
  if (
    !TABLE_INLINE_CHILD_TYPES.has(nodeEl.type) &&
    !editor.kit.schema.isVoid(nodeEl.type) &&
    isValidReactComponent(regComp) &&
    typeof (regComp as { readonly domSpec?: unknown }).domSpec !== 'function' &&
    canProbeRenderElementPurely(regComp as any)
  ) {
    return (
      extractStaticElementSpec(
        nodeEl,
        resolvedPath,
        regComp as (props: any) => React.ReactNode,
        editor
      ) === null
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
  if (!canProbeRenderElementPurely(renderElement)) return undefined;
  const elPath = editor.read.nodes.path(el, root) ?? [0];
  let probed: { readonly ariaLabel: string } | null = null;
  try {
    probed = probeExternalTextSlot(el, elPath, renderElement, editor);
  } catch {
    probed = null;
  }
  if (!probed) return undefined;
  const markerId = String(ssrExternalMarkers.length);
  const marker = `<span data-ext-ssr="${markerId}"></span>`;
  ssrExternalMarkers.push({
    html: renderExternalTextStaticPlaceholder(probed.ariaLabel, elPath).replace(
      '<span ',
      '<span data-widget-static="true" '
    ),
    marker,
  });
  return marker;
}

export function buildPreRenderedLegacyHoles(
  editor: Editor,
  root: string | undefined
): Map<NodeKey, WidgetHoleInfo> | null {
  const blocks = editor.read.children(root);
  if (blocks.length === 0 || blocks.length > 64) return null;
  const map = new Map<NodeKey, WidgetHoleInfo>();
  for (const node of blocks) {
    if (!isElementNode(node)) continue;
    const key = editor.read.key(node, root);
    if (key === null) continue;
    const container = document.createElement('span');
    container.setAttribute('data-widget-portal', 'true');
    container.style.display = 'contents';
    map.set(key, {
      container,
      contentDOM: null,
      key,
      node,
    });
  }
  return map;
}

const AUTHORED_WIDGET_HOST_ATTRS = [
  'data-editor-authored-change',
  'data-editor-authored-kind',
  'data-editor-authored-groups',
  'data-editor-authored-author',
] as const;

function isPortalWalkBoundary(el: Element): boolean {
  return (
    el.hasAttribute('data-widget-key') ||
    el.hasAttribute('data-widget-content') ||
    el.hasAttribute('data-editor') ||
    el.hasAttribute('data-editor-content-host') ||
    el.hasAttribute('data-editor-content-slice') ||
    el.hasAttribute('data-editor-dom-coverage-boundary') ||
    el.hasAttribute('data-editor-root') ||
    el.hasAttribute('data-foreign-surface')
  );
}

function findPrimaryPortalElement(
  container: HTMLElement,
  keyStr: string
): Element | null {
  const stack: Element[] = Array.from(container.children).reverse();
  let fallbackElem: Element | null = null;
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || isPortalWalkBoundary(cur)) {
      continue;
    }
    const curNodeType = cur.getAttribute('data-editor-node');
    const curNodeKey = cur.getAttribute('data-editor-node-key');
    if (curNodeType !== 'text' && curNodeKey === keyStr) {
      return cur;
    }
    if (
      fallbackElem === null &&
      curNodeType === 'element' &&
      (curNodeKey === null || curNodeKey === keyStr)
    ) {
      fallbackElem = cur;
    }
    for (let i = cur.children.length - 1; i >= 0; i -= 1) {
      stack.push(cur.children[i]);
    }
  }
  return fallbackElem;
}

function stripStrayPortalElementAttrs(
  container: HTMLElement,
  keyStr: string,
  preserveEl: Element | null = null
): void {
  const stack: Element[] = Array.from(container.children);
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || isPortalWalkBoundary(cur)) {
      continue;
    }
    if (cur !== preserveEl) {
      const curNodeType = cur.getAttribute('data-editor-node');
      const curNodeKey = cur.getAttribute('data-editor-node-key');
      if (
        curNodeType === 'element' &&
        (curNodeKey === null || curNodeKey === keyStr)
      ) {
        cur.removeAttribute('data-editor-node');
      }
      if (curNodeType !== 'text' && curNodeKey === keyStr) {
        cur.removeAttribute('data-editor-node-key');
      }
    }
    for (let i = cur.children.length - 1; i >= 0; i -= 1) {
      stack.push(cur.children[i]);
    }
  }
}

const PRIMARY_PORTAL_ELEMENTS = new WeakMap<
  HTMLElement,
  { readonly el: Element; readonly key: string }
>();

const WIDGET_HOST_TYPE_CLASS = new WeakMap<HTMLElement, string>();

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

  if (hostEl.getAttribute('data-editor-widget') !== 'element') {
    hostEl.setAttribute('data-editor-widget', 'element');
  }
  if (nodeType && hostEl.getAttribute('data-node-type') !== nodeType) {
    hostEl.setAttribute('data-node-type', nodeType);
  }
  if (isVoidHost) {
    if (hostEl.getAttribute('data-editor-void') !== 'true') {
      hostEl.setAttribute('data-editor-void', 'true');
    }
  } else if (editor !== undefined && hostEl.hasAttribute('data-editor-void')) {
    hostEl.removeAttribute('data-editor-void');
  }
  if (isInlineHost) {
    if (hostEl.getAttribute('data-editor-inline') !== 'true') {
      hostEl.setAttribute('data-editor-inline', 'true');
    }
  } else if (
    editor !== undefined &&
    hostEl.hasAttribute('data-editor-inline')
  ) {
    hostEl.removeAttribute('data-editor-inline');
  }

  let portalInnerEl = findPrimaryPortalElement(hole.container, keyStr);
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

  const prevTypeClass = WIDGET_HOST_TYPE_CLASS.get(hostEl);
  if (prevTypeClass) {
    hostEl.classList.remove(prevTypeClass);
    WIDGET_HOST_TYPE_CLASS.delete(hostEl);
  }

  if (portalInnerEl && !(isInlineHost && isVoidHost)) {
    if (portalInnerEl.getAttribute('data-editor-node') !== 'element') {
      portalInnerEl.setAttribute('data-editor-node', 'element');
    }
    if (portalInnerEl.getAttribute('data-editor-node-key') !== keyStr) {
      portalInnerEl.setAttribute('data-editor-node-key', keyStr);
    }
    if (isVoidHost) {
      if (portalInnerEl.getAttribute('data-editor-void') !== 'true') {
        portalInnerEl.setAttribute('data-editor-void', 'true');
      }
    } else if (
      editor !== undefined &&
      portalInnerEl.hasAttribute('data-editor-void')
    ) {
      portalInnerEl.removeAttribute('data-editor-void');
    }
    stripStrayPortalElementAttrs(hole.container, keyStr, portalInnerEl);
    if (hostEl.hasAttribute('data-editor-node')) {
      hostEl.removeAttribute('data-editor-node');
    }
    if (hostEl.hasAttribute('data-editor-node-key')) {
      hostEl.removeAttribute('data-editor-node-key');
    }
    if (hostEl.hasAttribute('data-node-key')) {
      hostEl.removeAttribute('data-node-key');
    }
    for (const attrName of AUTHORED_WIDGET_HOST_ATTRS) {
      if (hostEl.hasAttribute(attrName)) {
        hostEl.removeAttribute(attrName);
      }
    }
  } else {
    stripStrayPortalElementAttrs(hole.container, keyStr, null);
    if (hostEl.getAttribute('data-editor-node') !== 'element') {
      hostEl.setAttribute('data-editor-node', 'element');
    }
    if (hostEl.getAttribute('data-editor-node-key') !== keyStr) {
      hostEl.setAttribute('data-editor-node-key', keyStr);
    }
    if (hostEl.getAttribute('data-node-key') !== keyStr) {
      hostEl.setAttribute('data-node-key', keyStr);
    }
  }

  let innerEl: Element | null = portalInnerEl;
  if (!innerEl) {
    for (const child of Array.from(hole.container.children)) {
      if (child.getAttribute('data-node-key') === keyStr) {
        innerEl = child;
        break;
      }
    }
  }
  if (!innerEl) {
    const safeKey =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(keyStr)
        : keyStr.replace(/["\\]/g, '\\$&');
    innerEl =
      hole.container.querySelector(`[data-node-key="${safeKey}"]`) ??
      hole.container.firstElementChild;
  }
  if (!innerEl) return;

  for (const attrName of [
    'data-probe-read-only',
    'data-node-selection-highlight',
    'data-editor-selected',
    'data-editor-selection-mode',
  ] as const) {
    const value = innerEl.getAttribute(attrName);
    if (value !== null) {
      if (hostEl.getAttribute(attrName) !== value) {
        hostEl.setAttribute(attrName, value);
      }
    } else if (hostEl.hasAttribute(attrName)) {
      hostEl.removeAttribute(attrName);
    }
  }

  if (
    !portalInnerEl &&
    (innerEl.hasAttribute('data-editor-authored-change') ||
      innerEl.hasAttribute('data-editor-authored-kind'))
  ) {
    for (const attrName of AUTHORED_WIDGET_HOST_ATTRS) {
      if (hostEl.hasAttribute(attrName)) {
        hostEl.removeAttribute(attrName);
      }
    }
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
  const activeEl = el.ownerDocument?.activeElement;
  if (
    pointerDownInEditable ||
    !activeEl ||
    !(
      activeEl === el ||
      (el.contains(activeEl) && activeEl.closest('[data-editor="true"]') === el)
    )
  ) {
    return;
  }
  const curSel = editor.read.selection();
  const targetRootKey = root ?? 'main';
  if (
    !curSel ||
    curSel.kind !== 'text' ||
    (curSel.root ?? 'main') !== targetRootKey ||
    (pathEquals(curSel.anchor.path, curSel.focus.path) &&
      curSel.anchor.offset === curSel.focus.offset)
  ) {
    return;
  }
  const domSel = el.ownerDocument.getSelection();
  const hasValidExpandedDom = Boolean(
    domSel &&
    domSel.rangeCount > 0 &&
    !domSel.isCollapsed &&
    domSel.anchorNode &&
    domSel.focusNode &&
    el.contains(domSel.anchorNode) &&
    el.contains(domSel.focusNode)
  );
  if (!hasValidExpandedDom) {
    syncSelectionToDOM?.();
  }
}

export function subscribeWrapNodeStores(
  editor: Editor,
  onFlush: () => void
): () => void {
  const unsubs: Array<() => void> = [];
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      onFlush();
    });
  };
  const seen = new Set<string>();
  for (const desc of collectNodeWrapperDescriptors(editor, 'wrapNode')) {
    if (seen.has(desc.pluginKey)) continue;
    seen.add(desc.pluginKey);
    const entry = editor.kit.pluginsByKey.get(desc.pluginKey);
    if (entry) {
      unsubs.push(editor.use(entry.handle).state.subscribe(schedule));
    }
  }
  return () => {
    for (const u of unsubs) u();
  };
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
      (!TABLE_INLINE_CHILD_TYPES.has(type) &&
        !kit.schema.isVoid(type) &&
        canProbeRenderElementPurely(rawComp as any))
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
  const tdCfg = merged.get('td') ?? merged.get('tableCell');
  if (tdCfg) {
    for (const k of ['tableCell', 'td', 'th', 'tableHeaderCell']) {
      if (!merged.has(k)) merged.set(k, tdCfg);
    }
  }
  const imgCfg = merged.get('image') ?? merged.get('img');
  if (imgCfg) {
    if (!merged.has('image')) merged.set('image', imgCfg);
    if (!merged.has('img')) merged.set('img', imgCfg);
  }
}
