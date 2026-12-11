import type { AnyEditor as Editor } from '../interfaces/editor';
import type { DocumentChange } from './change/document-change';
import type { JsonEditorValue } from './change/tokens';
import { getEditorRuntimeOwner } from './editor-runtime';
import type { CompiledEditorSchema } from './schema-compiler';
import type { SensitivityLabel } from './sensitivity';

/** Access level granted by a sync room for a connection or server turn. */
export type SyncAccess = 'read' | 'suggest' | 'edit';

const SYNC_STOPPED_REASON_VALUES = [
  'ahead',
  'auth',
  'epoch',
  'invalid',
  'open-failed',
  'protocol',
  'room',
  'size',
  'unservable',
] as const;

/** Terminal stop reason reported when `SyncStatus.connection === 'stopped'`. */
export type SyncStoppedReason = (typeof SYNC_STOPPED_REASON_VALUES)[number];

const SYNC_STOPPED_REASONS: ReadonlySet<string> = new Set(
  SYNC_STOPPED_REASON_VALUES
);

/**
 * Transaction write refusal payload surfaced on `editor.update.result()` when a
 * sync session blocks a write or authored decision. Distinct from
 * `SyncKeptRefusal`, which reports kept-conflict recovery refusals.
 * `'sync-read-only'` covers both a read-only room grant and a revoked or
 * unauthorized delegated actor.
 */
export type SyncRefusal =
  | Readonly<{ reason: 'sync-decide-denied' }>
  | Readonly<{ reason: 'sync-opening' }>
  | Readonly<{ reason: 'sync-read-only' }>
  | Readonly<{ reason: 'sync-stopped'; stoppedReason: SyncStoppedReason }>;

/** Create a frozen `SyncRefusal` payload for `EditorRefusalError`. */
export const createSyncRefusal = <TRefusal extends SyncRefusal>(
  refusal: TRefusal
): TRefusal => Object.freeze(refusal);

/**
 * Narrow an unknown `editor.update.result()` refusal payload to a typed
 * `SyncRefusal`. Validates `'sync-stopped'` against the closed
 * `SyncStoppedReason` set so malformed objects fail closed.
 */
export const isSyncRefusal = (value: unknown): value is SyncRefusal => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { reason?: unknown; stoppedReason?: unknown };

  if (
    candidate.reason === 'sync-opening' ||
    candidate.reason === 'sync-read-only' ||
    candidate.reason === 'sync-decide-denied'
  ) {
    return true;
  }

  return (
    candidate.reason === 'sync-stopped' &&
    typeof candidate.stoppedReason === 'string' &&
    SYNC_STOPPED_REASONS.has(candidate.stoppedReason)
  );
};

/**
 * Delegated actor authorization inside a parent `SyncGrant`. Plain strings and
 * omitted `access` default fail-closed to `'suggest'`; `'edit'` requires a
 * parent `'edit'` grant. Prefix entries (`{ prefix }`) must end with `:` or `/`
 * and authorize strict proper extensions (`actor.length > prefix.length`).
 */
export type SyncDelegatedActor =
  | string
  | Readonly<{
      access?: 'suggest' | 'edit';
      actor: string;
    }>
  | Readonly<{
      access?: 'suggest' | 'edit';
      prefix: string;
    }>;

/**
 * Structural narrowing scope attached to a `SyncGrant` and compiled into a
 * monotonic `#4` `EditorLens` by `SyncServer`.
 *
 * - `roots`: allowed root keys (`'main'` selects the primary document root).
 * - `blocks`: allowed top-level block IDs inside visible roots (no block insert/remove).
 * - `recordFields`: patch-only record-set -> allowed field-name allowlists (`allowCreate: false`, `allowDelete: false`).
 * - `lens`: required named server lens (`EditorLens.name === lens`; fails closed if absent or mismatched).
 */
export type SyncGrantScope = Readonly<{
  blocks?: readonly string[];
  /** Optional monotonic sensitivity clearance ceiling compiled onto `#4`/`#13` `EditorLens`. */
  clearance?: SensitivityLabel;
  lens?: string;
  recordFields?: Readonly<Record<string, readonly string[]>>;
  roots?: readonly string[];
}>;

