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
  pathEquals,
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
import { defined } from './units';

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
export const DocumentChange = {
  between: (before: DocumentValue, after: DocumentValue): DocumentChange => ({
    empty:
      sameValue(before.children, after.children) &&
      sameValue(before.roots ?? {}, after.roots ?? {}) &&
      sameValue(before.records ?? {}, after.records ?? {}),
  }),
};

export type AuthoredDocumentReviewMark = AuthoredMark &
  Readonly<{ at: number; change: string }>;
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
    schema?: unknown
  ) => Readonly<{
    diagnostics: readonly DocxAuthoredProjectionDiagnostic[];
    document: DocumentValue;
    ok: boolean;
    pending: number;
  }>;
  projectLocationMap: (
    stored: DocumentValue,
    projected: DocumentValue,
    projection: 'accepted' | 'proposed',
    schema?: unknown
  ) => (root: RootKey) => ProjectedLocationMap;
  repairWithChange: <D extends DocumentValue>(
    document: D,
    schema?: unknown,
    options?: Readonly<{ elementIds?: 'keep' | 'mint' }>
  ) => Readonly<{ change: DocumentChange; document: D }>;
  reviewOf: (
    document: DocumentValue,
    node: unknown,
    schema?: unknown
  ) => AuthoredDocumentReview;
}>;

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const IGNORED_REVIEW = new Set(['end', 'held', 'joined', 'moved', 'reserve']);
const STRIPPED_STANDING = new Set(['held', 'joined', 'moved']);
const EMPTY_LOC_MAP: ProjectedLocationMap = {
  mapPoint: () => null,
  path: () => null,
  range: () => null,
};
const EMPTY_REVIEW: AuthoredDocumentReview = {
  accepted: {},
  marks: [],
  proposed: {},
};
const LOSSY_DIAG: readonly DocxAuthoredProjectionDiagnostic[] = [
  {
    code: 'authored-lossy-projection',
    message:
      'Pending review changes were resolved by the requested projection.',
    severity: 'warning',
  },
];

const isExcluded = (
  node: Descendant,
  proj: 'accepted' | 'proposed'
): boolean => {
  const raw = (node as Record<string, unknown>).authored;
  const kind = proj === 'accepted' ? 'insert' : 'delete';
  return Array.isArray(raw) && raw.some((e) => isRec(e) && e.kind === kind);
};

const collectLeaves = (
  nodes: readonly Descendant[],
  proj?: 'accepted' | 'proposed'
) => {
  const spans: Array<{
    end: number;
    path: Path;
    start: number;
    textLen: number;
  }> = [];
  let cursor = 0;
  const walk = (list: readonly Descendant[], prefix: Path): void => {
    list.forEach((node, i) => {
      if (proj && isExcluded(node, proj)) return;
      const path = [...prefix, i];
      if (isTextNode(node)) {
        spans.push({
          end: cursor + node.text.length,
          path,
          start: cursor,
          textLen: node.text.length,
        });
        cursor += node.text.length;
      } else if (isElementNode(node)) {
        walk(node.children, path);
        if (prefix.length === 0) cursor += 1;
      }
    });
  };
  walk(nodes, []);
  return spans;
};

const buildRootLocationMap = (
  storedNodes: readonly Descendant[],
  projectedNodes: readonly Descendant[],
  proj: 'accepted' | 'proposed'
): ProjectedLocationMap => {
  const surviving = collectLeaves(storedNodes, proj);
  const projected = collectLeaves(projectedNodes);
  const totalLen = projected.at(-1)?.end ?? 0;
  const blockIdx = new Map<number, number>();
  for (
    let i = 0, p = 0;
    i < storedNodes.length && p < projectedNodes.length;
    i += 1
  ) {
    if (!isExcluded(storedNodes[i], proj)) {
      blockIdx.set(i, p);
      p += 1;
    }
  }

  const toProj = (offset: number, root?: RootKey): Point | null => {
    const last = projected.at(-1);
    if (!last) return null;
    const clamped = Math.max(0, Math.min(offset, totalLen));
    const span = projected.find((s) => clamped <= s.end) ?? last;
    return defined({
      offset: Math.max(0, Math.min(clamped - span.start, span.textLen)),
      path: span.path,
      root: root && root !== MAIN_ROOT_KEY ? root : undefined,
    });
  };
  const toLin = (pt: Point) => {
    const exact = surviving.find((s) => pathEquals(s.path, pt.path));
    if (exact) {
      return {
        linear: exact.start + Math.max(0, Math.min(pt.offset, exact.textLen)),
        survived: true,
      };
    }
    const next = surviving.find(
      (s) =>
        pointCompare(
          { offset: pt.offset, path: pt.path },
          { offset: 0, path: s.path }
        ) <= 0
    );
    const hit = next ?? surviving.at(-1);
    return hit
      ? { linear: next ? next.start : hit.end, survived: false }
      : null;
  };
  return {
    mapPoint: (p) => {
      const pos = toLin(p);
      return pos ? toProj(pos.linear, p.root) : null;
    },
    path: (p) => {
      if (p.length === 0) return [];
      const top = blockIdx.get(p[0]);
      return top === undefined ? null : [top, ...p.slice(1)];
    },
    range: (range) => {
      const [start, end] = rangeEdges(range);
      const s = toLin(start);
      const e = toLin(end);
      if (!s || !e) return null;
      if (pointEquals(start, end)) {
        const pt = s.survived ? toProj(s.linear, start.root) : null;
        return pt ? { anchor: pt, focus: pt } : null;
      }
      if (
        (!s.survived && !e.survived && s.linear === e.linear) ||
        s.linear > e.linear
      ) {
        return null;
      }
      const ms = toProj(s.linear, start.root);
      const me = toProj(e.linear, end.root);
      return ms && me
        ? rangeIsBackward(range)
          ? { anchor: me, focus: ms }
          : { anchor: ms, focus: me }
        : null;
    },
  };
};

