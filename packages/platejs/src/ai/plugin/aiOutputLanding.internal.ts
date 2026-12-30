import {
  deleteRange,
  type Editor,
  type ElementNode,
  insertText,
  isElementNode,
  isTextNode,
  type NodeJSON,
  span,
  type TextNode,
  type Transaction,
  widthOf,
} from '../../core';
import {
  getHeadingType,
  isListItem,
  landListContent,
  type ListLanding,
  type NodeReader,
} from './aiDraftListLanding.internal';
import {
  blockAtPath,
  type IndexPath as Path,
  normalizeRoot,
  sameJsonValue,
} from './aiTree.internal';

export type TokenDiffChunk = {
  items: string[];
  kind: 'delete' | 'equal' | 'insert';
};

export const diffTokenSequences = (
  before: readonly string[],
  after: readonly string[],
  maxCells: number
): Readonly<{ chunks: TokenDiffChunk[]; truncated: boolean }> => {
  const chunks: TokenDiffChunk[] = [];
  const append = (kind: TokenDiffChunk['kind'], item: string) => {
    const previous = chunks.at(-1);

    if (previous?.kind === kind) previous.items.push(item);
    else chunks.push({ items: [item], kind });
  };

  let prefixLen = 0;

  while (
    prefixLen < before.length &&
    prefixLen < after.length &&
    before[prefixLen] === after[prefixLen]
  ) {
    prefixLen += 1;
  }

  let beforeEnd = before.length;
  let afterEnd = after.length;

  while (
    beforeEnd > prefixLen &&
    afterEnd > prefixLen &&
    before[beforeEnd - 1] === after[afterEnd - 1]
  ) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }

  for (const item of before.slice(0, prefixLen)) append('equal', item);

  const midBefore = before.slice(prefixLen, beforeEnd);
  const midAfter = after.slice(prefixLen, afterEnd);
  let truncated = false;

  const isSubsequence = (
    source: readonly string[],
    target: readonly string[]
  ): boolean => {
    let sourceIndex = 0;

    for (const item of target) {
      if (source[sourceIndex] === item) sourceIndex += 1;
    }

    return sourceIndex === source.length;
  };

  if (midBefore.length === 0) {
    for (const item of midAfter) append('insert', item);
  } else if (midAfter.length === 0) {
    for (const item of midBefore) append('delete', item);
  } else if (isSubsequence(midBefore, midAfter)) {
    let beforeIndex = 0;

    for (const item of midAfter) {
      if (midBefore[beforeIndex] === item) {
        append('equal', item);
        beforeIndex += 1;
      } else {
        append('insert', item);
      }
    }
  } else if (isSubsequence(midAfter, midBefore)) {
    let afterIndex = 0;

    for (const item of midBefore) {
      if (midAfter[afterIndex] === item) {
        append('equal', item);
        afterIndex += 1;
      } else {
        append('delete', item);
      }
    }
  } else if ((midBefore.length + 1) * (midAfter.length + 1) > maxCells) {
    truncated = true;
    for (const item of midBefore) append('delete', item);
    for (const item of midAfter) append('insert', item);
  } else {
    const rows = midBefore.length + 1;
    const cols = midAfter.length + 1;
    const lengths = new Uint32Array(rows * cols);

    for (let i = midBefore.length - 1; i >= 0; i -= 1) {
      const b = midBefore[i];

      for (let j = midAfter.length - 1; j >= 0; j -= 1) {
        lengths[i * cols + j] =
          b === midAfter[j]
            ? (lengths[(i + 1) * cols + j + 1] ?? 0) + 1
            : Math.max(
                lengths[(i + 1) * cols + j] ?? 0,
                lengths[i * cols + j + 1] ?? 0
              );
      }
    }

    let i = 0;
    let j = 0;

    while (i < midBefore.length || j < midAfter.length) {
      const b = midBefore[i];
      const a = midAfter[j];

      if (b !== undefined && a !== undefined && b === a) {
        append('equal', b);
        i += 1;
        j += 1;
      } else if (
        b !== undefined &&
        (j === midAfter.length ||
          (lengths[(i + 1) * cols + j] ?? 0) >=
            (lengths[i * cols + j + 1] ?? 0))
      ) {
        append('delete', b);
        i += 1;
      } else if (a !== undefined) {
        append('insert', a);
        j += 1;
      } else {
        break;
      }
    }
  }

  for (const item of before.slice(beforeEnd)) append('equal', item);

  return { chunks, truncated };
};

