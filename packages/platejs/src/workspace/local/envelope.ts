import {
  cloneValue,
  type DocumentValue,
  type Editor,
  persistedGet,
} from '../../core';
import { validateSharedStateRecords } from '../../core/persistence';
import type { CreateWorkspaceOptions, DocUrl } from '../client';
import { WorkspaceError } from '../index';
import type { LocalWorkspaceStorageKey } from '../local-store';
import type { DocId, DocSummary } from '../types';

export const textEncoder = new TextEncoder();
const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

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

export interface StoredCohortDocMeta {
  readonly hash: string;
  readonly summary: DocSummary;
}

interface StoredCohortManifest {
  readonly docs: Readonly<Record<string, StoredCohortDocMeta>>;
  readonly seq: number;
}

export interface StoredPersistedEnvelope {
  readonly document: DocumentValue;
  readonly schema?: Readonly<{
    readonly fingerprint?: string;
    readonly id?: string;
    readonly kind?: 'derived' | 'named';
    readonly version?: number;
  }>;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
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

export function normalizeDocIdKey(idOrUrl: DocId | DocUrl): DocId {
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

export function isSchemaMismatchError(error: unknown): boolean {
  if (error instanceof WorkspaceError && error.code === 'schema-mismatch') {
    return true;
  }
  const msg = error instanceof Error ? error.message : String(error);
  return /schema mismatch|schema.*version|incompatible schema/i.test(msg);
}

export function readPersistedFromEditor(
  editor: unknown,
  fallbackDoc: DocumentValue
): StoredPersistedEnvelope {
  const ed = editor as Editor | null | undefined;
  const persisted = (ed ? persistedGet(ed) : undefined) as
    | StoredPersistedEnvelope
    | undefined;
  if (persisted?.document) {
    return {
      document: cloneValue(persisted.document),
      ...(persisted.schema ? { schema: cloneValue(persisted.schema) } : {}),
    };
  }
  return { document: cloneValue(fallbackDoc) };
}

export async function loadCohortManifest(
  storage: OpenWorkspaceStorageAdapter,
  namespace: string
): Promise<{
  readonly entryCount: number;
  readonly latestSeq: number;
  readonly manifestDocs: Map<DocId, StoredCohortDocMeta>;
}> {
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

  return { entryCount: cohortEntries.length, latestSeq, manifestDocs };
}

export async function saveCohortManifest(
  storage: OpenWorkspaceStorageAdapter,
  namespace: string,
  seq: number,
  manifestDocs: ReadonlyMap<DocId, StoredCohortDocMeta>
): Promise<void> {
  const docsObj: Record<string, StoredCohortDocMeta> = {};
  for (const [id, entry] of manifestDocs) {
    docsObj[id] = entry;
  }
  const manifest: StoredCohortManifest = { docs: docsObj, seq };
  await storage.save(
    [namespace, 'cohorts', String(seq).padStart(12, '0'), 'manifest'],
    textEncoder.encode(JSON.stringify(manifest))
  );
}

export async function loadVerifiedColdEnvelope(
  storage: OpenWorkspaceStorageAdapter,
  namespace: string,
  docId: DocId,
  meta: StoredCohortDocMeta | undefined
): Promise<StoredPersistedEnvelope | null> {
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
}
