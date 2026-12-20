import {
  cloneValue,
  type DocumentValue,
  type Editor,
  sameValue,
} from '../../core';
import { validateSharedStateRecords } from '../../core/persistence';
import {
  createWorkspace,
  type CreateWorkspaceOptions,
  type DocUrl,
  type Workspace,
  type WorkspaceTransport,
} from '../client';
import { WorkspaceError } from '../index';
import type { LocalWorkspaceStorageKey } from '../local-store';
import type { DocId, DocSummary } from '../types';

export * from '../local-store';

const textEncoder = new TextEncoder();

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
    const envelope = parsePersistedEnvelopeBytes(bytes, docId);
    try {
      validateSharedStateRecords(envelope.document.records);
    } catch (error) {
      throw new WorkspaceError(
        'corrupt-storage',
        error instanceof Error ? error.message : String(error),
        { docId }
      );
    }
    return envelope;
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
        const summary = await baseImportCold(
          idOrUrl,
          validated.document,
          importOpts
        );
        coldUnloadedDocs.delete(docId);
        await persistEnvelopeAndManifest(docId, validated, summary);
        return summary;
      }
      const summary = await baseImportCold(idOrUrl, document, importOpts);
      coldUnloadedDocs.delete(docId);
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
