import {
  authoredChange,
  authoredView,
  projectAuthoredDocument,
} from '../../authored';
import {
  allowsTransfer,
  blockOf,
  blocksIn,
  createBranch,
  type DocumentJSON,
  type Editor,
  type EditorState,
  elementOf,
  type ElementNode,
  ends,
  hasPlugin,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  type Point,
  rangeOf,
  type Selection,
  span,
  type Span,
  type Transaction,
  valueOf,
} from '../../core';
import { branchBaseDoc } from '../../core/branch';
import { selectionRoot } from '../../core/tree-selection';
import { canonicalJson } from '../../internal/engine-kit';
import type { EditorLens } from '../../lens';
import {
  type AIVisibilityLens,
  getEditorEffectiveLens,
  isEditorLensView,
} from './aiPolicy.internal';
import {
  blockAtPath,
  cloneJsonValue,
  type IndexPath as Path,
  nodeAtDocPath,
  nodeAtPath,
  normalizeRoot,
  pathOfBlock,
  readRootChildrenFromDoc,
  selectionRootOf,
} from './aiTree.internal';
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

  const { code, reason } = record as { code?: unknown; reason?: unknown };

  return (
    reason === 'block-locked' ||
    reason === 'node-write-veto' ||
    code === 'block-locked' ||
    (typeof code === 'string' && code.startsWith('root-locked:'))
  );
};

export const getRootOwner = (editor: Editor): Editor => editor;

export const projectBlocksProposed = (
  editor: Editor,
  root: string | undefined,
  entries: ReadonlyArray<readonly [ElementNode, Path]>
): ElementNode[] => {
  const normalizedRoot = normalizeRoot(root);
  const projectedDoc = hasPlugin(editor, 'authored')
    ? projectAuthoredDocument(editor, 'accepted')
    : valueOf(editor);
  const out: ElementNode[] = [];
  for (const [fallback, path] of entries) {
    const candidate = nodeAtDocPath(projectedDoc, path, normalizedRoot);
    if (candidate && isElementNode(candidate)) {
      out.push(candidate);
    } else {
      out.push(fallback);
    }
  }
  return out;
};

export const projectSingleBlockProposed = (block: ElementNode): ElementNode =>
  block;

const hasLockedFlagRecursive = (node: NodeJSON | null | undefined): boolean => {
  if (!node || !isElementNode(node)) return false;
  if ((node as { readonly locked?: unknown }).locked === true) return true;
  return node.children.some((child) => hasLockedFlagRecursive(child));
};

const isPointLike = (value: unknown): value is Point =>
  typeof value === 'object' &&
  value !== null &&
  'pos' in value &&
  typeof (value as { pos?: unknown }).pos === 'number';

const isSpanLike = (value: unknown): value is Span =>
  typeof value === 'object' &&
  value !== null &&
  'anchor' in value &&
  'focus' in value &&
  isPointLike((value as { anchor?: unknown }).anchor) &&
  isPointLike((value as { focus?: unknown }).focus);

