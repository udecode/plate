const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

const DOMAIN_LEAF_HASH = 'local-sync-beekem-v1:leaf';
const DOMAIN_NODE_HASH = 'local-sync-beekem-v1:node';
const DOMAIN_EMPTY_HASH = 'local-sync-beekem-v1:empty';
const DOMAIN_DERIVE_PARENT = 'local-sync-beekem-v1:derive-parent';
const DOMAIN_WRAP = 'local-sync-beekem-v1:wrap';
const DOMAIN_EPOCH_KEY = 'local-sync-beekem-v1:epoch-key';
const DOMAIN_SECRET_COMMIT = 'local-sync-beekem-v1:secret-commit';

const X25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04,
  0x22, 0x04, 0x20,
]);

const X25519_BASEPOINT_RAW = new Uint8Array(32);
X25519_BASEPOINT_RAW[0] = 9;

let cachedBasepointKeyPromise: Promise<CryptoKey> | null = null;

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WebCrypto (globalThis.crypto.subtle) is unavailable');
  }
  return subtle;
}

function toBytes(input: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(input.byteLength));
  out.set(input);
  return out;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function fromBase64Url(encoded: string): Uint8Array<ArrayBuffer> {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function encodeInjectiveFields(
  fields: readonly string[]
): Uint8Array<ArrayBuffer> {
  const encoded = fields.map((f) => UTF8_ENCODER.encode(f));
  let total = 0;
  for (const part of encoded) total += 4 + part.byteLength;
  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  let offset = 0;
  for (const part of encoded) {
    view.setUint32(offset, part.byteLength, false);
    offset += 4;
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await getSubtle().digest('SHA-256', bytes));
  let out = '';
  for (let i = 0; i < digest.byteLength; i += 1) {
    out += digest[i].toString(16).padStart(2, '0');
  }
  return out;
}

function sha256HexFields(fields: readonly string[]): Promise<string> {
  return sha256Hex(encodeInjectiveFields(fields));
}

function getBasepointKey(): Promise<CryptoKey> {
  if (!cachedBasepointKeyPromise) {
    cachedBasepointKeyPromise = getSubtle().importKey(
      'raw',
      toBytes(X25519_BASEPOINT_RAW),
      { name: 'X25519' },
      false,
      []
    );
  }
  return cachedBasepointKeyPromise;
}

/** Derives an X25519 key pair deterministically from a 32-byte secret scalar. */
export async function deriveX25519KeyPairFromSecret(
  secret: Uint8Array
): Promise<{
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
  readonly publicKeyRaw: string;
}> {
  if (secret.byteLength !== 32) {
    throw new Error('X25519 secret must be 32 bytes');
  }
  const pkcs8 = new Uint8Array(
    new ArrayBuffer(X25519_PKCS8_PREFIX.length + 32)
  );
  pkcs8.set(X25519_PKCS8_PREFIX, 0);
  pkcs8.set(secret, X25519_PKCS8_PREFIX.length);

  const subtle = getSubtle();
  const privateKey = await subtle.importKey(
    'pkcs8',
    pkcs8,
    { name: 'X25519' },
    false,
    ['deriveBits']
  );
  const pubBits = await subtle.deriveBits(
    { name: 'X25519', public: await getBasepointKey() },
    privateKey,
    256
  );
  const pubBytes = new Uint8Array(pubBits);
  const publicKey = await subtle.importKey(
    'raw',
    toBytes(pubBytes),
    { name: 'X25519' },
    true,
    []
  );
  return {
    privateKey,
    publicKey,
    publicKeyRaw: toBase64Url(pubBytes),
  };
}

export type E2eeMemberRole = 'admin' | 'edit' | 'read';

export interface RatchetMemberInput {
  readonly agreementPublicKey: string;
  readonly deviceId: string;
  readonly role: E2eeMemberRole;
  readonly signingPublicKey: string;
}

export interface RatchetEpochMember extends RatchetMemberInput {
  readonly leafIndex: number;
}

export type EpochMembershipOp =
  | Readonly<{ kind: 'add'; member: RatchetMemberInput }>
  | Readonly<{ deviceId: string; kind: 'revoke' }>
  | Readonly<{ deviceId: string; kind: 'set-role'; role: E2eeMemberRole }>
  | Readonly<{
      agreementPublicKey: string;
      deviceId: string;
      kind: 'rotate-leaf-key';
    }>;

export interface RatchetPathCiphertext {
  readonly ciphertext: string;
  readonly ephemeralPublicKey: string;
  readonly iv: string;
  readonly targetNodeEpochId: string;
  readonly targetNodeIndex: number;
}

export interface RatchetPathEntry {
  readonly ciphertexts: readonly RatchetPathCiphertext[];
  readonly derivedFromChild?: number;
  readonly nodeIndex: number;
  readonly publicKey: string;
  readonly secretCommit: string;
}

export interface RatchetTreeUpdatePayload {
  readonly activeRootIndex: number;
  readonly capacity: number;
  readonly path: readonly RatchetPathEntry[];
  readonly senderLeafIndex: number;
  readonly senderWrap?: RatchetPathCiphertext;
  readonly treeHash: string;
}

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

export interface RatchetEpochLike {
  readonly conflictResolutions?: readonly RatchetConflictResolution[];
  readonly depth: number;
  readonly docId: string;
  readonly epochId: string;
  readonly membersHash: string;
  readonly ops: readonly EpochMembershipOp[];
  readonly parentEpochIds: readonly string[];
  readonly revokedDeviceIds: readonly string[];
  readonly signerDeviceId: string;
  readonly spaceId: string;
  readonly tree: RatchetTreeUpdatePayload;
}

export interface RatchetInternalNode {
  readonly epochId: string;
  readonly publicKey: string;
  readonly setterDeviceId: string;
}

export interface ReconstructedRatchetTree {
  readonly activeRootIndex: number;
  readonly capacity: number;
  readonly internalNodes: ReadonlyMap<number, RatchetInternalNode>;
  readonly leavesByDeviceId: ReadonlyMap<string, RatchetEpochMember>;
  readonly leavesByIndex: ReadonlyMap<number, RatchetEpochMember>;
  readonly treeHash: string;
}

function nextPowerOfTwo(n: number): number {
  if (n <= 1) return 1;
  let cap = 1;
  while (cap < n) cap <<= 1;
  return cap;
}

function isPowerOfTwo(n: number): boolean {
  return Number.isSafeInteger(n) && n >= 1 && (n & (n - 1)) === 0;
}

function leafToNodeIndex(leafIndex: number): number {
  return leafIndex * 2;
}

function nodeToLeafIndex(nodeIndex: number): number {
  return nodeIndex >> 1;
}

function isLeafNodeIndex(nodeIndex: number): boolean {
  return (nodeIndex & 1) === 0;
}

function nodeLevel(nodeIndex: number): number {
  let k = 0;
  let v = nodeIndex;
  while ((v & 1) === 1) {
    v >>= 1;
    k += 1;
  }
  return k;
}

function leftChild(nodeIndex: number): number {
  const k = nodeLevel(nodeIndex);
  return nodeIndex ^ (1 << (k - 1));
}

function rightChild(nodeIndex: number): number {
  const k = nodeLevel(nodeIndex);
  return nodeIndex ^ (3 << (k - 1));
}

function rootNodeIndex(capacity: number): number {
  return capacity - 1;
}

function parentNodeIndex(nodeIndex: number, capacity: number): number {
  const root = rootNodeIndex(capacity);
  if (nodeIndex === root) return -1;
  const k = nodeLevel(nodeIndex);
  const b = (nodeIndex >> (k + 1)) & 1;
  return (nodeIndex | (1 << k)) ^ (b << (k + 1));
}

function siblingNodeIndex(nodeIndex: number, capacity: number): number {
  const p = parentNodeIndex(nodeIndex, capacity);
  if (p === -1) return -1;
  return nodeIndex < p ? rightChild(p) : leftChild(p);
}

function directPathOfLeaf(leafIndex: number, capacity: number): number[] {
  const path: number[] = [];
  let cur = leafToNodeIndex(leafIndex);
  let p = parentNodeIndex(cur, capacity);
  while (p !== -1) {
    path.push(p);
    cur = p;
    p = parentNodeIndex(cur, capacity);
  }
  return path;
}

function copathOfLeaf(leafIndex: number, capacity: number): number[] {
  const copath: number[] = [];
  let cur = leafToNodeIndex(leafIndex);
  while (cur !== rootNodeIndex(capacity)) {
    const sib = siblingNodeIndex(cur, capacity);
    if (sib !== -1) copath.push(sib);
    cur = parentNodeIndex(cur, capacity);
  }
  return copath;
}

function resolveSubtreeTargets(
  nodeIndex: number,
  leavesByIndex: ReadonlyMap<number, RatchetEpochMember>,
  internalNodes: ReadonlyMap<number, RatchetInternalNode>
): number[] {
  if (isLeafNodeIndex(nodeIndex)) {
    return leavesByIndex.has(nodeToLeafIndex(nodeIndex)) ? [nodeIndex] : [];
  }
  if (internalNodes.has(nodeIndex)) {
    return [nodeIndex];
  }
  return [
    ...resolveSubtreeTargets(
      leftChild(nodeIndex),
      leavesByIndex,
      internalNodes
    ),
    ...resolveSubtreeTargets(
      rightChild(nodeIndex),
      leavesByIndex,
      internalNodes
    ),
  ];
}

async function computeSubtreeHash(
  nodeIndex: number,
  leavesByIndex: ReadonlyMap<number, RatchetEpochMember>,
  internalNodes: ReadonlyMap<number, RatchetInternalNode>,
  cache?: Map<string, string>
): Promise<string> {
  if (isLeafNodeIndex(nodeIndex)) {
    const leafIdx = nodeToLeafIndex(nodeIndex);
    const member = leavesByIndex.get(leafIdx);
    if (!member) {
      return sha256HexFields([DOMAIN_EMPTY_HASH, String(nodeIndex)]);
    }
    return sha256HexFields([
      DOMAIN_LEAF_HASH,
      String(nodeIndex),
      member.deviceId,
      member.role,
      member.agreementPublicKey,
      member.signingPublicKey,
    ]);
  }

  const [lHash, rHash] = await Promise.all([
    computeSubtreeHash(
      leftChild(nodeIndex),
      leavesByIndex,
      internalNodes,
      cache
    ),
    computeSubtreeHash(
      rightChild(nodeIndex),
      leavesByIndex,
      internalNodes,
      cache
    ),
  ]);
  const internal = internalNodes.get(nodeIndex);
  const cacheKey = `${nodeIndex}|${internal?.epochId ?? ''}|${internal?.publicKey ?? ''}|${lHash}|${rHash}`;
  const cached = cache?.get(cacheKey);
  if (cached !== undefined) return cached;
  const computed = await sha256HexFields([
    DOMAIN_NODE_HASH,
    String(nodeIndex),
    internal?.epochId ?? '',
    internal?.publicKey ?? '',
    lHash,
    rHash,
  ]);
  cache?.set(cacheKey, computed);
  return computed;
}

async function hkdfExpandBytes(
  secret: Uint8Array,
  info: string,
  byteLength: number
): Promise<Uint8Array<ArrayBuffer>> {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    'raw',
    toBytes(secret),
    'HKDF',
    false,
    ['deriveBits']
  );
  const bits = await subtle.deriveBits(
    {
      hash: 'SHA-256',
      info: UTF8_ENCODER.encode(info),
      name: 'HKDF',
      salt: new Uint8Array(32),
    },
    baseKey,
    byteLength * 8
  );
  return new Uint8Array(bits);
}

