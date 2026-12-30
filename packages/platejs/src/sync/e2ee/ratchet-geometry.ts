import {
  cmpStr,
  decodeX25519PubKey,
  encodeInjectiveFields,
  encodeInjectiveKey,
  fromBase64Url,
  generateKeyPairRaw,
  getSubtle,
  hkdfExpandBytes,
  isAllZero,
  randomBytes,
  sha256HexFields,
  signEd25519,
  toBase64Url,
  toBytes,
  verifyEd25519,
} from './crypto';

const BEEKEM = 'local-sync-beekem-v2:';
const MAX_CAP = 1 << 20;
const MAX_CACHE = 50_000;

/** Access role assigned to a member in an E2EE key epoch. */
export type E2eeMemberRole = 'admin' | 'edit' | 'read';

/** Member key and role specification prior to ratchet leaf slot assignment. */
export interface RatchetMemberInput {
  readonly agreementPublicKey: string;
  readonly deviceId: string;
  readonly role: E2eeMemberRole;
  readonly signingPublicKey: string;
}

/** Ratchet tree member entry pairing device keys and role with leaf index. */
export interface RatchetEpochMember extends RatchetMemberInput {
  readonly leafIndex: number;
}

/** Membership mutation operation recorded inside a signed key epoch. */
export type EpochMembershipOp =
  | Readonly<{ kind: 'add'; member: RatchetMemberInput }>
  | Readonly<{ deviceId: string; kind: 'revoke' }>
  | Readonly<{ deviceId: string; kind: 'set-role'; role: E2eeMemberRole }>
  | Readonly<{
      agreementPublicKey: string;
      deviceId: string;
      kind: 'rotate-leaf-key';
    }>;

/** Ephemeral X25519 and AES-GCM wrapped node secret targeting a copath node. */
export interface TreePathCiphertext {
  readonly ciphertext: string;
  readonly ephemeralPublicKey: string;
  readonly iv: string;
  readonly targetNodeEpochId: string;
  readonly targetNodeIndex: number;
}

/** Updated internal ratchet node entry carrying public key, commitment, and ciphertexts. */
export interface RatchetTreePathEntry {
  readonly ciphertexts: readonly TreePathCiphertext[];
  readonly derivedFromChild?: number;
  readonly nodeIndex: number;
  readonly publicKey: string;
  readonly secretCommit: string;
}

/** Complete ratchet tree direct-path update payload stored in a key epoch. */
export interface RatchetTreeUpdate {
  readonly activeRootIndex: number;
  readonly capacity: number;
  readonly path: readonly RatchetTreePathEntry[];
  readonly senderLeafIndex: number;
  readonly senderWrap?: TreePathCiphertext;
  readonly treeHash: string;
}

/** Deterministic conflict resolution outcome emitted while merging concurrent ratchet epochs. */
export interface RatchetConflictResolution {
  readonly deviceId: string;
  readonly kind:
    | 'compromised-admin-branch-excluded'
    | 'leaf-slot-relocated'
    | 'mutual-admin-tiebreak'
    | 'revoke-beats-add'
    | 'role-downgrade-wins';
  readonly winningEpochId: string;
}

/** Structural shape of a key epoch record consumed by ratchet algorithms. */
export interface RatchetEpochLike {
  readonly checkpointEnvelopeId?: string;
  readonly conflictResolutions?: readonly RatchetConflictResolution[];
  readonly createdAt?: number;
  readonly depth: number;
  readonly docId: string;
  readonly epochId: string;
  readonly membersHash: string;
  readonly ops: readonly EpochMembershipOp[];
  readonly parentEpochIds: readonly string[];
  readonly revokedCutoff?: Readonly<Record<string, number>>;
  readonly revokedDeviceIds: readonly string[];
  readonly sig?: string;
  readonly signature?: string;
  readonly signerDeviceId: string;
  readonly spaceId: string;
  readonly tree: RatchetTreeUpdate;
}

/** Reconstructed internal ratchet tree node with public key and setter metadata. */
export interface RatchetInternalNode {
  readonly epochId: string;
  readonly publicKey: string;
  readonly setterDeviceId: string;
}

