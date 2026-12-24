import { authoredViewMode, projectAuthoredDocument } from '../../authored';
import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  getPlainText,
  getProjectedNodeOrigin,
  LockPolicyPort,
  type NodeEntry,
  type NodeKey,
  type Path,
  type Point,
  sameValue,
  type Transaction,
  isElementNode,
  isRange,
  pathParent,
  rangeEdges,
  childrenGet,
  nodeGet,
  nodesGet,
  valueGet,
  nodesChildren,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getBranchSourceMeta,
  getRawDocumentValue,
} from '../../core/commit-pipeline';
import { createCoreBranch } from '../../core/editor-branch';
import type { CoreEditorViewScope } from '../../core/editor-types';
import { createCoreEditorView, getEditorViewAuthored } from '../../core/scope';
import { wrapProjectedTransaction } from '../../core/scope-projection';
import { type EditorLens, EditorLensError } from '../../lens';
import { isEditorLensView } from './aiPolicy.internal';
import { canonicalJson, hashString } from './editorAgentDispatcher.internal';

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

const getRootOwner = (editor: Editor): Editor => {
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
  return createCoreEditorView(editor, {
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

export const createAuthoredEditorView = (
  editor: Editor,
  options: Readonly<{
    authorId?: string;
    authored?: Readonly<{
      intent?: 'direct' | 'edit' | 'propose';
      preview?: 'accepted' | 'proposed';
    }>;
    root?: string;
    writePolicy?: 'direct' | 'propose-only';
  }>
): Editor => createAIEditorView(editor, options);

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

export const getParagraphType = (editor: Editor): string => {
  const entry = editor.kit?.pluginsByKey?.get('paragraph');
  const type = (
    entry?.handle as { readonly node?: { readonly type?: string } } | undefined
  )?.node?.type;
  return typeof type === 'string' && type.length > 0 ? type : 'paragraph';
};

export const getHeadingType = (editor: Editor): string | undefined => {
  const entry = editor.kit?.pluginsByKey?.get('heading');
  const type = (
    entry?.handle as { readonly node?: { readonly type?: string } } | undefined
  )?.node?.type;
  return typeof type === 'string' && type.length > 0 ? type : undefined;
};

export const isListItem = (
  node: unknown
): node is ElementNode &
  (Readonly<{ listType: string }> | Readonly<{ listStyleType: string }>) =>
  isElementNode(node) &&
  (typeof node.listType === 'string' ||
    typeof (node as { readonly listStyleType?: unknown }).listStyleType ===
      'string');

const listItemDepth = (node: ElementNode): number =>
  typeof node.indent === 'number' &&
  Number.isFinite(node.indent) &&
  node.indent > 0
    ? Math.floor(node.indent)
    : 1;

const listStyleOf = (node: ElementNode): string | undefined => {
  const raw =
    (node as { readonly listStyleType?: unknown }).listStyleType ??
    node.listType;
  return typeof raw === 'string' ? raw : undefined;
};

const listTypeOf = (node: ElementNode): string | undefined => {
  if (typeof node.listType === 'string') return node.listType;
  const style = (node as { readonly listStyleType?: unknown }).listStyleType;
  if (typeof style !== 'string') return undefined;
  if (
    style === 'disc' ||
    style === 'circle' ||
    style === 'square' ||
    style === 'bulleted'
  ) {
    return 'bulleted';
  }
  if (style === 'todo' || style === 'task') return 'todo';
  return 'numbered';
};

let freshListSeq = 0;
const createFreshListId = (): string => {
  freshListSeq += 1;
  return `ai_list_${freshListSeq.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
};

export type NodeReader =
  | import('../../core').Reader
  | Readonly<{
      children?: (root?: string) => readonly Descendant[];
      nodes: Readonly<{
        children?: (at: Path) => readonly Descendant[];
        get: (
          at?: Path,
          options?: Record<string, unknown>
        ) => readonly [Descendant, Path] | undefined;
      }>;
    }>;

const readNodeChildren = (
  state: NodeReader,
  at: Path
): readonly Descendant[] => {
  if ('~state' in state) {
    return nodesChildren(state, at);
  }
  const bag = state as Readonly<{
    children?: (root?: string) => readonly Descendant[];
    nodes: Readonly<{
      children?: (at: Path) => readonly Descendant[];
      get: (
        at?: Path,
        options?: Record<string, unknown>
      ) => readonly [Descendant, Path] | undefined;
    }>;
  }>;
  if (typeof bag.nodes.children === 'function') {
    return bag.nodes.children(at);
  }
  if (at.length === 0) {
    return typeof bag.children === 'function' ? bag.children() : [];
  }
  const entry = bag.nodes.get(at);
  return entry && isElementNode(entry[0]) ? entry[0].children : [];
};

export type ListLanding =
  | Readonly<{
      block: ElementNode | undefined;
      kind: 'kept' | 'replaced';
    }>
  | Readonly<{
      kind: 'line';
      line: NodeEntry<ElementNode>;
    }>;

export const landListContent = <N extends Descendant>(
  state: NodeReader,
  content: readonly N[],
  landing: ListLanding,
  {
    headingType,
    placement,
  }: Readonly<{
    headingType: string | undefined;
    placement: 'land' | 'move' | 'paste';
  }>
): ReadonlyArray<ElementNode | N> => {
  const sourceOf = (node: ElementNode) =>
    typeof node.listId === 'string' ? node.listId : '';
  const heads = new Map<string, ElementNode>();
  let first: ElementNode | undefined;
  const scan = (nodes: readonly Descendant[], top: boolean) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (isListItem(node)) {
        const source = sourceOf(node);
        if (!heads.has(source)) heads.set(source, node);
        if (top) first ??= node;
      }
      scan(node.children, false);
    }
  };
  scan(content, true);

  const into = landing.kind === 'line' ? landing.line[0] : landing.block;
  const land = placement === 'land';
  const shift = land && into && isListItem(into) ? listItemDepth(into) - 1 : 0;

  if (heads.size === 0 && shift === 0) return content;

  const joinedSource = first ? sourceOf(first) : undefined;
  let anchor: ElementNode | undefined;

  const isCompatibleList = (
    candidate: ElementNode,
    target: ElementNode
  ): boolean => {
    if (!isListItem(candidate)) return false;
    const candType = listTypeOf(candidate);
    const targetType = listTypeOf(target);
    if (candType !== targetType) return false;
    const targetHeading =
      headingType !== undefined && target.type === headingType;
    const candHeading =
      headingType !== undefined && candidate.type === headingType;
    if (targetHeading !== candHeading) return false;
    if (land) {
      const candStyle = listStyleOf(candidate);
      const targetStyle = listStyleOf(target);
      if (candStyle && targetStyle && candStyle !== targetStyle) return false;
    }
    return true;
  };

  if (first) {
    if (landing.kind === 'line') {
      const linePath = landing.line[1];
      const parentPath = linePath.length > 0 ? pathParent(linePath) : [];
      const lineIdx = linePath.at(-1) ?? 0;
      const siblings = readNodeChildren(state, parentPath);
      for (let i = lineIdx - 1; i >= 0 && lineIdx - i <= 64; i -= 1) {
        const sib = siblings[i];
        if (!sib || !isElementNode(sib) || !isListItem(sib)) break;
        if (isCompatibleList(sib, first)) {
          anchor = sib;
          break;
        }
      }
    } else if (into && isCompatibleList(into, first)) {
      anchor = into;
    }
  }

  const joinedListId =
    anchor && typeof anchor.listId === 'string' ? anchor.listId : undefined;
  const joinedLevels =
    anchor && anchor.listLevels !== undefined ? anchor.listLevels : undefined;

  const fresh = new Map(
    [...heads.keys()].map((source) => [source, createFreshListId()])
  );

  const landElement = (node: ElementNode, top: boolean): ElementNode => {
    const children = node.children.map((child) =>
      isElementNode(child) ? landElement(child, false) : child
    );
    if (!isListItem(node)) {
      return { ...node, children };
    }
    const source = sourceOf(node);
    const nextIndent = Math.max(1, listItemDepth(node) + (top ? shift : 0));
    const isJoined = anchor !== undefined && source === joinedSource;
    const nextListId = isJoined ? joinedListId : fresh.get(source);
    const next: Record<string, unknown> = {
      ...node,
      children,
      indent: nextIndent,
    };
    if (nextListId !== undefined) {
      next.listId = nextListId;
    } else {
      delete next.listId;
    }
    if (isJoined && joinedLevels !== undefined) {
      next.listLevels = joinedLevels;
    }
    return next as ElementNode;
  };

  return content.map((node) =>
    isElementNode(node) ? landElement(node, true) : node
  );
};

export type SpeculativeAnchorInput =
  | Readonly<{ at: Path; kind: 'block'; root?: string }>
  | Readonly<{ from: Path; kind: 'blocks'; root?: string; to: Path }>
  | Readonly<{ at: Point; kind: 'point'; root?: string }>;

type AIDraftSpeculativeLaneSnapshot<
  TTail = readonly Descendant[],
  TMeta = Record<string, unknown>,
> = Readonly<{
  active: boolean;
  anchor: SpeculativeAnchorInput;
  hypothesisTail: TTail;
  id: string;
  meta: TMeta;
  stablePrefix: TTail;
  status: 'aborted' | 'active' | 'committed' | 'stale';
}>;

export interface AIDraftSpeculativeLane<
  TTail = readonly Descendant[],
  TMeta = Record<string, unknown>,
> {
  readonly abort: (opts?: { readonly tx?: object }) => void;
  readonly promote: (opts: {
    readonly apply: (tx: Transaction) => void;
    readonly tx: Transaction;
  }) => Readonly<{ status: 'aborted' | 'staged' }>;
  readonly revise: (patch: {
    readonly hypothesisTail?: TTail;
    readonly stablePrefix?: TTail;
  }) => void;
  readonly snapshot: (
    editor?: Editor
  ) => AIDraftSpeculativeLaneSnapshot<TTail, TMeta>;
}

const DRAFT_LANES_BY_EDITOR = new WeakMap<
  Editor,
  Set<AIDraftSpeculativeLane<any, any>>
>();

let draftLaneSeq = 0;

export const openAIDraftSpeculativeLane = Object.assign(
  <TTail = readonly Descendant[], TMeta = Record<string, unknown>>(
    editor: Editor,
    options: Readonly<{
      anchor: SpeculativeAnchorInput;
      hypothesisTail: TTail;
      id?: string;
      meta: TMeta;
      onConflict?: 'abort' | 'remap';
      stablePrefix: TTail;
    }>
  ): AIDraftSpeculativeLane<TTail, TMeta> => {
    const owner = getRootOwner(editor);
    let set = DRAFT_LANES_BY_EDITOR.get(owner);
    if (!set) {
      set = new Set();
      DRAFT_LANES_BY_EDITOR.set(owner, set);
    }
    draftLaneSeq += 1;
    const id = options.id ?? `ai-draft-lane-${draftLaneSeq}`;
    let snap: AIDraftSpeculativeLaneSnapshot<TTail, TMeta> = Object.freeze({
      active: true,
      anchor: options.anchor,
      hypothesisTail: options.hypothesisTail,
      id,
      meta: options.meta,
      stablePrefix: options.stablePrefix,
      status: 'active' as const,
    });

    const lane: AIDraftSpeculativeLane<TTail, TMeta> = {
      abort: () => {
        if (snap.status !== 'active') return;
        snap = Object.freeze({
          ...snap,
          active: false,
          status: 'aborted' as const,
        });
        set.delete(lane);
      },
      promote: ({ apply, tx }) => {
        if (snap.status !== 'active') {
          return { status: 'aborted' as const };
        }
        apply(tx);
        snap = Object.freeze({
          ...snap,
          active: false,
          status: 'committed' as const,
        });
        set.delete(lane);
        return { status: 'staged' as const };
      },
      revise: (patch) => {
        if (snap.status !== 'active') return;
        snap = Object.freeze({
          ...snap,
          ...(patch.hypothesisTail !== undefined
            ? { hypothesisTail: patch.hypothesisTail }
            : {}),
          ...(patch.stablePrefix !== undefined
            ? { stablePrefix: patch.stablePrefix }
            : {}),
        });
      },
      snapshot: () => snap,
    };

    set.add(lane);
    return lane;
  },
  {
    getActive: (editor: Editor): readonly AIDraftSpeculativeLaneSnapshot[] => {
      const owner = getRootOwner(editor);
      const set = DRAFT_LANES_BY_EDITOR.get(owner);
      if (!set) return [];
      const active: AIDraftSpeculativeLaneSnapshot[] = [];
      for (const lane of set) {
        const s = lane.snapshot();
        if (s.status === 'active') active.push(s);
      }
      return active;
    },
  }
);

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
  if (editor.kit.pluginsByKey.has('authored')) {
    const mode = authoredViewMode(editor);
    if (mode === 'accepted' || mode === 'proposed') return mode;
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
  if (!editor.kit.pluginsByKey.has('authored')) return null;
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

export type MutationBudget = Readonly<{
  maxBytes?: number;
  maxDeletedBytes?: number;
  maxInsertedBytes?: number;
  maxOps?: number;
  maxSteps?: number;
  maxTouchedBlocks?: number;
}>;

type MutationBudgetKey = keyof MutationBudget;

export const validateMutationBudget = (
  budget: MutationBudget
): MutationBudget => {
  if (typeof budget !== 'object' || budget === null) {
    throw new RangeError('MutationBudget must be an object.');
  }
  const keys: MutationBudgetKey[] = [
    'maxBytes',
    'maxDeletedBytes',
    'maxInsertedBytes',
    'maxOps',
    'maxSteps',
    'maxTouchedBlocks',
  ];
  const normalized: Record<string, number> = {};
  for (const key of keys) {
    const value = budget[key];
    if (value === undefined) continue;
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      !Number.isInteger(value) ||
      value < 0
    ) {
      throw new RangeError(
        `MutationBudget.${key} must be a non-negative integer.`
      );
    }
    normalized[key] = value;
  }
  return Object.freeze(normalized);
};

const utf8Bytes = (text: string): number =>
  new TextEncoder().encode(text).length;

export type MutationBudgetMetricKey =
  | 'bytes'
  | 'deletedBytes'
  | 'insertedBytes'
  | 'ops'
  | 'steps'
  | 'touchedBlocks';

export const evaluateMutationBudget = (
  change: {
    readonly deletedBytes?: number;
    readonly insertedBytes?: number;
    readonly ops?: number;
    readonly steps?: number;
    readonly touchedBlocks?: number;
  },
  budget: MutationBudget,
  options?: Readonly<{
    after?: DocumentValue;
    before?: DocumentValue;
    schema?: unknown;
  }>
):
  | Readonly<{ ok: true }>
  | Readonly<{
      exceeded: MutationBudgetMetricKey;
      limit: number;
      ok: false;
      usage: Record<MutationBudgetMetricKey, number>;
    }> => {
  let insertedBytes = change.insertedBytes ?? 0;
  let deletedBytes = change.deletedBytes ?? 0;
  let touchedBlocks = change.touchedBlocks ?? 0;

  if (
    options?.before &&
    options?.after &&
    touchedBlocks === 0 &&
    insertedBytes === 0 &&
    deletedBytes === 0
  ) {
    const beforeChildren = options.before.children;
    const afterChildren = options.after.children;
    const beforeById = new Map<string, Descendant>();
    const afterById = new Map<string, Descendant>();
    for (let i = 0; i < beforeChildren.length; i += 1) {
      const n = beforeChildren[i];
      const id = isElementNode(n) && typeof n.id === 'string' ? n.id : `#${i}`;
      beforeById.set(id, n);
    }
    for (let i = 0; i < afterChildren.length; i += 1) {
      const n = afterChildren[i];
      const id = isElementNode(n) && typeof n.id === 'string' ? n.id : `#${i}`;
      afterById.set(id, n);
    }
    for (const [id, bNode] of beforeById) {
      const aNode = afterById.get(id);
      if (!aNode) {
        touchedBlocks += 1;
        deletedBytes += utf8Bytes(getPlainText([bNode]));
      } else if (!sameValue(bNode, aNode)) {
        touchedBlocks += 1;
        const bText = getPlainText([bNode]);
        const aText = getPlainText([aNode]);
        if (aText.length >= bText.length) {
          insertedBytes += utf8Bytes(aText) - utf8Bytes(bText);
        } else {
          deletedBytes += utf8Bytes(bText) - utf8Bytes(aText);
        }
        if (aText === bText) {
          insertedBytes += Math.max(1, utf8Bytes(aText));
        }
      }
    }
    for (const [id, aNode] of afterById) {
      if (!beforeById.has(id)) {
        touchedBlocks += 1;
        insertedBytes += utf8Bytes(getPlainText([aNode]));
      }
    }
  }

  const totalBytes = insertedBytes + deletedBytes;
  const usage: Record<MutationBudgetMetricKey, number> = {
    bytes: totalBytes,
    deletedBytes,
    insertedBytes,
    ops: change.ops ?? Math.max(1, touchedBlocks),
    steps: change.steps ?? Math.max(1, touchedBlocks),
    touchedBlocks,
  };

  const checks: ReadonlyArray<
    readonly [MutationBudgetKey, MutationBudgetMetricKey]
  > = [
    ['maxSteps', 'steps'],
    ['maxOps', 'ops'],
    ['maxTouchedBlocks', 'touchedBlocks'],
    ['maxInsertedBytes', 'insertedBytes'],
    ['maxDeletedBytes', 'deletedBytes'],
    ['maxBytes', 'bytes'],
  ];
  for (const [budgetKey, metricKey] of checks) {
    const limit = budget[budgetKey];
    if (limit !== undefined && usage[metricKey] > limit) {
      return { exceeded: metricKey, limit, ok: false, usage };
    }
  }
  return { ok: true };
};

export const AI_CORE_PLUGINS = Object.freeze({
  codeBlock: 'codeBlock',
  tableCell: 'tableCell',
  tableRow: 'tableRow',
});