/** Neutral sync/authored capability contracts shared between core, authored, and sync without cross-entrypoint imports. */
export type SyncGrant = Readonly<{
  /** Immutable actor identity for this session (1..256 chars, no NUL). */
  actor: string;
  /** Optional Unix epoch milliseconds when this grant expires. */
  expiresAt?: number;
  /** Optional caller-defined JSON metadata (validated & frozen inside the 1024 B meta budget). */
  meta?: Readonly<Record<string, unknown>>;
  /** Optional structural narrowing scope compiled onto `#4`/`#13` `EditorLens`. */
  scope?: SyncGrantScope;
}> &
  (
    | Readonly<{
        access: 'read';
        decide: false;
        delegatedActors?: readonly [];
      }>
    | Readonly<{
        access: 'edit' | 'suggest';
        decide: boolean;
        /** Optional delegated actors or delimiter-terminated prefixes this session may act for (always `decide: false`). */
        delegatedActors?: readonly SyncDelegatedActor[];
      }>
  );

export type SyncStep = Readonly<{
  after: JsonEditorValue;
  before: JsonEditorValue;
  change: DocumentChange;
}>;

export type ChangeClaim = Readonly<{ author: string; change: string }>;

export type SyncHead = Readonly<{
  gap: readonly DocumentChange[];
  value: JsonEditorValue;
}>;

/** The batch writes no verdict record, so the room asks again at its head. */
export type SyncAtHead = Readonly<{ kind: 'at-head' }>;

export type SyncJudgeView = Readonly<{
  merged: DocumentChange;
  own: DocumentChange;
}>;

export type SyncCover =
  | Readonly<{
      claims: readonly ChangeClaim[];
      /**
       * The room's own change at the head to the result the batch gives. When
       * set, the room logs it in place of the batch's bytes.
       */
      change?: DocumentChange;
      judge?: SyncJudgeView;
      kind: 'covered';
      /**
       * Set for a decision on a split, join, wrap or unwrap. When it crossed
       * entries, the batch rebased over them must give `change`'s result.
       */
      matchesRebased?: (
        rebased: JsonEditorValue,
        decided: JsonEditorValue
      ) => boolean;
      /**
       * Element IDs introduced solely by a server-verified withdrawal replay
       * inside a compound `withdraw + propose` batch, exempting only those IDs
       * from fresh writer-scope minting while proposal IDs remain strictly checked.
       */
      replayedIds?: ReadonlySet<string>;
      structure?: true;
    }>
  | Readonly<{
      kind: 'refused';
      /**
       * `uncovered` only for a batch that writes no verdict record, which the
       * room may still admit as its own take-back of the writer's entry.
       */
      why: Readonly<{ kind: 'uncovered' | 'unreadable' | 'unreplayed' }>;
    }>
  /** A decided change changed between the batch's base and the head. */
  | Readonly<{ kind: 'stale' }>
  | SyncTakeBack;

/**
 * The batch only drops verdict records, so the room covers it only as its own
 * take-back of the writer's entry that put every one of them.
 */
export type SyncTakeBack = Readonly<{
  claims: readonly ChangeClaim[];
  kind: 'takes-back';
  /**
   * The changes the dropped verdicts reject, or null when one accepts. When
   * the writer's actor owns each, the undo is a withdrawal's.
   */
  rejected: readonly string[] | null;
  /** The record set that holds the dropped verdicts. */
  set: string;
  verdicts: readonly [string, ...string[]];
}>;

/**
 * A batch that writes verdict records is judged at its base, with `head` the
 * room's document when that differs from the base. Any other batch is judged
 * at the room's head, so with `head` set it answers `at-head`.
 */
export type SyncWriteCheck = {
  (step: SyncStep, grant: SyncGrant, schema: CompiledEditorSchema): SyncCover;
  (
    step: SyncStep,
    grant: SyncGrant,
    schema: CompiledEditorSchema,
    head: SyncHead | undefined
  ): SyncAtHead | SyncCover;
};

