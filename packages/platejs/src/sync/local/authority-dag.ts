import { encodeInjectiveKey, sha256HexFields } from './crypto';
import {
  type E2eeMemberRole,
  type RatchetConflictResolution,
  type RatchetEpochLike,
  type RatchetEpochMember,
  sortMembershipOps,
} from './ratchet-geometry';

const DOMAIN_SENIORITY = 'local-sync-beekem-v2:seniority';

const ROLE_RANK: ReadonlyMap<E2eeMemberRole, number> = new Map([
  ['admin', 3],
  ['edit', 2],
  ['read', 1],
]);

/** Type guard checking whether a value is a valid E2EE member role. */
export function isValidE2eeRole(role: unknown): role is E2eeMemberRole {
  return role === 'admin' || role === 'edit' || role === 'read';
}

function roleFromRank(rank: number): E2eeMemberRole {
  if (rank <= 1) return 'read';
  if (rank === 2) return 'edit';
  return 'admin';
}

/** Resolved membership, revocations, and conflict decisions from the authority DAG. */
export interface CausalAuthorityResolution {
  readonly conflictResolutions: readonly RatchetConflictResolution[];
  readonly excludedEpochIds: ReadonlySet<string>;
  readonly members: readonly RatchetEpochMember[];
  readonly revokedDeviceIds: readonly string[];
}