async function deriveParentSecret(
  childSecret: Uint8Array,
  parentIdx: number,
  spaceId: string,
  docId: string
): Promise<Uint8Array<ArrayBuffer>> {
  return hkdfExpandBytes(
    childSecret,
    `${DOMAIN_DERIVE_PARENT}|${spaceId}|${docId}|${parentIdx}`,
    32
  );
}

async function commitNodeSecret(
  nodeIndex: number,
  secret: Uint8Array
): Promise<string> {
  return sha256HexFields([
    DOMAIN_SECRET_COMMIT,
    String(nodeIndex),
    toBase64Url(secret),
  ]);
}

async function deriveEpochCryptoKey(
  rootSecret: Uint8Array,
  spaceId: string,
  docId: string,
  depth: number
): Promise<CryptoKey> {
  const raw = await hkdfExpandBytes(
    rootSecret,
    `${DOMAIN_EPOCH_KEY}|${spaceId}|${docId}|${depth}`,
    32
  );
  return getSubtle().importKey('raw', raw, 'HKDF', false, [
    'deriveBits',
    'deriveKey',
  ]);
}

async function wrapSecretToPublicKey(
  secret: Uint8Array,
  targetPublicKeyB64: string,
  targetNodeIndex: number,
  targetNodeEpochId: string,
  aad: string
): Promise<RatchetPathCiphertext> {
  const subtle = getSubtle();
  const ephemeral = await subtle.generateKey('X25519', true, ['deriveBits']);
  const ephPubRaw = new Uint8Array(
    await subtle.exportKey('raw', ephemeral.publicKey)
  );
  const targetPub = await subtle.importKey(
    'raw',
    fromBase64Url(targetPublicKeyB64),
    { name: 'X25519' },
    false,
    []
  );
  const sharedBits = new Uint8Array(
    await subtle.deriveBits(
      { name: 'X25519', public: targetPub },
      ephemeral.privateKey,
      256
    )
  );
  const wrapKeyBytes = await hkdfExpandBytes(
    sharedBits,
    `${DOMAIN_WRAP}|${aad}`,
    32
  );
  const aesKey = await subtle.importKey(
    'raw',
    wrapKeyBytes,
    { name: 'AES-GCM' },
    false,
    ['encrypt']
  );
  const iv = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(iv);
  const ct = new Uint8Array(
    await subtle.encrypt(
      { additionalData: UTF8_ENCODER.encode(aad), iv, name: 'AES-GCM' },
      aesKey,
      toBytes(secret)
    )
  );
  return {
    ciphertext: toBase64Url(ct),
    ephemeralPublicKey: toBase64Url(ephPubRaw),
    iv: toBase64Url(iv),
    targetNodeEpochId,
    targetNodeIndex,
  };
}

