import {
  type CausalAuthorityResolution,
  resolveCausalAuthorityDag,
} from './authority-dag';
import { cmpStr, sha256HexFields } from './crypto';
import {
  computeMembersHash,
  type E2eeMemberRole,
  type EpochMembershipOp,
  type RatchetEpochLike,
  type RatchetEpochMember,
  type RatchetTreeUpdatePayload,
  type ReconstructedRatchetTree,
  signRatchetEpoch,
  validateEpochDag,
} from './ratchet-geometry';
import {
  buildRatchetTreeUpdate,
  unwrapRatchetEpochKey,
  verifyAndApplyRatchetTreeUpdate,
} from './ratchet-tree';
import type {
  DeviceIdentity,
  E2eeEpochMember,
  E2eeMemberInput,
  EpochConflictResolution,
  KeyEpochId,
  KeyEpochRecord,
  KeyEpochResult,
  VerifiedKeyEpochGraph,
  VerifyKeyEpochGraphResult,
  VersionVector,
} from './types';
import { isSafeObjectKey, sameValue } from './utf8';

const DOMAIN_EPOCH_ID = 'local-sync-epoch-id-v2';
const EPOCH_NE = ['epochId', 'sig', 'signerDeviceId'] as const;
const EPOCH_S = ['docId', 'spaceId', 'membersHash'] as const;
const EPOCH_SA = ['parentEpochIds', 'revokedDeviceIds'] as const;
const ALG = 'ed25519-x25519' as const;

const SYNTHETIC_TREE: RatchetTreeUpdatePayload = {
  activeRootIndex: 0,
  capacity: 1,
  path: [],
  senderLeafIndex: 0,
  treeHash: '',
};

type GraphInternals = readonly [
  string,
  string,
  KeyEpochId,
  ReadonlyMap<KeyEpochId, KeyEpochRecord>,
  ReadonlyMap<KeyEpochId, ReconstructedRatchetTree>,
];

// Public-only ratchet tree cache keyed by VerifiedKeyEpochGraph (zero secret material).
const GRAPH_CACHE = new WeakMap<VerifiedKeyEpochGraph, GraphInternals>();

export const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

export const isValidCutoff = (v: unknown): v is VersionVector =>
  isObj(v) &&
  Object.entries(v).every(([k, n]) => isSafeObjectKey(k) && isNonNegInt(n));

const toMember = (m: RatchetEpochMember): E2eeEpochMember => ({
  ...m,
  algorithm: ALG,
});

const toAddOp = (m: E2eeMemberInput): EpochMembershipOp => ({
  kind: 'add',
  member: {
    agreementPublicKey: m.agreementPublicKey,
    deviceId: m.deviceId,
    role: m.role,
    signingPublicKey: m.signingPublicKey,
  },
});

function excludedAndRevoked(
  revoked: readonly string[],
  res: CausalAuthorityResolution,
  byId: ReadonlyMap<string, RatchetEpochLike>
): string[] {
  const out = new Set<string>([...revoked, ...res.revokedDeviceIds]);
  for (const id of res.excludedEpochIds) {
    const ep = byId.get(id);
    if (ep) out.add(ep.signerDeviceId);
  }
  return [...out].sort(cmpStr);
}

const computeEpochId = (
  spaceId: string,
  docId: string,
  depth: number,
  signer: string,
  membersHash: string,
  treeHash: string,
  createdAt: number,
  parents: readonly string[]
): Promise<KeyEpochId> =>
  sha256HexFields([
    DOMAIN_EPOCH_ID,
    spaceId,
    docId,
    String(depth),
    signer,
    membersHash,
    treeHash,
    String(createdAt),
    ...parents.slice().sort(cmpStr),
  ]);

