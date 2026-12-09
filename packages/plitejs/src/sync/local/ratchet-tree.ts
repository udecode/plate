import { canonicalJsonString as coreCanonicalJsonString } from '../../core/canonical-digest';
import {
  encodeInjectiveFields,
  fromBase64Url,
  sha256HexBytes,
  toBase64Url,
  toCryptoBytes,
} from '../wire/did-key';
import { LocalSyncError } from './errors';

export {
  resolveCausalAuthorityDag,
  sortMembershipOps,
} from './ratchet-tree-dag';

const UTF8_ENCODER = new TextEncoder();

const DOMAIN_TREE_LEAF_HASH = 'local-sync-beekem-v2:tree-leaf';
const DOMAIN_TREE_NODE_HASH = 'local-sync-beekem-v2:tree-node';
const DOMAIN_TREE_EMPTY_HASH = 'local-sync-beekem-v2:tree-empty';
const DOMAIN_TREE_DERIVE_PARENT = 'local-sync-beekem-v2:derive-parent';
const DOMAIN_TREE_WRAP = 'local-sync-beekem-v2:wrap';
const DOMAIN_TREE_EPOCH_KEY = 'local-sync-beekem-v2:epoch-key';
const DOMAIN_NODE_SECRET_COMMIT = 'local-sync-beekem-v2:node-commit';

const mustGet = <K, V>(map: ReadonlyMap<K, V>, key: K, label: string): V => {
  const value = map.get(key);

  if (value === undefined) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      `Missing ${label} for key "${String(key)}".`
    );
  }

  return value;
};

/**
 * RFC 8410 DER PKCS#8 prefix for a 32-byte X25519 private scalar:
 * SEQUENCE { INTEGER 0, SEQUENCE { OID 1.3.101.110 }, OCTET STRING { OCTET STRING <32 bytes> } }
 */
const X25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04,
  0x22, 0x04, 0x20,
]);

/** RFC 7748 Curve25519 basepoint u = 9 (little-endian 32 bytes). */
const X25519_BASEPOINT_RAW = new Uint8Array(32);
X25519_BASEPOINT_RAW[0] = 9;

let cachedBasepointKeyPromise: Promise<CryptoKey> | null = null;

const getSubtle = (): SubtleCrypto => {
  const subtle = globalThis.crypto?.subtle;

  if (!subtle) {
    throw new LocalSyncError(
      'unsupported-crypto',
      'WebCrypto (globalThis.crypto.subtle) is unavailable in this runtime.'
    );
  }

  return subtle;
};

const sha256HexFields = (fields: readonly string[]): Promise<string> =>
  sha256HexBytes(encodeInjectiveFields(fields));

const isAllZero = (bytes: Uint8Array): boolean => {
  let acc = 0;

  for (let i = 0; i < bytes.byteLength; i += 1) {
    acc |= bytes[i];
  }

  return acc === 0;
};

const getBasepointKey = (): Promise<CryptoKey> => {
  if (!cachedBasepointKeyPromise) {
    cachedBasepointKeyPromise = getSubtle().importKey(
      'raw',
      toCryptoBytes(X25519_BASEPOINT_RAW),
      { name: 'X25519' },
      false,
      []
    );
  }

  return cachedBasepointKeyPromise;
};

/** Member role inside an E2EE `KeyEpochRecord`. */
export type E2eeMemberRole = 'admin' | 'edit' | 'read';

/** Member input for genesis or add operations before leaf assignment. */
export type RatchetMemberInput = Readonly<{
  agreementPublicKey: string;
  deviceId: string;
  role: E2eeMemberRole;
  signingPublicKey: string;
}>;

/** Materialized member record with assigned ratchet-tree `leafIndex`. */
export type RatchetEpochMember = RatchetMemberInput &
  Readonly<{
    leafIndex: number;
  }>;

/** Explicit signed membership operation recorded in a v2 `KeyEpochRecord`. */
export type EpochMembershipOp =
  | Readonly<{
      kind: 'add';
      member: RatchetMemberInput;
    }>
  | Readonly<{
      deviceId: string;
      kind: 'revoke';
    }>
  | Readonly<{
      deviceId: string;
      kind: 'set-role';
      role: E2eeMemberRole;
    }>
  | Readonly<{
      agreementPublicKey: string;
      deviceId: string;
      kind: 'rotate-leaf-key';
    }>;

/** One encrypted 32-byte path/node secret targeting a tree node index. */
type RatchetPathCiphertext = Readonly<{
  ciphertext: string;
  ephemeralPublicKey: string;
  iv: string;
  /** Epoch ID of target node's public key, `'leaf'` for leaf key, or `'self'` for a node created in this same epoch. */
  targetNodeEpochId: string;
  targetNodeIndex: number;
}>;

/** One internal path update node inside a BeeKEM `RatchetTreeUpdate`. */
type RatchetPathEntry = Readonly<{
  ciphertexts: readonly RatchetPathCiphertext[];
  /** When present, this node's 32-byte secret is HKDF-derived from `derivedFromChild` (created in the same epoch). */
  derivedFromChild?: number;
  nodeIndex: number;
  publicKey: string;
  /** SHA-256 domain-separated commitment to the full 32-byte node secret (prevents X25519 scalar clamping/order equivocation). */
  secretCommit: string;
}>;

/** Compact O(log N) BeeKEM ratchet-tree update committed by one `KeyEpochRecord`. */
export type RatchetTreeUpdatePayload = Readonly<{
  activeRootIndex: number;
  capacity: number;
  path: readonly RatchetPathEntry[];
  senderLeafIndex: number;
  senderWrap?: RatchetPathCiphertext;
  treeHash: string;
}>;

/** Deterministic conflict-resolution audit entry produced by causal DAG convergence. */
export type RatchetConflictResolution = Readonly<{
  deviceId: string;
  kind:
    | 'compromised-admin-branch-excluded'
    | 'leaf-slot-relocated'
    | 'mutual-admin-tiebreak'
    | 'revoke-beats-add'
    | 'role-downgrade-wins';
  winningEpochId: string;
}>;

/** Minimal epoch shape consumed by tree and causal authority algorithms. */
export type RatchetEpochLike = Readonly<{
  conflictResolutions?: readonly RatchetConflictResolution[];
  depth: number;
  docId: string;
  epochId: string;
  membersHash: string;
  ops: readonly EpochMembershipOp[];
  parentEpochIds: readonly string[];
  revokedDeviceIds: readonly string[];
  signerDeviceId: string;
  spaceId: string;
  tree: RatchetTreeUpdatePayload;
}>;

/** Internal node stored in a reconstructed ratchet tree state. */
type RatchetInternalNode = Readonly<{
  epochId: string;
  publicKey: string;
  setterDeviceId: string;
}>;

/** Reconstructed ratchet tree state after applying an epoch. */
export type ReconstructedRatchetTree = Readonly<{
  activeRootIndex: number;
  capacity: number;
  internalNodes: ReadonlyMap<number, RatchetInternalNode>;
  leavesByIndex: ReadonlyMap<number, RatchetEpochMember>;
  leavesByDeviceId: ReadonlyMap<string, RatchetEpochMember>;
  treeHash: string;
}>;

/** Power-of-two tree math (RFC 9420 Appendix C on full power-of-two capacity). */
const nextPowerOfTwo = (n: number): number => {
  if (n <= 1) return 1;
  let cap = 1;

  while (cap < n) {
    cap <<= 1;
  }

  return cap;
};

const isPowerOfTwo = (n: number): boolean =>
  Number.isSafeInteger(n) && n >= 1 && (n & (n - 1)) === 0;

const leafToNodeIndex = (leafIndex: number): number => leafIndex * 2;

const nodeToLeafIndex = (nodeIndex: number): number => nodeIndex >> 1;

