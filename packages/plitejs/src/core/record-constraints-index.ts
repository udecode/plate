import type {
  RecordConstraintViolation,
  RecordReferenceFilter,
  RecordReferenceMatch,
  RecordSetHandle,
  SchemaRecordForeignKeyOnDelete,
} from '../interfaces/schema';
import { isInternalRecordSet } from './change/v4/types';
import {
  type PersistentMapNode,
  persistentMapDelete,
  persistentMapEntries,
  persistentMapGet,
  persistentMapSet,
  persistentMapSize,
} from './persistent-map';
import { resolveRecordSetName } from './record-schema';
import {
  type RecordSetVersion,
  type RecordStore,
  getRecordSetTransition,
  getRecordSetVersion,
  readRecord,
  recordSetChanges,
} from './record-store';
import type {
  CompiledEditorSchema,
  CompiledSchemaRecordForeignKey,
  CompiledSchemaRecordSet,
  CompiledSchemaRecordUniqueConstraint,
} from './schema-compiler/types';

/** Lens visibility adapter passed by `LensSession` for partial-lens filtering and redaction. */
export type RecordConstraintLensVisibility = Readonly<{
  hidesAnyField: (setName: string) => boolean;
  isFieldVisible: (setName: string, fieldKey: string) => boolean;
  isRecordVisible: (setName: string, recordId: string) => boolean;
  isSetVisible: (setName: string) => boolean;
}>;

type IncomingForeignKey = Readonly<{
  fk: CompiledSchemaRecordForeignKey;
  sourceSet: string;
}>;

type CompiledConstraintPlan = Readonly<{
  constrainedSets: readonly string[];
  incomingFksByTarget: ReadonlyMap<string, readonly IncomingForeignKey[]>;
  schema: CompiledEditorSchema;
  setsByName: ReadonlyMap<string, CompiledSchemaRecordSet>;
}>;

type ReverseTargetTree = PersistentMapNode<
  PersistentMapNode<RecordReferenceMatch>
>;
type UniqueBucketTree = PersistentMapNode<PersistentMapNode<true>>;

export type ConstraintIndexSnapshot = Readonly<{
  reverseByTargetSet: ReadonlyMap<string, ReverseTargetTree | null>;
  uniqueBuckets: ReadonlyMap<string, UniqueBucketTree | null>;
  versions: ReadonlyMap<string, RecordSetVersion>;
  violations: PersistentMapNode<RecordConstraintViolation> | null;
}>;

type PlanIndexCache = {
  emptySnapshot: ConstraintIndexSnapshot;
  recent: ConstraintIndexSnapshot[];
  snapshots: WeakMap<
    RecordStore,
    WeakMap<RecordStore, ConstraintIndexSnapshot>
  >;
};

const COMPILED_PLANS = new WeakMap<
  CompiledEditorSchema,
  CompiledConstraintPlan | null
>();
const PLAN_CACHES = new WeakMap<CompiledConstraintPlan, PlanIndexCache>();
const MAX_RECENT_SNAPSHOTS = 8;

const EMPTY_REFERENCES: readonly RecordReferenceMatch[] = Object.freeze([]);

const uniqueBucketMapKey = (recordSet: string, constraint: string) =>
  `${recordSet}\u0000${constraint}`;

const reverseSourceKey = (
  sourceSet: string,
  sourceRecordId: string,
  constraint: string,
  field: string
) => `${sourceSet}\u0000${sourceRecordId}\u0000${constraint}\u0000${field}`;

const fkViolationKey = (
  recordSet: string,
  recordId: string,
  constraint: string,
  field: string,
  missingTargetId: string
) =>
  `fk\u0000${recordSet}\u0000${recordId}\u0000${constraint}\u0000${field}\u0000${missingTargetId}`;

const uniqueViolationKey = (
  recordSet: string,
  constraint: string,
  tupleKey: string
) => `uniq\u0000${recordSet}\u0000${constraint}\u0000${tupleKey}`;

const checkViolationKey = (
  recordSet: string,
  recordId: string,
  constraint: string
) => `chk\u0000${recordSet}\u0000${recordId}\u0000${constraint}`;

/**
 * Injective canonical encoding for unique tuple fields distinguishing
 * `undefined` (missing), `null`, booleans, numbers, strings, arrays, and objects.
 */
