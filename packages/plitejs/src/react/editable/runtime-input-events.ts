import type { InputEvent as ReactInputEvent } from 'react';

import { getPlacementGeneration, placedSince } from '../../core/view-carets';
import type { DOMPhaseScheduler } from '../../dom/internal';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { restoreAndroidCrossBlockDOMSnapshot } from './android-composition';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import { prepareEditableInputKernel } from './editing-kernel';
import { isSelectionInEditorView } from './input-controller';
import { createEditableDOMInputHandler } from './input-router';
import {
  clearEditablePendingRootDOMInput,
  type RepairDOMInput,
  getSelectionSource,
  runTrackedEditableCompositionMutation,
} from './input-state';
import { applyEditableInput } from './model-input-strategy';
import type { EditableKernelTraceRuntime } from './runtime-kernel-trace';
import type { EditableRepairRuntime } from './runtime-repair-engine';
import { readRuntimeSelection } from './runtime-selection-state';
import { armModelOwnedTextInputGuard } from './selection-controller';
import type { EditableDOMSelectionSyncOptions } from './selection-export';

type InputHandler = (event: ReactInputEvent<HTMLDivElement>) => boolean | void;

const syncModelOwnedTextInputSelectionToDOM = ({
  domPhaseScheduler,
  editor,
  syncDOMSelectionToEditor,
}: {
  domPhaseScheduler: DOMPhaseScheduler;
  editor: ReactRuntimeEditor;
  syncDOMSelectionToEditor: (options?: EditableDOMSelectionSyncOptions) => void;
}) => {
  const receipt = getPlacementGeneration(editor);
  const sync = () => {
    syncDOMSelectionToEditor();
  };
  const syncDeferred = () => {
    if (placedSince(editor, receipt)) return;
    sync();
  };

  sync();
  domPhaseScheduler.schedule(
    'selection-repair',
    'input-selection-sync-microtask',
    syncDeferred,
    { timing: 'microtask' }
  );
  domPhaseScheduler.schedule(
    'selection-repair',
    'input-selection-sync-frame',
    syncDeferred,
    { timing: 'animation-frame' }
  );
};

