import {
  chainAt,
  type Editor,
  elementOf,
  type ElementNode,
  hasPlugin,
  insertBlocks,
  isCollapsed,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  openSpeculativeLane,
  point,
  type Point,
  replace,
  select,
  sliceOf,
  type Slice,
  span,
  type Span,
  type SpeculativeLane,
  type Transaction,
} from '../../core';
import type { MarkdownStream } from '../../markdown';
import {
  getParagraphType,
  hasNonWritableAt,
  isListItem,
  isLockRefusalRecord,
  projectBlocksProposed,
  projectSingleBlockProposed,
} from './aiDraftRuntime.internal';
import { fillEmptyListItem, landAIOutput } from './aiOutputLanding.internal';
import type { AIVisibilityLens } from './aiPolicy.internal';
import {
  blockAtPath,
  cloneJsonValue,
  collectTextLeavesWithPositions,
  type IndexPath as Path,
  isInlineElement,
  isVoidElement,
  normalizeRoot,
  pathCompare,
  pathOfBlock,
  plainTextOfNode,
  topLevelBlocks,
} from './aiTree.internal';
import type { AILockedBlockRef } from './contracts/selection-context';
import type { resolvePartialBlockSelection } from './lockedContext.internal';

export type RootKey = string;
export type Value = readonly ElementNode[];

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
  findCommentRange: (match: AIDraftCommentMatch) => Span | null;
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

export interface AIDraftMutableState {
  baselineLockedSourceRuns: ElementNode[][] | null;
  baselineSourceNodes: ElementNode[] | null;
  disposed: boolean;
  hasTableCellEdits: boolean;
  rawMarkdown: string;
}

export type AIDraftRangeAnchor = Readonly<{
  release: () => void;
  resolve: () => Span | null;
}>;

export const createDraftRangeAnchor = (
  editor: Editor,
  initial: Span
): AIDraftRangeAnchor => {
  let current: Span | null = initial;
  const unsub = editor.subscribe((receipt) => {
    if (!current) return;
    const mapped = receipt.map(current);
    const next = mapped.pieces[0] ?? null;
    if (!next || isCollapsed(next)) {
      current = null;
    } else {
      current = next;
    }
  });
  return {
    release: () => {
      unsub();
      current = null;
    },
    resolve: () => current,
  };
};

export type AIDraftSpeculativeLane = SpeculativeLane<
  readonly NodeJSON[],
  Readonly<{ authorId: string; kind: 'ai-draft'; mode: AIDraftMode }>
>;

export const openDetachedDraftSpeculativeLane = (
  editor: Editor,
  targetNodeKeys: readonly NodeKey[],
  pinnedRoot: RootKey | undefined,
  authorId: string,
  mode: AIDraftMode
): AIDraftSpeculativeLane | null => {
  if (mode !== 'detached') return null;

  const blocks = targetNodeKeys
    .map((key) => elementOf(editor, key))
    .filter((b): b is NonNullable<typeof b> => b !== null)
    .toSorted((a, b) => a.at - b.at);

  const first = blocks[0];
  const last = blocks.at(-1);
  if (!first || !last) return null;

  const root = normalizeRoot(pinnedRoot) ?? first.root;
  try {
    return openSpeculativeLane<
      readonly NodeJSON[],
      Readonly<{ authorId: string; kind: 'ai-draft'; mode: AIDraftMode }>
    >(editor, {
      at: span(first.at, last.end + 1, root),
      meta: Object.freeze({ authorId, kind: 'ai-draft', mode }),
      onEdit: 'move',
      tail: [],
    });
  } catch {
    return null;
  }
};

export interface AIDraftSessionCtx {
  readonly abortSpeculativeLane: () => void;
  readonly anchorKey: NodeKey | null;
  readonly authorId: string;
  readonly baselinePartialBlock: ElementNode | null;
  readonly baselinePartialOffsets: Readonly<{
    end: number;
    start: number;
  }> | null;
  readonly confinedEditor: Editor | null;
  readonly editor: Editor;
  readonly emit: (patch: Partial<AIDraftSnapshot>) => AIDraftSnapshot;
  readonly expectedLockedRefs: readonly string[];
  readonly getSnapshot: () => AIDraftSnapshot;
  readonly getStream: () => MarkdownStream | null;
  readonly hasHiddenEditableTarget: (
    entries: ReadonlyArray<readonly [ElementNode, Path]>
  ) => boolean;
  readonly isCellAnchorCurrent: (cellKey: NodeKey) => boolean;
  readonly isRevisionCurrent: () => boolean;
  readonly isTargetAnchorCurrent: () => boolean;
  readonly lockedBlockKeys: ReadonlyMap<string, NodeKey>;
  readonly mode: AIDraftMode;
  readonly options: AIDraftSessionOptions;
  readonly partialRangeAnchor: AIDraftRangeAnchor | null;
  readonly partialSelection: ReturnType<typeof resolvePartialBlockSelection>;
  readonly pinnedRoot: RootKey | undefined;
  readonly refreshAnchors: (
    refreshOptions?: Readonly<{
      onlyCellKey?: NodeKey;
      refreshTargetAnchor?: boolean;
    }>
  ) => void;
  readonly resetDetachedBuffers: () => void;
  readonly resolveOrderedTargets: (
    host?: Editor | Transaction
  ) => Array<readonly [ElementNode, Path]> | null;
  readonly reviseSpeculativeLane: (
    nodes: Value,
    phase: 'final' | 'streaming'
  ) => void;
  readonly sanitizeDraftOutput: (
    rawNodes: readonly NodeJSON[]
  ) => Readonly<{ nodes: Value; removedUrls: readonly string[] }>;
  readonly selectionAnchor: AIDraftRangeAnchor | null;
  readonly selectionContainsHiddenBlocks: boolean;
  readonly state: AIDraftMutableState;
  readonly tableCellAllowlist: ReadonlyMap<string, NodeKey>;
  readonly targetNodeKeys: readonly NodeKey[];
  readonly validateEditableTargets: (
    view: Editor
  ) =>
    | Readonly<{ entries: Array<readonly [ElementNode, Path]>; ok: true }>
    | Readonly<{ ok: false; result: AIDraftActionResult }>;
  readonly withdrawOwnedChangeGuarded: (
    currentChangeId: string
  ) => 'applied' | 'refused' | 'stale';
}

