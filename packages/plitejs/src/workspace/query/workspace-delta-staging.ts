import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import { WorkspaceError } from '../errors';
import type {
  DocId,
  DocSummary,
  Workspace,
  WorkspaceDelta,
  WorkspaceDocDelta,
} from '../types';
import { WorkspaceQueryError } from './errors';
import {
  computeDocContentHash,
  computeRecordsFingerprint,
  extractPublicDocumentRecords,
  serializeSummaryJson,
} from './extract';
import type {
  BodyTextExtractor,
  WorkspaceQueryIngestBatch,
  WorkspaceQueryIngestDoc,
  WorkspaceQueryStore,
} from './types';

export const isBenignColdReadError = (error: unknown): boolean =>
  error instanceof WorkspaceError &&
  (error.code === 'destroyed' ||
    error.code === 'doc-not-found' ||
    error.code === 'doc-unavailable');

export const awaitWithAbort = <T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined
): Promise<T> => {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(
      new WorkspaceQueryError('aborted', 'Workspace query aborted.')
    );
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new WorkspaceQueryError('aborted', 'Workspace query aborted.'));
    };

    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    );
  });
};

export type SyncWorkspaceDocSnapshot = Readonly<{
  bodyText: string;
  document?: EditorDocumentValue;
  records: Readonly<Record<string, Readonly<Record<string, string>>>>;
}>;

export const readSyncWorkspaceDoc = <TEditor extends EditorRuntimeCarrier>(
  workspace: Workspace<TEditor>,
  docId: DocId,
  bodyTextExtractor: BodyTextExtractor,
  includeDocument = false
): SyncWorkspaceDocSnapshot | null => {
  const handle = workspace.doc(docId);
  const editor = handle.editor();

  if (editor === null) return null;
  const value = (editor as unknown as Editor).read.value();

  return {
    bodyText: bodyTextExtractor(value, docId),
    ...(includeDocument ? { document: value } : {}),
    records: extractPublicDocumentRecords(value),
  };
};

type StagedDeltaEntry =
  | Readonly<{ kind: 'clear' }>
  | Readonly<{ docId: DocId; kind: 'remove' }>
  | Readonly<{ kind: 'invalidate-content'; summary: DocSummary }>
  | Readonly<{
      bodyChanged: boolean;
      bodyText?: string;
      docId: DocId;
      document?: EditorDocumentValue;
      kind: 'upsert';
      needsColdRead: boolean;
      recordDelta: Extract<
        WorkspaceDocDelta,
        { kind: 'upsert' }
      >['recordDelta'];
      recordsSync?: Readonly<Record<string, Readonly<Record<string, string>>>>;
      summary: DocSummary;
    }>;

export type StagedDeltaPacket = Readonly<{
  deltaSeq: number;
  entries: readonly StagedDeltaEntry[];
  extractionError?: unknown;
  grantGeneration: number;
}>;

export const stageWorkspaceDelta = (
  workspace: Workspace<EditorRuntimeCarrier>,
  delta: WorkspaceDelta,
  bodyTextExtractor: BodyTextExtractor,
  storeBlocks = false
): StagedDeltaPacket => {
  const entries: StagedDeltaEntry[] = [];

  try {
    for (const entry of delta.entries) {
      if (entry.kind === 'clear') {
        entries.push({ kind: 'clear' });
        continue;
      }
      if (entry.kind === 'remove') {
        entries.push({ docId: entry.docId, kind: 'remove' });
        continue;
      }
      if (entry.kind === 'invalidate-content') {
        entries.push({ kind: 'invalidate-content', summary: entry.summary });
        continue;
      }

      const editor = workspace.doc(entry.docId).editor();

      if (editor !== null) {
        const value = (editor as unknown as Editor).read.value();

        entries.push({
          bodyChanged: entry.bodyChanged,
          bodyText: entry.bodyChanged
            ? bodyTextExtractor(value, entry.docId)
            : undefined,
          docId: entry.docId,
          ...(storeBlocks && entry.bodyChanged ? { document: value } : {}),
          kind: 'upsert',
          needsColdRead: false,
          recordDelta: entry.recordDelta,
          recordsSync:
            entry.recordDelta.kind === 'replace'
              ? extractPublicDocumentRecords(value)
              : undefined,
          summary: entry.summary,
        });
      } else {
        entries.push({
          bodyChanged: entry.bodyChanged,
          docId: entry.docId,
          kind: 'upsert',
          needsColdRead:
            entry.bodyChanged || entry.recordDelta.kind === 'replace',
          recordDelta: entry.recordDelta,
          summary: entry.summary,
        });
      }
    }

    return {
      deltaSeq: delta.deltaSeq,
      entries,
      grantGeneration: delta.grantGeneration,
    };
  } catch (error) {
    return {
      deltaSeq: delta.deltaSeq,
      entries: [],
      extractionError: error,
      grantGeneration: delta.grantGeneration,
    };
  }
};

