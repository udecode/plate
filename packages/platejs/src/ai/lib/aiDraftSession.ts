import cloneDeep from 'lodash/cloneDeep.js';
import isEqual from 'lodash/isEqual.js';

import { AuthoredPlugin } from '../../authored';
import {
  BaseParagraphPlugin,
  ContentSlice,
  createEditorView,
  type Descendant,
  type Editor,
  type Element,
  ElementApi,
  NodeApi,
  type NodeKey,
  type Path,
  PathApi,
  type Range,
  RangeApi,
  type RootKey,
  type Value,
} from '../../core';
import {
  createAuthoredEditorView,
  EditorRefusalError,
  getCompiledEditorSchema,
  getEditorAuthoredDocumentCapability,
  hasNonWritableAt,
  openSpeculativeLane,
  type SpeculativeAnchorInput,
  type SpeculativeLane,
  type SpeculativeTransaction,
} from '../../facade';
import { isListItem } from '../../features/list/lib/listIndex.internal';
import { type MarkdownStream, MarkdownPlugin } from '../../markdown';
import { extractAIPlainText } from './aiDraftDiff';
import {
  applyMinimalTextBlockEdits,
  fillEmptyListItem,
  landAIOutput,
  normalizeUnlockedListRun,
  suggestionBlocks,
} from './aiOutputLanding.internal';
import {
  findDisallowedRemoteMediaUrlsInMarkdown,
  hasHiddenDescendant,
  isEditorVisibilityFilter,
  isPathVisible,
  isRangeVisible,
  pruneHiddenDescendants,
  resolveVisibilityFilter,
  sanitizeRemoteMediaNodes,
} from './aiPolicy.internal';
import type { EditorVisibilityFilter } from './editorAgent';
import {
  type AILockedBlockRef,
  LOCKED_BLOCK_PLACEHOLDER_TAG,
} from './lockedContext';
import {
  areAIBlockTargetsContiguous,
  isAIPathNonWritable,
  resolveAISelectedBlocks,
} from './lockedContext.internal';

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

/** Immutable state snapshot emitted by `AIDraftSession`. */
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

/** Single cell replacement payload delivered to `AIDraftSession.pushTableCell`. */
export type AIDraftTableCellRecord = Readonly<{
  markdown: string;
  ref: string;
}>;

/** Quote lookup payload accepted by `AIDraftSession.findCommentRange`. */
export type AIDraftCommentMatch = Readonly<{
  blockRef?: string;
  content: string;
}>;

/** Options for creating an inline streaming draft session via `createAIDraftSession`. */
export type AIDraftSessionOptions = Readonly<{
  allowRemoteMediaUrl?: (url: string) => boolean;
  authorId: string;
  filter: EditorVisibilityFilter;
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

    chars.push(ch.toLowerCase());
    map.push(index);
  }

  return { map, normalized: chars.join('') };
};

const projectBlocksForRoot = (
  editor: Editor,
  root: RootKey | undefined,
  entries: ReadonlyArray<readonly [Element, Path]>
): Element[] => {
  if (!editor.plugin(AuthoredPlugin).installed) {
    return entries.map(([node]) => node);
  }

  const capability = getEditorAuthoredDocumentCapability(editor);

  if (!capability) return entries.map(([node]) => node);

  const projected = capability.projectBlocks(
    editor.read.value(),
    'proposed',
    getCompiledEditorSchema(editor),
    root ?? 'main',
    entries.map(([, path]) => path)
  );

  return (
    projected.ok ? projected.blocks : entries.map(([node]) => node)
  ).filter((node): node is Element => ElementApi.isElement(node));
};

const toElementValue = (nodes: readonly Descendant[]): Value =>
  nodes.filter((node): node is Element => ElementApi.isElement(node));

/**
 * Create a headless inline AI draft session bound to the invoking editor root,
 * selection, visibility filter, and remote-media policy.
 */