export const createRuntimeInputEvents = (
  runtime: EditableDOMRuntime,
  repair: EditableRepairRuntime,
  trace: EditableKernelTraceRuntime,
  syncDOMSelectionToEditor: (options?: EditableDOMSelectionSyncOptions) => void,
  getProps: () => {
    callbacks: { onInput?: InputHandler };
    deferNativeTextInputRepair: boolean;
    readOnly: boolean;
  }
) => {
  const {
    androidInputManagerRef,
    deferredMutations,
    domPhaseScheduler,
    editor,
    handledDOMBeforeInputRef,
    inputController,
    rootRef,
  } = runtime;
  const getDeferNativeTextInputRepair = () =>
    getProps().deferNativeTextInputRepair;
  const getOnInput = () => getProps().callbacks.onInput;
  const getReadOnly = () => getProps().readOnly;
  const handledDOMInputEvents = new WeakSet<Event>();
  const claimDOMInput = (event: Event) => {
    const claimed = handledDOMInputEvents.has(event);

    handledDOMInputEvents.add(event);
    return claimed;
  };
  const runOwnedDOMMutation = (callback: () => void) => {
    runtime.runOwnedDOMMutation('scheduler', callback);
  };
  const repairDOMInput: RepairDOMInput = (nativeInput, rootElement) =>
    runTrackedEditableCompositionMutation({
      callback: () => {
        trace.repairDOMInputWithTrace(nativeInput, rootElement);
      },
      editor,
      inputController,
    }).result;
  const subscribeRootChange = (listener: (node: HTMLElement | null) => void) =>
    runtime.subscribeRootChange(listener);
  const domInput = createEditableDOMInputHandler({
    claimDOMInput,
    deferNativeTextInputRepair: getDeferNativeTextInputRepair,
    domPhaseScheduler,
    editor,
    inputController,
    onReadOnlyDOMInput: repair.forceRender,
    preferRuntimeDOMInputTarget: () =>
      androidInputManagerRef.current ? true : undefined,
    repairDOMInput,
    readOnly: getReadOnly,
    rootRef,
    runOwnedDOMMutation,
    shouldRepairDOMInput: () => !androidInputManagerRef.current,
    subscribeRootChange,
  });

  const handleInput = (event: ReactInputEvent<HTMLDivElement>) => {
    const decision = prepareEditableInputKernel({
      editor,
      event,
      inputController,
    });
    if (decision.internalTarget) {
      trace.recordKernelEventTrace(
        'input',
        decision.intent,
        event.target,
        decision.ownership
      );
      return;
    }
    if (!isSelectionInEditorView(editor, readRuntimeSelection(editor))) {
      return;
    }

    const nativeInput = event.nativeEvent;
    const { pendingCompositionEnd } = inputController.state;
    const settledCompositionInputMatches =
      pendingCompositionEnd?.ownership === 'settled' &&
      pendingCompositionEnd.data === nativeInput.data &&
      (nativeInput.inputType === 'insertFromComposition' ||
        nativeInput.inputType === 'insertText') &&
      pendingCompositionEnd.inputTypes.includes(nativeInput.inputType);

    if (pendingCompositionEnd?.ownership === 'settled') {
      pendingCompositionEnd.cancel();
    }
    const compositionEndPending =
      pendingCompositionEnd?.ownership === 'external' ||
      pendingCompositionEnd?.ownership === 'editor' ||
      settledCompositionInputMatches;
    const { pendingRootDOMInput } = inputController.state;
    const rootDOMInputMatches =
      !!pendingRootDOMInput &&
      pendingRootDOMInput.inputType === nativeInput.inputType &&
      pendingRootDOMInput.data === nativeInput.data;
    const rootHandledDOMInput =
      rootDOMInputMatches && pendingRootDOMInput.handled;
    const capturedDOMInputRepair =
      !compositionEndPending &&
      rootDOMInputMatches &&
      !pendingRootDOMInput.handled &&
      rootRef.current
        ? {
            repairDOMInput: trace.repairDOMInputWithTrace,
            rootElement: rootRef.current,
            target: pendingRootDOMInput.target,
          }
        : null;

    if (pendingRootDOMInput) {
      clearEditablePendingRootDOMInput(inputController);
    }
    const skipNativeTextInputRepair =
      compositionEndPending || rootHandledDOMInput;
    trace.recordKernelEventTrace(
      'input',
      decision.intent,
      event.target,
      decision.ownership
    );
    if (androidInputManagerRef.current) {
      restoreAndroidCrossBlockDOMSnapshot(editor, inputController, {
        rebuildSurvivingLines: true,
      });
    }
    const inputResult = runTrackedEditableCompositionMutation({
      callback: () =>
        applyEditableInput({
          androidInputManagerRef,
          capturedDOMInputRepair,
          deferredMutations,
          editor,
          event,
          handledDOMBeforeInputRef,
          inputController,
          onInput: getOnInput(),
          readOnly: getReadOnly(),
          runtime,
          skipNativeTextInputRepair,
        }),
      editor,
      inputController,
    }).result;
    if (
      !compositionEndPending &&
      decision.intent === 'composition' &&
      (decision.ownership === 'model-owned' ||
        getSelectionSource(inputController.state) === 'model-owned')
    ) {
      armModelOwnedTextInputGuard({ inputController });
      syncModelOwnedTextInputSelectionToDOM({
        domPhaseScheduler,
        editor,
        syncDOMSelectionToEditor,
      });
    }
    for (const request of inputResult.repairs) {
      repair.requestEditableRepair(request);
    }
  };

  const handleInputCapture = (event: ReactInputEvent<HTMLDivElement>) => {
    const decision = prepareEditableInputKernel({
      editor,
      event,
      inputController,
    });
    if (decision.internalTarget) {
      trace.recordKernelEventTrace(
        'input',
        decision.intent,
        event.target,
        decision.ownership
      );
      return;
    }
    if (!isSelectionInEditorView(editor, readRuntimeSelection(editor))) {
      return;
    }

    trace.recordKernelEventTrace(
      'input',
      decision.intent,
      event.target,
      decision.ownership
    );
  };

  return {
    connect: domInput.connect,
    flushPendingNativeTextInput: domInput.flushPendingNativeTextInput,
    onDOMInput: domInput.onDOMInput,
    onInput: handleInput,
    onInputCapture: handleInputCapture,
    queuePendingNativeTextInput: domInput.queuePendingNativeTextInput,
  };
};
