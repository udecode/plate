import type {
  RecordConstraintViolation,
  RecordConstraintViolationFilter,
} from '../interfaces/schema';
import { jsonEqual } from './change/json';
import { applyRecordPropDelta } from './change/v4/record-delta';
import { isInternalRecordSet, type V4RecordPropDelta } from './change/v4/types';
import { persistentMapEntries, persistentMapGet } from './persistent-map';
import {
  type ConstraintIndexSnapshot,
  type RecordConstraintLensVisibility,
  getCompiledConstraintPlan,
  getConstraintIndexSnapshot,
  makeFkViolation,
  storeForSet,
} from './record-constraints-index';
import {
  resolveRecordSetName,
  validateRecordAgainstSet,
} from './record-schema';
import {
  type RecordStore,
  canonicalRecordJson,
  getRecordSetVersion,
  hasRecord,
  readRecord,
  recordSetChanges,
} from './record-store';
import { EditorRefusalError } from './refusal';
import type { CompiledEditorSchema } from './schema-compiler/types';

export {
  getRecordReferences,
  type RecordConstraintLensVisibility,
} from './record-constraints-index';

/** Maximum records cascaded by a single local commit before aborting. */
const MAX_CASCADE_RECORDS = 10_000;

let recordConstraintReplayExemptDepth = 0;

/**
 * Marks a synchronous internal replay block (sync remote apply, SyncServer
 * admit/probe/rollback, LocalOplog replay, branch merge/rebase) exempt from
 * local relational constraint enforcement and cascade synthesis without
 * touching `tx.annotations` (safe under `propose-only` views and unforgeable
 * from public callers).
 *
 * @internal
 */
export const withRecordConstraintReplayExempt = <T>(fn: () => T): T => {
  recordConstraintReplayExemptDepth += 1;
  try {
    return fn();
  } finally {
    recordConstraintReplayExemptDepth -= 1;
  }
};

/** @internal */
export const isRecordConstraintReplayExemptScope = (): boolean =>
  recordConstraintReplayExemptDepth > 0;

type EditorRecordConstraintRefusal = Readonly<{
  code: 'record-constraint-violation';
  message: string;
  reason: 'record-constraint-violation';
  violations: readonly RecordConstraintViolation[];
}>;

/**
 * Thrown (or returned as a refusal in `editor.update.result` / `editor.read.can`)
 * when a locally authored commit introduces or worsens a declarative record
 * constraint violation (`foreignKeys`, `unique`, or `checks`).
 */
export class EditorRecordConstraintError extends EditorRefusalError {
  readonly code = 'record-constraint-violation' as const;
  override name = 'EditorRecordConstraintError';
  readonly violations: readonly RecordConstraintViolation[];

  constructor(
    violations: readonly RecordConstraintViolation[],
    message?: string
  ) {
    const frozenViolations = Object.freeze([...violations]);
    const resolvedMessage =
      message ??
      (frozenViolations.length === 1
        ? frozenViolations[0].message
        : `Record constraint violation (${frozenViolations.length} violations): ${frozenViolations
            .slice(0, 3)
            .map((v) => v.message)
            .join('; ')}`);
    const refusal: EditorRecordConstraintRefusal = Object.freeze({
      code: 'record-constraint-violation' as const,
      message: resolvedMessage,
      reason: 'record-constraint-violation' as const,
      violations: frozenViolations,
    });

    super(refusal, resolvedMessage);
    this.violations = frozenViolations;
  }
}

/** Lens write-authority adapter passed by `ActiveLensDraftScope` during commit-time closure. */
export type RecordConstraintLensCommitGuard = RecordConstraintLensVisibility &
  Readonly<{
    authorizeCascadeDrop: (setName: string, recordId: string) => void;
    canDeleteRecord: (setName: string, recordId: string) => boolean;
    canPatchField: (
      setName: string,
      recordId: string,
      fieldKey: string
    ) => boolean;
  }>;

export type RecordConstraintCommitHooks = Readonly<{
  applyDocumentDrop: (
    setName: string,
    recordId: string,
    mutable: boolean
  ) => void;
  applyDocumentPatch: (
    setName: string,
    recordId: string,
    delta: V4RecordPropDelta
  ) => void;
  applySessionDrop: (setName: string, recordId: string) => void;
  applySessionPatch: (
    setName: string,
    recordId: string,
    nextRecordText: string
  ) => void;
  getDraftDocumentRecords: () => RecordStore;
  getDraftSessionRecords: () => RecordStore;
  lensGuard?: RecordConstraintLensCommitGuard;
}>;