interface AdminSeniorityRank {
  readonly deviceId: string;
  readonly grantDepth: number;
  readonly isFounder: number;
  readonly tieHash: string;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareSeniorityRanks(
  a: AdminSeniorityRank,
  b: AdminSeniorityRank
): number {
  if (a.isFounder !== b.isFounder) return a.isFounder - b.isFounder;
  if (a.grantDepth !== b.grantDepth) return a.grantDepth - b.grantDepth;
  if (a.tieHash !== b.tieHash) return compareStrings(a.tieHash, b.tieHash);
  return compareStrings(a.deviceId, b.deviceId);
}

/** Finds all nodes in `remaining` that participate in a directed cycle over `attacks`. */
function findNodesInDirectedCycle(
  remaining: ReadonlySet<string>,
  attacks: ReadonlyMap<string, ReadonlySet<string>>
): Set<string> {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const inCycle = new Set<string>();

  const strongConnect = (v: string) => {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of attacks.get(v) ?? []) {
      if (!remaining.has(w)) continue;
      if (!indices.has(w)) {
        strongConnect(w);
        const lv = lowlink.get(v) ?? 0;
        const lw = lowlink.get(w) ?? 0;
        if (lw < lv) lowlink.set(v, lw);
      } else if (onStack.has(w)) {
        const lv = lowlink.get(v) ?? 0;
        const iw = indices.get(w) ?? 0;
        if (iw < lv) lowlink.set(v, iw);
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp: string[] = [];
      while (true) {
        const w = stack.pop();
        if (w === undefined) break;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length >= 2) {
        for (const id of comp) inCycle.add(id);
      } else if (comp.length === 1 && attacks.get(comp[0])?.has(comp[0])) {
        inCycle.add(comp[0]);
      }
    }
  };

  for (const id of remaining) {
    if (!indices.has(id)) strongConnect(id);
  }
  return inCycle;
}

/**
 * Deterministic Causal Authority DAG Resolver for offline/concurrent multi-admin E2EE groups.
 *
 * Uses WebCrypto SHA-256 for ungrindable seniority tiebreaks, validates unique trusted
 * genesis + DAG acyclicity + depth monotonicity, restricts cycle tie-breaking strictly
 * to nodes in directed cycles, and resolves add/revoke/set-role by causal dominance.
 */
export async function resolveCausalAuthorityDag(params: {
  readonly epochsById: ReadonlyMap<string, RatchetEpochLike>;
  readonly tipEpochIds: readonly string[];
  readonly trustedGenesisEpochId?: string;
}): Promise<CausalAuthorityResolution> {
  const { epochsById, tipEpochIds, trustedGenesisEpochId } = params;

  const reachable = new Map<string, RatchetEpochLike>();
  const stack = [...tipEpochIds];
  while (stack.length > 0) {
    const id = stack.pop();
    if (!id || reachable.has(id)) continue;
    const ep = epochsById.get(id);
    if (!ep) throw new Error(`Unknown epoch "${id}" in causal DAG`);
    reachable.set(id, ep);
    for (const p of ep.parentEpochIds) stack.push(p);
  }

  const ordered = [...reachable.values()].sort((a, b) =>
    a.depth !== b.depth
      ? a.depth - b.depth
      : compareStrings(a.epochId, b.epochId)
  );
  if (ordered.length === 0) {
    return {
      conflictResolutions: [],
      excludedEpochIds: new Set(),
      members: [],
      revokedDeviceIds: [],
    };
  }

  // Validate unique trusted genesis, acyclicity, and strict depth === max(parent.depth) + 1
  const genesisEpochs = ordered.filter((e) => e.parentEpochIds.length === 0);
  if (genesisEpochs.length !== 1 || genesisEpochs[0].depth !== 0) {
    throw new Error('Causal DAG must have exactly one depth-0 genesis epoch');
  }
  const genesis = genesisEpochs[0];
  if (
    trustedGenesisEpochId !== undefined &&
    genesis.epochId !== trustedGenesisEpochId
  ) {
    throw new Error(
      `Untrusted genesis epoch "${genesis.epochId}" (expected "${trustedGenesisEpochId}")`
    );
  }

  // Topological cycle check + depth monotonicity check
  const ancestors = new Map<string, Set<string>>();
  for (const ep of ordered) {
    if (ep.epochId === genesis.epochId) {
      ancestors.set(ep.epochId, new Set());
      continue;
    }
    let maxParentDepth = -1;
    const ancSet = new Set<string>();
    for (const pid of ep.parentEpochIds) {
      const parent = reachable.get(pid);
      if (!parent) throw new Error(`Missing parent "${pid}"`);
      if (parent.depth >= ep.depth) {
        throw new Error(
          `Invalid DAG depth on "${ep.epochId}": parent "${pid}" has depth ${parent.depth} >= ${ep.depth}`
        );
      }
      if (parent.depth > maxParentDepth) maxParentDepth = parent.depth;
      ancSet.add(pid);
      const pAnc = ancestors.get(pid);
      if (pAnc) {
        for (const a of pAnc) ancSet.add(a);
      }
    }
    if (ep.depth !== maxParentDepth + 1) {
      throw new Error(
        `Invalid DAG depth ${ep.depth} on "${ep.epochId}"; expected ${maxParentDepth + 1}`
      );
    }
    if (ancSet.has(ep.epochId)) {
      throw new Error(`Cycle detected in causal DAG at "${ep.epochId}"`);
    }
    ancestors.set(ep.epochId, ancSet);
  }

  const isAncestor = (aId: string, bId: string): boolean =>
    ancestors.get(bId)?.has(aId) ?? false;
  const isConcurrent = (aId: string, bId: string): boolean =>
    aId !== bId && !isAncestor(aId, bId) && !isAncestor(bId, aId);

  const memberAddEpochsByDevice = new Map<string, RatchetEpochLike[]>();
  const adminGrantEpochsByDevice = new Map<string, RatchetEpochLike[]>();
  const adminRemovalsByEpoch = new Map<string, Set<string>>();
  const revokesByEpoch = new Map<string, Set<string>>();
  const removalsByDevice = new Map<string, RatchetEpochLike[]>();
  const revokesByDevice = new Map<string, RatchetEpochLike[]>();

  for (const ep of ordered) {
    const removed = new Set<string>();
    const revoked = new Set<string>();
    for (const op of ep.ops) {
      if (op.kind === 'revoke') {
        removed.add(op.deviceId);
        revoked.add(op.deviceId);
      } else if (
        op.kind === 'set-role' &&
        isValidE2eeRole(op.role) &&
        op.role !== 'admin'
      ) {
        removed.add(op.deviceId);
      }
    }
    adminRemovalsByEpoch.set(ep.epochId, removed);
    revokesByEpoch.set(ep.epochId, revoked);
    for (const dev of removed) {
      const list = removalsByDevice.get(dev) ?? [];
      list.push(ep);
      removalsByDevice.set(dev, list);
    }
    for (const dev of revoked) {
      const list = revokesByDevice.get(dev) ?? [];
      list.push(ep);
      revokesByDevice.set(dev, list);
    }

    // Same-epoch revoke beats same-epoch add/admin-grant so [add Evil(admin), revoke Evil] grants nothing.
    for (const op of ep.ops) {
      if (op.kind === 'add') {
        if (
          !isValidE2eeRole(op.member.role) ||
          revoked.has(op.member.deviceId)
        ) {
          continue;
        }
        const adds = memberAddEpochsByDevice.get(op.member.deviceId) ?? [];
        adds.push(ep);
        memberAddEpochsByDevice.set(op.member.deviceId, adds);
        if (op.member.role === 'admin' && !removed.has(op.member.deviceId)) {
          const grants = adminGrantEpochsByDevice.get(op.member.deviceId) ?? [];
          grants.push(ep);
          adminGrantEpochsByDevice.set(op.member.deviceId, grants);
        }
      } else if (
        op.kind === 'set-role' &&
        op.role === 'admin' &&
        !removed.has(op.deviceId)
      ) {
        const grants = adminGrantEpochsByDevice.get(op.deviceId) ?? [];
        grants.push(ep);
        adminGrantEpochsByDevice.set(op.deviceId, grants);
      }
    }
  }

  const seniorityCache = new Map<string, AdminSeniorityRank>();
  const getSeniorityForGrant = async (
    grantEpoch: RatchetEpochLike,
    deviceId: string
  ): Promise<AdminSeniorityRank> => {
    const key = encodeInjectiveKey([
      genesis.epochId,
      grantEpoch.epochId,
      deviceId,
    ]);
    const existing = seniorityCache.get(key);
    if (existing) return existing;
    const isFounder =
      grantEpoch.depth === 0 && deviceId === genesis.signerDeviceId ? 0 : 1;
    const tieHash = await sha256HexFields([
      DOMAIN_SENIORITY,
      genesis.epochId,
      grantEpoch.epochId,
      deviceId,
    ]);
    const rank: AdminSeniorityRank = {
      deviceId,
      grantDepth: grantEpoch.depth,
      isFounder,
      tieHash,
    };
    seniorityCache.set(key, rank);
    return rank;
  };

  const isLeafRotationOnly = (ep: RatchetEpochLike): boolean =>
    ep.ops.length > 0 &&
    ep.ops.every(
      (op) => op.kind === 'rotate-leaf-key' && op.deviceId === ep.signerDeviceId
    );

  // Collect ALL ancestor adds and admin grants without pre-stripping by unverified
  // epochs (an unauthorized/read-only epoch in ancestry must never strip an admin's grant).
  const signerGrantEpochsByEpoch = new Map<
    string,
    readonly RatchetEpochLike[]
  >();
  const signerKeyAddEpochsByEpoch = new Map<
    string,
    readonly RatchetEpochLike[]
  >();

  for (const ep of ordered) {
    if (ep.depth === 0) {
      signerGrantEpochsByEpoch.set(ep.epochId, [ep]);
      signerKeyAddEpochsByEpoch.set(ep.epochId, [ep]);
      continue;
    }

    const anc = ancestors.get(ep.epochId) ?? new Set<string>();
    const ancAdds = (
      memberAddEpochsByDevice.get(ep.signerDeviceId) ?? []
    ).filter((a) => anc.has(a.epochId));
    signerKeyAddEpochsByEpoch.set(ep.epochId, ancAdds);

    const ancGrants = (
      adminGrantEpochsByDevice.get(ep.signerDeviceId) ?? []
    ).filter((g) => anc.has(g.epochId));
    signerGrantEpochsByEpoch.set(ep.epochId, ancGrants);
  }

  // Strictly concurrent attack graph:
  // - Admin ops are attacked by both revoke and non-admin set-role.
  // - Self rotate-leaf-key epochs are attacked ONLY by full revoke (still valid if downgraded to edit/read).
  const attacks = new Map<string, Set<string>>();
  const attackedBy = new Map<string, Set<string>>();
  for (const e of ordered) {
    attacks.set(e.epochId, new Set());
    attackedBy.set(e.epochId, new Set());
  }
  for (const e1 of ordered) {
    const adminRemoved = adminRemovalsByEpoch.get(e1.epochId);
    const fullRevoked = revokesByEpoch.get(e1.epochId);
    if (!adminRemoved || adminRemoved.size === 0) continue;
    for (const e2 of ordered) {
      if (!isConcurrent(e1.epochId, e2.epochId)) continue;
      const attacked = isLeafRotationOnly(e2)
        ? Boolean(fullRevoked?.has(e2.signerDeviceId))
        : adminRemoved.has(e2.signerDeviceId);
      if (attacked) {
        attacks.get(e1.epochId)?.add(e2.epochId);
        attackedBy.get(e2.epochId)?.add(e1.epochId);
      }
    }
  }

  const remaining = new Set<string>(ordered.map((e) => e.epochId));
  const excludedEpochIds = new Set<string>();
  const defeatedRevocations = new Map<string, Set<string>>();
  const conflicts: RatchetConflictResolution[] = [];

  const isAccepted = (id: string): boolean =>
    !remaining.has(id) && !excludedEpochIds.has(id);

  const getLiveAcceptedKeyAdds = (id: string): readonly RatchetEpochLike[] => {
    const ep = reachable.get(id);
    if (!ep) return [];
    if (ep.depth === 0) return [ep];
    const anc = ancestors.get(id) ?? new Set<string>();
    const acceptedRevokesInAnc = (
      revokesByDevice.get(ep.signerDeviceId) ?? []
    ).filter(
      (r) =>
        anc.has(r.epochId) &&
        isAccepted(r.epochId) &&
        !defeatedRevocations.get(r.epochId)?.has(ep.signerDeviceId)
    );
    return (signerKeyAddEpochsByEpoch.get(id) ?? []).filter(
      (k) =>
        isAccepted(k.epochId) &&
        !acceptedRevokesInAnc.some(
          (r) =>
            r.epochId === k.epochId ||
            isAncestor(k.epochId, r.epochId) ||
            isConcurrent(k.epochId, r.epochId)
        )
    );
  };

  const getLiveAcceptedGrants = (id: string): readonly RatchetEpochLike[] => {
    const ep = reachable.get(id);
    if (!ep) return [];
    if (ep.depth === 0) return [ep];
    const liveAdds = getLiveAcceptedKeyAdds(id);
    if (liveAdds.length === 0) return [];
    const anc = ancestors.get(id) ?? new Set<string>();
    const acceptedRemovalsInAnc = (
      removalsByDevice.get(ep.signerDeviceId) ?? []
    ).filter(
      (r) =>
        anc.has(r.epochId) &&
        isAccepted(r.epochId) &&
        !defeatedRevocations.get(r.epochId)?.has(ep.signerDeviceId)
    );
    return (signerGrantEpochsByEpoch.get(id) ?? []).filter(
      (g) =>
        isAccepted(g.epochId) &&
        liveAdds.some(
          (k) => k.epochId === g.epochId || isAncestor(k.epochId, g.epochId)
        ) &&
        !acceptedRemovalsInAnc.some(
          (r) =>
            r.epochId === g.epochId ||
            isAncestor(g.epochId, r.epochId) ||
            isConcurrent(g.epochId, r.epochId)
        )
    );
  };

  const isGroundedEpoch = (id: string): boolean => {
    const ep = reachable.get(id);
    if (!ep) return false;
    if (ep.depth === 0) return true;
    const liveAdds = getLiveAcceptedKeyAdds(id);
    if (liveAdds.length === 0) return false;
    if (isLeafRotationOnly(ep)) return true;
    return getLiveAcceptedGrants(id).length > 0;
  };

  const getDynamicSeniority = async (
    id: string
  ): Promise<AdminSeniorityRank> => {
    const ep = reachable.get(id);
    if (!ep) {
      return {
        deviceId: '',
        grantDepth: Number.MAX_SAFE_INTEGER,
        isFounder: 1,
        tieHash: 'f'.repeat(64),
      };
    }
    const grants = getLiveAcceptedGrants(id);
    let best: AdminSeniorityRank | null = null;
    for (const g of grants) {
      const rank = await getSeniorityForGrant(g, ep.signerDeviceId);
      if (!best || compareSeniorityRanks(rank, best) < 0) best = rank;
    }
    return (
      best ?? {
        deviceId: ep.signerDeviceId,
        grantDepth: Number.MAX_SAFE_INTEGER,
        isFounder: 1,
        tieHash: 'f'.repeat(64),
      }
    );
  };

  const excludeEpochAndDependents = (
    targetId: string,
    winningEpochId: string,
    reason: 'compromised-admin-branch-excluded' | 'mutual-admin-tiebreak'
  ): void => {
    const queue: Array<{
      id: string;
      kind: 'compromised-admin-branch-excluded' | 'mutual-admin-tiebreak';
      winner: string;
    }> = [{ id: targetId, kind: reason, winner: winningEpochId }];

    while (queue.length > 0) {
      const item = queue.shift();
      if (!item || !remaining.has(item.id)) continue;
      remaining.delete(item.id);
      excludedEpochIds.add(item.id);
      const ep = reachable.get(item.id);
      if (ep) {
        conflicts.push({
          deviceId: ep.signerDeviceId,
          kind: item.kind,
          winningEpochId: item.winner,
        });
      }
      for (const candId of [...remaining]) {
        const cand = reachable.get(candId);
        if (!cand || cand.depth === 0) continue;
        const grants = signerGrantEpochsByEpoch.get(candId) ?? [];
        const keyAdds = signerKeyAddEpochsByEpoch.get(candId) ?? [];
        if (
          keyAdds.every((k) => excludedEpochIds.has(k.epochId)) ||
          (!isLeafRotationOnly(cand) &&
            grants.every((g) => excludedEpochIds.has(g.epochId)))
        ) {
          queue.push({
            id: candId,
            kind: 'compromised-admin-branch-excluded',
            winner: item.winner,
          });
        }
      }
    }
  };

  // Prune epochs in `remaining` that can NEVER become grounded (e.g. unauthorized
  // read-only/edit devices attempting admin ops or signers whose grants were already
  // invalidated by accepted revocations). This ensures ungrounded/unauthorized epochs
  // can never veto or deadlock legitimate admin branches.
  const pruneUngroundable = (): boolean => {
    const possiblyGroundable = new Set<string>();
    for (const id of remaining) {
      const ep = reachable.get(id);
      if (ep?.depth === 0) possiblyGroundable.add(id);
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const id of remaining) {
        if (possiblyGroundable.has(id)) continue;
        const ep = reachable.get(id);
        if (!ep) continue;
        const anc = ancestors.get(id) ?? new Set<string>();
        const acceptedRevokesInAnc = (
          revokesByDevice.get(ep.signerDeviceId) ?? []
        ).filter(
          (r) =>
            anc.has(r.epochId) &&
            isAccepted(r.epochId) &&
            !defeatedRevocations.get(r.epochId)?.has(ep.signerDeviceId)
        );
        const liveOrPendingAdds = (
          signerKeyAddEpochsByEpoch.get(id) ?? []
        ).filter(
          (k) =>
            (isAccepted(k.epochId) || possiblyGroundable.has(k.epochId)) &&
            !acceptedRevokesInAnc.some(
              (r) =>
                r.epochId === k.epochId ||
                isAncestor(k.epochId, r.epochId) ||
                isConcurrent(k.epochId, r.epochId)
            )
        );
        if (liveOrPendingAdds.length === 0) continue;
        if (isLeafRotationOnly(ep)) {
          possiblyGroundable.add(id);
          changed = true;
          continue;
        }
        const acceptedRemovalsInAnc = (
          removalsByDevice.get(ep.signerDeviceId) ?? []
        ).filter(
          (r) =>
            anc.has(r.epochId) &&
            isAccepted(r.epochId) &&
            !defeatedRevocations.get(r.epochId)?.has(ep.signerDeviceId)
        );
        const hasViableGrant = (signerGrantEpochsByEpoch.get(id) ?? []).some(
          (g) =>
            (isAccepted(g.epochId) || possiblyGroundable.has(g.epochId)) &&
            liveOrPendingAdds.some(
              (k) => k.epochId === g.epochId || isAncestor(k.epochId, g.epochId)
            ) &&
            !acceptedRemovalsInAnc.some(
              (r) =>
                r.epochId === g.epochId ||
                isAncestor(g.epochId, r.epochId) ||
                isConcurrent(g.epochId, r.epochId)
            )
        );
        if (hasViableGrant) {
          possiblyGroundable.add(id);
          changed = true;
        }
      }
    }

    let prunedAny = false;
    for (const id of [...remaining]) {
      if (!possiblyGroundable.has(id)) {
        prunedAny = true;
        excludeEpochAndDependents(
          id,
          genesis.epochId,
          'compromised-admin-branch-excluded'
        );
      }
    }
    return prunedAny;
  };

