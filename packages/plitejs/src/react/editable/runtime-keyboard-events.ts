import { type KeyboardEvent, useCallback } from 'react';

import { type NodeKey, type Point, type Selection, SelectionApi } from '../..';
import { rootNodesOf } from '../../core/change/document-index';
import {
  createDOMGeometryKernel,
  type DOMPhaseScheduler,
  findDOMRootRuntime,
  findExternalTextSurface,
  hasComposingForeignSurfaceForRoot,
  resolveWritingAxesInRoot,
} from '../../dom/internal';
import { resolveDOMPointInRoot } from '../../dom/plugin/dom-editor';
import { getEventTargetInRoot } from '../../dom/plugin/dom-root-runtime';
import { isPasteWithoutFormatting } from '../../dom/utils/hotkeys';
import type { EditableKeyDownHandler } from '../components/editable';
import { useOptionalPliteRuntimeContext } from '../hooks/use-plite-runtime';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { profilePliteReactDuration } from '../render-profiler';
import { MAIN_ROOT_KEY } from '../root-key';
import { readPliteViewSelection } from '../view-selection';
import type { MountedTopLevelRange } from '../viewport-commands';
import { getSelectableOwnerVerticalNavigationTarget } from './caret-engine';
import {
  getContentRootVerticalMoveTarget,
  readContentRootAwareSelection,
  shouldModelOwnContentRootVerticalSelection,
} from './content-root-navigation';
import { getHiddenAnchor } from './dom-coverage-selection';
import {
  isMountedPlainVerticalLargeDocumentMovement,
  shouldModelOwnPlainVerticalDOMCoveragePlugin,
  shouldModelOwnPlainVerticalLargeDocumentPlugin,
} from './dom-coverage-vertical-selection';
import {
  type EditableDOMRuntime,
  findMountedEditableDOMRuntime,
} from './editable-dom-runtime';
import { prepareEditableKeyDownKernel } from './editing-kernel';
import {
  isNativeTextControlTarget,
  isPlainVerticalDocumentBoundary,
} from './input-controller';
import {
  type EditableInputController,
  getModelOwnedTextInputGuard,
  getSelectionSource,
  recordEditableInputIntent,
  recordEditablePlainPasteShortcut,
  recordEditableUserGesture,
} from './input-state';
import {
  findNestedEditable,
  isInteractiveEditableTarget,
  type NestedEditable,
} from './interaction-owner';
import { applyEditableKeyDown } from './keyboard-input-strategy';
import { moveByRenderedLines } from './rendered-line-motion';
import {
  getSnapshot as editorGetSnapshot,
  getSelectionDOMRange,
  toInternalRoot,
} from './runtime-editor-api';
import type { EditableEventRuntimeCore } from './runtime-event-engine';
import { resolveViewBoundaryDOMPoint } from './selection-projected-dom';

const WHITESPACE_KEY_RE = /\s/;
const MODIFIER_ONLY_KEYS = new Set([
  'Alt',
  'AltGraph',
  'CapsLock',
  'Control',
  'Fn',
  'FnLock',
  'Meta',
  'NumLock',
  'ScrollLock',
  'Shift',
  'Symbol',
  'SymbolLock',
]);

const getVerticalNavigationFocus = (
  editor: ReactRuntimeEditor,
  selection: Selection
): Point | null =>
  readPliteViewSelection(editor)?.focus.point ??
  (selection && SelectionApi.isText(selection)
    ? selection.focus
    : selection && SelectionApi.isMultiRange(selection)
      ? selection.ranges[selection.primaryIndex].focus
      : null);

const resolveVerticalGoalX = (
  editor: ReactRuntimeEditor,
  focus: Point
): number | null => {
  try {
    const root = editor.api.dom.root() ?? editor.api.dom.resolveDOMNode(editor);
    const boundary = readPliteViewSelection(editor)?.focus;
    const point = boundary
      ? resolveViewBoundaryDOMPoint(editor, boundary)
      : resolveDOMPointInRoot(editor, focus);

    return root && point
      ? createDOMGeometryKernel({ root }).verticalNavigationX(point)
      : null;
  } catch {
    return null;
  }
};

