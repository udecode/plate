import { DOMRootRuntime } from '../../dom/internal';
import { ReactEditor } from '../plugin/react-editor';
import type { DOMInputRepair, DOMRepairQueue } from './dom-repair-queue';
import type { EditableDOMRuntime } from './editable-dom-runtime';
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
  isEditableEditingEpochCommand,
  mapSelectionSourceToKernelState,
  recordEditableKernelTrace,
} from './editing-kernel';
import {
  getSelectionChangeOrigin,
  getSelectionSource,
  type InputIntent,
} from './input-state';
import { isInteractiveEditableTarget } from './interaction-owner';
import { readRuntimeSelection } from './runtime-selection-state';

type RuntimeKernelIntent = InputIntent | null;
type RuntimeNativeInput = DOMInputRepair;

export type EditableKernelTraceRuntime = ReturnType<
  typeof createRuntimeKernelTraceEngine
>;

export const createRuntimeKernelTraceEngine = (
  runtime: EditableDOMRuntime,
  domRepairQueue: DOMRepairQueue
) => {
  const { domPhaseScheduler, editor, inputController } = runtime;
  let pendingKernelFrameId: number | null = null;

  const getKernelEventTargetOwner = (
    target: EventTarget | null
  ): EditableEventTargetOwner =>
    isInteractiveEditableTarget(editor, target)
      ? 'internal-control'
      : ReactEditor.hasEditableTarget(editor, target)
        ? 'editor'
        : ReactEditor.hasTarget(editor, target)
          ? 'app-owned'
          : 'unknown';

  const getKernelEventOwnership = (
    intent: RuntimeKernelIntent,
    ownership?: EditableOwnership
  ): EditableOwnership =>
    ownership ??
    (intent === 'internal-control'
      ? 'app-owned'
      : intent === 'native-selection-move'
        ? 'native-allowed'
        : intent
          ? 'model-owned'
          : 'no-op');

  const selectionSource = () => getSelectionSource(inputController.state);

  const beginKernelEventFrame = (
    family: EditableBrowserEventFamily,
    intent: RuntimeKernelIntent,
    target: EventTarget | null
  ) => {
    const targetOwner = getKernelEventTargetOwner(target);
    const frame = beginEditableEventFrame(editor, {
      eventFamily: family,
      focusOwner: targetOwner,
      inputIntent: intent,
      modelSelectionBefore: readRuntimeSelection(editor),
      selectionSource: selectionSource(),
      targetOwner,
    });

    domRepairQueue.cancelBefore(frame.id);
    pendingKernelFrameId = frame.id;

    return frame;
  };

  const recordKernelEventTrace = (
    family: EditableBrowserEventFamily,
    intent: RuntimeKernelIntent,
    target: EventTarget | null,
    ownership?: EditableOwnership,
    command?: EditableCommand | null
  ) => {
    const targetOwner = getKernelEventTargetOwner(target);
    const nextOwnership = getKernelEventOwnership(intent, ownership);
    const selection = readRuntimeSelection(editor);
    const currentFrame = getCurrentEditableEventFrame(editor);

    if (
      !currentFrame?.active ||
      currentFrame.id !== pendingKernelFrameId ||
      currentFrame.eventFamily !== family
    ) {
      beginKernelEventFrame(family, intent, target);
    }
    pendingKernelFrameId = null;

    const source = selectionSource();
    if (isEditableEditingEpochCommand(command ?? null)) {
      DOMRootRuntime.resolveInputRuntime(editor).beginOrJoinCommandEditingEpoch(
        {
          command: command ?? null,
          modelSelectionBefore: selection,
          ownership: nextOwnership,
          rootEventFamily: family,
          rootIntent: intent,
          selectionSource: source,
          targetOwner,
        }
      );
    }

    const kernelState = mapSelectionSourceToKernelState(source);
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
        selectionSource: source,
        stateAfter: kernelState,
        stateBefore: kernelState,
        targetOwner,
      },
    });
  };

  const repairDOMInputWithTrace = (
    nativeInput: RuntimeNativeInput,
    rootElement: HTMLElement
  ) => {
    const selectionBefore = readRuntimeSelection(editor);
    const selectionSourceBefore = selectionSource();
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
    const sourceAfter = selectionSource();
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
        selectionSource: sourceAfter,
        stateAfter: mapSelectionSourceToKernelState(sourceAfter),
        stateBefore: mapSelectionSourceToKernelState(selectionSourceBefore),
        targetOwner: 'editor',
      },
    });
  };

  const getCurrentKernelFrameId = () =>
    getCurrentEditableEventFrame(editor)?.id ?? null;

  const repairDOMInputAfterFrame = (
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
  };

  const beginKeyDownEventFrame = (decision: EditableKeyDownKernelDecision) => {
    const source = selectionSource();
    const frame = beginEditableEventFrame(editor, {
      eventFamily: 'keydown',
      focusOwner: decision.targetOwner,
      inputIntent: decision.intent,
      modelSelectionBefore: decision.selectionBefore,
      selectionSource: source,
      targetOwner: decision.targetOwner,
    });

    if (isEditableEditingEpochCommand(decision.command)) {
      DOMRootRuntime.resolveInputRuntime(editor).beginCommandEditingEpoch({
        command: decision.command,
        modelSelectionBefore: decision.selectionBefore,
        ownership: decision.ownership,
        rootEventFamily: 'keydown',
        rootIntent: decision.intent,
        selectionSource: source,
        targetOwner: decision.targetOwner,
      });
    }

    domRepairQueue.cancelBefore(frame.id);

    return frame;
  };

  const recordKeyDownTrace = (
    decision: EditableKeyDownKernelDecision,
    eventKey: string,
    handled: boolean
  ) => {
    const source = selectionSource();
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
        selectionSource: source,
        stateAfter: mapSelectionSourceToKernelState(source),
        stateBefore: decision.stateBefore,
        targetOwner: decision.targetOwner,
      },
    });

    recordEditableKernelTrace({
      editor,
      trace: keyDownResult.trace,
    });
  };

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
