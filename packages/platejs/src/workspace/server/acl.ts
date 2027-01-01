import { canonicalFields, isRecord } from '../../internal/engine-kit';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  fnv1a64Hex,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../lens/sensitivity';
import type { DocId, DocSummary, ShapeSpec } from '../types';
import {
  isSafeObjectKey,
  type WorkspaceLensLike,
} from '../value-utils.internal';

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

const ACCESS_LEVELS: ReadonlySet<unknown> = new Set<WorkspaceAccessLevel>([
  'admin',
  'edit',
  'none',
  'read',
  'suggest',
]);

/** What a lens definition can hide or change. A lens without any of these shows the whole document. */
const LENS_RULES = [
  'allowWrite',
  'blocks',
  'projectMeta',
  'projectNodes',
  'projectRecords',
  'records',
  'roots',
  'text',
];

let ephemeralClosureKeySeq = 0;

export function hasGrantLens(grant: WorkspaceGrant): boolean {
  const lens: unknown = grant.lens;
  return typeof lens === 'function' || (typeof lens === 'object' && !!lens);
}

export function resolveGrantLens(
  grant: WorkspaceGrant,
  docId: DocId,
  summary: DocSummary | null
): WorkspaceLensLike | null {
  const lens: unknown = grant.lens;
  if (lens === undefined || lens === null) return null;
  if (typeof grant.lens === 'function') return grant.lens(docId, summary);
  if (isRecord(lens) && typeof lens.projectValue === 'function') {
    return lens as unknown as WorkspaceLensLike;
  }
  throw new TypeError(
    'Invalid grant.lens: expected WorkspaceLensLike or resolver function'
  );
}

/** Encodes a value so that two different values never read the same, also where JSON has no word for them. */
function encodeProjectionValue(value: unknown, depth = 0): string {
  if (depth > 32) return '"[max-depth]"';
  const encode = (item: unknown) => encodeProjectionValue(item, depth + 1);
  if (value === undefined) return '{"$undef":true}';
  if (typeof value === 'function') return '{"$fn":true}';
  if (typeof value === 'bigint') return `{"$bigint":"${value}"}`;
  if (typeof value === 'symbol') {
    return JSON.stringify({ $symbol: value.description ?? '' });
  }
  if (Object.is(value, -0)) return '{"$num":"-0"}';
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return `{"$num":"${value}"}`;
  }
  if (value instanceof Date) {
    const isValid = !Number.isNaN(value.getTime());
    return `{"$date":"${isValid ? value.toISOString() : 'Invalid Date'}"}`;
  }
  if (value instanceof RegExp) {
    return JSON.stringify({ $regexp: value.source, flags: value.flags });
  }
  if (value instanceof Set) {
    return `{"$set":[${[...value].map(encode).sort().join(',')}]}`;
  }
  if (value instanceof Map) {
    const entries = [...value].map(([k, v]) => `[${encode(k)},${encode(v)}]`);
    return `{"$map":[${entries.sort().join(',')}]}`;
  }
  if (Array.isArray(value)) return `[${value.map(encode).join(',')}]`;
  return isRecord(value)
    ? `{${canonicalFields(value, encode).join(',')}}`
    : JSON.stringify(value);
}

