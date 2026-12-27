import { authoredView, projectAuthoredDocument } from '../../authored';
import {
  AuthoredPolicyPort,
  type Transaction,
  updateResult,
  childrenGet,
  cloneValue,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  getProjectedNodeOrigin,
  hasPlugin,
  isElementNode,
  isRange,
  LockPolicyPort,
  nodeGet,
  type NodeKey,
  nodesGet,
  type Path,
  rangeEdges,
  sameValue,
  valueGet,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getBranchSourceMeta,
  getRawDocumentValue,
} from '../../core/commit-pipeline';
import { createCoreBranch } from '../../core/editor-branch';
import type { CoreEditorViewScope } from '../../core/editor-types';
import { createView, getEditorViewAuthored } from '../../core/scope';
import { canonicalJson } from '../../internal/engine-kit';
import { type EditorLens, EditorLensError } from '../../lens';
import { wrapProjectedTransaction } from '../../lens/scope-projection';
import { isEditorLensView } from './aiPolicy.internal';
import { hashString } from './editorAgentDispatcher.internal';

export class EditorRefusalError extends Error {
  readonly refusal: unknown;

  constructor(refusal: unknown, message?: string) {
    super(
      message ??
        (typeof refusal === 'object' &&
        refusal !== null &&
        'reason' in refusal &&
        typeof (refusal as { reason?: unknown }).reason === 'string'
          ? (refusal as { reason: string }).reason
          : 'Transaction refused')
    );
    this.name = 'EditorRefusalError';
    this.refusal = refusal;
  }
}

export const isRefusalLikeError = (
  error: unknown
): error is { readonly refusal: unknown } =>
  error instanceof EditorRefusalError ||
  (typeof error === 'object' &&
    error !== null &&
    'refusal' in error &&
    (error as { readonly refusal?: unknown }).refusal !== undefined);

export const isLockRefusalRecord = (record: unknown): boolean => {
  if (!record || typeof record !== 'object') return false;

  const { reason } = record as { reason?: unknown };

  return reason === 'block-locked' || reason === 'node-write-veto';
};

export const getRootOwner = (editor: Editor): Editor => {
  let cur = editor;
  const seen = new Set<Editor>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const parent = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cur;
};

const normalizeLensForView = (
  lens: EditorLens | undefined
): CoreEditorViewScope['lens'] | undefined => {
  if (!lens) return undefined;
  const built = lens as unknown as Record<string, unknown>;
  return {
    ...built,
    createLensError: (msg: string, code: string) =>
      new EditorLensError(msg, code),
  } as unknown as NonNullable<CoreEditorViewScope['lens']>;
};

export const createAIEditorView = (
  editor: Editor,
  options: Readonly<{
    authorId?: string;
    authored?: Readonly<{
      intent?: 'direct' | 'edit' | 'propose';
      preview?: 'accepted' | 'proposed';
    }>;
    lens?: EditorLens;
    projection?: 'accepted' | 'proposed';
    readOnly?: boolean;
    root?: string;
    writePolicy?: 'direct' | 'propose-only';
  }>
): Editor => {
  const rawProjection = options.projection ?? options.authored?.preview;
  const projectionMode =
    rawProjection === 'accepted' || rawProjection === 'proposed'
      ? rawProjection
      : undefined;
  const scopedLens = normalizeLensForView(options.lens);
  return createView(editor, {
    ...(scopedLens ? { lens: scopedLens } : {}),
    ...(projectionMode
      ? {
          projectAuthored: (
            doc: DocumentValue,
            mode: 'accepted' | 'proposed'
          ) => projectAuthoredDocument(doc, { projection: mode }).document,
          projectionMode,
        }
      : {}),
    ...(scopedLens || projectionMode
      ? { projectTransaction: wrapProjectedTransaction }
      : {}),
    rawOptions: options,
    ...(options.readOnly !== undefined ? { readOnly: options.readOnly } : {}),
    ...(typeof options.root === 'string' ? { root: options.root } : {}),
    ...(typeof options.authorId === 'string'
      ? { userId: options.authorId }
      : {}),
  });
};

