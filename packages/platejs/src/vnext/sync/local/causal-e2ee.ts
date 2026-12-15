const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

const DOMAIN_LEAF_HASH = 'local-sync-beekem-v1:leaf';
const DOMAIN_NODE_HASH = 'local-sync-beekem-v1:node';
const DOMAIN_EMPTY_HASH = 'local-sync-beekem-v1:empty';
const DOMAIN_DERIVE_PARENT = 'local-sync-beekem-v1:derive-parent';
const DOMAIN_WRAP = 'local-sync-beekem-v1:wrap';
const DOMAIN_EPOCH_KEY = 'local-sync-beekem-v1:epoch-key';
const DOMAIN_SECRET_COMMIT = 'local-sync-beekem-v1:secret-commit';
const DOMAIN_SENIORITY = 'local-sync-beekem-v1:seniority';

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

const SHA256_K = new Uint32Array([
  0x42_8a_2f_98, 0x71_37_44_91, 0xb5_c0_fb_cf, 0xe9_b5_db_a5, 0x39_56_c2_5b,
  0x59_f1_11_f1, 0x92_3f_82_a4, 0xab_1c_5e_d5, 0xd8_07_aa_98, 0x12_83_5b_01,
  0x24_31_85_be, 0x55_0c_7d_c3, 0x72_be_5d_74, 0x80_de_b1_fe, 0x9b_dc_06_a7,
  0xc1_9b_f1_74, 0xe4_9b_69_c1, 0xef_be_47_86, 0x0f_c1_9d_c6, 0x24_0c_a1_cc,
  0x2d_e9_2c_6f, 0x4a_74_84_aa, 0x5c_b0_a9_dc, 0x76_f9_88_da, 0x98_3e_51_52,
  0xa8_31_c6_6d, 0xb0_03_27_c8, 0xbf_59_7f_c7, 0xc6_e0_0b_f3, 0xd5_a7_91_47,
  0x06_ca_63_51, 0x14_29_29_67, 0x27_b7_0a_85, 0x2e_1b_21_38, 0x4d_2c_6d_fc,
  0x53_38_0d_13, 0x65_0a_73_54, 0x76_6a_0a_bb, 0x81_c2_c9_2e, 0x92_72_2c_85,
  0xa2_bf_e8_a1, 0xa8_1a_66_4b, 0xc2_4b_8b_70, 0xc7_6c_51_a3, 0xd1_92_e8_19,
  0xd6_99_06_24, 0xf4_0e_35_85, 0x10_6a_a0_70, 0x19_a4_c1_16, 0x1e_37_6c_08,
  0x27_48_77_4c, 0x34_b0_bc_b5, 0x39_1c_0c_b3, 0x4e_d8_aa_4a, 0x5b_9c_ca_4f,
  0x68_2e_6f_f3, 0x74_8f_82_ee, 0x78_a5_63_6f, 0x84_c8_78_14, 0x8c_c7_02_08,
  0x90_be_ff_fa, 0xa4_50_6c_eb, 0xbe_f9_a3_f7, 0xc6_71_78_f2,
]);

function sha256HexSync(data: Uint8Array): string {
  const bitLen = data.byteLength * 8;
  const paddedLen = (((data.byteLength + 9 + 63) >> 6) << 6) | 0;
  const buf = new Uint8Array(paddedLen);
  buf.set(data, 0);
  buf[data.byteLength] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x1_00_00_00_00), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a_09_e6_67;
  let h1 = 0xbb_67_ae_85;
  let h2 = 0x3c_6e_f3_72;
  let h3 = 0xa5_4f_f5_3a;
  let h4 = 0x51_0e_52_7f;
  let h5 = 0x9b_05_68_8c;
  let h6 = 0x1f_83_d9_ab;
  let h7 = 0x5b_e0_cd_19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const s0 =
        ((w15 >>> 7) | (w15 << 25)) ^
        ((w15 >>> 18) | (w15 << 14)) ^
        (w15 >>> 3);
      const s1 =
        ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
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

