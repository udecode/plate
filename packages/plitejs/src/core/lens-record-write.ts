import type { EditorJsonValue } from '../interfaces/json';
import { EditorLensError } from '../interfaces/lens';
import type { RecordSetHandle } from '../interfaces/schema';
import { getDefined } from '../internal/get-defined';
import { getLensIndexHost } from './active-scope';
import { cloneJson, jsonEqual } from './change/json';
import type { V4PropDelta } from './change/v4/types';
import { isFieldWritableInStage } from './lens-record-read';
import type { LensSession } from './lens-runtime';
import { createFallbackSchemaView } from './lens-tree-utils';
import type {
  ActiveLensDraftScope,
  LensBaseRecordsTx,
  LensProjectionSnapshot,
  ResolvedRecordSetPolicy,
} from './lens-types';
import { getCompiledEditorSchema } from './plugin-registry';
import { MAIN_ROOT_KEY } from './public-root';
import type { RecordConstraintLensCommitGuard } from './record-constraints';
import { materializeRecordForPut, resolveRecordSetName } from './record-schema';
import {
  getRecordSetVersion,
  getValueRecords,
  hasRecord,
  readRecord,
} from './record-store';
import { EditorReadOnlyError } from './refusal';

const getRegisteredLensIndexHost = () => getLensIndexHost();

export const runStageRecordAdmit = (
  session: LensSession,
  setName: string,
  id: string,
  kind: 'create' | 'drop' | 'patch',
  before: Readonly<Record<string, EditorJsonValue>> | undefined,
  next: Readonly<Record<string, EditorJsonValue>> | undefined,
  changedFields: readonly string[],
  policy: ResolvedRecordSetPolicy,
  snap: LensProjectionSnapshot
): void => {
  const schemaView =
    getRegisteredLensIndexHost()?.createSchemaView(session.owner) ??
    createFallbackSchemaView(session.owner);

  // Validate inner -> outer
  for (let i = policy.stageRules.length - 1; i >= 0; i -= 1) {
    const { rule, stageIndex } = getDefined(policy.stageRules[i]);

    if (!rule.admitWrite) continue;
    const stageFrame = getDefined(snap.stageSnapshots[stageIndex]);
    const ctx = session.buildStageReadContext(
      MAIN_ROOT_KEY,
      stageFrame.document,
      stageFrame.sessionRecords,
      stageFrame.recordsApi,
      schemaView,
      stageIndex,
      snap.baseLane,
      stageFrame.prepared
    );

    if (
      !rule.admitWrite({
        before,
        changedFields,
        ctx,
        id,
        kind,
        next,
        set: setName,
      })
    ) {
      throw new EditorLensError(
        'write-denied',
        `Lens admitWrite denied ${kind} on record "${id}" in "${setName}".`
      );
    }
  }
};

/**
 * Prepare a newly created record by validating caller fields, chaining
 * `prepareCreate` inner -> outer while rejecting any inner write to an
 * outer-hidden or outer-read-only field, authorizing schema defaults, and
 * running `admitWrite`. Shared by `tx.records.put` and `liftProjectedDocumentChange`.
 */
