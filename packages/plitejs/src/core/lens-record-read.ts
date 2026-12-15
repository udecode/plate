import type { EditorStateRecordsApi } from '../interfaces/editor';
import type { IndexReadRecordsApi } from '../interfaces/index-engine';
import type { EditorJsonValue } from '../interfaces/json';
import type {
  LensReadContext,
  LensRecordFieldAccess,
} from '../interfaces/lens';
import type { RecordSetHandle, SchemaRecordScope } from '../interfaces/schema';
import { getDefined } from '../internal/get-defined';
import { hasAuthoredRuntime } from './authored-runtime';
import { V4_REGISTER_SET, isInternalRecordSet } from './change/v4/types';
import { compareFractionalKeys } from './fractional-index';
import type {
  InternalLensSensitivity,
  InternalLensStage,
  InternalRecordSetLens,
} from './lens';
import type { LensSession } from './lens-runtime';
import { intersectScopeTags, matchesScopeTags } from './lens-tree-utils';
import type { ResolvedRecordSetPolicy } from './lens-types';
import {
  type RecordConstraintLensVisibility,
  getRecordConstraintViolations,
  getRecordReferences,
} from './record-constraints';
import { AUTHORED_INTERNAL_RECORD_SETS } from './record-policy';
import { resolveRecordSetName } from './record-schema';
import {
  EMPTY_RECORD_STORE,
  type RecordStore,
  applyRecordOps,
  getRecordCount,
  getRecordIds,
  getRecordSetVersion,
  hasRecord,
  readRecord,
  recordPut,
} from './record-store';
import type { CompiledEditorSchema } from './schema-compiler/types';
import { readExplicitSensitivityLabelFailClosed } from './sensitivity-document';

