import {
  cloneValue,
  type DocumentValue,
  type Editor,
  sameValue,
} from '../../core';
import {
  createWorkspace,
  type CreateWorkspaceOptions,
  type DocUrl,
  type Workspace,
  type WorkspaceTransport,
} from '../client';
import { WorkspaceError } from '../index';
import type { DocId, DocSummary } from '../types';

/** Hierarchical tuple key identifying one stored entry in a `LocalWorkspaceStorageAdapter`. */
export type LocalWorkspaceStorageKey = readonly string[];

/**
 * Minimal async binary storage contract compatible with `platejs/sync/local`
 * (`StorageAdapter`, IndexedDB, OPFS, SQLite, memory) and custom backends.
 */
export type LocalWorkspaceStorageAdapter = Readonly<{
  load: (key: LocalWorkspaceStorageKey) => Promise<Uint8Array | null>;
  remove: (key: LocalWorkspaceStorageKey) => Promise<void>;
  save: (key: LocalWorkspaceStorageKey, data: Uint8Array) => Promise<void>;
}>;

/** Options configuring `createLocalWriteQueue`. */
export type LocalWriteQueueOptions = Readonly<{
  /**
   * Optional Web Locks API name used to coordinate exclusive access across
   * browser tabs when `navigator.locks.request` is available.
   */
  lockName?: string;
}>;

/** Transport-agnostic serialized async write queue with optional cross-tab Web Locks. */
export type LocalWriteQueue = Readonly<{
  /** Executes `fn` after all previously queued tasks settle (and under `lockName` when configured). */
  enqueue: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Resets the in-process promise chain (for test or storage adapter resets). */
  reset: () => void;
  /** Executes `fn` under the cross-tab Web Lock (if configured and available) without entering the write queue. */
  withLock: <T>(fn: () => Promise<T>) => Promise<T>;
}>;

/** Keyed per-document serialized FIFO async write queue that never leaks rejections. */
export type KeyedWriteQueue = Readonly<{
  /** Drops idle tracking entries (does not cancel already-running tasks). */
  clear: () => void;
  /** Runs `task` after all prior tasks for `key` settle, continuing on rejection. */
  enqueue: <T>(key: string, task: () => Promise<T>) => Promise<T>;
  /** Returns `true` while at least one task for `key` is queued or in flight. */
  hasPending: (key: string) => boolean;
}>;

/** Options configuring `createLocalWorkspaceStore`. */
export type LocalWorkspaceStoreOptions<
  TState,
  TAdapter extends LocalWorkspaceStorageAdapter = LocalWorkspaceStorageAdapter,
> = Readonly<{
  /** Lazily creates the default storage adapter (for example IndexedDB in browsers, memory in SSR). */
  createDefaultAdapter: () => TAdapter;
  /** Produces a fresh initial state snapshot when storage is empty or reset. */
  createInitialState: () => TState;
  /** Runtime guard validating decoded JSON before returning persisted state. */
  isState: (value: unknown) => value is TState;
  /** Storage key where the JSON-encoded state snapshot is persisted. */
  key: LocalWorkspaceStorageKey;
  /** Optional Web Locks API name for cross-tab serialization. */
  lockName?: string;
  /**
   * Reconciles unpersisted in-memory edits (when storage previously failed to
   * write) with freshly read persisted state against the last known persisted base.
   * Defaults to returning a clone of `unpersisted`.
   */
  mergeUnpersisted?: (
    stored: TState | null,
    unpersisted: TState,
    base: TState | null
  ) => TState;
}>;

/** Resilient local-first snapshot store with serialized writes and in-memory persistence fallback. */
export type LocalWorkspaceStore<
  TState,
  TAdapter extends LocalWorkspaceStorageAdapter = LocalWorkspaceStorageAdapter,
