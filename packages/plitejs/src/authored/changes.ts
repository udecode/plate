import { jsonEqual } from '../core/change/json';
import type { JsonEditorValue, JsonNode } from '../core/change/tokens';
import { canonicalJsonKey } from '../core/change/transform';
import type { GridSchemaSpec } from '../core/change/v4/grid';
import { ownedRootsOf } from '../core/element-owned-root-index';
import type { RecordStore } from '../core/record-store';
import type { CompiledEditorSchema } from '../core/schema-compiler';
import { storedElementIdOf } from '../core/stored-element-id';
import type { GridRoles } from '../core/survival';
import type { ContentSlice } from '../interfaces/editor';
import type { Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import type { Range } from '../interfaces/range';
import { readNamedRootChildren } from '../internal/root-location';
import { factsOf, marksOf } from './facts/facts';
import { incarnationOf, incarnationTokenOf, readMeta } from './facts/records';
import { isCut } from './tree/cuts';
import { classifyGridParts } from './tree/grid';
import {
  type AuthoredMark,
  AUTHORED_MARKS_KEY,
  isMovedMember,
  isSplitEnd,
  moveOf,
  readMembers,
} from './tree/marks';
import type {
  AuthoredChange,
  AuthoredChangeDetails,
  AuthoredChangeKind,
  AuthoredChangePart,
  AuthoredGroupDetails,
  AuthoredGroupPart,
} from './types';

type Node = Readonly<Record<string, unknown>> & {
  children?: readonly Node[];
  text?: string;
};

/** @internal */
export type Occurrence = Readonly<{
  /**
   * The first and last unit of content under the node, counted in its root.
   * A non-empty text is a unit, and so is an element without one, such as a
   * mention. A pending line break covers none: it sits right before the
   * first unit of its block.
   */
  first: number;
  last: number;
  mark: AuthoredMark;
  node: Node;
  path: Path;
  root: string;
}>;

export type AuthoredChangeIndex = Readonly<{
  changes: ReadonlyMap<string, AuthoredChange>;
  /** Pending changes by creation time, then id. */
  ordered: readonly AuthoredChange[];
  occurrences: ReadonlyMap<string, readonly Occurrence[]>;
}>;

const KINDS: Readonly<Record<AuthoredMark['kind'], AuthoredChangeKind>> = {
  delete: 'delete',
  format: 'format',
  insert: 'insert',
  join: 'structure',
  joined: 'structure',
  split: 'structure',
  unwrap: 'structure',
  wrap: 'structure',
};

const isText = (node: Node) => typeof node.text === 'string';

const pointAt = (path: Path, offset: number, root: string): Point => ({
  offset,
  path,
  ...(root === 'main' ? {} : { root }),
});

const edgeText = (node: Node, path: Path, end: boolean): [Node, Path] => {
  let current = node;
  const at = [...path];

  while (!isText(current) && current.children?.length) {
    const index = end ? current.children.length - 1 : 0;

    current = current.children[index];
    at.push(index);
  }

  return [current, at];
};

const rangeOf = ({ node, path, root }: Occurrence): Range => {
  const [, start] = edgeText(node, path, false);
  const [last, end] = edgeText(node, path, true);

  return {
    anchor: pointAt(start, 0, root),
    focus: pointAt(end, last.text?.length ?? 0, root),
  };
};

const isNextSibling = (left: Path, right: Path) =>
  left.length === right.length &&
  left.length > 0 &&
  left.every((index, depth) =>
    depth === left.length - 1
      ? index + 1 === right[depth]
      : index === right[depth]
  );

const isInside = (ancestor: Path, path: Path) =>
  ancestor.length < path.length &&
  ancestor.every((index, depth) => path[depth] === index);

const isLineBreak = (mark: AuthoredMark) =>
  mark.kind === 'join' ||
  mark.kind === 'joined' ||
  (mark.kind === 'split' && !isCut(mark));

const isEmptyBlock = (node: Node) =>
  !isText(node) &&
  (node.children ?? []).every((child) => isText(child) && !child.text);

// Content also touches across an inline edge, such as text that runs out of a
// link, when one end's text sits in the other's parent.
/** @internal */
export const touches = (left: Occurrence, right: Occurrence) => {
  if (left.root !== right.root) return false;
  if (
    left.path.join(',') === right.path.join(',') ||
    ((!isLineBreak(left.mark) || isEmptyBlock(left.node)) &&
      isNextSibling(left.path, right.path))
  ) {
    return true;
  }
  if (right.first !== left.last + 1) return false;
  if (isLineBreak(left.mark) || isLineBreak(right.mark)) return true;

  const [, end] = edgeText(left.node, left.path, true);
  const [, start] = edgeText(right.node, right.path, false);

  return isInside(start.slice(0, -1), end) || isInside(end.slice(0, -1), start);
};

const isContent = (
  mark: AuthoredMark
): mark is Extract<AuthoredMark, { kind: 'delete' | 'insert' }> =>
  mark.kind === 'insert' || mark.kind === 'delete';

const writesNothing = (mark: AuthoredMark) =>
  mark.kind === 'format' &&
  (mark.write.kind === 'set'
    ? jsonEqual(mark.write.value, mark.before)
    : !Object.hasOwn(mark, 'before') && mark.over === undefined);

// A change that starts inside the content the change before it inserts or
// deletes continues it, such as a join inside a deletion of both its lines.
/** @internal */
export const continues = (end: Occurrence, first: Occurrence) =>
  touches(end, first) ||
  (isContent(end.mark) &&
    end.root === first.root &&
    (first.first <= end.last || isInside(end.path, first.path)));

type MarkedNode = {
  below?: Map<number, MarkedNode>;
  marked?: boolean;
  seen?: boolean;
};

const contentMarks = (occurrences: readonly Occurrence[]) => {
  const roots = new Map<string, Record<'delete' | 'insert', MarkedNode>>();

  for (const { mark, path, root } of occurrences) {
    if (!isContent(mark)) continue;

    let tops = roots.get(root);

    if (!tops) roots.set(root, (tops = { delete: {}, insert: {} }));

    let node = tops[mark.kind];

    for (const index of path) {
      node.below ??= new Map();

      let next = node.below.get(index);

      if (!next) node.below.set(index, (next = {}));
      node = next;
    }
    node.marked = true;
  }

  return {
    isDeleted: ({ path, root }: Occurrence) => {
      let node = roots.get(root)?.delete;

      for (const index of path) {
        if (!node || node.marked) break;
        node = node.below?.get(index);
      }

      return node?.marked === true;
    },
    hasCoveredAncestor: (
      root: string,
      action: 'delete' | 'insert',
      path: Path
    ) => {
      let node = roots.get(root)?.[action];

      for (const index of path) {
        if (node?.marked) return true;
        node = node?.below?.get(index);
      }

      return Boolean(node?.seen);
    },
    markSeen: (root: string, action: 'delete' | 'insert', path: Path) => {
      let node = roots.get(root)?.[action];

      for (const index of path) {
        node = node?.below?.get(index);
      }
      if (node) node.seen = true;
    },
    isCovered: ({ mark, path, root }: Occurrence) => {
      if (!isContent(mark)) return false;

      let node = roots.get(root)?.[mark.kind];

      for (const index of path) {
        if (node?.marked) return true;
        node = node?.below?.get(index);
      }
      if (!node || node.seen) return true;
      node.seen = true;

      return false;
    },
  };
};

const FNV_OFFSET = 0x81_1c_9d_c5;
const FNV_PRIME = 0x01_00_01_93;
const mix = (value: number, part: number) =>
  Math.imul(value ^ part, FNV_PRIME) >>> 0;
const hash = (input: string) => {
  let value = FNV_OFFSET;

  for (let index = 0; index < input.length; index++) {
    value = mix(value, input.charCodeAt(index));
  }

  return value;
};
const MARKS = new WeakMap<object, number>();
const SUBTREES = new WeakMap<object, number>();

const markHash = (mark: AuthoredMark) => {
  let value = MARKS.get(mark);

  if (value === undefined) {
    value = hash(JSON.stringify(mark));
    MARKS.set(mark, value);
  }

  return value;
};

const subtreeHash = (node: Node): number => {
  let value = SUBTREES.get(node);

  if (value === undefined) {
    const { children, ...own } = node;

    value = hash(JSON.stringify(own));
    for (const child of children ?? []) value = mix(value, subtreeHash(child));
    SUBTREES.set(node, value);
  }

  return value;
};

const SHAPES = new WeakMap<object, number>();

// An element's own fields and the shapes of its element children, never
// text or leaves, so typing inside it keeps its shape.
const shapeHash = (node: Node): number => {
  let value = SHAPES.get(node);

  if (value === undefined) {
    const { children, ...own } = node;

    value = hash(JSON.stringify(own));
    for (const child of children ?? []) {
      if (!isText(child)) value = mix(value, shapeHash(child));
    }
    SHAPES.set(node, value);
  }

  return value;
};

/** @internal */
export const sameShape = (left: Node, right: Node) =>
  shapeHash(left) === shapeHash(right);

/** @internal */
export const isStructureMark = (mark: AuthoredMark) =>
  KINDS[mark.kind] === 'structure';

/** @internal */
export type OwnedRootsReader = (
  node: Node
) => ReadonlyArray<readonly [string, readonly Node[]]>;

const NO_OWNED_ROOTS: ReadonlyArray<readonly [string, readonly Node[]]> = [];

/** @internal */
export const ownedRootsReaderOf = (
  schema: CompiledEditorSchema | null | undefined,
  roots: Readonly<Record<string, readonly JsonNode[]>> | undefined
): OwnedRootsReader | undefined => {
  if (!schema || !roots) return undefined;

  const cache = new WeakMap<
    object,
    ReadonlyArray<readonly [string, readonly Node[]]>
  >();

  return (node: Node) => {
    const cached = cache.get(node);

    if (cached !== undefined) return cached;

    const collected = new Map<string, readonly Node[]>();
    const visit = (current: Node) => {
      if (isText(current)) return;
      for (const root of ownedRootsOf(schema, current)) {
        const children = readNamedRootChildren(roots, root) as
          | readonly Node[]
          | undefined;

        if (collected.has(root) || !children) continue;
        collected.set(root, children);
        for (const child of children) visit(child);
      }
      for (const child of current.children ?? []) visit(child);
    };

    visit(node);
    const result =
      collected.size === 0
        ? NO_OWNED_ROOTS
        : [...collected.entries()].sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0
          );

    cache.set(node, result);

    return result;
  };
};

