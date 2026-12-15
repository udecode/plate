import type { NamedRootKey, NodeKey } from '../interfaces/editor';
import type { Descendant } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { getDefined } from '../internal/get-defined';
import {
  emptyRangeMap,
  type RangeMap,
  rangeMapDelete,
  rangeMapDeleteRuns,
  rangeMapForEach,
  rangeMapFromSorted,
  rangeMapGet,
  rangeMapNodeCount,
  rangeMapSet,
} from './range-map';
import {
  emptyUniqueHashMap,
  hashMapDelete,
  hashMapDiff,
  hashMapForEach,
  hashMapGet,
  hashMapSet,
  type UniqueHashMap,
  uniqueKeyOf,
  uniqueLookupKeyOf,
} from './unique-hash-map';
import { countCoreWork } from './work';

const WIDTH = 32;
const MIN = 16;

const isBase36Char = (code: number) =>
  (code >= 48 && code <= 57) || (code >= 97 && code <= 122);

const parseLiveKeyOrdinal = (nodeKey: NodeKey): number => {
  if (nodeKey.charCodeAt(0) !== 114) return -1;
  const colon = nodeKey.indexOf(':n', 1);

  if (colon <= 1 || colon + 2 >= nodeKey.length) return -1;
  for (let i = 1; i < colon; i++) {
    if (!isBase36Char(nodeKey.charCodeAt(i))) return -1;
  }

  let value = 0;

  for (let i = colon + 2; i < nodeKey.length; i++) {
    const code = nodeKey.charCodeAt(i);

    if (code < 48 || code > 57) return -1;
    value = value * 10 + (code - 48);
  }

  return Number.isSafeInteger(value) ? value : -1;
};

const INVALID_KEY_SLOT = -1;

// Encodes live ordinals as >= 0 and spare ordinals as -(ord + 2) so lookups stay allocation- and global-free.
const resolveKeySlot = (nodeKey: NodeKey): number => {
  const liveOrdinal = parseLiveKeyOrdinal(nodeKey);

  if (liveOrdinal >= 0) return liveOrdinal;
  if (nodeKey.startsWith('p')) {
    const ordinal = Number(nodeKey.slice(1));

    if (
      Number.isSafeInteger(ordinal) &&
      ordinal >= 0 &&
      `p${ordinal}` === nodeKey
    ) {
      const encoded = ordinal * 2;

      return encoded <= Number.MAX_SAFE_INTEGER - 2
        ? -(encoded + 2)
        : INVALID_KEY_SLOT;
    }

    return INVALID_KEY_SLOT;
  }
  if (nodeKey.startsWith('d')) {
    const ordinal = Number.parseInt(nodeKey.slice(1), 36);

    if (
      Number.isSafeInteger(ordinal) &&
      ordinal >= 0 &&
      `d${ordinal.toString(36)}` === nodeKey
    ) {
      const encoded = ordinal * 2 + 1;

      return encoded <= Number.MAX_SAFE_INTEGER - 2
        ? -(encoded + 2)
        : INVALID_KEY_SLOT;
    }

    return INVALID_KEY_SLOT;
  }

  return INVALID_KEY_SLOT;
};

const TYPE_ADDRESSES = new Map<string, number>();
const ADDRESS_TO_TYPE: string[] = [];
const KIND_MASKS: bigint[] = [];

const typeAddress = (type: string) => {
  let address = TYPE_ADDRESSES.get(type);

  if (address === undefined) {
    address = TYPE_ADDRESSES.size;
    TYPE_ADDRESSES.set(type, address);
    ADDRESS_TO_TYPE.push(type);
    KIND_MASKS.push(1n << BigInt(address));
  }

  return address;
};

const kindMask = (kind: number): bigint =>
  kind < 0 ? 0n : (KIND_MASKS[kind] ?? 1n << BigInt(kind));

export type KeyOf = (node: Descendant, path: Path) => NodeKey | null;

const NO_TREE = -1;
const NO_PARENT_PAGE = -1;
const SOLE_CHILD_PAGE = -2;
export const ROOT_LIST = -1;
const TEXT_KIND = -1;

type SoleHolder = number;
type Holders = SoleHolder | RangeMap<true>;

const addHolder = (
  holders: Holders | undefined,
  cell: number,
  edit: object
): Holders => {
  if (holders === undefined || holders === cell) return cell;
  if (typeof holders === 'number') {
    let set = rangeMapSet(
      emptyRangeMap<true>(),
      holders,
      true,
      edit,
      'uniqueHolderSlotsCopied'
    );

    set = rangeMapSet(set, cell, true, edit, 'uniqueHolderSlotsCopied');

    return set;
  }

  return rangeMapSet(holders, cell, true, edit, 'uniqueHolderSlotsCopied');
};

const dropHolder = (
  holders: Holders,
  cell: number,
  edit: object
): Holders | undefined => {
  if (typeof holders === 'number') {
    return holders === cell ? undefined : holders;
  }
  const rest = rangeMapDelete(holders, cell, edit, 'uniqueHolderSlotsCopied');

  if (rest.size === 0) return undefined;
  if (rest.size === 1) {
    let sole: number | undefined;

    rangeMapForEach(rest, (_, address) => {
      sole = address;
    });

    return sole;
  }

  return rest;
};

const forEachHolder = (holders: Holders, visit: (cell: number) => void) => {
  if (typeof holders === 'number') {
    visit(holders);
    return;
  }
  rangeMapForEach(holders, (_, cell) => visit(cell));
};

export type ContentRootSlots = Readonly<{
  byType: ReadonlyMap<string, readonly string[]>;
  signature: string;
}>;

export type OwnerPlace = Readonly<{
  childRoot: NamedRootKey;
  path: Path;
  slot: string;
}>;

export const NO_ROOT_OWNERS: readonly OwnerPlace[] = Object.freeze([]);

const rootNameAt = (childRoots: unknown, slot: string): NamedRootKey | null => {
  if (!childRoots || typeof childRoots !== 'object') return null;
  if (!Object.hasOwn(childRoots, slot)) return null;
  const value = (childRoots as Record<string, unknown>)[slot];

  return typeof value === 'string' && value.length > 0 && value !== 'main'
    ? value
    : null;
};

export const sameNamedRoots = (
  before: unknown,
  after: unknown,
  slots: readonly string[]
) =>
  slots.every((slot) => rootNameAt(before, slot) === rootNameAt(after, slot));

const OWNER_KINDS = new WeakMap<ContentRootSlots, ReadonlySet<number>>();

const ownerKindsOf = (contentRoots: ContentRootSlots) => {
  let kinds = OWNER_KINDS.get(contentRoots);

  if (!kinds) {
    kinds = new Set([...contentRoots.byType.keys()].map(typeAddress));
    OWNER_KINDS.set(contentRoots, kinds);
  }
  return kinds;
};

const sumNumbers = (values: readonly number[]): number => {
  let sum = 0;

  for (const v of values) sum += v;
  return sum;
};

const pageLength = (row: Page): number =>
  row.leaf ? row.items.length : sumNumbers(row.counts);

const heldOfNode = (
  node: Descendant,
  kind: number,
  uniqueProperties: readonly string[]
): ReadonlyArray<string | null> | null => {
  const count = uniqueProperties.length;

  if (kind === TEXT_KIND || count === 0) return null;
  if (count === 1) {
    const key = uniqueKeyOf(node[uniqueProperties[0]]);

    return key === null ? null : [key];
  }
  let held: Array<string | null> | null = null;

  for (let at = 0; at < count; at += 1) {
    const key = uniqueKeyOf(node[uniqueProperties[at]]);

    if (key === null) continue;
    if (!held) held = new Array<string | null>(count).fill(null);
    held[at] = key;
  }

  return held;
};

const holdUniqueValue = (
  holders: Array<UniqueHashMap<Holders>>,
  at: number,
  key: string,
  cell: number,
  edit: object
) => {
  countCoreWork('uniqueHolderWrites');
  const map = holders[at];

  holders[at] = hashMapSet(
    map,
    key,
    addHolder(hashMapGet(map, key), cell, edit),
    edit
  );
};

const packBranchLevels = (
  initialPages: number[],
  initialCounts: number[],
  initialSums: TypeSummary[],
  emitBranch: (
    items: number[],
    counts: number[],
    childSummaries: TypeSummary[],
    summary: TypeSummary
  ) => number
): Readonly<{ address: number; summary: TypeSummary }> => {
  let levelPages = initialPages;
  let levelCounts = initialCounts;
  let levelSums = initialSums;

  while (levelPages.length > 1) {
    const branchCount =
      levelPages.length <= WIDTH ? 1 : Math.ceil(levelPages.length / BULK_PACK);
    const base = Math.floor(levelPages.length / branchCount);
    const rem = levelPages.length % branchCount;
    const nextPages = new Array<number>(branchCount);
    const nextCounts = new Array<number>(branchCount);
    const nextSums = new Array<TypeSummary>(branchCount);
    let cursor = 0;

    for (let i = 0; i < branchCount; i += 1) {
      const len = base + (i < rem ? 1 : 0);
      const end = cursor + len;
      const items = levelPages.slice(cursor, end);
      const childCounts = levelCounts.slice(cursor, end);
      const childSummaries = levelSums.slice(cursor, end);
      const sum = summarizeList(childSummaries);

      nextPages[i] = emitBranch(items, childCounts, childSummaries, sum);
      nextCounts[i] = sumNumbers(childCounts);
      nextSums[i] = sum;
      cursor = end;
    }

    levelPages = nextPages;
    levelCounts = nextCounts;
    levelSums = nextSums;
  }

  return { address: levelPages[0], summary: levelSums[0] };
};

