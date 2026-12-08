import {
  canonicalEqual,
  clonePlainJson,
  type ExternalCausalVector,
  type ExternalEntityState,
  type ExternalInFlightPush,
  type ExternalMountPushRequest,
  type FieldOwnershipLedger,
  type InboundFieldRejection,
  isVectorDominatedOrEqual,
  mergeCausalVectors,
  type OutboundFieldOmission,
  pushRetiredExternalId,
  pushSeenVersion,
} from './external-mount-ledger';

export {
  createExternalEntityState,
  type CreateExternalEntityStateInput,
  createExternalMountTrigger,
  type CreateExternalMountTriggerOptions,
  createMemoryExternalMountStateStore,
  defineFieldOwnershipLedger,
  EXTERNAL_MOUNT_DEFAULT_MAX_OSCILLATIONS,
  EXTERNAL_MOUNT_MAX_SEEN_VERSIONS,
  EXTERNAL_MOUNT_ORIGIN_PREFIX,
  type ExternalCausalVector,
  type ExternalDeletePolicy,
  type ExternalEntityLifecycle,
  type ExternalEntityState,
  type ExternalInFlightPush,
  type ExternalMountAdapter,
  type ExternalMountEntity,
  type ExternalMountOutboxPayload,
  type ExternalMountPullResult,
  type ExternalMountPushRequest,
  type ExternalMountPushResult,
  type ExternalMountStatePutResult,
  type ExternalMountStateSnapshot,
  type ExternalMountStateStore,
  externalMountOrigin,
  externalMountTopic,
  type FieldAuthority,
  type FieldConflictPolicy,
  type FieldOwnershipLedger,
  type FieldOwnershipLedgerSpec,
  type FieldOwnershipRule,
  type InboundFieldRejection,
  type OutboundFieldOmission,
} from './external-mount-ledger';

const EXTERNAL_MOUNT_DEFAULT_IN_FLIGHT_TTL_MS = 30_000;

/** Structured field-level conflict surfaced under `'conflict'` policy or oscillation halt. */
export type ExternalFieldConflict = Readonly<{
  baseline: unknown;
  external: unknown;
  field: string;
  local: unknown;
  reason: 'concurrent-edit' | 'oscillation';
}>;

/** Input for `reconcileExternalInbound`. */
export type ReconcileExternalInboundInput = Readonly<{
  externalFields: Readonly<Record<string, unknown>>;
  externalId?: string;
  externalSeq?: number;
  externalVector?: ExternalCausalVector;
  externalVersion?: string;
  ledger: FieldOwnershipLedger;
  localFields: Readonly<Record<string, unknown>>;
  originIdempotencyKey?: string;
}>;

/** Discriminated result of `reconcileExternalInbound`. */
export type ReconcileExternalInboundResult =
  | Readonly<{
      kind: 'stale';
      reason: 'dominated-vector' | 'retired-external-id' | 'stale-seq';
      state: ExternalEntityState;
    }>
  | Readonly<{
      kind: 'tombstoned';
      state: ExternalEntityState;
    }>
  | Readonly<{
      deferredFields: readonly string[];
      echoedFields: readonly string[];
      kind: 'echo';
      reason: 'in-flight-echo' | 'no-field-delta' | 'seen-version';
      rejectedFields: readonly InboundFieldRejection[];
      state: ExternalEntityState;
    }>
  | Readonly<{
      conflicts: readonly ExternalFieldConflict[];
      deferredFields: readonly string[];
      echoedFields: readonly string[];
      inboundPatch: Readonly<Record<string, unknown>>;
      kind: 'applied' | 'conflict';
      overwrittenLocalFields: readonly string[];
      preservedLocalFields: readonly string[];
      rejectedFields: readonly InboundFieldRejection[];
      state: ExternalEntityState;
    }>;

/**
 * Pure deterministic inbound reconciler enforcing external ordering (`externalSeq`,
 * bounded `seenExternalVersions` ring, optional `externalVector`), single-in-flight
 * push echo/deferral, `FieldOwnershipLedger`, 3-way merge, and oscillation fencing.
 */
