import type {
  EditorBranchConflict,
  EditorBranchConflictChoice,
  EditorBranchConflictKind,
  EditorBranchConflictStrategy,
  EditorBranchConflictTarget,
} from '../interfaces/branch';
import type { EditorDocumentValue, Value } from '../interfaces/editor';
import { getDefined } from '../internal/get-defined';
import { readNamedRootChildren } from '../internal/root-location';
import {
  bindV4DocumentChange,
  createV4DocumentChange,
  hasAuthoritativeV4Source,
  DocumentChange,
  getInternalDocumentChangeRecords,
  getV4RecordSteps,
  getV4Steps,
} from './change/document-change';
import { cloneJson, isRecord, jsonEqual, type JsonRecord } from './change/json';
import type { DocumentSetPropertyResolver } from './change/root-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from './change/tokens';
import {
  applyV4Steps,
  applyV4StepToState,
  cloneMutableV4State,
  createMutableV4State,
} from './change/v4/apply';
import { extractV4Between } from './change/v4/extract';
import {
  canonicalizeRebasedGrids,
  type GridSchemaSpec,
} from './change/v4/grid';
import { collectElementIds } from './change/v4/ids';
import { invertV4Steps } from './change/v4/invert';
import {
  docViewFromMutableState,
  rebaseV4Changes,
  transformV4StepPair,
} from './change/v4/rebase';
import { isEmptyRecordPropDelta } from './change/v4/record-delta';
import { readRecordMeta, touchedDeltaKeys } from './change/v4/record-steps';
import {
  isEmptyPropDelta,
  subtractV4SetValues,
  V4_RECORD_META_SET,
  V4_REGISTER_SET,
  type V4PropDelta,
  type V4RecordPropDelta,
  type V4RecordStep,
  type V4Step,
} from './change/v4/types';
import { fingerprintEditorJson } from './json-fingerprint';
import {
  canonicalRecordJson,
  getRecordIds,
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  type RecordOps,
  type RecordStore,
} from './record-store';
import type { CompiledEditorSchema } from './schema-compiler';

type MutableRecordOps = Map<string, Map<string, string | null>>;

export type BranchMergeEngineInput<V extends Value = Value> = Readonly<{
  base: EditorDocumentValue<V>;
  branchChanges: readonly DocumentChange[];
  branchHead: EditorDocumentValue<V>;
  gridSpec?: GridSchemaSpec | null;
  isSetValued?: DocumentSetPropertyResolver;
  parentChanges: readonly DocumentChange[];
  parentHead: EditorDocumentValue<V>;
  resolutions?: Readonly<Record<string, EditorBranchConflictChoice>>;
  schema: CompiledEditorSchema;
  strategy: EditorBranchConflictStrategy;
  validateDocument: (value: EditorDocumentValue) => void;
}>;

export type BranchMergeEngineResult<V extends Value = Value> =
  | Readonly<{
      change: DocumentChange;
      document: EditorDocumentValue<V>;
      fastForward: boolean;
      kind: 'merged';
    }>
  | Readonly<{
      kind: 'unchanged';
    }>
  | Readonly<{
      conflicts: readonly [EditorBranchConflict, ...EditorBranchConflict[]];
      kind: 'conflict';
    }>;

const createBranchWriteIdMinter = (seed: string): (() => string) => {
  let seq = 0;

  return () => {
    seq += 1;

    return `brw.${seed}.${seq.toString(36)}`;
  };
};

const isSchemaSetField = (
  schema: CompiledEditorSchema,
  recordSet: string,
  field: string
): boolean => {
  const rs = schema.recordSets.get(recordSet);

  if (!rs) return false;
  if (rs.fields?.get(field)?.descriptor.kind === 'set') return true;
  if (rs.mixins) {
    for (const mixinFields of rs.mixins.values()) {
      if (mixinFields.get(field)?.descriptor.kind === 'set') return true;
    }
  }

  return false;
};

const makeConflictId = (
  kind: EditorBranchConflictKind,
  target: EditorBranchConflictTarget,
  detail: unknown
): string =>
  `conflict:${kind}:${fingerprintEditorJson({ detail, kind, target }).slice(0, 16)}`;

const resolveChoice = (
  conflictId: string,
  strategy: EditorBranchConflictStrategy,
  resolutions?: Readonly<Record<string, EditorBranchConflictChoice>>
): EditorBranchConflictChoice | null => {
  const explicit = resolutions?.[conflictId];

  if (explicit === 'branch' || explicit === 'parent') return explicit;
  if (strategy === 'branch' || strategy === 'parent') return strategy;

  return null;
};

const composeChangeList = (
  changes: readonly DocumentChange[],
  start: JsonEditorValue
): DocumentChange => {
  if (changes.length === 0) return DocumentChange.empty;
  if (changes.length === 1) return getDefined(changes[0]);

  let composed = getDefined(changes[0]);

  for (let i = 1; i < changes.length; i += 1) {
    composed = composed.compose(getDefined(changes[i]), start);
  }

  return composed;
};

type ExtractedSide = Readonly<{
  authoritative: boolean;
  immutableOps: RecordOps;
  recordSteps: readonly V4RecordStep[];
  treeSteps: readonly V4Step[];
}>;

const extractSideChanges = (
  base: JsonEditorValue,
  changes: readonly DocumentChange[],
  isSetValued?: DocumentSetPropertyResolver
): ExtractedSide => {
  const treeSteps: V4Step[] = [];
  const recordSteps: V4RecordStep[] = [];
  const immutableOps: MutableRecordOps = new Map();
  let authoritative = true;

  let cursor = base;

  for (const change of changes) {
    if (change.empty) continue;

    const nextCursor = change.apply(cursor);
    const carriedSteps = getV4Steps(change);
    const steps =
      carriedSteps ?? extractV4Between(cursor, nextCursor, { isSetValued });

    if (carriedSteps === null || !hasAuthoritativeV4Source(change)) {
      authoritative = false;
    }

    for (const step of steps) {
      if (step.op === 'patch_record') {
        recordSteps.push(step);
      } else {
        treeSteps.push(step);
      }
    }

    for (const step of getV4RecordSteps(change)) {
      if (!recordSteps.includes(step)) {
        recordSteps.push(step);
      }
    }

    for (const [set, entries] of getInternalDocumentChangeRecords(change)) {
      if (set === V4_RECORD_META_SET || set === V4_REGISTER_SET) continue;

      let bucket = immutableOps.get(set);

      if (!bucket) {
        bucket = new Map();
        immutableOps.set(set, bucket);
      }
      for (const [id, json] of entries) {
        bucket.set(id, json);
      }
    }

    cursor = nextCursor;
  }

  return {
    authoritative,
    immutableOps,
    recordSteps,
    treeSteps,
  };
};

const addRecordTouch = (
  map: Map<string, Set<string>>,
  set: string,
  id: string
) => {
  if (set === V4_RECORD_META_SET) return;
  let ids = map.get(set);

  if (!ids) {
    ids = new Set();
    map.set(set, ids);
  }
  ids.add(id);
};

const collectTouchedRecordIds = (
  baseRecords: RecordStore,
  headRecords: RecordStore,
  side: ExtractedSide
): Map<string, Set<string>> => {
  const touched = new Map<string, Set<string>>();

  for (const step of side.recordSteps) {
    addRecordTouch(touched, step.recordSet, step.id);
  }
  for (const [set, entries] of side.immutableOps) {
    for (const id of entries.keys()) {
      addRecordTouch(touched, set, id);
    }
  }

  // Also scan record-meta diffs so fields written back to their base value are
  // never missed.
  for (const set of [
    ...getRecordIds(baseRecords, V4_RECORD_META_SET),
    ...getRecordIds(headRecords, V4_RECORD_META_SET),
  ]) {
    try {
      const parsed: unknown = JSON.parse(set);

      if (
        Array.isArray(parsed) &&
        parsed.length === 2 &&
        typeof parsed[0] === 'string' &&
        typeof parsed[1] === 'string'
      ) {
        const bMeta = readRecordMeta(baseRecords, parsed[0], parsed[1]);
        const hMeta = readRecordMeta(headRecords, parsed[0], parsed[1]);

        if (!jsonEqual(bMeta, hMeta)) {
          addRecordTouch(touched, parsed[0], parsed[1]);
        }
      }
    } catch {
      // Ignore malformed keys.
    }
  }

  return touched;
};

type FieldOpSummary = {
  netIncrement: bigint;
  onlyIncrementOps: boolean;
  onlySetOps: boolean;
  setAdded: unknown[];
  setRemoved: unknown[];
};

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);

const clampSafeIntBig = (sum: bigint): number =>
  sum > MAX_SAFE_BIG
    ? Number.MAX_SAFE_INTEGER
    : sum < MIN_SAFE_BIG
      ? Number.MIN_SAFE_INTEGER
      : Number(sum);

const splitSafeIntIncrement = (delta: bigint): number[] => {
  const chunks: number[] = [];
  let rem = delta;

  while (rem !== 0n) {
    if (rem > MAX_SAFE_BIG) {
      chunks.push(Number.MAX_SAFE_INTEGER);
      rem -= MAX_SAFE_BIG;
    } else if (rem < MIN_SAFE_BIG) {
      chunks.push(Number.MIN_SAFE_INTEGER);
      rem -= MIN_SAFE_BIG;
    } else {
      chunks.push(Number(rem));
      rem = 0n;
    }
  }

  return chunks;
};

const collectTouchedFieldsForRecord = (
  baseRecords: RecordStore,
  headRecords: RecordStore,
  baseRec: Readonly<JsonRecord> | null,
  headRec: Readonly<JsonRecord> | null,
  recordSet: string,
  id: string,
  steps: readonly V4RecordStep[]
): Map<string, FieldOpSummary> => {
  const fields = new Map<string, FieldOpSummary>();
  const ensure = (key: string): FieldOpSummary => {
    let entry = fields.get(key);

    if (!entry) {
      entry = {
        netIncrement: 0n,
        onlyIncrementOps: true,
        onlySetOps: true,
        setAdded: [],
        setRemoved: [],
      };
      fields.set(key, entry);
    }

    return entry;
  };

  for (const step of steps) {
    if (step.recordSet !== recordSet || step.id !== id) continue;
    if (step.action === 'drop') {
      const keys = new Set([...fields.keys(), ...Object.keys(baseRec ?? {})]);

      for (const k of keys) {
        const s = ensure(k);

        s.onlySetOps = false;
        s.onlyIncrementOps = false;
        s.netIncrement = 0n;
        s.setAdded.length = 0;
        s.setRemoved.length = 0;
      }
    } else if (step.action === 'put') {
      const keys = new Set([
        ...fields.keys(),
        ...Object.keys(baseRec ?? {}),
        ...Object.keys(step.record),
      ]);

      for (const k of keys) {
        const s = ensure(k);

        s.onlySetOps = false;
        s.onlyIncrementOps = false;
        s.netIncrement = 0n;
        s.setAdded.length = 0;
        s.setRemoved.length = 0;
      }
    } else if (step.action === 'patch') {
      for (const k of Object.keys(step.delta.set ?? {})) {
        const s = ensure(k);

        s.onlySetOps = false;
        s.onlyIncrementOps = false;
      }
      for (const k of step.delta.unset ?? []) {
        const s = ensure(k);

        s.onlySetOps = false;
        s.onlyIncrementOps = false;
      }
      for (const [k, vals] of Object.entries(step.delta.add ?? {})) {
        const summary = ensure(k);

        summary.onlyIncrementOps = false;
        summary.setAdded.push(...vals);
      }
      for (const [k, vals] of Object.entries(step.delta.remove ?? {})) {
        const summary = ensure(k);

        summary.onlyIncrementOps = false;
        summary.setRemoved.push(...vals);
      }
      for (const [k, amount] of Object.entries(step.delta.increment ?? {})) {
        const summary = ensure(k);

        summary.onlySetOps = false;
        summary.netIncrement += BigInt(amount);
      }
    }
  }

  const baseMeta = readRecordMeta(baseRecords, recordSet, id);
  const headMeta = readRecordMeta(headRecords, recordSet, id);
  const metaKeys = new Set([
    ...Object.keys(baseMeta?.fields ?? {}),
    ...Object.keys(headMeta?.fields ?? {}),
  ]);

  for (const mk of metaKeys) {
    const fieldName = mk.includes('\u0001')
      ? mk.slice(0, mk.indexOf('\u0001'))
      : mk.includes('\u0002')
        ? mk.slice(0, mk.indexOf('\u0002'))
        : mk;

    if (baseMeta?.fields?.[mk] !== headMeta?.fields?.[mk]) {
      ensure(fieldName);
    }
  }

  const valueKeys = new Set([
    ...Object.keys(baseRec ?? {}),
    ...Object.keys(headRec ?? {}),
  ]);

  for (const k of valueKeys) {
    const bHas = baseRec !== null && Object.hasOwn(baseRec, k);
    const hHas = headRec !== null && Object.hasOwn(headRec, k);

    if (
      (bHas !== hHas || !jsonEqual(baseRec?.[k], headRec?.[k])) &&
      !fields.has(k)
    ) {
      const s = ensure(k);

      s.onlySetOps = false;
      s.onlyIncrementOps = false;
    }
  }

  return fields;
};

