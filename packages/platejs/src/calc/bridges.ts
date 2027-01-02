import { recordGet, valueOf } from '../core';
import { calcNodeKey } from './keys';
import type {
  CalcEditorSource,
  CalcFieldRef,
  CalcGraph,
  CalcNodeKey,
  CalcNodeRef,
  CalcQuerySubscriptionSource,
  CalcWorkspaceSource,
  ConnectEditorCalcOptions,
  ConnectWorkspaceCalcOptions,
  ConnectWorkspaceQueryCalcOptions,
} from './types';

const readSourceRecordEntries = (
  recordSource: CalcEditorSource,
  setName: string
): ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>]> => {
  const collection = valueOf(recordSource).records?.[setName];
  return collection ? Object.entries(collection) : [];
};

const readSourceRecord = (
  recordSource: CalcEditorSource,
  setName: string,
  id: string
): Readonly<Record<string, unknown>> | undefined =>
  recordGet(recordSource, setName, id);

const recordGroupKey = (
  docId: string | undefined,
  recordSet: string,
  recordId: string
): string => JSON.stringify([docId ?? null, recordSet, recordId]);

/**
 * Connect an `Editor` to a `CalcGraph`.
 * Seeds initial record fields and tracks owned field keys per `(recordSet, recordId)`
 * so unsets and drops purge stale inputs cleanly with zero ghost entries.
 */
export const connectEditorCalc = <TValue>(
  editor: CalcEditorSource,
  graph: CalcGraph<TValue>,
  options: ConnectEditorCalcOptions<TValue>
): (() => void) => {
  const { docId, flushOnCommit = false, mapFieldValue, recordSets } = options;
  const watchedSets = new Set(recordSets);
  const ownedFieldsByRecord = new Map<string, Set<string>>();

  const syncRecord = (
    recordSet: string,
    recordId: string,
    record: Readonly<Record<string, unknown>> | undefined
  ): void => {
    const gKey = recordGroupKey(docId, recordSet, recordId);
    const prevFields = ownedFieldsByRecord.get(gKey) ?? new Set<string>();
    const nextFields = new Set<string>();

    if (record) {
      for (const [field, rawVal] of Object.entries(record)) {
        const mapped = mapFieldValue(rawVal, { field, recordId, recordSet });
        const ref: CalcFieldRef = {
          ...(docId !== undefined ? { docId } : {}),
          field,
          kind: 'field',
          recordId,
          recordSet,
        };

        if (mapped !== undefined) {
          graph.setInput(ref, mapped);
          nextFields.add(field);
        } else if (prevFields.has(field)) {
          graph.removeNode(ref);
        }
      }
    }

    for (const oldField of prevFields) {
      if (!nextFields.has(oldField)) {
        graph.removeNode({
          ...(docId !== undefined ? { docId } : {}),
          field: oldField,
          kind: 'field',
          recordId,
          recordSet,
        });
      }
    }

    if (nextFields.size > 0) {
      ownedFieldsByRecord.set(gKey, nextFields);
    } else {
      ownedFieldsByRecord.delete(gKey);
    }
  };

  graph.batch(() => {
    for (const setName of recordSets) {
      for (const [recordId, record] of readSourceRecordEntries(
        editor,
        setName
      )) {
        syncRecord(setName, recordId, record);
      }
    }
  });
  if (flushOnCommit) graph.flush();

  const unsubscribe = editor.subscribe((receipt) => {
    if (receipt.changes.length === 0) {
      let touched = false;
      graph.batch(() => {
        for (const setName of recordSets) {
          const current = new Map(readSourceRecordEntries(editor, setName));
          for (const gKey of [...ownedFieldsByRecord.keys()]) {
            const [, keySet, keyId] = JSON.parse(gKey) as [
              string | null,
              string,
              string,
            ];
            if (keySet === setName && !current.has(keyId)) {
              touched = true;
              syncRecord(setName, keyId, undefined);
            }
          }
          for (const [recordId, record] of current) {
            touched = true;
            syncRecord(setName, recordId, record);
          }
        }
      });
      if (touched && flushOnCommit) {
        graph.flush();
      }
      return;
    }

    const touchedRecords = new Map<
      string,
      { id: string; set: string; dropped: boolean }
    >();
    for (const change of receipt.changes) {
      for (const step of change.steps) {
        if (step.kind !== 'record' || !('collection' in step)) continue;
        if (!watchedSets.has(step.collection)) continue;
        touchedRecords.set(`${step.collection}\0${step.id}`, {
          dropped: step.value === null,
          id: step.id,
          set: step.collection,
        });
      }
    }

    if (touchedRecords.size === 0) return;

    graph.batch(() => {
      for (const { dropped, id, set } of touchedRecords.values()) {
        syncRecord(
          set,
          id,
          dropped ? undefined : readSourceRecord(editor, set, id)
        );
      }
    });

    if (flushOnCommit) {
      graph.flush();
    }
  });

  return () => {
    unsubscribe();
  };
};