export const reconcileExternalInbound = (
  state: ExternalEntityState,
  input: ReconcileExternalInboundInput
): ReconcileExternalInboundResult => {
  if (state.lifecycle === 'deleted') {
    return Object.freeze({ kind: 'tombstoned', state });
  }

  if (
    input.externalId !== undefined &&
    state.retiredExternalIds.includes(input.externalId)
  ) {
    return Object.freeze({
      kind: 'stale',
      reason: 'retired-external-id',
      state,
    });
  }

  if (state.halted) {
    const filteredHalted = input.ledger.filterInbound(input.externalFields);
    const haltedConflicts: ExternalFieldConflict[] = Object.entries(
      filteredHalted.accepted
    ).map(([field, externalValue]) =>
      Object.freeze({
        baseline: clonePlainJson(state.baseline[field]),
        external: clonePlainJson(externalValue),
        field,
        local: clonePlainJson(input.localFields[field]),
        reason: 'oscillation' as const,
      })
    );

    return Object.freeze({
      conflicts: Object.freeze(haltedConflicts),
      deferredFields: Object.freeze([]),
      echoedFields: Object.freeze([]),
      inboundPatch: Object.freeze({}),
      kind: 'conflict',
      overwrittenLocalFields: Object.freeze([]),
      preservedLocalFields: Object.freeze([]),
      rejectedFields: filteredHalted.rejected,
      state,
    });
  }

  if (
    input.externalSeq !== undefined &&
    state.externalSeq !== null &&
    input.externalSeq <= state.externalSeq
  ) {
    return Object.freeze({
      kind: 'stale',
      reason: 'stale-seq',
      state,
    });
  }

  if (
    input.externalVector !== undefined &&
    state.externalVector !== null &&
    isVectorDominatedOrEqual(input.externalVector, state.externalVector)
  ) {
    return Object.freeze({
      kind: 'stale',
      reason: 'dominated-vector',
      state,
    });
  }

  if (
    input.externalVersion !== undefined &&
    state.seenExternalVersions.includes(input.externalVersion)
  ) {
    return Object.freeze({
      deferredFields: Object.freeze([]),
      echoedFields: Object.freeze([]),
      kind: 'echo',
      reason: 'seen-version',
      rejectedFields: Object.freeze([]),
      state,
    });
  }

  const filtered = input.ledger.filterInbound(input.externalFields);
  const nextBaseline: Record<string, unknown> = { ...state.baseline };
  const nextLastDirection: Record<string, 'external' | 'local'> = {
    ...state.lastDirection,
  };
  const nextOscillation: Record<string, number> = { ...state.oscillationCount };
  const nextConflicted = new Set<string>(state.conflictedFields);
  let nextHalted: boolean = state.halted;
  const inboundPatch: Record<string, unknown> = {};
  const conflicts: ExternalFieldConflict[] = [];
  const echoedFields: string[] = [];
  const deferredFields: string[] = [];
  const overwrittenLocalFields: string[] = [];
  const preservedLocalFields: string[] = [];

  const inFlight = state.inFlightPush;
  let boundExternalId = state.externalId;

  if (
    boundExternalId === null &&
    input.externalId &&
    (input.originIdempotencyKey === undefined ||
      inFlight === null ||
      input.originIdempotencyKey === inFlight.idempotencyKey)
  ) {
    boundExternalId = input.externalId;
  }

  for (const [field, externalValue] of Object.entries(filtered.accepted)) {
    const hasBase = Object.hasOwn(state.baseline, field);
    const baseValue = hasBase ? state.baseline[field] : undefined;
    const hasLocal = Object.hasOwn(input.localFields, field);
    const localValue = hasLocal ? input.localFields[field] : undefined;

    if (inFlight !== null && Object.hasOwn(inFlight.fields, field)) {
      if (canonicalEqual(externalValue, inFlight.fields[field])) {
        // Exact echo of our in-flight push: advance baseline without clobbering
        // any concurrent local edit or revert so subsequent pushes still detect it.
        nextBaseline[field] = clonePlainJson(externalValue);
        echoedFields.push(field);
      } else {
        // Server normalization or concurrent remote write on an in-flight field:
        // defer until `ackExternalPush` or `failExternalPush` settles the push.
        deferredFields.push(field);
      }
      continue;
    }

    const extUnchanged = hasBase && canonicalEqual(externalValue, baseValue);

    if (extUnchanged) continue;

    const localUnchanged =
      (hasBase && hasLocal && canonicalEqual(localValue, baseValue)) ||
      (!hasBase && !hasLocal);

    if (localUnchanged) {
      const prevDir = nextLastDirection[field];
      const nextCount =
        prevDir === 'local' ? (nextOscillation[field] ?? 0) + 1 : 0;

      if (nextCount >= input.ledger.maxOscillations) {
        nextOscillation[field] = nextCount;
        nextConflicted.add(field);
        nextHalted = true;
        conflicts.push(
          Object.freeze({
            baseline: clonePlainJson(baseValue),
            external: clonePlainJson(externalValue),
            field,
            local: clonePlainJson(localValue),
            reason: 'oscillation',
          })
        );
        continue;
      }

      inboundPatch[field] = clonePlainJson(externalValue);
      nextBaseline[field] = clonePlainJson(externalValue);
      nextLastDirection[field] = 'external';
      nextOscillation[field] = nextCount;
      nextConflicted.delete(field);
      continue;
    }

    // Both sides diverged from baseline: check convergent identical edit first.
    if (hasLocal && canonicalEqual(externalValue, localValue)) {
      nextBaseline[field] = clonePlainJson(externalValue);
      nextOscillation[field] = 0;
      nextConflicted.delete(field);
      continue;
    }

    const authority = input.ledger.authorityOf(field);

    if (authority === 'external') {
      inboundPatch[field] = clonePlainJson(externalValue);
      nextBaseline[field] = clonePlainJson(externalValue);
      nextLastDirection[field] = 'external';
      nextOscillation[field] = 0;
      nextConflicted.delete(field);
      overwrittenLocalFields.push(field);
      continue;
    }

    const policy = input.ledger.conflictPolicyOf(field);

    if (policy === 'external-wins') {
      inboundPatch[field] = clonePlainJson(externalValue);
      nextBaseline[field] = clonePlainJson(externalValue);
      nextLastDirection[field] = 'external';
      nextOscillation[field] = 0;
      nextConflicted.delete(field);
      overwrittenLocalFields.push(field);
    } else if (policy === 'local-wins') {
      nextConflicted.delete(field);
      preservedLocalFields.push(field);
    } else {
      nextConflicted.add(field);
      conflicts.push(
        Object.freeze({
          baseline: clonePlainJson(baseValue),
          external: clonePlainJson(externalValue),
          field,
          local: clonePlainJson(localValue),
          reason: 'concurrent-edit',
        })
      );
    }
  }

  const holdExternalMetadata =
    deferredFields.length > 0 || conflicts.length > 0;
  const nextExternalVersion = holdExternalMetadata
    ? state.externalVersion
    : (input.externalVersion ?? state.externalVersion);
  const nextSeenVersions = holdExternalMetadata
    ? state.seenExternalVersions
    : pushSeenVersion(state.seenExternalVersions, input.externalVersion);
  const nextExternalSeq = holdExternalMetadata
    ? state.externalSeq
    : (input.externalSeq ?? state.externalSeq);
  const nextVector = holdExternalMetadata
    ? state.externalVector
    : mergeCausalVectors(state.externalVector, input.externalVector);

  const nextState: ExternalEntityState = Object.freeze({
    ...state,
    baseline: Object.freeze(nextBaseline),
    conflictedFields: Object.freeze([...nextConflicted].sort()),
    externalId: boundExternalId,
    externalSeq: nextExternalSeq,
    externalVector: nextVector,
    externalVersion: nextExternalVersion,
    halted: nextHalted,
    lastDirection: Object.freeze(nextLastDirection),
    oscillationCount: Object.freeze(nextOscillation),
    revision: state.revision + 1,
    seenExternalVersions: nextSeenVersions,
  });

  const patchKeys = Object.keys(inboundPatch);

  if (conflicts.length > 0) {
    return Object.freeze({
      conflicts: Object.freeze(conflicts),
      deferredFields: Object.freeze(deferredFields),
      echoedFields: Object.freeze(echoedFields),
      inboundPatch: Object.freeze(inboundPatch),
      kind: 'conflict',
      overwrittenLocalFields: Object.freeze(overwrittenLocalFields),
      preservedLocalFields: Object.freeze(preservedLocalFields),
      rejectedFields: filtered.rejected,
      state: nextState,
    });
  }

  if (patchKeys.length === 0) {
    return Object.freeze({
      deferredFields: Object.freeze(deferredFields),
      echoedFields: Object.freeze(echoedFields),
      kind: 'echo',
      reason: echoedFields.length > 0 ? 'in-flight-echo' : 'no-field-delta',
      rejectedFields: filtered.rejected,
      state: nextState,
    });
  }

  return Object.freeze({
    conflicts: Object.freeze([]),
    deferredFields: Object.freeze(deferredFields),
    echoedFields: Object.freeze(echoedFields),
    inboundPatch: Object.freeze(inboundPatch),
    kind: 'applied',
    overwrittenLocalFields: Object.freeze(overwrittenLocalFields),
    preservedLocalFields: Object.freeze(preservedLocalFields),
    rejectedFields: filtered.rejected,
    state: nextState,
  });
};