type TypeSummary = Readonly<{ count: number; mask: bigint }>;

const sameSummary = (a: TypeSummary, b: TypeSummary): boolean =>
  a.mask === b.mask && a.count === b.count;

type Cell = Readonly<{
  /**
   * When `sole` is true, holds the single child's cell address directly
   * (no Page allocated). Otherwise `NO_TREE` (-1) or a Page address.
   */
  children: number;
  held: ReadonlyArray<string | null> | null;
  key: NodeKey | null;
  kind: number;
  /** Parent cell address when `page === SOLE_CHILD_PAGE`, else ignored. */
  owner: number;
  page: number;
  sole: boolean;
  sum: TypeSummary;
}>;

const EMPTY_SUBS: readonly TypeSummary[] = Object.freeze([]);
const BULK_PACK = 28;

type Page = Readonly<{
  counts: readonly number[];
  items: readonly number[];
  leaf: boolean;
  owner: number;
  subs: readonly TypeSummary[];
  sum: TypeSummary;
  up: number;
}>;

class OwnerOrderVersion {
  private readonly guards = 'owner order';
}

class PlacementVersion {
  private readonly guards = 'owner paths';
}

export type Topology = Readonly<{
  cells: RangeMap<Cell>;
  contentRoots: ContentRootSlots;
  /** For each unique property, the cells that hold each value's key. */
  holders: ReadonlyArray<UniqueHashMap<Holders>>;
  keys: RangeMap<number>;
  ownerOrder: OwnerOrderVersion;
  pages: RangeMap<Page>;
  placement: PlacementVersion;
  spareKeys: RangeMap<number>;
  top: number;
  uniqueProperties: readonly string[];
}>;

let nextCellAddress = 0;
let nextPageAddress = 0;

const takeCellAddress = () => {
  nextCellAddress += 1;
  return nextCellAddress - 1;
};

const takePageAddress = () => {
  nextPageAddress += 1;
  return nextPageAddress - 1;
};

const isText = (node: Descendant) =>
  typeof (node as { text?: unknown }).text === 'string';

export const childrenOfNode = (
  node: Descendant
): readonly Descendant[] | null =>
  'children' in node && Array.isArray(node.children)
    ? (node.children as readonly Descendant[])
    : null;

const elementKind = (node: Descendant) =>
  isText(node)
    ? TEXT_KIND
    : typeAddress(
        typeof (node as { type?: unknown }).type === 'string'
          ? (node as { type: string }).type
          : ''
      );

type TopologyReadSource = Readonly<{
  cells: RangeMap<Cell>;
  keys: RangeMap<number>;
  pages: RangeMap<Page>;
  spareKeys: RangeMap<number>;
  top: number;
}>;

const keyCell = (
  source: TopologyReadSource,
  nodeKey: NodeKey
): number | undefined => {
  const slot = resolveKeySlot(nodeKey);

  if (slot === INVALID_KEY_SLOT) return undefined;

  return slot >= 0
    ? rangeMapGet(source.keys, slot)
    : rangeMapGet(source.spareKeys, -slot - 2);
};

const readCell = (source: TopologyReadSource, address: number): Cell => {
  const cell = rangeMapGet(source.cells, address);

  if (!cell) throw new Error(`Identity cell ${address} is missing.`);
  return cell;
};

const readPage = (source: TopologyReadSource, address: number): Page => {
  countCoreWork('identityPagesExamined');
  const page = rangeMapGet(source.pages, address);

  if (!page) throw new Error(`Identity page ${address} is missing.`);
  return page;
};

const readCellOfKey = (
  source: TopologyReadSource,
  nodeKey: NodeKey
): number | undefined => {
  const cell = keyCell(source, nodeKey);

  return cell !== undefined && readCell(source, cell).key === nodeKey
    ? cell
    : undefined;
};

const readPageCount = (source: TopologyReadSource, page: number): number =>
  pageLength(readPage(source, page));

type TreeLeafCursor = {
  base: number;
  rest: number;
};

const readTreeLeaf = (
  source: TopologyReadSource,
  tree: number,
  index: number,
  cursor: TreeLeafCursor
): Page | undefined => {
  let row = readPage(source, tree);
  let base = 0;
  let rest = index;

  while (!row.leaf) {
    let child = 0;

    while (child < row.counts.length && rest >= row.counts[child]) {
      const c = row.counts[child];

      rest -= c;
      base += c;
      child += 1;
    }
    if (child === row.counts.length) return undefined;
    row = readPage(source, row.items[child]);
  }

  cursor.base = base;
  cursor.rest = rest;
  return row;
};

const readTreeAt = (
  source: TopologyReadSource,
  tree: number,
  index: number
): number | undefined => {
  let row = readPage(source, tree);
  let rest = index;

  while (!row.leaf) {
    let child = 0;

    while (child < row.counts.length && rest >= row.counts[child]) {
      rest -= row.counts[child];
      child += 1;
    }
    if (child === row.counts.length) return undefined;
    row = readPage(source, row.items[child]);
  }

  return row.items[rest];
};

const descendFromCell = (
  source: TopologyReadSource,
  startCell: number,
  path: Path
): number | undefined => {
  let cell = startCell;

  for (let depth = 1; depth < path.length; depth += 1) {
    const row = readCell(source, cell);
    const index = path[depth];

    if (row.sole) {
      if (index !== 0) return undefined;
      cell = row.children;
    } else if (row.children === NO_TREE) {
      return undefined;
    } else {
      const next = readTreeAt(source, row.children, index);

      if (next === undefined) return undefined;
      cell = next;
    }
  }

  return cell;
};

const readCellAt = (
  source: TopologyReadSource,
  path: Path
): number | undefined => {
  if (path.length === 0 || source.top === NO_TREE) return undefined;
  const cell = readTreeAt(source, source.top, path[0]);

  return cell === undefined ? undefined : descendFromCell(source, cell, path);
};

const readLocate = (source: TopologyReadSource, cell: number) => {
  const cellRow = readCell(source, cell);
  let pageAddress = cellRow.page;

  if (pageAddress === SOLE_CHILD_PAGE) {
    return { index: 0, owner: cellRow.owner };
  }

  let row = readPage(source, pageAddress);
  let index = row.items.indexOf(cell);

  if (index < 0) throw new Error(`Identity cell ${cell} is not in its page.`);
  while (row.up !== NO_PARENT_PAGE) {
    const parent = readPage(source, row.up);
    const at = parent.items.indexOf(pageAddress);

    for (let child = 0; child < at; child += 1) index += parent.counts[child];
    pageAddress = row.up;
    row = parent;
  }

  return { index, owner: row.owner };
};

const readRawPathOfCell = (
  source: TopologyReadSource,
  cell: number
): number[] => {
  const path: number[] = [];
  let current = cell;

  while (true) {
    const { index, owner } = readLocate(source, current);

    path.push(index);
    if (owner === ROOT_LIST) break;
    current = owner;
  }

  return path.reverse();
};

const readPathOfCell = (source: TopologyReadSource, cell: number): Path =>
  Object.freeze(readRawPathOfCell(source, cell));

const forEachCellOf = (
  source: TopologyReadSource,
  tree: number,
  visit: (cell: number, index: number) => void
) => {
  let index = 0;
  const walk = (address: number) => {
    const row = readPage(source, address);

    if (row.leaf) {
      for (const item of row.items) {
        visit(item, index);
        index += 1;
      }
      return;
    }
    for (const item of row.items) walk(item);
  };

  walk(tree);
};

const addChildSummary = (
  kind: number,
  child: TypeSummary | null
): TypeSummary => ({
  count: (kind === TEXT_KIND ? 0 : 1) + (child?.count ?? 0),
  mask: kindMask(kind) | (child?.mask ?? 0n),
});

const summarizeItems = <T>(
  items: readonly T[],
  read: (item: T) => TypeSummary
): TypeSummary => {
  let mask = 0n;
  let count = 0;

  for (const item of items) {
    const row = read(item);

    mask |= row.mask;
    count += row.count;
  }

  return { count, mask };
};

const summarizeCells = (
  source: TopologyReadSource,
  items: readonly number[]
): TypeSummary => summarizeItems(items, (item) => readCell(source, item).sum);

const summarizeList = (summaries: readonly TypeSummary[]): TypeSummary =>
  summarizeItems(summaries, (row) => row);

const EMPTY_CELL_SET: ReadonlySet<number> = new Set();

const compactBulkRangeMap = <V>(
  items: ReadonlyArray<V | undefined>,
  base: number
): RangeMap<V> => {
  const dense: V[] = [];
  const keys: number[] = [];

  for (let i = 0; i < items.length; i += 1) {
    const value = items[i];

    if (value !== undefined) {
      dense.push(value);
      keys.push(base + i);
    }
  }

  return rangeMapFromSorted(dense, (i) => keys[i], null);
};