export const createRecordReadApiForStores = (
  docStore: RecordStore,
  sessionStore: RecordStore,
  schema: CompiledEditorSchema | null | undefined,
  policies: ReadonlyMap<string, ResolvedRecordSetPolicy>,
  canonicalDocStore: RecordStore = docStore,
  canonicalSessionStore: RecordStore = sessionStore,
  isFieldVisible?: (
    setName: string,
    fieldKey: string,
    policy: ResolvedRecordSetPolicy
  ) => boolean
): EditorStateRecordsApi => {
  const resolveReadable = (set: string | RecordSetHandle) => {
    const setName = resolveRecordSetName(set);

    if (isInternalRecordSet(setName)) {
      throw new Error(
        `Record set "${setName}" is reserved for internal engine state.`
      );
    }

    const spec = schema?.recordSets.get(setName);
    const policy = policies.get(setName);
    const store =
      !policy || policy.mode === 'deny'
        ? EMPTY_RECORD_STORE
        : spec?.scope === 'session'
          ? sessionStore
          : docStore;

    return { policy, setName, spec, store };
  };

  const lensVisibility: RecordConstraintLensVisibility = Object.freeze({
    hidesAnyField: (setName: string) =>
      policies.get(setName)?.hidesAnyField === true,
    isFieldVisible: (setName: string, fieldKey: string) => {
      const policy = policies.get(setName);

      if (!policy || policy.mode === 'deny') return false;
      if (isFieldVisible) return isFieldVisible(setName, fieldKey, policy);
      if (policy.fields !== undefined && !policy.fields.has(fieldKey)) {
        return false;
      }

      return true;
    },
    isRecordVisible: (setName: string, recordId: string) => {
      const policy = policies.get(setName);

      if (!policy || policy.mode === 'deny') return false;
      const spec = schema?.recordSets.get(setName);
      const store = spec?.scope === 'session' ? sessionStore : docStore;

      return hasRecord(store, setName, recordId);
    },
    isSetVisible: (setName: string) => {
      const policy = policies.get(setName);

      return Boolean(policy && policy.mode !== 'deny');
    },
  });

  const readEntries = (set: string | RecordSetHandle) => {
    const { setName, store } = resolveReadable(set);
    const version = getRecordSetVersion(store, setName);
    const result: Array<readonly [string, Readonly<Record<string, unknown>>]> =
      [];

    for (const id of getRecordIds(store, setName)) {
      const record = readRecord(version, id);

      if (record !== undefined) {
        result.push(Object.freeze([id, record] as const));
      }
    }

    return Object.freeze(result);
  };

  return Object.freeze({
    count: (set: string | RecordSetHandle) => {
      const { setName, store } = resolveReadable(set);

      return getRecordCount(store, setName);
    },
    entries: readEntries,
    get: (set: string | RecordSetHandle, id: string) => {
      const { setName, store } = resolveReadable(set);

      return readRecord(getRecordSetVersion(store, setName), id);
    },
    has: (set: string | RecordSetHandle, id: string) => {
      const { setName, store } = resolveReadable(set);

      return hasRecord(store, setName, id);
    },
    ids: (set: string | RecordSetHandle) => {
      const { setName, store } = resolveReadable(set);

      return Object.freeze([...getRecordIds(store, setName)]);
    },
    ordered: (set: string | RecordSetHandle) => {
      const { policy, setName, spec } = resolveReadable(set);
      const orderField = spec?.orderField;

      if (!orderField) {
        throw new Error(
          `Record set "${setName}" does not declare an orderField.`
        );
      }

      const entries = [...readEntries(set)];

      // Only sort by `orderField` when that column is visible through the lens;
      // otherwise fall back to deterministic `id` order so hidden sort keys never leak order.
      if (policy?.orderFieldVisible) {
        entries.sort(([aId, aRec], [bId, bRec]) => {
          const aKey =
            typeof aRec[orderField] === 'string' ? aRec[orderField] : undefined;
          const bKey =
            typeof bRec[orderField] === 'string' ? bRec[orderField] : undefined;

          if (aKey !== undefined && bKey !== undefined) {
            const cmp = compareFractionalKeys(aKey, bKey);

            if (cmp !== 0) return cmp;
          } else if (aKey !== undefined) {
            return -1;
          } else if (bKey !== undefined) {
            return 1;
          }

          return aId < bId ? -1 : aId > bId ? 1 : 0;
        });
      } else {
        entries.sort(([aId], [bId]) => (aId < bId ? -1 : aId > bId ? 1 : 0));
      }

      return Object.freeze(entries);
    },
    referencing: (targetSet, targetId, options) =>
      getRecordReferences(
        schema,
        canonicalDocStore,
        canonicalSessionStore,
        targetSet,
        targetId,
        options,
        lensVisibility
      ),
    violations: (filter) =>
      getRecordConstraintViolations(
        schema,
        canonicalDocStore,
        canonicalSessionStore,
        filter,
        lensVisibility
      ),
  }) as EditorStateRecordsApi;
};

export const toIndexRecordsApi = (
  recordsApi: EditorStateRecordsApi
): IndexReadRecordsApi =>
  Object.freeze({
    count: recordsApi.count,
    entries: recordsApi.entries,
    get: recordsApi.get,
    getField: (set: string | RecordSetHandle, id: string, field: string) => {
      const readRecordByName = recordsApi.get as (
        setArg: string | RecordSetHandle,
        idArg: string
      ) => Readonly<Record<string, EditorJsonValue>> | undefined;
      const rec = readRecordByName(set, id);

      return rec && Object.hasOwn(rec, field) ? rec[field] : undefined;
    },
    has: recordsApi.has,
    ids: recordsApi.ids,
    ordered: recordsApi.ordered,
  });

/**
 * Resolve effective policy for one record set across all composed stages.
 */
