import {
  deriveX25519KeyPairFromSecret,
  fromBase64Url,
  isValidX25519PubKey,
  randomBytes,
} from './crypto';
import {
  collectDirtySubtreeNodes,
  commitNodeSecret,
  computeActiveCounts,
  computeActiveRootIndex,
  computeMembersHash,
  computeMerkleTreeHash,
  deriveEpochCryptoKey,
  deriveParentSecret,
  isLeafNodeIndex,
  isPowerOfTwo,
  leftChild,
  mergeBoundedCache,
  nextPowerOfTwo,
  nodeLevel,
  type RatchetEpochLike,
  type RatchetEpochMember,
  type RatchetInternalNode,
  type RatchetPathEntry,
  type RatchetTreeUpdatePayload,
  type ReconstructedRatchetTree,
  resolveSingleNode,
  rightChild,
  verifyRatchetEpochSignature,
  wrapSecretToPublicKey,
} from './ratchet-geometry';
import { scopedSecretKey } from './ratchet-unwrap';

export { unwrapRatchetEpochKey } from './ratchet-unwrap';

const HEX64_RE = /^[0-9a-f]{64}$/;

const putNode = (
  m: Map<number, RatchetInternalNode>,
  idx: number,
  epochId: string,
  publicKey: string,
  setterDeviceId: string
) => m.set(idx, { epochId, publicKey, setterDeviceId });

function normalizeParents(
  parents: readonly ReconstructedRatchetTree[],
  parentIds: readonly string[]
): ReconstructedRatchetTree[] {
  return parents.map((t, i) => {
    const pid = parentIds[i];
    if (
      !pid ||
      ![...t.internalNodes.values()].some((n) => n.epochId === 'self')
    ) {
      return t;
    }
    const nodes = new Map<number, RatchetInternalNode>();
    for (const [k, n] of t.internalNodes) {
      nodes.set(k, n.epochId === 'self' ? { ...n, epochId: pid } : n);
    }
    return { ...t, internalNodes: nodes };
  });
}

function indexMembers(
  members: readonly RatchetEpochMember[],
  parents: readonly ReconstructedRatchetTree[],
  boundCap?: number
):
  | readonly [
      true,
      Map<number, RatchetEpochMember>,
      Map<string, RatchetEpochMember>,
      number,
      number,
      Map<number, number>,
      number,
    ]
  | readonly [false, string, boolean] {
  const byIdx = new Map<number, RatchetEpochMember>();
  const byDev = new Map<string, RatchetEpochMember>();
  let maxLeaf = 0;
  for (const m of members) {
    const li = m.leafIndex;
    if (
      !Number.isSafeInteger(li) ||
      li < 0 ||
      (boundCap !== undefined && li >= boundCap)
    ) {
      return [false, 'Invalid leafIndex', true];
    }
    if (byIdx.has(li) || byDev.has(m.deviceId)) {
      return [false, 'Duplicate member', false];
    }
    byIdx.set(li, m);
    byDev.set(m.deviceId, m);
    if (li > maxLeaf) maxLeaf = li;
  }
  let cap = nextPowerOfTwo(Math.max(1, maxLeaf + 1));
  for (const p of parents) if (p.capacity > cap) cap = p.capacity;
  const active = [...byIdx.keys()].sort((a, b) => a - b);
  return [
    true,
    byIdx,
    byDev,
    cap,
    computeActiveRootIndex(active, cap),
    computeActiveCounts(byIdx, cap),
    active.length,
  ];
}

async function finalizeTree(
  cap: number,
  rootIdx: number,
  byIdx: ReadonlyMap<number, RatchetEpochMember>,
  byDev: ReadonlyMap<string, RatchetEpochMember>,
  nodes: Map<number, RatchetInternalNode>,
  counts: ReadonlyMap<number, number>,
  spaceId: string,
  docId: string,
  hashCache?: Map<string, string>,
  expectedHash?: string
): Promise<ReconstructedRatchetTree | null> {
  const stage = new Map<string, string>();
  const treeHash = await computeMerkleTreeHash(
    cap,
    byIdx,
    nodes,
    counts,
    spaceId,
    docId,
    hashCache,
    stage
  );
  if (expectedHash !== undefined && treeHash !== expectedHash) return null;
  mergeBoundedCache(hashCache, stage);
  return {
    activeRootIndex: rootIdx,
    capacity: cap,
    internalNodes: nodes,
    leavesByDeviceId: byDev,
    leavesByIndex: byIdx,
    treeHash,
  };
}

