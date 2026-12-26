import { projectAuthoredDocument } from '../../authored/projection-document';
import {
  AuthoredPolicyPort,
  type Descendant,
  type DocumentValue,
  type Editor,
  hasPlugin,
  isElementNode,
  isTextNode,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
  pointCompare,
  pointEquals,
  type Range,
  rangeEdges,
  rangeIsBackward,
  type RootKey,
  sameValue,
} from '../../core';
import { getEditorViewAuthored } from '../../core/view-authored-state';
import {
  deriveDocumentValue,
  type EditorDocumentValue,
  isRecord,
  readNamedRootChildren,
} from './plateRuntimeAdapter.internal';
import {
  type CompiledEditorSchema,
  createDetachedEditorSchema,
} from './plateSchemaAdapter.internal';

export type DocxAuthoredProjectionDiagnostic =
  | Readonly<{
      code: 'authored-lossy-projection';
      message: string;
      severity: 'warning';
    }>
  | Readonly<{
      code: 'authored-uncorrected';
      message: string;
      path: readonly number[];
      severity: 'warning';
      type: string | null;
    }>;

export type AuthoredMark = Readonly<{
  after?: unknown;
  at?: number;
  author: string;
  authorId?: string;
  before?: unknown;
  change?: string;
  createdAt?: number;
  gave?: unknown;
  groupId?: string;
  id?: string;
  inc?: number | string;
  key?: string;
  kind:
    | 'delete'
    | 'format'
    | 'insert'
    | 'join'
    | 'joined'
    | 'split'
    | 'unwrap'
    | 'update'
    | 'wrap';
  move?: string;
  prev?: Readonly<Record<string, unknown>>;
  write?: Readonly<Record<string, unknown>>;
}>;

export type DocumentChange = Readonly<{
  empty: boolean;
}>;

export const DocumentChange = Object.freeze({
  between: (before: DocumentValue, after: DocumentValue): DocumentChange => {
    const empty =
      sameValue(before.children, after.children) &&
      sameValue(before.roots ?? {}, after.roots ?? {}) &&
      sameValue(before.records ?? {}, after.records ?? {});
    return Object.freeze({ empty });
  },
});

export const readAuthoredView = (
  editor: Editor
): Readonly<{ preview?: 'accepted' | 'proposed' }> | undefined => {
  try {
    const viewState = getEditorViewAuthored(editor);
    if (viewState) return viewState;
    const mode = editor.getPort?.(AuthoredPolicyPort)?.getViewMode?.();
    if (mode === 'accepted' || mode === 'proposed') {
      return { preview: mode };
    }
    return undefined;
  } catch {
    return undefined;
  }
};

export type AuthoredDocumentReviewMark = AuthoredMark &
  Readonly<{
    at: number;
    change: string;
  }>;

export type AuthoredDocumentReview = Readonly<{
  accepted: Readonly<Record<string, unknown>>;
  marks: readonly AuthoredDocumentReviewMark[];
  proposed: Readonly<Record<string, unknown>>;
}>;

type ProjectedLocationMap = Readonly<{
  mapPoint: (point: Point) => Point | null;
  path: (storedPath: Path) => Path | null;
  range: (storedRange: Range) => Range | null;
}>;

export type NativeAuthoredDocumentCapability = Readonly<{
  projectDecided: (
    document: DocumentValue,
    projection: 'accepted' | 'proposed',
    schema?: CompiledEditorSchema
  ) => Readonly<{
    diagnostics: readonly DocxAuthoredProjectionDiagnostic[];
    document: EditorDocumentValue;
    ok: boolean;
    pending: number;
  }>;
  projectLocationMap: (
    stored: DocumentValue,
    projected: DocumentValue,
    projection: 'accepted' | 'proposed',
    schema?: CompiledEditorSchema
  ) => (root: RootKey) => ProjectedLocationMap;
  repairWithChange: <D extends DocumentValue>(
    document: D,
    schema?: CompiledEditorSchema,
    options?: Readonly<{ elementIds?: 'keep' | 'mint' }>
  ) => Readonly<{ change: DocumentChange; document: D }>;
  reviewOf: (
    document: DocumentValue,
    node: unknown,
    schema?: CompiledEditorSchema
  ) => AuthoredDocumentReview;
}>;

