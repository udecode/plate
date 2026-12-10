import type { DocumentChange, Editor, EditorDocumentValue, Value } from '..';
import {
  getV4RecordSteps,
  mapDocumentChangeRecordSteps,
} from '../core/change/document-change';
import { jsonEqual, type JsonRecord } from '../core/change/json';
import {
  computeRecordWriteIdFromMeta,
  parseRecordSetMemberKey,
  parseRecordWriteIdToMeta,
  readRecordExpectedKeyWriteId,
  readRecordFieldBaseWriteId,
  readRecordMeta,
  readRecordWriteId,
  recordMetaKey,
  type StoredRecordMeta,
} from '../core/change/v4/record-steps';
import {
  V4_RECORD_META_SET,
  V4_REGISTER_SET,
  type V4RecordStep,
} from '../core/change/v4/types';
import {
  applyRecordOps,
  canonicalRecordJson,
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  withValueRecords,
} from '../core/record-store';
import type { AnyEditor } from '../interfaces/editor';
import type { Batch } from './history';
import {
  type HistoryReplay,
  historyReplaySchemaOf,
  recordHistoryReplay,
} from './history-replay';
import {
  copyBatchMeta,
  historyCarriedOf,
  historyProgramOf,
  historyRestOf,
  historyUnsettleOf,
} from './history-step-id';
import { getHistoryRuntime } from './history-store';

const isSetMemberValueEqual = (
  leftRecord: Readonly<JsonRecord> | undefined,
  rightRecord: Readonly<JsonRecord> | undefined,
  field: string,
  memberJson: string
): boolean => {
  const leftArr = Array.isArray(leftRecord?.[field])
    ? (leftRecord[field] as readonly unknown[])
    : [];
  const rightArr = Array.isArray(rightRecord?.[field])
    ? (rightRecord[field] as readonly unknown[])
    : [];
  const leftHas = leftArr.some(
    (item) => canonicalRecordJson(item) === memberJson
  );
  const rightHas = rightArr.some(
    (item) => canonicalRecordJson(item) === memberJson
  );

  return leftHas === rightHas;
};

export const recordLocalHistoryRecordWriteIds = (
  editor: AnyEditor,
  change: DocumentChange | undefined
): void => {
  if (!change) return;

  const steps = getV4RecordSteps(change);

  if (steps.length === 0) return;

  const { localHistoryWriteIds } = getHistoryRuntime(editor);

  for (const step of steps) {
    localHistoryWriteIds.add(step.writeId);
    if (step.action === 'patch' && step.expectedWriteIds) {
      for (const expected of Object.values(step.expectedWriteIds)) {
        if (typeof expected === 'string') {
          localHistoryWriteIds.add(
            parseRecordWriteIdToMeta(expected).baseWriteId
          );
        }
      }
    }
  }
};

export const rebindLocalHistoryBranch = <
  V extends Value,
  B extends Readonly<{
    base: EditorDocumentValue<V>;
    batch: Batch<V>;
    replay: HistoryReplay<EditorDocumentValue<V>>;
  }>,