/** Builds an O(log N) BeeKEM ratchet tree update for a new group epoch. */
export async function buildRatchetTreeUpdate(params: {
  readonly depth: number;
  readonly docId: string;
  readonly epochId?: string;
  readonly hashCache?: Map<string, string>;
  readonly members: readonly RatchetEpochMember[];
  readonly outNodeSecrets?: Map<string, Uint8Array>;
  readonly parentEpochIds: readonly string[];
  readonly parentTrees: readonly ReconstructedRatchetTree[];
  readonly revokedOrExcludedDeviceIds: readonly string[];
  readonly signerDeviceId: string;
  readonly spaceId: string;
}): Promise<{
  readonly epochKey: CryptoKey;
  readonly pathNodeSecrets: ReadonlyMap<number, Uint8Array>;
  readonly tree: ReconstructedRatchetTree;
  readonly update: RatchetTreeUpdatePayload;
}> {
  const {
    depth,
    docId,
    epochId,
    hashCache,
    members,
    outNodeSecrets,
    parentEpochIds: pIds,
    revokedOrExcludedDeviceIds: rev,
    signerDeviceId: signerId,
    spaceId,
  } = params;
  if (!members.length) throw new Error('Empty members');
  const parents = normalizeParents(params.parentTrees, pIds);
  const idx = indexMembers(members, parents);
  if (!idx[0]) throw idx[2] ? new RangeError(idx[1]) : new Error(idx[1]);
  const [, byIdx, byDev, cap, rootIdx, counts, leafCount] = idx;
  const signer = byDev.get(signerId);
  if (!signer) throw new Error('Signer not in members');

  let rootSec: Uint8Array;
  let secrets: Map<number, Uint8Array>;
  let working: Map<number, RatchetInternalNode>;
  const path: RatchetPathEntry[] = [];
  let senderWrap: RatchetTreeUpdatePayload['senderWrap'];
  let built: ReconstructedRatchetTree | null;

  if (leafCount === 1) {
    rootSec = randomBytes(32);
    secrets = new Map([[rootIdx, rootSec]]);
    working = new Map();
    const [wrap, builtTree] = await Promise.all([
      wrapSecretToPublicKey(
        rootSec,
        signer.agreementPublicKey,
        spaceId,
        docId,
        depth,
        pIds,
        rootIdx,
        signer.leafIndex * 2,
        'leaf'
      ),
      finalizeTree(
        cap,
        rootIdx,
        byIdx,
        byDev,
        working,
        counts,
        spaceId,
        docId,
        hashCache
      ),
    ]);
    senderWrap = wrap;
    built = builtTree;
  } else {
    const [activeDirty, baseNodes] = collectDirtySubtreeNodes(
      parents,
      byIdx,
      byDev,
      signer.leafIndex,
      rev,
      cap,
      rootIdx,
      counts
    );
    working = new Map(baseNodes);
    secrets = new Map();
    const created = new Set<number>();

    for (const u of activeDirty.sort(
      (a, b) => nodeLevel(a) - nodeLevel(b) || a - b
    )) {
      const tL = resolveSingleNode(leftChild(u), counts, working);
      const tR = resolveSingleNode(rightChild(u), counts, working);
      const sL = created.has(tL) ? secrets.get(tL) : undefined;
      const sR = created.has(tR) ? secrets.get(tR) : undefined;
      const childSec = sL ?? sR;
      const dfc = childSec ? (sL ? tL : tR) : undefined;
      const sec = childSec
        ? await deriveParentSecret(childSec, u, spaceId, docId)
        : randomBytes(32);
      const targets = childSec ? [sL ? tR : tL] : [tL, tR];

      const [kp, secretCommit] = await Promise.all([
        deriveX25519KeyPairFromSecret(sec),
        commitNodeSecret(u, sec),
      ]);
      const cts = await Promise.all(
        targets.map((ti) => {
          let pub: string;
          let eid: string;
          if (isLeafNodeIndex(ti)) {
            const m = byIdx.get(ti >> 1);
            if (!m) throw new Error('Missing leaf');
            pub = m.agreementPublicKey;
            eid = 'leaf';
          } else {
            const n = working.get(ti);
            if (!n) throw new Error('Missing node');
            pub = n.publicKey;
            eid = created.has(ti) ? 'self' : n.epochId;
          }
          return wrapSecretToPublicKey(
            sec,
            pub,
            spaceId,
            docId,
            depth,
            pIds,
            u,
            ti,
            eid
          );
        })
      );
      cts.sort((a, b) => a.targetNodeIndex - b.targetNodeIndex);

      secrets.set(u, sec);
      created.add(u);
      putNode(working, u, 'self', kp.publicKeyRaw, signerId);
      path.push({
        ciphertexts: cts,
        ...(dfc !== undefined ? { derivedFromChild: dfc } : {}),
        nodeIndex: u,
        publicKey: kp.publicKeyRaw,
        secretCommit,
      });
    }

    const rSec = secrets.get(rootIdx);
    if (!rSec) throw new Error('Missing root secret');
    rootSec = rSec;
    built = await finalizeTree(
      cap,
      rootIdx,
      byIdx,
      byDev,
      working,
      counts,
      spaceId,
      docId,
      hashCache
    );
  }
  if (!built) throw new Error('Tree build failed');
  const tree = built;

  const epochKey = await deriveEpochCryptoKey(
    rootSec,
    spaceId,
    docId,
    depth,
    signerId,
    tree.treeHash,
    pIds
  );

  if (epochId) {
    if (!path.length) {
      outNodeSecrets?.set(
        scopedSecretKey(spaceId, docId, rootIdx, epochId),
        rootSec
      );
    } else {
      for (const e of path) {
        putNode(working, e.nodeIndex, epochId, e.publicKey, signerId);
        const s = secrets.get(e.nodeIndex);
        if (outNodeSecrets && s) {
          outNodeSecrets.set(
            scopedSecretKey(spaceId, docId, e.nodeIndex, epochId),
            s
          );
        }
      }
    }
  }

  return {
    epochKey,
    pathNodeSecrets: secrets,
    tree,
    update: {
      activeRootIndex: rootIdx,
      capacity: cap,
      path,
      senderLeafIndex: signer.leafIndex,
      ...(senderWrap ? { senderWrap } : {}),
      treeHash: tree.treeHash,
    },
  };
}

