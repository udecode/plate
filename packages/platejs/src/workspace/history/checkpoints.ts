import {
  type DocumentValue,
  type Editor,
  cloneValue,
  persistedGet,
  valueGet,
  valueReplace,
} from '../../core';
import type { Workspace } from '../client-types';
import type { DocId } from '../types';

/** Structural key-value storage adapter used to persist checkpoints. */
export interface CheckpointStorageAdapter {
  readonly load: (
    key: readonly string[]
  ) => Promise<Uint8Array | undefined> | Uint8Array | undefined;
  readonly loadRange: (prefix: readonly string[]) =>
    | Promise<
        ReadonlyArray<
          Readonly<{
            readonly data: Uint8Array;
            readonly key: readonly string[];
          }>
        >
      >
    | ReadonlyArray<
        Readonly<{
          readonly data: Uint8Array;
          readonly key: readonly string[];
        }>
      >;
  readonly remove: (key: readonly string[]) => Promise<void> | void;
  readonly removeRange: (prefix: readonly string[]) => Promise<void> | void;
  readonly save: (
    key: readonly string[],
    data: Uint8Array
  ) => Promise<void> | void;
}

/** Schema lineage identity captured alongside a persisted checkpoint. */
export interface CheckpointSchemaIdentity {
  readonly fingerprint?: string;
  readonly id?: string;
  readonly kind?: 'derived' | 'named';
  readonly version?: number;
}

/** Summary metadata for a single saved document or workspace checkpoint. */
export interface CheckpointSummary {
  readonly createdAt: number;
  readonly docIds: readonly DocId[];
  readonly id: string;
  readonly label: string;
}

/** Options configuring checkpoint storage and namespace isolation. */
export interface WorkspaceCheckpointsOptions {
  readonly namespace?: string;
  readonly storage?: CheckpointStorageAdapter;
}

/** Options configuring single-document checkpoint storage and identity. */
export interface DocumentCheckpointsOptions {
  readonly docId: DocId;
  readonly namespace?: string;
  readonly storage?: CheckpointStorageAdapter;
}

/** Options for creating a named checkpoint snapshot. */
export interface CreateCheckpointOptions {
  readonly docIds?: readonly DocId[];
  readonly id?: string;
}

/** Result returned when reading a saved workspace checkpoint. */
export type WorkspaceCheckpointReadResult =
  | Readonly<{
      documents: Readonly<Record<DocId, DocumentValue>>;
      id: string;
      label: string;
      status: 'ok';
    }>
  | Readonly<{ status: 'not-found' }>;

/** Result returned when reading a saved single-document checkpoint. */
export type DocumentCheckpointReadResult =
  | Readonly<{
      document: DocumentValue;
      id: string;
      label: string;
      status: 'ok';
    }>
  | Readonly<{ status: 'not-found' }>;

/** Outcome returned when restoring a saved checkpoint. */
export type CheckpointRestoreResult =
  | Readonly<{
      docIds: readonly DocId[];
      id: string;
      status: 'restored';
    }>
  | Readonly<{
      id: string;
      reason: 'schema-mismatch';
      status: 'blocked';
    }>
  | Readonly<{ status: 'not-found' }>;

/** Snapshot checkpoint store for a multi-document workspace. */
export interface WorkspaceCheckpoints {
  readonly create: (
    label: string,
    options?: CreateCheckpointOptions
  ) => Promise<CheckpointSummary>;
  readonly delete: (id: string) => Promise<boolean>;
  readonly destroy: () => void;
  readonly list: () => readonly CheckpointSummary[];
  readonly load: () => Promise<readonly CheckpointSummary[]>;
  readonly read: (id: string) => Promise<WorkspaceCheckpointReadResult>;
  readonly restore: (id: string) => Promise<CheckpointRestoreResult>;
}