const isProjectedSelectionCaptureKey = (event: KeyboardEvent<HTMLDivElement>) =>
  event.shiftKey &&
  (event.key === 'ArrowUp' ||
    event.key === 'ArrowDown' ||
    event.key === 'ArrowLeft' ||
    event.key === 'ArrowRight');

const isProjectedEditingCaptureKey = (event: KeyboardEvent<HTMLDivElement>) =>
  !event.altKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  (event.key === 'Backspace' ||
    event.key === 'Delete' ||
    event.key === 'Enter');

const isNestedViewReadOnly = (
  nested: Extract<NestedEditable, { kind: 'view' }>
) =>
  nested.view.read.view.isReadOnly() ||
  (findMountedEditableDOMRuntime(nested.element)?.readOnly ??
    nested.element.getAttribute('aria-readonly') === 'true');

const shouldFlushPendingNativeTextInputForKeyDown = (
  decision: ReturnType<typeof prepareEditableKeyDownKernel>,
  event: KeyboardEvent<HTMLDivElement>
) => {
  const hasCommandModifier = event.altKey || event.ctrlKey || event.metaKey;
  const isTextShortcutBoundary =
    event.key.length === 1 && WHITESPACE_KEY_RE.test(event.key);
  const isModelMutationBoundary =
    decision.intent === 'delete' ||
    decision.intent === 'insert-break' ||
    decision.intent === 'model-selection-move';

  if (decision.intent === 'composition') {
    return false;
  }

  if (decision.intent === 'text-insert' && !hasCommandModifier) {
    return isTextShortcutBoundary;
  }

  if (decision.targetOwner === 'internal-control') {
    return decision.intent === 'history';
  }

  return (
    isModelMutationBoundary ||
    decision.shouldForceDOMImport ||
    decision.intent === 'history' ||
    decision.intent === 'native-selection-move' ||
    (hasCommandModifier && decision.targetOwner === 'editor')
  );
};

const shouldFlushPendingNativeTextInputBeforeKeyDown = (
  inputController: EditableInputController,
  event: KeyboardEvent<HTMLDivElement>
) => {
  if (!inputController.state.pendingNativeTextInputRepairPathKey) {
    return false;
  }

  if (MODIFIER_ONLY_KEYS.has(event.key)) {
    return false;
  }

  const hasCommandModifier = event.altKey || event.ctrlKey || event.metaKey;
  const isPlainTextContinuation =
    event.key.length === 1 &&
    !hasCommandModifier &&
    !WHITESPACE_KEY_RE.test(event.key);

  return !isPlainTextContinuation;
};

const shouldApplyKeyDownSelectionPolicy = (
  decision: ReturnType<typeof prepareEditableKeyDownKernel>,
  event: KeyboardEvent<HTMLDivElement>,
  inputController: EditableInputController
) => {
  const hasCommandModifier = event.altKey || event.ctrlKey || event.metaKey;
  const isTextShortcutBoundary =
    event.key.length === 1 && WHITESPACE_KEY_RE.test(event.key);

  if (decision.intent === null && MODIFIER_ONLY_KEYS.has(event.key)) {
    return false;
  }

  if (
    decision.intent === 'text-insert' &&
    getSelectionSource(inputController.state) === 'model-owned' &&
    event.key.length === 1 &&
    !hasCommandModifier &&
    !isTextShortcutBoundary
  ) {
    return false;
  }

  if (
    decision.intent !== 'text-insert' ||
    (!inputController.state.pendingNativeTextInputRepairPathKey &&
      getModelOwnedTextInputGuard(inputController.state) === 0)
  ) {
    return true;
  }

  return hasCommandModifier || isTextShortcutBoundary || event.key.length !== 1;
};

