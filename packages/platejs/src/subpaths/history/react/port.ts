import { type Editor as CoreEditor, HistoryReplayPort } from '../../../core';

export function getEditorHistoryPort(editor: CoreEditor | null) {
  const api = editor?.api?.history;
  if (typeof api?.undo === 'function' && typeof api?.redo === 'function') {
    return api as {
      readonly canRedo?: () => boolean;
      readonly canUndo?: () => boolean;
      readonly redo: () => unknown;
      readonly undo: () => unknown;
    };
  }
  return editor?.getPort(HistoryReplayPort) ?? null;
}
