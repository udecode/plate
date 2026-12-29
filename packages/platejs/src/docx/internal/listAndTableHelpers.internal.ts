import {
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  MAIN_ROOT_KEY,
  nodesBlocks,
  type Range,
  rangeIntersection,
  rangesGet,
  type RootKey,
  sameValue,
  type TextNode,
  textString,
} from '../../core';
import {
  decideInterchangeUrl,
  isCanonicalBlobUri,
  isScriptCapableUrl,
  isScriptUrl,
} from '../../interchange/url-policy';

export { isCanonicalBlobUri, isScriptCapableUrl, isScriptUrl };

export const decideUrl = (
  kind: 'image' | 'navigation',
  rawUrl: string,
  options?: Readonly<{
    allowedSchemes?: readonly string[];
    allowRelative?: boolean;
  }>
) =>
  decideInterchangeUrl(
    kind,
    rawUrl,
    options?.allowedSchemes ? { allowedSchemes: options.allowedSchemes } : {}
  );

export type ListType = 'bulleted' | 'numbered' | 'task';
export type ListStyle = string;
type ListLevel = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: ListStyle;
}>;
export type ListLevels = Readonly<Record<string, ListLevel>>;
export type ListStyleScheme = Readonly<{
  bulleted?: readonly ListStyle[];
  numbered?: readonly ListStyle[];
}>;
export type ListElement = ElementNode & {
  checked?: boolean;
  indent?: number;
  listId?: string;
  listLevels?: ListLevels;
  listRestart?: number;
  listStart?: number;
  listStyle?: ListStyle;
  listType?: ListType;
};

const BULLET_ONLY = new Set(['disc', 'circle', 'square']);
const NUMBERED_ONLY = new Set([
  'decimal',
  'decimal-leading-zero',
  'lower-alpha',
  'lower-alpha-bracket-end',
  'lower-roman',
  'upper-alpha',
  'upper-alpha-bracket-end',
  'upper-roman',
]);
const LEVEL_RE = /%[1-9]\d*/;
const isPosNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;
const isSafeInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v);
const isObj = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const itemDepth = (el: ElementNode) => {
  const raw = (el as Record<string, unknown>).indent;
  return isSafeInt(raw) && raw >= 1 ? raw : 1;
};

export const isCompatibleLevelStyle = (
  type: ListType,
  style: string | undefined
): style is ListStyle =>
  typeof style === 'string' &&
  style.length > 0 &&
  (type === 'numbered'
    ? !BULLET_ONLY.has(style)
    : type === 'bulleted' && !NUMBERED_ONLY.has(style));

export const isCompatibleLevelLabel = (
  type: ListType,
  label: string | undefined
): label is string =>
  typeof label === 'string' &&
  label.length > 0 &&
  (type === 'numbered'
    ? LEVEL_RE.test(label)
    : type === 'bulleted' && !LEVEL_RE.test(label));

export const isListLevels = (value: unknown): value is ListLevels => {
  if (!isObj(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length > 0 &&
    entries.every(([k, v]) => /^[1-9]\d*$/.test(k) && isObj(v))
  );
};

export const resolveElementListStyle = (
  element: ElementNode,
  scheme?: ListStyleScheme
): ListStyle => {
  const rec = element as Record<string, unknown>;
  const type: ListType =
    rec.listType === 'bulleted' ||
    rec.listType === 'numbered' ||
    rec.listType === 'task'
      ? rec.listType
      : 'bulleted';
  if (type === 'task') {
    return rec.listStyle === 'no-strikethrough'
      ? 'no-strikethrough'
      : 'strikethrough';
  }
  if (typeof rec.listStyle === 'string' && rec.listStyle.length > 0) {
    return rec.listStyle;
  }
  const depth = itemDepth(element);
  const levelStyle = isListLevels(rec.listLevels)
    ? rec.listLevels[String(depth)]?.style
    : undefined;
  if (isCompatibleLevelStyle(type, levelStyle)) return levelStyle;
  const cycle =
    type === 'bulleted'
      ? (scheme?.bulleted ?? ['disc'])
      : (scheme?.numbered ?? ['decimal']);
  return cycle.length
    ? cycle[(Math.max(1, depth) - 1) % cycle.length]
    : type === 'bulleted'
      ? 'disc'
      : 'decimal';
};

const DEFAULT_LIST_ID = '__default__';

export const getDocumentListOrdinal = (
  document: DocumentValue,
  root: RootKey,
  targetElement: ElementNode
): number | undefined => {
  if ((targetElement as Record<string, unknown>).listType !== 'numbered') {
    return undefined;
  }
  const rootChildren: readonly Descendant[] =
    root === MAIN_ROOT_KEY
      ? document.children
      : document.roots && Object.hasOwn(document.roots, root)
        ? (document.roots[root] ?? [])
        : [];
  const sharedCounters = new Map<string, Map<number, number>>();

  const search = (nodes: readonly Descendant[]): number | undefined => {
    const localCounters = new Map<string, Map<number, number>>();
    let activeKey: string | null = null;
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const rec = node as Record<string, unknown>;
      if (rec.listType === 'numbered') {
        const depth = itemDepth(node);
        const explicitId =
          typeof rec.listId === 'string' && rec.listId.length > 0
            ? rec.listId
            : null;
        const listKey = explicitId ?? DEFAULT_LIST_ID;
        const counters = explicitId ? sharedCounters : localCounters;
        let depthMap = counters.get(listKey);
        if (
          !depthMap ||
          (listKey === DEFAULT_LIST_ID && activeKey !== listKey)
        ) {
          depthMap = new Map();
          counters.set(listKey, depthMap);
        }
        activeKey = listKey;
        const levels = isListLevels(rec.listLevels)
          ? rec.listLevels
          : undefined;
        for (const d of [...depthMap.keys()]) {
          if (d > depth) {
            const ra = levels?.[String(d)]?.restartAfter;
            if (ra === undefined || depth <= ra) depthMap.delete(d);
          }
        }
        const restart = isSafeInt(rec.listRestart)
          ? rec.listRestart
          : undefined;
        const start = isSafeInt(rec.listStart)
          ? rec.listStart
          : isSafeInt(levels?.[String(depth)]?.start)
            ? levels[String(depth)].start
            : 1;
        const prev = depthMap.get(depth);
        const ordinal =
          restart ?? (prev !== undefined ? prev + 1 : (start ?? 1));
        depthMap.set(depth, ordinal);
        if (node === targetElement) return ordinal;
      } else if (rec.type !== 'paragraph' || typeof rec.listType !== 'string') {
        activeKey = null;
      }
      if (node.children.length > 0) {
        const nested = search(node.children);
        if (nested !== undefined) return nested;
      }
    }
    return undefined;
  };
  return search(rootChildren);
};