export class TopologyBuilder {
  private readonly bulk: boolean;
  private readonly bulkCellBase: number = 0;
  private bulkCellCount = 0;
  private readonly bulkCells: Array<Cell | undefined> = [];
  private bulkHasHoles = false;
  private bulkKeyCells: number[] = [];
  private bulkKeyOrds: number[] = [];
  private bulkKeysActive = false;
  private readonly bulkPageBase: number = 0;
  private bulkPageCount = 0;
  private readonly bulkPages: Array<Page | undefined> = [];
  cells: RangeMap<Cell>;
  private contentRoots: ContentRootSlots;
  private readonly droppedPages: number[] = [];
  private edit = {};
  private firstNewCell = nextCellAddress;
  private readonly hasContentRootOwners: boolean;
  private holders: ReadonlyArray<UniqueHashMap<Holders>>;
  private holdersOwned: boolean;
  private readonly inFlightKeys = new Map<number, NodeKey>();
  keys: RangeMap<number>;
  private lastBulkKey = -1;
  private ownerOrder: OwnerOrderVersion;
  pages: RangeMap<Page>;
  private placed = false;
  private placement: PlacementVersion;
  private readonly releasedCells: number[] = [];
  private readonly releasedLiveKeys: number[] = [];
  private readonly releasedSpareKeys: number[] = [];
  private reordered = false;
  spareKeys: RangeMap<number>;
  top: number;
  uniqueProperties: readonly string[];

  constructor(source: Topology);
  constructor(
    source: null,
    uniqueProperties: readonly string[],
    contentRoots: ContentRootSlots,
    bulk?: boolean
  );
  constructor(
    source: Topology | null,
    uniqueProperties?: readonly string[],
    contentRoots?: ContentRootSlots,
    bulk = false
  ) {
    this.bulk = bulk && source === null;
    if (this.bulk) {
      this.bulkCellBase = nextCellAddress;
      this.bulkPageBase = nextPageAddress;
      this.bulkKeysActive = true;
    }
    this.cells = source?.cells ?? emptyRangeMap();
    this.contentRoots = source?.contentRoots ?? getDefined(contentRoots);
    this.uniqueProperties =
      source?.uniqueProperties ?? getDefined(uniqueProperties);
    this.holders =
      source?.holders ??
      this.uniqueProperties.map(() => emptyUniqueHashMap<Holders>());
    this.holdersOwned = source === null;
    this.hasContentRootOwners = ownerKindsOf(this.contentRoots).size > 0;
    this.keys = source?.keys ?? emptyRangeMap();
    this.pages = source?.pages ?? emptyRangeMap();
    this.ownerOrder = source?.ownerOrder ?? new OwnerOrderVersion();
    this.placement = source?.placement ?? new PlacementVersion();
    this.spareKeys = source?.spareKeys ?? emptyRangeMap();
    this.top = source ? source.top : NO_TREE;
  }

  private drainQueue<V>(map: RangeMap<V>, queue: number[]): RangeMap<V> {
    if (queue.length === 0) return map;
    const next = rangeMapDeleteRuns(map, queue, this.edit);

    queue.length = 0;
    return next;
  }

  finish(): Topology {
    if (this.bulk) {
      const cellBase = this.bulkCellBase;
      const pageBase = this.bulkPageBase;

      if (this.releasedCells.length > 0) {
        for (const addr of this.releasedCells) {
          const slot = addr - cellBase;

          if (this.bulkCells[slot] !== undefined) {
            this.bulkCells[slot] = undefined;
            this.bulkCellCount -= 1;
          }
        }
        this.releasedCells.length = 0;
        this.bulkHasHoles = true;
      }
      if (this.droppedPages.length > 0) {
        for (const addr of this.droppedPages) {
          const slot = addr - pageBase;

          if (this.bulkPages[slot] !== undefined) {
            this.bulkPages[slot] = undefined;
            this.bulkPageCount -= 1;
          }
        }
        this.droppedPages.length = 0;
        this.bulkHasHoles = true;
      }
      const cellsHaveHoles =
        this.bulkHasHoles || this.bulkCells.length !== this.bulkCellCount;
      const pagesHaveHoles =
        this.bulkHasHoles || this.bulkPages.length !== this.bulkPageCount;

      this.cells = cellsHaveHoles
        ? compactBulkRangeMap(this.bulkCells, cellBase)
        : rangeMapFromSorted(
            this.bulkCells as Cell[],
            (i) => cellBase + i,
            null
          );
      this.pages = pagesHaveHoles
        ? compactBulkRangeMap(this.bulkPages, pageBase)
        : rangeMapFromSorted(
            this.bulkPages as Page[],
            (i) => pageBase + i,
            null
          );
      if (this.bulkKeysActive) {
        this.bulkKeysActive = false;
        this.keys = rangeMapFromSorted(
          this.bulkKeyCells,
          (i) => this.bulkKeyOrds[i],
          null
        );
      }
    } else {
      this.cells = this.drainQueue(this.cells, this.releasedCells);
      this.pages = this.drainQueue(this.pages, this.droppedPages);
    }
    this.flushPendingKeys();
    if (this.reordered) this.ownerOrder = new OwnerOrderVersion();
    if (this.reordered || this.placed) this.placement = new PlacementVersion();
    this.reordered = false;
    this.placed = false;
    this.firstNewCell = nextCellAddress;
    const topology = Object.freeze({
      cells: this.cells,
      contentRoots: this.contentRoots,
      holders: this.holders,
      keys: this.keys,
      ownerOrder: this.ownerOrder,
      pages: this.pages,
      placement: this.placement,
      spareKeys: this.spareKeys,
      top: this.top,
      uniqueProperties: this.uniqueProperties,
    });

    this.edit = {};
    this.holdersOwned = false;
    return topology;
  }

  private reorderOwnersOf(kind: number) {
    if (
      this.hasContentRootOwners &&
      ownerKindsOf(this.contentRoots).has(kind)
    ) {
      this.reordered = true;
    }
  }

  reorderOwners() {
    this.reordered = true;
  }

  private writableHolders(): Array<UniqueHashMap<Holders>> {
    if (!this.holdersOwned) {
      this.holders = [...this.holders];
      this.holdersOwned = true;
    }

    return this.holders as Array<UniqueHashMap<Holders>>;
  }

  private hold(at: number, key: string, cell: number) {
    holdUniqueValue(this.writableHolders(), at, key, cell, this.edit);
  }

  private holdAll(cell: number, held: Cell['held']) {
    if (!held) return;
    for (let at = 0; at < held.length; at += 1) {
      const key = held[at];

      if (key !== null && key !== undefined) this.hold(at, key, cell);
    }
  }

  private unhold(at: number, key: string, cell: number) {
    countCoreWork('uniqueHolderWrites');
    const map = this.holders[at];
    const rest = dropHolder(getDefined(hashMapGet(map, key)), cell, this.edit);

    this.writableHolders()[at] =
      rest === undefined
        ? hashMapDelete(map, key, this.edit)
        : hashMapSet(map, key, rest, this.edit);
  }

  private heldOf(node: Descendant, kind: number) {
    return heldOfNode(node, kind, this.uniqueProperties);
  }

  cell(address: number) {
    if (this.bulk) {
      return getDefined(this.bulkCells[address - this.bulkCellBase]);
    }

    return readCell(this, address);
  }

  page(address: number) {
    if (this.bulk) {
      countCoreWork('identityPagesExamined');
      return getDefined(this.bulkPages[address - this.bulkPageBase]);
    }

    return readPage(this, address);
  }

  setCell(address: number, cell: Cell) {
    if (this.bulk) {
      const slot = address - this.bulkCellBase;

      if (this.bulkCells[slot] === undefined) this.bulkCellCount += 1;
      this.bulkCells[slot] = cell;
      return;
    }
    this.cells = rangeMapSet(this.cells, address, cell, this.edit);
  }

  setPage(address: number, page: Page) {
    if (this.bulk) {
      const slot = address - this.bulkPageBase;

      if (this.bulkPages[slot] === undefined) this.bulkPageCount += 1;
      this.bulkPages[slot] = page;
      return;
    }
    this.pages = rangeMapSet(this.pages, address, page, this.edit);
  }

  private newPage(
    leaf: boolean,
    owner: number,
    up: number,
    items: readonly number[],
    counts: readonly number[] = [],
    subs: readonly TypeSummary[] = EMPTY_SUBS
  ) {
    const address = takePageAddress();
    const resolvedSubs = leaf ? EMPTY_SUBS : subs;
    const sum = leaf
      ? summarizeCells(this, items)
      : summarizeList(resolvedSubs);

    this.setPage(address, {
      counts,
      items,
      leaf,
      owner,
      subs: resolvedSubs,
      sum,
      up,
    });
    return address;
  }

  private flushPendingKeys() {
    this.keys = this.drainQueue(this.keys, this.releasedLiveKeys);
    this.spareKeys = this.drainQueue(this.spareKeys, this.releasedSpareKeys);
  }

  cellOfKey(nodeKey: NodeKey) {
    this.flushBulkKeys();
    this.flushPendingKeys();
    const cell = keyCell(this, nodeKey);

    if (cell === undefined) return undefined;
    if (this.inFlightKeys.get(cell) === nodeKey) return cell;

    return this.cell(cell).key === nodeKey ? cell : undefined;
  }

  private flushBulkKeys() {
    if (!this.bulkKeysActive) return;
    this.bulkKeysActive = false;
    if (this.bulkKeyOrds.length > 0) {
      this.keys = rangeMapFromSorted(
        this.bulkKeyCells,
        (i) => this.bulkKeyOrds[i],
        this.edit
      );
      this.bulkKeyOrds = [];
      this.bulkKeyCells = [];
    }
  }

