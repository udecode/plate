import {
  encodeInjectiveFields,
  encodeInjectiveKey,
  fromBase64Url,
  getSubtle,
  hkdfExpandBytes,
  isAllZero,
  sha256HexFields,
  signEd25519,
  toBase64Url,
  toBytes,
  verifyEd25519,
} from './crypto';

const DOMAIN_LEAF_HASH = 'local-sync-beekem-v2:leaf';
const DOMAIN_NODE_HASH = 'local-sync-beekem-v2:node';
const DOMAIN_EMPTY_HASH = 'local-sync-beekem-v2:empty';
const DOMAIN_DERIVE_PARENT = 'local-sync-beekem-v2:derive-parent';
const DOMAIN_WRAP = 'local-sync-beekem-v2:wrap';
const DOMAIN_EPOCH_KEY = 'local-sync-beekem-v2:epoch-key';
const DOMAIN_SECRET_COMMIT = 'local-sync-beekem-v2:secret-commit';
const DOMAIN_EPOCH_SIG = 'local-sync-beekem-v2:epoch-sig';

/** Maximum supported leaf capacity for a BeeKEM ratchet tree. */
export const MAX_RATCHET_CAPACITY = 1 << 20;
/** Upper bound on cached Merkle subtree hash entries retained in memory. */
export const MAX_HASH_CACHE_ENTRIES = 50_000;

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
export interface RatchetPathCiphertext {
  readonly ciphertext: string;
  readonly ephemeralPublicKey: string;
  readonly iv: string;
  readonly targetNodeEpochId: string;
  readonly targetNodeIndex: number;
}

/** Updated internal ratchet node entry carrying public key, commitment, and ciphertexts. */
export interface RatchetPathEntry {
  readonly ciphertexts: readonly RatchetPathCiphertext[];
  readonly derivedFromChild?: number;
  readonly nodeIndex: number;
  readonly publicKey: string;
  readonly secretCommit: string;
}

/** Complete ratchet tree direct-path update payload stored in a key epoch. */
export interface RatchetTreeUpdatePayload {
  readonly activeRootIndex: number;
  readonly capacity: number;
  readonly path: readonly RatchetPathEntry[];
  readonly senderLeafIndex: number;
  readonly senderWrap?: RatchetPathCiphertext;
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
  readonly signature?: string;
  readonly signerDeviceId: string;
  readonly spaceId: string;
  readonly tree: RatchetTreeUpdatePayload;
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

/** Returns the smallest power of two greater than or equal to `n`. */
export function nextPowerOfTwo(n: number): number {
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_RATCHET_CAPACITY) {
    throw new RangeError(
      `Ratchet capacity request ${String(n)} out of safe range [1, ${MAX_RATCHET_CAPACITY}]`
    );
  }
  let cap = 1;
  while (cap < n) cap *= 2;
  return cap;
}

/** Returns true when `n` is a valid power-of-two ratchet tree capacity. */
export function isPowerOfTwo(n: number): boolean {
  return (
    Number.isSafeInteger(n) &&
    n >= 1 &&
    n <= MAX_RATCHET_CAPACITY &&
    (n & (n - 1)) === 0
  );
}

/** Converts a zero-based leaf index into its left-balanced tree node index. */
export function leafToNodeIndex(leafIndex: number): number {
  return leafIndex * 2;
}

/** Converts an even leaf node index back to its zero-based leaf index. */
export function nodeToLeafIndex(nodeIndex: number): number {
  return Math.floor(nodeIndex / 2);
}

/** Returns true when a tree node index refers to a leaf node. */
export function isLeafNodeIndex(nodeIndex: number): boolean {
  return (nodeIndex & 1) === 0;
}

/** Returns the binary tree level of a left-balanced node index. */
export function nodeLevel(nodeIndex: number): number {
  let k = 0;
  let v = nodeIndex;
  while ((v & 1) === 1) {
    v >>= 1;
    k += 1;
  }
  return k;
}

