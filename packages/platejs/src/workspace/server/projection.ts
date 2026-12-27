import {
  type DocumentValue,
  cloneValue,
  getPlainText,
  isSafeObjectKey,
} from '../../core';
import { isPlainRecord } from '../../core/step-validate';
import type { DocId, DocSummary } from '../types';
import {
  type WorkspaceGrant,
  hasGrantLens,
  isIdentityLens,
  projectSummaryForGrant,
  resolveGrantLens,
} from './acl';
import type { WorkspaceServerStorageEntry } from './storage';
import type { CreateWorkspaceSyncServerOptions } from './types';

export type WorkspaceProjection =
  CreateWorkspaceSyncServerOptions['projection'];

export function resolveDocProjection(
  doc: DocumentValue,
  docId: DocId,
  projection?: WorkspaceProjection
): Partial<DocSummary> | undefined {
  if (projection?.project) return projection.project(doc, docId);
  if (projection?.compute) {
    return projection.compute({ value: () => doc }, docId);
  }
  return undefined;
}

export function ensureSummary(
  docId: DocId,
  entry: WorkspaceServerStorageEntry,
  projection?: WorkspaceProjection
): DocSummary {
  if (entry.summary) {
    return {
      aliases: [],
      properties: {},
      tags: [],
      title: '',
      ...entry.summary,
      docId,
      id: docId,
    };
  }
  const projected = entry.document
    ? resolveDocProjection(entry.document, docId, projection)
    : undefined;
  const bodyText =
    projected?.bodyText ??
    (entry.document && Array.isArray(entry.document.children)
      ? getPlainText(entry.document.children)
      : undefined);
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

export function hasActiveGrantLens(
  grant: WorkspaceGrant,
  docId: DocId,
  rawSummary: DocSummary
): boolean {
  if (!hasGrantLens(grant)) return false;
  try {
    const lens = resolveGrantLens(grant, docId, cloneValue(rawSummary));
    return lens !== null && !isIdentityLens(lens);
  } catch {
    return true;
  }
}

function readStringList(
  projected: readonly string[] | undefined,
  fallback: unknown
): string[] {
  if (projected) return [...projected];
  return Array.isArray(fallback)
    ? fallback.filter((v): v is string => typeof v === 'string')
    : [];
}

function projectDocSummaryFields(
  doc: DocumentValue,
  docId: DocId,
  projection?: WorkspaceProjection
): {
  readonly aliases: readonly string[];
  readonly bodyText?: string;
  readonly collection?: string;
  readonly links?: DocSummary['links'];
  readonly properties: Readonly<Record<string, unknown>>;
  readonly sensitivity?: DocSummary['sensitivity'];
  readonly tags: readonly string[];
  readonly title: string;
} {
  const projected = resolveDocProjection(doc, docId, projection);
  const plainBody = Array.isArray(doc.children)
    ? getPlainText(doc.children)
    : '';
  const bodyText =
    projected?.bodyText ?? (plainBody.length > 0 ? plainBody : undefined);
  const { meta } = doc;
  const title =
    typeof projected?.title === 'string'
      ? projected.title
      : meta && typeof meta.title === 'string'
        ? meta.title
        : Array.isArray(doc.children) && doc.children.length > 0
          ? getPlainText([doc.children[0]]).trim().slice(0, 120)
          : '';
  let properties: Readonly<Record<string, unknown>>;
  if (projected?.properties) {
    properties = cloneValue(projected.properties);
  } else {
    const copied: Record<string, unknown> = {};
    if (meta && typeof meta === 'object') {
      for (const key of Object.keys(meta)) {
        if (!isSafeObjectKey(key) || !Object.hasOwn(meta, key)) continue;
        copied[key] = cloneValue(meta[key]);
      }
    }
    properties = copied;
  }
  const collection =
    typeof projected?.collection === 'string'
      ? projected.collection
      : typeof meta?.collection === 'string'
        ? meta.collection
        : undefined;
  return {
    aliases: readStringList(projected?.aliases, meta?.aliases),
    ...(bodyText !== undefined && bodyText.length > 0 ? { bodyText } : {}),
    ...(collection !== undefined ? { collection } : {}),
    ...(projected?.links !== undefined
      ? { links: cloneValue(projected.links) }
      : {}),
    properties,
    ...(projected?.sensitivity !== undefined
      ? { sensitivity: cloneValue(projected.sensitivity) }
      : {}),
    tags: readStringList(projected?.tags, meta?.tags),
    title,
  };
}

function redactSummaryWithLens(
  docId: DocId,
  rawSummary: DocSummary,
  doc: DocumentValue | undefined,
  grant: WorkspaceGrant,
  projection?: WorkspaceProjection
): { readonly document?: DocumentValue; readonly summary: DocSummary } | null {
  const passThrough = () => ({
    ...(doc ? { document: cloneValue(doc) } : {}),
    summary: { ...cloneValue(rawSummary), docId, id: docId },
  });
  if (!hasGrantLens(grant)) return passThrough();
  try {
    const lens = resolveGrantLens(grant, docId, cloneValue(rawSummary));
    if (!lens || isIdentityLens(lens)) return passThrough();
    const metaSuffix = {
      ...(rawSummary.summaryRevision !== undefined
        ? { summaryRevision: rawSummary.summaryRevision }
        : {}),
      ...(rawSummary.updatedAt !== undefined
        ? { updatedAt: rawSummary.updatedAt }
        : {}),
      ...(rawSummary.version !== undefined
        ? { version: rawSummary.version }
        : {}),
    };
    if (doc) {
      const nextDoc = lens.projectValue(cloneValue(doc));
      const reprojected = projectDocSummaryFields(nextDoc, docId, projection);
      return {
        document: nextDoc,
        summary: {
          ...reprojected,
          aliases: [...reprojected.aliases],
          docId,
          id: docId,
          tags: [...reprojected.tags],
          ...metaSuffix,
        },
      };
    }
    // Without the document tree, a non-identity lens cannot verify block-derived fields; fail closed.
    return {
      summary: {
        aliases: [],
        docId,
        id: docId,
        properties: {},
        tags: [],
        title: '',
        ...metaSuffix,
      },
    };
  } catch {
    return null;
  }
}

export function authorizeAndRedactForGrant(
  docId: DocId,
  rawSummary: DocSummary,
  doc: DocumentValue | undefined,
  grant: WorkspaceGrant,
  projection?: WorkspaceProjection
): { readonly document?: DocumentValue; readonly summary: DocSummary } | null {
  const readCheck = projectSummaryForGrant(
    { ...grant, projectSummary: undefined },
    rawSummary
  );
  if (!readCheck) return null;
  const redacted = redactSummaryWithLens(
    docId,
    rawSummary,
    doc,
    grant,
    projection
  );
  if (!redacted) return null;
  if (typeof grant.projectSummary !== 'function') return redacted;
  try {
    const projected: unknown = grant.projectSummary(
      cloneValue(redacted.summary)
    );
    if (!isPlainRecord(projected)) return null;
    const cloned = cloneValue(projected) as unknown as DocSummary;
    return {
      ...(redacted.document !== undefined
        ? { document: redacted.document }
        : {}),
      summary: { ...cloned, docId, id: docId },
    };
  } catch {
    return null;
  }
}