function isValidEpochShape(ep: unknown): ep is KeyEpochRecord {
  if (!isObj(ep)) return false;
  return (
    ep.version === 2 &&
    EPOCH_NE.every((k) => typeof ep[k] === 'string' && Boolean(ep[k])) &&
    EPOCH_S.every((k) => typeof ep[k] === 'string') &&
    isNonNegInt(ep.depth) &&
    typeof ep.createdAt === 'number' &&
    Number.isFinite(ep.createdAt) &&
    isObj(ep.tree) &&
    typeof ep.tree.treeHash === 'string' &&
    EPOCH_SA.every(
      (k) =>
        Array.isArray(ep[k]) &&
        (ep[k] as unknown[]).every((id) => typeof id === 'string')
    ) &&
    Array.isArray(ep.ops) &&
    (ep.checkpointEnvelopeId === undefined ||
      typeof ep.checkpointEnvelopeId === 'string') &&
    (ep.revokedCutoff === undefined || isValidCutoff(ep.revokedCutoff)) &&
    (ep.conflictResolutions === undefined ||
      (Array.isArray(ep.conflictResolutions) &&
        ep.conflictResolutions.every(
          (c) =>
            isObj(c) &&
            typeof c.kind === 'string' &&
            typeof c.deviceId === 'string' &&
            typeof c.winningEpochId === 'string'
        )))
  );
}

async function finalizeEpoch(
  admin: DeviceIdentity,
  spaceId: string,
  docId: string,
  depth: number,
  ops: readonly EpochMembershipOp[],
  parents: readonly KeyEpochId[],
  parentTrees: readonly ReconstructedRatchetTree[],
  res: CausalAuthorityResolution,
  revoked: readonly string[],
  revOrExcl: readonly string[],
  createdAt?: number,
  checkpointEnvelopeId?: string,
  revokedCutoff?: VersionVector,
  conflictResolutions?: readonly EpochConflictResolution[]
): Promise<KeyEpochResult> {
  const signer = admin.deviceId;
  const [membersHash, built] = await Promise.all([
    computeMembersHash(res.members),
    buildRatchetTreeUpdate({
      depth,
      docId,
      members: res.members,
      parentEpochIds: parents,
      parentTrees,
      revokedOrExcludedDeviceIds: revOrExcl,
      signerDeviceId: signer,
      spaceId,
    }),
  ]);
  const ts = createdAt ?? Date.now();
  const epochId = await computeEpochId(
    spaceId,
    docId,
    depth,
    signer,
    membersHash,
    built.update.treeHash,
    ts,
    parents
  );
  const base = {
    ...(checkpointEnvelopeId !== undefined ? { checkpointEnvelopeId } : {}),
    ...(conflictResolutions?.length ? { conflictResolutions } : {}),
    createdAt: ts,
    depth,
    docId,
    epochId,
    membersHash,
    ops,
    parentEpochIds: [...parents],
    ...(revokedCutoff ? { revokedCutoff: { ...revokedCutoff } } : {}),
    revokedDeviceIds: [...revoked],
    signerDeviceId: signer,
    spaceId,
    tree: built.update,
  };
  const sig = await signRatchetEpoch(base, admin.signingKeyPair.privateKey);
  return {
    epochKey: built.epochKey,
    epochRecord: { ...base, sig, version: 2 },
    members: res.members.map(toMember),
  };
}

export async function createGenesisKeyEpochCore(
  options: Readonly<{
    adminIdentity: DeviceIdentity;
    createdAt?: number;
    docId: string;
    members: readonly E2eeMemberInput[];
    spaceId: string;
  }>
): Promise<KeyEpochResult> {
  const { adminIdentity, createdAt, docId, members, spaceId } = options;
  if (!members.length) throw new Error('Genesis requires members');
  const ops = members.map(toAddOp);
  const id = '__g__';
  const res = await resolveCausalAuthorityDag({
    epochsById: new Map([
      [
        id,
        {
          depth: 0,
          docId,
          epochId: id,
          membersHash: '',
          ops,
          parentEpochIds: [],
          revokedDeviceIds: [],
          signerDeviceId: adminIdentity.deviceId,
          spaceId,
          tree: SYNTHETIC_TREE,
        },
      ],
    ]),
    tipEpochIds: [id],
    trustedGenesisEpochId: id,
  });
  return finalizeEpoch(
    adminIdentity,
    spaceId,
    docId,
    0,
    ops,
    [],
    [],
    res,
    [],
    [],
    createdAt
  );
}

