import React, {
  createElement,
  type CSSProperties,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  blockCount,
  type Editor as CoreEditor,
  editOnlyFacet,
  facet,
  HistoryReplayPort,
  type Range,
} from '../../core';
import { editOnly as isEditOnly } from '../../core/edit-only';
import type { MountedEditorHandle } from '../../dom';
import {
  EditorReadOnlyContext,
  getLastFocusedModelEditor,
  PlateView,
  type PlateViewProps,
  setLastFocusedModelEditor,
  useOptionalEditor as useCoreOptionalEditor,
} from '../../react';
import { FollowCaretContext, useEditorKit } from '../../react/context';
import { contentChromeAdapter } from '../../react/editable-chrome';
import type { EditableHistoryReplayEvent } from '../history/react/hooks';
import { bindContentEvents, type DragBridge } from './content-events';
import {
  EditorControllerContext,
  EditorControllerRootContext,
} from './controller';
import {
  assignRef,
  findContentRuntime,
  findScrollContainer,
  getOrCreateDomRuntime,
  isDomElementEditorFocused,
  isObj,
  NAV_CLEANUP_BY_ROOT,
  NAV_MOUNTS,
  notifyDomRuntime,
  unwrapModelEditor,
  useDomRuntimeValue,
  useIsomorphicLayoutEffect,
  useLatestRef,
} from './dom-state';
import type { RenderUnknownElementRenderer } from './elements';
import { reactRenderFacet } from './react-facets';
import { selectLastTextPoint } from './trailing-block';

type DivEvent<E> = (event: E, context?: any) => any;
type OmittedDivAttrs =
  | 'autoFocus'
  | 'className'
  | 'onBlur'
  | 'onClick'
  | 'onCopy'
  | 'onCut'
  | 'onDragEnd'
  | 'onDragLeave'
  | 'onDragOver'
  | 'onDragStart'
  | 'onDrop'
  | 'onFocus'
  | 'onInput'
  | 'onKeyDown'
  | 'onPaste'
  | 'spellCheck'
  | 'style'
  | 'tabIndex';

/** Props for the editable EditorContent surface component. */
export interface EditorContentProps
  extends
    PlateViewProps,
    Omit<HTMLAttributes<HTMLDivElement>, OmittedDivAttrs> {
  readonly autoComplete?: string;
  readonly autoFocusOnEditable?: boolean;
  readonly disableDefaultStyles?: boolean;
  readonly disabled?: boolean;
  readonly onBlur?: DivEvent<any>;
  readonly onCopy?: DivEvent<React.ClipboardEvent<HTMLDivElement>>;
  readonly onCut?: DivEvent<React.ClipboardEvent<HTMLDivElement>>;
  readonly onDOMBeforeInput?: DivEvent<InputEvent>;
  readonly onDragEnd?: DivEvent<React.DragEvent<HTMLDivElement>>;
  readonly onDragLeave?: DivEvent<React.DragEvent<HTMLDivElement>>;
  readonly onDragOver?: DivEvent<React.DragEvent<HTMLDivElement>>;
  readonly onDragStart?: DivEvent<React.DragEvent<HTMLDivElement>>;
  readonly onDrop?: DivEvent<React.DragEvent<HTMLDivElement>>;
  readonly onFocus?: DivEvent<any>;
  readonly onHistoryReplay?: (event: EditableHistoryReplayEvent) => void;
  readonly onInput?: DivEvent<any>;
  readonly onKeyDown?: DivEvent<any>;
  readonly onPaste?: DivEvent<React.ClipboardEvent<HTMLDivElement>>;
  readonly onPasteResult?: (result: {
    readonly diagnostics: readonly unknown[];
    readonly inserted: boolean;
  }) => void;
  readonly onPointerSelectionEnd?: (selection: Range) => void;
  readonly ref?: Ref<HTMLDivElement>;
  readonly renderPlaceholder?: (props: any) => ReactNode;
  readonly unknownWidget?: RenderUnknownElementRenderer;
  readonly virtualized?:
    | boolean
    | Readonly<{
        readonly estimatedBlockSize?: number;
        readonly overscan?: number;
        readonly [key: string]: unknown;
      }>;
}

const DEFAULT_STYLE: CSSProperties =
  /*#__PURE__*/
  Object.freeze({
    outline: 'none',
    overflowWrap: 'break-word',
    position: 'relative',
    whiteSpace: 'pre-wrap',
    wordWrap: 'break-word',
    zIndex: 0,
  });

const PLATE_VIEW_KEYS =
  /*#__PURE__*/
  new Set(
    'className decorations domSpec dragRuntime highlights inspect maxActivePortals nodeSelectionFocus onPasteResult onSemanticClick peerViews placeholder root spellCheck toroidal viewportHeightPx widgets'.split(
      ' '
    )
  );