/** Snapshot checkpoint store for a single editor document. */
export interface DocumentCheckpoints {
  readonly create: (
    label: string,
    options?: Readonly<{ id?: string }>
  ) => Promise<CheckpointSummary>;
  readonly delete: (id: string) => Promise<boolean>;
  readonly destroy: () => void;
  readonly list: () => readonly CheckpointSummary[];
  readonly load: () => Promise<readonly CheckpointSummary[]>;
  readonly read: (id: string) => Promise<DocumentCheckpointReadResult>;
  readonly restore: (id: string) => Promise<CheckpointRestoreResult>;
}

interface StoredCheckpointEnvelope {
  readonly createdAt: number;
  readonly docIds: readonly DocId[];
  readonly documents: Readonly<Record<string, DocumentValue>>;
  readonly id: string;
  readonly label: string;
  readonly schema?: CheckpointSchemaIdentity;
}

const CHECKPOINT_TEXT_ENCODER = new TextEncoder();

const CHECKPOINT_TEXT_DECODER = new TextDecoder();

function readEditorSchemaIdentity(
  editor: Editor | null | undefined
): CheckpointSchemaIdentity | undefined {
  if (!editor) return undefined;
  const persisted = persistedGet(editor) as
    | { readonly schema?: CheckpointSchemaIdentity }
    | undefined;
  return persisted?.schema;
}

function isCheckpointSchemaCompatible(
  saved: CheckpointSchemaIdentity | undefined,
  live: CheckpointSchemaIdentity | undefined
): boolean {
  if (!saved || !live) return true;
  if (saved.kind === 'named' || live.kind === 'named') {
    return (
      saved.kind === 'named' &&
      live.kind === 'named' &&
      saved.id !== undefined &&
      saved.id === live.id
    );
  }
  return true;
}

function unwrapStoredDocument(raw: unknown): DocumentValue | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Readonly<Record<string, unknown>>;
  if (
    'document' in rec &&
    rec.document &&
    typeof rec.document === 'object' &&
    Array.isArray((rec.document as Readonly<Record<string, unknown>>).children)
  ) {
    return cloneValue(rec.document as DocumentValue);
  }
  if (Array.isArray(rec.children)) {
    const { schema: _ignoredSchema, ...rest } = rec;
    return cloneValue(rest as unknown as DocumentValue);
  }
  return null;
}

function parseStoredCheckpointEnvelope(
  bytes: Uint8Array
): StoredCheckpointEnvelope | null {
  try {
    const parsed = JSON.parse(CHECKPOINT_TEXT_DECODER.decode(bytes)) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const rec = parsed as Readonly<Record<string, unknown>>;
    if (
      typeof rec.id !== 'string' ||
      typeof rec.label !== 'string' ||
      !Array.isArray(rec.docIds) ||
      !rec.documents ||
      typeof rec.documents !== 'object'
    ) {
      return null;
    }
    const cleanDocs: Record<string, DocumentValue> = {};
    for (const [docId, rawDoc] of Object.entries(
      rec.documents as Readonly<Record<string, unknown>>
    )) {
      const unwrapped = unwrapStoredDocument(rawDoc);
      if (unwrapped) cleanDocs[docId] = unwrapped;
    }
    return {
      createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
      docIds: rec.docIds.filter((d): d is DocId => typeof d === 'string'),
      documents: cleanDocs,
      id: rec.id,
      label: rec.label,
      ...(rec.schema && typeof rec.schema === 'object'
        ? { schema: rec.schema }
        : {}),
    };
  } catch {
    return null;
  }
}