export const EMPTY_DRAFT_NODES: Value = Object.freeze([]);

export const AI_INTERNAL_REFUSAL_STALE = 'ai-session-internal-stale';
export const AI_INTERNAL_REFUSAL_HIDDEN = 'ai-session-internal-hidden';
export const AI_INTERNAL_REFUSAL_LOCKED = 'ai-session-internal-locked';
const AI_INTERNAL_REFUSAL_WITHDRAW = 'ai-session-internal-withdraw';

export type SessionBlockAnchor = Readonly<{
  key: NodeKey;
  parentKey: NodeKey | null;
  revision: string;
}>;

const readRefusalReason = (record: unknown): string | null => {
  if (!record || typeof record !== 'object') return null;
  const r = record as { code?: unknown; reason?: unknown };
  if (typeof r.reason === 'string') return r.reason;
  if (typeof r.code === 'string') return r.code;
  return null;
};

export const mapUpdateRefusal = (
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

export const stripMarkdownSyntax = (input: string): string =>
  input
    .replaceAll(/<\/?[a-zA-Z][\w-]*(?:\s+[^>]*)?\/?>/g, '')
    .replaceAll(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replaceAll(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replaceAll(/^\s{0,3}(?:---+|\*\*\*+|___+)\s*$/gm, '')
    .replaceAll(/^\s{0,3}(?:#{1,6}\s+|>\s+|[-*+]\s+|\d+\.\s+)/gm, '')
    .replaceAll(/(\*\*|__|~~|`)/g, '')
    .replaceAll(/(^|[^\w])\*([^*]+)\*(?=[^\w]|$)/g, '$1$2')
    .replaceAll(/(^|[^\w])_([^_]+)_(?=[^\w]|$)/g, '$1$2');

export const normalizeWithIndexMap = (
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

export const projectBlocksForRoot = (
  editor: Editor,
  root: RootKey | undefined,
  entries: ReadonlyArray<readonly [ElementNode, Path]>
): ElementNode[] => {
  if (!hasPlugin(editor, 'authored')) {
    return entries.map(([node]) => node);
  }

  return projectBlocksProposed(editor, root, entries);
};

export const projectSingleBlock = (
  editor: Editor,
  block: ElementNode
): ElementNode => {
  if (!hasPlugin(editor, 'authored')) return block;

  return projectSingleBlockProposed(block);
};

export const isInlineBearingBlock = (
  view: Editor,
  node: ElementNode
): boolean =>
  !isVoidElement(view.state, node) &&
  !isInlineElement(view.state, node) &&
  node.children.length > 0 &&
  node.children.every(
    (child) => isTextNode(child) || isInlineElement(view.state, child)
  );

export const buildPartialReplacementSlice = (
  view: Editor,
  nodes: readonly ElementNode[]
): Slice => {
  const first = nodes[0];
  const last = nodes.at(-1);
  const openStart = first && isInlineBearingBlock(view, first) ? 1 : 0;
  const openEnd = last && isInlineBearingBlock(view, last) ? 1 : 0;

  return sliceOf(cloneJsonValue(nodes), openStart, openEnd);
};

export const resolveBlockTextPoint = (
  tx: Transaction,
  blockKey: NodeKey,
  targetOffset: number
): Point | null => {
  const blk = elementOf(tx, blockKey);
  if (!blk) return null;
  const leaves = collectTextLeavesWithPositions(tx.state, blk);
  if (leaves.length === 0) return point(blk.start, blk.root);

  const clamped = Math.max(0, targetOffset);
  for (const leaf of leaves) {
    if (clamped >= leaf.start && clamped <= leaf.end) {
      return point(leaf.pos + (clamped - leaf.start), blk.root);
    }
  }
  const last = leaves.at(-1);
  return last
    ? point(last.pos + (last.end - last.start), blk.root)
    : point(blk.end, blk.root);
};

const BLANK_DRAFT_TEXT_RE = /^[\s\u00A0\u200B\uFEFF]*$/;
const TRAILING_LINE_BREAK_RE = /[\r\n]+$/;

export const toElementValue = (nodes: readonly NodeJSON[]): Value =>
  nodes.filter((node): node is ElementNode => isElementNode(node));

export const trimTrailingEmptyParagraphs = (
  editor: Editor,
  nodes: Value
): Value => {
  if (nodes.length === 0) return nodes;

  const paragraphType = getParagraphType(editor);

  const isPlainParagraph = (node: ElementNode): boolean =>
    node.type === paragraphType &&
    !isListItem(node) &&
    !isVoidElement(editor.state, node);

  const isBlankPlainParagraph = (node: ElementNode): boolean =>
    isPlainParagraph(node) &&
    node.children.every(
      (child) => isTextNode(child) && BLANK_DRAFT_TEXT_RE.test(child.text)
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

    if (!child || !isTextNode(child)) break;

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

export const readNodeAnchor = (
  view: Editor,
  key: NodeKey
): SessionBlockAnchor | null => {
  const blk = elementOf(view, key);
  if (!blk) return null;

  const revision = JSON.stringify(blk.node);
  const ancestors = chainAt(view, point(blk.at, blk.root));
  const parentKey = ancestors.at(-1)?.key ?? null;

  return { key, parentKey, revision };
};

export const captureTargetAnchor = (
  view: Editor,
  targetNodeKeys: readonly NodeKey[]
): SessionBlockAnchor[] | null => {
  if (targetNodeKeys.length === 0) return null;

  const entries: Array<readonly [ElementNode, Path, NodeKey]> = [];

  for (const key of targetNodeKeys) {
    const blk = elementOf(view, key);
    if (!blk) return null;
    entries.push([blk.node, pathOfBlock(view, blk), key]);
  }
  entries.sort(([, left], [, right]) => pathCompare(left, right));

  const anchors: SessionBlockAnchor[] = [];

  for (const entry of entries) {
    const anchor = readNodeAnchor(view, entry[2]);
    if (!anchor) return null;
    anchors.push(anchor);
  }

  return anchors;
};

export const insertAtAnchorInTx = (
  editor: Editor,
  tx: Transaction,
  sanitizedNodes: readonly ElementNode[],
  anchorEntry: readonly [ElementNode, Path] | undefined,
  selectInserted: boolean,
  root?: string
): void => {
  const normalizedRoot = normalizeRoot(root);
  const paragraphType = getParagraphType(editor);
  const selectInsertedRange = (firstPath: Path, count: number) => {
    if (!selectInserted || count <= 0) return;

    const lastPath: Path = [
      ...firstPath.slice(0, -1),
      (firstPath.at(-1) ?? 0) + count - 1,
    ];
    const firstBlk = blockAtPath(tx, firstPath, normalizedRoot);
    const lastBlk = blockAtPath(tx, lastPath, normalizedRoot) ?? firstBlk;

    if (firstBlk && lastBlk) {
      select(tx, span(firstBlk.start, lastBlk.end, firstBlk.root));
    }
  };

  if (anchorEntry) {
    const [node, path] = anchorEntry;
    const anchorBlk = blockAtPath(tx, path, normalizedRoot);
    if (anchorBlk) {
      const replaceEmpty =
        node.type === paragraphType &&
        plainTextOfNode(node).length === 0 &&
        !hasNonWritableAt(editor, anchorBlk.key);

      if (replaceEmpty) {
        const landed = cloneJsonValue(
          isListItem(node)
            ? landAIOutput(
                editor,
                tx,
                fillEmptyListItem(sanitizedNodes, node),
                {
                  block: node,
                  kind: 'replaced',
                }
              )
            : landAIOutput(editor, tx, sanitizedNodes, {
                kind: 'line',
                line: anchorEntry,
              })
        );

        replace(tx, anchorBlk.at, anchorBlk.end + 1, anchorBlk.root, landed);
        selectInsertedRange(path, landed.length);
        return;
      }

      const landed = cloneJsonValue(
        landAIOutput(editor, tx, sanitizedNodes, {
          block: node,
          kind: 'kept',
        })
      );
      const insertPath: Path = [...path.slice(0, -1), (path.at(-1) ?? 0) + 1];
      insertBlocks(tx, landed, anchorBlk.key, 'after');
      selectInsertedRange(insertPath, landed.length);
      return;
    }
  }

  const tops = topLevelBlocks(tx, normalizedRoot);
  const insertAtPath: Path = [tops.length];
  const size = tx.state.doc.size(normalizedRoot);
  replace(tx, size, size, normalizedRoot, cloneJsonValue(sanitizedNodes));
  selectInsertedRange(insertAtPath, sanitizedNodes.length);
};
