import { canonicalJsonString as coreCanonicalJsonString } from '../../core/canonical-digest';
import { encodeInjectiveFields, sha256HexBytes } from '../wire/did-key';
import { LocalSyncError } from './errors';
import type {
  E2eeMemberRole,
  EpochMembershipOp,
  RatchetConflictResolution,
  RatchetEpochLike,
  RatchetEpochMember,
  RatchetMemberInput,
} from './ratchet-tree';

export const DOMAIN_SENIORITY = 'local-sync-beekem-v2:seniority';

export const mustGet = <K, V>(
  map: ReadonlyMap<K, V>,
  key: K,
  label: string
): V => {
  const value = map.get(key);

  if (value === undefined) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      `Missing ${label} for key "${String(key)}".`
    );
  }

  return value;
};

export const sha256HexFields = (fields: readonly string[]): Promise<string> =>
  sha256HexBytes(encodeInjectiveFields(fields));

/** Pre-fork-committed admin seniority rank (strict total order). */
export type AdminSeniorityRank = Readonly<{
  deviceId: string;
  grantDepth: number;
  isFounder: number;
  tieHash: string;
}>;

export const compareSeniority = (
  a: AdminSeniorityRank,
  b: AdminSeniorityRank
): number => {
  if (a.grantDepth !== b.grantDepth) return a.grantDepth - b.grantDepth;
  if (a.isFounder !== b.isFounder) return a.isFounder - b.isFounder;
  if (a.tieHash !== b.tieHash) return a.tieHash < b.tieHash ? -1 : 1;

  return a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0;
};

export const ROLE_WEIGHT: Readonly<Record<E2eeMemberRole, number>> = {
  admin: 2,
  edit: 1,
  read: 0,
};

export const compareStrings = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/** Canonical sort for `EpochMembershipOp[]`. */
export const sortMembershipOps = (
  ops: readonly EpochMembershipOp[]
): readonly EpochMembershipOp[] =>
  [...ops].sort((a, b) => {
    const devA = a.kind === 'add' ? a.member.deviceId : a.deviceId;
    const devB = b.kind === 'add' ? b.member.deviceId : b.deviceId;
    const devCmp = compareStrings(devA, devB);

    if (devCmp !== 0) return devCmp;

    return compareStrings(a.kind, b.kind);
  });

export type CausalAuthorityDagState = Readonly<{
  ancestorsByEpochId: ReadonlyMap<string, ReadonlySet<string>>;
  conflictResolutions: readonly RatchetConflictResolution[];
  convergedMembers: readonly RatchetEpochMember[];
  defeatedRevocations: ReadonlyMap<string, ReadonlySet<string>>;
  excludedEpochIds: ReadonlySet<string>;
  heads: readonly RatchetEpochLike[];
  membersByEpochId: ReadonlyMap<string, readonly RatchetEpochMember[]>;
  orderedEpochs: readonly RatchetEpochLike[];
  revokedAtConverged: ReadonlySet<string>;
  safeWriteHead: RatchetEpochLike | null;
}>;

/**
 * Resolves membership, leaf assignments, excluded compromised-admin branches, and
 * conflict resolutions deterministically across an entire causal epoch DAG.
 *
 * Properties (formally proved in `causal-e2ee-invariants.ts`):
 * - 100% permutation-invariant (independent of input order)
 * - 100% commutative, associative, and idempotent across merge orders
 * - Grounded in-degree-0 acceptance + pre-fork seniority cycle-breaking (no grinding, no 0-admin lockup)
 * - Transitive exclusion of admins promoted solely on excluded branches
 */

// Fast O(|ops|) single-parent transition: because `Anc([E]) = Anc([P]) U {E}` adds zero
// concurrent branches to `Anc([P])`, applying `E.ops` onto `P`'s member table is mathematically
// identical to re-evaluating `Anc([E])` from scratch!
export const applySingleParentOps = (
  parentMembers: readonly RatchetEpochMember[],
  ops: readonly EpochMembershipOp[]
): readonly RatchetEpochMember[] => {
  const byDevice = new Map<string, RatchetEpochMember>();
  const usedSlots = new Set<number>();

  for (const m of parentMembers) {
    byDevice.set(m.deviceId, m);
    usedSlots.add(m.leafIndex);
  }

  const pendingAdds: RatchetMemberInput[] = [];

  for (const op of ops) {
    if (op.kind === 'revoke') {
      const existing = byDevice.get(op.deviceId);

      if (existing) {
        usedSlots.delete(existing.leafIndex);
        byDevice.delete(op.deviceId);
      }
    } else if (op.kind === 'set-role') {
      const existing = byDevice.get(op.deviceId);

      if (existing) {
        byDevice.set(op.deviceId, { ...existing, role: op.role });
      }
    } else if (op.kind === 'rotate-leaf-key') {
      const existing = byDevice.get(op.deviceId);

      if (existing) {
        byDevice.set(op.deviceId, {
          ...existing,
          agreementPublicKey: op.agreementPublicKey,
        });
      }
    } else if (op.kind === 'add') {
      const existing = byDevice.get(op.member.deviceId);

      if (existing) {
        byDevice.set(op.member.deviceId, {
          ...op.member,
          leafIndex: existing.leafIndex,
        });
      } else {
        pendingAdds.push(op.member);
      }
    }
  }

  pendingAdds.sort((a, b) => compareStrings(a.deviceId, b.deviceId));
  let nextSlot = 0;

  for (const add of pendingAdds) {
    while (usedSlots.has(nextSlot)) {
      nextSlot += 1;
    }
    usedSlots.add(nextSlot);
    byDevice.set(add.deviceId, { ...add, leafIndex: nextSlot });
  }

  return [...byDevice.values()].sort((a, b) =>
    compareStrings(a.deviceId, b.deviceId)
  );
};

