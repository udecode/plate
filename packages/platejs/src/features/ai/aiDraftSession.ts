import { AuthoredPlugin } from '../../authored';
import {
  AuthoredPolicyPort,
  cloneValue,
  type Descendant,
  type Editor,
  type ElementNode,
  ElementApi,
  NodeApi,
  type NodeKey,
  type Path,
  PathApi,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  sameValue,
  TextApi,
  type Transaction,
} from '../../core';
import { ContentSlice } from '../../core/tree-api';
import { type MarkdownStream, MarkdownPlugin } from '../../markdown';
import {
  extractAIPlainText,
  type AILockedBlockRef,
  LOCKED_BLOCK_PLACEHOLDER_TAG,
} from './ai-contracts';
import {
  type AIDraftSpeculativeLane as SpeculativeLane,
  createAIEditorView as createEditorView,
  createAuthoredEditorView,
  EditorRefusalError,
  getParagraphType,
  hasNonWritableAt,
  isLensPathPrunedContainer,
  isListItem,
  isRefusalLikeError,
  openAIDraftSpeculativeLane as openSpeculativeLane,
  projectBlocksProposed,
  projectSingleBlockProposed,
  type SpeculativeAnchorInput,
} from './aiDraftRuntime.internal';
import {
  applyMinimalTextBlockEdits,
  fillEmptyListItem,
  landAIOutput,
  normalizeUnlockedListRun,
  suggestionBlocks,
  textEdits,
} from './aiOutputLanding.internal';
import {
  type AIVisibilityLens,
  findDisallowedRemoteMediaUrlsInMarkdown,
  sanitizeRemoteMediaNodes,
  tryResolveAILensView,
} from './aiPolicy.internal';
import {
  areAIBlockTargetsContiguous,
  isAIPathNonWritable,
  resolveAISelectedBlocks,
  resolvePartialBlockSelection,
} from './lockedContext.internal';

type RootKey = string;
type Value = readonly ElementNode[];

/** Streaming draft landing mode for inline AI sessions. */
export type AIDraftMode = 'detached' | 'suggestion';

/** Lifecycle status shared by headless draft sessions and the React AI plugin store. */
export type AIPluginStatus = 'idle' | 'reviewing' | 'streaming';

/** Outcome returned by draft session landing and review actions. */
export type AIDraftActionResult =
  | Readonly<{ changeId?: string; status: 'applied' }>
  | Readonly<{
      refusal?: unknown;
      status: 'aborted' | 'empty' | 'refused' | 'stale';
    }>;

/** Immutable state snapshot emitted by `AIPlugin` draft sessions. */
export type AIDraftSnapshot = Readonly<{
  anchorKey: NodeKey | null;
  changeId: string | null;
  draftNodes: Value;
  error: string | null;
  mode: AIDraftMode | null;
  root: RootKey | undefined;
  sourceText: string;
  status: AIPluginStatus;
}>;

/** Single cell replacement payload delivered to `AIPlugin.api.pushTableCell`. */
export type AIDraftTableCellRecord = Readonly<{
  markdown: string;
  ref: string;
}>;

/** Quote lookup payload accepted by `AIPlugin.api.findCommentRange`. */
export type AIDraftCommentMatch = Readonly<{
  blockRef?: string;
  content: string;
}>;

/** Options for creating an inline streaming draft session via `createAIDraftSession`. */
export type AIDraftSessionOptions = Readonly<{
  allowRemoteMediaUrl?: (url: string) => boolean;
  authorId: string;
  lens?: AIVisibilityLens;
  lockedBlocks?: readonly AILockedBlockRef[];
  mode: AIDraftMode;
  tableCells?: readonly AILockedBlockRef[];
}>;

/** Stateful headless session driving detached drafts, minimal-diff suggestions, and comment matching. */
export type AIDraftSession = Readonly<{
  accept: () => AIDraftActionResult;
  apply: (
    options?: Readonly<{ mode?: 'insert-below' | 'replace' }>
  ) => AIDraftActionResult;
  discard: () => void;
  dispose: () => void;
  findCommentRange: (match: AIDraftCommentMatch) => Range | null;
  finish: () => AIDraftActionResult;
  getSnapshot: () => AIDraftSnapshot;
  push: (markdownDelta: string) => AIDraftSnapshot;
  pushTableCell: (record: AIDraftTableCellRecord) => AIDraftActionResult;
  reject: () => AIDraftActionResult;
  set: (accumulatedMarkdown: string) => AIDraftSnapshot;
  stop: () => AIDraftActionResult;
  subscribe: (listener: (snapshot: AIDraftSnapshot) => void) => () => void;
  suggest: (
    options?: Readonly<{ mode?: 'insert-below' | 'replace' }>
  ) => AIDraftActionResult;
}>;

const EMPTY_DRAFT_NODES: Value = Object.freeze([]);

const AI_INTERNAL_REFUSAL_STALE = 'ai-session-internal-stale';
const AI_INTERNAL_REFUSAL_HIDDEN = 'ai-session-internal-hidden';
const AI_INTERNAL_REFUSAL_LOCKED = 'ai-session-internal-locked';
const AI_INTERNAL_REFUSAL_WITHDRAW = 'ai-session-internal-withdraw';

type SessionBlockAnchor = Readonly<{
  key: NodeKey;
  parentKey: NodeKey | null;
  revision: string;
}>;

const isLockRefusalRecord = (record: unknown): boolean => {
  if (!record || typeof record !== 'object') return false;

  const { reason } = record as { reason?: unknown };

  return reason === 'block-locked' || reason === 'node-write-veto';
};

const readRefusalReason = (record: unknown): string | null =>
  record &&
  typeof record === 'object' &&
  typeof (record as { reason?: unknown }).reason === 'string'
    ? (record as { reason: string }).reason
    : null;

const mapUpdateRefusal = (
  refusal: unknown,
  cellRef?: string
): AIDraftActionResult => {
  const reason = readRefusalReason(refusal);

  if (reason === AI_INTERNAL_REFUSAL_STALE) {
    return Object.freeze({ status: 'stale' });
  }
  if (reason === AI_INTERNAL_REFUSAL_HIDDEN) {
    return Object.freeze({
      refusal: { reason: 'hidden-content' },
      status: 'refused',
    });
  }
  if (reason === AI_INTERNAL_REFUSAL_LOCKED) {
    return Object.freeze({
      refusal: { reason: 'block-locked' },
      status: 'refused',
    });
  }
  if (reason === AI_INTERNAL_REFUSAL_WITHDRAW) {
    return Object.freeze({ status: 'refused' });
  }
  if (isLockRefusalRecord(refusal) || refusal === undefined) {
    return Object.freeze({
      refusal:
        cellRef === undefined
          ? { reason: 'block-locked' }
          : { reason: 'block-locked', ref: cellRef },
      status: 'refused',
    });
  }

  return Object.freeze({
    refusal,
    status: 'refused',
  });
};