const mergeRecordsThreeWay = (
  baseRecords: RecordStore,
  parentRecords: RecordStore,
  branchRecords: RecordStore,
  parentSide: ExtractedSide,
  branchSide: ExtractedSide,
  schema: CompiledEditorSchema,
  strategy: EditorBranchConflictStrategy,
  resolutions: Readonly<Record<string, EditorBranchConflictChoice>> | undefined,
  conflicts: EditorBranchConflict[],
  mintWriteId: () => string
): Readonly<{
  immutableOps: MutableRecordOps;
  recordSteps: V4RecordStep[];
}> => {
  const parentTouched = collectTouchedRecordIds(
    baseRecords,
    parentRecords,
    parentSide
  );
  const branchTouched = collectTouchedRecordIds(
    baseRecords,
    branchRecords,
    branchSide
  );

  const outSteps: V4RecordStep[] = [];
  const outImmutable: MutableRecordOps = new Map();

  const emitImmutable = (set: string, id: string, json: string | null) => {
    let bucket = outImmutable.get(set);

    if (!bucket) {
      bucket = new Map();
      outImmutable.set(set, bucket);
    }
    bucket.set(id, json);
  };

  for (const [recordSet, ids] of [...branchTouched.entries()].sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)
  )) {
    const isSharedState = recordSet === V4_REGISTER_SET;
    const isMutable =
      isSharedState || schema.recordSets.get(recordSet)?.mutable === true;

    for (const id of [...ids].sort()) {
      const parentAlsoTouched = parentTouched.get(recordSet)?.has(id) ?? false;
      const baseRaw =
        readRecord(getRecordSetVersion(baseRecords, recordSet), id) ?? null;
      const parentRaw =
        readRecord(getRecordSetVersion(parentRecords, recordSet), id) ?? null;
      const branchRaw =
        readRecord(getRecordSetVersion(branchRecords, recordSet), id) ?? null;

      // 1. Immutable record sets
      if (!isMutable) {
        if (!parentAlsoTouched) {
          if (branchRaw === null) {
            if (parentRaw !== null) emitImmutable(recordSet, id, null);
          } else if (!jsonEqual(parentRaw, branchRaw)) {
            emitImmutable(recordSet, id, canonicalRecordJson(branchRaw));
          }
          continue;
        }

        if (jsonEqual(parentRaw, branchRaw)) continue;

        const target: EditorBranchConflictTarget = Object.freeze({
          id,
          kind: 'record',
          set: recordSet,
        });
        const conflictId = makeConflictId('record', target, {
          base: baseRaw,
          branch: branchRaw,
          parent: parentRaw,
        });
        const choice = resolveChoice(conflictId, strategy, resolutions);

        if (choice === null) {
          conflicts.push(
            Object.freeze({
              baseValue: baseRaw ?? undefined,
              branchValue: branchRaw ?? undefined,
              id: conflictId,
              kind: 'record',
              parentValue: parentRaw ?? undefined,
              reason: `Concurrent conflicting edits to immutable record "${recordSet}/${id}".`,
              target,
            })
          );
        } else if (choice === 'branch') {
          emitImmutable(
            recordSet,
            id,
            branchRaw === null ? null : canonicalRecordJson(branchRaw)
          );
        }
        continue;
      }

      // 2. Shared-state register set (`records['shared-state']`)
      if (isSharedState) {
        const baseVal = isRecord(baseRaw) ? baseRaw.value : undefined;
        const parentVal = isRecord(parentRaw) ? parentRaw.value : undefined;
        const branchVal = isRecord(branchRaw) ? branchRaw.value : undefined;
        const parentHas = parentRaw !== null;
        const branchHas = branchRaw !== null;

        if (!parentAlsoTouched) {
          if (!branchHas) {
            if (parentHas) {
              outSteps.push({
                action: 'drop',
                id,
                op: 'patch_record',
                recordSet: V4_REGISTER_SET,
                writeId: mintWriteId(),
              });
            }
          } else {
            outSteps.push({
              action: 'put',
              id,
              op: 'patch_record',
              record: { value: cloneJson(branchVal) },
              recordSet: V4_REGISTER_SET,
              writeId: mintWriteId(),
            });
          }
          continue;
        }

        if (parentHas === branchHas && jsonEqual(parentVal, branchVal)) {
          continue;
        }

        const target: EditorBranchConflictTarget = Object.freeze({
          id,
          kind: 'record',
          set: V4_REGISTER_SET,
        });
        const conflictId = makeConflictId('record', target, {
          base: baseVal,
          branch: branchVal,
          parent: parentVal,
        });
        const choice = resolveChoice(conflictId, strategy, resolutions);

        if (choice === null) {
          conflicts.push(
            Object.freeze({
              baseValue: baseVal,
              branchValue: branchVal,
              id: conflictId,
              kind: 'record',
              parentValue: parentVal,
              reason: `Concurrent conflicting writes to shared state "${id}".`,
              target,
            })
          );
        } else if (choice === 'branch') {
          if (!branchHas) {
            outSteps.push({
              action: 'drop',
              id,
              op: 'patch_record',
              recordSet: V4_REGISTER_SET,
              writeId: mintWriteId(),
            });
          } else {
            outSteps.push({
              action: 'put',
              id,
              op: 'patch_record',
              record: { value: cloneJson(branchVal) },
              recordSet: V4_REGISTER_SET,
              writeId: mintWriteId(),
            });
          }
        }
        continue;
      }

      // 3. Mutable typed user record set (Substrate #1)
      const baseRec = isRecord(baseRaw) ? baseRaw : null;
      const parentRec = isRecord(parentRaw) ? parentRaw : null;
      const branchRec = isRecord(branchRaw) ? branchRaw : null;

      if (!parentAlsoTouched) {
        if (!branchRec) {
          if (parentRec) {
            outSteps.push({
              action: 'drop',
              id,
              op: 'patch_record',
              recordSet,
              writeId: mintWriteId(),
            });
          }
        } else if (!parentRec) {
          outSteps.push({
            action: 'put',
            id,
            op: 'patch_record',
            record: cloneJson(branchRec),
            recordSet,
            writeId: mintWriteId(),
          });
        } else {
          const branchFields = collectTouchedFieldsForRecord(
            baseRecords,
            branchRecords,
            baseRec,
            branchRec,
            recordSet,
            id,
            branchSide.recordSteps
          );
          const { delta, extraIncrements } = buildNetRecordFieldDelta(
            baseRec,
            parentRec,
            branchRec,
            branchFields,
            schema,
            recordSet
          );

          if (!isEmptyRecordPropDelta(delta)) {
            outSteps.push({
              action: 'patch',
              delta,
              id,
              op: 'patch_record',
              recordSet,
              writeId: mintWriteId(),
            });
          }
          for (const extra of extraIncrements) {
            outSteps.push({
              action: 'patch',
              delta: { increment: extra },
              id,
              op: 'patch_record',
              recordSet,
              writeId: mintWriteId(),
            });
          }
        }
        continue;
      }

      // Both sides touched this mutable record
      if (!parentRec && !branchRec) continue;

      if (!parentRec || !branchRec) {
        const target: EditorBranchConflictTarget = Object.freeze({
          id,
          kind: 'record',
          set: recordSet,
        });
        const conflictId = makeConflictId('record', target, {
          base: baseRec,
          branch: branchRec,
          parent: parentRec,
        });
        const choice = resolveChoice(conflictId, strategy, resolutions);

        if (choice === null) {
          conflicts.push(
            Object.freeze({
              baseValue: baseRec ?? undefined,
              branchValue: branchRec ?? undefined,
              id: conflictId,
              kind: 'record',
              parentValue: parentRec ?? undefined,
              reason: !parentRec
                ? `Parent deleted record "${recordSet}/${id}" that branch modified.`
                : `Branch deleted record "${recordSet}/${id}" that parent modified.`,
              target,
            })
          );
        } else if (choice === 'branch') {
          if (!branchRec) {
            outSteps.push({
              action: 'drop',
              id,
              op: 'patch_record',
              recordSet,
              writeId: mintWriteId(),
            });
          } else {
            outSteps.push({
              action: 'put',
              id,
              op: 'patch_record',
              record: cloneJson(branchRec),
              recordSet,
              writeId: mintWriteId(),
            });
          }
        }
        continue;
      }

      // Both parentRec and branchRec exist: field-granular merge
      const parentFields = collectTouchedFieldsForRecord(
        baseRecords,
        parentRecords,
        baseRec,
        parentRec,
        recordSet,
        id,
        parentSide.recordSteps
      );
      const branchFields = collectTouchedFieldsForRecord(
        baseRecords,
        branchRecords,
        baseRec,
        branchRec,
        recordSet,
        id,
        branchSide.recordSteps
      );

      const mergedSet: JsonRecord = {};
      const mergedUnset: string[] = [];
      const mergedAdd: Record<string, unknown[]> = {};
      const mergedRemove: Record<string, unknown[]> = {};
      const mergedIncrement: Record<string, number> = {};
      const extraIncrementDeltas: Array<Record<string, number>> = [];
      const pushIncrement = (fieldName: string, deltaBig: bigint) => {
        const chunks = splitSafeIntIncrement(deltaBig);

        if (chunks.length === 0) return;
        mergedIncrement[fieldName] = getDefined(chunks[0]);
        for (let idx = 1; idx < chunks.length; idx += 1) {
          extraIncrementDeltas.push({ [fieldName]: getDefined(chunks[idx]) });
        }
      };

      for (const [field, bSummary] of [...branchFields.entries()].sort(
        ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)
      )) {
        const pSummary = parentFields.get(field);
        const bHas = Object.hasOwn(branchRec, field);
        const pHas = Object.hasOwn(parentRec, field);
        const bVal = branchRec[field];
        const pVal = parentRec[field];
        const isSetField = isSchemaSetField(schema, recordSet, field);
        const baseArr = Array.isArray(baseRec?.[field])
          ? (baseRec[field] as readonly unknown[])
          : isSetField
            ? []
            : null;
        const pArr = Array.isArray(pVal) ? pVal : isSetField ? [] : null;
        const bArr = Array.isArray(bVal) ? bVal : isSetField ? [] : null;

        if (!pSummary) {
          // Disjoint field: auto-merge cleanly!
          if (bSummary.onlyIncrementOps && bSummary.netIncrement !== 0n) {
            const baseFieldVal = baseRec?.[field];
            const baseNum =
              typeof baseFieldVal === 'number' &&
              Number.isSafeInteger(baseFieldVal)
                ? baseFieldVal
                : baseFieldVal === undefined
                  ? 0
                  : null;
            const expectedBranchVal =
              baseNum !== null
                ? clampSafeIntBig(BigInt(baseNum) + bSummary.netIncrement)
                : null;

            if (expectedBranchVal !== null && bVal === expectedBranchVal) {
              pushIncrement(field, bSummary.netIncrement);
            } else if (!bHas) {
              if (pHas) mergedUnset.push(field);
            } else if (!pHas || !jsonEqual(pVal, bVal)) {
              mergedSet[field] = cloneJson(bVal);
            }
          } else if (bSummary.onlySetOps && baseArr && pArr && bArr) {
            const added = subtractV4SetValues(bArr, baseArr);
            const removed = subtractV4SetValues(baseArr, bArr);

            if (added.length > 0) mergedAdd[field] = added;
            if (removed.length > 0) mergedRemove[field] = removed;
            if (
              added.length === 0 &&
              removed.length === 0 &&
              !pHas &&
              bHas &&
              bArr.length === 0
            ) {
              mergedSet[field] = [];
            }
          } else if (!bHas) {
            if (pHas) mergedUnset.push(field);
          } else if (!pHas || !jsonEqual(pVal, bVal)) {
            mergedSet[field] = cloneJson(bVal);
          }
          continue;
        }

        if (pSummary.onlyIncrementOps && bSummary.onlyIncrementOps) {
          const baseFieldVal = baseRec?.[field];
          const baseNum =
            typeof baseFieldVal === 'number' &&
            Number.isSafeInteger(baseFieldVal)
              ? baseFieldVal
              : baseFieldVal === undefined
                ? 0
                : null;

          if (baseNum !== null) {
            const expectedParentVal = clampSafeIntBig(
              BigInt(baseNum) + pSummary.netIncrement
            );
            const expectedBranchVal = clampSafeIntBig(
              BigInt(baseNum) + bSummary.netIncrement
            );

            // Auto-merge pure increment streams only when intermediate
            // safe-integer saturation did not alter either side's final value.
            if (pVal === expectedParentVal && bVal === expectedBranchVal) {
              if (bSummary.netIncrement !== 0n) {
                pushIncrement(field, bSummary.netIncrement);
              }
              continue;
            }
          }
        }

        // Both touched `field`: check set-valued member-level merge first
        let hasSetAddRemoveClash = false;

        if (
          pSummary.onlySetOps &&
          bSummary.onlySetOps &&
          baseArr &&
          pArr &&
          bArr
        ) {
          const pAdded = subtractV4SetValues(pArr, baseArr);
          const pRemoved = subtractV4SetValues(baseArr, pArr);
          const bAdded = subtractV4SetValues(bArr, baseArr);
          const bRemoved = subtractV4SetValues(baseArr, bArr);
          const pAllAdded = [...pAdded, ...pSummary.setAdded];
          const pAllRemoved = [...pRemoved, ...pSummary.setRemoved];
          const bAllAdded = [...bAdded, ...bSummary.setAdded];
          const bAllRemoved = [...bRemoved, ...bSummary.setRemoved];

          hasSetAddRemoveClash =
            pAllAdded.some((item) =>
              bAllRemoved.some((other) => jsonEqual(item, other))
            ) ||
            bAllAdded.some((item) =>
              pAllRemoved.some((other) => jsonEqual(item, other))
            );

          if (!hasSetAddRemoveClash) {
            const netAdd = subtractV4SetValues(bAdded, pAdded);
            const netRemove = subtractV4SetValues(bRemoved, pRemoved);

            if (netAdd.length > 0) mergedAdd[field] = netAdd;
            if (netRemove.length > 0) mergedRemove[field] = netRemove;
            if (
              netAdd.length === 0 &&
              netRemove.length === 0 &&
              !pHas &&
              bHas &&
              bArr.length === 0
            ) {
              mergedSet[field] = [];
            }
            continue;
          }
        }

        // Equal final values deduplicate cleanly unless set ops had an explicit
        // add-vs-remove clash.
        if (!hasSetAddRemoveClash && pHas === bHas && jsonEqual(pVal, bVal)) {
          continue;
        }

        const target: EditorBranchConflictTarget = Object.freeze({
          field,
          id,
          kind: 'record',
          set: recordSet,
        });
        const conflictId = makeConflictId('record', target, {
          base: baseRec?.[field],
          branch: bVal,
          parent: pVal,
        });
        const choice = resolveChoice(conflictId, strategy, resolutions);

        if (choice === null) {
          conflicts.push(
            Object.freeze({
              baseValue: baseRec?.[field],
              branchValue: bVal,
              id: conflictId,
              kind: 'record',
              parentValue: pVal,
              reason: `Concurrent conflicting edits to field "${field}" on record "${recordSet}/${id}".`,
              target,
            })
          );
        } else if (choice === 'branch') {
          if (!bHas) {
            if (pHas) mergedUnset.push(field);
          } else if (isSetField && pArr && bArr) {
            const toAdd = subtractV4SetValues(bArr, pArr);
            const toRemove = subtractV4SetValues(pArr, bArr);

            if (toAdd.length > 0) mergedAdd[field] = toAdd;
            if (toRemove.length > 0) mergedRemove[field] = toRemove;
            if (
              toAdd.length === 0 &&
              toRemove.length === 0 &&
              !pHas &&
              bHas &&
              bArr.length === 0
            ) {
              mergedSet[field] = [];
            }
          } else {
            mergedSet[field] = cloneJson(bVal);
          }
        }
      }

      const finalDelta: V4RecordPropDelta = {
        ...(Object.keys(mergedAdd).length > 0 ? { add: mergedAdd } : {}),
        ...(Object.keys(mergedIncrement).length > 0
          ? { increment: mergedIncrement }
          : {}),
        ...(Object.keys(mergedRemove).length > 0
          ? { remove: mergedRemove }
          : {}),
        ...(Object.keys(mergedSet).length > 0 ? { set: mergedSet } : {}),
        ...(mergedUnset.length > 0 ? { unset: mergedUnset.sort() } : {}),
      };

      if (!isEmptyRecordPropDelta(finalDelta)) {
        outSteps.push({
          action: 'patch',
          delta: finalDelta,
          id,
          op: 'patch_record',
          recordSet,
          writeId: mintWriteId(),
        });
      }
      for (const extra of extraIncrementDeltas) {
        outSteps.push({
          action: 'patch',
          delta: { increment: extra },
          id,
          op: 'patch_record',
          recordSet,
          writeId: mintWriteId(),
        });
      }
    }
  }

  return {
    immutableOps: outImmutable,
    recordSteps: outSteps,
  };
};