/** Input for `planExternalOutbound`. */
export type PlanExternalOutboundInput = Readonly<{
  commitOrigin?: string;
  externalOrigin: string;
  idempotencyKey?: string;
  inFlightTtlMs?: number;
  ledger: FieldOwnershipLedger;
  localFields: Readonly<Record<string, unknown>>;
  localVersion?: number;
  now: number;
  /** Optional room/adapter namespace prefix preventing cross-room push key collisions. */
  scope?: string;
}>;

/** Discriminated result of `planExternalOutbound`. */
export type PlanExternalOutboundResult =
  | Readonly<{
      kind: 'suppressed';
      reason: 'self-origin';
      state: ExternalEntityState;
    }>
  | Readonly<{
      kind: 'coalesced';
      reason: 'in-flight';
      state: ExternalEntityState;
    }>
  | Readonly<{
      kind: 'noop';
      omittedFields: readonly OutboundFieldOmission[];
      state: ExternalEntityState;
    }>
  | Readonly<{
      kind: 'delete';
      externalId: string;
      expectedExternalVersion: string | null;
      idempotencyKey: string;
      incarnation: number;
      state: ExternalEntityState;
    }>
  | Readonly<{
      kind: 'push';
      omittedFields: readonly OutboundFieldOmission[];
      request: ExternalMountPushRequest;
      state: ExternalEntityState;
    }>;

