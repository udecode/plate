import {
  cloneValue,
  type CommitDraft,
  type DocumentValue,
  type EditorLensPort,
  getPlainText,
  type Step,
} from '../../core';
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

export function resolveProjectionKey(grant: WorkspaceGrant): string {
  if (grant.projectionKey !== undefined) return grant.projectionKey;
  if (grant.scope && Object.keys(grant.scope).length > 0) {
    return `${grant.actor}:${canonicalJson(grant.scope)}`;
  }
  return grant.actor;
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

export function canReadEntry(
  grant: WorkspaceGrant,
  summary: DocSummary
): boolean {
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
  if (grant.scope) {
    for (const key of Object.keys(grant.scope)) {
      if (!Object.hasOwn(grant.scope, key)) continue;
      if (summary.properties[key] !== grant.scope[key]) {
        return false;
      }
    }
  }
  return true;
}

export function projectSummaryForGrant(
  grant: WorkspaceGrant,
  summary: DocSummary,
  document?: DocumentValue
): DocSummary | null {
  if (!canReadEntry(grant, summary)) return null;
  let base: DocSummary = cloneValue(summary);

  if (typeof grant.lens === 'function') {
    let lens: EditorLensPort | null = null;
    try {
      lens = grant.lens(summary.id, base);
    } catch {
      return null;
    }
    if (lens) {
      if (document) {
        try {
          const projectedDoc = lens.projectValue(cloneValue(document));
          const safeBodyText = getPlainText(projectedDoc.children);
          base = {
            ...base,
            ...(base.bodyText !== undefined || safeBodyText.length > 0
              ? { bodyText: safeBodyText }
              : {}),
          };
        } catch {
          return null;
        }
      } else if (base.bodyText !== undefined) {
        const { bodyText: _omit, ...rest } = base;
        base = rest;
      }
    }
  }

  if (typeof grant.projectSummary !== 'function') {
    return base;
  }
  try {
    return cloneValue(grant.projectSummary(base));
  } catch {
    return null;
  }
}

function buildWholeDocReplaceDraft(
  before: DocumentValue,
  after: DocumentValue,
  actor: string
): CommitDraft {
  const steps: Step[] = [
    {
      index: 0,
      insert: cloneValue(after.children),
      kind: 'spliceChildren',
      path: [],
      removed: cloneValue(before.children),
    },
  ];
  const beforeRoots = before.roots ?? {};
  const afterRoots = after.roots ?? {};
  const rootNames = new Set([
    ...Object.keys(beforeRoots),
    ...Object.keys(afterRoots),
  ]);
  for (const root of rootNames) {
    const prevNodes = Object.hasOwn(beforeRoots, root)
      ? beforeRoots[root]
      : undefined;
    const nextNodes = Object.hasOwn(afterRoots, root)
      ? afterRoots[root]
      : undefined;
    if (!prevNodes && nextNodes) {
      steps.push({
        kind: 'rootOp',
        next: cloneValue(nextNodes),
        op: 'create',
        root,
      });
    } else if (prevNodes && !nextNodes) {
      steps.push({
        kind: 'rootOp',
        op: 'delete',
        prev: cloneValue(prevNodes),
        root,
      });
    } else if (prevNodes && nextNodes) {
      steps.push({
        index: 0,
        insert: cloneValue(nextNodes),
        kind: 'spliceChildren',
        path: [],
        removed: cloneValue(prevNodes),
        root,
      });
    }
  }
  const beforeRecs = before.records ?? {};
  const afterRecs = after.records ?? {};
  const cols = new Set([...Object.keys(beforeRecs), ...Object.keys(afterRecs)]);
  for (const col of cols) {
    const prevCol = Object.hasOwn(beforeRecs, col) ? beforeRecs[col] : {};
    const nextCol = Object.hasOwn(afterRecs, col) ? afterRecs[col] : {};
    const ids = new Set([...Object.keys(prevCol), ...Object.keys(nextCol)]);
    for (const id of ids) {
      const prev = Object.hasOwn(prevCol, id) ? prevCol[id] : undefined;
      const next = Object.hasOwn(nextCol, id) ? nextCol[id] : undefined;
      if (JSON.stringify(prev) !== JSON.stringify(next)) {
        steps.push({
          collection: col,
          id,
          kind: 'recordOp',
          next: next !== undefined ? cloneValue(next) : undefined,
          prev: prev !== undefined ? cloneValue(prev) : undefined,
        });
      }
    }
  }
  if (JSON.stringify(before.meta ?? {}) !== JSON.stringify(after.meta ?? {})) {
    steps.push({
      kind: 'setMeta',
      next: cloneValue(after.meta ?? {}),
      prev: cloneValue(before.meta ?? {}),
    });
  }
  return {
    after: cloneValue(after),
    before: cloneValue(before),
    meta: { origin: 'workspace:put', userId: actor },
    selectionAfter: null,
    selectionBefore: null,
    steps,
  };
}

export function canWriteEntry(
  grant: WorkspaceGrant,
  docId: DocId,
  summary: DocSummary | null,
  existingDoc?: DocumentValue,
  nextDoc?: DocumentValue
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
      if (lens && (existingDoc !== undefined || nextDoc !== undefined)) {
        const beforeDoc = existingDoc ?? { children: [] };
        const afterDoc = nextDoc ?? beforeDoc;
        const admission = lens.checkWrite(
          buildWholeDocReplaceDraft(beforeDoc, afterDoc, grant.actor)
        );
        if (!admission.allow) return false;
      }
    } catch {
      return false;
    }
  }
  if (summary && !canReadEntry(grant, summary)) return false;
  return true;
}