/** In-memory reconstructed ratchet tree indexing leaves, internal nodes, and hash. */
export interface ReconstructedRatchetTree {
  readonly activeRootIndex: number;
  readonly capacity: number;
  readonly internalNodes: ReadonlyMap<number, RatchetInternalNode>;
  readonly leavesByDeviceId: ReadonlyMap<string, RatchetEpochMember>;
  readonly leavesByIndex: ReadonlyMap<number, RatchetEpochMember>;
  readonly treeHash: string;
}

export const compareEpochsByDepth = (
  a: Pick<RatchetEpochLike, 'depth' | 'epochId'>,
  b: Pick<RatchetEpochLike, 'depth' | 'epochId'>
): number => a.depth - b.depth || cmpStr(a.epochId, b.epochId);

export function collectAncestorEpochIds(
  startIds: readonly string[],
  epochsById: ReadonlyMap<string, Pick<RatchetEpochLike, 'parentEpochIds'>>
): Set<string> {
  const seen = new Set<string>();
  const stack = [...startIds];
  while (stack.length) {
    const id = stack.pop();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const ep = epochsById.get(id);
    if (ep) for (const p of ep.parentEpochIds) stack.push(p);
  }
  return seen;
}

export function validateEpochDag<
  T extends Pick<RatchetEpochLike, 'depth' | 'epochId' | 'parentEpochIds'>,
>(
  epochsById: ReadonlyMap<string, T>,
  tipEpochIds: readonly string[] | undefined,
  trustedGenesis: string | undefined,
  computeAnc: boolean,
  noDupParents: boolean
):
  | readonly [true, T[], T | undefined, Map<string, Set<string>>]
  | readonly [false, string, string | undefined] {
  const reach = new Map<string, T>();
  if (tipEpochIds) {
    const stack = [...tipEpochIds];
    while (stack.length) {
      const id = stack.pop();
      if (!id || reach.has(id)) continue;
      const ep = epochsById.get(id);
      if (!ep) return [false, `Unknown epoch "${id}"`, id];
      reach.set(id, ep);
      for (const p of ep.parentEpochIds) stack.push(p);
    }
  } else {
    for (const [id, ep] of epochsById) reach.set(id, ep);
  }
  const ordered = [...reach.values()].sort(compareEpochsByDepth);
  const ancs = new Map<string, Set<string>>();
  if (!ordered.length) return [true, ordered, undefined, ancs];

  const gens = ordered.filter((e) => !e.parentEpochIds.length);
  const [gen] = gens;
  if (gens.length !== 1 || gen?.depth !== 0) {
    return [false, 'Invalid genesis epoch', gen?.epochId];
  }
  if (trustedGenesis !== undefined && gen.epochId !== trustedGenesis) {
    return [false, 'Untrusted genesis epoch', gen.epochId];
  }

  for (const ep of ordered) {
    if (ep.epochId === gen.epochId) {
      if (computeAnc) ancs.set(ep.epochId, new Set());
      continue;
    }
    const seen = noDupParents ? new Set<string>() : undefined;
    const anc = computeAnc ? new Set<string>() : undefined;
    let maxD = -1;
    for (const pid of ep.parentEpochIds) {
      if (seen) {
        if (seen.has(pid)) return [false, 'Duplicate parent', ep.epochId];
        seen.add(pid);
      }
      const p = reach.get(pid);
      if (!p) return [false, 'Missing parent', ep.epochId];
      if (p.depth >= ep.depth) return [false, 'Invalid depth', ep.epochId];
      if (p.depth > maxD) maxD = p.depth;
      if (anc) {
        anc.add(pid);
        for (const a of ancs.get(pid) ?? []) anc.add(a);
      }
    }
    if (ep.depth !== maxD + 1) return [false, 'Invalid depth', ep.epochId];
    if (anc) {
      if (anc.has(ep.epochId)) return [false, 'Cyclic epoch', ep.epochId];
      ancs.set(ep.epochId, anc);
    }
  }
  return [true, ordered, gen, ancs];
}

/** Returns the smallest power of two greater than or equal to `n`. */
export function nextPowerOfTwo(n: number): number {
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_CAP) {
    throw new RangeError('Capacity out of range');
  }
  let cap = 1;
  while (cap < n) cap *= 2;
  return cap;
}