const buildNetRecordFieldDelta = (
  baseRec: Readonly<JsonRecord> | null,
  parentRec: Readonly<JsonRecord>,
  branchRec: Readonly<JsonRecord>,
  branchFields: ReadonlyMap<string, FieldOpSummary>,
  schema: CompiledEditorSchema,
  recordSet: string
): Readonly<{
  delta: V4RecordPropDelta;
  extraIncrements: ReadonlyArray<Record<string, number>>;
}> => {
  const set: JsonRecord = {};
  const unset: string[] = [];
  const add: Record<string, unknown[]> = {};
  const remove: Record<string, unknown[]> = {};
  const increment: Record<string, number> = {};
  const extraIncrements: Array<Record<string, number>> = [];

  for (const [field, summary] of [...branchFields.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  )) {
    const bHas = Object.hasOwn(branchRec, field);
    const pHas = Object.hasOwn(parentRec, field);
    const bVal = branchRec[field];
    const pVal = parentRec[field];
    const isSetField = isSchemaSetField(schema, recordSet, field);
    const baseArr = Array.isArray(baseRec?.[field])
      ? (baseRec[field] as readonly unknown[])
      : isSetField
        ? []
        : null;
    const pArr = Array.isArray(pVal) ? pVal : isSetField ? [] : null;
    const bArr = Array.isArray(bVal) ? bVal : isSetField ? [] : null;

    if (summary.onlyIncrementOps && summary.netIncrement !== 0n) {
      const baseFieldVal = baseRec?.[field];
      const baseNum =
        typeof baseFieldVal === 'number' && Number.isSafeInteger(baseFieldVal)
          ? baseFieldVal
          : baseFieldVal === undefined
            ? 0
            : null;
      const expectedBranchVal =
        baseNum !== null
          ? clampSafeIntBig(BigInt(baseNum) + summary.netIncrement)
          : null;

      if (expectedBranchVal !== null && bVal === expectedBranchVal) {
        const chunks = splitSafeIntIncrement(summary.netIncrement);

        if (chunks.length > 0) {
          increment[field] = getDefined(chunks[0]);
          for (let idx = 1; idx < chunks.length; idx += 1) {
            extraIncrements.push({ [field]: getDefined(chunks[idx]) });
          }
        }
      } else if (!bHas) {
        if (pHas) unset.push(field);
      } else if (!pHas || !jsonEqual(pVal, bVal)) {
        set[field] = cloneJson(bVal);
      }
    } else if (summary.onlySetOps && baseArr && pArr && bArr) {
      const added = subtractV4SetValues(bArr, baseArr);
      const removed = subtractV4SetValues(baseArr, bArr);

      if (added.length > 0) add[field] = added;
      if (removed.length > 0) remove[field] = removed;
      if (
        added.length === 0 &&
        removed.length === 0 &&
        !pHas &&
        bHas &&
        bArr.length === 0
      ) {
        set[field] = [];
      }
    } else if (!bHas) {
      if (pHas) unset.push(field);
    } else if (!pHas || !jsonEqual(pVal, bVal)) {
      set[field] = cloneJson(bVal);
    }
  }

  return {
    delta: {
      ...(Object.keys(add).length > 0 ? { add } : {}),
      ...(Object.keys(increment).length > 0 ? { increment } : {}),
      ...(Object.keys(remove).length > 0 ? { remove } : {}),
      ...(Object.keys(set).length > 0 ? { set } : {}),
      ...(unset.length > 0 ? { unset: unset.sort() } : {}),
    },
    extraIncrements,
  };
};

// --- Tree / Text / Property / Root cell-level conflict detection & closure ---

type CellConflictInfo = Readonly<{
  branchValue?: unknown;
  conflictDetail?: unknown;
  formatOverlap?: Readonly<{
    end: number;
    property: string;
    start: number;
  }>;
  kind: Exclude<EditorBranchConflictKind, 'record'>;
  parentValue?: unknown;
  property?: string;
  reason: string;
  target: EditorBranchConflictTarget;
}>;

const readPropDeltaValue = (delta: V4PropDelta, property: string): unknown => {
  if (delta.set && Object.hasOwn(delta.set, property)) {
    return delta.set[property];
  }
  if (delta.unset?.includes(property)) {
    return null;
  }
  if (delta.add && Object.hasOwn(delta.add, property)) {
    return delta.add[property];
  }
  if (delta.remove && Object.hasOwn(delta.remove, property)) {
    return delta.remove[property];
  }

  return undefined;
};