>(
  editor: Editor<V>,
  head: B | null,
  current: EditorDocumentValue<V>
): B | null => {
  if (!head) return null;

  const { localHistoryWriteIds } = getHistoryRuntime(editor);

  if (localHistoryWriteIds.size === 0) return head;

  const regSteps = getV4RecordSteps(head.batch.change);

  if (regSteps.length === 0) return head;

  const baseRecords = getValueRecords(head.base);
  const curRecords = getValueRecords(current);

  if (baseRecords === curRecords) return head;

  const baseRecordOps = new Map<string, Map<string, string | null>>();
  const stageBaseOp = (set: string, id: string, json: string) => {
    let entries = baseRecordOps.get(set);

    if (!entries) {
      entries = new Map();
      baseRecordOps.set(set, entries);
    }
    entries.set(id, json);
  };

  const canRebindWholeRecord = (recordSet: string, id: string): boolean => {
    const baseRec = readRecord(getRecordSetVersion(baseRecords, recordSet), id);
    const curRec = readRecord(getRecordSetVersion(curRecords, recordSet), id);

    if (recordSet === V4_REGISTER_SET) {
      if (!baseRec || !curRec) return false;
      if (!jsonEqual(baseRec.value, curRec.value)) return false;

      return (
        typeof curRec.writeId === 'string' &&
        localHistoryWriteIds.has(curRec.writeId)
      );
    }

    if (!baseRec || !curRec || !jsonEqual(baseRec, curRec)) return false;

    const baseMeta = readRecordMeta(baseRecords, recordSet, id);
    const curMeta = readRecordMeta(curRecords, recordSet, id);

    if (!baseMeta || !curMeta) return false;
    if (
      curMeta.baseWriteId !== baseMeta.baseWriteId &&
      !localHistoryWriteIds.has(curMeta.baseWriteId)
    ) {
      return false;
    }

    const curFields = curMeta.fields ?? {};
    const baseFields = baseMeta.fields ?? {};

    for (const [k, v] of Object.entries(curFields)) {
      if (baseFields[k] !== v && !localHistoryWriteIds.has(v)) {
        return false;
      }
    }

    return true;
  };

  let anyRebound = false;

  const rebindStep = (step: V4RecordStep): V4RecordStep => {
    const { id, recordSet } = step;

    if (step.action === 'drop' || step.action === 'put') {
      if (step.expectedWriteId === undefined || step.expectedWriteId === null) {
        return step;
      }
      const baseWriteId = readRecordWriteId(baseRecords, recordSet, id);
      const curWriteId = readRecordWriteId(curRecords, recordSet, id);

      if (
        curWriteId === null ||
        baseWriteId === curWriteId ||
        step.expectedWriteId !== baseWriteId ||
        !canRebindWholeRecord(recordSet, id)
      ) {
        return step;
      }

      anyRebound = true;
      if (recordSet === V4_REGISTER_SET) {
        const curRec = readRecord(
          getRecordSetVersion(curRecords, V4_REGISTER_SET),
          id
        );

        if (curRec) {
          stageBaseOp(V4_REGISTER_SET, id, canonicalRecordJson(curRec));
        }
      } else {
        const curMeta = readRecordMeta(curRecords, recordSet, id);

        if (curMeta) {
          const payload =
            curMeta.fields && Object.keys(curMeta.fields).length > 0
              ? { baseWriteId: curMeta.baseWriteId, fields: curMeta.fields }
              : { baseWriteId: curMeta.baseWriteId };

          stageBaseOp(
            V4_RECORD_META_SET,
            recordMetaKey(recordSet, id),
            canonicalRecordJson(payload)
          );
        }
      }

      return { ...step, expectedWriteId: curWriteId };
    }

    if (!step.expectedWriteIds) return step;

    const baseRec = readRecord(getRecordSetVersion(baseRecords, recordSet), id);
    const curRec = readRecord(getRecordSetVersion(curRecords, recordSet), id);

    if (!baseRec || !curRec) return step;

    const baseMeta = readRecordMeta(baseRecords, recordSet, id);
    const curMeta = readRecordMeta(curRecords, recordSet, id);

    if (!baseMeta || !curMeta) return step;

    let stepChanged = false;
    const nextExpected: Record<string, string | null> = {
      ...step.expectedWriteIds,
    };
    const nextBaseFields: Record<string, string> = { ...baseMeta.fields };
    let nextBaseWriteId = baseMeta.baseWriteId;

    for (const [key, expected] of Object.entries(step.expectedWriteIds)) {
      if (expected === null) continue;
      const isIncrementKey = Object.hasOwn(step.delta.increment ?? {}, key);

      if (isIncrementKey) {
        const baseFieldId = readRecordFieldBaseWriteId(
          baseRecords,
          recordSet,
          id,
          key
        );
        const curFieldId = readRecordFieldBaseWriteId(
          curRecords,
          recordSet,
          id,
          key
        );

        if (
          curFieldId === null ||
          baseFieldId === curFieldId ||
          expected !== baseFieldId
        ) {
          continue;
        }

        const counterPrefix = `${key}\u0002`;
        const curFieldsMap = curMeta.fields ?? {};
        const hasSurvivingLocalIncrement = Object.entries(curFieldsMap).some(
          ([mk, mv]) =>
            mk.startsWith(counterPrefix) && localHistoryWriteIds.has(mv)
        );

        if (!hasSurvivingLocalIncrement) continue;

        nextExpected[key] = curFieldId;
        stepChanged = true;
        anyRebound = true;
        if (curMeta.fields && Object.hasOwn(curMeta.fields, key)) {
          nextBaseFields[key] = curMeta.fields[key];
        } else {
          nextBaseFields[key] = curFieldId;
        }
        continue;
      }

      const baseFieldId = readRecordExpectedKeyWriteId(
        baseRecords,
        recordSet,
        id,
        key
      );
      const curFieldId = readRecordExpectedKeyWriteId(
        curRecords,
        recordSet,
        id,
        key
      );

      if (
        curFieldId === null ||
        baseFieldId === curFieldId ||
        expected !== baseFieldId
      ) {
        continue;
      }

      const parsedMember = parseRecordSetMemberKey(key);
      const valueMatches = parsedMember
        ? isSetMemberValueEqual(
            baseRec,
            curRec,
            parsedMember.field,
            parsedMember.memberJson
          )
        : jsonEqual(baseRec[key], curRec[key]);

      if (!valueMatches) continue;

      const baseRawWriteId =
        baseMeta.fields && Object.hasOwn(baseMeta.fields, key)
          ? baseMeta.fields[key]
          : parsedMember &&
              baseMeta.fields &&
              Object.hasOwn(baseMeta.fields, parsedMember.field)
            ? baseMeta.fields[parsedMember.field]
            : baseMeta.baseWriteId;
      const curRawWriteId =
        curMeta.fields && Object.hasOwn(curMeta.fields, key)
          ? curMeta.fields[key]
          : parsedMember &&
              curMeta.fields &&
              Object.hasOwn(curMeta.fields, parsedMember.field)
            ? curMeta.fields[parsedMember.field]
            : curMeta.baseWriteId;

      if (!curRawWriteId) continue;

      let canRebindField = localHistoryWriteIds.has(curRawWriteId);

      if (
        !canRebindField &&
        !parsedMember &&
        curRawWriteId === baseRawWriteId
      ) {
        const prefix = `${key}\u0001`;
        const curFieldsMap = curMeta.fields ?? {};
        const baseFieldsMap = baseMeta.fields ?? {};
        let hasLocalMemberChange = false;
        let allMemberChangesLocal = true;

        for (const [mk, mv] of Object.entries(curFieldsMap)) {
          if (!mk.startsWith(prefix)) continue;
          if (baseFieldsMap[mk] === mv) continue;
          if (localHistoryWriteIds.has(mv)) {
            hasLocalMemberChange = true;
          } else {
            allMemberChangesLocal = false;
            break;
          }
        }
        canRebindField = hasLocalMemberChange && allMemberChangesLocal;
      }

      if (!canRebindField) continue;

      nextExpected[key] = curFieldId;
      stepChanged = true;
      anyRebound = true;

      if (curMeta.fields && Object.hasOwn(curMeta.fields, key)) {
        nextBaseFields[key] = curMeta.fields[key];
      } else if (
        parsedMember &&
        curMeta.fields &&
        Object.hasOwn(curMeta.fields, parsedMember.field)
      ) {
        delete nextBaseFields[key];
        nextBaseFields[parsedMember.field] = curMeta.fields[parsedMember.field];
      } else if (localHistoryWriteIds.has(curMeta.baseWriteId)) {
        delete nextBaseFields[key];
        if (parsedMember) delete nextBaseFields[parsedMember.field];
        nextBaseWriteId = curMeta.baseWriteId;
      }

      if (!parsedMember && curMeta.fields) {
        const prefix = `${key}\u0001`;

        for (const [mk, mv] of Object.entries(curMeta.fields)) {
          if (mk.startsWith(prefix) && localHistoryWriteIds.has(mv)) {
            nextBaseFields[mk] = mv;
          }
        }
      }
    }

    // Absorb local-history writeId updates (and cleared per-field stamps after a
    // local put) on sibling fields of the same record whose user values match baseRec,
    // so mappedOnto sees no spurious metadata diff.
    if (localHistoryWriteIds.has(curMeta.baseWriteId)) {
      for (const k of Object.keys(nextBaseFields)) {
        if (curMeta.fields && Object.hasOwn(curMeta.fields, k)) continue;
        const parsedMember = parseRecordSetMemberKey(k);
        const matches = parsedMember
          ? isSetMemberValueEqual(
              baseRec,
              curRec,
              parsedMember.field,
              parsedMember.memberJson
            )
          : jsonEqual(baseRec[k], curRec[k]);

        if (matches) {
          delete nextBaseFields[k];
          nextBaseWriteId = curMeta.baseWriteId;
          anyRebound = true;
        }
      }
    }
    if (curMeta.fields) {
      for (const [k, v] of Object.entries(curMeta.fields)) {
        if (nextBaseFields[k] === v || !localHistoryWriteIds.has(v)) continue;
        const parsedMember = parseRecordSetMemberKey(k);
        const matches = parsedMember
          ? isSetMemberValueEqual(
              baseRec,
              curRec,
              parsedMember.field,
              parsedMember.memberJson
            )
          : jsonEqual(baseRec[k], curRec[k]);

        if (matches) {
          nextBaseFields[k] = v;
          anyRebound = true;
        }
      }
    }

    if (
      nextBaseWriteId !== baseMeta.baseWriteId ||
      computeRecordWriteIdFromMeta({
        baseWriteId: nextBaseWriteId,
        fields: nextBaseFields,
      }) !== computeRecordWriteIdFromMeta(baseMeta)
    ) {
      const updatedMeta: StoredRecordMeta =
        Object.keys(nextBaseFields).length > 0
          ? { baseWriteId: nextBaseWriteId, fields: nextBaseFields }
          : { baseWriteId: nextBaseWriteId };

      stageBaseOp(
        V4_RECORD_META_SET,
        recordMetaKey(recordSet, id),
        canonicalRecordJson(updatedMeta)
      );
    }

    return stepChanged ? { ...step, expectedWriteIds: nextExpected } : step;
  };

  const reboundChange = mapDocumentChangeRecordSteps(
    head.batch.change,
    rebindStep
  );

  if (!anyRebound) return head;

  const reboundBase =
    baseRecordOps.size > 0
      ? withValueRecords(head.base, applyRecordOps(baseRecords, baseRecordOps))
      : head.base;
  const rest = historyRestOf(head.batch);
  const unsettle = historyUnsettleOf(head.batch);
  const reboundReplay = recordHistoryReplay(
    historyReplaySchemaOf(editor),
    reboundBase,
    reboundChange,
    head.replay.direction,
    {
      carried: historyCarriedOf(head.batch),
      parts: rest && unsettle ? { rest, unsettle } : undefined,
      program: historyProgramOf(head.batch),
    }
  );

  return Object.freeze({
    ...head,
    base: reboundBase,
    batch: Object.freeze(
      copyBatchMeta(head.batch, { ...head.batch, change: reboundReplay.change })
    ),
    replay: reboundReplay,
  });
};