/**
 * Pure deterministic outbound push planner enforcing self-origin echo fencing,
 * single-in-flight push coalescing, `'bidirectional'` ownership filtering, and
 * canonical delta comparison against `state.baseline`.
 */
export const planExternalOutbound = (
  state: ExternalEntityState,
  input: PlanExternalOutboundInput
): PlanExternalOutboundResult => {
  if (
    input.commitOrigin !== undefined &&
    input.commitOrigin === input.externalOrigin
  ) {
    return Object.freeze({
      kind: 'suppressed',
      reason: 'self-origin',
      state,
    });
  }

  if (state.halted) {
    return Object.freeze({
      kind: 'noop',
      omittedFields: Object.freeze([]),
      state,
    });
  }

  let reclaimedKey: string | null = null;

  if (state.inFlightPush !== null) {
    if (input.now < state.inFlightPush.expiresAt) {
      return Object.freeze({
        kind: 'coalesced',
        reason: 'in-flight',
        state,
      });
    }
    reclaimedKey = state.inFlightPush.idempotencyKey;
  }

  const scopePrefix = input.scope ? `${input.scope}:` : '';

  if (state.lifecycle === 'deleted') {
    if (
      state.deletedBy === 'local' &&
      state.externalId !== null &&
      !state.externalDeleteAcked
    ) {
      const nextLocalVersion = input.localVersion ?? state.localVersion + 1;
      const idempotencyKey =
        input.idempotencyKey ??
        state.pendingDeleteKey ??
        `${scopePrefix}del:${state.entityId}:${state.incarnation}:${nextLocalVersion}`;

      return Object.freeze({
        expectedExternalVersion: state.externalVersion,
        externalId: state.externalId,
        idempotencyKey,
        incarnation: state.incarnation,
        kind: 'delete',
        state: Object.freeze({
          ...state,
          inFlightPush: null,
          localVersion: Math.max(state.localVersion, nextLocalVersion),
          pendingDeleteKey: idempotencyKey,
          revision: state.revision + 1,
        }),
      });
    }

    return Object.freeze({
      kind: 'noop',
      omittedFields: Object.freeze([]),
      state,
    });
  }

  const filtered = input.ledger.filterOutbound(input.localFields);
  const conflictedSet = new Set(state.conflictedFields);
  const patch: Record<string, unknown> = {};
  const nextLocalFieldVersions: Record<string, number> = {
    ...state.localFieldVersions,
  };
  const pushedFieldVersions: Record<string, number> = {};
  const nextLastDirection: Record<string, 'external' | 'local'> = {
    ...state.lastDirection,
  };
  const nextOscillation: Record<string, number> = { ...state.oscillationCount };
  let nextHalted = false;

  for (const [field, localValue] of Object.entries(filtered.accepted)) {
    if (conflictedSet.has(field)) continue;
    const hasBase = Object.hasOwn(state.baseline, field);
    const baseValue = hasBase ? state.baseline[field] : undefined;

    if (hasBase && canonicalEqual(localValue, baseValue)) continue;

    const prevDir = nextLastDirection[field];
    const nextCount =
      prevDir === 'external'
        ? (nextOscillation[field] ?? 0) + 1
        : (nextOscillation[field] ?? 0);

    if (nextCount >= input.ledger.maxOscillations) {
      nextOscillation[field] = nextCount;
      nextHalted = true;
      continue;
    }

    const nextFieldVer = (nextLocalFieldVersions[field] ?? 0) + 1;

    nextLocalFieldVersions[field] = nextFieldVer;
    pushedFieldVersions[field] = nextFieldVer;
    patch[field] = clonePlainJson(localValue);
    nextOscillation[field] = nextCount;
    nextLastDirection[field] = 'local';
  }

  if (nextHalted) {
    return Object.freeze({
      kind: 'noop',
      omittedFields: filtered.omitted,
      state: Object.freeze({
        ...state,
        halted: true,
        inFlightPush: null,
        oscillationCount: Object.freeze(nextOscillation),
        revision: state.revision + 1,
      }),
    });
  }

  if (Object.keys(patch).length === 0) {
    return Object.freeze({
      kind: 'noop',
      omittedFields: filtered.omitted,
      state:
        reclaimedKey === null
          ? state
          : Object.freeze({
              ...state,
              inFlightPush: null,
              pendingIdempotencyKey: null,
              revision: state.revision + 1,
            }),
    });
  }

  const nextLocalVersion = input.localVersion ?? state.localVersion + 1;
  const idempotencyKey =
    input.idempotencyKey ??
    reclaimedKey ??
    state.pendingIdempotencyKey ??
    `${scopePrefix}push:${state.entityId}:${state.incarnation}:${nextLocalVersion}`;
  const inFlightTtlMs =
    input.inFlightTtlMs ?? EXTERNAL_MOUNT_DEFAULT_IN_FLIGHT_TTL_MS;
  const frozenPatch = Object.freeze(patch);
  const inFlightPush: ExternalInFlightPush = Object.freeze({
    expectedExternalVersion: state.externalVersion,
    expiresAt: input.now + inFlightTtlMs,
    fields: frozenPatch,
    fieldVersions: Object.freeze(pushedFieldVersions),
    idempotencyKey,
    pushedAt: input.now,
  });

  const nextState: ExternalEntityState = Object.freeze({
    ...state,
    inFlightPush,
    lastDirection: Object.freeze(nextLastDirection),
    localFieldVersions: Object.freeze(nextLocalFieldVersions),
    localVersion: Math.max(state.localVersion, nextLocalVersion),
    oscillationCount: Object.freeze(nextOscillation),
    pendingIdempotencyKey: idempotencyKey,
    revision: state.revision + 1,
  });

  return Object.freeze({
    kind: 'push',
    omittedFields: filtered.omitted,
    request: Object.freeze({
      entityId: state.entityId,
      expectedExternalVersion: state.externalVersion,
      externalId: state.externalId,
      idempotencyKey,
      incarnation: state.incarnation,
      patch: frozenPatch,
    }),
    state: nextState,
  });
};

