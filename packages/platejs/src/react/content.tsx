import React, {
  createElement,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useId,
  useInsertionEffect,
  useMemo,
  useReducer,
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
import {
  getEditorReadOnlyState,
  setEditorReadOnly,
  setEditorViewing,
} from '../core/editor-create';
import { reviveEditorView } from '../core/scope';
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
import { EditorLock, syncViewAuthored, toAuthoredState } from './editor-root';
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

/** Scoped editable host mounted automatically by `<PlateView>` inside `<EditorRoot>`. */
export function EditorRootContentHost(props: PlateViewProps): ReactElement {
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
  const parentEd = useCoreOptionalEditor();
  const ctrl = useContext(EditorControllerContext);
  const rootCtx = useContext(EditorControllerRootContext);
  const meta = rootCtx?.meta;
  const ctxRo = useContext(EditorReadOnlyContext);
  const elRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragBridge | null>(null);
  const entryRef = useRef<EditorPresentationStandaloneEntry | null>(null);
  const [mountSeq, setMountSeq] = useState(0);
  const ro = Boolean(disabled || (readOnly ?? meta?.readOnly ?? ctxRo));
  const isPrimary = meta?.isPrimary ?? rootCtx?.primary ?? true;
  const isNested = Boolean(meta?.nested);
  const normParentRoot = normRoot(parentEd?.state.root);
  const contentRoot = root ?? rootCtx?.root ?? normParentRoot;
  const resolvedRoot = normRoot(contentRoot);
  const rootKey = resolvedRoot ?? 'main';
  const store = useEditorPresentation();
  const areaId = useId();
  const [hostGen, replaceHost] = useReducer((n: number) => n + 1, 0);
  const lastHost = useRef<{ dom: HTMLDivElement; gen: number } | null>(null);

  const auth = rootCtx?.authored;
  const initView = meta?.initialView ?? null;
  const source = meta?.source ?? parentEd;
  const createViewFn = meta?.createView;
  const areaEditor = useMemo(() => {
    if (isNested || !source || !createViewFn) return null;
    if (
      !hostGen &&
      initView &&
      initView === parentEd &&
      normParentRoot === resolvedRoot &&
      (!initialAreaOwner.has(initView) ||
        initialAreaOwner.get(initView) === areaId)
    ) {
      initialAreaOwner.set(initView, areaId);
      return initView;
    }
    return createViewFn(source, { authored: auth, root: rootKey });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Authored mode updates in place below.
  }, [
    areaId,
    auth?.authorId,
    auth?.mode,
    auth?.proposeOnly,
    createViewFn,
    hostGen,
    initView,
    isNested,
    normParentRoot,
    parentEd,
    resolvedRoot,
    rootKey,
    source,
  ]);
  const ownsView = Boolean(
    areaEditor && areaEditor !== parentEd && areaEditor !== initView
  );
  const prevAuth = useRef([
    auth,
    auth?.intent,
    auth?.preview,
    areaEditor,
  ] as const);
  useIsomorphicLayoutEffect(() => {
    const [pa, pi, pp, pv] = prevAuth.current;
    prevAuth.current = [auth, auth?.intent, auth?.preview, areaEditor];
    if (
      !ownsView ||
      !areaEditor ||
      pv !== areaEditor ||
      auth?.proposeOnly ||
      auth?.mode === 'propose-only' ||
      (pa === auth && pi === auth?.intent && pp === auth?.preview)
    ) {
      return;
    }
    syncViewAuthored(
      areaEditor,
      auth,
      toAuthoredState(auth?.intent, auth?.preview)
    );
  }, [areaEditor, auth, ownsView]);

  useInsertionEffect(() => {
    if (!areaEditor) return undefined;
    if (ownsView) reviveEditorView(areaEditor);
    getOrCreateDomRuntime(areaEditor).authored = auth;
    return areaEditor === initView
      ? () => {
          if (initialAreaOwner.get(areaEditor) === areaId) {
            initialAreaOwner.delete(areaEditor);
          }
        }
      : () => EDITOR_INTERNALS.get(areaEditor)?.retireView?.();
  }, [areaEditor, areaId, auth, initView, ownsView]);

  useIsomorphicLayoutEffect(() => {
    if (!areaEditor) return;
    const was = getEditorReadOnlyState(areaEditor);
    setEditorReadOnly(areaEditor, ro);
    if (ro || was) setEditorViewing(areaEditor, ro);
  }, [areaEditor, ro]);

  const editor = areaEditor ?? parentEd;
  const modelEd = editor ? unwrapModelEditor(editor) : null;
  bindEditorPresentation(areaEditor, store, true);
  useIsomorphicLayoutEffect(() => {
    if (isNested || !editor || !store || !elRef.current) return undefined;
    const reg = store.registerStandalone(editor, rootKey);
    entryRef.current = reg.entry;
    return () => {
      if (entryRef.current === reg.entry) entryRef.current = null;
      reg.unregister();
    };
  }, [editor, isNested, mountSeq, rootKey, store]);

  const ctrlEntry = useMemo(
    () =>
      ctrl && !isNested && editor
        ? { editor, mountedCount: 0, primary: isPrimary, usedAt: 0 }
        : null,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- isPrimary updates below
    [ctrl, editor, isNested]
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
      const eo = facet(editor, editOnlyFacet);
      const byPlugin = new Map<string, Readonly<Record<string, unknown>>>();
      for (const { pluginKey, render } of (
        activeKit ?? editor.state.plugins
      ).getFacet(reactRenderFacet)) {
        if (render?.useViewElementAttributes) hasViewAttrs = true;
        const ca = render?.contentAttributes;
        if (ca === null || (ro && isEditOnly(eo, pluginKey, 'render'))) {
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

  const getWidgetOwner = useCallback(
    (t?: EventTarget | null) =>
      resolvedRoot &&
      t instanceof Element &&
      t.closest('button,input,select,[role="application"]')
        ? (parentEd ?? undefined)
        : undefined,
    [parentEd, resolvedRoot]
  );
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
        onInteract: (t) =>
          entryRef.current &&
          store?.markStandaloneUsed(entryRef.current, !getWidgetOwner(t)),
      }),
    [ctrl, ctrlEntry, editor, getWidgetOwner, handlersRef, store]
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

  const lastDomRef = useRef<HTMLDivElement | null>(null);
  const handleMounted = useCallback(
    (handle: MountedEditorHandle | null) => {
      const prev = elRef.current ?? lastDomRef.current;
      const dom = (handle?.dom as HTMLDivElement | null) ?? null;
      if (dom) {
        lastDomRef.current = dom;
        if (areaEditor) {
          const prevH = lastHost.current;
          lastHost.current = { dom, gen: hostGen };
          if (prevH && prevH.gen === hostGen && prevH.dom !== dom) {
            if (initialAreaOwner.has(areaEditor)) {
              initialAreaOwner.set(areaEditor, null);
            }
            setEditorReadOnly(areaEditor, true);
            replaceHost();
          }
        }
      }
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
        for (const t of new Set([
          editor,
          modelEd,
          resolvedRoot === normParentRoot ? parentEd : null,
        ])) {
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
            const ov = dom ?? prev;
            if (ov && (!dom || rt.overlayOpen)) {
              syncAttr(ov, 'data-editor-overlay-open', dom ? 'true' : null);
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
      areaEditor,
      editor,
      handlersRef,
      hostGen,
      modelEd,
      normParentRoot,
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
            ...(ev.result || typeof ev.status === 'string'
              ? {
                  result: ev.result ?? {
                    ...(ev.reason !== undefined && { reason: ev.reason }),
                    status: ev.status,
                  },
                }
              : {}),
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
  if (editor && wrapAttrs && needsViewAttrs) node = wrapAttrs(editor, ro, node);
  if (areaEditor && activeKit) {
    const ws = collectPluginSlotComponents(areaEditor, 'wrapRoot');
    for (let i = ws.length - 1; i >= 0; i -= 1) {
      node = createElement(
        ws[i].component,
        { editableRef: elRef, key: ws[i].key },
        node
      );
    }
  }
  return wrapProviders(
    [
      [FollowCaretContext.Provider, false],
      areaEditor && [EditorContext.Provider, areaEditor],
      areaEditor && [EditableRefContext.Provider, elRef],
    ],
    createElement(
      React.Fragment,
      null,
      node,
      areaEditor &&
        areaEditor === initView &&
        meta &&
        createElement(EditorLock, { contentReadOnly: ro, meta })
    )
  );
}