const isChildCoupledGridFormat = (
  node: Node,
  key: string,
  gridSpec?: GridSchemaSpec | null
): boolean => {
  if (!gridSpec || typeof node.type !== 'string') return false;
  if (gridSpec.grids.get(node.type)?.columnSizesKey === key) return true;
  const cell = gridSpec.cells.get(node.type);

  return cell?.columnSpanKey === key || cell?.rowSpanKey === key;
};

const usesFormatRead = (
  node: Node,
  mark: AuthoredMark,
  gridSpec?: GridSchemaSpec | null
): mark is Extract<AuthoredMark, { kind: 'format' }> =>
  mark.kind === 'format' &&
  !isText(node) &&
  mark.key !== 'type' &&
  !isChildCoupledGridFormat(node, mark.key, gridSpec);

const formatReadOf = (
  node: Node,
  mark: Extract<AuthoredMark, { kind: 'format' }>
): string => {
  const relevantOwnMembers = readMembers(node).filter(
    (member) =>
      !isSplitEnd(member) &&
      !isMovedMember(member) &&
      (member.kind !== 'format' ||
        member.key === mark.key ||
        member.key === 'type')
  );

  return JSON.stringify([
    node.type ?? null,
    node.id ?? null,
    Object.hasOwn(node, mark.key) ? [node[mark.key]] : null,
    relevantOwnMembers,
  ]);
};