export async function rotateKeyEpochCore(
  options: Readonly<{
    addMembers?: readonly E2eeMemberInput[];
    adminIdentity: DeviceIdentity;
    checkpointEnvelopeId?: string;
    createdAt?: number;
    currentMembers?: readonly E2eeEpochMember[];
    parentEpochIds?: readonly KeyEpochId[];
    previousEpoch?: KeyEpochRecord;
    previousEpochs?: readonly KeyEpochRecord[];
    revokeDeviceIds?: readonly string[];
    revokedCutoff?: VersionVector;
    rotateLeafKeys?: Readonly<Record<string, string>>;
    trustedGenesisEpochId?: KeyEpochId;
    updateRoles?: Readonly<Record<string, E2eeMemberRole>>;
  }>
): Promise<KeyEpochResult> {
  const {
    adminIdentity,
    checkpointEnvelopeId,
    createdAt,
    revokedCutoff,
    trustedGenesisEpochId: tGen,
  } = options;
  const prev = options.previousEpochs?.length
    ? options.previousEpochs
    : options.previousEpoch
      ? [options.previousEpoch]
      : [];
  const sample = prev.at(-1);
  if (!sample) throw new Error('Missing previous epoch');
  if (revokedCutoff !== undefined && !isValidCutoff(revokedCutoff)) {
    throw new TypeError('Invalid revokedCutoff');
  }
  if (tGen !== undefined && (typeof tGen !== 'string' || !tGen)) {
    throw new TypeError('Invalid trustedGenesisEpochId');
  }

  const { docId, spaceId } = sample;
  const verified = await verifyKeyEpochGraph(
    prev,
    tGen !== undefined
      ? { docId, spaceId, trustedGenesisEpochId: tGen }
      : undefined
  );
  if (!verified.ok) throw new Error(verified.message);
  const internals = GRAPH_CACHE.get(verified);
  if (!internals) throw new Error('Missing ratchet trees');
  const genesisId = internals[2];
  const byId = internals[3];
  const trees = internals[4];

  const parents = options.parentEpochIds?.length
    ? [...new Set(options.parentEpochIds)]
    : verified.heads.map((h) => h.epochId);
  const parentTrees: ReconstructedRatchetTree[] = [];
  let maxD = -1;
  for (const pid of parents) {
    const pe = byId.get(pid);
    const pt = trees.get(pid);
    if (!pe || !pt) throw new Error('Unknown parent epoch');
    if (pe.depth > maxD) maxD = pe.depth;
    parentTrees.push(pt);
  }
  const depth = maxD + 1;
  const rev = [...(options.revokeDeviceIds ?? [])];
  const ops: EpochMembershipOp[] = [
    ...(options.addMembers ?? []).map(toAddOp),
    ...Object.entries(options.updateRoles ?? {}).map(([deviceId, role]) => ({
      deviceId,
      kind: 'set-role' as const,
      role,
    })),
    ...Object.entries(options.rotateLeafKeys ?? {}).map(
      ([deviceId, agreementPublicKey]) => ({
        agreementPublicKey,
        deviceId,
        kind: 'rotate-leaf-key' as const,
      })
    ),
    ...rev.map((deviceId) => ({ deviceId, kind: 'revoke' as const })),
  ];

  const cid = '__r__';
  const cand = new Map<string, RatchetEpochLike>(byId);
  cand.set(cid, {
    depth,
    docId,
    epochId: cid,
    membersHash: '',
    ops,
    parentEpochIds: parents,
    revokedDeviceIds: rev,
    signerDeviceId: adminIdentity.deviceId,
    spaceId,
    tree: SYNTHETIC_TREE,
  });

  const res = await resolveCausalAuthorityDag({
    epochsById: cand,
    tipEpochIds: [cid],
    trustedGenesisEpochId: genesisId,
  });
  if (res.excludedEpochIds.has(cid)) throw new Error('Signer unauthorized');

  return finalizeEpoch(
    adminIdentity,
    spaceId,
    docId,
    depth,
    ops,
    parents,
    parentTrees,
    res,
    rev,
    excludedAndRevoked(rev, res, cand),
    createdAt,
    checkpointEnvelopeId,
    revokedCutoff,
    res.conflictResolutions
  );
}

