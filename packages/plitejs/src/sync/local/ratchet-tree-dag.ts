import type {
  E2eeMemberRole,
  EpochMembershipOp,
  RatchetConflictResolution,
  RatchetEpochLike,
  RatchetEpochMember,
} from './ratchet-tree';
import {
  type AdminSeniorityRank,
  type CausalAuthorityDagState,
  DOMAIN_SENIORITY,
  ROLE_WEIGHT,
  applySingleParentOps,
  compareSeniority,
  compareStrings,
  finalizeCausalAuthorityDag,
  mustGet,
  sha256HexFields,
  sortMembershipOps,
  validateAndOrderDagEpochs,
} from './ratchet-tree-dag-ops';

export { type CausalAuthorityDagState, sortMembershipOps };

export const resolveCausalAuthorityDag = async (
  epochs: readonly RatchetEpochLike[],
  trustedGenesisEpochId: string
): Promise<
  | Readonly<{ ok: true; state: CausalAuthorityDagState }>
  | Readonly<{ failedEpochId?: string; message: string; ok: false }>
> => {
  const validated = validateAndOrderDagEpochs(epochs, trustedGenesisEpochId);

  if (!validated.ok) return validated;
  const { ancestorsByEpochId, byId, genesis, ordered } = validated;

  // Precompute ungrindable admin grant seniority hashes for every (epoch, adminDeviceId) grant.
  const adminGrantEpochsByDevice = new Map<string, RatchetEpochLike[]>();
  const seniorityCache = new Map<string, AdminSeniorityRank>();

  const getSeniorityForGrant = async (
    grantEpoch: RatchetEpochLike,
    deviceId: string
  ): Promise<AdminSeniorityRank> => {
    const key = `${grantEpoch.epochId}:${deviceId}`;
    const existing = seniorityCache.get(key);

    if (existing) return existing;
    const isFounder =
      grantEpoch.depth === 0 && deviceId === genesis.signerDeviceId ? 0 : 1;
    const tieHash = await sha256HexFields([
      DOMAIN_SENIORITY,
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

  const memberAddEpochsByDevice = new Map<string, RatchetEpochLike[]>();

  for (const epoch of ordered) {
    for (const op of epoch.ops) {
      if (op.kind === 'add') {
        const addList = memberAddEpochsByDevice.get(op.member.deviceId) ?? [];

        addList.push(epoch);
        memberAddEpochsByDevice.set(op.member.deviceId, addList);
      }
      if (
        (op.kind === 'add' && op.member.role === 'admin') ||
        (op.kind === 'set-role' && op.role === 'admin')
      ) {
        const devId = op.kind === 'add' ? op.member.deviceId : op.deviceId;
        const list = adminGrantEpochsByDevice.get(devId) ?? [];

        list.push(epoch);
        adminGrantEpochsByDevice.set(devId, list);
      }
    }
  }

  const membersByEpochId = new Map<string, readonly RatchetEpochMember[]>();
  const verifiedSignerKeyByEpoch = new Map<string, string>();

  // Helper: evaluate a subgraph `subEpochIds` (subset of `ordered`, closed downward under ancestors)
  // to produce `{ excludedEpochIds, defeatedRevocations, members, conflictResolutions }`.
  const evaluateSubgraph = async (
    subEpochIds: ReadonlySet<string>,
    preferredLeafByDevice?: ReadonlyMap<string, number>
  ): Promise<
    Readonly<{
      conflictResolutions: readonly RatchetConflictResolution[];
      defeatedRevocations: ReadonlyMap<string, ReadonlySet<string>>;
      excludedEpochIds: ReadonlySet<string>;
      members: readonly RatchetEpochMember[];
      revokedDeviceIds: ReadonlySet<string>;
    }>
  > => {
    const subOrdered = ordered.filter((e) => subEpochIds.has(e.epochId));
    const isAncestor = (aId: string, bId: string): boolean =>
      ancestorsByEpochId.get(bId)?.has(aId) ?? false;
    const isConcurrent = (aId: string, bId: string): boolean =>
      aId !== bId && !isAncestor(aId, bId) && !isAncestor(bId, aId);

    // Map each epoch in subOrdered to its signer's best (most senior) admin grant in its own causal past,
    // and track the maximal `add` epoch(s) in its causal past that introduced the signer's signing key.
    const signerSeniorityByEpoch = new Map<string, AdminSeniorityRank>();
    const signerGrantEpochsByEpoch = new Map<string, readonly string[]>();
    const signerKeyAddEpochsByEpoch = new Map<string, readonly string[]>();

    for (const epoch of subOrdered) {
      if (epoch.depth === 0) {
        signerSeniorityByEpoch.set(
          epoch.epochId,
          await getSeniorityForGrant(epoch, epoch.signerDeviceId)
        );
        signerGrantEpochsByEpoch.set(epoch.epochId, [epoch.epochId]);
        signerKeyAddEpochsByEpoch.set(epoch.epochId, [epoch.epochId]);
        continue;
      }
      const anc = mustGet(ancestorsByEpochId, epoch.epochId, 'ancestors');
      const expectedSignerKey = verifiedSignerKeyByEpoch.get(epoch.epochId);
      const ancAddsAll = (
        memberAddEpochsByDevice.get(epoch.signerDeviceId) ?? []
      ).filter((a) => anc.has(a.epochId));
      const ancAddsMatchingKey =
        expectedSignerKey !== undefined
          ? ancAddsAll.filter((a) =>
              a.ops.some(
                (op) =>
                  op.kind === 'add' &&
                  op.member.deviceId === epoch.signerDeviceId &&
                  op.member.signingPublicKey === expectedSignerKey
              )
            )
          : ancAddsAll;
      const effectiveAdds =
        ancAddsMatchingKey.length > 0 ? ancAddsMatchingKey : ancAddsAll;
      const maximalAddIds = effectiveAdds
        .filter(
          (a) =>
            !effectiveAdds.some(
              (other) =>
                other.epochId !== a.epochId &&
                isAncestor(a.epochId, other.epochId)
            )
        )
        .map((a) => a.epochId);

      signerKeyAddEpochsByEpoch.set(epoch.epochId, maximalAddIds);

      // Only admin grants at or descending from the active signing-key `add` epoch(s)
      // count toward this epoch's authority and seniority (a re-added device key never
      // inherits pre-revocation founder seniority).
      const grants = (
        adminGrantEpochsByDevice.get(epoch.signerDeviceId) ?? []
      ).filter(
        (g) =>
          anc.has(g.epochId) &&
          maximalAddIds.some(
            (addId) => addId === g.epochId || isAncestor(addId, g.epochId)
          )
      );
      const grantIds = grants.map((g) => g.epochId);

      signerGrantEpochsByEpoch.set(epoch.epochId, grantIds);
      let best: AdminSeniorityRank | null = null;

      for (const g of grants) {
        const rank = await getSeniorityForGrant(g, epoch.signerDeviceId);

        if (!best || compareSeniority(rank, best) < 0) {
          best = rank;
        }
      }
      signerSeniorityByEpoch.set(
        epoch.epochId,
        best ?? {
          deviceId: epoch.signerDeviceId,
          grantDepth: Number.MAX_SAFE_INTEGER,
          isFounder: 1,
          tieHash: 'f'.repeat(64),
        }
      );
    }

    // Collect admin-revoking/downgrading targets per epoch.
    const adminRemovalsByEpoch = new Map<string, Set<string>>();

    for (const epoch of subOrdered) {
      const removed = new Set<string>();

      for (const op of epoch.ops) {
        if (op.kind === 'revoke') {
          removed.add(op.deviceId);
        } else if (op.kind === 'set-role' && op.role !== 'admin') {
          removed.add(op.deviceId);
        }
      }
      adminRemovalsByEpoch.set(epoch.epochId, removed);
    }

    // Directed concurrent attack edges: E1 -> E2 iff E1 || E2 and E1 revokes/downgrades E2's signer
    // (or revokes/downgrades the grantor of every concurrent promotion of E2's signer).
    const attacks = new Map<string, Set<string>>();
    const attackedBy = new Map<string, Set<string>>();

    for (const e of subOrdered) {
      attacks.set(e.epochId, new Set());
      attackedBy.set(e.epochId, new Set());
    }

    for (const e1 of subOrdered) {
      const removed = mustGet(
        adminRemovalsByEpoch,
        e1.epochId,
        'admin removals'
      );

      if (removed.size === 0) continue;
      for (const e2 of subOrdered) {
        if (!isConcurrent(e1.epochId, e2.epochId)) continue;
        if (removed.has(e2.signerDeviceId)) {
          mustGet(attacks, e1.epochId, 'attacks').add(e2.epochId);
          mustGet(attackedBy, e2.epochId, 'attackedBy').add(e1.epochId);
        }
      }
    }

    const remaining = new Set<string>(subOrdered.map((e) => e.epochId));
    const excluded = new Set<string>();
    const defeatedRevocations = new Map<string, Set<string>>();
    const conflicts: RatchetConflictResolution[] = [];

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
        excluded.add(item.id);
        const epoch = mustGet(byId, item.id, 'epoch');

        conflicts.push({
          deviceId: epoch.signerDeviceId,
          kind: item.kind,
          winningEpochId: item.winner,
        });

        // Transitive exclusion: any remaining epoch whose signer has NO non-excluded admin grant
        // or whose signer's signing-key introduction `add` epoch(s) are all excluded is also excluded.
        for (const candId of [...remaining]) {
          const cand = mustGet(byId, candId, 'candidate epoch');

          if (cand.depth === 0) continue;
          const grants = signerGrantEpochsByEpoch.get(candId) ?? [];
          const keyAdds = signerKeyAddEpochsByEpoch.get(candId) ?? [];

          if (
            (grants.length > 0 && grants.every((gid) => excluded.has(gid))) ||
            (keyAdds.length > 0 && keyAdds.every((kid) => excluded.has(kid)))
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

    while (remaining.size > 0) {
      // Step 1: grounded in-degree-0 nodes (no remaining epoch attacks them, and if non-genesis,
      // at least one of their signer's admin grants AND signing-key `add` epochs is already accepted).
      const inDegZero: string[] = [];

      for (const id of remaining) {
        const ep = mustGet(byId, id, 'remaining epoch');

        if (ep.depth > 0) {
          const grants = signerGrantEpochsByEpoch.get(id) ?? [];
          const hasAcceptedGrant = grants.some(
            (gid) => !remaining.has(gid) && !excluded.has(gid)
          );
          const keyAdds = signerKeyAddEpochsByEpoch.get(id) ?? [];
          const hasAcceptedKeyAdd = keyAdds.some(
            (kid) => !remaining.has(kid) && !excluded.has(kid)
          );

          if (!hasAcceptedGrant || !hasAcceptedKeyAdd) continue;
        }
        let hasAttacker = false;

        for (const attackerId of mustGet(attackedBy, id, 'attackedBy')) {
          if (remaining.has(attackerId)) {
            hasAttacker = true;
            break;
          }
        }
        if (!hasAttacker) {
          inDegZero.push(id);
        }
      }

      if (inDegZero.length > 0) {
        inDegZero.sort((a, b) => {
          const ea = mustGet(byId, a, 'epoch');
          const eb = mustGet(byId, b, 'epoch');

          return ea.depth !== eb.depth
            ? ea.depth - eb.depth
            : compareStrings(a, b);
        });
        for (const id of inDegZero) {
          remaining.delete(id);
        }
        for (const id of inDegZero) {
          const targets = [...mustGet(attacks, id, 'attacks')].sort(
            compareStrings
          );

          for (const targetId of targets) {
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

      // Step 2: cycle breaking via strict pre-fork seniority total order, restricted to
      // grounded epochs whose signer already has an accepted admin grant AND accepted key-add.
      const isGroundedEpoch = (id: string): boolean => {
        const ep = mustGet(byId, id, 'remaining epoch');

        if (ep.depth === 0) return true;
        const grants = signerGrantEpochsByEpoch.get(id) ?? [];
        const hasAcceptedGrant = grants.some(
          (gid) => !remaining.has(gid) && !excluded.has(gid)
        );
        const keyAdds = signerKeyAddEpochsByEpoch.get(id) ?? [];
        const hasAcceptedKeyAdd = keyAdds.some(
          (kid) => !remaining.has(kid) && !excluded.has(kid)
        );

        return hasAcceptedGrant && hasAcceptedKeyAdd;
      };

      let winnerId: string | null = null;

      for (const id of remaining) {
        if (!isGroundedEpoch(id)) continue;
        if (winnerId === null) {
          winnerId = id;
          continue;
        }
        const rankA = mustGet(signerSeniorityByEpoch, id, 'seniority');
        const rankB = mustGet(signerSeniorityByEpoch, winnerId, 'seniority');
        const cmp = compareSeniority(rankA, rankB);

        if (cmp < 0) {
          winnerId = id;
        } else if (cmp === 0) {
          const ea = mustGet(byId, id, 'epoch');
          const eb = mustGet(byId, winnerId, 'epoch');

          if (
            ea.depth < eb.depth ||
            (ea.depth === eb.depth && compareStrings(id, winnerId) < 0)
          ) {
            winnerId = id;
          }
        }
      }

      if (winnerId === null) {
        // Any epochs still remaining have no grounded accepted grant/key-add -> exclude them.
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
      const chosenEpoch = mustGet(byId, chosenId, 'chosen epoch');

      remaining.delete(chosenId);

      // Defeat incoming cycle attack edges targeting `chosenEpoch.signerDeviceId`,
      // including any attack edges from `attackerId` onto subsequent epochs signed by the winning admin.
      for (const attackerId of [
        ...mustGet(attackedBy, chosenId, 'attackedBy'),
      ]) {
        if (!remaining.has(attackerId)) continue;
        let set = defeatedRevocations.get(attackerId);

        if (!set) {
          set = new Set();
          defeatedRevocations.set(attackerId, set);
        }
        set.add(chosenEpoch.signerDeviceId);

        const attackerTargets = mustGet(attacks, attackerId, 'attacks');

        for (const tId of [...attackerTargets]) {
          if (byId.get(tId)?.signerDeviceId === chosenEpoch.signerDeviceId) {
            attackerTargets.delete(tId);
            attackedBy.get(tId)?.delete(attackerId);
          }
        }
      }

      const targets = [...mustGet(attacks, chosenId, 'attacks')].sort(
        compareStrings
      );

      for (const targetId of targets) {
        if (remaining.has(targetId)) {
          excludeEpochAndDependents(
            targetId,
            chosenId,
            'mutual-admin-tiebreak'
          );
        }
      }
    }

    // Replay all ops from non-excluded epochs using causal dominance (maximal non-dominated ops per device).
    const activeEpochs = subOrdered.filter((e) => !excluded.has(e.epochId));

    // Monotonic concurrent self-demotion guard: if a set of concurrent accepted epochs each
    // self-demote their own admin signer such that zero admins from their parent frontier survive
    // across the concurrent fork, defeat the single highest-seniority self-demotion. Because this
    // depends only on pairwise-concurrent epochs, it is strictly monotonic under later descendants.
    const selfDemoteEpochs = activeEpochs.filter(
      (e) =>
        !defeatedRevocations.get(e.epochId)?.has(e.signerDeviceId) &&
        e.ops.some(
          (op) =>
            op.kind === 'set-role' &&
            op.deviceId === e.signerDeviceId &&
            op.role !== 'admin'
        )
    );
    const resolvedSelfDemoteGroups = new Set<string>();

    for (const seedEpoch of selfDemoteEpochs) {
      const concurrentGroup = [
        seedEpoch,
        ...selfDemoteEpochs.filter((other) =>
          isConcurrent(seedEpoch.epochId, other.epochId)
        ),
      ].sort((a, b) => compareStrings(a.epochId, b.epochId));

      if (concurrentGroup.length < 2) continue;
      const groupKey = concurrentGroup.map((e) => e.epochId).join('\u0000');

      if (resolvedSelfDemoteGroups.has(groupKey)) continue;
      resolvedSelfDemoteGroups.add(groupKey);

      const groupSigners = new Set(
        concurrentGroup.map((e) => e.signerDeviceId)
      );
      const removedAcrossFork = new Set<string>(groupSigners);

      for (const e of activeEpochs) {
        if (
          concurrentGroup.some(
            (g) => g.epochId === e.epochId || isConcurrent(g.epochId, e.epochId)
          )
        ) {
          const defeated = defeatedRevocations.get(e.epochId);

          for (const op of e.ops) {
            if (op.kind === 'revoke' && !defeated?.has(op.deviceId)) {
              removedAcrossFork.add(op.deviceId);
            } else if (
              op.kind === 'set-role' &&
              op.role !== 'admin' &&
              !defeated?.has(op.deviceId)
            ) {
              removedAcrossFork.add(op.deviceId);
            }
          }
        }
      }

      // Check whether any other admin from the direct parents of `concurrentGroup` survives the fork.
      let survivingOtherAdmin = false;

      for (const gEpoch of concurrentGroup) {
        for (const pid of gEpoch.parentEpochIds) {
          for (const pm of membersByEpochId.get(pid) ?? []) {
            if (pm.role === 'admin' && !removedAcrossFork.has(pm.deviceId)) {
              survivingOtherAdmin = true;
              break;
            }
          }
          if (survivingOtherAdmin) break;
        }
        if (survivingOtherAdmin) break;
      }

      if (!survivingOtherAdmin) {
        let winner = concurrentGroup[0];

        for (let idx = 1; idx < concurrentGroup.length; idx += 1) {
          const cand = concurrentGroup[idx];
          const rA = mustGet(signerSeniorityByEpoch, cand.epochId, 'seniority');
          const rB = mustGet(
            signerSeniorityByEpoch,
            winner.epochId,
            'seniority'
          );
          const cmp = compareSeniority(rA, rB);

          if (
            cmp < 0 ||
            (cmp === 0 &&
              (cand.depth < winner.depth ||
                (cand.depth === winner.depth &&
                  compareStrings(cand.epochId, winner.epochId) < 0)))
          ) {
            winner = cand;
          }
        }

        let defeatedSet = defeatedRevocations.get(winner.epochId);

        if (!defeatedSet) {
          defeatedSet = new Set();
          defeatedRevocations.set(winner.epochId, defeatedSet);
        }
        defeatedSet.add(winner.signerDeviceId);
        conflicts.push({
          deviceId: winner.signerDeviceId,
          kind: 'mutual-admin-tiebreak',
          winningEpochId: winner.epochId,
        });
      }
    }

    type AuthOpRecord = Readonly<{
      epoch: RatchetEpochLike;
      op: EpochMembershipOp;
      seniority: AdminSeniorityRank;
    }>;

    const presenceOpsByDevice = new Map<string, AuthOpRecord[]>();
    const roleOpsByDevice = new Map<string, AuthOpRecord[]>();
    const leafKeyOpsByDevice = new Map<string, AuthOpRecord[]>();
    const identityKeysByDevice = new Map<string, AuthOpRecord[]>();

    for (const epoch of activeEpochs) {
      const defeated = defeatedRevocations.get(epoch.epochId);
      const seniority = mustGet(
        signerSeniorityByEpoch,
        epoch.epochId,
        'seniority'
      );

      for (const op of epoch.ops) {
        if (op.kind === 'add') {
          const devId = op.member.deviceId;
          const pList = presenceOpsByDevice.get(devId) ?? [];

          pList.push({ epoch, op, seniority });
          presenceOpsByDevice.set(devId, pList);
          const rList = roleOpsByDevice.get(devId) ?? [];

          rList.push({ epoch, op, seniority });
          roleOpsByDevice.set(devId, rList);
          const idList = identityKeysByDevice.get(devId) ?? [];

          idList.push({ epoch, op, seniority });
          identityKeysByDevice.set(devId, idList);
          const keyList = leafKeyOpsByDevice.get(devId) ?? [];

          keyList.push({ epoch, op, seniority });
          leafKeyOpsByDevice.set(devId, keyList);
        } else if (op.kind === 'revoke') {
          if (defeated?.has(op.deviceId)) continue;
          const pList = presenceOpsByDevice.get(op.deviceId) ?? [];

          pList.push({ epoch, op, seniority });
          presenceOpsByDevice.set(op.deviceId, pList);
        } else if (op.kind === 'set-role') {
          if (op.role !== 'admin' && defeated?.has(op.deviceId)) continue;
          const rList = roleOpsByDevice.get(op.deviceId) ?? [];

          rList.push({ epoch, op, seniority });
          roleOpsByDevice.set(op.deviceId, rList);
        } else if (op.kind === 'rotate-leaf-key') {
          const keyList = leafKeyOpsByDevice.get(op.deviceId) ?? [];

          keyList.push({ epoch, op, seniority });
          leafKeyOpsByDevice.set(op.deviceId, keyList);
        }
      }
    }

    const maximalRecords = (records: readonly AuthOpRecord[]): AuthOpRecord[] =>
      records.filter(
        (rec) =>
          !records.some(
            (other) =>
              other.epoch.epochId !== rec.epoch.epochId &&
              isAncestor(rec.epoch.epochId, other.epoch.epochId)
          )
      );

    const activeDraftMembers: Array<{
      agreementPublicKey: string;
      deviceId: string;
      firstEpochId: string;
      role: E2eeMemberRole;
      signingPublicKey: string;
    }> = [];
    const revokedDeviceIds = new Set<string>();

    const allDeviceIds = [...presenceOpsByDevice.keys()].sort(compareStrings);

    for (const deviceId of allDeviceIds) {
      const presenceRecs = mustGet(
        presenceOpsByDevice,
        deviceId,
        'presence ops'
      );
      const maxPresence = maximalRecords(presenceRecs);

      if (maxPresence.length === 0) continue;

      const revokes = maxPresence.filter((r) => r.op.kind === 'revoke');
      const adds = maxPresence.filter((r) => r.op.kind === 'add');

      if (revokes.length > 0 || adds.length === 0) {
        revokedDeviceIds.add(deviceId);
        if (adds.length > 0 && revokes.length > 0) {
          const winningRevoke = [...revokes].sort((a, b) =>
            compareStrings(a.epoch.epochId, b.epoch.epochId)
          )[0];

          conflicts.push({
            deviceId,
            kind: 'revoke-beats-add',
            winningEpochId: winningRevoke.epoch.epochId,
          });
        }
        continue;
      }

      // Compute role from non-dominated `add` / `set-role` records; lowest privilege wins across concurrent maximal ops.
      const maxRoleRecs = maximalRecords(roleOpsByDevice.get(deviceId) ?? []);
      let chosenRole: E2eeMemberRole | null = null;
      let roleWinnerEpochId =
        maxRoleRecs[0]?.epoch.epochId ?? adds[0].epoch.epochId;
      let sawRoleConflict = false;

      for (const rec of maxRoleRecs) {
        const r =
          rec.op.kind === 'add'
            ? rec.op.member.role
            : rec.op.kind === 'set-role'
              ? rec.op.role
              : null;

        if (!r) continue;
        if (chosenRole === null) {
          chosenRole = r;
          roleWinnerEpochId = rec.epoch.epochId;
        } else if (r !== chosenRole) {
          sawRoleConflict = true;
          if (
            ROLE_WEIGHT[r] < ROLE_WEIGHT[chosenRole] ||
            (ROLE_WEIGHT[r] === ROLE_WEIGHT[chosenRole] &&
              compareStrings(rec.epoch.epochId, roleWinnerEpochId) < 0)
          ) {
            chosenRole = r;
            roleWinnerEpochId = rec.epoch.epochId;
          }
        }
      }
      if (!chosenRole) continue;
      if (sawRoleConflict) {
        conflicts.push({
          deviceId,
          kind: 'role-downgrade-wins',
          winningEpochId: roleWinnerEpochId,
        });
      }

      // Latest non-dominated identity keys (`add`) & leaf agreement key (`add` or `rotate-leaf-key`).
      const idRecs = maximalRecords(identityKeysByDevice.get(deviceId) ?? []);

      if (idRecs.length === 0) continue;
      idRecs.sort((a, b) => {
        const sc = compareSeniority(a.seniority, b.seniority);

        return sc !== 0 ? sc : compareStrings(a.epoch.epochId, b.epoch.epochId);
      });
      const chosenAdd = idRecs[0].op as Extract<
        EpochMembershipOp,
        { kind: 'add' }
      >;

      const keyRecs = maximalRecords(leafKeyOpsByDevice.get(deviceId) ?? []);

      keyRecs.sort((a, b) => {
        const sc = compareSeniority(a.seniority, b.seniority);

        return sc !== 0 ? sc : compareStrings(a.epoch.epochId, b.epoch.epochId);
      });
      const latestKeyOp = keyRecs[0]?.op;
      const agreementPublicKey =
        latestKeyOp?.kind === 'rotate-leaf-key'
          ? latestKeyOp.agreementPublicKey
          : latestKeyOp?.kind === 'add'
            ? latestKeyOp.member.agreementPublicKey
            : chosenAdd.member.agreementPublicKey;

      activeDraftMembers.push({
        agreementPublicKey,
        deviceId,
        firstEpochId: idRecs[0].epoch.epochId,
        role: chosenRole,
        signingPublicKey: chosenAdd.member.signingPublicKey,
      });
    }

    // Deterministic leaf index assignment:
    // Preserve existing preferred leaf indices when unique; on concurrent slot collision, lowest deviceId keeps the slot
    // and colliding devices relocate to lowest free slot.
    const usedSlots = new Set<number>();
    const assignedMembers: RatchetEpochMember[] = [];
    const needsSlot: typeof activeDraftMembers = [];

    // First pass: assign devices that have a preferredLeafByDevice slot, sorted by deviceId so lowest deviceId wins collisions.
    const byDeviceSorted = [...activeDraftMembers].sort((a, b) =>
      compareStrings(a.deviceId, b.deviceId)
    );

    if (preferredLeafByDevice) {
      for (const m of byDeviceSorted) {
        const pref = preferredLeafByDevice.get(m.deviceId);

        if (pref !== undefined && pref >= 0) {
          if (!usedSlots.has(pref)) {
            usedSlots.add(pref);
            assignedMembers.push({
              agreementPublicKey: m.agreementPublicKey,
              deviceId: m.deviceId,
              leafIndex: pref,
              role: m.role,
              signingPublicKey: m.signingPublicKey,
            });
          } else {
            needsSlot.push(m);
            conflicts.push({
              deviceId: m.deviceId,
              kind: 'leaf-slot-relocated',
              winningEpochId: m.firstEpochId,
            });
          }
        } else {
          needsSlot.push(m);
        }
      }
    } else {
      needsSlot.push(...byDeviceSorted);
    }

    // Second pass: assign lowest free non-negative slot in canonical `deviceId` order.
    let nextSlot = 0;

    for (const m of needsSlot) {
      while (usedSlots.has(nextSlot)) {
        nextSlot += 1;
      }
      usedSlots.add(nextSlot);
      assignedMembers.push({
        agreementPublicKey: m.agreementPublicKey,
        deviceId: m.deviceId,
        leafIndex: nextSlot,
        role: m.role,
        signingPublicKey: m.signingPublicKey,
      });
    }

    assignedMembers.sort((a, b) => compareStrings(a.deviceId, b.deviceId));
    conflicts.sort((a, b) => {
      const d = compareStrings(a.deviceId, b.deviceId);

      if (d !== 0) return d;
      const k = compareStrings(a.kind, b.kind);

      return k !== 0 ? k : compareStrings(a.winningEpochId, b.winningEpochId);
    });

    // Dedup identical conflict entries.
    const dedupConflicts: RatchetConflictResolution[] = [];

    for (const c of conflicts) {
      const prev = dedupConflicts.at(-1);

      if (
        !prev ||
        prev.deviceId !== c.deviceId ||
        prev.kind !== c.kind ||
        prev.winningEpochId !== c.winningEpochId
      ) {
        dedupConflicts.push(c);
      }
    }

    return {
      conflictResolutions: dedupConflicts,
      defeatedRevocations,
      excludedEpochIds: excluded,
      members: assignedMembers,
      revokedDeviceIds,
    };
  };

  // Evaluate each epoch's own causal closure in topological order so leaf slots inherit cleanly from parents.
  for (const epoch of ordered) {
    if (epoch.parentEpochIds.length === 0) {
      const genesisMembers = applySingleParentOps([], epoch.ops);
      const genesisSigner = genesisMembers.find(
        (m) => m.deviceId === epoch.signerDeviceId
      );

      if (genesisSigner) {
        verifiedSignerKeyByEpoch.set(
          epoch.epochId,
          genesisSigner.signingPublicKey
        );
      }
      membersByEpochId.set(epoch.epochId, genesisMembers);
      continue;
    }
    if (epoch.parentEpochIds.length === 1) {
      const parentMembers = mustGet(
        membersByEpochId,
        epoch.parentEpochIds[0],
        'parent members'
      );
      const parentSigner = parentMembers.find(
        (m) => m.deviceId === epoch.signerDeviceId
      );

      if (parentSigner) {
        verifiedSignerKeyByEpoch.set(
          epoch.epochId,
          parentSigner.signingPublicKey
        );
      }
      membersByEpochId.set(
        epoch.epochId,
        applySingleParentOps(parentMembers, epoch.ops)
      );
      continue;
    }

    const parentOnlySub = new Set<string>();

    for (const pid of epoch.parentEpochIds) {
      parentOnlySub.add(pid);
      for (const ancId of ancestorsByEpochId.get(pid) ?? []) {
        parentOnlySub.add(ancId);
      }
    }
    const parentConverged = await evaluateSubgraph(parentOnlySub);
    const multiParentSigner = parentConverged.members.find(
      (m) => m.deviceId === epoch.signerDeviceId
    );

    if (multiParentSigner) {
      verifiedSignerKeyByEpoch.set(
        epoch.epochId,
        multiParentSigner.signingPublicKey
      );
    }

    const subSet = new Set<string>(
      mustGet(ancestorsByEpochId, epoch.epochId, 'ancestors')
    );

    subSet.add(epoch.epochId);

    const preferredLeaf = new Map<string, number>();
    const sortedParents = [...epoch.parentEpochIds].sort(compareStrings);

    for (const pid of sortedParents) {
      const parentMembers = membersByEpochId.get(pid) ?? [];

      for (const pm of parentMembers) {
        const existing = preferredLeaf.get(pm.deviceId);

        if (existing === undefined || pm.leafIndex < existing) {
          preferredLeaf.set(pm.deviceId, pm.leafIndex);
        }
      }
    }

    const res = await evaluateSubgraph(subSet, preferredLeaf);

    membersByEpochId.set(epoch.epochId, res.members);
  }

  return finalizeCausalAuthorityDag(
    ordered,
    ancestorsByEpochId,
    membersByEpochId,
    verifiedSignerKeyByEpoch,
    evaluateSubgraph
  );
};