const conflictingPropKeys = (
  a: V4PropDelta,
  b: V4PropDelta
): readonly string[] => {
  const aKeys = touchedDeltaKeys(a);
  const bKeys = touchedDeltaKeys(b);
  const clashes: string[] = [];

  for (const key of [...bKeys].sort()) {
    if (!aKeys.has(key)) continue;

    const aHasSet = a.set !== undefined && Object.hasOwn(a.set, key);
    const bHasSet = b.set !== undefined && Object.hasOwn(b.set, key);
    const aHasUnset = a.unset?.includes(key) ?? false;
    const bHasUnset = b.unset?.includes(key) ?? false;
    const aAdded = a.add?.[key];
    const aRemoved = a.remove?.[key];
    const bAdded = b.add?.[key];
    const bRemoved = b.remove?.[key];

    if (aHasSet && bHasSet) {
      if (!jsonEqual(a.set?.[key], b.set?.[key])) clashes.push(key);
      continue;
    }
    if (aHasUnset && bHasUnset) continue;
    if (aHasSet || bHasSet || aHasUnset || bHasUnset) {
      clashes.push(key);
      continue;
    }

    // Both are set-valued add/remove only: check member clash
    const aAddArr = aAdded ?? [];
    const aRemArr = aRemoved ?? [];
    const bAddArr = bAdded ?? [];
    const bRemArr = bRemoved ?? [];
    const memberClash =
      aAddArr.some((item) => bRemArr.some((o) => jsonEqual(item, o))) ||
      bAddArr.some((item) => aRemArr.some((o) => jsonEqual(item, o)));

    if (memberClash) clashes.push(key);
  }

  return clashes;
};

const stripKeysFromPropStep = <
  TStep extends Extract<V4Step, { op: 'format_text' | 'set_props' }>,
>(
  step: TStep,
  keysToStrip: ReadonlySet<string>
): TStep | null => {
  const nextSet: JsonRecord = {};
  const nextUnset: string[] = [];
  const nextAdd: Record<string, unknown[]> = {};
  const nextRemove: Record<string, unknown[]> = {};

  if (step.set) {
    for (const [k, v] of Object.entries(step.set)) {
      if (!keysToStrip.has(k)) nextSet[k] = v;
    }
  }
  if (step.unset) {
    for (const k of step.unset) {
      if (!keysToStrip.has(k)) nextUnset.push(k);
    }
  }
  if (step.add) {
    for (const [k, v] of Object.entries(step.add)) {
      if (!keysToStrip.has(k)) nextAdd[k] = [...v];
    }
  }
  if (step.remove) {
    for (const [k, v] of Object.entries(step.remove)) {
      if (!keysToStrip.has(k)) nextRemove[k] = [...v];
    }
  }

  const delta: V4PropDelta = {
    ...(Object.keys(nextAdd).length > 0 ? { add: nextAdd } : {}),
    ...(Object.keys(nextRemove).length > 0 ? { remove: nextRemove } : {}),
    ...(Object.keys(nextSet).length > 0 ? { set: nextSet } : {}),
    ...(nextUnset.length > 0 ? { unset: nextUnset } : {}),
  };

  if (isEmptyPropDelta(delta)) return null;

  if (step.op === 'set_props') {
    return { ...delta, id: step.id, op: 'set_props' } as TStep;
  }

  return {
    ...delta,
    length: step.length,
    offset: step.offset,
    op: 'format_text',
    target: step.target,
  } as TStep;
};

const stripPropertyRangeFromFormatStep = (
  step: Extract<V4Step, { op: 'format_text' }>,
  ovStart: number,
  ovEnd: number,
  property: string
): readonly V4Step[] => {
  const sStart = step.offset;
  const sEnd = step.offset + step.length;
  const clampedStart = Math.max(sStart, ovStart);
  const clampedEnd = Math.min(sEnd, ovEnd);

  if (clampedStart >= clampedEnd) return [step];

  const out: Array<Extract<V4Step, { op: 'format_text' }>> = [];

  if (sStart < clampedStart) {
    out.push({
      ...step,
      length: clampedStart - sStart,
      offset: sStart,
    });
  }

  const mid = stripKeysFromPropStep(
    {
      ...step,
      length: clampedEnd - clampedStart,
      offset: clampedStart,
    },
    new Set([property])
  );

  if (mid) out.push(mid);

  if (clampedEnd < sEnd) {
    out.push({
      ...step,
      length: sEnd - clampedEnd,
      offset: clampedEnd,
    });
  }

  return out;
};

const findDeleteReplacementPartners = (
  steps: readonly V4Step[],
  delIdx: number
): readonly number[] => {
  const del = steps[delIdx];

  if (!del || del.op !== 'delete_text') return [];

  const partners: number[] = [];
  let point = del.offset;

  for (let j = delIdx + 1; j < steps.length; j += 1) {
    const s = getDefined(steps[j]);

    if (s.op === 'insert_text' && s.target === del.target) {
      if (s.offset === point) {
        partners.push(j);
        point += s.text.length;
      } else if (s.offset < point) {
        point += s.text.length;
      }
    } else if (s.op === 'delete_text' && s.target === del.target) {
      if (s.offset + s.length <= point) {
        point -= s.length;
      } else if (s.offset < point) {
        point = s.offset;
      }
    } else if (
      (s.op === 'split_node' || s.op === 'remove_node') &&
      s.id === del.target
    ) {
      break;
    } else if (
      s.op === 'join_nodes' &&
      (s.target === del.target || s.source === del.target)
    ) {
      break;
    }
  }

  let delStart = del.offset;

  for (let j = delIdx - 1; j >= 0; j -= 1) {
    const s = getDefined(steps[j]);

    if (s.op === 'insert_text' && s.target === del.target) {
      if (s.offset + s.text.length === delStart) {
        partners.push(j);
        delStart = s.offset;
      } else if (s.offset + s.text.length < delStart) {
        delStart -= s.text.length;
      }
    } else if (s.op === 'delete_text' && s.target === del.target) {
      if (s.offset <= delStart) {
        delStart += s.length;
      }
    } else if (
      (s.op === 'split_node' || s.op === 'remove_node') &&
      s.id === del.target
    ) {
      break;
    } else if (
      s.op === 'join_nodes' &&
      (s.target === del.target || s.source === del.target)
    ) {
      break;
    }
  }

  return partners;
};

const findReplacementPartnerIndices = (
  steps: readonly V4Step[],
  idx: number
): readonly number[] => {
  const step = steps[idx];

  if (!step) return [];
  if (step.op === 'delete_text') {
    return findDeleteReplacementPartners(steps, idx);
  }
  if (step.op === 'insert_text') {
    const partners: number[] = [];

    for (let j = 0; j < steps.length; j += 1) {
      const candidate = getDefined(steps[j]);

      if (
        candidate.op === 'delete_text' &&
        candidate.target === step.target &&
        findDeleteReplacementPartners(steps, j).includes(idx)
      ) {
        partners.push(j);
      }
    }

    return partners;
  }

  return [];
};

const stepPrimaryTarget = (step: V4Step): EditorBranchConflictTarget => {
  switch (step.op) {
    case 'insert_text':
    case 'delete_text':
    case 'format_text':
    case 'wrap_inline': {
      return Object.freeze({ id: step.target, kind: 'element' });
    }
    case 'remove_node':
    case 'set_props':
    case 'split_node':
    case 'move_node':
    case 'unwrap_inline': {
      return Object.freeze({ id: step.id, kind: 'element' });
    }
    case 'join_nodes': {
      return Object.freeze({ id: step.target, kind: 'element' });
    }
    case 'insert_node': {
      if ('root' in step.to) {
        return Object.freeze({ kind: 'root', root: step.to.root });
      }

      return Object.freeze({ id: step.to.id, kind: 'element' });
    }
    case 'create_root':
    case 'delete_root': {
      return Object.freeze({ kind: 'root', root: step.root });
    }
    case 'patch_record': {
      return Object.freeze({
        id: step.id,
        kind: 'record',
        set: step.recordSet,
      });
    }
    default: {
      return Object.freeze({ kind: 'root', root: 'main' });
    }
  }
};

const classifySoftCellConflict = (
  aStep: V4Step,
  bStep: V4Step,
  aCurIdx: number,
  bCurIdx: number,
  parentSteps: readonly V4Step[],
  branchSteps: readonly V4Step[]
): readonly CellConflictInfo[] => {
  // 1. Same-element text conflicts
  if (
    aStep.op === 'insert_text' &&
    bStep.op === 'insert_text' &&
    aStep.target === bStep.target
  ) {
    if (
      aStep.offset === bStep.offset &&
      (aStep.text !== bStep.text ||
        !jsonEqual(aStep.marks ?? {}, bStep.marks ?? {}))
    ) {
      return [
        {
          branchValue: bStep.text,
          conflictDetail: {
            branchMarks: bStep.marks ?? {},
            branchText: bStep.text,
            offset: bStep.offset,
            op: 'insert_text',
            parentMarks: aStep.marks ?? {},
            parentText: aStep.text,
          },
          kind: 'text-overlap',
          parentValue: aStep.text,
          reason: `Concurrent text insertions at the same offset (${bStep.offset}) in element "${bStep.target}".`,
          target: Object.freeze({ id: bStep.target, kind: 'element' }),
        },
      ];
    }

    return [];
  }

  if (
    aStep.op === 'delete_text' &&
    bStep.op === 'insert_text' &&
    aStep.target === bStep.target
  ) {
    if (
      bStep.offset > aStep.offset &&
      bStep.offset < aStep.offset + aStep.length
    ) {
      return [
        {
          branchValue: bStep.text,
          conflictDetail: {
            branchText: bStep.text,
            deleteLength: aStep.length,
            deleteOffset: aStep.offset,
            insertOffset: bStep.offset,
            op: 'delete_insert',
          },
          kind: 'text-overlap',
          reason: `Branch inserted text inside a range deleted by parent in element "${bStep.target}".`,
          target: Object.freeze({ id: bStep.target, kind: 'element' }),
        },
      ];
    }

    return [];
  }

  if (
    aStep.op === 'insert_text' &&
    bStep.op === 'delete_text' &&
    aStep.target === bStep.target
  ) {
    if (
      aStep.offset > bStep.offset &&
      aStep.offset < bStep.offset + bStep.length
    ) {
      return [
        {
          conflictDetail: {
            deleteLength: bStep.length,
            deleteOffset: bStep.offset,
            insertOffset: aStep.offset,
            op: 'insert_delete',
            parentText: aStep.text,
          },
          kind: 'text-overlap',
          parentValue: aStep.text,
          reason: `Branch deleted text across a concurrent parent insertion in element "${bStep.target}".`,
          target: Object.freeze({ id: bStep.target, kind: 'element' }),
        },
      ];
    }

    return [];
  }

  if (
    aStep.op === 'delete_text' &&
    bStep.op === 'delete_text' &&
    aStep.target === bStep.target
  ) {
    const overlapStart = Math.max(aStep.offset, bStep.offset);
    const overlapEnd = Math.min(
      aStep.offset + aStep.length,
      bStep.offset + bStep.length
    );

    if (
      overlapStart < overlapEnd &&
      (findDeleteReplacementPartners(parentSteps, aCurIdx).length > 0 ||
        findDeleteReplacementPartners(branchSteps, bCurIdx).length > 0)
    ) {
      return [
        {
          conflictDetail: {
            op: 'delete_delete',
            overlapEnd,
            overlapStart,
          },
          kind: 'text-overlap',
          reason: `Concurrent overlapping text replacements in element "${bStep.target}".`,
          target: Object.freeze({ id: bStep.target, kind: 'element' }),
        },
      ];
    }

    return [];
  }

  // 2. Overlapping format_text conflicts
  if (
    aStep.op === 'format_text' &&
    bStep.op === 'format_text' &&
    aStep.target === bStep.target
  ) {
    const overlapStart = Math.max(aStep.offset, bStep.offset);
    const overlapEnd = Math.min(
      aStep.offset + aStep.length,
      bStep.offset + bStep.length
    );

    if (overlapStart < overlapEnd) {
      const clashes = conflictingPropKeys(aStep, bStep);

      return clashes.map((property) => {
        const parentValue = readPropDeltaValue(aStep, property);
        const branchValue = readPropDeltaValue(bStep, property);

        return {
          branchValue,
          conflictDetail: {
            branchValue,
            end: overlapEnd,
            op: 'format_text',
            parentValue,
            property,
            start: overlapStart,
          },
          formatOverlap: {
            end: overlapEnd,
            property,
            start: overlapStart,
          },
          kind: 'property' as const,
          parentValue,
          property,
          reason: `Concurrent conflicting "${property}" text formatting on [${overlapStart}, ${overlapEnd}) in element "${bStep.target}".`,
          target: Object.freeze({
            id: bStep.target,
            kind: 'element' as const,
            property,
          }),
        };
      });
    }

    return [];
  }

  // 3. Same-element set_props conflicts
  if (
    aStep.op === 'set_props' &&
    bStep.op === 'set_props' &&
    aStep.id === bStep.id
  ) {
    const clashes = conflictingPropKeys(aStep, bStep);

    return clashes.map((property) => {
      const parentValue = readPropDeltaValue(aStep, property);
      const branchValue = readPropDeltaValue(bStep, property);

      return {
        branchValue,
        conflictDetail: {
          branchValue,
          op: 'set_props',
          parentValue,
          property,
        },
        kind: 'property' as const,
        parentValue,
        property,
        reason: `Concurrent conflicting "${property}" property updates on element "${bStep.id}".`,
        target: Object.freeze({
          id: bStep.id,
          kind: 'element' as const,
          property,
        }),
      };
    });
  }

  return [];
};