  setKey(nodeKey: NodeKey, cell: number) {
    this.flushPendingKeys();
    const slot = resolveKeySlot(nodeKey);

    if (slot === INVALID_KEY_SLOT) {
      throw new Error(`Identity owner cannot address node key ${nodeKey}.`);
    }
    const live = slot >= 0;
    const ord = live ? slot : -slot - 2;

    if (this.bulkKeysActive && live) {
      if (ord > this.lastBulkKey) {
        this.lastBulkKey = ord;
        this.bulkKeyOrds.push(ord);
        this.bulkKeyCells.push(cell);
        return;
      }
      this.flushBulkKeys();
    }

    const map = live ? this.keys : this.spareKeys;
    const held = rangeMapGet(map, ord);

    if (held !== undefined && held !== cell) {
      const heldKey =
        this.inFlightKeys.get(held) ??
        (this.bulk
          ? this.bulkCells[held - this.bulkCellBase]?.key
          : rangeMapGet(this.cells, held)?.key);

      throw new Error(
        `Identity owner already places ${heldKey ?? nodeKey} where ${nodeKey} goes.`
      );
    }
    const next = rangeMapSet(map, ord, cell, this.edit);

    if (live) this.keys = next;
    else this.spareKeys = next;
  }

  deleteKey(nodeKey: NodeKey) {
    const slot = resolveKeySlot(nodeKey);

    if (slot === INVALID_KEY_SLOT) return;
    if (slot >= 0) {
      if (this.bulkKeysActive) {
        const last = this.bulkKeyOrds.length - 1;

        if (last >= 0 && this.bulkKeyOrds[last] === slot) {
          this.bulkKeyOrds.pop();
          this.bulkKeyCells.pop();
          this.lastBulkKey = last > 0 ? this.bulkKeyOrds[last - 1] : -1;
          return;
        }
        this.flushBulkKeys();
      }
      this.releasedLiveKeys.push(slot);
    } else {
      this.releasedSpareKeys.push(-slot - 2);
    }
  }

  private pageSummary(
    leaf: boolean,
    items: readonly number[],
    childSummaries: readonly TypeSummary[]
  ): TypeSummary {
    return leaf ? summarizeCells(this, items) : summarizeList(childSummaries);
  }

  private reparentItems(
    leaf: boolean,
    items: readonly number[],
    page: number,
    owner: number
  ) {
    for (const item of items) {
      if (leaf) this.setCellLocation(item, page, owner);
      else this.setUp(item, page);
    }
  }

  private refreshSummariesUpFromPage(startPage: number) {
    const leafRow = this.page(startPage);
    let summary = this.pageSummary(leafRow.leaf, leafRow.items, leafRow.subs);

    if (sameSummary(leafRow.sum, summary)) return;
    this.setPage(startPage, { ...leafRow, sum: summary });

    let childAddr = startPage;
    let pageAddress = leafRow.up;
    let { owner } = leafRow;

    while (pageAddress !== NO_PARENT_PAGE) {
      const row = this.page(pageAddress);
      const slot = row.items.indexOf(childAddr);
      const subs = [...row.subs];

      if (slot !== -1) subs[slot] = summary;
      const nextSummary = summarizeList(subs);
      const changed = !sameSummary(row.sum, nextSummary);

      this.setPage(pageAddress, { ...row, subs, sum: nextSummary });
      if (!changed) return;
      summary = nextSummary;
      childAddr = pageAddress;
      ({ owner } = row);
      pageAddress = row.up;
    }

    if (owner !== ROOT_LIST) this.refreshCellSummaryUp(owner);
  }

  private refreshCellSummaryUp(cellAddress: number) {
    let current = cellAddress;

    while (current !== ROOT_LIST) {
      const row = this.cell(current);
      const childSummary: TypeSummary | null = row.sole
        ? this.cell(row.children).sum
        : row.children !== NO_TREE
          ? this.page(row.children).sum
          : null;
      const sum = addChildSummary(row.kind, childSummary);

      if (sameSummary(row.sum, sum)) return;
      this.setCell(current, { ...row, sum });

      if (row.page === SOLE_CHILD_PAGE) {
        current = row.owner;
      } else if (row.page >= 0) {
        this.refreshSummariesUpFromPage(row.page);
        return;
      } else {
        return;
      }
    }
  }

  childCountOf(owner: number): number {
    if (owner === ROOT_LIST) {
      return this.top === NO_TREE ? 0 : readPageCount(this, this.top);
    }
    const row = this.cell(owner);

    if (row.sole) return 1;
    if (row.children === NO_TREE) return 0;

    return readPageCount(this, row.children);
  }

  childAt(owner: number, index: number): number | undefined {
    if (owner === ROOT_LIST) {
      return this.top === NO_TREE
        ? undefined
        : readTreeAt(this, this.top, index);
    }
    const row = this.cell(owner);

    if (row.sole) return index === 0 ? row.children : undefined;
    if (row.children === NO_TREE) return undefined;

    return readTreeAt(this, row.children, index);
  }

  private setUp(page: number, up: number) {
    const row = this.page(page);

    if (row.up === up) return;
    countCoreWork('identityLocationsRepaired');
    this.setPage(page, { ...row, up });
  }

  private setCellLocation(cell: number, page: number, owner: number) {
    const row = this.cell(cell);

    if (
      row.page === page &&
      (page !== SOLE_CHILD_PAGE || row.owner === owner)
    ) {
      return;
    }
    countCoreWork('identityLocationsRepaired');
    this.setCell(cell, { ...row, owner, page });
  }

  private setOwnerTree(owner: number, root: number, sole = false) {
    if (owner === ROOT_LIST) {
      this.top = root;
      return;
    }
    countCoreWork('identityLocationsRepaired');
    const row = this.cell(owner);

    this.setCell(owner, { ...row, children: root, sole });
    this.refreshCellSummaryUp(owner);
  }

  private ensureOwnerPage(owner: number): number {
    if (owner === ROOT_LIST) {
      if (this.top === NO_TREE) {
        this.top = this.newPage(true, ROOT_LIST, NO_PARENT_PAGE, []);
      }

      return this.top;
    }
    const row = this.cell(owner);

    if (row.sole) {
      const sole = row.children;
      const page = this.newPage(true, owner, NO_PARENT_PAGE, [sole]);

      this.setCellLocation(sole, page, owner);
      this.setCell(owner, { ...row, children: page, sole: false });

      return page;
    }
    if (row.children === NO_TREE) {
      const page = this.newPage(true, owner, NO_PARENT_PAGE, []);

      this.setCell(owner, { ...row, children: page, sole: false });

      return page;
    }

    return row.children;
  }

  private descend(tree: number, index: number, inserting: boolean) {
    const trail: Array<{ page: number; slot: number }> = [];
    let address = tree;
    let row = this.page(address);
    let rest = index;

    while (!row.leaf) {
      let child = 0;

      while (
        child < row.counts.length - 1 &&
        (inserting ? rest > row.counts[child] : rest >= row.counts[child])
      ) {
        rest -= row.counts[child];
        child += 1;
      }
      trail.push({ page: address, slot: child });
      address = row.items[child];
      row = this.page(address);
    }

    return { leaf: address, offset: rest, trail };
  }

  private updateTrail(
    trail: ReadonlyArray<{ page: number; slot: number }>,
    leafSummary: TypeSummary,
    delta: number
  ) {
    let childSummary = leafSummary;

    for (let i = trail.length - 1; i >= 0; i -= 1) {
      const { page, slot } = trail[i];
      const branch = this.page(page);
      const counts = [...branch.counts];
      const subs = [...branch.subs];

      counts[slot] += delta;
      subs[slot] = childSummary;
      childSummary = this.writePage(page, branch, branch.items, counts, subs);
    }
  }

  private collapseRootToSoleOrEmpty(
    owner: number,
    page: number,
    items: readonly number[]
  ) {
    this.droppedPages.push(page);
    if (items.length === 1) {
      this.setCellLocation(items[0], SOLE_CHILD_PAGE, owner);
      this.setOwnerTree(owner, items[0], true);
    } else {
      this.setOwnerTree(owner, NO_TREE, false);
    }
  }

  insertAt(owner: number, index: number, cell: number) {
    this.placed = true;
    if (cell < this.firstNewCell) this.reordered = true;

    if (owner !== ROOT_LIST) {
      const ownerRow = this.cell(owner);

      if (!ownerRow.sole && ownerRow.children === NO_TREE && index === 0) {
        this.setCellLocation(cell, SOLE_CHILD_PAGE, owner);
        this.setOwnerTree(owner, cell, true);
        return;
      }
    }

    const tree = this.ensureOwnerPage(owner);
    const { leaf, offset, trail } = this.descend(tree, index, true);
    const row = this.page(leaf);

    if (row.items.length >= WIDTH) {
      this.insertRange(owner, index, [cell], true);
      return;
    }

    const items = [...row.items];

    items.splice(offset, 0, cell);
    this.setCellLocation(cell, leaf, owner);
    const summary = this.writePage(leaf, row, items, [], EMPTY_SUBS);

    this.updateTrail(trail, summary, 1);
    if (owner !== ROOT_LIST) this.refreshCellSummaryUp(owner);
  }

  private writePage(
    address: number,
    row: Page,
    items: readonly number[],
    counts: readonly number[],
    subs: readonly TypeSummary[]
  ): TypeSummary {
    const sum = this.pageSummary(row.leaf, items, subs);

    this.setPage(address, { ...row, counts, items, subs, sum });
    return sum;
  }