/** Returns the left child node index of an internal tree node. */
export function leftChild(nodeIndex: number): number {
  return nodeIndex ^ (1 << (nodeLevel(nodeIndex) - 1));
}

/** Returns the right child node index of an internal tree node. */
export function rightChild(nodeIndex: number): number {
  return nodeIndex ^ (3 << (nodeLevel(nodeIndex) - 1));
}

/** Returns the root node index for a tree of the given capacity. */
export function rootNodeIndex(capacity: number): number {
  return capacity - 1;
}

/** Returns the parent node index, or `-1` for the tree root. */
export function parentNodeIndex(nodeIndex: number, capacity: number): number {
  if (nodeIndex === rootNodeIndex(capacity)) return -1;
  const k = nodeLevel(nodeIndex);
  const b = (nodeIndex >> (k + 1)) & 1;
  return (nodeIndex | (1 << k)) ^ (b << (k + 1));
}

/** Collects ancestor node indices walking upward from a node to `stopIndex`. */
export function ancestorsUpTo(
  nodeIndex: number,
  stopIndex: number,
  capacity: number
): number[] {
  const out: number[] = [];
  let cur = nodeIndex;
  while (cur !== stopIndex) {
    const p = parentNodeIndex(cur, capacity);
    if (p < 0) break;
    out.push(p);
    cur = p;
  }
  return out;
}

/** Returns true when `nodeIndex` equals or descends from `ancestorIndex`. */
export function isDescendantOrEqual(
  nodeIndex: number,
  ancestorIndex: number,
  capacity: number
): boolean {
  let cur = nodeIndex;
  while (cur >= 0) {
    if (cur === ancestorIndex) return true;
    cur = parentNodeIndex(cur, capacity);
  }
  return false;
}

/** Computes the lowest common ancestor node covering all active leaf indices. */
export function computeActiveRootIndex(
  activeLeafIndices: readonly number[],
  capacity: number
): number {
  if (activeLeafIndices.length === 0) return -1;
  if (activeLeafIndices.length === 1) {
    return leafToNodeIndex(activeLeafIndices[0]);
  }
  let cur = leafToNodeIndex(activeLeafIndices[0]);
  const lastLeaf = activeLeafIndices.at(-1);
  if (lastLeaf === undefined) return cur;
  const last = leafToNodeIndex(lastLeaf);
  while (!isDescendantOrEqual(last, cur, capacity)) {
    const p = parentNodeIndex(cur, capacity);
    if (p < 0) return rootNodeIndex(capacity);
    cur = p;
  }
  return cur;
}

/** Counts active leaf descendants beneath every populated ratchet tree node. */
export function computeActiveCounts(
  leavesByIndex: ReadonlyMap<number, RatchetEpochMember>,
  capacity: number
): Map<number, number> {
  const counts = new Map<number, number>();
  for (const leafIndex of leavesByIndex.keys()) {
    let cur = leafToNodeIndex(leafIndex);
    while (cur >= 0) {
      counts.set(cur, (counts.get(cur) ?? 0) + 1);
      cur = parentNodeIndex(cur, capacity);
    }
  }
  return counts;
}

/** Descends a single-occupied subtree to find its concrete populated node index. */
export function resolveSingleNode(
  nodeIndex: number,
  activeCounts: ReadonlyMap<number, number>,
  internalNodes: ReadonlyMap<number, RatchetInternalNode>
): number {
  let cur = nodeIndex;
  while (true) {
    if (isLeafNodeIndex(cur) || internalNodes.has(cur)) return cur;
    const left = leftChild(cur);
    const right = rightChild(cur);
    if ((activeCounts.get(left) ?? 0) > 0) cur = left;
    else if ((activeCounts.get(right) ?? 0) > 0) cur = right;
    else throw new Error(`Empty subtree at node ${cur}`);
  }
}

const emptySubtreeHashPromises = new Map<number, Promise<string>>();

