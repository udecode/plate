import {
  type Editor as CoreEditor,
  type HistoryReplayExtensions,
  HistoryReplayPort,
  type HistoryReplayPortApi,
} from '../../../core';
import { getEditorHistoryCoordinator } from '../../../core/editor';

type ExtendedReplayPort = HistoryReplayPortApi & HistoryReplayExtensions;

export function getEditorHistoryPort(editor: CoreEditor | null) {
  if (!editor) return null;
  const coordinator = getEditorHistoryCoordinator(editor);
  const replay: ExtendedReplayPort | null =
    editor.getPort(HistoryReplayPort) ?? null;
  if (!coordinator) return replay;
  if (!replay) return coordinator;
  return {
    canRedo: (options?: Readonly<Record<string, unknown>>) =>
      options === undefined ? coordinator.canRedo() : replay.canRedo(options),
    canUndo: (options?: Readonly<Record<string, unknown>>) =>
      options === undefined ? coordinator.canUndo() : replay.canUndo(options),
    pending: () => coordinator.pending?.() ?? replay.pending?.() ?? null,
    redo: (options?: Readonly<Record<string, unknown>>) =>
      options === undefined
        ? coordinator.redo()
        : (replay.redoResult?.(options) ?? replay.redo(options)),
    subscribe: (listener: () => void) => {
      const stopCoord = coordinator.subscribe?.(listener);
      const stopReplay = replay.subscribe?.(listener);
      return () => {
        stopCoord?.();
        stopReplay?.();
      };
    },
    undo: (options?: Readonly<Record<string, unknown>>) =>
      options === undefined
        ? coordinator.undo()
        : (replay.undoResult?.(options) ?? replay.undo(options)),
  };
}
