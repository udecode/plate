import type { DocumentJSON } from '../../core';
import { isRecord } from '../../internal/engine-kit';
import { type DocId, type DocSummary, parseDocId } from '../types';
import {
  assertSafeValueGraph,
  cloneValue,
  getPlainText,
} from '../value-utils.internal';
import { type WorkspaceGrant, canWriteEntry } from './acl';
import { shareImmutableDoc } from './immutable-document';
import {
  authorizeAndRedactForGrant,
  ensureSummary,
  resolveDocProjection,
} from './projection';
import type { ShapeSyncRuntime } from './shape-sync';
import {
  type Awaitable,
  type WorkspaceServerStorage,
  type WorkspaceServerStorageEntry,
  isThenable,
  whenReady,
} from './storage';
import type {
  CreateWorkspaceSyncServerOptions,
  WorkspacePutDocumentInput,
  WorkspaceSyncServer,
} from './types';

/** Gives the grant of this moment. */
type ReadGrant = () => WorkspaceGrant | undefined;
type StoredEntry = WorkspaceServerStorageEntry | null | undefined;

interface PutInput extends WorkspacePutDocumentInput {
  readonly grant?: WorkspaceGrant;
  readonly value?: DocumentJSON;
}

interface OpenedDoc {
  readonly entry: WorkspaceServerStorageEntry;
  readonly rawDoc?: DocumentJSON;
  readonly rawSummary: DocSummary;
}

export type ServerMutations = ReturnType<typeof createServerMutations>;

function requireDocId(rawId: unknown): DocId {
  const docId = parseDocId(rawId);
  if (!docId) throw new TypeError(`Invalid docId "${String(rawId)}"`);
  return docId;
}

/** Refuses a grant that can't write anything, before the storage tells whether the document is there. */
function assertWriteLevel(
  grant: WorkspaceGrant | undefined,
  docId: DocId
): void {
  const access = grant?.access;
  const canWrite =
    typeof access === 'function' || access === 'edit' || access === 'admin';
  if (grant && !canWrite) throw new Error(`Write denied for doc "${docId}"`);
}

function assertWriteAccess(
  grant: WorkspaceGrant | undefined,
  docId: DocId,
  summary: DocSummary | null
): void {
  if (grant && !canWriteEntry(grant, docId, summary)) {
    throw new Error(`Write denied for doc "${docId}"`);
  }
}

function assertPutInput(
  input: WorkspacePutDocumentInput,
  document: DocumentJSON | undefined
): void {
  if (input.properties !== undefined && !isRecord(input.properties)) {
    throw new TypeError('putDocument properties must be a plain object');
  }
  if (
    document !== undefined &&
    (!isRecord(document) || !Array.isArray(document.children))
  ) {
    throw new TypeError(
      'putDocument document must be a DocumentJSON with a children array'
    );
  }
  assertSafeValueGraph({ ...input, document }, 32, 'putDocument input');
}