const isLeafNodeIndex = (nodeIndex: number): boolean => (nodeIndex & 1) === 0;

const nodeLevel = (nodeIndex: number): number => {
  let k = 0;
  let v = nodeIndex;

  while ((v & 1) === 1) {
    v >>= 1;
    k += 1;
  }

  return k;
};

const leftChild = (nodeIndex: number): number => {
  const k = nodeLevel(nodeIndex);

  if (k === 0) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'Leaf node has no left child.'
    );
  }

  return nodeIndex ^ (1 << (k - 1));
};

const rightChild = (nodeIndex: number): number => {
  const k = nodeLevel(nodeIndex);

  if (k === 0) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'Leaf node has no right child.'
    );
  }

  return nodeIndex ^ (3 << (k - 1));
};

const parentNode = (nodeIndex: number, capacity: number): number => {
  const root = capacity - 1;

  if (nodeIndex === root) return -1;
  const k = nodeLevel(nodeIndex);
  const b = (nodeIndex >> (k + 1)) & 1;

  return (nodeIndex | (1 << k)) & ~(b << (k + 1));
};

const computeActiveRootIndex = (
  activeLeafIndices: readonly number[],
  capacity: number
): number => {
  if (activeLeafIndices.length === 0) return -1;
  if (activeLeafIndices.length === 1) {
    return leafToNodeIndex(activeLeafIndices[0]);
  }
  let minLeaf = activeLeafIndices[0];
  let maxLeaf = activeLeafIndices[0];

  for (let i = 1; i < activeLeafIndices.length; i += 1) {
    const idx = activeLeafIndices[i];

    if (idx < minLeaf) minLeaf = idx;
    if (idx > maxLeaf) maxLeaf = idx;
  }

  let a = leafToNodeIndex(minLeaf);
  let b = leafToNodeIndex(maxLeaf);
  const seen = new Set<number>([a]);

  while (a !== capacity - 1) {
    a = parentNode(a, capacity);
    seen.add(a);
  }
  while (!seen.has(b) && b !== capacity - 1) {
    b = parentNode(b, capacity);
  }

  return b;
};

const ancestorsUpTo = (
  nodeIndex: number,
  rootIndex: number,
  capacity: number
): readonly number[] => {
  const out: number[] = [];
  let cur = nodeIndex;

  while (cur !== rootIndex) {
    const p = parentNode(cur, capacity);

    if (p < 0) break;
    out.push(p);
    cur = p;
  }

  return out;
};

const isDescendantOrEqual = (
  candidate: number,
  ancestor: number,
  capacity: number
): boolean => {
  let cur = candidate;

  while (cur >= 0) {
    if (cur === ancestor) return true;
    if (cur === capacity - 1) return false;
    cur = parentNode(cur, capacity);
  }

  return false;
};

/** Computes a domain-separated SHA-256 commitment to a 32-byte ratchet node secret. */
const computeNodeSecretCommit = async (
  secret32: Uint8Array
): Promise<string> => {
  const prefix = UTF8_ENCODER.encode(`${DOMAIN_NODE_SECRET_COMMIT}\0`);
  const input = new Uint8Array(
    new ArrayBuffer(prefix.byteLength + secret32.byteLength)
  );

  input.set(prefix, 0);
  input.set(secret32, prefix.byteLength);
  const digest = new Uint8Array(
    await getSubtle().digest('SHA-256', toCryptoBytes(input))
  );

  return toBase64Url(digest);
};

/** Imports a 32-byte secret as a clamped non-extractable X25519 private key and derives its raw public key. */
export const deriveX25519KeyPairFromSecret = async (
  secret32: Uint8Array
): Promise<Readonly<{ privateKey: CryptoKey; publicKeyB64: string }>> => {
  if (secret32.byteLength !== 32) {
    throw new LocalSyncError(
      'invalid-key',
      'Ratchet node secret must be exactly 32 bytes.'
    );
  }

  const subtle = getSubtle();
  const pkcs8 = new Uint8Array(X25519_PKCS8_PREFIX.byteLength + 32);

  pkcs8.set(X25519_PKCS8_PREFIX, 0);
  pkcs8.set(secret32, X25519_PKCS8_PREFIX.byteLength);
  // RFC 7748 clamping on the 32-byte scalar inside PKCS#8.
  pkcs8[X25519_PKCS8_PREFIX.byteLength] &= 248;
  pkcs8[X25519_PKCS8_PREFIX.byteLength + 31] =
    (pkcs8[X25519_PKCS8_PREFIX.byteLength + 31] & 127) | 64;

  try {
    const privateKey = await subtle.importKey(
      'pkcs8',
      toCryptoBytes(pkcs8),
      { name: 'X25519' },
      false,
      ['deriveBits']
    );
    const basepointKey = await getBasepointKey();
    const pubBits = await subtle.deriveBits(
      { name: 'X25519', public: basepointKey },
      privateKey,
      256
    );
    const pubBytes = new Uint8Array(pubBits);

    if (isAllZero(pubBytes)) {
      throw new LocalSyncError(
        'invalid-key',
        'Derived X25519 public key is all-zero.'
      );
    }

    return {
      privateKey,
      publicKeyB64: toBase64Url(pubBytes),
    };
  } finally {
    pkcs8.fill(0);
  }
};

const deriveParentNodeSecret = async (
  childSecret: Uint8Array,
  context: Readonly<{
    depth: number;
    docId: string;
    nodeIndex: number;
    parentEpochIds: readonly string[];
    signerDeviceId: string;
    spaceId: string;
  }>
): Promise<Uint8Array> => {
  const subtle = getSubtle();
  const hkdfKey = await subtle.importKey(
    'raw',
    toCryptoBytes(childSecret),
    'HKDF',
    false,
    ['deriveBits']
  );
  const info = encodeInjectiveFields([
    DOMAIN_TREE_DERIVE_PARENT,
    context.spaceId,
    context.docId,
    String(context.parentEpochIds.length),
    ...context.parentEpochIds,
    String(context.depth),
    context.signerDeviceId,
    String(context.nodeIndex),
  ]);
  const bits = await subtle.deriveBits(
    {
      hash: 'SHA-256',
      info,
      name: 'HKDF',
      salt: new Uint8Array(32),
    },
    hkdfKey,
    256
  );

  return new Uint8Array(bits);
};

const deriveEpochHkdfKeyFromRootSecret = async (
  rootSecret: Uint8Array,
  context: Readonly<{
    depth: number;
    docId: string;
    parentEpochIds: readonly string[];
    spaceId: string;
    treeHash: string;
  }>
): Promise<CryptoKey> => {
  const subtle = getSubtle();
  const baseHkdf = await subtle.importKey(
    'raw',
    toCryptoBytes(rootSecret),
    'HKDF',
    false,
    ['deriveBits']
  );
  const info = encodeInjectiveFields([
    DOMAIN_TREE_EPOCH_KEY,
    context.spaceId,
    context.docId,
    String(context.parentEpochIds.length),
    ...context.parentEpochIds,
    String(context.depth),
    context.treeHash,
  ]);
  const derived = new Uint8Array(
    await subtle.deriveBits(
      {
        hash: 'SHA-256',
        info,
        name: 'HKDF',
        salt: toCryptoBytes(UTF8_ENCODER.encode(context.treeHash)),
      },
      baseHkdf,
      256
    )
  );

  try {
    return await subtle.importKey(
      'raw',
      toCryptoBytes(derived),
      'HKDF',
      false,
      ['deriveKey', 'deriveBits']
    );
  } finally {
    derived.fill(0);
  }
};

type WrapContext = Readonly<{
  depth: number;
  docId: string;
  parentEpochIds: readonly string[];
  recipientPublicKey: string;
  signerDeviceId: string;
  sourceNodeIndex: number;
  spaceId: string;
  targetNodeEpochId: string;
  targetNodeIndex: number;
}>;