const EMPTY_VIOLATIONS: readonly RecordConstraintViolation[] = Object.freeze(
  []
);

const fkMembershipKey = (
  v: Extract<RecordConstraintViolation, { kind: 'foreign-key' }>
) =>
  `fk:${v.recordSet}\u0000${v.recordId}\u0000${v.constraint}\u0000${v.field}\u0000${v.missingTargetId}`;

const uniqueMembershipKey = (
  recordSet: string,
  constraint: string,
  tupleKey: string,
  recordId: string
) => `uniq:${recordSet}\u0000${constraint}\u0000${tupleKey}\u0000${recordId}`;

const checkMembershipKey = (
  recordSet: string,
  recordId: string,
  constraint: string
) => `chk:${recordSet}\u0000${recordId}\u0000${constraint}`;

const filterViolationForLens = (
  violation: RecordConstraintViolation,
  lensVisibility: RecordConstraintLensVisibility
): RecordConstraintViolation | null => {
  if (!lensVisibility.isSetVisible(violation.recordSet)) return null;

  switch (violation.kind) {
    case 'foreign-key': {
      if (
        !lensVisibility.isRecordVisible(
          violation.recordSet,
          violation.recordId
        ) ||
        !lensVisibility.isFieldVisible(violation.recordSet, violation.field) ||
        !lensVisibility.isSetVisible(violation.targetRecordSet)
      ) {
        return null;
      }

      return violation;
    }
    case 'unique': {
      if (
        violation.fields.some(
          (field) => !lensVisibility.isFieldVisible(violation.recordSet, field)
        )
      ) {
        return null;
      }

      const visibleIds = violation.recordIds.filter((id) =>
        lensVisibility.isRecordVisible(violation.recordSet, id)
      );

      if (visibleIds.length < 2) return null;
      if (visibleIds.length === violation.recordIds.length) return violation;

      return Object.freeze({
        ...violation,
        message: `Unique constraint "${violation.constraint}" on "${violation.recordSet}" (${violation.fields.join(', ')}) violated by records [${visibleIds.join(', ')}].`,
        recordIds: Object.freeze(visibleIds),
      });
    }
    case 'check': {
      if (
        !lensVisibility.isRecordVisible(violation.recordSet, violation.recordId)
      ) {
        return null;
      }
      // Skip row checks whenever the lens omits any field on the record set so
      // hidden fields cannot leak or trigger false evaluations.
      if (lensVisibility.hidesAnyField(violation.recordSet)) {
        return null;
      }
      if (
        violation.fields?.some(
          (field) => !lensVisibility.isFieldVisible(violation.recordSet, field)
        )
      ) {
        return null;
      }

      return violation;
    }
    default: {
      return null;
    }
  }
};

/**
 * Deterministic relational constraint violations currently present across
 * document and session stores, optionally filtered and lens-redacted.
 *
 * @internal
 */
export const getRecordConstraintViolations = (
  schema: CompiledEditorSchema | null | undefined,
  docStore: RecordStore,
  sessionStore: RecordStore,
  filter?: RecordConstraintViolationFilter,
  lensVisibility?: RecordConstraintLensVisibility
): readonly RecordConstraintViolation[] => {
  const filterSetName =
    filter?.recordSet !== undefined
      ? resolveRecordSetName(filter.recordSet)
      : undefined;

  if (filterSetName !== undefined && isInternalRecordSet(filterSetName)) {
    throw new Error(
      `Record set "${filterSetName}" is reserved for internal engine state.`
    );
  }

  const snapshot = getConstraintIndexSnapshot(schema, docStore, sessionStore);

  if (!snapshot || !snapshot.violations) return EMPTY_VIOLATIONS;

  const out: RecordConstraintViolation[] = [];

  for (const [, rawViolation] of persistentMapEntries(snapshot.violations)) {
    const violation = lensVisibility
      ? filterViolationForLens(rawViolation, lensVisibility)
      : rawViolation;

    if (!violation) continue;
    if (filterSetName !== undefined && violation.recordSet !== filterSetName) {
      continue;
    }
    if (filter?.kind !== undefined && violation.kind !== filter.kind) {
      continue;
    }
    if (
      filter?.constraint !== undefined &&
      violation.constraint !== filter.constraint
    ) {
      continue;
    }
    if (filter?.recordId !== undefined) {
      if (violation.kind === 'unique') {
        if (!violation.recordIds.includes(filter.recordId)) continue;
      } else if (violation.recordId !== filter.recordId) {
        continue;
      }
    }
    out.push(violation);
  }

  return out.length === 0 ? EMPTY_VIOLATIONS : Object.freeze(out);
};