const computeNodeReview = (
  _document: DocumentValue,
  node: unknown
): AuthoredDocumentReview => {
  if (!isRecord(node)) {
    return Object.freeze({
      accepted: Object.freeze({}),
      marks: Object.freeze([]),
      proposed: Object.freeze({}),
    });
  }
  const rawAuthored = node.authored;
  const marks: AuthoredDocumentReviewMark[] = [];
  const accepted: Record<string, unknown> = {};
  const proposed: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(node)) {
    if (k === 'authored' || k === 'children' || k === 'text') continue;
    accepted[k] = v;
    proposed[k] = v;
  }

  if (Array.isArray(rawAuthored)) {
    const movedStandingOf = new Set<string>();
    for (const entry of rawAuthored) {
      if (
        isRecord(entry) &&
        entry.kind === 'moved' &&
        typeof entry.of === 'string'
      ) {
        movedStandingOf.add(entry.of);
      }
    }
    for (const entry of rawAuthored) {
      if (!isRecord(entry)) continue;
      const kind = typeof entry.kind === 'string' ? entry.kind : '';
      if (
        !kind ||
        kind === 'held' ||
        kind === 'joined' ||
        kind === 'reserve' ||
        kind === 'moved' ||
        kind === 'end'
      ) {
        continue;
      }
      const change =
        typeof entry.change === 'string'
          ? entry.change
          : typeof entry.id === 'string'
            ? entry.id
            : '';
      const at =
        typeof entry.at === 'number'
          ? entry.at
          : typeof entry.createdAt === 'number'
            ? entry.createdAt
            : 0;
      if (
        kind === 'insert' &&
        movedStandingOf.has(JSON.stringify([change, at]))
      ) {
        continue;
      }
      const author =
        typeof entry.author === 'string'
          ? entry.author
          : typeof entry.authorId === 'string'
            ? entry.authorId
            : 'unknown';

      const normalizedMark: Record<string, unknown> = {
        ...entry,
        at,
        author,
        change,
        kind,
      };
      marks.push(Object.freeze(normalizedMark) as AuthoredDocumentReviewMark);

      if (
        (kind === 'format' || kind === 'update') &&
        typeof entry.key === 'string'
      ) {
        if (Object.hasOwn(entry, 'after')) {
          if (entry.after === undefined) {
            delete proposed[entry.key];
          } else {
            proposed[entry.key] = entry.after;
          }
        } else if (isRecord(entry.write)) {
          if (entry.write.kind === 'set') {
            proposed[entry.key] = entry.write.value;
          } else if (
            entry.write.kind === 'unset' ||
            entry.write.kind === 'remove'
          ) {
            delete proposed[entry.key];
          }
        }
      }
    }

    for (let i = rawAuthored.length - 1; i >= 0; i -= 1) {
      const entry = rawAuthored[i];
      if (!isRecord(entry)) continue;
      const kind = typeof entry.kind === 'string' ? entry.kind : '';
      if (kind !== 'format' && kind !== 'update') continue;
      if (typeof entry.key === 'string') {
        const beforeVal = Object.hasOwn(entry, 'before')
          ? entry.before
          : isRecord(entry.prev) && Object.hasOwn(entry.prev, entry.key)
            ? entry.prev[entry.key]
            : undefined;
        accepted[entry.key] = beforeVal;
      } else if (isRecord(entry.prev)) {
        for (const [pk, pv] of Object.entries(entry.prev)) {
          accepted[pk] = pv;
        }
      }
    }
  }

  return Object.freeze({
    accepted: Object.freeze(accepted),
    marks: Object.freeze(marks),
    proposed: Object.freeze(proposed),
  });
};

const isNodeExcludedInProjection = (
  node: Descendant,
  projection: 'accepted' | 'proposed'
): boolean => {
  const raw = (node as Record<string, unknown>).authored;
  if (!Array.isArray(raw)) return false;
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    if (projection === 'accepted' && entry.kind === 'insert') return true;
    if (projection === 'proposed' && entry.kind === 'delete') return true;
  }
  return false;
};

interface LeafSpan {
  readonly end: number;
  readonly path: Path;
  readonly start: number;
  readonly textLen: number;
}

const collectLinearLeaves = (
  nodes: readonly Descendant[],
  projection?: 'accepted' | 'proposed'
): LeafSpan[] => {
  const spans: LeafSpan[] = [];
  let cursor = 0;

  const walk = (list: readonly Descendant[], prefix: Path): void => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (projection && isNodeExcludedInProjection(node, projection)) continue;
      const path = [...prefix, i];
      if (isTextNode(node)) {
        const len = node.text.length;
        spans.push({ end: cursor + len, path, start: cursor, textLen: len });
        cursor += len;
      } else if (isElementNode(node)) {
        walk(node.children, path);
        if (prefix.length === 0) cursor += 1;
      }
    }
  };
  walk(nodes, []);
  return spans;
};

const pathEquals = (a: Path, b: Path): boolean =>
  a.length === b.length && a.every((v, idx) => v === b[idx]);

const EMPTY_LOCATION_MAP: ProjectedLocationMap = Object.freeze({
  mapPoint: () => null,
  path: () => null,
  range: () => null,
});