/**
 * One top-level block's part of a change's revision, from the change's
 * occurrences in it, each with its path inside the block.
 *
 * @internal
 */
export const blockRevisionOf = (
  root: string,
  list: ReadonlyArray<Pick<Occurrence, 'mark' | 'node' | 'path'>>,
  readOwnedRoots?: OwnedRootsReader,
  gridSpec?: GridSchemaSpec | null
) => {
  let value = mix(FNV_OFFSET, hash(root));

  for (const { mark, node, path } of list) {
    if (isLineBreak(mark)) {
      value = mix(value, path.length);
      for (const index of path) value = mix(value, index);
    }
    value = mix(value, markHash(mark));
    if (KINDS[mark.kind] === 'structure') {
      value = mix(value, shapeHash(node));
    } else if (usesFormatRead(node, mark, gridSpec)) {
      value = mix(value, hash(formatReadOf(node, mark)));
    } else {
      value = mix(value, subtreeHash(node));
      if (readOwnedRoots) {
        for (const [childRoot, children] of readOwnedRoots(node)) {
          value = mix(value, hash(childRoot));
          for (const child of children) value = mix(value, subtreeHash(child));
        }
      }
    }
  }

  return value;
};

const blockPartsOf = (list: readonly Occurrence[]) => {
  const parts: Array<
    Readonly<{
      list: ReadonlyArray<Pick<Occurrence, 'mark' | 'node' | 'path'>>;
      root: string;
    }>
  > = [];
  let start = 0;

  for (let at = 1; at <= list.length; at++) {
    const first = list[start];
    const next = list[at];

    if (next && next.root === first.root && next.path[0] === first.path[0]) {
      continue;
    }
    parts.push({
      list: list.slice(start, at).map((occurrence) => ({
        ...occurrence,
        path: occurrence.path.slice(1),
      })),
      root: first.root,
    });
    start = at;
  }

  return parts;
};

// Blocks add their parts, so a key in one block of a change that spans many
// moves the revision by that block's part alone.
const revisionOf = (
  list: readonly Occurrence[],
  readOwnedRoots?: OwnedRootsReader,
  gridSpec?: GridSchemaSpec | null
) =>
  blockPartsOf(list).reduce(
    (revision, { list: part, root }) =>
      (revision + blockRevisionOf(root, part, readOwnedRoots, gridSpec)) >>> 0,
    0
  );

// A split's end claims nothing, so one written beside a structure mark leaves
// its decision as it was.
const unorderedShapeOf = (node: Node): string => {
  const { children, ...own } = node;
  const kept = readMembers(own).filter(
    (member) => !isSplitEnd(member) && !isMovedMember(member)
  );

  return JSON.stringify([
    Object.entries(own).flatMap(([key, value]) =>
      key !== AUTHORED_MARKS_KEY
        ? [[key, value]]
        : kept.length > 0
          ? [[key, kept]]
          : []
    ),
    (children ?? [])
      .filter((child) => !isText(child))
      .map(unorderedShapeOf)
      .sort(),
  ]);
};

/** @internal */
export const decisionReadOf = (
  list: readonly Occurrence[],
  readOwnedRoots?: OwnedRootsReader,
  gridSpec?: GridSchemaSpec | null
) =>
  JSON.stringify(
    blockPartsOf(list)
      .map(({ list: part, root }) =>
        JSON.stringify([
          root,
          part.map(({ mark, node, path }) => {
            if (KINDS[mark.kind] === 'structure') {
              return [
                isLineBreak(mark) ? path : null,
                mark,
                unorderedShapeOf(node),
              ];
            }
            if (usesFormatRead(node, mark, gridSpec)) {
              return [null, mark, formatReadOf(node, mark)];
            }
            const owned = readOwnedRoots
              ? readOwnedRoots(node)
              : NO_OWNED_ROOTS;

            return owned.length > 0
              ? [isLineBreak(mark) ? path : null, mark, node, owned]
              : [isLineBreak(mark) ? path : null, mark, node];
          }),
        ])
      )
      .sort()
  );

/** @internal */
export const rangesOfOccurrences = (
  list: readonly Occurrence[]
): readonly Range[] => {
  const ranges: Range[] = [];
  const { isCovered } = contentMarks(list);
  const covered = list.filter((occurrence) => !isCovered(occurrence));

  covered.forEach((occurrence, index) => {
    const range = rangeOf(occurrence);
    const previous = covered[index - 1];
    const last = ranges.at(-1);

    if (
      previous &&
      last &&
      isText(previous.node) &&
      isText(occurrence.node) &&
      touches(previous, occurrence)
    ) {
      ranges[ranges.length - 1] = { anchor: last.anchor, focus: range.focus };
    } else {
      ranges.push(range);
    }
  });

  return Object.freeze(ranges);
};