/** Creates a persistent or in-memory checkpoint store over a `Workspace`. */
export function createWorkspaceCheckpoints<TEditor = Editor>(
  workspace: Workspace<TEditor>,
  options?: WorkspaceCheckpointsOptions
): WorkspaceCheckpoints {
  const namespace = options?.namespace ?? 'workspace-checkpoints';
  const storage = options?.storage;
  const store = new Map<string, StoredCheckpointEnvelope>();
  let seq = 0;

  const keyFor = (id: string): readonly string[] => [
    namespace,
    'checkpoint',
    id,
  ];

  const resolveWorkspaceSchema = (): CheckpointSchemaIdentity | undefined => {
    for (const summary of workspace.list()) {
      const ed = workspace.doc(summary.id).editor() as unknown as Editor | null;
      const schema = readEditorSchemaIdentity(ed);
      if (schema) return schema;
    }
    return undefined;
  };

  const toSummary = (env: StoredCheckpointEnvelope): CheckpointSummary => ({
    createdAt: env.createdAt,
    docIds: [...env.docIds],
    id: env.id,
    label: env.label,
  });

  const loadFromStorage = async (): Promise<readonly CheckpointSummary[]> => {
    if (storage) {
      const entries = await storage.loadRange([namespace, 'checkpoint']);
      for (const entry of entries) {
        const parsed = parseStoredCheckpointEnvelope(entry.data);
        if (parsed) store.set(parsed.id, parsed);
      }
    }
    return [...store.values()].map(toSummary);
  };

  return {
    create: async (label, createOpts) => {
      seq += 1;
      const id = createOpts?.id ?? `cp-${Date.now()}-${seq}`;
      const targetDocIds =
        createOpts?.docIds && createOpts.docIds.length > 0
          ? [...createOpts.docIds]
          : workspace.list().map((s) => s.id);
      const documents: Record<string, DocumentValue> = {};
      let schema = resolveWorkspaceSchema();

      for (const docId of targetDocIds) {
        const ed = workspace.doc(docId).editor() as unknown as Editor | null;
        if (ed) {
          documents[docId] = cloneValue(valueGet(ed));
          schema ??= readEditorSchemaIdentity(ed);
        } else {
          const docVal =
            workspace.getDocument(docId) ??
            (await workspace.readDocument(docId));
          if (docVal) {
            documents[docId] = cloneValue(docVal);
          }
        }
      }

      const envelope: StoredCheckpointEnvelope = {
        createdAt: Date.now(),
        docIds: targetDocIds,
        documents,
        id,
        label,
        ...(schema ? { schema } : {}),
      };
      store.set(id, envelope);
      if (storage) {
        await storage.save(
          keyFor(id),
          CHECKPOINT_TEXT_ENCODER.encode(JSON.stringify(envelope))
        );
      }
      return toSummary(envelope);
    },
    delete: async (id) => {
      const existed = store.delete(id);
      if (storage) await storage.remove(keyFor(id));
      return existed;
    },
    destroy: () => {
      store.clear();
    },
    list: () => [...store.values()].map(toSummary),
    load: loadFromStorage,
    read: async (id) => {
      let env = store.get(id);
      if (!env && storage) {
        const raw = await storage.load(keyFor(id));
        if (raw) {
          env = parseStoredCheckpointEnvelope(raw) ?? undefined;
          if (env) store.set(id, env);
        }
      }
      if (!env) return { status: 'not-found' as const };
      const documents: Record<DocId, DocumentValue> = {};
      for (const [docId, doc] of Object.entries(env.documents)) {
        documents[docId as DocId] = cloneValue(doc);
      }
      return {
        documents,
        id: env.id,
        label: env.label,
        status: 'ok' as const,
      };
    },
    restore: async (id) => {
      let env = store.get(id);
      if (!env && storage) {
        const raw = await storage.load(keyFor(id));
        if (raw) {
          env = parseStoredCheckpointEnvelope(raw) ?? undefined;
          if (env) store.set(id, env);
        }
      }
      if (!env) return { status: 'not-found' as const };
      const liveSchema = resolveWorkspaceSchema();
      if (!isCheckpointSchemaCompatible(env.schema, liveSchema)) {
        return {
          id: env.id,
          reason: 'schema-mismatch' as const,
          status: 'blocked' as const,
        };
      }
      const restoredIds: DocId[] = [];
      for (const docId of env.docIds) {
        const doc = Object.hasOwn(env.documents, docId)
          ? env.documents[docId]
          : undefined;
        if (!doc) continue;
        const cloned = cloneValue(doc);
        const ed = workspace.doc(docId).editor() as unknown as Editor | null;
        if (ed?.tx) {
          ed.tx(
            (tx) => {
              valueReplace(tx, cloned);
            },
            { merge: false, origin: 'workspace:checkpoint-restore' }
          );
        } else {
          workspace.openDocument(docId, cloned);
        }
        restoredIds.push(docId);
      }
      return {
        docIds: restoredIds,
        id: env.id,
        status: 'restored' as const,
      };
    },
  };
}