const movedKeys = (entries: readonly unknown[]) =>
  new Set(
    entries.flatMap((e) =>
      isRec(e) && e.kind === 'moved' && typeof e.of === 'string' ? [e.of] : []
    )
  );

const changeAt = (e: Readonly<Record<string, unknown>>) => ({
  at:
    typeof e.at === 'number'
      ? e.at
      : typeof e.createdAt === 'number'
        ? e.createdAt
        : 0,
  change:
    typeof e.change === 'string'
      ? e.change
      : typeof e.id === 'string'
        ? e.id
        : '',
});

const computeNodeReview = (
  _doc: DocumentValue,
  node: unknown
): AuthoredDocumentReview => {
  if (!isRec(node)) return EMPTY_REVIEW;
  const raw = Array.isArray(node.authored) ? node.authored : [];
  const movedOf = movedKeys(raw);
  const marks: AuthoredDocumentReviewMark[] = [];
  for (const e of raw) {
    if (!isRec(e)) continue;
    const kind = typeof e.kind === 'string' ? e.kind : '';
    if (!kind || IGNORED_REVIEW.has(kind)) continue;
    const { at, change } = changeAt(e);
    if (kind === 'insert' && movedOf.has(JSON.stringify([change, at]))) {
      continue;
    }
    const author =
      typeof e.author === 'string'
        ? e.author
        : typeof e.authorId === 'string'
          ? e.authorId
          : 'unknown';
    marks.push({
      ...e,
      at,
      author,
      change,
      kind,
    } as AuthoredDocumentReviewMark);
  }
  const accepted: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k !== 'authored' && k !== 'children' && k !== 'text') accepted[k] = v;
  }
  for (let i = raw.length - 1; i >= 0; i -= 1) {
    const e = raw[i];
    if (!isRec(e) || (e.kind !== 'format' && e.kind !== 'update')) continue;
    if (typeof e.key === 'string') {
      accepted[e.key] = Object.hasOwn(e, 'before')
        ? e.before
        : isRec(e.prev) && Object.hasOwn(e.prev, e.key)
          ? e.prev[e.key]
          : undefined;
    } else if (isRec(e.prev)) Object.assign(accepted, e.prev);
  }
  return { accepted, marks, proposed: {} };
};

const stripMovedNodes = (
  nodes: readonly Descendant[]
): readonly Descendant[] => {
  let changed = false;
  const next = nodes.map((node) => {
    let updated: Record<string, unknown> | null = null;
    if ('authored' in node && Array.isArray(node.authored)) {
      const movedOf = movedKeys(node.authored);
      const filtered = node.authored.filter((e) => {
        if (!isRec(e)) return true;
        if (typeof e.kind === 'string' && STRIPPED_STANDING.has(e.kind)) {
          return false;
        }
        if (e.kind === 'insert' && movedOf.size > 0) {
          const { at, change } = changeAt(e);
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
      const kids = stripMovedNodes(node.children);
      if (kids !== node.children) {
        updated = { ...(updated ?? node), children: kids };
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
  const nextChildren = stripMovedNodes(document.children);
  let rootsChanged = false;
  const nextRoots = document.roots
    ? Object.fromEntries(
        Object.entries(document.roots).map(([k, v]) => {
          const nv = stripMovedNodes(v);
          if (nv !== v) rootsChanged = true;
          return [k, nv];
        })
      )
    : undefined;
  if (nextChildren === document.children && !rootsChanged) return document;
  const out: Record<string, unknown> = { children: nextChildren };
  for (const [k, v] of [
    ['meta', document.meta],
    ['records', document.records],
    ['roots', rootsChanged ? nextRoots : document.roots],
  ] as const) {
    if (v && Object.keys(v).length > 0) out[k] = v;
  }
  return out as unknown as DocumentValue;
};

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

export const createAuthoredCapability = (
  fitDocument: (
    document: DocumentValue,
    schema: unknown,
    options?: Readonly<{ elementIds?: 'keep' | 'mint' }>
  ) => DocumentValue,
  readRoot: (
    doc: DocumentValue,
    root: RootKey
  ) => readonly Descendant[] | undefined
): NativeAuthoredDocumentCapability => ({
  projectDecided: (document, projection) => {
    const res = projectAuthoredDocument(stripMovedStandingDocument(document), {
      projection,
    });
    return {
      diagnostics: res.pending > 0 ? LOSSY_DIAG : [],
      document: res.document,
      ok: true,
      pending: res.pending,
    };
  },
  projectLocationMap: (stored, projected, projection) => {
    const cache = new Map<RootKey, ProjectedLocationMap>();
    return (root: RootKey) => {
      let map = cache.get(root);
      if (!map) {
        const s = readRoot(stored, root);
        const p = readRoot(projected, root);
        cache.set(
          root,
          (map =
            s && p ? buildRootLocationMap(s, p, projection) : EMPTY_LOC_MAP)
        );
      }
      return map;
    };
  },
  repairWithChange: <D extends DocumentValue>(
    document: D,
    schema?: unknown,
    options?: Readonly<{ elementIds?: 'keep' | 'mint' }>
  ) => ({
    change: { empty: true },
    document: (schema ? fitDocument(document, schema, options) : document) as D,
  }),
  reviewOf: computeNodeReview,
});

export const hasAuthoredCapability = (editor: Editor): boolean =>
  Boolean(
    hasPlugin(editor, 'authored') || editor.getPort?.(AuthoredPolicyPort)
  );
