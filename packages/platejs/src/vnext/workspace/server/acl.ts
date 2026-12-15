import { cloneValue, type EditorLensPort, isSafeObjectKey } from '../../core';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  fnv1a64Hex,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../core/sensitivity';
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
  readonly clearance?: SensitivityLabel;
  readonly grantGeneration?: number;
  readonly lens?: (
    docId: DocId,
    summary: DocSummary | null
  ) => EditorLensPort | null;
  readonly projectSummary?: (summary: DocSummary) => DocSummary;
  readonly projectionKey?: string;
  readonly scope?: Readonly<Record<string, unknown>>;
  readonly sensitivityLattice?: SensitivityLattice;
}

const VALID_ACCESS_LEVELS = new Set<WorkspaceAccessLevel>([
  'edit',
  'none',
  'read',
  'suggest',
]);

function canonicalJson(value: unknown, depth = 0): string {
  if (depth > 32) return '"[max-depth]"';
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v, depth + 1)).join(',')}]`;
  }
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k], depth + 1)}`)
    .join(',')}}`;
}

export function computeGrantProjectionKey(grant: WorkspaceGrant): string {
  if (
    typeof grant.projectionKey === 'string' &&
    grant.projectionKey.length > 0
  ) {
    return grant.projectionKey;
  }
  const raw = canonicalJson({
    access:
      typeof grant.access === 'function' ? '<fn>' : (grant.access ?? 'none'),
    actor: grant.actor,
    clearance: grant.clearance ?? null,
    hasAllowDoc: typeof grant.allowDoc === 'function',
    hasCanRead: typeof grant.canReadDocument === 'function',
    hasLens: typeof grant.lens === 'function',
    hasProjectSummary: typeof grant.projectSummary === 'function',
    lattice: grant.sensitivityLattice?.fingerprint ?? null,
    scope: grant.scope ?? null,
  });
  return `gk_${fnv1a64Hex(raw)}`;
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

function resolveGrantAccess(
  grant: WorkspaceGrant,
  docId: DocId,
  summary: DocSummary | null
): WorkspaceAccessLevel {
  const raw = grant.access;
  if (raw === undefined) return 'none';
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

function isIdentityLens(lens: EditorLensPort): boolean {
  if (lens.readOnly) return false;
  const def = (
    lens as {
      readonly definition?: Readonly<Record<string, unknown>>;
    }
  ).definition;
  if (!def || typeof def !== 'object') return false;
  return (
    def.readOnly !== true &&
    def.blocks === undefined &&
    def.roots === undefined &&
    def.records === undefined &&
    def.text === undefined &&
    def.stateFields === undefined &&
    def.allowWrite === undefined
  );
}

function matchesGrantScope(
  scope: Readonly<Record<string, unknown>>,
  properties: Readonly<Record<string, unknown>>
): boolean {
  for (const key of Object.keys(scope)) {
    if (!isSafeObjectKey(key) || !Object.hasOwn(scope, key)) return false;
    const expected = scope[key];
    if (expected === undefined) return false;
    const actual = Object.hasOwn(properties, key) ? properties[key] : undefined;
    if (actual !== expected) return false;
  }
  return true;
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
  if (grant.scope && !matchesGrantScope(grant.scope, summary.properties)) {
    return false;
  }
  if (grant.clearance !== undefined && summary.sensitivity !== undefined) {
    const lattice = grant.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
    try {
      if (!lattice.dominates(grant.clearance, summary.sensitivity)) {
        return false;
      }
    } catch {
      return false;
    }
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
      if (lens !== null && !isIdentityLens(lens)) return false;
    } catch {
      return false;
    }
  }
  if (summary && !canReadEntry(grant, summary)) return false;
  return true;
}