function getEmptySubtreeHash(level: number): Promise<string> {
  const cached = emptySubtreeHashPromises.get(level);
  if (cached) return cached;
  const p = sha256HexFields([DOMAIN_EMPTY_HASH, String(level)]).catch(
    (error: unknown) => {
      emptySubtreeHashPromises.delete(level);
      throw error;
    }
  );
  emptySubtreeHashPromises.set(level, p);
  return p;
}

/** Merges staged Merkle hash entries into a bounded FIFO cache map. */
export function mergeBoundedCache(
  target: Map<string, string> | undefined,
  staged: ReadonlyMap<string, string>
): void {
  if (!target) return;
  for (const [k, v] of staged) {
    target.set(k, v);
  }
  while (target.size > MAX_HASH_CACHE_ENTRIES) {
    const first = target.keys().next();
    if (first.done) break;
    target.delete(first.value);
  }
}

/** Computes the domain-separated Merkle tree hash over all active ratchet nodes. */
export async function computeMerkleTreeHash(
  capacity: number,
  leavesByIndex: ReadonlyMap<number, RatchetEpochMember>,
  internalNodes: ReadonlyMap<number, RatchetInternalNode>,
  activeCounts: ReadonlyMap<number, number>,
  scope: { readonly docId: string; readonly spaceId: string },
  readCache?: ReadonlyMap<string, string>,
  writeStage?: Map<string, string>
): Promise<string> {
  const lookup = (key: string): string | undefined =>
    writeStage?.get(key) ?? readCache?.get(key);

  const hashSubtree = async (nodeIndex: number): Promise<string> => {
    const level = nodeLevel(nodeIndex);
    if ((activeCounts.get(nodeIndex) ?? 0) === 0) {
      return getEmptySubtreeHash(level);
    }
    if (level === 0) {
      const leaf = leavesByIndex.get(nodeToLeafIndex(nodeIndex));
      if (!leaf) return getEmptySubtreeHash(0);
      const leafKey = encodeInjectiveKey([
        'L',
        scope.spaceId,
        scope.docId,
        String(leaf.leafIndex),
        leaf.deviceId,
        leaf.role,
        leaf.signingPublicKey,
        leaf.agreementPublicKey,
      ]);
      const hit = lookup(leafKey);
      if (hit !== undefined) return hit;
      const digest = await sha256HexFields([
        DOMAIN_LEAF_HASH,
        String(nodeIndex),
        leaf.deviceId,
        leaf.role,
        leaf.agreementPublicKey,
        leaf.signingPublicKey,
      ]);
      writeStage?.set(leafKey, digest);
      return digest;
    }

    const internal = internalNodes.get(nodeIndex);
    const epochTag = internal?.epochId ?? '';
    const isIntact =
      internal !== undefined &&
      epochTag !== 'self' &&
      epochTag !== '' &&
      epochTag !== 'pending';
    const intactKey = isIntact
      ? encodeInjectiveKey([
          'S',
          scope.spaceId,
          scope.docId,
          String(capacity),
          String(nodeIndex),
          epochTag,
          internal.publicKey,
          internal.setterDeviceId,
        ])
      : '';
    if (intactKey) {
      const hit = lookup(intactKey);
      if (hit !== undefined) return hit;
    }

    const [lHash, rHash] = await Promise.all([
      hashSubtree(leftChild(nodeIndex)),
      hashSubtree(rightChild(nodeIndex)),
    ]);

    const nodeKey = encodeInjectiveKey([
      'N',
      scope.spaceId,
      scope.docId,
      String(nodeIndex),
      epochTag,
      internal?.publicKey ?? '',
      internal?.setterDeviceId ?? '',
      lHash,
      rHash,
    ]);
    const hit = lookup(nodeKey);
    if (hit !== undefined) {
      if (intactKey) writeStage?.set(intactKey, hit);
      return hit;
    }
    const computed = await sha256HexFields([
      DOMAIN_NODE_HASH,
      String(nodeIndex),
      epochTag,
      internal?.publicKey ?? '',
      internal?.setterDeviceId ?? '',
      lHash,
      rHash,
    ]);
    writeStage?.set(nodeKey, computed);
    if (intactKey) writeStage?.set(intactKey, computed);
    return computed;
  };
  return hashSubtree(rootNodeIndex(capacity));
}