const isSelectionLike = (value: unknown): value is Selection =>
  typeof value === 'object' &&
  value !== null &&
  'kind' in value &&
  typeof (value as { kind?: unknown }).kind === 'string';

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
  if (includeReadOnly && editor.readOnly) {
    return true;
  }
  const defaultRoot =
    normalizeRoot(options?.root) ?? selectionRootOf(editor.selection);

  const hasLockedAncestor = (path: Path, root: string | undefined): boolean => {
    const normalizedRoot = normalizeRoot(root);
    for (let len = 1; len < path.length; len += 1) {
      const ancestor = nodeAtPath(editor, path.slice(0, len), normalizedRoot);
      if (
        ancestor &&
        isElementNode(ancestor) &&
        (ancestor as { readonly locked?: unknown }).locked === true
      ) {
        return true;
      }
    }
    return false;
  };

  const checkBlock = (
    blk: ReturnType<typeof elementOf>,
    root: string | undefined
  ): boolean => {
    if (!blk) {
      return !allowsTransfer(editor, 'cut', span(0, 0, root));
    }
    const blkPath = pathOfBlock(editor, blk);
    if (blkPath.length > 1 && hasLockedAncestor(blkPath, blk.root ?? root)) {
      return true;
    }
    if (includeDescendants) {
      if (hasLockedFlagRecursive(blk.node)) return true;
      return !allowsTransfer(
        editor,
        'cut',
        span(blk.at, blk.end + 1, blk.root)
      );
    }
    if ((blk.node as { readonly locked?: unknown }).locked === true) {
      return true;
    }
    return !allowsTransfer(editor, 'cut', span(blk.start, blk.start, blk.root));
  };

  const checkPath = (path: Path, root: string | undefined): boolean => {
    const normalizedRoot = normalizeRoot(root);
    if (path.length === 0) {
      return !allowsTransfer(editor, 'cut', span(0, 0, normalizedRoot));
    }
    if (hasLockedAncestor(path, normalizedRoot)) {
      return true;
    }
    const blk = blockAtPath(editor, path, normalizedRoot);
    if (blk) return checkBlock(blk, normalizedRoot);
    const parentBlk =
      path.length > 1
        ? blockAtPath(editor, path.slice(0, -1), normalizedRoot)
        : null;
    if (parentBlk) {
      return !allowsTransfer(
        editor,
        'cut',
        span(parentBlk.start, parentBlk.start, parentBlk.root)
      );
    }
    return false;
  };

  if (Array.isArray(target)) {
    return checkPath(target as Path, defaultRoot);
  }
  if (typeof target === 'string') {
    const blk = elementOf(editor, target as NodeKey);
    return blk ? checkBlock(blk, blk.root) : false;
  }
  if (isPointLike(target)) {
    const root = normalizeRoot(target.root) ?? defaultRoot;
    if (!allowsTransfer(editor, 'cut', span(target.pos, target.pos, root))) {
      return true;
    }
    const blk = blockOf(editor, target);
    return blk ? checkBlock(blk, root) : false;
  }
  if (isSpanLike(target)) {
    const { from, to, root } = ends(target);
    const effectiveRoot = normalizeRoot(root) ?? defaultRoot;
    const range = span(from, to, effectiveRoot);
    if (!allowsTransfer(editor, 'cut', range)) return true;
    for (const blk of blocksIn(editor, range)) {
      if (checkBlock(blk, effectiveRoot)) return true;
    }
    const anchorBlk = blockOf(editor, target.anchor);
    return anchorBlk ? checkBlock(anchorBlk, effectiveRoot) : false;
  }
  if (isSelectionLike(target)) {
    if (target.kind === 'node') {
      return target.keys.some((k) => {
        const blk = elementOf(editor, k);
        return blk ? checkBlock(blk, blk.root) : false;
      });
    }
    if (target.kind === 'grid') {
      const anchorBlk = elementOf(editor, target.anchor);
      const focusBlk = elementOf(editor, target.focus);
      return (
        (anchorBlk
          ? checkBlock(anchorBlk, anchorBlk.root ?? defaultRoot)
          : false) ||
        (focusBlk ? checkBlock(focusBlk, focusBlk.root ?? defaultRoot) : false)
      );
    }
    const range = rangeOf(target);
    if (range) {
      const { from, to, root } = ends(range);
      return !allowsTransfer(
        editor,
        'cut',
        span(from, to, normalizeRoot(root) ?? defaultRoot)
      );
    }
  }
  return false;
};

const countDescendantElements = (node: NodeJSON): number => {
  if (!isElementNode(node)) return 0;
  let total = 1;
  for (const child of node.children) {
    total += countDescendantElements(child);
  }
  return total;
};

const STATE_RAW_DOC = new WeakMap<EditorState, DocumentJSON>();
const STATE_LENS_CACHE = new WeakMap<
  EditorState,
  WeakMap<
    EditorLens,
    { doc: DocumentJSON; visibleByRoot: Map<string, Map<string, ElementNode>> }
  >
>();

const cachedRawDoc = (editor: Editor): DocumentJSON => {
  const { state } = editor;
  let doc = STATE_RAW_DOC.get(state);
  if (!doc) {
    doc = valueOf(editor);
    STATE_RAW_DOC.set(state, doc);
  }
  return doc;
};

export const cachedLensView = (
  editor: Editor,
  lens: EditorLens,
  normalizedRoot: string | undefined
): Readonly<{
  doc: DocumentJSON;
  visibleById: ReadonlyMap<string, ElementNode>;
  visibleIds: ReadonlySet<string>;
}> => {
  const { state } = editor;
  let byLens = STATE_LENS_CACHE.get(state);
  if (!byLens) {
    byLens = new WeakMap();
    STATE_LENS_CACHE.set(state, byLens);
  }
  let entry = byLens.get(lens);
  if (!entry) {
    entry = {
      doc: lens.projectValue(cachedRawDoc(editor)),
      visibleByRoot: new Map(),
    };
    byLens.set(lens, entry);
  }
  const rootKey = normalizedRoot ?? '';
  let visibleById = entry.visibleByRoot.get(rootKey);
  if (!visibleById) {
    const map = new Map<string, ElementNode>();
    const collect = (nodes: readonly NodeJSON[]) => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        if (typeof n.id === 'string' && n.id && !map.has(n.id)) {
          map.set(n.id, n);
        }
        collect(n.children);
      }
    };
    collect(readRootChildrenFromDoc(entry.doc, normalizedRoot));
    entry.visibleByRoot.set(rootKey, map);
    visibleById = map;
  }
  return {
    doc: entry.doc,
    visibleById,
    visibleIds: visibleById as unknown as ReadonlySet<string>,
  };
};