/** Returns true when `n` is a valid power-of-two ratchet tree capacity. */
export const isPowerOfTwo = (n: number): boolean =>
  Number.isSafeInteger(n) && n >= 1 && n <= MAX_CAP && (n & (n - 1)) === 0;

export const isLeafNodeIndex = (i: number): boolean => (i & 1) === 0;

export function nodeLevel(i: number): number {
  let k = 0;
  for (let v = i; (v & 1) === 1; v >>= 1) k += 1;
  return k;
}

export const leftChild = (i: number): number => i ^ (1 << (nodeLevel(i) - 1));
export const rightChild = (i: number): number => i ^ (3 << (nodeLevel(i) - 1));

function parentNodeIndex(i: number, cap: number): number {
  if (i === cap - 1) return -1;
  const k = nodeLevel(i);
  return (i | (1 << k)) ^ (((i >> (k + 1)) & 1) << (k + 1));
}

export function ancestorsUpTo(i: number, stop: number, cap: number): number[] {
  const out: number[] = [];
  for (let cur = i; cur !== stop;) {
    const p = parentNodeIndex(cur, cap);
    if (p < 0) break;
    out.push(p);
    cur = p;
  }
  return out;
}

export function isDescendantOrEqual(i: number, anc: number, cap: number) {
  for (let cur = i; cur >= 0; cur = parentNodeIndex(cur, cap)) {
    if (cur === anc) return true;
  }
  return false;
}

export function computeActiveRootIndex(
  leaves: readonly number[],
  cap: number
): number {
  const [first] = leaves;
  if (first === undefined) return -1;
  let cur = first * 2;
  if (leaves.length === 1) return cur;
  const lastLeaf = leaves.at(-1);
  if (lastLeaf === undefined) return cur;
  const last = lastLeaf * 2;
  while (!isDescendantOrEqual(last, cur, cap)) {
    const p = parentNodeIndex(cur, cap);
    if (p < 0) return cap - 1;
    cur = p;
  }
  return cur;
}