const hasListItems = (nodes: readonly NodeJSON[]): boolean =>
  nodes.some(
    (node) =>
      isElementNode(node) && (isListItem(node) || hasListItems(node.children))
  );

export const extractCopiedBlockProps = (
  node: ElementNode,
  _schema?: unknown,
  options?: Readonly<{ preserveIdentity?: boolean }>
): Record<string, unknown> => {
  const props: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(node)) {
    if (key === 'children' || key === 'text') continue;
    if (key === 'locked') continue;
    if (!options?.preserveIdentity && key === 'id') continue;
    props[key] = value;
  }

  return props;
};

export const landAIOutput = (
  editor: Editor,
  state: NodeReader,
  blocks: readonly ElementNode[],
  landing: ListLanding
) => [
  ...landListContent(state, blocks, landing, {
    headingType: getHeadingType(editor),
    placement: 'land',
  }),
];

/**
 * A plain answer that replaces an empty list item takes the item's list facts,
 * so the landing keeps it in the item's list.
 */
export const fillEmptyListItem = (
  blocks: readonly ElementNode[],
  item: ElementNode
): ElementNode[] => {
  const [first, ...rest] = blocks;

  if (!first || hasListItems(blocks)) return [...blocks];

  const { checked, listStyle, listType } = item;

  return [
    {
      ...first,
      ...(checked === undefined ? {} : { checked }),
      ...(listStyle === undefined ? {} : { listStyle }),
      listType,
    },
    ...rest,
  ];
};

const ALIGN_CELL_LIMIT = 1_000_000;

const diffSequences = (before: readonly string[], after: readonly string[]) =>
  diffTokenSequences(before, after, ALIGN_CELL_LIMIT).chunks;

// Words, whitespace runs and single other characters, so a rewrite proposes
// whole-word replacements instead of letters interleaved from two words.
const textTokens = (text: string) =>
  text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];

/**
 * The edits that turn one text into another, each a replacement of
 * `before.slice(from, to)` by `text`, with offsets in `before`.
 */
export const textEdits = (before: string, after: string) => {
  const chunks = diffSequences(textTokens(before), textTokens(after));
  const edits: Array<{ from: number; text: string; to: number }> = [];
  let offset = 0;
  let index = 0;

  while (index < chunks.length) {
    if (chunks[index].kind === 'equal') {
      offset += chunks[index].items.join('').length;
      index += 1;
      continue;
    }

    const from = offset;
    let text = '';

    for (
      ;
      index < chunks.length && chunks[index].kind !== 'equal';
      index += 1
    ) {
      const changed = chunks[index].items.join('');

      if (chunks[index].kind === 'delete') offset += changed.length;
      else text += changed;
    }
    const previous = edits.at(-1);
    const gap = previous ? before.slice(previous.to, from) : '';

    // Two edits only whitespace apart read as one rewrite.
    if (previous && /^\s+$/.test(gap)) {
      previous.text += gap + text;
      previous.to = offset;
    } else {
      edits.push({ from, text, to: offset });
    }
  }

  return edits;
};

const withoutText = (node: NodeJSON): NodeJSON => {
  if (isTextNode(node)) return { ...node, text: '' };

  const { id: _id, ...rest } = node;

  return { ...rest, children: node.children.map(withoutText) };
};

/**
 * Each list item's list as the order its list first appears in, since every
 * parse generates its own list ids, so two parses compare by which items share
 * a list.
 */
const listGroups = (blocks: readonly ElementNode[]) => {
  const groups = new Map<unknown, number>();

  return blocks.map((block) => {
    if (!isListItem(block)) return undefined;
    if (!groups.has(block.listId)) groups.set(block.listId, groups.size);

    return groups.get(block.listId);
  });
};

/**
 * Whether an answer has the blocks of the source's Markdown round trip, in
 * order, with the same properties apart from text and list ids, and with list
 * items sharing a list exactly where the round trip's do. When the source is
 * one block, an answer block without a list marker matches a list item of its
 * type, because the node-selection prompt shows a single block as a plain
 * paragraph.
 */
const keepsShape = (
  answer: readonly ElementNode[],
  roundTrip: readonly ElementNode[]
) => {
  const answerGroups = listGroups(answer);
  const roundTripGroups = listGroups(roundTrip);

  return (
    answer.length === roundTrip.length &&
    answer.every((block, index) => {
      const source = roundTrip[index];

      if (roundTrip.length === 1 && !isListItem(block) && isListItem(source)) {
        return (
          block.type === source.type &&
          sameJsonValue(
            block.children.map(withoutText),
            source.children.map(withoutText)
          )
        );
      }

      return sameJsonValue(
        { ...withoutText(block), listId: answerGroups[index] },
        { ...withoutText(source), listId: roundTripGroups[index] }
      );
    })
  );
};