export function getProposalView(
  editor: Editor,
  authorId: string,
  root: string | undefined,
  cached: Editor | null
): Editor | null {
  if (!hasPlugin(editor, 'authored')) return null;
  return (
    cached ??
    createAIEditorView(editor, {
      authorId,
      authored: { intent: 'propose' },
      writePolicy: 'propose-only',
      ...(root !== undefined ? { root } : {}),
    })
  );
}

export function runAIUpdate<T>(
  editor: Editor,
  authorId: string,
  view: Editor,
  fn: (tx: Transaction) => T
) {
  const authored = editor.getPort(AuthoredPolicyPort) as
    | { readonly withAuthor?: <R>(id: string, cb: () => R) => R }
    | undefined;
  const run = () => {
    try {
      return updateResult(view, fn);
    } catch (error) {
      if (isRefusalLikeError(error)) {
        return { refusal: error.refusal, status: 'refused' as const };
      }
      throw error;
    }
  };
  return typeof authored?.withAuthor === 'function'
    ? authored.withAuthor(authorId, run)
    : run();
}

export const projectBlocksProposed = (
  editor: Editor,
  root: string | undefined,
  entries: ReadonlyArray<readonly [ElementNode, Path]>
): ElementNode[] => {
  const normalizedRoot = root && root !== 'main' ? root : undefined;
  const projectedDoc = projectAuthoredDocument(valueGet(editor), {
    projection: 'proposed',
  }).document;
  const out: ElementNode[] = [];
  for (const [fallback, path] of entries) {
    const candidate = getNodeAtDoc(projectedDoc, path, normalizedRoot);
    if (candidate && isElementNode(candidate)) {
      out.push(candidate);
    } else {
      const projected = projectAuthoredDocument(
        { children: [fallback] },
        { projection: 'proposed' }
      ).document.children[0];
      if (projected && isElementNode(projected)) {
        out.push(projected);
      } else {
        out.push(fallback);
      }
    }
  }
  return out;
};

export const projectSingleBlockProposed = (block: ElementNode): ElementNode => {
  const projected = projectAuthoredDocument(
    { children: [block] },
    { projection: 'proposed' }
  ).document.children[0];
  return projected && isElementNode(projected) ? projected : block;
};

const hasLockedFlagRecursive = (
  node: Descendant | null | undefined
): boolean => {
  if (!node || !isElementNode(node)) return false;
  if ((node as { readonly locked?: unknown }).locked === true) return true;
  return node.children.some((child) => hasLockedFlagRecursive(child));
};