const buildRootLocationMap = (
  storedNodes: readonly Descendant[],
  projectedNodes: readonly Descendant[],
  projection: 'accepted' | 'proposed'
): ProjectedLocationMap => {
  const survivingStored = collectLinearLeaves(storedNodes, projection);
  const projectedLeaves = collectLinearLeaves(projectedNodes);
  const totalProjectedLen = projectedLeaves.at(-1)?.end ?? 0;

  // Map top-level stored block index -> projected block index
  const blockIndexMap = new Map<number, number>();
  let projBlockIdx = 0;
  for (let i = 0; i < storedNodes.length; i += 1) {
    if (
      !isNodeExcludedInProjection(storedNodes[i], projection) &&
      projBlockIdx < projectedNodes.length
    ) {
      blockIndexMap.set(i, projBlockIdx);
      projBlockIdx += 1;
    }
  }

  const linearOffsetToProjectedPoint = (
    linearOffset: number,
    root?: RootKey
  ): Point | null => {
    const last = projectedLeaves.at(-1);
    if (!last) return null;
    const clamped = Math.max(0, Math.min(linearOffset, totalProjectedLen));
    for (const span of projectedLeaves) {
      if (clamped <= span.end) {
        return {
          ...(root && root !== MAIN_ROOT_KEY ? { root } : {}),
          offset: Math.max(0, Math.min(clamped - span.start, span.textLen)),
          path: span.path,
        };
      }
    }
    return {
      ...(root && root !== MAIN_ROOT_KEY ? { root } : {}),
      offset: last.textLen,
      path: last.path,
    };
  };

  const storedPointToLinear = (
    point: Point
  ): { linear: number; survived: boolean } | null => {
    for (const span of survivingStored) {
      if (pathEquals(span.path, point.path)) {
        const off = Math.max(0, Math.min(point.offset, span.textLen));
        return { linear: span.start + off, survived: true };
      }
    }
    for (const span of survivingStored) {
      const cmp = pointCompare(
        { offset: point.offset, path: point.path },
        { offset: 0, path: span.path }
      );
      if (cmp <= 0) {
        return { linear: span.start, survived: false };
      }
    }
    const last = survivingStored.at(-1);
    if (!last) return null;
    return { linear: last.end, survived: false };
  };

  const mapPoint = (point: Point): Point | null => {
    const pos = storedPointToLinear(point);
    if (!pos) return null;
    return linearOffsetToProjectedPoint(pos.linear, point.root);
  };

  const mapPath = (storedPath: Path): Path | null => {
    if (storedPath.length === 0) return [];
    const mappedTop = blockIndexMap.get(storedPath[0]);
    if (mappedTop === undefined) return null;
    return [mappedTop, ...storedPath.slice(1)];
  };

  const mapRange = (range: Range): Range | null => {
    const [start, end] = rangeEdges(range);
    const isCollapsed = pointEquals(start, end);
    const s = storedPointToLinear(start);
    const e = storedPointToLinear(end);
    if (!s || !e) return null;

    if (isCollapsed) {
      if (!s.survived) return null;
      const pt = linearOffsetToProjectedPoint(s.linear, start.root);
      return pt ? { anchor: pt, focus: pt } : null;
    }

    if (!s.survived && !e.survived && s.linear === e.linear) return null;
    if (s.linear > e.linear) return null;

    const mappedStart = linearOffsetToProjectedPoint(s.linear, start.root);
    const mappedEnd = linearOffsetToProjectedPoint(e.linear, end.root);
    if (!mappedStart || !mappedEnd) return null;

    const backward = rangeIsBackward(range);
    return backward
      ? { anchor: mappedEnd, focus: mappedStart }
      : { anchor: mappedStart, focus: mappedEnd };
  };

  return Object.freeze({ mapPoint, path: mapPath, range: mapRange });
};

const normalizeAuthoredDiagnostics = (
  raw: ReadonlyArray<{
    code?: string;
    message: string;
    path?: readonly number[];
    type?: string | null;
  }>
): readonly DocxAuthoredProjectionDiagnostic[] =>
  Object.freeze(
    raw.map((d): DocxAuthoredProjectionDiagnostic =>
      d.code === 'authored-uncorrected'
        ? {
            code: 'authored-uncorrected',
            message: d.message,
            path: d.path ?? [],
            severity: 'warning',
            type: d.type ?? null,
          }
        : {
            code: 'authored-lossy-projection',
            message: d.message,
            severity: 'warning',
          }
    )
  );