  private packLeaves(
    total: number,
    owner: number,
    buildLeaf: (
      address: number,
      start: number,
      len: number
    ) => Readonly<{ items: number[]; summary: TypeSummary }>
  ): Readonly<{ address: number; summary: TypeSummary }> {
    const leafCount = total <= WIDTH ? 1 : Math.ceil(total / BULK_PACK);
    const leafBase = Math.floor(total / leafCount);
    const leafRem = total % leafCount;
    const levelPages = new Array<number>(leafCount);
    const levelCounts = new Array<number>(leafCount);
    const levelSums = new Array<TypeSummary>(leafCount);
    let cursor = 0;

    let builtLeaves = 0;

    try {
      for (let leaf = 0; leaf < leafCount; leaf += 1) {
        const len = leafBase + (leaf < leafRem ? 1 : 0);
        const address = takePageAddress();
        const { items, summary } = buildLeaf(address, cursor, len);

        cursor += len;
        this.setPage(address, {
          counts: [],
          items,
          leaf: true,
          owner,
          subs: EMPTY_SUBS,
          sum: summary,
          up: NO_PARENT_PAGE,
        });
        levelPages[leaf] = address;
        levelCounts[leaf] = len;
        levelSums[leaf] = summary;
        builtLeaves = leaf + 1;
      }
    } catch (error) {
      if (this.bulk) this.bulkHasHoles = true;
      for (let k = 0; k < builtLeaves; k += 1) {
        this.dropTree(levelPages[k], (child) =>
          this.release(child, EMPTY_CELL_SET)
        );
      }
      throw error;
    }

    return packBranchLevels(
      levelPages,
      levelCounts,
      levelSums,
      (items, counts, subs, sum) => {
        const branch = takePageAddress();

        this.setPage(branch, {
          counts,
          items,
          leaf: false,
          owner,
          subs,
          sum,
          up: NO_PARENT_PAGE,
        });
        for (const childPage of items) {
          if (this.bulk) {
            const slot = childPage - this.bulkPageBase;

            this.bulkPages[slot] = {
              ...getDefined(this.bulkPages[slot]),
              up: branch,
            };
          } else {
            this.setUp(childPage, branch);
          }
        }
        return branch;
      }
    );
  }

  replaceAt(owner: number, index: number, cell: number): number {
    if (owner !== ROOT_LIST) {
      const ownerRow = this.cell(owner);

      if (ownerRow.sole && index === 0) {
        const previous = ownerRow.children;

        if (previous !== cell && cell < this.firstNewCell) {
          this.reordered = true;
        }
        this.setCellLocation(cell, SOLE_CHILD_PAGE, owner);
        this.setOwnerTree(owner, cell, true);
        return previous;
      }
    }

    const tree = this.ensureOwnerPage(owner);
    const { leaf, offset } = this.descend(tree, index, false);
    const row = this.page(leaf);
    const items = [...row.items];
    const [previous] = items.splice(offset, 1, cell);

    if (previous !== cell && cell < this.firstNewCell) this.reordered = true;
    this.setCellLocation(cell, leaf, owner);
    this.setPage(leaf, { ...row, items });
    this.refreshSummariesUpFromPage(leaf);

    return getDefined(previous);
  }

  deleteAt(owner: number, index: number): number {
    this.placed = true;
    if (owner !== ROOT_LIST) {
      const ownerRow = this.cell(owner);

      if (ownerRow.sole && index === 0) {
        const previous = ownerRow.children;

        this.setOwnerTree(owner, NO_TREE, false);
        return previous;
      }
    }

    const tree = this.ensureOwnerPage(owner);
    const { leaf, offset, trail } = this.descend(tree, index, false);
    const row = this.page(leaf);

    if (trail.length > 0 && row.items.length <= MIN) {
      return getDefined(this.extractRange(owner, index, 1, true)[0]);
    }

    const items = [...row.items];
    const [cell] = items.splice(offset, 1);

    if (owner !== ROOT_LIST && trail.length === 0 && items.length <= 1) {
      this.collapseRootToSoleOrEmpty(owner, leaf, items);
      return getDefined(cell);
    }

    const summary = this.writePage(leaf, row, items, [], EMPTY_SUBS);

    this.updateTrail(trail, summary, -1);
    if (owner !== ROOT_LIST) this.refreshCellSummaryUp(owner);

    return getDefined(cell);
  }

  private pageHeight(address: number): number {
    let h = 0;
    let row = this.page(address);

    while (!row.leaf) {
      h += 1;
      row = this.page(row.items[0]);
    }

    return h;
  }

  private buildPageTree(items: readonly number[], owner: number): number {
    if (items.length === 0) return NO_TREE;

    return this.packLeaves(items.length, owner, (leaf, start, len) => {
      const chunk = items.slice(start, start + len);

      this.reparentItems(true, chunk, leaf, owner);
      return { items: chunk, summary: summarizeCells(this, chunk) };
    }).address;
  }

  private joinPageTrees(left: number, right: number, owner: number): number {
    if (left === NO_TREE) {
      if (right !== NO_TREE) this.setUp(right, NO_PARENT_PAGE);
      return right;
    }
    if (right === NO_TREE) {
      this.setUp(left, NO_PARENT_PAGE);
      return left;
    }

    const hL = this.pageHeight(left);
    const hR = this.pageHeight(right);
    const { first, second } = this.joinPagesRec(left, hL, right, hR, owner);

    if (second === NO_TREE) {
      this.setUp(first, NO_PARENT_PAGE);
      return first;
    }

    const firstRow = this.page(first);
    const secondRow = this.page(second);
    const root = this.newPage(
      false,
      owner,
      NO_PARENT_PAGE,
      [first, second],
      [pageLength(firstRow), pageLength(secondRow)],
      [firstRow.sum, secondRow.sum]
    );

    this.setUp(first, root);
    this.setUp(second, root);
    return root;
  }

  private mergeOrBalanceSiblings(
    left: number,
    leftRow: Page,
    right: number,
    rightRow: Page,
    owner: number
  ): Readonly<{ first: number; merged: boolean; second: number }> {
    const total = leftRow.items.length + rightRow.items.length;
    const { leaf } = leftRow;
    const allItems = [...leftRow.items, ...rightRow.items];
    const allCounts = leaf ? [] : [...leftRow.counts, ...rightRow.counts];
    const allSubs = leaf ? EMPTY_SUBS : [...leftRow.subs, ...rightRow.subs];

    if (total <= WIDTH) {
      this.reparentItems(leaf, rightRow.items, left, owner);
      this.writePage(left, leftRow, allItems, allCounts, allSubs);
      this.droppedPages.push(right);
      return { first: left, merged: true, second: NO_TREE };
    }

    if (leftRow.items.length >= MIN && rightRow.items.length >= MIN) {
      return { first: left, merged: false, second: right };
    }

    const half = total >>> 1;
    const leftLen = leftRow.items.length;

    if (leftLen !== half) {
      this.reparentItems(
        leaf,
        allItems.slice(Math.min(leftLen, half), Math.max(leftLen, half)),
        leftLen < half ? left : right,
        owner
      );
    }

    this.writePage(
      left,
      leftRow,
      allItems.slice(0, half),
      leaf ? [] : allCounts.slice(0, half),
      leaf ? EMPTY_SUBS : allSubs.slice(0, half)
    );
    this.writePage(
      right,
      rightRow,
      allItems.slice(half),
      leaf ? [] : allCounts.slice(half),
      leaf ? EMPTY_SUBS : allSubs.slice(half)
    );
    return { first: left, merged: false, second: right };
  }

  private spliceBranchJoin(
    branch: number,
    row: Page,
    slot: number,
    sub: Readonly<{ first: number; second: number }>,
    owner: number
  ): Readonly<{ first: number; second: number }> {
    const items = [...row.items];
    const counts = [...row.counts];
    const subs = [...row.subs];
    const firstRow = this.page(sub.first);

    items[slot] = sub.first;
    counts[slot] = pageLength(firstRow);
    subs[slot] = firstRow.sum;
    this.setUp(sub.first, branch);
    if (sub.second !== NO_TREE) {
      const secondRow = this.page(sub.second);

      items.splice(slot + 1, 0, sub.second);
      counts.splice(slot + 1, 0, pageLength(secondRow));
      subs.splice(slot + 1, 0, secondRow.sum);
      this.setUp(sub.second, branch);
    }

    if (items.length <= WIDTH) {
      this.writePage(branch, row, items, counts, subs);
      return { first: branch, second: NO_TREE };
    }

    const half = items.length >>> 1;
    const rightItems = items.slice(half);
    const newRight = this.newPage(
      false,
      owner,
      row.up,
      rightItems,
      counts.slice(half),
      subs.slice(half)
    );

    for (const item of rightItems) this.setUp(item, newRight);
    this.writePage(
      branch,
      row,
      items.slice(0, half),
      counts.slice(0, half),
      subs.slice(0, half)
    );
    return { first: branch, second: newRight };
  }

  private joinPagesRec(
    left: number,
    hL: number,
    right: number,
    hR: number,
    owner: number
  ): Readonly<{ first: number; second: number }> {
    if (hL === hR) {
      return this.mergeOrBalanceSiblings(
        left,
        this.page(left),
        right,
        this.page(right),
        owner
      );
    }

    const descendLeft = hL > hR;
    const branch = descendLeft ? left : right;
    const row = this.page(branch);
    const slot = descendLeft ? row.items.length - 1 : 0;
    const sub = descendLeft
      ? this.joinPagesRec(row.items[slot], hL - 1, right, hR, owner)
      : this.joinPagesRec(left, hL, row.items[slot], hR - 1, owner);

    return this.spliceBranchJoin(branch, row, slot, sub, owner);
  }

