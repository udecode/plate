import { projectAuthoredDocument } from '../../authored/projection-document';
import {
  AuthoredPolicyPort,
  type Descendant,
  type DocumentValue,
  type Editor,
  hasPlugin,
  isElementNode,
  type RootKey,
  sameValue,
} from '../../core';
import { getEditorViewAuthored } from '../../core/view-authored-state';
import {
  buildRootLocationMap,
  EMPTY_LOCATION_MAP,
  type ProjectedLocationMap,
} from './plateAuthoredLocationMap.internal';
import {
  type CompiledEditorSchema,
  createDetachedEditorSchema,
} from './plateSchemaAdapter.internal';
import {
  deriveDocumentValue,
  type EditorDocumentValue,
  isRecord,
  readNamedRootChildren,
} from './plateViewAdapter.internal';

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
    const mode = editor.getPort?.(AuthoredPolicyPort)?.getViewMode?.();
    return mode === 'accepted' || mode === 'proposed'
      ? { preview: mode }
      : undefined;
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