const stripMarkdownSyntax = (input: string): string =>
  input
    .replaceAll(/<\/?[a-zA-Z][\w-]*(?:\s+[^>]*)?\/?>/g, '')
    .replaceAll(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replaceAll(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replaceAll(/^\s{0,3}(?:---+|\*\*\*+|___+)\s*$/gm, '')
    .replaceAll(/^\s{0,3}(?:#{1,6}\s+|>\s+|[-*+]\s+|\d+\.\s+)/gm, '')
    .replaceAll(/(\*\*|__|~~|`)/g, '')
    .replaceAll(/(^|[^\w])\*([^*]+)\*(?=[^\w]|$)/g, '$1$2')
    .replaceAll(/(^|[^\w])_([^_]+)_(?=[^\w]|$)/g, '$1$2');

const normalizeWithIndexMap = (
  text: string
): Readonly<{ map: number[]; normalized: string }> => {
  const chars: string[] = [];
  const map: number[] = [];
  let pendingSpace = false;

  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];

    if (ch === undefined) continue;

    if (/\s/.test(ch)) {
      if (chars.length > 0) pendingSpace = true;
      continue;
    }

    if (pendingSpace) {
      chars.push(' ');
      map.push(index);
      pendingSpace = false;
    }

    const lower = ch.toLowerCase();
    chars.push(lower);
    for (let remaining = lower.length; remaining > 0; remaining -= 1) {
      map.push(index);
    }
  }

  return { map, normalized: chars.join('') };
};

const projectBlocksForRoot = (
  editor: Editor,
  root: RootKey | undefined,
  entries: ReadonlyArray<readonly [ElementNode, Path]>
): ElementNode[] => {
  if (!editor.plugin(AuthoredPlugin).installed) {
    return entries.map(([node]) => node);
  }

  return projectBlocksProposed(editor, root, entries);
};

const projectSingleBlock = (
  editor: Editor,
  block: ElementNode
): ElementNode => {
  if (!editor.plugin(AuthoredPlugin).installed) return block;

  return projectSingleBlockProposed(block);
};

const isInlineBearingBlock = (view: Editor, node: ElementNode): boolean =>
  !view.read.schema.isVoid(node) &&
  !view.read.schema.isInline(node) &&
  node.children.length > 0 &&
  node.children.every(
    (child) => TextApi.isText(child) || view.read.schema.isInline(child)
  );

const buildPartialReplacementSlice = (
  view: Editor,
  nodes: readonly ElementNode[]
): ContentSlice => {
  const first = nodes[0];
  const last = nodes.at(-1);
  const openStart = first && isInlineBearingBlock(view, first) ? 1 : 0;
  const openEnd = last && isInlineBearingBlock(view, last) ? 1 : 0;

  return ContentSlice.fromJSON({
    content: cloneValue(nodes),
    openEnd,
    openStart,
  });
};

const resolveBlockTextPoint = (
  view: Editor,
  tx: Transaction,
  block: ElementNode,
  blockPath: Path,
  targetOffset: number
): Point | null => {
  const textEntries = [...NodeApi.texts(block)];

  if (textEntries.length === 0) return null;

  let remaining = Math.max(0, targetOffset);

  for (let index = 0; index < textEntries.length; index += 1) {
    const entry = textEntries[index];

    if (!entry) continue;

    const [textNode, relPath] = entry;
    const path = [...blockPath, ...relPath];

    if (remaining < textNode.text.length) {
      return { offset: remaining, path };
    }
    if (remaining === textNode.text.length) {
      const nextEntry = textEntries[index + 1];

      if (nextEntry) {
        const nextPath = [...blockPath, ...nextEntry[1]];
        const parentEntry =
          nextPath.length > 0
            ? tx.nodes.get(PathApi.parent(nextPath))
            : undefined;
        const parentIsVoid =
          parentEntry &&
          ElementApi.isElement(parentEntry[0]) &&
          view.read.schema.isVoid(parentEntry[0]);

        if (!parentIsVoid) {
          return { offset: 0, path: nextPath };
        }
      }

      return { offset: textNode.text.length, path };
    }

    remaining -= textNode.text.length;
  }

  const last = textEntries.at(-1);

  return last
    ? { offset: last[0].text.length, path: [...blockPath, ...last[1]] }
    : null;
};

const extractTextMarks = (
  node: Readonly<{ text: string }> & Record<string, unknown>
): Record<string, unknown> => {
  const { text: _text, ...marks } = node;

  return marks;
};

const BLANK_DRAFT_TEXT_RE = /^[\s\u00A0\u200B\uFEFF]*$/;
const TRAILING_LINE_BREAK_RE = /[\r\n]+$/;

const toElementValue = (nodes: readonly Descendant[]): Value =>
  nodes.filter((node): node is ElementNode => ElementApi.isElement(node));

const trimTrailingEmptyParagraphs = (editor: Editor, nodes: Value): Value => {
  if (nodes.length === 0) return nodes;

  const paragraphType = getParagraphType(editor);

  const isPlainParagraph = (node: ElementNode): boolean =>
    node.type === paragraphType &&
    !isListItem(node) &&
    !editor.read.schema.isVoid(node);

  const isBlankPlainParagraph = (node: ElementNode): boolean =>
    isPlainParagraph(node) &&
    node.children.every(
      (child) => TextApi.isText(child) && BLANK_DRAFT_TEXT_RE.test(child.text)
    );

  let end = nodes.length;

  while (end > 0) {
    const candidate = nodes[end - 1];

    if (!candidate || !isBlankPlainParagraph(candidate)) break;
    end -= 1;
  }

  if (end === 0) return [];

  const result = end === nodes.length ? [...nodes] : nodes.slice(0, end);
  const last = result.at(-1);

  if (!last || !isPlainParagraph(last) || last.children.length === 0) {
    return result;
  }

  let childrenChanged = false;
  const nextChildren = [...last.children];

  for (let index = nextChildren.length - 1; index >= 0; index -= 1) {
    const child = nextChildren[index];

    if (!child || !TextApi.isText(child)) break;

    const stripped = child.text.replace(TRAILING_LINE_BREAK_RE, '');

    if (stripped === child.text) break;

    childrenChanged = true;

    if (stripped.length === 0 && nextChildren.length > 1) {
      nextChildren.pop();
    } else {
      nextChildren[index] = { ...child, text: stripped };
      break;
    }
  }

  if (!childrenChanged) return result;

  const trimmedLast: ElementNode = { ...last, children: nextChildren };

  if (isBlankPlainParagraph(trimmedLast)) {
    return trimTrailingEmptyParagraphs(editor, result.slice(0, -1));
  }

  result[result.length - 1] = trimmedLast;

  return result;
};

/**
 * Create a headless inline AI draft session bound to the invoking editor root,
 * selection, visibility filter, and remote-media policy.
 */
export const createAIDraftSession = (
  rawEditor: Editor,
  options: AIDraftSessionOptions
): AIDraftSession => {
  if (
    typeof options.authorId !== 'string' ||
    options.authorId.trim().length === 0
  ) {
    throw new TypeError('createAIDraftSession requires a non-empty authorId.');
  }

  const confinedEditor = tryResolveAILensView(
    rawEditor,
    options.lens,
    'createAIDraftSession'
  );
  const editor = confinedEditor ?? rawEditor;
  const { authorId, mode } = options;
  const pinnedRoot = rawEditor.read.view.root();
  const baselineRevision = editor.read.revision();
  const currentSelection = confinedEditor ? editor.read.selection() : null;
  const capturedSelection = currentSelection
    ? cloneValue(currentSelection)
    : null;
  const rawSelectedEntries = resolveAISelectedBlocks(rawEditor).entries;
  const resolvedSelection = confinedEditor
    ? resolveAISelectedBlocks(editor)
    : {
        entries: [] as ReadonlyArray<readonly [ElementNode, Path]>,
        partialLockedContainer: false,
      };
  const selectionContainsHiddenBlocks =
    !confinedEditor ||
    resolvedSelection.entries.length < rawSelectedEntries.length ||
    resolvedSelection.entries.some(([, path]) =>
      isLensPathPrunedContainer(editor, path, pinnedRoot)
    );
  const visibleEntries = resolvedSelection.entries;

  const selectionAnchor =
    confinedEditor &&
    capturedSelection &&
    RangeApi.isExpanded(capturedSelection)
      ? editor.anchor(capturedSelection, {
          association: 'inward',
          deletion: 'drop',
        })
      : null;

  const targetNodeKeys: NodeKey[] = [];

  for (const [node] of visibleEntries) {
    const key = editor.key(node);

    if (key) targetNodeKeys.push(key);
  }

  if (confinedEditor && targetNodeKeys.length === 0 && capturedSelection) {
    const currentBlock = editor.read.nodes.block({ at: capturedSelection });

    if (currentBlock) {
      const key = editor.key(currentBlock[0]);

      if (key) targetNodeKeys.push(key);
    }
  }

  const lockedBlockKeys = new Map<string, NodeKey>();
  const expectedLockedRefs: string[] = [];

  for (const lockedRef of options.lockedBlocks ?? []) {
    const entry = confinedEditor
      ? editor.read.nodes.get(lockedRef.path, {
          match: ElementApi.isElement,
        })
      : undefined;
    const key = entry ? editor.key(entry[0]) : undefined;

    if (key) {
      lockedBlockKeys.set(lockedRef.ref, key);
      expectedLockedRefs.push(lockedRef.ref);
    }
  }

  const tableCellAllowlist = new Map<string, NodeKey>();

  for (const cellRef of options.tableCells ?? []) {
    if (!confinedEditor) continue;

    const entry = editor.read.nodes.get(cellRef.path, {
      match: ElementApi.isElement,
    });
    const key = entry ? editor.key(entry[0]) : undefined;

    if (key) {
      tableCellAllowlist.set(cellRef.ref, key);
    }
  }

  const lockedBlockPathKeys = new Set(
    (options.lockedBlocks ?? []).map((entry) => entry.path.join(','))
  );
  const candidatePartial =
    confinedEditor && !selectionContainsHiddenBlocks
      ? resolvePartialBlockSelection(editor)
      : null;
  const partialSelection =
    candidatePartial &&
    !lockedBlockPathKeys.has(candidatePartial.blockPath.join(','))
      ? candidatePartial
      : null;
  const partialRangeAnchor = partialSelection
    ? editor.anchor(partialSelection.trimmedRange, {
        association: 'inward',
        deletion: 'drop',
      })
    : null;
  const projectedPartialBlock = partialSelection
    ? projectSingleBlock(editor, partialSelection.slicedBlock)
    : null;
  const baselinePartialBlock = projectedPartialBlock
    ? cloneValue(projectedPartialBlock)
    : null;
  const baselinePartialRelRange = partialSelection
    ? {
        anchorOffset: partialSelection.trimmedRange.anchor.offset,
        anchorRelPath: PathApi.relative(
          partialSelection.trimmedRange.anchor.path,
          partialSelection.blockPath
        ),
        focusOffset: partialSelection.trimmedRange.focus.offset,
        focusRelPath: PathApi.relative(
          partialSelection.trimmedRange.focus.path,
          partialSelection.blockPath
        ),
      }
    : null;

  const anchorKey: NodeKey | null = targetNodeKeys.at(-1) ?? null;
  const sourceText = projectedPartialBlock
    ? extractAIPlainText([projectedPartialBlock])
    : visibleEntries.length > 0
      ? extractAIPlainText(
          projectBlocksForRoot(editor, pinnedRoot, visibleEntries)
        )
      : '';

  let disposed = false;
  let hasTableCellEdits = false;
  let rawMarkdown = '';
  let stream: MarkdownStream | null = null;
  let cachedProposeView: Editor | null = null;
  let cachedRootView: Editor | null = null;
  let lastCommittedRevision: number | null = null;
  let baselineSourceNodes: ElementNode[] | null = null;
  let baselineLockedSourceRuns: ElementNode[][] | null = null;
  let speculativeLane: SpeculativeLane<
    readonly Descendant[],
    Readonly<{ authorId: string; kind: 'ai-draft'; mode: AIDraftMode }>
  > | null = null;

  const readNodeAnchor = (
    view: Editor,
    key: NodeKey
  ): SessionBlockAnchor | null => {
    const entry = view.read.nodes.get(key, { match: ElementApi.isElement });

    if (!entry) return null;

    const [node, path] = entry;
    const nodeId =
      typeof node.id === 'string' && node.id.length > 0 ? node.id : null;
    const readRevision = (
      view.read.nodes as { readonly revision?: (id: string) => string | null }
    ).revision;
    const revision =
      (nodeId !== null && typeof readRevision === 'function'
        ? readRevision(nodeId)
        : null) ?? JSON.stringify(node);
    const parentEntry =
      path.length > 1
        ? view.read.nodes.get(PathApi.parent(path), {
            match: ElementApi.isElement,
          })
        : undefined;
    const parentKey = parentEntry ? (view.key(parentEntry[0]) ?? null) : null;

    return { key, parentKey, revision };
  };

  const captureTargetAnchor = (view: Editor): SessionBlockAnchor[] | null => {
    if (targetNodeKeys.length === 0) return null;

    const entries: Array<readonly [ElementNode, Path, NodeKey]> = [];

    for (const key of targetNodeKeys) {
      const entry = view.read.nodes.get(key, { match: ElementApi.isElement });

      if (!entry || !ElementApi.isElement(entry[0])) return null;
      entries.push([entry[0], entry[1], key]);
    }
    entries.sort(([, left], [, right]) => PathApi.compare(left, right));

    const anchors: SessionBlockAnchor[] = [];

    for (const entry of entries) {
      const anchor = readNodeAnchor(view, entry[2]);

      if (!anchor) return null;
      anchors.push(anchor);
    }

    return anchors;
  };

  let targetAnchor: SessionBlockAnchor[] | null = captureTargetAnchor(editor);
  const cellAnchorRevisions = new Map<NodeKey, string | null>();

  for (const key of tableCellAllowlist.values()) {
    cellAnchorRevisions.set(key, readNodeAnchor(editor, key)?.revision ?? null);
  }

  const refreshAnchors = (
    refreshOptions?: Readonly<{
      onlyCellKey?: NodeKey;
      refreshTargetAnchor?: boolean;
    }>
  ) => {
    lastCommittedRevision = editor.read.revision();
    if (refreshOptions?.onlyCellKey !== undefined) {
      const { onlyCellKey, refreshTargetAnchor } = refreshOptions;

      cellAnchorRevisions.set(
        onlyCellKey,
        readNodeAnchor(getRootView(), onlyCellKey)?.revision ?? null
      );
      if (refreshTargetAnchor) {
        targetAnchor = captureTargetAnchor(getRootView());
      }

      return;
    }
    targetAnchor = captureTargetAnchor(getRootView());
    for (const key of tableCellAllowlist.values()) {
      cellAnchorRevisions.set(
        key,
        readNodeAnchor(getRootView(), key)?.revision ?? null
      );
    }
  };

  let snapshot: AIDraftSnapshot = Object.freeze({
    anchorKey,
    changeId: null,
    draftNodes: EMPTY_DRAFT_NODES,
    error: null,
    mode,
    root: pinnedRoot,
    sourceText,
    status: 'streaming',
  });

  const listeners = new Set<(next: AIDraftSnapshot) => void>();

  const emit = (patch: Partial<AIDraftSnapshot>): AIDraftSnapshot => {
    snapshot = Object.freeze({
      ...snapshot,
      ...patch,
    });

    for (const listener of [...listeners]) {
      listener(snapshot);
    }

    return snapshot;
  };

  const getRootView = (): Editor => {
    if (!cachedRootView) {
      cachedRootView =
        pinnedRoot !== undefined
          ? createEditorView(editor, { root: pinnedRoot })
          : editor;
    }

    return cachedRootView;
  };

  const getProposeView = (): Editor | null => {
    if (!editor.plugin(AuthoredPlugin).installed) return null;

    if (!cachedProposeView) {
      cachedProposeView = createAuthoredEditorView(editor, {
        authorId,
        authored: { intent: 'propose' },
        writePolicy: 'propose-only',
        ...(pinnedRoot !== undefined ? { root: pinnedRoot } : {}),
      });
    }

    return cachedProposeView;
  };

  const ensureStream = (): MarkdownStream | null => {
    const markdownPlugin = editor.plugin(MarkdownPlugin);

    if (!markdownPlugin.installed) return null;

    if (!stream) {
      stream = markdownPlugin.api.stream({
        lossPolicy: 'allow',
        mode: 'blocks',
      });
    }

    return stream;
  };

  const sanitizeDraftOutput = (
    nodes: readonly Descendant[]
  ): Readonly<{ nodes: Value; removedUrls: readonly string[] }> => {
    const sanitized = sanitizeRemoteMediaNodes(
      nodes,
      options.allowRemoteMediaUrl
    );

    return {
      nodes: trimTrailingEmptyParagraphs(
        editor,
        toElementValue(sanitized.nodes)
      ),
      removedUrls: sanitized.removedUrls,
    };
  };

  const openDetachedSpeculativeLane = () => {
    if (mode !== 'detached') return null;

    const rootView = getRootView();
    const targetEntries: Array<readonly [ElementNode, Path]> = [];

    for (const key of targetNodeKeys) {
      const entry = rootView.read.nodes.get(key, {
        match: ElementApi.isElement,
      });

      if (entry && ElementApi.isElement(entry[0])) {
        targetEntries.push([entry[0], entry[1]]);
      }
    }
    targetEntries.sort(([, left], [, right]) => PathApi.compare(left, right));

    const first = targetEntries[0];
    const last = targetEntries.at(-1);
    let anchor: SpeculativeAnchorInput | null = null;

    if (first && last && targetEntries.length > 1) {
      anchor = {
        from: first[1],
        kind: 'blocks',
        ...(pinnedRoot !== undefined ? { root: pinnedRoot } : {}),
        to: last[1],
      };
    } else if (first) {
      anchor = {
        at: first[1],
        kind: 'block',
        ...(pinnedRoot !== undefined ? { root: pinnedRoot } : {}),
      };
    }

    if (!anchor) return null;

    try {
      return openSpeculativeLane<
        readonly Descendant[],
        Readonly<{ authorId: string; kind: 'ai-draft'; mode: AIDraftMode }>
      >(rootView, {
        anchor,
        hypothesisTail: [],
        meta: Object.freeze({ authorId, kind: 'ai-draft', mode }),
        onConflict: 'remap',
        stablePrefix: [],
      });
    } catch {
      return null;
    }
  };

  const reviseSpeculativeLane = (
    nodes: Value,
    phase: 'final' | 'streaming'
  ) => {
    if (!speculativeLane) return;

    const laneSnap = speculativeLane.snapshot(getRootView());

    if (laneSnap.status !== 'active') return;

    if (phase === 'final') {
      speculativeLane.revise({
        hypothesisTail: [],
        stablePrefix: nodes,
      });
    } else {
      speculativeLane.revise({
        hypothesisTail: nodes,
        stablePrefix: [],
      });
    }
  };

  const abortSpeculativeLane = () => {
    if (!speculativeLane) return;
    speculativeLane.abort();
    speculativeLane = null;
  };

  const runWithOptionalLanePromote = (
    tx: Transaction,
    targetView: Editor,
    performMutation: (activeTx: Transaction) => void
  ): void => {
    if (
      speculativeLane &&
      speculativeLane.snapshot(targetView).status === 'active'
    ) {
      let mutated = false;
      const promoted = speculativeLane.promote({
        apply: (promoteTx) => {
          mutated = true;
          performMutation(promoteTx);

          return true;
        },
        tx,
      });

      if (promoted.status !== 'staged') {
        speculativeLane.abort({ tx });
        if (!mutated) performMutation(tx);
      }

      return;
    }

    performMutation(tx);
  };

  speculativeLane = openDetachedSpeculativeLane();

  const updateStreamPreview = (nextNodes: readonly Descendant[]) => {
    const sanitized = sanitizeDraftOutput(nextNodes);
    const frozenNodes = Object.freeze([...sanitized.nodes]);

    reviseSpeculativeLane(frozenNodes, 'streaming');

    return emit({
      draftNodes: frozenNodes,
      error: null,
      status: 'streaming',
    });
  };

  const resolveOrderedTargetsFromNodes = (
    nodesApi: Editor['read']['nodes'] | Transaction['nodes']
  ): Array<readonly [ElementNode, Path]> | null => {
    if (targetNodeKeys.length === 0) return null;

    const entries: Array<readonly [ElementNode, Path]> = [];

    for (const key of targetNodeKeys) {
      const entry = nodesApi.get(key, { match: ElementApi.isElement });

      if (!entry || !ElementApi.isElement(entry[0])) return null;
      entries.push([entry[0], entry[1]]);
    }

    entries.sort(([, left], [, right]) => PathApi.compare(left, right));

    return entries;
  };

  const resolveOrderedTargets = (
    view: Editor
  ): Array<readonly [ElementNode, Path]> | null =>
    resolveOrderedTargetsFromNodes(view.read.nodes);

  const isTargetAnchorCurrent = (view: Editor = getRootView()): boolean => {
    if (targetAnchor === null) {
      return (
        editor.read.revision() === (lastCommittedRevision ?? baselineRevision)
      );
    }

    const entries: Array<readonly [ElementNode, Path]> = [];

    for (const expected of targetAnchor) {
      const current = readNodeAnchor(view, expected.key);

      if (
        !current ||
        current.revision !== expected.revision ||
        current.parentKey !== expected.parentKey
      ) {
        return false;
      }

      const entry = view.read.nodes.get(expected.key, {
        match: ElementApi.isElement,
      });

      if (!entry || !ElementApi.isElement(entry[0])) return false;
      entries.push([entry[0], entry[1]]);
    }

    if (entries.length > 1 && !selectionContainsHiddenBlocks) {
      for (let i = 1; i < entries.length; i += 1) {
        const prev = entries[i - 1];
        const curr = entries[i];

        if (!prev || !curr || PathApi.compare(prev[1], curr[1]) >= 0) {
          return false;
        }
      }
      if (!areAIBlockTargetsContiguous(view, entries)) return false;
    }

    return true;
  };

  const isCellAnchorCurrent = (cellKey: NodeKey): boolean => {
    const expected = cellAnchorRevisions.get(cellKey);

    if (expected === undefined || expected === null) return false;

    const current = readNodeAnchor(getRootView(), cellKey);

    return current !== null && current.revision === expected;
  };

  const runProposeUpdate = <T>(
    proposeView: Editor,
    fn: (tx: Transaction) => T
  ) => {
    const authoredPort = editor.getPort(AuthoredPolicyPort) as
      | { readonly withAuthor?: <R>(id: string, cb: () => R) => R }
      | undefined;
    const exec = () => {
      try {
        return proposeView.update.result(fn);
      } catch (error) {
        if (isRefusalLikeError(error)) {
          return {
            refusal: error.refusal,
            status: 'refused' as const,
          };
        }
        throw error;
      }
    };
    return typeof authoredPort?.withAuthor === 'function'
      ? authoredPort.withAuthor(authorId, exec)
      : exec();
  };

  const withdrawOwnedChangeGuarded = (
    proposeView: Editor,
    currentChangeId: string
  ): 'applied' | 'refused' | 'stale' => {
    if (!isTargetAnchorCurrent(getRootView())) return 'stale';

    const previous = editor.plugin(AuthoredPlugin).read.change(currentChangeId);

    if (!previous) return 'stale';

    const result = runProposeUpdate(proposeView, (tx) =>
      tx.plugin(AuthoredPlugin).withdraw([previous])
    );

    if (result.status !== 'committed' || result.value?.status !== 'applied') {
      return result.status === 'committed' && result.value?.status === 'stale'
        ? 'stale'
        : 'refused';
    }

    refreshAnchors();

    return 'applied';
  };

  const updateStreamMarkdown = (
    nextChunk: string,
    op: 'append' | 'set'
  ): AIDraftSnapshot => {
    if (disposed) return snapshot;

    rawMarkdown = op === 'append' ? rawMarkdown + nextChunk : nextChunk;

    if (expectedLockedRefs.length > 0) {
      return emit({ status: 'streaming' });
    }

    const activeStream = ensureStream();

    if (!activeStream) {
      const paragraphType = getParagraphType(editor);

      return updateStreamPreview([
        { children: [{ text: rawMarkdown }], type: paragraphType },
      ]);
    }

    const streamSnapshot =
      op === 'append'
        ? activeStream.append(nextChunk)
        : activeStream.set(nextChunk);

    if (!streamSnapshot.ok) {
      return emit({
        error: streamSnapshot.diagnostics[0].message,
        status: 'streaming',
      });
    }

    return updateStreamPreview(streamSnapshot.nodes);
  };

  const push = (markdownDelta: string): AIDraftSnapshot =>
    updateStreamMarkdown(markdownDelta, 'append');

  const set = (accumulatedMarkdown: string): AIDraftSnapshot =>
    updateStreamMarkdown(accumulatedMarkdown, 'set');

  const hasHiddenEditableTarget = (
    entries: ReadonlyArray<readonly [ElementNode, Path]>
  ): boolean =>
    selectionContainsHiddenBlocks ||
    !confinedEditor ||
    entries.some(([, path]) =>
      isLensPathPrunedContainer(editor, path, pinnedRoot)
    );

  const isRevisionCurrent = (): boolean => isTargetAnchorCurrent(getRootView());

  const validateEditableTargets = (
    view: Editor
  ):
    | Readonly<{ entries: Array<readonly [ElementNode, Path]>; ok: true }>
    | Readonly<{ ok: false; result: AIDraftActionResult }> => {
    if (selectionContainsHiddenBlocks || !confinedEditor) {
      return {
        ok: false,
        result: Object.freeze({
          refusal: { reason: 'hidden-content' },
          status: 'refused',
        }),
      };
    }

    const ordered = resolveOrderedTargets(view);

    if (!ordered || ordered.length === 0) {
      return { ok: false, result: Object.freeze({ status: 'stale' }) };
    }
    if (hasHiddenEditableTarget(ordered)) {
      return {
        ok: false,
        result: Object.freeze({
          refusal: { reason: 'hidden-content' },
          status: 'refused',
        }),
      };
    }
    if (!areAIBlockTargetsContiguous(view, ordered)) {
      return { ok: false, result: Object.freeze({ status: 'stale' }) };
    }
    if (ordered.some(([, path]) => isAIPathNonWritable(view, path))) {
      return {
        ok: false,
        result: Object.freeze({
          refusal: { reason: 'block-locked' },
          status: 'refused',
        }),
      };
    }

    return { entries: ordered, ok: true };
  };

  const fitSuggestionRun = (
    proposeView: Editor,
    sourceNodes: readonly ElementNode[],
    answerNodes: readonly ElementNode[]
  ): ElementNode[] => {
    const markdownPlugin = editor.plugin(MarkdownPlugin);
    const serialized = markdownPlugin.installed
      ? markdownPlugin.api.serialize({
          document: { children: sourceNodes },
          lossPolicy: 'allow',
          projection: 'proposed',
        })
      : null;
    const reparsed =
      serialized?.ok && markdownPlugin.installed
        ? markdownPlugin.api.parseSlice(serialized.data, {
            lossPolicy: 'allow',
          })
        : undefined;
    const roundTrip =
      reparsed?.ok && ElementApi.isElementList(reparsed.slice.content)
        ? reparsed.slice.content
        : null;

    return suggestionBlocks(editor, proposeView.read, {
      answer: answerNodes,
      roundTrip,
      source: sourceNodes,
    });
  };

  const replaceRunInTx = (
    tx: Transaction,
    sourceRun: ReadonlyArray<readonly [ElementNode, Path]>,
    nextRun: readonly ElementNode[]
  ): void => {
    const minimal = applyMinimalTextBlockEdits(
      tx,
      sourceRun.map(([node]) => node),
      sourceRun.map(([, path]) => path),
      nextRun
    );

    if (minimal !== null) return;

    const first = sourceRun[0];
    const last = sourceRun.at(-1);

    if (!first || !last) return;

    const startPoint = tx.points.start(first[1]);
    const endPoint = tx.points.end(last[1]);

    if (startPoint && endPoint) {
      tx.slice.replace(
        ContentSlice.fromJSON({
          content: cloneValue(nextRun),
          openEnd: 0,
          openStart: 0,
        }),
        { at: { anchor: startPoint, focus: endPoint } }
      );
    }
  };

  const resolvePartialRangeInTx = (
    view: Editor,
    activeTx: Transaction,
    blockPath: Path,
    preferAnchor: boolean
  ): Range | null => {
    if (preferAnchor && partialRangeAnchor) {
      const resolved = partialRangeAnchor.resolve(view);

      if (resolved && !RangeApi.isCollapsed(resolved)) return resolved;
    }
    if (!baselinePartialRelRange) return null;

    const anchorPath = [...blockPath, ...baselinePartialRelRange.anchorRelPath];
    const focusPath = [...blockPath, ...baselinePartialRelRange.focusRelPath];
    const anchorLeaf = activeTx.nodes.get(anchorPath, {
      match: TextApi.isText,
    });
    const focusLeaf = activeTx.nodes.get(focusPath, {
      match: TextApi.isText,
    });

    if (
      !anchorLeaf ||
      !focusLeaf ||
      !TextApi.isText(anchorLeaf[0]) ||
      !TextApi.isText(focusLeaf[0])
    ) {
      return null;
    }

    const anchorOffset = Math.min(
      baselinePartialRelRange.anchorOffset,
      anchorLeaf[0].text.length
    );
    const focusOffset = Math.min(
      baselinePartialRelRange.focusOffset,
      focusLeaf[0].text.length
    );

    if (PathApi.equals(anchorPath, focusPath) && anchorOffset >= focusOffset) {
      return null;
    }

    return {
      anchor: { offset: anchorOffset, path: anchorPath },
      focus: { offset: focusOffset, path: focusPath },
    };
  };

  const replacePartialInTx = (
    view: Editor,
    activeTx: Transaction,
    liveRange: Range,
    sanitizedNodes: readonly ElementNode[]
  ): void => {
    const [start, end] = RangeApi.edges(liveRange);
    const singleBlock =
      sanitizedNodes.length === 1 ? sanitizedNodes[0] : undefined;
    const singleLeaf =
      singleBlock &&
      isInlineBearingBlock(view, singleBlock) &&
      singleBlock.children.length === 1 &&
      TextApi.isText(singleBlock.children[0])
        ? singleBlock.children[0]
        : null;

    if (singleLeaf && PathApi.equals(start.path, end.path)) {
      const leafEntry = activeTx.nodes.get(start.path, {
        match: TextApi.isText,
      });

      if (
        leafEntry &&
        TextApi.isText(leafEntry[0]) &&
        sameValue(extractTextMarks(leafEntry[0]), extractTextMarks(singleLeaf))
      ) {
        const beforeSlice = leafEntry[0].text.slice(start.offset, end.offset);
        const edits = textEdits(beforeSlice, singleLeaf.text);

        for (const { from, text, to } of edits.toReversed()) {
          const absFrom = start.offset + from;
          const absTo = start.offset + to;

          if (absTo > absFrom) {
            activeTx.text.delete({
              at: {
                anchor: { offset: absFrom, path: start.path },
                focus: { offset: absTo, path: start.path },
              },
            });
          }
          if (text) {
            activeTx.text.insert(text, {
              at: { offset: absFrom, path: start.path },
            });
          }
        }

        return;
      }
    }

    activeTx.slice.replace(buildPartialReplacementSlice(view, sanitizedNodes), {
      at: liveRange,
    });
  };

  const insertAtAnchorInTx = (
    view: Editor,
    tx: Transaction,
    sanitizedNodes: readonly ElementNode[],
    anchorEntry: readonly [ElementNode, Path] | undefined,
    selectInserted: boolean
  ): void => {
    const paragraphType = getParagraphType(editor);
    const selectInsertedRange = (firstPath: Path, count: number) => {
      if (!selectInserted || count <= 0) return;

      const lastPath: Path = [
        ...firstPath.slice(0, -1),
        (firstPath.at(-1) ?? 0) + count - 1,
      ];
      const startPoint = tx.points.start(firstPath);
      const endPoint = tx.points.end(lastPath) ?? tx.points.end(firstPath);

      if (startPoint && endPoint) {
        tx.selection.set({ anchor: startPoint, focus: endPoint });
      } else if (endPoint) {
        tx.selection.set({ anchor: endPoint, focus: endPoint });
      }
    };

    if (anchorEntry) {
      const [node, path] = anchorEntry;
      const replaceEmpty =
        node.type === paragraphType &&
        view.read.nodes.isEmpty(node) &&
        !hasNonWritableAt(view, path);

      if (replaceEmpty) {
        const landed = cloneValue(
          isListItem(node)
            ? landAIOutput(
                editor,
                tx,
                fillEmptyListItem(sanitizedNodes, node),
                { block: node, kind: 'replaced' }
              )
            : landAIOutput(editor, tx, sanitizedNodes, {
                kind: 'line',
                line: anchorEntry,
              })
        );

        tx.nodes.replace(landed, { at: path });
        selectInsertedRange(path, landed.length);

        return;
      }

      const landed = cloneValue(
        landAIOutput(editor, tx, sanitizedNodes, {
          block: node,
          kind: 'kept',
        })
      );
      const insertAt = PathApi.next(path);

      tx.nodes.insert(landed, { at: insertAt });
      selectInsertedRange(insertAt, landed.length);

      return;
    }

    const insertAt: Path = [view.read.children().length];

    tx.nodes.insert(cloneValue(sanitizedNodes), { at: insertAt });
    selectInsertedRange(insertAt, sanitizedNodes.length);
  };

  const resetDetachedBuffers = () => {
    speculativeLane = null;
    stream?.reset();
    rawMarkdown = '';
  };

  const landLockedSuggestion = (
    proposeView: Editor,
    rawDisallowedUrls: readonly string[],
    landOptions?: Readonly<{ promoteDetachedLane?: boolean }>
  ): AIDraftActionResult => {
    const markdownPlugin = editor.plugin(MarkdownPlugin);

    if (!markdownPlugin.installed) {
      return Object.freeze({
        refusal: { reason: 'markdown-not-installed' },
        status: 'refused',
      });
    }
    if (!isRevisionCurrent()) {
      return Object.freeze({ status: 'stale' });
    }

    const parsedPlaceholders = markdownPlugin.api.parsePlaceholders(
      rawMarkdown,
      { lossPolicy: 'allow', tag: LOCKED_BLOCK_PLACEHOLDER_TAG }
    );

    if (!parsedPlaceholders.ok) {
      return Object.freeze({
        refusal: { reason: 'invalid-locked-placeholders' },
        status: 'refused',
      });
    }

    const actualRefs = parsedPlaceholders.segments.flatMap((segment) =>
      segment.kind === 'placeholder' ? [segment.ref] : []
    );

    if (
      actualRefs.length !== expectedLockedRefs.length ||
      actualRefs.some((ref, index) => ref !== expectedLockedRefs[index])
    ) {
      return Object.freeze({
        refusal: { reason: 'locked-placeholder-mismatch' },
        status: 'refused',
      });
    }

    const answerRuns: ElementNode[][] = Array.from(
      { length: expectedLockedRefs.length + 1 },
      () => []
    );
    const removedUrls: string[] = [...rawDisallowedUrls];
    let slotEmptiedByRemoteMedia = false;
    let slotIndex = 0;

    for (const segment of parsedPlaceholders.segments) {
      if (segment.kind === 'placeholder') {
        slotIndex += 1;
      } else {
        const sanitized = sanitizeDraftOutput(segment.nodes);

        removedUrls.push(...sanitized.removedUrls);
        if (
          segment.nodes.length > 0 &&
          sanitized.nodes.length === 0 &&
          sanitized.removedUrls.length > 0
        ) {
          slotEmptiedByRemoteMedia = true;
        }
        answerRuns[slotIndex]?.push(...sanitized.nodes);
      }
    }

    const uniqueRemovedUrls = [...new Set(removedUrls)];

    if (
      slotEmptiedByRemoteMedia ||
      (uniqueRemovedUrls.length > 0 &&
        answerRuns.every((run) => run.length === 0))
    ) {
      return Object.freeze({
        refusal: { reason: 'remote-media-denied', urls: uniqueRemovedUrls },
        status: 'refused',
      });
    }

    const resolveLockedLayout = (
      nodesApi: Editor['read']['nodes'] | Transaction['nodes'] = proposeView
        .read.nodes
    ) => {
      const ordered = resolveOrderedTargetsFromNodes(nodesApi);

      if (!ordered) return { kind: 'stale' as const };
      if (hasHiddenEditableTarget(ordered)) return { kind: 'hidden' as const };
      if (!areAIBlockTargetsContiguous(proposeView, ordered)) {
        return { kind: 'stale' as const };
      }

      const lockedEntries: Array<readonly [ElementNode, Path]> = [];
      const lockedIndices: number[] = [];

      for (const ref of expectedLockedRefs) {
        const key = lockedBlockKeys.get(ref);
        const index = key
          ? ordered.findIndex(([node]) => proposeView.key(node) === key)
          : -1;
        const previousIndex = lockedIndices.at(-1) ?? -1;
        const lockedEntry = index >= 0 ? ordered[index] : undefined;

        if (!lockedEntry || index <= previousIndex) {
          return { kind: 'stale' as const };
        }
        lockedIndices.push(index);
        lockedEntries.push(lockedEntry);
      }

      const sourceRuns: Array<Array<readonly [ElementNode, Path]>> = [];
      let cursor = 0;

      for (const lockedIndex of lockedIndices) {
        sourceRuns.push(ordered.slice(cursor, lockedIndex));
        cursor = lockedIndex + 1;
      }
      sourceRuns.push(ordered.slice(cursor));

      if (
        sourceRuns.some((run) =>
          run.some(([, path]) => isAIPathNonWritable(proposeView, path))
        )
      ) {
        return { kind: 'locked' as const };
      }

      return { kind: 'ok' as const, lockedEntries, sourceRuns };
    };

    const preLayout = resolveLockedLayout();

    if (preLayout.kind !== 'ok') {
      if (preLayout.kind === 'stale') return Object.freeze({ status: 'stale' });

      return Object.freeze({
        refusal: {
          reason:
            preLayout.kind === 'hidden' ? 'hidden-content' : 'block-locked',
        },
        status: 'refused',
      });
    }

    if (
      uniqueRemovedUrls.length > 0 &&
      answerRuns.some(
        (run, index) =>
          run.length === 0 && (preLayout.sourceRuns[index]?.length ?? 0) > 0
      )
    ) {
      return Object.freeze({
        refusal: { reason: 'remote-media-denied', urls: uniqueRemovedUrls },
        status: 'refused',
      });
    }

    const currentChangeId = snapshot.changeId;
    const previousChange = currentChangeId
      ? editor.plugin(AuthoredPlugin).read.change(currentChangeId)
      : null;

    if (currentChangeId && !previousChange) {
      return Object.freeze({ status: 'stale' });
    }

    const prepareLockedRuns = (
      sourceRuns: ReadonlyArray<ReadonlyArray<readonly [ElementNode, Path]>>
    ) =>
      sourceRuns.map((sourceRun, index) => {
        const answerRun = answerRuns[index] ?? [];

        if (sourceRun.length === 0 || answerRun.length === 0) return answerRun;
        const sourceNodes = sourceRun.map(([node]) => node);

        return normalizeUnlockedListRun(
          sourceNodes,
          fitSuggestionRun(proposeView, sourceNodes, answerRun)
        );
      });

    const firstProjectedLockedRuns = !currentChangeId
      ? preLayout.sourceRuns.map((run) =>
          projectBlocksForRoot(editor, pinnedRoot, run)
        )
      : null;
    const prePreparedRuns = firstProjectedLockedRuns
      ? prepareLockedRuns(
          firstProjectedLockedRuns.map((nodes, runIndex) => {
            const sourceRun = preLayout.sourceRuns[runIndex] ?? [];

            return nodes.map(
              (node, i) => [node, sourceRun[i]?.[1] ?? []] as const
            );
          })
        )
      : null;

    const updateResult = runProposeUpdate(proposeView, (tx) => {
      if (previousChange) {
        const withdrawOutcome = tx
          .plugin(AuthoredPlugin)
          .withdraw([previousChange]);

        if (withdrawOutcome?.status !== 'applied') {
          throw new EditorRefusalError(
            {
              reason:
                withdrawOutcome?.status === 'stale'
                  ? AI_INTERNAL_REFUSAL_STALE
                  : AI_INTERNAL_REFUSAL_WITHDRAW,
            },
            'AI draft withdraw failed.'
          );
        }
      }

      const postLayout = currentChangeId
        ? resolveLockedLayout(tx.nodes)
        : preLayout;

      if (postLayout.kind !== 'ok') {
        throw new EditorRefusalError(
          {
            reason:
              postLayout.kind === 'stale'
                ? AI_INTERNAL_REFUSAL_STALE
                : postLayout.kind === 'hidden'
                  ? AI_INTERNAL_REFUSAL_HIDDEN
                  : AI_INTERNAL_REFUSAL_LOCKED,
          },
          'AI locked layout invalid after withdraw.'
        );
      }

      const { lockedEntries, sourceRuns } = postLayout;
      const savedLockedBaseline = baselineLockedSourceRuns;
      const preparedRuns =
        prePreparedRuns ??
        prepareLockedRuns(
          savedLockedBaseline !== null &&
            savedLockedBaseline.length === sourceRuns.length
            ? savedLockedBaseline.map((nodes, runIndex) => {
                const sourceRun = sourceRuns[runIndex] ?? [];

                return nodes.map(
                  (node, i) =>
                    [
                      node,
                      sourceRun[i]?.[1] ?? sourceRun.at(-1)?.[1] ?? [],
                    ] as const
                );
              })
            : sourceRuns
        );

      const changeId = tx
        .plugin(AuthoredPlugin)
        .propose(currentChangeId ? { changeId: currentChangeId } : undefined);

      const mutateRuns = (activeTx: Transaction) => {
        for (let index = sourceRuns.length - 1; index >= 0; index -= 1) {
          const sourceRun = sourceRuns[index] ?? [];
          const nextRun = preparedRuns[index] ?? [];
          const lockedAfter = lockedEntries[index];
          const lastLocked = lockedEntries.at(-1);

          if (sourceRun.length === 0) {
            const insertAt = lockedAfter
              ? lockedAfter[1]
              : lastLocked
                ? PathApi.next(lastLocked[1])
                : null;

            if (nextRun.length > 0 && insertAt) {
              activeTx.nodes.insert(cloneValue(nextRun), { at: insertAt });
            }
            continue;
          }

          if (nextRun.length === 0) {
            for (const [, path] of sourceRun.toReversed()) {
              activeTx.nodes.remove({ at: path });
            }
            continue;
          }

          replaceRunInTx(activeTx, sourceRun, nextRun);
        }
      };

      if (landOptions?.promoteDetachedLane) {
        runWithOptionalLanePromote(tx, proposeView, mutateRuns);
      } else {
        mutateRuns(tx);
      }

      return changeId;
    });

    if (updateResult.status === 'refused') {
      return mapUpdateRefusal(updateResult.refusal);
    }

    if (updateResult.status === 'unchanged') {
      baselineLockedSourceRuns = null;
      if (landOptions?.promoteDetachedLane) abortSpeculativeLane();
      emit({ changeId: null, draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

      return Object.freeze({ status: 'empty' });
    }

    if (firstProjectedLockedRuns) {
      baselineLockedSourceRuns = cloneValue(firstProjectedLockedRuns);
    }
    if (landOptions?.promoteDetachedLane) resetDetachedBuffers();
    refreshAnchors();
    emit({
      changeId: updateResult.value,
      draftNodes: EMPTY_DRAFT_NODES,
      status: landOptions?.promoteDetachedLane ? 'idle' : 'reviewing',
    });

    return Object.freeze({ changeId: updateResult.value, status: 'applied' });
  };

  const landReplaceSuggestion = (
    proposeView: Editor,
    sanitizedNodes: readonly ElementNode[],
    landOptions: Readonly<{
      promoteDetachedLane: boolean;
      reuseChangeId: boolean;
    }>
  ): AIDraftActionResult => {
    const validated = validateEditableTargets(proposeView);

    if (!validated.ok) return validated.result;
    const ordered = validated.entries;

    const currentChangeId = landOptions.reuseChangeId
      ? snapshot.changeId
      : null;
    const isPartialReplace =
      partialRangeAnchor !== null && baselinePartialBlock !== null;
    const sourceNodes = isPartialReplace
      ? [baselinePartialBlock]
      : currentChangeId && baselineSourceNodes
        ? baselineSourceNodes
        : projectBlocksForRoot(editor, pinnedRoot, ordered);
    const fitted = isPartialReplace
      ? [...sanitizedNodes]
      : fitSuggestionRun(proposeView, sourceNodes, sanitizedNodes);
    const isUnchanged = isPartialReplace
      ? fitted.length === 1 &&
        isInlineBearingBlock(proposeView, fitted[0]) &&
        sameValue(baselinePartialBlock.children, fitted[0].children)
      : sameValue(sourceNodes, fitted);

    if (isUnchanged) {
      if (currentChangeId) {
        const withdrawn = withdrawOwnedChangeGuarded(
          proposeView,
          currentChangeId
        );

        if (withdrawn !== 'applied') {
          return Object.freeze({ status: withdrawn });
        }
      }
      if (landOptions.promoteDetachedLane) {
        abortSpeculativeLane();
        resetDetachedBuffers();
      } else {
        baselineSourceNodes = null;
      }
      emit({ changeId: null, draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

      return Object.freeze({ status: 'empty' });
    }

    if (!isPartialReplace && landOptions.reuseChangeId && !currentChangeId) {
      baselineSourceNodes = cloneValue(sourceNodes);
    }

    const previousChange = currentChangeId
      ? editor.plugin(AuthoredPlugin).read.change(currentChangeId)
      : null;

    if (currentChangeId && !previousChange) {
      return Object.freeze({ status: 'stale' });
    }

    const updateResult = runProposeUpdate(proposeView, (tx) => {
      if (previousChange) {
        const withdrawOutcome = tx
          .plugin(AuthoredPlugin)
          .withdraw([previousChange]);

        if (withdrawOutcome?.status !== 'applied') {
          throw new EditorRefusalError(
            {
              reason:
                withdrawOutcome?.status === 'stale'
                  ? AI_INTERNAL_REFUSAL_STALE
                  : AI_INTERNAL_REFUSAL_WITHDRAW,
            },
            'AI draft withdraw failed.'
          );
        }
      }

      const targetEntries = resolveOrderedTargetsFromNodes(tx.nodes);

      if (!targetEntries || targetEntries.length === 0) {
        throw new EditorRefusalError(
          { reason: AI_INTERNAL_REFUSAL_STALE },
          'AI target blocks missing during suggestion landing.'
        );
      }

      const partialRange = isPartialReplace
        ? resolvePartialRangeInTx(
            proposeView,
            tx,
            targetEntries[0][1],
            !previousChange
          )
        : null;

      if (isPartialReplace && !partialRange) {
        throw new EditorRefusalError(
          { reason: AI_INTERNAL_REFUSAL_STALE },
          'AI partial selection range missing during suggestion landing.'
        );
      }

      const changeId = tx
        .plugin(AuthoredPlugin)
        .propose(currentChangeId ? { changeId: currentChangeId } : undefined);

      const mutate = (activeTx: Transaction) => {
        if (partialRange) {
          replacePartialInTx(proposeView, activeTx, partialRange, fitted);
        } else {
          replaceRunInTx(activeTx, targetEntries, fitted);
        }
      };

      if (landOptions.promoteDetachedLane) {
        runWithOptionalLanePromote(tx, proposeView, mutate);
      } else {
        mutate(tx);
      }

      return changeId;
    });

    if (updateResult.status === 'refused') {
      return mapUpdateRefusal(updateResult.refusal);
    }

    if (updateResult.status === 'unchanged') {
      if (landOptions.promoteDetachedLane) {
        abortSpeculativeLane();
        resetDetachedBuffers();
      } else {
        baselineSourceNodes = null;
      }
      emit({ changeId: null, draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

      return Object.freeze({ status: 'empty' });
    }

    if (landOptions.promoteDetachedLane) resetDetachedBuffers();
    refreshAnchors();
    emit({
      changeId: updateResult.value,
      draftNodes: EMPTY_DRAFT_NODES,
      status: landOptions.promoteDetachedLane ? 'idle' : 'reviewing',
    });

    return Object.freeze({ changeId: updateResult.value, status: 'applied' });
  };

  const finalize = (): AIDraftActionResult => {
    if (disposed) return Object.freeze({ status: 'aborted' });

    const rawDisallowedUrls = findDisallowedRemoteMediaUrlsInMarkdown(
      rawMarkdown,
      options.allowRemoteMediaUrl
    );

    if (mode === 'detached') {
      const finalResult = stream ? stream.finish() : null;
      const finalNodes = finalResult
        ? finalResult.ok
          ? finalResult.slice.content
          : []
        : snapshot.draftNodes;
      const sanitized = sanitizeDraftOutput(finalNodes);
      const removedUrls = [
        ...new Set([...rawDisallowedUrls, ...sanitized.removedUrls]),
      ];

      if (sanitized.nodes.length === 0) {
        abortSpeculativeLane();
        emit({
          draftNodes: EMPTY_DRAFT_NODES,
          ...(finalResult && !finalResult.ok
            ? { error: finalResult.diagnostics[0].message }
            : {}),
          status: 'idle',
        });

        return removedUrls.length > 0
          ? Object.freeze({
              refusal: { reason: 'remote-media-denied', urls: removedUrls },
              status: 'refused',
            })
          : Object.freeze({ status: 'empty' });
      }

      const frozenNodes = Object.freeze([...sanitized.nodes]);

      reviseSpeculativeLane(frozenNodes, 'final');
      emit({ draftNodes: frozenNodes, status: 'reviewing' });

      return Object.freeze({ status: 'applied' });
    }

    const proposeView = getProposeView();

    if (!proposeView) {
      return Object.freeze({
        refusal: { reason: 'authored-not-installed' },
        status: 'refused',
      });
    }
    if (editor.read.view.isReadOnly()) {
      return Object.freeze({
        refusal: { reason: 'read-only' },
        status: 'refused',
      });
    }
    if (expectedLockedRefs.length > 0) {
      return landLockedSuggestion(proposeView, rawDisallowedUrls);
    }
    if (hasTableCellEdits && rawMarkdown.length === 0 && snapshot.changeId) {
      emit({ status: 'reviewing' });

      return Object.freeze({ changeId: snapshot.changeId, status: 'applied' });
    }
    if (!isRevisionCurrent()) {
      return Object.freeze({ status: 'stale' });
    }

    const finalResult = stream ? stream.finish() : null;
    const finalStreamNodes = finalResult
      ? finalResult.ok
        ? finalResult.slice.content
        : []
      : snapshot.draftNodes;
    const sanitized = sanitizeDraftOutput(finalStreamNodes);
    const removedUrls = [
      ...new Set([...rawDisallowedUrls, ...sanitized.removedUrls]),
    ];

    if (sanitized.nodes.length === 0) {
      if (snapshot.changeId) {
        const withdrawn = withdrawOwnedChangeGuarded(
          proposeView,
          snapshot.changeId
        );

        if (withdrawn !== 'applied') {
          return Object.freeze({ status: withdrawn });
        }
      }
      emit({
        changeId: null,
        draftNodes: EMPTY_DRAFT_NODES,
        ...(finalResult && !finalResult.ok
          ? { error: finalResult.diagnostics[0].message }
          : {}),
        status: 'idle',
      });

      return removedUrls.length > 0
        ? Object.freeze({
            refusal: { reason: 'remote-media-denied', urls: removedUrls },
            status: 'refused',
          })
        : Object.freeze({ status: 'empty' });
    }

    return landReplaceSuggestion(proposeView, sanitized.nodes, {
      promoteDetachedLane: false,
      reuseChangeId: true,
    });
  };

  const apply = (
    applyOptions?: Readonly<{ mode?: 'insert-below' | 'replace' }>
  ): AIDraftActionResult => {
    if (disposed) return Object.freeze({ status: 'aborted' });

    const rootView = getRootView();

    if (rootView.read.view.isReadOnly()) {
      return Object.freeze({
        refusal: { reason: 'read-only' },
        status: 'refused',
      });
    }

    const sanitized = sanitizeDraftOutput(snapshot.draftNodes);

    if (sanitized.nodes.length === 0) {
      return Object.freeze({ status: 'empty' });
    }

    const applyMode = applyOptions?.mode ?? 'insert-below';
    let livePartialRange: Range | null = null;

    if (applyMode === 'replace') {
      if (!isRevisionCurrent()) return Object.freeze({ status: 'stale' });
      const validated = validateEditableTargets(rootView);

      if (!validated.ok) return validated.result;

      if (partialRangeAnchor) {
        livePartialRange = partialRangeAnchor.resolve(rootView);

        if (!livePartialRange || RangeApi.isCollapsed(livePartialRange)) {
          return Object.freeze({ status: 'stale' });
        }
      }
    }

    const rawAnchorEntry = anchorKey
      ? rootView.read.nodes.get(anchorKey, { match: ElementApi.isElement })
      : undefined;
    const anchorEntry: readonly [ElementNode, Path] | undefined =
      rawAnchorEntry && ElementApi.isElement(rawAnchorEntry[0])
        ? [rawAnchorEntry[0], rawAnchorEntry[1]]
        : undefined;

    if (anchorKey && !anchorEntry) {
      return Object.freeze({ status: 'stale' });
    }

    const updateResult = rootView.update.result((tx) => {
      tx.history.newBatch();

      runWithOptionalLanePromote(tx, rootView, (activeTx) => {
        if (applyMode === 'replace') {
          if (livePartialRange) {
            const [rangeStart] = RangeApi.edges(livePartialRange);
            const startBlockEntry = activeTx.nodes.block({ at: rangeStart });
            const startBlockPath = startBlockEntry?.[1] ?? null;
            const startBlockStart = startBlockPath
              ? activeTx.points.start(startBlockPath)
              : null;
            const prefixLength = startBlockStart
              ? activeTx.text.string({
                  anchor: startBlockStart,
                  focus: rangeStart,
                }).length
              : null;
            const slice = buildPartialReplacementSlice(
              rootView,
              sanitized.nodes
            );

            activeTx.slice.replace(slice, { at: livePartialRange });

            const afterSelection = activeTx.selection();
            const endPoint = afterSelection
              ? RangeApi.edges(afterSelection)[1]
              : null;

            if (endPoint && startBlockPath && prefixLength !== null) {
              let startPoint: Point | null = null;

              if (slice.openStart === 0 && prefixLength > 0) {
                startPoint =
                  activeTx.points.start(PathApi.next(startBlockPath)) ?? null;
              } else {
                const afterBlock = activeTx.nodes.get(startBlockPath, {
                  match: ElementApi.isElement,
                });

                startPoint =
                  afterBlock && ElementApi.isElement(afterBlock[0])
                    ? resolveBlockTextPoint(
                        rootView,
                        activeTx,
                        afterBlock[0],
                        afterBlock[1],
                        prefixLength
                      )
                    : null;
              }

              if (startPoint && PointApi.compare(startPoint, endPoint) <= 0) {
                activeTx.selection.set({
                  anchor: startPoint,
                  focus: endPoint,
                });
              }
            }

            return;
          }

          const targets = resolveOrderedTargets(rootView);

          if (targets && targets.length > 0) {
            const first = targets[0];
            const last = targets.at(-1);
            const anchor = first ? activeTx.points.start(first[1]) : null;
            const focus = last ? activeTx.points.end(last[1]) : null;

            if (first && anchor && focus) {
              const landed = cloneValue(
                landAIOutput(editor, activeTx, sanitized.nodes, {
                  block: first[0],
                  kind: 'replaced',
                })
              );

              activeTx.slice.replace(
                ContentSlice.fromJSON({
                  content: landed,
                  openEnd: 0,
                  openStart: 0,
                }),
                { at: { anchor, focus } }
              );
              const lastPath: Path = [
                ...first[1].slice(0, -1),
                (first[1].at(-1) ?? 0) + landed.length - 1,
              ];
              const startPoint = activeTx.points.start(first[1]);
              const endPoint =
                activeTx.points.end(lastPath) ?? activeTx.points.end(first[1]);

              if (startPoint && endPoint) {
                activeTx.selection.set({
                  anchor: startPoint,
                  focus: endPoint,
                });
              } else if (endPoint) {
                activeTx.selection.set({ anchor: endPoint, focus: endPoint });
              }

              return;
            }
          }
        }

        insertAtAnchorInTx(
          rootView,
          activeTx,
          sanitized.nodes,
          anchorEntry,
          true
        );
      });

      return true;
    });

    if (updateResult.status === 'refused') {
      return Object.freeze({
        refusal: updateResult.refusal,
        status: 'refused',
      });
    }
    if (updateResult.status === 'unchanged') {
      return Object.freeze({ status: 'empty' });
    }

    resetDetachedBuffers();
    emit({ draftNodes: EMPTY_DRAFT_NODES, status: 'idle' });

    return Object.freeze({ status: 'applied' });
  };

  const suggest = (
    suggestOptions?: Readonly<{ mode?: 'insert-below' | 'replace' }>
  ): AIDraftActionResult => {
    if (disposed) return Object.freeze({ status: 'aborted' });

    const proposeView = getProposeView();

    if (!proposeView) {
      return Object.freeze({
        refusal: { reason: 'authored-not-installed' },
        status: 'refused',
      });
    }
    if (editor.read.view.isReadOnly()) {
      return Object.freeze({
        refusal: { reason: 'read-only' },
        status: 'refused',
      });
    }

    const suggestMode = suggestOptions?.mode ?? 'insert-below';

    if (suggestMode === 'replace') {
      if (expectedLockedRefs.length > 0) {
        return landLockedSuggestion(proposeView, [], {
          promoteDetachedLane: true,
        });
      }
      if (!isRevisionCurrent()) return Object.freeze({ status: 'stale' });
      const sanitized = sanitizeDraftOutput(snapshot.draftNodes);

      if (sanitized.nodes.length === 0) {
        return Object.freeze({ status: 'empty' });
      }

      return landReplaceSuggestion(proposeView, sanitized.nodes, {
        promoteDetachedLane: true,
        reuseChangeId: false,
      });
    }

    const sanitized = sanitizeDraftOutput(snapshot.draftNodes);

    if (sanitized.nodes.length === 0) {
      return Object.freeze({ status: 'empty' });
    }

    const rawAnchorEntry = anchorKey
      ? proposeView.read.nodes.get(anchorKey, { match: ElementApi.isElement })
      : undefined;
    const anchorEntry: readonly [ElementNode, Path] | undefined =
      rawAnchorEntry && ElementApi.isElement(rawAnchorEntry[0])
        ? [rawAnchorEntry[0], rawAnchorEntry[1]]
        : undefined;

    if (anchorKey && !anchorEntry) {
      return Object.freeze({ status: 'stale' });
    }

    const updateResult = runProposeUpdate(proposeView, (tx) => {
      const changeId = tx.plugin(AuthoredPlugin).propose();

      runWithOptionalLanePromote(tx, proposeView, (activeTx) => {
        insertAtAnchorInTx(
          proposeView,
          activeTx,
          sanitized.nodes,
          anchorEntry,
          false
        );
      });

      return changeId;
    });

    if (updateResult.status === 'refused') {
      return mapUpdateRefusal(updateResult.refusal);
    }
    if (updateResult.status === 'unchanged') {
      return Object.freeze({ status: 'empty' });
    }

    resetDetachedBuffers();
    refreshAnchors();
    emit({
      changeId: updateResult.value,
      draftNodes: EMPTY_DRAFT_NODES,
      status: 'idle',
    });

    return Object.freeze({ changeId: updateResult.value, status: 'applied' });
  };

  const pushTableCell = (
    record: AIDraftTableCellRecord
  ): AIDraftActionResult => {
    if (disposed) return Object.freeze({ status: 'aborted' });

    const cellKey = tableCellAllowlist.get(record.ref);

    if (!cellKey) {
      return Object.freeze({
        refusal: { reason: 'unknown-table-cell-ref', ref: record.ref },
        status: 'refused',
      });
    }

    const proposeView = getProposeView();

    if (!proposeView) {
      return Object.freeze({
        refusal: { reason: 'authored-not-installed' },
        status: 'refused',
      });
    }

    if (editor.read.view.isReadOnly()) {
      return Object.freeze({
        refusal: { reason: 'read-only' },
        status: 'refused',
      });
    }

    if (!isCellAnchorCurrent(cellKey)) {
      return Object.freeze({ status: 'stale' });
    }
    const wasTargetAnchorCurrent = isTargetAnchorCurrent();

    const cellEntry = proposeView.read.nodes.get(cellKey, {
      match: ElementApi.isElement,
    });

    if (!confinedEditor || !cellEntry || !ElementApi.isElement(cellEntry[0])) {
      return Object.freeze({ status: 'stale' });
    }

    if (isLensPathPrunedContainer(proposeView, cellEntry[1], pinnedRoot)) {
      return Object.freeze({
        refusal: { reason: 'hidden-content', ref: record.ref },
        status: 'refused',
      });
    }

    if (isAIPathNonWritable(proposeView, cellEntry[1])) {
      return Object.freeze({
        refusal: { reason: 'block-locked', ref: record.ref },
        status: 'refused',
      });
    }

    const markdownPlugin = editor.plugin(MarkdownPlugin);

    if (!markdownPlugin.installed) {
      return Object.freeze({
        refusal: { reason: 'markdown-not-installed' },
        status: 'refused',
      });
    }

    const rawDisallowedUrls = findDisallowedRemoteMediaUrlsInMarkdown(
      record.markdown,
      options.allowRemoteMediaUrl
    );
    const parsed = markdownPlugin.api.parseSlice(record.markdown, {
      lossPolicy: 'allow',
    });

    if (!parsed.ok) {
      return Object.freeze({
        refusal: { reason: 'invalid-markdown' },
        status: 'refused',
      });
    }

    const sanitized = sanitizeDraftOutput(parsed.slice.content);
    const removedUrls = [
      ...new Set([...rawDisallowedUrls, ...sanitized.removedUrls]),
    ];

    if (sanitized.nodes.length === 0) {
      if (removedUrls.length > 0) {
        return Object.freeze({
          refusal: { reason: 'remote-media-denied', urls: removedUrls },
          status: 'refused',
        });
      }

      return Object.freeze({ status: 'empty' });
    }

    const firstExisting = cellEntry[0].children.find(
      (item): item is ElementNode => ElementApi.isElement(item)
    );
    const landed = landAIOutput(editor, proposeView.read, sanitized.nodes, {
      block: firstExisting,
      kind: 'replaced',
    });

    const currentChangeId = snapshot.changeId;
    const updateResult = runProposeUpdate(proposeView, (tx) => {
      const changeId = tx
        .plugin(AuthoredPlugin)
        .propose(currentChangeId ? { changeId: currentChangeId } : undefined);

      tx.nodes.replaceChildren(cloneValue(landed), { at: cellEntry[1] });

      return changeId;
    });

    if (updateResult.status === 'refused') {
      return mapUpdateRefusal(updateResult.refusal, record.ref);
    }

    if (updateResult.status === 'unchanged') {
      return Object.freeze({ status: 'empty' });
    }

    hasTableCellEdits = true;
    refreshAnchors({
      onlyCellKey: cellKey,
      refreshTargetAnchor: wasTargetAnchorCurrent,
    });
    emit({
      changeId: updateResult.value,
      status: 'reviewing',
    });

    return Object.freeze({ changeId: updateResult.value, status: 'applied' });
  };

  const decideSessionChange = (
    action: 'accept' | 'reject'
  ): AIDraftActionResult => {
    if (disposed) return Object.freeze({ status: 'aborted' });

    if (editor.read.view.isReadOnly()) {
      return Object.freeze({
        refusal: Object.freeze({ reason: 'read-only' }),
        status: 'refused',
      });
    }

    const currentChangeId = snapshot.changeId;

    if (!currentChangeId || !editor.plugin(AuthoredPlugin).installed) {
      return Object.freeze({ status: 'empty' });
    }

    const authored = editor.plugin(AuthoredPlugin);
    const pending = authored.read.change(currentChangeId);

    if (!pending) {
      emit({ changeId: null, status: 'idle' });

      return Object.freeze({ status: 'stale' });
    }

    const hadSelection = getRootView().read.selection() !== null;
    const prevAnchorKey = targetNodeKeys[0] ?? snapshot.anchorKey;
    let result: ReturnType<typeof authored.update.decide>;

    try {
      result = authored.update.decide({
        action,
        changes: [pending],
      });
    } catch (error) {
      if (isRefusalLikeError(error)) {
        return Object.freeze({
          refusal: error.refusal,
          status: 'refused',
        });
      }

      throw error;
    }

    if (!result || result.status !== 'applied') {
      return Object.freeze({
        refusal: result,
        status: result?.status === 'stale' ? 'stale' : 'refused',
      });
    }

    if (
      hadSelection &&
      getRootView().read.selection() === null &&
      prevAnchorKey !== null
    ) {
      const surviving = getRootView().read.nodes.get(prevAnchorKey, {
        match: ElementApi.isElement,
      });
      if (surviving) {
        const endPt = getRootView().read.points.end(surviving[1]);
        if (endPt) {
          getRootView().update.selection.set({
            anchor: endPt,
            focus: endPt,
          });
        }
      }
    }

    baselineSourceNodes = null;
    baselineLockedSourceRuns = null;
    refreshAnchors();
    emit({
      changeId: null,
      draftNodes: EMPTY_DRAFT_NODES,
      status: 'idle',
    });

    return Object.freeze({ changeId: currentChangeId, status: 'applied' });
  };

  const findCommentRange = (match: AIDraftCommentMatch): Range | null => {
    const query = match.content;

    if (!query || query.trim().length === 0) return null;

    const rootView = getRootView();
    const segments: Array<{
      baseOffset: number;
      path: Path;
      startInFlat: number;
      text: string;
    }> = [];
    let flat = '';

    if (!confinedEditor) return null;

    const appendBlockTexts = (
      node: ElementNode,
      blockPath: Path,
      clipStart?: Readonly<{ offset: number; path: Path }>,
      clipEnd?: Readonly<{ offset: number; path: Path }>
    ) => {
      let addedAny = false;

      for (const [textNode, relPath] of NodeApi.texts(node)) {
        const leafPath = [...blockPath, ...relPath];

        if (clipStart && PathApi.compare(leafPath, clipStart.path) < 0) {
          continue;
        }
        if (clipEnd && PathApi.compare(leafPath, clipEnd.path) > 0) {
          continue;
        }

        const startOffset =
          clipStart && PathApi.equals(leafPath, clipStart.path)
            ? Math.min(clipStart.offset, textNode.text.length)
            : 0;
        const endOffset =
          clipEnd && PathApi.equals(leafPath, clipEnd.path)
            ? Math.min(clipEnd.offset, textNode.text.length)
            : textNode.text.length;

        if (endOffset < startOffset) continue;

        const sliceText = textNode.text.slice(startOffset, endOffset);

        if (!addedAny && flat.length > 0) {
          flat += '\n';
        }
        addedAny = true;

        segments.push({
          baseOffset: startOffset,
          path: leafPath,
          startInFlat: flat.length,
          text: sliceText,
        });
        flat += sliceText;
      }
    };

    if (match.blockRef) {
      const pinnedKey =
        lockedBlockKeys.get(match.blockRef) ??
        tableCellAllowlist.get(match.blockRef);
      const activeRoot = rootView.read.view.root() ?? 'main';
      let entry: readonly [ElementNode, Path] | undefined;

      if (pinnedKey) {
        const byKey = rootView.read.nodes.get(pinnedKey, {
          match: ElementApi.isElement,
        });

        if (byKey && ElementApi.isElement(byKey[0])) {
          entry = [byKey[0], byKey[1]];
        }
      } else {
        const byId = rootView.read.nodes.byId(match.blockRef);

        if (
          byId &&
          ElementApi.isElement(byId.node) &&
          (byId.root ?? 'main') === activeRoot
        ) {
          entry = [byId.node, byId.path];
        } else {
          for (const [node, path] of rootView.read.nodes.entries({
            at: [],
            match: ElementApi.isElement,
          })) {
            if (rootView.key(node) === match.blockRef) {
              entry = [node, path];
              break;
            }
          }
        }
      }

      if (entry) {
        const startPath = entry[1];
        const parentPath = startPath.slice(0, -1);
        const startIndex = startPath.at(-1) ?? 0;
        const parentEntry =
          parentPath.length === 0
            ? null
            : rootView.read.nodes.get(parentPath, {
                match: ElementApi.isElement,
              });
        const siblings =
          parentEntry && ElementApi.isElement(parentEntry[0])
            ? parentEntry[0].children
            : rootView.read.children();

        for (let index = startIndex; index < siblings.length; index += 1) {
          const sibling = siblings[index];

          if (!ElementApi.isElement(sibling)) continue;

          const siblingPath = [...parentPath, index];

          appendBlockTexts(sibling, siblingPath);
        }
      }
    } else if (selectionAnchor) {
      const liveRange = selectionAnchor.resolve(rootView);

      if (!liveRange || RangeApi.isCollapsed(liveRange)) return null;

      const [clipStart, clipEnd] = RangeApi.edges(liveRange);
      const blocks = [...rootView.read.nodes.blocks({ at: liveRange })];

      for (const [node, path] of blocks) {
        appendBlockTexts(node, path, clipStart, clipEnd);
      }
    } else {
      const targets = resolveOrderedTargets(rootView) ?? [];

      for (const [node, path] of targets) {
        appendBlockTexts(node, path);
      }
    }

    if (segments.length === 0 || flat.length === 0) return null;

    let matchStart = flat.indexOf(query);
    let matchEnd = matchStart !== -1 ? matchStart + query.length : -1;

    if (matchStart === -1) {
      const strippedQuery = stripMarkdownSyntax(query);
      const normalizedQuery = normalizeWithIndexMap(strippedQuery).normalized;

      if (normalizedQuery.length > 0) {
        const normalizedFlat = normalizeWithIndexMap(flat);
        const normIndex = normalizedFlat.normalized.indexOf(normalizedQuery);

        if (normIndex !== -1) {
          const startOriginal = normalizedFlat.map[normIndex];
          const endOriginal =
            normalizedFlat.map[normIndex + normalizedQuery.length - 1];

          if (startOriginal !== undefined && endOriginal !== undefined) {
            matchStart = startOriginal;
            matchEnd = endOriginal + 1;
          }
        }
      }
    }

    if (matchStart === -1 || matchEnd <= matchStart) return null;

    const toPoint = (
      flatIndex: number,
      preferEnd: boolean
    ): Readonly<{ offset: number; path: Path }> | null => {
      for (const segment of segments) {
        const segEnd = segment.startInFlat + segment.text.length;

        if (preferEnd) {
          if (flatIndex >= segment.startInFlat && flatIndex <= segEnd) {
            return {
              offset: segment.baseOffset + (flatIndex - segment.startInFlat),
              path: segment.path,
            };
          }
        } else if (flatIndex >= segment.startInFlat && flatIndex < segEnd) {
          return {
            offset: segment.baseOffset + (flatIndex - segment.startInFlat),
            path: segment.path,
          };
        }
      }

      // If matchStart/matchEnd falls on a block newline separator, snap to adjacent segment
      if (preferEnd) {
        for (let index = segments.length - 1; index >= 0; index -= 1) {
          const segment = segments[index];

          if (!segment) continue;

          if (segment.startInFlat <= flatIndex) {
            return {
              offset: segment.baseOffset + segment.text.length,
              path: segment.path,
            };
          }
        }
      } else {
        for (const segment of segments) {
          if (segment.startInFlat >= flatIndex) {
            return {
              offset: segment.baseOffset,
              path: segment.path,
            };
          }
        }
      }

      return null;
    };

    const anchor = toPoint(matchStart, false);
    const focus = toPoint(matchEnd, true);

    if (!anchor || !focus) return null;

    const candidateRange: Range = { anchor, focus };

    return pinnedRoot !== undefined
      ? {
          anchor: { ...anchor, root: pinnedRoot },
          focus: { ...focus, root: pinnedRoot },
        }
      : candidateRange;
  };

  const discard = () => {
    abortSpeculativeLane();
    stream?.reset();
    rawMarkdown = '';
    emit({
      draftNodes: EMPTY_DRAFT_NODES,
      error: null,
      status: 'idle',
    });
  };

  return Object.freeze({
    accept: () => decideSessionChange('accept'),
    apply,
    discard,
    dispose: () => {
      disposed = true;
      abortSpeculativeLane();
      selectionAnchor?.release();
      partialRangeAnchor?.release();
      stream?.reset();
      stream = null;
      cachedProposeView = null;
      cachedRootView = null;
      listeners.clear();
    },
    findCommentRange,
    finish: finalize,
    getSnapshot: () => snapshot,
    push,
    pushTableCell,
    reject: () => decideSessionChange('reject'),
    set,
    stop: finalize,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    suggest,
  });
};