type SyncClaimsReader = (document: JsonEditorValue) => readonly ChangeClaim[];

export type SyncAuthored = Readonly<{
  claimsIn: SyncClaimsReader;
  covers: SyncWriteCheck;
  decidedIn: (document: JsonEditorValue) => readonly string[];
}>;

export type SyncDecision = Readonly<{
  /** The change at `head`, or null when a change it decides reads otherwise. */
  atHead: (
    head: JsonEditorValue,
    gap?: readonly DocumentChange[]
  ) => DocumentChange | null;
  decidesStructure: boolean;
  matchesRebased?: (
    rebased: JsonEditorValue,
    decided: JsonEditorValue
  ) => boolean;
  /** True for compound `withdraw + propose` replays whose square check replaces unsplit span judgment. */
  skipJudge?: boolean;
}>;

export type SyncDecisionStep = Readonly<{
  after: JsonEditorValue;
  before: JsonEditorValue;
  change: DocumentChange;
}>;

/** What `step` decides, or null when the tab cannot decide it again. */
export type SyncDecisionOf = (
  step: SyncDecisionStep,
  actor: string,
  schema: CompiledEditorSchema
) => SyncDecision | null;

export type CommitAuthoredActors = Readonly<{
  actors: readonly string[];
  hasPlainEdit: boolean;
  hasVerdicts: boolean;
  mintedActors: readonly string[];
  mutatedActors?: readonly string[];
}>;

export type SyncAuthoredCapability = SyncAuthored &
  Readonly<{
    changesVerdicts: (change: DocumentChange) => boolean;
    commitAuthoredActors?: (step: SyncDecisionStep) => CommitAuthoredActors;
    decisionOf: SyncDecisionOf;
    isCompoundWithdrawal?: (
      step: SyncDecisionStep,
      actor: string,
      schema: CompiledEditorSchema
    ) => boolean;
    withdrawsOnlyActor?: (
      step: SyncDecisionStep,
      actor: string,
      schema: CompiledEditorSchema
    ) => boolean;
    writesAuthored: (change: DocumentChange) => boolean;
  }>;

export type SyncEffectivePolicy = Readonly<{
  access: SyncAccess;
  decide: boolean;
}>;

type SyncPolicyReader = (actor?: string) => SyncEffectivePolicy | undefined;

const SYNC_POLICY_READERS = new WeakMap<object, SyncPolicyReader>();
const SYNC_POLICY_LISTENERS = new WeakMap<object, Set<() => void>>();

/** @internal */
export const registerSyncPolicyReader = (
  editor: Editor,
  read: SyncPolicyReader
): (() => void) => {
  const owner = getEditorRuntimeOwner(editor);

  SYNC_POLICY_READERS.set(owner, read);

  return () => {
    if (SYNC_POLICY_READERS.get(owner) === read) {
      SYNC_POLICY_READERS.delete(owner);
    }
  };
};

/** @internal */
export const readEditorSyncPolicy = (
  editor: Editor,
  actor?: string
): SyncEffectivePolicy | undefined =>
  SYNC_POLICY_READERS.get(getEditorRuntimeOwner(editor))?.(actor);

/** @internal */
export const subscribeSyncPolicy = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const owner = getEditorRuntimeOwner(editor);
  const listeners = SYNC_POLICY_LISTENERS.get(owner) ?? new Set();

  listeners.add(listener);
  SYNC_POLICY_LISTENERS.set(owner, listeners);

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      SYNC_POLICY_LISTENERS.delete(owner);
    }
  };
};

/** @internal */
export const notifySyncPolicySubscribers = (editor: Editor): void => {
  const owner = getEditorRuntimeOwner(editor);
  const listeners = SYNC_POLICY_LISTENERS.get(owner);

  if (!listeners) return;

  for (const listener of [...listeners]) {
    if (listeners.has(listener)) listener();
  }
};

/** @internal */
export const readEditorSyncAccess = (editor: Editor): SyncAccess | undefined =>
  readEditorSyncPolicy(editor)?.access;
