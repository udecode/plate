import {
  DEFAULT_SENSITIVITY_LATTICE,
  fnv1a64Hex,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../lens/sensitivity';
import type { DocId, DocSummary, ShapeSpec } from '../types';
import {
  cloneValue,
  isSafeObjectKey,
  type WorkspaceLensLike,
} from '../value-utils.internal';
import { canonicalFields } from '../values';

/** Workspace-level access granted to a principal. */
export type WorkspaceAccessLevel =
  | 'admin'
  | 'edit'
  | 'none'
  | 'read'
  | 'suggest';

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
  ) => WorkspaceLensLike | null;
  readonly projectSummary?: (summary: DocSummary) => DocSummary;
  readonly projectionKey?: string;
  readonly scope?: Readonly<Record<string, unknown>>;
  readonly sensitivityLattice?: SensitivityLattice;
}

const VALID_ACCESS_LEVELS = new Set<WorkspaceAccessLevel>([
  'admin',
  'edit',
  'none',
  'read',
  'suggest',
]);

let ephemeralClosureKeySeq = 0;

export function hasGrantLens(grant: WorkspaceGrant): boolean {
  return (
    typeof grant.lens === 'function' ||
    (typeof grant.lens === 'object' && grant.lens !== null)
  );
}

export function resolveGrantLens(
  grant: WorkspaceGrant,
  docId: DocId,
  summary: DocSummary | null
): WorkspaceLensLike | null {
  const { lens } = grant;
  if (lens === undefined || lens === null) return null;
  if (typeof lens === 'function') {
    return lens(docId, summary);
  }
  if (
    typeof lens === 'object' &&
    typeof (lens as { projectValue?: unknown }).projectValue === 'function'
  ) {
    return lens;
  }
  throw new TypeError(
    'Invalid grant.lens: expected WorkspaceLensLike or resolver function'
  );
}