async function unwrapSecretWithPrivateKey(
  wrapped: RatchetPathCiphertext,
  privateKey: CryptoKey,
  aad: string
): Promise<Uint8Array<ArrayBuffer>> {
  const subtle = getSubtle();
  const ephPub = await subtle.importKey(
    'raw',
    fromBase64Url(wrapped.ephemeralPublicKey),
    { name: 'X25519' },
    false,
    []
  );
  const sharedBits = new Uint8Array(
    await subtle.deriveBits({ name: 'X25519', public: ephPub }, privateKey, 256)
  );
  const wrapKeyBytes = await hkdfExpandBytes(
    sharedBits,
    `${DOMAIN_WRAP}|${aad}`,
    32
  );
  const aesKey = await subtle.importKey(
    'raw',
    wrapKeyBytes,
    { name: 'AES-GCM' },
    false,
    ['decrypt']
  );
  const pt = await subtle.decrypt(
    {
      additionalData: UTF8_ENCODER.encode(aad),
      iv: fromBase64Url(wrapped.iv),
      name: 'AES-GCM',
    },
    aesKey,
    fromBase64Url(wrapped.ciphertext)
  );
  return new Uint8Array(pt);
}

/** Deterministic SHA-256 hash over the canonical member set. */
export async function computeMembersHash(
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
  const fields: string[] = ['local-sync-members-v1'];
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

/** Deterministic canonical sort order for membership operations. */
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

function buildBlankedInternalNodes(
  parentTrees: readonly ReconstructedRatchetTree[],
  revokedSet: ReadonlySet<string>,
  members: readonly RatchetEpochMember[],
  capacity: number
): Map<number, RatchetInternalNode> {
  const internalNodes = new Map<number, RatchetInternalNode>();
  // Keep internal nodes only when all parent trees agree and neither their setter nor any leaf in their subtree was revoked/changed.
  if (parentTrees.length !== 1) {
    return internalNodes;
  }
  const base = parentTrees[0];
  if (base.capacity !== capacity) return internalNodes;

  const membersByLeaf = new Map<number, RatchetEpochMember>();
  for (const m of members) membersByLeaf.set(m.leafIndex, m);

  const blankedIndices = new Set<number>();
  for (const [leafIdx, prevMember] of base.leavesByIndex) {
    const nextMember = membersByLeaf.get(leafIdx);
    if (
      !nextMember ||
      nextMember.deviceId !== prevMember.deviceId ||
      nextMember.agreementPublicKey !== prevMember.agreementPublicKey ||
      revokedSet.has(prevMember.deviceId)
    ) {
      for (const anc of directPathOfLeaf(leafIdx, capacity)) {
        blankedIndices.add(anc);
      }
    }
  }
  for (const m of members) {
    if (!base.leavesByIndex.has(m.leafIndex)) {
      for (const anc of directPathOfLeaf(m.leafIndex, capacity)) {
        blankedIndices.add(anc);
      }
    }
  }

  for (const [nodeIdx, node] of base.internalNodes) {
    if (!blankedIndices.has(nodeIdx) && !revokedSet.has(node.setterDeviceId)) {
      internalNodes.set(nodeIdx, node);
    }
  }
  return internalNodes;
}

/** Builds an O(log N) BeeKEM ratchet tree update for a new group epoch. */
export async function buildRatchetTreeUpdate(params: {
  readonly depth: number;
  readonly docId: string;
  readonly hashCache?: Map<string, string>;
  readonly members: readonly RatchetEpochMember[];
  readonly parentEpochIds: readonly string[];
  readonly parentTrees: readonly ReconstructedRatchetTree[];
  readonly revokedOrExcludedDeviceIds: readonly string[];
  readonly signerDeviceId: string;
  readonly spaceId: string;
}): Promise<{
  readonly epochKey: CryptoKey;
  readonly tree: ReconstructedRatchetTree;
  readonly update: RatchetTreeUpdatePayload;
}> {
  const {
    depth,
    docId,
    hashCache,
    members,
    parentEpochIds,
    parentTrees,
    revokedOrExcludedDeviceIds,
    signerDeviceId,
    spaceId,
  } = params;
  if (members.length === 0) {
    throw new Error('Cannot build ratchet tree update with zero members');
  }
  const maxLeaf = Math.max(...members.map((m) => m.leafIndex));
  const capacity = nextPowerOfTwo(maxLeaf + 1);
  const activeRootIndex = rootNodeIndex(capacity);

  const leavesByIndex = new Map<number, RatchetEpochMember>();
  const leavesByDeviceId = new Map<string, RatchetEpochMember>();
  for (const m of members) {
    leavesByIndex.set(m.leafIndex, m);
    leavesByDeviceId.set(m.deviceId, m);
  }

  const signer = leavesByDeviceId.get(signerDeviceId);
  if (!signer) {
    throw new Error(
      `Signer "${signerDeviceId}" is not in the epoch member set`
    );
  }

  const revokedSet = new Set(revokedOrExcludedDeviceIds);
  const internalNodes = buildBlankedInternalNodes(
    parentTrees,
    revokedSet,
    members,
    capacity
  );

  const parentPrefix = parentEpochIds.slice().sort().join(',');
  const directPath = directPathOfLeaf(signer.leafIndex, capacity);
  const copath = copathOfLeaf(signer.leafIndex, capacity);

  const leafSecret = new Uint8Array(new ArrayBuffer(32));
  globalThis.crypto.getRandomValues(leafSecret);

  const pathEntries: RatchetPathEntry[] = [];
  let curSecret = leafSecret;
  let senderWrap: RatchetPathCiphertext | undefined;

  if (directPath.length === 0) {
    // Single-member tree (capacity === 1, root is leaf 0): wrap root secret directly to signer.
    const aad = `${spaceId}|${docId}|${depth}|${parentPrefix}|sender|0|leaf`;
    senderWrap = await wrapSecretToPublicKey(
      curSecret,
      signer.agreementPublicKey,
      0,
      'leaf',
      aad
    );
  } else {
    let prevNodeIdx: number | undefined;
    for (let i = 0; i < directPath.length; i += 1) {
      const nodeIdx = directPath[i];
      curSecret =
        i === 0
          ? leafSecret
          : await deriveParentSecret(curSecret, nodeIdx, spaceId, docId);
      const kp = await deriveX25519KeyPairFromSecret(curSecret);
      const secretCommit = await commitNodeSecret(nodeIdx, curSecret);

      if (i === 0) {
        const senderAad = `${spaceId}|${docId}|${depth}|${parentPrefix}|${nodeIdx}|${leafToNodeIndex(signer.leafIndex)}|leaf`;
        senderWrap = await wrapSecretToPublicKey(
          curSecret,
          signer.agreementPublicKey,
          leafToNodeIndex(signer.leafIndex),
          'leaf',
          senderAad
        );
      }

      const copathNode = copath[i];
      const targets =
        copathNode !== undefined
          ? resolveSubtreeTargets(copathNode, leavesByIndex, internalNodes)
          : [];
      const ciphertexts: RatchetPathCiphertext[] = [];
      for (const targetIdx of targets) {
        let targetPubKey: string;
        let targetEpochId: string;
        if (isLeafNodeIndex(targetIdx)) {
          const leafMember = leavesByIndex.get(nodeToLeafIndex(targetIdx));
          if (!leafMember) continue;
          targetPubKey = leafMember.agreementPublicKey;
          targetEpochId = 'leaf';
        } else {
          const intNode = internalNodes.get(targetIdx);
          if (!intNode) continue;
          targetPubKey = intNode.publicKey;
          targetEpochId = intNode.epochId;
        }
        const aad = `${spaceId}|${docId}|${depth}|${parentPrefix}|${nodeIdx}|${targetIdx}|${targetEpochId}`;
        ciphertexts.push(
          await wrapSecretToPublicKey(
            curSecret,
            targetPubKey,
            targetIdx,
            targetEpochId,
            aad
          )
        );
      }

      internalNodes.set(nodeIdx, {
        epochId: 'pending',
        publicKey: kp.publicKeyRaw,
        setterDeviceId: signerDeviceId,
      });

      pathEntries.push({
        ciphertexts,
        ...(prevNodeIdx !== undefined ? { derivedFromChild: prevNodeIdx } : {}),
        nodeIndex: nodeIdx,
        publicKey: kp.publicKeyRaw,
        secretCommit,
      });
      prevNodeIdx = nodeIdx;
    }
  }

  const [treeHash, epochKey] = await Promise.all([
    computeSubtreeHash(
      activeRootIndex,
      leavesByIndex,
      internalNodes,
      hashCache
    ),
    deriveEpochCryptoKey(curSecret, spaceId, docId, depth),
  ]);
  const update: RatchetTreeUpdatePayload = {
    activeRootIndex,
    capacity,
    path: pathEntries,
    senderLeafIndex: signer.leafIndex,
    ...(senderWrap ? { senderWrap } : {}),
    treeHash,
  };
  const tree: ReconstructedRatchetTree = {
    activeRootIndex,
    capacity,
    internalNodes,
    leavesByDeviceId,
    leavesByIndex,
    treeHash,
  };
  return { epochKey, tree, update };
}

/** Verifies a RatchetTreeUpdatePayload and reconstructs the resulting tree state. */
export async function verifyAndApplyRatchetTreeUpdate(params: {
  readonly epoch: RatchetEpochLike;
  readonly hashCache?: Map<string, string>;
  readonly members: readonly RatchetEpochMember[];
  readonly parentTrees: readonly ReconstructedRatchetTree[];
  readonly revokedOrExcludedDeviceIds: readonly string[];
}): Promise<
  | { readonly ok: true; readonly tree: ReconstructedRatchetTree }
  | { readonly message: string; readonly ok: false }
> {
  const { epoch, hashCache, members, parentTrees, revokedOrExcludedDeviceIds } =
    params;
  const { tree: update } = epoch;

  if (!isPowerOfTwo(update.capacity)) {
    return {
      message: `Capacity ${update.capacity} is not a power of two`,
      ok: false,
    };
  }
  if (update.activeRootIndex !== rootNodeIndex(update.capacity)) {
    return {
      message: 'activeRootIndex does not match capacity root',
      ok: false,
    };
  }

  const leavesByIndex = new Map<number, RatchetEpochMember>();
  const leavesByDeviceId = new Map<string, RatchetEpochMember>();
  for (const m of members) {
    if (m.leafIndex < 0 || m.leafIndex >= update.capacity) {
      return {
        message: `Member "${m.deviceId}" leafIndex ${m.leafIndex} out of bounds for capacity ${update.capacity}`,
        ok: false,
      };
    }
    leavesByIndex.set(m.leafIndex, m);
    leavesByDeviceId.set(m.deviceId, m);
  }

  const expectedDirect = directPathOfLeaf(
    update.senderLeafIndex,
    update.capacity
  );
  if (update.path.length !== expectedDirect.length) {
    return {
      message: `Path length ${update.path.length} does not match expected direct path ${expectedDirect.length}`,
      ok: false,
    };
  }

  const internalNodes = buildBlankedInternalNodes(
    parentTrees,
    new Set(revokedOrExcludedDeviceIds),
    members,
    update.capacity
  );

  for (let i = 0; i < update.path.length; i += 1) {
    const entry = update.path[i];
    if (entry.nodeIndex !== expectedDirect[i]) {
      return {
        message: `Path entry ${i} targets node ${entry.nodeIndex}, expected ${expectedDirect[i]}`,
        ok: false,
      };
    }
    internalNodes.set(entry.nodeIndex, {
      epochId: 'pending',
      publicKey: entry.publicKey,
      setterDeviceId: epoch.signerDeviceId,
    });
  }

  const computedHash = await computeSubtreeHash(
    update.activeRootIndex,
    leavesByIndex,
    internalNodes,
    hashCache
  );
  if (computedHash !== update.treeHash) {
    return {
      message: `Ratchet treeHash mismatch: expected ${update.treeHash}, got ${computedHash}`,
      ok: false,
    };
  }

  // Stamp verified epochId onto newly updated path nodes
  for (const entry of update.path) {
    internalNodes.set(entry.nodeIndex, {
      epochId: epoch.epochId,
      publicKey: entry.publicKey,
      setterDeviceId: epoch.signerDeviceId,
    });
  }

  return {
    ok: true,
    tree: {
      activeRootIndex: update.activeRootIndex,
      capacity: update.capacity,
      internalNodes,
      leavesByDeviceId,
      leavesByIndex,
      treeHash: computedHash,
    },
  };
}

/**
 * Unwraps the epoch CryptoKey for an active member device.
 * Fails closed for revoked or non-member devices even if they retained prior key material.
 */
export async function unwrapRatchetEpochKey(params: {
  readonly agreementPrivateKey: CryptoKey;
  readonly deviceId: string;
  readonly epoch: RatchetEpochLike;
  readonly priorNodeSecrets?: ReadonlyMap<string, Uint8Array>;
  readonly tree: ReconstructedRatchetTree;
}): Promise<CryptoKey> {
  const { agreementPrivateKey, deviceId, epoch, priorNodeSecrets, tree } =
    params;
  const member = tree.leavesByDeviceId.get(deviceId);
  if (!member) {
    throw new Error(
      `Device "${deviceId}" is not an active member of epoch ${epoch.epochId}`
    );
  }
  const { tree: update } = epoch;
  const parentPrefix = epoch.parentEpochIds.slice().sort().join(',');

  // Single-member epoch
  if (update.path.length === 0) {
    if (member.leafIndex !== update.senderLeafIndex || !update.senderWrap) {
      throw new Error(`No senderWrap available for device "${deviceId}"`);
    }
    const aad = `${epoch.spaceId}|${epoch.docId}|${epoch.depth}|${parentPrefix}|sender|0|leaf`;
    const rootSecret = await unwrapSecretWithPrivateKey(
      update.senderWrap,
      agreementPrivateKey,
      aad
    );
    return deriveEpochCryptoKey(
      rootSecret,
      epoch.spaceId,
      epoch.docId,
      epoch.depth
    );
  }

  const myLeafNode = leafToNodeIndex(member.leafIndex);
  const myAncestors = new Set<number>([
    myLeafNode,
    ...directPathOfLeaf(member.leafIndex, update.capacity),
  ]);

  let startIndex = -1;
  let secret: Uint8Array<ArrayBuffer> | null = null;

  if (member.leafIndex === update.senderLeafIndex && update.senderWrap) {
    const first = update.path[0];
    const aad = `${epoch.spaceId}|${epoch.docId}|${epoch.depth}|${parentPrefix}|${first.nodeIndex}|${myLeafNode}|leaf`;
    secret = await unwrapSecretWithPrivateKey(
      update.senderWrap,
      agreementPrivateKey,
      aad
    );
    startIndex = 0;
  } else {
    for (let i = 0; i < update.path.length; i += 1) {
      const entry = update.path[i];
      for (const ct of entry.ciphertexts) {
        if (!myAncestors.has(ct.targetNodeIndex)) continue;
        const aad = `${epoch.spaceId}|${epoch.docId}|${epoch.depth}|${parentPrefix}|${entry.nodeIndex}|${ct.targetNodeIndex}|${ct.targetNodeEpochId}`;
        if (
          ct.targetNodeIndex === myLeafNode &&
          ct.targetNodeEpochId === 'leaf'
        ) {
          secret = await unwrapSecretWithPrivateKey(
            ct,
            agreementPrivateKey,
            aad
          );
          startIndex = i;
          break;
        }
        const priorKey = priorNodeSecrets?.get(
          `${ct.targetNodeIndex}:${ct.targetNodeEpochId}`
        );
        if (priorKey) {
          const kp = await deriveX25519KeyPairFromSecret(priorKey);
          secret = await unwrapSecretWithPrivateKey(ct, kp.privateKey, aad);
          startIndex = i;
          break;
        }
      }
      if (secret) break;
    }
  }

  if (!secret || startIndex === -1) {
    throw new Error(
      `No valid ratchet wrap found for device "${deviceId}" in epoch ${epoch.epochId}`
    );
  }

  // Verify secretCommit at startIndex and derive up to activeRootIndex.
  const firstEntry = update.path[startIndex];
  const expectedCommit = await commitNodeSecret(firstEntry.nodeIndex, secret);
  if (expectedCommit !== firstEntry.secretCommit) {
    throw new Error('Ratchet node secretCommit verification failed');
  }

  let curSecret = secret;
  for (let i = startIndex + 1; i < update.path.length; i += 1) {
    const entry = update.path[i];
    curSecret = await deriveParentSecret(
      curSecret,
      entry.nodeIndex,
      epoch.spaceId,
      epoch.docId
    );
    const commit = await commitNodeSecret(entry.nodeIndex, curSecret);
    if (commit !== entry.secretCommit) {
      throw new Error(
        'Derived ratchet parent secretCommit verification failed'
      );
    }
  }

  return deriveEpochCryptoKey(
    curSecret,
    epoch.spaceId,
    epoch.docId,
    epoch.depth
  );
}

const ROLE_RANK: Readonly<Record<E2eeMemberRole, number>> = {
  admin: 3,
  edit: 2,
  read: 1,
};

export interface CausalAuthorityResolution {
  readonly conflictResolutions: readonly RatchetConflictResolution[];
  readonly excludedEpochIds: ReadonlySet<string>;
  readonly members: readonly RatchetEpochMember[];
  readonly revokedDeviceIds: readonly string[];
}

/**
 * Deterministic Causal Authority DAG Resolver for offline/concurrent multi-admin E2EE groups.
 *
 * Guarantees:
 * - Permutation invariance across arbitrary DAG delivery orderings
 * - Unilateral revocation of senior/stolen admin excludes senior's concurrent branch
 * - Mutual admin revocation & N-admin cycles use ungrindable pre-fork seniority so >= 1 admin survives
 * - Merge associativity: merge(merge(E1, E2), E3) === merge(E1, merge(E2, E3))
 * - Transitive exclusion of compromised-admin accomplices
 * - Deterministic leaf-slot relocation on concurrent add collisions
 */
export function resolveCausalAuthorityDag(params: {
  readonly epochsById: ReadonlyMap<string, RatchetEpochLike>;
  readonly tipEpochIds: readonly string[];
}): CausalAuthorityResolution {
  const { epochsById, tipEpochIds } = params;

  // 1. Collect reachable causal subgraph from tips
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

  // Canonical topological order (depth asc, epochId asc) -> permutation invariant!
  const ordered = [...reachable.values()].sort((a, b) =>
    a.depth !== b.depth
      ? a.depth - b.depth
      : a.epochId < b.epochId
        ? -1
        : a.epochId > b.epochId
          ? 1
          : 0
  );

  // Ancestor closure for causal precedence checks
  const ancestors = new Map<string, Set<string>>();
  for (const ep of ordered) {
    const set = new Set<string>();
    for (const pid of ep.parentEpochIds) {
      set.add(pid);
      const pAnc = ancestors.get(pid);
      if (pAnc) {
        for (const a of pAnc) set.add(a);
      }
    }
    ancestors.set(ep.epochId, set);
  }
  const isAncestor = (aId: string, bId: string): boolean =>
    ancestors.get(bId)?.has(aId) ?? false;

  // Compute ungrindable seniority: earliest depth where each device became admin
  const adminSeniority = new Map<string, number>();
  for (const ep of ordered) {
    for (const op of ep.ops) {
      if (op.kind === 'add' && op.member.role === 'admin') {
        const prev = adminSeniority.get(op.member.deviceId);
        if (prev === undefined || ep.depth < prev) {
          adminSeniority.set(op.member.deviceId, ep.depth);
        }
      } else if (op.kind === 'set-role' && op.role === 'admin') {
        const prev = adminSeniority.get(op.deviceId);
        if (prev === undefined || ep.depth < prev) {
          adminSeniority.set(op.deviceId, ep.depth);
        }
      }
    }
  }

  const compareSeniority = (a: string, b: string): number => {
    const da = adminSeniority.get(a) ?? Number.MAX_SAFE_INTEGER;
    const db = adminSeniority.get(b) ?? Number.MAX_SAFE_INTEGER;
    if (da !== db) return da - db;
    return a < b ? -1 : a > b ? 1 : 0;
  };

  // Identify concurrent revocation edges between admins: revoker -> target (epoch)
  interface RevokeEdge {
    readonly epoch: RatchetEpochLike;
    readonly revoker: string;
    readonly target: string;
  }
  const revokeEdges: RevokeEdge[] = [];
  for (const ep of ordered) {
    for (const op of ep.ops) {
      if (op.kind === 'revoke') {
        revokeEdges.push({
          epoch: ep,
          revoker: ep.signerDeviceId,
          target: op.deviceId,
        });
      }
    }
  }

  const conflicts: RatchetConflictResolution[] = [];
  const excludedEpochIds = new Set<string>();
  const survivingRevoked = new Set<string>();
  // Keyed by `${epochId}:${target}`
  const cancelledRevokes = new Set<string>();

  // Detect mutual revocation cycles among concurrent revocations
  // Two edges e1(u -> v) and e2(v -> w) are concurrent if neither epoch is an ancestor of the other.
  // Find all devices participating in a directed cycle of concurrent revocations.
  const concurrentAdj = new Map<string, RevokeEdge[]>();
  for (const e of revokeEdges) {
    const list = concurrentAdj.get(e.revoker) ?? [];
    list.push(e);
    concurrentAdj.set(e.revoker, list);
  }

  // Detect cycle membership via DFS over concurrent revoke edges
  const allRevokeNodes = new Set<string>();
  for (const e of revokeEdges) {
    allRevokeNodes.add(e.revoker);
    allRevokeNodes.add(e.target);
  }

  const inCycle = new Set<string>();
  const cycleComponents: Array<Set<string>> = [];

  for (const start of [...allRevokeNodes].sort()) {
    if (inCycle.has(start)) continue;
    // BFS reachability from start using edges concurrent with at least one incoming cycle edge
    const reachableFromStart = new Set<string>();
    const canReachStart = new Set<string>();

    const dfsForward = (
      cur: string,
      visited: Set<string>,
      firstEdge?: RevokeEdge
    ) => {
      const edges = concurrentAdj.get(cur) ?? [];
      for (const edge of edges) {
        if (
          firstEdge &&
          (isAncestor(firstEdge.epoch.epochId, edge.epoch.epochId) ||
            isAncestor(edge.epoch.epochId, firstEdge.epoch.epochId))
        ) {
          continue;
        }
        if (edge.target === start) {
          canReachStart.add(cur);
          canReachStart.add(start);
        }
        if (!visited.has(edge.target)) {
          visited.add(edge.target);
          reachableFromStart.add(edge.target);
          dfsForward(edge.target, visited, firstEdge ?? edge);
        }
      }
    };
    dfsForward(start, new Set([start]));

    if (canReachStart.has(start)) {
      // Collect full strongly connected component reachable both ways from start
      const comp = new Set<string>([start]);
      for (const node of reachableFromStart) {
        // Check if node can reach start via concurrent edges
        const visited = new Set<string>([node]);
        const q = [node];
        let reaches = false;
        while (q.length > 0 && !reaches) {
          const u = q.shift();
          if (u === undefined) break;
          for (const edge of concurrentAdj.get(u) ?? []) {
            if (edge.target === start) {
              reaches = true;
              break;
            }
            if (!visited.has(edge.target)) {
              visited.add(edge.target);
              q.push(edge.target);
            }
          }
        }
        if (reaches) comp.add(node);
      }
      if (comp.size >= 2) {
        for (const n of comp) inCycle.add(n);
        cycleComponents.push(comp);
      }
    }
  }

  // For each mutual-revocation / cycle component: highest pre-fork seniority admin survives!
  for (const comp of cycleComponents) {
    const membersSorted = [...comp].sort(compareSeniority);
    const survivor = membersSorted[0];
    for (const edge of revokeEdges) {
      if (comp.has(edge.revoker) && edge.target === survivor) {
        cancelledRevokes.add(`${edge.epoch.epochId}:${edge.target}`);
        excludedEpochIds.add(edge.epoch.epochId);
        conflicts.push({
          deviceId: survivor,
          kind: 'mutual-admin-tiebreak',
          winningEpochId:
            revokeEdges.find(
              (r) => r.revoker === survivor && comp.has(r.target)
            )?.epoch.epochId ??
            ordered[0]?.epochId ??
            '',
        });
      }
    }
  }

  // Fixed-point transitive exclusion:
  // If device X is revoked by an active epoch E_rev, then:
  // 1. Any epoch signed by X that is NOT an ancestor of E_rev is excluded (concurrent or post-revocation branch).
  // 2. Any device Y added or promoted to admin ONLY in excluded epochs is ALSO excluded (accomplices).
  const activeRevocations = new Map<string, RatchetEpochLike[]>();
  const recomputeActiveRevocations = () => {
    activeRevocations.clear();
    for (const edge of revokeEdges) {
      if (excludedEpochIds.has(edge.epoch.epochId)) continue;
      if (cancelledRevokes.has(`${edge.epoch.epochId}:${edge.target}`)) {
        continue;
      }
      const list = activeRevocations.get(edge.target) ?? [];
      list.push(edge.epoch);
      activeRevocations.set(edge.target, list);
    }
  };

  let changed = true;
  while (changed) {
    changed = false;
    recomputeActiveRevocations();

    // Mark epochs signed by revoked devices that are concurrent with (not ancestors of) their revocation
    for (const ep of ordered) {
      if (excludedEpochIds.has(ep.epochId)) continue;
      const revEpochs = activeRevocations.get(ep.signerDeviceId);
      if (!revEpochs || revEpochs.length === 0) continue;
      // If any active revocation of signer is NOT a causal descendant of ep (i.e. concurrent or earlier), exclude ep!
      const superseded = revEpochs.some(
        (revEp) =>
          revEp.epochId !== ep.epochId && !isAncestor(ep.epochId, revEp.epochId)
      );
      if (superseded) {
        excludedEpochIds.add(ep.epochId);
        changed = true;
        conflicts.push({
          deviceId: ep.signerDeviceId,
          kind: 'compromised-admin-branch-excluded',
          winningEpochId: revEpochs[0].epochId,
        });
      }
    }

    // Track devices whose ONLY introduction/promotion was in excluded epochs -> accomplices!
    const legitAdmins = new Set<string>();
    const legitDevices = new Set<string>();
    for (const ep of ordered) {
      if (excludedEpochIds.has(ep.epochId)) continue;
      for (const op of ep.ops) {
        if (op.kind === 'add') {
          legitDevices.add(op.member.deviceId);
          if (op.member.role === 'admin') legitAdmins.add(op.member.deviceId);
        } else if (op.kind === 'set-role' && op.role === 'admin') {
          legitAdmins.add(op.deviceId);
        }
      }
    }
    for (const ep of ordered) {
      if (ep.depth === 0 || excludedEpochIds.has(ep.epochId)) continue;
      if (
        !legitAdmins.has(ep.signerDeviceId) &&
        !legitDevices.has(ep.signerDeviceId)
      ) {
        excludedEpochIds.add(ep.epochId);
        changed = true;
      } else if (
        ep.ops.some((o) => o.kind !== 'rotate-leaf-key') &&
        !legitAdmins.has(ep.signerDeviceId)
      ) {
        excludedEpochIds.add(ep.epochId);
        changed = true;
      }
    }
  }

  recomputeActiveRevocations();

  // Replay non-excluded epochs in canonical topological order to materialize final members & leaf slots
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
  const roleByEpoch = new Map<
    string,
    Array<{ readonly epochId: string; readonly role: E2eeMemberRole }>
  >();

  const allocateLeaf = (preferred?: number): number => {
    if (preferred !== undefined && !usedLeaves.has(preferred)) {
      usedLeaves.add(preferred);
      return preferred;
    }
    let idx = 0;
    while (usedLeaves.has(idx)) idx += 1;
    usedLeaves.add(idx);
    return idx;
  };

  for (const ep of ordered) {
    if (excludedEpochIds.has(ep.epochId)) continue;
    const ops = sortMembershipOps(ep.ops);
    for (const op of ops) {
      if (op.kind === 'add') {
        const revEpochs = activeRevocations.get(op.member.deviceId);
        // Revoke beats concurrent add
        if (
          revEpochs &&
          revEpochs.some((r) => !isAncestor(r.epochId, ep.epochId))
        ) {
          survivingRevoked.add(op.member.deviceId);
          conflicts.push({
            deviceId: op.member.deviceId,
            kind: 'revoke-beats-add',
            winningEpochId: revEpochs[0].epochId,
          });
          continue;
        }
        if (memberByDevice.has(op.member.deviceId)) continue;
        const leafIndex = allocateLeaf();
        memberByDevice.set(op.member.deviceId, {
          agreementPublicKey: op.member.agreementPublicKey,
          deviceId: op.member.deviceId,
          leafIndex,
          role: op.member.role,
          signingPublicKey: op.member.signingPublicKey,
        });
      } else if (op.kind === 'revoke') {
        if (cancelledRevokes.has(`${ep.epochId}:${op.deviceId}`)) continue;
        const existing = memberByDevice.get(op.deviceId);
        if (existing) {
          usedLeaves.delete(existing.leafIndex);
          memberByDevice.delete(op.deviceId);
        }
        survivingRevoked.add(op.deviceId);
      } else if (op.kind === 'set-role') {
        const existing = memberByDevice.get(op.deviceId);
        if (!existing) continue;
        const history = roleByEpoch.get(op.deviceId) ?? [];
        const concurrent = history.filter(
          (h) => !isAncestor(h.epochId, ep.epochId)
        );
        if (concurrent.length > 0) {
          const lowestRank = Math.min(
            ROLE_RANK[op.role],
            ...concurrent.map((c) => ROLE_RANK[c.role])
          );
          const winningRole: E2eeMemberRole =
            lowestRank === 1 ? 'read' : lowestRank === 2 ? 'edit' : 'admin';
          if (winningRole !== existing.role) {
            existing.role = winningRole;
            conflicts.push({
              deviceId: op.deviceId,
              kind: 'role-downgrade-wins',
              winningEpochId: ep.epochId,
            });
          }
        } else {
          existing.role = op.role;
        }
        history.push({ epochId: ep.epochId, role: op.role });
        roleByEpoch.set(op.deviceId, history);
      } else if (op.kind === 'rotate-leaf-key') {
        const existing = memberByDevice.get(op.deviceId);
        if (existing) {
          existing.agreementPublicKey = op.agreementPublicKey;
        }
      }
    }
  }

  const members: RatchetEpochMember[] = [...memberByDevice.values()].sort(
    (a, b) => a.leafIndex - b.leafIndex
  );

  return {
    conflictResolutions: conflicts,
    excludedEpochIds,
    members,
    revokedDeviceIds: [...survivingRevoked].sort(),
  };
}

/**
 * Real WebCrypto AES-256-GCM AEAD envelope encrypt/decrypt bound to (spaceId, docId, epochId) AAD.
 */
export async function encryptAeadPayload(
  epochKey: CryptoKey,
  aad: string,
  plaintext: string
): Promise<{ readonly ciphertext: string; readonly iv: string }> {
  const subtle = getSubtle();
  const aesKey = await subtle.deriveKey(
    {
      hash: 'SHA-256',
      info: UTF8_ENCODER.encode(`local-sync-aead-v1|${aad}`),
      name: 'HKDF',
      salt: new Uint8Array(16),
    },
    epochKey,
    { length: 256, name: 'AES-GCM' },
    false,
    ['encrypt']
  );
  const iv = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(iv);
  const ct = new Uint8Array(
    await subtle.encrypt(
      {
        additionalData: UTF8_ENCODER.encode(aad),
        iv,
        name: 'AES-GCM',
      },
      aesKey,
      UTF8_ENCODER.encode(plaintext)
    )
  );
  return { ciphertext: toBase64Url(ct), iv: toBase64Url(iv) };
}

export async function decryptAeadPayload(
  epochKey: CryptoKey,
  aad: string,
  payload: { readonly ciphertext: string; readonly iv: string }
): Promise<string> {
  const subtle = getSubtle();
  const aesKey = await subtle.deriveKey(
    {
      hash: 'SHA-256',
      info: UTF8_ENCODER.encode(`local-sync-aead-v1|${aad}`),
      name: 'HKDF',
      salt: new Uint8Array(16),
    },
    epochKey,
    { length: 256, name: 'AES-GCM' },
    false,
    ['decrypt']
  );
  const pt = await subtle.decrypt(
    {
      additionalData: UTF8_ENCODER.encode(aad),
      iv: fromBase64Url(payload.iv),
      name: 'AES-GCM',
    },
    aesKey,
    fromBase64Url(payload.ciphertext)
  );
  return UTF8_DECODER.decode(pt);
}