export const resolveRecordSetPolicy = (
  session: LensSession,
  setName: string,
  schema: CompiledEditorSchema | null | undefined
): ResolvedRecordSetPolicy => {
  const compiledSet = schema?.recordSets.get(setName);
  let mode: 'deny' | 'read-only' | 'write' = session.internal.readOnly
    ? 'read-only'
    : 'write';
  let effectiveTags: ReadonlySet<string> | undefined;
  let effectiveFields: Map<string, LensRecordFieldAccess> | undefined;
  let allowCreate = !session.internal.readOnly;
  let allowDelete = !session.internal.readOnly;
  let hidesAnyField = false;
  const stageRules: Array<{
    rule: InternalRecordSetLens;
    stage: InternalLensStage;
    stageIndex: number;
  }> = [];
  const stageScopeTags: Array<ReadonlySet<string> | undefined> = [];
  const stageSensitivities: InternalLensSensitivity[] = [];

  const stageHidesFieldsBySensitivity = (
    sens: InternalLensSensitivity | undefined
  ): boolean => {
    if (!sens || !compiledSet) return false;
    const checkMap = (
      map:
        | ReadonlyMap<
            string,
            Readonly<{
              acl?: Readonly<{
                sensitivity?: {
                  compartments?: readonly string[];
                  level: string;
                };
              }>;
            }>
          >
        | undefined
    ): boolean => {
      if (!map) return false;
      for (const field of map.values()) {
        if (
          field.acl?.sensitivity &&
          !sens.lattice.dominates(sens.clearance, field.acl.sensitivity)
        ) {
          return true;
        }
      }

      return false;
    };

    if (checkMap(compiledSet.fields)) return true;
    if (compiledSet.mixins) {
      for (const mixinFields of compiledSet.mixins.values()) {
        if (checkMap(mixinFields)) return true;
      }
    }

    return false;
  };

  const stageHidesFieldsByTags = (
    tags: ReadonlySet<string> | undefined
  ): boolean => {
    if (tags === undefined || !compiledSet) return false;
    if (compiledSet.fields) {
      for (const field of compiledSet.fields.values()) {
        if (
          field.acl?.scopeTags &&
          !matchesScopeTags(field.acl.scopeTags, tags)
        ) {
          return true;
        }
      }
    }
    if (compiledSet.mixins) {
      for (const mixinFields of compiledSet.mixins.values()) {
        for (const field of mixinFields.values()) {
          if (
            field.acl?.scopeTags &&
            !matchesScopeTags(field.acl.scopeTags, tags)
          ) {
            return true;
          }
        }
      }
    }

    return false;
  };

  for (let i = 0; i < session.internal.stages.length; i += 1) {
    const stage = getDefined(session.internal.stages[i]);
    const rule = stage.records?.sets.get(setName);
    const stageTags = intersectScopeTags(stage.scopeTags, rule?.scopeTags);

    stageScopeTags.push(stageTags);
    effectiveTags = intersectScopeTags(effectiveTags, stageTags);
    if (stage.sensitivity) {
      stageSensitivities.push(stage.sensitivity);
    }

    if (stage.readOnly) {
      if (mode === 'write') mode = 'read-only';
      allowCreate = false;
      allowDelete = false;
    }

    if (
      compiledSet?.scopeTags &&
      !matchesScopeTags(compiledSet.scopeTags, stageTags)
    ) {
      mode = 'deny';
    }

    const stageHidesByTags =
      stageHidesFieldsByTags(stageTags) ||
      stageHidesFieldsBySensitivity(stage.sensitivity);

    if (stageHidesByTags) hidesAnyField = true;

    if (stage.records) {
      if (!rule) {
        if (stage.records.defaultAccess === 'deny') {
          mode = 'deny';
        } else if (
          stage.records.defaultAccess === 'read-only' &&
          mode === 'write'
        ) {
          mode = 'read-only';
          allowCreate = false;
          allowDelete = false;
        }
        if (stageHidesByTags) allowDelete = false;
      } else {
        stageRules.push({ rule, stage, stageIndex: i });

        if (rule.readOnly) {
          if (mode === 'write') mode = 'read-only';
          allowCreate = false;
          allowDelete = false;
        }
        if (rule.allowCreate === false) allowCreate = false;

        const stageHidesAny = rule.fields !== undefined || stageHidesByTags;

        if (rule.fields) {
          hidesAnyField = true;
          if (!effectiveFields) {
            effectiveFields = new Map(rule.fields);
          } else {
            for (const [fieldKey, prevAccess] of [...effectiveFields]) {
              const nextAccess = rule.fields.get(fieldKey);

              if (!nextAccess) {
                effectiveFields.delete(fieldKey);
              } else if (prevAccess === 'read' || nextAccess === 'read') {
                effectiveFields.set(fieldKey, 'read');
              }
            }
          }
        }

        // Strict monotonic intersection per stage: an inner `allowDelete: true`
        // can never widen an outer stage that hid fields without opting in.
        const stageAllowDelete =
          rule.allowDelete !== undefined ? rule.allowDelete : !stageHidesAny;

        allowDelete &&= stageAllowDelete;
      }
    } else if (stageHidesByTags) {
      allowDelete = false;
    }
  }

  // Check schema-level record set `scopeTags` (`#1`).
  if (
    compiledSet?.scopeTags &&
    !matchesScopeTags(compiledSet.scopeTags, effectiveTags)
  ) {
    mode = 'deny';
  }

  // Remove fields denied by any stage's `scopeTags` or `sensitivity`.
  if (mode !== 'deny' && compiledSet) {
    const checkFieldMap = (
      map: ReadonlyMap<
        string,
        Readonly<{
          acl?: Readonly<{
            scopeTags?: readonly string[];
            sensitivity?: { compartments?: readonly string[]; level: string };
          }>;
        }>
      >
    ) => {
      for (const [key, field] of map) {
        if (field.acl?.scopeTags) {
          const allowedInAll = stageScopeTags.every((tags) =>
            matchesScopeTags(field.acl?.scopeTags, tags)
          );

          if (!allowedInAll) {
            hidesAnyField = true;
            effectiveFields?.delete(key);
          }
        }
        const fieldSens = field.acl?.sensitivity;

        if (fieldSens && stageSensitivities.length > 0) {
          const sensAllowed = stageSensitivities.every((sens) =>
            sens.lattice.dominates(sens.clearance, fieldSens)
          );

          if (!sensAllowed) {
            hidesAnyField = true;
            effectiveFields?.delete(key);
          }
        }
      }
    };

    if (compiledSet.fields) checkFieldMap(compiledSet.fields);
    if (compiledSet.mixins) {
      for (const mixinFields of compiledSet.mixins.values()) {
        checkFieldMap(mixinFields);
      }
    }
  }

  if (mode !== 'write') {
    allowCreate = false;
    allowDelete = false;
  }

  let orderFieldVisible = false;

  if (mode !== 'deny' && compiledSet?.orderField) {
    const { orderField } = compiledSet;
    const inFields =
      effectiveFields === undefined || effectiveFields.has(orderField);
    const schemaField = compiledSet.fields?.get(orderField);
    const tagAllowed = stageScopeTags.every((tags) =>
      matchesScopeTags(schemaField?.acl?.scopeTags, tags)
    );
    const orderFieldSens = schemaField?.acl?.sensitivity;
    const sensAllowed =
      !orderFieldSens ||
      stageSensitivities.every((sens) =>
        sens.lattice.dominates(sens.clearance, orderFieldSens)
      );

    orderFieldVisible = inFields && tagAllowed && sensAllowed;
  }

  return Object.freeze({
    allowCreate,
    allowDelete,
    fields: effectiveFields,
    hidesAnyField,
    mode,
    orderFieldVisible,
    scopeTags: effectiveTags,
    stageRules: Object.freeze(stageRules),
    stageScopeTags: Object.freeze(stageScopeTags),
    stageSensitivities: Object.freeze(stageSensitivities),
  });
};