export const prepareRecordCreate = (
  session: LensSession,
  setName: string,
  id: string,
  rawRecord: Readonly<Record<string, unknown>>,
  policy: ResolvedRecordSetPolicy,
  snap: LensProjectionSnapshot
): Readonly<{
  authorizedFields: Set<string>;
  prepared: Readonly<Record<string, EditorJsonValue>>;
}> => {
  const schema = getCompiledEditorSchema(session.owner);
  const compiledSet = schema?.recordSets.get(setName);

  if (!policy.allowCreate) {
    throw new EditorLensError(
      'create-denied',
      `Creating records in "${setName}" is denied by this lens.`
    );
  }

  const callerKeys = new Set<string>();

  for (const [key, val] of Object.entries(rawRecord)) {
    if (val === undefined) continue;
    if (!session.isFieldWritableInPolicy(setName, key, policy, schema)) {
      throw new EditorLensError(
        'write-denied',
        `Field "${key}" on record set "${setName}" is not writable through this lens.`
      );
    }
    callerKeys.add(key);
  }

  const schemaView =
    getRegisteredLensIndexHost()?.createSchemaView(session.owner) ??
    createFallbackSchemaView(session.owner);
  let prepared: Readonly<Record<string, EditorJsonValue>> = cloneJson(
    rawRecord
  ) as Readonly<Record<string, EditorJsonValue>>;
  const authorizedFields = new Set<string>(callerKeys);

  // Chain prepareCreate inner -> outer: any key added or modified by inner
  // stage `stageIndex` must be writable in every outer stage `0..stageIndex-1`.
  for (let i = policy.stageRules.length - 1; i >= 0; i -= 1) {
    const { rule, stageIndex } = getDefined(policy.stageRules[i]);

    if (!rule.prepareCreate) continue;
    const stageFrame = getDefined(snap.stageSnapshots[stageIndex]);
    const ctx = session.buildStageReadContext(
      MAIN_ROOT_KEY,
      stageFrame.document,
      stageFrame.sessionRecords,
      stageFrame.recordsApi,
      schemaView,
      stageIndex,
      snap.baseLane,
      stageFrame.prepared
    );
    const nextPrepared = cloneJson(rule.prepareCreate(prepared, id, ctx));

    for (const [key, val] of Object.entries(nextPrepared)) {
      if (val === undefined) continue;
      const changedByStage =
        !Object.hasOwn(prepared, key) || !jsonEqual(prepared[key], val);

      if (!changedByStage) continue;

      for (let outerIdx = 0; outerIdx < stageIndex; outerIdx += 1) {
        const outerStage = getDefined(session.internal.stages[outerIdx]);

        if (
          !isFieldWritableInStage(session, setName, key, outerStage, schema)
        ) {
          throw new EditorLensError(
            'write-denied',
            `Inner lens prepareCreate cannot set field "${key}" restricted by an outer lens.`
          );
        }
      }
      authorizedFields.add(key);
    }
    prepared = nextPrepared;
  }

  let materializedForChecks: Readonly<Record<string, EditorJsonValue>> =
    prepared;

  if (compiledSet) {
    const materialized = materializeRecordForPut(
      compiledSet,
      setName,
      id,
      prepared
    );

    materializedForChecks = materialized;
    for (const key of Object.keys(materialized)) {
      authorizedFields.add(key);
    }
  }

  // Created records must satisfy every stage's visibility predicate (`where`)
  // so neither caller nor inner `prepareCreate` can smuggle records into the
  // hidden partition.
  for (const { rule, stageIndex } of policy.stageRules) {
    if (!rule.where) continue;
    const stageFrame = getDefined(snap.stageSnapshots[stageIndex]);
    const ctx = session.buildStageReadContext(
      MAIN_ROOT_KEY,
      stageFrame.document,
      stageFrame.sessionRecords,
      stageFrame.recordsApi,
      schemaView,
      stageIndex,
      snap.baseLane,
      stageFrame.prepared
    );

    if (!rule.where(materializedForChecks, id, ctx)) {
      throw new EditorLensError(
        'create-denied',
        `Created record "${id}" in "${setName}" violates lens visibility predicate.`
      );
    }
  }

  runStageRecordAdmit(
    session,
    setName,
    id,
    'create',
    undefined,
    prepared,
    Object.keys(prepared).sort(),
    policy,
    snap
  );

  return { authorizedFields, prepared };
};