/**
 * The blocks a suggestion over whole source blocks writes. An answer that
 * keeps the shape of the source's Markdown round trip takes the source blocks'
 * properties, so the draft edits their text in place.
 */
export const suggestionBlocks = (
  editor: Editor,
  state: NodeReader,
  {
    answer,
    roundTrip,
    source,
  }: {
    answer: readonly ElementNode[];
    roundTrip: readonly ElementNode[] | null;
    source: readonly ElementNode[];
  }
): ElementNode[] => {
  if (
    roundTrip &&
    answer.length === source.length &&
    keepsShape(answer, roundTrip)
  ) {
    return answer.map((block, index) => ({
      ...extractCopiedBlockProps(source[index], editor.state.schema, {
        preserveIdentity: true,
      }),
      children: block.children,
      type: source[index].type,
    }));
  }

  return landAIOutput(editor, state, answer, {
    block: source[0],
    kind: 'replaced',
  });
};

type MinimalLeafSegment = Readonly<{
  docPos: number;
  end: number;
  start: number;
}>;

type MinimalTextRun = Readonly<{
  segments: readonly MinimalLeafSegment[];
  text: string;
}>;

const normalizeTextProps = (node: TextNode): Record<string, unknown> => ({
  ...node,
  text: '',
});

const normalizeBlockForMinimalEdits = (
  tx: Transaction,
  node: NodeJSON,
  basePos: number,
  runs: MinimalTextRun[]
): NodeJSON => {
  if (isTextNode(node)) {
    const props = normalizeTextProps(node);
    runs.push({
      segments: [{ docPos: basePos, end: node.text.length, start: 0 }],
      text: node.text,
    });
    return props as TextNode;
  }

  const { id: _id, ...rest } = node;
  const normalizedChildren: NodeJSON[] = [];
  let activeProps: Record<string, unknown> | null = null;
  let activeSegments: MinimalLeafSegment[] = [];
  let activeText = '';

  const flushActiveRun = () => {
    if (activeProps === null) return;
    normalizedChildren.push(activeProps as TextNode);
    runs.push({ segments: activeSegments, text: activeText });
    activeProps = null;
    activeSegments = [];
    activeText = '';
  };

  let curPos = basePos + 1;
  for (const child of node.children) {
    const childWidth = widthOf(tx.state, child);

    if (isTextNode(child)) {
      const props = normalizeTextProps(child);
      if (activeProps !== null && sameJsonValue(activeProps, props)) {
        const start = activeText.length;
        activeText += child.text;
        activeSegments.push({
          docPos: curPos,
          end: activeText.length,
          start,
        });
      } else {
        flushActiveRun();
        activeProps = props;
        activeText = child.text;
        activeSegments = [{ docPos: curPos, end: child.text.length, start: 0 }];
      }
      curPos += childWidth;
      continue;
    }

    flushActiveRun();
    normalizedChildren.push(
      normalizeBlockForMinimalEdits(tx, child, curPos, runs)
    );
    curPos += childWidth;
  }

  flushActiveRun();

  return { ...rest, children: normalizedChildren };
};

const resolveRunDocPos = (
  segments: readonly MinimalLeafSegment[],
  offset: number,
  affinity: 'end' | 'start'
): number | null => {
  for (let index = 0; index < segments.length; index += 1) {
    const seg = segments[index];
    if (!seg) continue;
    const isLast = index === segments.length - 1;
    const matches =
      affinity === 'end'
        ? (offset > seg.start && offset <= seg.end) ||
          (offset === 0 && seg.start === 0 && seg.end === 0 && isLast)
        : offset < seg.end || (isLast && offset <= seg.end);
    if (matches) {
      const local = Math.max(
        0,
        Math.min(offset - seg.start, seg.end - seg.start)
      );
      return seg.docPos + local;
    }
  }
  return null;
};

/**
 * Apply word-level minimal text edits in reverse document order when `nextNodes`
 * keeps the exact non-text structure of the live nodes at `paths`. Returns
 * `null` when the block structure differs and a slice/node replacement is
 * required instead.
 *
 * @internal
 */
