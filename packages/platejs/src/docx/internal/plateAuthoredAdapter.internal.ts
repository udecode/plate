import { projectAuthoredDocument } from '../../authored/projection-document';
import {
  type Descendant,
  isElementNode,
  isTextNode,
  MAIN_ROOT_KEY,
  type Path,
  pathEquals,
  type Point,
  pointCompare,
  pointEquals,
  type Range,
  rangeEdges,
  rangeIsBackward,
  type RootKey,
  AuthoredPolicyPort,
  type DocumentValue,
  type Editor,
  hasPlugin,
  sameValue,
} from '../../core';
import { getEditorViewAuthored } from '../../core/view-authored-state';
import {
  type CompiledEditorSchema,
  createDetachedEditorSchema,
} from './plateSchemaAdapter.internal';
import {
  isRecord,
  deriveDocumentValue,
  type EditorDocumentValue,
  readNamedRootChildren,
} from './plateViewAdapter.internal';

type ProjectedLocationMap = Readonly<{
  mapPoint: (point: Point) => Point | null;
  path: (storedPath: Path) => Path | null;
  range: (storedRange: Range) => Range | null;
}>;

interface LeafSpan {
  readonly end: number;
  readonly path: Path;
  readonly start: number;
  readonly textLen: number;
}

const isExcludedInProjection = (
  node: Descendant,
  projection: 'accepted' | 'proposed'
): boolean => {
  const raw = (node as Record<string, unknown>).authored;
  return (
    Array.isArray(raw) &&
    raw.some(
      (entry) =>
        isRecord(entry) &&
        ((projection === 'accepted' && entry.kind === 'insert') ||
          (projection === 'proposed' && entry.kind === 'delete'))
    )
  );
};

const EMPTY_LOCATION_MAP: ProjectedLocationMap = Object.freeze({
  mapPoint: () => null,
  path: () => null,
  range: () => null,
});

const collectLinearLeaves = (
  nodes: readonly Descendant[],
  projection?: 'accepted' | 'proposed'
): LeafSpan[] => {
  const spans: LeafSpan[] = [];
  let cursor = 0;
  const walk = (list: readonly Descendant[], prefix: Path): void => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (projection && isExcludedInProjection(node, projection)) continue;
      const path = [...prefix, i];
      if (isTextNode(node)) {
        const textLen = node.text.length;
        spans.push({ end: cursor + textLen, path, start: cursor, textLen });
        cursor += textLen;
      } else if (isElementNode(node)) {
        walk(node.children, path);
        if (prefix.length === 0) cursor += 1;
      }
    }
  };
  walk(nodes, []);
  return spans;
};

const buildRootLocationMap = (
  storedNodes: readonly Descendant[],
  projectedNodes: readonly Descendant[],
  projection: 'accepted' | 'proposed'
): ProjectedLocationMap => {
  const survivingStored = collectLinearLeaves(storedNodes, projection);
  const projectedLeaves = collectLinearLeaves(projectedNodes);
  const totalProjectedLen = projectedLeaves.at(-1)?.end ?? 0;

  const blockIndexMap = new Map<number, number>();
  let projBlockIdx = 0;
  for (
    let i = 0;
    i < storedNodes.length && projBlockIdx < projectedNodes.length;
    i += 1
  ) {
    if (!isExcludedInProjection(storedNodes[i], projection)) {
      blockIndexMap.set(i, projBlockIdx);
      projBlockIdx += 1;
    }
  }

  const toProjectedPoint = (
    linearOffset: number,
    root?: RootKey
  ): Point | null => {
    const last = projectedLeaves.at(-1);
    if (!last) return null;
    const clamped = Math.max(0, Math.min(linearOffset, totalProjectedLen));
    const span = projectedLeaves.find((s) => clamped <= s.end) ?? last;
    return {
      ...(root && root !== MAIN_ROOT_KEY ? { root } : {}),
      offset: Math.max(0, Math.min(clamped - span.start, span.textLen)),
      path: span.path,
    };
  };

  const toLinear = (
    point: Point
  ): { linear: number; survived: boolean } | null => {
    const exact = survivingStored.find((s) => pathEquals(s.path, point.path));
    if (exact) {
      return {
        linear:
          exact.start + Math.max(0, Math.min(point.offset, exact.textLen)),
        survived: true,
      };
    }
    const next = survivingStored.find(
      (s) =>
        pointCompare(
          { offset: point.offset, path: point.path },
          { offset: 0, path: s.path }
        ) <= 0
    );
    if (next) return { linear: next.start, survived: false };
    const last = survivingStored.at(-1);
    return last ? { linear: last.end, survived: false } : null;
  };

  return Object.freeze({
    mapPoint: (point) => {
      const pos = toLinear(point);
      return pos ? toProjectedPoint(pos.linear, point.root) : null;
    },
    path: (storedPath) => {
      if (storedPath.length === 0) return [];
      const top = blockIndexMap.get(storedPath[0]);
      return top === undefined ? null : [top, ...storedPath.slice(1)];
    },
    range: (range) => {
      const [start, end] = rangeEdges(range);
      const s = toLinear(start);
      const e = toLinear(end);
      if (!s || !e) return null;
      if (pointEquals(start, end)) {
        const pt = s.survived ? toProjectedPoint(s.linear, start.root) : null;
        return pt ? { anchor: pt, focus: pt } : null;
      }
      if (
        (!s.survived && !e.survived && s.linear === e.linear) ||
        s.linear > e.linear
      ) {
        return null;
      }
      const ms = toProjectedPoint(s.linear, start.root);
      const me = toProjectedPoint(e.linear, end.root);
      return ms && me
        ? rangeIsBackward(range)
          ? { anchor: me, focus: ms }
          : { anchor: ms, focus: me }
        : null;
    },
  });
};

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