export const liftRecordPatch = (
  session: LensSession,
  set: string | RecordSetHandle,
  id: string,
  delta: V4PropDelta,
  baseTx: LensBaseRecordsTx,
  snap: LensProjectionSnapshot
): void => {
  const setName = resolveRecordSetName(set);
  const schema = getCompiledEditorSchema(session.owner);
  const policy =
    snap.recordPolicies.get(setName) ??
    session.resolveRecordSetPolicy(setName, schema);

  if (policy.mode === 'deny') {
    throw new EditorLensError(
      'write-denied',
      `Record set "${setName}" is not writable through this lens.`
    );
  }
  if (policy.mode === 'read-only') {
    throw new EditorReadOnlyError(
      `Record set "${setName}" is read-only in this lens.`
    );
  }

  const beforeVisible = snap.recordsApi.get(setName, id) as
    | Readonly<Record<string, EditorJsonValue>>
    | undefined;

  if (beforeVisible === undefined) {
    throw new EditorLensError(
      'write-denied',
      `Record "${id}" in "${setName}" is not visible in this lens.`
    );
  }

  const touchedKeys = new Set<string>();

  if (delta.set) {
    for (const key of Object.keys(delta.set)) touchedKeys.add(key);
  }
  if (delta.unset) {
    for (const key of delta.unset) touchedKeys.add(key);
  }
  if (delta.add) {
    for (const key of Object.keys(delta.add)) touchedKeys.add(key);
  }
  if (delta.remove) {
    for (const key of Object.keys(delta.remove)) touchedKeys.add(key);
  }

  for (const key of touchedKeys) {
    if (!session.isFieldWritableInPolicy(setName, key, policy, schema)) {
      throw new EditorLensError(
        'write-denied',
        `Field "${key}" on record set "${setName}" is not writable through this lens.`
      );
    }
  }

  const nextVisible: Record<string, EditorJsonValue> = { ...beforeVisible };

  if (delta.set) {
    for (const [k, v] of Object.entries(delta.set)) {
      nextVisible[k] = v as EditorJsonValue;
    }
  }
  if (delta.unset) {
    for (const k of delta.unset) delete nextVisible[k];
  }
  if (delta.add) {
    for (const [k, items] of Object.entries(delta.add)) {
      const current = Array.isArray(nextVisible[k])
        ? [...(nextVisible[k] as EditorJsonValue[])]
        : [];

      for (const item of items) {
        if (!current.some((existing) => jsonEqual(existing, item))) {
          current.push(cloneJson(item) as EditorJsonValue);
        }
      }
      nextVisible[k] = current;
    }
  }
  if (delta.remove) {
    for (const [k, items] of Object.entries(delta.remove)) {
      const current = Array.isArray(nextVisible[k])
        ? (nextVisible[k] as EditorJsonValue[])
        : [];

      nextVisible[k] = current.filter(
        (existing) => !items.some((rem) => jsonEqual(existing, rem))
      );
    }
  }

  runStageRecordAdmit(
    session,
    setName,
    id,
    'patch',
    beforeVisible,
    Object.freeze(nextVisible),
    [...touchedKeys].sort(),
    policy,
    snap
  );

  (
    baseTx.records as unknown as {
      patch: (
        setArg: string | RecordSetHandle,
        idArg: string,
        deltaArg: V4PropDelta
      ) => void;
    }
  ).patch(set, id, delta);
};