export const isFieldVisibleInPolicy = (
  session: LensSession,
  setName: string,
  fieldKey: string,
  policy: ResolvedRecordSetPolicy,
  schema: CompiledEditorSchema | null | undefined
): boolean => {
  if (policy.mode === 'deny') return false;
  if (policy.fields !== undefined && !policy.fields.has(fieldKey)) {
    return false;
  }
  const compiledSet = schema?.recordSets.get(setName);
  const field =
    compiledSet?.fields?.get(fieldKey) ??
    (compiledSet?.mixins
      ? [...compiledSet.mixins.values()]
          .map((m) => m.get(fieldKey))
          .find(Boolean)
      : undefined);

  if (field?.acl?.scopeTags) {
    for (const tags of policy.stageScopeTags) {
      if (!matchesScopeTags(field.acl.scopeTags, tags)) {
        return false;
      }
    }
  }
  if (field?.acl?.sensitivity) {
    for (const sens of policy.stageSensitivities) {
      if (!sens.lattice.dominates(sens.clearance, field.acl.sensitivity)) {
        return false;
      }
    }
  }

  return true;
};

export const isFieldWritableInStage = (
  session: LensSession,
  setName: string,
  fieldKey: string,
  stage: InternalLensStage,
  schema: CompiledEditorSchema | null | undefined
): boolean => {
  if (stage.readOnly) return false;
  const compiledSet = schema?.recordSets.get(setName);
  const rule = stage.records?.sets.get(setName);

  if (stage.records && !rule && stage.records.defaultAccess !== 'passthrough') {
    return false;
  }
  if (rule?.readOnly) return false;
  if (rule?.fields && rule.fields.get(fieldKey) !== 'write') {
    return false;
  }
  const stageTags = intersectScopeTags(stage.scopeTags, rule?.scopeTags);

  if (
    compiledSet?.scopeTags &&
    !matchesScopeTags(compiledSet.scopeTags, stageTags)
  ) {
    return false;
  }
  const field =
    compiledSet?.fields?.get(fieldKey) ??
    (compiledSet?.mixins
      ? [...compiledSet.mixins.values()]
          .map((m) => m.get(fieldKey))
          .find(Boolean)
      : undefined);

  if (
    field?.acl?.scopeTags &&
    !matchesScopeTags(field.acl.scopeTags, stageTags)
  ) {
    return false;
  }
  if (
    field?.acl?.sensitivity &&
    stage.sensitivity &&
    !stage.sensitivity.lattice.dominates(
      stage.sensitivity.clearance,
      field.acl.sensitivity
    )
  ) {
    return false;
  }

  return true;
};

