import {
  getEditorDocumentShapeIssueMessage,
  readEditorDocument,
  readPersistedEnvelope,
} from '../../core/document-shape';
import type { PersistedDocument } from '../../interfaces/editor';
import { isPlainObject } from '../../sync/wire/json';
import type {
  StorageAdapter,
  StorageKey,
} from '../../sync/wire/storage-adapter';
import { WorkspaceError } from '../errors';
import type { DocId, DocSummary, DocSummaryInput } from '../types';
import { parseDocId } from '../url';

export const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
export const DEFAULT_WORKSPACE_NAMESPACE = 'workspace';
export const COHORT_RECORD_VERSION = 4;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export type PersistedCohortEntry =
  | Readonly<{
      deleted: true;
      docSeq: number;
      writerId: string;
    }>
  | Readonly<{
      baseSummaryMeta?: DocSummaryInput;
      chunkId: string;
      deleted?: false;
      docHash: string;
      docSeq: number;
      summary: DocSummary;
      writerId: string;
    }>;

export type SerializedCohortRecord = Readonly<{
  entries: Readonly<Record<string, PersistedCohortEntry>>;
  nextIdSeq: number;
  seq: number;
  version: typeof COHORT_RECORD_VERSION;
  writerId: string;
}>;

export const generateWriterId = (): string => {
  const bytes = new Uint8Array(8);

  crypto.getRandomValues(bytes);
  let hex = '';

  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }

  return `w-${hex}`;
};

export const padCohortSeq = (seq: number): string =>
  String(seq).padStart(12, '0');

export const decodeJsonStrict = (
  bytes: Uint8Array,
  context: string,
  docId?: DocId
): unknown => {
  try {
    return JSON.parse(UTF8_DECODER.decode(bytes));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);

    throw new WorkspaceError(
      'corrupt-storage',
      `${context}: invalid UTF-8 or JSON (${detail}).`,
      docId ? { docId } : undefined
    );
  }
};

export const compareEntryVersion = (
  a: Readonly<{ docSeq: number; writerId: string }>,
  b: Readonly<{ docSeq: number; writerId: string }>
): number => {
  if (a.docSeq !== b.docSeq) return a.docSeq - b.docSeq;

  return a.writerId < b.writerId ? -1 : a.writerId > b.writerId ? 1 : 0;
};

const isValidWorkspaceLinkRef = (raw: unknown): boolean => {
  if (!isPlainObject(raw)) return false;
  if (raw.kind !== 'embed' && raw.kind !== 'link' && raw.kind !== 'relation') {
    return false;
  }
  if (raw.blockId !== undefined && typeof raw.blockId !== 'string') {
    return false;
  }
  if (raw.label !== undefined && typeof raw.label !== 'string') {
    return false;
  }
  if (raw.root !== undefined && typeof raw.root !== 'string') {
    return false;
  }
  if (
    raw.sourceBlockId !== undefined &&
    typeof raw.sourceBlockId !== 'string'
  ) {
    return false;
  }
  if (raw.resolved === true) {
    return (
      typeof raw.targetId === 'string' &&
      parseDocId(raw.targetId) === raw.targetId
    );
  }
  if (raw.resolved === false) {
    return typeof raw.unresolvedTarget === 'string';
  }

  return false;
};

const isValidDocSummary = (raw: unknown, docId: DocId): raw is DocSummary => {
  if (!isPlainObject(raw)) return false;
  if (raw.id !== docId) return false;
  if (typeof raw.title !== 'string') return false;
  if (raw.collection !== undefined && typeof raw.collection !== 'string') {
    return false;
  }
  if (
    typeof raw.summaryRevision !== 'number' ||
    !Number.isSafeInteger(raw.summaryRevision) ||
    raw.summaryRevision < 1
  ) {
    return false;
  }
  if (
    !Array.isArray(raw.aliases) ||
    !raw.aliases.every((item) => typeof item === 'string')
  ) {
    return false;
  }
  if (
    !Array.isArray(raw.tags) ||
    !raw.tags.every((item) => typeof item === 'string')
  ) {
    return false;
  }
  if (
    !Array.isArray(raw.links) ||
    !raw.links.every((link) => isValidWorkspaceLinkRef(link))
  ) {
    return false;
  }
  if (!isPlainObject(raw.properties)) return false;

  return true;
};

const isValidDocSummaryInput = (raw: unknown): raw is DocSummaryInput => {
  if (!isPlainObject(raw)) return false;
  if (raw.title !== undefined && typeof raw.title !== 'string') return false;
  if (raw.collection !== undefined && typeof raw.collection !== 'string') {
    return false;
  }
  if (
    raw.aliases !== undefined &&
    (!Array.isArray(raw.aliases) ||
      !raw.aliases.every((item) => typeof item === 'string'))
  ) {
    return false;
  }
  if (
    raw.tags !== undefined &&
    (!Array.isArray(raw.tags) ||
      !raw.tags.every((item) => typeof item === 'string'))
  ) {
    return false;
  }
  if (
    raw.links !== undefined &&
    (!Array.isArray(raw.links) ||
      !raw.links.every((link) => isValidWorkspaceLinkRef(link)))
  ) {
    return false;
  }
  if (raw.properties !== undefined && !isPlainObject(raw.properties)) {
    return false;
  }

  return true;
};