/**
 * The change one id's occurrences make; `list` holds them in document order.
 *
 * @internal
 */
export const changeOf = (
  id: string,
  list: readonly Occurrence[],
  readOwnedRoots?: OwnedRootsReader,
  records?: RecordStore,
  gridSpec?: GridSchemaSpec | null
): AuthoredChange => {
  const writes = list.filter(({ mark }) => !writesNothing(mark));
  const active = writes.length > 0 ? writes : list;
  const moveFromIds = new Set<string>();
  const moveToIds = new Set<string>();

  for (const { mark } of active) {
    const moveId = moveOf(mark);

    if (moveId === undefined) continue;
    if (mark.kind === 'delete') moveFromIds.add(moveId);
    else if (mark.kind === 'insert') moveToIds.add(moveId);
  }
  const hasPairedMove = [...moveFromIds].some((moveId) =>
    moveToIds.has(moveId)
  );
  const allMoves =
    hasPairedMove &&
    active.every(({ mark }) => {
      const moveId = moveOf(mark);

      return (
        moveId !== undefined && moveFromIds.has(moveId) && moveToIds.has(moveId)
      );
    });
  const kinds = new Set(active.map(({ mark }) => KINDS[mark.kind]));
  const ranges = rangesOfOccurrences(list);

  const data = readMeta(records, incarnationOf(list[0].mark));
  const incarnations = Object.freeze([
    ...new Set(list.map(({ mark }) => incarnationTokenOf(mark))),
  ]);

  return Object.freeze({
    authorId: list[0].mark.author,
    createdAt: Math.min(...list.map(({ mark }) => mark.at)),
    ...(data !== undefined ? { data } : {}),
    id,
    incarnations,
    kind: allMoves ? 'move' : kinds.size === 1 ? [...kinds][0] : 'mixed',
    ranges,
    revision: revisionOf(list, readOwnedRoots, gridSpec),
  });
};

/** @internal */
export const orderChanges = (changes: Iterable<AuthoredChange>) =>
  [...changes].sort(
    (left, right) =>
      left.createdAt - right.createdAt ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  );

/**
 * An occurrence in its top-level block, `from` the token its node opens at
 * there.
 *
 * @internal
 */
export type BlockOccurrence = Omit<Occurrence, 'root'> & { from: number };

/** @internal */
export const blockOccurrencesOf = (
  block: Node,
  read: (node: Node) => readonly AuthoredMark[]
) => {
  const ends = new Map<string, BlockOccurrence>();
  const occurrences = new Map<string, BlockOccurrence[]>();
  const ordered: Array<Readonly<{ from: number; id: string; path: Path }>> = [];
  const joinsAndSplits: Array<Readonly<{ from: number; id: string }>> = [];
  let tokens = 0;
  let units = 0;
  const walk = (node: Node, path: Path) => {
    const from = tokens;
    const placed = read(node).map((mark) => {
      const occurrence = {
        first: units,
        from,
        last: units - 1,
        mark,
        node,
        path,
      };
      const list = occurrences.get(mark.change) ?? [];

      list.push(occurrence);
      occurrences.set(mark.change, list);
      ends.set(mark.change, occurrence);
      ordered.push({ from, id: mark.change, path });
      if (path.length > 0 && isLineBreak(mark)) {
        joinsAndSplits.push({ from, id: mark.change });
      }

      return occurrence;
    });
    const start = units;

    if (isText(node)) {
      tokens += (node.text?.length ?? 0) + 2;
      if (node.text) units += 1;
    } else {
      tokens += 1;
      if (node.children) {
        node.children.forEach((child, index) => walk(child, [...path, index]));
        if (units === start) units += 1;
      }
      tokens += 1;
    }
    for (const occurrence of placed) {
      if (!isLineBreak(occurrence.mark)) occurrence.last = units - 1;
      if (isContent(occurrence.mark)) {
        ends.set(occurrence.mark.change, occurrence);
      }
    }
  };

  walk(block, []);

  return { ends, joinsAndSplits, occurrences, ordered, units };
};

/** @internal */
export const placeOccurrence = (
  { first, last, mark, node, path }: BlockOccurrence,
  root: string,
  rank: number,
  before: number
): Occurrence => ({
  first: first + before,
  last: last + before,
  mark,
  node,
  path: [rank, ...path],
  root,
});

export const indexAuthoredChanges = (
  value: JsonEditorValue
): AuthoredChangeIndex => {
  const facts = factsOf(value);
  const read = (node: Node) => marksOf(node, facts);
  const occurrences = new Map<string, Occurrence[]>();

  for (const [root, children] of [
    ['main', value.children] as const,
    ...Object.entries(value.roots ?? {}),
  ]) {
    let before = 0;

    children.forEach((block, rank) => {
      const local = blockOccurrencesOf(block, read);

      for (const [id, list] of local.occurrences) {
        const placed = occurrences.get(id) ?? [];

        for (const occurrence of list) {
          placed.push(placeOccurrence(occurrence, root, rank, before));
        }
        occurrences.set(id, placed);
      }
      before += local.units;
    });
  }

  const changes = new Map(
    [...occurrences].map(([id, list]) => [id, changeOf(id, list)] as const)
  );

  return { changes, occurrences, ordered: orderChanges(changes.values()) };
};