export function computeActiveCounts(
  leaves: ReadonlyMap<number, RatchetEpochMember>,
  cap: number
): Map<number, number> {
  const counts = new Map<number, number>();
  for (const li of leaves.keys()) {
    for (let c = li * 2; c >= 0; c = parentNodeIndex(c, cap)) {
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
  }
  return counts;
}

export function resolveSingleNode(
  i: number,
  counts: ReadonlyMap<number, number>,
  nodes: ReadonlyMap<number, RatchetInternalNode>
): number {
  for (let c = i; ;) {
    if (isLeafNodeIndex(c) || nodes.has(c)) return c;
    const l = leftChild(c);
    const r = rightChild(c);
    if ((counts.get(l) ?? 0) > 0) c = l;
    else if ((counts.get(r) ?? 0) > 0) c = r;
    else throw new Error('Empty subtree');
  }
}

const emptyHashP = new Map<number, Promise<string>>();
const emptyHash = (lvl: number): Promise<string> => {
  let p = emptyHashP.get(lvl);
  if (!p) {
    p = sha256HexFields([`${BEEKEM}empty`, String(lvl)]).catch(
      (error: unknown) => {
        emptyHashP.delete(lvl);
        throw error;
      }
    );
    emptyHashP.set(lvl, p);
  }
  return p;
};

export function mergeBoundedCache(
  target: Map<string, string> | undefined,
  staged: ReadonlyMap<string, string>
): void {
  if (!target) return;
  for (const [k, v] of staged) target.set(k, v);
  while (target.size > MAX_CACHE) {
    const first = target.keys().next();
    if (first.done) break;
    target.delete(first.value);
  }
}

export async function computeMerkleTreeHash(
  cap: number,
  leaves: ReadonlyMap<number, RatchetEpochMember>,
  nodes: ReadonlyMap<number, RatchetInternalNode>,
  counts: ReadonlyMap<number, number>,
  spaceId: string,
  docId: string,
  readCache?: ReadonlyMap<string, string>,
  stage?: Map<string, string>
): Promise<string> {
  const get = (k: string) => stage?.get(k) ?? readCache?.get(k);
  const walk = async (idx: number): Promise<string> => {
    const lvl = nodeLevel(idx);
    if ((counts.get(idx) ?? 0) === 0) return emptyHash(lvl);
    if (lvl === 0) {
      const m = leaves.get(idx >> 1);
      if (!m) return emptyHash(0);
      const k = encodeInjectiveKey([
        'L',
        spaceId,
        docId,
        String(m.leafIndex),
        m.deviceId,
        m.role,
        m.signingPublicKey,
        m.agreementPublicKey,
      ]);
      const hit = get(k);
      if (hit !== undefined) return hit;
      const d = await sha256HexFields([
        `${BEEKEM}leaf`,
        String(idx),
        m.deviceId,
        m.role,
        m.agreementPublicKey,
        m.signingPublicKey,
      ]);
      stage?.set(k, d);
      return d;
    }

    const n = nodes.get(idx);
    const tag = n?.epochId ?? '';
    const intactKey =
      n && tag && tag !== 'self' && tag !== 'pending'
        ? encodeInjectiveKey([
            'S',
            spaceId,
            docId,
            String(cap),
            String(idx),
            tag,
            n.publicKey,
            n.setterDeviceId,
          ])
        : '';
    if (intactKey) {
      const hit = get(intactKey);
      if (hit !== undefined) return hit;
    }

    const [lh, rh] = await Promise.all([
      walk(leftChild(idx)),
      walk(rightChild(idx)),
    ]);
    const nf = [
      String(idx),
      tag,
      n?.publicKey ?? '',
      n?.setterDeviceId ?? '',
      lh,
      rh,
    ];
    const nk = encodeInjectiveKey(['N', spaceId, docId, ...nf]);
    const hit = get(nk);
    if (hit !== undefined) {
      if (intactKey) stage?.set(intactKey, hit);
      return hit;
    }
    const d = await sha256HexFields([`${BEEKEM}node`, ...nf]);
    stage?.set(nk, d);
    if (intactKey) stage?.set(intactKey, d);
    return d;
  };
  return walk(cap - 1);
}

const wrapAad = (
  spaceId: string,
  docId: string,
  depth: number,
  parents: readonly string[],
  srcIdx: number,
  tgtIdx: number,
  tgtEpoch: string,
  tgtPub: string,
  ephPub: string
) => {
  const sp = parents.slice().sort();
  return encodeInjectiveFields([
    `${BEEKEM}wrap`,
    spaceId,
    docId,
    String(depth),
    String(sp.length),
    ...sp,
    String(srcIdx),
    String(tgtIdx),
    tgtEpoch,
    tgtPub,
    ephPub,
  ]);
};

export const deriveParentSecret = (
  child: Uint8Array,
  parentIdx: number,
  spaceId: string,
  docId: string
): Promise<Uint8Array<ArrayBuffer>> =>
  hkdfExpandBytes(
    child,
    encodeInjectiveFields([
      `${BEEKEM}derive-parent`,
      spaceId,
      docId,
      String(parentIdx),
    ]),
    32,
    encodeInjectiveFields([`${BEEKEM}derive-parent`, spaceId, docId])
  );

export const commitNodeSecret = (
  idx: number,
  secret: Uint8Array
): Promise<string> =>
  sha256HexFields([`${BEEKEM}secret-commit`, String(idx), toBase64Url(secret)]);

export async function deriveEpochCryptoKey(
  rootSecret: Uint8Array,
  spaceId: string,
  docId: string,
  depth: number,
  signer: string,
  treeHash: string,
  parents: readonly string[]
): Promise<CryptoKey> {
  const sp = parents.slice().sort();
  const raw = await hkdfExpandBytes(
    rootSecret,
    encodeInjectiveFields([
      `${BEEKEM}epoch-key`,
      spaceId,
      docId,
      String(depth),
      signer,
      treeHash,
      String(sp.length),
      ...sp,
    ]),
    32,
    encodeInjectiveFields([`${BEEKEM}epoch-key`, treeHash])
  );
  return getSubtle().importKey('raw', raw, 'HKDF', false, [
    'deriveBits',
    'deriveKey',
  ]);
}

async function runWrapCipher(
  mode: 'decrypt' | 'encrypt',
  priv: CryptoKey,
  peerPubRaw: Uint8Array<ArrayBuffer>,
  aad: Uint8Array<ArrayBuffer>,
  iv: Uint8Array<ArrayBuffer>,
  data: Uint8Array<ArrayBuffer>
): Promise<Uint8Array<ArrayBuffer>> {
  const s = getSubtle();
  const pub = await s.importKey(
    'raw',
    peerPubRaw,
    { name: 'X25519' },
    false,
    []
  );
  const shared = new Uint8Array(
    await s.deriveBits({ name: 'X25519', public: pub }, priv, 256)
  );
  if (isAllZero(shared)) throw new Error('Zero X25519 shared');
  const key = await s.importKey(
    'raw',
    await hkdfExpandBytes(shared, aad, 32, iv),
    { name: 'AES-GCM' },
    false,
    [mode]
  );
  const p = { additionalData: aad, iv, name: 'AES-GCM' };
  return new Uint8Array(
    mode === 'encrypt'
      ? await s.encrypt(p, key, data)
      : await s.decrypt(p, key, data)
  );
}

export async function wrapSecretToPublicKey(
  secret: Uint8Array,
  tgtPub: string,
  spaceId: string,
  docId: string,
  depth: number,
  parents: readonly string[],
  srcIdx: number,
  tgtIdx: number,
  tgtEpoch: string
): Promise<TreePathCiphertext> {
  const tgtRaw = decodeX25519PubKey(tgtPub);
  const [eph, ephPub] = await generateKeyPairRaw('X25519', true);
  const iv = randomBytes(12);
  const ct = await runWrapCipher(
    'encrypt',
    eph.privateKey,
    tgtRaw,
    wrapAad(
      spaceId,
      docId,
      depth,
      parents,
      srcIdx,
      tgtIdx,
      tgtEpoch,
      tgtPub,
      ephPub
    ),
    iv,
    toBytes(secret)
  );
  return {
    ciphertext: toBase64Url(ct),
    ephemeralPublicKey: ephPub,
    iv: toBase64Url(iv),
    targetNodeEpochId: tgtEpoch,
    targetNodeIndex: tgtIdx,
  };
}

export async function unwrapSecretWithPrivateKey(
  w: TreePathCiphertext,
  priv: CryptoKey,
  tgtPub: string,
  ep: RatchetEpochLike,
  srcIdx: number
): Promise<Uint8Array<ArrayBuffer>> {
  const iv = fromBase64Url(w.iv);
  if (iv.byteLength !== 12) throw new Error('Invalid wrap IV');
  return runWrapCipher(
    'decrypt',
    priv,
    decodeX25519PubKey(w.ephemeralPublicKey),
    wrapAad(
      ep.spaceId,
      ep.docId,
      ep.depth,
      ep.parentEpochIds,
      srcIdx,
      w.targetNodeIndex,
      w.targetNodeEpochId,
      tgtPub,
      w.ephemeralPublicKey
    ),
    iv,
    fromBase64Url(w.ciphertext)
  );
}

function pushWrap(fields: string[], w: RatchetTreeUpdate['senderWrap']): void {
  if (!w) fields.push('0');
  else {
    fields.push(
      '1',
      String(w.targetNodeIndex),
      w.targetNodeEpochId,
      w.ephemeralPublicKey,
      w.iv,
      w.ciphertext
    );
  }
}

function epochSigningData(ep: RatchetEpochLike): Uint8Array<ArrayBuffer> {
  const parents = ep.parentEpochIds.slice().sort();
  const ops = sortMembershipOps(ep.ops);
  const revoked = Array.isArray(ep.revokedDeviceIds)
    ? [...ep.revokedDeviceIds].sort(cmpStr)
    : [];
  const f: string[] = [
    `${BEEKEM}epoch-sig`,
    ep.spaceId,
    ep.docId,
    ep.epochId,
    String(ep.depth),
    ep.signerDeviceId,
    ep.membersHash,
    ep.tree.treeHash,
    String(ep.tree.capacity),
    String(ep.tree.activeRootIndex),
    String(ep.tree.senderLeafIndex),
    String(parents.length),
    ...parents,
    String(revoked.length),
    ...revoked,
    String(ops.length),
  ];

  for (const op of ops) {
    f.push(op.kind);
    if (op.kind === 'add') {
      const m = op.member;
      f.push(m.deviceId, m.role, m.agreementPublicKey, m.signingPublicKey);
    } else if (op.kind === 'revoke') f.push(op.deviceId);
    else if (op.kind === 'set-role') f.push(op.deviceId, op.role);
    else if (op.kind === 'rotate-leaf-key') {
      f.push(op.deviceId, op.agreementPublicKey);
    }
  }

  pushWrap(f, ep.tree.senderWrap);
  f.push(String(ep.tree.path.length));
  for (const e of ep.tree.path) {
    f.push(
      String(e.nodeIndex),
      e.publicKey,
      e.secretCommit,
      e.derivedFromChild !== undefined ? String(e.derivedFromChild) : ''
    );
    const cts = e.ciphertexts
      .slice()
      .sort((a, b) => a.targetNodeIndex - b.targetNodeIndex);
    f.push(String(cts.length));
    for (const ct of cts) pushWrap(f, ct);
  }

  f.push(
    ep.checkpointEnvelopeId !== undefined ? '1' : '0',
    ep.checkpointEnvelopeId ?? '',
    ep.createdAt !== undefined ? '1' : '0',
    ep.createdAt !== undefined ? String(ep.createdAt) : ''
  );

  if (ep.revokedCutoff !== undefined) {
    const keys = Object.keys(ep.revokedCutoff).sort();
    f.push('1', String(keys.length));
    for (const k of keys) f.push(k, String(ep.revokedCutoff[k]));
  } else f.push('0');

  if (ep.conflictResolutions !== undefined) {
    const res = ep.conflictResolutions
      .slice()
      .sort((a, b) =>
        cmpStr(
          `${a.kind}:${a.deviceId}:${a.winningEpochId}`,
          `${b.kind}:${b.deviceId}:${b.winningEpochId}`
        )
      );
    f.push('1', String(res.length));
    for (const r of res) f.push(r.kind, r.deviceId, r.winningEpochId);
  } else f.push('0');

  return encodeInjectiveFields(f);
}

/** Signs the canonical fields of a ratchet epoch using Ed25519. */
export const signRatchetEpoch = (
  epoch: RatchetEpochLike,
  signingPrivateKey: CryptoKey
): Promise<string> => signEd25519(signingPrivateKey, epochSigningData(epoch));

export const verifyRatchetEpochSignature = (
  epoch: RatchetEpochLike,
  pubKey: string
): Promise<boolean> => {
  const sig = epoch.signature ?? epoch.sig;
  return sig
    ? verifyEd25519(pubKey, sig, epochSigningData(epoch))
    : Promise.resolve(false);
};

/** Computes a deterministic SHA-256 digest of sorted epoch member records. */
export function computeMembersHash(
  members: readonly RatchetEpochMember[]
): Promise<string> {
  const f = ['local-sync-members-v2'];
  for (const m of members
    .slice()
    .sort(
      (a, b) => a.leafIndex - b.leafIndex || cmpStr(a.deviceId, b.deviceId)
    )) {
    f.push(
      String(m.leafIndex),
      m.deviceId,
      m.role,
      m.agreementPublicKey,
      m.signingPublicKey
    );
  }
  return sha256HexFields(f);
}

const opSortKey = (op: EpochMembershipOp): string =>
  op.kind === 'add'
    ? `0:${op.member.deviceId}:${op.member.role}:${op.member.agreementPublicKey}`
    : op.kind === 'set-role'
      ? `1:${op.deviceId}:${op.role}`
      : op.kind === 'rotate-leaf-key'
        ? `2:${op.deviceId}:${op.agreementPublicKey}`
        : op.kind === 'revoke'
          ? `3:${op.deviceId}`
          : '';

/** Sorts epoch membership operations into canonical deterministic evaluation order. */
export const sortMembershipOps = (
  ops: readonly EpochMembershipOp[]
): EpochMembershipOp[] =>
  ops.slice().sort((a, b) => cmpStr(opSortKey(a), opSortKey(b)));

export function collectDirtySubtreeNodes(
  parentTrees: readonly ReconstructedRatchetTree[],
  leavesByIndex: ReadonlyMap<number, RatchetEpochMember>,
  leavesByDeviceId: ReadonlyMap<string, RatchetEpochMember>,
  senderLeafIndex: number,
  revokedOrExcluded: readonly string[],
  cap: number,
  rootIdx: number,
  counts: ReadonlyMap<number, number>
): readonly [number[], Map<number, RatchetInternalNode>] {
  const dirtyLeaves = new Set<number>([senderLeafIndex]);
  const badSetters = new Set<string>(revokedOrExcluded);

  if (!parentTrees.length) {
    for (const idx of leavesByIndex.keys()) dirtyLeaves.add(idx);
  } else {
    const allIdx = new Set<number>(leavesByIndex.keys());
    for (const pt of parentTrees) {
      for (const idx of pt.leavesByIndex.keys()) allIdx.add(idx);
      for (const [devId, prev] of pt.leavesByDeviceId) {
        const next = leavesByDeviceId.get(devId);
        // PCS guarantee: blank any internal node whose setter rotated leaf key or left.
        if (
          !next ||
          next.agreementPublicKey !== prev.agreementPublicKey ||
          next.signingPublicKey !== prev.signingPublicKey
        ) {
          badSetters.add(devId);
        }
      }
    }
    for (const idx of allIdx) {
      const n = leavesByIndex.get(idx);
      for (const pt of parentTrees) {
        const p = pt.leavesByIndex.get(idx);
        if (
          Boolean(p) !== Boolean(n) ||
          (p &&
            n &&
            (p.deviceId !== n.deviceId ||
              p.role !== n.role ||
              p.agreementPublicKey !== n.agreementPublicKey ||
              p.signingPublicKey !== n.signingPublicKey))
        ) {
          dirtyLeaves.add(idx);
          break;
        }
      }
    }
  }

  const baseNodes = new Map<number, RatchetInternalNode>();
  const dirty = new Set<number>();
  const [firstTree] = parentTrees;
  if (firstTree) {
    for (const [idx, node] of firstTree.internalNodes) {
      if (
        parentTrees.every((pt, i) => {
          if (i === 0) return true;
          const o = pt.internalNodes.get(idx);
          return (
            o !== undefined &&
            o.epochId === node.epochId &&
            o.publicKey === node.publicKey &&
            o.setterDeviceId === node.setterDeviceId
          );
        })
      ) {
        baseNodes.set(idx, node);
      }
    }
  }

  if (rootIdx < 0 || isLeafNodeIndex(rootIdx)) return [[], new Map()];

  const markAnc = (n: number) => {
    for (const a of ancestorsUpTo(n, rootIdx, cap)) dirty.add(a);
  };
  for (const li of dirtyLeaves) {
    if (li * 2 < 2 * cap - 1) markAnc(li * 2);
  }
  for (const [idx, node] of baseNodes) {
    if (badSetters.has(node.setterDeviceId)) {
      dirty.add(idx);
      if (isDescendantOrEqual(idx, rootIdx, cap)) markAnc(idx);
    }
  }
  for (const idx of [...baseNodes.keys()]) {
    if (
      dirty.has(idx) ||
      !isDescendantOrEqual(idx, rootIdx, cap) ||
      !counts.get(leftChild(idx)) ||
      !counts.get(rightChild(idx))
    ) {
      baseNodes.delete(idx);
    }
  }

  const visit = (idx: number): void => {
    if (isLeafNodeIndex(idx)) return;
    const l = leftChild(idx);
    const r = rightChild(idx);
    const lc = counts.get(l) ?? 0;
    const rc = counts.get(r) ?? 0;
    if (lc > 0 && rc > 0 && !baseNodes.has(idx)) {
      dirty.add(idx);
      markAnc(idx);
    }
    if (lc > 0) visit(l);
    if (rc > 0) visit(r);
  };
  visit(rootIdx);

  for (const idx of dirty) baseNodes.delete(idx);
  const activeDirty = [...dirty].filter(
    (idx) =>
      isDescendantOrEqual(idx, rootIdx, cap) &&
      (counts.get(leftChild(idx)) ?? 0) > 0 &&
      (counts.get(rightChild(idx)) ?? 0) > 0
  );
  return [activeDirty, baseNodes];
}