/** Input for `ackExternalPush`. */
export type AckExternalPushInput = Readonly<{
  canonicalFields?: Readonly<Record<string, unknown>>;
  externalId?: string;
  externalSeq?: number;
  externalVector?: ExternalCausalVector;
  externalVersion?: string;
  idempotencyKey: string;
  ledger?: FieldOwnershipLedger;
  localFields?: Readonly<Record<string, unknown>>;
}>;

/** Result of `ackExternalPush`. */
export type AckExternalPushResult = Readonly<{
  applied: boolean;
  hasRemainingDirtyFields: boolean;
  serverPatch: Readonly<Record<string, unknown>>;
  state: ExternalEntityState;
}>;

/**
 * Settles an in-flight push, advancing `baseline` strictly for the pushed fields
 * (using server-canonicalized values when returned) and detecting whether any
 * concurrent local edits landed while the push was in flight.
 */
export const ackExternalPush = (
  state: ExternalEntityState,
  input: AckExternalPushInput
): AckExternalPushResult => {
  const inFlight = state.inFlightPush;

  if (inFlight === null || inFlight.idempotencyKey !== input.idempotencyKey) {
    return Object.freeze({
      applied: false,
      hasRemainingDirtyFields: false,
      serverPatch: Object.freeze({}),
      state,
    });
  }

  const isOlderSeqResponse =
    input.externalSeq !== undefined &&
    state.externalSeq !== null &&
    input.externalSeq < state.externalSeq;
  const nextBaseline: Record<string, unknown> = { ...state.baseline };
  const serverPatch: Record<string, unknown> = {};

  for (const [field, pushedValue] of Object.entries(inFlight.fields)) {
    const hasCanonical =
      !isOlderSeqResponse &&
      input.canonicalFields !== undefined &&
      Object.hasOwn(input.canonicalFields, field) &&
      input.canonicalFields[field] !== undefined;
    const settledValue = hasCanonical
      ? input.canonicalFields?.[field]
      : pushedValue;

    if (!isOlderSeqResponse || !Object.hasOwn(state.baseline, field)) {
      nextBaseline[field] = clonePlainJson(settledValue);
    }

    if (hasCanonical && !canonicalEqual(settledValue, pushedValue)) {
      const localUnchangedSincePush =
        input.localFields === undefined ||
        canonicalEqual(input.localFields[field], pushedValue);

      if (localUnchangedSincePush) {
        serverPatch[field] = clonePlainJson(settledValue);
      }
    }
  }

  if (!isOlderSeqResponse && input.canonicalFields && input.ledger) {
    const filteredServer = input.ledger.filterInbound(input.canonicalFields);

    for (const [field, value] of Object.entries(filteredServer.accepted)) {
      if (Object.hasOwn(inFlight.fields, field)) continue;
      if (canonicalEqual(value, nextBaseline[field])) continue;

      const authority = input.ledger.authorityOf(field);
      const hasLocal =
        input.localFields !== undefined &&
        Object.hasOwn(input.localFields, field);
      const localUnchanged =
        !hasLocal ||
        (Object.hasOwn(state.baseline, field) &&
          canonicalEqual(input.localFields?.[field], state.baseline[field]));

      if (authority === 'external' || localUnchanged) {
        nextBaseline[field] = clonePlainJson(value);
        serverPatch[field] = clonePlainJson(value);
      }
    }
  }

  const nextExternalSeq =
    input.externalSeq === undefined
      ? state.externalSeq
      : state.externalSeq === null || input.externalSeq > state.externalSeq
        ? input.externalSeq
        : state.externalSeq;
  const nextExternalVersion = isOlderSeqResponse
    ? state.externalVersion
    : (input.externalVersion ?? state.externalVersion);
  const nextState: ExternalEntityState = Object.freeze({
    ...state,
    baseline: Object.freeze(nextBaseline),
    externalId: input.externalId ?? state.externalId,
    externalSeq: nextExternalSeq,
    externalVector: mergeCausalVectors(
      state.externalVector,
      input.externalVector
    ),
    externalVersion: nextExternalVersion,
    inFlightPush: null,
    pendingIdempotencyKey: null,
    revision: state.revision + 1,
    seenExternalVersions: pushSeenVersion(
      state.seenExternalVersions,
      input.externalVersion
    ),
  });

  let hasRemainingDirtyFields = false;

  if (input.localFields && input.ledger) {
    const outbound = input.ledger.filterOutbound(input.localFields);

    for (const [field, localValue] of Object.entries(outbound.accepted)) {
      const baseValue = nextBaseline[field];

      if (
        !Object.hasOwn(nextBaseline, field) ||
        !canonicalEqual(localValue, baseValue)
      ) {
        hasRemainingDirtyFields = true;
        break;
      }
    }
  }

  return Object.freeze({
    applied: true,
    hasRemainingDirtyFields,
    serverPatch: Object.freeze(serverPatch),
    state: nextState,
  });
};

