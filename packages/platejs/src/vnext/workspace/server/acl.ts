import { cloneValue, type EditorLensPort } from '../../core';
import { fnv1a64Hex } from '../../core/sensitivity';
import type { DocId, DocSummary, ShapeSpec } from '../types';

/** Workspace-level access granted to a principal. */
export type WorkspaceAccessLevel = 'edit' | 'none' | 'read' | 'suggest';

/** Fail-closed grant governing Shape visibility, summary redaction, and writes. */
export interface WorkspaceGrant {
  readonly access?:
    | WorkspaceAccessLevel
    | ((docId: DocId, summary: DocSummary | null) => WorkspaceAccessLevel);
  readonly actor: string;
  readonly allowDoc?: (summary: DocSummary) => boolean;
  readonly canReadDocument?: (
    docId: DocId,
    summary: DocSummary | null
  ) => boolean;
  readonly canWriteDocument?: (
    docId: DocId,
    summary: DocSummary | null
  ) => boolean;
  readonly grantGeneration?: number;
  readonly lens?: (
    docId: DocId,
    summary: DocSummary | null
  ) => EditorLensPort | null;
  readonly projectSummary?: (summary: DocSummary) => DocSummary;
  readonly projectionKey?: string;
  readonly scope?: Readonly<Record<string, unknown>>;
}

const VALID_ACCESS_LEVELS = new Set<WorkspaceAccessLevel>([
  'edit',
  'none',
  'read',
  'suggest',
]);

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  }
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`)
    .join(',')}}`;
}

export function computeShapeHandle(
  shape: ShapeSpec,
  projectionKey: string
): string {
  const canonical = canonicalJson({
    kind: shape.kind ?? 'docs',
    limit: shape.limit ?? null,
    projectionKey,
    where: shape.where ?? null,
  });
  return `shp_${fnv1a64Hex(canonical)}`;
}

export function resolveGrantAccess(
  grant: WorkspaceGrant,
  docId: DocId,
  summary: DocSummary | null
): WorkspaceAccessLevel {
  const raw = grant.access;
  if (raw === undefined) return 'read';
  if (typeof raw === 'function') {
    try {
      const level = raw(docId, summary);
      return VALID_ACCESS_LEVELS.has(level) ? level : 'none';
    } catch {
      return 'none';
    }
  }
  return VALID_ACCESS_LEVELS.has(raw) ? raw : 'none';
}

function canReadEntry(grant: WorkspaceGrant, summary: DocSummary): boolean {
  if (resolveGrantAccess(grant, summary.id, summary) === 'none') return false;
  if (typeof grant.canReadDocument === 'function') {
    try {
      if (!grant.canReadDocument(summary.id, summary)) return false;
    } catch {
      return false;
    }
  }
  if (typeof grant.allowDoc === 'function') {
    try {
      if (!grant.allowDoc(summary)) return false;
    } catch {
      return false;
    }
  }
  if (
    grant.scope &&
    Object.hasOwn(grant.scope, 'tenant') &&
    summary.properties.tenant !== grant.scope.tenant
  ) {
    return false;
  }
  return true;
}

export function projectSummaryForGrant(
  grant: WorkspaceGrant,
  summary: DocSummary
): DocSummary | null {
  if (!canReadEntry(grant, summary)) return null;
  if (typeof grant.projectSummary !== 'function') {
    return cloneValue(summary);
  }
  try {
    return cloneValue(grant.projectSummary(cloneValue(summary)));
  } catch {
    return null;
  }
}

export function canWriteEntry(
  grant: WorkspaceGrant,
  docId: DocId,
  summary: DocSummary | null
): boolean {
  const level = resolveGrantAccess(grant, docId, summary);
  if (level !== 'edit') return false;
  if (typeof grant.canWriteDocument === 'function') {
    try {
      if (!grant.canWriteDocument(docId, summary)) return false;
    } catch {
      return false;
    }
  }
  if (typeof grant.lens === 'function') {
    try {
      const lens = grant.lens(docId, summary);
      if (lens?.readOnly) return false;
    } catch {
      return false;
    }
  }
  if (summary && !canReadEntry(grant, summary)) return false;
  return true;
}