/** Verifies signatures, authority DAG, and ratchet transitions across key epochs. */
export async function verifyKeyEpochGraph(
  records: readonly KeyEpochRecord[],
  options?: Readonly<{
    docId: string;
    spaceId: string;
    trustedGenesisEpochId: KeyEpochId;
  }>
): Promise<VerifyKeyEpochGraphResult> {
  const bad = (
    message: string,
    failedEpochId?: KeyEpochId
  ): VerifyKeyEpochGraphResult => ({
    ...(failedEpochId !== undefined ? { failedEpochId } : {}),
    message,
    ok: false,
    reason: 'invalid',
  });
  if (!records.length) return bad('Empty epoch graph');

  const byId = new Map<KeyEpochId, KeyEpochRecord>();
  const spaceId = options?.spaceId ?? records[0]?.spaceId;
  const docId = options?.docId ?? records[0]?.docId;

  for (const ep of records) {
    if (!isValidEpochShape(ep)) {
      return bad('Malformed key epoch', (ep as KeyEpochRecord)?.epochId);
    }
    const id = ep.epochId;
    if (ep.docId !== docId || ep.spaceId !== spaceId) {
      return bad('Scope mismatch', id);
    }
    if (byId.has(id)) return bad('Duplicate epochId', id);
    byId.set(id, ep);
  }

  const dag = validateEpochDag(
    byId,
    undefined,
    options?.trustedGenesisEpochId,
    false,
    true
  );
  if (!dag[0]) return bad(dag[1], dag[2]);
  const [, sorted, genesis] = dag;
  if (!genesis) return bad('Empty epoch graph');
  const genId = genesis.epochId;

  const hashCache = new Map<string, string>();
  const trees = new Map<KeyEpochId, ReconstructedRatchetTree>();
  const membersByEp = new Map<KeyEpochId, readonly E2eeEpochMember[]>();

  const runDag = async (
    tips: readonly string[],
    failedId?: KeyEpochId
  ): Promise<CausalAuthorityResolution | VerifyKeyEpochGraphResult> => {
    try {
      return await resolveCausalAuthorityDag({
        epochsById: byId,
        tipEpochIds: tips,
        trustedGenesisEpochId: genId,
      });
    } catch (error) {
      return bad(
        error instanceof Error ? error.message : 'DAG failed',
        failedId
      );
    }
  };

  let lastRes: CausalAuthorityResolution | undefined;
  let lastEpId: KeyEpochId | undefined;
  for (const ep of sorted) {
    const id = ep.epochId;
    const expId = await computeEpochId(
      ep.spaceId,
      ep.docId,
      ep.depth,
      ep.signerDeviceId,
      ep.membersHash,
      ep.tree.treeHash,
      ep.createdAt,
      ep.parentEpochIds
    );
    if (id !== expId) return bad('epochId mismatch', id);
    const epRes = await runDag([id], id);
    if ('ok' in epRes) return epRes;
    if (epRes.excludedEpochIds.has(id)) return bad('Signer unauthorized', id);
    lastRes = epRes;
    lastEpId = id;

    const pTrees: ReconstructedRatchetTree[] = [];
    for (const pid of ep.parentEpochIds) {
      const pt = trees.get(pid);
      if (!pt) return bad('Missing parent tree', id);
      pTrees.push(pt);
    }

    let tr: Awaited<ReturnType<typeof verifyAndApplyRatchetTreeUpdate>>;
    try {
      tr = await verifyAndApplyRatchetTreeUpdate({
        epoch: ep,
        hashCache,
        members: epRes.members,
        parentTrees: pTrees,
        requireSignature: true,
        revokedOrExcludedDeviceIds: excludedAndRevoked(
          ep.revokedDeviceIds,
          epRes,
          byId
        ),
      });
    } catch (error) {
      return bad(error instanceof Error ? error.message : 'Ratchet failed', id);
    }
    if (!tr.ok) return bad(tr.message, id);
    trees.set(id, tr.tree);
    membersByEp.set(id, epRes.members.map(toMember));
  }

  const pSet = new Set<KeyEpochId>();
  for (const ep of sorted) for (const p of ep.parentEpochIds) pSet.add(p);
  const heads = sorted.filter((ep) => !pSet.has(ep.epochId));
  if (!heads.length) return bad('No epoch heads');

  const fullRes =
    heads.length === 1 && heads[0].epochId === lastEpId && lastRes
      ? lastRes
      : await runDag(heads.map((h) => h.epochId));
  if ('ok' in fullRes) return fullRes;

  const excl = fullRes.excludedEpochIds;
  const activeHeads = heads.filter((h) => !excl.has(h.epochId));
  const effHeads = activeHeads.length ? activeHeads : heads;
  const latestEpoch = effHeads.at(-1) ?? sorted.at(-1);
  if (!latestEpoch) return bad('Empty epoch graph');

  const graph: VerifiedKeyEpochGraph = {
    conflictResolutions: fullRes.conflictResolutions,
    convergedMembers: fullRes.members.map(toMember),
    epochs: sorted,
    excludedEpochIds: excl,
    hasConcurrentHeads: effHeads.length > 1,
    heads: effHeads,
    latestEpoch,
    membersByEpochId: membersByEp,
    ok: true,
    safeWriteHead: effHeads.length === 1 ? latestEpoch : null,
  };
  GRAPH_CACHE.set(graph, [genesis.spaceId, genesis.docId, genId, byId, trees]);
  return graph;
}

