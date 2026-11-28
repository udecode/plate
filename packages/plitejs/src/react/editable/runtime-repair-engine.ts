import { useCallback, useMemo, useReducer, useRef } from 'react';

import { SelectionApi, type Selection } from '../..';
import { getPlacementGeneration } from '../../core/view-carets';
import { EDITOR_TO_FORCE_RENDER } from '../../dom/internal';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { recordPliteReactRender } from '../render-profiler';
import { createDOMRepairQueue } from './dom-repair-queue';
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
import type { EditableDOMSelectionSyncOptions } from './selection-controller';

type PendingModelSelectionExport = {
  selection: Selection;
  version: number;
};

export const shouldExportPendingModelSelection = (
  pending: PendingModelSelectionExport,
  current: PendingModelSelectionExport,
  focused: boolean
) =>
  focused &&
  current.version === pending.version &&
  SelectionApi.equals(current.selection, pending.selection);

export const useRuntimeRepairEngine = ({
  runtime,
  scrollSelectionIntoView,
  syncDOMSelectionToEditor,
}: {
  runtime: EditableDOMRuntime;
  scrollSelectionIntoView: Parameters<
    typeof createDOMRepairQueue
  >[0]['scrollSelectionIntoView'];
  syncDOMSelectionToEditor: (options?: EditableDOMSelectionSyncOptions) => void;
}) => {
  const { domPhaseScheduler, editor, inputController } = runtime;
  const [, forceRender] = useReducer((s) => s + 1, 0);
  const pendingFocusEditorAfterRenderRef = useRef<ReactRuntimeEditor | null>(
    null
  );
  const pendingModelSelectionExportAfterRenderRef = useRef<
    (PendingModelSelectionExport & { receipt: number }) | null
  >(null);
  const domRepairQueue = useMemo(
    () =>
      createDOMRepairQueue({
        domPhaseScheduler,
        editor,
        inputController,
        rootRef: runtime.rootRef,
        scrollSelectionIntoView,
        syncDOMSelectionToEditor,
      }),
    [
      domPhaseScheduler,
      editor,
      inputController,
      runtime.rootRef,
      scrollSelectionIntoView,
      syncDOMSelectionToEditor,
    ]
  );

  useIsomorphicLayoutEffect(() => {
    EDITOR_TO_FORCE_RENDER.set(editor, forceRender);

    return runtime.installDisposable('force-render', () => {
      if (EDITOR_TO_FORCE_RENDER.get(editor) === forceRender) {
        EDITOR_TO_FORCE_RENDER.delete(editor);
      }
    });
  }, [editor, forceRender, runtime]);

  useIsomorphicLayoutEffect(() => {
    const focusEditor = pendingFocusEditorAfterRenderRef.current;

    if (!focusEditor) return;

    pendingFocusEditorAfterRenderRef.current = null;
    if (isHistoryReplayInFlight(focusEditor)) return;
    focusEditableRepairTarget(focusEditor);
  });

  useIsomorphicLayoutEffect(() => {
    const pending = pendingModelSelectionExportAfterRenderRef.current;

    if (!pending) return;

    pendingModelSelectionExportAfterRenderRef.current = null;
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
  });

  runtime.publishDOMRepairQueue(domRepairQueue);

  runtime.updateDOMIntegrityRepairHandler((evidence) => {
    const textPath = evidence.mutations[0]?.path?.split(',').map(Number);
    const modelText = textPath ? readRuntimeText(editor, textPath)?.text : null;
    const domText = evidence.root.querySelector<HTMLElement>(
      `[data-editor-path="${evidence.mutations[0]?.path ?? ''}"]`
    )?.textContent;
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

  const requestEditableRepair = useCallback(
    (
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
        replacing: options?.replacing,
        request,
        requestFocusAfterRender: (focusEditor) => {
          pendingFocusEditorAfterRenderRef.current = focusEditor;
        },
        syncDOMSelectionToEditor,
      });
    },
    [
      domPhaseScheduler,
      domRepairQueue,
      editor,
      forceRender,
      inputController,
      syncDOMSelectionToEditor,
    ]
  );

  const requestModelSelectionExportAfterRender = useCallback(() => {
    clearEditableUserGesture(inputController);
    const snapshot = editor.read.runtime.snapshot();
    const pending = {
      receipt: getPlacementGeneration(editor),
      selection: snapshot.selection,
      version: snapshot.version,
    };

    pendingModelSelectionExportAfterRenderRef.current = pending;
    try {
      requestEditableRepair({ forceRender: true, kind: 'force-render' });
    } catch (error) {
      if (pendingModelSelectionExportAfterRenderRef.current === pending) {
        pendingModelSelectionExportAfterRenderRef.current = null;
      }
      throw error;
    }
  }, [editor, inputController, requestEditableRepair]);

  return {
    domRepairQueue,
    forceRender,
    requestEditableRepair,
    requestModelSelectionExportAfterRender,
  };
};