function ancestorsUpTo(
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

function isDescendantOrEqual(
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

function computeActiveRootIndex(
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

function computeActiveCounts(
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

function resolveSingleNode(
  nodeIndex: number,
  activeCounts: ReadonlyMap<number, number>,
  internalNodes: ReadonlyMap<number, RatchetInternalNode>
): number {
  let cur = nodeIndex;
  while (true) {
    if (isLeafNodeIndex(cur)) return cur;
    if (internalNodes.has(cur)) return cur;
    const left = leftChild(cur);
    const right = rightChild(cur);
    if ((activeCounts.get(left) ?? 0) > 0) {
      cur = left;
    } else if ((activeCounts.get(right) ?? 0) > 0) {
      cur = right;
    } else {
      throw new Error(`Empty subtree encountered at node ${cur}`);
    }
  }
}

const emptySubtreeHashPromises = new Map<number, Promise<string>>();

function getEmptySubtreeHash(level: number): Promise<string> {
  const cached = emptySubtreeHashPromises.get(level);
  if (cached) return cached;
  const p = sha256HexFields([DOMAIN_EMPTY_HASH, String(level)]);
  emptySubtreeHashPromises.set(level, p);
  return p;
}

async function computeMerkleTreeHash(
  capacity: number,
  leavesByIndex: ReadonlyMap<number, RatchetEpochMember>,
  internalNodes: ReadonlyMap<number, RatchetInternalNode>,
  activeCounts: ReadonlyMap<number, number>,
  cache?: Map<string, string>,
  currentEpochIdForSelfTag: string | null = null
): Promise<string> {
  const hashSubtree = async (nodeIndex: number): Promise<string> => {
    const level = nodeLevel(nodeIndex);
    if ((activeCounts.get(nodeIndex) ?? 0) === 0) {
      return getEmptySubtreeHash(level);
    }

    if (level === 0) {
      const leaf = leavesByIndex.get(nodeToLeafIndex(nodeIndex));
      if (!leaf) return getEmptySubtreeHash(0);
      const leafKey = `L:${leaf.leafIndex}:${leaf.deviceId}:${leaf.role}:${leaf.signingPublicKey}:${leaf.agreementPublicKey}`;
      const hit = cache?.get(leafKey);
      if (hit !== undefined) return hit;
      const digest = await sha256HexFields([
        DOMAIN_LEAF_HASH,
        String(nodeIndex),
        leaf.deviceId,
        leaf.role,
        leaf.agreementPublicKey,
        leaf.signingPublicKey,
      ]);
      cache?.set(leafKey, digest);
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
      cache &&
      internal !== undefined &&
      epochTag !== 'self' &&
      epochTag !== '' &&
      epochTag !== 'pending'
    ) {
      const intactKey = `S:${capacity}:${nodeIndex}:${epochTag}:${internal.publicKey}:${internal.setterDeviceId}`;
      const intactHit = cache.get(intactKey);
      if (intactHit !== undefined) return intactHit;
    }

    const [lHash, rHash] = await Promise.all([
      hashSubtree(leftChild(nodeIndex)),
      hashSubtree(rightChild(nodeIndex)),
    ]);

    const nodeKey = `N:${nodeIndex}:${epochTag}:${internal?.publicKey ?? ''}:${internal?.setterDeviceId ?? ''}:${lHash}:${rHash}`;
    const hit = cache?.get(nodeKey);
    if (hit !== undefined) {
      if (
        cache &&
        internal !== undefined &&
        epochTag !== 'self' &&
        epochTag !== '' &&
        epochTag !== 'pending'
      ) {
        cache.set(
          `S:${capacity}:${nodeIndex}:${epochTag}:${internal.publicKey}:${internal.setterDeviceId}`,
          hit
        );
      }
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
    cache?.set(nodeKey, computed);
    if (
      cache &&
      internal !== undefined &&
      epochTag !== 'self' &&
      epochTag !== '' &&
      epochTag !== 'pending'
    ) {
      cache.set(
        `S:${capacity}:${nodeIndex}:${epochTag}:${internal.publicKey}:${internal.setterDeviceId}`,
        computed
      );
    }
    return computed;
  };

  return hashSubtree(rootNodeIndex(capacity));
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
  const [ephemeral, targetPub] = await Promise.all([
    subtle.generateKey('X25519', true, ['deriveBits']),
    subtle.importKey(
      'raw',
      fromBase64Url(targetPublicKeyB64),
      { name: 'X25519' },
      false,
      []
    ),
  ]);
  const [ephPubRawBuf, sharedBitsBuf] = await Promise.all([
    subtle.exportKey('raw', ephemeral.publicKey),
    subtle.deriveBits(
      { name: 'X25519', public: targetPub },
      ephemeral.privateKey,
      256
    ),
  ]);
  const ephPubRaw = new Uint8Array(ephPubRawBuf);
  const sharedBits = new Uint8Array(sharedBitsBuf);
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

function computeChangedLeaves(
  parentTrees: readonly ReconstructedRatchetTree[],
  nextLeavesByIndex: ReadonlyMap<number, RatchetEpochMember>,
  senderLeafIndex: number
): Set<number> {
  const dirty = new Set<number>([senderLeafIndex]);
  if (parentTrees.length === 0) {
    for (const idx of nextLeavesByIndex.keys()) dirty.add(idx);
    return dirty;
  }
  const allIndices = new Set<number>(nextLeavesByIndex.keys());
  for (const pt of parentTrees) {
    for (const idx of pt.leavesByIndex.keys()) allIndices.add(idx);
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
            prev.agreementPublicKey !== next.agreementPublicKey ||
            prev.signingPublicKey !== next.signingPublicKey))
      ) {
        dirty.add(idx);
        break;
      }
    }
  }
  return dirty;
}

function mergeBaseInternalNodes(
  parentTrees: readonly ReconstructedRatchetTree[],
  capacity: number,
  leavesByIndex: ReadonlyMap<number, RatchetEpochMember>,
  revokedSet: ReadonlySet<string>,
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
      if (allAgree) {
        baseNodes.set(idx, node);
      }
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
    if (revokedSet.has(node.setterDeviceId)) {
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
    const leftCount = activeCounts.get(leftChild(idx)) ?? 0;
    const rightCount = activeCounts.get(rightChild(idx)) ?? 0;
    if (leftCount === 0 || rightCount === 0) {
      baseNodes.delete(idx);
    }
  }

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

  for (const idx of dirtyInternalNodes) {
    baseNodes.delete(idx);
  }

  return { baseNodes, dirtyInternalNodes };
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
    parentEpochIds,
    parentTrees,
    revokedOrExcludedDeviceIds,
    signerDeviceId,
    spaceId,
  } = params;
  if (members.length === 0) {
    throw new Error('Cannot build ratchet tree update with zero members');
  }

  const leavesByIndex = new Map<number, RatchetEpochMember>();
  const leavesByDeviceId = new Map<string, RatchetEpochMember>();
  let maxLeaf = 0;
  for (const m of members) {
    leavesByIndex.set(m.leafIndex, m);
    leavesByDeviceId.set(m.deviceId, m);
    if (m.leafIndex > maxLeaf) maxLeaf = m.leafIndex;
  }

  let capacity = nextPowerOfTwo(Math.max(1, maxLeaf + 1));
  for (const { capacity: parentCapacity } of parentTrees) {
    if (parentCapacity > capacity) capacity = parentCapacity;
  }

  const signer = leavesByDeviceId.get(signerDeviceId);
  if (!signer) {
    throw new Error(
      `Signer "${signerDeviceId}" is not in the epoch member set`
    );
  }

  const activeLeafIndices = [...leavesByIndex.keys()].sort((a, b) => a - b);
  const activeRootIndex = computeActiveRootIndex(activeLeafIndices, capacity);
  const activeCounts = computeActiveCounts(leavesByIndex, capacity);
  const parentPrefix = parentEpochIds.slice().sort().join(',');

  if (activeLeafIndices.length === 1) {
    const rootSecret = new Uint8Array(new ArrayBuffer(32));
    globalThis.crypto.getRandomValues(rootSecret);
    const emptyInternal = new Map<number, RatchetInternalNode>();
    const aad = `${spaceId}|${docId}|${depth}|${parentPrefix}|sender|${activeRootIndex}|leaf`;
    const [senderWrap, treeHash, epochKey] = await Promise.all([
      wrapSecretToPublicKey(
        rootSecret,
        signer.agreementPublicKey,
        leafToNodeIndex(signer.leafIndex),
        'leaf',
        aad
      ),
      computeMerkleTreeHash(
        capacity,
        leavesByIndex,
        emptyInternal,
        activeCounts,
        hashCache
      ),
      deriveEpochCryptoKey(rootSecret, spaceId, docId, depth),
    ]);
    const pathNodeSecrets = new Map<number, Uint8Array>([
      [activeRootIndex, rootSecret],
    ]);
    const update: RatchetTreeUpdatePayload = {
      activeRootIndex,
      capacity,
      path: [],
      senderLeafIndex: signer.leafIndex,
      senderWrap,
      treeHash,
    };
    const tree: ReconstructedRatchetTree = {
      activeRootIndex,
      capacity,
      internalNodes: emptyInternal,
      leavesByDeviceId,
      leavesByIndex,
      treeHash,
    };
    return { epochKey, pathNodeSecrets, tree, update };
  }

  const dirtyLeaves = computeChangedLeaves(
    parentTrees,
    leavesByIndex,
    signer.leafIndex
  );
  const revokedSet = new Set(revokedOrExcludedDeviceIds);
  const { baseNodes, dirtyInternalNodes } = mergeBaseInternalNodes(
    parentTrees,
    capacity,
    leavesByIndex,
    revokedSet,
    dirtyLeaves,
    activeRootIndex,
    activeCounts
  );

  const nodesToUpdate = [...dirtyInternalNodes]
    .filter(
      (idx) =>
        isDescendantOrEqual(idx, activeRootIndex, capacity) &&
        (activeCounts.get(leftChild(idx)) ?? 0) > 0 &&
        (activeCounts.get(rightChild(idx)) ?? 0) > 0
    )
    .sort((a, b) => {
      const la = nodeLevel(a);
      const lb = nodeLevel(b);
      return la !== lb ? la - lb : a - b;
    });

  const workingNodes = new Map<number, RatchetInternalNode>(baseNodes);
  const pathNodeSecrets = new Map<number, Uint8Array>();
  const createdInThisEpoch = new Set<number>();
  const pathEntries: RatchetPathEntry[] = [];

  for (const u of nodesToUpdate) {
    const tL = resolveSingleNode(leftChild(u), activeCounts, workingNodes);
    const tR = resolveSingleNode(rightChild(u), activeCounts, workingNodes);

    let secret: Uint8Array;
    let derivedFromChild: number | undefined;
    const wrapTargets: number[] = [];

    const secretL = createdInThisEpoch.has(tL)
      ? pathNodeSecrets.get(tL)
      : undefined;
    const secretR = createdInThisEpoch.has(tR)
      ? pathNodeSecrets.get(tR)
      : undefined;

    if (secretL) {
      derivedFromChild = tL;
      secret = await deriveParentSecret(secretL, u, spaceId, docId);
      wrapTargets.push(tR);
    } else if (secretR) {
      derivedFromChild = tR;
      secret = await deriveParentSecret(secretR, u, spaceId, docId);
      wrapTargets.push(tL);
    } else {
      const rand = new Uint8Array(new ArrayBuffer(32));
      globalThis.crypto.getRandomValues(rand);
      secret = rand;
      wrapTargets.push(tL, tR);
    }

    const [kp, secretCommit] = await Promise.all([
      deriveX25519KeyPairFromSecret(secret),
      commitNodeSecret(u, secret),
    ]);

    const ciphertexts = await Promise.all(
      wrapTargets.map((targetIdx) => {
        let targetPubKey: string;
        let targetEpochId: string;
        if (isLeafNodeIndex(targetIdx)) {
          const leafMember = leavesByIndex.get(nodeToLeafIndex(targetIdx));
          if (!leafMember) {
            throw new Error(`Missing leaf member at node ${targetIdx}`);
          }
          targetPubKey = leafMember.agreementPublicKey;
          targetEpochId = 'leaf';
        } else {
          const intNode = workingNodes.get(targetIdx);
          if (!intNode) {
            throw new Error(`Missing internal node at ${targetIdx}`);
          }
          targetPubKey = intNode.publicKey;
          targetEpochId = createdInThisEpoch.has(targetIdx)
            ? 'self'
            : intNode.epochId;
        }
        const aad = `${spaceId}|${docId}|${depth}|${parentPrefix}|${u}|${targetIdx}|${targetEpochId}`;
        return wrapSecretToPublicKey(
          secret,
          targetPubKey,
          targetIdx,
          targetEpochId,
          aad
        );
      })
    );
    ciphertexts.sort((a, b) => a.targetNodeIndex - b.targetNodeIndex);

    pathNodeSecrets.set(u, secret);
    createdInThisEpoch.add(u);
    workingNodes.set(u, {
      epochId: 'self',
      publicKey: kp.publicKeyRaw,
      setterDeviceId: signerDeviceId,
    });
    pathEntries.push({
      ciphertexts,
      ...(derivedFromChild !== undefined ? { derivedFromChild } : {}),
      nodeIndex: u,
      publicKey: kp.publicKeyRaw,
      secretCommit,
    });
  }

  const rootSecret = pathNodeSecrets.get(activeRootIndex);
  if (!rootSecret) {
    throw new Error(
      'Active root secret was not produced during ratchet update'
    );
  }

  const [treeHash, epochKey] = await Promise.all([
    computeMerkleTreeHash(
      capacity,
      leavesByIndex,
      workingNodes,
      activeCounts,
      hashCache
    ),
    deriveEpochCryptoKey(rootSecret, spaceId, docId, depth),
  ]);

  if (epochId) {
    for (const entry of pathEntries) {
      workingNodes.set(entry.nodeIndex, {
        epochId,
        publicKey: entry.publicKey,
        setterDeviceId: signerDeviceId,
      });
      const sec = pathNodeSecrets.get(entry.nodeIndex);
      if (outNodeSecrets && sec) {
        outNodeSecrets.set(`${entry.nodeIndex}:${epochId}`, sec);
      }
    }
  }

  const update: RatchetTreeUpdatePayload = {
    activeRootIndex,
    capacity,
    path: pathEntries,
    senderLeafIndex: signer.leafIndex,
    treeHash,
  };
  const tree: ReconstructedRatchetTree = {
    activeRootIndex,
    capacity,
    internalNodes: workingNodes,
    leavesByDeviceId,
    leavesByIndex,
    treeHash,
  };
  return { epochKey, pathNodeSecrets, tree, update };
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

  const leavesByIndex = new Map<number, RatchetEpochMember>();
  const leavesByDeviceId = new Map<string, RatchetEpochMember>();
  let maxLeaf = 0;
  for (const m of members) {
    if (m.leafIndex < 0 || m.leafIndex >= update.capacity) {
      return {
        message: `Member "${m.deviceId}" leafIndex ${m.leafIndex} out of bounds for capacity ${update.capacity}`,
        ok: false,
      };
    }
    leavesByIndex.set(m.leafIndex, m);
    leavesByDeviceId.set(m.deviceId, m);
    if (m.leafIndex > maxLeaf) maxLeaf = m.leafIndex;
  }

  let expectedCapacity = nextPowerOfTwo(Math.max(1, maxLeaf + 1));
  for (const pt of parentTrees) {
    if (pt.capacity > expectedCapacity) expectedCapacity = pt.capacity;
  }
  if (update.capacity !== expectedCapacity) {
    return {
      message: `Capacity ${update.capacity} does not match expected ${expectedCapacity}`,
      ok: false,
    };
  }

  const senderMember = leavesByDeviceId.get(epoch.signerDeviceId);
  if (!senderMember) {
    return {
      message: `Epoch signer "${epoch.signerDeviceId}" is not an active member`,
      ok: false,
    };
  }
  if (update.senderLeafIndex !== senderMember.leafIndex) {
    return {
      message: `senderLeafIndex ${update.senderLeafIndex} does not match signer leaf ${senderMember.leafIndex}`,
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
      message: `activeRootIndex ${update.activeRootIndex} does not match expected ${expectedActiveRoot}`,
      ok: false,
    };
  }

  const activeCounts = computeActiveCounts(leavesByIndex, expectedCapacity);

  if (activeLeafIndices.length === 1) {
    if (update.path.length !== 0 || !update.senderWrap) {
      return {
        message: 'Singleton ratchet tree must have empty path and senderWrap',
        ok: false,
      };
    }
    const emptyInternal = new Map<number, RatchetInternalNode>();
    const computedHash = await computeMerkleTreeHash(
      expectedCapacity,
      leavesByIndex,
      emptyInternal,
      activeCounts,
      hashCache
    );
    if (computedHash !== update.treeHash) {
      return {
        message: `Ratchet treeHash mismatch: expected ${update.treeHash}, got ${computedHash}`,
        ok: false,
      };
    }
    return {
      ok: true,
      tree: {
        activeRootIndex: expectedActiveRoot,
        capacity: expectedCapacity,
        internalNodes: emptyInternal,
        leavesByDeviceId,
        leavesByIndex,
        treeHash: computedHash,
      },
    };
  }

  const dirtyLeaves = computeChangedLeaves(
    parentTrees,
    leavesByIndex,
    senderMember.leafIndex
  );
  const { baseNodes, dirtyInternalNodes } = mergeBaseInternalNodes(
    parentTrees,
    expectedCapacity,
    leavesByIndex,
    new Set(revokedOrExcludedDeviceIds),
    dirtyLeaves,
    expectedActiveRoot,
    activeCounts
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
  const seenNodes = new Set<number>();
  for (const entry of update.path) {
    if (
      !Number.isSafeInteger(entry.nodeIndex) ||
      entry.nodeIndex < 0 ||
      entry.nodeIndex >= 2 * expectedCapacity - 1 ||
      isLeafNodeIndex(entry.nodeIndex)
    ) {
      return {
        message: `Invalid internal nodeIndex ${entry.nodeIndex} in ratchet path`,
        ok: false,
      };
    }
    if (!requiredNodes.has(entry.nodeIndex) || seenNodes.has(entry.nodeIndex)) {
      return {
        message: `Unexpected or duplicate path node ${entry.nodeIndex}`,
        ok: false,
      };
    }
    seenNodes.add(entry.nodeIndex);
    workingNodes.set(entry.nodeIndex, {
      epochId: 'self',
      publicKey: entry.publicKey,
      setterDeviceId: epoch.signerDeviceId,
    });
  }

  if (seenNodes.size !== requiredNodes.size) {
    return {
      message: `Path updated ${seenNodes.size} nodes, expected ${requiredNodes.size}`,
      ok: false,
    };
  }

  const computedHash = await computeMerkleTreeHash(
    expectedCapacity,
    leavesByIndex,
    workingNodes,
    activeCounts,
    hashCache
  );
  if (computedHash !== update.treeHash) {
    return {
      message: `Ratchet treeHash mismatch: expected ${update.treeHash}, got ${computedHash}`,
      ok: false,
    };
  }

  for (const entry of update.path) {
    workingNodes.set(entry.nodeIndex, {
      epochId: epoch.epochId,
      publicKey: entry.publicKey,
      setterDeviceId: epoch.signerDeviceId,
    });
  }

  return {
    ok: true,
    tree: {
      activeRootIndex: expectedActiveRoot,
      capacity: expectedCapacity,
      internalNodes: workingNodes,
      leavesByDeviceId,
      leavesByIndex,
      treeHash: computedHash,
    },
  };
}

function lookupPriorSecret(
  priorNodeSecrets: ReadonlyMap<string, Uint8Array> | undefined,
  nodeIndex: number,
  epochId: string
): Uint8Array | undefined {
  if (!priorNodeSecrets) return undefined;
  return (
    priorNodeSecrets.get(`${nodeIndex}:${epochId}`) ??
    priorNodeSecrets.get(`${epochId}:${nodeIndex}`)
  );
}

/**
 * Unwraps the epoch CryptoKey for an active member device.
 * Fails closed for revoked or non-member devices even if they retained prior key material.
 */
export async function unwrapRatchetEpochKey(params: {
  readonly agreementPrivateKey: CryptoKey;
  readonly deviceId: string;
  readonly epoch: RatchetEpochLike;
  readonly epochsById?: ReadonlyMap<string, RatchetEpochLike>;
  readonly outNodeSecrets?: Map<string, Uint8Array>;
  readonly priorNodeSecrets?: ReadonlyMap<string, Uint8Array>;
  readonly tree: ReconstructedRatchetTree;
  readonly treesByEpochId?: ReadonlyMap<string, ReconstructedRatchetTree>;
}): Promise<CryptoKey> {
  const {
    agreementPrivateKey,
    deviceId,
    epoch,
    epochsById,
    outNodeSecrets,
    priorNodeSecrets,
    tree,
    treesByEpochId,
  } = params;

  const targetMember = tree.leavesByDeviceId.get(deviceId);
  if (!targetMember) {
    throw new Error(
      `Device "${deviceId}" is not an active member of epoch ${epoch.epochId}`
    );
  }

  const recordNodeSecret = (
    epochId: string,
    nodeIndex: number,
    secret: Uint8Array
  ) => {
    if (outNodeSecrets) {
      outNodeSecrets.set(`${nodeIndex}:${epochId}`, secret);
    }
  };

  const unwrapNodeSecretInEpoch = async (
    curEpoch: RatchetEpochLike,
    curTree: ReconstructedRatchetTree,
    stopAtNodeIndex: number
  ): Promise<Uint8Array<ArrayBuffer>> => {
    const member = curTree.leavesByDeviceId.get(deviceId);
    if (!member) {
      throw new Error(
        `Device "${deviceId}" is not an active member of epoch ${curEpoch.epochId}`
      );
    }
    const { tree: update } = curEpoch;
    const parentPrefix = curEpoch.parentEpochIds.slice().sort().join(',');
    const myLeafNode = leafToNodeIndex(member.leafIndex);

    if (update.path.length === 0) {
      if (member.leafIndex !== update.senderLeafIndex || !update.senderWrap) {
        throw new Error(`No senderWrap available for device "${deviceId}"`);
      }
      const aad = `${curEpoch.spaceId}|${curEpoch.docId}|${curEpoch.depth}|${parentPrefix}|sender|${update.activeRootIndex}|leaf`;
      return unwrapSecretWithPrivateKey(
        update.senderWrap,
        agreementPrivateKey,
        aad
      );
    }

    const entryByNode = new Map<number, RatchetPathEntry>();
    for (const entry of update.path) {
      entryByNode.set(entry.nodeIndex, entry);
    }

    const pathNodes = [
      myLeafNode,
      ...ancestorsUpTo(myLeafNode, stopAtNodeIndex, update.capacity),
    ];
    let lowestPos = -1;
    for (let i = 1; i < pathNodes.length; i += 1) {
      if (entryByNode.has(pathNodes[i])) {
        lowestPos = i;
        break;
      }
    }
    if (lowestPos < 0) {
      throw new Error(
        `No valid ratchet wrap found for device "${deviceId}" in epoch ${curEpoch.epochId}`
      );
    }

    const lowestEntry = entryByNode.get(pathNodes[lowestPos]);
    if (!lowestEntry) {
      throw new Error(
        `No valid ratchet wrap found for device "${deviceId}" in epoch ${curEpoch.epochId}`
      );
    }

    const belowSet = new Set(pathNodes.slice(0, lowestPos));
    const entryCt = lowestEntry.ciphertexts.find((ct) =>
      belowSet.has(ct.targetNodeIndex)
    );
    if (!entryCt) {
      throw new Error(
        `No valid ratchet wrap found for device "${deviceId}" in epoch ${curEpoch.epochId}`
      );
    }

    let recipientPrivKey: CryptoKey;
    if (entryCt.targetNodeEpochId === 'leaf') {
      if (entryCt.targetNodeIndex !== myLeafNode) {
        throw new Error(
          `No valid ratchet wrap found for device "${deviceId}" in epoch ${curEpoch.epochId}`
        );
      }
      recipientPrivKey = agreementPrivateKey;
    } else {
      let priorKey =
        lookupPriorSecret(
          outNodeSecrets,
          entryCt.targetNodeIndex,
          entryCt.targetNodeEpochId
        ) ??
        lookupPriorSecret(
          priorNodeSecrets,
          entryCt.targetNodeIndex,
          entryCt.targetNodeEpochId
        );

      if (!priorKey && epochsById) {
        const ancestorEpoch = epochsById.get(entryCt.targetNodeEpochId);
        const ancestorTree = treesByEpochId?.get(entryCt.targetNodeEpochId);
        if (ancestorEpoch && ancestorTree) {
          priorKey = await unwrapNodeSecretInEpoch(
            ancestorEpoch,
            ancestorTree,
            entryCt.targetNodeIndex
          );
          recordNodeSecret(
            ancestorEpoch.epochId,
            entryCt.targetNodeIndex,
            priorKey
          );
        }
      }

      if (!priorKey) {
        throw new Error(
          `No valid ratchet wrap found for device "${deviceId}" in epoch ${curEpoch.epochId}`
        );
      }
      const kp = await deriveX25519KeyPairFromSecret(priorKey);
      recipientPrivKey = kp.privateKey;
    }

    const lowestAad = `${curEpoch.spaceId}|${curEpoch.docId}|${curEpoch.depth}|${parentPrefix}|${lowestEntry.nodeIndex}|${entryCt.targetNodeIndex}|${entryCt.targetNodeEpochId}`;
    let curSecret = await unwrapSecretWithPrivateKey(
      entryCt,
      recipientPrivKey,
      lowestAad
    );
    const lowestCommit = await commitNodeSecret(
      lowestEntry.nodeIndex,
      curSecret
    );
    if (lowestCommit !== lowestEntry.secretCommit) {
      throw new Error('Ratchet node secretCommit verification failed');
    }
    recordNodeSecret(curEpoch.epochId, lowestEntry.nodeIndex, curSecret);

    let curNodeIdx = lowestEntry.nodeIndex;
    for (let i = lowestPos + 1; i < pathNodes.length; i += 1) {
      const nodeIdx = pathNodes[i];
      const entry = entryByNode.get(nodeIdx);
      if (!entry) continue;

      if (entry.derivedFromChild === curNodeIdx) {
        curSecret = await deriveParentSecret(
          curSecret,
          nodeIdx,
          curEpoch.spaceId,
          curEpoch.docId
        );
      } else {
        const selfCt = entry.ciphertexts.find(
          (ct) =>
            ct.targetNodeIndex === curNodeIdx && ct.targetNodeEpochId === 'self'
        );
        if (!selfCt) {
          throw new Error(
            `Missing self ratchet wrap for node ${curNodeIdx} -> ${nodeIdx}`
          );
        }
        const curKp = await deriveX25519KeyPairFromSecret(curSecret);
        const selfAad = `${curEpoch.spaceId}|${curEpoch.docId}|${curEpoch.depth}|${parentPrefix}|${nodeIdx}|${curNodeIdx}|self`;
        curSecret = await unwrapSecretWithPrivateKey(
          selfCt,
          curKp.privateKey,
          selfAad
        );
      }

      const commit = await commitNodeSecret(nodeIdx, curSecret);
      if (commit !== entry.secretCommit) {
        throw new Error(
          'Derived ratchet parent secretCommit verification failed'
        );
      }
      recordNodeSecret(curEpoch.epochId, nodeIdx, curSecret);
      curNodeIdx = nodeIdx;
    }

    return curSecret;
  };

  const rootSecret = await unwrapNodeSecretInEpoch(
    epoch,
    tree,
    epoch.tree.activeRootIndex
  );
  return deriveEpochCryptoKey(
    rootSecret,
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

/**
 * Deterministic Causal Authority DAG Resolver for offline/concurrent multi-admin E2EE groups.
 *
 * Guarantees:
 * - Permutation invariance across arbitrary DAG delivery orderings
 * - Unilateral revocation OR admin-role downgrade excludes compromised admin's concurrent branch
 * - Mutual admin revocation & N-admin cycles use ungrindable SHA-256 pre-fork seniority so >= 1 admin survives
 * - Merge associativity: merge(merge(E1, E2), E3) === merge(E1, merge(E2, E3))
 * - Transitive exclusion of compromised-admin accomplices
 * - Causal revoke -> re-add -> revoke chains respect causal dominance without false poisoning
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
  const genesis = ordered[0];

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
  const isConcurrent = (aId: string, bId: string): boolean =>
    aId !== bId && !isAncestor(aId, bId) && !isAncestor(bId, aId);

  const memberAddEpochsByDevice = new Map<string, RatchetEpochLike[]>();
  const adminGrantEpochsByDevice = new Map<string, RatchetEpochLike[]>();
  const adminRemovalsByEpoch = new Map<string, Set<string>>();

  for (const ep of ordered) {
    const removed = new Set<string>();
    for (const op of ep.ops) {
      if (op.kind === 'add') {
        const adds = memberAddEpochsByDevice.get(op.member.deviceId) ?? [];
        adds.push(ep);
        memberAddEpochsByDevice.set(op.member.deviceId, adds);
        if (op.member.role === 'admin') {
          const grants = adminGrantEpochsByDevice.get(op.member.deviceId) ?? [];
          grants.push(ep);
          adminGrantEpochsByDevice.set(op.member.deviceId, grants);
        }
      } else if (op.kind === 'set-role') {
        if (op.role === 'admin') {
          const grants = adminGrantEpochsByDevice.get(op.deviceId) ?? [];
          grants.push(ep);
          adminGrantEpochsByDevice.set(op.deviceId, grants);
        } else {
          removed.add(op.deviceId);
        }
      } else if (op.kind === 'revoke') {
        removed.add(op.deviceId);
      }
    }
    adminRemovalsByEpoch.set(ep.epochId, removed);
  }

  const seniorityCache = new Map<string, AdminSeniorityRank>();
  const getSeniorityForGrant = (
    grantEpoch: RatchetEpochLike,
    deviceId: string
  ): AdminSeniorityRank => {
    const key = `${grantEpoch.epochId}:${deviceId}`;
    const existing = seniorityCache.get(key);
    if (existing) return existing;
    const isFounder =
      grantEpoch.depth === 0 && deviceId === genesis.signerDeviceId ? 0 : 1;
    const tieHash = sha256HexSync(
      encodeInjectiveFields([
        DOMAIN_SENIORITY,
        genesis.epochId,
        grantEpoch.epochId,
        deviceId,
      ])
    );
    const rank: AdminSeniorityRank = {
      deviceId,
      grantDepth: grantEpoch.depth,
      isFounder,
      tieHash,
    };
    seniorityCache.set(key, rank);
    return rank;
  };

  // Compute each epoch's causal signer grants, key-adds, and ungrindable pre-fork seniority
  // excluding any pre-revocation grants prior to the signer's maximal causal add epoch.
  const signerSeniorityByEpoch = new Map<string, AdminSeniorityRank>();
  const signerGrantEpochsByEpoch = new Map<string, readonly string[]>();
  const signerKeyAddEpochsByEpoch = new Map<string, readonly string[]>();

  for (const ep of ordered) {
    if (ep.depth === 0) {
      signerSeniorityByEpoch.set(
        ep.epochId,
        getSeniorityForGrant(ep, ep.signerDeviceId)
      );
      signerGrantEpochsByEpoch.set(ep.epochId, [ep.epochId]);
      signerKeyAddEpochsByEpoch.set(ep.epochId, [ep.epochId]);
      continue;
    }

    const anc = ancestors.get(ep.epochId) ?? new Set<string>();
    const ancAdds = (
      memberAddEpochsByDevice.get(ep.signerDeviceId) ?? []
    ).filter((a) => anc.has(a.epochId));
    const maximalAddIds = ancAdds
      .filter(
        (a) =>
          !ancAdds.some(
            (other) =>
              other.epochId !== a.epochId &&
              isAncestor(a.epochId, other.epochId)
          )
      )
      .map((a) => a.epochId);
    signerKeyAddEpochsByEpoch.set(ep.epochId, maximalAddIds);

    const activeGrants = (
      adminGrantEpochsByDevice.get(ep.signerDeviceId) ?? []
    ).filter((g) => {
      if (!anc.has(g.epochId)) return false;
      const afterMaxAdd = maximalAddIds.some(
        (addId) => addId === g.epochId || isAncestor(addId, g.epochId)
      );
      if (!afterMaxAdd) return false;
      // Grant must not be causally superseded by a revocation/downgrade in ep's own past
      for (const midId of anc) {
        if (
          isAncestor(g.epochId, midId) &&
          adminRemovalsByEpoch.get(midId)?.has(ep.signerDeviceId)
        ) {
          return false;
        }
      }
      return true;
    });

    signerGrantEpochsByEpoch.set(
      ep.epochId,
      activeGrants.map((g) => g.epochId)
    );

    let best: AdminSeniorityRank | null = null;
    for (const g of activeGrants) {
      const rank = getSeniorityForGrant(g, ep.signerDeviceId);
      if (!best || compareSeniorityRanks(rank, best) < 0) {
        best = rank;
      }
    }
    signerSeniorityByEpoch.set(
      ep.epochId,
      best ?? {
        deviceId: ep.signerDeviceId,
        grantDepth: Number.MAX_SAFE_INTEGER,
        isFounder: 1,
        tieHash: 'f'.repeat(64),
      }
    );
  }

  // Strictly concurrent attack graph: E1 -> E2 iff E1 || E2 and E1 revokes or downgrades E2.signerDeviceId
  const attacks = new Map<string, Set<string>>();
  const attackedBy = new Map<string, Set<string>>();
  for (const e of ordered) {
    attacks.set(e.epochId, new Set());
    attackedBy.set(e.epochId, new Set());
  }
  for (const e1 of ordered) {
    const removed = adminRemovalsByEpoch.get(e1.epochId);
    if (!removed || removed.size === 0) continue;
    for (const e2 of ordered) {
      if (!isConcurrent(e1.epochId, e2.epochId)) continue;
      if (removed.has(e2.signerDeviceId)) {
        attacks.get(e1.epochId)?.add(e2.epochId);
        attackedBy.get(e2.epochId)?.add(e1.epochId);
      }
    }
  }

  const remaining = new Set<string>(ordered.map((e) => e.epochId));
  const excludedEpochIds = new Set<string>();
  const defeatedRevocations = new Map<string, Set<string>>();
  const conflicts: RatchetConflictResolution[] = [];

  const isLeafRotationOnly = (ep: RatchetEpochLike): boolean =>
    ep.ops.length > 0 &&
    ep.ops.every(
      (op) => op.kind === 'rotate-leaf-key' && op.deviceId === ep.signerDeviceId
    );

  const isGroundedEpoch = (id: string): boolean => {
    const ep = reachable.get(id);
    if (!ep) return false;
    if (ep.depth === 0) return true;
    const keyAdds = signerKeyAddEpochsByEpoch.get(id) ?? [];
    const hasAcceptedKeyAdd = keyAdds.some(
      (kid) => !remaining.has(kid) && !excludedEpochIds.has(kid)
    );
    if (!hasAcceptedKeyAdd) return false;
    if (isLeafRotationOnly(ep)) return true;
    const grants = signerGrantEpochsByEpoch.get(id) ?? [];
    return grants.some(
      (gid) => !remaining.has(gid) && !excludedEpochIds.has(gid)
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
        const allKeyAddsExcluded =
          keyAdds.length > 0 &&
          keyAdds.every((kid) => excludedEpochIds.has(kid));
        const allGrantsExcluded =
          !isLeafRotationOnly(cand) &&
          grants.length > 0 &&
          grants.every((gid) => excludedEpochIds.has(gid));
        if (allKeyAddsExcluded || allGrantsExcluded) {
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
        const targets = [...(attacks.get(id) ?? [])].sort(compareStrings);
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

    // Break concurrent mutual-revocation / N-admin cycle using ungrindable pre-fork seniority
    let winnerId: string | null = null;
    for (const id of remaining) {
      if (!isGroundedEpoch(id)) continue;
      if (winnerId === null) {
        winnerId = id;
        continue;
      }
      const rankA = signerSeniorityByEpoch.get(id);
      const rankB = signerSeniorityByEpoch.get(winnerId);
      if (!rankA || !rankB) continue;
      const cmp = compareSeniorityRanks(rankA, rankB);
      if (cmp < 0) {
        winnerId = id;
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

    const targets = [...(attacks.get(chosenId) ?? [])].sort(compareStrings);
    for (const targetId of targets) {
      if (remaining.has(targetId)) {
        excludeEpochAndDependents(targetId, chosenId, 'mutual-admin-tiebreak');
      }
    }
  }

  // Causal-dominance replay over accepted epochs (never poisons later causal re-adds)
  const activeEpochs = ordered.filter((e) => !excludedEpochIds.has(e.epochId));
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
  const roleHistory = new Map<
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
    const ops = sortMembershipOps(ep.ops);
    for (const op of ops) {
      if (op.kind === 'add') {
        const revEpochs = activeRevokesByDevice.get(op.member.deviceId) ?? [];
        const concurrentRevoke = revEpochs.find((r) =>
          isConcurrent(r.epochId, ep.epochId)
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
          existing.role = op.member.role;
        } else {
          const leafIndex = allocateLeaf();
          memberByDevice.set(op.member.deviceId, {
            agreementPublicKey: op.member.agreementPublicKey,
            deviceId: op.member.deviceId,
            leafIndex,
            role: op.member.role,
            signingPublicKey: op.member.signingPublicKey,
          });
        }
        roleHistory.set(op.member.deviceId, [
          { epochId: ep.epochId, role: op.member.role },
        ]);
      } else if (op.kind === 'revoke') {
        if (defeated?.has(op.deviceId)) continue;
        const existing = memberByDevice.get(op.deviceId);
        if (existing) {
          usedLeaves.delete(existing.leafIndex);
          memberByDevice.delete(op.deviceId);
        }
        roleHistory.delete(op.deviceId);
        survivingRevoked.add(op.deviceId);
      } else if (op.kind === 'set-role') {
        if (defeated?.has(op.deviceId)) continue;
        const existing = memberByDevice.get(op.deviceId);
        if (!existing) continue;
        const history = roleHistory.get(op.deviceId) ?? [];
        const concurrent = history.filter((h) =>
          isConcurrent(h.epochId, ep.epochId)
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
        roleHistory.set(op.deviceId, history);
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
