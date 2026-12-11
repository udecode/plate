import type {
  DocumentChange,
  Editor,
  EditorDocumentValue,
  HistoryScopeFilter,
  Value,
} from '..';
import {
  getInternalDocumentChangeRecords,
  getV4RecordSteps,
} from '../core/change/document-change';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { getViewLensSession } from '../core/lens-host';
import type { Batch } from './history';
import {
  createEmptyLensHistory,
  isHistoryEntryConfinedToLens,
  readVisiblePendingDirection,
} from './history-confinement';
import { isRedoFrozen, readHistory } from './history-first-write';
import { listHistoryEntries } from './history-selective-state';
import {
  getStore,
  type HistoryBranch,
  peekHistoryEntry,
  readPendingHistoryReplay,
  withPublishedHistoryState,
} from './history-state';
import {
  historyFallbackOf,
  historyRestOf,
  historyUnsettleOf,
} from './history-step-id';
import { type HistoryStateApi, hasScopeFilter } from './history-tokens';

export const createHistoryReadApi = (editor: Editor): HistoryStateApi => {
  const lensSession = getViewLensSession(editor);

  if (lensSession) {
    const owner = getEditorRuntimeOwner(editor);
    const isEntryConfined = (
      entry: Readonly<{
        base: EditorDocumentValue;
        batch: Batch;
        identity: object;
      }>
    ): boolean => isHistoryEntryConfinedToLens(editor, lensSession, entry);
    const isHeadEntryConfined = (stack: 'redos' | 'undos'): boolean => {
      try {
        const entry = peekHistoryEntry(owner, stack);

        return entry ? isEntryConfined(entry) : false;
      } catch {
        return false;
      }
    };

    return Object.assign(() => createEmptyLensHistory(owner, lensSession), {
      entries: (
        branch: 'redo' | 'undo' = 'undo',
        filter?: HistoryScopeFilter
      ) =>
        withPublishedHistoryState(owner, () => {
          try {
            return listHistoryEntries(
              owner,
              branch === 'redo' ? 'redos' : 'undos',
              filter,
              isEntryConfined
            );
          } catch {
            return [];
          }
        }),
      hasRedo: (filter?: HistoryScopeFilter) =>
        withPublishedHistoryState(owner, () => {
          if (isRedoFrozen(owner)) return false;
          if (hasScopeFilter(filter)) {
            try {
              return (
                listHistoryEntries(owner, 'redos', filter, isEntryConfined)
                  .length > 0
              );
            } catch {
              return false;
            }
          }

          return isHeadEntryConfined('redos');
        }),
      hasUndo: (filter?: HistoryScopeFilter) =>
        withPublishedHistoryState(owner, () => {
          if (hasScopeFilter(filter)) {
            try {
              return (
                listHistoryEntries(owner, 'undos', filter, isEntryConfined)
                  .length > 0
              );
            } catch {
              return false;
            }
          }

          return isHeadEntryConfined('undos');
        }),
      pending: () =>
        withPublishedHistoryState(owner, () =>
          readVisiblePendingDirection(editor, readPendingHistoryReplay(owner))
        ),
    }) satisfies HistoryStateApi;
  }

  return Object.assign(() => readHistory(editor), {
    entries: (branch: 'redo' | 'undo' = 'undo', filter?: HistoryScopeFilter) =>
      withPublishedHistoryState(editor, () => {
        try {
          return listHistoryEntries(
            editor,
            branch === 'redo' ? 'redos' : 'undos',
            filter
          );
        } catch {
          return [];
        }
      }),
    hasRedo: (filter?: HistoryScopeFilter) =>
      withPublishedHistoryState(editor, () => {
        if (isRedoFrozen(editor)) return false;
        try {
          if (hasScopeFilter(filter)) {
            return listHistoryEntries(editor, 'redos', filter).length > 0;
          }

          return peekHistoryEntry(editor, 'redos') !== undefined;
        } catch {
          return false;
        }
      }),
    hasUndo: (filter?: HistoryScopeFilter) =>
      withPublishedHistoryState(editor, () => {
        try {
          if (hasScopeFilter(filter)) {
            return listHistoryEntries(editor, 'undos', filter).length > 0;
          }

          return peekHistoryEntry(editor, 'undos') !== undefined;
        } catch {
          return false;
        }
      }),
    pending: () =>
      withPublishedHistoryState(
        editor,
        () => readPendingHistoryReplay(editor)?.direction ?? null
      ),
  }) satisfies HistoryStateApi;
};