  while (remaining.size > 0) {
    if (pruneUngroundable()) continue;

    const inDegZero: string[] = [];
    for (const id of remaining) {
      if (!isGroundedEpoch(id)) continue;
      let hasAttacker = false;
      for (const attackerId of attackedBy.get(id) ?? []) {
        if (remaining.has(attackerId)) {
          hasAttacker = true;
          break;
        }
      }
      if (!hasAttacker) inDegZero.push(id);
    }

    if (inDegZero.length > 0) {
      inDegZero.sort((a, b) => {
        const ea = reachable.get(a);
        const eb = reachable.get(b);
        if (!ea || !eb) return compareStrings(a, b);
        return ea.depth !== eb.depth
          ? ea.depth - eb.depth
          : compareStrings(a, b);
      });
      for (const id of inDegZero) remaining.delete(id);
      for (const id of inDegZero) {
        for (const targetId of [...(attacks.get(id) ?? [])].sort(
          compareStrings
        )) {
          if (remaining.has(targetId)) {
            excludeEpochAndDependents(
              targetId,
              id,
              'compromised-admin-branch-excluded'
            );
          }
        }
      }
      continue;
    }

    // Build combined blocking graph (attacks + grounding dependencies) so mixed
    // cycles like eA1 --(grounds)--> eC --(attacks)--> eB --(attacks)--> eA1
    // resolve cleanly by highest-seniority grounded admin instead of deadlocking.
    const blockingEdges = new Map<string, Set<string>>();
    for (const id of remaining) {
      const edges = new Set<string>();
      for (const target of attacks.get(id) ?? []) {
        if (remaining.has(target)) edges.add(target);
      }
      blockingEdges.set(id, edges);
    }
    for (const id of remaining) {
      if (isGroundedEpoch(id)) continue;
      const ep = reachable.get(id);
      if (!ep) continue;
      const deps = isLeafRotationOnly(ep)
        ? (signerKeyAddEpochsByEpoch.get(id) ?? [])
        : [
            ...(signerKeyAddEpochsByEpoch.get(id) ?? []),
            ...(signerGrantEpochsByEpoch.get(id) ?? []),
          ];
      for (const dep of deps) {
        if (remaining.has(dep.epochId)) {
          blockingEdges.get(dep.epochId)?.add(id);
        }
      }
    }

    // Restrict Step 2 cycle tie-breaking STRICTLY to grounded nodes participating in a directed cycle!
    // Prevents a disjoint B<->C cycle from ever rescuing a unilaterally revoked founder A.
    const cycleNodes = findNodesInDirectedCycle(remaining, blockingEdges);
    let winnerId: string | null = null;
    let winnerRank: AdminSeniorityRank | null = null;
    for (const id of cycleNodes) {
      if (!isGroundedEpoch(id)) continue;
      const rankA = await getDynamicSeniority(id);
      if (winnerId === null || winnerRank === null) {
        winnerId = id;
        winnerRank = rankA;
        continue;
      }
      const cmp = compareSeniorityRanks(rankA, winnerRank);
      if (cmp < 0) {
        winnerId = id;
        winnerRank = rankA;
      } else if (cmp === 0) {
        const ea = reachable.get(id);
        const eb = reachable.get(winnerId);
        if (
          ea &&
          eb &&
          (ea.depth < eb.depth ||
            (ea.depth === eb.depth && compareStrings(id, winnerId) < 0))
        ) {
          winnerId = id;
          winnerRank = rankA;
        }
      }
    }

    if (winnerId === null) {
      for (const id of [...remaining]) {
        excludeEpochAndDependents(
          id,
          genesis.epochId,
          'compromised-admin-branch-excluded'
        );
      }
      break;
    }

    const chosenId = winnerId;
    const chosenEpoch = reachable.get(chosenId);
    remaining.delete(chosenId);

    if (chosenEpoch) {
      for (const attackerId of [...(attackedBy.get(chosenId) ?? [])]) {
        if (!remaining.has(attackerId)) continue;
        let set = defeatedRevocations.get(attackerId);
        if (!set) {
          set = new Set();
          defeatedRevocations.set(attackerId, set);
        }
        set.add(chosenEpoch.signerDeviceId);
        const attackerTargets = attacks.get(attackerId);
        if (attackerTargets) {
          for (const tId of [...attackerTargets]) {
            if (
              reachable.get(tId)?.signerDeviceId === chosenEpoch.signerDeviceId
            ) {
              attackerTargets.delete(tId);
              attackedBy.get(tId)?.delete(attackerId);
            }
          }
        }
      }
    }

    for (const targetId of [...(attacks.get(chosenId) ?? [])].sort(
      compareStrings
    )) {
      if (remaining.has(targetId)) {
        excludeEpochAndDependents(targetId, chosenId, 'mutual-admin-tiebreak');
      }
    }
  }