export function computeGrantProjectionKey(grant: WorkspaceGrant): string {
  const { access, projectionKey, sensitivityLattice } = grant;
  const grantGeneration = grant.grantGeneration ?? 1;
  if (typeof projectionKey === 'string' && projectionKey) {
    return JSON.stringify([projectionKey, grantGeneration]);
  }
  const closures = {
    hasAllowDoc: typeof grant.allowDoc === 'function',
    hasCanRead: typeof grant.canReadDocument === 'function',
    hasLens: hasGrantLens(grant),
    hasProjectSummary: typeof grant.projectSummary === 'function',
  };
  const fingerprint: unknown = sensitivityLattice?.fingerprint;
  const hash = fnv1a64Hex(
    encodeProjectionValue({
      ...closures,
      access: typeof access === 'function' ? '<fn>' : (access ?? 'none'),
      actor: grant.actor,
      clearance: grant.clearance ?? null,
      grantGeneration,
      lattice: fingerprint ?? null,
      scope: grant.scope ?? null,
    })
  );
  const isOpaque =
    typeof access === 'function' ||
    Object.values(closures).includes(true) ||
    (sensitivityLattice !== undefined &&
      (typeof fingerprint !== 'string' || !fingerprint));
  if (!isOpaque) return `gk_${hash}`;
  // Nobody can tell whether two closures allow the same, so without a key of the caller no cursor outlives them.
  ephemeralClosureKeySeq += 1;
  return `gk_closure_${ephemeralClosureKeySeq}_${hash}`;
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

/** Only `true` is a yes. A check that throws says no. */
function isAllowed(check: () => unknown): boolean {
  try {
    return check() === true;
  } catch {
    return false;
  }
}

export function resolveGrantAccess(
  grant: WorkspaceGrant,
  docId: DocId,
  summary: DocSummary | null
): WorkspaceAccessLevel {
  try {
    const level =
      typeof grant.access === 'function'
        ? grant.access(docId, summary)
        : grant.access;
    return level && ACCESS_LEVELS.has(level) ? level : 'none';
  } catch {
    return 'none';
  }
}

export function isIdentityLens(lens: WorkspaceLensLike): boolean {
  const { definition, isIdentity, readOnly, scopeTags } = lens;
  const hasTags = (tags: unknown) =>
    Array.isArray(tags) ? tags.length > 0 : tags !== undefined;
  if (readOnly || isIdentity === false) return false;
  if (Array.isArray(scopeTags) && hasTags(scopeTags)) return false;
  if (!definition || typeof definition !== 'object') return isIdentity === true;
  const rules = definition as Readonly<Record<string, unknown>>;
  return (
    rules.readOnly !== true &&
    (rules.stateFields === undefined || rules.stateFields === 'allow') &&
    !hasTags(rules.scopeTags) &&
    LENS_RULES.every((rule) => rules[rule] === undefined)
  );
}

const matchesGrantScope = (
  scope: Readonly<Record<string, unknown>>,
  properties: Readonly<Record<string, unknown>>
): boolean =>
  Object.entries(scope).every(
    ([key, expected]) =>
      isSafeObjectKey(key) &&
      expected !== undefined &&
      Object.hasOwn(properties, key) &&
      properties[key] === expected
  );

export function canReadEntry(
  grant: WorkspaceGrant,
  summary: DocSummary
): boolean {
  const { clearance, scope } = grant;
  const { id, properties, sensitivity } = summary;
  const lattice = grant.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  return (
    resolveGrantAccess(grant, id, summary) !== 'none' &&
    (typeof grant.canReadDocument !== 'function' ||
      isAllowed(() => grant.canReadDocument?.(id, summary))) &&
    (typeof grant.allowDoc !== 'function' ||
      isAllowed(() => grant.allowDoc?.(summary))) &&
    (!scope || matchesGrantScope(scope, properties)) &&
    (clearance === undefined ||
      sensitivity === undefined ||
      isAllowed(() => lattice.dominates(clearance, sensitivity)))
  );
}

export function canWriteEntry(
  grant: WorkspaceGrant,
  docId: DocId,
  summary: DocSummary | null
): boolean {
  const level = resolveGrantAccess(grant, docId, summary);
  const showsAll = () => {
    const lens = resolveGrantLens(grant, docId, summary);
    return lens === null || isIdentityLens(lens);
  };
  return (
    (level === 'edit' || level === 'admin') &&
    (typeof grant.canWriteDocument !== 'function' ||
      isAllowed(() => grant.canWriteDocument?.(docId, summary))) &&
    isAllowed(showsAll) &&
    (!summary || canReadEntry(grant, summary))
  );
}
