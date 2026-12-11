import {
  getEditorDocumentValue,
  hasEditorHistoryRuntime,
  hasEditorPendingHistoryReplay,
} from '../core/public-state';
import { getValueRecords, type RecordStore } from '../core/record-store';
import { areEditorSchemaIdentitiesEqual } from '../core/schema-compiler';
import type { AnyEditor, Editor, SnapshotInput } from '../interfaces/editor';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import { History, type HistoryJSON } from './history';
import {
  readLiveEditorHistoryStepIds,
  restoreEditorHistoryForCoordinator,
} from './history-coordinator-bridge';
import { historyBatchStepId } from './history-step-id';
import type { HistoryStateApi } from './history-tokens';

type RetainedSnapshot = {
  bytes: number;
  docBytes: number;
  document: SnapshotInput;
  json: HistoryJSON;
  records: RecordStore;
  schema: EditorSchemaIdentity;
};

type LiveStepIds = Readonly<{
  redoIds: ReadonlySet<string>;
  undoIds: ReadonlySet<string>;
}>;

export type HistoryCoordinatorRetention = Readonly<{
  canRun: (key: string, direction: 'redo' | 'undo') => boolean;
  capture: (
    item: Readonly<{ editor: AnyEditor; key: string; preserve: boolean }>
  ) => void;
  clearAll: () => void;
  clearRedos: () => void;
  drop: (key: string, prune?: boolean) => void;
  keys: () => readonly string[];
  restore: (key: string, editor: AnyEditor) => void;
}>;

const readHistoryApi = (editor: AnyEditor) =>
  (editor as unknown as { read: { history?: HistoryStateApi } }).read.history;

export const createHistoryCoordinatorRetention = ({
  maxRetainedBytes,
  maxRetainedEditors,
  reconcileKey,
}: Readonly<{
  maxRetainedBytes: number;
  maxRetainedEditors: number;
  reconcileKey: (key: string, live?: LiveStepIds) => void;
}>): HistoryCoordinatorRetention => {
  const retained = new Map<string, RetainedSnapshot>();
  let retainedBytes = 0;

  const drop = (key: string, prune = false) => {
    const prev = retained.get(key);
    if (prev) {
      retained.delete(key);
      retainedBytes = Math.max(0, retainedBytes - prev.bytes);
    }
    if (prune) reconcileKey(key);
  };

  return {
    canRun: (key, direction) => {
      const saved = retained.get(key);
      if (!saved) return false;
      return direction === 'undo'
        ? saved.json.undos.length > 0
        : saved.json.redos.length > 0;
    },
    capture: (item) => {
      if (!item.preserve || maxRetainedEditors <= 0 || maxRetainedBytes <= 0) {
        return;
      }
      if (
        !hasEditorHistoryRuntime(item.editor) ||
        hasEditorPendingHistoryReplay(item.editor)
      ) {
        drop(item.key, true);
        return;
      }
      try {
        const json = History.toJSON(item.editor as Editor);
        if (json.undos.length === 0 && json.redos.length === 0) {
          drop(item.key, true);
          return;
        }
        const decoded = History.fromJSON(item.editor as Editor, json);
        const docValue = getEditorDocumentValue(item.editor);
        const docJson = JSON.stringify(docValue);
        const docBytes = docJson.length * 2;
        const bytes = docBytes + JSON.stringify(json).length * 2;
        reconcileKey(item.key, {
          redoIds: new Set(decoded.redos.map(historyBatchStepId)),
          undoIds: new Set(decoded.undos.map(historyBatchStepId)),
        });
        drop(item.key);
        if (bytes > maxRetainedBytes) {
          drop(item.key, true);
          return;
        }
        retained.set(item.key, {
          bytes,
          docBytes,
          document: JSON.parse(docJson) as SnapshotInput,
          json,
          records: getValueRecords(docValue),
          schema: item.editor.read.schema.identity(),
        });
        retainedBytes += bytes;
        for (const oldest of [...retained.keys()]) {
          if (
            retained.size <= maxRetainedEditors &&
            retainedBytes <= maxRetainedBytes
          ) {
            break;
          }
          drop(oldest, true);
        }
      } catch {
        drop(item.key, true);
      }
    },
    clearAll: () => {
      retained.clear();
      retainedBytes = 0;
    },
    clearRedos: () => {
      for (const [key, saved] of [...retained.entries()]) {
        if (saved.json.redos.length === 0) continue;
        if (saved.json.undos.length === 0) {
          drop(key);
          continue;
        }
        const nextJson: HistoryJSON = Object.freeze({
          ...saved.json,
          redos: [],
        });
        const nextBytes = saved.docBytes + JSON.stringify(nextJson).length * 2;
        retainedBytes = Math.max(0, retainedBytes - saved.bytes + nextBytes);
        saved.json = nextJson;
        saved.bytes = nextBytes;
      }
    },
    drop,
    keys: () => Object.freeze([...retained.keys()]),
    restore: (key, editor) => {
      const saved = retained.get(key);
      const hasRuntime = hasEditorHistoryRuntime(editor);
      if (!saved) {
        reconcileKey(
          key,
          hasRuntime
            ? readLiveEditorHistoryStepIds(editor as Editor)
            : undefined
        );
        return;
      }
      drop(key);
      const h = hasRuntime ? readHistoryApi(editor) : undefined;
      if (!h) {
        reconcileKey(key);
        return;
      }
      if (h.hasUndo() || h.hasRedo()) {
        reconcileKey(key, readLiveEditorHistoryStepIds(editor as Editor));
        return;
      }
      if (
        !areEditorSchemaIdentitiesEqual(
          saved.schema,
          editor.read.schema.identity()
        )
      ) {
        reconcileKey(key);
        return;
      }
      try {
        const restored = restoreEditorHistoryForCoordinator(
          editor as Editor,
          saved.json,
          saved.document,
          saved.records
        );
        if (!restored) {
          reconcileKey(key);
          return;
        }
        reconcileKey(key, readLiveEditorHistoryStepIds(editor as Editor));
      } catch {
        reconcileKey(key);
      }
    },
  };
};