const redactBlockingViolationForLens = (
  violation: RecordConstraintViolation,
  lensGuard: RecordConstraintLensCommitGuard
): RecordConstraintViolation => {
  const visible = filterViolationForLens(violation, lensGuard);

  if (visible) return visible;

  const setVisible = lensGuard.isSetVisible(violation.recordSet);

  switch (violation.kind) {
    case 'foreign-key': {
      const targetSetVisible = lensGuard.isSetVisible(
        violation.targetRecordSet
      );

      return Object.freeze({
        constraint: '<redacted>',
        field: '<redacted>',
        kind: 'foreign-key' as const,
        message:
          'Record constraint violation: operation blocked by a foreign-key constraint on an inaccessible record.',
        missingTargetId: targetSetVisible
          ? violation.missingTargetId
          : '<redacted>',
        recordId: '<redacted>',
        recordSet: '<redacted>',
        targetRecordSet: targetSetVisible
          ? violation.targetRecordSet
          : '<redacted>',
      });
    }
    case 'unique': {
      const allFieldsVisible =
        setVisible &&
        violation.fields.every((field) =>
          lensGuard.isFieldVisible(violation.recordSet, field)
        );
      const visibleIds = setVisible
        ? violation.recordIds.filter((id) =>
            lensGuard.isRecordVisible(violation.recordSet, id)
          )
        : [];

      return Object.freeze({
        constraint: setVisible ? violation.constraint : '<redacted>',
        fields: allFieldsVisible ? violation.fields : Object.freeze([]),
        kind: 'unique' as const,
        message:
          'Record constraint violation: value conflicts with an inaccessible record.',
        recordIds: Object.freeze(visibleIds),
        recordSet: setVisible ? violation.recordSet : '<redacted>',
        tupleKey: '<redacted>',
      });
    }
    case 'check': {
      const recordVisible =
        setVisible &&
        lensGuard.isRecordVisible(violation.recordSet, violation.recordId);

      return Object.freeze({
        constraint: '<redacted>',
        kind: 'check' as const,
        message:
          'Record constraint violation: check constraint failed on an inaccessible field or record.',
        recordId: recordVisible ? violation.recordId : '<redacted>',
        recordSet: setVisible ? violation.recordSet : '<redacted>',
      });
    }
    default: {
      return Object.freeze({
        constraint: '<redacted>',
        kind: 'check' as const,
        message: 'Record constraint violation on an inaccessible record.',
        recordId: '<redacted>',
        recordSet: '<redacted>',
      });
    }
  }
};

const buildViolationMembershipSet = (
  snapshot: ConstraintIndexSnapshot
): ReadonlySet<string> => {
  const set = new Set<string>();

  if (!snapshot.violations) return set;

  for (const [, violation] of persistentMapEntries(snapshot.violations)) {
    switch (violation.kind) {
      case 'foreign-key': {
        set.add(fkMembershipKey(violation));
        break;
      }
      case 'unique': {
        for (const id of violation.recordIds) {
          set.add(
            uniqueMembershipKey(
              violation.recordSet,
              violation.constraint,
              violation.tupleKey,
              id
            )
          );
        }
        break;
      }
      case 'check': {
        set.add(
          checkMembershipKey(
            violation.recordSet,
            violation.recordId,
            violation.constraint
          )
        );
        break;
      }
    }
  }

  return set;
};

/**
 * Commit-time Option 2 net-drop fixpoint closure (`cascade` / `set-null`) and
 * delta-scoped admission validation for locally authored commits.
 *
 * @internal
 */
