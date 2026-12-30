import { cmpStr, encodeInjectiveKey, sha256HexFields } from './crypto';
import {
  compareEpochsByDepth,
  type E2eeMemberRole,
  type RatchetConflictResolution,
  type RatchetEpochLike,
  type RatchetEpochMember,
  sortMembershipOps,
  validateEpochDag,
} from './ratchet-geometry';

const DOMAIN_SENIORITY = 'local-sync-beekem-v2:seniority';
const ROLE_RANK: Readonly<Record<E2eeMemberRole, number>> = {
  admin: 3,
  edit: 2,
  read: 1,
};

const isRole = (r: unknown): r is E2eeMemberRole =>
  r === 'admin' || r === 'edit' || r === 'read';

/** Resolved membership, revocations, and conflict decisions from the authority DAG. */
export interface CausalAuthorityResolution {
  readonly conflictResolutions: readonly RatchetConflictResolution[];
  readonly excludedEpochIds: ReadonlySet<string>;
  readonly members: readonly RatchetEpochMember[];
  readonly revokedDeviceIds: readonly string[];
}

type Rank = readonly [number, number, string, string];
type DevRef = {
  readonly adds: string[];
  readonly grants: string[];
  readonly rem: string[];
  readonly rev: string[];
};
type EpMeta = {
  adds: string[];
  readonly anc: ReadonlySet<string>;
  readonly atk: Set<string>;
  readonly by: Set<string>;
  readonly ep: RatchetEpochLike;
  grants: string[];
  readonly id: string;
  readonly rem: Set<string>;
  readonly rev: Set<string>;
  readonly rot: boolean;
  readonly signer: string;
};

const pushMap = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const l = m.get(k);
  if (l) l.push(v);
  else m.set(k, [v]);
};

const addSetMap = <K, V>(m: Map<K, Set<V>>, k: K, v: V) => {
  const s = m.get(k);
  if (s) s.add(v);
  else m.set(k, new Set([v]));
};

const cmpRank = (a: Rank, b: Rank): number =>
  a[0] - b[0] || a[1] - b[1] || cmpStr(a[2], b[2]) || cmpStr(a[3], b[3]);