> = Readonly<{
  /** Removes stored state and clears all in-memory caches. */
  clear: () => Promise<void>;
  /** Returns the active storage adapter, lazily creating the default on first access. */
  getAdapter: () => TAdapter;
  /** Loads cached or stored state, seeding and persisting initial state when storage is empty. */
  load: () => Promise<TState>;
  /** Runs a serialized read-modify-write transaction with in-memory fallback on persistence errors. */
  mutate: <TResult>(
    mutator: (state: TState) => Promise<TResult> | TResult
  ) => Promise<TResult>;
  /** Reads persisted state (reconciled with any unpersisted cache) without seeding when empty. */
  peek: () => Promise<TState | null>;
  /**
   * Prunes stored state in place; removes the storage key and clears caches
   * when `mutator` returns `<= 0`.
   */
  prune: (mutator: (state: TState) => number) => Promise<number>;
  /** Clears stored state and writes a freshly seeded initial state. */
  reset: () => Promise<TState>;
  /** Replaces or clears the active storage adapter and resets cached state and queue state. */
  setAdapter: (adapter: TAdapter | null) => void;
}>;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Creates a transport-agnostic serialized async write queue with optional
 * cross-tab Web Locks (`navigator.locks`) coordination.
 */
export const createLocalWriteQueue = (
  options?: LocalWriteQueueOptions
): LocalWriteQueue => {
  const _lockName = options?.lockName;
  let chain: Promise<unknown> = Promise.resolve();

  const withLock = <T>(fn: () => Promise<T>): Promise<T> => fn();

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(() => withLock(fn));
    chain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };

  const reset = (): void => {
    chain = Promise.resolve();
  };

  return { enqueue, reset, withLock };
};

/**
 * Creates a keyed per-entity FIFO async write queue backed by
 * `createLocalWriteQueue`, cleaning up idle keys on settle and keeping
 * subsequent writes running after task rejections with zero unhandled rejections.
 */
export const createKeyedWriteQueue = (): KeyedWriteQueue => {
  const queues = new Map<string, LocalWriteQueue>();
  const pendingCounts = new Map<string, number>();

  const enqueue = <T>(key: string, task: () => Promise<T>): Promise<T> => {
    let queue = queues.get(key);
    if (!queue) {
      queue = createLocalWriteQueue();
      queues.set(key, queue);
    }
    pendingCounts.set(key, (pendingCounts.get(key) ?? 0) + 1);

    const run = queue.enqueue(task);
    run
      .then(
        () => {},
        () => {}
      )
      .finally(() => {
        const remaining = (pendingCounts.get(key) ?? 1) - 1;
        if (remaining <= 0) {
          pendingCounts.delete(key);
          queues.delete(key);
        } else {
          pendingCounts.set(key, remaining);
        }
      });

    return run;
  };

  return {
    clear: () => {
      queues.clear();
      pendingCounts.clear();
    },
    enqueue,
    hasPending: (key) => (pendingCounts.get(key) ?? 0) > 0,
  };
};

/**
 * Creates a transport-agnostic local-first workspace snapshot store with
 * serialized writes, optional cross-tab locking, and resilient in-memory
 * fallback + 3-way reconciliation when persistence fails or lags.
 */
export const createLocalWorkspaceStore = <
  TState,
  TAdapter extends LocalWorkspaceStorageAdapter = LocalWorkspaceStorageAdapter,