/** Clears an unresolved `inFlightPush` without advancing `baseline` so retry or newer edits push cleanly. */
export const failExternalPush = (
  state: ExternalEntityState,
  input: Readonly<{ idempotencyKey: string }>
): Readonly<{ cleared: boolean; state: ExternalEntityState }> => {
  if (
    state.inFlightPush === null ||
    state.inFlightPush.idempotencyKey !== input.idempotencyKey
  ) {
    return Object.freeze({ cleared: false, state });
  }

  return Object.freeze({
    cleared: true,
    state: Object.freeze({
      ...state,
      inFlightPush: null,
      revision: state.revision + 1,
    }),
  });
};

/** Marks a federated entity as locally deleted, preserving its tombstone so stale webhooks cannot resurrect it. */
export const markExternalLocalDelete = (
  state: ExternalEntityState,
  input: Readonly<{ now: number }>
): ExternalEntityState =>
  Object.freeze({
    ...state,
    deletedAt: input.now,
    deletedBy: 'local',
    inFlightPush: null,
    lifecycle: 'deleted',
    revision: state.revision + 1,
  });

/** Outcome of applying an external delete against `FieldOwnershipLedger.deletePolicy`. */
export type ReconcileExternalDeleteResult = Readonly<{
  action:
    | 'conflict'
    | 'delete-local'
    | 'detach-local'
    | 'noop'
    | 'preserve-local';
  state: ExternalEntityState;
}>;

