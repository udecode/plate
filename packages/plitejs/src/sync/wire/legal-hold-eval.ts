import {
  DEFAULT_SENSITIVITY_LATTICE,
  type SensitivityLattice,
} from '../../core/sensitivity';
import type { DidKey } from './did-key';
import {
  type ActiveLegalHoldRecord,
  type HoldLedgerRecord,
  type LegalHoldEvaluation,
  type LegalHoldReleaseRecord,
  type LegalHoldScope,
  type LegalHoldTarget,
  isRetainUntilExtended,
  isScopeSuperset,
  verifyLegalHold,
  verifyLegalHoldRelease,
} from './legal-hold';

/** Materialized WORM state for a single `holdId`. */
export type MaterializedHoldState = Readonly<{
  latest: ActiveLegalHoldRecord;
  release?: LegalHoldReleaseRecord;
}>;

/**
 * Validate and apply one `HoldLedgerRecord` onto an existing per-`holdId` state map,
 * enforcing every WORM transition invariant atomically.
 */
export const validateHoldTransition = async (
  existing: MaterializedHoldState | undefined,
  incoming: HoldLedgerRecord,
  options?: Readonly<{
    sensitivityLattice?: SensitivityLattice;
    trustRoots?: Iterable<DidKey>;
  }>
): Promise<
  | Readonly<{ next: MaterializedHoldState; ok: true }>
  | Readonly<{
      code:
        | 'invalid-format'
        | 'invalid-signature'
        | 'untrusted-issuer'
        | 'worm-violation';
      ok: false;
      reason: string;
    }>
> => {
  const lattice = options?.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;

  if (incoming.kind === 'legal-hold') {
    const check = await verifyLegalHold(incoming, options);

    if (!check.ok) return check;
    if (existing) {
      if (existing.latest.holdHash === incoming.holdHash) {
        return Object.freeze({ next: existing, ok: true });
      }

      return Object.freeze({
        code: 'worm-violation',
        ok: false,
        reason: `LegalHold "${incoming.holdId}" already exists; use extendLegalHold() to extend it.`,
      });
    }

    return Object.freeze({
      next: Object.freeze({ latest: incoming }),
      ok: true,
    });
  }

  if (incoming.kind === 'legal-hold-extension') {
    const check = await verifyLegalHold(incoming, options);

    if (!check.ok) return check;
    if (!existing) {
      return Object.freeze({
        code: 'worm-violation',
        ok: false,
        reason: `Cannot apply extension for unknown hold "${incoming.holdId}".`,
      });
    }
    if (existing.latest.holdHash === incoming.holdHash) {
      return Object.freeze({ next: existing, ok: true });
    }
    if (existing.release) {
      return Object.freeze({
        code: 'worm-violation',
        ok: false,
        reason: `Cannot extend already-released hold "${incoming.holdId}".`,
      });
    }
    if (
      incoming.sequence !== existing.latest.sequence + 1 ||
      incoming.previousHoldHash !== existing.latest.holdHash
    ) {
      return Object.freeze({
        code: 'worm-violation',
        ok: false,
        reason: `Extension for hold "${incoming.holdId}" must chain directly from sequence ${existing.latest.sequence} (${existing.latest.holdHash}).`,
      });
    }
    if (
      existing.latest.mode === 'compliance' &&
      incoming.mode !== 'compliance'
    ) {
      return Object.freeze({
        code: 'worm-violation',
        ok: false,
        reason: `Cannot downgrade compliance WORM hold "${incoming.holdId}" to governance.`,
      });
    }
    if (
      !isRetainUntilExtended(existing.latest.retainUntil, incoming.retainUntil)
    ) {
      return Object.freeze({
        code: 'worm-violation',
        ok: false,
        reason: `Cannot shorten retainUntil on hold "${incoming.holdId}".`,
      });
    }
    if (!isScopeSuperset(existing.latest.scope, incoming.scope, lattice)) {
      return Object.freeze({
        code: 'worm-violation',
        ok: false,
        reason: `Cannot shrink scope on hold "${incoming.holdId}".`,
      });
    }

    return Object.freeze({
      next: Object.freeze({ latest: incoming }),
      ok: true,
    });
  }

  if (!existing) {
    return Object.freeze({
      code: 'worm-violation',
      ok: false,
      reason: `Cannot release unknown hold "${incoming.holdId}".`,
    });
  }
  if (
    existing.release &&
    existing.release.releaseHash === incoming.releaseHash
  ) {
    return Object.freeze({ next: existing, ok: true });
  }
  const relCheck = await verifyLegalHoldRelease(incoming, existing.latest);

  if (!relCheck.ok) return relCheck;

  return Object.freeze({
    next: Object.freeze({ latest: existing.latest, release: incoming }),
    ok: true,
  });
};

