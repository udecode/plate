import { canonicalJsonString } from '../../core/canonical-digest';
import {
  defineTrigger,
  type EditorTriggerContext,
  type OutboxIntentDraft,
  type TriggerDefinition,
} from '../../core/trigger';

/** Prefix stamped on `commitOrigin` for inbound writes originating from an external mount. */
export const EXTERNAL_MOUNT_ORIGIN_PREFIX = 'mount:';

/** Maximum bounded FIFO history of opaque external version tokens retained per entity. */
export const EXTERNAL_MOUNT_MAX_SEEN_VERSIONS = 32;

/** Default per-field oscillation ceiling before halting ping-pong cycles with a conflict. */
export const EXTERNAL_MOUNT_DEFAULT_MAX_OSCILLATIONS = 8;

const EXTERNAL_MOUNT_MAX_RETIRED_IDS = 16;

const ADAPTER_ID_PATTERN = /^[A-Za-z0-9._:/-]{1,64}$/;

/** Validates a neutral mount adapter identifier and returns its canonical `commitOrigin` string (`mount:<id>`). */
export const externalMountOrigin = (adapterId: string): string => {
  if (typeof adapterId !== 'string' || !ADAPTER_ID_PATTERN.test(adapterId)) {
    throw new TypeError(
      'External mount adapter id must be 1 to 64 characters matching [A-Za-z0-9._:/-].'
    );
  }

  return `${EXTERNAL_MOUNT_ORIGIN_PREFIX}${adapterId}`;
};

/** Validates a neutral mount adapter identifier and returns its canonical outbox topic (`mount:<id>`). */
export const externalMountTopic = (adapterId: string): string =>
  externalMountOrigin(adapterId);

/** Authority governing inbound pulls and outbound pushes for one entity field. */
export type FieldAuthority = 'bidirectional' | 'external' | 'local';

/** Conflict resolution strategy for concurrent edits on `'bidirectional'` fields. */
export type FieldConflictPolicy = 'conflict' | 'external-wins' | 'local-wins';

/** Disposition applied when an entity is deleted in the external system. */
export type ExternalDeletePolicy =
  | 'conflict'
  | 'detach-local'
  | 'external-wins'
  | 'local-wins';

/** Per-field ownership rule stored inside a `FieldOwnershipLedger`. */
export type FieldOwnershipRule = Readonly<{
  authority: FieldAuthority;
  conflictPolicy?: FieldConflictPolicy;
}>;

/** Input specification for `defineFieldOwnershipLedger`. */
export type FieldOwnershipLedgerSpec = Readonly<{
  /** Authority for fields omitted from `fields` (fail-closed `'local'` only). */
  defaultAuthority?: 'local';
  /** Conflict policy for `'bidirectional'` fields without an explicit policy (default `'conflict'`). */
  defaultConflictPolicy?: FieldConflictPolicy;
  /** Policy when an external pull reports a deleted entity (default `'conflict'`). */
  deletePolicy?: ExternalDeletePolicy;
  /** Explicit per-field authority rules. */
  fields: Readonly<Record<string, FieldAuthority | FieldOwnershipRule>>;
  /** Per-field cross-mount alternation ceiling before raising an `'oscillation'` conflict (default `8`). */
  maxOscillations?: number;
}>;

/** Rejected inbound field reason. */
export type InboundFieldRejection = Readonly<{
  field: string;
  reason: 'local-only';
}>;

/** Omitted outbound field reason. */
export type OutboundFieldOmission = Readonly<{
  field: string;
  reason: 'external-only' | 'local-only';
}>;

/** Pure immutable field-level ownership ledger governing two-way federation. */
export type FieldOwnershipLedger = Readonly<{
  authorityOf: (field: string) => FieldAuthority;
  conflictPolicyOf: (field: string) => FieldConflictPolicy;
  defaultAuthority: FieldAuthority;
  defaultConflictPolicy: FieldConflictPolicy;
  deletePolicy: ExternalDeletePolicy;
  fields: Readonly<Record<string, FieldOwnershipRule>>;
  filterInbound: (patch: Readonly<Record<string, unknown>>) => Readonly<{
    accepted: Readonly<Record<string, unknown>>;
    rejected: readonly InboundFieldRejection[];
  }>;
  filterOutbound: (patch: Readonly<Record<string, unknown>>) => Readonly<{
    accepted: Readonly<Record<string, unknown>>;
    omitted: readonly OutboundFieldOmission[];
  }>;
  maxOscillations: number;
}>;

