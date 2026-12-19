/** Remote storage backend for fetching and uploading content-addressed blobs. */
export interface BlobRemote {
  readonly get: (hash: string) => Promise<Uint8Array | null>;
  readonly hasManifest?: (hash: string) => Promise<boolean>;
  readonly put: (hash: string, bytes: Uint8Array) => Promise<void>;
}

/** Result returned after storing a blob with its SHA-256 hash and URI. */
export interface BlobPutResult {
  readonly hash: string;
  readonly uri: string;
}

/** Local-first content-addressed blob store backed by optional remote storage. */
export interface BlobStore {
  readonly get: (hash: string) => Promise<Uint8Array | null>;
  readonly has: (hash: string) => Promise<boolean>;
  readonly put: (
    bytes: Uint8Array,
    meta?: Record<string, unknown>
  ) => Promise<BlobPutResult>;
  readonly read: (
    uri: string,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<Uint8Array | null>;
}

/** Incremental and one-shot SHA-256 hex hasher for binary blob payloads. */
export interface Sha256Hasher {
  (bytes: Uint8Array): Promise<string>;
  readonly digestHex: () => string;
  readonly update: (bytes: Uint8Array) => Sha256Hasher;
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

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256Chunks(chunks: readonly Uint8Array[]): string {
  let totalBytes = 0;
  for (const chunk of chunks) totalBytes += chunk.byteLength;

  const paddedLen = Math.ceil((totalBytes + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  let offset = 0;
  for (const chunk of chunks) {
    padded.set(chunk, offset);
    offset += chunk.byteLength;
  }
  padded[totalBytes] = 0x80;

  const bitLen = totalBytes * 8;
  const highBits = Math.floor(bitLen / 0x1_00_00_00_00);
  const lowBits = bitLen >>> 0;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a_09_e6_67;
  let h1 = 0xbb_67_ae_85;
  let h2 = 0x3c_6e_f3_72;
  let h3 = 0xa5_4f_f5_3a;
  let h4 = 0x51_0e_52_7f;
  let h5 = 0x9b_05_68_8c;
  let h6 = 0x1f_83_d9_ab;
  let h7 = 0x5b_e0_cd_19;

  const w = new Uint32Array(64);

  for (let pos = 0; pos < paddedLen; pos += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(pos + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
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
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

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
    .map((word) => (word >>> 0).toString(16).padStart(8, '0'))
    .join('');
}

/** Synchronous pure-TS FIPS 180-4 SHA-256 hex digest (64 lowercase hex chars). */
export function sha256Hex(bytes: Uint8Array): string {
  return sha256Chunks([bytes]);
}

/** Creates a pure-TypeScript SHA-256 hasher supporting one-shot and streaming updates. */
export function createSha256Hasher(): Sha256Hasher {
  const chunks: Uint8Array[] = [];
  const fn = (bytes: Uint8Array): Promise<string> =>
    Promise.resolve(sha256Hex(bytes));
  const hasher: Sha256Hasher = Object.assign(fn, {
    digestHex: () => sha256Chunks(chunks),
    update: (bytes: Uint8Array) => {
      chunks.push(new Uint8Array(bytes));
      return hasher;
    },
  });
  return hasher;
}

/** Creates an in-memory `BlobRemote` for tests and local development. */
export function createMemoryBlobRemote(): BlobRemote & {
  readonly hasManifest: (hash: string) => Promise<boolean>;
} {
  const store = new Map<string, Uint8Array>();
  return {
    get: (hash) => {
      const stored = store.get(hash);
      return Promise.resolve(stored ? new Uint8Array(stored) : null);
    },
    hasManifest: (hash) => Promise.resolve(store.has(hash)),
    put: (hash, bytes) => {
      store.set(hash, new Uint8Array(bytes));
      return Promise.resolve();
    },
  };
}

function stripBlobUriPrefix(uriOrHash: string): string {
  if (uriOrHash.startsWith('blob:sha256:')) {
    return uriOrHash.slice('blob:sha256:'.length);
  }
  if (uriOrHash.startsWith('blob:')) {
    return uriOrHash.slice('blob:'.length);
  }
  return uriOrHash;
}

/** Creates a digest-verified `BlobStore` with optional remote fallback. */
export function createBlobStore(options?: {
  readonly hash?: (bytes: Uint8Array) => Promise<string>;
  readonly remote?: BlobRemote;
  readonly storage?: object;
  readonly [key: string]: unknown;
}): BlobStore {
  const hashFn = options?.hash ?? createSha256Hasher();
  const local = new Map<string, Uint8Array>();
  const remote = options?.remote;
  const getByHash = async (hash: string): Promise<Uint8Array | null> => {
    const cached = local.get(hash);
    if (cached) return new Uint8Array(cached);
    if (remote) {
      const fetched = await remote.get(hash);
      if (fetched) {
        const copy = new Uint8Array(fetched);
        const actualHash = await hashFn(copy);
        if (actualHash !== hash) {
          throw new Error(
            `Blob digest mismatch: expected "${hash}", got "${actualHash}".`
          );
        }
        local.set(hash, copy);
        return new Uint8Array(copy);
      }
    }
    return null;
  };
  return {
    get: getByHash,
    has: async (hash) => {
      if (local.has(hash)) return true;
      if (!remote) return false;
      const fetched = await remote.get(hash);
      if (!fetched) return false;
      const actualHash = await hashFn(new Uint8Array(fetched));
      return actualHash === hash;
    },
    put: async (bytes) => {
      const copy = new Uint8Array(bytes);
      const hash = await hashFn(copy);
      local.set(hash, copy);
      if (remote) await remote.put(hash, new Uint8Array(copy));
      return { hash, uri: `blob:${hash}` };
    },
    read: async (uri, readOpts) => {
      if (readOpts?.signal?.aborted) {
        throw readOpts.signal.reason ?? new Error('Blob read aborted.');
      }
      return getByHash(stripBlobUriPrefix(uri));
    },
  };
}

const BLOB_URI_RE = /^blob:[0-9a-f]{64}$/u;

/** Type guard checking whether a value matches canonical `blob:<hex64>`. */
export function isBlobUri(value: unknown): value is `blob:${string}` {
  return typeof value === 'string' && BLOB_URI_RE.test(value);
}

/** Recursively collects all unique `blob:<hex64>` URIs referenced inside a document. */
export function scanDocumentBlobRefs(value: unknown): readonly string[] {
  const refs = new Set<string>();
  const walk = (node: unknown, depth: number): void => {
    if (depth > 64 || node == null) return;
    if (typeof node === 'string') {
      if (isBlobUri(node)) refs.add(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (typeof node === 'object') {
      for (const v of Object.values(node as Record<string, unknown>)) {
        walk(v, depth + 1);
      }
    }
  };
  walk(value, 0);
  return [...refs];
}

/** Creates a bound upload callback that writes files or binary payloads into a `BlobStore`. */
export function createBlobUploadHandler(
  store: BlobStore,
  _options?: Readonly<{ push?: boolean }>
): {
  (
    file: Blob | File,
    uploadOpts?: Readonly<{
      onProgress?: (progress: {
        readonly fraction: number;
        readonly loaded: number;
        readonly total: number;
      }) => void;
      signal?: AbortSignal;
    }>
  ): Promise<string>;
  (bytes: Uint8Array, meta?: Record<string, unknown>): Promise<BlobPutResult>;
} {
  const upload = async (
    input: Blob | File | Uint8Array,
    uploadOpts?: Record<string, unknown>
  ): Promise<BlobPutResult | string> => {
    if (input instanceof Uint8Array) {
      return store.put(input, uploadOpts);
    }
    const opts = (uploadOpts ?? {}) as {
      readonly onProgress?: (progress: {
        readonly fraction: number;
        readonly loaded: number;
        readonly total: number;
      }) => void;
      readonly signal?: AbortSignal;
    };
    if (opts.signal?.aborted) {
      throw opts.signal.reason ?? new Error('Blob upload aborted.');
    }
    const total = input.size;
    opts.onProgress?.({ fraction: 0, loaded: 0, total });
    const bytes = new Uint8Array(await input.arrayBuffer());
    if (opts.signal?.aborted) {
      throw opts.signal.reason ?? new Error('Blob upload aborted.');
    }
    const result = await store.put(bytes);
    opts.onProgress?.({ fraction: 1, loaded: total, total });
    return result.uri;
  };
  return upload as ReturnType<typeof createBlobUploadHandler>;
}

/** Creates a cached URL resolver and cleanup handle for blob URIs. */
export function createBlobUrlCache(
  store: BlobStore,
  options?: Readonly<{
    createUrl?: (bytes: Uint8Array, mimeType?: string) => string;
    revokeUrl?: (url: string) => void;
  }>
): Readonly<{
  clear: () => void;
  get: (uri: string, mimeType?: string) => Promise<string | null>;
  release: (uri: string) => void;
}> {
  const urls = new Map<string, string>();
  const createUrl =
    options?.createUrl ??
    ((bytes: Uint8Array, mimeType = 'application/octet-stream') => {
      let binary = '';
      for (let i = 0; i < bytes.byteLength; i += 1) {
        binary += String.fromCharCode(bytes[i]);
      }
      return `data:${mimeType};base64,${btoa(binary)}`;
    });
  return {
    clear: () => {
      for (const url of urls.values()) options?.revokeUrl?.(url);
      urls.clear();
    },
    get: async (uri, mimeType) => {
      const cached = urls.get(uri);
      if (cached) return cached;
      if (!isBlobUri(uri)) return null;
      const hash = stripBlobUriPrefix(uri);
      const bytes = await store.get(hash);
      if (!bytes) return null;
      const url = createUrl(bytes, mimeType);
      urls.set(uri, url);
      return url;
    },
    release: (uri) => {
      const url = urls.get(uri);
      if (url) {
        options?.revokeUrl?.(url);
        urls.delete(uri);
      }
    },
  };
}

/** Adapts a filesystem key-value handler into a `BlobRemote` backend. */
export function fileSystemBlobStorageAdapter(
  adapter: Readonly<{
    delete?: (hash: string) => Promise<void> | void;
    get: (hash: string) => Promise<Uint8Array | null> | Uint8Array | null;
    put: (hash: string, bytes: Uint8Array) => Promise<void> | void;
  }>
): BlobRemote {
  return {
    get: async (hash) => (await adapter.get(hash)) ?? null,
    put: async (hash, bytes) => {
      await adapter.put(hash, bytes);
    },
  };
}

/** Deletes unreferenced blob hashes from storage and returns the removed hashes. */
export async function collectWorkspaceBlobGarbage(
  referencedUris: Iterable<string>,
  storedHashes: Iterable<string>,
  remove: (hash: string) => Promise<void> | void
): Promise<readonly string[]> {
  const referenced = new Set<string>();
  for (const uri of referencedUris) {
    if (isBlobUri(uri)) referenced.add(stripBlobUriPrefix(uri));
    else referenced.add(uri);
  }
  const removed: string[] = [];
  for (const hash of storedHashes) {
    if (!referenced.has(hash)) {
      await remove(hash);
      removed.push(hash);
    }
  }
  return removed;
}

/** Uploads referenced blobs from a local `BlobStore` to a `BlobRemote`. */
export async function syncWorkspaceBlobs(
  uris: Iterable<string>,
  source: BlobStore,
  target: BlobRemote
): Promise<
  Readonly<{ missing: readonly string[]; synced: readonly string[] }>
> {
  const synced: string[] = [];
  const missing: string[] = [];
  for (const uri of uris) {
    const hash = isBlobUri(uri) ? stripBlobUriPrefix(uri) : uri;
    const bytes = await source.get(hash);
    if (!bytes) {
      missing.push(hash);
      continue;
    }
    await target.put(hash, bytes);
    synced.push(hash);
  }
  return { missing, synced };
}