export const applyMinimalTextBlockEdits = (
  tx: Transaction,
  paths: readonly Path[],
  nextNodes: readonly NodeJSON[],
  root?: string
): boolean | null => {
  if (paths.length !== nextNodes.length) {
    return null;
  }

  const normalizedRoot = normalizeRoot(root);
  const liveRunsByBlock: MinimalTextRun[][] = [];
  const nextRunsByBlock: MinimalTextRun[][] = [];
  const liveShapes: NodeJSON[] = [];
  const nextShapes: NodeJSON[] = [];

  for (let blockIndex = 0; blockIndex < paths.length; blockIndex += 1) {
    const blockPath = paths[blockIndex];
    const nextNode = nextNodes[blockIndex];

    if (!blockPath || !nextNode) return null;
    const liveBlock = blockAtPath(tx, blockPath, normalizedRoot);

    if (!liveBlock) return null;

    const liveRuns: MinimalTextRun[] = [];
    const nextRuns: MinimalTextRun[] = [];

    liveShapes.push(
      normalizeBlockForMinimalEdits(tx, liveBlock.node, liveBlock.at, liveRuns)
    );
    nextShapes.push(normalizeBlockForMinimalEdits(tx, nextNode, 0, nextRuns));
    liveRunsByBlock.push(liveRuns);
    nextRunsByBlock.push(nextRuns);
  }

  if (!sameJsonValue(liveShapes, nextShapes)) {
    return null;
  }

  const edits: Array<{
    readonly from: number;
    readonly text: string;
    readonly to: number;
  }> = [];

  for (
    let blockIndex = 0;
    blockIndex < liveRunsByBlock.length;
    blockIndex += 1
  ) {
    const liveRuns = liveRunsByBlock[blockIndex] ?? [];
    const nextRuns = nextRunsByBlock[blockIndex] ?? [];

    for (let runIndex = 0; runIndex < liveRuns.length; runIndex += 1) {
      const before = liveRuns[runIndex];
      const after = nextRuns[runIndex];

      if (!before || !after || before.text === after.text) continue;
      for (const edit of textEdits(before.text, after.text)) {
        const hasDelete = edit.to > edit.from;
        const fromPos = resolveRunDocPos(
          before.segments,
          edit.from,
          !hasDelete && edit.from > 0 ? 'end' : 'start'
        );
        const toPos = hasDelete
          ? resolveRunDocPos(before.segments, edit.to, 'end')
          : fromPos;

        if (fromPos === null || toPos === null) return null;
        edits.push({ from: fromPos, text: edit.text, to: toPos });
      }
    }
  }

  for (const { from, text, to } of edits.toSorted(
    (left, right) => right.from - left.from || right.to - left.to
  )) {
    if (text && to > from) {
      insertText(tx, text, span(from, to, normalizedRoot));
    } else if (to > from) {
      deleteRange(tx, span(from, to, normalizedRoot));
    } else if (text) {
      insertText(tx, text, span(from, from, normalizedRoot));
    }
  }

  return edits.length > 0;
};

/**
 * Preserve shared `listId`, base `indent`, and omission of `listStart` across
 * unlocked list runs separated by locked list items.
 *
 * @internal
 */
export const normalizeUnlockedListRun = (
  sourceRun: readonly ElementNode[],
  nextRun: ElementNode[]
): ElementNode[] => {
  const firstSource = sourceRun[0];

  if (
    !firstSource ||
    !sourceRun.every((node) => isListItem(node)) ||
    !nextRun.every((node) => isListItem(node))
  ) {
    return nextRun;
  }

  const baseIndent =
    typeof firstSource.indent === 'number' ? firstSource.indent : undefined;
  const uniformIndent =
    baseIndent !== undefined &&
    sourceRun.every((node) => node.indent === baseIndent);
  const sharedListId =
    uniformIndent &&
    typeof firstSource.listId === 'string' &&
    sourceRun.every((node) => node.listId === firstSource.listId)
      ? firstSource.listId
      : undefined;
  const firstNextIndent =
    typeof nextRun[0]?.indent === 'number' ? nextRun[0].indent : undefined;
  const indentDelta =
    uniformIndent && firstNextIndent !== undefined
      ? baseIndent - firstNextIndent
      : 0;
  const sourceHadListStart = Object.hasOwn(firstSource, 'listStart');

  return nextRun.map((node, index) => {
    const updated: Record<string, unknown> = { ...node };

    if (sharedListId) updated.listId = sharedListId;
    if (indentDelta > 0 && typeof node.indent === 'number') {
      updated.indent = node.indent + indentDelta;
    }
    if (
      index === 0 &&
      !sourceHadListStart &&
      Object.hasOwn(updated, 'listStart')
    ) {
      delete updated.listStart;
    }

    return updated as ElementNode;
  });
};