export const enforceRecordConstraintsAtCommit = (
  schema: CompiledEditorSchema | null | undefined,
  beforeDocRecords: RecordStore,
  beforeSessionRecords: RecordStore,
  hooks: RecordConstraintCommitHooks
): void => {
  const plan = getCompiledConstraintPlan(schema);

  if (!plan) return;

  const initialDraftDoc = hooks.getDraftDocumentRecords();
  const initialDraftSession = hooks.getDraftSessionRecords();

  // Fast path: skip all constraint work if no constrained record set changed.
  let anyConstrainedChanged = false;

  for (const setName of plan.constrainedSets) {
    const spec = plan.setsByName.get(setName);
    const beforeVer = getRecordSetVersion(
      storeForSet(spec, beforeDocRecords, beforeSessionRecords),
      setName
    );
    const afterVer = getRecordSetVersion(
      storeForSet(spec, initialDraftDoc, initialDraftSession),
      setName
    );

    if (beforeVer !== afterVer) {
      anyConstrainedChanged = true;
      break;
    }
  }

  if (!anyConstrainedChanged) return;

  // 1. Compute net-dropped `(recordSet, recordId)` pairs (drop + re-put is NOT a net drop).
  const droppedBySet = new Map<string, Set<string>>();
  const dropQueue: Array<Readonly<{ recordId: string; recordSet: string }>> =
    [];

  const markDropped = (recordSet: string, recordId: string): boolean => {
    let set = droppedBySet.get(recordSet);

    if (!set) {
      set = new Set();
      droppedBySet.set(recordSet, set);
    }
    if (set.has(recordId)) return false;
    set.add(recordId);

    return true;
  };

  for (const setName of plan.constrainedSets) {
    const spec = plan.setsByName.get(setName);
    const beforeVer = getRecordSetVersion(
      storeForSet(spec, beforeDocRecords, beforeSessionRecords),
      setName
    );
    const afterVer = getRecordSetVersion(
      storeForSet(spec, initialDraftDoc, initialDraftSession),
      setName
    );

    if (beforeVer === afterVer || beforeVer === null) continue;

    for (const id of recordSetChanges(beforeVer, afterVer)) {
      if (
        persistentMapGet(beforeVer, id) !== undefined &&
        (afterVer === null || persistentMapGet(afterVer, id) === undefined) &&
        markDropped(setName, id)
      ) {
        dropQueue.push({ recordId: id, recordSet: setName });
      }
    }
  }

  // 2. Run fixpoint BFS closure for `cascade` and collect `set-null` targets.
  if (dropQueue.length > 0) {
    const draftIndex = getConstraintIndexSnapshot(
      plan.schema,
      initialDraftDoc,
      initialDraftSession
    );
    const cascadeDrops: Array<
      Readonly<{
        recordId: string;
        recordSet: string;
        targetId: string;
        targetSet: string;
      }>
    > = [];
    const setNullOps = new Map<
      string,
      Map<
        string,
        Map<
          string,
          {
            droppedTargets: Set<string>;
            fieldKind?: 'set' | 'string';
            targetSet: string;
          }
        >
      >
    >();

    if (draftIndex) {
      let head = 0;

      while (head < dropQueue.length) {
        const current = dropQueue[head];

        head += 1;
        const targetTree =
          draftIndex.reverseByTargetSet.get(current.recordSet) ?? null;
        const incoming = persistentMapGet(targetTree, current.recordId);

        if (!incoming) continue;

        for (const [, match] of persistentMapEntries(incoming)) {
          if (droppedBySet.get(match.sourceSet)?.has(match.sourceRecordId)) {
            continue;
          }
          const sourceSpec = plan.setsByName.get(match.sourceSet);
          const sourceStore = storeForSet(
            sourceSpec,
            initialDraftDoc,
            initialDraftSession
          );

          if (!hasRecord(sourceStore, match.sourceSet, match.sourceRecordId)) {
            continue;
          }

          if (match.onDelete === 'cascade') {
            if (cascadeDrops.length + 1 > MAX_CASCADE_RECORDS) {
              throw new EditorRecordConstraintError(
                [
                  makeFkViolation(
                    match.sourceSet,
                    match.sourceRecordId,
                    match.constraint,
                    match.field,
                    current.recordSet,
                    current.recordId
                  ),
                ],
                `Record constraint cascade exceeded maximum limit of ${MAX_CASCADE_RECORDS} records.`
              );
            }
            markDropped(match.sourceSet, match.sourceRecordId);
            cascadeDrops.push({
              recordId: match.sourceRecordId,
              recordSet: match.sourceSet,
              targetId: current.recordId,
              targetSet: current.recordSet,
            });
            dropQueue.push({
              recordId: match.sourceRecordId,
              recordSet: match.sourceSet,
            });
          } else if (match.onDelete === 'set-null') {
            let byRecord = setNullOps.get(match.sourceSet);

            if (!byRecord) {
              byRecord = new Map();
              setNullOps.set(match.sourceSet, byRecord);
            }
            let byField = byRecord.get(match.sourceRecordId);

            if (!byField) {
              byField = new Map();
              byRecord.set(match.sourceRecordId, byField);
            }
            let entry = byField.get(match.field);

            if (!entry) {
              const fkSpec = sourceSpec?.constraints?.foreignKeys.find(
                (fk) => fk.name === match.constraint && fk.field === match.field
              );

              entry = {
                droppedTargets: new Set(),
                fieldKind: fkSpec?.fieldKind,
                targetSet: current.recordSet,
              };
              byField.set(match.field, entry);
            }
            entry.droppedTargets.add(current.recordId);
          }
        }
      }
    }

    // 2a. Partial-lens non-interference check BEFORE applying any cascade/set-null writes.
    const { lensGuard } = hooks;

    if (lensGuard) {
      for (const drop of cascadeDrops) {
        if (!lensGuard.canDeleteRecord(drop.recordSet, drop.recordId)) {
          const targetVisible = lensGuard.isSetVisible(drop.targetSet);

          throw new EditorRecordConstraintError([
            Object.freeze({
              constraint: '<redacted>',
              field: '<redacted>',
              kind: 'foreign-key' as const,
              message:
                'Record constraint violation: cascade delete blocked by an inaccessible record.',
              missingTargetId: targetVisible ? drop.targetId : '<redacted>',
              recordId: '<redacted>',
              recordSet: '<redacted>',
              targetRecordSet: targetVisible ? drop.targetSet : '<redacted>',
            }),
          ]);
        }
      }

      for (const [sourceSet, byRecord] of setNullOps) {
        for (const [sourceRecordId, byField] of byRecord) {
          if (droppedBySet.get(sourceSet)?.has(sourceRecordId)) continue;
          for (const [fieldKey, entry] of byField) {
            if (!lensGuard.canPatchField(sourceSet, sourceRecordId, fieldKey)) {
              const targetVisible = lensGuard.isSetVisible(entry.targetSet);

              throw new EditorRecordConstraintError([
                Object.freeze({
                  constraint: '<redacted>',
                  field: '<redacted>',
                  kind: 'foreign-key' as const,
                  message:
                    'Record constraint violation: set-null update blocked by an inaccessible record or field.',
                  missingTargetId: '<redacted>',
                  recordId: '<redacted>',
                  recordSet: '<redacted>',
                  targetRecordSet: targetVisible
                    ? entry.targetSet
                    : '<redacted>',
                }),
              ]);
            }
          }
        }
      }

      for (const drop of cascadeDrops) {
        lensGuard.authorizeCascadeDrop(drop.recordSet, drop.recordId);
      }
    }

    // 2b. Apply cascaded drops.
    for (const drop of cascadeDrops) {
      const spec = plan.setsByName.get(drop.recordSet);

      if (!spec) continue;
      if (spec.scope === 'session') {
        hooks.applySessionDrop(drop.recordSet, drop.recordId);
      } else {
        hooks.applyDocumentDrop(drop.recordSet, drop.recordId, spec.mutable);
      }
    }

    // 2c. Apply `set-null` patches to surviving records.
    if (setNullOps.size > 0) {
      const postCascadeDoc = hooks.getDraftDocumentRecords();
      const postCascadeSession = hooks.getDraftSessionRecords();

      for (const [sourceSet, byRecord] of setNullOps) {
        const spec = plan.setsByName.get(sourceSet);

        if (!spec) continue;
        const sourceStore = storeForSet(
          spec,
          postCascadeDoc,
          postCascadeSession
        );
        const sourceVer = getRecordSetVersion(sourceStore, sourceSet);

        for (const [sourceRecordId, byField] of byRecord) {
          if (droppedBySet.get(sourceSet)?.has(sourceRecordId)) continue;
          const current = readRecord(sourceVer, sourceRecordId);

          if (!current) continue;

          const unset: string[] = [];
          const remove: Record<string, readonly string[]> = {};

          for (const [fieldKey, entry] of byField) {
            if (!Object.hasOwn(current, fieldKey)) continue;
            const value = current[fieldKey];

            if (entry.fieldKind === 'set' || Array.isArray(value)) {
              if (!Array.isArray(value)) continue;
              const toRemove = [...entry.droppedTargets]
                .filter((id) => value.includes(id))
                .sort();

              if (toRemove.length > 0) {
                if (fieldKey === '__proto__') {
                  Object.defineProperty(remove, fieldKey, {
                    configurable: true,
                    enumerable: true,
                    value: toRemove,
                    writable: true,
                  });
                } else {
                  remove[fieldKey] = toRemove;
                }
              }
            } else if (
              typeof value === 'string' &&
              entry.droppedTargets.has(value)
            ) {
              unset.push(fieldKey);
            }
          }

          if (unset.length === 0 && Object.keys(remove).length === 0) continue;

          unset.sort();
          const delta: V4RecordPropDelta = {
            ...(Object.keys(remove).length > 0 ? { remove } : {}),
            ...(unset.length > 0 ? { unset } : {}),
          };
          const nextRecord = applyRecordPropDelta(current, delta);

          validateRecordAgainstSet(spec, sourceSet, sourceRecordId, nextRecord);

          if (spec.scope === 'session') {
            hooks.applySessionPatch(
              sourceSet,
              sourceRecordId,
              canonicalRecordJson(nextRecord)
            );
          } else {
            hooks.applyDocumentPatch(sourceSet, sourceRecordId, delta);
          }
        }
      }
    }
  }

  // 3. Delta-scoped admission validation (non-bricking on pre-existing remote violations).
  const finalDraftDoc = hooks.getDraftDocumentRecords();
  const finalDraftSession = hooks.getDraftSessionRecords();
  const beforeSnap = getConstraintIndexSnapshot(
    plan.schema,
    beforeDocRecords,
    beforeSessionRecords
  );
  const afterSnap = getConstraintIndexSnapshot(
    plan.schema,
    finalDraftDoc,
    finalDraftSession
  );

  if (!afterSnap || !afterSnap.violations) return;

  const beforeMembership = beforeSnap
    ? buildViolationMembershipSet(beforeSnap)
    : new Set<string>();
  const blocking: RecordConstraintViolation[] = [];

  for (const [, violation] of persistentMapEntries(afterSnap.violations)) {
    switch (violation.kind) {
      case 'foreign-key': {
        if (!beforeMembership.has(fkMembershipKey(violation))) {
          blocking.push(violation);
        }
        break;
      }
      case 'unique': {
        const hasNewMember = violation.recordIds.some(
          (id) =>
            !beforeMembership.has(
              uniqueMembershipKey(
                violation.recordSet,
                violation.constraint,
                violation.tupleKey,
                id
              )
            )
        );

        if (hasNewMember) {
          blocking.push(violation);
        }
        break;
      }
      case 'check': {
        const cKey = checkMembershipKey(
          violation.recordSet,
          violation.recordId,
          violation.constraint
        );

        if (!beforeMembership.has(cKey)) {
          blocking.push(violation);
        } else if (violation.fields && violation.fields.length > 0) {
          const spec = plan.setsByName.get(violation.recordSet);
          const beforeRec = readRecord(
            getRecordSetVersion(
              storeForSet(spec, beforeDocRecords, beforeSessionRecords),
              violation.recordSet
            ),
            violation.recordId
          );
          const afterRec = readRecord(
            getRecordSetVersion(
              storeForSet(spec, finalDraftDoc, finalDraftSession),
              violation.recordSet
            ),
            violation.recordId
          );

          if (
            beforeRec &&
            afterRec &&
            violation.fields.some(
              (field) =>
                Object.hasOwn(beforeRec, field) !==
                  Object.hasOwn(afterRec, field) ||
                !jsonEqual(beforeRec[field], afterRec[field])
            )
          ) {
            blocking.push(violation);
          }
        }
        break;
      }
    }
  }

  if (blocking.length > 0) {
    const { lensGuard } = hooks;
    const finalViolations = lensGuard
      ? blocking.map((v) => redactBlockingViolationForLens(v, lensGuard))
      : blocking;

    throw new EditorRecordConstraintError(finalViolations);
  }
};
