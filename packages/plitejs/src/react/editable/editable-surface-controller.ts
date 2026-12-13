import type {
  ComponentPropsWithRef,
  FocusEvent,
  ForwardedRef,
  InputEvent as ReactInputEvent,
  KeyboardEvent,
  MouseEvent,
  RefObject,
} from 'react';

import type { NodeKey, Range, RootKey } from '../..';
import { runCleanupsLifo } from '../../core/editor-view-lifetime';
import { markRootViewInteraction } from '../../core/root-target';
import { getLastCommit } from '../../core/state-live-queries';
import { getPlacementGeneration } from '../../core/view-carets';
import {
  closestShadowAware,
  containsShadowAware,
  type DOMRange,
  getDefaultView,
  getSelection,
} from '../../dom';
import {
  clearEditorDOMElement,
  EDITOR_TO_ELEMENT,
  EDITOR_TO_PENDING_INSERTION_MARKS,
  EDITOR_TO_WINDOW,
  ELEMENT_TO_NODE,
  findDOMRootRuntime,
  focusedElementOnPage,
  readEditableDOMSelectionPoints,
  setEditorDOMEditableElement,
  setEditorDOMRootElement,
} from '../../dom/internal';
import { watchFocusSuperseded } from '../../dom/plugin/dom-editor';
import type {
  EditableDOMBeforeInputHandler,
  EditableKeyDownHandler,
  EditableViewportRuntime,
} from '../components/editable';
import type { PliteDecorationStore } from '../decoration-context';
import {
  createNestedEditorSurfaceController,
  type NestedEditorHostBinding,
} from '../foreign-surface';
import type { EditorSelectorContextValue } from '../hooks/use-editor-selector';
import { bumpDOMTextRenderRevision } from '../hooks/use-plite-node-ref';
import type { PliteRuntimeContextValue } from '../hooks/use-plite-runtime';
import {
  createPliteInactiveSelectionDecorationSource,
  type PliteInactiveSelectionStore,
  registerPliteInactiveSelectionFocus,
} from '../inactive-selection';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import {
  createPliteGridSelectionDecorationSource,
  createPliteMultiRangeSelectionDecorationSource,
} from '../selection-decorations';
import type { PliteViewBoundaryOwner } from '../view-boundary-graph';
import { syncPendingInsertionMarks } from './composition-state';
import {
  type EditableDOMRuntime,
  type EditableDropResult,
  type EditableHistoryReplayEvent,
  type EditablePasteResult,
  type EditablePointerSelectionEndHandler,
  isEditableDOMSelectionPartial,
  isHistoryReplayInFlight,
  type NodeSelectionFocus,
} from './editable-dom-runtime';
import {
  createEditableSurfaceDragHandlers,
  getDropCursorTargetElement,
} from './editable-surface-drag';
import { createEditableSurfaceSlots } from './editable-surface-slots';
import { resolveEditableImplicitTarget } from './input-controller';
import {
  assignForwardedRef,
  createDetachedSafeRootRefHolder,
} from './input-router';
import {
  beginEditableNativeSelectionImport,
  endHiddenAnchorPress,
  finishEditableModelSelectionProjection,
  getDeferredSelectionWriteStatus,
  hasFreshPendingDOMSelectionImport,
  prepareEditableModelSelection,
} from './input-state';
import {
  classifyEditableTarget,
  guardForeignSurfaceEvents,
  isOwnEditableTarget,
  markCopyChainUsed,
  registerEnclosingEditableRuntime,
  resolveEditableEventTarget,
} from './interaction-owner';
import { getMountedEditableDOMRuntimes } from './mounted-dom-runtimes';
import { createRootInteractionController } from './root-interaction-controller';
import { createRuntimeBeforeInputEvents } from './runtime-before-input-events';
import { connectRuntimeBrowserHandle } from './runtime-browser-handle-events';
import { createRuntimeClipboardEvents } from './runtime-clipboard-events';
import {
  createEditableCompositionLease,
  createRuntimeCompositionEvents,
} from './runtime-composition-events';
import {
  getEditorRuntimeOwner as getRuntimeOwner,
  getInternalDocumentChangeRootKeys,
  setEditorTargetRuntime,
  toInternalRoot,
} from './runtime-editor-api';
import { createRuntimeFocusMouseEvents } from './runtime-focus-mouse-events';
import { createRuntimeInputEvents } from './runtime-input-events';
import { createRuntimeKernelTraceEngine } from './runtime-kernel-trace';
import { createRuntimeKeyboardEvents } from './runtime-keyboard-events';
import { createRuntimeRepairEngine } from './runtime-repair-engine';
import { connectEditableRootGlobalLifecycle } from './runtime-root-lifecycle';
import {
  createRuntimeSelectionChangeHandler,
  createRuntimeSelectionChangeScheduler,
  createRuntimeSelectionImportController,
} from './runtime-selection-engine';
import { setEditableModelSelectionPreference } from './selection-controller';
import { createEditableSelectionReconciler } from './selection-reconciler';
import { shouldSkipDOMSelection } from './selection-side-effect-policy';
import {
  isOwnEditableContentTarget,
  resolveEditableSelectableOwnerClickTarget,
} from './selection-void-target';
import { activateViewCaret } from './view-caret-restore';