export const validateAndOrderDagEpochs = (
  epochs: readonly RatchetEpochLike[],
  trustedGenesisEpochId: string
):
  | Readonly<{
      ancestorsByEpochId: ReadonlyMap<string, ReadonlySet<string>>;
      byId: ReadonlyMap<string, RatchetEpochLike>;
      genesis: RatchetEpochLike;
      ok: true;
      ordered: readonly RatchetEpochLike[];
    }>
  | Readonly<{ failedEpochId?: string; message: string; ok: false }> => {
  if (epochs.length === 0) {
    return { message: 'Epoch DAG must contain at least genesis.', ok: false };
  }

  const byId = new Map<string, RatchetEpochLike>();

  for (const epoch of epochs) {
    const existing = byId.get(epoch.epochId);

    if (existing) {
      if (
        coreCanonicalJsonString(existing) !== coreCanonicalJsonString(epoch)
      ) {
        return {
          failedEpochId: epoch.epochId,
          message: `Conflicting payload for duplicate epochId ${epoch.epochId}.`,
          ok: false,
        };
      }
      continue;
    }
    byId.set(epoch.epochId, epoch);
  }

  const genesis = byId.get(trustedGenesisEpochId);

  if (!genesis) {
    return {
      failedEpochId: trustedGenesisEpochId,
      message: `Trusted genesis epoch ${trustedGenesisEpochId} is missing.`,
      ok: false,
    };
  }
  if (genesis.depth !== 0 || genesis.parentEpochIds.length !== 0) {
    return {
      failedEpochId: genesis.epochId,
      message: 'Genesis epoch must have depth 0 and empty parentEpochIds.',
      ok: false,
    };
  }

  const ordered = [...byId.values()].sort((a, b) =>
    a.depth !== b.depth
      ? a.depth - b.depth
      : compareStrings(a.epochId, b.epochId)
  );
  const ancestorsByEpochId = new Map<string, Set<string>>();

  for (const epoch of ordered) {
    if (epoch.epochId === trustedGenesisEpochId) {
      ancestorsByEpochId.set(epoch.epochId, new Set());
      continue;
    }
    if (epoch.depth === 0 || epoch.parentEpochIds.length === 0) {
      return {
        failedEpochId: epoch.epochId,
        message: `Conflicting or disconnected genesis epoch ${epoch.epochId}.`,
        ok: false,
      };
    }

    let maxParentDepth = -1;
    const seenParents = new Set<string>();
    const anc = new Set<string>();

    for (const parentId of epoch.parentEpochIds) {
      if (seenParents.has(parentId)) {
        return {
          failedEpochId: epoch.epochId,
          message: `Duplicate parentEpochId ${parentId} in epoch ${epoch.epochId}.`,
          ok: false,
        };
      }
      seenParents.add(parentId);
      const parent = byId.get(parentId);

      if (!parent) {
        return {
          failedEpochId: epoch.epochId,
          message: `Missing parent epoch ${parentId} for epoch ${epoch.epochId}.`,
          ok: false,
        };
      }
      if (parent.depth >= epoch.depth) {
        return {
          failedEpochId: epoch.epochId,
          message: `Non-monotonic depth in epoch ${epoch.epochId}.`,
          ok: false,
        };
      }
      if (parent.depth > maxParentDepth) {
        maxParentDepth = parent.depth;
      }
      anc.add(parentId);
      const parentAnc = ancestorsByEpochId.get(parentId);

      if (parentAnc) {
        for (const a of parentAnc) {
          anc.add(a);
        }
      }
    }

    if (epoch.depth !== maxParentDepth + 1) {
      return {
        failedEpochId: epoch.epochId,
        message: `Epoch ${epoch.epochId} depth ${epoch.depth} must equal max(parent.depth) + 1 (${maxParentDepth + 1}).`,
        ok: false,
      };
    }
    if (!anc.has(trustedGenesisEpochId)) {
      return {
        failedEpochId: epoch.epochId,
        message: `Epoch ${epoch.epochId} does not descend from trusted genesis ${trustedGenesisEpochId}.`,
        ok: false,
      };
    }
    ancestorsByEpochId.set(epoch.epochId, anc);
  }

  return { ancestorsByEpochId, byId, genesis, ok: true, ordered };
};