/** Creates a persistent or in-memory checkpoint store over a single `Editor`. */
export function createDocumentCheckpoints(
  editor: Editor,
  options: DocumentCheckpointsOptions
): DocumentCheckpoints {
  const { docId } = options;
  const namespace = options.namespace ?? 'document-checkpoints';
  const { storage } = options;
  const store = new Map<string, StoredCheckpointEnvelope>();
  let seq = 0;

  const keyFor = (id: string): readonly string[] => [
    namespace,
    'checkpoint',
    id,
  ];

  const toSummary = (env: StoredCheckpointEnvelope): CheckpointSummary => ({
    createdAt: env.createdAt,
    docIds: [...env.docIds],
    id: env.id,
    label: env.label,
  });

  const loadFromStorage = async (): Promise<readonly CheckpointSummary[]> => {
    if (storage) {
      const entries = await storage.loadRange([namespace, 'checkpoint']);
      for (const entry of entries) {
        const parsed = parseStoredCheckpointEnvelope(entry.data);
        if (parsed) store.set(parsed.id, parsed);
      }
    }
    return [...store.values()].map(toSummary);
  };

  return {
    create: async (label, createOpts) => {
      seq += 1;
      const id = createOpts?.id ?? `cp-${Date.now()}-${seq}`;
      const schema = readEditorSchemaIdentity(editor);
      const envelope: StoredCheckpointEnvelope = {
        createdAt: Date.now(),
        docIds: [docId],
        documents: { [docId]: cloneValue(valueGet(editor)) },
        id,
        label,
        ...(schema ? { schema } : {}),
      };
      store.set(id, envelope);
      if (storage) {
        await storage.save(
          keyFor(id),
          CHECKPOINT_TEXT_ENCODER.encode(JSON.stringify(envelope))
        );
      }
      return toSummary(envelope);
    },
    delete: async (id) => {
      const existed = store.delete(id);
      if (storage) await storage.remove(keyFor(id));
      return existed;
    },
    destroy: () => {
      store.clear();
    },
    list: () => [...store.values()].map(toSummary),
    load: loadFromStorage,
    read: async (id) => {
      let env = store.get(id);
      if (!env && storage) {
        const raw = await storage.load(keyFor(id));
        if (raw) {
          env = parseStoredCheckpointEnvelope(raw) ?? undefined;
          if (env) store.set(id, env);
        }
      }
      if (!env) return { status: 'not-found' as const };
      const doc = Object.hasOwn(env.documents, docId)
        ? env.documents[docId]
        : undefined;
      if (!doc) return { status: 'not-found' as const };
      return {
        document: cloneValue(doc),
        id: env.id,
        label: env.label,
        status: 'ok' as const,
      };
    },
    restore: async (id) => {
      let env = store.get(id);
      if (!env && storage) {
        const raw = await storage.load(keyFor(id));
        if (raw) {
          env = parseStoredCheckpointEnvelope(raw) ?? undefined;
          if (env) store.set(id, env);
        }
      }
      if (!env) return { status: 'not-found' as const };
      const liveSchema = readEditorSchemaIdentity(editor);
      if (!isCheckpointSchemaCompatible(env.schema, liveSchema)) {
        return {
          id: env.id,
          reason: 'schema-mismatch' as const,
          status: 'blocked' as const,
        };
      }
      const doc = Object.hasOwn(env.documents, docId)
        ? env.documents[docId]
        : undefined;
      if (!doc) return { status: 'not-found' as const };
      editor.tx(
        (tx) => {
          valueReplace(tx, cloneValue(doc));
        },
        { merge: false, origin: 'document:checkpoint-restore' }
      );
      return {
        docIds: [docId],
        id: env.id,
        status: 'restored' as const,
      };
    },
  };
}