const isPrim = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
const pickScroll = (
  _ed: CoreEditor | null,
  rt?: { explicitScrollElement: HTMLElement | null }
) => rt?.explicitScrollElement ?? null;
const normRoot = (r?: string) => (r === 'main' ? undefined : r);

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
  readonly props: EditorContentProps;
}): ReactElement {
  const {
    attributes,
    autoFocus,
    autoFocusOnEditable,
    decorations,
    disableDefaultStyles,
    disabled,
    onHistoryReplay,
    readOnly,
    ref,
    renderPlaceholder,
    root,
    scrollContainer,
    stages,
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
  const editor = isAreaOverride ? optEd : (area?.areaEditor ?? parentEd);
  const modelEd = editor ? unwrapModelEditor(editor) : null;

  const ctrlTarget = meta?.nested ? null : editor;
  const ctrlEntry = useMemo(
    () =>
      ctrl && ctrlTarget ? ctrl.createRootEntry(ctrlTarget, isPrimary) : null,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- isPrimary updates below
    [ctrl, ctrlTarget]
  );
  useIsomorphicLayoutEffect(() => {
    if (!ctrl || !ctrlEntry) return undefined;
    ctrl.attachRoot(ctrlEntry);
    return () => ctrl.unregisterRoot(ctrlEntry);
  }, [ctrl, ctrlEntry]);
  useIsomorphicLayoutEffect(() => {
    if (ctrl && ctrlEntry) ctrl.setPrimary(ctrlEntry, isPrimary);
  }, [ctrl, ctrlEntry, isPrimary]);

  const modelScroll = useDomRuntimeValue(modelEd, pickScroll);
  const extScroll = useDomRuntimeValue(editor, pickScroll);
  const resolvedScroll =
    scrollContainer ??
    modelScroll ??
    (extScroll && extScroll !== elRef.current ? extScroll : undefined);

  const handlersRef = useLatestRef(props);

  const [mergedAttrs, mergedStyle, viewProps] = useMemo(() => {
    const out: Record<string, string | undefined> = {};
    const vp: Record<string, unknown> = {};
    let cls = '';
    let st: Record<string, unknown> | undefined;
    if (editor) {
      const editOnlyMap = facet(editor, editOnlyFacet);
      for (const entry of facet(editor, reactRenderFacet)) {
        const contentAttrs = entry.render?.contentAttributes;
        if (
          !isObj(contentAttrs) ||
          (ro && isEditOnly(editOnlyMap, entry.pluginKey, 'render'))
        ) {
          continue;
        }
        for (const [k, v] of Object.entries(contentAttrs)) {
          if (v == null || v === false) continue;
          if (k === 'className' && typeof v === 'string' && v) {
            cls = cls ? `${cls} ${v}` : v;
          } else if (k === 'style' && isObj(v) && !Array.isArray(v)) {
            st = Object.assign(st ?? {}, v);
          } else if (isPrim(v)) out[k] = v === true ? '' : String(v);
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
    out['data-readonly'] = ro ? 'true' : undefined;
    if (disabled) out['aria-disabled'] = 'true';
    if (cls) {
      vp.className =
        typeof vp.className === 'string' && vp.className
          ? `${cls} ${vp.className}`
          : cls;
    }
    const base = disableDefaultStyles ? undefined : DEFAULT_STYLE;
    return [
      out,
      base || st || style ? { ...base, ...st, ...style } : style,
      vp,
    ] as const;
  }, [attributes, disableDefaultStyles, disabled, editor, ro, rest, style]);

  const runtime = findContentRuntime(useEditorKit(editor) ?? undefined);
  const pointer = meta?.pointer;
  const getWidgetOwner = area?.getWidgetOwner;
  const onInteract = area?.onInteract;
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
        onInteract,
        pointer,
      }),
    [ctrl, ctrlEntry, editor, getWidgetOwner, handlersRef, onInteract, pointer]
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
        const targets = new Set<CoreEditor>([editor]);
        if (modelEd) targets.add(modelEd);
        if (parentEd && resolvedRoot === normParentRoot) targets.add(parentEd);
        if (areaEditorForRuntime) targets.add(areaEditorForRuntime);
        for (const t of targets) {
          const rt = getOrCreateDomRuntime(t);
          if (!dom) {
            if (rt.editableElement === prev) {
              prev?.removeAttribute('data-editor-overlay-open');
              if (
                prev &&
                rt.focused &&
                getLastFocusedModelEditor(prev.ownerDocument) ===
                  unwrapModelEditor(t)
              ) {
                setLastFocusedModelEditor(null, prev.ownerDocument);
              }
              Object.assign(rt, {
                composing: false,
                editableElement: null,
                focused: false,
                rootElement: null,
                scrollElement: null,
              });
              rt.editableRef.current = null;
            }
          } else {
            const pick = (x: HTMLElement | null) =>
              x && x !== prev ? x : null;
            Object.assign(rt, {
              editableElement: dom,
              rootElement: dom,
              scrollElement:
                scrollContainer ??
                pick(rt.explicitScrollElement) ??
                pick(rt.scrollElement) ??
                findScrollContainer(dom),
            });
            rt.editableRef.current = dom;
            if (rt.overlayOpen) {
              dom.setAttribute('data-editor-overlay-open', 'true');
            }
            if (isDomElementEditorFocused(dom)) rt.focused = true;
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

  const wantFocus = Boolean(autoFocus ?? (autoFocusOnEditable && !ro));
  const autoFocusedRef = useRef(false);
  useEffect(() => {
    const el = elRef.current;
    if (!wantFocus) {
      autoFocusedRef.current = false;
      return;
    }
    if (!el || autoFocusedRef.current) return;
    autoFocusedRef.current = true;
    const a = el.ownerDocument.activeElement;
    if (a === el || (a && el.contains(a))) return;
    if (autoFocusOnEditable && editor && !ro) {
      queueMicrotask(() => {
        if (elRef.current !== el || editor.state.readOnly) return;
        selectLastTextPoint(editor, resolvedRoot);
        el.focus({ preventScroll: true });
      });
    } else el.focus();
  }, [
    autoFocusOnEditable,
    editor,
    elRef,
    mountSeq,
    resolvedRoot,
    ro,
    wantFocus,
  ]);

  const hasReplay = typeof onHistoryReplay === 'function';
  useEffect(() => {
    if (!editor || !hasReplay) return undefined;
    const sub = (
      editor.getPort(HistoryReplayPort) as
        | { subscribeReplayOutcome?: (fn: (ev: any) => void) => () => void }
        | undefined
    )?.subscribeReplayOutcome;
    return typeof sub === 'function'
      ? sub((ev) => {
          const res =
            ev.result ??
            (typeof ev.status === 'string'
              ? {
                  ...(ev.reason !== undefined && { reason: ev.reason }),
                  status: ev.status,
                }
              : undefined);
          handlersRef.current.onHistoryReplay?.({
            direction: ev.direction,
            ...(res !== undefined && { result: res }),
          });
        })
      : editor.subscribeCommit((c) => {
          const o = c.meta?.origin;
          if (o === 'history:undo' || o === 'history:redo') {
            handlersRef.current.onHistoryReplay?.({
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
  const registry = runtime?.registry;
  const contentStages = useMemo(
    () => (registry ? [registry, ...(stages ?? [])] : stages),
    [registry, stages]
  );

  let node: ReactNode = createElement(
    EditorReadOnlyContext.Provider,
    { value: ro },
    createElement(PlateView, {
      ...viewProps,
      ...dragHandlers,
      attributes: mergedAttrs,
      decorations: decorations ?? rootCtx?.decorations,
      disableDefaultStyles,
      editableChrome: contentChromeAdapter,
      estimatedBlockSize: vOpts?.estimatedBlockSize,
      localReadOnly: Boolean(rootCtx && !meta),
      onMounted: handleMounted,
      overscan: vOpts?.overscan,
      readOnly: ro,
      renderPlaceholder,
      root: contentRoot,
      scrollContainer: resolvedScroll,
      stages: contentStages,
      style: mergedStyle,
      unknownWidget: unknownWidget ?? rootCtx?.unknownWidget,
      unknownWidgetAdapter: rootCtx?.unknownWidgetAdapter,
      virtualize:
        virtualize ??
        (typeof vOpts?.threshold === 'number'
          ? ((editor ? blockCount(editor, contentRoot) : undefined) ?? 0) >=
            vOpts.threshold
          : Boolean(virtualized)),
    })
  );

  if (editor && runtime?.wrapAttributes) {
    node = runtime.wrapAttributes(editor, ro, node);
  }
  return createElement(FollowCaretContext.Provider, { value: false }, node);
}

/** Renders the contenteditable document surface bound to the active Plate editor. */
export function EditorContent(props: EditorContentProps): ReactElement {
  const Host = useContext(EditorControllerRootContext)?.meta?.ContentHost;
  return Host
    ? createElement(Host, {
        props,
        renderContent: (area) =>
          createElement(EditorContentSurface, { area, props }),
      })
    : createElement(EditorContentSurface, { props });
}