export type DocumentChange = Readonly<{ empty: boolean }>;

export const DocumentChange = Object.freeze({
  between: (before: DocumentValue, after: DocumentValue): DocumentChange =>
    Object.freeze({
      empty:
        sameValue(before.children, after.children) &&
        sameValue(before.roots ?? {}, after.roots ?? {}) &&
        sameValue(before.records ?? {}, after.records ?? {}),
    }),
});

export const readAuthoredView = (
  editor: Editor
): Readonly<{ preview?: 'accepted' | 'proposed' }> | undefined => {
  try {
    const viewState = getEditorViewAuthored(editor);
    if (viewState) return viewState;
    const preview = editor.getPort?.(AuthoredPolicyPort)?.getView().preview;
    return preview ? { preview } : undefined;
  } catch {
    return undefined;
  }
};

export type AuthoredDocumentReviewMark = AuthoredMark &
  Readonly<{ at: number; change: string }>;

export type AuthoredDocumentReview = Readonly<{
  accepted: Readonly<Record<string, unknown>>;
  marks: readonly AuthoredDocumentReviewMark[];
  proposed: Readonly<Record<string, unknown>>;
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

const IGNORED_REVIEW_KINDS = new Set([
  'end',
  'held',
  'joined',
  'moved',
  'reserve',
]);
const STRIPPED_STANDING_KINDS = new Set(['held', 'joined', 'moved']);

const collectMovedStandingKeys = (entries: readonly unknown[]) =>
  new Set(
    entries.flatMap((e) =>
      isRecord(e) && e.kind === 'moved' && typeof e.of === 'string'
        ? [e.of]
        : []
    )
  );

const entryChangeAt = (entry: Readonly<Record<string, unknown>>) => ({
  at:
    typeof entry.at === 'number'
      ? entry.at
      : typeof entry.createdAt === 'number'
        ? entry.createdAt
        : 0,
  change:
    typeof entry.change === 'string'
      ? entry.change
      : typeof entry.id === 'string'
        ? entry.id
        : '',
});

const entryKey = (entry: Readonly<Record<string, unknown>>) => {
  const { at, change } = entryChangeAt(entry);
  return JSON.stringify([change, at]);
};

const EMPTY_REVIEW: AuthoredDocumentReview = Object.freeze({
  accepted: Object.freeze({}),
  marks: Object.freeze([]),
  proposed: Object.freeze({}),
});

const computeNodeReview = (
  _document: DocumentValue,
  node: unknown
): AuthoredDocumentReview => {
  if (!isRecord(node)) return EMPTY_REVIEW;
  const rawAuthored = Array.isArray(node.authored) ? node.authored : [];
  const movedOf = collectMovedStandingKeys(rawAuthored);
  const marks: AuthoredDocumentReviewMark[] = [];
  for (const entry of rawAuthored) {
    if (!isRecord(entry)) continue;
    const kind = typeof entry.kind === 'string' ? entry.kind : '';
    if (!kind || IGNORED_REVIEW_KINDS.has(kind)) continue;
    const { at, change } = entryChangeAt(entry);
    if (kind === 'insert' && movedOf.has(JSON.stringify([change, at]))) {
      continue;
    }
    const author =
      typeof entry.author === 'string'
        ? entry.author
        : typeof entry.authorId === 'string'
          ? entry.authorId
          : 'unknown';
    marks.push(
      Object.freeze({
        ...entry,
        at,
        author,
        change,
        kind,
      }) as AuthoredDocumentReviewMark
    );
  }
  const accepted: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k !== 'authored' && k !== 'children' && k !== 'text') accepted[k] = v;
  }
  for (let i = rawAuthored.length - 1; i >= 0; i -= 1) {
    const entry = rawAuthored[i];
    if (!isRecord(entry)) continue;
    const kind = typeof entry.kind === 'string' ? entry.kind : '';
    if (kind !== 'format' && kind !== 'update') continue;
    if (typeof entry.key === 'string') {
      accepted[entry.key] = Object.hasOwn(entry, 'before')
        ? entry.before
        : isRecord(entry.prev) && Object.hasOwn(entry.prev, entry.key)
          ? entry.prev[entry.key]
          : undefined;
    } else if (isRecord(entry.prev)) {
      for (const [pk, pv] of Object.entries(entry.prev)) {
        accepted[pk] = pv;
      }
    }
  }
  return Object.freeze({
    accepted: Object.freeze(accepted),
    marks: Object.freeze(marks),
    proposed: Object.freeze({}),
  });
};