const buildWrapInfoAndAad = (
  ctx: WrapContext,
  ephemeralPublicKey: string
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_TREE_WRAP,
    ctx.spaceId,
    ctx.docId,
    String(ctx.parentEpochIds.length),
    ...ctx.parentEpochIds,
    String(ctx.depth),
    ctx.signerDeviceId,
    String(ctx.sourceNodeIndex),
    String(ctx.targetNodeIndex),
    ctx.targetNodeEpochId,
    ctx.recipientPublicKey,
    ephemeralPublicKey,
  ]);

const wrapTreeSecretForNode = async (
  secret32: Uint8Array,
  ctx: WrapContext
): Promise<RatchetPathCiphertext> => {
  const subtle = getSubtle();
  const recipientRaw = fromBase64Url(ctx.recipientPublicKey);

  if (!recipientRaw || recipientRaw.byteLength !== 32) {
    throw new LocalSyncError(
      'invalid-key',
      `Invalid X25519 recipient public key for node ${ctx.targetNodeIndex}.`
    );
  }
  const [recipientKey, ephemeralPair] = await Promise.all([
    subtle.importKey(
      'raw',
      toCryptoBytes(recipientRaw),
      { name: 'X25519' },
      false,
      []
    ),
    subtle.generateKey('X25519', false, ['deriveBits']),
  ]);
  const ephemeralRaw = new Uint8Array(
    await subtle.exportKey('raw', ephemeralPair.publicKey)
  );
  const ephemeralPublicKey = toBase64Url(ephemeralRaw);
  const sharedBits = new Uint8Array(
    await subtle.deriveBits(
      { name: 'X25519', public: recipientKey },
      ephemeralPair.privateKey,
      256
    )
  );

  if (isAllZero(sharedBits)) {
    throw new LocalSyncError(
      'invalid-key',
      'X25519 shared secret is all-zero (low-order public key).'
    );
  }

  const infoAndAad = buildWrapInfoAndAad(ctx, ephemeralPublicKey);
  const iv = new Uint8Array(12);

  crypto.getRandomValues(iv);

  try {
    const hkdfKey = await subtle.importKey(
      'raw',
      toCryptoBytes(sharedBits),
      'HKDF',
      false,
      ['deriveKey']
    );
    const wrapAesKey = await subtle.deriveKey(
      {
        hash: 'SHA-256',
        info: infoAndAad,
        name: 'HKDF',
        salt: toCryptoBytes(iv),
      },
      hkdfKey,
      { length: 256, name: 'AES-GCM' },
      false,
      ['encrypt']
    );
    const encrypted = await subtle.encrypt(
      {
        additionalData: infoAndAad,
        iv: toCryptoBytes(iv),
        name: 'AES-GCM',
      },
      wrapAesKey,
      toCryptoBytes(secret32)
    );

    return {
      ciphertext: toBase64Url(new Uint8Array(encrypted)),
      ephemeralPublicKey,
      iv: toBase64Url(iv),
      targetNodeEpochId: ctx.targetNodeEpochId,
      targetNodeIndex: ctx.targetNodeIndex,
    };
  } finally {
    sharedBits.fill(0);
  }
};

const unwrapTreeSecretForNode = async (
  wrap: RatchetPathCiphertext,
  recipientPrivateKey: CryptoKey,
  ctx: WrapContext
): Promise<Uint8Array | null> => {
  const subtle = getSubtle();
  const ephemeralRaw = fromBase64Url(wrap.ephemeralPublicKey);
  const iv = fromBase64Url(wrap.iv);
  const ciphertext = fromBase64Url(wrap.ciphertext);

  if (
    !ephemeralRaw ||
    ephemeralRaw.byteLength !== 32 ||
    !iv ||
    iv.byteLength !== 12 ||
    !ciphertext ||
    ciphertext.byteLength < 16
  ) {
    return null;
  }

  try {
    const ephemeralPubKey = await subtle.importKey(
      'raw',
      toCryptoBytes(ephemeralRaw),
      { name: 'X25519' },
      false,
      []
    );
    const sharedBits = new Uint8Array(
      await subtle.deriveBits(
        { name: 'X25519', public: ephemeralPubKey },
        recipientPrivateKey,
        256
      )
    );

    if (isAllZero(sharedBits)) {
      return null;
    }

    const infoAndAad = buildWrapInfoAndAad(ctx, wrap.ephemeralPublicKey);

    try {
      const hkdfKey = await subtle.importKey(
        'raw',
        toCryptoBytes(sharedBits),
        'HKDF',
        false,
        ['deriveKey']
      );
      const wrapAesKey = await subtle.deriveKey(
        {
          hash: 'SHA-256',
          info: infoAndAad,
          name: 'HKDF',
          salt: toCryptoBytes(iv),
        },
        hkdfKey,
        { length: 256, name: 'AES-GCM' },
        false,
        ['decrypt']
      );
      const plain = new Uint8Array(
        await subtle.decrypt(
          {
            additionalData: infoAndAad,
            iv: toCryptoBytes(iv),
            name: 'AES-GCM',
          },
          wrapAesKey,
          toCryptoBytes(ciphertext)
        )
      );

      return plain.byteLength === 32 ? plain : null;
    } finally {
      sharedBits.fill(0);
    }
  } catch {
    return null;
  }
};

/** Computes canonical SHA-256 digest of a sorted `RatchetEpochMember[]` list. */
export const computeMembersHash = async (
  members: readonly RatchetEpochMember[]
): Promise<string> => {
  const sorted = [...members].sort((a, b) =>
    a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0
  );

  return sha256HexBytes(UTF8_ENCODER.encode(coreCanonicalJsonString(sorted)));
};

/**
 * RFC 9420 §7.8 style Merkle `treeHash` over the full power-of-two tree.
 * Reuses cached empty/unchanged subtree hashes so rotating 1 path on 500 devices runs in O(log N) hashes.
 */
const emptySubtreeHashCache = new Map<number, Promise<string>>();

const getEmptySubtreeHash = (level: number): Promise<string> => {
  let cached = emptySubtreeHashCache.get(level);

  if (!cached) {
    cached = sha256HexFields([DOMAIN_TREE_EMPTY_HASH, String(level)]);
    emptySubtreeHashCache.set(level, cached);
  }

  return cached;
};