/**
 * Connect a `#6` `Workspace` to a `CalcGraph` for cross-document `O(dirty)` propagation.
 * - Subscribes to `workspace.subscribeDeltas` before seeding existing documents so no
 *   barrier is missed.
 * - Tracks every input ref owned by this bridge per document so `remove`, `invalidate-content`,
 *   `replace`, and `clear` purge stale inputs without deleting caller-registered formulas.
 * - Fences asynchronous cold `readDocument` calls with per-doc and global generation counters
 *   so stale cold reads can never repopulate revoked or deleted documents.
 */
export const connectWorkspaceCalc = <TValue>(
  workspace: CalcWorkspaceSource,
  graph: CalcGraph<TValue>,
  options: ConnectWorkspaceCalcOptions<TValue>
): (() => void) => {
  const { flushOnDelta = false, mapFieldValue, recordSets } = options;
  const watchedSets = recordSets ? new Set(recordSets) : null;

  // docId -> recordGroupKey -> Set<field>
  const ownedByDoc = new Map<
    string,
    Map<string, { fields: Set<string>; recordId: string; recordSet: string }>
  >();
  const docGeneration = new Map<string, number>();
  let globalGeneration = 0;
  let disposed = false;

  const bumpDocGeneration = (docId: string): number => {
    const next = (docGeneration.get(docId) ?? 0) + 1;

    docGeneration.set(docId, next);

    return next;
  };

  const syncDocRecord = (
    docId: string,
    recordSet: string,
    recordId: string,
    record: Readonly<Record<string, unknown>> | undefined
  ): void => {
    if (watchedSets && !watchedSets.has(recordSet)) return;

    let docMap = ownedByDoc.get(docId);

    if (!docMap) {
      docMap = new Map();
      ownedByDoc.set(docId, docMap);
    }
    const gKey = recordGroupKey(docId, recordSet, recordId);
    const prevEntry = docMap.get(gKey);
    const prevFields = prevEntry?.fields ?? new Set<string>();
    const nextFields = new Set<string>();

    if (record) {
      for (const [field, rawVal] of Object.entries(record)) {
        const mapped = mapFieldValue(rawVal, {
          docId,
          field,
          recordId,
          recordSet,
        });
        const ref: CalcFieldRef = {
          docId,
          field,
          kind: 'field',
          recordId,
          recordSet,
        };

        if (mapped !== undefined) {
          graph.setInput(ref, mapped);
          nextFields.add(field);
        } else if (prevFields.has(field)) {
          graph.removeNode(ref);
        }
      }
    }

    for (const oldField of prevFields) {
      if (!nextFields.has(oldField)) {
        graph.removeNode({
          docId,
          field: oldField,
          kind: 'field',
          recordId,
          recordSet,
        });
      }
    }

    if (nextFields.size > 0) {
      docMap.set(gKey, { fields: nextFields, recordId, recordSet });
    } else {
      docMap.delete(gKey);
      if (docMap.size === 0) ownedByDoc.delete(docId);
    }
  };

  const purgeDocOwned = (docId: string): void => {
    const docMap = ownedByDoc.get(docId);

    if (!docMap) return;
    for (const { fields, recordId, recordSet } of docMap.values()) {
      for (const field of fields) {
        graph.removeNode({
          docId,
          field,
          kind: 'field',
          recordId,
          recordSet,
        });
      }
    }
    ownedByDoc.delete(docId);
  };

  const replaceDocFromRecordsMap = (
    docId: string,
    records:
      | Readonly<Record<string, Readonly<Record<string, unknown>>>>
      | undefined
  ): void => {
    const seenGroups = new Set<string>();

    if (records) {
      for (const [recordSet, byId] of Object.entries(records)) {
        if (watchedSets && !watchedSets.has(recordSet)) continue;
        for (const [recordId, rawRec] of Object.entries(byId)) {
          if (rawRec && typeof rawRec === 'object' && !Array.isArray(rawRec)) {
            seenGroups.add(recordGroupKey(docId, recordSet, recordId));
            syncDocRecord(
              docId,
              recordSet,
              recordId,
              rawRec as Readonly<Record<string, unknown>>
            );
          }
        }
      }
    }

    const docMap = ownedByDoc.get(docId);

    if (docMap) {
      for (const [gKey, entry] of [...docMap.entries()]) {
        if (!seenGroups.has(gKey)) {
          syncDocRecord(docId, entry.recordSet, entry.recordId, undefined);
        }
      }
    }
  };

  const hydrateDocRecords = (docId: string): void => {
    const gen = bumpDocGeneration(docId);
    const snapGlobalGen = globalGeneration;
    const hydratedEditor = workspace.doc(docId).editor();

    if (hydratedEditor && watchedSets) {
      graph.batch(() => {
        const seenGroups = new Set<string>();

        for (const setName of watchedSets) {
          for (const [recordId, rec] of readSourceRecordEntries(
            hydratedEditor,
            setName
          )) {
            seenGroups.add(recordGroupKey(docId, setName, recordId));
            syncDocRecord(docId, setName, recordId, rec);
          }
        }
        const docMap = ownedByDoc.get(docId);

        if (docMap) {
          for (const [gKey, entry] of [...docMap.entries()]) {
            if (!seenGroups.has(gKey)) {
              syncDocRecord(docId, entry.recordSet, entry.recordId, undefined);
            }
          }
        }
      });
      if (flushOnDelta) graph.flush();
      return;
    }

    void workspace.readDocument(docId).then((docValue) => {
      if (
        disposed ||
        globalGeneration !== snapGlobalGen ||
        docGeneration.get(docId) !== gen
      ) {
        return;
      }
      graph.batch(() => {
        replaceDocFromRecordsMap(docId, docValue?.records);
      });
      if (flushOnDelta) graph.flush();
    });
  };

  // Subscribe BEFORE initial seeding so no concurrent delta is dropped.
  const unsubscribe = workspace.subscribeDeltas((delta) => {
    if (disposed) return;

    let touched = false;

    graph.batch(() => {
      for (const entry of delta.entries) {
        if (entry.kind === 'clear') {
          globalGeneration += 1;
          for (const docId of [...ownedByDoc.keys()]) {
            bumpDocGeneration(docId);
            purgeDocOwned(docId);
          }
          touched = true;
          continue;
        }

        if (entry.kind === 'remove' || entry.kind === 'invalidate-content') {
          bumpDocGeneration(entry.docId);
          purgeDocOwned(entry.docId);
          touched = true;
          continue;
        }
        if (entry.kind !== 'upsert') continue;
        if (entry.recordDelta.kind === 'unchanged') continue;

        if (entry.recordDelta.kind === 'ops') {
          bumpDocGeneration(entry.docId);
          for (const [recordSet, byId] of Object.entries(
            entry.recordDelta.ops
          )) {
            if (watchedSets && !watchedSets.has(recordSet)) continue;
            for (const [recordId, rawJson] of Object.entries(byId)) {
              touched = true;
              if (rawJson === null) {
                syncDocRecord(entry.docId, recordSet, recordId, undefined);
              } else {
                try {
                  const parsed: unknown = JSON.parse(rawJson);

                  if (
                    parsed &&
                    typeof parsed === 'object' &&
                    !Array.isArray(parsed)
                  ) {
                    syncDocRecord(
                      entry.docId,
                      recordSet,
                      recordId,
                      parsed as Readonly<Record<string, unknown>>
                    );
                  }
                } catch {
                  // Ignore malformed record JSON.
                }
              }
            }
          }
          continue;
        }

        touched = true;
        hydrateDocRecords(entry.docId);
      }
    });

    if (touched && flushOnDelta) {
      graph.flush();
    }
  });

  for (const summary of workspace.list()) {
    hydrateDocRecords(summary.id);
  }

  return () => {
    disposed = true;
    globalGeneration += 1;
    unsubscribe();
  };
};