/** Verifies a RatchetTreeUpdatePayload and returns the reconstructed ratchet tree. */
export async function verifyAndApplyRatchetTreeUpdate(params: {
  readonly epoch: RatchetEpochLike;
  readonly hashCache?: Map<string, string>;
  readonly members: readonly RatchetEpochMember[];
  readonly parentTrees: readonly ReconstructedRatchetTree[];
  readonly requireSignature?: boolean;
  readonly revokedOrExcludedDeviceIds: readonly string[];
}): Promise<
  | { readonly ok: true; readonly tree: ReconstructedRatchetTree }
  | { readonly message: string; readonly ok: false }
> {
  const {
    epoch,
    hashCache,
    members,
    requireSignature = true,
    revokedOrExcludedDeviceIds: rev,
  } = params;
  const fail = (message: string) => ({ message, ok: false as const });
  const parents = normalizeParents(params.parentTrees, epoch.parentEpochIds);
  const u = epoch.tree;

  if (!isPowerOfTwo(u.capacity)) return fail('Invalid capacity');
  if (epoch.parentEpochIds.length !== parents.length) {
    return fail('parentTrees mismatch');
  }
  const idx = indexMembers(members, parents, u.capacity);
  if (!idx[0]) return fail(idx[1]);
  const [, byIdx, byDev, cap, rootIdx, counts, leafCount] = idx;

  if (epoch.membersHash !== (await computeMembersHash(members))) {
    return fail('membersHash mismatch');
  }
  if (u.capacity !== cap) return fail('Capacity mismatch');

  const signerId = epoch.signerDeviceId;
  const sender = byDev.get(signerId);
  if (!sender || u.senderLeafIndex !== sender.leafIndex) {
    return fail('Invalid signer');
  }
  if (
    (requireSignature ||
      epoch.signature !== undefined ||
      epoch.sig !== undefined) &&
    !(await verifyRatchetEpochSignature(epoch, sender.signingPublicKey))
  ) {
    return fail('Invalid signature');
  }
  if (u.activeRootIndex !== rootIdx) return fail('activeRootIndex mismatch');

  let working: Map<number, RatchetInternalNode>;
  if (leafCount === 1) {
    if (u.path.length || !u.senderWrap) return fail('Invalid singleton');
    working = new Map();
  } else {
    const [activeDirty, baseNodes] = collectDirtySubtreeNodes(
      parents,
      byIdx,
      byDev,
      sender.leafIndex,
      rev,
      cap,
      rootIdx,
      counts
    );
    const req = new Set(activeDirty);
    working = new Map(baseNodes);
    const seen = new Set<number>();
    let pLvl = -1;
    let pNode = -1;

    for (const {
      ciphertexts,
      derivedFromChild: dfc,
      nodeIndex: ni,
      publicKey: pk,
      secretCommit: sc,
    } of u.path) {
      if (
        !Number.isSafeInteger(ni) ||
        ni < 0 ||
        ni >= 2 * cap - 1 ||
        isLeafNodeIndex(ni)
      ) {
        return fail('Invalid nodeIndex');
      }
      const lvl = nodeLevel(ni);
      if (lvl < pLvl || (lvl === pLvl && ni <= pNode)) {
        return fail('Out-of-order path');
      }
      pLvl = lvl;
      pNode = ni;
      if (!req.has(ni) || seen.has(ni)) return fail('Unexpected node');
      if (!isValidX25519PubKey(pk) || !HEX64_RE.test(sc)) {
        return fail('Invalid key/commit');
      }
      if (ciphertexts.length !== (dfc !== undefined ? 1 : 2)) {
        return fail('Invalid wrap count');
      }
      const tL = resolveSingleNode(leftChild(ni), counts, working);
      const tR = resolveSingleNode(rightChild(ni), counts, working);
      const targets =
        dfc === tL
          ? new Set([tR])
          : dfc === tR
            ? new Set([tL])
            : dfc === undefined
              ? new Set([tL, tR])
              : null;
      if (!targets || (dfc !== undefined && !seen.has(dfc))) {
        return fail('Invalid derivedFromChild');
      }
      for (const ct of ciphertexts) {
        const ti = ct.targetNodeIndex;
        if (!targets.has(ti)) return fail('Unexpected target');
        const exp = isLeafNodeIndex(ti)
          ? 'leaf'
          : seen.has(ti)
            ? 'self'
            : working.get(ti)?.epochId;
        if (exp === undefined || ct.targetNodeEpochId !== exp) {
          return fail('Invalid targetNodeEpochId');
        }
        try {
          if (
            fromBase64Url(ct.iv).byteLength !== 12 ||
            !isValidX25519PubKey(ct.ephemeralPublicKey)
          ) {
            return fail('Malformed ciphertext');
          }
        } catch {
          return fail('Malformed ciphertext');
        }
        targets.delete(ti);
      }
      if (targets.size) return fail('Omitted wrap target');
      seen.add(ni);
      putNode(working, ni, 'self', pk, signerId);
    }
    if (seen.size !== req.size) return fail('Incomplete path');
  }

  const tree = await finalizeTree(
    cap,
    rootIdx,
    byIdx,
    byDev,
    working,
    counts,
    epoch.spaceId,
    epoch.docId,
    hashCache,
    u.treeHash
  );
  if (!tree) return fail('treeHash mismatch');

  for (const e of u.path) {
    putNode(working, e.nodeIndex, epoch.epochId, e.publicKey, signerId);
  }
  return { ok: true, tree };
}
