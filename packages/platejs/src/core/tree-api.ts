import { cloneRecords, cloneValue, pathEquals } from './clone';
import { isNumber, isObj, isString } from './plugin-utils';
import {
  elementMatches,
  flattenLeaves,
  isElementList,
  isElementNode,
  isElementType,
  isNode,
  isNodeList,
  isPoint,
  isRange,
  isTextList,
  isTextNode,
  type LeafSpan,
  nodeAncestor,
  nodeAncestors,
  nodeAt,
  nodeChild,
  nodeChildren,
  nodeCommon,
  nodeDescendant,
  nodeDescendants,
  nodeElements,
  nodeExtractProps,
  nodeFindTextRanges,
  nodeFirst,
  nodeFragment,
  nodeHas,
  nodeLast,
  nodeLeaf,
  nodeLevels,
  nodeMatches,
  nodeNodes,
  nodeParent,
  nodeText,
  nodeTexts,
  pathAncestors,
  pathCommon,
  pathCompare,
  pathEndsAfter,
  pathEndsAt,
  pathEndsBefore,
  pathHasPrevious,
  pathIsAfter,
  pathIsAncestor,
  pathIsBefore,
  pathIsChild,
  pathIsCommon,
  pathIsDescendant,
  pathIsParent,
  pathIsPath,
  pathIsSibling,
  pathLevels,
  pathNext,
  pathParent,
  pathPrevious,
  pathRelative,
  pointCompare,
  pointEquals,
  pointIsAfter,
  pointIsBefore,
  rangeEdges,
  rangeEnd,
  rangeEquals,
  rangeIncludes,
  rangeIntersection,
  rangeIsBackward,
  rangeIsCollapsed,
  rangeIsExpanded,
  rangeIsForward,
  rangePoints,
  rangeStart,
  rangeSurrounds,
  textEquals,
  textMatches,
} from './tree';
import {
  isGridSelection,
  isMultiRangeSelection,
  isNodeSelection,
  isRecordSelection,
  isSelection,
  isSelectionCollapsed,
  isTextSelection,
  selectionEquals,
  selectionGrid,
  selectionNodes,
  selectionRoot,
  selectionText,
} from './tree-selection';
import type { Descendant, Path, Point } from './types';

/** JSON-compatible value stored in document properties and records. */
export type EditorJsonValue =
  | boolean
  | null
  | number
  | string
  | readonly EditorJsonValue[]
  | { readonly [key: string]: EditorJsonValue };

/** JSON object mapping string keys to EditorJsonValue entries. */
export type EditorJsonObject = Readonly<Record<string, EditorJsonValue>>;

/** Document records collection mapping collection names to id -> record objects. */
export type EditorDocumentRecords = Readonly<
  Record<string, Readonly<Record<string, Readonly<Record<string, unknown>>>>>
>;

/** Interchange content slice with open start/end depths and optional named roots/records. */
export interface ContentSlice {
  readonly content: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
  readonly records?: EditorDocumentRecords;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
}

/** W3C-style text quote anchor capturing exact text plus surrounding prefix/suffix context. */
export interface TextQuoteAnchor {
  readonly exact?: string;
  readonly hintOffset?: number;
  readonly prefix?: string;
  readonly quote: {
    readonly exact: string;
    readonly prefix?: string;
    readonly suffix?: string;
  };
  readonly suffix?: string;
  readonly [key: string]: unknown;
}

/** Result of relocating a TextQuoteAnchor back onto document nodes. */
export type TextQuoteRelocation =
  | {
      readonly confidence: number;
      readonly match: 'exact';
      readonly range: Range;
      readonly status: 'exact' | 'found';
    }
  | {
      readonly confidence: number;
      readonly distance: number;
      readonly match: 'fuzzy';
      readonly range: Range;
      readonly status: 'fuzzy';
    }
  | { readonly status: 'ambiguous' | 'orphaned' };

/** Identifier naming a secondary document root. */
export type NamedRootKey = string;