export function createServerMutations({
  assertNotDestroyed,
  onAdmit,
  projection,
  runtime,
  storage,
}: Pick<CreateWorkspaceSyncServerOptions, 'onAdmit' | 'projection'> & {
  readonly assertNotDestroyed: () => void;
  readonly runtime: ShapeSyncRuntime;
  readonly storage: WorkspaceServerStorage;
}) {
  let mutationQueue: Promise<unknown> = Promise.resolve();

  /**
   * Runs writes one after another. `prepare` checks a write and gives what saves it. A peer can get another grant while
   * its write waits, and then that grant has to pass the checks.
   */
  const enqueueWrite = <T>(
    readGrant: ReadGrant,
    prepare: (grant: WorkspaceGrant | undefined) => Promise<() => Awaitable<T>>
  ): Promise<T> => {
    const task = mutationQueue.then(async () => {
      for (;;) {
        assertNotDestroyed();
        const grant = readGrant();
        const save = await prepare(grant);
        if (readGrant() === grant) return save();
      }
    });
    mutationQueue = task.catch(() => {});
    return task;
  };

  const assertAdmitted = async (
    docId: DocId,
    grant: WorkspaceGrant | undefined,
    op: 'delete' | 'put',
    summary: DocSummary
  ): Promise<void> => {
    if (!grant || !onAdmit) return;
    const decision = await onAdmit({ docId, grant, op, summary });
    if (!decision.allow) {
      throw new Error(decision.reason ?? `Write denied for doc "${docId}"`);
    }
  };

  const summarize = (docId: DocId, entry: StoredEntry): DocSummary | null =>
    entry ? ensureSummary(docId, entry, projection) : null;

  /** The entry that a put leaves. What the input doesn't name comes from the document, and then from before. */
  const buildEntry = (
    docId: DocId,
    input: WorkspacePutDocumentInput,
    inputDoc: DocumentJSON | undefined,
    existing: StoredEntry
  ) => {
    const previous = summarize(docId, existing);
    const document = shareImmutableDoc(inputDoc ?? existing?.document);
    const projected =
      inputDoc && document
        ? resolveDocProjection(document, docId, projection)
        : undefined;
    const bodyText =
      input.bodyText ??
      (inputDoc
        ? (projected?.bodyText ?? getPlainText(inputDoc.children))
        : previous?.bodyText);
    const sensitivity =
      input.sensitivity ?? projected?.sensitivity ?? previous?.sensitivity;
    const updatedAt =
      input.updatedAt !== undefined && Number.isFinite(input.updatedAt)
        ? Math.floor(input.updatedAt)
        : Date.now();
    const version = (existing?.version ?? 0) + 1;
    const summary: DocSummary = {
      aliases: [
        ...(input.aliases ?? projected?.aliases ?? previous?.aliases ?? []),
      ],
      ...(bodyText === undefined ? {} : { bodyText }),
      docId,
      id: docId,
      properties: cloneValue(
        input.properties ?? projected?.properties ?? previous?.properties ?? {}
      ),
      ...(sensitivity ? { sensitivity: cloneValue(sensitivity) } : {}),
      tags: [...(input.tags ?? projected?.tags ?? previous?.tags ?? [])],
      title: input.title ?? projected?.title ?? previous?.title ?? '',
      updatedAt,
      version,
    };
    return {
      docId,
      ...(document ? { document } : {}),
      summary,
      updatedAt,
      version,
    };
  };

  const putStorageEntry = (
    entry: ReturnType<typeof buildEntry>
  ): Awaitable<void> => {
    // A storage whose `put` takes one argument reads the id from the entry.
    const put = storage.put as (...args: readonly unknown[]) => Awaitable<void>;
    return storage.put.length === 1
      ? put.call(storage, entry)
      : storage.put(entry.docId, entry);
  };

  const saveEntry = (
    entry: ReturnType<typeof buildEntry>,
    existing: StoredEntry
  ): Awaitable<WorkspaceServerStorageEntry> =>
    whenReady(putStorageEntry(entry), () => {
      const { docId, document, summary } = entry;
      runtime.publish({
        doc: document,
        docId,
        prevDoc: shareImmutableDoc(existing?.document),
        prevSummary: summarize(docId, existing) ?? undefined,
        summary,
      });
      return cloneValue(entry);
    });

  const openDocument = async (
    rawDocId: string,
    grant?: WorkspaceGrant
  ): Promise<OpenedDoc | null> => {
    assertNotDestroyed();
    const docId = parseDocId(rawDocId);
    const existing = docId && (await storage.get(docId));
    if (!docId || !existing) return null;
    const rawSummary = ensureSummary(docId, existing, projection);
    const rawDoc = shareImmutableDoc(existing.document);
    if (!grant) {
      const entry = cloneValue({ ...existing, docId, summary: rawSummary });
      return { entry, rawDoc, rawSummary };
    }
    const granted = authorizeAndRedactForGrant(
      docId,
      rawSummary,
      existing.document,
      grant,
      projection
    );
    if (!granted) return null;
    const { document, summary } = granted;
    const entry = {
      docId,
      ...(document ? { document } : {}),
      summary,
      updatedAt: existing.updatedAt ?? rawSummary.updatedAt ?? 0,
      version: existing.version,
    };
    return { entry, rawDoc, rawSummary };
  };

  const putDocument = (
    { grant: inputGrant, value, ...fields }: PutInput,
    readGrant: ReadGrant
  ): Promise<WorkspaceServerStorageEntry> =>
    enqueueWrite(readGrant, async (liveGrant) => {
      const grant = liveGrant ?? inputGrant;
      const document = fields.document ?? value;
      const docId = requireDocId(fields.docId ?? fields.id);
      assertPutInput(fields, document);
      assertWriteLevel(grant, docId);
      const existing = await storage.get(docId);
      const previous = summarize(docId, existing);
      if (previous) assertWriteAccess(grant, docId, previous);
      const entry = buildEntry(docId, fields, document, existing);
      assertWriteAccess(grant, docId, entry.summary);
      await assertAdmitted(docId, grant, 'put', entry.summary);
      return () => {
        // The `access` of a grant can be a function that answers differently now.
        if (previous) assertWriteAccess(grant, docId, previous);
        assertWriteAccess(grant, docId, entry.summary);
        return saveEntry(entry, existing);
      };
    });

  const deleteDocument = (
    rawDocId: string,
    readGrant: ReadGrant
  ): Promise<boolean> =>
    enqueueWrite(readGrant, async (grant) => {
      const docId = requireDocId(rawDocId);
      assertWriteLevel(grant, docId);
      const existing = await storage.get(docId);
      const prevSummary = summarize(docId, existing);
      assertWriteAccess(grant, docId, prevSummary);
      if (!existing || !prevSummary) return () => false;
      await assertAdmitted(docId, grant, 'delete', prevSummary);
      return async () => {
        assertWriteAccess(grant, docId, prevSummary);
        await storage.delete(docId);
        const prevDoc = shareImmutableDoc(existing.document);
        runtime.publish({ docId, prevDoc, prevSummary });
        return true;
      };
    });

  const createDoc: WorkspaceSyncServer['createDoc'] = async (input, grant) => {
    const document = input.initialValue ?? input.document;
    const fields: WorkspacePutDocumentInput = {
      ...input.summary,
      ...(document === undefined ? {} : { document }),
      id: input.id,
    };
    const docId = parseDocId(fields.docId ?? fields.id);
    if (!grant && docId) {
      assertNotDestroyed();
      // The server itself sees what it created in the same tick when the storage answers at once.
      const existing = storage.get(docId);
      if (!isThenable(existing)) {
        const entry = buildEntry(docId, fields, fields.document, existing);
        return saveEntry(entry, existing);
      }
    }
    return putDocument(fields, () => grant);
  };

  return {
    createDoc,
    deleteDocument,
    getDocument: async (docId: string, grant?: WorkspaceGrant) => {
      const opened = await openDocument(docId, grant);
      return opened?.entry ?? null;
    },
    openDocument,
    putDocument,
  };
}
