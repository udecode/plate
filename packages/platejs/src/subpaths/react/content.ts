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
  type Editor as CoreEditor,
  HistoryReplayPort,
  type Range,
} from '../../core';
import { editOnly as isEditOnly } from '../../core/edit-only';
import type { MountedEditorHandle } from '../../dom';
import {
  EditorReadOnlyContext,
  getLastFocusedModelEditor,
  type PlateViewProps,
  setLastFocusedModelEditor,
  useOptionalEditor as useCoreOptionalEditor,
} from '../../react';
import {
  type EditorPresentationStandaloneEntry,
  type EditorPresentationStore,
  FollowCaretContext,
  useEditorKit,
} from '../../react/context';
import type { EditableHistoryReplayEvent } from '../history/react/hooks';
import type { ViewAttributeHook } from './attributes';
import { bindContentEvents, type DragBridge } from './content-events';
import { findContentRuntime } from './content-runtime';
import {
  EditorControllerContext,
  EditorControllerRootContext,
} from './controller';
import {
  assignRef,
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
import { PlateView } from './plate-view';

/** Props for the editable EditorContent surface component. */
export interface EditorContentProps
  extends
    PlateViewProps,
    Omit<
      HTMLAttributes<HTMLDivElement>,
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
      | 'tabIndex'
    > {
  readonly autoComplete?: string;
  readonly autoFocusOnEditable?: boolean;
  readonly disableDefaultStyles?: boolean;
  readonly disabled?: boolean;
  readonly onBlur?: (event: any, context?: any) => any;
  readonly onCopy?: (
    event: React.ClipboardEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onCut?: (
    event: React.ClipboardEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDOMBeforeInput?: (event: InputEvent, context?: any) => any;
  readonly onDragEnd?: (
    event: React.DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDragLeave?: (
    event: React.DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDragOver?: (
    event: React.DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDragStart?: (
    event: React.DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDrop?: (
    event: React.DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onFocus?: (event: any, context?: any) => any;
  readonly onHistoryReplay?: (event: EditableHistoryReplayEvent) => void;
  readonly onInput?: (event: any, context?: any) => any;
  readonly onKeyDown?: (event: any, context?: any) => any;
  readonly onPaste?: (
    event: React.ClipboardEvent<HTMLDivElement>,
    context?: any
  ) => any;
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

const DEFAULT_EDITABLE_STYLE: CSSProperties =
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

const isPrimitive = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

const pickScroll = (
  _ed: CoreEditor | null,
  rt?: { explicitScrollElement: HTMLElement | null }
) => rt?.explicitScrollElement ?? null;

const normRoot = (r?: string) => (r === 'main' ? undefined : r);

interface AreaHostContext {
  readonly areaEditor: CoreEditor | null;
  readonly mountedElRef: React.RefObject<HTMLDivElement | null>;
  readonly onAreaHostMounted?: (dom: HTMLDivElement | null) => void;
  readonly presentationStore: EditorPresentationStore | null;
  readonly rootEditor?: CoreEditor | null;
  readonly standaloneEntryRef: React.RefObject<EditorPresentationStandaloneEntry | null>;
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
  const optionalEditor = useCoreOptionalEditor();
  const parentEditor = area?.rootEditor ?? optionalEditor;
  const controller = useContext(EditorControllerContext);
  const rootContext = useContext(EditorControllerRootContext);
  const meta = rootContext?.meta;
  const ctxReadOnly = useContext(EditorReadOnlyContext);
  const localMountedRef = useRef<HTMLDivElement | null>(null);
  const localStandaloneRef = useRef<EditorPresentationStandaloneEntry | null>(
    null
  );
  const mountedElRef = area?.mountedElRef ?? localMountedRef;
  const standaloneEntryRef = area?.standaloneEntryRef ?? localStandaloneRef;
  const presentationStore = area?.presentationStore ?? null;
  const dragBridgeRef = useRef<DragBridge | null>(null);
  const [mountSeq, setMountSeq] = useState(0);
  const effectiveReadOnly = Boolean(
    disabled || (readOnly ?? meta?.readOnly ?? ctxReadOnly)
  );
  const isPrimaryContent = meta?.isPrimary ?? rootContext?.primary ?? true;
  const isNestedContent = Boolean(meta?.nested);
  const normalizedParentRoot = normRoot(parentEditor?.read?.view?.root?.());
  const contentRoot = root ?? rootContext?.root ?? normalizedParentRoot;
  const resolvedContentRoot = normRoot(contentRoot);
  const editor = area?.areaEditor ?? parentEditor;

  const controllerTargetEditor = isNestedContent ? null : editor;
  const controllerEntry = useMemo(
    () =>
      controller && controllerTargetEditor
        ? controller.createRootEntry(controllerTargetEditor, isPrimaryContent)
        : null,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- isPrimaryContent updates are synced below without recreating the entry
    [controller, controllerTargetEditor]
  );

  useIsomorphicLayoutEffect(() => {
    if (!controller || !controllerEntry) return undefined;
    controller.attachRoot(controllerEntry);
    return () => controller.unregisterRoot(controllerEntry);
  }, [controller, controllerEntry]);

  useIsomorphicLayoutEffect(() => {
    if (controller && controllerEntry) {
      controller.setPrimary(controllerEntry, isPrimaryContent);
    }
  }, [controller, controllerEntry, isPrimaryContent]);

  const modelScrollEl = useDomRuntimeValue(
    editor ? unwrapModelEditor(editor) : null,
    pickScroll
  );
  const extScrollEl = useDomRuntimeValue(editor, pickScroll);
  const resolvedScrollContainer =
    scrollContainer ??
    modelScrollEl ??
    (extScrollEl && extScrollEl !== mountedElRef.current
      ? extScrollEl
      : undefined);

  const handlersRef = useLatestRef(props);

  const [mergedAttributes, mergedStyle, viewProps] = useMemo(() => {
    const out: Record<string, string | undefined> = {};
    const vp: Record<string, unknown> = {};
    let extraClass = '';
    let extraStyle: Record<string, unknown> | undefined;
    for (const item of editor?._runtimeContentAttributes ?? []) {
      const entry = editor?.kit.pluginsByKey.get(item.pluginKey);
      if (
        entry?.options.enabled === false ||
        (effectiveReadOnly && isEditOnly(entry, 'render')) ||
        (isObj(entry?.options.render) &&
          entry.options.render.contentAttributes === null)
      ) {
        continue;
      }
      for (const [k, v] of Object.entries(item.attributes)) {
        if (v == null || v === false) continue;
        if (k === 'className' && typeof v === 'string' && v) {
          extraClass = extraClass ? `${extraClass} ${v}` : v;
        } else if (k === 'style' && isObj(v) && !Array.isArray(v)) {
          extraStyle = Object.assign(extraStyle ?? {}, v);
        } else if (isPrimitive(v)) {
          out[k] = v === true ? '' : String(v);
        }
      }
    }
    for (const [k, v] of Object.entries(attributes ?? {})) {
      if (v !== undefined || k === 'aria-multiline') out[k] = v;
    }
    for (const [k, v] of Object.entries(rest)) {
      if (PLATE_VIEW_KEYS.has(k)) vp[k] = v;
      else if (k === 'aria-multiline' && v === undefined) out[k] = undefined;
      else if (
        isPrimitive(v) &&
        k !== 'children' &&
        k !== 'dangerouslySetInnerHTML'
      ) {
        out[k === 'readOnly' ? 'aria-readonly' : k] = String(v);
      }
    }
    out['data-readonly'] = effectiveReadOnly ? 'true' : undefined;
    if (extraClass) {
      vp.className =
        typeof vp.className === 'string' && vp.className
          ? `${extraClass} ${vp.className}`
          : extraClass;
    }
    const baseStyle = disableDefaultStyles ? undefined : DEFAULT_EDITABLE_STYLE;
    return [
      out,
      baseStyle || extraStyle || style
        ? { ...baseStyle, ...extraStyle, ...style }
        : style,
      vp,
    ] as const;
  }, [
    attributes,
    disableDefaultStyles,
    editor,
    effectiveReadOnly,
    rest,
    style,
  ]);

  const kit = useEditorKit(editor);
  const runtime = findContentRuntime(kit ?? undefined);
  const pointer = meta?.pointer ?? runtime?.pointer;
  const bindEvents = useCallback(
    (el: HTMLDivElement) =>
      bindContentEvents({
        controller,
        controllerEntry,
        dragBridgeRef,
        editor,
        el,
        handlersRef,
        parentEditor,
        pointer,
        presentationStore,
        resolvedContentRoot,
        standaloneEntryRef,
      }),
    [
      pointer,
      controller,
      controllerEntry,
      editor,
      handlersRef,
      parentEditor,
      presentationStore,
      resolvedContentRoot,
      standaloneEntryRef,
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
    if (mountedElRef.current && bound.current?.[0] !== bindEvents) {
      syncEvents(mountedElRef.current);
    }
  }, [bindEvents, mountedElRef, syncEvents]);

  const onAreaHostMounted = area?.onAreaHostMounted;
  const lastDomRef = useRef<HTMLDivElement | null>(null);
  const handleMounted = useCallback(
    (handle: MountedEditorHandle | null) => {
      const prevDom = mountedElRef.current ?? lastDomRef.current;
      const dom = (handle?.dom as HTMLDivElement | null) ?? null;
      if (dom) lastDomRef.current = dom;
      onAreaHostMounted?.(dom);
      mountedElRef.current = dom;
      syncEvents(dom);
      setMountSeq((seq) => seq + 1);
      assignRef(ref, dom);
      if (prevDom && prevDom !== dom) {
        NAV_CLEANUP_BY_ROOT.get(prevDom)?.();
        NAV_MOUNTS.delete(prevDom);
      }
      if (handle && editor) NAV_MOUNTS.set(handle.dom, { editor, handle });
      if (editor && resolvedContentRoot === normRoot(editor.read.view.root())) {
        const targets = new Set<CoreEditor>([
          editor,
          unwrapModelEditor(editor),
        ]);
        if (parentEditor && resolvedContentRoot === normalizedParentRoot) {
          targets.add(parentEditor);
        }
        const setDom = (
          rt: ReturnType<typeof getOrCreateDomRuntime>,
          el: HTMLDivElement | null
        ) => {
          rt.editableElement = el;
          rt.editableRef.current = el;
          rt.rootElement = el;
        };
        for (const t of targets) {
          const rt = getOrCreateDomRuntime(t);
          if (!dom) {
            if (rt.editableElement === prevDom) {
              prevDom?.removeAttribute('data-editor-overlay-open');
              if (
                prevDom &&
                rt.focused &&
                getLastFocusedModelEditor(prevDom.ownerDocument) ===
                  unwrapModelEditor(t)
              ) {
                setLastFocusedModelEditor(null, prevDom.ownerDocument);
              }
              setDom(rt, null);
              rt.scrollElement = null;
              rt.focused = false;
              rt.composing = false;
            }
          } else {
            setDom(rt, dom);
            if (rt.overlayOpen) {
              dom.setAttribute('data-editor-overlay-open', 'true');
            }
            const pick = (el: HTMLElement | null) =>
              el && el !== prevDom ? el : null;
            rt.scrollElement =
              scrollContainer ??
              pick(rt.explicitScrollElement) ??
              pick(rt.scrollElement) ??
              findScrollContainer(dom);
            if (isDomElementEditorFocused(dom)) rt.focused = true;
          }
          notifyDomRuntime(t);
        }
      }
      handlersRef.current.onMounted?.(handle);
    },
    [
      editor,
      handlersRef,
      mountedElRef,
      normalizedParentRoot,
      onAreaHostMounted,
      parentEditor,
      ref,
      resolvedContentRoot,
      scrollContainer,
      syncEvents,
    ]
  );

  const resolvedAutoFocus = Boolean(
    autoFocus ?? (autoFocusOnEditable && !effectiveReadOnly)
  );
  const lastFocusedAutoFocusRef = useRef(false);
  useEffect(() => {
    const el = mountedElRef.current;
    if (!resolvedAutoFocus) {
      lastFocusedAutoFocusRef.current = false;
      return;
    }
    if (!el || lastFocusedAutoFocusRef.current) return;
    lastFocusedAutoFocusRef.current = true;
    const active = el.ownerDocument.activeElement;
    if (active === el || (active && el.contains(active))) return;
    if (autoFocusOnEditable && editor && !effectiveReadOnly) {
      queueMicrotask(() => {
        if (mountedElRef.current !== el || editor.read.view.isReadOnly()) {
          return;
        }
        const end = editor.read.points.end([], resolvedContentRoot);
        if (end) editor.update.selection.set(end);
        el.focus({ preventScroll: true });
      });
    } else el.focus();
  }, [
    autoFocusOnEditable,
    editor,
    effectiveReadOnly,
    mountSeq,
    mountedElRef,
    resolvedAutoFocus,
    resolvedContentRoot,
  ]);

  const hasOnHistoryReplay = typeof onHistoryReplay === 'function';
  useEffect(() => {
    if (!editor || !hasOnHistoryReplay) return undefined;
    const p = editor.getPort(HistoryReplayPort) as
      | Record<string, ((fn: (ev: any) => void) => () => void) | undefined>
      | undefined;
    const sub = p?.subscribeReplayOutcome ?? p?.subscribeReplay ?? p?.onReplay;
    return typeof sub === 'function'
      ? sub((ev) => {
          const result =
            ev.result ??
            (typeof ev.status === 'string'
              ? {
                  ...(ev.reason !== undefined && { reason: ev.reason }),
                  status: ev.status,
                }
              : undefined);
          handlersRef.current.onHistoryReplay?.({
            direction: ev.direction,
            ...(result !== undefined && { result }),
          });
        })
      : editor.subscribeCommit((c) => {
          const o = c.meta?.origin;
          if (o === 'history:undo' || o === 'history:redo') {
            handlersRef.current.onHistoryReplay?.({
              direction: o === 'history:undo' ? 'undo' : 'redo',
              result: { status: 'applied' },
            });
          }
        });
  }, [editor, handlersRef, hasOnHistoryReplay]);

  const virtualizedOpts = isObj(virtualized)
    ? (virtualized as {
        readonly estimatedBlockSize?: number;
        readonly overscan?: number;
        readonly threshold?: number;
      })
    : undefined;

  const dragHandlers = useMemo(
    () => ({
      onDragLeave: (ev: React.DragEvent<HTMLDivElement>) =>
        dragBridgeRef.current?.(0, ev),
      onDragOver: (ev: React.DragEvent<HTMLDivElement>) =>
        dragBridgeRef.current?.(1, ev),
      onDrop: (ev: React.DragEvent<HTMLDivElement>) =>
        dragBridgeRef.current?.(2, ev),
    }),
    []
  );

  const registry = runtime?.registry;
  const contentStages = useMemo(
    () => (registry ? [registry, ...(stages ?? [])] : stages),
    [registry, stages]
  );
  let attributed: ReactNode = createElement(
    EditorReadOnlyContext.Provider,
    { value: effectiveReadOnly },
    createElement(PlateView, {
      ...viewProps,
      ...dragHandlers,
      attributes: disabled
        ? { ...mergedAttributes, 'aria-disabled': 'true' }
        : mergedAttributes,
      decorations: decorations ?? rootContext?.decorations,
      disableDefaultStyles,
      estimatedBlockSize: virtualizedOpts?.estimatedBlockSize,
      localReadOnly: Boolean(rootContext && !meta),
      onMounted: handleMounted,
      overscan: virtualizedOpts?.overscan,
      readOnly: effectiveReadOnly,
      renderPlaceholder,
      root: contentRoot,
      scrollContainer: resolvedScrollContainer,
      stages: contentStages,
      style: mergedStyle,
      unknownWidget: unknownWidget ?? rootContext?.unknownWidget,
      unknownWidgetAdapter: rootContext?.unknownWidgetAdapter,
      virtualize:
        virtualize ??
        (typeof virtualizedOpts?.threshold === 'number'
          ? (editor?.read.blockCount(contentRoot) ?? 0) >=
            virtualizedOpts.threshold
          : Boolean(virtualized)),
    })
  );

  const AttrLayer = runtime?.ViewAttributeLayer;
  if (editor && AttrLayer) {
    for (const entry of editor.kit.pluginsOrdered) {
      const render:
        | { useViewElementAttributes?: ViewAttributeHook }
        | undefined = entry.options.render ?? entry.handle.spec.render;
      if (render?.useViewElementAttributes) {
        attributed = createElement(
          AttrLayer,
          {
            disabled: effectiveReadOnly && isEditOnly(entry, 'render'),
            editor,
            hook: render.useViewElementAttributes,
            key: entry.key,
          },
          attributed
        );
      }
    }
  }
  return createElement(
    FollowCaretContext.Provider,
    { value: false },
    attributed
  );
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
