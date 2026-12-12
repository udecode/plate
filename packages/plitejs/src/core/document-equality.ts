import type { EditorDocumentValue } from '../interfaces/editor';
import type { EditorJsonValue } from '../interfaces/json';
import { getDefined } from '../internal/get-defined';
import { readNamedRootChildren } from '../internal/root-location';
import { classifyDocumentChange } from './change/builder';
import {
  createV4DocumentChange,
  DocumentChange,
} from './change/document-change';
import { cloneJson, jsonEqual } from './change/json';
import { extractV4Between } from './change/v4/extract';
import {
  isInternalRecordSet,
  type V4RecordStep,
  type V4Step,
} from './change/v4/types';
import {
  getRecordIds,
  getRecordSetVersion,
  getRecordText,
  getValueRecords,
  NO_RECORD_OPS,
  readRecord,
  type RecordStore,
  recordOpsBetween,
} from './record-store';
import {
  type CompiledEditorSchema,
  schemaSetValuedResolver,
} from './schema-compiler';

export const areRecordStoresEqual = (
  left: RecordStore,
  right: RecordStore
): boolean => {
  if (left === right) return true;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;
  for (const setName of leftKeys) {
    if (!Object.hasOwn(right, setName)) return false;
    const leftVer = getRecordSetVersion(left, setName);
    const rightVer = getRecordSetVersion(right, setName);

    if (leftVer === rightVer) continue;
    const leftIds = [...getRecordIds(left, setName)];
    const rightIds = [...getRecordIds(right, setName)];

    if (leftIds.length !== rightIds.length) return false;
    for (let i = 0; i < leftIds.length; i += 1) {
      const id = getDefined(leftIds[i]);

      if (id !== rightIds[i]) return false;
      if (
        getRecordText(left, setName, id) !== getRecordText(right, setName, id)
      ) {
        return false;
      }
    }
  }

  return true;
};

/**
 * Diff two documents into a single `DocumentChange` carrying tree V4 steps,
 * field-level `V4RecordStep`s for mutable record sets, and `RecordOps` for
 * immutable record sets.
 */
export const diffProjectedDocuments = (
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  schema?: CompiledEditorSchema | null
): DocumentChange => {
  const isSetValued = schema ? schemaSetValuedResolver(schema) : undefined;
  const treeSteps = extractV4Between(
    before,
    after,
    isSetValued ? { isSetValued } : undefined
  );
  const beforeRecords = getValueRecords(before);
  const afterRecords = getValueRecords(after);
  const rawRecordOps = recordOpsBetween(beforeRecords, afterRecords);
  const recordSteps: V4RecordStep[] = [];
  const immutableOps = new Map<string, Map<string, string | null>>();
  let writeSeq = 0;

  for (const [setName, writes] of rawRecordOps) {
    if (isInternalRecordSet(setName)) continue;

    const compiledSet = schema?.recordSets.get(setName);

    if (compiledSet?.mutable) {
      const beforeVer = getRecordSetVersion(beforeRecords, setName);
      const afterVer = getRecordSetVersion(afterRecords, setName);

      for (const [id, json] of writes) {
        writeSeq += 1;
        const writeId = `lens-diff:${writeSeq}`;

        if (json === null) {
          recordSteps.push({
            action: 'drop',
            id,
            op: 'patch_record',
            recordSet: setName,
            writeId,
          });
          continue;
        }
        const beforeRec = readRecord(beforeVer, id);
        const afterRec = readRecord(afterVer, id);

        if (!afterRec) continue;
        if (!beforeRec) {
          recordSteps.push({
            action: 'put',
            id,
            op: 'patch_record',
            record: cloneJson(afterRec),
            recordSet: setName,
            writeId,
          });
          continue;
        }

        const setDelta: Record<string, EditorJsonValue> = {};
        const unsetKeys: string[] = [];
        const allKeys = new Set([
          ...Object.keys(beforeRec),
          ...Object.keys(afterRec),
        ]);

        for (const key of allKeys) {
          const hadBefore = Object.hasOwn(beforeRec, key);
          const hasAfter = Object.hasOwn(afterRec, key);

          if (
            hadBefore &&
            hasAfter &&
            jsonEqual(beforeRec[key], afterRec[key])
          ) {
            continue;
          }
          if (hasAfter) {
            setDelta[key] = cloneJson(afterRec[key]) as EditorJsonValue;
          } else if (hadBefore) {
            unsetKeys.push(key);
          }
        }

        if (Object.keys(setDelta).length > 0 || unsetKeys.length > 0) {
          recordSteps.push({
            action: 'patch',
            delta: {
              ...(Object.keys(setDelta).length > 0 ? { set: setDelta } : {}),
              ...(unsetKeys.length > 0 ? { unset: unsetKeys } : {}),
            },
            id,
            op: 'patch_record',
            recordSet: setName,
            writeId,
          });
        }
      }
      continue;
    }

    immutableOps.set(setName, new Map(writes));
  }

  const allSteps: readonly V4Step[] =
    recordSteps.length > 0 ? [...treeSteps, ...recordSteps] : treeSteps;

  if (allSteps.length === 0 && immutableOps.size === 0) {
    return DocumentChange.empty;
  }

  const change = createV4DocumentChange(allSteps, {
    authoritative: false,
    records: immutableOps.size > 0 ? immutableOps : NO_RECORD_OPS,
  });

  return classifyDocumentChange(before, after, change);
};

export const areProjectedDocsEqual = (
  left: EditorDocumentValue,
  right: EditorDocumentValue
): boolean => {
  if (left === right) return true;
  if (!jsonEqual(left.children, right.children)) return false;
  if (!jsonEqual(left.meta ?? null, right.meta ?? null)) return false;

  const leftRoots = left.roots ?? {};
  const rightRoots = right.roots ?? {};
  const leftRootNames = Object.keys(leftRoots);
  const rightRootNames = Object.keys(rightRoots);

  if (leftRootNames.length !== rightRootNames.length) return false;
  for (const name of leftRootNames) {
    if (!Object.hasOwn(rightRoots, name)) return false;
    if (
      !jsonEqual(
        readNamedRootChildren(leftRoots, name),
        readNamedRootChildren(rightRoots, name)
      )
    ) {
      return false;
    }
  }

  return areRecordStoresEqual(getValueRecords(left), getValueRecords(right));
};