export async function resolveScopeGraph(
  spaceId: string,
  docId: string,
  verifiedGraph?: VerifiedKeyEpochGraph,
  epochs?: readonly KeyEpochRecord[],
  trustedGenesis?: KeyEpochId,
  includeEp?: KeyEpochRecord
): Promise<
  | readonly [true, VerifiedKeyEpochGraph, GraphInternals]
  | readonly [false, 'key-pending' | 'unauthorized']
> {
  const cached = verifiedGraph ? GRAPH_CACHE.get(verifiedGraph) : undefined;
  if (verifiedGraph && cached) {
    return (trustedGenesis !== undefined && cached[2] !== trustedGenesis) ||
      cached[0] !== spaceId ||
      cached[1] !== docId
      ? [false, 'unauthorized']
      : [true, verifiedGraph, cached];
  }
  const base = verifiedGraph?.epochs ?? epochs ?? [];
  const src =
    includeEp && !base.some((e) => e.epochId === includeEp.epochId)
      ? [...base, includeEp]
      : base;
  if (!src.length) return [false, 'key-pending'];
  if (typeof trustedGenesis !== 'string' || !trustedGenesis) {
    return [false, 'unauthorized'];
  }
  const v = await verifyKeyEpochGraph(src, {
    docId,
    spaceId,
    trustedGenesisEpochId: trustedGenesis,
  });
  const intern = v.ok ? GRAPH_CACHE.get(v) : undefined;
  return v.ok && intern ? [true, v, intern] : [false, 'unauthorized'];
}

/** Unwraps the symmetric epoch key for a device from a key epoch record. */
export async function unwrapEpochKey(
  epochRecord: KeyEpochRecord,
  identity: DeviceIdentity,
  options: Readonly<{
    epochs?: readonly KeyEpochRecord[];
    expectedDocId?: string;
    expectedSpaceId?: string;
    trustedGenesisEpochId?: KeyEpochId;
    verifiedGraph?: VerifiedKeyEpochGraph;
  }> = {}
): Promise<
  | Readonly<{ epochKey: CryptoKey; ok: true; role: E2eeMemberRole }>
  | Readonly<{ ok: false; reason: 'invalid-ciphertext' | 'key-unavailable' }>
> {
  const fail = (
    reason: 'invalid-ciphertext' | 'key-unavailable' = 'key-unavailable'
  ) => ({ ok: false as const, reason });
  const spaceId = options.expectedSpaceId ?? epochRecord.spaceId;
  const docId = options.expectedDocId ?? epochRecord.docId;
  const eid = epochRecord.epochId;
  const devId = identity?.deviceId;
  if (
    typeof devId !== 'string' ||
    !identity.agreementKeyPair?.privateKey ||
    epochRecord.spaceId !== spaceId ||
    epochRecord.docId !== docId
  ) {
    return fail();
  }
  const res = await resolveScopeGraph(
    spaceId,
    docId,
    options.verifiedGraph,
    options.epochs,
    options.trustedGenesisEpochId,
    epochRecord
  );
  if (!res[0]) return fail();
  const graph = res[1];
  const byId = res[2][3];
  const trees = res[2][4];
  if (graph.excludedEpochIds.has(eid)) return fail();
  const ep = byId.get(eid);
  if (!ep || !sameValue(ep, epochRecord)) return fail();

  const mem = graph.membersByEpochId
    .get(eid)
    ?.find((m) => m.deviceId === devId);
  const tree = trees.get(eid);
  if (!mem || !tree) return fail();

  try {
    const epochKey = await unwrapRatchetEpochKey({
      agreementPrivateKey: identity.agreementKeyPair.privateKey,
      deviceId: devId,
      epoch: ep,
      epochsById: byId,
      tree,
      treesByEpochId: trees,
    });
    return { epochKey, ok: true, role: mem.role };
  } catch {
    return fail('invalid-ciphertext');
  }
}