export const isLensPathPrunedContainer = (
  editor: Editor,
  path: Path,
  root?: string,
  lens?: AIVisibilityLens
): boolean => {
  const effectiveLens = getEditorEffectiveLens(editor, lens);
  if (!effectiveLens) return false;
  const normalizedRoot = normalizeRoot(root);
  const rawDoc = cachedRawDoc(editor);
  const rawMatch = nodeAtDocPath(rawDoc, path, normalizedRoot);
  if (!rawMatch || !isElementNode(rawMatch)) return false;

  const { doc: projectedDoc } = cachedLensView(
    editor,
    effectiveLens,
    normalizedRoot
  );
  const projectedChildren = readRootChildrenFromDoc(
    projectedDoc,
    normalizedRoot
  );
  const rawId =
    typeof rawMatch.id === 'string' && rawMatch.id.length > 0
      ? rawMatch.id
      : null;

  let projectedNode: ElementNode | null = null;
  if (rawId) {
    const findById = (nodes: readonly NodeJSON[]): ElementNode | null => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        if (n.id === rawId) return n;
        const nested = findById(n.children);
        if (nested) return nested;
      }
      return null;
    };
    projectedNode = findById(projectedChildren);
  }
  if (!projectedNode) {
    const byPath = nodeAtDocPath(projectedDoc, path, normalizedRoot);
    if (byPath && isElementNode(byPath) && byPath.type === rawMatch.type) {
      projectedNode = byPath;
    }
  }
  if (!projectedNode) return false;

  return (
    rawMatch.children.length > projectedNode.children.length ||
    countDescendantElements(rawMatch) > countDescendantElements(projectedNode)
  );
};

export const isSpanHiddenByLens = (
  editor: Editor,
  range: Span,
  root?: string,
  lens?: AIVisibilityLens
): boolean => {
  const effectiveLens = getEditorEffectiveLens(editor, lens);
  if (!effectiveLens) return false;
  const normalizedRoot = normalizeRoot(root);
  if (normalizeRoot(selectionRoot(range)) !== normalizedRoot) return true;

  const { visibleIds } = cachedLensView(editor, effectiveLens, normalizedRoot);

  const { from, to } = ends(range);
  const docSize = editor.state.doc.size(normalizedRoot);
  const probe =
    from === to
      ? span(Math.max(0, from - 1), Math.min(docSize, to + 1), normalizedRoot)
      : span(from, to, normalizedRoot);

  for (const blk of blocksIn(editor, probe)) {
    if (
      typeof blk.node.id === 'string' &&
      blk.node.id &&
      !visibleIds.has(blk.node.id)
    ) {
      return true;
    }
    for (const [k, _at, n] of editor.state.doc.nodes(
      span(blk.start, blk.end, normalizedRoot)
    )) {
      if (!isElementNode(n) || typeof n.id !== 'string' || !n.id) continue;
      if (visibleIds.has(n.id)) continue;
      const el = elementOf(editor, k);
      if (el && to >= el.at && from <= el.end + 1) {
        return true;
      }
    }
  }
  return false;
};