const stripMovedStandingNodes = (
  nodes: readonly Descendant[]
): readonly Descendant[] => {
  let changed = false;
  const next = nodes.map((node) => {
    let updated: Record<string, unknown> | null = null;
    if ('authored' in node && Array.isArray(node.authored)) {
      const movedOf = collectMovedStandingKeys(node.authored);
      const filtered = node.authored.filter(
        (entry) =>
          !isRecord(entry) ||
          (!(
            typeof entry.kind === 'string' &&
            STRIPPED_STANDING_KINDS.has(entry.kind)
          ) &&
            !(
              entry.kind === 'insert' &&
              movedOf.size > 0 &&
              movedOf.has(entryKey(entry))
            ))
      );
      if (filtered.length !== node.authored.length) {
        updated = { ...(node as Record<string, unknown>) };
        if (filtered.length > 0) updated.authored = filtered;
        else delete updated.authored;
      }
    }
    if (isElementNode(node)) {
      const nextChildren = stripMovedStandingNodes(node.children);
      if (nextChildren !== node.children) {
        updated = { ...(updated ?? node), children: nextChildren };
      }
    }
    if (!updated) return node;
    changed = true;
    return updated as Descendant;
  });
  return changed ? next : nodes;
};

export const stripMovedStandingDocument = (
  document: DocumentValue
): DocumentValue => {
  const nextChildren = stripMovedStandingNodes(document.children);
  let rootsChanged = false;
  const nextRoots = document.roots
    ? Object.fromEntries(
        Object.entries(document.roots).map(([k, v]) => {
          const nv = stripMovedStandingNodes(v);
          if (nv !== v) rootsChanged = true;
          return [k, nv];
        })
      )
    : undefined;
  return nextChildren === document.children && !rootsChanged
    ? document
    : deriveDocumentValue(document, {
        children: nextChildren,
        ...(rootsChanged && nextRoots ? { roots: nextRoots } : {}),
      });
};

const LOSSY_PROJECTION_DIAG: readonly DocxAuthoredProjectionDiagnostic[] =
  Object.freeze([
    Object.freeze({
      code: 'authored-lossy-projection' as const,
      message:
        'Pending review changes were resolved by the requested projection.',
      severity: 'warning' as const,
    }),
  ]);

const SHARED_AUTHORED_CAPABILITY: NativeAuthoredDocumentCapability =
  Object.freeze({
    projectDecided: (document, projection) => {
      const result = projectAuthoredDocument(
        stripMovedStandingDocument(document),
        { projection }
      );
      return Object.freeze({
        diagnostics:
          result.pending > 0 ? LOSSY_PROJECTION_DIAG : Object.freeze([]),
        document: result.document,
        ok: true,
        pending: result.pending,
      });
    },
    projectLocationMap: (stored, projected, projection) => {
      const cache = new Map<RootKey, ProjectedLocationMap>();
      return (root: RootKey) => {
        let map = cache.get(root);
        if (!map) {
          const storedNodes = readNamedRootChildren(stored, root);
          const projectedNodes = readNamedRootChildren(projected, root);
          map =
            storedNodes && projectedNodes
              ? buildRootLocationMap(storedNodes, projectedNodes, projection)
              : EMPTY_LOCATION_MAP;
          cache.set(root, map);
        }
        return map;
      };
    },
    repairWithChange: <D extends DocumentValue>(
      document: D,
      compiled?: CompiledEditorSchema,
      options?: Readonly<{ elementIds?: 'keep' | 'mint' }>
    ) =>
      Object.freeze({
        change: Object.freeze({ empty: true }),
        document: compiled
          ? (createDetachedEditorSchema(
              compiled,
              document
            ).fitDocumentWithReport(document, options).document as D)
          : document,
      }),
    reviewOf: computeNodeReview,
  });

export const getEditorAuthoredDocumentCapability = (
  editor: Editor
): NativeAuthoredDocumentCapability | undefined =>
  hasPlugin(editor, 'authored') || editor.getPort?.(AuthoredPolicyPort)
    ? SHARED_AUTHORED_CAPABILITY
    : undefined;