export const createNamedRecordRefChecker = (editor: Editor) => {
  let namedRefCache:
    | Readonly<{
        names: unknown;
        namingSet: string;
        pending: unknown;
        redos: unknown;
        refs: ReadonlySet<string>;
        revision: number;
        undos: unknown;
      }>
    | undefined;

  return (
    namingSet: string,
    names: (
      record: Readonly<Record<string, unknown>>
    ) => readonly string[] | null,
    targetId: string
  ): boolean =>
    withPublishedHistoryState(editor, () => {
      const store = getStore(editor);

      if (
        namedRefCache &&
        namedRefCache.revision === store.revision &&
        namedRefCache.undos === store.undos &&
        namedRefCache.redos === store.redos &&
        namedRefCache.pending === store.pendingReplay &&
        namedRefCache.namingSet === namingSet &&
        namedRefCache.names === names
      ) {
        return namedRefCache.refs.has(targetId);
      }

      const refs = new Set<string>();
      const seenBatches = new WeakSet<Batch>();
      const seenBranches = new WeakSet<object>();
      const collectRec = (rec: unknown) => {
        let parsed: unknown = rec;

        if (typeof parsed === 'string') {
          try {
            parsed = JSON.parse(parsed);
          } catch {
            return;
          }
        }
        if (!parsed || typeof parsed !== 'object') return;
        try {
          const found = names(parsed as Readonly<Record<string, unknown>>);

          if (found) {
            for (const id of found) refs.add(id);
          }
        } catch {
          // Ignore malformed legacy or partial patch shapes.
        }
      };
      const collectChange = (change: DocumentChange | undefined) => {
        if (!change) return;
        for (const step of getV4RecordSteps(change)) {
          if (step.recordSet !== namingSet) continue;
          if (step.action === 'put') collectRec(step.record);
          else if (step.action === 'patch') collectRec(step.delta.set);
        }
        const entries = getInternalDocumentChangeRecords(change).get(namingSet);

        if (entries) {
          for (const value of entries.values()) {
            if (value !== null) collectRec(value);
          }
        }
      };
      const collectBatch = (batch: Batch | null | undefined) => {
        for (
          let current: Batch | null | undefined = batch;
          current && !seenBatches.has(current);
          current = historyFallbackOf(current)
        ) {
          seenBatches.add(current);
          collectChange(current.change);
          collectChange(historyUnsettleOf(current));
          collectChange(historyRestOf(current));
        }
      };
      const collectBranch = (
        branch: HistoryBranch<Value> | null | undefined
      ) => {
        for (
          let current: HistoryBranch<Value> | null | undefined = branch;
          current && !seenBranches.has(current);
          current = current.next
        ) {
          seenBranches.add(current);
          collectBatch(current.batch);
          const { kept } = current;

          if (kept) {
            collectBranch(kept.kind === 'fallback' ? kept.plain : kept.branch);
          }
        }
      };

      collectBranch(store.undos);
      collectBranch(store.redos);
      if (store.pendingReplay) {
        const { entry, undosAtClaim } = store.pendingReplay;

        if (entry) {
          collectBatch(entry.batch);
          if (entry.kept) {
            collectBranch(
              entry.kept.kind === 'fallback'
                ? entry.kept.plain
                : entry.kept.branch
            );
          }
        }
        if (undosAtClaim && undosAtClaim !== 'trimmed') {
          collectBranch(undosAtClaim);
        }
      }

      namedRefCache = {
        names,
        namingSet,
        pending: store.pendingReplay,
        redos: store.redos,
        refs,
        revision: store.revision,
        undos: store.undos,
      };

      return refs.has(targetId);
    });
};