export const createAIDraftSession = (
  editor: Editor,
  options: AIDraftSessionOptions
): AIDraftSession => {
  if (
    typeof options.authorId !== 'string' ||
    options.authorId.trim().length === 0
  ) {
    throw new TypeError('createAIDraftSession requires a non-empty authorId.');
  }
  if (!isEditorVisibilityFilter(options.filter)) {
    throw new TypeError(
      'createAIDraftSession requires filter to be "allow-all", a function, or { forDocument }.'
    );
  }

  const { authorId } = options;
  const { filter } = options;
  const currentFilter = (target: Editor = editor) =>
    resolveVisibilityFilter(target, filter);
  const { mode } = options;
  const pinnedRoot = editor.read.view.root();
  const baselineRevision = editor.read.revision();
  const currentSelection = editor.read.selection();
  const capturedSelection = currentSelection
    ? cloneDeep(currentSelection)
    : null;
  const resolvedSelection = resolveAISelectedBlocks(editor);
  const initialRoots = editor.read.value().roots;
  const initialFilter = currentFilter(editor);
  const selectionContainsHiddenBlocks = resolvedSelection.entries.some(
    ([node, path]) =>
      !isPathVisible(editor, initialFilter, path, pinnedRoot) ||
      hasHiddenDescendant(initialFilter, node, path, pinnedRoot, initialRoots)
  );
  const visibleEntries = resolvedSelection.entries.filter(
    ([node, path]) =>
      isPathVisible(editor, initialFilter, path, pinnedRoot) &&
      pruneHiddenDescendants(initialFilter, node, path, pinnedRoot) !== null
  );

  const selectionAnchor =
    capturedSelection && RangeApi.isExpanded(capturedSelection)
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

  if (targetNodeKeys.length === 0 && capturedSelection) {
    const currentBlock = editor.read.nodes.block({ at: capturedSelection });

    if (
      currentBlock &&
      isPathVisible(editor, filter, currentBlock[1], pinnedRoot)
    ) {
      const key = editor.key(currentBlock[0]);

      if (key) targetNodeKeys.push(key);
    }
  }

  const lockedBlockKeys = new Map<string, NodeKey>();
  const expectedLockedRefs: string[] = [];

  for (const lockedRef of options.lockedBlocks ?? []) {
    const entry = editor.read.nodes.get(lockedRef.path, {
      match: ElementApi.isElement,
    });
    const key = entry ? editor.key(entry[0]) : undefined;

    if (key) {
      lockedBlockKeys.set(lockedRef.ref, key);
      expectedLockedRefs.push(lockedRef.ref);
    }
  }

  const tableCellAllowlist = new Map<string, NodeKey>();

  for (const cellRef of options.tableCells ?? []) {
    if (!isPathVisible(editor, filter, cellRef.path, pinnedRoot)) continue;

    const entry = editor.read.nodes.get(cellRef.path, {
      match: ElementApi.isElement,
    });
    const key = entry ? editor.key(entry[0]) : undefined;

    if (key) {
      tableCellAllowlist.set(cellRef.ref, key);
    }
  }

  const anchorKey: NodeKey | null = targetNodeKeys.at(-1) ?? null;
  const sourceText =
    visibleEntries.length > 0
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
  let lastCommittedRevision: string | null = null;
  let baselineSourceNodes: Element[] | null = null;
  let baselineLockedSourceRuns: Element[][] | null = null;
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
    const revision =
      (nodeId !== null ? view.read.nodes.revision(nodeId) : null) ??
      JSON.stringify(node);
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

    const entries: Array<readonly [Element, Path, NodeKey]> = [];

    for (const key of targetNodeKeys) {
      const entry = view.read.nodes.get(key, { match: ElementApi.isElement });

      if (!entry) return null;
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
      nodes: toElementValue(sanitized.nodes),
      removedUrls: sanitized.removedUrls,
    };
  };

  const openDetachedSpeculativeLane = () => {
    if (mode !== 'detached') return null;

    const rootView = getRootView();
    const targetEntries: Array<readonly [Element, Path]> = [];

    for (const key of targetNodeKeys) {
      const entry = rootView.read.nodes.get(key, {
        match: ElementApi.isElement,
      });

      if (entry) targetEntries.push([entry[0], entry[1]]);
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

  const stageSpeculativeLanePromote = (
    tx: SpeculativeTransaction,
    targetView: Editor
  ) => {
    if (!speculativeLane) return;

    const laneSnap = speculativeLane.snapshot(targetView);

    if (laneSnap.status !== 'active') return;

    const promoted = speculativeLane.promote({
      apply: () => true,
      target: targetView,
      tx,
    });

    if (promoted.status !== 'staged') {
      speculativeLane.abort({ tx });
    }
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
    nodesApi: Pick<Editor['read']['nodes'], 'get'>,
    view: Editor
  ): Array<readonly [Element, Path]> | null => {
    if (targetNodeKeys.length === 0) return null;

    const entries: Array<readonly [Element, Path]> = [];

    for (const key of targetNodeKeys) {
      const entry = nodesApi.get(key, { match: ElementApi.isElement });

      if (!entry) return null;
      if (!isPathVisible(view, filter, entry[1], pinnedRoot)) return null;
      entries.push([entry[0], entry[1]]);
    }

    entries.sort(([, left], [, right]) => PathApi.compare(left, right));

    return entries;
  };

  const resolveOrderedTargets = (
    view: Editor
  ): Array<readonly [Element, Path]> | null =>
    resolveOrderedTargetsFromNodes(view.read.nodes, view);

  const isTargetAnchorCurrent = (view: Editor = getRootView()): boolean => {
    if (targetAnchor === null) {
      return (
        editor.read.revision() === (lastCommittedRevision ?? baselineRevision)
      );
    }

    const entries: Array<readonly [Element, Path]> = [];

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

      if (!entry) return false;
      entries.push([entry[0], entry[1]]);
    }

    if (entries.length > 1 && !selectionContainsHiddenBlocks) {
      // Multi-block targets must remain in their original order, under the same
      // parent, and contiguous with no foreign block inserted between them.
      for (let i = 1; i < entries.length; i += 1) {
        const prev = entries[i - 1];
        const curr = entries[i];

        if (!prev || !curr) return false;
        if (PathApi.compare(prev[1], curr[1]) >= 0) return false;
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

  const withdrawOwnedChangeGuarded = (
    proposeView: Editor,
    currentChangeId: string
  ): 'applied' | 'refused' | 'stale' => {
    if (!isTargetAnchorCurrent(getRootView())) {
      return 'stale';
    }

    const previous = editor.plugin(AuthoredPlugin).read.change(currentChangeId);

    if (!previous) return 'stale';

    const result = proposeView.update.result((tx) =>
      tx.plugin(AuthoredPlugin).withdraw([previous])
    );

    if (result.status !== 'committed' || result.value.status !== 'applied') {
      return result.status === 'committed' && result.value.status === 'stale'
        ? 'stale'
        : 'refused';
    }

    refreshAnchors();

    return 'applied';
  };

  const push = (markdownDelta: string): AIDraftSnapshot => {
    if (disposed) return snapshot;

    rawMarkdown += markdownDelta;

    if (expectedLockedRefs.length > 0) {
      return emit({ status: 'streaming' });
    }

    const activeStream = ensureStream();

    if (!activeStream) {
      const paragraphType = editor.plugin(BaseParagraphPlugin).installed
        ? editor.plugin(BaseParagraphPlugin).schema.type
        : 'p';

      return updateStreamPreview([
        { children: [{ text: rawMarkdown }], type: paragraphType },
      ]);
    }

    const streamSnapshot = activeStream.append(markdownDelta);

    if (!streamSnapshot.ok) {
      return emit({
        error: streamSnapshot.diagnostics[0].message,
        status: 'streaming',
      });
    }

    return updateStreamPreview(streamSnapshot.nodes);
  };

  const set = (accumulatedMarkdown: string): AIDraftSnapshot => {
    if (disposed) return snapshot;

    rawMarkdown = accumulatedMarkdown;

    if (expectedLockedRefs.length > 0) {
      return emit({ status: 'streaming' });
    }

    const activeStream = ensureStream();

    if (!activeStream) {
      const paragraphType = editor.plugin(BaseParagraphPlugin).installed
        ? editor.plugin(BaseParagraphPlugin).schema.type
        : 'p';

      return updateStreamPreview([
        { children: [{ text: rawMarkdown }], type: paragraphType },
      ]);
    }

    const streamSnapshot = activeStream.set(accumulatedMarkdown);

    if (!streamSnapshot.ok) {
      return emit({
        error: streamSnapshot.diagnostics[0].message,
        status: 'streaming',
      });
    }

    return updateStreamPreview(streamSnapshot.nodes);
  };

  const hasHiddenEditableTarget = (
    entries: ReadonlyArray<readonly [Element, Path]>
  ): boolean => {
    const { roots } = editor.read.value();

    return (
      selectionContainsHiddenBlocks ||
      entries.some(([node, path]) =>
        hasHiddenDescendant(
          currentFilter(editor),
          node,
          path,
          pinnedRoot,
          roots
        )
      )
    );
  };

  const isRevisionCurrent = (): boolean => isTargetAnchorCurrent(getRootView());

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
      {
        lossPolicy: 'allow',
        tag: LOCKED_BLOCK_PLACEHOLDER_TAG,
      }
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

    const answerRuns: Element[][] = Array.from(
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
      nodesApi: Pick<Editor['read']['nodes'], 'get'> = proposeView.read.nodes
    ) => {
      const ordered = resolveOrderedTargetsFromNodes(nodesApi, proposeView);

      if (!ordered) {
        return { kind: 'stale' as const };
      }
      if (hasHiddenEditableTarget(ordered)) {
        return { kind: 'hidden' as const };
      }
      if (!areAIBlockTargetsContiguous(proposeView, ordered)) {
        return { kind: 'stale' as const };
      }

      const lockedEntries: Array<readonly [Element, Path]> = [];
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

      const sourceRuns: Array<Array<readonly [Element, Path]>> = [];
      let cursor = 0;

      for (const lockedIndex of lockedIndices) {
        sourceRuns.push(ordered.slice(cursor, lockedIndex));
        cursor = lockedIndex + 1;
      }
      sourceRuns.push(ordered.slice(cursor));

      for (const run of sourceRuns) {
        for (const [, path] of run) {
          if (isAIPathNonWritable(proposeView, path)) {
            return { kind: 'locked' as const };
          }
        }
      }

      return { kind: 'ok' as const, lockedEntries, sourceRuns };
    };

    const preLayout = resolveLockedLayout();

    if (preLayout.kind === 'stale') {
      return Object.freeze({ status: 'stale' });
    }
    if (preLayout.kind === 'hidden') {
      return Object.freeze({
        refusal: { reason: 'hidden-content' },
        status: 'refused',
      });
    }
    if (preLayout.kind === 'locked') {
      return Object.freeze({
        refusal: { reason: 'block-locked' },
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
      sourceRuns: ReadonlyArray<ReadonlyArray<readonly [Element, Path]>>
    ) =>
      sourceRuns.map((sourceRun, index) => {
        const answerRun = answerRuns[index] ?? [];

        if (sourceRun.length === 0 || answerRun.length === 0) {
          return answerRun;
        }

        const sourceNodes = sourceRun.map(([node]) => node);
        const serialized = markdownPlugin.api.serialize({
          document: { children: sourceNodes },
          lossPolicy: 'allow',
        });
        const reparsed = serialized.ok
          ? markdownPlugin.api.parseSlice(serialized.data, {
              lossPolicy: 'allow',
            })
          : undefined;
        const roundTrip =
          reparsed?.ok && ElementApi.isElementList(reparsed.slice.content)
            ? reparsed.slice.content
            : null;
        const fitted = suggestionBlocks(editor, proposeView.read, {
          answer: answerRun,
          roundTrip,
          source: sourceNodes,
        });

        return normalizeUnlockedListRun(sourceNodes, fitted);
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

    const updateResult = proposeView.update.result((tx) => {
      if (previousChange) {
        const withdrawOutcome = tx
          .plugin(AuthoredPlugin)
          .withdraw([previousChange]);

        if (withdrawOutcome.status !== 'applied') {
          throw new EditorRefusalError(
            {
              reason:
                withdrawOutcome.status === 'stale'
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
        const reason =
          postLayout.kind === 'stale'
            ? AI_INTERNAL_REFUSAL_STALE
            : postLayout.kind === 'hidden'
              ? AI_INTERNAL_REFUSAL_HIDDEN
              : AI_INTERNAL_REFUSAL_LOCKED;

        throw new EditorRefusalError(
          { reason },
          'AI locked layout invalid after withdraw.'
        );
      }

      const { lockedEntries, sourceRuns } = postLayout;
      const savedLockedBaseline = baselineLockedSourceRuns;
      const canReuseProjectedBaseline =
        savedLockedBaseline !== null &&
        savedLockedBaseline.length === sourceRuns.length;
      const preparedRuns =
        prePreparedRuns ??
        prepareLockedRuns(
          canReuseProjectedBaseline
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
            tx.nodes.insert(cloneDeep(nextRun), { at: insertAt });
          }
          continue;
        }

        if (nextRun.length === 0) {
          for (const [, path] of sourceRun.toReversed()) {
            tx.nodes.remove({ at: path });
          }
          continue;
        }

        const sourceNodes = sourceRun.map(([node]) => node);
        const sourcePaths = sourceRun.map(([, path]) => path);
        const minimal = applyMinimalTextBlockEdits(
          tx,
          sourceNodes,
          sourcePaths,
          nextRun
        );

        if (minimal !== null) continue;

        const first = sourceRun[0];
        const last = sourceRun.at(-1);

        if (!first || !last) continue;

        const anchor = tx.points.start(first[1]);
        const focus = tx.points.end(last[1]);

        if (anchor && focus) {
          tx.slice.replace(
            ContentSlice.fromJSON({
              content: cloneDeep(nextRun),
              openEnd: 0,
              openStart: 0,
            }),
            { at: { anchor, focus } }
          );
        }
      }

      if (landOptions?.promoteDetachedLane) {
        stageSpeculativeLanePromote(tx, proposeView);
      }

      return changeId;
    });

    if (updateResult.status === 'refused') {
      return mapUpdateRefusal(updateResult.refusal);
    }

    if (updateResult.status === 'unchanged') {
      baselineLockedSourceRuns = null;
      if (landOptions?.promoteDetachedLane) {
        abortSpeculativeLane();
      }
      emit({
        changeId: null,
        draftNodes: EMPTY_DRAFT_NODES,
        status: 'idle',
      });

      return Object.freeze({ status: 'empty' });
    }

    if (firstProjectedLockedRuns) {
      baselineLockedSourceRuns = cloneDeep(firstProjectedLockedRuns);
    }
    if (landOptions?.promoteDetachedLane) {
      speculativeLane = null;
      stream?.reset();
      rawMarkdown = '';
    }
    refreshAnchors();
    emit({
      changeId: updateResult.value,
      draftNodes: EMPTY_DRAFT_NODES,
      status: landOptions?.promoteDetachedLane ? 'idle' : 'reviewing',
    });

    return Object.freeze({ changeId: updateResult.value, status: 'applied' });
  };

  const finalize = (): AIDraftActionResult => {
    if (disposed) {
      return Object.freeze({ status: 'aborted' });
    }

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

        if (removedUrls.length > 0) {
          return Object.freeze({
            refusal: { reason: 'remote-media-denied', urls: removedUrls },
            status: 'refused',
          });
        }

        return Object.freeze({ status: 'empty' });
      }

      const frozenNodes = Object.freeze([...sanitized.nodes]);

      reviseSpeculativeLane(frozenNodes, 'final');
      emit({
        draftNodes: frozenNodes,
        status: 'reviewing',
      });

      return Object.freeze({ status: 'applied' });
    }

    // Suggestion mode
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

      if (removedUrls.length > 0) {
        return Object.freeze({
          refusal: { reason: 'remote-media-denied', urls: removedUrls },
          status: 'refused',
        });
      }

      return Object.freeze({ status: 'empty' });
    }

    const ordered = resolveOrderedTargets(proposeView);

    if (!ordered || ordered.length === 0) {
      return Object.freeze({ status: 'stale' });
    }

    if (hasHiddenEditableTarget(ordered)) {
      return Object.freeze({
        refusal: { reason: 'hidden-content' },
        status: 'refused',
      });
    }

    if (!areAIBlockTargetsContiguous(proposeView, ordered)) {
      return Object.freeze({ status: 'stale' });
    }

    for (const [, path] of ordered) {
      if (isAIPathNonWritable(proposeView, path)) {
        return Object.freeze({
          refusal: { reason: 'block-locked' },
          status: 'refused',
        });
      }
    }

    const currentChangeId = snapshot.changeId;
    const sourceNodes =
      currentChangeId && baselineSourceNodes
        ? baselineSourceNodes
        : projectBlocksForRoot(editor, pinnedRoot, ordered);
    const markdownPlugin = editor.plugin(MarkdownPlugin);
    const serializedSource = markdownPlugin.installed
      ? markdownPlugin.api.serialize({
          document: { children: sourceNodes },
          lossPolicy: 'allow',
        })
      : null;
    const reparsed =
      serializedSource?.ok && markdownPlugin.installed
        ? markdownPlugin.api.parseSlice(serializedSource.data, {
            lossPolicy: 'allow',
          })
        : undefined;
    const roundTrip =
      reparsed?.ok && ElementApi.isElementList(reparsed.slice.content)
        ? reparsed.slice.content
        : null;

    const fitted = suggestionBlocks(editor, proposeView.read, {
      answer: sanitized.nodes,
      roundTrip,
      source: sourceNodes,
    });

    // If rewrite matches the pre-session baseline, withdraw alone (revision-guarded)
    // and never run an empty withdraw+propose pair.
    if (isEqual(sourceNodes, fitted)) {
      if (currentChangeId) {
        const withdrawn = withdrawOwnedChangeGuarded(
          proposeView,
          currentChangeId
        );

        if (withdrawn !== 'applied') {
          return Object.freeze({ status: withdrawn });
        }
      }

      baselineSourceNodes = null;
      emit({
        changeId: null,
        draftNodes: EMPTY_DRAFT_NODES,
        status: 'idle',
      });

      return Object.freeze({ status: 'empty' });
    }

    if (!currentChangeId) {
      baselineSourceNodes = cloneDeep(sourceNodes);
    }

    const previousChange = currentChangeId
      ? editor.plugin(AuthoredPlugin).read.change(currentChangeId)
      : null;

    if (currentChangeId && !previousChange) {
      return Object.freeze({ status: 'stale' });
    }

    const updateResult = proposeView.update.result((tx) => {
      if (previousChange) {
        const withdrawOutcome = tx
          .plugin(AuthoredPlugin)
          .withdraw([previousChange]);

        if (withdrawOutcome.status !== 'applied') {
          throw new EditorRefusalError(
            {
              reason:
                withdrawOutcome.status === 'stale'
                  ? AI_INTERNAL_REFUSAL_STALE
                  : AI_INTERNAL_REFUSAL_WITHDRAW,
            },
            'AI draft withdraw failed.'
          );
        }
      }

      // Re-resolve entries inside the same transaction after withdrawal.
      const targetEntries = resolveOrderedTargetsFromNodes(
        tx.nodes,
        proposeView
      );

      if (!targetEntries || targetEntries.length === 0) {
        throw new EditorRefusalError(
          { reason: AI_INTERNAL_REFUSAL_STALE },
          'AI target blocks missing after withdraw.'
        );
      }

      const first = targetEntries[0];
      const last = targetEntries.at(-1);

      if (!first || !last) {
        throw new EditorRefusalError(
          { reason: AI_INTERNAL_REFUSAL_STALE },
          'AI target range missing after withdraw.'
        );
      }

      const startPoint = tx.points.start(first[1]);
      const endPoint = tx.points.end(last[1]);

      const changeId = tx
        .plugin(AuthoredPlugin)
        .propose(currentChangeId ? { changeId: currentChangeId } : undefined);

      const minimal = applyMinimalTextBlockEdits(
        tx,
        targetEntries.map(([node]) => node),
        targetEntries.map(([, path]) => path),
        fitted
      );

      if (minimal !== null) {
        return changeId;
      }

      if (startPoint && endPoint) {
        tx.slice.replace(
          ContentSlice.fromJSON({
            content: cloneDeep(fitted),
            openEnd: 0,
            openStart: 0,
          }),
          { at: { anchor: startPoint, focus: endPoint } }
        );
      }

      return changeId;
    });

    if (updateResult.status === 'refused') {
      return mapUpdateRefusal(updateResult.refusal);
    }

    if (updateResult.status === 'unchanged') {
      baselineSourceNodes = null;
      emit({
        changeId: null,
        draftNodes: EMPTY_DRAFT_NODES,
        status: 'idle',
      });

      return Object.freeze({ status: 'empty' });
    }

    refreshAnchors();
    emit({
      changeId: updateResult.value,
      draftNodes: EMPTY_DRAFT_NODES,
      status: 'reviewing',
    });

    return Object.freeze({ changeId: updateResult.value, status: 'applied' });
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

    if (applyMode === 'replace') {
      if (!isRevisionCurrent()) {
        return Object.freeze({ status: 'stale' });
      }

      const replaceTargets = resolveOrderedTargets(rootView);

      if (!replaceTargets || replaceTargets.length === 0) {
        return Object.freeze({ status: 'stale' });
      }
      if (hasHiddenEditableTarget(replaceTargets)) {
        return Object.freeze({
          refusal: { reason: 'hidden-content' },
          status: 'refused',
        });
      }
      if (!areAIBlockTargetsContiguous(rootView, replaceTargets)) {
        return Object.freeze({ status: 'stale' });
      }
      if (
        replaceTargets.some(([, path]) => isAIPathNonWritable(rootView, path))
      ) {
        return Object.freeze({
          refusal: { reason: 'block-locked' },
          status: 'refused',
        });
      }
    }

    const anchorEntry = anchorKey
      ? rootView.read.nodes.get(anchorKey, { match: ElementApi.isElement })
      : undefined;

    if (anchorKey && !anchorEntry) {
      return Object.freeze({ status: 'stale' });
    }

    const paragraphPlugin = editor.plugin(BaseParagraphPlugin);
    const paragraphType = paragraphPlugin.installed
      ? paragraphPlugin.schema.type
      : 'p';

    const updateResult = rootView.update.result((tx) => {
      const selectEndOfInserted = (firstPath: Path, count: number) => {
        if (count <= 0) return;

        const lastPath: Path = [
          ...firstPath.slice(0, -1),
          (firstPath.at(-1) ?? 0) + count - 1,
        ];
        const endPoint = tx.points.end(lastPath) ?? tx.points.end(firstPath);

        if (endPoint) {
          tx.selection.set({ anchor: endPoint, focus: endPoint });
        }
      };

      tx.history.newBatch();

      if (applyMode === 'replace') {
        const targets = resolveOrderedTargets(rootView);

        if (targets && targets.length > 0) {
          const first = targets[0];
          const last = targets.at(-1);
          const anchor = first ? tx.points.start(first[1]) : null;
          const focus = last ? tx.points.end(last[1]) : null;

          if (first && anchor && focus) {
            const landed = cloneDeep(
              landAIOutput(editor, tx, sanitized.nodes, {
                block: first[0],
                kind: 'replaced',
              })
            );

            tx.slice.replace(
              ContentSlice.fromJSON({
                content: landed,
                openEnd: 0,
                openStart: 0,
              }),
              { at: { anchor, focus } }
            );
            selectEndOfInserted(first[1], landed.length);
            stageSpeculativeLanePromote(tx, rootView);

            return true;
          }
        }
      }

      if (anchorEntry) {
        const [node, path] = anchorEntry;
        const replaceEmpty =
          node.type === paragraphType &&
          tx.nodes.isEmpty(node) &&
          !hasNonWritableAt(rootView, path);

        if (replaceEmpty) {
          const landed = cloneDeep(
            isListItem(node)
              ? landAIOutput(
                  editor,
                  tx,
                  fillEmptyListItem(sanitized.nodes, node),
                  {
                    block: node,
                    kind: 'replaced',
                  }
                )
              : landAIOutput(editor, tx, sanitized.nodes, {
                  kind: 'line',
                  line: anchorEntry,
                })
          );

          tx.nodes.replace(landed, { at: path });
          selectEndOfInserted(path, landed.length);
          stageSpeculativeLanePromote(tx, rootView);

          return true;
        }

        const landed = cloneDeep(
          landAIOutput(editor, tx, sanitized.nodes, {
            block: node,
            kind: 'kept',
          })
        );
        const insertAt = PathApi.next(path);

        tx.nodes.insert(landed, { at: insertAt });
        selectEndOfInserted(insertAt, landed.length);
        stageSpeculativeLanePromote(tx, rootView);

        return true;
      }

      const insertAt: Path = [rootView.read.children().length];

      tx.nodes.insert(cloneDeep(sanitized.nodes), { at: insertAt });
      selectEndOfInserted(insertAt, sanitized.nodes.length);
      stageSpeculativeLanePromote(tx, rootView);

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

    speculativeLane = null;
    stream?.reset();
    rawMarkdown = '';
    emit({
      draftNodes: EMPTY_DRAFT_NODES,
      status: 'idle',
    });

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

      if (!isRevisionCurrent()) {
        return Object.freeze({ status: 'stale' });
      }

      const sanitized = sanitizeDraftOutput(snapshot.draftNodes);

      if (sanitized.nodes.length === 0) {
        return Object.freeze({ status: 'empty' });
      }

      const ordered = resolveOrderedTargets(proposeView);

      if (!ordered || ordered.length === 0) {
        return Object.freeze({ status: 'stale' });
      }

      if (hasHiddenEditableTarget(ordered)) {
        return Object.freeze({
          refusal: { reason: 'hidden-content' },
          status: 'refused',
        });
      }

      if (!areAIBlockTargetsContiguous(proposeView, ordered)) {
        return Object.freeze({ status: 'stale' });
      }

      for (const [, path] of ordered) {
        if (isAIPathNonWritable(proposeView, path)) {
          return Object.freeze({
            refusal: { reason: 'block-locked' },
            status: 'refused',
          });
        }
      }

      const sourceNodes = projectBlocksForRoot(editor, pinnedRoot, ordered);
      const markdownPlugin = editor.plugin(MarkdownPlugin);
      const serializedSource = markdownPlugin.installed
        ? markdownPlugin.api.serialize({
            document: { children: sourceNodes },
            lossPolicy: 'allow',
          })
        : null;
      const reparsed =
        serializedSource?.ok && markdownPlugin.installed
          ? markdownPlugin.api.parseSlice(serializedSource.data, {
              lossPolicy: 'allow',
            })
          : undefined;
      const roundTrip =
        reparsed?.ok && ElementApi.isElementList(reparsed.slice.content)
          ? reparsed.slice.content
          : null;

      const fitted = suggestionBlocks(editor, proposeView.read, {
        answer: sanitized.nodes,
        roundTrip,
        source: sourceNodes,
      });

      if (isEqual(sourceNodes, fitted)) {
        abortSpeculativeLane();
        stream?.reset();
        rawMarkdown = '';
        emit({
          changeId: null,
          draftNodes: EMPTY_DRAFT_NODES,
          status: 'idle',
        });

        return Object.freeze({ status: 'empty' });
      }

      const updateResult = proposeView.update.result((tx) => {
        const targetEntries = resolveOrderedTargetsFromNodes(
          tx.nodes,
          proposeView
        );

        if (!targetEntries || targetEntries.length === 0) {
          throw new EditorRefusalError(
            { reason: AI_INTERNAL_REFUSAL_STALE },
            'AI target blocks missing during suggestion promotion.'
          );
        }

        const first = targetEntries[0];
        const last = targetEntries.at(-1);

        if (!first || !last) {
          throw new EditorRefusalError(
            { reason: AI_INTERNAL_REFUSAL_STALE },
            'AI target range missing during suggestion promotion.'
          );
        }

        const startPoint = tx.points.start(first[1]);
        const endPoint = tx.points.end(last[1]);
        const changeId = tx.plugin(AuthoredPlugin).propose();

        const minimal = applyMinimalTextBlockEdits(
          tx,
          targetEntries.map(([node]) => node),
          targetEntries.map(([, path]) => path),
          fitted
        );

        if (minimal === null && startPoint && endPoint) {
          tx.slice.replace(
            ContentSlice.fromJSON({
              content: cloneDeep(fitted),
              openEnd: 0,
              openStart: 0,
            }),
            { at: { anchor: startPoint, focus: endPoint } }
          );
        }

        stageSpeculativeLanePromote(tx, proposeView);

        return changeId;
      });

      if (updateResult.status === 'refused') {
        return mapUpdateRefusal(updateResult.refusal);
      }

      if (updateResult.status === 'unchanged') {
        abortSpeculativeLane();
        stream?.reset();
        rawMarkdown = '';
        emit({
          changeId: null,
          draftNodes: EMPTY_DRAFT_NODES,
          status: 'idle',
        });

        return Object.freeze({ status: 'empty' });
      }

      speculativeLane = null;
      stream?.reset();
      rawMarkdown = '';
      refreshAnchors();
      emit({
        changeId: updateResult.value,
        draftNodes: EMPTY_DRAFT_NODES,
        status: 'idle',
      });

      return Object.freeze({ changeId: updateResult.value, status: 'applied' });
    }

    const sanitized = sanitizeDraftOutput(snapshot.draftNodes);

    if (sanitized.nodes.length === 0) {
      return Object.freeze({ status: 'empty' });
    }

    const anchorEntry = anchorKey
      ? proposeView.read.nodes.get(anchorKey, { match: ElementApi.isElement })
      : undefined;

    if (anchorKey && !anchorEntry) {
      return Object.freeze({ status: 'stale' });
    }

    const paragraphPlugin = editor.plugin(BaseParagraphPlugin);
    const paragraphType = paragraphPlugin.installed
      ? paragraphPlugin.schema.type
      : 'p';

    const updateResult = proposeView.update.result((tx) => {
      const changeId = tx.plugin(AuthoredPlugin).propose();

      if (anchorEntry) {
        const [node, path] = anchorEntry;
        const replaceEmpty =
          node.type === paragraphType &&
          tx.nodes.isEmpty(node) &&
          !hasNonWritableAt(proposeView, path);

        if (replaceEmpty) {
          const landed = cloneDeep(
            isListItem(node)
              ? landAIOutput(
                  editor,
                  tx,
                  fillEmptyListItem(sanitized.nodes, node),
                  {
                    block: node,
                    kind: 'replaced',
                  }
                )
              : landAIOutput(editor, tx, sanitized.nodes, {
                  kind: 'line',
                  line: anchorEntry,
                })
          );

          tx.nodes.replace(landed, { at: path });
          stageSpeculativeLanePromote(tx, proposeView);

          return changeId;
        }

        const landed = cloneDeep(
          landAIOutput(editor, tx, sanitized.nodes, {
            block: node,
            kind: 'kept',
          })
        );

        tx.nodes.insert(landed, { at: PathApi.next(path) });
        stageSpeculativeLanePromote(tx, proposeView);

        return changeId;
      }

      const insertAt: Path = [proposeView.read.children().length];

      tx.nodes.insert(cloneDeep(sanitized.nodes), { at: insertAt });
      stageSpeculativeLanePromote(tx, proposeView);

      return changeId;
    });

    if (updateResult.status === 'refused') {
      return mapUpdateRefusal(updateResult.refusal);
    }

    if (updateResult.status === 'unchanged') {
      return Object.freeze({ status: 'empty' });
    }

    speculativeLane = null;
    stream?.reset();
    rawMarkdown = '';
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

    if (
      !cellEntry ||
      !isPathVisible(proposeView, filter, cellEntry[1], pinnedRoot)
    ) {
      return Object.freeze({ status: 'stale' });
    }

    if (
      hasHiddenDescendant(
        currentFilter(proposeView),
        cellEntry[0],
        cellEntry[1],
        pinnedRoot,
        editor.read.value().roots
      )
    ) {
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

    const firstExisting = cellEntry[0].children.find((item): item is Element =>
      ElementApi.isElement(item)
    );
    const landed = landAIOutput(editor, proposeView.read, sanitized.nodes, {
      block: firstExisting,
      kind: 'replaced',
    });

    const currentChangeId = snapshot.changeId;
    const updateResult = proposeView.update.result((tx) => {
      const changeId = tx
        .plugin(AuthoredPlugin)
        .propose(currentChangeId ? { changeId: currentChangeId } : undefined);

      tx.nodes.replaceChildren(cloneDeep(landed), { at: cellKey });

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

    const result = authored.update.decide({
      action,
      changes: [pending],
    });

    if (!result || result.status !== 'applied') {
      return Object.freeze({
        refusal: result,
        status: result?.status === 'stale' ? 'stale' : 'refused',
      });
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

    const appendBlockTexts = (
      node: Element,
      blockPath: Path,
      clipStart?: Readonly<{ offset: number; path: Path }>,
      clipEnd?: Readonly<{ offset: number; path: Path }>
    ) => {
      const pruned = pruneHiddenDescendants(
        currentFilter(rootView),
        node,
        blockPath,
        pinnedRoot
      );

      if (!pruned) return;

      let addedAny = false;

      for (const [textNode, relPath] of NodeApi.texts(node)) {
        const leafPath = [...blockPath, ...relPath];

        if (!isPathVisible(rootView, filter, leafPath, pinnedRoot)) continue;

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
      let entry: readonly [Element, Path] | undefined;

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

      if (entry && isPathVisible(rootView, filter, entry[1], pinnedRoot)) {
        const startPath = entry[1];
        const parentPath = startPath.slice(0, -1);
        const startIndex = startPath.at(-1) ?? 0;
        const parentEntry =
          parentPath.length === 0
            ? null
            : rootView.read.nodes.get(parentPath, {
                match: ElementApi.isElement,
              });
        const siblings = parentEntry
          ? parentEntry[0].children
          : rootView.read.children();

        for (let index = startIndex; index < siblings.length; index += 1) {
          const sibling = siblings[index];

          if (!ElementApi.isElement(sibling)) continue;

          const siblingPath = [...parentPath, index];

          if (!isPathVisible(rootView, filter, siblingPath, pinnedRoot)) {
            continue;
          }

          appendBlockTexts(sibling, siblingPath);
        }
      }
    } else if (selectionAnchor) {
      const liveRange = selectionAnchor.resolve(rootView);

      if (!liveRange || RangeApi.isCollapsed(liveRange)) return null;

      const [clipStart, clipEnd] = RangeApi.edges(liveRange);
      const blocks = [...rootView.read.nodes.blocks({ at: liveRange })];

      for (const [node, path] of blocks) {
        if (!isPathVisible(rootView, filter, path, pinnedRoot)) continue;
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

    if (!isRangeVisible(rootView, filter, candidateRange, pinnedRoot)) {
      return null;
    }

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