function buildWrapFields(
  spaceId: string,
  docId: string,
  depth: number,
  parentEpochIds: readonly string[],
  sourceNodeIndex: number,
  targetNodeIndex: number,
  targetNodeEpochId: string,
  targetPublicKeyB64: string,
  ephemeralPublicKey: string
): Uint8Array<ArrayBuffer> {
  const sortedParents = parentEpochIds.slice().sort();
  return encodeInjectiveFields([
    DOMAIN_WRAP,
    spaceId,
    docId,
    String(depth),
    String(sortedParents.length),
    ...sortedParents,
    String(sourceNodeIndex),
    String(targetNodeIndex),
    targetNodeEpochId,
    targetPublicKeyB64,
    ephemeralPublicKey,
  ]);
}

/** Derives a parent node path secret from a child secret via HKDF. */
export function deriveParentSecret(
  childSecret: Uint8Array,
  parentIdx: number,
  spaceId: string,
  docId: string
): Promise<Uint8Array<ArrayBuffer>> {
  const info = encodeInjectiveFields([
    DOMAIN_DERIVE_PARENT,
    spaceId,
    docId,
    String(parentIdx),
  ]);
  const salt = encodeInjectiveFields([DOMAIN_DERIVE_PARENT, spaceId, docId]);
  return hkdfExpandBytes(childSecret, info, 32, salt);
}

/** Computes a SHA-256 commitment hash binding a node index and secret. */
export function commitNodeSecret(
  nodeIndex: number,
  secret: Uint8Array
): Promise<string> {
  return sha256HexFields([
    DOMAIN_SECRET_COMMIT,
    String(nodeIndex),
    toBase64Url(secret),
  ]);
}

/** Derives an HKDF `CryptoKey` for an epoch from the root secret. */
export async function deriveEpochCryptoKey(
  rootSecret: Uint8Array,
  ctx: {
    readonly depth: number;
    readonly docId: string;
    readonly parentEpochIds: readonly string[];
    readonly signerDeviceId: string;
    readonly spaceId: string;
    readonly treeHash: string;
  }
): Promise<CryptoKey> {
  const sortedParents = ctx.parentEpochIds.slice().sort();
  const info = encodeInjectiveFields([
    DOMAIN_EPOCH_KEY,
    ctx.spaceId,
    ctx.docId,
    String(ctx.depth),
    ctx.signerDeviceId,
    ctx.treeHash,
    String(sortedParents.length),
    ...sortedParents,
  ]);
  const salt = encodeInjectiveFields([DOMAIN_EPOCH_KEY, ctx.treeHash]);
  const raw = await hkdfExpandBytes(rootSecret, info, 32, salt);
  return getSubtle().importKey('raw', raw, 'HKDF', false, [
    'deriveBits',
    'deriveKey',
  ]);
}

