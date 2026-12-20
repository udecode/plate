import React, {
  createContext,
  createElement,
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { Editor, NodeKey, Path, TextNode } from '../core';
import type { MountedEditorHandle } from '../dom';
import type { createForeignSurfaceRegistry } from '../dom/foreign-surface';
import type { OverlayState } from '../view-stages/overlay-layer';
import { collectPluginSlotComponents, useEditor } from './context';
import {
  NativeBlockPlaceholderPortal,
  subscribePrintMedia,
} from './editable-chrome';
import {
  setPortalsReadyState,
  EMPTY_HOLES,
  useEditableMount,
} from './editable-mount';
import type {
  ExternalTextDecoration,
  ExternalTextSelection,
} from './external-text-host';
import {
  type PaginationViewportBridge,
  PaginationViewportBridgeContext,
} from './pagination-bridge';
import { defaultRenderPlaceholder } from './plate-view-overlay-primitives';
import {
  type BlockDecorationBundle,
  EditorInspectorContext,
  EMPTY_STRUCTURAL_DECORATIONS,
  isFocusedSpacerIn,
  HiddenBoundaryRegistryContext,
  isValidReactComponent,
  LazyExternalTextBridgeContext,
  normalizeRoot,
  type PlaceholderSlotConfig,
  type PlateViewProps,
  PlateViewRenderersContext,
  PortalPlaceholderContext,
  PortalReadOnlyContext,
  PortalViewDispatcherContext,
  resolveNodePath,
  resolveNodeSelectionFocusElement,
  isTargetInEl,
} from './plate-view-shared';
import { resolveViewStages, type ResolvedViewProps } from './view-stages';
import {
  isLazyWidget,
  NativeBlockContent,
  classifyHoleWidget,
} from './widget-map';
import {
  WidgetErrorBoundary,
  getPortalContainerId,
  getSlotComponentId,
  isLazyReactComponent,
  wrapProviders,
  PortalSlot,
  FastPortalSlot,
  CaretSlot,
  SlotComponentHost,
} from './widget-portals';

export { recordFocusedRootEditable } from '../dom/input/root-helpers';
export {
  EditorInspectorContext,
  ElementContext,
  type ElementContextValue,
  getLastFocusedModelEditor,
  getMountedRootKeys,
  isAnyMountedRootEditableFocused,
  type PlateViewProps,
  saveRootSelection,
  setLastFocusedModelEditor,
  subscribeLastFocusedModelEditor,
  subscribeMountedRoots,
  subscribeRootFocus,
} from './plate-view-shared';

type ExternalTextHostModule = typeof import('./external-text-host');

function createExternalTextBridge(
  editor: Editor,
  root: string | undefined,
  host: ExternalTextHostModule | undefined
) {
  const real = host ? new host.ExternalTextRuntime(editor, root) : null;
  return {
    host,
    attach(
      el: HTMLElement,
      foreign: ReturnType<typeof createForeignSurfaceRegistry>
    ) {
      return real?.attach(el, foreign) ?? (() => {});
    },
    getReal: () => real,
    hasEntry: (key: NodeKey) => real?.hasEntry(key) ?? false,
    hasEntryAtLeafPath: (path: Path) => real?.hasEntryAtLeafPath(path) ?? false,
    scrollIntoView: (path: Path, sel: ExternalTextSelection) =>
      real?.scrollIntoView(path, sel) ?? null,
    setDecorations(d: ReadonlyMap<string, readonly ExternalTextDecoration[]>) {
      real?.setDecorations(d);
    },
    setHandle(h: MountedEditorHandle | null) {
      real?.setHandle(h);
    },
    setReadOnly(ro: boolean) {
      real?.setReadOnly(ro);
    },
    setRuntimeDecorationReader(
      r:
        | ((leaf: TextNode, path: Path) => readonly ExternalTextDecoration[])
        | null
    ) {
      real?.setRuntimeDecorationReader(r);
    },
  };
}

export const ViewEditableContext =
  /*#__PURE__*/
  createContext<HTMLElement | null>(null);
export const EditorReadOnlyContext =
  /*#__PURE__*/
  createContext<boolean | undefined>(undefined);

function useViewSession(input: PlateViewProps) {
  const { providers, stages } = useMemo(
    () => resolveViewStages(input.stages),
    [input.stages]
  );
  const props: ResolvedViewProps = {
    ...providers,
    ...input,
    stages,
    viewStages: input.stages,
  };
  const { root, virtualize } = props;
  const editor = useEditor();
  const [isPrinting, setIsPrinting] = useState(() =>
    Boolean(
      typeof window !== 'undefined' && window.matchMedia?.('print').matches
    )
  );
  useEffect(() => {
    if (!virtualize) return undefined;
    return subscribePrintMedia(setIsPrinting);
  }, [virtualize]);
  const effectiveVirtualize = Boolean(
    virtualize && props.toroidal && !isPrinting
  );

  const externalTextRuntime = useMemo(
    () => createExternalTextBridge(editor, root, props.externalTextHost),
    [editor, root, props.externalTextHost]
  );
  const handleRef = useRef<MountedEditorHandle | null>(null);
  const syncNativeInjectNodePropsRef = useRef<
    ((syncKeyed?: boolean) => void) | null
  >(null);
  const internalEditableRef = useRef<HTMLDivElement | null>(null);
  const isComposingRef = useRef(false);
  const [mountedEditable, setMountedEditable] = useState<HTMLElement | null>(
    null
  );
  const paginationBridgeRef = useRef<PaginationViewportBridge | null>(null);
  const pagedWidgetPinsRef = useRef<Set<number>>(new Set());
  const [renderTick, bumpRender] = useState(0);
  const pointerDownInEditableRef = useRef(false);
  const compiledDecorationsRef = useRef(EMPTY_STRUCTURAL_DECORATIONS);
  return {
    editor,
    props,
    mountedEditable,
    setMountedEditable,
    renderTick,
    bumpRender,
    handleRef,
    internalEditableRef,
    effectiveVirtualize,
    isPrinting,
    externalTextRuntime,
    isComposingRef,
    syncNativeInjectNodePropsRef,
    pointerDownInEditableRef,
    paginationBridgeRef,
    pagedWidgetPinsRef,
    compiledDecorationsRef,
  };
}
export type ViewSession = ReturnType<typeof useViewSession>;
/** React host for one DOM editable and its keyed widget portals. */
export function PlateView(input: PlateViewProps): React.ReactElement {
  const session = useViewSession(input);
  const Layer = session.props.overlayHost?.OverlayLayer;
  return Layer
    ? createElement(Layer, { session, Surface: PlateSurface })
    : createElement(PlateSurface, { session });
}
function PlateSurface({
  session,
  overlay,
}: {
  session: ViewSession;
  overlay?: OverlayState;
}) {
  const {
    editor,
    props,
    mountedEditable,
    renderTick,
    internalEditableRef,
    effectiveVirtualize,
    externalTextRuntime,
  } = session;
  const compiledDecorations =
    overlay?.compiledDecorations ?? EMPTY_STRUCTURAL_DECORATIONS;
  const isPagedVirtualized = overlay?.isPagedVirtualized ?? false;
  const { registry, overlayHost: overlays } = props;
  const {
    attributes,
    className,
    disableDefaultStyles,
    domSpec,
    isNestedContentRoot = false,
    nodeSelectionFocus,
    onBlur,
    onDragLeave,
    onDragOver,
    onDrop,
    onFocus,
    onKeyDown,
    placeholder,
    renderElement,
    renderPlaceholder,
    unknownWidget,
    root,
    scrollContainer,
    spellCheck,
    style,
    tabIndex,
    viewportHeightPx,
    widgets,
  } = props;

  const {
    editableRefCallback,
    hasRenderPlaceholder,
    effectiveRenderPlaceholder,
    customMarks,
    hiddenBoundaryRegistry,
    mountedPortalContainersRef,
    isEmptyForPlaceholder,
    isComposingPlaceholder,
    portalState,
    pendingPortalContainersRef,
    committedFastEagerContainersRef,
    lastReadySyncedRef,
    portalHoleStore,
    syncPortalReadyAttr,
    getCurrentHoles,
    activeKit,
    needsRegistry,
    portalViewDispatcher,
    widgetMap,
    onPortalMountChange,
    fallbackRenderElementWidget,
    voidWidget,
    unknownElementWidget,
    effectiveReadOnly,
    preRenderedHolesRef,
    isClientMount,
    frozenMarkup,
  } = useEditableMount(session, overlay);
  const activeHoles = (() => {
    if (portalState.editor === editor && portalState.map.size > 0) {
      return portalState.map;
    }
    if (
      isClientMount &&
      typeof document !== 'undefined' &&
      typeof renderElement === 'function' &&
      !effectiveVirtualize &&
      !domSpec?.element
    ) {
      if (
        preRenderedHolesRef.current.editor !== editor ||
        preRenderedHolesRef.current.root !== root
      ) {
        const map = registry?.buildPreRenderedHoles(
          editor,
          root,
          renderElement
        );
        if (map) preRenderedHolesRef.current = { editor, holes: map, root };
      }
      if (
        preRenderedHolesRef.current.editor === editor &&
        preRenderedHolesRef.current.root === root &&
        preRenderedHolesRef.current.holes.size > 0
      ) {
        return preRenderedHolesRef.current.holes;
      }
    }
    return portalState.editor === editor ? portalState.map : EMPTY_HOLES;
  })();
  const isUsingPreRenderedHoles =
    !(portalState.editor === editor && portalState.map.size > 0) &&
    activeHoles.size > 0;
  const firstRootBlock =
    hasRenderPlaceholder || Boolean(placeholder)
      ? editor.read.children(root)[0]
      : undefined;
  const firstRootBlockKey = firstRootBlock
    ? editor.read.key(firstRootBlock, root)
    : null;
  const resolvedRenderPlaceholder =
    effectiveRenderPlaceholder ??
    (placeholder ? defaultRenderPlaceholder : undefined);
  const showCustomPlaceholder = Boolean(
    placeholder && isEmptyForPlaceholder && !isComposingPlaceholder
  );
  const portals: React.ReactElement[] = [];
  const fastEagerContainers: HTMLElement[] = [];
  let portalSlotContainers: Set<HTMLElement> | null = null;
  let placeholderMountedInHole = false;
  const hasTableWidget =
    registry && (widgetMap.has('table') || Boolean(renderElement));
  const hasUnknownWidget = unknownElementWidget !== null;
  const hasVoidWidget = voidWidget !== null;
  const hasAnyDecorations = compiledDecorations.hasAny;
  const hasPlaceholderCheck = hasRenderPlaceholder || Boolean(placeholder);
  const hasKeyRedraws = portalState.redrawKeyGens.size > 0;
  const mountedKeys = props.viewport?.mountedKeys;
  for (const [key, hole] of activeHoles) {
    if (mountedKeys && !mountedKeys.has(key)) {
      const path = resolveNodePath(editor, hole.node, key, root);
      if (!path || path.length === 1) continue;
      const owner = editor.read.key([path[0]], root);
      if (!owner || !mountedKeys.has(owner)) continue;
    }
    if (
      hasTableWidget &&
      registry.shouldSkipTableInlineChildHole(editor, hole, root)
    ) {
      continue;
    }
    const { cfg, isUnknown, isVoidNode } = classifyHoleWidget(
      editor,
      hole,
      widgetMap,
      hasUnknownWidget,
      hasVoidWidget
    );
    const rawFallbackComp =
      registry && !isUnknown && !isVoidNode && !cfg
        ? activeKit.components?.get(hole.node.type)
        : undefined;
    const WidgetComponent = isUnknown
      ? unknownElementWidget
      : isVoidNode
        ? voidWidget
        : (cfg?.component ??
          (registry && isValidReactComponent(rawFallbackComp)
            ? registry.adaptRegistryComponent(rawFallbackComp)
            : fallbackRenderElementWidget) ??
          (registry && (needsRegistry || hasPlaceholderCheck)
            ? registry.DefaultPromotedWidget
            : NativeBlockContent));
    if (!WidgetComponent) continue;
    const lazyWidget = isLazyWidget(cfg);
    if (lazyWidget && !portalState.activatedLru.has(key)) continue;
    let blockDeco: BlockDecorationBundle | undefined;
    let blockIndex: number | undefined;
    if (hasAnyDecorations) {
      const holePath = resolveNodePath(editor, hole.node, key, root);
      if (holePath && holePath.length === 1) {
        blockIndex = holePath[0];
        blockDeco = compiledDecorations.blockBundles.get(holePath[0]);
      }
    }
    const isPlaceholderHost = Boolean(
      hasPlaceholderCheck &&
      firstRootBlock &&
      ((firstRootBlockKey !== null && key === firstRootBlockKey) ||
        hole.node === firstRootBlock)
    );
    if (isPlaceholderHost && resolvedRenderPlaceholder) {
      placeholderMountedInHole = true;
    }
    const placeholderConfig: PlaceholderSlotConfig | undefined =
      isPlaceholderHost && resolvedRenderPlaceholder
        ? {
            disableDefaultStyles,
            placeholder,
            renderPlaceholder: resolvedRenderPlaceholder,
            showPlaceholder: showCustomPlaceholder,
          }
        : undefined;
    const redrawGen =
      portalState.redrawAllGen +
      (hasKeyRedraws ? (portalState.redrawKeyGens.get(String(key)) ?? 0) : 0);
    const ownsPlaceholder = registry?.ownsPlaceholder(WidgetComponent) ?? false;
    const isRegistryWidget = needsRegistry || ownsPlaceholder;
    const slotKey = `${String(key)}:${getPortalContainerId(hole.container)}`;
    if (
      !isRegistryWidget &&
      !lazyWidget &&
      blockDeco === undefined &&
      placeholderConfig === undefined &&
      !isLazyReactComponent(WidgetComponent)
    ) {
      fastEagerContainers.push(hole.container);
      portals.push(
        createElement(FastPortalSlot, {
          editor,
          hole,
          key: slotKey,
          redrawGen,
          slotKey,
          WidgetComponent,
        })
      );
      continue;
    }
    if (!portalSlotContainers) portalSlotContainers = new Set();
    portalSlotContainers.add(hole.container);
    portals.push(
      createElement(PortalSlot, {
        syncRegistry: registry?.syncRegistryHost,
        DecoratedBlockPortal: overlays?.DecoratedBlockPortal,
        ownsPlaceholder,
        blockDeco,
        blockIndex,
        editor,
        hole,
        holeStore: portalHoleStore,
        isRegistryWidget,
        isPreRendered: isUsingPreRenderedHoles,
        key: slotKey,
        kit: activeKit,
        mountedPortalContainers: mountedPortalContainersRef.current,
        onPortalMountChange,
        placeholderConfig,
        readOnly: effectiveReadOnly,
        redrawGen,
        WidgetComponent,
      })
    );
  }

  useLayoutEffect(() => {
    const mountedContainers = mountedPortalContainersRef.current;
    const prevCommitted = committedFastEagerContainersRef.current;
    const pending = pendingPortalContainersRef.current;
    if (fastEagerContainers.length > 0 || prevCommitted.size > 0) {
      const nextCommitted = new Set<HTMLElement>();
      for (const container of fastEagerContainers) {
        nextCommitted.add(container);
        mountedContainers.add(container);
        pending.delete(container);
      }
      if (prevCommitted.size > 0) {
        for (const oldContainer of prevCommitted) {
          if (
            !nextCommitted.has(oldContainer) &&
            !portalSlotContainers?.has(oldContainer)
          ) {
            mountedContainers.delete(oldContainer);
          }
        }
      }
      committedFastEagerContainersRef.current = nextCommitted;
    }
    const el = mountedEditable ?? internalEditableRef.current;
    if (!el) return;
    if (
      pending.size === 0 &&
      el.getAttribute('data-editor-portals-ready') === 'true' &&
      lastReadySyncedRef.current.editor === editor &&
      lastReadySyncedRef.current.map === portalState.map &&
      lastReadySyncedRef.current.widgetMap === widgetMap
    ) {
      return;
    }
    lastReadySyncedRef.current = {
      editor,
      map: portalState.map,
      widgetMap,
    };
    if (
      pending.size === 0 &&
      portalState.editor === editor &&
      fastEagerContainers.length === portalState.map.size
    ) {
      setPortalsReadyState(el, true);
      return;
    }
    syncPortalReadyAttr(el, getCurrentHoles(), widgetMap);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- fastEagerContainers and portalSlotContainers are freshly built each render from portalState, widgetMap, compiledDecorations, and showCustomPlaceholder, which are already in deps.
  }, [
    compiledDecorations,
    editor,
    getCurrentHoles,
    mountedEditable,
    portalState,
    showCustomPlaceholder,
    syncPortalReadyAttr,
    widgetMap,
  ]);

  useLayoutEffect(
    () => () => {
      const mountedContainers = mountedPortalContainersRef.current;
      for (const c of committedFastEagerContainersRef.current) {
        mountedContainers.delete(c);
      }
      committedFastEagerContainersRef.current.clear();
    },
    [committedFastEagerContainersRef, mountedPortalContainersRef]
  );
  if (
    showCustomPlaceholder &&
    !placeholderMountedInHole &&
    mountedEditable &&
    placeholder
  ) {
    portals.push(
      createElement(NativeBlockPlaceholderPortal, {
        key: '__native-block-placeholder__',
        disableDefaultStyles,
        editable: mountedEditable,
        placeholder,
        renderPlaceholder:
          resolvedRenderPlaceholder ?? defaultRenderPlaceholder,
      })
    );
  }

  const {
    afterEditableSlots,
    beforeEditableSlots,
    caretSlots,
    wrapContentComponents,
  } = useMemo(() => {
    void activeKit;
    void renderTick;
    if (isNestedContentRoot) {
      return {
        afterEditableSlots: [] as React.ReactElement[],
        beforeEditableSlots: [] as React.ReactElement[],
        caretSlots: [] as React.ReactElement[],
        wrapContentComponents: [] as ReadonlyArray<
          Readonly<{
            readonly component: React.ComponentType<any>;
            readonly key: string;
          }>
        >,
      };
    }
    const renderSlots = (slotName: string) =>
      collectPluginSlotComponents(editor, slotName).map(
        ({ component: Comp, key }) =>
          createElement(
            WidgetErrorBoundary,
            { key },
            createElement(
              slotName === 'caret' ? CaretSlot : SlotComponentHost,
              {
                Comp,
                editableRef: internalEditableRef,
                editor,
                key: `${key}:${getSlotComponentId(Comp)}`,
              }
            )
          )
      );

    return {
      afterEditableSlots: renderSlots('afterEditable'),
      beforeEditableSlots: renderSlots('beforeEditable'),
      caretSlots: renderSlots('caret'),
      wrapContentComponents: collectPluginSlotComponents(
        editor,
        'wrapContent',
        true
      ),
    };
  }, [activeKit, editor, isNestedContentRoot, renderTick, internalEditableRef]);

  const mergedStyle: React.CSSProperties | undefined =
    effectiveVirtualize &&
    !scrollContainer &&
    wrapContentComponents.length === 0
      ? {
          maxHeight: `${viewportHeightPx ?? 600}px`,
          overflowY: 'auto',
          position: 'relative',
          ...style,
        }
      : style;

  const mergedClassName = className
    ? className.split(/\s+/).includes('editor-editor')
      ? className
      : `editor-editor ${className}`
    : 'editor-editor';

  const resolvedTabIndex =
    typeof tabIndex === 'number'
      ? tabIndex
      : attributes?.tabIndex !== undefined
        ? Number(attributes.tabIndex)
        : undefined;
  const isEditorFocused = Boolean(
    editor.api?.dom?.isFocused?.() ||
    (nodeSelectionFocus &&
      (() => {
        const nsf = resolveNodeSelectionFocusElement(nodeSelectionFocus);
        return isTargetInEl(nsf, nsf?.ownerDocument?.activeElement);
      })())
  );

  useLayoutEffect(() => {
    const el = mountedEditable ?? internalEditableRef.current;
    if (!el || effectiveReadOnly || !isEditorFocused) return;
    const active = el.ownerDocument.activeElement;
    if (isFocusedSpacerIn(el, active)) {
      active.removeAttribute('contenteditable');
      el.focus({ preventScroll: true });
    }
  }, [
    effectiveReadOnly,
    isEditorFocused,
    mountedEditable,
    internalEditableRef,
  ]);

  let editableNode: React.ReactElement = React.createElement('div', {
    ...attributes,
    'aria-multiline':
      attributes && 'aria-multiline' in attributes
        ? attributes['aria-multiline']
        : 'true',
    'aria-readonly': effectiveReadOnly ? 'true' : undefined,
    className: mergedClassName,
    contentEditable: effectiveReadOnly ? 'false' : 'true',
    // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] Renders sanitized editable initial HTML from platejs/core for zero-blank-frame SSR adoption; React never reconciles inner contenteditable fibers.
    dangerouslySetInnerHTML: frozenMarkup.markup,
    'data-editor': 'true',
    'data-editor-focused': isEditorFocused ? 'true' : 'false',
    'data-editor-paged-virtualized': isPagedVirtualized ? 'true' : undefined,
    'data-editor-root': root ?? 'main',
    'data-editor-virtualized':
      effectiveVirtualize && !isPagedVirtualized ? 'true' : undefined,
    'data-placeholder': hasRenderPlaceholder ? undefined : placeholder,
    onBlur,
    onDragLeave,
    onDragOver,
    onDrop,
    onFocus,
    onKeyDown,
    ref: editableRefCallback,
    role: attributes?.role ?? 'textbox',
    spellCheck,
    style: mergedStyle,
    suppressHydrationWarning: true,
    ...(resolvedTabIndex !== undefined && Number.isFinite(resolvedTabIndex)
      ? { tabIndex: resolvedTabIndex }
      : {}),
  });

  editableNode = React.createElement(
    Fragment,
    null,
    editableNode,
    overlays && overlay && !isNestedContentRoot && !normalizeRoot(root)
      ? React.createElement(overlays.PaginationBridgeSync, {
          onBridgeChange: overlay.handlePaginationBridgeChange,
        })
      : null
  );

  for (const { component: Wrapper, key } of wrapContentComponents) {
    editableNode = React.createElement(Wrapper, { key }, editableNode);
  }

  const rendererContextValue = useMemo(
    () => ({
      PlateViewComponent: PlateView,
      rootComponent: props.rootComponent,
      drivers: {
        stages: props.viewStages,
        highlights: props.highlights,
        peerViews: props.peerViews,
        toroidal: props.toroidal,
        dragRuntime: props.dragRuntime,
      },
      renderElement,
      renderPlaceholder,
      unknownWidget,
      root,
      widgets,
    }),
    [
      props.viewStages,
      props.highlights,
      props.rootComponent,
      props.peerViews,
      props.toroidal,
      props.dragRuntime,

      renderElement,
      renderPlaceholder,
      unknownWidget,
      root,
      widgets,
    ]
  );

  const portalTree = wrapProviders(
    [
      (isNestedContentRoot || isPagedVirtualized) && [
        PaginationViewportBridgeContext.Provider,
        null,
      ],
      [EditorReadOnlyContext.Provider, effectiveReadOnly],
      (effectiveReadOnly ||
        isNestedContentRoot ||
        portalSlotContainers !== null) && [
        PortalReadOnlyContext.Provider,
        effectiveReadOnly,
      ],
      (isNestedContentRoot || portalSlotContainers !== null) && [
        PortalPlaceholderContext.Provider,
        undefined,
      ],
    ],
    portals
  );

  return wrapProviders(
    [
      props.inspect && [EditorInspectorContext.Provider, props.inspect],
      [ViewEditableContext.Provider, mountedEditable],
      [HiddenBoundaryRegistryContext.Provider, hiddenBoundaryRegistry],
      [LazyExternalTextBridgeContext.Provider, externalTextRuntime],
      portalViewDispatcher && [
        PortalViewDispatcherContext.Provider,
        portalViewDispatcher,
      ],
    ],
    createElement(
      PlateViewRenderersContext.Provider,
      { value: rendererContextValue },
      ...beforeEditableSlots,
      editableNode,
      overlays && overlay?.inactiveSelectionVisible && mountedEditable
        ? createElement(overlays.InactiveSelectionOverlay, {
            editable: mountedEditable,
            editor,
            root,
          })
        : null,
      ...afterEditableSlots,
      registry && customMarks && mountedEditable
        ? createElement(registry.ReactMarkPortals, {
            editor,
            editable: mountedEditable,
            readOnly: effectiveReadOnly,
          })
        : null,
      ...caretSlots,
      portalTree
    )
  );
}