const computeMerkleTreeHash = async (
  capacity: number,
  leavesByIndex: ReadonlyMap<number, RatchetEpochMember>,
  internalNodes: ReadonlyMap<number, RatchetInternalNode>,
  currentEpochIdForSelfTag: string | null = null,
  subtreeHashCache?: Map<string, string>
): Promise<string> => {
  // Precompute active leaf counts per subtree in O(activeLeaves * log(capacity)) so empty subtrees short-circuit in O(1).
  const activeCountByNode = new Map<number, number>();

  for (const leafIndex of leavesByIndex.keys()) {
    let cur = leafToNodeIndex(leafIndex);

    while (cur >= 0) {
      activeCountByNode.set(cur, (activeCountByNode.get(cur) ?? 0) + 1);
      cur = parentNode(cur, capacity);
    }
  }

  const hashSubtree = async (nodeIndex: number): Promise<string> => {
    const level = nodeLevel(nodeIndex);

    if ((activeCountByNode.get(nodeIndex) ?? 0) === 0) {
      return getEmptySubtreeHash(level);
    }

    if (level === 0) {
      const leaf = leavesByIndex.get(nodeToLeafIndex(nodeIndex));

      if (!leaf) return getEmptySubtreeHash(0);

      const leafKey = `L:${leaf.leafIndex}:${leaf.deviceId}:${leaf.role}:${leaf.signingPublicKey}:${leaf.agreementPublicKey}`;
      const hit = subtreeHashCache?.get(leafKey);

      if (hit) return hit;

      const digest = await sha256HexFields([
        DOMAIN_TREE_LEAF_HASH,
        String(leaf.leafIndex),
        leaf.deviceId,
        leaf.role,
        leaf.signingPublicKey,
        leaf.agreementPublicKey,
      ]);

      subtreeHashCache?.set(leafKey, digest);

      return digest;
    }

    const internal = internalNodes.get(nodeIndex);
    const epochTag =
      internal === undefined
        ? ''
        : currentEpochIdForSelfTag !== null &&
            internal.epochId === currentEpochIdForSelfTag
          ? 'self'
          : internal.epochId;

    if (
      subtreeHashCache &&
      internal !== undefined &&
      epochTag !== 'self' &&
      epochTag !== ''
    ) {
      const intactKey = `S:${capacity}:${nodeIndex}:${epochTag}:${internal.publicKey}:${internal.setterDeviceId}`;
      const intactHit = subtreeHashCache.get(intactKey);

      if (intactHit) return intactHit;
    }

    const [leftHash, rightHash] = await Promise.all([
      hashSubtree(leftChild(nodeIndex)),
      hashSubtree(rightChild(nodeIndex)),
    ]);

    const nodeKey = `N:${nodeIndex}:${epochTag}:${internal?.publicKey ?? ''}:${internal?.setterDeviceId ?? ''}:${leftHash}:${rightHash}`;
    const hit = subtreeHashCache?.get(nodeKey);

    if (hit) {
      if (
        subtreeHashCache &&
        internal !== undefined &&
        epochTag !== 'self' &&
        epochTag !== ''
      ) {
        subtreeHashCache.set(
          `S:${capacity}:${nodeIndex}:${epochTag}:${internal.publicKey}:${internal.setterDeviceId}`,
          hit
        );
      }

      return hit;
    }

    const digest = await sha256HexFields([
      DOMAIN_TREE_NODE_HASH,
      String(nodeIndex),
      epochTag,
      internal?.publicKey ?? '',
      internal?.setterDeviceId ?? '',
      leftHash,
      rightHash,
    ]);

    subtreeHashCache?.set(nodeKey, digest);
    if (
      subtreeHashCache &&
      internal !== undefined &&
      epochTag !== 'self' &&
      epochTag !== ''
    ) {
      subtreeHashCache.set(
        `S:${capacity}:${nodeIndex}:${epochTag}:${internal.publicKey}:${internal.setterDeviceId}`,
        digest
      );
    }

    return digest;
  };

  return hashSubtree(capacity - 1);
};

/** Helper: resolves a non-empty subtree to its unique populated node (invariant: exact O(1) size 1). */
const resolveSingleNode = (
  nodeIndex: number,
  activeCountByNode: ReadonlyMap<number, number>,
  internalNodes: ReadonlyMap<number, RatchetInternalNode>
): number => {
  let cur = nodeIndex;

  while (true) {
    if (isLeafNodeIndex(cur)) return cur;
    if (internalNodes.has(cur)) return cur;
    const left = leftChild(cur);
    const right = rightChild(cur);

    if ((activeCountByNode.get(left) ?? 0) > 0) {
      cur = left;
    } else if ((activeCountByNode.get(right) ?? 0) > 0) {
      cur = right;
    } else {
      throw new LocalSyncError(
        'invalid-epoch-chain',
        `Empty subtree encountered at node ${cur} during resolution.`
      );
    }
  }
};

const computeActiveCounts = (
  leavesByIndex: ReadonlyMap<number, RatchetEpochMember>,
  capacity: number
): Map<number, number> => {
  const counts = new Map<number, number>();

  for (const leafIndex of leavesByIndex.keys()) {
    let cur = leafToNodeIndex(leafIndex);

    while (cur >= 0) {
      counts.set(cur, (counts.get(cur) ?? 0) + 1);
      cur = parentNode(cur, capacity);
    }
  }

  return counts;
};

/**
 * Reconstructs the exact base internal nodes from parent trees before applying a new epoch's update:
 * - Genesis: empty map.
 * - Single parent: parent's internal nodes.
 * - Multi-parent merge: intersection of nodes where all parents agree on `(epochId, publicKey, setterDeviceId)`.
 */
const mergeBaseInternalNodes = (
  parentTrees: readonly ReconstructedRatchetTree[],
  capacity: number,
  leavesByIndex: ReadonlyMap<number, RatchetEpochMember>,
  revokedOrExcludedSetters: ReadonlySet<string>,
  dirtyLeaves: ReadonlySet<number>,
  activeRootIndex: number
): {
  baseNodes: Map<number, RatchetInternalNode>;
  dirtyInternalNodes: Set<number>;
} => {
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
      if (allAgree) {
        baseNodes.set(idx, node);
      }
    }
  }

  if (activeRootIndex < 0 || isLeafNodeIndex(activeRootIndex)) {
    baseNodes.clear();

    return { baseNodes, dirtyInternalNodes };
  }

  const activeCounts = computeActiveCounts(leavesByIndex, capacity);

  // Mark ancestors of all dirty leaves as dirty.
  for (const leafIndex of dirtyLeaves) {
    const leafNode = leafToNodeIndex(leafIndex);

    if (leafNode >= 2 * capacity - 1) continue;
    for (const anc of ancestorsUpTo(leafNode, activeRootIndex, capacity)) {
      dirtyInternalNodes.add(anc);
    }
  }

  // Mark every internal node whose setterDeviceId was revoked/excluded (and its ancestors up to activeRoot) as dirty!
  for (const [idx, node] of baseNodes) {
    if (revokedOrExcludedSetters.has(node.setterDeviceId)) {
      dirtyInternalNodes.add(idx);
      if (isDescendantOrEqual(idx, activeRootIndex, capacity)) {
        for (const anc of ancestorsUpTo(idx, activeRootIndex, capacity)) {
          dirtyInternalNodes.add(anc);
        }
      }
    }
  }

  // Remove any internal node that is outside activeRoot, or doesn't have active leaves in BOTH subtrees, or is dirty.
  for (const idx of [...baseNodes.keys()]) {
    if (
      dirtyInternalNodes.has(idx) ||
      !isDescendantOrEqual(idx, activeRootIndex, capacity)
    ) {
      baseNodes.delete(idx);
      continue;
    }
    const leftCount = activeCounts.get(leftChild(idx)) ?? 0;
    const rightCount = activeCounts.get(rightChild(idx)) ?? 0;

    if (leftCount === 0 || rightCount === 0) {
      baseNodes.delete(idx);
    }
  }

  // Ensure 100% populated invariant: every internal node under activeRoot with active leaves on BOTH sides
  // that is currently missing from `baseNodes` MUST be marked dirty so it gets populated!
  const visitPopulate = (nodeIndex: number): void => {
    if (isLeafNodeIndex(nodeIndex)) return;
    const left = leftChild(nodeIndex);
    const right = rightChild(nodeIndex);
    const leftCount = activeCounts.get(left) ?? 0;
    const rightCount = activeCounts.get(right) ?? 0;

    if (leftCount > 0 && rightCount > 0 && !baseNodes.has(nodeIndex)) {
      dirtyInternalNodes.add(nodeIndex);
      for (const anc of ancestorsUpTo(nodeIndex, activeRootIndex, capacity)) {
        dirtyInternalNodes.add(anc);
      }
    }
    if (leftCount > 0) visitPopulate(left);
    if (rightCount > 0) visitPopulate(right);
  };

  visitPopulate(activeRootIndex);

  // Re-delete any newly dirtied ancestors from baseNodes.
  for (const idx of dirtyInternalNodes) {
    baseNodes.delete(idx);
  }

  return { baseNodes, dirtyInternalNodes };
};