/** Encrypts a ratchet node secret to a target X25519 public key. */
export async function wrapSecretToPublicKey(
  secret: Uint8Array,
  targetPublicKeyB64: string,
  ctx: {
    readonly depth: number;
    readonly docId: string;
    readonly parentEpochIds: readonly string[];
    readonly sourceNodeIndex: number;
    readonly spaceId: string;
    readonly targetNodeEpochId: string;
    readonly targetNodeIndex: number;
  }
): Promise<RatchetPathCiphertext> {
  const subtle = getSubtle();
  const targetRaw = fromBase64Url(targetPublicKeyB64);
  if (targetRaw.byteLength !== 32 || isAllZero(targetRaw)) {
    throw new Error(
      `Invalid X25519 public key for node ${ctx.targetNodeIndex}`
    );
  }
  const [ephemeral, targetPub] = await Promise.all([
    subtle.generateKey('X25519', true, ['deriveBits']),
    subtle.importKey('raw', targetRaw, { name: 'X25519' }, false, []),
  ]);
  const [ephPubRawBuf, sharedBitsBuf] = await Promise.all([
    subtle.exportKey('raw', ephemeral.publicKey),
    subtle.deriveBits(
      { name: 'X25519', public: targetPub },
      ephemeral.privateKey,
      256
    ),
  ]);
  const sharedBits = new Uint8Array(sharedBitsBuf);
  if (isAllZero(sharedBits)) {
    throw new Error('X25519 shared secret is all-zero (low-order public key)');
  }
  const ephemeralPublicKey = toBase64Url(new Uint8Array(ephPubRawBuf));
  const aad = buildWrapFields(
    ctx.spaceId,
    ctx.docId,
    ctx.depth,
    ctx.parentEpochIds,
    ctx.sourceNodeIndex,
    ctx.targetNodeIndex,
    ctx.targetNodeEpochId,
    targetPublicKeyB64,
    ephemeralPublicKey
  );
  const iv = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(iv);
  const wrapKeyBytes = await hkdfExpandBytes(sharedBits, aad, 32, iv);
  const aesKey = await subtle.importKey(
    'raw',
    wrapKeyBytes,
    { name: 'AES-GCM' },
    false,
    ['encrypt']
  );
  const ct = new Uint8Array(
    await subtle.encrypt(
      { additionalData: aad, iv, name: 'AES-GCM' },
      aesKey,
      toBytes(secret)
    )
  );
  return {
    ciphertext: toBase64Url(ct),
    ephemeralPublicKey,
    iv: toBase64Url(iv),
    targetNodeEpochId: ctx.targetNodeEpochId,
    targetNodeIndex: ctx.targetNodeIndex,
  };
}

/** Decrypts a wrapped ratchet node secret using the recipient X25519 private key. */
export async function unwrapSecretWithPrivateKey(
  wrapped: RatchetPathCiphertext,
  privateKey: CryptoKey,
  targetPublicKeyB64: string,
  ctx: {
    readonly depth: number;
    readonly docId: string;
    readonly parentEpochIds: readonly string[];
    readonly sourceNodeIndex: number;
    readonly spaceId: string;
  }
): Promise<Uint8Array<ArrayBuffer>> {
  const subtle = getSubtle();
  const iv = fromBase64Url(wrapped.iv);
  if (iv.byteLength !== 12) {
    throw new Error(`Invalid ratchet wrap IV length ${iv.byteLength}`);
  }
  const ephRaw = fromBase64Url(wrapped.ephemeralPublicKey);
  if (ephRaw.byteLength !== 32 || isAllZero(ephRaw)) {
    throw new Error('Invalid ratchet wrap ephemeral public key');
  }
  const ephPub = await subtle.importKey(
    'raw',
    ephRaw,
    { name: 'X25519' },
    false,
    []
  );
  const sharedBits = new Uint8Array(
    await subtle.deriveBits({ name: 'X25519', public: ephPub }, privateKey, 256)
  );
  if (isAllZero(sharedBits)) {
    throw new Error('X25519 shared secret is all-zero');
  }
  const aad = buildWrapFields(
    ctx.spaceId,
    ctx.docId,
    ctx.depth,
    ctx.parentEpochIds,
    ctx.sourceNodeIndex,
    wrapped.targetNodeIndex,
    wrapped.targetNodeEpochId,
    targetPublicKeyB64,
    wrapped.ephemeralPublicKey
  );
  const wrapKeyBytes = await hkdfExpandBytes(sharedBits, aad, 32, iv);
  const aesKey = await subtle.importKey(
    'raw',
    wrapKeyBytes,
    { name: 'AES-GCM' },
    false,
    ['decrypt']
  );
  const pt = await subtle.decrypt(
    { additionalData: aad, iv, name: 'AES-GCM' },
    aesKey,
    fromBase64Url(wrapped.ciphertext)
  );
  return new Uint8Array(pt);
}

