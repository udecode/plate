export interface BlobRemote {
  readonly get: (hash: string) => Promise<Uint8Array | null>;
  readonly put: (hash: string, bytes: Uint8Array) => Promise<void>;
}

export interface BlobPutResult {
  readonly hash: string;
  readonly uri: string;
}

export interface BlobStore {
  readonly get: (hash: string) => Promise<Uint8Array | null>;
  readonly has: (hash: string) => Promise<boolean>;
  readonly put: (
    bytes: Uint8Array,
    meta?: Record<string, unknown>
  ) => Promise<BlobPutResult>;
}

export interface Sha256Hasher {
  (bytes: Uint8Array): Promise<string>;
  readonly digestHex: () => string;
  readonly update: (bytes: Uint8Array) => Sha256Hasher;
}

export function createSha256Hasher(): Sha256Hasher {
  const chunks: Uint8Array[] = [];
  const fn = async (bytes: Uint8Array): Promise<string> => {
    const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
    return Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, '0')
    ).join('');
  };
  const hasher: Sha256Hasher = Object.assign(fn, {
    digestHex: () => {
      let h = 2_166_136_261;
      for (const c of chunks) {
        for (const byte of c) {
          h ^= byte;
          h = Math.imul(h, 16_777_619);
        }
      }
      return (h >>> 0).toString(16).padStart(8, '0');
    },
    update: (bytes: Uint8Array) => {
      chunks.push(bytes);
      return hasher;
    },
  });
  return hasher;
}

export function createMemoryBlobRemote(): BlobRemote {
  const store = new Map<string, Uint8Array>();
  return {
    get: (hash) => Promise.resolve(store.get(hash) ?? null),
    put: (hash, bytes) => {
      store.set(hash, new Uint8Array(bytes));
      return Promise.resolve();
    },
  };
}

export function createBlobStore(options?: {
  readonly hash?: (bytes: Uint8Array) => Promise<string>;
  readonly remote?: BlobRemote;
  readonly storage?: object;
  readonly [key: string]: unknown;
}): BlobStore {
  const hashFn = options?.hash ?? createSha256Hasher();
  const local = new Map<string, Uint8Array>();
  const remote = options?.remote;
  return {
    get: async (hash) => {
      const cached = local.get(hash);
      if (cached) return cached;
      if (remote) {
        const fetched = await remote.get(hash);
        if (fetched) {
          local.set(hash, fetched);
          return fetched;
        }
      }
      return null;
    },
    has: async (hash) =>
      local.has(hash) || (remote ? (await remote.get(hash)) !== null : false),
    put: async (bytes) => {
      const hash = await hashFn(bytes);
      local.set(hash, new Uint8Array(bytes));
      if (remote) await remote.put(hash, bytes);
      return { hash, uri: `blob:sha256:${hash}` };
    },
  };
}
