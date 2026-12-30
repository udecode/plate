import type { DocumentJSON } from '../../core';
import { type DocId, type DocSummary, parseDocId } from '../types';
import {
  assertSafeValueGraph,
  cloneValue,
  getPlainText,
} from '../value-utils.internal';
import { isRecord } from '../values';
import { type WorkspaceGrant, canWriteEntry } from './acl';
import { deepFreezeDocValue, shareImmutableDocRef } from './immutable-document';
import {
  type WorkspaceProjection,
  authorizeAndRedactForGrant,
  ensureSummary,
  resolveDocProjection,
} from './projection';
import type { ShapeSyncRuntime } from './shape-sync';
import type {
  WorkspaceServerStorage,
  WorkspaceServerStorageEntry,
} from './storage';
import type {
  CreateWorkspaceSyncServerOptions,
  WorkspacePutDocumentInput,
} from './types';

function requireDocId(rawId: unknown): DocId {
  const docId = parseDocId(rawId);
  if (!docId) throw new TypeError(`Invalid docId "${String(rawId)}"`);
  return docId;
}

function assertWriteGrantLevel(
  grant: WorkspaceGrant | undefined,
  docId: DocId
): void {
  if (
    grant &&
    (grant.access === undefined ||
      (typeof grant.access === 'string' &&
        grant.access !== 'edit' &&
        grant.access !== 'admin'))
  ) {
    throw new Error(`Write denied for doc "${docId}"`);
  }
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

async function runAdmitHook(
  onAdmit: CreateWorkspaceSyncServerOptions['onAdmit'],
  docId: DocId,
  grant: WorkspaceGrant | undefined,
  op: 'delete' | 'put',
  summary: DocSummary
): Promise<void> {
  if (!grant || !onAdmit) return;
  const decision = await onAdmit({ docId, grant, op, summary });
  if (!decision.allow) {
    throw new Error(decision.reason ?? `Write denied for doc "${docId}"`);
  }
}

function buildUpsertEntry(
  docId: DocId,
  restInput: WorkspacePutDocumentInput,
  inputDoc: DocumentJSON | undefined,
  existing: WorkspaceServerStorageEntry | null | undefined,
  prevSummary: DocSummary | null,
  projection?: WorkspaceProjection
): {
  readonly docVal: DocumentJSON | undefined;
  readonly entry: WorkspaceServerStorageEntry;
  readonly summary: DocSummary;
} {
  const now =
    restInput.updatedAt !== undefined && Number.isFinite(restInput.updatedAt)
      ? Math.floor(restInput.updatedAt)
      : Date.now();
  const version = (existing?.version ?? 0) + 1;
  const docVal = inputDoc
    ? deepFreezeDocValue(cloneValue(inputDoc))
    : shareImmutableDocRef(existing?.document);
  const proj =
    inputDoc && docVal
      ? resolveDocProjection(docVal, docId, projection)
      : undefined;
  const bodyText =
    restInput.bodyText ??
    (inputDoc !== undefined
      ? (proj?.bodyText ?? getPlainText(inputDoc.children))
      : prevSummary?.bodyText);
  const properties = restInput.properties
    ? cloneValue(restInput.properties)
    : proj?.properties
      ? cloneValue(proj.properties)
      : (prevSummary?.properties ?? {});
  const sensitivity =
    restInput.sensitivity ?? proj?.sensitivity ?? prevSummary?.sensitivity;

  const summary: DocSummary = {
    aliases: [
      ...(restInput.aliases ?? proj?.aliases ?? prevSummary?.aliases ?? []),
    ],
    ...(bodyText !== undefined ? { bodyText } : {}),
    docId,
    id: docId,
    properties,
    ...(sensitivity !== undefined
      ? { sensitivity: cloneValue(sensitivity) }
      : {}),
    tags: [...(restInput.tags ?? proj?.tags ?? prevSummary?.tags ?? [])],
    title: restInput.title ?? proj?.title ?? prevSummary?.title ?? '',
    updatedAt: now,
    version,
  };
  const entry: WorkspaceServerStorageEntry = {
    docId,
    ...(docVal ? { document: docVal } : {}),
    summary,
    updatedAt: now,
    version,
  };
  return { docVal, entry, summary };
}

export function createServerMutations(params: {
  readonly assertNotDestroyed: () => void;
  readonly onAdmit?: CreateWorkspaceSyncServerOptions['onAdmit'];
  readonly projection?: WorkspaceProjection;
  readonly runtime: ShapeSyncRuntime;
  readonly storage: WorkspaceServerStorage;
}) {
  const { assertNotDestroyed, onAdmit, projection, runtime, storage } = params;
  let mutationQueue: Promise<unknown> = Promise.resolve();

  const enqueueMutation = <T>(fn: () => Promise<T>): Promise<T> => {
    const task = mutationQueue.then(fn);
    mutationQueue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  };

  const putStorageEntry = (
    docId: DocId,
    entry: WorkspaceServerStorageEntry
  ): Promise<void> | void => {
    const withId = { ...entry, docId };
    if (storage.put.length === 1) {
      return (
        storage.put as unknown as (
          e: WorkspaceServerStorageEntry
        ) => Promise<void> | void
      )(withId);
    }
    return storage.put(docId, withId);
  };

  const commitUpsert = (
    docId: DocId,
    docVal: DocumentJSON | undefined,
    summary: DocSummary,
    existing: WorkspaceServerStorageEntry | null | undefined,
    prevSummary: DocSummary | null
  ): void => {
    const prevDocRef = shareImmutableDocRef(existing?.document);
    const entrySeq = runtime.appendLog({
      ...(docVal ? { doc: docVal } : {}),
      docId,
      op: 'upsert',
      ...(prevDocRef ? { prevDoc: prevDocRef } : {}),
      ...(prevSummary ? { prevSummary } : {}),
      summary,
    });
    runtime.broadcastMutation(docId, 'upsert', summary, entrySeq, docVal);
  };

  const openDocument = async (
    rawDocId: string,
    grant?: WorkspaceGrant
  ): Promise<{
    readonly entry: WorkspaceServerStorageEntry;
    readonly rawDoc?: DocumentJSON;
    readonly rawSummary: DocSummary;
  } | null> => {
    assertNotDestroyed();
    const docId = parseDocId(rawDocId);
    if (!docId) return null;
    const existing = await storage.get(docId);
    if (!existing) return null;
    const rawSummary = ensureSummary(docId, existing, projection);
    const rawDoc = shareImmutableDocRef(existing.document);
    if (!grant) {
      return {
        entry: cloneValue({ ...existing, docId, summary: rawSummary }),
        ...(rawDoc !== undefined ? { rawDoc } : {}),
        rawSummary,
      };
    }
    const redacted = authorizeAndRedactForGrant(
      docId,
      rawSummary,
      existing.document,
      grant,
      projection
    );
    if (!redacted) return null;
    return {
      entry: {
        docId,
        ...(redacted.document ? { document: redacted.document } : {}),
        summary: redacted.summary,
        updatedAt: existing.updatedAt ?? rawSummary.updatedAt ?? 0,
        version: existing.version,
      },
      ...(rawDoc !== undefined ? { rawDoc } : {}),
      rawSummary,
    };
  };

  const getDocument = async (
    rawDocId: string,
    grant?: WorkspaceGrant
  ): Promise<WorkspaceServerStorageEntry | null> => {
    const opened = await openDocument(rawDocId, grant);
    return opened?.entry ?? null;
  };

  const putDocument = (
    input: WorkspacePutDocumentInput & {
      readonly grant?: WorkspaceGrant;
      readonly value?: DocumentJSON;
    },
    grantArg?: WorkspaceGrant
  ): Promise<WorkspaceServerStorageEntry> =>
    enqueueMutation(async () => {
      assertNotDestroyed();
      const { grant: embeddedGrant, value: valueAlias, ...restInput } = input;
      const grant = grantArg ?? embeddedGrant;
      const inputDoc = restInput.document ?? valueAlias;
      const docId = requireDocId(restInput.docId ?? restInput.id);

      if (
        restInput.properties !== undefined &&
        !isRecord(restInput.properties)
      ) {
        throw new TypeError('putDocument properties must be a plain object');
      }
      if (
        inputDoc !== undefined &&
        (!isRecord(inputDoc) || !Array.isArray(inputDoc.children))
      ) {
        throw new TypeError(
          'putDocument document must be a DocumentJSON with a children array'
        );
      }
      assertSafeValueGraph(
        {
          ...restInput,
          ...(inputDoc !== undefined ? { document: inputDoc } : {}),
        },
        32,
        'putDocument input'
      );

      assertWriteGrantLevel(grant, docId);
      const existing = await storage.get(docId);
      const prevSummary = existing
        ? ensureSummary(docId, existing, projection)
        : null;
      if (prevSummary) assertWriteAccess(grant, docId, prevSummary);

      const { docVal, entry, summary } = buildUpsertEntry(
        docId,
        restInput,
        inputDoc,
        existing,
        prevSummary,
        projection
      );
      assertWriteAccess(grant, docId, summary);
      await runAdmitHook(onAdmit, docId, grant, 'put', summary);

      await putStorageEntry(docId, entry);
      commitUpsert(docId, docVal, summary, existing, prevSummary);
      return cloneValue(entry);
    });

  const deleteDocument = (
    rawDocId: string,
    grant?: WorkspaceGrant
  ): Promise<boolean> =>
    enqueueMutation(async () => {
      assertNotDestroyed();
      const docId = requireDocId(rawDocId);
      assertWriteGrantLevel(grant, docId);

      const existing = await storage.get(docId);
      if (!existing) {
        assertWriteAccess(grant, docId, null);
        return false;
      }
      const prevSummary = ensureSummary(docId, existing, projection);
      assertWriteAccess(grant, docId, prevSummary);
      await runAdmitHook(onAdmit, docId, grant, 'delete', prevSummary);

      await storage.delete(docId);
      const prevDocRef = shareImmutableDocRef(existing.document);
      const entrySeq = runtime.appendLog({
        docId,
        op: 'delete',
        ...(prevDocRef ? { prevDoc: prevDocRef } : {}),
        prevSummary,
      });
      runtime.broadcastMutation(docId, 'delete', undefined, entrySeq);
      return true;
    });

  const createDoc = (
    input: {
      readonly document?: DocumentJSON;
      readonly id: string;
      readonly initialValue?: DocumentJSON;
      readonly summary?: Readonly<Record<string, unknown>>;
    },
    grant?: WorkspaceGrant
  ): Promise<WorkspaceServerStorageEntry> => {
    const normalized = {
      ...input.summary,
      ...(input.initialValue !== undefined
        ? { document: input.initialValue }
        : input.document !== undefined
          ? { document: input.document }
          : {}),
      id: input.id,
    } as WorkspacePutDocumentInput;

    if (!grant) {
      const docId = parseDocId(normalized.docId ?? normalized.id);
      if (docId) {
        const existingMaybe = storage.get(docId);
        if (!(existingMaybe instanceof Promise)) {
          const prevSummary = existingMaybe
            ? ensureSummary(docId, existingMaybe, projection)
            : null;
          const { docVal, entry, summary } = buildUpsertEntry(
            docId,
            normalized,
            normalized.document,
            existingMaybe,
            prevSummary,
            projection
          );
          const putRes = putStorageEntry(docId, entry);
          commitUpsert(docId, docVal, summary, existingMaybe, prevSummary);
          return putRes instanceof Promise
            ? putRes.then(() => cloneValue(entry))
            : Promise.resolve(cloneValue(entry));
        }
      }
    }
    return putDocument(normalized, grant);
  };

  return {
    createDoc,
    deleteDocument,
    getDocument,
    openDocument,
    putDocument,
  };
}