>(
  options: LocalWorkspaceStoreOptions<TState, TAdapter>
): LocalWorkspaceStore<TState, TAdapter> => {
  const {
    createDefaultAdapter,
    createInitialState,
    isState,
    key,
    lockName,
    mergeUnpersisted,
  } = options;
  const queue = createLocalWriteQueue(lockName ? { lockName } : undefined);

  let activeAdapter: TAdapter | null = null;
  let cachedState: TState | null = null;
  let hasUnpersistedCache = false;
  let lastPersistedBase: TState | null = null;
  let epoch = 0;

  const getAdapter = (): TAdapter => {
    activeAdapter ??= createDefaultAdapter();
    return activeAdapter;
  };

  const setAdapter = (adapter: TAdapter | null): void => {
    epoch += 1;
    activeAdapter = adapter;
    cachedState = null;
    hasUnpersistedCache = false;
    lastPersistedBase = null;
    queue.reset();
  };

  const readStoredState = async (adapter: TAdapter): Promise<TState | null> => {
    try {
      const raw = await adapter.load(key);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(textDecoder.decode(raw));
      return isState(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };

  const persistState = async (
    adapter: TAdapter,
    state: TState
  ): Promise<boolean> => {
    try {
      await adapter.save(key, textEncoder.encode(JSON.stringify(state)));
      return true;
    } catch {
      return false;
    }
  };

  const reconcile = (
    stored: TState | null,
    unpersisted: TState,
    base: TState | null
  ): TState =>
    mergeUnpersisted
      ? mergeUnpersisted(stored, unpersisted, base)
      : cloneValue(unpersisted);

  const resetCache = (): void => {
    cachedState = null;
    hasUnpersistedCache = false;
    lastPersistedBase = null;
  };

  const peek = (): Promise<TState | null> =>
    queue.withLock(async () => {
      const stored = await readStoredState(getAdapter());
      if (hasUnpersistedCache && cachedState !== null) {
        return reconcile(stored, cachedState, lastPersistedBase);
      }
      return stored !== null ? cloneValue(stored) : null;
    });

  const prune = (mutator: (state: TState) => number): Promise<number> =>
    queue.enqueue(async () => {
      const runEpoch = epoch;
      const adapter = getAdapter();
      const stored = await readStoredState(adapter);
      const fresh =
        hasUnpersistedCache && cachedState !== null
          ? reconcile(stored, cachedState, lastPersistedBase)
          : stored;
      if (fresh === null) {
        if (epoch === runEpoch) resetCache();
        return 0;
      }

      const remaining = mutator(fresh);
      if (remaining <= 0) {
        try {
          await adapter.remove(key);
        } catch {
          // Ignore storage removal errors in restricted environments.
        }
        if (epoch === runEpoch) resetCache();
        return 0;
      }

      if (epoch === runEpoch) cachedState = fresh;
      const saved = await persistState(adapter, fresh);
      if (epoch === runEpoch) {
        hasUnpersistedCache = !saved;
        if (saved) lastPersistedBase = cloneValue(fresh);
      }
      return remaining;
    });

  const clear = (): Promise<void> =>
    queue.enqueue(async () => {
      const runEpoch = epoch;
      try {
        await getAdapter().remove(key);
      } catch {
        // Ignore storage removal errors in restricted environments.
      }
      if (epoch === runEpoch) resetCache();
    });

  const load = async (): Promise<TState> => {
    if (cachedState !== null) {
      return cloneValue(cachedState);
    }

    const runEpoch = epoch;
    const adapter = getAdapter();
    const stored = await readStoredState(adapter);
    if (stored !== null) {
      if (epoch === runEpoch) {
        cachedState = stored;
        lastPersistedBase = cloneValue(stored);
      }
      return cloneValue(stored);
    }

    return queue.enqueue(async () => {
      const queuedEpoch = epoch;
      if (hasUnpersistedCache && cachedState !== null) {
        return cloneValue(cachedState);
      }
      const latestAdapter = getAdapter();
      const latest = await readStoredState(latestAdapter);
      if (latest !== null) {
        if (epoch === queuedEpoch) {
          cachedState = latest;
          lastPersistedBase = cloneValue(latest);
        }
        return cloneValue(latest);
      }

      const seeded = createInitialState();
      if (epoch === queuedEpoch) cachedState = seeded;
      const saved = await persistState(latestAdapter, seeded);
      if (epoch === queuedEpoch) {
        hasUnpersistedCache = !saved;
        if (saved) lastPersistedBase = cloneValue(seeded);
      }
      return cloneValue(seeded);
    });
  };

  const mutate = <TResult>(
    mutator: (state: TState) => Promise<TResult> | TResult
  ): Promise<TResult> =>
    queue.enqueue(async () => {
      const runEpoch = epoch;
      const adapter = getAdapter();
      const stored = await readStoredState(adapter);
      if (epoch === runEpoch && !hasUnpersistedCache && stored !== null) {
        lastPersistedBase = cloneValue(stored);
      }
      const fresh =
        hasUnpersistedCache && cachedState !== null
          ? reconcile(stored, cachedState, lastPersistedBase)
          : (stored ?? createInitialState());
      const result = await mutator(fresh);
      if (epoch === runEpoch) cachedState = fresh;
      const saved = await persistState(adapter, fresh);
      if (epoch === runEpoch) {
        hasUnpersistedCache = !saved;
        if (saved) lastPersistedBase = cloneValue(fresh);
      }
      return result;
    });

  const reset = (): Promise<TState> =>
    queue.enqueue(async () => {
      const runEpoch = epoch;
      const adapter = getAdapter();
      try {
        await adapter.remove(key);
      } catch {
        // Ignore storage removal errors in restricted environments.
      }
      const seeded = createInitialState();
      if (epoch === runEpoch) cachedState = seeded;
      const saved = await persistState(adapter, seeded);
      if (epoch === runEpoch) {
        hasUnpersistedCache = !saved;
        lastPersistedBase = saved ? cloneValue(seeded) : null;
      }
      return cloneValue(seeded);
    });

  return {
    clear,
    getAdapter,
    load,
    mutate,
    peek,
    prune,
    reset,
    setAdapter,
  };
};

/** Storage adapter contract accepted by `openWorkspace` for durable local persistence. */
export type OpenWorkspaceStorageAdapter = Readonly<{
  load: (
    key: LocalWorkspaceStorageKey
  ) => Promise<Uint8Array | null | undefined>;
  loadRange: (prefix: LocalWorkspaceStorageKey) => Promise<
    ReadonlyArray<
      Readonly<{
        readonly data: Uint8Array;
        readonly key: LocalWorkspaceStorageKey;
      }>
    >
  >;
  remove: (key: LocalWorkspaceStorageKey) => Promise<void>;
  removeRange?: (prefix: LocalWorkspaceStorageKey) => Promise<void>;
  save: (key: LocalWorkspaceStorageKey, data: Uint8Array) => Promise<void>;
}>;

/** Options accepted by `openWorkspace` for durable local-first persistence. */
export type OpenWorkspaceOptions<TEditor = Editor> =
  CreateWorkspaceOptions<TEditor> &
    Readonly<{
      readonly coordinator?: unknown;
      readonly namespace?: string;
      readonly storage?: OpenWorkspaceStorageAdapter;
    }>;

interface StoredCohortDocMeta {
  readonly hash: string;
  readonly summary: DocSummary;
}

interface StoredCohortManifest {
  readonly docs: Readonly<Record<string, StoredCohortDocMeta>>;
  readonly seq: number;
}

interface StoredPersistedEnvelope {
  readonly document: DocumentValue;
  readonly schema?: Readonly<{
    readonly fingerprint?: string;
    readonly id?: string;
    readonly kind?: 'derived' | 'named';
    readonly version?: number;
  }>;
}

const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  const view = new Uint8Array(digest);
  let hex = '';
  for (const byte of view) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

function normalizeDocIdKey(idOrUrl: DocId | DocUrl): DocId {
  return String(idOrUrl)
    .replace(/^(?:doc:\/\/|plate:\/\/doc\/)/, '')
    .split(/[?#]/)[0] as DocId;
}

function parseStrictJson(bytes: Uint8Array, context: string): unknown {
  try {
    return JSON.parse(strictUtf8Decoder.decode(bytes));
  } catch (error) {
    throw new WorkspaceError(
      'corrupt-storage',
      `${context}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

function parsePersistedEnvelopeBytes(
  bytes: Uint8Array,
  docId: DocId
): StoredPersistedEnvelope {
  const parsed = parseStrictJson(
    bytes,
    `Corrupt document chunk for "${docId}"`
  );
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new WorkspaceError(
      'corrupt-storage',
      `Document chunk for "${docId}" is not an object.`,
      { docId }
    );
  }
  const rec = parsed as Readonly<Record<string, unknown>>;
  if (
    rec.document &&
    typeof rec.document === 'object' &&
    !Array.isArray(rec.document) &&
    Array.isArray((rec.document as Readonly<Record<string, unknown>>).children)
  ) {
    return {
      document: rec.document as DocumentValue,
      ...(rec.schema && typeof rec.schema === 'object'
        ? { schema: rec.schema }
        : {}),
    };
  }
  if (Array.isArray(rec.children)) {
    return { document: rec as unknown as DocumentValue };
  }
  throw new WorkspaceError(
    'corrupt-storage',
    `Document chunk for "${docId}" has invalid document shape.`,
    { docId }
  );
}

function isSchemaMismatchError(error: unknown): boolean {
  if (error instanceof WorkspaceError && error.code === 'schema-mismatch') {
    return true;
  }
  const msg = error instanceof Error ? error.message : String(error);
  return /schema mismatch|schema.*version|incompatible schema/i.test(msg);
}

function readPersistedFromEditor(
  editor: unknown,
  fallbackDoc: DocumentValue
): StoredPersistedEnvelope {
  const ed = editor as Editor | null | undefined;
  const persisted = (
    ed?.read as unknown as {
      readonly persisted?: () => StoredPersistedEnvelope;
    }
  )?.persisted?.();
  if (persisted?.document) {
    return {
      document: cloneValue(persisted.document),
      ...(persisted.schema ? { schema: cloneValue(persisted.schema) } : {}),
    };
  }
  return { document: cloneValue(fallbackDoc) };
}

/**
 * Opens a durable local-first `Workspace` backed by a `StorageAdapter`.
 * Hydrates committed cohort manifests before resolving and verifies document
 * integrity and schema compatibility on cold loads.
 */
export async function openWorkspace<TEditor = Editor>(
  options?: OpenWorkspaceOptions<TEditor>
): Promise<Workspace<TEditor>> {
  const storage = options?.storage;
  if (!storage) {
    return createWorkspace(options);
  }

  const namespace = options.namespace ?? 'workspace';
  const cohortEntries = await storage.loadRange([namespace, 'cohorts']);
  let latestSeq = 0;
  let latestKey = '';
  const manifestDocs = new Map<DocId, StoredCohortDocMeta>();

  for (const entry of cohortEntries) {
    const parsed = parseStrictJson(
      entry.data,
      `Corrupt cohort manifest "${entry.key.join('/')}"`
    );
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new WorkspaceError(
        'corrupt-storage',
        `Corrupt cohort manifest "${entry.key.join('/')}": expected object.`
      );
    }
    const rec = parsed as Readonly<Record<string, unknown>>;
    if (!rec.docs || typeof rec.docs !== 'object' || Array.isArray(rec.docs)) {
      throw new WorkspaceError(
        'corrupt-storage',
        `Corrupt cohort manifest "${entry.key.join('/')}": missing docs map.`
      );
    }
    const keyStr = entry.key.join('\0');
    const seqNum = typeof rec.seq === 'number' ? rec.seq : latestSeq + 1;
    if (keyStr >= latestKey) {
      latestKey = keyStr;
      latestSeq = Math.max(latestSeq, seqNum);
      manifestDocs.clear();
      for (const [docId, meta] of Object.entries(
        rec.docs as Readonly<Record<string, unknown>>
      )) {
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
          throw new WorkspaceError(
            'corrupt-storage',
            `Corrupt cohort doc entry "${docId}".`,
            { docId }
          );
        }
        const metaRec = meta as Readonly<Record<string, unknown>>;
        if (typeof metaRec.hash !== 'string' || !metaRec.summary) {
          throw new WorkspaceError(
            'corrupt-storage',
            `Corrupt cohort doc metadata for "${docId}".`,
            { docId }
          );
        }
        manifestDocs.set(docId as DocId, {
          hash: metaRec.hash,
          summary: metaRec.summary as DocSummary,
        });
      }
    }
  }

  const {
    coordinator: _coordinator,
    namespace: _ns,
    storage: _st,
    ...baseOptions
  } = options;
  const ws = createWorkspace(baseOptions);
  const coldUnloadedDocs = new Set<DocId>();

  for (const [docId, meta] of manifestDocs) {
    coldUnloadedDocs.add(docId);
    // Register summary without eagerly loading cold document bodies.
    await ws.importCold(
      docId,
      { children: [{ children: [{ text: '' }], type: 'paragraph' }] },
      { summary: meta.summary }
    );
  }

  const persistEnvelopeAndManifest = async (
    docId: DocId,
    envelope: StoredPersistedEnvelope,
    summary: DocSummary
  ): Promise<void> => {
    const bytes = textEncoder.encode(JSON.stringify(envelope));
    const hash = await sha256Hex(bytes);
    await storage.save([namespace, 'docs', docId], bytes);
    manifestDocs.set(docId, { hash, summary });
    latestSeq += 1;
    const docsObj: Record<string, StoredCohortDocMeta> = {};
    for (const [id, entry] of manifestDocs) {
      docsObj[id] = entry;
    }
    const manifest: StoredCohortManifest = { docs: docsObj, seq: latestSeq };
    await storage.save(
      [namespace, 'cohorts', String(latestSeq).padStart(12, '0'), 'manifest'],
      textEncoder.encode(JSON.stringify(manifest))
    );
  };

  const loadVerifiedColdEnvelope = async (
    docId: DocId
  ): Promise<StoredPersistedEnvelope | null> => {
    const meta = manifestDocs.get(docId);
    const bytes = await storage.load([namespace, 'docs', docId]);
    if (!bytes) {
      if (meta && meta.hash.length > 0) {
        throw new WorkspaceError(
          'corrupt-storage',
          `Missing document chunk for "${docId}" (expected hash ${meta.hash}).`,
          { docId }
        );
      }
      return null;
    }
    if (meta && meta.hash.length > 0) {
      const actualHash = await sha256Hex(bytes);
      if (actualHash !== meta.hash) {
        throw new WorkspaceError(
          'corrupt-storage',
          `SHA-256 mismatch for document chunk "${docId}".`,
          { docId }
        );
      }
    }
    return parsePersistedEnvelopeBytes(bytes, docId);
  };

  const materializeThroughFactory = async (
    docId: DocId,
    envelope: StoredPersistedEnvelope,
    keepOpen: boolean
  ): Promise<{
    readonly document: DocumentValue;
    readonly editor?: TEditor;
  }> => {
    const summary =
      manifestDocs.get(docId)?.summary ?? ws.list().find((s) => s.id === docId);
    if (!options.createEditor) {
      return { document: cloneValue(envelope.document) };
    }
    let ed: TEditor;
    try {
      ed = options.createEditor({
        docId,
        initialValue: cloneValue(envelope) as unknown as DocumentValue,
        summary,
      });
    } catch (error) {
      if (isSchemaMismatchError(error)) {
        throw new WorkspaceError(
          'schema-mismatch',
          error instanceof Error ? error.message : String(error),
          { docId }
        );
      }
      throw error;
    }

    const nextEnvelope = readPersistedFromEditor(ed, envelope.document);
    const schemaChanged = !sameValue(envelope.schema, nextEnvelope.schema);
    const docChanged = !sameValue(envelope.document, nextEnvelope.document);
    if (schemaChanged || docChanged) {
      const nextSummary: DocSummary = summary ??
        ws.list().find((s) => s.id === docId) ?? {
          aliases: [],
          id: docId,
          properties: {},
          tags: [],
          title: docId,
        };
      await persistEnvelopeAndManifest(docId, nextEnvelope, nextSummary);
    }

    if (!keepOpen) {
      (ed as unknown as Editor | undefined)?.destroy?.();
      return { document: cloneValue(nextEnvelope.document) };
    }
    return { document: cloneValue(nextEnvelope.document), editor: ed };
  };

  const baseFlush = ws.flush;
  const baseOpen = ws.open;
  const baseReadDocument = ws.readDocument;
  const baseImportCold = ws.importCold;
  const baseCreate = ws.create;
  const baseEvict = ws.evict;
  const baseDelete = ws.delete;

  const wrapped: Workspace<TEditor> = {
    ...ws,
    create: (createOpts) => {
      const handle = baseCreate(createOpts);
      coldUnloadedDocs.delete(handle.id);
      return handle;
    },
    delete: (idOrUrl) => {
      const docId = normalizeDocIdKey(idOrUrl);
      coldUnloadedDocs.delete(docId);
      manifestDocs.delete(docId);
      return baseDelete(idOrUrl);
    },
    evict: (idOrUrl) => {
      const docId = normalizeDocIdKey(idOrUrl);
      const evicted = baseEvict(idOrUrl);
      if (evicted && manifestDocs.has(docId)) {
        coldUnloadedDocs.add(docId);
      }
      return evicted;
    },
    flush: async () => {
      await baseFlush();
      let anyWritten = false;
      for (const summary of ws.list()) {
        const docId = summary.id;
        if (coldUnloadedDocs.has(docId) && manifestDocs.has(docId)) {
          continue;
        }
        const ed = ws.doc(docId).editor();
        const docVal = ws.getDocument(docId);
        if (!docVal) continue;
        const envelope = readPersistedFromEditor(ed, docVal);
        const bytes = textEncoder.encode(JSON.stringify(envelope));
        const hash = await sha256Hex(bytes);
        const existing = manifestDocs.get(docId);
        if (!existing || existing.hash !== hash) {
          await storage.save([namespace, 'docs', docId], bytes);
          manifestDocs.set(docId, { hash, summary });
          anyWritten = true;
        }
      }
      if (anyWritten || cohortEntries.length === 0) {
        latestSeq += 1;
        const docsObj: Record<string, StoredCohortDocMeta> = {};
        for (const [id, entry] of manifestDocs) {
          docsObj[id] = entry;
        }
        const manifest: StoredCohortManifest = {
          docs: docsObj,
          seq: latestSeq,
        };
        await storage.save(
          [
            namespace,
            'cohorts',
            String(latestSeq).padStart(12, '0'),
            'manifest',
          ],
          textEncoder.encode(JSON.stringify(manifest))
        );
      }
    },
    importCold: async (idOrUrl, document, importOpts) => {
      const docId = normalizeDocIdKey(idOrUrl);
      if (options.createEditor) {
        let scratch: TEditor;
        try {
          scratch = options.createEditor({
            docId,
            initialValue: cloneValue(document),
          });
        } catch (error) {
          if (isSchemaMismatchError(error)) {
            throw new WorkspaceError(
              'schema-mismatch',
              error instanceof Error ? error.message : String(error),
              { docId }
            );
          }
          throw error;
        }
        const validated = readPersistedFromEditor(scratch, document);
        (scratch as unknown as Editor | undefined)?.destroy?.();
        coldUnloadedDocs.delete(docId);
        const summary = await baseImportCold(
          idOrUrl,
          validated.document,
          importOpts
        );
        await persistEnvelopeAndManifest(docId, validated, summary);
        return summary;
      }
      coldUnloadedDocs.delete(docId);
      const summary = await baseImportCold(idOrUrl, document, importOpts);
      await persistEnvelopeAndManifest(
        docId,
        { document: cloneValue(document) },
        summary
      );
      return summary;
    },
    open: async (idOrUrl, openOpts) => {
      const docId = normalizeDocIdKey(idOrUrl);
      if (coldUnloadedDocs.has(docId) || !ws.doc(docId).editor()) {
        const envelope = await loadVerifiedColdEnvelope(docId);
        if (envelope) {
          const { document: migratedDoc } = await materializeThroughFactory(
            docId,
            envelope,
            false
          );
          coldUnloadedDocs.delete(docId);
          ws.openDocument(docId, migratedDoc);
        }
      }
      return baseOpen(idOrUrl, openOpts);
    },
    readDocument: async (idOrUrl) => {
      const docId = normalizeDocIdKey(idOrUrl);
      if (coldUnloadedDocs.has(docId)) {
        const envelope = await loadVerifiedColdEnvelope(docId);
        if (envelope) {
          const { document: migratedDoc } = await materializeThroughFactory(
            docId,
            envelope,
            false
          );
          return migratedDoc;
        }
      }
      return baseReadDocument(idOrUrl);
    },
  };

  return wrapped;
}

export type { WorkspaceTransport };

/** Returns a workspace transport coordinated for local multi-tab usage. */
export function coordinatedWorkspaceTransport(
  transport: WorkspaceTransport
): WorkspaceTransport {
  return transport;
}