function findCycleNodes(
  rem: ReadonlySet<string>,
  edges: ReadonlyMap<string, ReadonlySet<string>>
): Set<string> {
  let idx = 0;
  const num = new Map<string, number>();
  const low = new Map<string, number>();
  const on = new Set<string>();
  const stk: string[] = [];
  const cyc = new Set<string>();

  const dfs = (v: string) => {
    num.set(v, idx);
    low.set(v, idx);
    idx += 1;
    stk.push(v);
    on.add(v);
    for (const w of edges.get(v) ?? []) {
      if (!rem.has(w)) continue;
      if (!num.has(w)) {
        dfs(w);
        low.set(v, Math.min(low.get(v) ?? 0, low.get(w) ?? 0));
      } else if (on.has(w)) {
        low.set(v, Math.min(low.get(v) ?? 0, num.get(w) ?? 0));
      }
    }
    if (low.get(v) === num.get(v)) {
      const comp: string[] = [];
      for (let w = stk.pop(); w !== undefined; w = stk.pop()) {
        on.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      const [first = v] = comp;
      if (comp.length >= 2 || edges.get(first)?.has(first)) {
        for (const id of comp) cyc.add(id);
      }
    }
  };
  for (const id of rem) if (!num.has(id)) dfs(id);
  return cyc;
}

/** Deterministic Causal Authority DAG Resolver for concurrent multi-admin E2EE groups. */
export async function resolveCausalAuthorityDag(params: {
  readonly epochsById: ReadonlyMap<string, RatchetEpochLike>;
  readonly tipEpochIds: readonly string[];
  readonly trustedGenesisEpochId?: string;
}): Promise<CausalAuthorityResolution> {
  const dag = validateEpochDag(
    params.epochsById,
    params.tipEpochIds,
    params.trustedGenesisEpochId,
    true,
    false
  );
  if (!dag[0]) throw new Error(dag[1]);
  const [, ordered, genesis, ancestors] = dag;
  if (!genesis || !ordered.length) {
    return {
      conflictResolutions: [],
      excludedEpochIds: new Set(),
      members: [],
      revokedDeviceIds: [],
    };
  }

  const genId = genesis.epochId;
  const genSigner = genesis.signerDeviceId;
  const isAnc = (a: string, b: string) => ancestors.get(b)?.has(a) ?? false;
  const isConc = (a: string, b: string) =>
    a !== b && !isAnc(a, b) && !isAnc(b, a);

  const devs = new Map<string, DevRef>();
  const devOf = (id: string): DevRef => {
    let d = devs.get(id);
    if (!d) {
      d = { adds: [], grants: [], rem: [], rev: [] };
      devs.set(id, d);
    }
    return d;
  };

  const metas = new Map<string, EpMeta>();
  for (const ep of ordered) {
    const id = ep.epochId;
    const signer = ep.signerDeviceId;
    const rem = new Set<string>();
    const rev = new Set<string>();
    for (const op of ep.ops) {
      if (op.kind === 'revoke') {
        rem.add(op.deviceId);
        rev.add(op.deviceId);
      } else if (
        op.kind === 'set-role' &&
        isRole(op.role) &&
        op.role !== 'admin'
      ) {
        rem.add(op.deviceId);
      }
    }
    for (const d of rem) devOf(d).rem.push(id);
    for (const d of rev) devOf(d).rev.push(id);
    for (const op of ep.ops) {
      if (op.kind === 'add') {
        const devId = op.member.deviceId;
        if (!isRole(op.member.role) || rev.has(devId)) continue;
        const d = devOf(devId);
        d.adds.push(id);
        if (op.member.role === 'admin' && !rem.has(devId)) d.grants.push(id);
      } else if (
        op.kind === 'set-role' &&
        op.role === 'admin' &&
        !rem.has(op.deviceId)
      ) {
        devOf(op.deviceId).grants.push(id);
      }
    }
    metas.set(id, {
      adds: [],
      anc: ancestors.get(id) ?? new Set(),
      atk: new Set(),
      by: new Set(),
      ep,
      grants: [],
      id,
      rem,
      rev,
      rot:
        ep.ops.length > 0 &&
        ep.ops.every(
          (o) => o.kind === 'rotate-leaf-key' && o.deviceId === signer
        ),
      signer,
    });
  }

  for (const m of metas.values()) {
    if (m.ep.depth === 0) {
      m.adds = [m.id];
      m.grants = [m.id];
    } else {
      const d = devs.get(m.signer);
      m.adds = (d?.adds ?? []).filter((a) => m.anc.has(a));
      m.grants = (d?.grants ?? []).filter((g) => m.anc.has(g));
    }
  }

  for (const m1 of metas.values()) {
    if (!m1.rem.size) continue;
    for (const m2 of metas.values()) {
      if (!isConc(m1.id, m2.id)) continue;
      if (m2.rot ? m1.rev.has(m2.signer) : m1.rem.has(m2.signer)) {
        m1.atk.add(m2.id);
        m2.by.add(m1.id);
      }
    }
  }

  const rankCache = new Map<string, Rank>();
  const rankOfGrant = async (gid: string, devId: string): Promise<Rank> => {
    const k = encodeInjectiveKey([genId, gid, devId]);
    let r = rankCache.get(k);
    if (!r) {
      const d = metas.get(gid)?.ep.depth ?? 0;
      r = [
        d === 0 && devId === genSigner ? 0 : 1,
        d,
        await sha256HexFields([DOMAIN_SENIORITY, genId, gid, devId]),
        devId,
      ];
      rankCache.set(k, r);
    }
    return r;
  };

  const remaining = new Set(metas.keys());
  const excluded = new Set<string>();
  const defeated = new Map<string, Set<string>>();
  const conflicts: RatchetConflictResolution[] = [];
  const pushConflict = (
    deviceId: string,
    kind: RatchetConflictResolution['kind'],
    winningEpochId: string
  ) => conflicts.push({ deviceId, kind, winningEpochId });

  const accepted = (id: string) => !remaining.has(id) && !excluded.has(id);
  const blockedBy = (eid: string, ids: readonly string[]) =>
    ids.some((r) => r === eid || isAnc(eid, r) || isConc(eid, r));
  const accBlockers = (m: EpMeta, kind: 'rem' | 'rev') =>
    (devs.get(m.signer)?.[kind] ?? []).filter(
      (r) => m.anc.has(r) && accepted(r) && !defeated.get(r)?.has(m.signer)
    );
  const liveAdds = (m: EpMeta, allow?: ReadonlySet<string>) => {
    if (m.ep.depth === 0) return [m.id];
    const blk = accBlockers(m, 'rev');
    return m.adds.filter(
      (k) => (accepted(k) || Boolean(allow?.has(k))) && !blockedBy(k, blk)
    );
  };
  const liveGrants = (m: EpMeta, allow?: ReadonlySet<string>) => {
    if (m.ep.depth === 0) return [m.id];
    const adds = liveAdds(m, allow);
    if (!adds.length) return [];
    const blk = accBlockers(m, 'rem');
    return m.grants.filter(
      (g) =>
        (accepted(g) || Boolean(allow?.has(g))) &&
        adds.some((k) => k === g || isAnc(k, g)) &&
        !blockedBy(g, blk)
    );
  };
  const grounded = (id: string, allow?: ReadonlySet<string>) => {
    const m = metas.get(id);
    return (
      m !== undefined &&
      (m.ep.depth === 0 ||
        (liveAdds(m, allow).length > 0 &&
          (m.rot || liveGrants(m, allow).length > 0)))
    );
  };
  const dynRank = async (id: string): Promise<Rank> => {
    const m = metas.get(id);
    const fb: Rank = [
      1,
      Number.MAX_SAFE_INTEGER,
      'f'.repeat(64),
      m?.signer ?? '',
    ];
    if (!m) return fb;
    let best: Rank | null = null;
    for (const g of liveGrants(m)) {
      const r = await rankOfGrant(g, m.signer);
      if (!best || cmpRank(r, best) < 0) best = r;
    }
    return best ?? fb;
  };

  const excludeTree = (
    targetId: string,
    winner: string,
    kind: 'compromised-admin-branch-excluded' | 'mutual-admin-tiebreak'
  ) => {
    const q: Array<readonly [string, typeof kind]> = [[targetId, kind]];
    while (q.length) {
      const item = q.shift();
      if (!item) continue;
      const [id, k] = item;
      if (!remaining.has(id)) continue;
      remaining.delete(id);
      excluded.add(id);
      const m = metas.get(id);
      if (m) pushConflict(m.signer, k, winner);
      for (const cid of [...remaining]) {
        const cm = metas.get(cid);
        if (!cm || cm.ep.depth === 0) continue;
        if (
          cm.adds.every((a) => excluded.has(a)) ||
          (!cm.rot && cm.grants.every((g) => excluded.has(g)))
        ) {
          q.push([cid, 'compromised-admin-branch-excluded']);
        }
      }
    }
  };

  while (remaining.size) {
    const maybe = new Set(
      [...remaining].filter((id) => metas.get(id)?.ep.depth === 0)
    );
    for (let chg = true; chg;) {
      chg = false;
      for (const id of remaining) {
        if (!maybe.has(id) && grounded(id, maybe)) {
          maybe.add(id);
          chg = true;
        }
      }
    }
    let pruned = false;
    for (const id of [...remaining]) {
      if (!maybe.has(id)) {
        pruned = true;
        excludeTree(id, genId, 'compromised-admin-branch-excluded');
      }
    }
    if (pruned) continue;

    const free = [...remaining].filter(
      (id) =>
        grounded(id) &&
        ![...(metas.get(id)?.by ?? [])].some((a) => remaining.has(a))
    );
    if (free.length) {
      free.sort((a, b) => {
        const ma = metas.get(a);
        const mb = metas.get(b);
        return ma && mb ? compareEpochsByDepth(ma.ep, mb.ep) : cmpStr(a, b);
      });
      for (const id of free) remaining.delete(id);
      for (const id of free) {
        for (const t of [...(metas.get(id)?.atk ?? [])].sort(cmpStr)) {
          if (remaining.has(t)) {
            excludeTree(t, id, 'compromised-admin-branch-excluded');
          }
        }
      }
      continue;
    }

    const edges = new Map<string, Set<string>>();
    for (const id of remaining) {
      edges.set(
        id,
        new Set([...(metas.get(id)?.atk ?? [])].filter((t) => remaining.has(t)))
      );
    }
    for (const id of remaining) {
      if (grounded(id)) continue;
      const m = metas.get(id);
      if (!m) continue;
      for (const dep of m.rot ? m.adds : [...m.adds, ...m.grants]) {
        if (remaining.has(dep)) edges.get(dep)?.add(id);
      }
    }

    let winId: string | null = null;
    let winRank: Rank | null = null;
    for (const id of findCycleNodes(remaining, edges)) {
      if (!grounded(id)) continue;
      const r = await dynRank(id);
      const c = winRank ? cmpRank(r, winRank) : -1;
      const ma = metas.get(id);
      const mb = winId ? metas.get(winId) : undefined;
      if (
        winId === null ||
        c < 0 ||
        (c === 0 && ma && mb && compareEpochsByDepth(ma.ep, mb.ep) < 0)
      ) {
        winId = id;
        winRank = r;
      }
    }
    if (winId === null) {
      for (const id of [...remaining]) {
        excludeTree(id, genId, 'compromised-admin-branch-excluded');
      }
      break;
    }

    const cm = metas.get(winId);
    remaining.delete(winId);
    if (!cm) continue;
    for (const aid of [...cm.by]) {
      if (!remaining.has(aid)) continue;
      addSetMap(defeated, aid, cm.signer);
      const am = metas.get(aid);
      if (!am) continue;
      for (const tid of [...am.atk]) {
        if (metas.get(tid)?.signer === cm.signer) {
          am.atk.delete(tid);
          metas.get(tid)?.by.delete(aid);
        }
      }
    }
    for (const t of [...cm.atk].sort(cmpStr)) {
      if (remaining.has(t)) excludeTree(t, winId, 'mutual-admin-tiebreak');
    }
  }

  const active = ordered.filter((e) => !excluded.has(e.epochId));
  const opsByEp = new Map(
    active.map((e) => [e.epochId, sortMembershipOps(e.ops)])
  );

  const materialize = () => {
    const revByDev = new Map<string, string[]>();
    for (const ep of active) {
      const def = defeated.get(ep.epochId);
      for (const op of ep.ops) {
        if (op.kind === 'revoke' && !def?.has(op.deviceId)) {
          pushMap(revByDev, op.deviceId, ep.epochId);
        }
      }
    }

    const byDev = new Map<
      string,
      {
        agreementPublicKey: string;
        deviceId: string;
        leafIndex: number;
        role: E2eeMemberRole;
        signingPublicKey: string;
      }
    >();
    const roleOps = new Map<string, Array<readonly [string, E2eeMemberRole]>>();
    const used = new Set<number>();
    const revoked = new Set<string>();

    for (const ep of active) {
      const eid = ep.epochId;
      const def = defeated.get(eid);
      for (const op of opsByEp.get(eid) ?? []) {
        if (op.kind === 'add') {
          const m = op.member;
          if (!isRole(m.role)) continue;
          const revs = revByDev.get(m.deviceId) ?? [];
          if (!blockedBy(eid, revs)) {
            pushMap(roleOps, m.deviceId, [eid, m.role]);
          }
          const cRev = revs.find((r) => r === eid || isConc(r, eid));
          if (cRev) {
            revoked.add(m.deviceId);
            pushConflict(m.deviceId, 'revoke-beats-add', cRev);
            continue;
          }
          revoked.delete(m.deviceId);
          const ex = byDev.get(m.deviceId);
          if (ex) {
            ex.agreementPublicKey = m.agreementPublicKey;
            ex.signingPublicKey = m.signingPublicKey;
          } else {
            let idx = 0;
            while (used.has(idx)) idx += 1;
            used.add(idx);
            byDev.set(m.deviceId, { ...m, leafIndex: idx });
          }
        } else if (op.kind === 'set-role') {
          if (
            !def?.has(op.deviceId) &&
            isRole(op.role) &&
            !blockedBy(eid, revByDev.get(op.deviceId) ?? [])
          ) {
            pushMap(roleOps, op.deviceId, [eid, op.role]);
          }
        } else if (op.kind === 'revoke' && !def?.has(op.deviceId)) {
          const ex = byDev.get(op.deviceId);
          if (ex) {
            used.delete(ex.leafIndex);
            byDev.delete(op.deviceId);
          }
          revoked.add(op.deviceId);
        } else if (op.kind === 'rotate-leaf-key') {
          const ex = byDev.get(op.deviceId);
          if (ex) ex.agreementPublicKey = op.agreementPublicKey;
        }
      }
    }

    for (const [devId, mem] of byDev) {
      const ops = roleOps.get(devId) ?? [];
      const max = ops.filter(
        (o) => !ops.some((x) => x[0] !== o[0] && isAnc(o[0], x[0]))
      );
      const [first] = max;
      if (!first) continue;
      let lowR = 3;
      let [winEp] = first;
      for (const [eid, role] of max) {
        const r = ROLE_RANK[role] ?? 1;
        if (r < lowR) {
          lowR = r;
          winEp = eid;
        }
      }
      const nextRole: E2eeMemberRole =
        lowR <= 1 ? 'read' : lowR === 2 ? 'edit' : 'admin';
      if (max.length > 1 && nextRole !== mem.role) {
        pushConflict(devId, 'role-downgrade-wins', winEp);
      }
      mem.role = nextRole;
    }

    return {
      members: [...byDev.values()].sort((a, b) => a.leafIndex - b.leafIndex),
      revokedDeviceIds: [...revoked].sort(),
    };
  };

  let res = materialize();
  if (!res.members.some((m) => m.role === 'admin')) {
    const selfD = active.filter(
      (e) =>
        !defeated.get(e.epochId)?.has(e.signerDeviceId) &&
        e.ops.some(
          (o) =>
            (o.kind === 'set-role' &&
              o.deviceId === e.signerDeviceId &&
              isRole(o.role) &&
              o.role !== 'admin') ||
            (o.kind === 'revoke' && o.deviceId === e.signerDeviceId)
        )
    );
    if (selfD.length) {
      const ranks = new Map(
        await Promise.all(
          selfD.map(async (e) => [e.epochId, await dynRank(e.epochId)] as const)
        )
      );
      selfD.sort((a, b) => {
        const ra = ranks.get(a.epochId);
        const rb = ranks.get(b.epochId);
        return (ra && rb ? cmpRank(ra, rb) : 0) || cmpStr(a.epochId, b.epochId);
      });
      const [keep] = selfD;
      if (keep) {
        const { epochId, signerDeviceId } = keep;
        addSetMap(defeated, epochId, signerDeviceId);
        pushConflict(signerDeviceId, 'mutual-admin-tiebreak', epochId);
        res = materialize();
      }
    }
  }

  return {
    conflictResolutions: conflicts,
    excludedEpochIds: excluded,
    members: res.members,
    revokedDeviceIds: res.revokedDeviceIds,
  };
}