const encodeTypedTupleValue = (value: unknown, hasOwn: boolean): string => {
  if (!hasOwn || value === undefined) return 'u';
  if (value === null) return 'n';
  if (typeof value === 'boolean') return value ? 'b1' : 'b0';
  if (typeof value === 'number') {
    return Object.is(value, -0) ? 'd0' : `d${String(value)}`;
  }
  if (typeof value === 'string') return `s${value.length}:${value}`;
  if (Array.isArray(value)) {
    return `a[${value.map((item) => encodeTypedTupleValue(item, true)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const rec = value as Readonly<Record<string, unknown>>;
    const keys = Object.keys(rec).sort();

    return `o{${keys
      .map(
        (key) =>
          `${encodeTypedTupleValue(key, true)}=${encodeTypedTupleValue(rec[key], true)}`
      )
      .join(',')}}`;
  }

  return `x${JSON.stringify(value)}`;
};

const computeUniqueTupleKey = (
  record: Readonly<Record<string, unknown>>,
  constraint: CompiledSchemaRecordUniqueConstraint
): string | null => {
  const parts: string[] = [];

  for (const field of constraint.fields) {
    const hasOwn = Object.hasOwn(record, field);
    const val = hasOwn ? record[field] : undefined;

    if (
      constraint.nullsDistinct &&
      (!hasOwn || val === undefined || val === null)
    ) {
      return null;
    }
    parts.push(encodeTypedTupleValue(val, hasOwn));
  }

  return parts.join('|');
};

type ExtractedFkEdge = Readonly<{
  constraint: string;
  field: string;
  onDelete: SchemaRecordForeignKeyOnDelete;
  sourceRecordId: string;
  sourceSet: string;
  targetId: string;
  targetSet: string;
}>;

const extractFkTargetsFromValue = (
  fk: CompiledSchemaRecordForeignKey,
  value: unknown
): readonly string[] => {
  if (value === undefined || value === null) return [];
  if (fk.fieldKind === 'set' || Array.isArray(value)) {
    if (!Array.isArray(value)) return [];
    const uniqueTargets = new Set<string>();

    for (const item of value) {
      if (typeof item === 'string') uniqueTargets.add(item);
    }

    return [...uniqueTargets].sort();
  }
  if (typeof value === 'string') return [value];

  return [];
};

const extractFkEdges = (
  spec: CompiledSchemaRecordSet,
  setName: string,
  recordId: string,
  record: Readonly<Record<string, unknown>> | undefined
): ReadonlyMap<string, ExtractedFkEdge> => {
  const edges = new Map<string, ExtractedFkEdge>();

  if (!record || !spec.constraints) return edges;

  for (const fk of spec.constraints.foreignKeys) {
    if (!Object.hasOwn(record, fk.field)) continue;
    const targets = extractFkTargetsFromValue(fk, record[fk.field]);

    for (const targetId of targets) {
      const key = `${fk.name}\u0000${fk.field}\u0000${fk.references}\u0000${targetId}`;

      edges.set(key, {
        constraint: fk.name,
        field: fk.field,
        onDelete: fk.onDelete,
        sourceRecordId: recordId,
        sourceSet: setName,
        targetId,
        targetSet: fk.references,
      });
    }
  }

  return edges;
};

export const getCompiledConstraintPlan = (
  schema: CompiledEditorSchema | null | undefined
): CompiledConstraintPlan | null => {
  if (!schema) return null;
  if (COMPILED_PLANS.has(schema)) {
    return COMPILED_PLANS.get(schema) ?? null;
  }

  const constrainedSetNames = new Set<string>();
  const incomingFksByTarget = new Map<string, IncomingForeignKey[]>();

  for (const [setName, spec] of schema.recordSets) {
    const { constraints } = spec;

    if (!constraints) continue;
    if (
      constraints.foreignKeys.length === 0 &&
      constraints.unique.length === 0 &&
      constraints.checks.length === 0
    ) {
      continue;
    }

    constrainedSetNames.add(setName);
    for (const fk of constraints.foreignKeys) {
      constrainedSetNames.add(fk.references);
      const list = incomingFksByTarget.get(fk.references) ?? [];

      list.push(Object.freeze({ fk, sourceSet: setName }));
      incomingFksByTarget.set(fk.references, list);
    }
  }

  if (constrainedSetNames.size === 0) {
    COMPILED_PLANS.set(schema, null);

    return null;
  }

  const constrainedSets = Object.freeze([...constrainedSetNames].sort());
  const setsByName = new Map<string, CompiledSchemaRecordSet>();

  for (const setName of constrainedSets) {
    const spec = schema.recordSets.get(setName);

    if (spec) setsByName.set(setName, spec);
  }

  const frozenIncoming = new Map<string, readonly IncomingForeignKey[]>();

  for (const [targetSet, list] of incomingFksByTarget) {
    list.sort(
      (a, b) =>
        (a.sourceSet < b.sourceSet ? -1 : a.sourceSet > b.sourceSet ? 1 : 0) ||
        (a.fk.name < b.fk.name ? -1 : a.fk.name > b.fk.name ? 1 : 0)
    );
    frozenIncoming.set(targetSet, Object.freeze(list));
  }

  const plan: CompiledConstraintPlan = Object.freeze({
    constrainedSets,
    incomingFksByTarget: frozenIncoming,
    schema,
    setsByName,
  });

  COMPILED_PLANS.set(schema, plan);

  return plan;
};

const getPlanCache = (plan: CompiledConstraintPlan): PlanIndexCache => {
  const existing = PLAN_CACHES.get(plan);

  if (existing) return existing;

  const versions = new Map<string, RecordSetVersion>();
  const reverseByTargetSet = new Map<string, ReverseTargetTree | null>();
  const uniqueBuckets = new Map<string, UniqueBucketTree | null>();

  for (const setName of plan.constrainedSets) {
    versions.set(setName, null);
    if (plan.incomingFksByTarget.has(setName)) {
      reverseByTargetSet.set(setName, null);
    }
    const spec = plan.setsByName.get(setName);

    if (spec?.constraints) {
      for (const uniq of spec.constraints.unique) {
        uniqueBuckets.set(uniqueBucketMapKey(setName, uniq.name), null);
      }
    }
  }

  const emptySnapshot: ConstraintIndexSnapshot = Object.freeze({
    reverseByTargetSet,
    uniqueBuckets,
    versions,
    violations: null,
  });
  const cache: PlanIndexCache = {
    emptySnapshot,
    recent: [],
    snapshots: new WeakMap(),
  };

  PLAN_CACHES.set(plan, cache);

  return cache;
};

export const storeForSet = (
  spec: CompiledSchemaRecordSet | undefined,
  docStore: RecordStore,
  sessionStore: RecordStore
): RecordStore => (spec?.scope === 'session' ? sessionStore : docStore);

export const makeFkViolation = (
  recordSet: string,
  recordId: string,
  constraint: string,
  field: string,
  targetRecordSet: string,
  missingTargetId: string
): Extract<RecordConstraintViolation, { kind: 'foreign-key' }> =>
  Object.freeze({
    constraint,
    field,
    kind: 'foreign-key' as const,
    message: `Foreign key "${constraint}" on "${recordSet}.${recordId}" field "${field}" references missing "${targetRecordSet}.${missingTargetId}".`,
    missingTargetId,
    recordId,
    recordSet,
    targetRecordSet,
  });

const makeUniqueViolation = (
  recordSet: string,
  constraint: CompiledSchemaRecordUniqueConstraint,
  tupleKey: string,
  bucket: PersistentMapNode<true>
): Extract<RecordConstraintViolation, { kind: 'unique' }> => {
  const recordIds: string[] = [];

  for (const [id] of persistentMapEntries(bucket)) {
    recordIds.push(id);
  }

  return Object.freeze({
    constraint: constraint.name,
    fields: constraint.fields,
    kind: 'unique' as const,
    message: `Unique constraint "${constraint.name}" on "${recordSet}" (${constraint.fields.join(', ')}) violated by records [${recordIds.join(', ')}].`,
    recordIds: Object.freeze(recordIds),
    recordSet,
    tupleKey,
  });
};

const makeCheckViolation = (
  recordSet: string,
  recordId: string,
  name: string,
  fields: readonly string[] | undefined,
  customMessage: string | undefined
): Extract<RecordConstraintViolation, { kind: 'check' }> =>
  Object.freeze({
    constraint: name,
    ...(fields ? { fields } : {}),
    kind: 'check' as const,
    message:
      customMessage ??
      `Check constraint "${name}" failed on "${recordSet}.${recordId}".`,
    recordId,
    recordSet,
  });

const chooseBestBaseSnapshot = (
  plan: CompiledConstraintPlan,
  cache: PlanIndexCache,
  nextVersions: ReadonlyMap<string, RecordSetVersion>
): ConstraintIndexSnapshot => {
  let best = cache.emptySnapshot;
  let bestScore = -1;

  for (let i = cache.recent.length - 1; i >= 0; i -= 1) {
    const candidate = cache.recent[i];
    let score = 0;

    for (const setName of plan.constrainedSets) {
      const prevVer = candidate.versions.get(setName) ?? null;
      const nextVer = nextVersions.get(setName) ?? null;

      if (prevVer === nextVer) {
        score += 4;
      } else if (nextVer !== null) {
        const tr = getRecordSetTransition(nextVer);

        if (tr && tr.before === prevVer) {
          score += 3;
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return best;
};

const stepConstraintIndexSnapshot = (
  plan: CompiledConstraintPlan,
  base: ConstraintIndexSnapshot,
  nextVersions: ReadonlyMap<string, RecordSetVersion>
): ConstraintIndexSnapshot => {
  const changedBySet = new Map<string, readonly string[]>();

  for (const setName of plan.constrainedSets) {
    const prevVer = base.versions.get(setName) ?? null;
    const nextVer = nextVersions.get(setName) ?? null;

    if (prevVer === nextVer) continue;

    const transition =
      nextVer !== null ? getRecordSetTransition(nextVer) : undefined;

    if (transition && transition.before === prevVer) {
      changedBySet.set(setName, [...transition.writes.keys()]);
    } else {
      changedBySet.set(setName, recordSetChanges(prevVer, nextVer));
    }
  }

  if (changedBySet.size === 0) return base;

  const reverseByTargetSet = new Map(base.reverseByTargetSet);
  const uniqueBuckets = new Map(base.uniqueBuckets);
  let { violations } = base;

  const hasTargetNow = (targetSet: string, targetId: string): boolean => {
    const ver = nextVersions.get(targetSet) ?? null;

    return ver !== null && persistentMapGet(ver, targetId) !== undefined;
  };

  const addReverseEdge = (edge: ExtractedFkEdge) => {
    const targetTree = reverseByTargetSet.get(edge.targetSet) ?? null;
    const inner = persistentMapGet(targetTree, edge.targetId) ?? null;
    const sKey = reverseSourceKey(
      edge.sourceSet,
      edge.sourceRecordId,
      edge.constraint,
      edge.field
    );
    const match: RecordReferenceMatch = Object.freeze({
      constraint: edge.constraint,
      field: edge.field,
      onDelete: edge.onDelete,
      sourceRecordId: edge.sourceRecordId,
      sourceSet: edge.sourceSet,
    });
    const nextInner = persistentMapSet(inner, sKey, match);

    reverseByTargetSet.set(
      edge.targetSet,
      persistentMapSet(targetTree, edge.targetId, nextInner)
    );
  };

  const removeReverseEdge = (edge: ExtractedFkEdge) => {
    const targetTree = reverseByTargetSet.get(edge.targetSet) ?? null;

    if (!targetTree) return;
    const inner = persistentMapGet(targetTree, edge.targetId);

    if (!inner) return;
    const sKey = reverseSourceKey(
      edge.sourceSet,
      edge.sourceRecordId,
      edge.constraint,
      edge.field
    );
    const nextInner = persistentMapDelete(inner, sKey);

    reverseByTargetSet.set(
      edge.targetSet,
      nextInner
        ? persistentMapSet(targetTree, edge.targetId, nextInner)
        : persistentMapDelete(targetTree, edge.targetId)
    );
  };

  // Pass 1: Update source-side outgoing FKs, unique buckets, and row checks.
  for (const [setName, changedIds] of changedBySet) {
    const spec = plan.setsByName.get(setName);
    const constraints = spec?.constraints;

    if (!spec || !constraints) continue;
    const prevVer = base.versions.get(setName) ?? null;
    const nextVer = nextVersions.get(setName) ?? null;

    for (const recordId of changedIds) {
      const prevRec = readRecord(prevVer, recordId);
      const nextRec = readRecord(nextVer, recordId);

      if (constraints.foreignKeys.length > 0) {
        const prevEdges = extractFkEdges(spec, setName, recordId, prevRec);
        const nextEdges = extractFkEdges(spec, setName, recordId, nextRec);

        for (const [edgeKey, edge] of prevEdges) {
          if (nextEdges.has(edgeKey)) continue;
          removeReverseEdge(edge);
          violations = persistentMapDelete(
            violations,
            fkViolationKey(
              edge.sourceSet,
              edge.sourceRecordId,
              edge.constraint,
              edge.field,
              edge.targetId
            )
          );
        }

        for (const [edgeKey, edge] of nextEdges) {
          if (prevEdges.has(edgeKey)) continue;
          addReverseEdge(edge);
          const vKey = fkViolationKey(
            edge.sourceSet,
            edge.sourceRecordId,
            edge.constraint,
            edge.field,
            edge.targetId
          );

          if (!hasTargetNow(edge.targetSet, edge.targetId)) {
            violations = persistentMapSet(
              violations,
              vKey,
              makeFkViolation(
                edge.sourceSet,
                edge.sourceRecordId,
                edge.constraint,
                edge.field,
                edge.targetSet,
                edge.targetId
              )
            );
          } else {
            violations = persistentMapDelete(violations, vKey);
          }
        }
      }

      if (constraints.unique.length > 0) {
        for (const uniq of constraints.unique) {
          const prevKey = prevRec ? computeUniqueTupleKey(prevRec, uniq) : null;
          const nextKey = nextRec ? computeUniqueTupleKey(nextRec, uniq) : null;

          if (prevKey === nextKey) continue;

          const mapKey = uniqueBucketMapKey(setName, uniq.name);
          let bucketTree = uniqueBuckets.get(mapKey) ?? null;

          if (prevKey !== null) {
            const oldBucket = persistentMapGet(bucketTree, prevKey) ?? null;
            const updatedOld = persistentMapDelete(oldBucket, recordId);

            bucketTree = updatedOld
              ? persistentMapSet(bucketTree, prevKey, updatedOld)
              : persistentMapDelete(bucketTree, prevKey);
            const vKey = uniqueViolationKey(setName, uniq.name, prevKey);

            if (updatedOld && persistentMapSize(updatedOld) >= 2) {
              violations = persistentMapSet(
                violations,
                vKey,
                makeUniqueViolation(setName, uniq, prevKey, updatedOld)
              );
            } else {
              violations = persistentMapDelete(violations, vKey);
            }
          }

          if (nextKey !== null) {
            const curBucket = persistentMapGet(bucketTree, nextKey) ?? null;
            const updatedNew = persistentMapSet(curBucket, recordId, true);

            bucketTree = persistentMapSet(bucketTree, nextKey, updatedNew);
            const vKey = uniqueViolationKey(setName, uniq.name, nextKey);

            if (persistentMapSize(updatedNew) >= 2) {
              violations = persistentMapSet(
                violations,
                vKey,
                makeUniqueViolation(setName, uniq, nextKey, updatedNew)
              );
            } else {
              violations = persistentMapDelete(violations, vKey);
            }
          }

          uniqueBuckets.set(mapKey, bucketTree);
        }
      }

      if (constraints.checks.length > 0) {
        for (const chk of constraints.checks) {
          const vKey = checkViolationKey(setName, recordId, chk.name);

          if (!nextRec) {
            violations = persistentMapDelete(violations, vKey);
            continue;
          }

          let passed = false;

          try {
            passed = Boolean(chk.check(nextRec, recordId));
          } catch {
            passed = false;
          }

          if (passed) {
            violations = persistentMapDelete(violations, vKey);
          } else {
            violations = persistentMapSet(
              violations,
              vKey,
              makeCheckViolation(
                setName,
                recordId,
                chk.name,
                chk.fields,
                chk.message
              )
            );
          }
        }
      }
    }
  }

  // Pass 2: Update FK violations for target existence transitions (added/dropped target records).
  for (const [targetSet, changedIds] of changedBySet) {
    if (!plan.incomingFksByTarget.has(targetSet)) continue;
    const prevVer = base.versions.get(targetSet) ?? null;
    const nextVer = nextVersions.get(targetSet) ?? null;
    const targetReverseTree = reverseByTargetSet.get(targetSet) ?? null;

    if (!targetReverseTree) continue;

    for (const targetId of changedIds) {
      const existedBefore =
        prevVer !== null && persistentMapGet(prevVer, targetId) !== undefined;
      const existsAfter =
        nextVer !== null && persistentMapGet(nextVer, targetId) !== undefined;

      if (existedBefore === existsAfter) continue;

      const incoming = persistentMapGet(targetReverseTree, targetId);

      if (!incoming) continue;

      for (const [, match] of persistentMapEntries(incoming)) {
        const vKey = fkViolationKey(
          match.sourceSet,
          match.sourceRecordId,
          match.constraint,
          match.field,
          targetId
        );

        if (existsAfter) {
          violations = persistentMapDelete(violations, vKey);
        } else {
          violations = persistentMapSet(
            violations,
            vKey,
            makeFkViolation(
              match.sourceSet,
              match.sourceRecordId,
              match.constraint,
              match.field,
              targetSet,
              targetId
            )
          );
        }
      }
    }
  }

  return Object.freeze({
    reverseByTargetSet,
    uniqueBuckets,
    versions: nextVersions,
    violations,
  });
};

export const getConstraintIndexSnapshot = (
  schema: CompiledEditorSchema | null | undefined,
  docStore: RecordStore,
  sessionStore: RecordStore
): ConstraintIndexSnapshot | null => {
  const plan = getCompiledConstraintPlan(schema);

  if (!plan) return null;

  const cache = getPlanCache(plan);
  const bySession = cache.snapshots.get(docStore);
  const hit = bySession?.get(sessionStore);

  if (hit) return hit;

  const nextVersions = new Map<string, RecordSetVersion>();

  for (const setName of plan.constrainedSets) {
    const spec = plan.setsByName.get(setName);
    const store = storeForSet(spec, docStore, sessionStore);

    nextVersions.set(setName, getRecordSetVersion(store, setName));
  }

  const base = chooseBestBaseSnapshot(plan, cache, nextVersions);
  const snapshot = stepConstraintIndexSnapshot(plan, base, nextVersions);

  let sessionMap = bySession;

  if (!sessionMap) {
    sessionMap = new WeakMap();
    cache.snapshots.set(docStore, sessionMap);
  }
  sessionMap.set(sessionStore, snapshot);

  if (snapshot !== base) {
    cache.recent.push(snapshot);
    if (cache.recent.length > MAX_RECENT_SNAPSHOTS) {
      cache.recent.shift();
    }
  }

  return snapshot;
};

/**
 * O(degree) reverse foreign-key reference lookup across document and session
 * record stores, with optional partial-lens visibility filtering.
 *
 * @internal
 */
export const getRecordReferences = (
  schema: CompiledEditorSchema | null | undefined,
  docStore: RecordStore,
  sessionStore: RecordStore,
  targetSet: string | RecordSetHandle,
  targetId: string,
  options?: RecordReferenceFilter,
  lensVisibility?: RecordConstraintLensVisibility
): readonly RecordReferenceMatch[] => {
  const targetSetName = resolveRecordSetName(targetSet);

  if (isInternalRecordSet(targetSetName)) {
    throw new Error(
      `Record set "${targetSetName}" is reserved for internal engine state.`
    );
  }

  if (lensVisibility && !lensVisibility.isSetVisible(targetSetName)) {
    return EMPTY_REFERENCES;
  }

  const filterSourceSet =
    options?.sourceSet !== undefined
      ? resolveRecordSetName(options.sourceSet)
      : undefined;

  if (filterSourceSet !== undefined && isInternalRecordSet(filterSourceSet)) {
    throw new Error(
      `Record set "${filterSourceSet}" is reserved for internal engine state.`
    );
  }

  const snapshot = getConstraintIndexSnapshot(schema, docStore, sessionStore);

  if (!snapshot) return EMPTY_REFERENCES;

  const targetTree = snapshot.reverseByTargetSet.get(targetSetName) ?? null;
  const incoming = persistentMapGet(targetTree, targetId);

  if (!incoming) return EMPTY_REFERENCES;

  const matches: RecordReferenceMatch[] = [];

  for (const [, match] of persistentMapEntries(incoming)) {
    if (filterSourceSet !== undefined && match.sourceSet !== filterSourceSet) {
      continue;
    }
    if (options?.field !== undefined && match.field !== options.field) {
      continue;
    }
    if (
      options?.constraint !== undefined &&
      match.constraint !== options.constraint
    ) {
      continue;
    }
    if (
      lensVisibility &&
      (!lensVisibility.isSetVisible(match.sourceSet) ||
        !lensVisibility.isRecordVisible(
          match.sourceSet,
          match.sourceRecordId
        ) ||
        !lensVisibility.isFieldVisible(match.sourceSet, match.field))
    ) {
      continue;
    }
    matches.push(match);
  }

  return matches.length === 0 ? EMPTY_REFERENCES : Object.freeze(matches);
};