  const activeEpochs = ordered.filter((e) => !excludedEpochIds.has(e.epochId));

  const materializeMembers = (): {
    readonly members: RatchetEpochMember[];
    readonly revokedDeviceIds: string[];
  } => {
    const activeRevokesByDevice = new Map<string, RatchetEpochLike[]>();
    for (const ep of activeEpochs) {
      const defeated = defeatedRevocations.get(ep.epochId);
      for (const op of ep.ops) {
        if (op.kind === 'revoke' && !defeated?.has(op.deviceId)) {
          const list = activeRevokesByDevice.get(op.deviceId) ?? [];
          list.push(ep);
          activeRevokesByDevice.set(op.deviceId, list);
        }
      }
    }

    const memberByDevice = new Map<
      string,
      {
        agreementPublicKey: string;
        deviceId: string;
        leafIndex: number;
        role: E2eeMemberRole;
        signingPublicKey: string;
      }
    >();
    const usedLeaves = new Set<number>();
    const survivingRevoked = new Set<string>();
    const roleOpsByDevice = new Map<
      string,
      Array<{ readonly epochId: string; readonly role: E2eeMemberRole }>
    >();

    const allocateLeaf = (): number => {
      let idx = 0;
      while (usedLeaves.has(idx)) idx += 1;
      usedLeaves.add(idx);
      return idx;
    };

    for (const ep of activeEpochs) {
      const defeated = defeatedRevocations.get(ep.epochId);
      for (const op of sortMembershipOps(ep.ops)) {
        if (op.kind === 'add') {
          if (!isValidE2eeRole(op.member.role)) continue;
          const revEpochs = activeRevokesByDevice.get(op.member.deviceId) ?? [];
          const concurrentRevoke = revEpochs.find(
            (r) =>
              r.epochId === ep.epochId || isConcurrent(r.epochId, ep.epochId)
          );
          if (concurrentRevoke) {
            survivingRevoked.add(op.member.deviceId);
            conflicts.push({
              deviceId: op.member.deviceId,
              kind: 'revoke-beats-add',
              winningEpochId: concurrentRevoke.epochId,
            });
            continue;
          }
          survivingRevoked.delete(op.member.deviceId);
          const existing = memberByDevice.get(op.member.deviceId);
          if (existing) {
            existing.agreementPublicKey = op.member.agreementPublicKey;
            existing.signingPublicKey = op.member.signingPublicKey;
            const list = roleOpsByDevice.get(op.member.deviceId) ?? [];
            list.push({ epochId: ep.epochId, role: op.member.role });
            roleOpsByDevice.set(op.member.deviceId, list);
          } else {
            memberByDevice.set(op.member.deviceId, {
              agreementPublicKey: op.member.agreementPublicKey,
              deviceId: op.member.deviceId,
              leafIndex: allocateLeaf(),
              role: op.member.role,
              signingPublicKey: op.member.signingPublicKey,
            });
            roleOpsByDevice.set(op.member.deviceId, [
              { epochId: ep.epochId, role: op.member.role },
            ]);
          }
        } else if (op.kind === 'revoke') {
          if (defeated?.has(op.deviceId)) continue;
          const existing = memberByDevice.get(op.deviceId);
          if (existing) {
            usedLeaves.delete(existing.leafIndex);
            memberByDevice.delete(op.deviceId);
          }
          roleOpsByDevice.delete(op.deviceId);
          survivingRevoked.add(op.deviceId);
        } else if (op.kind === 'set-role') {
          if (defeated?.has(op.deviceId)) continue;
          if (!isValidE2eeRole(op.role)) continue;
          if (!memberByDevice.has(op.deviceId)) continue;
          const list = roleOpsByDevice.get(op.deviceId) ?? [];
          list.push({ epochId: ep.epochId, role: op.role });
          roleOpsByDevice.set(op.deviceId, list);
        } else if (op.kind === 'rotate-leaf-key') {
          const existing = memberByDevice.get(op.deviceId);
          if (existing) existing.agreementPublicKey = op.agreementPublicKey;
        }
      }
    }

    // Causal-dominance role resolution: lowest privilege wins across concurrent maximal
    // adds/set-roles whose epoch is NOT causally before or concurrent with any active revoke.
    for (const [deviceId, member] of memberByDevice) {
      const revEpochs = activeRevokesByDevice.get(deviceId) ?? [];
      const causalOps: Array<{
        readonly epochId: string;
        readonly role: E2eeMemberRole;
      }> = [];
      for (const ep of activeEpochs) {
        const defeated = defeatedRevocations.get(ep.epochId);
        const supersededByRevoke = revEpochs.some(
          (r) =>
            r.epochId === ep.epochId ||
            isAncestor(ep.epochId, r.epochId) ||
            isConcurrent(ep.epochId, r.epochId)
        );
        if (supersededByRevoke) continue;
        for (const op of sortMembershipOps(ep.ops)) {
          if (
            op.kind === 'add' &&
            op.member.deviceId === deviceId &&
            isValidE2eeRole(op.member.role)
          ) {
            causalOps.push({ epochId: ep.epochId, role: op.member.role });
          } else if (
            op.kind === 'set-role' &&
            op.deviceId === deviceId &&
            !defeated?.has(deviceId) &&
            isValidE2eeRole(op.role)
          ) {
            causalOps.push({ epochId: ep.epochId, role: op.role });
          }
        }
      }
      if (causalOps.length === 0) continue;
      const maximal = causalOps.filter(
        (o) =>
          !causalOps.some(
            (other) =>
              other.epochId !== o.epochId &&
              isAncestor(o.epochId, other.epochId)
          )
      );
      if (maximal.length === 0) continue;
      let lowestRank = 3;
      let winnerEpoch = maximal[0].epochId;
      for (const m of maximal) {
        const r = ROLE_RANK.get(m.role) ?? 1;
        if (r < lowestRank) {
          lowestRank = r;
          winnerEpoch = m.epochId;
        }
      }
      const resolvedRole = roleFromRank(lowestRank);
      if (maximal.length > 1 && resolvedRole !== member.role) {
        conflicts.push({
          deviceId,
          kind: 'role-downgrade-wins',
          winningEpochId: winnerEpoch,
        });
      }
      member.role = resolvedRole;
    }

    return {
      members: [...memberByDevice.values()].sort(
        (a, b) => a.leafIndex - b.leafIndex
      ),
      revokedDeviceIds: [...survivingRevoked].sort(),
    };
  };