/** Canonical key of the primary document root. */
export const MAIN_ROOT_KEY = 'main';

/** Root key (`'main'` for primary root, or named root string). */
export type RootKey = string;

/** Document point optionally scoped to a named document root. */
export interface RootPoint extends Point {
  readonly root?: RootKey;
}

/** Anchor/focus text range without selection discriminant. */
export interface Range {
  readonly anchor: RootPoint;
  readonly focus: RootPoint;
}

/** Tuple pairing a document node with its path. */
export type NodeEntry<T extends Descendant = Descendant> = readonly [T, Path];

/** Tuple pairing a selection endpoint with its anchor or focus role. */
export type PointEntry = readonly [Point, 'anchor' | 'focus'];

/** Union of path, point, and range document location types. */
export type Location = Path | Point | Range;

/** Node-level selection targeting one or more element paths. */
export interface NodeSelection {
  readonly anchorPath?: Path;
  readonly focusPath?: Path;
  readonly grid?: any;
  readonly kind: 'node';
  readonly mode?: 'block' | 'inline' | (string & {});
  readonly paths: readonly Path[];
  readonly root?: RootKey;
}

/** Pure utility functions for comparing, traversing, and transforming document paths. */
export const PathApi = {
  ancestors: pathAncestors,
  common: pathCommon,
  compare: pathCompare,
  endsAfter: pathEndsAfter,
  endsAt: pathEndsAt,
  endsBefore: pathEndsBefore,
  equals: pathEquals,
  hasPrevious: pathHasPrevious,
  isAfter: pathIsAfter,
  isAncestor: pathIsAncestor,
  isBefore: pathIsBefore,
  isChild: pathIsChild,
  isCommon: pathIsCommon,
  isDescendant: pathIsDescendant,
  isParent: pathIsParent,
  isPath: pathIsPath,
  isSibling: pathIsSibling,
  levels: pathLevels,
  next: pathNext,
  parent: pathParent,
  previous: pathPrevious,
  relative: pathRelative,
} as const;

/** Pure utility functions for comparing and testing equality on document points. */
export const PointApi = {
  compare: pointCompare,
  equals: pointEquals,
  isAfter: pointIsAfter,
  isBefore: pointIsBefore,
  isPoint,
} as const;

/** Pure utility functions for inspecting and normalizing document ranges. */
export const RangeApi = {
  edges: rangeEdges,
  end: rangeEnd,
  equals: rangeEquals,
  includes: rangeIncludes,
  intersection: rangeIntersection,
  isBackward: rangeIsBackward,
  isCollapsed: rangeIsCollapsed,
  isExpanded: rangeIsExpanded,
  isForward: rangeIsForward,
  isRange,
  points: rangePoints,
  start: rangeStart,
  surrounds: rangeSurrounds,
} as const;

/** Pure ElementNode utility namespace. */
export const ElementApi = {
  isElement: isElementNode,
  isElementList,
  isElementType,
  matches: elementMatches,
} as const;

/** Pure TextNode utility namespace. */
export const TextApi = {
  equals: textEquals,
  isText: isTextNode,
  isTextList,
  matches: textMatches,
} as const;

/** Pure utility functions for traversing and reading document node trees. */
export const NodeApi = {
  ancestor: nodeAncestor,
  ancestors: nodeAncestors,
  child: nodeChild,
  children: nodeChildren,
  common: nodeCommon,
  descendant: nodeDescendant,
  descendants: nodeDescendants,
  elements: nodeElements,
  extractProps: nodeExtractProps,
  findTextRanges: nodeFindTextRanges,
  first: nodeFirst,
  fragment: nodeFragment,
  get: nodeDescendant,
  getIf: nodeAt,
  has: nodeHas,
  isDescendant: isNode,
  isElement: isElementNode,
  isNode,
  isNodeList,
  isText: isTextNode,
  last: nodeLast,
  leaf: nodeLeaf,
  levels: nodeLevels,
  matches: nodeMatches,
  nodes: nodeNodes,
  parent: nodeParent,
  string: nodeText,
  texts: nodeTexts,
} as const;