const stepCreatedIds = (step: V4Step): Set<string> => {
  const ids = new Set<string>();

  if (step.op === 'split_node') ids.add(step.newId);
  else if (step.op === 'insert_node' || step.op === 'wrap_inline') {
    collectElementIds([step.node], ids);
  }

  return ids;
};

const stepReferencedIds = (step: V4Step): readonly string[] => {
  switch (step.op) {
    case 'insert_text':
    case 'delete_text':
    case 'format_text':
    case 'wrap_inline': {
      return [step.target];
    }
    case 'remove_node':
    case 'set_props':
    case 'split_node': {
      return [step.id];
    }
    case 'move_node': {
      return 'id' in step.to ? [step.id, step.to.id] : [step.id];
    }
    case 'insert_node': {
      return 'id' in step.to ? [step.to.id] : [];
    }
    case 'join_nodes': {
      return [step.target, step.source];
    }
    case 'unwrap_inline': {
      return [step.id, step.parent];
    }
    default: {
      return [];
    }
  }
};

/**
 * Compute transitive causal closure over `steps` starting from `seedIndices`:
 * if step `i` is dropped, any later step referencing an ID created by `i`,
 * touching a root created or re-created by `i`, or re-inserting an ID removed
 * by `i` is closed into the same dropped unit. Unrelated text edits on the
 * same element are NOT dropped here — they are shifted cleanly by
 * `filterStepsByInversion`.
 */
const closeStepDependencies = (
  steps: readonly V4Step[],
  seedIndices: ReadonlySet<number>
): Set<number> => {
  const closed = new Set(seedIndices);
  const droppedCreatedIdAt = new Map<string, number>();
  const droppedCreatedRootAt = new Map<string, number>();
  const droppedDeletedRootAt = new Map<string, number>();
  const droppedRemovedIdAt = new Map<string, number>();

  const recordMin = (map: Map<string, number>, key: string, idx: number) => {
    const prev = map.get(key);

    if (prev === undefined || idx < prev) map.set(key, idx);
  };

  let changed = true;

  while (changed) {
    changed = false;

    for (const idx of closed) {
      const step = getDefined(steps[idx]);

      for (const cid of stepCreatedIds(step)) {
        recordMin(droppedCreatedIdAt, cid, idx);
      }
      if (step.op === 'create_root') {
        recordMin(droppedCreatedRootAt, step.root, idx);
      }
      if (step.op === 'delete_root') {
        recordMin(droppedDeletedRootAt, step.root, idx);
      }
      if (step.op === 'remove_node') {
        recordMin(droppedRemovedIdAt, step.id, idx);
      }
    }

    for (let j = 0; j < steps.length; j += 1) {
      if (closed.has(j)) continue;
      const step = getDefined(steps[j]);
      let depends = false;

      for (const refId of stepReferencedIds(step)) {
        const createdAt = droppedCreatedIdAt.get(refId);

        if (createdAt !== undefined && j > createdAt) {
          depends = true;
          break;
        }
      }
      if (!depends && step.op === 'insert_node') {
        const insIds = stepCreatedIds(step);

        for (const id of insIds) {
          const removedAt = droppedRemovedIdAt.get(id);

          if (removedAt !== undefined && j > removedAt) {
            depends = true;
            break;
          }
        }
        if ('root' in step.to) {
          const rootAt = droppedCreatedRootAt.get(step.to.root);

          if (rootAt !== undefined && j > rootAt) {
            depends = true;
          }
        }
      }
      if (!depends && step.op === 'move_node' && 'root' in step.to) {
        const rootAt = droppedCreatedRootAt.get(step.to.root);

        if (rootAt !== undefined && j > rootAt) {
          depends = true;
        }
      }
      if (!depends && step.op === 'delete_root') {
        const rootAt = droppedCreatedRootAt.get(step.root);

        if (rootAt !== undefined && j > rootAt) {
          depends = true;
        }
      }
      if (!depends && step.op === 'create_root') {
        const deletedAt = droppedDeletedRootAt.get(step.root);

        if (deletedAt !== undefined && j > deletedAt) {
          depends = true;
        }
      }

      if (depends) {
        closed.add(j);
        changed = true;
      }
    }
  }

  return closed;
};

type IndexedV4Step = Readonly<{
  origIndex: number;
  step: V4Step;
}>;

type TrackedParentPiece = Readonly<{
  curIdx: number;
  origIndex: number;
  step: V4Step;
}>;

/**
 * Surgically remove `droppedIndices` from `steps` by inverting each dropped
 * step from highest index to lowest and OT-transforming all subsequent steps
 * across the inverse, preserving exact coordinates and `origIndex` tags.
 */
const filterStepsByInversion = (
  base: JsonEditorValue,
  steps: readonly IndexedV4Step[],
  droppedIndices: ReadonlySet<number>
): readonly IndexedV4Step[] | null => {
  if (droppedIndices.size === 0) return steps;

  const sortedDrops = [...droppedIndices].sort((a, b) => b - a);
  let active: IndexedV4Step[] = [...steps];

  for (const dropIdx of sortedDrops) {
    if (dropIdx < 0 || dropIdx >= active.length) continue;

    try {
      const prefix = active.slice(0, dropIdx);
      const targetItem = getDefined(active[dropIdx]);
      const tail = active.slice(dropIdx + 1);
      const docBeforeK =
        prefix.length > 0
          ? applyV4Steps(
              base,
              prefix.map((item) => item.step)
            )
          : base;
      const docAfterK = applyV4Steps(docBeforeK, [targetItem.step]);
      const invK = invertV4Steps(docBeforeK, [targetItem.step]);

      if (tail.length === 0) {
        active = prefix;
        continue;
      }

      let curInv: readonly V4Step[] = invK;
      let docCursor: JsonEditorValue = docAfterK;
      const nextTail: IndexedV4Step[] = [];

      for (const tailItem of tail) {
        const res = rebaseV4Changes(docCursor, curInv, [tailItem.step], {
          computeAfter: false,
        });

        if (!res.ok) return null;

        for (const bp of res.bPrime) {
          nextTail.push({ origIndex: tailItem.origIndex, step: bp });
        }
        docCursor = applyV4Steps(docCursor, [tailItem.step]);
        curInv = res.aPrime;
      }

      active = [...prefix, ...nextTail];
    } catch {
      return null;
    }
  }

  return active;
};

type LocatedValueElement = Readonly<{
  index: number;
  node: JsonElementNode;
  parentId: string | null;
  root: string;
}>;

const findElementInJsonValue = (
  value: JsonEditorValue,
  id: string
): LocatedValueElement | null => {
  const walk = (
    nodes: readonly JsonNode[],
    root: string,
    parentId: string | null
  ): LocatedValueElement | null => {
    for (let index = 0; index < nodes.length; index += 1) {
      const node = getDefined(nodes[index]);

      if (!isElementNode(node)) continue;
      if (node.id === id) {
        return { index, node, parentId, root };
      }

      const nested = walk(
        node.children,
        root,
        typeof node.id === 'string' ? node.id : parentId
      );

      if (nested) return nested;
    }

    return null;
  };

  const inMain = walk(value.children, 'main', null);

  if (inMain) return inMain;
  if (value.roots) {
    for (const root of Object.keys(value.roots).sort()) {
      const found = walk(
        readNamedRootChildren(value.roots, root) ?? [],
        root,
        null
      );

      if (found) return found;
    }
  }

  return null;
};

type MutableV4State = ReturnType<typeof createMutableV4State>;

type TreeMergeOutcome = Readonly<{
  conflicts: readonly EditorBranchConflict[];
  diamondFinalParentSteps?: readonly V4Step[];
  parentModified: boolean;
  rebasedTreeSteps: readonly V4Step[];
  survivingBranchSteps?: readonly V4Step[];
  survivingParentSteps: readonly V4Step[];
}>;

const MAX_TREE_MERGE_PASSES = 16;

const isOffsetOrStructureMutatingStep = (step: V4Step): boolean =>
  step.op === 'insert_text' ||
  step.op === 'delete_text' ||
  step.op === 'split_node' ||
  step.op === 'join_nodes' ||
  step.op === 'remove_node' ||
  step.op === 'wrap_inline' ||
  step.op === 'unwrap_inline';

