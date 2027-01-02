import type { DocumentJSON } from '../../core';
import { isRecord } from '../../internal/engine-kit';
import type { DocId, DocSummary } from '../types';
import {
  cloneValue,
  getPlainText,
  isPlainRecord,
} from '../value-utils.internal';
import {
  type WorkspaceGrant,
  canReadEntry,
  hasGrantLens,
  isIdentityLens,
  resolveGrantLens,
} from './acl';
import type { WorkspaceServerStorageEntry } from './storage';
import type { CreateWorkspaceSyncServerOptions } from './types';

export type WorkspaceProjection =
  CreateWorkspaceSyncServerOptions['projection'];

/** What one grant may see of a document. */
export interface GrantedDoc {
  readonly document?: DocumentJSON;
  /** Whether a lens hides part of the document. */
  readonly isRedacted: boolean;
  readonly summary: DocSummary;
}

const EMPTY_FIELDS = { aliases: [], properties: {}, tags: [], title: '' };

const readBodyText = (doc: DocumentJSON | undefined): string =>
  Array.isArray(doc?.children) ? getPlainText(doc.children) : '';

export function resolveDocProjection(
  doc: DocumentJSON,
  docId: DocId,
  projection?: WorkspaceProjection
): Partial<DocSummary> | undefined {
  return projection?.project
    ? projection.project(doc, docId)
    : projection?.compute?.({ value: () => doc }, docId);
}

export function ensureSummary(
  docId: DocId,
  entry: WorkspaceServerStorageEntry,
  projection?: WorkspaceProjection
): DocSummary {
  const { document, summary } = entry;
  if (summary) return { ...EMPTY_FIELDS, ...summary, docId, id: docId };
  const projected =
    document && resolveDocProjection(document, docId, projection);
  const bodyText = projected?.bodyText ?? readBodyText(document);
  return {
    aliases: [...(projected?.aliases ?? [])],
    ...(bodyText ? { bodyText } : {}),
    docId,
    id: docId,
    properties: projected?.properties ?? {},
    tags: [...(projected?.tags ?? [])],
    title: projected?.title ?? '',
    updatedAt: entry.updatedAt ?? 0,
    version: entry.version,
  };
}

const isString = (value: unknown): value is string => typeof value === 'string';

const readStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter(isString) : [];

/** The fields that a document gives by itself, so that a lens over the document also covers them. */
function summarizeDoc(
  doc: DocumentJSON,
  docId: DocId,
  projection?: WorkspaceProjection
): Omit<DocSummary, 'docId' | 'id'> {
  const projected = resolveDocProjection(doc, docId, projection);
  const meta: Record<string, unknown> = isRecord(doc.meta) ? doc.meta : {};
  const { links, sensitivity } = projected ?? {};
  const bodyText = projected?.bodyText ?? readBodyText(doc);
  const collection = [projected?.collection, meta.collection].find(isString);
  const title = [projected?.title, meta.title].find(isString);
  const firstBlock = Array.isArray(doc.children)
    ? doc.children.slice(0, 1)
    : [];
  return {
    aliases: readStrings(projected?.aliases ?? meta.aliases),
    ...(bodyText ? { bodyText } : {}),
    ...(collection === undefined ? {} : { collection }),
    ...(links === undefined ? {} : { links: cloneValue(links) }),
    properties: cloneValue(projected?.properties ?? meta),
    ...(sensitivity === undefined
      ? {}
      : { sensitivity: cloneValue(sensitivity) }),
    tags: readStrings(projected?.tags ?? meta.tags),
    title: title ?? getPlainText(firstBlock).trim().slice(0, 120),
  };
}

function applyGrantLens(
  docId: DocId,
  rawSummary: DocSummary,
  doc: DocumentJSON | undefined,
  grant: WorkspaceGrant,
  projection?: WorkspaceProjection
): GrantedDoc {
  const lens = hasGrantLens(grant)
    ? resolveGrantLens(grant, docId, cloneValue(rawSummary))
    : null;
  if (!lens || isIdentityLens(lens)) {
    return {
      ...(doc ? { document: cloneValue(doc) } : {}),
      isRedacted: false,
      summary: { ...cloneValue(rawSummary), docId, id: docId },
    };
  }
  const { summaryRevision, updatedAt, version } = rawSummary;
  const base = {
    docId,
    id: docId,
    ...(summaryRevision === undefined ? {} : { summaryRevision }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(version === undefined ? {} : { version }),
  };
  // Nobody can tell what the lens leaves of a summary without its document, so nothing stays.
  if (!doc) return { isRedacted: true, summary: { ...EMPTY_FIELDS, ...base } };
  const document = lens.projectValue(cloneValue(doc));
  const fields = summarizeDoc(document, docId, projection);
  return { document, isRedacted: true, summary: { ...fields, ...base } };
}

/** What a grant may see of a document, or null when it may not see it. A check, a lens or a projection that throws shows nothing. */
export function authorizeAndRedactForGrant(
  docId: DocId,
  rawSummary: DocSummary,
  doc: DocumentJSON | undefined,
  grant: WorkspaceGrant,
  projection?: WorkspaceProjection
): GrantedDoc | null {
  if (!canReadEntry(grant, rawSummary)) return null;
  try {
    const granted = applyGrantLens(docId, rawSummary, doc, grant, projection);
    if (typeof grant.projectSummary !== 'function') return granted;
    const projected: unknown = grant.projectSummary(
      cloneValue(granted.summary)
    );
    if (!isPlainRecord(projected)) return null;
    const summary = cloneValue(projected) as unknown as DocSummary;
    return { ...granted, summary: { ...summary, docId, id: docId } };
  } catch {
    return null;
  }
}