/** Computes the set of leaves that changed between parent trees and `nextMembers`. */
const computeChangedLeaves = (
  parentTrees: readonly ReconstructedRatchetTree[],
  nextLeavesByIndex: ReadonlyMap<number, RatchetEpochMember>,
  senderLeafIndex: number
): Set<number> => {
  const dirty = new Set<number>([senderLeafIndex]);

  if (parentTrees.length === 0) {
    for (const idx of nextLeavesByIndex.keys()) {
      dirty.add(idx);
    }

    return dirty;
  }

  const allLeafIndices = new Set<number>(nextLeavesByIndex.keys());

  for (const pt of parentTrees) {
    for (const idx of pt.leavesByIndex.keys()) {
      allLeafIndices.add(idx);
    }
  }

  for (const idx of allLeafIndices) {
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
        dirty.add(idx);
        break;
      }
    }
  }

  return dirty;
};

/**
 * Builds a BeeKEM `RatchetTreeUpdatePayload` + non-extractable `epochKey` for genesis, rotation, or merge.
 */
export const buildRatchetTreeUpdate = async (
  options: Readonly<{
    depth: number;
    docId: string;
    members: readonly RatchetEpochMember[];
    parentEpochIds: readonly string[];
    parentTrees: readonly ReconstructedRatchetTree[];
    revokedOrExcludedDeviceIds: readonly string[];
    signerDeviceId: string;
    spaceId: string;
    subtreeHashCache?: Map<string, string>;
  }>
): Promise<
  Readonly<{
    epochKey: CryptoKey;
    tree: ReconstructedRatchetTree;
    update: RatchetTreeUpdatePayload;
  }>
> => {
  const leavesByIndex = new Map<number, RatchetEpochMember>();
  const leavesByDeviceId = new Map<string, RatchetEpochMember>();
  let maxLeafIndex = 0;

  for (const m of options.members) {
    leavesByIndex.set(m.leafIndex, m);
    leavesByDeviceId.set(m.deviceId, m);
    if (m.leafIndex > maxLeafIndex) maxLeafIndex = m.leafIndex;
  }

  const senderMember = leavesByDeviceId.get(options.signerDeviceId);

  if (!senderMember) {
    throw new LocalSyncError(
      'unauthorized',
      `Signer ${options.signerDeviceId} must be an active member of the new epoch (self-revocation is forbidden).`
    );
  }

  let capacity = nextPowerOfTwo(Math.max(1, maxLeafIndex + 1));

  for (const pt of options.parentTrees) {
    if (pt.capacity > capacity) ({ capacity } = pt);
  }

  const activeLeafIndices = [...leavesByIndex.keys()].sort((a, b) => a - b);
  const activeRootIndex = computeActiveRootIndex(activeLeafIndices, capacity);

  // Singleton group (`activeLeafIndices.length === 1`): path is empty, rootSecret wrapped directly to sender leaf.
  if (activeLeafIndices.length === 1) {
    const rootSecret = new Uint8Array(32);

    crypto.getRandomValues(rootSecret);

    const internalNodes = new Map<number, RatchetInternalNode>();
    const treeHash = await computeMerkleTreeHash(
      capacity,
      leavesByIndex,
      internalNodes,
      null,
      options.subtreeHashCache
    );

    try {
      const senderWrap = await wrapTreeSecretForNode(rootSecret, {
        depth: options.depth,
        docId: options.docId,
        parentEpochIds: options.parentEpochIds,
        recipientPublicKey: senderMember.agreementPublicKey,
        signerDeviceId: options.signerDeviceId,
        sourceNodeIndex: activeRootIndex,
        spaceId: options.spaceId,
        targetNodeEpochId: 'leaf',
        targetNodeIndex: leafToNodeIndex(senderMember.leafIndex),
      });
      const epochKey = await deriveEpochHkdfKeyFromRootSecret(rootSecret, {
        depth: options.depth,
        docId: options.docId,
        parentEpochIds: options.parentEpochIds,
        spaceId: options.spaceId,
        treeHash,
      });

      return {
        epochKey,
        tree: {
          activeRootIndex,
          capacity,
          internalNodes,
          leavesByDeviceId,
          leavesByIndex,
          treeHash,
        },
        update: {
          activeRootIndex,
          capacity,
          path: [],
          senderLeafIndex: senderMember.leafIndex,
          senderWrap,
          treeHash,
        },
      };
    } finally {
      rootSecret.fill(0);
    }
  }

  const activeCounts = computeActiveCounts(leavesByIndex, capacity);
  const dirtyLeaves = computeChangedLeaves(
    options.parentTrees,
    leavesByIndex,
    senderMember.leafIndex
  );
  const revokedSet = new Set(options.revokedOrExcludedDeviceIds);
  const { baseNodes, dirtyInternalNodes } = mergeBaseInternalNodes(
    options.parentTrees,
    capacity,
    leavesByIndex,
    revokedSet,
    dirtyLeaves,
    activeRootIndex
  );

  // Filter dirtyInternalNodes to those under activeRoot with active leaves in BOTH subtrees, sorted bottom-up.
  const nodesToUpdate = [...dirtyInternalNodes]
    .filter((idx) => {
      if (!isDescendantOrEqual(idx, activeRootIndex, capacity)) return false;

      return (
        (activeCounts.get(leftChild(idx)) ?? 0) > 0 &&
        (activeCounts.get(rightChild(idx)) ?? 0) > 0
      );
    })
    .sort((a, b) => {
      const la = nodeLevel(a);
      const lb = nodeLevel(b);

      return la !== lb ? la - lb : a - b;
    });

  const workingNodes = new Map<number, RatchetInternalNode>(baseNodes);
  const nodeSecrets = new Map<number, Uint8Array>();
  const createdInThisEpoch = new Set<number>();
  const pathEntries: RatchetPathEntry[] = [];

  try {
    for (const u of nodesToUpdate) {
      const tL = resolveSingleNode(leftChild(u), activeCounts, workingNodes);
      const tR = resolveSingleNode(rightChild(u), activeCounts, workingNodes);

      let secret: Uint8Array;
      let derivedFromChild: number | undefined;
      const wrapTargets: number[] = [];

      if (createdInThisEpoch.has(tL)) {
        derivedFromChild = tL;
        secret = await deriveParentNodeSecret(
          mustGet(nodeSecrets, tL, 'child node secret'),
          {
            depth: options.depth,
            docId: options.docId,
            nodeIndex: u,
            parentEpochIds: options.parentEpochIds,
            signerDeviceId: options.signerDeviceId,
            spaceId: options.spaceId,
          }
        );
        wrapTargets.push(tR);
      } else if (createdInThisEpoch.has(tR)) {
        derivedFromChild = tR;
        secret = await deriveParentNodeSecret(
          mustGet(nodeSecrets, tR, 'child node secret'),
          {
            depth: options.depth,
            docId: options.docId,
            nodeIndex: u,
            parentEpochIds: options.parentEpochIds,
            signerDeviceId: options.signerDeviceId,
            spaceId: options.spaceId,
          }
        );
        wrapTargets.push(tL);
      } else {
        const rand = new Uint8Array(new ArrayBuffer(32));

        crypto.getRandomValues(rand);
        secret = rand;
        wrapTargets.push(tL, tR);
      }

      const [keyPair, secretCommit] = await Promise.all([
        deriveX25519KeyPairFromSecret(secret),
        computeNodeSecretCommit(secret),
      ]);
      const ciphertexts = await Promise.all(
        wrapTargets.map((targetIdx) => {
          const isLeaf = isLeafNodeIndex(targetIdx);
          const recipientPublicKey = isLeaf
            ? mustGet(leavesByIndex, nodeToLeafIndex(targetIdx), 'leaf member')
                .agreementPublicKey
            : mustGet(workingNodes, targetIdx, 'working node').publicKey;
          const targetNodeEpochId = isLeaf
            ? 'leaf'
            : createdInThisEpoch.has(targetIdx)
              ? 'self'
              : mustGet(workingNodes, targetIdx, 'working node').epochId;

          return wrapTreeSecretForNode(secret, {
            depth: options.depth,
            docId: options.docId,
            parentEpochIds: options.parentEpochIds,
            recipientPublicKey,
            signerDeviceId: options.signerDeviceId,
            sourceNodeIndex: u,
            spaceId: options.spaceId,
            targetNodeEpochId,
            targetNodeIndex: targetIdx,
          });
        })
      );

      ciphertexts.sort((a, b) => a.targetNodeIndex - b.targetNodeIndex);
      nodeSecrets.set(u, secret);
      createdInThisEpoch.add(u);
      workingNodes.set(u, {
        epochId: 'self',
        publicKey: keyPair.publicKeyB64,
        setterDeviceId: options.signerDeviceId,
      });
      pathEntries.push({
        ciphertexts,
        ...(derivedFromChild !== undefined ? { derivedFromChild } : {}),
        nodeIndex: u,
        publicKey: keyPair.publicKeyB64,
        secretCommit,
      });
    }

    const rootSecret = nodeSecrets.get(activeRootIndex);

    if (!rootSecret) {
      throw new LocalSyncError(
        'invalid-epoch-chain',
        'Active root secret was not produced during ratchet tree update.'
      );
    }

    const treeHash = await computeMerkleTreeHash(
      capacity,
      leavesByIndex,
      workingNodes,
      null,
      options.subtreeHashCache
    );
    const epochKey = await deriveEpochHkdfKeyFromRootSecret(rootSecret, {
      depth: options.depth,
      docId: options.docId,
      parentEpochIds: options.parentEpochIds,
      spaceId: options.spaceId,
      treeHash,
    });

    return {
      epochKey,
      tree: {
        activeRootIndex,
        capacity,
        internalNodes: workingNodes,
        leavesByDeviceId,
        leavesByIndex,
        treeHash,
      },
      update: {
        activeRootIndex,
        capacity,
        path: pathEntries,
        senderLeafIndex: senderMember.leafIndex,
        treeHash,
      },
    };
  } finally {
    for (const secret of nodeSecrets.values()) {
      secret.fill(0);
    }
  }
};