const mergeTreesThreeWay = (
  base: JsonEditorValue,
  parentHead: JsonEditorValue,
  branchHead: JsonEditorValue,
  parentSteps: readonly V4Step[],
  branchSteps: readonly V4Step[],
  strategy: EditorBranchConflictStrategy,
  resolutions: Readonly<Record<string, EditorBranchConflictChoice>> | undefined,
  gridSpec?: GridSchemaSpec | null
): TreeMergeOutcome => {
  if (branchSteps.length === 0) {
    return {
      conflicts: [],
      parentModified: false,
      rebasedTreeSteps: [],
      survivingParentSteps: parentSteps,
    };
  }
  if (parentSteps.length === 0) {
    return {
      conflicts: [],
      parentModified: false,
      rebasedTreeSteps: branchSteps,
      survivingParentSteps: [],
    };
  }

  let curParent: readonly IndexedV4Step[] = parentSteps.map(
    (step, origIndex) => ({ origIndex, step })
  );
  let curBranch: readonly IndexedV4Step[] = branchSteps.map(
    (step, origIndex) => ({ origIndex, step })
  );
  let parentModified = false;
  const resolvedPropertyChoices = new Map<string, EditorBranchConflictChoice>();
  const rebaseOpts = {
    formatConflictWinner:
      strategy === 'parent' ? ('a' as const) : ('b' as const),
    gridSpec,
    insertTieBreak: strategy === 'parent' ? ('a' as const) : ('b' as const),
  };

  for (let pass = 0; pass < MAX_TREE_MERGE_PASSES; pass += 1) {
    const rawParentSteps = curParent.map((item) => item.step);
    const rawBranchSteps = curBranch.map((item) => item.step);
    const conflicts: EditorBranchConflict[] = [];
    const seenConflictIds = new Set<string>();
    const droppedParentCurIndices = new Set<number>();
    const droppedBranchCurIndices = new Set<number>();
    const parentSetPropStrips = new Map<number, Set<string>>();
    const branchSetPropStrips = new Map<number, Set<string>>();
    const passPropClashCount = new Map<string, number>();
    const abortedConflictedElements = new Set<string>();
    let anySetValuedBranchFormatOverride = false;

    const addPropStrip = (
      map: Map<number, Set<string>>,
      curIdx: number,
      prop: string
    ) => {
      let bucket = map.get(curIdx);

      if (!bucket) {
        bucket = new Set();
        map.set(curIdx, bucket);
      }
      bucket.add(prop);
    };

    const classifyChoice = (
      info: CellConflictInfo,
      aOrigIndex: number,
      bOrigIndex: number
    ): EditorBranchConflictChoice | null => {
      let propKey: string | null = null;

      if (info.kind === 'property' && info.property) {
        const baseKey = `${aOrigIndex}:${bOrigIndex}:${info.property}`;
        const subIdx = passPropClashCount.get(baseKey) ?? 0;

        passPropClashCount.set(baseKey, subIdx + 1);
        propKey = `${baseKey}:${subIdx}`;
      }

      const baseEl =
        info.target.kind === 'element'
          ? findElementInJsonValue(base, info.target.id)?.node
          : undefined;
      const parentEl =
        info.target.kind === 'element'
          ? findElementInJsonValue(parentHead, info.target.id)?.node
          : undefined;
      const branchEl =
        info.target.kind === 'element'
          ? findElementInJsonValue(branchHead, info.target.id)?.node
          : undefined;

      const baseVal =
        info.property && baseEl
          ? (baseEl as Record<string, unknown>)[info.property]
          : baseEl;
      const parentVal =
        info.parentValue !== undefined
          ? info.parentValue
          : info.property && parentEl
            ? (parentEl as Record<string, unknown>)[info.property]
            : parentEl;
      const branchVal =
        info.branchValue !== undefined
          ? info.branchValue
          : info.property && branchEl
            ? (branchEl as Record<string, unknown>)[info.property]
            : branchEl;

      const id = makeConflictId(
        info.kind,
        info.target,
        info.conflictDetail !== undefined
          ? info.conflictDetail
          : {
              base: baseVal,
              branch: branchVal,
              parent: parentVal,
            }
      );

      let choice = resolveChoice(id, strategy, resolutions);

      if (choice === null && pass > 0 && propKey !== null) {
        choice = resolvedPropertyChoices.get(propKey) ?? null;
      }

      if (choice === null && !seenConflictIds.has(id)) {
        seenConflictIds.add(id);
        conflicts.push(
          Object.freeze({
            ...(baseVal !== undefined ? { baseValue: baseVal } : {}),
            ...(branchVal !== undefined ? { branchValue: branchVal } : {}),
            id,
            kind: info.kind,
            ...(parentVal !== undefined ? { parentValue: parentVal } : {}),
            reason: info.reason,
            target: info.target,
          })
        );
      }

      if (choice !== null && propKey !== null) {
        resolvedPropertyChoices.set(propKey, choice);
      }

      return choice;
    };

    const scheduleSideDrop = (
      side: 'branch' | 'parent',
      curIdx: number,
      deletedElementId?: string,
      deletedRoot?: string
    ) => {
      const steps = side === 'parent' ? rawParentSteps : rawBranchSteps;
      const dropSet =
        side === 'parent' ? droppedParentCurIndices : droppedBranchCurIndices;
      const seeds = new Set<number>([curIdx]);

      for (const partner of findReplacementPartnerIndices(steps, curIdx)) {
        seeds.add(partner);
      }
      if (deletedElementId !== undefined) {
        for (let i = 0; i < steps.length; i += 1) {
          if (
            stepReferencedIds(getDefined(steps[i])).includes(deletedElementId)
          ) {
            seeds.add(i);
          }
        }
      }
      if (deletedRoot !== undefined) {
        const rootElementIds = new Set<string>();
        const baseRootChildren = readNamedRootChildren(base.roots, deletedRoot);

        if (baseRootChildren) {
          collectElementIds(baseRootChildren, rootElementIds);
        }

        const stepTargetsDeletedRoot = (step: V4Step): boolean => {
          if (
            (step.op === 'create_root' || step.op === 'delete_root') &&
            step.root === deletedRoot
          ) {
            return true;
          }
          if (
            (step.op === 'insert_node' || step.op === 'move_node') &&
            'root' in step.to &&
            step.to.root === deletedRoot
          ) {
            return true;
          }

          return stepReferencedIds(step).some((id) => rootElementIds.has(id));
        };

        let expanded = true;

        while (expanded) {
          expanded = false;
          for (let i = 0; i < steps.length; i += 1) {
            const s = getDefined(steps[i]);

            if (!stepTargetsDeletedRoot(s)) continue;
            if (!seeds.has(i)) {
              seeds.add(i);
              expanded = true;
            }
            if (s.op === 'insert_node') {
              const beforeSize = rootElementIds.size;

              collectElementIds([s.node], rootElementIds);
              if (rootElementIds.size > beforeSize) expanded = true;
            } else if (s.op === 'split_node' && !rootElementIds.has(s.newId)) {
              rootElementIds.add(s.newId);
              expanded = true;
            } else if (
              s.op === 'wrap_inline' &&
              typeof s.node.id === 'string' &&
              s.node.id.length > 0 &&
              !rootElementIds.has(s.node.id)
            ) {
              rootElementIds.add(s.node.id);
              expanded = true;
            }
          }
        }
      }
      for (const dep of closeStepDependencies(steps, seeds)) {
        dropSet.add(dep);
      }
    };

    const handleHardPairFailure = (
      apTracked: TrackedParentPiece,
      bSub: V4Step,
      bi: number,
      bOrigIndex: number,
      reason: string
    ) => {
      const deletedRootName =
        reason === 'target-deleted' && bSub.op === 'delete_root'
          ? bSub.root
          : reason === 'target-deleted' && apTracked.step.op === 'delete_root'
            ? apTracked.step.root
            : undefined;
      const kind: Exclude<EditorBranchConflictKind, 'record'> =
        reason === 'root-conflict' || deletedRootName !== undefined
          ? 'root'
          : 'structure';
      const target =
        deletedRootName !== undefined
          ? Object.freeze({
              kind: 'root' as const,
              root: deletedRootName,
            })
          : reason === 'root-conflict'
            ? Object.freeze({
                kind: 'root' as const,
                root:
                  bSub.op === 'create_root' || bSub.op === 'delete_root'
                    ? bSub.root
                    : apTracked.step.op === 'create_root' ||
                        apTracked.step.op === 'delete_root'
                      ? apTracked.step.root
                      : 'main',
              })
            : stepPrimaryTarget(bSub);

      const choice = classifyChoice(
        {
          conflictDetail:
            reason === 'target-deleted'
              ? { reason }
              : {
                  branchOp: bSub.op,
                  parentOp: apTracked.step.op,
                  reason,
                },
          kind,
          reason: `Concurrent structural conflict (${reason}) on ${
            target.kind === 'element'
              ? `element "${target.id}"`
              : target.kind === 'root'
                ? `root "${target.root}"`
                : 'document'
          }.`,
          target,
        },
        apTracked.origIndex,
        bOrigIndex
      );

      if (choice === 'branch') {
        scheduleSideDrop(
          'parent',
          apTracked.curIdx,
          reason === 'target-deleted' && bSub.op === 'remove_node'
            ? bSub.id
            : undefined,
          reason === 'target-deleted' && bSub.op === 'delete_root'
            ? bSub.root
            : undefined
        );
      } else if (choice === 'parent') {
        scheduleSideDrop(
          'branch',
          bi,
          reason === 'target-deleted' && apTracked.step.op === 'remove_node'
            ? apTracked.step.id
            : undefined,
          reason === 'target-deleted' && apTracked.step.op === 'delete_root'
            ? apTracked.step.root
            : undefined
        );
      }
    };

    const transformAtomicCell = (
      cellState: MutableV4State,
      apTracked: TrackedParentPiece,
      bStep: V4Step,
      bi: number,
      bOrigIndex: number
    ): Readonly<{
      aOut: readonly TrackedParentPiece[];
      bOut: readonly V4Step[];
      conflicted: boolean;
    }> => {
      const colDoc = docViewFromMutableState(cellState);
      const softConflicts = classifySoftCellConflict(
        apTracked.step,
        bStep,
        apTracked.curIdx,
        bi,
        rawParentSteps,
        rawBranchSteps
      );

      if (softConflicts.length > 0) {
        const hasNonProperty = softConflicts.some((s) => s.kind !== 'property');

        if (hasNonProperty) {
          for (const soft of softConflicts) {
            const choice = classifyChoice(
              soft,
              apTracked.origIndex,
              bOrigIndex
            );

            if (choice === 'branch') {
              scheduleSideDrop('parent', apTracked.curIdx);
            } else if (choice === 'parent') {
              scheduleSideDrop('branch', bi);
            }
          }

          return { aOut: [apTracked], bOut: [], conflicted: true };
        }

        // `set_props` property conflicts: strip losing keys directly from
        // `curParent` / `curBranch` and restart cleanly so set-valued
        // `add`/`remove` deltas never leak parent mutations.
        if (apTracked.step.op === 'set_props' && bStep.op === 'set_props') {
          for (const soft of softConflicts) {
            if (!soft.property) continue;
            const choice = classifyChoice(
              soft,
              apTracked.origIndex,
              bOrigIndex
            );

            if (choice === 'branch') {
              addPropStrip(
                parentSetPropStrips,
                apTracked.curIdx,
                soft.property
              );
            } else if (choice === 'parent') {
              addPropStrip(branchSetPropStrips, bi, soft.property);
            }
          }

          return { aOut: [apTracked], bOut: [], conflicted: true };
        }

        // `format_text` property conflicts: resolve each property strictly on
        // the overlapping `[start, end)` sub-range without dropping unrelated
        // marks or non-overlapping ranges.
        let resolvedAPieces: readonly V4Step[] = [apTracked.step];
        let resolvedBPieces: readonly V4Step[] = [bStep];

        for (const soft of softConflicts) {
          if (!soft.property || !soft.formatOverlap) continue;
          const choice = classifyChoice(soft, apTracked.origIndex, bOrigIndex);
          const prop = soft.property;
          const { end, start } = soft.formatOverlap;

          if (choice === 'parent' || choice === null) {
            resolvedBPieces = resolvedBPieces.flatMap<V4Step>((piece) =>
              piece.op === 'format_text'
                ? stripPropertyRangeFromFormatStep(piece, start, end, prop)
                : [piece]
            );
          } else if (choice === 'branch') {
            if (
              (apTracked.step.op === 'format_text' &&
                (apTracked.step.add?.[prop] !== undefined ||
                  apTracked.step.remove?.[prop] !== undefined)) ||
              (bStep.op === 'format_text' &&
                (bStep.add?.[prop] !== undefined ||
                  bStep.remove?.[prop] !== undefined))
            ) {
              anySetValuedBranchFormatOverride = true;
            }
            resolvedAPieces = resolvedAPieces.flatMap<V4Step>((piece) =>
              piece.op === 'format_text'
                ? stripPropertyRangeFromFormatStep(piece, start, end, prop)
                : [piece]
            );
          }
        }

        let runningB = resolvedBPieces;
        const finalASteps: V4Step[] = [];

        for (const rA of resolvedAPieces) {
          if (runningB.length === 0) {
            finalASteps.push(rA);
            continue;
          }

          const nextRunningB: V4Step[] = [];
          let runningA: readonly V4Step[] = [rA];

          for (const rB of runningB) {
            const nextRunningA: V4Step[] = [];
            let curRB: readonly V4Step[] = [rB];

            for (const aSub of runningA) {
              if (curRB.length === 0) {
                nextRunningA.push(aSub);
                continue;
              }
              const remRB: V4Step[] = [];

              for (const bSub of curRB) {
                const pairRes = transformV4StepPair(
                  colDoc,
                  aSub,
                  bSub,
                  rebaseOpts
                );

                if (!pairRes.ok) {
                  handleHardPairFailure(
                    { ...apTracked, step: aSub },
                    bSub,
                    bi,
                    bOrigIndex,
                    pairRes.reason
                  );

                  return { aOut: [apTracked], bOut: [], conflicted: true };
                }
                nextRunningA.push(...pairRes.aPrime);
                remRB.push(...pairRes.bPrime);
              }
              curRB = remRB;
            }
            runningA = nextRunningA;
            nextRunningB.push(...curRB);
          }
          finalASteps.push(...runningA);
          runningB = nextRunningB;
        }

        return {
          aOut: finalASteps.map((step) => ({
            curIdx: apTracked.curIdx,
            origIndex: apTracked.origIndex,
            step,
          })),
          bOut: runningB,
          conflicted: false,
        };
      }

      // No soft conflict: run canonical v4 OT pair transform.
      const pairRes = transformV4StepPair(
        colDoc,
        apTracked.step,
        bStep,
        rebaseOpts
      );

      if (!pairRes.ok) {
        handleHardPairFailure(apTracked, bStep, bi, bOrigIndex, pairRes.reason);

        return { aOut: [apTracked], bOut: [], conflicted: true };
      }

      return {
        aOut: pairRes.aPrime.map((step) => ({
          curIdx: apTracked.curIdx,
          origIndex: apTracked.origIndex,
          step,
        })),
        bOut: pairRes.bPrime,
        conflicted: false,
      };
    };

    const transformArrayPair = (
      startState: MutableV4State,
      aArr: readonly TrackedParentPiece[],
      bArr: readonly V4Step[],
      bi: number,
      bOrigIndex: number
    ): Readonly<{
      aPrime: readonly TrackedParentPiece[];
      bPrime: readonly V4Step[];
      conflicted: boolean;
    }> => {
      if (aArr.length === 0 || bArr.length === 0) {
        return { aPrime: aArr, bPrime: bArr, conflicted: false };
      }

      let curA: readonly TrackedParentPiece[] = aArr;
      const outB: V4Step[] = [];
      const rowBState = cloneMutableV4State(startState);

      for (let bIdx = 0; bIdx < bArr.length; bIdx += 1) {
        const bPiece = getDefined(bArr[bIdx]);
        let curB: readonly V4Step[] = [bPiece];
        const nextA: TrackedParentPiece[] = [];
        const colAState = cloneMutableV4State(rowBState);

        for (let aIdx = 0; aIdx < curA.length; aIdx += 1) {
          const aPiece = getDefined(curA[aIdx]);

          if (curB.length === 0) {
            nextA.push(aPiece);
            if (aIdx < curA.length - 1) {
              try {
                applyV4StepToState(colAState, aPiece.step);
              } catch {
                // ignore
              }
            }
            continue;
          }

          if (curB.length === 1) {
            const res = transformAtomicCell(
              colAState,
              aPiece,
              getDefined(curB[0]),
              bi,
              bOrigIndex
            );

            if (res.conflicted) {
              return { aPrime: curA, bPrime: outB, conflicted: true };
            }
            nextA.push(...res.aOut);
            curB = res.bOut;
          } else {
            const res = transformArrayPair(
              colAState,
              [aPiece],
              curB,
              bi,
              bOrigIndex
            );

            if (res.conflicted) {
              return { aPrime: curA, bPrime: outB, conflicted: true };
            }
            nextA.push(...res.aPrime);
            curB = res.bPrime;
          }

          if (aIdx < curA.length - 1) {
            try {
              applyV4StepToState(colAState, aPiece.step);
            } catch {
              // ignore
            }
          }
        }

        curA = nextA;
        outB.push(...curB);
        if (bIdx < bArr.length - 1) {
          try {
            applyV4StepToState(rowBState, bPiece);
          } catch {
            // ignore
          }
        }
      }

      return { aPrime: curA, bPrime: outB, conflicted: false };
    };

    let curA: readonly TrackedParentPiece[] = curParent.map((item, curIdx) => ({
      curIdx,
      origIndex: item.origIndex,
      step: item.step,
    }));
    const rowState = createMutableV4State(base);
    const rebasedSteps: V4Step[] = [];

    for (let bi = 0; bi < curBranch.length; bi += 1) {
      const bItem = getDefined(curBranch[bi]);
      const rawBStep = bItem.step;

      if (
        abortedConflictedElements.size > 0 &&
        stepReferencedIds(rawBStep).some((id) =>
          abortedConflictedElements.has(id)
        )
      ) {
        if (bi < curBranch.length - 1) {
          try {
            applyV4StepToState(rowState, rawBStep);
          } catch {
            // ignore
          }
        }
        continue;
      }

      const rowRes = transformArrayPair(
        rowState,
        curA,
        [rawBStep],
        bi,
        bItem.origIndex
      );

      if (rowRes.conflicted) {
        // As soon as any step drop or set_props strip is scheduled, stop this
        // pass immediately and restart on fresh inverted coordinates so later
        // steps are never evaluated against stale offsets.
        if (
          droppedParentCurIndices.size > 0 ||
          droppedBranchCurIndices.size > 0 ||
          parentSetPropStrips.size > 0 ||
          branchSetPropStrips.size > 0
        ) {
          break;
        }
        // Unresolved abort conflict: suppress follow-up steps on the same
        // element whose coordinates shifted, while continuing to collect
        // independent conflicts on other elements.
        if (isOffsetOrStructureMutatingStep(rawBStep)) {
          for (const refId of stepReferencedIds(rawBStep)) {
            abortedConflictedElements.add(refId);
          }
        }
      } else {
        rebasedSteps.push(...rowRes.bPrime);
        curA = rowRes.aPrime;
      }

      if (bi < curBranch.length - 1) {
        try {
          applyV4StepToState(rowState, rawBStep);
        } catch {
          // ignore
        }
      }
    }

    if (conflicts.length > 0) {
      return {
        conflicts,
        parentModified: false,
        rebasedTreeSteps: [],
        survivingParentSteps: [],
      };
    }

    const hasModifications =
      droppedParentCurIndices.size > 0 ||
      droppedBranchCurIndices.size > 0 ||
      parentSetPropStrips.size > 0 ||
      branchSetPropStrips.size > 0;

    if (!hasModifications) {
      let finalParentPrime: readonly V4Step[] = curA.map((item) => item.step);
      let finalBranchPrime: readonly V4Step[] = rebasedSteps;

      if (gridSpec) {
        let afterA: JsonEditorValue | null = null;
        let afterB: JsonEditorValue | null = null;
        let canonical:
          | ReturnType<typeof canonicalizeRebasedGrids>
          | Readonly<{
              conflictingGridIds?: readonly string[];
              ok: false;
              reason: string;
            }>;

        try {
          afterA = applyV4Steps(base, rawParentSteps);
          afterB = applyV4Steps(base, rawBranchSteps);
          const merged = anySetValuedBranchFormatOverride
            ? applyV4Steps(afterB, finalParentPrime)
            : applyV4Steps(afterA, finalBranchPrime);

          canonical = canonicalizeRebasedGrids({
            aPrime: finalParentPrime,
            aSteps: rawParentSteps,
            afterA,
            afterB,
            base,
            bPrime: finalBranchPrime,
            bSteps: rawBranchSteps,
            gridSpec,
            merged,
          });
        } catch {
          canonical = { ok: false, reason: 'grid-conflict' };
        }

        if (!canonical.ok) {
          const conflictingGridIds = new Set<string>(
            canonical.conflictingGridIds
          );
          const singleGridId =
            conflictingGridIds.size === 1
              ? [...conflictingGridIds][0]
              : undefined;
          const resolvedGridRoot = singleGridId
            ? (findElementInJsonValue(base, singleGridId)?.root ??
              findElementInJsonValue(parentHead, singleGridId)?.root ??
              'main')
            : 'main';
          const gridTarget = singleGridId
            ? Object.freeze({
                id: singleGridId,
                kind: 'element' as const,
                root: resolvedGridRoot,
              })
            : Object.freeze({
                kind: 'root' as const,
                root: 'main',
              });
          const choice = classifyChoice(
            {
              conflictDetail: { reason: canonical.reason },
              kind: 'structure',
              reason: `Concurrent grid conflict (${canonical.reason}).`,
              target: gridTarget,
            },
            0,
            0
          );

          if (choice === null) {
            return {
              conflicts,
              parentModified: false,
              rebasedTreeSteps: [],
              survivingParentSteps: [],
            };
          }

          const collectScopedGridElementIds = (
            doc: JsonEditorValue,
            onlyGridIds: ReadonlySet<string> | null
          ): Set<string> => {
            const ids = new Set<string>();
            const walk = (
              nodes: readonly JsonNode[],
              inTargetGrid: boolean
            ) => {
              for (const node of nodes) {
                if (!isElementNode(node)) continue;
                const nodeType = typeof node.type === 'string' ? node.type : '';
                const nodeId =
                  typeof node.id === 'string' && node.id.length > 0
                    ? node.id
                    : null;
                const isGridRoot = gridSpec.grids.has(nodeType);
                const entersTarget =
                  isGridRoot &&
                  (onlyGridIds === null ||
                    (nodeId !== null && onlyGridIds.has(nodeId)));
                const isInTarget =
                  inTargetGrid ||
                  entersTarget ||
                  (onlyGridIds === null &&
                    (gridSpec.rows.has(nodeType) ||
                      gridSpec.cells.has(nodeType)));

                if (isInTarget && nodeId !== null) {
                  ids.add(nodeId);
                }
                walk(node.children, isInTarget);
              }
            };

            walk(doc.children, false);
            if (doc.roots) {
              for (const children of Object.values(doc.roots)) {
                walk(children, false);
              }
            }

            return ids;
          };

          const docsToInspect = [
            base,
            ...(afterA ? [afterA] : []),
            ...(afterB ? [afterB] : []),
          ];
          const scopeSet =
            conflictingGridIds.size > 0 ? conflictingGridIds : null;
          const gridIds = new Set<string>();

          for (const doc of docsToInspect) {
            for (const id of collectScopedGridElementIds(doc, scopeSet)) {
              gridIds.add(id);
            }
          }
          const losingSide: 'branch' | 'parent' =
            choice === 'branch' ? 'parent' : 'branch';
          const losingSteps =
            losingSide === 'parent' ? rawParentSteps : rawBranchSteps;

          const isGridStructuralStep = (step: V4Step): boolean =>
            step.op === 'set_props' ||
            step.op === 'remove_node' ||
            step.op === 'insert_node' ||
            step.op === 'move_node' ||
            step.op === 'split_node' ||
            step.op === 'join_nodes';

          for (let i = 0; i < losingSteps.length; i += 1) {
            const s = getDefined(losingSteps[i]);

            if (
              isGridStructuralStep(s) &&
              stepReferencedIds(s).some((id) => gridIds.has(id))
            ) {
              scheduleSideDrop(losingSide, i);
            }
          }
          if (
            (losingSide === 'parent'
              ? droppedParentCurIndices.size
              : droppedBranchCurIndices.size) === 0
          ) {
            for (let i = 0; i < losingSteps.length; i += 1) {
              scheduleSideDrop(losingSide, i);
            }
          }
        } else {
          finalParentPrime = canonical.aPrime;
          finalBranchPrime = canonical.bPrime;
        }
      }

      if (
        droppedParentCurIndices.size === 0 &&
        droppedBranchCurIndices.size === 0
      ) {
        if (anySetValuedBranchFormatOverride) {
          return {
            conflicts: [],
            diamondFinalParentSteps: finalParentPrime,
            parentModified: true,
            rebasedTreeSteps: finalBranchPrime,
            survivingBranchSteps: rawBranchSteps,
            survivingParentSteps: rawParentSteps,
          };
        }

        return {
          conflicts: [],
          parentModified,
          rebasedTreeSteps: finalBranchPrime,
          survivingParentSteps: rawParentSteps,
        };
      }
    }

    if (parentSetPropStrips.size > 0) {
      const nextParent: IndexedV4Step[] = [];

      for (let i = 0; i < curParent.length; i += 1) {
        const item = getDefined(curParent[i]);
        const keys = parentSetPropStrips.get(i);

        if (keys && item.step.op === 'set_props') {
          const stripped = stripKeysFromPropStep(item.step, keys);

          if (stripped) {
            nextParent.push({ origIndex: item.origIndex, step: stripped });
          }
        } else {
          nextParent.push(item);
        }
      }
      curParent = nextParent;
      parentModified = true;
    }

    if (branchSetPropStrips.size > 0) {
      const nextBranch: IndexedV4Step[] = [];

      for (let i = 0; i < curBranch.length; i += 1) {
        const item = getDefined(curBranch[i]);
        const keys = branchSetPropStrips.get(i);

        if (keys && item.step.op === 'set_props') {
          const stripped = stripKeysFromPropStep(item.step, keys);

          if (stripped) {
            nextBranch.push({ origIndex: item.origIndex, step: stripped });
          }
        } else {
          nextBranch.push(item);
        }
      }
      curBranch = nextBranch;
    }

    if (droppedParentCurIndices.size > 0) {
      const nextParent = filterStepsByInversion(
        base,
        curParent,
        droppedParentCurIndices
      );

      if (nextParent === null) {
        const rootTarget = Object.freeze({
          kind: 'root' as const,
          root: 'main',
        });

        return {
          conflicts: [
            Object.freeze({
              id: makeConflictId('structure', rootTarget, {
                reason: 'parent-step-inversion-failed',
              }),
              kind: 'structure',
              reason:
                'Could not surgically isolate conflicting parent steps for branch resolution.',
              target: rootTarget,
            }),
          ],
          parentModified: false,
          rebasedTreeSteps: [],
          survivingParentSteps: [],
        };
      }
      curParent = nextParent;
      parentModified = true;
    }

    if (droppedBranchCurIndices.size > 0) {
      const nextBranch = filterStepsByInversion(
        base,
        curBranch,
        droppedBranchCurIndices
      );

      if (nextBranch === null) {
        const rootTarget = Object.freeze({
          kind: 'root' as const,
          root: 'main',
        });

        return {
          conflicts: [
            Object.freeze({
              id: makeConflictId('structure', rootTarget, {
                reason: 'branch-step-inversion-failed',
              }),
              kind: 'structure',
              reason:
                'Could not surgically isolate conflicting branch steps for parent resolution.',
              target: rootTarget,
            }),
          ],
          parentModified: false,
          rebasedTreeSteps: [],
          survivingParentSteps: [],
        };
      }
      curBranch = nextBranch;
    }

    if (curBranch.length === 0) {
      return {
        conflicts: [],
        parentModified,
        rebasedTreeSteps: [],
        survivingParentSteps: curParent.map((item) => item.step),
      };
    }

    if (curParent.length === 0) {
      return {
        conflicts: [],
        parentModified,
        rebasedTreeSteps: curBranch.map((item) => item.step),
        survivingParentSteps: [],
      };
    }
  }

  const rootTarget = Object.freeze({ kind: 'root' as const, root: 'main' });

  return {
    conflicts: [
      Object.freeze({
        id: makeConflictId('structure', rootTarget, {
          reason: 'merge-pass-limit-exceeded',
        }),
        kind: 'structure',
        reason: 'Three-way merge resolution did not converge.',
        target: rootTarget,
      }),
    ],
    parentModified: false,
    rebasedTreeSteps: [],
    survivingParentSteps: [],
  };
};