/** Returns true if a single hold's scope covers `target` (failing closed for doc-scoped holds on blobs unless resolved). */
export const holdScopeCoversTarget = (
  scope: LegalHoldScope,
  target: LegalHoldTarget,
  lattice: SensitivityLattice = DEFAULT_SENSITIVITY_LATTICE
): boolean => {
  if (
    scope.workspaceId !== undefined &&
    (target.workspaceId === undefined ||
      target.workspaceId === scope.workspaceId)
  ) {
    return true;
  }
  if (
    scope.docIds !== undefined &&
    target.docId !== undefined &&
    scope.docIds.includes(target.docId)
  ) {
    return true;
  }
  if (
    scope.rooms !== undefined &&
    target.room !== undefined &&
    scope.rooms.includes(target.room)
  ) {
    return true;
  }
  if (
    scope.epochIds !== undefined &&
    target.epochId !== undefined &&
    scope.epochIds.includes(target.epochId)
  ) {
    return true;
  }
  if (
    scope.blobUris !== undefined &&
    target.blobUri !== undefined &&
    scope.blobUris.includes(target.blobUri)
  ) {
    return true;
  }
  if (target.blobUri !== undefined && scope.docIds !== undefined) {
    if (
      target.docHoldBlobUris === undefined ||
      target.docHoldBlobUris === null
    ) {
      return true;
    }
    if (target.docHoldBlobUris.has(target.blobUri)) return true;
  }
  if (scope.minSensitivity !== undefined && target.sensitivity !== undefined) {
    try {
      if (lattice.dominates(target.sensitivity, scope.minSensitivity)) {
        return true;
      }
    } catch {
      return true;
    }
  }

  return false;
};

/**
 * Evaluate materialized WORM hold states against a destructive target.
 *
 * - Uses monotonic high-water time (`Math.max(now, highWaterAt ?? 0)`).
 * - When `clientAdvisoryClock: true` (default on local client stores), `'compliance'`
 *   holds NEVER expire solely on untrusted local device time unless `allowLocalComplianceExpiry: true`.
 */
export const evaluateActiveLegalHolds = (
  states: Iterable<MaterializedHoldState>,
  target: LegalHoldTarget,
  options?: Readonly<{
    allowLocalComplianceExpiry?: boolean;
    clientAdvisoryClock?: boolean;
    highWaterAt?: number;
    now?: number;
    sensitivityLattice?: SensitivityLattice;
  }>
): LegalHoldEvaluation => {
  const lattice = options?.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const now = options?.now ?? Date.now();
  const effectiveNow =
    options?.highWaterAt !== undefined
      ? Math.max(now, options.highWaterAt)
      : now;
  const blocking: string[] = [];

  for (const state of states) {
    const { latest, release } = state;

    if (release) continue;
    if (latest.retainUntil !== 'indefinite') {
      const canExpireByClock =
        latest.mode !== 'compliance' ||
        options?.clientAdvisoryClock !== true ||
        options?.allowLocalComplianceExpiry === true;

      if (canExpireByClock && effectiveNow >= latest.retainUntil) {
        continue;
      }
    }
    if (holdScopeCoversTarget(latest.scope, target, lattice)) {
      blocking.push(latest.holdId);
    }
  }

  blocking.sort();

  return Object.freeze({
    blockingHoldIds: Object.freeze(blocking),
    held: blocking.length > 0,
    ...(blocking.length > 0
      ? {
          reason: `Protected by active WORM legal hold(s): ${blocking.join(', ')}.`,
        }
      : {}),
  });
};
