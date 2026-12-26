import React, {
  createElement,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  childrenGet,
  type Editor as CoreEditor,
  editOnlyFacet,
  facet,
  HistoryReplayPort,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { editOnly as isEditOnly } from '../core/edit-only';
import type { MountedEditorHandle } from '../dom';
import { isEditableFocusedElement } from '../dom/editing-host';
import {
  bindEditorPresentation,
  collectPluginSlotComponents,
  EditableRefContext,
  EditorContext,
  type EditorPresentationStandaloneEntry,
  FollowCaretContext,
  useEditorKit,
  useEditorPresentation,
  useOptionalEditor as useCoreOptionalEditor,
} from './context';
import {
  EditorControllerContext,
  EditorControllerRootContext,
  initialAreaOwner,
} from './controller';
import {
  assignRef,
  findScrollContainer,
  getEditorBinding,
  getOrCreateDomRuntime,
  isObj,
  NAV_CLEANUP_BY_ROOT,
  NAV_MOUNTS,
  notifyDomRuntime,
  unwrapModelEditor,
  useDomRuntimeValue,
  useIsomorphicLayoutEffect,
  useLatestRef,
  viewAttributeWrappers,
} from './dom-state';
import { contentChromeAdapter } from './editable-chrome';
import { bindContentEvents, type DragBridge } from './events';
import { PlateViewCore } from './plate-view';
import {
  type ContentHistoryReplayEvent,
  EditorReadOnlyContext,
  getLastFocusedModelEditor,
  normalizeRoot as normRoot,
  type PlateViewProps,
  setLastFocusedModelEditor,
  syncAttr,
} from './plate-view-shared';
import { reactRenderFacet } from './react-facets';
import { selectLastTextPoint } from './trailing-block';
import { wrapProviders } from './widget-portals';

const PLATE_VIEW_KEYS =
  /*#__PURE__*/
  new Set(
    'className domSpec dragRuntime highlights inspect maxActivePortals nodeSelectionFocus onPasteResult onSemanticClick peerViews placeholder spellCheck toroidal viewportHeightPx widgets'.split(
      ' '
    )
  );

const isPrim = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
const pickScroll = (
  _ed: CoreEditor | null,
  rt?: { explicitScrollElement: HTMLElement | null }
) => rt?.explicitScrollElement ?? null;

interface AreaHostContext {
  readonly areaEditor: CoreEditor | null;
  readonly getWidgetOwner?: (
    target?: EventTarget | null
  ) => CoreEditor | undefined;
  readonly mountedElRef: React.RefObject<HTMLDivElement | null>;
  readonly onAreaHostMounted?: (dom: HTMLDivElement | null) => void;
  readonly onInteract?: (target?: EventTarget | null) => void;
  readonly rootEditor?: CoreEditor | null;
}

function EditorContentSurface({
  area,
  props,
}: {
  readonly area?: AreaHostContext;
  readonly props: PlateViewProps;
}): ReactElement {
  const {
    attributes,
    autoFocus,
    autoFocusOnEditable,
    decorations,
    disableDefaultStyles,
    disabled,
    features,
    onHistoryReplay,
    readOnly,
    ref,
    renderPlaceholder,
    root,
    scrollContainer,
    style,
    unknownWidget,
    virtualize,
    virtualized,
    ...rest
  } = props;
  const optEd = useCoreOptionalEditor();
  const isAreaOverride = Boolean(
    optEd && area?.areaEditor && optEd !== area.areaEditor
  );
  const parentEd = isAreaOverride ? optEd : (area?.rootEditor ?? optEd);
  const ctrl = useContext(EditorControllerContext);
  const rootCtx = useContext(EditorControllerRootContext);
  const meta = rootCtx?.meta;
  const ctxRo = useContext(EditorReadOnlyContext);
  const localElRef = useRef<HTMLDivElement | null>(null);
  const elRef = area?.mountedElRef ?? localElRef;
  const dragRef = useRef<DragBridge | null>(null);
  const [mountSeq, setMountSeq] = useState(0);
  const ro = Boolean(disabled || (readOnly ?? meta?.readOnly ?? ctxRo));
  const isPrimary = meta?.isPrimary ?? rootCtx?.primary ?? true;
  const normParentRoot = normRoot(parentEd?.state.root);
  const contentRoot = root ?? rootCtx?.root ?? normParentRoot;
  const resolvedRoot = normRoot(contentRoot);
  const store = useEditorPresentation();
  const areaId = useId();
  const leanEntryRef = useRef<EditorPresentationStandaloneEntry | null>(null);
  const leanMeta =
    !area && meta && !meta.ContentHost && !meta.nested ? meta : null;
  const initView = leanMeta?.initialView ?? null;
  const rootKey = resolvedRoot ?? 'main';
  const auth = rootCtx?.authored;
  const [secView, setSecView] = useState<readonly [string, CoreEditor] | null>(
    null
  );
  const canInit = () =>
    Boolean(
      initView &&
      initView === parentEd &&
      normParentRoot === resolvedRoot &&
      (!initialAreaOwner.has(initView) ||
        initialAreaOwner.get(initView) === areaId)
    );
  const leanAreaEditor = leanMeta
    ? ((secView?.[0] === rootKey ? secView[1] : null) ??
      (canInit() ? initView : null))
    : null;
  useIsomorphicLayoutEffect(() => {
    const src = leanMeta?.source ?? parentEd;
    if (!leanMeta || !src) return undefined;
    if (canInit() && initView) {
      initialAreaOwner.set(initView, areaId);
      return () => {
        if (initialAreaOwner.get(initView) === areaId) {
          initialAreaOwner.delete(initView);
        }
      };
    }
    const next = leanMeta.createView(src, { authored: auth, root: rootKey });
    bindEditorPresentation(next, store, true);
    setSecView([rootKey, next]);
    return () => EDITOR_INTERNALS.get(next)?.retireView?.();
  }, [
    areaId,
    auth,
    initView,
    leanMeta,
    normParentRoot,
    parentEd,
    resolvedRoot,
    rootKey,
    store,
  ]);
  const editor = isAreaOverride
    ? optEd
    : (area?.areaEditor ?? leanAreaEditor ?? parentEd);
  const modelEd = editor ? unwrapModelEditor(editor) : null;
  useIsomorphicLayoutEffect(() => {
    if (!leanMeta || !editor || !store || !elRef.current) return undefined;
    const reg = store.registerStandalone(editor, rootKey);
    leanEntryRef.current = reg.entry;
    return () => {
      if (leanEntryRef.current === reg.entry) leanEntryRef.current = null;
      reg.unregister();
    };
  }, [editor, leanMeta, mountSeq, rootKey, store]);

  const ctrlTarget = meta?.nested ? null : editor;
  const ctrlEntry = useMemo(
    () =>
      ctrl && ctrlTarget
        ? { editor: ctrlTarget, mountedCount: 0, primary: isPrimary, usedAt: 0 }
        : null,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- isPrimary updates below
    [ctrl, ctrlTarget]
  );
  useIsomorphicLayoutEffect(
    () => (ctrlEntry ? ctrl?.attachRoot(ctrlEntry) : undefined),
    [ctrl, ctrlEntry]
  );
  useIsomorphicLayoutEffect(() => {
    if (ctrlEntry) ctrl?.setPrimary(ctrlEntry, isPrimary);
  }, [ctrl, ctrlEntry, isPrimary]);

  const modelScroll = useDomRuntimeValue(modelEd, pickScroll);
  const extScroll = useDomRuntimeValue(editor, pickScroll);
  const resolvedScroll =
    scrollContainer ??
    modelScroll ??
    (extScroll && extScroll !== elRef.current ? extScroll : undefined);

  const handlersRef = useLatestRef(props);

  const activeKit = useEditorKit(editor) ?? undefined;
  const [mergedAttrs, mergedStyle, viewProps, needsViewAttrs] = useMemo(() => {
    const out: Record<string, string | undefined> = {};
    const vp: Record<string, unknown> = {};
    let cls = '';
    let st: Record<string, unknown> | undefined;
    let hasViewAttrs = false;
    if (editor) {
      const editOnlyMap = facet(editor, editOnlyFacet);
      const byPlugin = new Map<string, Readonly<Record<string, unknown>>>();
      for (const { pluginKey, render } of (
        activeKit ?? editor.state.plugins
      ).getFacet(reactRenderFacet)) {
        if (render?.useViewElementAttributes) hasViewAttrs = true;
        const ca = render?.contentAttributes;
        if (
          ca === null ||
          (ro && isEditOnly(editOnlyMap, pluginKey, 'render'))
        ) {
          byPlugin.delete(pluginKey);
        } else if (isObj(ca)) byPlugin.set(pluginKey, ca);
      }
      for (const ca of byPlugin.values()) {
        for (const [k, v] of Object.entries(ca)) {
          if (v == null || v === false) continue;
          if (k === 'className' && typeof v === 'string' && v) {
            cls = cls ? `${cls} ${v}` : v;
          } else if (k === 'style' && isObj(v)) st = Object.assign(st ?? {}, v);
          else if (isPrim(v)) out[k] = v === true ? '' : String(v);
        }
      }
    }
    for (const [k, v] of Object.entries(attributes ?? {})) {
      if (v !== undefined || k === 'aria-multiline') out[k] = v;
    }
    for (const [k, v] of Object.entries(rest)) {
      if (PLATE_VIEW_KEYS.has(k)) vp[k] = v;
      else if (k === 'aria-multiline' && v === undefined) out[k] = undefined;
      else if (isPrim(v) && k !== 'children') out[k] = String(v);
    }
    if (cls) {
      vp.className =
        typeof vp.className === 'string' && vp.className
          ? `${cls} ${vp.className}`
          : cls;
    }
    return [out, st ? { ...st, ...style } : style, vp, hasViewAttrs] as const;
  }, [activeKit, attributes, editor, ro, rest, style]);

  const pointer = meta?.pointer;
  const getWidgetOwner = area?.getWidgetOwner;
  const bindEvents = useCallback(
    (el: HTMLDivElement) =>
      bindContentEvents({
        controller: ctrl,
        controllerEntry: ctrlEntry,
        dragBridgeRef: dragRef,
        editor,
        el,
        getWidgetOwner,
        handlersRef,
        onInteract:
          area?.onInteract ??
          (leanMeta
            ? () =>
                leanEntryRef.current &&
                store?.markStandaloneUsed(leanEntryRef.current)
            : undefined),
        pointer,
      }),
    [
      area?.onInteract,
      ctrl,
      ctrlEntry,
      editor,
      getWidgetOwner,
      handlersRef,
      leanMeta,
      pointer,
      store,
    ]
  );

  const bound = useRef<readonly [typeof bindEvents, () => void] | null>(null);
  const syncEvents = useCallback(
    (el: HTMLDivElement | null) => {
      bound.current?.[1]();
      bound.current = el ? [bindEvents, bindEvents(el)] : null;
    },
    [bindEvents]
  );
  useIsomorphicLayoutEffect(() => {
    if (elRef.current && bound.current?.[0] !== bindEvents) {
      syncEvents(elRef.current);
    }
  });

  const onAreaHostMounted = isAreaOverride
    ? undefined
    : area?.onAreaHostMounted;
  const areaEditorForRuntime = isAreaOverride ? area?.areaEditor : null;
  const lastDomRef = useRef<HTMLDivElement | null>(null);
  const handleMounted = useCallback(
    (handle: MountedEditorHandle | null) => {
      const prev = elRef.current ?? lastDomRef.current;
      const dom = (handle?.dom as HTMLDivElement | null) ?? null;
      if (dom) lastDomRef.current = dom;
      onAreaHostMounted?.(dom);
      elRef.current = dom;
      syncEvents(dom);
      setMountSeq((s) => s + 1);
      assignRef(ref, dom);
      if (prev && prev !== dom) {
        NAV_CLEANUP_BY_ROOT.get(prev)?.();
        NAV_MOUNTS.delete(prev);
      }
      if (handle && editor) NAV_MOUNTS.set(handle.dom, { editor, handle });
      if (editor && resolvedRoot === normRoot(editor.state.root)) {
        const targets = [
          editor,
          modelEd,
          resolvedRoot === normParentRoot ? parentEd : null,
          areaEditorForRuntime,
        ];
        for (const t of new Set(targets)) {
          if (!t) continue;
          const rt = getOrCreateDomRuntime(t);
          if (dom || rt.editableElement === prev) {
            if (dom) {
              if (isEditableFocusedElement(dom)) rt.focused = true;
            } else {
              if (
                prev &&
                rt.focused &&
                getLastFocusedModelEditor(prev.ownerDocument) ===
                  unwrapModelEditor(t)
              ) {
                setLastFocusedModelEditor(null, prev.ownerDocument);
              }
              rt.composing = false;
              rt.focused = false;
            }
            const overlayTarget = dom ?? prev;
            if (overlayTarget && (!dom || rt.overlayOpen)) {
              syncAttr(
                overlayTarget,
                'data-editor-overlay-open',
                dom ? 'true' : null
              );
            }
            rt.editableElement = dom;
            rt.rootElement = dom;
            rt.editableRef.current = dom;
            rt.scrollElement = dom
              ? (scrollContainer ??
                (rt.explicitScrollElement !== prev
                  ? rt.explicitScrollElement
                  : null) ??
                (rt.scrollElement !== prev ? rt.scrollElement : null) ??
                findScrollContainer(dom))
              : null;
          }
          notifyDomRuntime(t);
        }
      }
      handlersRef.current.onMounted?.(handle);
    },
    [
      areaEditorForRuntime,
      editor,
      elRef,
      handlersRef,
      modelEd,
      normParentRoot,
      onAreaHostMounted,
      parentEd,
      ref,
      resolvedRoot,
      scrollContainer,
      syncEvents,
    ]
  );

  const autoFocusCb = useCallback(() => {
    if (editor) selectLastTextPoint(editor, resolvedRoot);
  }, [editor, resolvedRoot]);

  const hasReplay = typeof onHistoryReplay === 'function';
  useIsomorphicLayoutEffect(() => {
    if (!editor || !hasReplay) return undefined;
    const emit = (ev: ContentHistoryReplayEvent) =>
      handlersRef.current.onHistoryReplay?.(ev);
    const sub = (editor.getPort(HistoryReplayPort) as any)
      ?.subscribeReplayOutcome as
      | ((fn: (ev: any) => void) => () => void)
      | undefined;
    return sub
      ? sub((ev) =>
          emit({
            direction: ev.direction,
            ...(ev.result
              ? { result: ev.result }
              : typeof ev.status === 'string' && {
                  result: {
                    ...(ev.reason !== undefined && { reason: ev.reason }),
                    status: ev.status,
                  },
                }),
          })
        )
      : editor.subscribeCommit((c) => {
          const o = c.meta?.origin;
          if (o === 'history:undo' || o === 'history:redo') {
            emit({
              direction: o.slice(8) as 'redo' | 'undo',
              result: { status: 'applied' },
            });
          }
        });
  }, [editor, handlersRef, hasReplay]);

  const vOpts = isObj(virtualized)
    ? (virtualized as {
        readonly estimatedBlockSize?: number;
        readonly overscan?: number;
        readonly threshold?: number;
      })
    : undefined;
  const dragHandlers = useMemo(
    () => ({
      onDragLeave: (ev: React.DragEvent<HTMLDivElement>) =>
        dragRef.current?.(0, ev),
      onDragOver: (ev: React.DragEvent<HTMLDivElement>) =>
        dragRef.current?.(1, ev),
      onDrop: (ev: React.DragEvent<HTMLDivElement>) => dragRef.current?.(2, ev),
    }),
    []
  );

  let node: ReactNode = createElement(
    EditorReadOnlyContext.Provider,
    { value: ro },
    createElement(PlateViewCore, {
      ...viewProps,
      ...dragHandlers,
      attributes: mergedAttrs,
      autoFocus,
      autoFocusOnEditable,
      decorations: decorations ?? rootCtx?.decorations,
      disableDefaultStyles,
      disabled,
      editableChrome: contentChromeAdapter,
      estimatedBlockSize: vOpts?.estimatedBlockSize,
      features,
      localReadOnly: Boolean(rootCtx && !meta),
      onAutoFocusEditable: autoFocusCb,
      onMounted: handleMounted,
      overscan: vOpts?.overscan,
      readOnly: ro,
      renderPlaceholder,
      root: contentRoot,
      scrollContainer: resolvedScroll,
      style: mergedStyle,
      unknownWidget: unknownWidget ?? rootCtx?.unknownWidget,
      unknownWidgetAdapter: rootCtx?.unknownWidgetAdapter,
      virtualize:
        virtualize ??
        (typeof vOpts?.threshold === 'number'
          ? (editor ? childrenGet(editor, contentRoot).length : 0) >=
            vOpts.threshold
          : Boolean(virtualized)),
    })
  );

  const wrapAttrs = getEditorBinding(viewAttributeWrappers, editor);
  if (editor && wrapAttrs && needsViewAttrs) {
    node = wrapAttrs(editor, ro, node);
  }
  let contentNode: ReactNode = node;
  const wrapEd = area?.areaEditor ?? leanAreaEditor;
  if (wrapEd && activeKit) {
    const wrappers = collectPluginSlotComponents(wrapEd, 'wrapRoot');
    for (let i = wrappers.length - 1; i >= 0; i -= 1) {
      const { component: Wrapper, key } = wrappers[i];
      contentNode = createElement(
        Wrapper,
        { editableRef: elRef, key },
        contentNode
      );
    }
  }
  return leanMeta && !isAreaOverride && !leanAreaEditor
    ? (null as unknown as ReactElement)
    : wrapProviders(
        [
          [FollowCaretContext.Provider, false],
          leanAreaEditor && [EditorContext.Provider, leanAreaEditor],
          leanAreaEditor && [EditableRefContext.Provider, elRef],
        ],
        contentNode
      );
}

/** Scoped editable host mounted automatically by `<PlateView>` inside `<EditorRoot>`. */
export function EditorRootContentHost(props: PlateViewProps): ReactElement {
  const Host = useContext(EditorControllerRootContext)?.meta?.ContentHost;
  return Host
    ? createElement(Host, {
        props,
        renderContent: (area) =>
          createElement(EditorContentSurface, { area, props }),
      })
    : createElement(EditorContentSurface, { props });
}
