import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../core/sensitivity';
import { readDocumentSensitivity } from '../../core/sensitivity-document';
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
  canonicalizeJsonText,
  computeDocContentHash,
  computeRecordsFingerprint,
  extractPublicDocumentRecords,
  serializeSummaryJson,
} from './extract';
import type {
  BodyTextExtractor,
  WorkspaceQueryIngestBatch,
  WorkspaceQueryIngestDoc,
} from './types';

export type InternalIngestDoc = WorkspaceQueryIngestDoc &
  Readonly<{
    docSensitivity?: SensitivityLabel;
    docSensitivityKnown?: boolean;
  }>;

export type InternalIngestBatch = Omit<WorkspaceQueryIngestBatch, 'upserts'> &
  Readonly<{
    upserts?: readonly InternalIngestDoc[];
  }>;

/**
 * Computes monotonic sensitivity over document metadata, primary `.children`, and `.roots`
 * without folding `.records`, so a restricted record does not taint sibling records or doc metadata.
 */
export const readDocBodySensitivity = (
  document: EditorDocumentValue,
  lattice: SensitivityLattice,
  labelProperty: string
): SensitivityLabel | undefined => {
  const raw = document as EditorDocumentValue &
    Readonly<{ meta?: Readonly<Record<string, unknown>> }>;
  const summary = readDocumentSensitivity(
    {
      children: raw.children,
      ...(raw.meta !== undefined ? { meta: raw.meta } : {}),
      ...(raw.roots !== undefined ? { roots: raw.roots } : {}),
    },
    { labelProperty, lattice }
  );

  return lattice.equals(summary.maxLabel, lattice.bottom)
    ? undefined
    : summary.maxLabel;
};

export const joinOptionalSensitivity = (
  a: SensitivityLabel | undefined,
  b: SensitivityLabel | undefined,
  lattice: SensitivityLattice
): SensitivityLabel | undefined => {
  if (a === undefined) return b;
  if (b === undefined) return a;

  return lattice.join(a, b);
};

export const parseStoredSensitivityJson = (
  raw: string | null | undefined,
  lattice: SensitivityLattice
): SensitivityLabel | undefined => {
  if (typeof raw !== 'string' || raw.length === 0) return undefined;
  try {
    return lattice.normalize(JSON.parse(raw));
  } catch {
    return lattice.top;
  }
};

export const resolveEffectiveSummary = (
  summary: DocSummary,
  docBodySensitivity: SensitivityLabel | undefined,
  lattice: SensitivityLattice
): Readonly<{
  effectiveSensitivity: SensitivityLabel | undefined;
  effectiveSummary: DocSummary;
  summaryJson: string;
}> => {
  const summarySens = summary.sensitivity
    ? lattice.normalize(summary.sensitivity)
    : undefined;
  const effectiveSensitivity = joinOptionalSensitivity(
    summarySens,
    docBodySensitivity,
    lattice
  );
  const effectiveSummary =
    effectiveSensitivity !== undefined
      ? Object.freeze({ ...summary, sensitivity: effectiveSensitivity })
      : summary;

  return {
    effectiveSensitivity,
    effectiveSummary,
    summaryJson: serializeSummaryJson(effectiveSummary),
  };
};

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
  docSensitivity: SensitivityLabel | undefined;
  records: Readonly<Record<string, Readonly<Record<string, string>>>>;
}>;