const VALID_AUTHORITIES = new Set<FieldAuthority>([
  'bidirectional',
  'external',
  'local',
]);
const VALID_CONFLICT_POLICIES = new Set<FieldConflictPolicy>([
  'conflict',
  'external-wins',
  'local-wins',
]);
const VALID_DELETE_POLICIES = new Set<ExternalDeletePolicy>([
  'conflict',
  'detach-local',
  'external-wins',
  'local-wins',
]);

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;

  return proto === Object.prototype || proto === null;
};

export const canonicalEqual = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (left === undefined || right === undefined) return false;

  return canonicalJsonString(left) === canonicalJsonString(right);
};

export const clonePlainJson = <T>(value: T): T =>
  value === undefined ? value : (JSON.parse(canonicalJsonString(value)) as T);

const cloneFieldRecord = (
  record: Readonly<Record<string, unknown>>
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) {
      out[key] = clonePlainJson(value);
    }
  }

  return out;
};

/**
 * Defines a fail-closed immutable `FieldOwnershipLedger` declaring which
 * entity fields flow inbound, outbound, or bidirectionally across an external mount.
 */
export const defineFieldOwnershipLedger = (
  spec: FieldOwnershipLedgerSpec
): FieldOwnershipLedger => {
  if (!isPlainRecord(spec) || !isPlainRecord(spec.fields)) {
    throw new TypeError(
      'defineFieldOwnershipLedger expects a plain spec with a fields record.'
    );
  }

  const defaultAuthority = spec.defaultAuthority ?? 'local';
  const defaultConflictPolicy = spec.defaultConflictPolicy ?? 'conflict';
  const deletePolicy = spec.deletePolicy ?? 'conflict';
  const maxOscillations =
    spec.maxOscillations ?? EXTERNAL_MOUNT_DEFAULT_MAX_OSCILLATIONS;

  if (defaultAuthority !== 'local') {
    throw new TypeError(
      `Invalid defaultAuthority "${String(defaultAuthority)}": undeclared fields must stay fail-closed ("local").`
    );
  }
  if (!VALID_CONFLICT_POLICIES.has(defaultConflictPolicy)) {
    throw new TypeError(
      `Invalid defaultConflictPolicy "${String(defaultConflictPolicy)}".`
    );
  }
  if (!VALID_DELETE_POLICIES.has(deletePolicy)) {
    throw new TypeError(`Invalid deletePolicy "${String(deletePolicy)}".`);
  }
  if (
    typeof maxOscillations !== 'number' ||
    !Number.isSafeInteger(maxOscillations) ||
    maxOscillations < 1 ||
    maxOscillations > 1000
  ) {
    throw new RangeError(
      'FieldOwnershipLedger maxOscillations must be an integer between 1 and 1000.'
    );
  }

  const normalizedFields: Record<string, FieldOwnershipRule> = {};

  for (const [field, entry] of Object.entries(spec.fields)) {
    if (typeof entry === 'string') {
      if (!VALID_AUTHORITIES.has(entry)) {
        throw new TypeError(
          `Invalid field authority "${String(entry)}" for "${field}".`
        );
      }
      normalizedFields[field] = Object.freeze({ authority: entry });
      continue;
    }

    if (!isPlainRecord(entry) || !VALID_AUTHORITIES.has(entry.authority)) {
      throw new TypeError(`Invalid ownership rule for field "${field}".`);
    }
    const { authority, conflictPolicy } = entry;

    if (
      conflictPolicy !== undefined &&
      !VALID_CONFLICT_POLICIES.has(conflictPolicy)
    ) {
      throw new TypeError(
        `Invalid conflictPolicy "${String(conflictPolicy)}" for field "${field}".`
      );
    }

    normalizedFields[field] = Object.freeze({
      authority,
      ...(conflictPolicy === undefined ? {} : { conflictPolicy }),
    });
  }

  const frozenFields = Object.freeze(normalizedFields);

  const authorityOf = (field: string): FieldAuthority =>
    Object.hasOwn(frozenFields, field)
      ? frozenFields[field].authority
      : defaultAuthority;

  const conflictPolicyOf = (field: string): FieldConflictPolicy => {
    if (Object.hasOwn(frozenFields, field)) {
      const { conflictPolicy } = frozenFields[field];

      if (conflictPolicy !== undefined) return conflictPolicy;
    }

    return defaultConflictPolicy;
  };

  const filterInbound = (patch: Readonly<Record<string, unknown>>) => {
    const accepted: Record<string, unknown> = {};
    const rejected: InboundFieldRejection[] = [];

    for (const [field, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      const authority = authorityOf(field);

      if (authority === 'local') {
        rejected.push(Object.freeze({ field, reason: 'local-only' }));
      } else {
        accepted[field] = clonePlainJson(value);
      }
    }

    return Object.freeze({
      accepted: Object.freeze(accepted),
      rejected: Object.freeze(rejected),
    });
  };

  const filterOutbound = (patch: Readonly<Record<string, unknown>>) => {
    const accepted: Record<string, unknown> = {};
    const omitted: OutboundFieldOmission[] = [];

    for (const [field, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      const authority = authorityOf(field);

      if (authority === 'bidirectional') {
        accepted[field] = clonePlainJson(value);
      } else {
        omitted.push(
          Object.freeze({
            field,
            reason: authority === 'external' ? 'external-only' : 'local-only',
          })
        );
      }
    }

    return Object.freeze({
      accepted: Object.freeze(accepted),
      omitted: Object.freeze(omitted),
    });
  };

  return Object.freeze({
    authorityOf,
    conflictPolicyOf,
    defaultAuthority,
    defaultConflictPolicy,
    deletePolicy,
    fields: frozenFields,
    filterInbound,
    filterOutbound,
    maxOscillations,
  });
};

/** Durable lifecycle state of a federated entity (tombstoned rows never resurrect on stale webhooks). */
export type ExternalEntityLifecycle = 'active' | 'deleted';

/** Causal version vector exchanged by peer CRDT / federated mounts. */
export type ExternalCausalVector = Readonly<Record<string, number>>;

/** Single unresolved outbound push in flight for one entity. */
export type ExternalInFlightPush = Readonly<{
  expectedExternalVersion: string | null;
  expiresAt: number;
  fields: Readonly<Record<string, unknown>>;
  fieldVersions: Readonly<Record<string, number>>;
  idempotencyKey: string;
  pushedAt: number;
}>;

/** Serializable per-entity echo-guard and 3-way reconciliation state. */
export type ExternalEntityState = Readonly<{
  baseline: Readonly<Record<string, unknown>>;
  conflictedFields: readonly string[];
  deletedAt: number | null;
  deletedBy: 'external' | 'local' | null;
  entityId: string;
  externalDeleteAcked: boolean;
  externalId: string | null;
  externalSeq: number | null;
  externalVector: ExternalCausalVector | null;
  externalVersion: string | null;
  halted: boolean;
  incarnation: number;
  inFlightPush: ExternalInFlightPush | null;
  lastDirection: Readonly<Record<string, 'external' | 'local'>>;
  lifecycle: ExternalEntityLifecycle;
  localFieldVersions: Readonly<Record<string, number>>;
  localVersion: number;
  oscillationCount: Readonly<Record<string, number>>;
  pendingDeleteKey: string | null;
  pendingIdempotencyKey: string | null;
  retiredExternalIds: readonly string[];
  revision: number;
  seenExternalVersions: readonly string[];
}>;

/** Input for creating an initial `ExternalEntityState`. */
export type CreateExternalEntityStateInput = Readonly<{
  baseline?: Readonly<Record<string, unknown>>;
  entityId: string;
  externalId?: string | null;
  externalSeq?: number | null;
  externalVector?: ExternalCausalVector | null;
  externalVersion?: string | null;
  incarnation?: number;
  localVersion?: number;
}>;

export const pushSeenVersion = (
  seen: readonly string[],
  version: string | null | undefined
): readonly string[] => {
  if (!version) return seen;
  if (seen.includes(version)) return seen;
  const next = [...seen, version];

  if (next.length > EXTERNAL_MOUNT_MAX_SEEN_VERSIONS) {
    next.splice(0, next.length - EXTERNAL_MOUNT_MAX_SEEN_VERSIONS);
  }

  return Object.freeze(next);
};

export const isVectorDominatedOrEqual = (
  incoming: ExternalCausalVector,
  current: ExternalCausalVector
): boolean => {
  for (const [peer, seq] of Object.entries(incoming)) {
    const known = current[peer] ?? 0;

    if (seq > known) return false;
  }

  return true;
};

export const mergeCausalVectors = (
  current: ExternalCausalVector | null,
  incoming: ExternalCausalVector | undefined
): ExternalCausalVector | null => {
  if (!incoming) return current;
  const merged: Record<string, number> = { ...current };

  for (const [peer, seq] of Object.entries(incoming)) {
    merged[peer] = Math.max(merged[peer] ?? 0, seq);
  }

  return Object.freeze(merged);
};

export const pushRetiredExternalId = (
  retired: readonly string[],
  externalId: string | null | undefined
): readonly string[] => {
  if (!externalId) return retired;
  if (retired.includes(externalId)) return retired;
  const next = [...retired, externalId];

  if (next.length > EXTERNAL_MOUNT_MAX_RETIRED_IDS) {
    next.splice(0, next.length - EXTERNAL_MOUNT_MAX_RETIRED_IDS);
  }

  return Object.freeze(next);
};

/** Constructs a fresh immutable `ExternalEntityState` for a newly mounted entity. */
export const createExternalEntityState = (
  input: CreateExternalEntityStateInput
): ExternalEntityState => {
  if (typeof input.entityId !== 'string' || input.entityId.length === 0) {
    throw new TypeError('ExternalEntityState requires a non-empty entityId.');
  }
  const incarnation = input.incarnation ?? 1;
  const localVersion = input.localVersion ?? 0;

  if (!Number.isSafeInteger(incarnation) || incarnation < 1) {
    throw new RangeError('ExternalEntityState incarnation must be >= 1.');
  }
  if (!Number.isSafeInteger(localVersion) || localVersion < 0) {
    throw new RangeError('ExternalEntityState localVersion must be >= 0.');
  }

  const externalVersion = input.externalVersion ?? null;

  return Object.freeze({
    baseline: Object.freeze(cloneFieldRecord(input.baseline ?? {})),
    conflictedFields: Object.freeze([]),
    deletedAt: null,
    deletedBy: null,
    entityId: input.entityId,
    externalDeleteAcked: false,
    externalId: input.externalId ?? null,
    externalSeq: input.externalSeq ?? null,
    externalVector: input.externalVector
      ? Object.freeze({ ...input.externalVector })
      : null,
    externalVersion,
    halted: false,
    incarnation,
    inFlightPush: null,
    lastDirection: Object.freeze({}),
    lifecycle: 'active',
    localFieldVersions: Object.freeze({}),
    localVersion,
    oscillationCount: Object.freeze({}),
    pendingDeleteKey: null,
    pendingIdempotencyKey: null,
    retiredExternalIds: Object.freeze([]),
    revision: 0,
    seenExternalVersions: pushSeenVersion([], externalVersion),
  });
};

/** Conditional outbound write request sent to an `ExternalMountAdapter`. */
export type ExternalMountPushRequest = Readonly<{
  entityId: string;
  expectedExternalVersion: string | null;
  externalId: string | null;
  idempotencyKey: string;
  incarnation: number;
  patch: Readonly<Record<string, unknown>>;
}>;

/** Neutral external entity payload returned by an `ExternalMountAdapter`. */
export type ExternalMountEntity = Readonly<{
  clientEntityId?: string;
  entityId: string;
  externalId: string;
  externalSeq?: number;
  externalVector?: ExternalCausalVector;
  externalVersion?: string;
  fields: Readonly<Record<string, unknown>>;
  originIdempotencyKey?: string;
}>;

/** Paginated inbound pull response returned by an `ExternalMountAdapter`. */
export type ExternalMountPullResult = Readonly<{
  cursor: string | null;
  deletes?: readonly string[];
  /** True only when `deletes` represents a complete deletion feed for the cursor window. */
  deletesComplete?: boolean;
  entities: readonly ExternalMountEntity[];
  hasMore?: boolean;
}>;

/** Discriminated outbound push response returned by an `ExternalMountAdapter`. */
export type ExternalMountPushResult =
  | Readonly<{
      externalId?: string;
      externalSeq?: number;
      externalVector?: ExternalCausalVector;
      externalVersion?: string;
      ok: true;
      serverFields?: Readonly<Record<string, unknown>>;
    }>
  | Readonly<{
      error: string;
      fatal?: boolean;
      ok: false;
      /** When `true` (e.g. HTTP 429), reschedules via `nackOutbox({ countAttempt: false })`. */
      rateLimited?: boolean;
      retryAfterMs?: number;
    }>;

/** Pure runtime-neutral port implemented by external SaaS or SQL connectors. */
export type ExternalMountAdapter = Readonly<{
  deleteExternal?: (
    input: Readonly<{
      entityId: string;
      expectedExternalVersion: string | null;
      externalId: string;
      idempotencyKey: string;
    }>
  ) => Promise<
    | Readonly<{ ok: true }>
    | Readonly<{
        error: string;
        fatal?: boolean;
        ok: false;
        rateLimited?: boolean;
        retryAfterMs?: number;
      }>
  >;
  /** Authoritative point-fetch used when `ordering === 'unordered'` to prevent stale-webhook regressions. */
  fetchEntity?: (externalId: string) => Promise<ExternalMountEntity | null>;
  id: string;
  /** Declares whether inbound notifications are strictly ordered or may arrive out of order (default `'ordered'`). */
  ordering?: 'ordered' | 'unordered';
  pull: (
    input: Readonly<{ cursor: string | null; limit?: number }>
  ) => Promise<ExternalMountPullResult>;
  push?: (
    request: ExternalMountPushRequest
  ) => Promise<ExternalMountPushResult>;
}>;

/** CAS outcome of `ExternalMountStateStore.putEntity`. */
export type ExternalMountStatePutResult =
  | Readonly<{ ok: true; state: ExternalEntityState }>
  | Readonly<{
      actual: ExternalEntityState | null;
      ok: false;
      reason: 'conflict';
    }>;

/** Serializable snapshot of an `ExternalMountStateStore`. */
export type ExternalMountStateSnapshot = Readonly<{
  cursor: string | null;
  entities: readonly ExternalEntityState[];
}>;

/** Runtime-neutral CAS-fenced store for per-entity federation state and pull cursors. */
export type ExternalMountStateStore = Readonly<{
  deleteEntity: (entityId: string) => Promise<boolean>;
  exportSnapshot?: () => Promise<ExternalMountStateSnapshot>;
  getCursor: () => Promise<string | null>;
  getEntity: (entityId: string) => Promise<ExternalEntityState | null>;
  getEntityByExternalId: (
    externalId: string
  ) => Promise<ExternalEntityState | null>;
  importSnapshot?: (snapshot: ExternalMountStateSnapshot) => Promise<void>;
  listEntities: () => Promise<readonly ExternalEntityState[]>;
  putEntity: (
    state: ExternalEntityState,
    expectedRevision?: number | null
  ) => Promise<ExternalMountStatePutResult>;
  setCursor: (cursor: string | null) => Promise<void>;
}>;

/** Creates an in-memory CAS-fenced `ExternalMountStateStore` with JSON snapshot export/import. */
export const createMemoryExternalMountStateStore =
  (): ExternalMountStateStore => {
    let cursor: string | null = null;
    const byEntityId = new Map<string, ExternalEntityState>();
    const externalIndex = new Map<string, string>();

    const cloneState = (state: ExternalEntityState): ExternalEntityState =>
      Object.freeze(clonePlainJson(state));

    return {
      deleteEntity: (entityId) => {
        const existing = byEntityId.get(entityId);

        if (!existing) return Promise.resolve(false);
        byEntityId.delete(entityId);
        if (
          existing.externalId !== null &&
          externalIndex.get(existing.externalId) === entityId
        ) {
          externalIndex.delete(existing.externalId);
        }

        return Promise.resolve(true);
      },
      exportSnapshot: () =>
        Promise.resolve(
          Object.freeze({
            cursor,
            entities: Object.freeze(
              [...byEntityId.values()]
                .sort((a, b) =>
                  a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0
                )
                .map(cloneState)
            ),
          })
        ),
      getCursor: () => Promise.resolve(cursor),
      getEntity: (entityId) => {
        const found = byEntityId.get(entityId);

        return Promise.resolve(found ? cloneState(found) : null);
      },
      getEntityByExternalId: (externalId) => {
        const entityId = externalIndex.get(externalId);

        if (entityId === undefined) return Promise.resolve(null);
        const found = byEntityId.get(entityId);

        return Promise.resolve(found ? cloneState(found) : null);
      },
      importSnapshot: (snapshot) => {
        ({ cursor } = snapshot);
        byEntityId.clear();
        externalIndex.clear();
        for (const entity of snapshot.entities) {
          const cloned = cloneState(entity);

          byEntityId.set(cloned.entityId, cloned);
          if (cloned.externalId !== null) {
            externalIndex.set(cloned.externalId, cloned.entityId);
          }
        }

        return Promise.resolve();
      },
      listEntities: () =>
        Promise.resolve(
          Object.freeze(
            [...byEntityId.values()]
              .sort((a, b) =>
                a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0
              )
              .map(cloneState)
          )
        ),
      putEntity: (state, expectedRevision) => {
        const existing = byEntityId.get(state.entityId) ?? null;

        if (expectedRevision !== undefined) {
          if (expectedRevision === null) {
            if (existing !== null) {
              return Promise.resolve(
                Object.freeze({
                  actual: cloneState(existing),
                  ok: false,
                  reason: 'conflict' as const,
                })
              );
            }
          } else if (
            existing === null ||
            existing.revision !== expectedRevision ||
            existing.incarnation !== state.incarnation
          ) {
            return Promise.resolve(
              Object.freeze({
                actual: existing ? cloneState(existing) : null,
                ok: false,
                reason: 'conflict' as const,
              })
            );
          }
        }

        if (
          existing &&
          existing.externalId !== null &&
          existing.externalId !== state.externalId &&
          externalIndex.get(existing.externalId) === state.entityId
        ) {
          externalIndex.delete(existing.externalId);
        }

        const stored = cloneState(state);

        byEntityId.set(stored.entityId, stored);
        if (stored.externalId !== null) {
          externalIndex.set(stored.externalId, stored.entityId);
        }

        return Promise.resolve(
          Object.freeze({ ok: true as const, state: cloneState(stored) })
        );
      },
      setCursor: (nextCursor) => {
        cursor = nextCursor;

        return Promise.resolve();
      },
    };
  };

/** Entity-key-only outbox intent payload emitted by `createExternalMountTrigger`. */
export type ExternalMountOutboxPayload = Readonly<{
  entityId: string;
  mountId: string;
}>;

/** Options for `createExternalMountTrigger`. */
export type CreateExternalMountTriggerOptions<
  TContext extends EditorTriggerContext = EditorTriggerContext,
> = Readonly<{
  adapterId: string;
  /** Extracts touched entity IDs from a canonical commit context. */
  extractEntityIds: (ctx: TContext) => readonly string[];
  id?: string;
  ignoreOrigins?: readonly string[];
  maxAttempts?: number;
  maxHopDepth?: number;
}>;

/**
 * Creates a pure synchronous `#15` `TriggerDefinition` that fences out inbound
 * commits from `mount:<adapterId>` and emits entity-key-only `OutboxIntentDraft`
 * payloads (avoiding stale snapshot payloads on retry or DLQ replay).
 */
export const createExternalMountTrigger = <
  TContext extends EditorTriggerContext = EditorTriggerContext,
>(
  options: CreateExternalMountTriggerOptions<TContext>
): TriggerDefinition<ExternalMountOutboxPayload, TContext> => {
  const origin = externalMountOrigin(options.adapterId);
  const topic = externalMountTopic(options.adapterId);
  const triggerId = options.id ?? `mount.${options.adapterId}`;
  const ignoreOrigins = [
    origin,
    ...(options.ignoreOrigins ?? []).filter((pattern) => pattern !== origin),
  ];

  return defineTrigger<ExternalMountOutboxPayload, TContext>({
    evaluate: (ctx) => {
      const entityIds = options.extractEntityIds(ctx);

      if (entityIds.length === 0) return [];

      const seen = new Set<string>();
      const drafts: Array<OutboxIntentDraft<ExternalMountOutboxPayload>> = [];

      for (const entityId of entityIds) {
        if (typeof entityId !== 'string' || entityId.length === 0) continue;
        if (seen.has(entityId)) continue;
        seen.add(entityId);
        drafts.push({
          idempotencyKey: `${topic}:${entityId}:v${ctx.version}`,
          ...(options.maxAttempts === undefined
            ? {}
            : { maxAttempts: options.maxAttempts }),
          payload: { entityId, mountId: options.adapterId },
          topic,
        });
      }

      return drafts;
    },
    id: triggerId,
    ignoreOrigins,
    ...(options.maxHopDepth === undefined
      ? {}
      : { maxHopDepth: options.maxHopDepth }),
  });
};