/**
 * Verifies a committed `RatchetTreeUpdatePayload` against parent trees, expected members,
 * and revoked/excluded device setters, returning the finalized `ReconstructedRatchetTree`
 * (with `'self'` tags promoted to `epoch.epochId`).
 */
export const verifyAndApplyRatchetTreeUpdate = async (
  options: Readonly<{
    epoch: RatchetEpochLike;
    members: readonly RatchetEpochMember[];
    parentTrees: readonly ReconstructedRatchetTree[];
    revokedOrExcludedDeviceIds: readonly string[];
    subtreeHashCache?: Map<string, string>;
  }>
): Promise<
  | Readonly<{ ok: true; tree: ReconstructedRatchetTree }>
  | Readonly<{ message: string; ok: false }>
> => {
  const { epoch, members, parentTrees } = options;
  const { tree: update } = epoch;

  if (!isPowerOfTwo(update.capacity)) {
    return {
      message: 'Ratchet tree capacity must be a power of two.',
      ok: false,
    };
  }

  const leavesByIndex = new Map<number, RatchetEpochMember>();
  const leavesByDeviceId = new Map<string, RatchetEpochMember>();
  let maxLeafIndex = 0;

  for (const m of members) {
    leavesByIndex.set(m.leafIndex, m);
    leavesByDeviceId.set(m.deviceId, m);
    if (m.leafIndex > maxLeafIndex) maxLeafIndex = m.leafIndex;
  }

  let expectedCapacity = nextPowerOfTwo(Math.max(1, maxLeafIndex + 1));

  for (const pt of parentTrees) {
    if (pt.capacity > expectedCapacity) expectedCapacity = pt.capacity;
  }
  if (update.capacity !== expectedCapacity) {
    return {
      message: `Ratchet tree capacity ${update.capacity} does not match expected ${expectedCapacity}.`,
      ok: false,
    };
  }

  const senderMember = leavesByDeviceId.get(epoch.signerDeviceId);

  if (!senderMember) {
    return {
      message: `Epoch signer ${epoch.signerDeviceId} is not an active member of epoch ${epoch.epochId}.`,
      ok: false,
    };
  }
  if (update.senderLeafIndex !== senderMember.leafIndex) {
    return {
      message: `senderLeafIndex ${update.senderLeafIndex} does not match signer leaf ${senderMember.leafIndex}.`,
      ok: false,
    };
  }

  const activeLeafIndices = [...leavesByIndex.keys()].sort((a, b) => a - b);
  const expectedActiveRoot = computeActiveRootIndex(
    activeLeafIndices,
    expectedCapacity
  );

  if (update.activeRootIndex !== expectedActiveRoot) {
    return {
      message: `activeRootIndex ${update.activeRootIndex} does not match expected ${expectedActiveRoot}.`,
      ok: false,
    };
  }

  // Singleton tree validation.
  if (activeLeafIndices.length === 1) {
    if (update.path.length !== 0 || !update.senderWrap) {
      return {
        message: 'Singleton ratchet tree must have empty path and senderWrap.',
        ok: false,
      };
    }
    if (
      update.senderWrap.targetNodeIndex !==
        leafToNodeIndex(senderMember.leafIndex) ||
      update.senderWrap.targetNodeEpochId !== 'leaf'
    ) {
      return {
        message: 'Singleton senderWrap target does not match sender leaf.',
        ok: false,
      };
    }
    const emptyInternal = new Map<number, RatchetInternalNode>();
    const expectedHash = await computeMerkleTreeHash(
      expectedCapacity,
      leavesByIndex,
      emptyInternal,
      null,
      options.subtreeHashCache
    );

    if (expectedHash !== update.treeHash) {
      return { message: 'Singleton ratchet treeHash mismatch.', ok: false };
    }

    return {
      ok: true,
      tree: {
        activeRootIndex: expectedActiveRoot,
        capacity: expectedCapacity,
        internalNodes: emptyInternal,
        leavesByDeviceId,
        leavesByIndex,
        treeHash: expectedHash,
      },
    };
  }

  if (update.senderWrap !== undefined) {
    return {
      message: 'Non-singleton ratchet tree must not include senderWrap.',
      ok: false,
    };
  }

  const activeCounts = computeActiveCounts(leavesByIndex, expectedCapacity);
  const dirtyLeaves = computeChangedLeaves(
    parentTrees,
    leavesByIndex,
    senderMember.leafIndex
  );
  const revokedSet = new Set(options.revokedOrExcludedDeviceIds);
  const { baseNodes, dirtyInternalNodes } = mergeBaseInternalNodes(
    parentTrees,
    expectedCapacity,
    leavesByIndex,
    revokedSet,
    dirtyLeaves,
    expectedActiveRoot
  );

  const requiredNodes = new Set<number>(
    [...dirtyInternalNodes].filter(
      (idx) =>
        isDescendantOrEqual(idx, expectedActiveRoot, expectedCapacity) &&
        (activeCounts.get(leftChild(idx)) ?? 0) > 0 &&
        (activeCounts.get(rightChild(idx)) ?? 0) > 0
    )
  );

  const workingNodes = new Map<number, RatchetInternalNode>(baseNodes);
  const createdInThisEpoch = new Set<number>();

  let prevLevel = -1;
  let prevIndex = -1;

  for (const entry of update.path) {
    if (
      !Number.isSafeInteger(entry.nodeIndex) ||
      entry.nodeIndex < 0 ||
      entry.nodeIndex >= 2 * expectedCapacity - 1 ||
      isLeafNodeIndex(entry.nodeIndex)
    ) {
      return {
        message: `Invalid internal nodeIndex ${entry.nodeIndex} in ratchet path.`,
        ok: false,
      };
    }
    const level = nodeLevel(entry.nodeIndex);

    if (
      level < prevLevel ||
      (level === prevLevel && entry.nodeIndex <= prevIndex)
    ) {
      return {
        message:
          'Ratchet path entries must be sorted strictly by (level asc, nodeIndex asc).',
        ok: false,
      };
    }
    prevLevel = level;
    prevIndex = entry.nodeIndex;

    if (!requiredNodes.has(entry.nodeIndex)) {
      return {
        message: `Unexpected ratchet path entry at node ${entry.nodeIndex}.`,
        ok: false,
      };
    }

    const pubRaw = fromBase64Url(entry.publicKey);

    if (!pubRaw || pubRaw.byteLength !== 32 || isAllZero(pubRaw)) {
      return {
        message: `Invalid public key at ratchet node ${entry.nodeIndex}.`,
        ok: false,
      };
    }

    const commitRaw = fromBase64Url(entry.secretCommit);

    if (!commitRaw || commitRaw.byteLength !== 32) {
      return {
        message: `Invalid secretCommit at ratchet node ${entry.nodeIndex}.`,
        ok: false,
      };
    }

    const tL = resolveSingleNode(
      leftChild(entry.nodeIndex),
      activeCounts,
      workingNodes
    );
    const tR = resolveSingleNode(
      rightChild(entry.nodeIndex),
      activeCounts,
      workingNodes
    );

    let expectedTargets: number[];

    if (entry.derivedFromChild !== undefined) {
      if (
        (entry.derivedFromChild !== tL && entry.derivedFromChild !== tR) ||
        !createdInThisEpoch.has(entry.derivedFromChild)
      ) {
        return {
          message: `Invalid derivedFromChild ${entry.derivedFromChild} at node ${entry.nodeIndex}.`,
          ok: false,
        };
      }
      expectedTargets = [entry.derivedFromChild === tL ? tR : tL];
    } else {
      expectedTargets = [tL, tR].sort((a, b) => a - b);
    }

    if (entry.ciphertexts.length !== expectedTargets.length) {
      return {
        message: `Node ${entry.nodeIndex} ciphertext count mismatch.`,
        ok: false,
      };
    }

    for (let i = 0; i < expectedTargets.length; i += 1) {
      const targetIdx = expectedTargets[i];
      const ct = entry.ciphertexts[i];
      const expectedTargetEpochId = isLeafNodeIndex(targetIdx)
        ? 'leaf'
        : createdInThisEpoch.has(targetIdx)
          ? 'self'
          : mustGet(workingNodes, targetIdx, 'working node').epochId;

      if (
        ct.targetNodeIndex !== targetIdx ||
        ct.targetNodeEpochId !== expectedTargetEpochId
      ) {
        return {
          message: `Node ${entry.nodeIndex} ciphertext target mismatch at slot ${i}.`,
          ok: false,
        };
      }
    }

    createdInThisEpoch.add(entry.nodeIndex);
    workingNodes.set(entry.nodeIndex, {
      epochId: 'self',
      publicKey: entry.publicKey,
      setterDeviceId: epoch.signerDeviceId,
    });
  }

  if (createdInThisEpoch.size !== requiredNodes.size) {
    return {
      message: `Ratchet path updated ${createdInThisEpoch.size} nodes, expected ${requiredNodes.size}.`,
      ok: false,
    };
  }

  const expectedHash = await computeMerkleTreeHash(
    expectedCapacity,
    leavesByIndex,
    workingNodes,
    null,
    options.subtreeHashCache
  );

  if (expectedHash !== update.treeHash) {
    return {
      message: `Ratchet treeHash mismatch on epoch ${epoch.epochId}.`,
      ok: false,
    };
  }

  // Promote `'self'` epoch tags to the committed `epoch.epochId` for downstream descendants.
  const finalizedNodes = new Map<number, RatchetInternalNode>();

  for (const [idx, node] of workingNodes) {
    finalizedNodes.set(
      idx,
      node.epochId === 'self' ? { ...node, epochId: epoch.epochId } : node
    );
  }

  return {
    ok: true,
    tree: {
      activeRootIndex: expectedActiveRoot,
      capacity: expectedCapacity,
      internalNodes: finalizedNodes,
      leavesByDeviceId,
      leavesByIndex,
      treeHash: expectedHash,
    },
  };
};