export const hasNonWritableAt = (
  editor: Editor,
  target: unknown,
  options?: Readonly<{
    includeDescendants?: boolean;
    includeReadOnly?: boolean;
    root?: string;
  }>
): boolean => {
  const includeReadOnly = options?.includeReadOnly ?? true;
  const includeDescendants = options?.includeDescendants ?? true;
  if (includeReadOnly && editor.state.readOnly) {
    return true;
  }
  const lockPort = editor.getPort(LockPolicyPort);
  const defaultRoot =
    options?.root ??
    (() => {
      const r = editor.state.root;
      return r && r !== 'main' ? r : undefined;
    })();

  const findRawPathForProjectedNode = (
    projected: Descendant,
    normalizedRoot: string | undefined
  ): Path | null => {
    const rawDoc = getRawDocumentValue(editor);
    if (!rawDoc) return null;
    const rawChildren =
      normalizedRoot &&
      rawDoc.roots &&
      Object.hasOwn(rawDoc.roots, normalizedRoot)
        ? rawDoc.roots[normalizedRoot]
        : rawDoc.children;
    if (!rawChildren) return null;
    let origin: unknown = projected;
    const seen = new WeakSet<object>();
    while (origin && typeof origin === 'object' && !seen.has(origin)) {
      seen.add(origin);
      const next = getProjectedNodeOrigin(origin);
      if (!next || next === origin) break;
      origin = next;
    }
    const targetId =
      isElementNode(projected) &&
      typeof projected.id === 'string' &&
      projected.id.length > 0
        ? projected.id
        : null;
    const search = (
      nodes: readonly Descendant[],
      prefix: Path
    ): Path | null => {
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        const p = [...prefix, i];
        if (n === origin || n === projected) return p;
        if (targetId && isElementNode(n) && n.id === targetId) return p;
        if (isElementNode(n)) {
          const nested = search(n.children, p);
          if (nested) return nested;
        }
      }
      return null;
    };
    return search(rawChildren, []);
  };

  const checkPath = (path: Path, root: string | undefined): boolean => {
    const normalizedRoot = root && root !== 'main' ? root : undefined;
    let node: Descendant | null | undefined;
    if (path.length > 0) {
      for (let len = 1; len < path.length; len += 1) {
        const ancestor = nodeGet(editor, path.slice(0, len), normalizedRoot);
        if (
          ancestor &&
          isElementNode(ancestor) &&
          (ancestor as { readonly locked?: unknown }).locked === true
        ) {
          return true;
        }
      }
      node = nodeGet(editor, path, normalizedRoot);
      if (includeDescendants) {
        if (hasLockedFlagRecursive(node)) return true;
      } else if (
        node &&
        isElementNode(node) &&
        (node as { readonly locked?: unknown }).locked === true
      ) {
        return true;
      }
    }
    if (lockPort) {
      let lockPath = path;
      if (isEditorLensView(editor)) {
        if (path.length === 0) {
          return lockPort.isPathLocked([], normalizedRoot, {
            includeDescendants: false,
          });
        }
        const resolvedRaw = node
          ? findRawPathForProjectedNode(node, normalizedRoot)
          : null;
        if (!resolvedRaw) return false;
        lockPath = resolvedRaw;
      }
      if (
        lockPort.isPathLocked(lockPath, normalizedRoot, {
          includeDescendants,
        })
      ) {
        return true;
      }
    }
    return false;
  };

  if (Array.isArray(target)) {
    return checkPath(target as Path, defaultRoot);
  }
  if (typeof target === 'string' || typeof target === 'number') {
    const entry = nodesGet(editor, target as NodeKey);
    return entry ? checkPath(entry[1], defaultRoot) : false;
  }
  if (target && typeof target === 'object') {
    const sel = target as Record<string, unknown>;
    const root =
      typeof sel.root === 'string' && sel.root !== 'main'
        ? sel.root
        : defaultRoot;
    if (
      (sel.kind === 'nodes' || sel.kind === 'node') &&
      Array.isArray(sel.paths)
    ) {
      return (sel.paths as Path[]).some((p) => checkPath(p, root));
    }
    if (sel.kind === 'grid') {
      if (
        Array.isArray(sel.tablePath) &&
        checkPath(sel.tablePath as Path, root)
      ) {
        return true;
      }
      if (Array.isArray(sel.paths)) {
        return (sel.paths as Path[]).some((p) => checkPath(p, root));
      }
      const edges = [sel.anchorCellPath, sel.focusCellPath].filter(
        (p): p is Path => Array.isArray(p)
      );
      return edges.some((p) => checkPath(p, root));
    }
    if (Array.isArray(sel.path)) return checkPath(sel.path, root);
    if (isRange(target)) {
      const [start, end] = rangeEdges(target);
      return checkPath(start.path, root) || checkPath(end.path, root);
    }
  }
  return false;
};

const countDescendantElements = (node: Descendant): number => {
  if (!isElementNode(node)) return 0;
  let total = 1;
  for (const child of node.children) {
    total += countDescendantElements(child);
  }
  return total;
};