/**
 * Connect a `#20` `WorkspaceQuerySubscription` to a `CalcGraph` using keyed snapshot diffs
 * so duplicate multiplicity stays owned by the query engine and stale rows are purged cleanly.
 */
export const connectWorkspaceQueryCalc = <TRow, TValue>(
  subscription: CalcQuerySubscriptionSource<TRow>,
  graph: CalcGraph<TValue>,
  options: ConnectWorkspaceQueryCalcOptions<TRow, TValue>
): (() => void) => {
  const { flushOnChange = false, getRowKey, mapRow } = options;
  const ownedByRow = new Map<string, Map<CalcNodeKey, CalcNodeRef>>();

  const applySnapshot = (): void => {
    const snap = subscription.snapshot();

    if (
      (snap.status !== undefined && snap.status !== 'ready') ||
      snap.data === undefined
    ) {
      return;
    }

    const rows = snap.data;
    const seenRowKeys = new Set<string>();

    graph.batch(() => {
      for (const row of rows) {
        const rowKey = getRowKey(row);

        seenRowKeys.add(rowKey);
        const prevRefs =
          ownedByRow.get(rowKey) ?? new Map<CalcNodeKey, CalcNodeRef>();
        const nextRefs = new Map<CalcNodeKey, CalcNodeRef>();

        for (const [ref, value] of mapRow(row, rowKey)) {
          const nk = calcNodeKey(ref);

          graph.setInput(ref, value);
          nextRefs.set(nk, ref);
        }

        for (const [oldKey, oldRef] of prevRefs) {
          if (!nextRefs.has(oldKey)) {
            graph.removeNode(oldRef);
          }
        }

        if (nextRefs.size > 0) ownedByRow.set(rowKey, nextRefs);
        else ownedByRow.delete(rowKey);
      }

      for (const [oldRowKey, oldRefs] of [...ownedByRow.entries()]) {
        if (!seenRowKeys.has(oldRowKey)) {
          for (const ref of oldRefs.values()) {
            graph.removeNode(ref);
          }
          ownedByRow.delete(oldRowKey);
        }
      }
    });

    if (flushOnChange) {
      graph.flush();
    }
  };

  applySnapshot();
  const unsubscribe = subscription.subscribe(applySnapshot);

  return () => {
    unsubscribe();
  };
};