export const liftRecordPut = (
  session: LensSession,
  set: string | RecordSetHandle,
  id: string,
  record: Readonly<Record<string, unknown>>,
  baseTx: LensBaseRecordsTx,
  snap: LensProjectionSnapshot,
  draftScope: ActiveLensDraftScope
): void => {
  const setName = resolveRecordSetName(set);
  const schema = getCompiledEditorSchema(session.owner);
  const compiledSet = schema?.recordSets.get(setName);
  const policy =
    snap.recordPolicies.get(setName) ??
    session.resolveRecordSetPolicy(setName, schema);

  if (policy.mode === 'deny') {
    throw new EditorLensError(
      'write-denied',
      `Record set "${setName}" is not writable through this lens.`
    );
  }
  if (policy.mode === 'read-only') {
    throw new EditorReadOnlyError(
      `Record set "${setName}" is read-only in this lens.`
    );
  }

  const canonicalStore =
    compiledSet?.scope === 'session'
      ? snap.baseSessionRecords
      : getValueRecords(snap.baseDoc);
  const canonicalExists = hasRecord(canonicalStore, setName, id);
  const beforeVisible = snap.recordsApi.get(setName, id) as
    | Readonly<Record<string, EditorJsonValue>>
    | undefined;

  // Existing hidden record -> normalize refusal to 'write-denied' (zero distinct oracle code).
  if (canonicalExists && beforeVisible === undefined) {
    throw new EditorLensError(
      'write-denied',
      `Cannot write record "${id}" in "${setName}" through this lens.`
    );
  }

  // Existing visible record
  if (canonicalExists && beforeVisible !== undefined) {
    const setDelta: Record<string, EditorJsonValue> = {};
    const unsetKeys: string[] = [];
    const changedKeys: string[] = [];

    const allKeys = new Set([
      ...Object.keys(beforeVisible),
      ...Object.keys(record),
    ]);

    for (const key of allKeys) {
      const hadBefore = Object.hasOwn(beforeVisible, key);
      const hasAfter = Object.hasOwn(record, key) && record[key] !== undefined;

      if (!session.isFieldVisibleInPolicy(setName, key, policy, schema)) {
        if (hasAfter) {
          throw new EditorLensError(
            'write-denied',
            `Field "${key}" on record set "${setName}" is not writable through this lens.`
          );
        }
        continue;
      }

      const equal =
        hadBefore && hasAfter && jsonEqual(beforeVisible[key], record[key]);

      if (equal) continue;

      if (!session.isFieldWritableInPolicy(setName, key, policy, schema)) {
        throw new EditorLensError(
          'write-denied',
          `Field "${key}" on record set "${setName}" is read-only in this lens.`
        );
      }

      changedKeys.push(key);
      if (hasAfter) {
        setDelta[key] = cloneJson(record[key]) as EditorJsonValue;
      } else {
        unsetKeys.push(key);
      }
    }

    // Immutable set: Get-Put identity is a no-op; any difference fails via canonical put conflict.
    if (!compiledSet?.mutable) {
      if (changedKeys.length === 0) return;

      (
        baseTx.records as unknown as {
          put: (
            setArg: string | RecordSetHandle,
            idArg: string,
            recArg: Readonly<Record<string, unknown>>
          ) => void;
        }
      ).put(set, id, record);
      return;
    }

    if (changedKeys.length === 0) return;

    const patchDelta: V4PropDelta = {
      ...(Object.keys(setDelta).length > 0 ? { set: setDelta } : {}),
      ...(unsetKeys.length > 0 ? { unset: unsetKeys } : {}),
    };

    const nextVisible: Record<string, EditorJsonValue> = {
      ...beforeVisible,
      ...setDelta,
    };

    for (const k of unsetKeys) delete nextVisible[k];

    runStageRecordAdmit(
      session,
      setName,
      id,
      'patch',
      beforeVisible,
      Object.freeze(nextVisible),
      changedKeys.sort(),
      policy,
      snap
    );

    // Emit field-granular patch on mutable sets so hidden fields & untouched CRDT writeIds survive intact!
    (
      baseTx.records as unknown as {
        patch: (
          setArg: string | RecordSetHandle,
          idArg: string,
          deltaArg: V4PropDelta
        ) => void;
      }
    ).patch(set, id, patchDelta);
    return;
  }

  // Creating a new record
  const { authorizedFields, prepared } = prepareRecordCreate(
    session,
    setName,
    id,
    record,
    policy,
    snap
  );

  let setCreates = draftScope.authorizedRecordCreates.get(setName);

  if (!setCreates) {
    setCreates = new Map();
    draftScope.authorizedRecordCreates.set(setName, setCreates);
  }
  setCreates.set(id, authorizedFields);

  (
    baseTx.records as unknown as {
      put: (
        setArg: string | RecordSetHandle,
        idArg: string,
        recArg: Readonly<Record<string, EditorJsonValue>>
      ) => void;
    }
  ).put(set, id, prepared);
};

export const liftRecordDrop = (
  session: LensSession,
  set: string | RecordSetHandle,
  id: string,
  baseTx: LensBaseRecordsTx,
  snap: LensProjectionSnapshot,
  draftScope: ActiveLensDraftScope
): void => {
  const setName = resolveRecordSetName(set);
  const schema = getCompiledEditorSchema(session.owner);
  const policy =
    snap.recordPolicies.get(setName) ??
    session.resolveRecordSetPolicy(setName, schema);

  if (policy.mode === 'deny') {
    throw new EditorLensError(
      'write-denied',
      `Record set "${setName}" is not writable through this lens.`
    );
  }
  if (policy.mode === 'read-only') {
    throw new EditorReadOnlyError(
      `Record set "${setName}" is read-only in this lens.`
    );
  }
  if (!policy.allowDelete) {
    throw new EditorLensError(
      'delete-denied',
      `Deleting records in "${setName}" is denied by this lens.`
    );
  }

  const beforeVisible = snap.recordsApi.get(setName, id) as
    | Readonly<Record<string, EditorJsonValue>>
    | undefined;

  if (beforeVisible === undefined) {
    throw new EditorLensError(
      'write-denied',
      `Record "${id}" in "${setName}" is not visible in this lens.`
    );
  }

  runStageRecordAdmit(
    session,
    setName,
    id,
    'drop',
    beforeVisible,
    undefined,
    Object.keys(beforeVisible).sort(),
    policy,
    snap
  );

  let setDrops = draftScope.authorizedRecordDrops.get(setName);

  if (!setDrops) {
    setDrops = new Set();
    draftScope.authorizedRecordDrops.set(setName, setDrops);
  }
  setDrops.add(id);

  (
    baseTx.records as unknown as {
      drop: (setArg: string | RecordSetHandle, idArg: string) => void;
    }
  ).drop(set, id);
};