  let materialized = materializeMembers();

  if (!materialized.members.some((m) => m.role === 'admin')) {
    const selfDemotes = activeEpochs.filter(
      (e) =>
        !defeatedRevocations.get(e.epochId)?.has(e.signerDeviceId) &&
        e.ops.some(
          (op) =>
            (op.kind === 'set-role' &&
              op.deviceId === e.signerDeviceId &&
              isValidE2eeRole(op.role) &&
              op.role !== 'admin') ||
            (op.kind === 'revoke' && op.deviceId === e.signerDeviceId)
        )
    );
    if (selfDemotes.length > 0) {
      const rankEntries = await Promise.all(
        selfDemotes.map(
          async (e) =>
            [e.epochId, await getDynamicSeniority(e.epochId)] as const
        )
      );
      const rankById = new Map<string, AdminSeniorityRank>(rankEntries);
      selfDemotes.sort((a, b) => {
        const ra = rankById.get(a.epochId);
        const rb = rankById.get(b.epochId);
        if (ra && rb) {
          const cmp = compareSeniorityRanks(ra, rb);
          if (cmp !== 0) return cmp;
        }
        return compareStrings(a.epochId, b.epochId);
      });
      const keep = selfDemotes[0];
      let set = defeatedRevocations.get(keep.epochId);
      if (!set) {
        set = new Set();
        defeatedRevocations.set(keep.epochId, set);
      }
      set.add(keep.signerDeviceId);
      conflicts.push({
        deviceId: keep.signerDeviceId,
        kind: 'mutual-admin-tiebreak',
        winningEpochId: keep.epochId,
      });
      materialized = materializeMembers();
    }
  }

  return {
    conflictResolutions: conflicts,
    excludedEpochIds,
    members: materialized.members,
    revokedDeviceIds: materialized.revokedDeviceIds,
  };
}
