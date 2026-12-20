import React, {
  type HTMLAttributes,
  type Ref,
  type ReactNode,
  type CSSProperties,
  type ReactElement,
  useContext,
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
import { bindContentEvents, type DragBridge } from './content-events';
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
  const parentViewRoot = parentEditor?.read?.view?.root?.();
  const normalizedParentRoot =
    parentViewRoot === undefined || parentViewRoot === 'main'
      ? undefined
      : parentViewRoot;
  const resolvedContentRoot =
    root !== undefined
      ? root === 'main'
        ? undefined
        : root
      : normalizedParentRoot;
  const source = controllerRootMeta?.source ?? parentEditor;
  const [hostGeneration, replaceHost] = React.useReducer(
    (n: number) => n + 1,
    0
  );
  const lastHost = useRef<HTMLDivElement | null>(null);
  const areaId = React.useId();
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

  React.useInsertionEffect(() => {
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
    (_ed, rt) => rt?.explicitScrollElement ?? null
  );
  const externalScrollElement = useDomRuntimeValue(
    editor,
    (_ed, rt) => rt?.explicitScrollElement ?? null
  );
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
      const editOnly = entry?.handle.spec.editOnly;
      if (
        entry?.options.enabled === false ||
        (effectiveReadOnly &&
          (editOnly === true || (isObj(editOnly) && editOnly.render === true)))
      ) {
        continue;
      }
      if (
        isObj(entry?.options.render) &&
        entry.options.render.contentAttributes === null
      ) {
        continue;
      }
      for (const [k, v] of Object.entries(item.attributes)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'className' && typeof v === 'string' && v) {
          extraClass = extraClass ? `${extraClass} ${v}` : v;
        } else if (
          k === 'style' &&
          typeof v === 'object' &&
          !Array.isArray(v)
        ) {
          extraStyle = Object.assign(
            extraStyle ?? {},
            v as Record<string, unknown>
          );
        } else if (
          typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean'
        ) {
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
        (typeof v !== 'string' &&
          typeof v !== 'number' &&
          typeof v !== 'boolean') ||
        k === 'children' ||
        k === 'dangerouslySetInnerHTML'
      ) {
        continue;
      }
      out[k === 'readOnly' ? 'aria-readonly' : k] = String(v);
    }
    if (effectiveReadOnly) {
      out['data-readonly'] = 'true';
    } else {
      out['data-readonly'] = undefined;
    }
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
            (rt.explicitScrollElement && rt.explicitScrollElement !== prevDom
              ? rt.explicitScrollElement
              : rt.scrollElement && rt.scrollElement !== prevDom
                ? rt.scrollElement
                : findScrollContainer(dom));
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
      const normalizedContentRoot =
        root === undefined || root === 'main' ? undefined : root;
      const editorViewRoot = editor?.read?.view?.root?.();
      const normalizedEditorRoot =
        editorViewRoot === undefined || editorViewRoot === 'main'
          ? undefined
          : editorViewRoot;
      if (editor && normalizedContentRoot === normalizedEditorRoot) {
        syncTargetRuntime(editor);
        if (
          parentEditor &&
          parentEditor !== editor &&
          normalizedContentRoot === normalizedParentRoot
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
    if (!el || !style) return;
    for (const [prop, val] of Object.entries(style)) {
      if (val !== undefined && val !== null) {
        (el.style as unknown as Record<string, unknown>)[prop] =
          typeof val === 'number' && !UNITLESS_CSS.has(prop)
            ? `${val}px`
            : String(val);
      }
    }
  }, [mountSeq, style]);

  useEffect(() => {
    const el = mountedElRef.current;
    if (!el) return;
    if (
      mergedAttributes &&
      'aria-multiline' in mergedAttributes &&
      mergedAttributes['aria-multiline'] === undefined
    ) {
      el.removeAttribute('aria-multiline');
    }
    if (effectiveReadOnly) {
      el.setAttribute('data-readonly', 'true');
    } else {
      el.removeAttribute('data-readonly');
    }
  }, [effectiveReadOnly, mergedAttributes, mountSeq]);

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
    if (active !== el && (!active || !el.contains(active))) {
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
      typeof rawPort?.subscribeReplayOutcome === 'function'
        ? rawPort.subscribeReplayOutcome
        : typeof rawPort?.subscribeReplay === 'function'
          ? rawPort.subscribeReplay
          : typeof rawPort?.onReplay === 'function'
            ? rawPort.onReplay
            : null;
    if (subscribeReplay) {
      return subscribeReplay((event) => {
        const result =
          event.result ??
          (typeof event.status === 'string'
            ? {
                ...(event.reason !== undefined ? { reason: event.reason } : {}),
                status: event.status,
              }
            : undefined);
        handlersRef.current.onHistoryReplay?.({
          direction: event.direction,
          ...(result !== undefined ? { result } : {}),
        });
      });
    }
    return editor.subscribeCommit((commit) => {
      const origin = commit.meta?.origin;
      if (origin === 'history:undo') {
        handlersRef.current.onHistoryReplay?.({
          direction: 'undo',
          result: { status: 'applied' },
        });
      } else if (origin === 'history:redo') {
        handlersRef.current.onHistoryReplay?.({
          direction: 'redo',
          result: { status: 'applied' },
        });
      }
    });
  }, [editor, handlersRef, hasOnHistoryReplay]);

  const virtualizedOpts =
    typeof virtualized === 'object' && virtualized !== null
      ? (virtualized as {
          readonly estimatedBlockSize?: number;
          readonly overscan?: number;
          readonly threshold?: number;
        })
      : undefined;

  const handleReactDragLeave = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      handlersRef.current.onDragLeave?.(event, { editor });
      if (!event.isDefaultPrevented() && !event.nativeEvent.defaultPrevented) {
        dragBridgeRef.current?.dispatchPluginOn(
          'dragLeave',
          event.nativeEvent,
          event as unknown as Event
        );
      }
    },
    [editor, handlersRef]
  );
  const handleReactDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (
        dragBridgeRef.current &&
        !dragBridgeRef.current.isOwnedTarget(event.target)
      ) {
        return;
      }
      let propPrevented = false;
      const propHandler = handlersRef.current.onDragOver;
      if (propHandler) {
        const trackedEvent = new Proxy(event, {
          get(target, prop) {
            if (prop === 'preventDefault') {
              return () => {
                propPrevented = true;
                // native-override: forward synthetic preventDefault call from EditorContent onDragOver prop to underlying drag event
                target.preventDefault();
              };
            }
            const value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        propHandler(trackedEvent, { editor });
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
    (event: React.DragEvent<HTMLDivElement>) => {
      if (
        dragBridgeRef.current &&
        !dragBridgeRef.current.isOwnedTarget(event.target)
      ) {
        return;
      }
      handlersRef.current.onDrop?.(event, { editor });
      if (!event.isDefaultPrevented() && !event.nativeEvent.defaultPrevented) {
        dragBridgeRef.current?.dispatchPluginOn(
          'drop',
          event.nativeEvent,
          event as unknown as Event
        );
      }
    },
    [editor, handlersRef]
  );

  const registry = runtime?.registry;
  const contentStages = useMemo(
    () => (registry ? [registry, ...(stages ?? [])] : stages),
    [registry, stages]
  );
  const viewNode = React.createElement(PlateView, {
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

  const wrappedViewNode = React.createElement(
    EditorReadOnlyContext.Provider,
    { value: effectiveReadOnly },
    viewNode
  );

  let attributed: ReactNode = wrappedViewNode;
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
  const contentElement = React.createElement(
    FollowCaretContext.Provider,
    { value: false },
    attributed,
    React.createElement(EditorOverlayAttributeEffect, {
      editableRef: mountedElRef,
      mountSeq,
    })
  );

  if (areaEditor) {
    return React.createElement(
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