export const readSyncWorkspaceDoc = <TEditor extends EditorRuntimeCarrier>(
  workspace: Workspace<TEditor>,
  docId: DocId,
  bodyTextExtractor: BodyTextExtractor,
  lattice: SensitivityLattice,
  labelProperty: string
): SyncWorkspaceDocSnapshot | null => {
  const handle = workspace.doc(docId);
  const editor = handle.editor();

  if (editor === null) return null;
  const value = (editor as unknown as Editor).read.value();

  return {
    bodyText: bodyTextExtractor(value, docId),
    docSensitivity: readDocBodySensitivity(value, lattice, labelProperty),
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
      docSensitivity?: SensitivityLabel;
      docSensitivityKnown: boolean;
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
  lattice: SensitivityLattice,
  labelProperty: string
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
        const docSensitivity = readDocBodySensitivity(
          value,
          lattice,
          labelProperty
        );

        entries.push({
          bodyChanged: entry.bodyChanged,
          bodyText: entry.bodyChanged
            ? bodyTextExtractor(value, entry.docId)
            : undefined,
          docId: entry.docId,
          ...(docSensitivity !== undefined ? { docSensitivity } : {}),
          docSensitivityKnown: true,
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
          docSensitivityKnown: false,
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
  docSensitivityJson?: string | null;
  hasContent?: boolean;
  summaryJson: string;
}>;

export const buildWorkspaceReconcileBatch = async (
  options: Readonly<{
    bodyTextExtractor: BodyTextExtractor;
    existingById: ReadonlyMap<DocId, ExistingReconcileEntry>;
    initialHydrated: ReadonlyMap<DocId, SyncWorkspaceDocSnapshot>;
    initialSummaries: readonly DocSummary[];
    labelProperty: string;
    lattice: SensitivityLattice;
    workspace: Workspace<EditorRuntimeCarrier>;
  }>
): Promise<InternalIngestBatch> => {
  const {
    bodyTextExtractor,
    existingById,
    initialHydrated,
    initialSummaries,
    labelProperty,
    lattice,
    workspace,
  } = options;
  const currentIds = new Set<DocId>();
  const upserts: InternalIngestDoc[] = [];
  const invalidateContent: DocSummary[] = [];

  for (const summary of initialSummaries) {
    currentIds.add(summary.id);
    const existing = existingById.get(summary.id);
    const hydrated = initialHydrated.get(summary.id);

    if (hydrated !== undefined) {
      const docSensJson =
        hydrated.docSensitivity !== undefined
          ? canonicalizeJsonText(hydrated.docSensitivity)
          : null;
      const { summaryJson } = resolveEffectiveSummary(
        summary,
        hydrated.docSensitivity,
        lattice
      );
      const nextHash = computeDocContentHash(
        summaryJson,
        hydrated.bodyText,
        computeRecordsFingerprint(hydrated.records)
      );

      if (
        existing === undefined ||
        existing.contentHash === undefined ||
        existing.summaryJson !== summaryJson ||
        (existing.docSensitivityJson ?? null) !== docSensJson ||
        existing.contentHash !== nextHash
      ) {
        upserts.push({
          bodyText: hydrated.bodyText,
          ...(hydrated.docSensitivity !== undefined
            ? { docSensitivity: hydrated.docSensitivity }
            : {}),
          docSensitivityKnown: true,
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
      const docSensitivity = readDocBodySensitivity(
        coldDoc,
        lattice,
        labelProperty
      );
      const docSensJson =
        docSensitivity !== undefined
          ? canonicalizeJsonText(docSensitivity)
          : null;
      const { summaryJson } = resolveEffectiveSummary(
        summary,
        docSensitivity,
        lattice
      );
      const nextHash = computeDocContentHash(
        summaryJson,
        bodyText,
        computeRecordsFingerprint(records)
      );

      if (
        existing === undefined ||
        existing.contentHash === undefined ||
        existing.summaryJson !== summaryJson ||
        (existing.docSensitivityJson ?? null) !== docSensJson ||
        existing.contentHash !== nextHash
      ) {
        upserts.push({
          bodyText,
          ...(docSensitivity !== undefined ? { docSensitivity } : {}),
          docSensitivityKnown: true,
          recordSync: { kind: 'replace', records },
          summary,
        });
      }
    } else if (
      existing !== undefined &&
      (existing.hasContent === undefined || existing.hasContent)
    ) {
      invalidateContent.push(summary);
    } else {
      const existingDocSens = parseStoredSensitivityJson(
        existing?.docSensitivityJson,
        lattice
      );
      const { summaryJson } = resolveEffectiveSummary(
        summary,
        existingDocSens,
        lattice
      );

      if (existing === undefined || existing.summaryJson !== summaryJson) {
        upserts.push({ docSensitivityKnown: false, summary });
      }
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