const unmarked = (node: Node): Node => {
  const { [AUTHORED_MARKS_KEY]: _members, ...plain } = node;

  return plain.children
    ? { ...plain, children: plain.children.map(unmarked) }
    : plain;
};

const sliceOf = (nodes: readonly Node[]): ContentSlice => ({
  content: nodes.map(unmarked) as ContentSlice['content'],
  openEnd: 0,
  openStart: 0,
});

export type AuthoredChangeLookup = Readonly<{
  changes: Pick<ReadonlyMap<string, AuthoredChange>, 'get'>;
  gridRoles?: GridRoles | null;
  occurrences: Pick<ReadonlyMap<string, readonly Occurrence[]>, 'get'>;
  value?: JsonEditorValue;
}>;

const pathKey = (path: Path) => path.join(',');

const pathEquals = (left: Path, right: Path) =>
  left.length === right.length &&
  left.every((index, depth) => right[depth] === index);

const isSameOrInside = (ancestor: Path, path: Path) =>
  ancestor.length <= path.length &&
  ancestor.every((index, depth) => path[depth] === index);

const rootChildrenOf = (
  value: JsonEditorValue,
  root: string
): readonly JsonNode[] | null =>
  root === 'main'
    ? value.children
    : (readNamedRootChildren(value.roots, root) ?? null);

const nodeAtRootPath = (
  children: readonly JsonNode[],
  path: Path
): JsonNode | null => {
  if (path.length === 0) return null;

  let current: JsonNode | undefined = children[path[0]];

  for (let depth = 1; depth < path.length; depth += 1) {
    if (
      !current ||
      !('children' in current) ||
      !Array.isArray(current.children)
    ) {
      return null;
    }
    current = current.children[path[depth]];
  }

  return current ?? null;
};

const isPureColumnSizesSplice = (
  mark: Extract<AuthoredMark, { kind: 'format' }>,
  action: 'delete' | 'insert',
  places: readonly number[]
): boolean => {
  const before = Object.hasOwn(mark, 'before') ? mark.before : undefined;
  const after = mark.write.kind === 'set' ? mark.write.value : undefined;
  const placeSet = new Set(places);
  const withoutPlaces = (list: readonly unknown[]) =>
    list.filter((_, index) => !placeSet.has(index));

  if (action === 'delete') {
    if (!Array.isArray(before)) return false;
    if (Array.isArray(after)) {
      return (
        before.length === after.length + places.length &&
        jsonEqual(withoutPlaces(before), after)
      );
    }

    return (
      after === undefined &&
      withoutPlaces(before).every((entry) => entry == null)
    );
  }

  if (!Array.isArray(after)) return false;
  if (Array.isArray(before)) {
    return (
      after.length === before.length + places.length &&
      jsonEqual(withoutPlaces(after), before)
    );
  }

  return (
    before === undefined && withoutPlaces(after).every((entry) => entry == null)
  );
};

const isPureColumnSizesMove = (
  mark: Extract<AuthoredMark, { kind: 'format' }>,
  fromIndex: number,
  toIndex: number,
  count: number
): boolean => {
  const before = Object.hasOwn(mark, 'before') ? mark.before : undefined;
  const after = mark.write.kind === 'set' ? mark.write.value : undefined;

  if (!Array.isArray(before) || !Array.isArray(after)) return false;
  if (before.length !== after.length) return false;

  const moved = before.slice(fromIndex, fromIndex + count);
  const remaining = [
    ...before.slice(0, fromIndex),
    ...before.slice(fromIndex + count),
  ];
  const insertAt = toIndex > fromIndex ? toIndex - count : toIndex;

  if (insertAt < 0 || insertAt > remaining.length) return false;
  const expected = [
    ...remaining.slice(0, insertAt),
    ...moved,
    ...remaining.slice(insertAt),
  ];

  return jsonEqual(expected, after);
};

const isValidColumnSizeEntry = (size: unknown): boolean =>
  size === null ||
  (typeof size === 'number' && Number.isFinite(size) && size > 0);

const matchesSiblingColumnSize = (before: unknown, after: unknown): boolean =>
  jsonEqual(before, after) ||
  (before === null && isValidColumnSizeEntry(after));

const isPureColumnSizesSplit = (
  mark: Extract<AuthoredMark, { kind: 'format' }>,
  extraColumns: number
): boolean => {
  const before = Object.hasOwn(mark, 'before') ? mark.before : undefined;
  const after = mark.write.kind === 'set' ? mark.write.value : undefined;

  if (!Array.isArray(after)) return false;
  if (before === undefined) {
    return (
      extraColumns > 0 &&
      after.length > extraColumns &&
      after.every(isValidColumnSizeEntry)
    );
  }
  if (!Array.isArray(before)) return false;
  if (after.length !== before.length + extraColumns) return false;

  for (let col = 0; col < before.length; col += 1) {
    let siblingsMatch = true;

    for (let i = 0; i < col; i += 1) {
      if (!matchesSiblingColumnSize(before[i], after[i])) {
        siblingsMatch = false;
        break;
      }
    }
    if (!siblingsMatch) continue;
    for (let i = col + 1; i < before.length; i += 1) {
      if (!matchesSiblingColumnSize(before[i], after[i + extraColumns])) {
        siblingsMatch = false;
        break;
      }
    }
    if (siblingsMatch) {
      return true;
    }
  }

  return false;
};

type ClassifiedGridPart = Readonly<{
  memberPaths: readonly Path[];
  part: Extract<AuthoredChangePart, { kind: 'grid' }>;
  root: string;
}>;