export const isLensPathPrunedContainer = (
  editor: Editor,
  path: Path,
  root?: string
): boolean => {
  if (!isEditorLensView(editor)) return false;
  const normalizedRoot = root && root !== 'main' ? root : undefined;
  const visibleNode = nodeGet(editor, path, normalizedRoot);
  if (!visibleNode || !isElementNode(visibleNode)) return false;

  let origin: unknown = visibleNode;
  const seen = new WeakSet<object>();
  while (origin && typeof origin === 'object' && !seen.has(origin)) {
    seen.add(origin);
    const parentOrigin = getProjectedNodeOrigin(origin);
    if (!parentOrigin || parentOrigin === origin) break;
    origin = parentOrigin;
  }
  if (origin && origin !== visibleNode && isElementNode(origin)) {
    const rawEl = origin;
    if (rawEl.children.length > visibleNode.children.length) return true;
    if (countDescendantElements(rawEl) > countDescendantElements(visibleNode)) {
      return true;
    }
  }

  // Also check via raw document value if element has an id
  const rawDoc = getRawDocumentValue(editor);
  if (!rawDoc) return false;
  const rawChildren =
    normalizedRoot &&
    rawDoc.roots &&
    Object.hasOwn(rawDoc.roots, normalizedRoot)
      ? rawDoc.roots[normalizedRoot]
      : rawDoc.children;
  const visibleId =
    typeof visibleNode.id === 'string' && visibleNode.id.length > 0
      ? visibleNode.id
      : null;
  if (visibleId && rawChildren) {
    const findById = (nodes: readonly Descendant[]): ElementNode | null => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        if (n.id === visibleId) return n;
        const nested = findById(n.children);
        if (nested) return nested;
      }
      return null;
    };
    const rawMatch = findById(rawChildren);
    if (rawMatch) {
      if (rawMatch.children.length > visibleNode.children.length) return true;
      if (
        countDescendantElements(rawMatch) > countDescendantElements(visibleNode)
      ) {
        return true;
      }
    }
  }
  return false;
};

const authoredChangeSpan = (nodes: readonly Descendant[], changeId: string) => {
  const matches: Descendant[] = [];
  let index = 0;
  let start = 0;
  let end = 0;

  const visit = (node: Descendant) => {
    index += 1;
    const { authored } = node;
    if (
      Array.isArray(authored) &&
      authored.some(
        (entry) =>
          entry &&
          (entry.change === changeId ||
            entry.id === changeId ||
            entry.changeId === changeId)
      )
    ) {
      if (!matches.length) start = index;
      end = index;
      matches.push(node);
    }
    if (isElementNode(node)) node.children.forEach(visit);
  };
  nodes.forEach(visit);

  // Hidden blocks can separate two visible marks with the same change ID.
  return { matches, span: end - start };
};

export const hasHiddenAuthoredChangeOccurrence = (
  editor: Editor,
  changeId: string,
  root?: string
): boolean => {
  if (!isEditorLensView(editor)) return false;
  const rawDoc = getRawDocumentValue(editor);
  if (!rawDoc) return true;
  const normalizedRoot = root && root !== 'main' ? root : undefined;
  const rawChildren = normalizedRoot
    ? rawDoc.roots && Object.hasOwn(rawDoc.roots, normalizedRoot)
      ? rawDoc.roots[normalizedRoot]
      : undefined
    : rawDoc.children;
  if (!rawChildren) return true;
  const visibleChildren = childrenGet(editor, normalizedRoot);
  return !sameValue(
    authoredChangeSpan(rawChildren, changeId),
    authoredChangeSpan(visibleChildren, changeId)
  );
};

export {
  getHeadingType,
  getParagraphType,
  isListItem,
  landListContent,
  type ListLanding,
  type NodeReader,
} from './aiDraftListLanding.internal';

export const stripIdsForCompare = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stripIdsForCompare);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      if (key === 'id') continue;
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) out[key] = stripIdsForCompare(entry);
    }
    return out;
  }
  return value;
};

export const hashBlock = (node: unknown): string =>
  hashString(canonicalJson(node));

export const getHeadingLevel = (
  _editor: Editor,
  node: ElementNode
): number | undefined => {
  if (node.type === 'heading') {
    const { level } = node as { readonly level?: unknown };
    return typeof level === 'number' && level >= 1 && level <= 6 ? level : 1;
  }
  const match = /^h([1-6])$/.exec(node.type);
  return match ? Number(match[1]) : undefined;
};

const readDocumentRootChildren = (
  value: DocumentValue,
  root?: string
): readonly Descendant[] => {
  if (root && root !== 'main') {
    return value.roots && Object.hasOwn(value.roots, root)
      ? value.roots[root]
      : [];
  }
  return value.children;
};

export const readShownPreview = (
  editor: Editor
): 'accepted' | 'proposed' | undefined => {
  const viewAuthored = getEditorViewAuthored(editor);
  if (
    viewAuthored?.preview === 'accepted' ||
    viewAuthored?.preview === 'proposed'
  ) {
    return viewAuthored.preview;
  }
  if (hasPlugin(editor, 'authored')) {
    return authoredView(editor).preview;
  }
  return undefined;
};

