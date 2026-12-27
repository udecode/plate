import {
  childrenGet,
  cloneValue,
  type ContentSlice,
  contentSliceFromJSON,
  type Descendant,
  type Editor,
  type ElementNode,
  hasPlugin,
  isElementNode,
  isTextNode,
  type NodeKey,
  nodesGet,
  nodesInsert,
  nodesIsEmpty,
  nodesReplace,
  nodeTexts,
  openSpeculativeLane,
  type Path,
  pathCompare,
  pathNext,
  pathParent,
  type Point,
  pointsEnd,
  pointsStart,
  type Range,
  selectionSet,
  type SpeculativeLane,
  type SpeculativeLaneAnchor as SpeculativeAnchorInput,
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

export interface AIDraftMutableState {
  baselineLockedSourceRuns: ElementNode[][] | null;
  baselineSourceNodes: ElementNode[] | null;
  disposed: boolean;
  hasTableCellEdits: boolean;
  rawMarkdown: string;
}

export type AIDraftRangeAnchor = Readonly<{
  release: () => void;
  resolve: (view?: Editor) => Range | null;
}>;

export type AIDraftSpeculativeLane = SpeculativeLane<
  readonly Descendant[],
  Readonly<{ authorId: string; kind: 'ai-draft'; mode: AIDraftMode }>
>;

export const openDetachedDraftSpeculativeLane = (
  rootView: Editor,
  targetNodeKeys: readonly NodeKey[],
  pinnedRoot: RootKey | undefined,
  authorId: string,
  mode: AIDraftMode
): AIDraftSpeculativeLane | null => {
  if (mode !== 'detached') return null;

  const targetEntries: Array<readonly [ElementNode, Path]> = [];

  for (const key of targetNodeKeys) {
    const entry = nodesGet(rootView, key, {
      match: isElementNode,
    });

    if (entry && isElementNode(entry[0])) {
      targetEntries.push([entry[0], entry[1]]);
    }
  }
  targetEntries.sort(([, left], [, right]) => pathCompare(left, right));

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

export interface AIDraftSessionCtx {
  readonly abortSpeculativeLane: () => void;
  readonly anchorKey: NodeKey | null;
  readonly authorId: string;
  readonly baselinePartialBlock: ElementNode | null;
  readonly baselinePartialRelRange: Readonly<{
    anchorOffset: number;
    anchorRelPath: Path;
    focusOffset: number;
    focusRelPath: Path;
  }> | null;
  readonly confinedEditor: Editor | null;
  readonly editor: Editor;
  readonly emit: (patch: Partial<AIDraftSnapshot>) => AIDraftSnapshot;
  readonly expectedLockedRefs: readonly string[];
  readonly getProposeView: () => Editor | null;
  readonly getRootView: () => Editor;
  readonly getSnapshot: () => AIDraftSnapshot;
  readonly getStream: () => MarkdownStream | null;
  readonly hasHiddenEditableTarget: (
    entries: ReadonlyArray<readonly [ElementNode, Path]>
  ) => boolean;
  readonly isCellAnchorCurrent: (cellKey: NodeKey) => boolean;
  readonly isRevisionCurrent: () => boolean;
  readonly isTargetAnchorCurrent: (view?: Editor) => boolean;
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
    view: Editor
  ) => Array<readonly [ElementNode, Path]> | null;
  readonly resolveOrderedTargetsFromNodes: (
    host: Editor | Transaction
  ) => Array<readonly [ElementNode, Path]> | null;
  readonly reviseSpeculativeLane: (
    nodes: Value,
    phase: 'final' | 'streaming'
  ) => void;
  readonly runProposeUpdate: <T>(
    proposeView: Editor,
    fn: (tx: Transaction) => T
  ) =>
    | Readonly<{ commit?: unknown; status: 'committed'; value: T }>
    | Readonly<{ refusal?: unknown; status: 'refused' }>
    | Readonly<{ status: 'unchanged' }>;
  readonly runWithOptionalLanePromote: (
    tx: Transaction,
    targetView: Editor,
    performMutation: (activeTx: Transaction) => void
  ) => void;
  readonly sanitizeDraftOutput: (
    rawNodes: readonly Descendant[]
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
    proposeView: Editor,
    currentChangeId: string
  ) => 'applied' | 'refused' | 'stale';
}

export const EMPTY_DRAFT_NODES: Value = Object.freeze([]);

export const AI_INTERNAL_REFUSAL_STALE = 'ai-session-internal-stale';
export const AI_INTERNAL_REFUSAL_HIDDEN = 'ai-session-internal-hidden';
export const AI_INTERNAL_REFUSAL_LOCKED = 'ai-session-internal-locked';
export const AI_INTERNAL_REFUSAL_WITHDRAW = 'ai-session-internal-withdraw';

export type SessionBlockAnchor = Readonly<{
  key: NodeKey;
  parentKey: NodeKey | null;
  revision: string;
}>;

const readRefusalReason = (record: unknown): string | null =>
  record &&
  typeof record === 'object' &&
  typeof (record as { reason?: unknown }).reason === 'string'
    ? (record as { reason: string }).reason
    : null;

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
  !view.state.schema.isVoid(node) &&
  !view.state.schema.isInline(node) &&
  node.children.length > 0 &&
  node.children.every(
    (child) => isTextNode(child) || view.state.schema.isInline(child)
  );

export const buildPartialReplacementSlice = (
  view: Editor,
  nodes: readonly ElementNode[]
): ContentSlice => {
  const first = nodes[0];
  const last = nodes.at(-1);
  const openStart = first && isInlineBearingBlock(view, first) ? 1 : 0;
  const openEnd = last && isInlineBearingBlock(view, last) ? 1 : 0;

  return contentSliceFromJSON({
    content: cloneValue(nodes),
    openEnd,
    openStart,
  });
};

export const resolveBlockTextPoint = (
  view: Editor,
  tx: Transaction,
  block: ElementNode,
  blockPath: Path,
  targetOffset: number
): Point | null => {
  const textEntries = [...nodeTexts(block)];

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
          nextPath.length > 0 ? nodesGet(tx, pathParent(nextPath)) : undefined;
        const parentIsVoid =
          parentEntry &&
          isElementNode(parentEntry[0]) &&
          view.state.schema.isVoid(parentEntry[0]);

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

export const extractTextMarks = (
  node: Readonly<{ text: string }> & Record<string, unknown>
): Record<string, unknown> => {
  const { text: _text, ...marks } = node;

  return marks;
};

const BLANK_DRAFT_TEXT_RE = /^[\s\u00A0\u200B\uFEFF]*$/;
const TRAILING_LINE_BREAK_RE = /[\r\n]+$/;

export const toElementValue = (nodes: readonly Descendant[]): Value =>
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
    !editor.state.schema.isVoid(node);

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
  const entry = nodesGet(view, key, { match: isElementNode });

  if (!entry) return null;

  const [node, path] = entry;
  const revision = JSON.stringify(node);
  const parentEntry =
    path.length > 1
      ? nodesGet(view, pathParent(path), {
          match: isElementNode,
        })
      : undefined;
  const parentKey = parentEntry ? (view.key(parentEntry[0]) ?? null) : null;

  return { key, parentKey, revision };
};

export const captureTargetAnchor = (
  view: Editor,
  targetNodeKeys: readonly NodeKey[]
): SessionBlockAnchor[] | null => {
  if (targetNodeKeys.length === 0) return null;

  const entries: Array<readonly [ElementNode, Path, NodeKey]> = [];

  for (const key of targetNodeKeys) {
    const entry = nodesGet(view, key, { match: isElementNode });

    if (!entry || !isElementNode(entry[0])) return null;
    entries.push([entry[0], entry[1], key]);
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
    const startPoint = pointsStart(tx, firstPath);
    const endPoint = pointsEnd(tx, lastPath) ?? pointsEnd(tx, firstPath);

    if (startPoint && endPoint) {
      selectionSet(tx, { anchor: startPoint, focus: endPoint });
    } else if (endPoint) {
      selectionSet(tx, { anchor: endPoint, focus: endPoint });
    }
  };

  if (anchorEntry) {
    const [node, path] = anchorEntry;
    const replaceEmpty =
      node.type === paragraphType &&
      nodesIsEmpty(view, node) &&
      !hasNonWritableAt(view, path);

    if (replaceEmpty) {
      const landed = cloneValue(
        isListItem(node)
          ? landAIOutput(editor, tx, fillEmptyListItem(sanitizedNodes, node), {
              block: node,
              kind: 'replaced',
            })
          : landAIOutput(editor, tx, sanitizedNodes, {
              kind: 'line',
              line: anchorEntry,
            })
      );

      nodesReplace(tx, landed, { at: path });
      selectInsertedRange(path, landed.length);

      return;
    }

    const landed = cloneValue(
      landAIOutput(editor, tx, sanitizedNodes, {
        block: node,
        kind: 'kept',
      })
    );
    const insertAt = pathNext(path);

    nodesInsert(tx, landed, { at: insertAt });
    selectInsertedRange(insertAt, landed.length);

    return;
  }

  const insertAt: Path = [childrenGet(view).length];

  nodesInsert(tx, cloneValue(sanitizedNodes), { at: insertAt });
  selectInsertedRange(insertAt, sanitizedNodes.length);
};