export const isFieldWritableInPolicy = (
  session: LensSession,
  setName: string,
  fieldKey: string,
  policy: ResolvedRecordSetPolicy,
  schema: CompiledEditorSchema | null | undefined
): boolean => {
  if (policy.mode !== 'write') return false;
  if (!isFieldVisibleInPolicy(session, setName, fieldKey, policy, schema)) {
    return false;
  }
  if (policy.fields !== undefined) {
    return policy.fields.get(fieldKey) === 'write';
  }

  return true;
};

export const projectRecordStoreForStage = (
  session: LensSession,
  stage: InternalLensStage,
  inputStore: RecordStore,
  schema: CompiledEditorSchema | null | undefined,
  upstreamCtx: LensReadContext,
  scope: SchemaRecordScope
): RecordStore => {
  const nextStore: Record<string, RecordStore[string]> = {};
  const setNames = Object.keys(inputStore);

  for (const setName of setNames) {
    if (isInternalRecordSet(setName)) {
      // `shared-state` only flows when stateFields !== 'deny'.
      if (
        setName === V4_REGISTER_SET &&
        stage.stateFields !== 'deny' &&
        scope === 'document'
      ) {
        nextStore[setName] = getDefined(inputStore[setName]);
      }
      continue;
    }

    const compiledSet = schema?.recordSets.get(setName);
    const setScope = compiledSet?.scope === 'session' ? 'session' : 'document';

    if (setScope !== scope) continue;

    // Preserve authored-mode internal record sets past `records.defaultAccess: 'deny'`
    // so `pruneUnreachableAuthoredRecords` remains the single visibility filter.
    if (
      hasAuthoredRuntime(session.owner) &&
      AUTHORED_INTERNAL_RECORD_SETS.has(setName)
    ) {
      const authoredVersion = getRecordSetVersion(inputStore, setName);

      if (authoredVersion) nextStore[setName] = authoredVersion;
      continue;
    }

    const rule = stage.records?.sets.get(setName);

    if (stage.records && !rule && stage.records.defaultAccess === 'deny') {
      continue;
    }

    const stageTags = intersectScopeTags(stage.scopeTags, rule?.scopeTags);

    if (
      compiledSet?.scopeTags &&
      !matchesScopeTags(compiledSet.scopeTags, stageTags)
    ) {
      continue;
    }

    const version = getRecordSetVersion(inputStore, setName);

    if (!version) continue;

    const ids = getRecordIds(inputStore, setName);

    const stageSens = stage.sensitivity;

    // Fast path: no row filter, no field filter, no tag filter, no sensitivity filter -> reuse persistent set version O(1).
    if (
      !rule?.where &&
      !rule?.fields &&
      stageTags === undefined &&
      stageSens === undefined
    ) {
      nextStore[setName] = version;
      continue;
    }

    let ops: RecordStore = EMPTY_RECORD_STORE;

    for (const id of ids) {
      const rec = readRecord(version, id) as
        | Readonly<Record<string, EditorJsonValue>>
        | undefined;

      if (!rec) continue;
      if (stageSens) {
        const rowLabel = readExplicitSensitivityLabelFailClosed(
          rec,
          stageSens.lattice,
          stageSens.labelProperty
        );

        if (
          rowLabel &&
          !stageSens.lattice.dominates(stageSens.clearance, rowLabel)
        ) {
          continue;
        }
      }
      if (rule?.where && !rule.where(rec, id, upstreamCtx)) {
        continue;
      }

      let projectedRec = rec;

      if (rule?.fields || stageTags !== undefined || stageSens !== undefined) {
        const filtered: Record<string, EditorJsonValue> = {};

        for (const [key, val] of Object.entries(rec)) {
          if (rule?.fields && !rule.fields.has(key)) continue;
          if (
            (stageTags !== undefined || stageSens !== undefined) &&
            compiledSet
          ) {
            const fieldDef =
              compiledSet.fields?.get(key) ??
              (compiledSet.mixins
                ? [...compiledSet.mixins.values()]
                    .map((m) => m.get(key))
                    .find(Boolean)
                : undefined);

            if (
              stageTags !== undefined &&
              fieldDef?.acl?.scopeTags &&
              !matchesScopeTags(fieldDef.acl.scopeTags, stageTags)
            ) {
              continue;
            }
            if (
              stageSens !== undefined &&
              fieldDef?.acl?.sensitivity &&
              !stageSens.lattice.dominates(
                stageSens.clearance,
                fieldDef.acl.sensitivity
              )
            ) {
              continue;
            }
          }
          filtered[key] = val;
        }
        projectedRec = Object.freeze(filtered);
      }

      ops = applyRecordOps(ops, recordPut(ops, setName, id, projectedRec));
    }

    const builtVersion = getRecordSetVersion(ops, setName);

    if (builtVersion) {
      nextStore[setName] = builtVersion;
    }
  }

  return Object.keys(nextStore).length === 0
    ? EMPTY_RECORD_STORE
    : Object.freeze(nextStore);
};