export type TableWidthState = {
  defaultTableWidth: number | null;
  minColumnWidth: number;
};
type AuthoredDocumentReviewLike = Readonly<{
  accepted: Readonly<Record<string, unknown>>;
  marks: ReadonlyArray<
    Readonly<{
      after?: unknown;
      at?: number;
      author?: string;
      before?: unknown;
      change: string;
      key?: string;
      kind: string;
      move?: string;
    }>
  >;
  proposed: Readonly<Record<string, unknown>>;
}>;
export type NodeReviewReader = (node: unknown) => AuthoredDocumentReviewLike;

const isColSizes = (v: unknown): v is ReadonlyArray<number | null> =>
  Array.isArray(v) && v.every((e) => e === null || isPosNum(e));

export const getResolvedColumnWidthsForReview = (
  table: ElementNode,
  reviewOf: NodeReviewReader | undefined,
  state: TableWidthState
): readonly number[] => {
  let columnCount = 0;
  for (const row of table.children) {
    if (!isElementNode(row)) continue;
    let cols = 0;
    for (const cell of row.children) {
      if (!isElementNode(cell)) continue;
      const span = (cell as Record<string, unknown>).colSpan;
      cols += isSafeInt(span) && span > 1 ? span : 1;
    }
    if (cols > columnCount) columnCount = cols;
  }
  const rec = table as Record<string, unknown>;
  const stored = isColSizes(rec.columnWidths ?? rec.colSizes)
    ? ((rec.columnWidths ?? rec.colSizes) as ReadonlyArray<number | null>)
    : undefined;
  let widths = stored;
  if (reviewOf && 'authored' in table) {
    const review = reviewOf(table);
    if (
      review.marks.some(
        (m) =>
          m.kind === 'format' &&
          (m.key === 'columnWidths' || m.key === 'colSizes')
      )
    ) {
      const acc = review.accepted.columnWidths ?? review.accepted.colSizes;
      if (
        isColSizes(acc) &&
        stored &&
        acc.length === columnCount &&
        stored.length < columnCount
      ) {
        widths = acc;
      }
    }
  }
  const min = isPosNum(state.minColumnWidth) ? state.minColumnWidth : 1;
  const fallback =
    isPosNum(state.defaultTableWidth) && columnCount > 0
      ? Math.max(state.defaultTableWidth / columnCount, min)
      : min;
  return Array.from({ length: columnCount }, (_, i) => widths?.[i] ?? fallback);
};

const sameTextMarks = (a: TextNode, b: TextNode): boolean => {
  const ka = Object.keys(a).filter((k) => k !== 'text');
  const kb = Object.keys(b).filter((k) => k !== 'text');
  return (
    ka.length === kb.length &&
    ka.every((k) =>
      sameValue(
        (a as Record<string, unknown>)[k],
        (b as Record<string, unknown>)[k]
      )
    )
  );
};

export const coalesceAdjacentText = <T extends Descendant>(
  descendants: readonly T[]
): readonly T[] => {
  let result: T[] | null = null;
  for (let i = 0; i < descendants.length; i += 1) {
    const node = descendants[i];
    let normalized: T = node;
    if (isElementNode(node)) {
      const next = coalesceAdjacentText(node.children);
      if (next !== node.children) normalized = { ...node, children: next };
    }
    const prev = result
      ? result.at(-1)
      : i > 0
        ? descendants[i - 1]
        : undefined;
    if (
      isTextNode(prev) &&
      isTextNode(normalized) &&
      sameTextMarks(prev, normalized)
    ) {
      result ??= descendants.slice(0, i);
      result[result.length - 1] = {
        ...prev,
        text: prev.text + normalized.text,
      };
      continue;
    }
    if (result) result.push(normalized);
    else if (normalized !== node) {
      result = descendants.slice(0, i);
      result.push(normalized);
    }
  }
  return result ?? descendants;
};

export const readCommentExcerpt = (editor: Editor, range: Range): string => {
  const blocks = nodesBlocks(editor, { at: range, mode: 'lowest' });
  if (blocks.length <= 1) return textString(editor, range);
  const fragments: string[] = [];
  for (const [block] of blocks) {
    const blockRange = rangesGet(editor, block);
    const clipped = blockRange && rangeIntersection(range, blockRange);
    const frag = clipped ? textString(editor, clipped).trim() : '';
    if (frag) fragments.push(frag);
  }
  return fragments.length > 0
    ? fragments.join(' · ')
    : textString(editor, range);
};