export const finalizeCausalAuthorityDag = async (
  ordered: readonly RatchetEpochLike[],
  ancestorsByEpochId: ReadonlyMap<string, ReadonlySet<string>>,
  membersByEpochId: ReadonlyMap<string, readonly RatchetEpochMember[]>,
  verifiedSignerKeyByEpoch: ReadonlyMap<string, string>,
  evaluateSubgraph: (
    subEpochIds: ReadonlySet<string>,
    preferredLeaf?: ReadonlyMap<string, number>
  ) => Promise<
    Readonly<{
      conflictResolutions: readonly RatchetConflictResolution[];
      defeatedRevocations: ReadonlyMap<string, ReadonlySet<string>>;
      excludedEpochIds: ReadonlySet<string>;
      members: readonly RatchetEpochMember[];
      revokedDeviceIds: ReadonlySet<string>;
    }>
  >
): Promise<Readonly<{ ok: true; state: CausalAuthorityDagState }>> => {
  // Find DAG heads (epochs with no child in `ordered`).
  const hasChild = new Set<string>();

  for (const epoch of ordered) {
    for (const pid of epoch.parentEpochIds) {
      hasChild.add(pid);
    }
  }
  const heads = ordered
    .filter((e) => !hasChild.has(e.epochId))
    .sort((a, b) =>
      a.depth !== b.depth
        ? b.depth - a.depth
        : compareStrings(a.epochId, b.epochId)
    );

  // Fast path: when there is a single head and no concurrent branches anywhere in the DAG,
  // avoid running `evaluateSubgraph` again across all 500 genesis members.
  let hasAnyBranchOrMerge = heads.length > 1;

  if (!hasAnyBranchOrMerge) {
    for (const epoch of ordered) {
      if (epoch.parentEpochIds.length > 1) {
        hasAnyBranchOrMerge = true;
        break;
      }
    }
  }

  let globalRes: Readonly<{
    conflictResolutions: readonly RatchetConflictResolution[];
    defeatedRevocations: ReadonlyMap<string, ReadonlySet<string>>;
    excludedEpochIds: ReadonlySet<string>;
    members: readonly RatchetEpochMember[];
    revokedDeviceIds: ReadonlySet<string>;
  }>;

  if (!hasAnyBranchOrMerge) {
    const singleHead = heads[0];
    const headMembers = mustGet(
      membersByEpochId,
      singleHead.epochId,
      'head members'
    );
    const headSet = new Set(headMembers.map((m) => m.deviceId));
    const revokedSet = new Set<string>();

    for (const epoch of ordered) {
      for (const op of epoch.ops) {
        if (op.kind === 'revoke' && !headSet.has(op.deviceId)) {
          revokedSet.add(op.deviceId);
        }
      }
    }
    globalRes = {
      conflictResolutions: [],
      defeatedRevocations: new Map(),
      excludedEpochIds: new Set(),
      members: headMembers,
      revokedDeviceIds: revokedSet,
    };
  } else {
    const preferredAtHeads = new Map<string, number>();
    const sortedHeadIds = heads.map((h) => h.epochId).sort(compareStrings);

    for (const hid of sortedHeadIds) {
      for (const m of membersByEpochId.get(hid) ?? []) {
        const existing = preferredAtHeads.get(m.deviceId);

        if (existing === undefined || m.leafIndex < existing) {
          preferredAtHeads.set(m.deviceId, m.leafIndex);
        }
      }
    }

    const allIds = new Set<string>(ordered.map((e) => e.epochId));

    globalRes = await evaluateSubgraph(allIds, preferredAtHeads);
  }

  // Safe write head: highest-depth non-excluded head whose member set is a subset of convergedMembers
  // (no member of that head was revoked on a concurrent branch, and no converged admin is demoted to read-only there).
  const convergedRoleByDevice = new Map<string, E2eeMemberRole>(
    globalRes.members.map((m) => [m.deviceId, m.role])
  );
  let safeWriteHead: RatchetEpochLike | null = null;

  for (const head of heads) {
    if (globalRes.excludedEpochIds.has(head.epochId)) continue;
    const headMembers = membersByEpochId.get(head.epochId) ?? [];
    const allStillActive = headMembers.every((m) => {
      const convergedRole = convergedRoleByDevice.get(m.deviceId);

      if (convergedRole === undefined) return false;
      if (convergedRole === 'admin' && m.role === 'read') return false;

      return true;
    });

    if (allStillActive) {
      safeWriteHead = head;
      break;
    }
  }

  return {
    ok: true,
    state: {
      ancestorsByEpochId,
      conflictResolutions: globalRes.conflictResolutions,
      convergedMembers: globalRes.members,
      defeatedRevocations: globalRes.defeatedRevocations,
      excludedEpochIds: globalRes.excludedEpochIds,
      heads,
      membersByEpochId,
      orderedEpochs: ordered,
      revokedAtConverged: globalRes.revokedDeviceIds,
      safeWriteHead,
    },
  };
};