  private wrapBranchSlice(
    row: Page,
    start: number,
    end: number,
    owner: number
  ): number {
    const len = end - start;

    if (len <= 0) return NO_TREE;
    if (len === 1) {
      this.setUp(row.items[start], NO_PARENT_PAGE);
      return row.items[start];
    }
    const items = row.items.slice(start, end);
    const page = this.newPage(
      false,
      owner,
      NO_PARENT_PAGE,
      items,
      row.counts.slice(start, end),
      row.subs.slice(start, end)
    );

    for (const sibling of items) this.setUp(sibling, page);
    return page;
  }

  private splitPageTree(
    tree: number,
    index: number,
    owner: number
  ): Readonly<{ left: number; right: number }> {
    if (tree === NO_TREE) return { left: NO_TREE, right: NO_TREE };
    if (index <= 0) {
      this.setUp(tree, NO_PARENT_PAGE);
      return { left: NO_TREE, right: tree };
    }
    if (index >= readPageCount(this, tree)) {
      this.setUp(tree, NO_PARENT_PAGE);
      return { left: tree, right: NO_TREE };
    }

    const row = this.page(tree);

    if (row.leaf) {
      const leftItems = row.items.slice(0, index);
      const rightItems = row.items.slice(index);

      this.setPage(tree, {
        ...row,
        items: leftItems,
        sum: summarizeCells(this, leftItems),
        up: NO_PARENT_PAGE,
      });
      const rightPage = this.newPage(true, owner, NO_PARENT_PAGE, rightItems);

      this.reparentItems(true, rightItems, rightPage, owner);
      return { left: tree, right: rightPage };
    }

    let childIdx = 0;
    let rest = index;

    while (childIdx < row.counts.length && rest >= row.counts[childIdx]) {
      rest -= row.counts[childIdx];
      childIdx += 1;
    }

    const midChild = row.items[childIdx];

    this.droppedPages.push(tree);
    let sub: Readonly<{ left: number; right: number }>;

    if (rest === 0) {
      this.setUp(midChild, NO_PARENT_PAGE);
      sub = { left: NO_TREE, right: midChild };
    } else {
      sub = this.splitPageTree(midChild, rest, owner);
    }

    return {
      left: this.joinPageTrees(
        this.wrapBranchSlice(row, 0, childIdx, owner),
        sub.left,
        owner
      ),
      right: this.joinPageTrees(
        sub.right,
        this.wrapBranchSlice(row, childIdx + 1, row.items.length, owner),
        owner
      ),
    };
  }

  private dropTree(pageAddr: number, onCell: (cell: number) => void) {
    const row = this.page(pageAddr);

    this.droppedPages.push(pageAddr);
    if (row.leaf) {
      for (const item of row.items) onCell(item);
      return;
    }
    for (const child of row.items) this.dropTree(child, onCell);
  }

  /**
   * Range-aware O(log N) removal of `[lo .. lo + count - 1]` from `owner`'s child
   * list, returning the removed cell addresses in order without per-item deletes.
   */
  extractRange(
    owner: number,
    lo: number,
    count: number,
    forceSplit = false
  ): number[] {
    if (count <= 0) return [];
    this.placed = true;
    if (count === 1 && !forceSplit) return [this.deleteAt(owner, lo)];

    const tree = this.ensureOwnerPage(owner);
    const { left, right: rest } = this.splitPageTree(tree, lo, owner);
    const { left: mid, right } = this.splitPageTree(rest, count, owner);
    const removed: number[] = [];

    if (mid !== NO_TREE) this.dropTree(mid, (cell) => removed.push(cell));

    const joined = this.joinPageTrees(left, right, owner);

    if (owner !== ROOT_LIST && joined !== NO_TREE) {
      const rootRow = this.page(joined);

      if (rootRow.leaf && rootRow.items.length <= 1) {
        this.collapseRootToSoleOrEmpty(owner, joined, rootRow.items);
        return removed;
      }
    }

    if (owner === ROOT_LIST && joined === NO_TREE) {
      this.top = this.newPage(true, ROOT_LIST, NO_PARENT_PAGE, []);
    } else {
      this.setOwnerTree(owner, joined, false);
    }

    return removed;
  }

  /**
   * Range-aware O(log N + cells.length) insertion of `cells` at `lo` in `owner`.
   */
  insertRange(
    owner: number,
    lo: number,
    cells: readonly number[],
    forceSplit = false
  ) {
    if (cells.length === 0) return;
    if (cells.length === 1 && !forceSplit) {
      this.insertAt(owner, lo, cells[0]);
      return;
    }

    this.placed = true;
    for (const cell of cells) {
      if (cell < this.firstNewCell) {
        this.reordered = true;
        break;
      }
    }

    const insertedTree = this.buildPageTree(cells, owner);

    if (this.childCountOf(owner) === 0) {
      if (owner === ROOT_LIST && this.top !== NO_TREE) {
        this.droppedPages.push(this.top);
      }
      this.setOwnerTree(owner, insertedTree, false);
      return;
    }

    const tree = this.ensureOwnerPage(owner);
    const { left, right } = this.splitPageTree(tree, lo, owner);
    const joined = this.joinPageTrees(
      this.joinPageTrees(left, insertedTree, owner),
      right,
      owner
    );

    this.setOwnerTree(owner, joined, false);
  }

  release(cell: number, kept: ReadonlySet<number>) {
    const row = this.cell(cell);

    if (row.key) this.deleteKey(row.key);
    row.held?.forEach((key, at) => {
      if (key !== null) this.unhold(at, key, cell);
    });
    this.reorderOwnersOf(row.kind);
    this.releasedCells.push(cell);

    if (row.sole) {
      if (!kept.has(row.children)) this.release(row.children, kept);
      return;
    }
    if (row.children !== NO_TREE) {
      this.dropTree(row.children, (child) => {
        if (!kept.has(child)) this.release(child, kept);
      });
    }
  }

  private admitNode(
    node: Descendant,
    path: Path,
    keyOf: KeyOf,
    page: number,
    owner: number
  ): Readonly<{ address: number; summary: TypeSummary }> {
    const kind = elementKind(node);
    const nodeKey = keyOf(node, path);
    const cell = takeCellAddress();
    let keyRegistered = false;
    let childSummary: TypeSummary | null = null;
    let children = NO_TREE;
    let soleChild = false;
    let committed = false;

    try {
      if (nodeKey) {
        this.setKey(nodeKey, cell);
        this.inFlightKeys.set(cell, nodeKey);
        keyRegistered = true;
      }
      if (kind !== TEXT_KIND) {
        const childNodes = childrenOfNode(node) ?? [];

        if (childNodes.length > 0) {
          const single = childNodes.length === 1;
          const sub = single
            ? this.admitNode(
                childNodes[0],
                keyOf.length !== 1 ? [...path, 0] : path,
                keyOf,
                SOLE_CHILD_PAGE,
                cell
              )
            : this.admitListInternal(childNodes, cell, path, keyOf);

          children = sub.address;
          soleChild = single;
          childSummary = sub.summary;
        }
      }

      const summary = addChildSummary(kind, childSummary);
      const held = this.heldOf(node, kind);

      this.setCell(cell, {
        children,
        held,
        key: nodeKey,
        kind,
        owner,
        page,
        sole: soleChild,
        sum: summary,
      });
      if (!this.bulk) this.reorderOwnersOf(kind);
      this.holdAll(cell, held);
      committed = true;
      return { address: cell, summary };
    } finally {
      if (keyRegistered && nodeKey) {
        this.inFlightKeys.delete(cell);
        if (!committed) this.deleteKey(nodeKey);
      }
      if (!committed) {
        if (this.bulk) this.bulkHasHoles = true;
        if (children !== NO_TREE) {
          if (soleChild) {
            this.release(children, EMPTY_CELL_SET);
          } else {
            this.dropTree(children, (child) =>
              this.release(child, EMPTY_CELL_SET)
            );
          }
        }
      }
    }
  }

  admit(
    node: Descendant,
    path: Path,
    keyOf: KeyOf,
    page = NO_PARENT_PAGE,
    owner = ROOT_LIST
  ): number {
    return this.admitNode(node, path, keyOf, page, owner).address;
  }

  private admitListInternal(
    nodes: readonly Descendant[],
    owner: number,
    prefix: Path,
    keyOf: KeyOf
  ): Readonly<{ address: number; summary: TypeSummary }> {
    const needsPath = keyOf.length !== 1;

    return this.packLeaves(nodes.length, owner, (address, start, len) => {
      const items = new Array<number>(len);
      const subs = new Array<TypeSummary>(len);
      let admitted = 0;

      try {
        for (let j = 0; j < len; j += 1) {
          const nodeIdx = start + j;
          const sub = this.admitNode(
            nodes[nodeIdx],
            needsPath ? [...prefix, nodeIdx] : prefix,
            keyOf,
            address,
            owner
          );

          items[j] = sub.address;
          subs[j] = sub.summary;
          admitted = j + 1;
        }
      } catch (error) {
        for (let k = 0; k < admitted; k += 1) {
          this.release(items[k], EMPTY_CELL_SET);
        }
        throw error;
      }

      return { items, summary: summarizeList(subs) };
    });
  }

  admitList(
    nodes: readonly Descendant[],
    owner: number,
    prefix: Path,
    keyOf: KeyOf
  ): number {
    return this.admitListInternal(nodes, owner, prefix, keyOf).address;
  }