const CARET_KEYS: ReadonlySet<string> = new Set([
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'End',
  'Home',
  'PageDown',
  'PageUp',
]);

type EditableRootCallbackProps = Pick<
  ComponentPropsWithRef<'div'>,
  | 'onBeforeInput'
  | 'onBlur'
  | 'onBlurCapture'
  | 'onClick'
  | 'onCompositionEnd'
  | 'onCompositionStart'
  | 'onCompositionUpdate'
  | 'onCopy'
  | 'onCut'
  | 'onDragEnd'
  | 'onDragEnter'
  | 'onDragLeave'
  | 'onDragOver'
  | 'onDragStart'
  | 'onDrop'
  | 'onFocus'
  | 'onFocusCapture'
  | 'onInput'
  | 'onInputCapture'
  | 'onKeyDownCapture'
  | 'onKeyUpCapture'
  | 'onMouseDown'
  | 'onMouseDownCapture'
  | 'onMouseMoveCapture'
  | 'onMouseUp'
  | 'onMouseUpCapture'
  | 'onPaste'
>;

export type EditableSurfaceLiveProps = {
  autoFocus?: boolean;
  callbacks: EditableRootCallbackProps;
  contentRootOwner: PliteViewBoundaryOwner | null;
  decorationStore: PliteDecorationStore | null;
  deferNativeTextInputRepair: boolean;
  editorRoot: RootKey;
  enclosingRuntime?: EditableDOMRuntime | null;
  forwardedRef?: ForwardedRef<HTMLDivElement>;
  ignoreBlankEditableRootClicks: boolean;
  inactiveSelection?: {
    sourceId: string;
    store: PliteInactiveSelectionStore;
  } | null;
  nestedHost: NestedEditorHostBinding | null | undefined;
  nodeSelectionFocus?: NodeSelectionFocus;
  onComposingChange?: (composing: boolean) => void;
  onDOMBeforeInput?: EditableDOMBeforeInputHandler;
  onDropResult?: (result: EditableDropResult) => void;
  onHistoryReplay?: (event: EditableHistoryReplayEvent) => void;
  onKeyDown?: EditableKeyDownHandler;
  onPasteResult?: (result: EditablePasteResult) => void;
  onPointerSelectionEnd?: EditablePointerSelectionEndHandler;
  onSyncLayout?: () => void;
  readOnly: boolean;
  readOnlyProp: boolean;
  runtimeContext: PliteRuntimeContextValue | null;
  scrollSelectionIntoView: (
    editor: ReactRuntimeEditor,
    domRange: DOMRange
  ) => void;
  selectorContext: EditorSelectorContextValue;
  shouldClearExplicitViewportSelection?: boolean;
  usesNativeBlockFlow: boolean;
  viewportBackedSelection: boolean;
  viewportRuntime: EditableViewportRuntime | null;
};

type LazyEventSuite = {
  beforeInput: ReturnType<typeof createRuntimeBeforeInputEvents>;
  clipboard: ReturnType<typeof createRuntimeClipboardEvents>;
  composition: ReturnType<typeof createRuntimeCompositionEvents>;
  compositionLease: ReturnType<typeof createEditableCompositionLease>;
  dispose: () => void;
  focusMouse: ReturnType<typeof createRuntimeFocusMouseEvents>;
  input: ReturnType<typeof createRuntimeInputEvents>;
  keyboard: ReturnType<typeof createRuntimeKeyboardEvents>;
  rootInteraction: ReturnType<typeof createRootInteractionController>;
  trace: ReturnType<typeof createRuntimeKernelTraceEngine>;
};