const classifyGridChange = (
  list: readonly Occurrence[],
  index: AuthoredChangeLookup
): ClassifiedGridPart | null => {
  const { gridRoles, value } = index;

  if (!gridRoles || !value) return null;

  const active = list.filter(({ mark }) => !writesNothing(mark));

  if (active.length === 0) return null;

  const { root } = active[0];

  if (!active.every((occurrence) => occurrence.root === root)) return null;

  const rootChildren = rootChildrenOf(value, root);

  if (!rootChildren) return null;

  const marksByPath = new Map<string, AuthoredMark[]>();

  for (const occurrence of active) {
    const key = pathKey(occurrence.path);
    const existing = marksByPath.get(key);

    if (existing) existing.push(occurrence.mark);
    else marksByPath.set(key, [occurrence.mark]);
  }

  const directContentMarkKindAt = (
    path: Path
  ): 'delete' | 'insert' | undefined => {
    const listAtPath = marksByPath.get(pathKey(path));

    if (!listAtPath) return undefined;

    let found: 'delete' | 'insert' | undefined;

    for (const mark of listAtPath) {
      if (mark.kind === 'insert' || mark.kind === 'delete') {
        if (found && found !== mark.kind) return undefined;
        found = mark.kind;
      }
    }

    return found;
  };

  const firstPath = active[0].path;
  const grids: Array<Readonly<{ node: JsonNode; path: Path }>> = [];

  for (let depth = 1; depth <= firstPath.length; depth += 1) {
    const candidatePath = firstPath.slice(0, depth);
    const candidate = nodeAtRootPath(rootChildren, candidatePath);

    if (candidate && gridRoles.roleOf(candidate) === 'grid') {
      grids.push({ node: candidate, path: candidatePath });
    }
  }

  const coversAll = (
    gridNode: JsonNode,
    gridPath: Path,
    action: 'delete' | 'insert' | 'merge' | 'move' | 'split',
    memberPaths: readonly Path[],
    columnInfo:
      | Readonly<{ action: 'delete' | 'insert'; places: readonly number[] }>
      | Readonly<{
          action: 'move';
          count: number;
          fromIndex: number;
          toIndex: number;
        }>
      | Readonly<{ action: 'split'; extraColumns: number }>
      | null
  ) => {
    const columnSizesKey =
      columnInfo === null ? null : gridRoles.columnSizesKeyOf(gridNode);
    const allowsBothKinds =
      action === 'move' || action === 'merge' || action === 'split';

    return active.every(({ mark, path }) => {
      if (
        columnInfo !== null &&
        columnSizesKey !== null &&
        mark.kind === 'format' &&
        mark.key === columnSizesKey &&
        pathEquals(path, gridPath)
      ) {
        return columnInfo.action === 'move'
          ? isPureColumnSizesMove(
              mark,
              columnInfo.fromIndex,
              columnInfo.toIndex,
              columnInfo.count
            )
          : columnInfo.action === 'split'
            ? isPureColumnSizesSplit(mark, columnInfo.extraColumns)
            : isPureColumnSizesSplice(
                mark,
                columnInfo.action,
                columnInfo.places
              );
      }

      return (
        (allowsBothKinds
          ? mark.kind === 'delete' || mark.kind === 'insert'
          : mark.kind === action) &&
        memberPaths.some((member) => isSameOrInside(member, path))
      );
    });
  };

  for (const { node: gridNode, path: gridPath } of grids) {
    if (!active.every(({ path }) => isSameOrInside(gridPath, path))) continue;

    const gridType =
      'type' in gridNode && typeof gridNode.type === 'string'
        ? gridNode.type
        : '';
    const gridAction = directContentMarkKindAt(gridPath);

    if (gridAction) {
      if (coversAll(gridNode, gridPath, gridAction, [gridPath], null)) {
        return {
          memberPaths: [gridPath],
          part: {
            action: gridAction,
            count: 1,
            kind: 'grid',
            path: gridPath,
            type: gridType,
            unit: 'grid',
          },
          root,
        };
      }
      continue;
    }

    const classified = classifyGridParts(
      gridNode,
      gridPath,
      gridRoles,
      (_, p) => directContentMarkKindAt(p)
    );

    if (!classified || 'kind' in classified) continue;

    const columnInfo =
      classified.unit === 'column'
        ? classified.action === 'move'
          ? {
              action: 'move' as const,
              count: classified.count,
              fromIndex: classified.fromIndex,
              toIndex: classified.toIndex,
            }
          : {
              action: classified.action,
              places: classified.places,
            }
        : classified.unit === 'cell' &&
            classified.action === 'split' &&
            classified.extraColumns
          ? {
              action: 'split' as const,
              extraColumns: classified.extraColumns,
            }
          : null;

    if (
      coversAll(
        gridNode,
        gridPath,
        classified.action,
        classified.memberPaths,
        columnInfo
      )
    ) {
      return {
        memberPaths: classified.memberPaths,
        part: {
          action: classified.action,
          count: classified.count,
          ...(classified.action === 'move'
            ? { fromIndex: classified.fromIndex, toIndex: classified.toIndex }
            : {}),
          kind: 'grid',
          path: gridPath,
          type: gridType,
          unit: classified.unit,
        },
        root,
      };
    }
  }

  return null;
};

// One change can mark a leaf both deleted and inserted, and an empty text
// inserted at the end of a deleted block touches it from inside.
const apart = (left: Occurrence, right: Occurrence) =>
  left.path.join(',') !== right.path.join(',') &&
  !isInside(left.path, right.path) &&
  !isInside(right.path, left.path);

