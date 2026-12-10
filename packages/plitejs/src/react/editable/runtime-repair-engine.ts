import { SelectionApi, type Selection } from '../..';
import { getPlacementGeneration } from '../../core/view-carets';
import { getPliteNodeElementByPath } from '../hooks/use-plite-node-ref';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { recordPliteReactRender } from '../render-profiler';
import { createDOMRepairQueue, type DOMRepairQueue } from './dom-repair-queue';
import {
  type EditableDOMRuntime,
  isHistoryReplayInFlight,
} from './editable-dom-runtime';
import {
  clearEditableUserGesture,
  endNativeMoveHold,
  getDeferredSelectionWriteStatus,
} from './input-state';
import {
  applyEditableRepairRequest,
  type EditableRepairOptions,
  type EditableRepairRequest,
  focusEditableRepairTarget,
} from './mutation-controller';
import { readRuntimeText } from './runtime-live-state';
import type { EditableDOMSelectionSyncOptions } from './selection-export';

type PendingModelSelectionExport = {
  selection: Selection;
  version: number;
};

export type EditableRepairRuntime = {
  domRepairQueue: DOMRepairQueue;
  flushAfterRender: () => void;
  forceRender: () => void;
  requestEditableRepair: (
    request: EditableRepairRequest,
    options?: EditableRepairOptions<ReactRuntimeEditor>
  ) => void;
  requestModelSelectionExportAfterRender: () => void;
};

export const shouldExportPendingModelSelection = (
  pending: PendingModelSelectionExport,
  current: PendingModelSelectionExport,
  focused: boolean
) =>
  focused &&
  current.version === pending.version &&
  SelectionApi.equals(current.selection, pending.selection);

export const createRuntimeRepairEngine = ({
  forceRender,
  runtime,
  scrollSelectionIntoView,
  syncDOMSelectionToEditor,
}: {
  forceRender: () => void;
  runtime: EditableDOMRuntime;
  scrollSelectionIntoView: Parameters<
    typeof createDOMRepairQueue
  >[0]['scrollSelectionIntoView'];
  syncDOMSelectionToEditor: (options?: EditableDOMSelectionSyncOptions) => void;
}): EditableRepairRuntime => {
  const { domPhaseScheduler, editor, inputController } = runtime;
  let pendingFocusEditorAfterRender: ReactRuntimeEditor | null = null;
  let pendingModelSelectionExportAfterRender:
    | (PendingModelSelectionExport & { receipt: number })
    | null = null;
  const domRepairQueue = createDOMRepairQueue({
    domPhaseScheduler,
    editor,
    inputController,
    rootRef: runtime.rootRef,
    scrollSelectionIntoView,
    syncDOMSelectionToEditor,
  });

  runtime.publishDOMRepairQueue(domRepairQueue);

  runtime.updateDOMIntegrityRepairHandler((evidence) => {
    const textPath = evidence.mutations[0]?.path?.split(',').map(Number);
    const modelText = textPath ? readRuntimeText(editor, textPath)?.text : null;
    const domText = textPath
      ? getPliteNodeElementByPath(editor, textPath)?.textContent
      : undefined;
    recordPliteReactRender({
      id: `dom-integrity-force-render:${evidence.mutations
        .map(({ path, type }) => `${type}:${path ?? 'unknown'}`)
        .join(',')}:dom-${domText?.length ?? -1}:model-${
        modelText?.length ?? -1
      }`,
      kind: 'runtime-time',
    });
    clearEditableUserGesture(inputController);
    endNativeMoveHold(inputController);
    forceRender();
    const afterSeq = inputController.state.selectionChangeSeq;
    const receipt = getPlacementGeneration(editor);

    domPhaseScheduler.schedule(
      'selection-repair',
      'dom-integrity-selection-export',
      () => {
        if (
          getDeferredSelectionWriteStatus({
            afterSeq,
            editable: runtime.rootElement,
            editor,
            holdOn: 'gesture',
            inputController,
            receipt,
          }) !== 'ready'
        ) {
          return;
        }
        syncDOMSelectionToEditor();
      },
      {
        key: 'dom-integrity-selection-export',
        timing: 'microtask',
      }
    );
  });

  const requestEditableRepair = (
    request: EditableRepairRequest,
    options?: EditableRepairOptions<ReactRuntimeEditor>
  ) => {
    applyEditableRepairRequest({
      domPhaseScheduler,
      domRepairQueue,
      editor,
      focusEditor: options?.focusEditor,
      forceRender,
      inputController,
      request,
      requestFocusAfterRender: (focusEditor) => {
        pendingFocusEditorAfterRender = focusEditor;
      },
      syncDOMSelectionToEditor,
    });
  };

  const requestModelSelectionExportAfterRender = () => {
    clearEditableUserGesture(inputController);
    const snapshot = editor.read.runtime.snapshot();
    const pending = {
      receipt: getPlacementGeneration(editor),
      selection: snapshot.selection,
      version: snapshot.version,
    };

    pendingModelSelectionExportAfterRender = pending;
    try {
      requestEditableRepair({ forceRender: true, kind: 'force-render' });
    } catch (error) {
      if (pendingModelSelectionExportAfterRender === pending) {
        pendingModelSelectionExportAfterRender = null;
      }
      throw error;
    }
  };

  const flushAfterRender = () => {
    const focusEditor = pendingFocusEditorAfterRender;

    if (focusEditor) {
      pendingFocusEditorAfterRender = null;
      if (!isHistoryReplayInFlight(focusEditor)) {
        focusEditableRepairTarget(focusEditor);
      }
    }

    const pending = pendingModelSelectionExportAfterRender;

    if (!pending) return;

    pendingModelSelectionExportAfterRender = null;
    const current = editor.read.runtime.snapshot();

    if (
      !shouldExportPendingModelSelection(
        pending,
        current,
        ReactEditor.isFocused(editor)
      ) ||
      (runtime.rootElement &&
        getDeferredSelectionWriteStatus({
          editable: runtime.rootElement,
          editor,
          holdOn: 'gesture',
          inputController,
          receipt: pending.receipt,
        }) !== 'ready')
    ) {
      return;
    }

    syncDOMSelectionToEditor();
  };

  return {
    domRepairQueue,
    flushAfterRender,
    forceRender,
    requestEditableRepair,
    requestModelSelectionExportAfterRender,
  };
};