/** Pure Selection utility namespace covering structured selections. */
export const SelectionApi = {
  equals: selectionEquals,
  grid: selectionGrid,
  isCollapsed: isSelectionCollapsed,
  isGrid: isGridSelection,
  isMultiRange: isMultiRangeSelection,
  isNode: isNodeSelection,
  isRecord: isRecordSelection,
  isSelection,
  isText: isTextSelection,
  nodes: selectionNodes,
  root: selectionRoot,
  text: selectionText,
} as const;

const FROZEN_CONTENT_SLICES =
  /*#__PURE__*/
  new WeakSet<object>();

function deepFreezeValue<T>(value: T): T {
  if (!isObj(value) || Object.isFrozen(value)) return value;
  for (const item of Array.isArray(value) ? value : Object.values(value)) {
    deepFreezeValue(item);
  }
  return Object.freeze(value);
}

/** Constructs a validated, frozen `ContentSlice` from a plain JSON-compatible input object. */
export function contentSliceFromJSON(input: {
  readonly content: readonly Descendant[];
  readonly openEnd?: number;
  readonly openStart?: number;
  readonly records?: EditorDocumentRecords;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
}): ContentSlice {
  if (FROZEN_CONTENT_SLICES.has(input)) return input as ContentSlice;
  const openStart = input.openStart ?? 0;
  const openEnd = input.openEnd ?? 0;
  if (
    !Number.isSafeInteger(openStart) ||
    openStart < 0 ||
    !Number.isSafeInteger(openEnd) ||
    openEnd < 0
  ) {
    throw new Error('Content slice open depths must be non-negative integers.');
  }
  const slice = Object.freeze({
    content: deepFreezeValue(cloneValue(input.content)),
    openEnd,
    openStart,
    ...(input.records !== undefined
      ? { records: deepFreezeValue(cloneRecords(input.records)) }
      : {}),
    ...(input.roots !== undefined
      ? { roots: deepFreezeValue(cloneValue(input.roots)) }
      : {}),
  });
  FROZEN_CONTENT_SLICES.add(slice);
  return slice;
}

/** Returns true when `value` has the structural shape of a `ContentSlice`. */
export const isContentSlice = (value: unknown): value is ContentSlice =>
  isObj(value) &&
  Array.isArray(value.content) &&
  isNumber(value.openStart) &&
  isNumber(value.openEnd);

/** ContentSlice construction and validation helpers. */
export const ContentSlice = {
  closed: (
    content: readonly Descendant[],
    options?: {
      readonly records?: EditorDocumentRecords;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    }
  ): ContentSlice =>
    contentSliceFromJSON({ content, openEnd: 0, openStart: 0, ...options }),
  fromJSON: contentSliceFromJSON,
  isContentSlice,
} as const;

const flatOffsetToPoint = (
  spans: readonly LeafSpan[],
  offset: number
): Point | null => {
  const s = spans.find((span) => offset >= span.start && offset <= span.end);
  return s ? { offset: offset - s.start, path: s.path } : null;
};

/** Captures a TextQuoteAnchor for `range` inside `nodes`. */
export function captureTextQuoteAnchorInNodes(
  nodes: readonly Descendant[],
  range: Range,
  options?: {
    readonly contextLength?: number;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    readonly schema?: unknown;
  }
): TextQuoteAnchor | null {
  const ctxLen = Math.max(0, options?.contextLength ?? 32);
  const rootName = selectionRoot(range);
  const roots = options?.roots;
  const targetNodes =
    rootName && rootName !== 'main' && roots && Object.hasOwn(roots, rootName)
      ? roots[rootName]
      : nodes;
  const { fullText, spans } = flattenLeaves(nodeTexts(targetNodes));
  const [startPt, endPt] = rangeEdges(range);
  const toOffset = (pt: Point) => {
    const s = spans.find((span) => pathEquals(span.path, pt.path));
    return s ? Math.min(s.end, s.start + Math.max(0, pt.offset)) : null;
  };
  const startOff = toOffset(startPt);
  const endOff = toOffset(endPt);
  if (startOff === null || endOff === null || endOff < startOff) return null;
  const exact = fullText.slice(startOff, endOff);
  const prefix = fullText.slice(Math.max(0, startOff - ctxLen), startOff);
  const suffix = fullText.slice(
    endOff,
    Math.min(fullText.length, endOff + ctxLen)
  );
  return Object.freeze({
    exact,
    hintOffset: startOff,
    prefix,
    quote: { exact, prefix, suffix },
    suffix,
  });
}