// Runs close at each change's edge, while a deletion stays open across it so
// the next change's touching insertion replaces it.
const foldParts = (index: AuthoredChangeLookup, ids: readonly string[]) => {
  const lists = ids.map((id) => index.occurrences.get(id) ?? []);
  const { hasCoveredAncestor, isCovered, isDeleted, markSeen } = contentMarks(
    lists.flat()
  );
  const parts: AuthoredChangePart[] = [];
  const open: {
    deletionEnd: Occurrence | null;
    run: {
      action: 'delete' | 'insert';
      first: Occurrence;
      last: Occurrence;
      nodes: Node[];
      range: Range;
    } | null;
  } = { deletionEnd: null, run: null };
  const flush = () => {
    const { deletionEnd, run } = open;

    if (!run) return;

    const previous = parts.at(-1);
    const slice = sliceOf(run.nodes);

    if (
      run.action === 'insert' &&
      previous?.kind === 'content' &&
      previous.action === 'delete' &&
      deletionEnd &&
      touches(deletionEnd, run.first) &&
      apart(deletionEnd, run.first) &&
      !isDeleted(run.first)
    ) {
      parts[parts.length - 1] = {
        ...previous,
        action: 'replace',
        after: slice,
        range: { anchor: previous.range.anchor, focus: run.range.focus },
      };
    } else {
      parts.push({
        action: run.action,
        after: run.action === 'insert' ? slice : null,
        before: run.action === 'delete' ? slice : null,
        kind: 'content',
        range: run.range,
      });
    }
    open.deletionEnd = run.action === 'delete' ? run.last : null;
    open.run = null;
  };

  for (const list of lists) {
    const gridPart = classifyGridChange(list, index);

    if (gridPart) {
      flush();
      const gridActions: ReadonlyArray<'delete' | 'insert'> =
        gridPart.part.action === 'delete' || gridPart.part.action === 'insert'
          ? [gridPart.part.action]
          : ['delete', 'insert'];
      const uncovered = gridPart.memberPaths.filter((memberPath) =>
        gridActions.some(
          (act) => !hasCoveredAncestor(gridPart.root, act, memberPath)
        )
      );

      if (uncovered.length > 0) {
        for (const memberPath of uncovered) {
          for (const act of gridActions) {
            markSeen(gridPart.root, act, memberPath);
          }
        }
        parts.push(gridPart.part);
      }
      continue;
    }

    const moveGroups = new Map<
      string,
      { from: Occurrence[]; to: Occurrence[] }
    >();

    for (const occurrence of list) {
      if (writesNothing(occurrence.mark)) continue;
      const moveId = moveOf(occurrence.mark);

      if (moveId === undefined) continue;
      if (
        (occurrence.mark.kind === 'delete' ||
          occurrence.mark.kind === 'insert') &&
        hasCoveredAncestor(
          occurrence.root,
          occurrence.mark.kind,
          occurrence.path
        )
      ) {
        continue;
      }
      const bucket = moveGroups.get(moveId) ?? { from: [], to: [] };

      if (occurrence.mark.kind === 'delete') bucket.from.push(occurrence);
      else if (occurrence.mark.kind === 'insert') bucket.to.push(occurrence);
      moveGroups.set(moveId, bucket);
    }

    const pairedMoveOccurrences = new Set<Occurrence>();
    const emittedMoves = new Set<string>();

    for (const [moveId, bucket] of moveGroups) {
      if (bucket.from.length > 0 && bucket.to.length > 0) {
        for (const occ of bucket.from) pairedMoveOccurrences.add(occ);
        for (const occ of bucket.to) pairedMoveOccurrences.add(occ);
      } else {
        moveGroups.delete(moveId);
      }
    }

    for (const occurrence of list) {
      const { mark, node, path } = occurrence;

      if (isCovered(occurrence) || writesNothing(mark)) continue;
      if (pairedMoveOccurrences.has(occurrence)) {
        const moveId = moveOf(mark);

        if (moveId !== undefined && !emittedMoves.has(moveId)) {
          emittedMoves.add(moveId);
          flush();
          const bucket = moveGroups.get(moveId);

          if (!bucket || bucket.from.length === 0 || bucket.to.length === 0) {
            continue;
          }
          const firstFrom = bucket.from[0];
          const lastFrom = bucket.from.at(-1) ?? firstFrom;
          const firstTo = bucket.to[0];
          const lastTo = bucket.to.at(-1) ?? firstTo;
          const sourceId = isText(firstFrom.node)
            ? undefined
            : (storedElementIdOf(firstFrom.node as JsonNode) ?? undefined);
          const parentPath = firstFrom.path.slice(0, -1);
          const parentNode =
            index.value && parentPath.length > 0
              ? (() => {
                  const children = rootChildrenOf(index.value, firstFrom.root);

                  return children ? nodeAtRootPath(children, parentPath) : null;
                })()
              : null;
          const unit = isText(firstFrom.node)
            ? ('text' as const)
            : parentNode &&
                'children' in parentNode &&
                Array.isArray(parentNode.children) &&
                parentNode.children.some((child) => isText(child as Node))
              ? ('inline' as const)
              : ('block' as const);

          parts.push({
            content: sliceOf(bucket.from.map((occ) => occ.node)),
            fromPath: firstFrom.path,
            fromRange: {
              anchor: rangeOf(firstFrom).anchor,
              focus: rangeOf(lastFrom).focus,
            },
            fromRoot: firstFrom.root,
            kind: 'move',
            moveId,
            ...(sourceId !== undefined ? { sourceId } : {}),
            toPath: firstTo.path,
            toRange: {
              anchor: rangeOf(firstTo).anchor,
              focus: rangeOf(lastTo).focus,
            },
            toRoot: firstTo.root,
            unit,
          });
        }
        continue;
      }
      if (mark.kind === 'insert' || mark.kind === 'delete') {
        const range = rangeOf(occurrence);

        const { run } = open;

        if (run?.action === mark.kind && touches(run.last, occurrence)) {
          run.nodes.push(node);
          run.last = occurrence;
          run.range = { anchor: run.range.anchor, focus: range.focus };
          continue;
        }
        flush();
        open.run = {
          action: mark.kind,
          first: occurrence,
          last: occurrence,
          nodes: [node],
          range,
        };
        continue;
      }
      flush();
      if (mark.kind === 'format') {
        parts.push({
          after:
            mark.write.kind === 'set' ? { [mark.key]: mark.write.value } : {},
          before: Object.hasOwn(mark, 'before')
            ? { [mark.key]: mark.before }
            : {},
          kind: 'properties',
          nodeKind: isText(node) ? 'text' : 'element',
          path,
        });
      } else if (
        mark.kind === 'join' ||
        mark.kind === 'joined' ||
        mark.kind === 'split'
      ) {
        parts.push({
          action: mark.kind === 'joined' ? 'join' : mark.kind,
          at: rangeOf(occurrence).anchor,
          kind: 'boundary',
        });
      } else {
        parts.push({
          action: mark.kind,
          kind: 'enclosure',
          path,
          type: typeof node.type === 'string' ? node.type : '',
        });
      }
    }
    flush();
  }

  return parts;
};