export const hasHiddenAuthoredChangeOccurrence = (
  editor: Editor,
  changeId: string,
  root?: string,
  lens?: AIVisibilityLens
): boolean => {
  const effectiveLens = getEditorEffectiveLens(editor, lens);
  if (!effectiveLens && !isEditorLensView(editor)) return false;
  if (!hasPlugin(editor, 'authored')) return false;
  const change = authoredChange(editor, changeId);
  if (!change) return false;
  const normalizedRoot = normalizeRoot(root);
  const rawDoc = valueOf(editor);
  const projectedDoc = effectiveLens
    ? effectiveLens.projectValue(rawDoc)
    : rawDoc;
  const visibleIds = new Set<string>();
  const collectIds = (nodes: readonly NodeJSON[]) => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      if (typeof n.id === 'string' && n.id) visibleIds.add(n.id);
      collectIds(n.children);
    }
  };
  collectIds(readRootChildrenFromDoc(projectedDoc, normalizedRoot));

  let projectedVisibleIds: Set<string> | null = null;
  const getProjectedVisibleIds = () => {
    if (projectedVisibleIds) return projectedVisibleIds;
    const visible = new Set<string>();
    const accepted = projectAuthoredDocument(editor, 'accepted');
    const projectedAccepted = effectiveLens
      ? effectiveLens.projectValue(accepted)
      : accepted;
    const collectProjected = (nodes: readonly NodeJSON[]) => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        if (typeof n.id === 'string' && n.id) visible.add(n.id);
        collectProjected(n.children);
      }
    };
    collectProjected(
      readRootChildrenFromDoc(projectedAccepted, normalizedRoot)
    );
    projectedVisibleIds = visible;
    return visible;
  };

  for (const part of change.parts) {
    if (normalizeRoot(selectionRoot(part.base)) !== normalizedRoot) continue;
    if (isSpanHiddenByLens(editor, part.base, normalizedRoot, lens)) {
      return true;
    }
    const targetNode = part.node
      ? elementOf(editor, part.node)
      : blockOf(editor, part.base.anchor);
    if (!targetNode) {
      if (part.kind === 'insert') {
        const acceptedVisible = getProjectedVisibleIds();
        for (const child of part.content.value.children) {
          if (
            isElementNode(child) &&
            typeof child.id === 'string' &&
            child.id &&
            !acceptedVisible.has(child.id)
          ) {
            return true;
          }
        }
        continue;
      }
      return true;
    }
    if (
      typeof targetNode.node.id === 'string' &&
      targetNode.node.id &&
      !visibleIds.has(targetNode.node.id)
    ) {
      return true;
    }
  }
  return false;
};

export { getParagraphType, isListItem } from './aiDraftListLanding.internal';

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

export const readShownPreview = (
  editor: Editor
): 'accepted' | 'proposed' | undefined => {
  if (!hasPlugin(editor, 'authored')) return undefined;
  const { mode } = authoredView(editor);
  if (mode === 'accepted' || mode === 'original') return 'accepted';
  return undefined;
};

export const isEditorDraftView = (editor: Editor): boolean =>
  hasPlugin(editor, 'authored') && authoredView(editor).intent === 'propose';

export type EditorBranch = Editor & {
  readonly baseRevision?: string;
  readonly diff?: () => unknown;
  readonly merge?: (options?: unknown) => unknown;
};

interface BranchSourceMeta {
  readonly baseDocument: DocumentJSON;
  readonly sourceEditor: Editor;
}

const BRANCH_SOURCE_META = new WeakMap<Editor, BranchSourceMeta>();
const BRANCH_BASE_DOCS = new WeakMap<Editor, DocumentJSON>();

export const createCoreBranch = (editor: Editor): EditorBranch => {
  const branch = createBranch(editor) as EditorBranch;
  const baseDocument = cloneJsonValue(branchBaseDoc(branch) ?? valueOf(editor));
  BRANCH_SOURCE_META.set(branch, {
    baseDocument,
    sourceEditor: editor,
  });
  BRANCH_BASE_DOCS.set(branch, baseDocument);
  return branch;
};

export const recordBranchBaseDoc = (branch: Editor): void => {
  if (!BRANCH_BASE_DOCS.has(branch)) {
    BRANCH_BASE_DOCS.set(
      branch,
      cloneJsonValue(branchBaseDoc(branch) ?? valueOf(branch))
    );
  }
};

export const getBranchBaseDoc = (branch: Editor): DocumentJSON | undefined =>
  BRANCH_BASE_DOCS.get(branch) ??
  BRANCH_SOURCE_META.get(branch)?.baseDocument ??
  branchBaseDoc(branch) ??
  undefined;

export const isEditorBranch = (editor: unknown): editor is EditorBranch =>
  Boolean(
    editor &&
    typeof editor === 'object' &&
    BRANCH_SOURCE_META.has(editor as Editor)
  );

export const checkLensWriteAllowed = (
  editor: Editor,
  lens: EditorLens | null,
  run: (tx: Transaction) => void,
  initialValue?: DocumentJSON
): Readonly<{ allow: boolean; reason?: string }> => {
  if (!lens) return { allow: true };
  if (lens.readOnly) {
    return { allow: false, reason: `lens-read-only:${lens.name}` };
  }
  const probe = createBranch(editor, {
    history: false,
    ...(initialValue ? { initialValue } : {}),
  });
  try {
    const start = probe.state;
    const receipt = probe.update(run, { save: false });
    if (!receipt) return { allow: true };
    const next = probe.state;
    for (const change of receipt.changes) {
      const admission = lens.checkWrite(start, next, change);
      if (!admission.allow) {
        return {
          allow: false,
          reason: admission.reason ?? `lens-write-denied:${lens.name}`,
        };
      }
    }
    return { allow: true };
  } finally {
    probe.destroy();
  }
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