/**
 * Deterministic 3-way merge engine over canonical `DocumentChange`s
 * (v4 trees + roots + immutable records + Substrate #1 mutable CRDT records).
 */
export const computeThreeWayBranchMerge = <V extends Value>(
  input: BranchMergeEngineInput<V>
): BranchMergeEngineResult<V> => {
  const {
    base,
    branchChanges,
    branchHead,
    gridSpec,
    isSetValued,
    parentChanges,
    parentHead,
    resolutions,
    schema,
    strategy,
    validateDocument,
  } = input;

  const nonEmptyBranch = branchChanges.filter((c) => !c.empty);

  if (nonEmptyBranch.length === 0) {
    return { kind: 'unchanged' };
  }

  const nonEmptyParent = parentChanges.filter((c) => !c.empty);

  // Fast-forward path: parent has not changed since base.
  if (nonEmptyParent.length === 0) {
    const composed = composeChangeList(nonEmptyBranch, base);

    if (composed.empty) return { kind: 'unchanged' };

    const bound = bindV4DocumentChange(composed, parentHead);

    return {
      change: bound,
      document: bound.apply(parentHead),
      fastForward: true,
      kind: 'merged',
    };
  }

  const parentSide = extractSideChanges(base, nonEmptyParent, isSetValued);
  const branchSide = extractSideChanges(base, nonEmptyBranch, isSetValued);
  const mintWriteId = createBranchWriteIdMinter(
    fingerprintEditorJson({ base, branchHead, parentHead }).slice(0, 10)
  );

  const conflicts: EditorBranchConflict[] = [];

  // 1. Three-way merge records (immutable + shared-state + Substrate #1 mutable CRDT records)
  const recordMerge = mergeRecordsThreeWay(
    getValueRecords(base),
    getValueRecords(parentHead),
    getValueRecords(branchHead),
    parentSide,
    branchSide,
    schema,
    strategy,
    resolutions,
    conflicts,
    mintWriteId
  );

  // 2. Three-way merge tree, text, property & root steps
  const treeMerge = mergeTreesThreeWay(
    base,
    parentHead,
    branchHead,
    parentSide.treeSteps,
    branchSide.treeSteps,
    strategy,
    resolutions,
    gridSpec
  );

  for (const conflict of treeMerge.conflicts) {
    conflicts.push(conflict);
  }

  if (conflicts.length > 0) {
    const [first, ...rest] = conflicts;

    return {
      conflicts: [getDefined(first), ...rest],
      kind: 'conflict',
    };
  }

  // 3. Apply surviving parent steps (if any parent step was dropped) + rebased
  //    tree steps, then extract canonical steps relative to parentHead.
  let finalTreeSteps: readonly V4Step[];

  try {
    if (treeMerge.parentModified) {
      const baseToMerged: readonly V4Step[] =
        treeMerge.diamondFinalParentSteps && treeMerge.survivingBranchSteps
          ? [
              ...treeMerge.survivingBranchSteps,
              ...treeMerge.diamondFinalParentSteps,
            ]
          : [...treeMerge.survivingParentSteps, ...treeMerge.rebasedTreeSteps];
      let sharedPrefix = 0;

      while (
        sharedPrefix < parentSide.treeSteps.length &&
        sharedPrefix < baseToMerged.length &&
        jsonEqual(
          parentSide.treeSteps[sharedPrefix],
          baseToMerged[sharedPrefix]
        )
      ) {
        sharedPrefix += 1;
      }

      const prefixDoc =
        sharedPrefix > 0
          ? applyV4Steps(base, parentSide.treeSteps.slice(0, sharedPrefix))
          : base;
      const undoParentTail = invertV4Steps(
        prefixDoc,
        parentSide.treeSteps.slice(sharedPrefix)
      );

      finalTreeSteps = [...undoParentTail, ...baseToMerged.slice(sharedPrefix)];
      if (finalTreeSteps.length > 0) {
        applyV4Steps(parentHead, finalTreeSteps);
      }
    } else {
      if (treeMerge.rebasedTreeSteps.length > 0) {
        applyV4Steps(parentHead, treeMerge.rebasedTreeSteps);
      }
      finalTreeSteps = treeMerge.rebasedTreeSteps;
    }
  } catch (error) {
    const conflictId = makeConflictId(
      'structure',
      Object.freeze({ kind: 'root', root: 'main' }),
      { error: error instanceof Error ? error.message : String(error) }
    );

    return {
      conflicts: [
        Object.freeze({
          id: conflictId,
          kind: 'structure',
          reason:
            error instanceof Error
              ? error.message
              : 'Merged tree steps could not be applied.',
          target: Object.freeze({ kind: 'root', root: 'main' }),
        }),
      ],
      kind: 'conflict',
    };
  }

  // 4. Combine tree steps, mutable record steps, and immutable record ops
  const allV4Steps: V4Step[] = [...finalTreeSteps, ...recordMerge.recordSteps];
  const hasImmutable = recordMerge.immutableOps.size > 0;

  if (allV4Steps.length === 0 && !hasImmutable) {
    return { kind: 'unchanged' };
  }

  const rawChange = createV4DocumentChange(allV4Steps, {
    authoritative: parentSide.authoritative && branchSide.authoritative,
    ...(hasImmutable ? { records: recordMerge.immutableOps } : {}),
  });
  const boundChange = bindV4DocumentChange(rawChange, parentHead);

  let finalDoc: EditorDocumentValue<V>;

  try {
    finalDoc = boundChange.apply(parentHead);
    validateDocument(finalDoc);
  } catch (error) {
    const conflictId = makeConflictId(
      'structure',
      Object.freeze({ kind: 'root', root: 'main' }),
      { schemaError: error instanceof Error ? error.message : String(error) }
    );

    return {
      conflicts: [
        Object.freeze({
          id: conflictId,
          kind: 'structure',
          reason: `Merged document failed schema validation: ${
            error instanceof Error ? error.message : String(error)
          }`,
          target: Object.freeze({ kind: 'root', root: 'main' }),
        }),
      ],
      kind: 'conflict',
    };
  }

  return {
    change: boundChange,
    document: finalDoc,
    fastForward: false,
    kind: 'merged',
  };
};
