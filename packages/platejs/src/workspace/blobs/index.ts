import { sha256HexSync } from '../../internal/edge-crypto';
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

/** Synchronous pure-TS FIPS 180-4 SHA-256 hex digest (64 lowercase hex chars). */
export function sha256Hex(bytes: Uint8Array): string {
  return sha256HexSync(bytes);
}

/** Creates a pure-TypeScript SHA-256 hasher supporting one-shot and streaming updates. */
export function createSha256Hasher(): Sha256Hasher {
  const chunks: Uint8Array[] = [];
  const fn = (bytes: Uint8Array): Promise<string> =>
    Promise.resolve(sha256Hex(bytes));
  const hasher: Sha256Hasher = Object.assign(fn, {
    digestHex: () => {
      if (chunks.length === 1) return sha256HexSync(chunks[0]);
      const bytes = new Uint8Array(
        chunks.reduce((size, chunk) => size + chunk.byteLength, 0)
      );
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return sha256HexSync(bytes);
    },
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
