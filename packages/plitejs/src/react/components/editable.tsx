import React, {
  useCallback,
  useContext,
  useEffect,
  useInsertionEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { type NodeKey, type Path, type Range, RangeApi } from '../..';
import {
  closestShadowAware,
  type DOMRange,
  getSelection,
  isComposingKeyEvent,
  isDOMElement,
} from '../../dom';
import { scrollDOMRangeFocusIntoViewIfNeeded } from '../../dom/internal';
import { PliteContentRootContext } from '../context';
import { useDecorationManager } from '../decoration-context';
import {
  ARIA_MULTILINE_ROLES,
  ARIA_READONLY_ROLES,
  resolveEffectiveRole,
} from '../editable/aria-roles';
import {
  EditableDOMRuntime,
  type EditableDropResult,
  type EditableHistoryReplayEvent,
  type EditablePasteResult,
  type EditablePointerSelectionEndHandler,
  isEditableDOMSelectionPartial,
  type NodeSelectionFocus,
} from '../editable/editable-dom-runtime';
import {
  createEditableSurfaceController,
  type EditableSurfaceLiveProps,
} from '../editable/editable-surface-controller';
import { connectEditableUnmountFocus } from '../editable/editable-surface-slots';
import type {
  EditableRepairRequest,
  InputIntent,
} from '../editable/input-controller';
import { guardForeignSurfaceEvents } from '../editable/interaction-owner';
import { applyUserKeyDownHandler } from '../editable/keyboard-input-strategy';
import {
  getSelectionDOMRange,
  subscribeSharedEditorViewState,
  toInternalRoot,
} from '../editable/runtime-editor-api';
import {
  readRuntimeSelection,
  readRuntimeSelectionRange,
} from '../editable/runtime-selection-state';
import {
  EditableDOMRuntimeContext,
  useEditableDOMRuntime,
} from '../hooks/use-claim-editable-dom-commit';
import { ComposingContext } from '../hooks/use-editor-composing';
import { useEditorContext } from '../hooks/use-editor-context';
import {
  ReadOnlyScopeContext,
  type ReadOnlyScope,
} from '../hooks/use-editor-read-only';
import { useRequiredEditorSelectorContext } from '../hooks/use-editor-selector';
import { useImperativeTextFlow, useRootHydrated } from '../hooks/use-hydrated';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import {
  PliteRuntimeContext,
  useEditingAreaRuntimeContextValue,
  useOptionalPliteRuntimeContext,
} from '../hooks/use-plite-runtime';
import type { PliteInactiveSelectionStore } from '../inactive-selection';
import { ReactEditor } from '../plugin/react-editor';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { recordPliteReactRender } from '../render-profiler';
import { useOptionalPliteViewContext } from '../view-context';
import type { MountedTopLevelRange } from '../viewport-commands';
import type { EditorDOMSpec } from './editable-block-flow-spec';
import {
  EditableDOMCommitFence,
  EditableDOMHostCommitFence,
} from './editable-dom-commit-fence';
import {
  type EditableBlockEnv,
  EditableBlockEnvContext,
} from './editable-text-flow';

export type EditableViewportScrollAlign = 'auto' | 'center' | 'end' | 'start';

export type EditableViewportRuntime = {
  mountedTopLevelNodeKeys: ReadonlySet<NodeKey> | null;
  mountedTopLevelRanges?: readonly MountedTopLevelRange[];
  scrollToPath?: (path: Path, align?: EditableViewportScrollAlign) => boolean;
  type: 'virtualized';
};

export type EditableHandlerResult = boolean | EditableRepairRequest | void;

/**
 * What an editable passes each DOM handler after its event. `editor` is the
 * view whose editable runs the handler, such as a content root's.
 */
export type EditableHandlerContext = {
  editor: ReactRuntimeEditor;
};

export type EditableInputEventContext = EditableHandlerContext & {
  data: unknown;
  event?: InputEvent | React.KeyboardEvent<HTMLDivElement>;
  inputType?: string;
  intent: InputIntent | null;
  native: boolean;
  selection: Range | null;
};

export type EditableDOMBeforeInputContext = EditableInputEventContext & {
  event: InputEvent;
  inputType: string;
};

export type EditableDOMBeforeInputHandler = (
  event: InputEvent,
  context: EditableDOMBeforeInputContext
) => EditableHandlerResult;

export type EditableKeyDownHandler = (
  event: React.KeyboardEvent<HTMLDivElement>,
  context: EditableHandlerContext
) => EditableHandlerResult;

// React runs this layout effect before the pane's children's and connects the
// pane after them, so the history step recorder credits the edits its
// children make on mount to this pane. A pane that Activity hides runs no
// layout effect, so it never takes that credit.
const INTERACTIVE_KEYDOWN_TARGET_SELECTOR =
  'input, textarea, select, button, [contenteditable="true"], [contenteditable=""], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-editor]';

const LEGACY_KEYBOARD_EVENT_KEYS = ['charCode', 'keyCode', 'which'] as const;

const createReadOnlySyntheticKeyDownEvent = (
  nativeEvent: KeyboardEvent,
  currentTarget: HTMLDivElement
): React.KeyboardEvent<HTMLDivElement> => {
  let propagationStopped = false;
  const legacyRecord = nativeEvent as unknown as Record<string, number>;
  const legacyFields = Object.fromEntries(
    LEGACY_KEYBOARD_EVENT_KEYS.map((key) => [key, legacyRecord[key] ?? 0])
  );

  return {
    ...legacyFields,
    altKey: nativeEvent.altKey,
    bubbles: nativeEvent.bubbles,
    cancelable: nativeEvent.cancelable,
    code: nativeEvent.code,
    ctrlKey: nativeEvent.ctrlKey,
    currentTarget,
    defaultPrevented: nativeEvent.defaultPrevented,
    detail: nativeEvent.detail,
    eventPhase: nativeEvent.eventPhase,
    getModifierState: (key: string) => nativeEvent.getModifierState(key),
    isDefaultPrevented: () => nativeEvent.defaultPrevented,
    isPropagationStopped: () => propagationStopped,
    isTrusted: nativeEvent.isTrusted,
    key: nativeEvent.key,
    locale: '',
    location: nativeEvent.location,
    metaKey: nativeEvent.metaKey,
    nativeEvent,
    persist: () => {},
    preventDefault: () => {
      // native-override: forward synthetic preventDefault to the native document keydown event
      nativeEvent.preventDefault();
    },
    repeat: nativeEvent.repeat,
    shiftKey: nativeEvent.shiftKey,
    stopPropagation: () => {
      propagationStopped = true;
      nativeEvent.stopPropagation();
    },
    target: currentTarget,
    timeStamp: nativeEvent.timeStamp,
    type: nativeEvent.type,
    view: nativeEvent.view as unknown as React.AbstractView,
  } as unknown as React.KeyboardEvent<HTMLDivElement>;
};

const readEditableReadOnly = (
  editor: ReactRuntimeEditor,
  readOnlyProp: boolean
) => readOnlyProp || editor.read.view.isBlocksReadOnly();

const HistoryStepPane = ({ runtime }: { runtime: EditableDOMRuntime }) => {
  const register = useOptionalPliteRuntimeContext()?.registerHistoryStepPane;

  useIsomorphicLayoutEffect(() => register?.(runtime), [register, runtime]);

  return null;
};

/**
 * Editable.
 */

export const EditableDOMRoot = (
  props: {
    children?: React.ReactNode;
    deferNativeTextInputRepair?: boolean;
    domSpecElement?: EditorDOMSpec<any>['element'];
    effectiveRole?: string | null;
    hasStructuralDecorations?: boolean;
    inactiveSelection?: {
      sourceId: string;
      store: PliteInactiveSelectionStore;
    } | null;
    isFlowVirtualized?: boolean;
    viewportRuntime?: EditableViewportRuntime | null;
    ignoreBlankEditableRootClicks?: boolean;
    nodeSelectionFocus?: NodeSelectionFocus;
    onComposingChange?: (composing: boolean) => void;
    onDOMBeforeInput?: EditableDOMBeforeInputHandler;
    onHistoryReplay?: (event: EditableHistoryReplayEvent) => void;
    onKeyDown?: EditableKeyDownHandler;
    onDropResult?: (result: EditableDropResult) => void;
    onPasteResult?: (result: EditablePasteResult) => void;
    onPointerSelectionEnd?: EditablePointerSelectionEndHandler;
    onSyncLayout?: () => void;
    onUnmountCleanup?: () => void;
    readOnly?: boolean;
    scrollSelectionIntoView?: (
      editor: ReactRuntimeEditor,
      domRange: DOMRange
    ) => void;
    as?: React.ElementType;
    disableDefaultStyles?: boolean;
    usesNativeBlockFlow?: boolean;
  } & Omit<React.ComponentPropsWithRef<'div'>, 'children' | 'onKeyDown'>
) => {
  const { ref: forwardedRef, ...editableProps } = props;
  recordPliteReactRender({ kind: 'editable' });

  const {
    autoFocus,
    children: customChildren,
    deferNativeTextInputRepair = false,
    domSpecElement,
    effectiveRole: precomputedEffectiveRole,
    hasStructuralDecorations,
    inactiveSelection = null,
    isFlowVirtualized = false,
    viewportRuntime = null,
    ignoreBlankEditableRootClicks = false,
    nodeSelectionFocus,
    onComposingChange,
    onKeyDown,
    onDOMBeforeInput,
    onHistoryReplay,
    onDropResult,
    onPasteResult,
    onPointerSelectionEnd,
    onSyncLayout,
    onUnmountCleanup,
    readOnly: readOnlyProp = false,
    scrollSelectionIntoView = defaultScrollSelectionIntoView,
    style: userStyle = {},
    as: Component = 'div',
    disableDefaultStyles = false,
    usesNativeBlockFlow = false,
    ...attributes
  } = editableProps;

  const editor = useEditorContext();
  const enclosingRuntime = useEditableDOMRuntime();
  const pliteRuntimeContext = useOptionalPliteRuntimeContext();
  const selectorContext = useRequiredEditorSelectorContext();
  const decorationStore = useDecorationManager();
  const { owner: contentRootOwner } = useContext(PliteContentRootContext);
  const viewContext = useOptionalPliteViewContext();
  const editingAreaRuntime = useEditingAreaRuntimeContextValue();
  const inheritedReadOnlyScope = useContext(ReadOnlyScopeContext);
  const hydrated = useRootHydrated();
  const canRenderImperativeTextFlow = useImperativeTextFlow();
  const hasViewSelection = Boolean(inheritedReadOnlyScope.hasViewSelection);

  const readOnlyPropRef = useRef(readOnlyProp);
  const committedReadOnlyRef = useRef<boolean | null>(null);
  const readReadOnly = () => readEditableReadOnly(editor, readOnlyProp);
  const readOnly = useSyncExternalStore(
    useCallback(
      (listener) =>
        subscribeSharedEditorViewState(editor, 'readOnly', () => {
          if (
            readEditableReadOnly(editor, readOnlyPropRef.current) ===
            committedReadOnlyRef.current
          ) {
            return;
          }

          listener();
        }),
      [editor]
    ),
    readReadOnly,
    readReadOnly
  );

  const [isComposing, setIsComposing] = useState(false);
  const [explicitViewportBackedSelection, setExplicitViewportBackedSelection] =
    useState(false);
  const [, forceRender] = useReducer((s: number) => s + 1, 0);

  const editorRoot = toInternalRoot(editor.read((state) => state.view.root()));
  const modelViewportBackedSelection =
    viewportRuntime !== null &&
    isEditableDOMSelectionPartial({
      viewportRuntime,
      editor,
      selection: readRuntimeSelectionRange(editor),
    });
  const viewportBackedSelection =
    explicitViewportBackedSelection || modelViewportBackedSelection;
  const shouldClearExplicitViewportSelection =
    explicitViewportBackedSelection && !modelViewportBackedSelection;

  const liveProps: EditableSurfaceLiveProps = {
    autoFocus,
    callbacks: attributes,
    contentRootOwner,
    decorationStore,
    deferNativeTextInputRepair,
    editorRoot,
    enclosingRuntime,
    forwardedRef,
    ignoreBlankEditableRootClicks,
    inactiveSelection,
    nestedHost: viewContext?.nestedHost,
    nodeSelectionFocus,
    onComposingChange,
    onDOMBeforeInput,
    onDropResult,
    onHistoryReplay,
    onKeyDown,
    onPasteResult,
    onPointerSelectionEnd,
    onSyncLayout,
    readOnly,
    readOnlyProp,
    runtimeContext: pliteRuntimeContext,
    scrollSelectionIntoView,
    selectorContext,
    shouldClearExplicitViewportSelection,
    usesNativeBlockFlow,
    viewportBackedSelection,
    viewportRuntime,
  };

  const mountedRootRef = useRef<HTMLDivElement | null>(null);

  const controller = useMemo(
    () =>
      createEditableSurfaceController({
        forceRender,
        initialProps: liveProps,
        mountedRootRef,
        runtime: new EditableDOMRuntime({ editor }),
        setComposing: setIsComposing,
        setExplicitViewportBackedSelection,
      }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- [P0 behavior-boundary] Editor identity owns the runtime and imperative surface controller; syncProps/syncLayout keep live props updated without recreating them.
    [editor]
  );
  const { runtime } = controller;

  const onUnmountCleanupRef = useRef(onUnmountCleanup);
  const activeControllerRef = useRef<{
    controller: typeof controller;
    disconnect: (() => void) | null;
  }>({ controller, disconnect: null });

  // Phase 1 (insertion): Activity-surviving enclosing runtime & live prop sync.
  useInsertionEffect(() => controller.mountInsertion(), [controller]);
  useInsertionEffect(() => {
    readOnlyPropRef.current = readOnlyProp;
    committedReadOnlyRef.current = readOnly;
    onUnmountCleanupRef.current = onUnmountCleanup;
    controller.syncProps(liveProps);
  });

  // Phase 2 (layout): mount-lifetime focus guard + controller LIFO chain.
  useIsomorphicLayoutEffect(() => {
    const releaseUnmountFocus = connectEditableUnmountFocus(mountedRootRef);
    const active = activeControllerRef.current;

    active.disconnect = active.controller.connect();

    return () => {
      active.controller.runtime.restorePrunedLineBeforeUnbind();
      active.disconnect?.();
      active.disconnect = null;
      onUnmountCleanupRef.current?.();
      releaseUnmountFocus();
    };
  }, []);
  useIsomorphicLayoutEffect(() => {
    const active = activeControllerRef.current;

    if (active.controller !== controller) {
      active.disconnect?.();
      active.controller = controller;
      active.disconnect = controller.connect();
    }
    controller.syncLayout();
  });

  const supportsBeforeInput = useSyncExternalStore(
    runtime.subscribeHostFacts,
    () => runtime.supportsBeforeInput,
    () => true
  );
  const replacementInputFeaturesAllowed = !hydrated || supportsBeforeInput;
  const blockEnv = useMemo<EditableBlockEnv | null>(
    () =>
      hasStructuralDecorations !== undefined
        ? {
            canRenderImperativeTextFlow,
            decorationStore,
            domSpecElement,
            editableRuntime: runtime,
            editor,
            hasStructuralDecorations,
            hydrated,
            selectorContext,
          }
        : null,
    [
      canRenderImperativeTextFlow,
      decorationStore,
      domSpecElement,
      editor,
      hasStructuralDecorations,
      hydrated,
      runtime,
      selectorContext,
    ]
  );

  const guardedAttributes = guardForeignSurfaceEvents(
    attributes,
    controller.activateCopyChain
  );

  const role = guardedAttributes.role ?? 'textbox';
  const effectiveRole =
    precomputedEffectiveRole !== undefined
      ? precomputedEffectiveRole
      : resolveEffectiveRole(guardedAttributes.role);
  const ariaMultiline =
    guardedAttributes['aria-multiline'] !== undefined
      ? guardedAttributes['aria-multiline']
      : effectiveRole !== null && ARIA_MULTILINE_ROLES.has(effectiveRole)
        ? true
        : undefined;
  const ariaReadOnly =
    guardedAttributes['aria-readonly'] !== undefined
      ? guardedAttributes['aria-readonly']
      : readOnly &&
          effectiveRole !== null &&
          ARIA_READONLY_ROLES.has(effectiveRole)
        ? true
        : undefined;

  const editableReadOnlyScope = useMemo<ReadOnlyScope>(
    () => ({
      explicitOverride: inheritedReadOnlyScope.explicitOverride,
      hasViewSelection: inheritedReadOnlyScope.hasViewSelection,
      readOnly,
      viewLockScope: inheritedReadOnlyScope.viewLockScope,
    }),
    [
      inheritedReadOnlyScope.explicitOverride,
      inheritedReadOnlyScope.hasViewSelection,
      inheritedReadOnlyScope.viewLockScope,
      readOnly,
    ]
  );

  const domEditable =
    !readOnly &&
    guardedAttributes.contentEditable !== false &&
    guardedAttributes.contentEditable !== 'false';
  const isDisabled =
    guardedAttributes['aria-disabled'] === true ||
    guardedAttributes['aria-disabled'] === 'true';

  useEffect(() => {
    if (!readOnly || isDisabled || !onKeyDown) return undefined;

    const root = mountedRootRef.current;
    const ownerDocument = root?.ownerDocument;

    if (!root || !ownerDocument) return undefined;

    const handleDocumentKeyDown = (nativeEvent: KeyboardEvent) => {
      const currentRoot = mountedRootRef.current;

      if (
        !currentRoot ||
        nativeEvent.defaultPrevented ||
        isComposingKeyEvent(nativeEvent)
      ) {
        return;
      }

      const eventTarget = nativeEvent.target;

      if (eventTarget instanceof Node && currentRoot.contains(eventTarget)) {
        return;
      }
      if (
        isDOMElement(eventTarget) &&
        closestShadowAware(eventTarget, INTERACTIVE_KEYDOWN_TARGET_SELECTOR)
      ) {
        return;
      }

      const domSelection = getSelection(
        ReactEditor.resolveDocumentOrShadowRoot(editor) ??
          currentRoot.ownerDocument
      );

      if (
        !domSelection ||
        domSelection.rangeCount === 0 ||
        !domSelection.anchorNode ||
        !domSelection.focusNode ||
        !ReactEditor.hasEditableTarget(editor, domSelection.anchorNode) ||
        !ReactEditor.hasEditableTarget(editor, domSelection.focusNode)
      ) {
        return;
      }

      applyUserKeyDownHandler({
        editor,
        event: createReadOnlySyntheticKeyDownEvent(nativeEvent, currentRoot),
        handler: onKeyDown,
        suppressRepair: true,
      });
    };

    ownerDocument.addEventListener('keydown', handleDocumentKeyDown);

    return () => {
      ownerDocument.removeEventListener('keydown', handleDocumentKeyDown);
    };
  }, [editor, isDisabled, onKeyDown, readOnly]);

  const wrappedChildren = blockEnv ? (
    <EditableBlockEnvContext value={blockEnv}>
      {customChildren}
    </EditableBlockEnvContext>
  ) : (
    customChildren
  );

  const surfaceElement = (
    <Component
      translate="no"
      {...guardedAttributes}
      aria-multiline={ariaMultiline}
      aria-readonly={ariaReadOnly}
      role={role}
      autoCapitalize={
        replacementInputFeaturesAllowed
          ? guardedAttributes.autoCapitalize
          : 'false'
      }
      autoCorrect={
        replacementInputFeaturesAllowed
          ? guardedAttributes.autoCorrect
          : 'false'
      }
      contentEditable={domEditable}
      data-editor-viewport-selection={
        viewportBackedSelection ? 'viewport-backed' : undefined
      }
      data-editor
      data-editor-node="value"
      data-editor-root={editorRoot}
      data-editor-virtualized={isFlowVirtualized ? 'true' : undefined}
      {...controller.ownedEventBindings}
      ref={controller.rootRefCallback}
      // Keep server markup and the first client render identical. Once
      // hydration completes, mounted-root facts can disable replacement
      // features in browsers without `beforeinput`.
      spellCheck={
        replacementInputFeaturesAllowed ? guardedAttributes.spellCheck : false
      }
      style={{
        ...(disableDefaultStyles
          ? {}
          : {
              position: 'relative',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'break-word',
              // Keep the public editable root visible and hittable.
              zIndex: 0,
            }),
        // Allow for passed-in styles to override anything.
        ...userStyle,
        // Projected selections own caret paint even with custom styles.
        ...(hasViewSelection ? { caretColor: 'transparent' } : {}),
      }}
      suppressContentEditableWarning
    >
      <PliteRuntimeContext value={editingAreaRuntime}>
        {usesNativeBlockFlow ? (
          wrappedChildren
        ) : (
          <EditableDOMCommitFence runtime={runtime}>
            {wrappedChildren}
          </EditableDOMCommitFence>
        )}
      </PliteRuntimeContext>
    </Component>
  );

  return (
    <ReadOnlyScopeContext value={editableReadOnlyScope}>
      <ComposingContext value={isComposing}>
        <EditableDOMRuntimeContext value={runtime}>
          <HistoryStepPane runtime={runtime} />
          <EditableDOMHostCommitFence activeOnly runtime={runtime}>
            {surfaceElement}
          </EditableDOMHostCommitFence>
        </EditableDOMRuntimeContext>
      </ComposingContext>
    </ReadOnlyScopeContext>
  );
};

export const defaultScrollSelectionIntoView = (
  editor: ReactRuntimeEditor,
  domRange: DOMRange
) => {
  const selection = getSelectionDOMRange(editor, readRuntimeSelection(editor));
  const isBackward = Boolean(selection && RangeApi.isBackward(selection));

  scrollDOMRangeFocusIntoViewIfNeeded(domRange, isBackward);
};
