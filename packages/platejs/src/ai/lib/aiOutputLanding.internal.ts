import {
  type Descendant,
  type Editor,
  type EditorCoreStateView,
  type Element,
  ElementApi,
  NodeApi,
  type Path,
  PathApi,
  TextApi,
} from '../../core';
import type {
  EditorTransactionSpecBuilder,
  SpeculativeTransaction,
} from '../../facade';
import {
  type ListLanding,
  type NodeReader,
  landListContent,
} from '../../features/list/lib/listIdentity.internal';
import {
  getHeadingType,
  isListItem,
} from '../../features/list/lib/listIndex.internal';
import { valueEqual as isEqual } from '../../internal/utils/valueEqual';

type TokenDiffChunk = {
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

const hasListItems = (nodes: readonly Descendant[]): boolean =>
  nodes.some(
    (node) =>
      ElementApi.isElement(node) &&
      (isListItem(node) || hasListItems(node.children))
  );

export const extractCopiedBlockProps = (
  node: Element,
  schema?: EditorCoreStateView['schema'],
  options?: Readonly<{ preserveIdentity?: boolean }>
): Record<string, unknown> => {
  const props: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(NodeApi.extractProps(node))) {
    if (key === 'locked') continue;
    if (!options?.preserveIdentity) {
      const descriptor = schema?.property({
        key,
        placement: 'element',
        type: node.type,
      });
      if (descriptor?.lifecycle.copy === 'drop') continue;
    }
    props[key] = value;
  }

  return props;
};

export const landAIOutput = (
  editor: Editor,
  state: NodeReader,
  blocks: readonly Element[],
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
  blocks: readonly Element[],
  item: Element
): Element[] => {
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

const withoutText = (node: Descendant): Descendant => {
  if (TextApi.isText(node)) return { ...node, text: '' };

  const { id: _id, ...rest } = node;

  return { ...rest, children: node.children.map(withoutText) };
};

/**
 * Each list item's list as the order its list first appears in, since every
 * parse generates its own list ids, so two parses compare by which items share
 * a list.
 */
const listGroups = (blocks: readonly Element[]) => {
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
  answer: readonly Element[],
  roundTrip: readonly Element[]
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
          isEqual(
            block.children.map(withoutText),
            source.children.map(withoutText)
          )
        );
      }

      return isEqual(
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
    answer: readonly Element[];
    roundTrip: readonly Element[] | null;
    source: readonly Element[];
  }
): Element[] => {
  if (
    roundTrip &&
    answer.length === source.length &&
    keepsShape(answer, roundTrip)
  ) {
    return answer.map((block, index) => ({
      ...extractCopiedBlockProps(source[index], editor.read.schema, {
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

/**
 * Apply word-level minimal text edits in reverse document order when `nextNodes`
 * keeps the exact non-text structure of `sourceNodes`. Returns `null` when the
 * block structure differs and a slice/node replacement is required instead.
 *
 * @internal
 */
export const applyMinimalTextBlockEdits = (
  tx: EditorTransactionSpecBuilder | SpeculativeTransaction,
  sourceNodes: readonly Element[],
  paths: readonly Path[],
  nextNodes: readonly Descendant[]
): boolean | null => {
  if (
    sourceNodes.length !== paths.length ||
    sourceNodes.length !== nextNodes.length ||
    !isEqual(sourceNodes.map(withoutText), nextNodes.map(withoutText))
  ) {
    return null;
  }

  const edits = sourceNodes.flatMap((sourceNode, blockIndex) => {
    const nextNode = nextNodes[blockIndex];
    const blockPath = paths[blockIndex];

    if (!nextNode || !blockPath) return [];
    const afterTexts = [...NodeApi.texts(nextNode)];

    return [...NodeApi.texts(sourceNode)].flatMap(
      ([before, path], textIndex) => {
        const after = afterTexts[textIndex]?.[0];

        return after && before.text !== after.text
          ? textEdits(before.text, after.text).map((edit) => ({
              ...edit,
              path: [...blockPath, ...path],
            }))
          : [];
      }
    );
  });

  for (const { from, path, text, to } of edits.toSorted(
    (left, right) =>
      PathApi.compare(right.path, left.path) || right.from - left.from
  )) {
    if (to > from) {
      tx.text.delete({
        at: {
          anchor: { offset: from, path },
          focus: { offset: to, path },
        },
      });
    }
    if (text) tx.text.insert(text, { at: { offset: from, path } });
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
  sourceRun: readonly Element[],
  nextRun: Element[]
): Element[] => {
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

    return updated as Element;
  });
};