const stripMovedStandingNodes = (
  nodes: readonly Descendant[]
): readonly Descendant[] => {
  let changed = false;
  const next = nodes.map((node) => {
    let updated: Record<string, unknown> | null = null;
    if ('authored' in node && Array.isArray(node.authored)) {
      const movedOf = new Set<string>();
      for (const entry of node.authored) {
        if (
          isRecord(entry) &&
          entry.kind === 'moved' &&
          typeof entry.of === 'string'
        ) {
          movedOf.add(entry.of);
        }
      }
      const filtered = node.authored.filter((entry) => {
        if (!isRecord(entry)) return true;
        const kind = typeof entry.kind === 'string' ? entry.kind : '';
        if (kind === 'moved' || kind === 'joined' || kind === 'held') {
          return false;
        }
        if (kind === 'insert' && movedOf.size > 0) {
          const change =
            typeof entry.change === 'string'
              ? entry.change
              : typeof entry.id === 'string'
                ? entry.id
                : '';
          const at =
            typeof entry.at === 'number'
              ? entry.at
              : typeof entry.createdAt === 'number'
                ? entry.createdAt
                : 0;
          if (movedOf.has(JSON.stringify([change, at]))) return false;
        }
        return true;
      });
      if (filtered.length !== node.authored.length) {
        updated = { ...(node as Record<string, unknown>) };
        if (filtered.length > 0) updated.authored = filtered;
        else delete updated.authored;
      }
    }
    if (isElementNode(node)) {
      const nextChildren = stripMovedStandingNodes(node.children);
      if (nextChildren !== node.children) {
        updated = {
          ...(updated ?? node),
          children: nextChildren,
        };
      }
    }
    if (updated) {
      changed = true;
      return updated as Descendant;
    }
    return node;
  });
  return changed ? next : nodes;
};

export const stripMovedStandingDocument = (
  document: DocumentValue
): DocumentValue => {
  const nextChildren = stripMovedStandingNodes(document.children);
  let nextRoots = document.roots;
  if (document.roots) {
    let rootsChanged = false;
    const mapped: Record<string, readonly Descendant[]> = {};
    for (const [k, v] of Object.entries(document.roots)) {
      const nv = stripMovedStandingNodes(v);
      if (nv !== v) rootsChanged = true;
      mapped[k] = nv;
    }
    if (rootsChanged) nextRoots = mapped;
  }
  if (nextChildren === document.children && nextRoots === document.roots) {
    return document;
  }
  return deriveDocumentValue(document, {
    children: nextChildren,
    ...(nextRoots !== undefined ? { roots: nextRoots } : {}),
  });
};

const createNativeAuthoredCapability = (): NativeAuthoredDocumentCapability =>
  Object.freeze({
    projectDecided: (document, projection) => {
      const result = projectAuthoredDocument(
        stripMovedStandingDocument(document),
        { projection }
      );
      const normalized = normalizeAuthoredDiagnostics(result.diagnostics);
      const diagnostics =
        result.pending > 0 &&
        !normalized.some((d) => d.code === 'authored-lossy-projection')
          ? Object.freeze([
              ...normalized,
              Object.freeze({
                code: 'authored-lossy-projection' as const,
                message:
                  'Pending review changes were resolved by the requested projection.',
                severity: 'warning' as const,
              }),
            ])
          : normalized;
      return Object.freeze({
        diagnostics,
        document: result.document,
        ok: true,
        pending: result.pending,
      });
    },
    projectLocationMap: (stored, projected, projection) => {
      const cache = new Map<RootKey, ProjectedLocationMap>();
      return (root: RootKey) => {
        const existing = cache.get(root);
        if (existing) return existing;
        const storedNodes = readNamedRootChildren(stored, root);
        const projectedNodes = readNamedRootChildren(projected, root);
        if (!storedNodes || !projectedNodes) {
          cache.set(root, EMPTY_LOCATION_MAP);
          return EMPTY_LOCATION_MAP;
        }
        const map = buildRootLocationMap(
          storedNodes,
          projectedNodes,
          projection
        );
        cache.set(root, map);
        return map;
      };
    },
    repairWithChange: <D extends DocumentValue>(
      document: D,
      compiled?: CompiledEditorSchema,
      options?: Readonly<{ elementIds?: 'keep' | 'mint' }>
    ) => {
      if (compiled) {
        const schemaApi = createDetachedEditorSchema(compiled, document);
        const { document: fitted } = schemaApi.fitDocumentWithReport(document, {
          elementIds: options?.elementIds,
        });
        return Object.freeze({
          change: Object.freeze({ empty: true }),
          document: fitted as D,
        });
      }
      return Object.freeze({
        change: Object.freeze({ empty: true }),
        document,
      });
    },
    reviewOf: computeNodeReview,
  });

const SHARED_AUTHORED_CAPABILITY = createNativeAuthoredCapability();

export const getEditorAuthoredDocumentCapability = (
  editor: Editor
): NativeAuthoredDocumentCapability | undefined => {
  if (hasPlugin(editor, 'authored') || editor.getPort?.(AuthoredPolicyPort)) {
    return SHARED_AUTHORED_CAPABILITY;
  }
  return undefined;
};
