import {
  type HTMLAttributes,
  type Ref,
  type ReactNode,
  type CSSProperties,
  type ReactElement,
  type DragEvent,
  type ClipboardEvent,
  useContext,
  useId,
  useInsertionEffect,
  useReducer,
  useRef,
  useState,
  useMemo,
  useCallback,
  useEffect,
  createElement,
} from 'react';

import {
  type Range,
  type Editor as CoreEditor,
  HistoryReplayPort,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { editOnly as isEditOnly } from '../../core/edit-only';
import type { MountedEditorHandle } from '../../dom';
import { syncAttr } from '../../dom/dom-tree';
import {
  type PlateViewProps,
  useOptionalEditor as useCoreOptionalEditor,
  EditorReadOnlyContext,
  getLastFocusedModelEditor,
  setLastFocusedModelEditor,
  Plate,
} from '../../react';
import {
  useEditorKit,
  useEditorPresentation,
  type EditorPresentationStandaloneEntry,
  bindEditorPresentation,
  FollowCaretContext,
} from '../../react/context';
import { setEditorViewAuthored } from '../../view/authored-state';
import type { EditableHistoryReplayEvent } from '../history/react/hooks';
import {
  NAV_FEEDBACK_BY_ROOT,
  restoreNavigationFeedback,
  NAV_MOUNTS,
} from '../navigation/react/feedback';
import {
  getEditorReadOnlyState,
  setEditorReadOnly,
  setEditorViewing,
} from '../root/base';
import { type ViewAttributeHook, ViewAttributeLayer } from './attributes';
import {
  bindContentEvents,
  proxyEvent,
  type DragBridge,
} from './content-events';
import { findContentRuntime } from './content-runtime';
import {
  EditorControllerContext,
  EditorControllerRootContext,
  EditorUnknownElementContext,
  EditorDecorationsContext,
  EditorAuthoredContext,
  initialAreaOwner,
} from './controller';
import {
  useIsomorphicLayoutEffect,
  useDomRuntimeValue,
  unwrapModelEditor,
  useLatestRef,
  isObj,
  assignRef,
  getOrCreateDomRuntime,
  findScrollContainer,
  isDomElementEditorFocused,
  notifyDomRuntime,
  UNITLESS_CSS,
} from './dom-state';
import type { RenderUnknownElementRenderer } from './elements';
import { EditorLock } from './lock';
import { EditorOverlayAttributeEffect } from './overlay';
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
    event: ClipboardEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onCut?: (
    event: ClipboardEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDOMBeforeInput?: (event: InputEvent, context?: any) => any;
  readonly onDragEnd?: (event: DragEvent<HTMLDivElement>, context?: any) => any;
  readonly onDragLeave?: (
    event: DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDragOver?: (
    event: DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDragStart?: (
    event: DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDrop?: (event: DragEvent<HTMLDivElement>, context?: any) => any;
  readonly onFocus?: (event: any, context?: any) => any;
  readonly onHistoryReplay?: (event: EditableHistoryReplayEvent) => void;
  readonly onInput?: (event: any, context?: any) => any;
  readonly onKeyDown?: (event: any, context?: any) => any;
  readonly onPaste?: (
    event: ClipboardEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onPointerSelectionEnd?: (selection: Range) => void;
  readonly onPasteResult?: (result: {
    readonly diagnostics: readonly unknown[];
    readonly inserted: boolean;
  }) => void;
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

const DEFAULT_EDITABLE_STYLE: CSSProperties = Object.freeze({
  outline: 'none',
  overflowWrap: 'break-word',
  position: 'relative',
  whiteSpace: 'pre-wrap',
  wordWrap: 'break-word',
  zIndex: 0,
});

const PLATE_VIEW_KEYS = new Set(
  'className decorations domSpec dragRuntime highlights inspect maxActivePortals nodeSelectionFocus onPasteResult onSemanticClick peerViews placeholder root spellCheck toroidal viewportHeightPx widgets'.split(
    ' '
  )
);

const normalizeRoot = (r?: string) => (r === 'main' ? undefined : r);

const isAttrValue = (v: unknown): v is string | number | boolean =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

const readExplicitScroll = (
  _ed: CoreEditor | null,
  rt?: { readonly explicitScrollElement: HTMLElement | null }
) => rt?.explicitScrollElement ?? null;

/** Renders the contenteditable document surface bound to the active Plate editor. */
export function EditorContent({
  attributes,
  autoComplete,
  autoFocus,
  autoFocusOnEditable,
  decorations,
  disableDefaultStyles,
  disabled,
  onBlur,
  onCopy,
  onCut,
  onDOMBeforeInput,
  onDragEnd,
  onDragLeave,
  onDragOver,
  onDragStart,
  onDrop,
  onFocus,
  onHistoryReplay,
  onInput,
  onInputCapture,
  onKeyDown,
  onKeyDownCapture,
  onMounted,
  onPaste,
  onPointerSelectionEnd,
  readOnly,
  ref,
  renderPlaceholder,
  unknownWidget,
  root,
  scrollContainer,
  stages,
  style,
  virtualize,
  virtualized,
  ...rest
}: EditorContentProps): ReactElement {
  const parentEditor = useCoreOptionalEditor();
  const presentationStore = useEditorPresentation();
  const controller = useContext(EditorControllerContext);
  const controllerRootMeta = useContext(EditorControllerRootContext);
  const ctxReadOnly = useContext(EditorReadOnlyContext);
  const ctxUnknownWidget = useContext(EditorUnknownElementContext);
  const ctxDecorations = useContext(EditorDecorationsContext);
  const mountedElRef = useRef<HTMLDivElement | null>(null);
  const dragBridgeRef = useRef<DragBridge | null>(null);
  const standaloneEntryRef = useRef<EditorPresentationStandaloneEntry | null>(
    null
  );
  const [mountSeq, setMountSeq] = useState(0);
  const authored = useContext(EditorAuthoredContext);
  const preview = authored?.preview;
  const intent = authored?.intent;
  const effectiveReadOnly = Boolean(
    disabled || (readOnly ?? controllerRootMeta?.readOnly ?? ctxReadOnly)
  );
  const isPrimaryContent = controllerRootMeta?.isPrimary ?? true;
  const isNestedContent = Boolean(controllerRootMeta?.nested);
  const normalizedParentRoot = normalizeRoot(
    parentEditor?.read?.view?.root?.()
  );
  const resolvedContentRoot =
    root !== undefined ? normalizeRoot(root) : normalizedParentRoot;
  const source = controllerRootMeta?.source ?? parentEditor;
  const [hostGeneration, replaceHost] = useReducer((n: number) => n + 1, 0);
  const lastHost = useRef<HTMLDivElement | null>(null);
  const areaId = useId();
  const initialView = controllerRootMeta?.initialView;
  const createView = controllerRootMeta?.createView;
  const areaEditor = useMemo(() => {
    if (isNestedContent || !source || !createView) return null;
    if (
      !hostGeneration &&
      initialView &&
      initialView === parentEditor &&
      normalizedParentRoot === resolvedContentRoot &&
      (!initialAreaOwner.has(initialView) ||
        initialAreaOwner.get(initialView) === areaId)
    ) {
      initialAreaOwner.set(initialView, areaId);
      return initialView;
    }
    return createView(source, {
      root: resolvedContentRoot ?? 'main',
      authored,
    });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Authored mode updates in place to preserve mounted content.
  }, [
    createView,
    hostGeneration,
    initialView,
    isNestedContent,
    source,
    resolvedContentRoot,
    authored?.authorId,
    authored?.mode,
    authored?.proposeOnly,
  ]);
  useIsomorphicLayoutEffect(() => {
    if (
      !areaEditor ||
      authored?.proposeOnly ||
      authored?.mode === 'propose-only'
    ) {
      return;
    }
    setEditorViewAuthored(
      areaEditor,
      typeof preview === 'string'
        ? { preview }
        : intent
          ? { intent }
          : undefined
    );
  }, [areaEditor, intent, preview, authored?.proposeOnly, authored?.mode]);

  useInsertionEffect(() => {
    if (!areaEditor) return undefined;
    if (areaEditor === initialView) {
      return () => {
        if (initialAreaOwner.get(areaEditor) === areaId) {
          initialAreaOwner.delete(areaEditor);
        }
      };
    }
    return () => EDITOR_INTERNALS.get(areaEditor)?.retireView?.();
  }, [areaEditor, areaId, initialView]);
  useIsomorphicLayoutEffect(() => {
    if (!areaEditor) return;
    const wasLocked = getEditorReadOnlyState(areaEditor);
    setEditorReadOnly(areaEditor, effectiveReadOnly);
    if (effectiveReadOnly || wasLocked) {
      setEditorViewing(areaEditor, effectiveReadOnly);
    }
  }, [areaEditor, effectiveReadOnly]);
  const editor = areaEditor ?? parentEditor;
  if (editor && presentationStore) {
    bindEditorPresentation(editor, presentationStore);
  }
  useIsomorphicLayoutEffect(() => {
    if (
      isNestedContent ||
      !editor ||
      !presentationStore ||
      !mountedElRef.current
    ) {
      return undefined;
    }
    const registration = presentationStore.registerStandalone(
      editor,
      resolvedContentRoot ?? 'main'
    );
    standaloneEntryRef.current = registration.entry;
    return () => {
      if (standaloneEntryRef.current === registration.entry) {
        standaloneEntryRef.current = null;
      }
      registration.unregister();
    };
  }, [
    editor,
    isNestedContent,
    mountSeq,
    presentationStore,
    resolvedContentRoot,
  ]);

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
    return () => {
      controller.unregisterRoot(controllerEntry);
    };
  }, [controller, controllerEntry]);

  useIsomorphicLayoutEffect(() => {
    if (!controller || !controllerEntry) return undefined;
    controller.setPrimary(controllerEntry, isPrimaryContent);
    return undefined;
  }, [controller, controllerEntry, isPrimaryContent]);

  const modelScrollElement = useDomRuntimeValue(
    editor ? unwrapModelEditor(editor) : null,
    readExplicitScroll
  );
  const externalScrollElement = useDomRuntimeValue(editor, readExplicitScroll);
  const resolvedScrollContainer =
    scrollContainer ??
    modelScrollElement ??
    (externalScrollElement && externalScrollElement !== mountedElRef.current
      ? externalScrollElement
      : undefined);

  const handlersRef = useLatestRef({
    onBlur,
    onCopy,
    onCut,
    onDOMBeforeInput,
    onDragEnd,
    onDragLeave,
    onDragOver,
    onDragStart,
    onDrop,
    onFocus,
    onHistoryReplay,
    onInput,
    onInputCapture,
    onKeyDown,
    onKeyDownCapture,
    onMounted,
    onPaste,
    onPasteResult: rest.onPasteResult,
    onPointerSelectionEnd,
  });

  const { mergedAttributes, mergedStyle, viewProps } = useMemo(() => {
    const out: Record<string, string | undefined> = {};
    const vp: Record<string, unknown> = {};
    let extraClass = '';
    let extraStyle: Record<string, unknown> | undefined;
    const runtimeContentAttrs = editor?._runtimeContentAttributes ?? [];
    for (const item of runtimeContentAttrs) {
      const entry = editor?.kit.pluginsByKey.get(item.pluginKey);
      if (
        entry?.options.enabled === false ||
        (effectiveReadOnly && entry && isEditOnly(entry, 'render')) ||
        (isObj(entry?.options.render) &&
          entry.options.render.contentAttributes === null)
      ) {
        continue;
      }
      for (const [k, v] of Object.entries(item.attributes)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'className' && typeof v === 'string' && v) {
          extraClass = extraClass ? `${extraClass} ${v}` : v;
        } else if (isObj(v) && !Array.isArray(v) && k === 'style') {
          extraStyle = Object.assign(extraStyle ?? {}, v);
        } else if (isAttrValue(v)) {
          out[k] = v === true ? '' : String(v);
        }
      }
    }
    if (attributes) {
      for (const [k, v] of Object.entries(attributes)) {
        if (v !== undefined || k === 'aria-multiline') out[k] = v;
      }
    }
    if (autoComplete !== undefined) out.autoComplete = autoComplete;
    for (const [k, v] of Object.entries(rest)) {
      if (PLATE_VIEW_KEYS.has(k)) {
        vp[k] = v;
        continue;
      }
      if (k === 'aria-multiline' && v === undefined) {
        out['aria-multiline'] = undefined;
        continue;
      }
      if (
        !isAttrValue(v) ||
        k === 'children' ||
        k === 'dangerouslySetInnerHTML'
      ) {
        continue;
      }
      out[k === 'readOnly' ? 'aria-readonly' : k] = String(v);
    }
    out['data-readonly'] = effectiveReadOnly ? 'true' : undefined;
    if (extraClass) {
      const baseClass = typeof vp.className === 'string' ? vp.className : '';
      vp.className = baseClass ? `${extraClass} ${baseClass}` : extraClass;
    }
    const baseStyle = disableDefaultStyles ? undefined : DEFAULT_EDITABLE_STYLE;
    const finalStyle =
      baseStyle || extraStyle || style
        ? { ...baseStyle, ...extraStyle, ...style }
        : style;
    return {
      mergedAttributes: Object.keys(out).length > 0 ? out : undefined,
      mergedStyle: finalStyle,
      viewProps: vp,
    };
  }, [
    attributes,
    autoComplete,
    disableDefaultStyles,
    editor,
    effectiveReadOnly,
    rest,
    style,
  ]);

  const kit = useEditorKit(editor);
  const runtime = controllerRootMeta ?? findContentRuntime(kit ?? undefined);
  const pointer = runtime?.pointer;
  const bindEvents = useCallback(
    (el: HTMLDivElement) =>
      bindContentEvents({
        pointer,
        controller,
        controllerEntry,
        dragBridgeRef,
        editor,
        el,
        handlersRef,
        parentEditor,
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
    ]
  );

  const bound = useRef<{ bind: typeof bindEvents; release: () => void } | null>(
    null
  );
  const syncEvents = useCallback(
    (el: HTMLDivElement | null) => {
      bound.current?.release();
      bound.current = el ? { bind: bindEvents, release: bindEvents(el) } : null;
    },
    [bindEvents]
  );
  useIsomorphicLayoutEffect(() => {
    if (mountedElRef.current && bound.current?.bind !== bindEvents) {
      syncEvents(mountedElRef.current);
    }
  }, [bindEvents, syncEvents]);

  const handleMounted = useCallback(
    (handle: MountedEditorHandle | null) => {
      const prevDom = mountedElRef.current ?? lastHost.current;
      const dom = (handle?.dom as HTMLDivElement | null) ?? null;
      if (dom && areaEditor) {
        if (lastHost.current && lastHost.current !== dom) {
          if (initialAreaOwner.has(areaEditor)) {
            initialAreaOwner.set(areaEditor, null);
          }
          setEditorReadOnly(areaEditor, true);
          lastHost.current = null;
          replaceHost();
        } else lastHost.current = dom;
      }
      mountedElRef.current = dom;
      syncEvents(dom);
      setMountSeq((seq) => seq + 1);
      assignRef(ref, dom);
      const syncTargetRuntime = (targetEd: CoreEditor) => {
        const rt = getOrCreateDomRuntime(targetEd);
        if (!dom) {
          if (rt.editableElement === prevDom) {
            if (
              prevDom &&
              getLastFocusedModelEditor(prevDom.ownerDocument) ===
                unwrapModelEditor(targetEd) &&
              rt.focused
            ) {
              setLastFocusedModelEditor(null, prevDom.ownerDocument);
            }
            rt.editableElement = null;
            rt.editableRef.current = null;
            rt.rootElement = null;
            rt.scrollElement = null;
            rt.focused = false;
            rt.composing = false;
          }
        } else {
          rt.editableElement = dom;
          rt.editableRef.current = dom;
          rt.rootElement = dom;
          rt.scrollElement =
            scrollContainer ??
            (rt.explicitScrollElement !== prevDom
              ? rt.explicitScrollElement
              : null) ??
            (rt.scrollElement !== prevDom ? rt.scrollElement : null) ??
            findScrollContainer(dom);
          if (isDomElementEditorFocused(dom)) {
            rt.focused = true;
          }
        }
        notifyDomRuntime(targetEd);
      };
      if (prevDom && prevDom !== dom) {
        const feedback = NAV_FEEDBACK_BY_ROOT.get(prevDom);
        if (feedback) restoreNavigationFeedback(feedback);
        NAV_MOUNTS.delete(prevDom);
      }
      if (handle && editor) NAV_MOUNTS.set(handle.dom, { editor, handle });
      const normalizedRoot = normalizeRoot(root);
      if (
        editor &&
        normalizedRoot === normalizeRoot(editor.read?.view?.root?.())
      ) {
        syncTargetRuntime(editor);
        if (
          parentEditor &&
          parentEditor !== editor &&
          normalizedRoot === normalizedParentRoot
        ) {
          syncTargetRuntime(parentEditor);
        }
        const model = unwrapModelEditor(editor);
        if (model !== editor) {
          syncTargetRuntime(model);
        }
      }
      handlersRef.current.onMounted?.(handle);
    },
    [
      areaEditor,
      editor,
      handlersRef,
      normalizedParentRoot,
      parentEditor,
      ref,
      root,
      scrollContainer,
      syncEvents,
    ]
  );

  useEffect(() => {
    const el = mountedElRef.current;
    if (!el) return;
    if (style) {
      for (const [prop, val] of Object.entries(style)) {
        if (val !== undefined && val !== null) {
          (el.style as unknown as Record<string, unknown>)[prop] =
            typeof val === 'number' && !UNITLESS_CSS.has(prop)
              ? `${val}px`
              : String(val);
        }
      }
    }
    if (
      mergedAttributes &&
      'aria-multiline' in mergedAttributes &&
      mergedAttributes['aria-multiline'] === undefined
    ) {
      el.removeAttribute('aria-multiline');
    }
    syncAttr(el, 'data-readonly', effectiveReadOnly ? 'true' : null);
  }, [effectiveReadOnly, mergedAttributes, mountSeq, style]);

  const resolvedAutoFocus = Boolean(
    autoFocus ?? (autoFocusOnEditable && !effectiveReadOnly)
  );
  const lastFocusedAutoFocusRef = useRef(false);
  useEffect(() => {
    if (!resolvedAutoFocus) {
      lastFocusedAutoFocusRef.current = false;
      return;
    }
    const el = mountedElRef.current;
    if (!el || lastFocusedAutoFocusRef.current) return;
    lastFocusedAutoFocusRef.current = true;
    const active = el.ownerDocument.activeElement;
    if (!active || !el.contains(active)) {
      if (autoFocusOnEditable && editor && !effectiveReadOnly) {
        queueMicrotask(() => {
          if (mountedElRef.current !== el || editor.read.view.isReadOnly()) {
            return;
          }
          const end = editor.read.points.end([], resolvedContentRoot);
          if (end) editor.update.selection.set(end);
          el.focus({ preventScroll: true });
        });
      } else {
        el.focus();
      }
    }
  }, [
    autoFocusOnEditable,
    editor,
    effectiveReadOnly,
    mountSeq,
    resolvedAutoFocus,
    resolvedContentRoot,
  ]);

  const hasOnHistoryReplay = typeof onHistoryReplay === 'function';
  useEffect(() => {
    if (!editor || !hasOnHistoryReplay) return undefined;
    type RawReplayEvent = {
      readonly direction: 'redo' | 'undo';
      readonly reason?: unknown;
      readonly result?: EditableHistoryReplayEvent['result'];
      readonly status?: string;
    };
    const rawPort = editor.getPort(HistoryReplayPort) as
      | {
          readonly onReplay?: (
            listener: (event: RawReplayEvent) => void
          ) => () => void;
          readonly subscribeReplay?: (
            listener: (event: RawReplayEvent) => void
          ) => () => void;
          readonly subscribeReplayOutcome?: (
            listener: (event: RawReplayEvent) => void
          ) => () => void;
        }
      | undefined;
    const subscribeReplay =
      rawPort?.subscribeReplayOutcome ??
      rawPort?.subscribeReplay ??
      rawPort?.onReplay;
    const emitReplay = (payload: EditableHistoryReplayEvent) =>
      handlersRef.current.onHistoryReplay?.(payload);
    if (typeof subscribeReplay === 'function') {
      return subscribeReplay((event) => {
        const result =
          event.result ??
          (typeof event.status === 'string'
            ? {
                ...(event.reason !== undefined ? { reason: event.reason } : {}),
                status: event.status,
              }
            : undefined);
        emitReplay({
          direction: event.direction,
          ...(result !== undefined ? { result } : {}),
        });
      });
    }
    return editor.subscribeCommit((commit) => {
      const origin = commit.meta?.origin;
      if (origin === 'history:undo' || origin === 'history:redo') {
        emitReplay({
          direction: origin === 'history:undo' ? 'undo' : 'redo',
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

  const dispatchReactDrag = useCallback(
    (
      event: DragEvent<HTMLDivElement>,
      prop: 'onDragLeave' | 'onDrop',
      pluginEvent: 'dragLeave' | 'drop',
      requireOwned?: boolean
    ) => {
      if (
        requireOwned &&
        dragBridgeRef.current &&
        !dragBridgeRef.current.isOwnedTarget(event.target)
      ) {
        return;
      }
      handlersRef.current[prop]?.(event, { editor });
      if (!event.isDefaultPrevented() && !event.nativeEvent.defaultPrevented) {
        dragBridgeRef.current?.dispatchPluginOn(
          pluginEvent,
          event.nativeEvent,
          event as unknown as Event
        );
      }
    },
    [editor, handlersRef]
  );
  const handleReactDragLeave = useCallback(
    (event: DragEvent<HTMLDivElement>) =>
      dispatchReactDrag(event, 'onDragLeave', 'dragLeave'),
    [dispatchReactDrag]
  );
  const handleReactDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (
        dragBridgeRef.current &&
        !dragBridgeRef.current.isOwnedTarget(event.target)
      ) {
        return;
      }
      let propPrevented = false;
      const propHandler = handlersRef.current.onDragOver;
      if (propHandler) {
        propHandler(
          proxyEvent(event, {
            preventDefault() {
              propPrevented = true;
              // native-override: forward synthetic preventDefault call from EditorContent onDragOver prop to underlying drag event
              event.preventDefault();
            },
          }),
          { editor }
        );
      }
      dragBridgeRef.current?.dispatchDragOver(
        event.nativeEvent,
        event,
        propPrevented
      );
    },
    [editor, handlersRef]
  );
  const handleReactDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) =>
      dispatchReactDrag(event, 'onDrop', 'drop', true),
    [dispatchReactDrag]
  );

  const registry = runtime?.registry;
  const contentStages = useMemo(
    () => (registry ? [registry, ...(stages ?? [])] : stages),
    [registry, stages]
  );
  const viewNode = createElement(PlateView, {
    ...viewProps,
    attributes: disabled
      ? { ...mergedAttributes, 'aria-disabled': 'true' }
      : mergedAttributes,
    decorations: decorations ?? ctxDecorations,
    disableDefaultStyles,
    estimatedBlockSize: virtualizedOpts?.estimatedBlockSize,
    onDragLeave: handleReactDragLeave,
    onDragOver: handleReactDragOver,
    onDrop: handleReactDrop,
    onMounted: handleMounted,
    overscan: virtualizedOpts?.overscan,
    readOnly: effectiveReadOnly,
    renderPlaceholder,
    unknownWidget: unknownWidget ?? ctxUnknownWidget,
    root,
    stages: contentStages,
    scrollContainer: resolvedScrollContainer,
    style: mergedStyle,
    virtualize:
      virtualize ??
      (typeof virtualizedOpts?.threshold === 'number'
        ? (editor?.read.blockCount(root) ?? 0) >= virtualizedOpts.threshold
        : Boolean(virtualized)),
  });

  let attributed: ReactNode = createElement(
    EditorReadOnlyContext.Provider,
    { value: effectiveReadOnly },
    viewNode
  );
  for (const entry of editor?.kit.pluginsOrdered ?? []) {
    const render: { useViewElementAttributes?: ViewAttributeHook } | undefined =
      entry.options.render ?? entry.handle.spec.render;
    const hook = render?.useViewElementAttributes;
    if (editor && hook) {
      attributed = createElement(
        ViewAttributeLayer,
        {
          key: entry.key,
          editor,
          hook,
          disabled: effectiveReadOnly && isEditOnly(entry, 'render'),
        },
        attributed
      );
    }
  }
  const contentElement = createElement(
    FollowCaretContext.Provider,
    { value: false },
    attributed,
    createElement(EditorOverlayAttributeEffect, {
      editableRef: mountedElRef,
      mountSeq,
    })
  );

  if (areaEditor) {
    return createElement(
      FollowCaretContext.Provider,
      { value: false },
      createElement(
        Plate,
        { editor: areaEditor, editableRef: mountedElRef },
        contentElement,
        areaEditor === initialView &&
          controllerRootMeta &&
          createElement(EditorLock, {
            meta: controllerRootMeta,
            contentReadOnly: effectiveReadOnly,
          })
      )
    );
  }

  return contentElement;
}