  stamp(cell: number, node: Descendant) {
    const row = this.cell(cell);
    const kind = elementKind(node);
    const held = this.heldOf(node, kind);
    let changed = false;

    this.reorderOwnersOf(row.kind);
    this.reorderOwnersOf(kind);

    for (let at = 0; at < this.uniqueProperties.length; at += 1) {
      const was = row.held?.[at] ?? null;
      const now = held?.[at] ?? null;

      if (was === now) continue;
      changed = true;
      if (was !== null) this.unhold(at, was, cell);
      if (now !== null) this.hold(at, now, cell);
    }
    if (row.kind === kind && !changed) return;

    this.setCell(cell, { ...row, held, kind });
    if (row.kind !== kind) {
      this.refreshCellSummaryUp(cell);
    }
  }

  reindex(
    uniqueProperties: readonly string[],
    contentRoots: ContentRootSlots,
    nodes: readonly Descendant[]
  ) {
    if (contentRoots.signature !== this.contentRoots.signature) {
      this.reordered = true;
    }
    this.uniqueProperties = uniqueProperties;
    this.contentRoots = contentRoots;
    this.holders = uniqueProperties.map(() => emptyUniqueHashMap<Holders>());
    const visitCell = (cell: number, node: Descendant) => {
      const row = this.cell(cell);
      const held = this.heldOf(node, row.kind);

      if (held || row.held) this.setCell(cell, { ...row, held });
      this.holdAll(cell, held);
      const childNodes = childrenOfNode(node) ?? [];

      if (row.sole) {
        visitCell(row.children, getDefined(childNodes[0]));
      } else if (row.children !== NO_TREE) {
        visitTree(row.children, childNodes);
      }
    };
    const visitTree = (tree: number, list: readonly Descendant[]) => {
      forEachCellOf(this, tree, (cell, at) => {
        visitCell(cell, getDefined(list[at]));
      });
    };

    countCoreWork('wholeListPasses');
    if (this.top !== NO_TREE) visitTree(this.top, nodes);
  }

  rekey(cell: number, nodeKey: NodeKey) {
    const row = this.cell(cell);

    if (row.key === nodeKey) return;
    const nextSlot = resolveKeySlot(nodeKey);

    if (nextSlot === INVALID_KEY_SLOT) {
      throw new Error(`Identity owner cannot address node key ${nodeKey}.`);
    }
    this.setKey(nodeKey, cell);
    if (row.key && resolveKeySlot(row.key) !== nextSlot) {
      this.deleteKey(row.key);
    }
    this.setCell(cell, { ...row, key: nodeKey });
  }

  cellAt(path: Path): number | undefined {
    return readCellAt(this, path);
  }
}

export const topologyKeyAt = (
  topology: Topology,
  path: Path
): NodeKey | null => {
  if (path.length === 0) return null;
  const cell = readCellAt(topology, path);

  return cell === undefined ? null : readCell(topology, cell).key;
};

/**
 * Batch lookup for path-stable updates (e.g. bulk marks over 500 blocks):
 * caches the active root leaf page so sequential top-level paths avoid
 * repeated root B-tree descents.
 */
export const createTopologyKeyReader = (topology: Topology) => {
  let cachedLeafStart = -1;
  let cachedLeafEnd = -1;
  let cachedLeafItems: readonly number[] | null = null;
  const cursor: TreeLeafCursor = { base: 0, rest: 0 };

  return (path: Path): NodeKey | null => {
    if (path.length === 0) return null;
    const index = path[0];
    let topCell: number | undefined;

    if (cachedLeafItems && index >= cachedLeafStart && index < cachedLeafEnd) {
      topCell = cachedLeafItems[index - cachedLeafStart];
    } else if (topology.top !== NO_TREE) {
      const row = readTreeLeaf(topology, topology.top, index, cursor);

      if (row) {
        cachedLeafStart = cursor.base;
        cachedLeafEnd = cursor.base + row.items.length;
        cachedLeafItems = row.items;
        topCell = row.items[cursor.rest];
      }
    }

    if (topCell === undefined) return null;
    const cell = descendFromCell(topology, topCell, path);

    return cell === undefined ? null : readCell(topology, cell).key;
  };
};

export const topologyRootKeys = (topology: Topology): readonly NodeKey[] => {
  if (topology.top === NO_TREE) return [];
  const keys: NodeKey[] = [];

  forEachCellOf(topology, topology.top, (cell) => {
    const { key } = readCell(topology, cell);

    if (key) keys.push(key);
  });

  return keys;
};

export const topologyPathOf = (
  topology: Topology,
  nodeKey: NodeKey
): Path | null => {
  const cell = readCellOfKey(topology, nodeKey);

  return cell === undefined ? null : readPathOfCell(topology, cell);
};

export const topologyEntries = (topology: Topology) => {
  countCoreWork('wholeListPasses');
  const entries: Array<readonly [NodeKey, Path]> = [];
  const visitCell = (cell: number, path: Path) => {
    const row = readCell(topology, cell);

    if (row.key) entries.push(Object.freeze([row.key, path] as const));
    if (row.sole) {
      visitCell(row.children, Object.freeze([...path, 0]));
    } else if (row.children !== NO_TREE) {
      visitTree(row.children, path);
    }
  };
  const visitTree = (tree: number, prefix: readonly number[]) => {
    forEachCellOf(topology, tree, (cell, index) => {
      visitCell(cell, Object.freeze([...prefix, index]));
    });
  };

  if (topology.top !== NO_TREE) visitTree(topology.top, []);
  return Object.freeze(entries);
};

const buildTypeQuery = (types: Iterable<string>): bigint => {
  let mask = 0n;

  for (const type of types) {
    const kind = TYPE_ADDRESSES.get(type);

    if (kind !== undefined) mask |= kindMask(kind);
  }

  return mask;
};

const visitElementsMatching = (
  topology: Topology,
  query: bigint,
  visit: (cell: number, row: Cell, path: Path) => void
) => {
  if (topology.top === NO_TREE || query === 0n) return;

  const visitCell = (cell: number, path: number[]) => {
    const row = readCell(topology, cell);

    if ((row.sum.mask & query) === 0n) return;
    if ((kindMask(row.kind) & query) !== 0n) {
      visit(cell, row, Object.freeze(path.slice()));
    }

    if (row.sole) {
      path.push(0);
      visitCell(row.children, path);
      path.pop();
    } else if (row.children !== NO_TREE) {
      visitPage(row.children, path, 0);
    }
  };

  const visitPage = (
    pageAddr: number,
    path: number[],
    baseIndex: number
  ): number => {
    const page = readPage(topology, pageAddr);

    if ((page.sum.mask & query) === 0n) return baseIndex + pageLength(page);

    if (page.leaf) {
      for (let i = 0; i < page.items.length; i += 1) {
        path.push(baseIndex + i);
        visitCell(page.items[i], path);
        path.pop();
      }

      return baseIndex + page.items.length;
    }

    let cursor = baseIndex;

    for (let i = 0; i < page.items.length; i += 1) {
      const childSummary = page.subs[i];

      if (childSummary && (childSummary.mask & query) !== 0n) {
        visitPage(page.items[i], path, cursor);
      }
      cursor += page.counts[i];
    }

    return cursor;
  };

  visitPage(topology.top, [], 0);
};

export const topologyElements = (
  topology: Topology,
  types: readonly string[]
) => {
  const found: Array<{ path: Path; nodeKey: NodeKey; type: string }> = [];

  visitElementsMatching(
    topology,
    buildTypeQuery(new Set(types)),
    (_cell, row, path) => {
      countCoreWork('identityMembersExamined');
      if (row.key) {
        found.push(
          Object.freeze({
            path,
            nodeKey: row.key,
            type: ADDRESS_TO_TYPE[row.kind] ?? '',
          })
        );
      }
    }
  );

  return found;
};

type OwnerList = Readonly<{
  cellOfPlace: readonly number[];
  places: readonly OwnerPlace[];
}>;

const OWNER_ORDERS = new WeakMap<OwnerOrderVersion, OwnerList>();
const OWNER_PLACES = new WeakMap<PlacementVersion, readonly OwnerPlace[]>();

type TopAt = (index: number) => Descendant;

const nodeAtPath = (topAt: TopAt, path: Path) => {
  let node = topAt(path[0]);

  for (let depth = 1; depth < path.length; depth += 1) {
    node = getDefined(childrenOfNode(node)?.[path[depth]]);
  }
  return node;
};

const orderOwners = (topology: Topology, topAt: TopAt): OwnerList => {
  if (topology.contentRoots.byType.size === 0) {
    return { cellOfPlace: [], places: NO_ROOT_OWNERS };
  }

  const owners: Array<{
    cell: number;
    childRoots: unknown;
    path: Path;
    slots: readonly string[];
  }> = [];

  visitElementsMatching(
    topology,
    buildTypeQuery(topology.contentRoots.byType.keys()),
    (cell, row, path) => {
      const type = ADDRESS_TO_TYPE[row.kind] ?? '';
      const slots = topology.contentRoots.byType.get(type);

      if (!slots) return;
      countCoreWork('identityMembersExamined');
      countCoreWork('ownerPathsResolved');
      const { childRoots } = nodeAtPath(topAt, path);

      if (slots.some((slot) => rootNameAt(childRoots, slot))) {
        owners.push({ cell, childRoots, path, slots });
      }
    }
  );

  if (owners.length === 0) return { cellOfPlace: [], places: NO_ROOT_OWNERS };
  countCoreWork('ownerOrderBuilds');
  const cellOfPlace: number[] = [];
  const places: OwnerPlace[] = [];

  for (const { cell, childRoots, path, slots } of owners) {
    for (const slot of slots) {
      const childRoot = rootNameAt(childRoots, slot);

      if (childRoot === null) continue;
      cellOfPlace.push(cell);
      places.push(Object.freeze({ childRoot, path, slot }));
    }
  }

  return { cellOfPlace, places: Object.freeze(places) };
};