/**
 * Build a write-authority and redaction guard for commit-time relational
 * constraint closure and admission on an active lens transaction draft.
 */
export const createRecordConstraintCommitGuard = (
  session: LensSession,
  draftScope: ActiveLensDraftScope
): RecordConstraintLensCommitGuard => {
  const schema = getCompiledEditorSchema(session.owner);
  const { beforeSnapshot } = draftScope;
  const beforeProjectedDoc = getValueRecords(beforeSnapshot.document);
  const beforeProjectedSession = beforeSnapshot.sessionRecords;

  const getPolicy = (setName: string): ResolvedRecordSetPolicy =>
    beforeSnapshot.recordPolicies.get(setName) ??
    session.resolveRecordSetPolicy(setName, schema);

  const isRecordVisible = (setName: string, recordId: string): boolean => {
    const policy = getPolicy(setName);

    if (policy.mode === 'deny') return false;
    if (draftScope.authorizedRecordCreates.get(setName)?.has(recordId)) {
      return true;
    }
    const spec = schema?.recordSets.get(setName);
    const projectedStore =
      spec?.scope === 'session' ? beforeProjectedSession : beforeProjectedDoc;

    return hasRecord(projectedStore, setName, recordId);
  };

  const readVisibleBeforeRecord = (
    setName: string,
    recordId: string
  ): Readonly<Record<string, EditorJsonValue>> | undefined => {
    const spec = schema?.recordSets.get(setName);
    const projectedStore =
      spec?.scope === 'session' ? beforeProjectedSession : beforeProjectedDoc;

    return readRecord(
      getRecordSetVersion(projectedStore, setName),
      recordId
    ) as Readonly<Record<string, EditorJsonValue>> | undefined;
  };

  return Object.freeze({
    authorizeCascadeDrop: (setName: string, recordId: string) => {
      let drops = draftScope.authorizedRecordDrops.get(setName);

      if (!drops) {
        drops = new Set();
        draftScope.authorizedRecordDrops.set(setName, drops);
      }
      drops.add(recordId);
    },
    canDeleteRecord: (setName: string, recordId: string) => {
      const policy = getPolicy(setName);

      if (policy.mode !== 'write' || !policy.allowDelete) return false;
      if (!isRecordVisible(setName, recordId)) return false;

      const beforeVisible = readVisibleBeforeRecord(setName, recordId);

      if (beforeVisible !== undefined) {
        try {
          runStageRecordAdmit(
            session,
            setName,
            recordId,
            'drop',
            beforeVisible,
            undefined,
            Object.keys(beforeVisible).sort(),
            policy,
            beforeSnapshot
          );
        } catch {
          return false;
        }
      }

      return true;
    },
    canPatchField: (setName: string, recordId: string, fieldKey: string) => {
      const policy = getPolicy(setName);

      if (policy.mode !== 'write') return false;
      if (!isRecordVisible(setName, recordId)) return false;
      if (!session.isFieldWritableInPolicy(setName, fieldKey, policy, schema)) {
        return false;
      }

      const beforeVisible = readVisibleBeforeRecord(setName, recordId);

      if (beforeVisible !== undefined) {
        const simulatedAfter: Record<string, EditorJsonValue> = {
          ...beforeVisible,
        };

        delete simulatedAfter[fieldKey];
        try {
          runStageRecordAdmit(
            session,
            setName,
            recordId,
            'patch',
            beforeVisible,
            simulatedAfter,
            [fieldKey],
            policy,
            beforeSnapshot
          );
        } catch {
          return false;
        }
      }

      return true;
    },
    hidesAnyField: (setName: string) => getPolicy(setName).hidesAnyField,
    isFieldVisible: (setName: string, fieldKey: string) =>
      session.isFieldVisibleInPolicy(
        setName,
        fieldKey,
        getPolicy(setName),
        schema
      ),
    isRecordVisible,
    isSetVisible: (setName: string) => getPolicy(setName).mode !== 'deny',
  });
};
