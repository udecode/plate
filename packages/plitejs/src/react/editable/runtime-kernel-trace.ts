import { useCallback, useRef } from 'react';

import type { DOMPhaseScheduler } from '../../dom/internal';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import type { DOMInputRepair, DOMRepairQueue } from './dom-repair-queue';
import {
  beginEditableEditingEpoch,
  beginOrJoinEditableEditingEpoch,
  isEditableEditingEpochCommand,
} from './editing-epoch-adapter';
import {
  beginEditableEventFrame,
  createEditableKernelResult,
  type EditableBrowserEventFamily,
  type EditableCommand,
  type EditableEventTargetOwner,
  type EditableKeyDownKernelDecision,
  type EditableOwnership,
  getCurrentEditableEventFrame,
  getEditableMovementOwnershipTrace,
  mapSelectionSourceToKernelState,
  recordEditableKernelTrace,
} from './editing-kernel';
import type { classifyKeyboardIntent } from './input-controller';
import {
  type EditableInputController,
  getSelectionChangeOrigin,
  getSelectionSource,
} from './input-state';
import { isInteractiveEditableTarget } from './interaction-owner';
import { readRuntimeSelection } from './runtime-selection-state';

type RuntimeKernelIntent = ReturnType<typeof classifyKeyboardIntent>;
type RuntimeNativeInput = DOMInputRepair;