/**
 * Unwraps the non-extractable HKDF `epochKey` for `deviceId` in `targetEpoch` using
 * `deviceAgreementPrivateKey`, automatically caching derived internal node private keys
 * inside `nodeKeyCache` (keyed by `${epochId}:${nodeIndex}`) for O(1) warm unwraps.
 */
export const unwrapRatchetEpochKey = async (
  options: Readonly<{
    deviceAgreementPrivateKey: CryptoKey;
    deviceAgreementPublicKey: string;
    deviceId: string;
    epochsById: ReadonlyMap<string, RatchetEpochLike>;
    nodeKeyCache?: Map<
      string,
      Readonly<{ privateKey: CryptoKey; publicKeyB64: string }>
    >;
    targetEpoch: RatchetEpochLike;
    treesByEpochId: ReadonlyMap<string, ReconstructedRatchetTree>;
  }>
): Promise<
  | Readonly<{ epochKey: CryptoKey; ok: true; role: E2eeMemberRole }>
  | Readonly<{ ok: false; reason: 'invalid-ciphertext' | 'key-unavailable' }>
> => {
  const { targetEpoch, treesByEpochId, epochsById } = options;
  const targetTree = treesByEpochId.get(targetEpoch.epochId);

  if (!targetTree) {
    return { ok: false, reason: 'key-unavailable' };
  }
  const member = targetTree.leavesByDeviceId.get(options.deviceId);

  if (!member) {
    return { ok: false, reason: 'key-unavailable' };
  }

  const unwrapNodeSecretInEpoch = async (
    epoch: RatchetEpochLike,
    stopAtNodeIndex: number
  ): Promise<
    | Readonly<{ ok: true; secret: Uint8Array }>
    | Readonly<{ ok: false; reason: 'invalid-ciphertext' | 'key-unavailable' }>
  > => {
    const tree = treesByEpochId.get(epoch.epochId);

    if (!tree) return { ok: false, reason: 'key-unavailable' };
    const m = tree.leavesByDeviceId.get(options.deviceId);

    if (!m) return { ok: false, reason: 'key-unavailable' };

    const leafNode = leafToNodeIndex(m.leafIndex);

    // Singleton epoch case.
    if (epoch.tree.path.length === 0) {
      const wrap = epoch.tree.senderWrap;

      if (!wrap || wrap.targetNodeIndex !== leafNode) {
        return { ok: false, reason: 'key-unavailable' };
      }
      const rootSecret = await unwrapTreeSecretForNode(
        wrap,
        options.deviceAgreementPrivateKey,
        {
          depth: epoch.depth,
          docId: epoch.docId,
          parentEpochIds: epoch.parentEpochIds,
          recipientPublicKey: m.agreementPublicKey,
          signerDeviceId: epoch.signerDeviceId,
          sourceNodeIndex: epoch.tree.activeRootIndex,
          spaceId: epoch.spaceId,
          targetNodeEpochId: 'leaf',
          targetNodeIndex: leafNode,
        }
      );

      if (!rootSecret) {
        return { ok: false, reason: 'invalid-ciphertext' };
      }

      return { ok: true, secret: rootSecret };
    }

    const entryByNode = new Map<number, RatchetPathEntry>();

    for (const entry of epoch.tree.path) {
      entryByNode.set(entry.nodeIndex, entry);
    }

    // Walk up from our leaf to `stopAtNodeIndex` to find the lowest node updated in `epoch.tree.path`.
    const pathNodes = [
      leafNode,
      ...ancestorsUpTo(leafNode, stopAtNodeIndex, epoch.tree.capacity),
    ];
    let lowestPos = -1;

    for (let i = 1; i < pathNodes.length; i += 1) {
      if (entryByNode.has(pathNodes[i])) {
        lowestPos = i;
        break;
      }
    }
    if (lowestPos < 0) {
      return { ok: false, reason: 'key-unavailable' };
    }

    const lowestEntry = entryByNode.get(pathNodes[lowestPos]);

    if (!lowestEntry) {
      return { ok: false, reason: 'key-unavailable' };
    }
    // Find the ciphertext in `lowestEntry` whose target lies on our leaf's side (`pathNodes[0..lowestPos-1]`).
    const belowSet = new Set(pathNodes.slice(0, lowestPos));
    const entryCt = lowestEntry.ciphertexts.find((ct) =>
      belowSet.has(ct.targetNodeIndex)
    );

    if (!entryCt) {
      return { ok: false, reason: 'key-unavailable' };
    }

    let recipientPrivKey: CryptoKey;
    let recipientPubKey: string;

    if (entryCt.targetNodeEpochId === 'leaf') {
      if (entryCt.targetNodeIndex !== leafNode) {
        return { ok: false, reason: 'key-unavailable' };
      }
      recipientPrivKey = options.deviceAgreementPrivateKey;
      recipientPubKey = m.agreementPublicKey;
    } else {
      const cacheKey = `${entryCt.targetNodeEpochId}:${entryCt.targetNodeIndex}`;
      const cached = options.nodeKeyCache?.get(cacheKey);

      if (cached) {
        recipientPrivKey = cached.privateKey;
        recipientPubKey = cached.publicKeyB64;
      } else {
        const ancestorEpoch = epochsById.get(entryCt.targetNodeEpochId);

        if (!ancestorEpoch) {
          return { ok: false, reason: 'key-unavailable' };
        }
        const ancRes = await unwrapNodeSecretInEpoch(
          ancestorEpoch,
          entryCt.targetNodeIndex
        );

        if (!ancRes.ok) return ancRes;
        try {
          const derived = await deriveX25519KeyPairFromSecret(ancRes.secret);
          const ancTree = treesByEpochId.get(ancestorEpoch.epochId);
          const expectedPub = ancTree?.internalNodes.get(
            entryCt.targetNodeIndex
          )?.publicKey;

          if (!expectedPub || derived.publicKeyB64 !== expectedPub) {
            return { ok: false, reason: 'invalid-ciphertext' };
          }
          options.nodeKeyCache?.set(cacheKey, derived);
          recipientPrivKey = derived.privateKey;
          recipientPubKey = derived.publicKeyB64;
        } finally {
          ancRes.secret.fill(0);
        }
      }
    }

    let currentSecret = await unwrapTreeSecretForNode(
      entryCt,
      recipientPrivKey,
      {
        depth: epoch.depth,
        docId: epoch.docId,
        parentEpochIds: epoch.parentEpochIds,
        recipientPublicKey: recipientPubKey,
        signerDeviceId: epoch.signerDeviceId,
        sourceNodeIndex: lowestEntry.nodeIndex,
        spaceId: epoch.spaceId,
        targetNodeEpochId: entryCt.targetNodeEpochId,
        targetNodeIndex: entryCt.targetNodeIndex,
      }
    );

    if (!currentSecret) {
      return { ok: false, reason: 'invalid-ciphertext' };
    }

    // Verify derived public key AND full-secret SHA-256 commitment match committed `lowestEntry`.
    const [lowestKeyPair, lowestCommit] = await Promise.all([
      deriveX25519KeyPairFromSecret(currentSecret),
      computeNodeSecretCommit(currentSecret),
    ]);

    if (
      lowestKeyPair.publicKeyB64 !== lowestEntry.publicKey ||
      lowestCommit !== lowestEntry.secretCommit
    ) {
      currentSecret.fill(0);

      return { ok: false, reason: 'invalid-ciphertext' };
    }
    options.nodeKeyCache?.set(
      `${epoch.epochId}:${lowestEntry.nodeIndex}`,
      lowestKeyPair
    );

    let currentKeyPair = lowestKeyPair;
    let currentNodeIdx = lowestEntry.nodeIndex;

    // Walk up from `lowestPos + 1` to `stopAtNodeIndex`.
    for (let i = lowestPos + 1; i < pathNodes.length; i += 1) {
      const nodeIdx = pathNodes[i];
      const entry = entryByNode.get(nodeIdx);

      if (!entry) {
        // Intermediate blank node (single-sided subtree) -> skip upward while preserving `currentNodeIdx`!
        continue;
      }

      let nextSecret: Uint8Array | null;

      if (entry.derivedFromChild === currentNodeIdx) {
        nextSecret = await deriveParentNodeSecret(currentSecret, {
          depth: epoch.depth,
          docId: epoch.docId,
          nodeIndex: nodeIdx,
          parentEpochIds: epoch.parentEpochIds,
          signerDeviceId: epoch.signerDeviceId,
          spaceId: epoch.spaceId,
        });
      } else {
        const selfCt = entry.ciphertexts.find(
          (ct) =>
            ct.targetNodeIndex === currentNodeIdx &&
            ct.targetNodeEpochId === 'self'
        );

        if (!selfCt) {
          currentSecret.fill(0);

          return { ok: false, reason: 'key-unavailable' };
        }
        nextSecret = await unwrapTreeSecretForNode(
          selfCt,
          currentKeyPair.privateKey,
          {
            depth: epoch.depth,
            docId: epoch.docId,
            parentEpochIds: epoch.parentEpochIds,
            recipientPublicKey: currentKeyPair.publicKeyB64,
            signerDeviceId: epoch.signerDeviceId,
            sourceNodeIndex: nodeIdx,
            spaceId: epoch.spaceId,
            targetNodeEpochId: 'self',
            targetNodeIndex: currentNodeIdx,
          }
        );
      }

      currentSecret.fill(0);
      if (!nextSecret) {
        return { ok: false, reason: 'invalid-ciphertext' };
      }

      const [nextKeyPair, nextCommit] = await Promise.all([
        deriveX25519KeyPairFromSecret(nextSecret),
        computeNodeSecretCommit(nextSecret),
      ]);

      if (
        nextKeyPair.publicKeyB64 !== entry.publicKey ||
        nextCommit !== entry.secretCommit
      ) {
        nextSecret.fill(0);

        return { ok: false, reason: 'invalid-ciphertext' };
      }
      options.nodeKeyCache?.set(`${epoch.epochId}:${nodeIdx}`, nextKeyPair);
      currentSecret = nextSecret;
      currentKeyPair = nextKeyPair;
      currentNodeIdx = nodeIdx;
    }

    return { ok: true, secret: currentSecret };
  };

  const rootRes = await unwrapNodeSecretInEpoch(
    targetEpoch,
    targetEpoch.tree.activeRootIndex
  );

  if (!rootRes.ok) return rootRes;

  try {
    const epochKey = await deriveEpochHkdfKeyFromRootSecret(rootRes.secret, {
      depth: targetEpoch.depth,
      docId: targetEpoch.docId,
      parentEpochIds: targetEpoch.parentEpochIds,
      spaceId: targetEpoch.spaceId,
      treeHash: targetEpoch.tree.treeHash,
    });

    return { epochKey, ok: true, role: member.role };
  } finally {
    rootRes.secret.fill(0);
  }
};