const isNativeVerticalKeyFastPathFullyMounted = ({
  viewportRuntime,
  editor,
}: {
  viewportRuntime: {
    mountedTopLevelNodeKeys: ReadonlySet<NodeKey> | null;
    mountedTopLevelRanges?: readonly MountedTopLevelRange[];
  } | null;
  editor: ReactRuntimeEditor;
}) => {
  if (!viewportRuntime) {
    return true;
  }

  if (!viewportRuntime.mountedTopLevelNodeKeys) {
    return true;
  }

  const mountedRanges = viewportRuntime.mountedTopLevelRanges;

  if (!mountedRanges || mountedRanges.length === 0) {
    return false;
  }

  const topLevelCount = rootNodesOf(
    editorGetSnapshot(editor),
    'children'
  ).length;

  if (topLevelCount === 0) {
    return true;
  }

  let coveredUntil = 0;

  for (const range of [...mountedRanges].sort(
    (left, right) => left.startIndex - right.startIndex
  )) {
    if (range.endIndex < coveredUntil) {
      continue;
    }

    if (range.startIndex > coveredUntil) {
      return false;
    }

    coveredUntil = range.endIndex + 1;

    if (coveredUntil >= topLevelCount) {
      return true;
    }
  }

  return false;
};

export const useRuntimeKeyboardEvents = ({
  domPhaseScheduler,
  editor,
  inputController,
  viewportRuntime,
  flushPendingNativeTextInput,
  onKeyDown,
  readOnly,
  runtime,
  scheduleNativeSelectionImport,
  setExplicitViewportBackedSelection,
  verticalNavigation,
  viewportBackedSelection,
}: {
  domPhaseScheduler: DOMPhaseScheduler;
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  viewportRuntime: {
    type: 'virtualized';
    mountedTopLevelNodeKeys: ReadonlySet<NodeKey> | null;
    mountedTopLevelRanges?: readonly MountedTopLevelRange[];
  } | null;
  flushPendingNativeTextInput?: () => void;
  onKeyDown?: EditableKeyDownHandler;
  readOnly: boolean;
  runtime: EditableEventRuntimeCore;
  scheduleNativeSelectionImport: () => void;
  setExplicitViewportBackedSelection: (nextValue: boolean) => void;
  verticalNavigation: Pick<
    EditableDOMRuntime,
    | 'clearVerticalGoal'
    | 'readVerticalGoalX'
    | 'dispatchHistory'
    | 'setVerticalGoalX'
  >;
  viewportBackedSelection: boolean;
}) => {
  const pliteRuntimeContext = useOptionalPliteRuntimeContext();
  const recordKeyboardUserGesture = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const target =
        getEventTargetInRoot(event.currentTarget, event.nativeEvent) ??
        event.target;

      if (
        event.nativeEvent.isComposing ||
        event.key === 'Process' ||
        event.key === 'Escape' ||
        MODIFIER_ONLY_KEYS.has(event.key) ||
        inputController.state.isComposing ||
        hasComposingForeignSurfaceForRoot(event.currentTarget) ||
        isInteractiveEditableTarget(editor, target, event.currentTarget)
      ) {
        return;
      }
      recordEditableUserGesture(inputController, editor);
    },
    [editor, inputController]
  );

  const runKeyDownEvent = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const target =
        getEventTargetInRoot(event.currentTarget, event.nativeEvent) ??
        event.target;
      const nested = findNestedEditable(event.currentTarget, target);

      if (nested) {
        if (nested.kind === 'foreign') {
          event.stopPropagation();
        }
        return;
      }
      recordKeyboardUserGesture(event);
      if (
        shouldFlushPendingNativeTextInputBeforeKeyDown(inputController, event)
      ) {
        flushPendingNativeTextInput?.();
      }
      runtime.selection.settleHiddenEnd(event.currentTarget);

      const isVerticalArrowKey =
        event.key === 'ArrowUp' || event.key === 'ArrowDown';
      const isHorizontalArrowKey =
        event.key === 'ArrowLeft' || event.key === 'ArrowRight';
      const snapshotSelection = profilePliteReactDuration(
        'keydown.snapshot-selection',
        () =>
          readContentRootAwareSelection({
            editor,
            getActiveContentRootOwner:
              pliteRuntimeContext?.getActiveContentRootOwner,
          })
      );
      const snapshotRange = getSelectionDOMRange(editor, snapshotSelection);
      const isVerticalWritingMode =
        (isVerticalArrowKey || isHorizontalArrowKey) &&
        resolveWritingAxesInRoot(event.currentTarget).isVertical;
      const isCrossLineArrowKey = isVerticalWritingMode
        ? isHorizontalArrowKey
        : isVerticalArrowKey;
      const isPhysicalVerticalMove =
        isCrossLineArrowKey &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey;
      const extendsHiddenAnchor = () =>
        event.shiftKey &&
        !!getHiddenAnchor(editor, snapshotSelection, event.currentTarget);
      const verticalFocus = isPhysicalVerticalMove
        ? getVerticalNavigationFocus(editor, snapshotSelection)
        : null;
      const preferredVerticalX = verticalFocus
        ? (verticalNavigation.readVerticalGoalX(verticalFocus) ??
          resolveVerticalGoalX(editor, verticalFocus) ??
          undefined)
        : undefined;

      if (!isPhysicalVerticalMove && !MODIFIER_ONLY_KEYS.has(event.key)) {
        verticalNavigation.clearVerticalGoal();
      }

      const canCheckNativeVerticalFastPath =
        !isVerticalWritingMode &&
        !readOnly &&
        !onKeyDown &&
        !readPliteViewSelection(editor) &&
        getSelectionSource(inputController.state) === 'dom-current' &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        isVerticalArrowKey;

      if (
        canCheckNativeVerticalFastPath &&
        !getSelectableOwnerVerticalNavigationTarget({
          editor,
          event,
          selection: snapshotSelection,
        }) &&
        !profilePliteReactDuration(
          'keydown.model-owns-vertical-shift',
          () =>
            event.shiftKey &&
            shouldModelOwnPlainVerticalLargeDocumentPlugin({
              viewportRuntime,
              editor,
              event,
            })
        ) &&
        !profilePliteReactDuration(
          'keydown.model-owns-content-root-vertical-shift',
          () =>
            shouldModelOwnContentRootVerticalSelection({
              editor,
              event,
              getActiveContentRootOwner:
                pliteRuntimeContext?.getActiveContentRootOwner,
              selection: snapshotRange,
            })
        ) &&
        // Shift is included: the browser cannot extend a native selection out of
        // its editing host, so a caret whose line move leaves its root needs the
        // model to start a projected selection.
        !profilePliteReactDuration(
          'keydown.model-owns-content-root-vertical-move',
          () =>
            Boolean(
              getContentRootVerticalMoveTarget({
                askExternalViews: false,
                direction: event.key === 'ArrowUp' ? 'backward' : 'forward',
                editor,
                getActiveContentRootOwner:
                  pliteRuntimeContext?.getActiveContentRootOwner,
                getContentRootOwnerViewEditor:
                  pliteRuntimeContext?.getContentRootOwnerViewEditor,
                getMountedViewEditor:
                  pliteRuntimeContext?.getMountedContentViewEditor,
                preferredX: preferredVerticalX,
                selection: snapshotRange,
              })
            )
        ) &&
        !isPlainVerticalDocumentBoundary({
          editor,
          event,
          selection: snapshotRange,
        }) &&
        !isInteractiveEditableTarget(editor, target, event.currentTarget) &&
        (profilePliteReactDuration(
          'keydown.native-mounted-vertical-shift',
          () =>
            event.shiftKey &&
            isMountedPlainVerticalLargeDocumentMovement({
              viewportRuntime,
              editor,
              event,
              selection: snapshotRange,
            })
        ) ||
          isNativeVerticalKeyFastPathFullyMounted({
            viewportRuntime,
            editor,
          })) &&
        !shouldModelOwnPlainVerticalDOMCoveragePlugin({
          coverage: findDOMRootRuntime(event.currentTarget)?.domCoverage,
          editor,
          event,
          selection: snapshotRange,
        })
      ) {
        flushPendingNativeTextInput?.();
        const moved = moveByRenderedLines({
          editor,
          event,
          inputController,
          preferredVerticalX,
        });

        if (moved) {
          const nextFocus = getVerticalNavigationFocus(
            editor,
            editorGetSnapshot(editor).selection
          );

          if (moved.goalX !== undefined && nextFocus) {
            verticalNavigation.setVerticalGoalX(moved.goalX, nextFocus);
          } else {
            verticalNavigation.clearVerticalGoal();
          }
          runtime.repair.requestEditableRepair(moved.repair);
          return;
        }
        runtime.selection.holdExportForNativeMove({
          fromHiddenAnchor: extendsHiddenAnchor(),
          root: event.currentTarget,
        });
        return;
      }

      const decision = profilePliteReactDuration('keydown.prepare-kernel', () =>
        prepareEditableKeyDownKernel({
          editor,
          event,
          inputController,
          viewportRuntime,
        })
      );

      if (shouldFlushPendingNativeTextInputForKeyDown(decision, event)) {
        flushPendingNativeTextInput?.();
      }

      recordEditableInputIntent(inputController, decision.intent);
      if (shouldApplyKeyDownSelectionPolicy(decision, event, inputController)) {
        profilePliteReactDuration('keydown.apply-selection-policy', () => {
          runtime.selection.applyKeyDownSelectionPolicy(decision);
        });
      }

      profilePliteReactDuration('keydown.trace-begin-frame', () => {
        runtime.trace.beginKeyDownEventFrame(decision);
      });

      const keyDownWorkerResult = profilePliteReactDuration(
        'keydown.apply-editable-keydown',
        () =>
          applyEditableKeyDown({
            androidInputManagerRef: runtime.android.managerRef,
            domPhaseScheduler,
            editor,
            event,
            forceRender: runtime.repair.forceRender,
            inputController,
            lease: runtime.composition.lease,
            viewportRuntime,
            getActiveContentRootOwner:
              pliteRuntimeContext?.getActiveContentRootOwner,
            getContentRootOwnerViewEditor:
              pliteRuntimeContext?.getContentRootOwnerViewEditor,
            getMountedViewEditor:
              pliteRuntimeContext?.getMountedContentViewEditor,
            onKeyDown,
            preferredVerticalX,
            readOnly,
            dispatchHistory:
              verticalNavigation.dispatchHistory.bind(verticalNavigation),
            setExplicitViewportBackedSelection,
            setComposing: runtime.composition.setComposing,
            viewportBackedSelection,
          })
      );

      if (keyDownWorkerResult.repair) {
        const { repair } = keyDownWorkerResult;

        profilePliteReactDuration('keydown.request-repair', () => {
          runtime.repair.requestEditableRepair(
            repair,
            keyDownWorkerResult.focusEditor
              ? { focusEditor: keyDownWorkerResult.focusEditor }
              : undefined
          );
        });
      }

      if (isPhysicalVerticalMove) {
        const nextFocus = getVerticalNavigationFocus(
          editor,
          editorGetSnapshot(editor).selection
        );
        const nextGoalX =
          keyDownWorkerResult.verticalGoalX ?? preferredVerticalX;

        if (
          keyDownWorkerResult.handled &&
          nextGoalX !== undefined &&
          nextFocus
        ) {
          verticalNavigation.setVerticalGoalX(nextGoalX, nextFocus);
        } else {
          verticalNavigation.clearVerticalGoal();
        }
      }

      if (!keyDownWorkerResult.handled) {
        recordKeyboardUserGesture(event);
      }

      if (
        !readOnly &&
        !keyDownWorkerResult.handled &&
        decision.targetOwner !== 'internal-control' &&
        decision.intent === 'native-selection-move'
      ) {
        scheduleNativeSelectionImport();
        const fromHiddenAnchor = extendsHiddenAnchor();

        if (isVerticalArrowKey || fromHiddenAnchor) {
          runtime.selection.holdExportForNativeMove({
            fromHiddenAnchor,
            root: event.currentTarget,
          });
        }
      }
      profilePliteReactDuration('keydown.trace-record', () => {
        runtime.trace.recordKeyDownTrace({
          decision,
          eventKey: event.key,
          handled: keyDownWorkerResult.handled,
        });
      });
    },
    [
      editor,
      domPhaseScheduler,
      flushPendingNativeTextInput,
      inputController,
      viewportRuntime,
      onKeyDown,
      readOnly,
      recordKeyboardUserGesture,
      runtime,
      scheduleNativeSelectionImport,
      verticalNavigation,
      pliteRuntimeContext,
      setExplicitViewportBackedSelection,
      viewportBackedSelection,
    ]
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      runKeyDownEvent(event);
    },
    [runKeyDownEvent]
  );

  const handleKeyDownCapture = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const target =
        getEventTargetInRoot(event.currentTarget, event.nativeEvent) ??
        event.target;
      const nested = findNestedEditable(event.currentTarget, target);

      if (!nested) {
        recordKeyboardUserGesture(event);
        recordEditablePlainPasteShortcut(
          inputController,
          isPasteWithoutFormatting(event.nativeEvent)
        );
      }

      const nestedReadOnlyView =
        nested?.kind === 'view' && isNestedViewReadOnly(nested);

      if (nested && !nestedReadOnlyView) {
        return;
      }

      const decision = prepareEditableKeyDownKernel({
        editor,
        event,
        inputController,
        viewportRuntime,
      });

      const shouldCaptureProjectedSelection =
        !nested &&
        decision.targetOwner === 'internal-control' &&
        isProjectedSelectionCaptureKey(event) &&
        (() => {
          const { selection } = editorGetSnapshot(editor);

          if (!selection) {
            return false;
          }

          const viewRoot = toInternalRoot(
            editor.read((state) => state.view.root())
          );
          return (SelectionApi.root(selection) ?? MAIN_ROOT_KEY) !== viewRoot;
        })();
      const shouldCaptureProjectedEditing =
        !nested &&
        decision.targetOwner === 'internal-control' &&
        isProjectedEditingCaptureKey(event) &&
        readPliteViewSelection(editor) !== null;
      const shouldCaptureTextHistory =
        decision.intent === 'history' &&
        !isNativeTextControlTarget(target) &&
        (nestedReadOnlyView || !!findExternalTextSurface(target));
      const shouldCapture =
        decision.targetOwner === 'internal-control' &&
        (shouldCaptureTextHistory ||
          shouldCaptureProjectedSelection ||
          shouldCaptureProjectedEditing);

      if (!shouldCapture) {
        return;
      }

      if (decision.intent === 'history') {
        flushPendingNativeTextInput?.();
        runtime.selection.applyKeyDownSelectionPolicy(decision);
      }
      runtime.trace.beginKeyDownEventFrame(decision);
      const keyDownWorkerResult = applyEditableKeyDown({
        androidInputManagerRef: runtime.android.managerRef,
        domPhaseScheduler,
        editor,
        event,
        forceRender: runtime.repair.forceRender,
        inputController,
        lease: runtime.composition.lease,
        viewportRuntime,
        getActiveContentRootOwner:
          pliteRuntimeContext?.getActiveContentRootOwner,
        getContentRootOwnerViewEditor:
          pliteRuntimeContext?.getContentRootOwnerViewEditor,
        getMountedViewEditor: pliteRuntimeContext?.getMountedContentViewEditor,
        onKeyDown,
        readOnly,
        dispatchHistory:
          verticalNavigation.dispatchHistory.bind(verticalNavigation),
        setExplicitViewportBackedSelection,
        setComposing: runtime.composition.setComposing,
        viewportBackedSelection,
      });

      if (!keyDownWorkerResult.handled) {
        runtime.trace.recordKeyDownTrace({
          decision,
          eventKey: event.key,
          handled: false,
        });
        return;
      }

      event.stopPropagation();
      if (keyDownWorkerResult.repair) {
        runtime.repair.requestEditableRepair(
          keyDownWorkerResult.repair,
          keyDownWorkerResult.focusEditor
            ? { focusEditor: keyDownWorkerResult.focusEditor }
            : undefined
        );
      }
      runtime.trace.recordKeyDownTrace({
        decision,
        eventKey: event.key,
        handled: keyDownWorkerResult.handled,
      });
    },
    [
      domPhaseScheduler,
      editor,
      flushPendingNativeTextInput,
      inputController,
      viewportRuntime,
      onKeyDown,
      readOnly,
      recordKeyboardUserGesture,
      runtime,
      verticalNavigation,
      pliteRuntimeContext,
      setExplicitViewportBackedSelection,
      viewportBackedSelection,
    ]
  );

  return {
    onKeyDownCapture: handleKeyDownCapture,
    onKeyDown: handleKeyDown,
  };
};