export const useRuntimeKernelTraceEngine = ({
  domPhaseScheduler,
  domRepairQueue,
  editor,
  inputController,
}: {
  domPhaseScheduler: DOMPhaseScheduler;
  domRepairQueue: DOMRepairQueue;
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
}) => {
  const pendingKernelFrameIdRef = useRef<number | null>(null);

  const getKernelEventTargetOwner = useCallback(
    (target: EventTarget | null): EditableEventTargetOwner =>
      isInteractiveEditableTarget(editor, target)
        ? 'internal-control'
        : ReactEditor.hasEditableTarget(editor, target)
          ? 'editor'
          : ReactEditor.hasTarget(editor, target)
            ? 'app-owned'
            : 'unknown',
    [editor]
  );

  const getKernelEventOwnership = useCallback(
    ({
      intent,
      ownership,
    }: {
      intent: RuntimeKernelIntent;
      ownership?: EditableOwnership;
    }): EditableOwnership =>
      ownership ??
      (intent === 'internal-control'
        ? 'app-owned'
        : intent === 'native-selection-move'
          ? 'native-allowed'
          : intent
            ? 'model-owned'
            : 'no-op'),
    []
  );

  const beginKernelEventFrame = useCallback(
    ({
      family,
      intent,
      target,
    }: {
      family: EditableBrowserEventFamily;
      intent: RuntimeKernelIntent;
      target: EventTarget | null;
    }) => {
      const targetOwner = getKernelEventTargetOwner(target);
      const selection = readRuntimeSelection(editor);
      const frame = beginEditableEventFrame(editor, {
        eventFamily: family,
        focusOwner: targetOwner,
        inputIntent: intent,
        modelSelectionBefore: selection,
        selectionSource: getSelectionSource(inputController.state),
        targetOwner,
      });

      domRepairQueue.cancelBefore(frame.id);
      pendingKernelFrameIdRef.current = frame.id;

      return frame;
    },
    [domRepairQueue, editor, getKernelEventTargetOwner, inputController]
  );

  const recordKernelEventTrace = useCallback(
    ({
      command,
      family,
      intent,
      ownership,
      target,
    }: {
      command?: EditableCommand | null;
      family: EditableBrowserEventFamily;
      intent: RuntimeKernelIntent;
      ownership?: EditableOwnership;
      target: EventTarget | null;
    }) => {
      const targetOwner = getKernelEventTargetOwner(target);
      const nextOwnership = getKernelEventOwnership({ intent, ownership });
      const selection = readRuntimeSelection(editor);
      const currentFrame = getCurrentEditableEventFrame(editor);
      const canReusePendingFrame =
        currentFrame?.active &&
        currentFrame.id === pendingKernelFrameIdRef.current &&
        currentFrame.eventFamily === family;

      if (!canReusePendingFrame) {
        beginKernelEventFrame({ family, intent, target });
      }
      pendingKernelFrameIdRef.current = null;

      if (isEditableEditingEpochCommand(command ?? null)) {
        beginOrJoinEditableEditingEpoch(editor, {
          command: command ?? null,
          modelSelectionBefore: selection,
          ownership: nextOwnership,
          rootEventFamily: family,
          rootIntent: intent,
          selectionSource: getSelectionSource(inputController.state),
          targetOwner,
        });
      }

      recordEditableKernelTrace({
        editor,
        trace: {
          command: command ?? null,
          eventFamily: family,
          intent,
          nativeAllowed: nextOwnership === 'native-allowed',
          ownership: nextOwnership,
          repair: null,
          selectionAfter: selection,
          selectionBefore: selection,
          selectionChangeOrigin:
            getSelectionChangeOrigin(inputController.state) ?? 'unknown',
          selectionSource: getSelectionSource(inputController.state),
          stateAfter: mapSelectionSourceToKernelState(
            getSelectionSource(inputController.state)
          ),
          stateBefore: mapSelectionSourceToKernelState(
            getSelectionSource(inputController.state)
          ),
          targetOwner,
        },
      });
    },
    [
      beginKernelEventFrame,
      editor,
      getKernelEventOwnership,
      getKernelEventTargetOwner,
      inputController,
    ]
  );

  const repairDOMInputWithTrace = useCallback(
    (nativeInput: RuntimeNativeInput, rootElement: HTMLElement) => {
      const selectionBefore = readRuntimeSelection(editor);
      const selectionSourceBefore = getSelectionSource(inputController.state);
      const ownership: EditableOwnership = nativeInput.inputType.startsWith(
        'delete'
      )
        ? 'model-owned'
        : 'native-allowed';
      const frame = beginEditableEventFrame(editor, {
        eventFamily: 'input',
        focusOwner: 'editor',
        inputIntent: inputController.state.activeIntent,
        modelSelectionBefore: selectionBefore,
        selectionSource: selectionSourceBefore,
        targetOwner: 'editor',
      });

      domRepairQueue.cancelBefore(frame.id);
      domRepairQueue.repairDOMInput(nativeInput, rootElement, frame.id);
      recordEditableKernelTrace({
        editor,
        trace: {
          command: null,
          eventFamily: 'input',
          intent: inputController.state.activeIntent,
          nativeAllowed: ownership === 'native-allowed',
          ownership,
          repair: null,
          selectionAfter: readRuntimeSelection(editor),
          selectionBefore,
          selectionSource: getSelectionSource(inputController.state),
          stateAfter: mapSelectionSourceToKernelState(
            getSelectionSource(inputController.state)
          ),
          stateBefore: mapSelectionSourceToKernelState(selectionSourceBefore),
          targetOwner: 'editor',
        },
      });
    },
    [domRepairQueue, editor, inputController]
  );

  const getCurrentKernelFrameId = useCallback(
    () => getCurrentEditableEventFrame(editor)?.id ?? null,
    [editor]
  );

  const repairDOMInputAfterFrame = useCallback(
    (
      nativeInput: RuntimeNativeInput,
      rootElement: HTMLElement,
      frameId: number | null
    ) => {
      domPhaseScheduler.schedule(
        'selection-repair',
        'repair-dom-input-after-frame',
        () => {
          domRepairQueue.repairDOMInput(nativeInput, rootElement, frameId);
        },
        { timing: 'timeout' }
      );
    },
    [domPhaseScheduler, domRepairQueue]
  );

  const beginKeyDownEventFrame = useCallback(
    (decision: EditableKeyDownKernelDecision) => {
      const frame = beginEditableEventFrame(editor, {
        eventFamily: 'keydown',
        focusOwner: decision.targetOwner,
        inputIntent: decision.intent,
        modelSelectionBefore: decision.selectionBefore,
        selectionSource: getSelectionSource(inputController.state),
        targetOwner: decision.targetOwner,
      });

      if (isEditableEditingEpochCommand(decision.command)) {
        beginEditableEditingEpoch(editor, {
          command: decision.command,
          modelSelectionBefore: decision.selectionBefore,
          ownership: decision.ownership,
          rootEventFamily: 'keydown',
          rootIntent: decision.intent,
          selectionSource: getSelectionSource(inputController.state),
          targetOwner: decision.targetOwner,
        });
      }

      domRepairQueue.cancelBefore(frame.id);

      return frame;
    },
    [domRepairQueue, editor, inputController]
  );

  const recordKeyDownTrace = useCallback(
    ({
      decision,
      eventKey,
      handled,
    }: {
      decision: EditableKeyDownKernelDecision;
      eventKey: string;
      handled: boolean;
    }) => {
      const keyDownResult = createEditableKernelResult({
        editor,
        handled,
        trace: {
          command: decision.command,
          eventFamily: 'keydown',
          intent: decision.intent,
          movement: getEditableMovementOwnershipTrace({
            command: decision.command,
            intent: decision.intent,
            key: eventKey,
            ownership: decision.ownership,
          }),
          nativeAllowed: decision.nativeAllowed,
          ownership: decision.ownership,
          repair: null,
          selectionAfter: readRuntimeSelection(editor),
          selectionBefore: decision.selectionBefore,
          selectionPolicy: decision.selectionPolicy,
          selectionSource: getSelectionSource(inputController.state),
          stateAfter: mapSelectionSourceToKernelState(
            getSelectionSource(inputController.state)
          ),
          stateBefore: decision.stateBefore,
          targetOwner: decision.targetOwner,
        },
      });

      recordEditableKernelTrace({
        editor,
        trace: keyDownResult.trace,
      });
    },
    [editor, inputController]
  );

  return {
    beginKernelEventFrame,
    beginKeyDownEventFrame,
    getCurrentKernelFrameId,
    recordKernelEventTrace,
    recordKeyDownTrace,
    repairDOMInputAfterFrame,
    repairDOMInputWithTrace,
  };
};