/** Relocates a TextQuoteAnchor back to a Range inside `nodes`. */
export function relocateTextQuoteAnchorInNodes(
  nodes: readonly Descendant[],
  anchor: TextQuoteAnchor,
  _options?: Readonly<Record<string, unknown>>
): TextQuoteRelocation {
  const { fullText, spans } = flattenLeaves(nodeTexts(nodes));
  const q = isObj(anchor.quote) ? anchor.quote : undefined;
  const exact =
    anchor.exact ?? (isString(anchor.quote) ? anchor.quote : q?.exact) ?? '';
  const prefix = anchor.prefix ?? q?.prefix ?? '';
  const suffix = anchor.suffix ?? q?.suffix ?? '';
  if (!exact) return { status: 'orphaned' };

  const toRange = (pos: number): Range | null => {
    const a = flatOffsetToPoint(spans, pos);
    const f = flatOffsetToPoint(spans, pos + exact.length);
    return a && f ? { anchor: a, focus: f } : null;
  };

  const matches: number[] = [];
  for (
    let idx = fullText.indexOf(exact);
    idx !== -1;
    idx = fullText.indexOf(exact, idx + 1)
  ) {
    matches.push(idx);
  }

  if (!matches.length) {
    if (exact.length < 4 || (!prefix && !suffix)) return { status: 'orphaned' };
    let cand: number | undefined;
    for (
      let pos = prefix.length;
      pos + exact.length + suffix.length <= fullText.length;
      pos += 1
    ) {
      if (
        !fullText.startsWith(prefix, pos - prefix.length) ||
        !fullText.startsWith(suffix, pos + exact.length)
      ) {
        continue;
      }
      let dist = 0;
      for (let i = 0; i < exact.length && dist < 2; i += 1) {
        if (exact[i] !== fullText[pos + i]) dist += 1;
      }
      if (dist !== 1) continue;
      if (cand !== undefined) return { status: 'ambiguous' };
      cand = pos;
    }
    const range = cand !== undefined ? toRange(cand) : null;
    return range
      ? {
          confidence: 1 - 1 / exact.length,
          distance: 1,
          match: 'fuzzy',
          range,
          status: 'fuzzy',
        }
      : { status: 'orphaned' };
  }

  let bestIdx = matches[0];
  let bestScore = -1;
  let tied = 0;
  for (const pos of matches) {
    const score =
      (prefix &&
      fullText.slice(Math.max(0, pos - prefix.length), pos) === prefix
        ? 2
        : 0) +
      (suffix && fullText.startsWith(suffix, pos + exact.length) ? 2 : 0) +
      (isNumber(anchor.hintOffset)
        ? 1 / (1 + Math.abs(pos - anchor.hintOffset))
        : 0);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = pos;
      tied = 1;
    } else if (score === bestScore) tied += 1;
  }
  if (matches.length > 1 && (!bestScore || tied > 1)) {
    return { status: 'ambiguous' };
  }
  const range = toRange(bestIdx);
  return range
    ? {
        confidence: matches.length === 1 ? 1 : Math.min(1, bestScore / 5),
        match: 'exact',
        range,
        status: 'found',
      }
    : { status: 'orphaned' };
}
