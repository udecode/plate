import type { DocumentIndex } from './document-index';
import type { JsonRecord } from './json';
import { RootChange } from './root-change';
import {
  closeToken,
  isElementNode,
  openToken,
  PreparedTokenSlice,
} from './tokens';

export type EnclosureShell = JsonRecord & { children?: never; text?: never };

/**
 * Enclose children `[index, index + count)` of the element at `path` in a new
 * element. The change inserts the element's open token before the first
 * child and its close token after the last, and keeps every token between,
 * so each enclosed letter keeps its identity.
 */
export const wrapChildrenChange = (
  document: DocumentIndex,
  path: readonly number[],
  index: number,
  count: number,
  wrapper: EnclosureShell
) => {
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(`Cannot wrap ${count} children at [${path}].`);
  }

  return RootChange.create(document, [
    {
      from: document.childPosition(path, index),
      insert: PreparedTokenSlice.fromTokens([openToken('element', wrapper)]),
    },
    {
      from: document.childPosition(path, index + count),
      insert: PreparedTokenSlice.fromTokens([closeToken('element')]),
    },
  ]);
};

/**
 * Remove the element at `path` and keep its children in its place: the
 * change deletes only the element's open and close tokens.
 */
export const unwrapNodeChange = (
  document: DocumentIndex,
  path: readonly number[]
) => {
  if (!isElementNode(document.node(path))) {
    throw new Error(`Cannot unwrap the text at [${path}].`);
  }

  const { from, to } = document.nodeRange(path);

  return RootChange.create(document, [
    { from, to: from + 1 },
    { from: to - 1, to },
  ]);
};

type Edit = Readonly<{ from: number; insert: PreparedTokenSlice; to: number }>;

/**
 * Apply a change that only wraps or unwraps one element by splicing its
 * parent's children, or return null for any other change.
 */
export const enclosureApplied = (
  document: DocumentIndex,
  edits: readonly Edit[]
): Readonly<{ after: DocumentIndex; parent: readonly number[] }> | null => {
  if (edits.length !== 2) return null;

  const [first, second] = edits.toSorted(
    (left, right) => left.from - right.from
  );
  const [open] = first.insert.tokens;
  const [close] = second.insert.tokens;

  if (
    first.from === first.to &&
    second.from === second.to &&
    first.insert.tokens.length === 1 &&
    second.insert.tokens.length === 1 &&
    open?.kind === 'open' &&
    open.nodeKind === 'element' &&
    close?.kind === 'close' &&
    close.nodeKind === 'element'
  ) {
    const start = document.childBoundaryAt(first.from);
    const end = document.childBoundaryAt(second.from);

    if (
      !start ||
      !end ||
      end.index <= start.index ||
      start.parentPath.join(',') !== end.parentPath.join(',')
    ) {
      return null;
    }

    const { parentPath } = start;
    const children =
      parentPath.length === 0
        ? document.nodes.slice(start.index, end.index)
        : (document.node(parentPath).children ?? []).slice(
            start.index,
            end.index
          );

    return {
      after: document.withSplicedNodes(
        parentPath,
        start.index,
        end.index - start.index,
        [{ ...open.props, children }]
      ),
      parent: parentPath,
    };
  }

  if (
    first.insert.length !== 0 ||
    second.insert.length !== 0 ||
    first.to !== first.from + 1 ||
    second.to !== second.from + 1
  ) {
    return null;
  }

  const node = document.nodeStartingAt(first.from);

  if (node?.kind !== 'element' || node.to !== second.to) return null;

  const parent = node.path.slice(0, -1);

  return {
    after: document.withSplicedNodes(
      parent,
      node.path.at(-1) ?? 0,
      1,
      document.node(node.path).children ?? []
    ),
    parent,
  };
};