const placeOwners = (topology: Topology, list: OwnerList): OwnerList => {
  let moved: OwnerPlace[] | null = null;
  let cell = -1;
  let path: Path = [];

  list.places.forEach((place, at) => {
    if (list.cellOfPlace[at] !== cell) {
      cell = list.cellOfPlace[at];
      countCoreWork('ownerPathsResolved');
      path = readPathOfCell(topology, cell);
    }
    if (moved) moved.push(Object.freeze({ ...place, path }));
    else if (!PathApi.equals(path, place.path)) {
      moved = list.places.slice(0, at);
      moved.push(Object.freeze({ ...place, path }));
    }
  });

  return moved
    ? { cellOfPlace: list.cellOfPlace, places: Object.freeze(moved) }
    : list;
};

/** `topAt` reads the top-level nodes of the list `topology` indexes. */
export const topologyRootOwners = (
  topology: Topology,
  topAt: TopAt
): readonly OwnerPlace[] => {
  const placed = OWNER_PLACES.get(topology.placement);

  if (placed) return placed;
  const kept = OWNER_ORDERS.get(topology.ownerOrder);
  const list = kept
    ? placeOwners(topology, kept)
    : orderOwners(topology, topAt);

  OWNER_ORDERS.set(topology.ownerOrder, list);
  OWNER_PLACES.set(topology.placement, list.places);
  return list.places;
};

export const reorderRootOwners = (topology: Topology): Topology => {
  const builder = new TopologyBuilder(topology);

  builder.reorderOwners();
  return builder.finish();
};

export const topologyRetained = (topology: Topology) => {
  const memberships =
    topology.top === NO_TREE
      ? 0
      : (rangeMapGet(topology.pages, topology.top)?.sum.count ?? 0);
  const directoryNodes =
    rangeMapNodeCount(topology.keys) +
    rangeMapNodeCount(topology.spareKeys) +
    rangeMapNodeCount(topology.cells) +
    rangeMapNodeCount(topology.pages);
  let depth = 0;

  rangeMapForEach(topology.pages, (page) => {
    let levels = 1;
    let { up } = page;

    while (up !== NO_PARENT_PAGE) {
      levels += 1;
      ({ up } = getDefined(rangeMapGet(topology.pages, up)));
    }
    depth = Math.max(depth, levels);
  });

  return {
    cells: topology.cells.size,
    depth,
    directoryNodes,
    keys: topology.keys.size + topology.spareKeys.size,
    memberships,
    pages: topology.pages.size,
  };
};

/**
 * Bulk cold-mount admission: builds `cells`, `pages`, and `keys` in linear O(N)
 * bottom-up passes via `rangeMapFromSorted` instead of O(N log N) per-node sets,
 * and omits `Page` allocations for all 1-child elements (`soleChild`).
 */
export const admitRoot = (
  rootChildren: Readonly<{
    forEach: (visit: (node: Descendant, index: number) => void) => void;
  }>,
  keyOf: KeyOf,
  uniqueProperties: readonly string[],
  contentRoots: ContentRootSlots,
  countPass = true
): Topology => {
  if (countPass) countCoreWork('wholeListPasses');
  const nodes: Descendant[] = [];

  rootChildren.forEach((child) => nodes.push(child));
  const builder = new TopologyBuilder(
    null,
    uniqueProperties,
    contentRoots,
    true
  );

  builder.top = builder.admitList(nodes, ROOT_LIST, [], keyOf);
  return builder.finish();
};

export const topologyHolding = (
  topology: Topology,
  property: string,
  value: unknown
) => {
  const at = topology.uniqueProperties.indexOf(property);
  const key = uniqueLookupKeyOf(value);
  const holders =
    at === -1 || key === null
      ? undefined
      : hashMapGet(topology.holders[at], key);

  if (holders === undefined) return undefined;
  const holderAt = (cell: number) => ({
    key: readCell(topology, cell).key,
    path: readPathOfCell(topology, cell),
  });

  return {
    all: () => {
      const found: Array<ReturnType<typeof holderAt>> = [];

      forEachHolder(holders, (cell) => found.push(holderAt(cell)));
      return found;
    },
    keyed: (nodeKey: NodeKey) => {
      const cell = readCellOfKey(topology, nodeKey);

      return cell !== undefined && readCell(topology, cell).held?.[at] === key
        ? holderAt(cell)
        : undefined;
    },
    several: typeof holders !== 'number',
  };
};

export const topologyUniqueEntries = (topology: Topology) => {
  const entries: Array<
    Readonly<{ key: string; path: Path | null; property: string }>
  > = [];

  topology.holders.forEach((map, at) => {
    const property = topology.uniqueProperties[at];

    hashMapForEach(map, (key, holders) => {
      forEachHolder(holders, (cell) => {
        const path = rangeMapGet(topology.cells, cell)
          ? readRawPathOfCell(topology, cell)
          : null;

        entries.push({ key, path, property });
      });
    });
  });
  return entries;
};

const VERIFIED_TOPOLOGY_HOLDERS = new WeakSet<Topology>();

export const topologyMatchesUniqueValues = (
  topology: Topology,
  children: Readonly<{
    at: (index: number) => Descendant | undefined;
    length: number;
  }>
): boolean => {
  const { holders, uniqueProperties } = topology;

  if (uniqueProperties.length === 0) return true;
  if (topology.top === NO_TREE) return children.length === 0;

  const holdersVerified = VERIFIED_TOPOLOGY_HOLDERS.has(topology);
  let matched = 0;

  const checkCell = (cell: number, node: Descendant): boolean => {
    const row = rangeMapGet(topology.cells, cell);

    if (!row) return false;
    const childNodes = childrenOfNode(node);

    if (!childNodes) return !row.sole && row.children === NO_TREE;
    const rowHeld = row.held;

    for (let at = 0; at < uniqueProperties.length; at += 1) {
      const value = node[uniqueProperties[at]];
      const expected = rowHeld ? rowHeld[at] : null;

      if (value === undefined) {
        if (expected !== null) return false;
        continue;
      }

      const key =
        typeof value === 'string' && value.charCodeAt(0) !== 1
          ? value
          : uniqueLookupKeyOf(value);

      if (key === null || key !== expected) return false;
      if (!holdersVerified) {
        const held = hashMapGet(holders[at], key);

        if (held === cell) {
          matched += 1;
        } else if (
          held !== undefined &&
          typeof held !== 'number' &&
          rangeMapGet(held, cell) === true
        ) {
          matched += 1;
        } else {
          return false;
        }
      }
    }
    if (childNodes.length === 0) {
      return (
        !row.sole &&
        (row.children === NO_TREE ||
          readPageCount(topology, row.children) === 0)
      );
    }
    if (row.sole) {
      return childNodes.length === 1 && checkCell(row.children, childNodes[0]);
    }

    return row.children !== NO_TREE && checkList(row.children, childNodes);
  };

  const checkPage = (
    pageAddress: number,
    list: Readonly<{
      at: (index: number) => Descendant | undefined;
      length: number;
    }>,
    offset: number
  ): number => {
    const page = readPage(topology, pageAddress);

    if (page.leaf) {
      for (let i = 0; i < page.items.length; i += 1) {
        const node = list.at(offset + i);

        if (!node || !checkCell(page.items[i], node)) return -1;
      }

      return offset + page.items.length;
    }

    let cursor = offset;

    for (const item of page.items) {
      cursor = checkPage(item, list, cursor);
      if (cursor < 0) return -1;
    }

    return cursor;
  };

  const checkList = (
    tree: number,
    list: Readonly<{
      at: (index: number) => Descendant | undefined;
      length: number;
    }>
  ): boolean => {
    if (readPageCount(topology, tree) !== list.length) return false;

    return checkPage(tree, list, 0) === list.length;
  };

  if (!checkList(topology.top, children)) return false;

  if (!holdersVerified) {
    let total = 0;

    for (const map of holders) {
      hashMapForEach(map, (_, held) => {
        total += typeof held === 'number' ? 1 : held.size;
      });
    }
    if (matched !== total) return false;
    VERIFIED_TOPOLOGY_HOLDERS.add(topology);
  }

  return true;
};

/**
 * Calls `changed` for each value that one of two versions of a root's maps
 * holds and the other does not, with whether the later version holds it. It
 * reads only the parts of the maps the versions do not share.
 */
export const topologyUniqueDiff = (
  before: Topology | null,
  after: Topology | null,
  changed: (at: number, key: string, held: boolean) => void
) => {
  const empty = emptyUniqueHashMap<Holders>();

  (after ?? before)?.uniqueProperties.forEach((_, at) => {
    hashMapDiff(
      before?.holders[at] ?? empty,
      after?.holders[at] ?? empty,
      (key, was, now) => {
        if ((was === undefined) !== (now === undefined)) {
          changed(at, key, now !== undefined);
        }
      }
    );
  });
};

export const topologyChangedHolders = (
  before: Topology | null,
  after: Topology,
  held: (property: string, path: Path) => void
) => {
  after.uniqueProperties.forEach((property, at) => {
    hashMapDiff(
      before?.holders[at] ?? emptyUniqueHashMap<Holders>(),
      after.holders[at],
      (_, __, now) => {
        if (now === undefined) return;
        let cell: number | undefined;

        forEachHolder(now, (holder) => {
          cell ??= holder;
        });
        held(property, readPathOfCell(after, getDefined(cell)));
      }
    );
  });
};