const parseCohortEntry = (
  raw: unknown,
  docId: DocId
): PersistedCohortEntry | null => {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.docSeq !== 'number' ||
    !Number.isSafeInteger(raw.docSeq) ||
    raw.docSeq < 1 ||
    typeof raw.writerId !== 'string' ||
    raw.writerId.length === 0
  ) {
    return null;
  }
  if (raw.deleted === true) {
    return {
      deleted: true,
      docSeq: raw.docSeq,
      writerId: raw.writerId,
    };
  }
  if (raw.deleted !== undefined && raw.deleted !== false) {
    return null;
  }
  if (typeof raw.docHash !== 'string' || typeof raw.chunkId !== 'string') {
    return null;
  }
  const hasBody = raw.docHash.length > 0;

  if (hasBody) {
    if (!SHA256_HEX_RE.test(raw.docHash) || raw.chunkId.length === 0) {
      return null;
    }
  } else if (raw.chunkId.length !== 0) {
    return null;
  }

  if (!isValidDocSummary(raw.summary, docId)) {
    return null;
  }
  if (
    raw.baseSummaryMeta !== undefined &&
    !isValidDocSummaryInput(raw.baseSummaryMeta)
  ) {
    return null;
  }

  return {
    ...(raw.baseSummaryMeta !== undefined
      ? { baseSummaryMeta: raw.baseSummaryMeta }
      : {}),
    chunkId: raw.chunkId,
    docHash: raw.docHash,
    docSeq: raw.docSeq,
    summary: raw.summary,
    writerId: raw.writerId,
  };
};

const parseCohortRecord = (raw: unknown): SerializedCohortRecord | null => {
  if (!isPlainObject(raw)) return null;
  if (
    raw.version !== COHORT_RECORD_VERSION ||
    typeof raw.seq !== 'number' ||
    !Number.isSafeInteger(raw.seq) ||
    raw.seq < 1 ||
    typeof raw.nextIdSeq !== 'number' ||
    !Number.isSafeInteger(raw.nextIdSeq) ||
    raw.nextIdSeq < 0 ||
    typeof raw.writerId !== 'string' ||
    raw.writerId.length === 0 ||
    !isPlainObject(raw.entries)
  ) {
    return null;
  }

  const entries: Record<string, PersistedCohortEntry> = {};

  for (const [rawId, rawEntry] of Object.entries(raw.entries)) {
    const id = parseDocId(rawId);

    if (!id || id !== rawId) return null;
    const parsedEntry = parseCohortEntry(rawEntry, id);

    if (!parsedEntry) return null;
    entries[id] = parsedEntry;
  }

  return {
    entries,
    nextIdSeq: raw.nextIdSeq,
    seq: raw.seq,
    version: COHORT_RECORD_VERSION,
    writerId: raw.writerId,
  };
};

export const validatePersistedEnvelopePayload = (
  raw: unknown,
  docId: DocId
): PersistedDocument => {
  try {
    const envelope = readPersistedEnvelope(raw);

    readEditorDocument(envelope.document, (issue) => {
      throw new Error(getEditorDocumentShapeIssueMessage(issue));
    });

    return raw as PersistedDocument;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);

    throw new WorkspaceError(
      'corrupt-storage',
      `Persisted document envelope for "${docId}" is corrupt: ${detail}`,
      { docId }
    );
  }
};

export const scanCohortRecords = async (
  storage: StorageAdapter,
  namespace: string
): Promise<
  Readonly<{
    maxIdSeq: number;
    maxSeq: number;
    recordsByKey: ReadonlyArray<
      Readonly<{ key: StorageKey; record: SerializedCohortRecord }>
    >;
    winningByDoc: ReadonlyMap<DocId, PersistedCohortEntry>;
  }>
> => {
  const chunks = await storage.loadRange([namespace, 'cohorts']);
  const recordsByKey: Array<
    Readonly<{ key: StorageKey; record: SerializedCohortRecord }>
  > = [];
  const winningByDoc = new Map<DocId, PersistedCohortEntry>();
  let maxSeq = 0;
  let maxIdSeq = 0;

  for (const chunk of chunks) {
    const keyLabel = chunk.key.join('/');
    const decoded = decodeJsonStrict(
      chunk.data,
      `Corrupt workspace cohort manifest "${keyLabel}"`
    );
    const parsed = parseCohortRecord(decoded);

    if (!parsed) {
      throw new WorkspaceError(
        'corrupt-storage',
        `Corrupt or unsupported workspace cohort manifest "${keyLabel}".`
      );
    }
    recordsByKey.push({ key: chunk.key, record: parsed });
    if (parsed.seq > maxSeq) maxSeq = parsed.seq;
    if (parsed.nextIdSeq > maxIdSeq) maxIdSeq = parsed.nextIdSeq;

    for (const [rawId, entry] of Object.entries(parsed.entries)) {
      const id = rawId as DocId;
      const prev = winningByDoc.get(id);

      if (!prev || compareEntryVersion(entry, prev) > 0) {
        winningByDoc.set(id, entry);
      }
    }
  }

  return {
    maxIdSeq,
    maxSeq,
    recordsByKey,
    winningByDoc,
  };
};