export const isEditorDraftView = (editor: Editor): boolean =>
  getEditorViewAuthored(editor)?.intent === 'propose';

export type EditorBranch = ReturnType<typeof createCoreBranch> & {
  readonly baseRevision?: string;
  readonly diff?: () => unknown;
  readonly merge?: (options?: unknown) => unknown;
};

const BRANCH_BASE_DOCS = new WeakMap<Editor, DocumentValue>();

export const recordBranchBaseDoc = (branch: Editor): void => {
  if (isEditorBranch(branch) && !BRANCH_BASE_DOCS.has(branch)) {
    BRANCH_BASE_DOCS.set(branch, cloneValue(valueGet(branch)));
  }
};

export const getBranchBaseDoc = (branch: Editor): DocumentValue | undefined =>
  BRANCH_BASE_DOCS.get(branch);

export { createCoreBranch };

export const isEditorBranch = (editor: unknown): editor is EditorBranch =>
  Boolean(
    editor &&
    typeof editor === 'object' &&
    getBranchSourceMeta(editor as Editor)
  );

export const getCompiledEditorSchema = (editor: Editor) => editor.state.schema;

export const getEditorAuthoredDocumentCapability = (editor: Editor) => {
  if (!hasPlugin(editor, 'authored')) return null;
  const matchesOriginOrId = (
    projected: Descendant,
    raw: Descendant
  ): boolean => {
    let cur: unknown = projected;
    const seen = new WeakSet<object>();
    while (cur && typeof cur === 'object' && !seen.has(cur)) {
      if (cur === raw) return true;
      seen.add(cur);
      const orig = getProjectedNodeOrigin(cur);
      if (!orig || orig === cur) break;
      cur = orig;
    }
    if (
      isElementNode(projected) &&
      isElementNode(raw) &&
      typeof raw.id === 'string' &&
      raw.id.length > 0 &&
      projected.id === raw.id
    ) {
      return true;
    }
    return false;
  };
  const isWholeBlockPendingDelete = (node: Descendant): boolean => {
    if (!isElementNode(node)) return false;
    const rawAuthored = (node as { readonly authored?: unknown }).authored;
    if (!Array.isArray(rawAuthored)) return false;
    return rawAuthored.some(
      (m) =>
        typeof m === 'object' &&
        m !== null &&
        (m as { readonly kind?: unknown }).kind === 'delete'
    );
  };
  return {
    projectBlocks: (
      doc: DocumentValue,
      mode: 'accepted' | 'proposed',
      _schema: unknown,
      root: string,
      paths: readonly Path[]
    ): Readonly<{ blocks: readonly Descendant[]; ok: true }> => {
      const projectedDoc = projectAuthoredDocument(doc, {
        projection: mode,
      }).document;
      const normalizedRoot = root && root !== 'main' ? root : undefined;
      const projChildren = readDocumentRootChildren(
        projectedDoc,
        normalizedRoot
      );
      const blocks: Descendant[] = [];
      for (const path of paths) {
        const rawNode = getNodeAtDoc(doc, path, normalizedRoot);
        if (!rawNode) continue;
        if (mode === 'proposed' && isWholeBlockPendingDelete(rawNode)) {
          continue;
        }
        const candidate = getNodeAtDoc(projectedDoc, path, normalizedRoot);
        if (candidate && matchesOriginOrId(candidate, rawNode)) {
          blocks.push(candidate);
          continue;
        }
        if (path.length === 1) {
          const matched = projChildren.find((p) =>
            matchesOriginOrId(p, rawNode)
          );
          if (matched) blocks.push(matched);
          continue;
        }
        if (candidate) blocks.push(candidate);
      }
      return { blocks, ok: true };
    },
  };
};

export {
  evaluateMutationBudget,
  type MutationBudget,
  validateMutationBudget,
} from './aiMutationBudget.internal';

export const AI_CORE_PLUGINS = Object.freeze({
  codeBlock: 'codeBlock',
  tableCell: 'tableCell',
  tableRow: 'tableRow',
});