/** Reconciles an upstream external deletion according to `ledger.deletePolicy`. */
export const reconcileExternalDelete = (
  state: ExternalEntityState,
  input: Readonly<{
    ledger: FieldOwnershipLedger;
    localFields: Readonly<Record<string, unknown>>;
    now: number;
  }>
): ReconcileExternalDeleteResult => {
  if (state.lifecycle === 'deleted') {
    return Object.freeze({ action: 'noop', state });
  }

  const { deletePolicy } = input.ledger;
  const retiredExternalIds = pushRetiredExternalId(
    state.retiredExternalIds,
    state.externalId
  );

  if (deletePolicy === 'local-wins') {
    return Object.freeze({
      action: 'preserve-local',
      state: Object.freeze({
        ...state,
        baseline: Object.freeze({}),
        conflictedFields: Object.freeze([]),
        externalId: null,
        externalSeq: null,
        externalVersion: null,
        incarnation: state.incarnation + 1,
        inFlightPush: null,
        pendingIdempotencyKey: null,
        retiredExternalIds,
        revision: state.revision + 1,
      }),
    });
  }

  if (deletePolicy === 'detach-local') {
    return Object.freeze({
      action: 'detach-local',
      state: Object.freeze({
        ...state,
        deletedAt: input.now,
        deletedBy: 'external',
        externalId: null,
        inFlightPush: null,
        lifecycle: 'deleted',
        pendingIdempotencyKey: null,
        retiredExternalIds,
        revision: state.revision + 1,
      }),
    });
  }

  if (deletePolicy === 'conflict') {
    const hasLocalOnlyData = Object.entries(input.localFields).some(
      ([field, value]) =>
        value !== undefined &&
        value !== null &&
        value !== '' &&
        input.ledger.authorityOf(field) === 'local'
    );
    const hasDirtyBidirectional = Object.entries(
      input.ledger.filterOutbound(input.localFields).accepted
    ).some(
      ([field, value]) =>
        !Object.hasOwn(state.baseline, field) ||
        !canonicalEqual(value, state.baseline[field])
    );

    if (hasLocalOnlyData || hasDirtyBidirectional) {
      return Object.freeze({ action: 'conflict', state });
    }
  }

  return Object.freeze({
    action: 'delete-local',
    state: Object.freeze({
      ...state,
      deletedAt: input.now,
      deletedBy: 'external',
      inFlightPush: null,
      lifecycle: 'deleted',
      pendingIdempotencyKey: null,
      retiredExternalIds,
      revision: state.revision + 1,
    }),
  });
};