export const createEditableSurfaceController = ({
  forceRender,
  initialProps,
  mountedRootRef,
  runtime,
  setComposing,
  setExplicitViewportBackedSelection,
}: {
  forceRender: () => void;
  initialProps: EditableSurfaceLiveProps;
  mountedRootRef: RefObject<HTMLDivElement | null>;
  runtime: EditableDOMRuntime;
  setComposing: (nextValue: boolean) => void;
  setExplicitViewportBackedSelection: (nextValue: boolean) => void;
}) => {
  const { domPhaseScheduler, editor, inputController, rootRef } = runtime;
  let props = initialProps;
  let connected = false;
  let lastRoot: HTMLDivElement | null = null;
  let lastForwardedRef: ForwardedRef<HTMLDivElement> | undefined =
    initialProps.forwardedRef;
  let boundForwardedRef: ForwardedRef<HTMLDivElement> | undefined;
  let lastReconcileCleanup: (() => void) | undefined;
  let cancelPendingInsertionMarks: (() => void) | undefined;
  let lastPendingMarksCheckKey: unknown;
  let lastHasPendingMarks = false;
  let boundEnclosingRuntime: EditableDOMRuntime | null = null;
  let stopEnclosingRuntime: (() => void) | null = null;
  let insertionMounted = false;

  const holder = createDetachedSafeRootRefHolder();
  let handlerAttached = false;
  let lifecycleGen = 0;

  const attachRootHandler = () => {
    handlerAttached = true;
    holder.setHandler((node: HTMLDivElement | null) => {
      const prevRoot = runtime.rootRef.current ?? lastRoot;

      if (node == null) {
        runtime.cancelSelectionChangeHandlers();
        if (prevRoot && ELEMENT_TO_NODE.get(prevRoot) === editor) {
          ELEMENT_TO_NODE.delete(prevRoot);
        }
        runtime.clearLatestElementIfMatches(prevRoot);
        clearEditorDOMElement(editor, prevRoot);
        setEditorDOMEditableElement(editor, null, undefined, prevRoot);
        setEditorDOMRootElement(editor, null, prevRoot);
        runtime.setRoot(null);
        assignForwardedRef(boundForwardedRef, null);
        boundForwardedRef = undefined;
        lastRoot = null;
        if (prevRoot && !prevRoot.isConnected) {
          prevRoot.replaceChildren();
          if (mountedRootRef.current === prevRoot) {
            mountedRootRef.current = null;
          }
        }
        return;
      }

      lastRoot = node;
      mountedRootRef.current = node;
      const editorWindow = getDefaultView(node);

      if (editorWindow) {
        EDITOR_TO_WINDOW.set(editor, editorWindow);
      }
      EDITOR_TO_ELEMENT.set(editor, node);
      ELEMENT_TO_NODE.set(node, editor);
      setEditorDOMRootElement(editor, node);
      setEditorDOMEditableElement(editor, node);
      boundForwardedRef = lastForwardedRef;
      assignForwardedRef(boundForwardedRef, node);
      runtime.setRoot(node);
    });
  };
  attachRootHandler();

  const scrollSelectionIntoView = (
    targetEditor: ReactRuntimeEditor,
    domRange: DOMRange
  ) => props.scrollSelectionIntoView(targetEditor, domRange);

  const reconciler = createEditableSelectionReconciler({
    getViewportBackedSelection: () => props.viewportBackedSelection,
    runtime,
    scrollSelectionIntoView,
  });
  const { syncDOMSelectionToEditor } = reconciler;

  const onDOMSelectionChange = createRuntimeSelectionChangeHandler({
    androidInputManagerRef: runtime.androidInputManagerRef,
    domRepairQueueRef: runtime.domRepairQueueRef,
    editor,
    inputController,
    webKitProbeActive: runtime.webKitProbeActive,
    readOnly: () => props.readOnly,
    rootRef,
  });
  const scheduleOnDOMSelectionChange =
    createRuntimeSelectionChangeScheduler(onDOMSelectionChange);
  const selectionImportController = createRuntimeSelectionImportController({
    editor,
    inputController,
    onDOMSelectionChange,
    scheduleOnDOMSelectionChange,
  });

  const repair = createRuntimeRepairEngine({
    forceRender,
    runtime,
    scrollSelectionIntoView,
    syncDOMSelectionToEditor,
  });

  const rebuildLine = (lineKey: NodeKey) => {
    bumpDOMTextRenderRevision(editor, lineKey);
    props.selectorContext.invalidate([lineKey]);
  };

  const isViewportBackedSelection = (selection: Range | null) =>
    isEditableDOMSelectionPartial({
      viewportRuntime: props.viewportRuntime,
      editor,
      selection,
    });

  const getViewEditor = (root: RootKey) =>
    root === props.editorRoot
      ? editor
      : (props.runtimeContext?.getMountedContentViewEditor(root) ?? null);

  const prepareModelSelection = (projectedDrag: boolean) => {
    const mountedRuntimes = new Set([
      runtime,
      ...getMountedEditableDOMRuntimes(editor),
    ]);

    for (const mountedRuntime of mountedRuntimes) {
      mountedRuntime.cancelSelectionChangeHandlers();
      prepareEditableModelSelection(mountedRuntime.inputController, {
        projecting: projectedDrag,
      });
      setEditableModelSelectionPreference({
        inputController: mountedRuntime.inputController,
        preferModelSelection: true,
        reason: 'programmatic-export',
        selectionSource: 'model-owned',
      });
    }
  };

  const rootInteractionSelectionBridge = {
    beginProjectedDrag: () => {
      prepareModelSelection(true);
    },
    beforeModelSelection: () => {
      prepareModelSelection(false);
    },
    finishProjectedDrag: () => {
      const mountedRuntimes = new Set([
        runtime,
        ...getMountedEditableDOMRuntimes(editor),
      ]);

      for (const mountedRuntime of mountedRuntimes) {
        mountedRuntime.cancelSelectionChangeHandlers();
        finishEditableModelSelectionProjection(mountedRuntime.inputController);
      }
    },
    importDOMSelection: () => {
      setEditableModelSelectionPreference({
        inputController,
        preferModelSelection: false,
        selectionSource: 'dom-current',
      });
      beginEditableNativeSelectionImport(inputController);
      selectionImportController.syncDOMSelectionFromRuntime();
      selectionImportController.flushSelectionChange();
    },
    isViewportBackedSelection,
    syncDOMSelectionToEditor,
  };

  let eventSuite: LazyEventSuite | null = null;

  const getProps = () => props;
  const ensureEventSuite = (): LazyEventSuite => {
    if (!runtime.isInteractive) runtime.ensureInteractive();
    if (eventSuite) return eventSuite;

    const trace = createRuntimeKernelTraceEngine(
      runtime,
      repair.domRepairQueue
    );
    const compositionLease = createEditableCompositionLease(
      runtime,
      rebuildLine,
      getProps
    );
    const eventCore = {
      android: { managerRef: runtime.androidInputManagerRef },
      composition: {
        lease: compositionLease,
        setComposing: runtime.setComposing,
      },
      repair,
      selection: selectionImportController,
      trace,
    };

    let cancelNativeSelectionImportTimer: (() => void) | null = null;
    const cancelNativeSelectionImport = () => {
      cancelNativeSelectionImportTimer?.();
      cancelNativeSelectionImportTimer = null;
    };
    const scheduleNativeSelectionImport = () => {
      cancelNativeSelectionImport();
      cancelNativeSelectionImportTimer = domPhaseScheduler.schedule(
        'selection-repair',
        'native-selection-import',
        () => {
          cancelNativeSelectionImportTimer = null;
          selectionImportController.syncDOMSelectionFromRuntime();
        },
        { timing: 'timeout' }
      );
    };

    const input = createRuntimeInputEvents(
      runtime,
      repair,
      trace,
      syncDOMSelectionToEditor,
      getProps
    );
    const beforeInput = createRuntimeBeforeInputEvents(
      runtime,
      repair,
      selectionImportController,
      trace,
      input,
      getProps
    );
    const clipboard = createRuntimeClipboardEvents(
      runtime,
      repair,
      trace,
      input.flushPendingNativeTextInput,
      getProps
    );
    const composition = createRuntimeCompositionEvents(
      runtime,
      compositionLease,
      repair,
      trace,
      getProps
    );
    const focusMouse = createRuntimeFocusMouseEvents(
      runtime,
      selectionImportController,
      trace,
      syncDOMSelectionToEditor,
      cancelNativeSelectionImport,
      input.flushPendingNativeTextInput,
      getProps
    );
    const keyboard = createRuntimeKeyboardEvents(
      runtime,
      eventCore,
      scheduleNativeSelectionImport,
      input.flushPendingNativeTextInput,
      getProps
    );
    const rootInteraction = createRootInteractionController(() => ({
      disabled: props.readOnly,
      editor,
      getMountedViewEditor: getViewEditor,
      ignoreBlankEditableRootClicks:
        props.ignoreBlankEditableRootClicks || props.viewportRuntime !== null,
      root: props.editorRoot,
      runtime,
      selection: 'restore',
      selectionBridge: rootInteractionSelectionBridge,
      slotOwner: props.contentRootOwner,
    }));

    eventSuite = {
      beforeInput,
      clipboard,
      composition,
      compositionLease,
      dispose: () => {
        cancelNativeSelectionImport();
        focusMouse.dispose();
        rootInteraction.dispose();
      },
      focusMouse,
      input,
      keyboard,
      rootInteraction,
      trace,
    };

    return eventSuite;
  };

  let nestedSurface: ReturnType<
    typeof createNestedEditorSurfaceController
  > | null = null;
  const ensureNestedSurface = () => {
    if (!nestedSurface) {
      nestedSurface = createNestedEditorSurfaceController({
        childEditor: editor,
        childRuntime: runtime,
        getReadOnly: () => props.readOnly,
      });
    }
    return nestedSurface;
  };

  const ev = ensureEventSuite;

  runtime.bindHostHandlers({
    androidBridge: {
      forceRender: repair.forceRender,
      onDOMSelectionChange,
      rebuildLine,
      scheduleOnDOMSelectionChange,
    },
    historySettle: () => {
      eventSuite?.input.flushPendingNativeTextInput();
    },
    onDOMBeforeInput: (event) => ev().beforeInput.onDOMBeforeInput(event),
    onDOMInput: (event) => ev().input.onDOMInput(event),
    reenterCompositionLine: () => ev().compositionLease.reenterLine(),
    scrollSelectionIntoView,
    selectionExport: syncDOMSelectionToEditor,
    selectionExportAfterDOMCommit: () => {
      const root = runtime.rootElement;

      if (!root) return false;

      const activeElement = focusedElementOnPage(root);

      if (activeElement !== root && !containsShadowAware(root, activeElement)) {
        if (isHistoryReplayInFlight(editor) || shouldSkipDOMSelection(editor)) {
          return false;
        }

        const selection = props.readOnly
          ? getSelection(root.getRootNode() as Document | ShadowRoot)
          : null;
        const selectionPoints = readEditableDOMSelectionPoints(root, selection);

        if (
          !selectionPoints ||
          !containsShadowAware(root, selectionPoints.anchor[0]) ||
          !containsShadowAware(root, selectionPoints.focus[0])
        ) {
          return false;
        }
      }

      const outcome = {
        current: 'unresolved' as 'deferred' | 'exported' | 'unresolved',
      };
      const exported = syncDOMSelectionToEditor({
        forceModelExport: true,
        onOutcome: (next) => {
          outcome.current = next;
        },
        preserveScroll: true,
        skipScroll: true,
      });
      runtime.renderContract.nominateSelection();
      return exported && outcome.current === 'exported' ? 'exported' : 'retry';
    },
  });

  const activateCopyChain = () => {
    markCopyChainUsed(editor, runtime.rootElement);
  };
  const markViewUse = (event: React.SyntheticEvent<HTMLDivElement>) => {
    if (isOwnEditableContentTarget(editor, event.currentTarget, event.target)) {
      markCopyChainUsed(editor, event.currentTarget);
    } else if (isOwnEditableTarget(event.currentTarget, event.target)) {
      markRootViewInteraction(editor);
    }
  };

  const dragHandlers = createEditableSurfaceDragHandlers({
    getProps,
    getTrace: () => ev().trace,
    repair,
    runtime,
  });

  const rawEventBindings = {
    onBeforeInput: (e: ReactInputEvent<HTMLDivElement>) =>
      ev().beforeInput.onReactBeforeInput(e),
    onBlur: (e: FocusEvent<HTMLDivElement>) => {
      if (!connected) return;
      ev().focusMouse.onBlur(e);
    },
    onBlurCapture: (e: FocusEvent<HTMLDivElement>) =>
      props.callbacks.onBlurCapture?.(e),
    onClick: (e: MouseEvent<HTMLDivElement>) => ev().focusMouse.onClick(e),
    onCompositionEnd: (e: React.CompositionEvent<HTMLDivElement>) =>
      ev().composition.onCompositionEnd(e),
    onCompositionStart: (e: React.CompositionEvent<HTMLDivElement>) =>
      ev().composition.onCompositionStart(e),
    onCompositionUpdate: (e: React.CompositionEvent<HTMLDivElement>) =>
      ev().composition.onCompositionUpdate(e),
    onCopy: (e: React.ClipboardEvent<HTMLDivElement>) =>
      ev().clipboard.onCopy(e),
    onCut: (e: React.ClipboardEvent<HTMLDivElement>) => ev().clipboard.onCut(e),
    ...dragHandlers,
    onFocus: (e: FocusEvent<HTMLDivElement>) => ev().focusMouse.onFocus(e),
    onFocusCapture: (e: FocusEvent<HTMLDivElement>) => {
      if (findDOMRootRuntime(e.target)?.holdsFocus()) {
        markViewUse(e);
        if (
          !runtime.mousePressActive &&
          !runtime.longPressSelected &&
          e.target === e.currentTarget &&
          focusedElementOnPage(e.currentTarget) === e.currentTarget
        ) {
          activateViewCaret(editor, {
            superseded: watchFocusSuperseded(editor, e.currentTarget),
          });
        }
      }
      props.callbacks.onFocusCapture?.(e);
    },
    onInput: (e: ReactInputEvent<HTMLDivElement>) => ev().input.onInput(e),
    onInputCapture: (e: ReactInputEvent<HTMLDivElement>) => {
      ev().input.onInputCapture(e);
      props.callbacks.onInputCapture?.(e);
    },
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      if (nestedSurface?.handleNestedBeforeKeyDown(e)) return;
      ev().keyboard.onKeyDown(e);
      nestedSurface?.handleNestedAfterKeyDown(e);
    },
    onKeyDownCapture: (e: KeyboardEvent<HTMLDivElement>) => {
      runtime.clearOwnedPressGesture();
      const { root, target } = resolveEditableEventTarget(e);
      if (
        CARET_KEYS.has(e.key) &&
        classifyEditableTarget(root, target).kind === 'editor'
      ) {
        activateViewCaret(editor);
        runtime.beginCaretKey();
      }
      ev().keyboard.onKeyDownCapture(e);
      props.callbacks.onKeyDownCapture?.(e);
    },
    onKeyUpCapture: (e: KeyboardEvent<HTMLDivElement>) => {
      ev().keyboard.onKeyUpCapture(e);
      props.callbacks.onKeyUpCapture?.(e);
    },
    onMouseDown: (e: MouseEvent<HTMLDivElement>) =>
      ev().focusMouse.onMouseDown(e),
    onMouseDownCapture: (e: MouseEvent<HTMLDivElement>) => {
      const suite = ev();
      runtime.beginMousePress();
      runtime.clearOwnedPressGesture();
      runtime.setExternalMouseGesture(e.defaultPrevented);

      if (!runtime.externalMouseGestureActive) markViewUse(e);
      const targetElement = getDropCursorTargetElement(e.target);
      const voidTarget = closestShadowAware(
        targetElement,
        '[data-editor-node][data-editor-void="true"]'
      );
      const inlineVoidTarget =
        voidTarget?.getAttribute('data-editor-inline') === 'true';
      const draggableTarget = closestShadowAware(
        targetElement,
        '[draggable="true"]'
      );
      const draggableInlineVoidTarget =
        inlineVoidTarget &&
        (voidTarget?.getAttribute('draggable') === 'true' ||
          Boolean(
            draggableTarget &&
            voidTarget &&
            containsShadowAware(voidTarget, draggableTarget)
          ));
      const selectableOwnerTarget = Boolean(
        resolveEditableSelectableOwnerClickTarget(editor, e.target)
      );

      if (
        runtime.externalMouseGestureActive ||
        draggableInlineVoidTarget ||
        selectableOwnerTarget
      ) {
        suite.focusMouse.onMouseDownCapture(e);
      } else if (inlineVoidTarget) {
        suite.rootInteraction.onMouseDownCapture(e);
        suite.focusMouse.onMouseDownCapture(e);
      } else {
        suite.focusMouse.onMouseDownCapture(e);
        suite.rootInteraction.onMouseDownCapture(e);
      }
      props.callbacks.onMouseDownCapture?.(e);
    },
    onMouseMoveCapture: (e: MouseEvent<HTMLDivElement>) => {
      if (!runtime.externalMouseGestureActive) {
        ev().rootInteraction.onMouseMoveCapture(e);
      }
      props.callbacks.onMouseMoveCapture?.(e);
    },
    onMouseUp: (e: MouseEvent<HTMLDivElement>) => ev().focusMouse.onMouseUp(e),
    onMouseUpCapture: (e: MouseEvent<HTMLDivElement>) => {
      runtime.duringEditableMouseUp(() => {
        if (!runtime.externalMouseGestureActive) {
          ev().rootInteraction.onMouseUpCapture(e);
        }
        props.callbacks.onMouseUpCapture?.(e);
      });
      runtime.setExternalMouseGesture(false);
    },
    onPaste: (e: React.ClipboardEvent<HTMLDivElement>) =>
      ev().clipboard.onPaste(e),
  };

  const ownedEventBindings = guardForeignSurfaceEvents(
    rawEventBindings,
    activateCopyChain,
    { editor, getOnKeyDown: () => props.onKeyDown }
  );

  let baseCleanups: Array<() => void> = [];

  const schedulePendingInsertionMarksSync = () => {
    if (!connected || !runtime.rootRef.current) return;
    const marks = editor.read((stateView) => stateView.marks());
    const hasPending = EDITOR_TO_PENDING_INSERTION_MARKS.has(editor);

    if (marks === null && !hasPending) {
      lastPendingMarksCheckKey = null;
      lastHasPendingMarks = false;
      return;
    }
    if (
      marks === lastPendingMarksCheckKey &&
      hasPending === lastHasPendingMarks
    ) {
      return;
    }
    lastPendingMarksCheckKey = marks;
    lastHasPendingMarks = hasPending;
    cancelPendingInsertionMarks?.();
    cancelPendingInsertionMarks = domPhaseScheduler.schedule(
      'model',
      'pending-insertion-marks',
      () => {
        cancelPendingInsertionMarks = undefined;
        syncPendingInsertionMarks({
          editor,
          marks: editor.read((stateView) => stateView.marks()),
        });
        lastHasPendingMarks = EDITOR_TO_PENDING_INSERTION_MARKS.has(editor);
      },
      { timing: 'timeout' }
    );
  };

  const surfaceSlots = createEditableSurfaceSlots({
    getProps,
    repair,
    runtime,
    schedulePendingInsertionMarksSync,
    syncDOMSelectionToEditor,
  });

  const maybeClaimAutoFocus = () => {
    const root = rootRef.current;

    if (!root || !props.autoFocus || (!props.readOnlyProp && props.readOnly)) {
      return;
    }
    const lastCommit = getLastCommit(getRuntimeOwner(editor));
    const viewRoot = toInternalRoot(editor.read((s) => s.view.root()));
    const changedRoots = lastCommit
      ? getInternalDocumentChangeRootKeys(lastCommit.changes)
      : [];
    const replayCausedMount =
      !!lastCommit &&
      lastCommit.tags.includes('historic') &&
      (changedRoots.length === 0 || changedRoots.includes(viewRoot));

    if (!runtime.claimAutoFocus()) return;
    if (replayCausedMount) return;

    if (props.readOnlyProp) {
      root.focus({ preventScroll: true });
      return;
    }

    editor.api.dom.focus();
  };

  const syncDynamicSlots = () => {
    surfaceSlots.sync();
    if (props.nestedHost || nestedSurface) {
      ensureNestedSurface().syncNestedHost(props.nestedHost);
    }
  };

  const noop = () => {};
  const handleComposingChange = (next: boolean) => {
    setComposing(next);
    props.onComposingChange?.(next);
  };

  const syncRuntimeConfig = () => {
    runtime.update({
      historyScope: props.runtimeContext?.historyScope ?? null,
      nodeSelectionFocus: props.nodeSelectionFocus,
      onComposingChange: handleComposingChange,
      onDropResult: props.onDropResult ?? noop,
      onHistoryReplay: props.onHistoryReplay ?? noop,
      onPasteResult: props.onPasteResult ?? noop,
      onPointerSelectionEnd: props.onPointerSelectionEnd,
      onViewportBackedSelectionChange: setExplicitViewportBackedSelection,
      providerHistoryFocus: props.runtimeContext?.completeHistoryReplay ?? null,
      readOnly: props.readOnly,
      viewportRuntime: props.viewportRuntime,
    });
  };

  syncRuntimeConfig();

  const syncForwardedRef = () => {
    if (lastForwardedRef === boundForwardedRef) return;
    const currentRoot = runtime.rootRef.current;

    if (boundForwardedRef !== undefined) {
      assignForwardedRef(boundForwardedRef, null);
    }
    boundForwardedRef = currentRoot ? lastForwardedRef : undefined;
    if (currentRoot) {
      assignForwardedRef(boundForwardedRef, currentRoot);
    }
  };

  const syncEnclosingRuntime = (nextEnclosing: EditableDOMRuntime | null) => {
    if (boundEnclosingRuntime === nextEnclosing && stopEnclosingRuntime) return;
    stopEnclosingRuntime?.();
    boundEnclosingRuntime = nextEnclosing;
    stopEnclosingRuntime = registerEnclosingEditableRuntime(
      runtime,
      nextEnclosing
    );
  };

  const mountInsertion = () => {
    insertionMounted = true;
    syncEnclosingRuntime(props.enclosingRuntime ?? null);

    return () => {
      insertionMounted = false;
      stopEnclosingRuntime?.();
      stopEnclosingRuntime = null;
      boundEnclosingRuntime = null;
    };
  };

  const syncProps = (nextProps: EditableSurfaceLiveProps) => {
    props = nextProps;
    lastForwardedRef = nextProps.forwardedRef;
    runtime.historyScope = nextProps.runtimeContext?.historyScope ?? null;
    lifecycleGen += 1;
    if (insertionMounted) {
      syncEnclosingRuntime(nextProps.enclosingRuntime ?? null);
    }
    if (!handlerAttached) attachRootHandler();
  };

  const syncLayout = () => {
    props.selectorContext.flushDeferred();
    syncForwardedRef();
    runtime.importUnreadPressCaret();
    syncRuntimeConfig();
    if (connected) syncDynamicSlots();
    maybeClaimAutoFocus();
    lastReconcileCleanup?.();
    lastReconcileCleanup = reconciler.reconcileAfterRender();
    repair.flushAfterRender();
    schedulePendingInsertionMarksSync();
    if (props.shouldClearExplicitViewportSelection) {
      setExplicitViewportBackedSelection(false);
    }
    props.onSyncLayout?.();
  };

  const connect = () => {
    lifecycleGen += 1;
    if (!handlerAttached) attachRootHandler();
    connected = true;
    syncRuntimeConfig();
    const disposeSelectionImport = runtime.installDisposable(
      'selection-import',
      () => {
        scheduleOnDOMSelectionChange.cancel();
        onDOMSelectionChange.cancel();
        endHiddenAnchorPress(inputController);
      }
    );
    if (hasFreshPendingDOMSelectionImport(inputController, editor)) {
      scheduleOnDOMSelectionChange();
    }

    setEditorTargetRuntime(editor, {
      resolveImplicitTarget(_editor, request) {
        return resolveEditableImplicitTarget({
          editor,
          inputController,
          request,
          scheduleSelectionSync: (callback) => {
            const receipt = getPlacementGeneration(editor);
            domPhaseScheduler.schedule(
              'selection-repair',
              'implicit-target-selection-sync',
              () => {
                if (
                  getDeferredSelectionWriteStatus({
                    editable: rootRef.current,
                    editor,
                    inputController,
                    receipt,
                  }) !== 'ready'
                ) {
                  return;
                }
                callback();
              },
              { timing: 'timeout' }
            );
          },
          syncDOMSelectionToEditor,
        });
      },
    });

    baseCleanups = [
      runtime.connect(),
      disposeSelectionImport,
      () => setEditorTargetRuntime(editor, null),
      connectRuntimeBrowserHandle(
        runtime,
        repair.forceRender,
        () => eventSuite?.input.flushPendingNativeTextInput(),
        isViewportBackedSelection,
        () => props.viewportRuntime?.scrollToPath
      ),
      connectEditableRootGlobalLifecycle({
        getReadOnly: () => props.readOnly,
        runtime,
        scrollSelectionIntoView,
      }),
      runtime.onInteractive(() => {
        const suite = ensureEventSuite();
        const stopInput = suite.input.connect();
        const stopClipboard = suite.clipboard.connectOutsideClipboard();
        const inactiveCleanups: Array<() => void> = [];
        const inactive = props.inactiveSelection;

        if (inactive) {
          const { sourceId, store } = inactive;
          const decoStore = props.decorationStore;

          if (decoStore) {
            for (const source of [
              createPliteInactiveSelectionDecorationSource(
                editor,
                store,
                `core:inactive-selection:${sourceId}`
              ),
              createPliteGridSelectionDecorationSource(
                editor,
                `core:grid-selection:${sourceId}`
              ),
              createPliteMultiRangeSelectionDecorationSource(
                editor,
                `core:multi-range-selection:${sourceId}`
              ),
            ]) {
              inactiveCleanups.push(decoStore.registerSource(source));
            }
          }
          let boundDoc: Document | null = null;
          let stopFocus: (() => void) | null = null;
          const bindFocusDoc = () => {
            const doc =
              (runtime.rootElement ?? mountedRootRef.current)?.ownerDocument ??
              globalThis.document;

            if (!doc || doc === boundDoc) return;
            stopFocus?.();
            boundDoc = doc;
            stopFocus = registerPliteInactiveSelectionFocus(doc, store);
          };

          bindFocusDoc();
          inactiveCleanups.push(
            runtime.subscribeHostFacts(bindFocusDoc),
            () => {
              stopFocus?.();
              stopFocus = null;
              boundDoc = null;
            }
          );
        }

        return () => {
          for (let i = inactiveCleanups.length - 1; i >= 0; i -= 1) {
            inactiveCleanups[i]?.();
          }
          stopClipboard();
          stopInput();
        };
      }),
    ];

    syncDynamicSlots();

    return () => {
      connected = false;
      cancelPendingInsertionMarks?.();
      cancelPendingInsertionMarks = undefined;
      lastReconcileCleanup?.();
      lastReconcileCleanup = undefined;

      const suiteToDispose = eventSuite;
      const nestedToDispose = nestedSurface;
      const toRun: Array<() => void> = [
        ...baseCleanups,
        ...surfaceSlots.drainDisposers(),
        () => nestedToDispose?.dispose(),
        () => suiteToDispose?.dispose(),
      ];

      baseCleanups = [];
      eventSuite = null;
      nestedSurface = null;

      runCleanupsLifo(toRun, 'EditableSurfaceController');

      // Detach DOM children / clear holder once React has removed the node.
      lifecycleGen += 1;
      const cleanupGen = lifecycleGen;

      queueMicrotask(() => {
        if (connected || lifecycleGen !== cleanupGen) return;
        const detachedRoot = lastRoot;

        if (detachedRoot) {
          if (!detachedRoot.isConnected) {
            if (ELEMENT_TO_NODE.get(detachedRoot) === editor) {
              ELEMENT_TO_NODE.delete(detachedRoot);
            }
            detachedRoot.replaceChildren();
          }
          lastRoot = null;
        }
        handlerAttached = false;
        holder.clear();
      });
    };
  };

  return {
    activateCopyChain,
    connect,
    mountInsertion,
    ownedEventBindings,
    rootRefCallback: holder.callback,
    runtime,
    syncLayout,
    syncProps,
  };
};