function encodeProjectionValue(value: unknown, depth = 0): string {
  if (depth > 32) return '"[max-depth]"';
  if (value === undefined) return '{"$undef":true}';
  if (value === null) return 'null';
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return '{"$num":"NaN"}';
    if (!Number.isFinite(value)) {
      return value > 0 ? '{"$num":"Infinity"}' : '{"$num":"-Infinity"}';
    }
    if (Object.is(value, -0)) return '{"$num":"-0"}';
    return JSON.stringify(value);
  }
  if (typeof value === 'bigint') {
    return JSON.stringify({ $bigint: value.toString() });
  }
  if (typeof value === 'symbol') {
    return JSON.stringify({ $symbol: value.description ?? '' });
  }
  if (typeof value === 'function') {
    return '{"$fn":true}';
  }
  if (typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isNaN(time)
      ? '{"$date":"Invalid Date"}'
      : JSON.stringify({ $date: value.toISOString() });
  }
  if (value instanceof RegExp) {
    return JSON.stringify({ $regexp: value.source, flags: value.flags });
  }
  if (value instanceof Set) {
    const items = [...value]
      .map((v) => encodeProjectionValue(v, depth + 1))
      .sort();
    return `{"$set":[${items.join(',')}]}`;
  }
  if (value instanceof Map) {
    const entries = [...value.entries()]
      .map(
        ([k, v]) =>
          `[${encodeProjectionValue(k, depth + 1)},${encodeProjectionValue(v, depth + 1)}]`
      )
      .sort();
    return `{"$map":[${entries.join(',')}]}`;
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => encodeProjectionValue(v, depth + 1)).join(',')}]`;
  }
  const rec = value as Record<string, unknown>;
  return `{${canonicalFields(rec, (item) => encodeProjectionValue(item, depth + 1)).join(',')}}`;
}

export function computeGrantProjectionKey(grant: WorkspaceGrant): string {
  const grantGen = grant.grantGeneration ?? 1;
  if (
    typeof grant.projectionKey === 'string' &&
    grant.projectionKey.length > 0
  ) {
    return JSON.stringify([grant.projectionKey, grantGen]);
  }
  const hasUnfingerprintedLattice =
    grant.sensitivityLattice !== undefined &&
    (typeof grant.sensitivityLattice.fingerprint !== 'string' ||
      grant.sensitivityLattice.fingerprint.length === 0);
  const hasClosure =
    typeof grant.access === 'function' ||
    typeof grant.allowDoc === 'function' ||
    typeof grant.canReadDocument === 'function' ||
    hasGrantLens(grant) ||
    typeof grant.projectSummary === 'function' ||
    hasUnfingerprintedLattice;
  const raw = encodeProjectionValue({
    access:
      typeof grant.access === 'function' ? '<fn>' : (grant.access ?? 'none'),
    actor: grant.actor,
    clearance: grant.clearance ?? null,
    grantGeneration: grantGen,
    hasAllowDoc: typeof grant.allowDoc === 'function',
    hasCanRead: typeof grant.canReadDocument === 'function',
    hasLens: hasGrantLens(grant),
    hasProjectSummary: typeof grant.projectSummary === 'function',
    lattice: grant.sensitivityLattice?.fingerprint ?? null,
    scope: grant.scope ?? null,
  });
  // Fail closed for closure-bearing grants lacking an explicit caller-pinned
  // projectionKey so revoked closures can never silently reuse a prior cursor.
  if (hasClosure) {
    ephemeralClosureKeySeq += 1;
    return `gk_closure_${ephemeralClosureKeySeq}_${fnv1a64Hex(raw)}`;
  }
  return `gk_${fnv1a64Hex(raw)}`;
}

export function computeShapeHandle(
  shape: ShapeSpec,
  projectionKey: string
): string {
  const canonical = encodeProjectionValue({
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

export function isIdentityLens(lens: WorkspaceLensLike): boolean {
  if (lens.readOnly) return false;
  const candidate = lens as {
    readonly definition?: Readonly<Record<string, unknown>>;
    readonly isIdentity?: unknown;
    readonly scopeTags?: readonly string[];
  };
  if (typeof candidate.isIdentity === 'boolean' && !candidate.isIdentity) {
    return false;
  }
  if (Array.isArray(candidate.scopeTags) && candidate.scopeTags.length > 0) {
    return false;
  }
  const def = candidate.definition;
  if (!def || typeof def !== 'object') {
    return candidate.isIdentity === true;
  }
  const hasScopeTags = Array.isArray(def.scopeTags)
    ? def.scopeTags.length > 0
    : def.scopeTags !== undefined;
  return (
    def.readOnly !== true &&
    def.blocks === undefined &&
    def.roots === undefined &&
    def.records === undefined &&
    def.text === undefined &&
    (def.stateFields === undefined || def.stateFields === 'allow') &&
    def.allowWrite === undefined &&
    def.projectNodes === undefined &&
    def.projectMeta === undefined &&
    def.projectRecords === undefined &&
    !hasScopeTags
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
      const allowed: unknown = grant.canReadDocument(summary.id, summary);
      if (allowed !== true) return false;
    } catch {
      return false;
    }
  }
  if (typeof grant.allowDoc === 'function') {
    try {
      const allowed: unknown = grant.allowDoc(summary);
      if (allowed !== true) return false;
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
  if (level !== 'edit' && level !== 'admin') return false;
  if (typeof grant.canWriteDocument === 'function') {
    try {
      const allowed: unknown = grant.canWriteDocument(docId, summary);
      if (allowed !== true) return false;
    } catch {
      return false;
    }
  }
  if (hasGrantLens(grant)) {
    try {
      const lens = resolveGrantLens(grant, docId, summary);
      if (lens !== null && !isIdentityLens(lens)) return false;
    } catch {
      return false;
    }
  }
  if (summary && !canReadEntry(grant, summary)) return false;
  return true;
}