const movedInEditingAuthorsOf = (
  index: AuthoredChangeLookup,
  ids: readonly string[]
): readonly string[] => {
  const authors = new Set<string>();

  for (const id of ids) {
    const list = index.occurrences.get(id);
    if (!list) continue;
    const incarnations = new Set(list.map(({ mark }) => incarnationOf(mark)));

    for (const { node } of list) {
      for (const member of readMembers(node)) {
        if (isMovedMember(member) && incarnations.has(member.of)) {
          authors.add(member.author);
        }
      }
    }
  }

  return [...authors].sort();
};

export const readAuthoredDetails = (
  index: AuthoredChangeLookup,
  id: string
): AuthoredChangeDetails | null => {
  const change = index.changes.get(id);

  if (!change) return null;

  const movedInEditing = movedInEditingAuthorsOf(index, [id]);

  return Object.freeze({
    change,
    ...(movedInEditing.length > 0
      ? { movedInEditing: Object.freeze(movedInEditing) }
      : {}),
    parts: Object.freeze(foldParts(index, [id])),
  });
};

export const readAuthoredGroupDetails = (
  index: AuthoredChangeLookup,
  ids: readonly string[]
): AuthoredGroupDetails => {
  const parts: AuthoredGroupPart[] = [];
  const shown = new Set<string>();

  for (const part of foldParts(index, ids)) {
    if (part.kind !== 'properties') {
      parts.push(part);
      continue;
    }

    const { after, before } = part;
    const key = canonicalJsonKey([before, after]);

    if (shown.has(key)) continue;
    shown.add(key);
    parts.push({ after, before, kind: 'properties' });
  }

  const movedInEditing = movedInEditingAuthorsOf(index, ids);

  return Object.freeze({
    changes: Object.freeze(ids.flatMap((id) => index.changes.get(id) ?? [])),
    ...(movedInEditing.length > 0
      ? { movedInEditing: Object.freeze(movedInEditing) }
      : {}),
    parts: Object.freeze(parts),
  });
};

/**
 * The kernel's cards: adjacent pending changes by one author, each card's
 * changes in document order and the cards in the order the document shows
 * them. The review ledger's card sequence must give the same cards.
 *
 * @internal
 */
export const groupAuthoredChanges = (
  index: AuthoredChangeIndex
): ReadonlyArray<readonly AuthoredChange[]> => {
  const groups: Array<{ changes: AuthoredChange[]; last: Occurrence }> = [];
  const placed = [...index.changes.values()].flatMap((change) => {
    const list = index.occurrences.get(change.id) ?? [];
    const first = list[0];
    const last = list.at(-1);

    if (!first || !last) return [];

    const end =
      list.find(
        (occurrence) =>
          isContent(occurrence.mark) &&
          occurrence.root === last.root &&
          (isInside(occurrence.path, last.path) ||
            occurrence.path.join(',') === last.path.join(','))
      ) ?? last;

    return [{ change, first, last: end }];
  });

  for (const { change, first, last } of placed.sort((left, right) =>
    compareOccurrences(left.first, right.first)
  )) {
    const group = groups.at(-1);

    if (
      group &&
      group.changes[0].authorId === change.authorId &&
      continues(group.last, first)
    ) {
      group.changes.push(change);
      group.last = last;
    } else {
      groups.push({ changes: [change], last });
    }
  }

  return groups.map(({ changes }) => changes);
};

const compareOccurrences = (left: Occurrence, right: Occurrence) => {
  if (left.root !== right.root) {
    return left.root === 'main'
      ? -1
      : right.root === 'main'
        ? 1
        : left.root < right.root
          ? -1
          : 1;
  }

  for (
    let depth = 0;
    depth < Math.min(left.path.length, right.path.length);
    depth++
  ) {
    if (left.path[depth] !== right.path[depth]) {
      return left.path[depth] - right.path[depth];
    }
  }

  return left.path.length - right.path.length;
};