function appendWrapFields(
  fields: string[],
  wrap: RatchetTreeUpdatePayload['senderWrap']
): void {
  if (!wrap) {
    fields.push('0');
    return;
  }
  fields.push(
    '1',
    String(wrap.targetNodeIndex),
    wrap.targetNodeEpochId,
    wrap.ephemeralPublicKey,
    wrap.iv,
    wrap.ciphertext
  );
}

function epochSigningData(epoch: RatchetEpochLike): Uint8Array<ArrayBuffer> {
  const parents = epoch.parentEpochIds.slice().sort();
  const sortedOps = sortMembershipOps(epoch.ops);
  const revoked = Array.isArray(epoch.revokedDeviceIds)
    ? [...epoch.revokedDeviceIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    : [];
  const fields: string[] = [
    DOMAIN_EPOCH_SIG,
    epoch.spaceId,
    epoch.docId,
    epoch.epochId,
    String(epoch.depth),
    epoch.signerDeviceId,
    epoch.membersHash,
    epoch.tree.treeHash,
    String(epoch.tree.capacity),
    String(epoch.tree.activeRootIndex),
    String(epoch.tree.senderLeafIndex),
    String(parents.length),
    ...parents,
    String(revoked.length),
    ...revoked,
    String(sortedOps.length),
  ];

  for (const op of sortedOps) {
    fields.push(op.kind);
    if (op.kind === 'add') {
      fields.push(
        op.member.deviceId,
        op.member.role,
        op.member.agreementPublicKey,
        op.member.signingPublicKey
      );
    } else if (op.kind === 'revoke') {
      fields.push(op.deviceId);
    } else if (op.kind === 'set-role') {
      fields.push(op.deviceId, op.role);
    } else if (op.kind === 'rotate-leaf-key') {
      fields.push(op.deviceId, op.agreementPublicKey);
    }
  }

  appendWrapFields(fields, epoch.tree.senderWrap);

  fields.push(String(epoch.tree.path.length));
  for (const entry of epoch.tree.path) {
    fields.push(
      String(entry.nodeIndex),
      entry.publicKey,
      entry.secretCommit,
      entry.derivedFromChild !== undefined ? String(entry.derivedFromChild) : ''
    );
    const sortedCts = entry.ciphertexts
      .slice()
      .sort((a, b) => a.targetNodeIndex - b.targetNodeIndex);
    fields.push(String(sortedCts.length));
    for (const ct of sortedCts) {
      appendWrapFields(fields, ct);
    }
  }

  fields.push(
    epoch.checkpointEnvelopeId !== undefined ? '1' : '0',
    epoch.checkpointEnvelopeId ?? '',
    epoch.createdAt !== undefined ? '1' : '0',
    epoch.createdAt !== undefined ? String(epoch.createdAt) : ''
  );

  if (epoch.revokedCutoff !== undefined) {
    const cutoffKeys = Object.keys(epoch.revokedCutoff).sort();
    fields.push('1', String(cutoffKeys.length));
    for (const k of cutoffKeys) {
      fields.push(k, String(epoch.revokedCutoff[k]));
    }
  } else {
    fields.push('0');
  }

  if (epoch.conflictResolutions !== undefined) {
    const sortedRes = epoch.conflictResolutions.slice().sort((a, b) => {
      const ka = `${a.kind}:${a.deviceId}:${a.winningEpochId}`;
      const kb = `${b.kind}:${b.deviceId}:${b.winningEpochId}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
    fields.push('1', String(sortedRes.length));
    for (const res of sortedRes) {
      fields.push(res.kind, res.deviceId, res.winningEpochId);
    }
  } else {
    fields.push('0');
  }

  return encodeInjectiveFields(fields);
}

/** Signs the canonical fields of a ratchet epoch using Ed25519. */
export function signRatchetEpoch(
  epoch: RatchetEpochLike,
  signingPrivateKey: CryptoKey
): Promise<string> {
  return signEd25519(signingPrivateKey, epochSigningData(epoch));
}

/** Verifies the Ed25519 signature over a ratchet epoch's canonical fields. */
export function verifyRatchetEpochSignature(
  epoch: RatchetEpochLike,
  signerSigningPublicKey: string
): Promise<boolean> {
  if (!epoch.signature) return Promise.resolve(false);
  return verifyEd25519(
    signerSigningPublicKey,
    epoch.signature,
    epochSigningData(epoch)
  );
}

/** Computes a deterministic SHA-256 digest of sorted epoch member records. */
export function computeMembersHash(
  members: readonly RatchetEpochMember[]
): Promise<string> {
  const sorted = members
    .slice()
    .sort((a, b) =>
      a.leafIndex !== b.leafIndex
        ? a.leafIndex - b.leafIndex
        : a.deviceId < b.deviceId
          ? -1
          : a.deviceId > b.deviceId
            ? 1
            : 0
    );
  const fields: string[] = ['local-sync-members-v2'];
  for (const m of sorted) {
    fields.push(
      String(m.leafIndex),
      m.deviceId,
      m.role,
      m.agreementPublicKey,
      m.signingPublicKey
    );
  }
  return sha256HexFields(fields);
}

/** Sorts epoch membership operations into canonical deterministic evaluation order. */
export function sortMembershipOps(
  ops: readonly EpochMembershipOp[]
): EpochMembershipOp[] {
  const opKey = (op: EpochMembershipOp): string => {
    switch (op.kind) {
      case 'add': {
        return `0:${op.member.deviceId}:${op.member.role}:${op.member.agreementPublicKey}`;
      }
      case 'set-role': {
        return `1:${op.deviceId}:${op.role}`;
      }
      case 'rotate-leaf-key': {
        return `2:${op.deviceId}:${op.agreementPublicKey}`;
      }
      case 'revoke': {
        return `3:${op.deviceId}`;
      }
      default: {
        return '';
      }
    }
  };
  return ops.slice().sort((a, b) => {
    const ka = opKey(a);
    const kb = opKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

/** Identifies changed leaf slots and invalidated internal node setters across parent trees. */
export function computeChangedLeavesAndSetters(
  parentTrees: readonly ReconstructedRatchetTree[],
  nextLeavesByIndex: ReadonlyMap<number, RatchetEpochMember>,
  nextLeavesByDeviceId: ReadonlyMap<string, RatchetEpochMember>,
  senderLeafIndex: number
): {
  readonly dirtyLeaves: Set<number>;
  readonly invalidatedSetters: Set<string>;
} {
  const dirtyLeaves = new Set<number>([senderLeafIndex]);
  const invalidatedSetters = new Set<string>();
  if (parentTrees.length === 0) {
    for (const idx of nextLeavesByIndex.keys()) dirtyLeaves.add(idx);
    return { dirtyLeaves, invalidatedSetters };
  }
  const allIndices = new Set<number>(nextLeavesByIndex.keys());
  for (const pt of parentTrees) {
    for (const idx of pt.leavesByIndex.keys()) allIndices.add(idx);
    for (const [devId, prevMem] of pt.leavesByDeviceId) {
      const nextMem = nextLeavesByDeviceId.get(devId);
      // PCS guarantee: blank any internal node whose setter rotated leaf key or left the group.
      if (
        !nextMem ||
        nextMem.agreementPublicKey !== prevMem.agreementPublicKey ||
        nextMem.signingPublicKey !== prevMem.signingPublicKey
      ) {
        invalidatedSetters.add(devId);
      }
    }
  }
  for (const idx of allIndices) {
    const next = nextLeavesByIndex.get(idx);
    for (const pt of parentTrees) {
      const prev = pt.leavesByIndex.get(idx);
      if (
        Boolean(prev) !== Boolean(next) ||
        (prev &&
          next &&
          (prev.deviceId !== next.deviceId ||
            prev.role !== next.role ||
            prev.agreementPublicKey !== next.agreementPublicKey ||
            prev.signingPublicKey !== next.signingPublicKey))
      ) {
        dirtyLeaves.add(idx);
        break;
      }
    }
  }
  return { dirtyLeaves, invalidatedSetters };
}

/** Merges surviving internal ratchet nodes from parent trees and marks dirty nodes. */
export function mergeBaseInternalNodes(
  parentTrees: readonly ReconstructedRatchetTree[],
  capacity: number,
  invalidatedSetters: ReadonlySet<string>,
  dirtyLeaves: ReadonlySet<number>,
  activeRootIndex: number,
  activeCounts: ReadonlyMap<number, number>
): {
  readonly baseNodes: Map<number, RatchetInternalNode>;
  readonly dirtyInternalNodes: Set<number>;
} {
  const baseNodes = new Map<number, RatchetInternalNode>();
  const dirtyInternalNodes = new Set<number>();

  if (parentTrees.length === 1) {
    for (const [idx, node] of parentTrees[0].internalNodes) {
      baseNodes.set(idx, node);
    }
  } else if (parentTrees.length > 1) {
    const first = parentTrees[0].internalNodes;
    for (const [idx, node] of first) {
      let allAgree = true;
      for (let i = 1; i < parentTrees.length; i += 1) {
        const other = parentTrees[i].internalNodes.get(idx);
        if (
          !other ||
          other.epochId !== node.epochId ||
          other.publicKey !== node.publicKey ||
          other.setterDeviceId !== node.setterDeviceId
        ) {
          allAgree = false;
          break;
        }
      }
      if (allAgree) baseNodes.set(idx, node);
    }
  }

  if (activeRootIndex < 0 || isLeafNodeIndex(activeRootIndex)) {
    baseNodes.clear();
    return { baseNodes, dirtyInternalNodes };
  }

  for (const leafIndex of dirtyLeaves) {
    const leafNode = leafToNodeIndex(leafIndex);
    if (leafNode >= 2 * capacity - 1) continue;
    for (const anc of ancestorsUpTo(leafNode, activeRootIndex, capacity)) {
      dirtyInternalNodes.add(anc);
    }
  }

  for (const [idx, node] of baseNodes) {
    if (invalidatedSetters.has(node.setterDeviceId)) {
      dirtyInternalNodes.add(idx);
      if (isDescendantOrEqual(idx, activeRootIndex, capacity)) {
        for (const anc of ancestorsUpTo(idx, activeRootIndex, capacity)) {
          dirtyInternalNodes.add(anc);
        }
      }
    }
  }

  for (const idx of [...baseNodes.keys()]) {
    if (
      dirtyInternalNodes.has(idx) ||
      !isDescendantOrEqual(idx, activeRootIndex, capacity)
    ) {
      baseNodes.delete(idx);
      continue;
    }
    if (
      (activeCounts.get(leftChild(idx)) ?? 0) === 0 ||
      (activeCounts.get(rightChild(idx)) ?? 0) === 0
    ) {
      baseNodes.delete(idx);
    }
  }

  const visitPopulate = (nodeIndex: number): void => {
    if (isLeafNodeIndex(nodeIndex)) return;
    const left = leftChild(nodeIndex);
    const right = rightChild(nodeIndex);
    const lc = activeCounts.get(left) ?? 0;
    const rc = activeCounts.get(right) ?? 0;
    if (lc > 0 && rc > 0 && !baseNodes.has(nodeIndex)) {
      dirtyInternalNodes.add(nodeIndex);
      for (const anc of ancestorsUpTo(nodeIndex, activeRootIndex, capacity)) {
        dirtyInternalNodes.add(anc);
      }
    }
    if (lc > 0) visitPopulate(left);
    if (rc > 0) visitPopulate(right);
  };
  visitPopulate(activeRootIndex);

  for (const idx of dirtyInternalNodes) baseNodes.delete(idx);
  return { baseNodes, dirtyInternalNodes };
}