export type ExistingReconcileEntry = Readonly<{
  contentHash?: string | null;
  hasContent?: boolean;
  summaryJson: string;
}>;

type StoreReconcileMetaReader = () => Promise<
  ReadonlyArray<
    Readonly<{
      contentHash: string | null;
      docId: DocId;
      hasContent: boolean;
      summaryJson: string;
    }>
  >
>;

const STORE_RECONCILE_META_READERS = new WeakMap<
  WorkspaceQueryStore,
  StoreReconcileMetaReader
>();

export const registerStoreReconcileMetaReader = (
  store: WorkspaceQueryStore,
  reader: StoreReconcileMetaReader
): void => {
  STORE_RECONCILE_META_READERS.set(store, reader);
};

export const getStoreReconcileMetaReader = (
  store: WorkspaceQueryStore
): StoreReconcileMetaReader | undefined =>
  STORE_RECONCILE_META_READERS.get(store);

export const buildWorkspaceReconcileBatch = async (
  options: Readonly<{
    bodyTextExtractor: BodyTextExtractor;
    existingById: ReadonlyMap<DocId, ExistingReconcileEntry>;
    initialHydrated: ReadonlyMap<DocId, SyncWorkspaceDocSnapshot>;
    initialSummaries: readonly DocSummary[];
    storeBlocks: boolean;
    workspace: Workspace<EditorRuntimeCarrier>;
  }>
): Promise<WorkspaceQueryIngestBatch> => {
  const {
    bodyTextExtractor,
    existingById,
    initialHydrated,
    initialSummaries,
    storeBlocks,
    workspace,
  } = options;
  const currentIds = new Set<DocId>();
  const upserts: WorkspaceQueryIngestDoc[] = [];
  const invalidateContent: DocSummary[] = [];

  for (const summary of initialSummaries) {
    currentIds.add(summary.id);
    const summaryJson = serializeSummaryJson(summary);
    const existing = existingById.get(summary.id);
    const hydrated = initialHydrated.get(summary.id);

    if (hydrated !== undefined) {
      const nextHash = computeDocContentHash(
        summaryJson,
        hydrated.bodyText,
        computeRecordsFingerprint(hydrated.records)
      );

      if (
        existing === undefined ||
        existing.contentHash === undefined ||
        existing.summaryJson !== summaryJson ||
        existing.contentHash !== nextHash
      ) {
        upserts.push({
          bodyText: hydrated.bodyText,
          ...(storeBlocks && hydrated.document !== undefined
            ? { document: hydrated.document }
            : {}),
          recordSync: { kind: 'replace', records: hydrated.records },
          summary,
        });
      }
      continue;
    }

    let coldDoc: EditorDocumentValue | null = null;

    try {
      coldDoc = await workspace.readDocument(summary.id);
    } catch (error) {
      if (!isBenignColdReadError(error)) {
        throw error;
      }
      coldDoc = null;
    }
    if (coldDoc !== null) {
      const bodyText = bodyTextExtractor(coldDoc, summary.id);
      const records = extractPublicDocumentRecords(coldDoc);
      const nextHash = computeDocContentHash(
        summaryJson,
        bodyText,
        computeRecordsFingerprint(records)
      );

      if (
        existing === undefined ||
        existing.contentHash === undefined ||
        existing.summaryJson !== summaryJson ||
        existing.contentHash !== nextHash
      ) {
        upserts.push({
          bodyText,
          ...(storeBlocks ? { document: coldDoc } : {}),
          recordSync: { kind: 'replace', records },
          summary,
        });
      }
    } else if (
      existing !== undefined &&
      (existing.hasContent === undefined || existing.hasContent)
    ) {
      invalidateContent.push(summary);
    } else if (existing === undefined || existing.summaryJson !== summaryJson) {
      upserts.push({ summary });
    }
  }

  const removes: DocId[] = [];

  for (const docId of existingById.keys()) {
    if (!currentIds.has(docId)) {
      removes.push(docId);
    }
  }

  return { invalidateContent, removes, upserts };
};
