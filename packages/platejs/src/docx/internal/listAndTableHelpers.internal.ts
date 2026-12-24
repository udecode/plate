import {
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  MAIN_ROOT_KEY,
  type Range,
  type RootKey,
  type TextNode,
  sameValue,
  isElementNode,
  isTextNode,
  rangeIntersection,
  nodesBlocks,
  rangesGet,
  textString,
} from '../../core';
import {
  decideInterchangeUrl,
  isCanonicalBlobUri,
  isScriptCapableUrl,
  isScriptUrl,
} from '../../interchange/url-policy';
import type { DocxBorder, DocxTableCell } from './docxMappingTypes.internal';

export { isCanonicalBlobUri, isScriptCapableUrl, isScriptUrl };

export const decideUrl = (
  kind: 'image' | 'navigation',
  rawUrl: string,
  options?: Readonly<{
    allowedSchemes?: readonly string[];
    allowRelative?: boolean;
  }>
) =>
  decideInterchangeUrl(kind, rawUrl, {
    ...(options?.allowedSchemes
      ? { allowedSchemes: options.allowedSchemes }
      : {}),
  });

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

const DEFAULT_LIST_STYLE_SCHEME: ListStyleScheme = Object.freeze({
  bulleted: Object.freeze(['disc'] as readonly ListStyle[]),
  numbered: Object.freeze(['decimal'] as readonly ListStyle[]),
});

const BULLET_ONLY_STYLES = new Set<string>(['disc', 'circle', 'square']);
const NUMBERED_ONLY_STYLES = new Set<string>([
  'decimal',
  'decimal-leading-zero',
  'lower-alpha',
  'lower-alpha-bracket-end',
  'lower-roman',
  'upper-alpha',
  'upper-alpha-bracket-end',
  'upper-roman',
]);
const LEVEL_PLACEHOLDER_RE = /%[1-9]\d*/;

const isListType = (value: unknown): value is ListType =>
  value === 'bulleted' || value === 'numbered' || value === 'task';

export const isCompatibleLevelStyle = (
  type: ListType,
  style: string | undefined
): style is ListStyle => {
  if (!style) return false;
  if (type === 'numbered') return !BULLET_ONLY_STYLES.has(style);
  if (type === 'bulleted') return !NUMBERED_ONLY_STYLES.has(style);
  return false;
};

export const isCompatibleLevelLabel = (
  type: ListType,
  label: string | undefined
): label is string => {
  if (typeof label !== 'string' || label.length === 0) return false;
  if (type === 'numbered') return LEVEL_PLACEHOLDER_RE.test(label);
  if (type === 'bulleted') return !LEVEL_PLACEHOLDER_RE.test(label);
  return false;
};

export const isListLevels = (value: unknown): value is ListLevels => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return false;
  for (const [key, entry] of entries) {
    if (!/^[1-9]\d*$/.test(key)) return false;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return false;
    }
  }
  return true;
};

const listItemDepth = (element: ElementNode): number => {
  const raw = (element as Record<string, unknown>).indent;
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 1
    ? raw
    : 1;
};

const resolveDefaultListStyle = (
  type: ListType,
  depth: number,
  scheme?: ListStyleScheme
): ListStyle => {
  if (type === 'task') return 'strikethrough';
  const cycle =
    type === 'bulleted'
      ? (scheme?.bulleted ?? DEFAULT_LIST_STYLE_SCHEME.bulleted ?? ['disc'])
      : (scheme?.numbered ?? DEFAULT_LIST_STYLE_SCHEME.numbered ?? ['decimal']);
  if (cycle.length === 0) return type === 'bulleted' ? 'disc' : 'decimal';
  return cycle[(Math.max(1, depth) - 1) % cycle.length];
};

export const resolveElementListStyle = (
  element: ElementNode,
  scheme?: ListStyleScheme
): ListStyle => {
  const type = isListType((element as Record<string, unknown>).listType)
    ? ((element as Record<string, unknown>).listType as ListType)
    : 'bulleted';
  if (type === 'task') {
    return (element as Record<string, unknown>).listStyle === 'no-strikethrough'
      ? 'no-strikethrough'
      : 'strikethrough';
  }
  const explicit = (element as Record<string, unknown>).listStyle;
  if (typeof explicit === 'string' && explicit.length > 0) return explicit;
  const depth = listItemDepth(element);
  const levels = isListLevels((element as Record<string, unknown>).listLevels)
    ? ((element as Record<string, unknown>).listLevels as ListLevels)
    : undefined;
  const levelStyle = levels?.[String(depth)]?.style;
  if (isCompatibleLevelStyle(type, levelStyle)) return levelStyle;
  return resolveDefaultListStyle(type, depth, scheme);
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

  // Walk container-by-container so anonymous sibling lists inside tables/blockquotes count independently,
  // while explicit listId lists continue numbering across nested containers.
  const searchChildren = (nodes: readonly Descendant[]): number | undefined => {
    const localCounters = new Map<string, Map<number, number>>();
    let activeListKey: string | null = null;

    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const rec = node as Record<string, unknown>;
      if (rec.listType === 'numbered') {
        const depth = listItemDepth(node);
        const explicitId =
          typeof rec.listId === 'string' && rec.listId.length > 0
            ? rec.listId
            : null;
        const listKey = explicitId ?? DEFAULT_LIST_ID;
        const counters = explicitId ? sharedCounters : localCounters;
        let depthMap = counters.get(listKey);
        if (
          !depthMap ||
          (listKey === DEFAULT_LIST_ID && activeListKey !== listKey)
        ) {
          depthMap = new Map<number, number>();
          counters.set(listKey, depthMap);
        }
        activeListKey = listKey;
        const levels = isListLevels(rec.listLevels)
          ? rec.listLevels
          : undefined;
        const levelRule = levels?.[String(depth)];

        // Clear deeper levels unless their restartAfter explicitly prevents it.
        for (const existingDepth of [...depthMap.keys()]) {
          if (existingDepth > depth) {
            const deeperRule = levels?.[String(existingDepth)];
            const restartAfter = deeperRule?.restartAfter;
            if (restartAfter === undefined || depth <= restartAfter) {
              depthMap.delete(existingDepth);
            }
          }
        }

        const restart =
          typeof rec.listRestart === 'number' &&
          Number.isSafeInteger(rec.listRestart)
            ? rec.listRestart
            : undefined;
        const start =
          typeof rec.listStart === 'number' &&
          Number.isSafeInteger(rec.listStart)
            ? rec.listStart
            : typeof levelRule?.start === 'number' &&
                Number.isSafeInteger(levelRule.start)
              ? levelRule.start
              : 1;

        const prev = depthMap.get(depth);
        const ordinal =
          restart !== undefined
            ? restart
            : prev !== undefined
              ? prev + 1
              : start;
        depthMap.set(depth, ordinal);

        if (node === targetElement) return ordinal;
      } else if (rec.type !== 'paragraph' || typeof rec.listType !== 'string') {
        activeListKey = null;
      }

      if (node.children.length > 0) {
        const nested = searchChildren(node.children);
        if (nested !== undefined) return nested;
      }
    }
    return undefined;
  };

  return searchChildren(rootChildren);
};

type TableCellBorder = {
  color?: string;
  style?: 'dashed' | 'dotted' | 'double' | 'none' | 'solid';
  width?: number;
};

export type TableCellBorders = {
  bottom?: TableCellBorder;
  left?: TableCellBorder;
  right?: TableCellBorder;
  top?: TableCellBorder;
};

export type TableWidthState = {
  defaultTableWidth: number | null;
  minColumnWidth: number;
};

type AuthoredDocumentReviewMarkLike = Readonly<{
  after?: unknown;
  at?: number;
  author?: string;
  before?: unknown;
  change: string;
  key?: string;
  kind: string;
  move?: string;
}>;

type AuthoredDocumentReviewLike = Readonly<{
  accepted: Readonly<Record<string, unknown>>;
  marks: readonly AuthoredDocumentReviewMarkLike[];
  proposed: Readonly<Record<string, unknown>>;
}>;

export type NodeReviewReader = (node: unknown) => AuthoredDocumentReviewLike;

const isPositiveFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const getTableColumnCount = (table: ElementNode): number => {
  let maxCols = 0;
  for (const row of table.children) {
    if (!isElementNode(row)) continue;
    let cols = 0;
    for (const cell of row.children) {
      if (!isElementNode(cell)) continue;
      const span = (cell as Record<string, unknown>).colSpan;
      cols +=
        typeof span === 'number' && Number.isSafeInteger(span) && span > 1
          ? span
          : 1;
    }
    if (cols > maxCols) maxCols = cols;
  }
  return maxCols;
};

const isTableColumnSizes = (
  value: unknown
): value is ReadonlyArray<number | null> =>
  Array.isArray(value) &&
  value.every((entry) => entry === null || isPositiveFiniteNumber(entry));

export const getResolvedColumnWidthsForReview = (
  table: ElementNode,
  reviewOf: NodeReviewReader | undefined,
  state: TableWidthState
): readonly number[] => {
  const columnCount = getTableColumnCount(table);
  const rawStored = (table as Record<string, unknown>).columnWidths;
  const stored = isTableColumnSizes(rawStored) ? rawStored : undefined;

  let columnWidths = stored;
  if (reviewOf && 'authored' in table) {
    const review = reviewOf(table);
    const write = review.marks.find(
      (mark) => mark.kind === 'format' && mark.key === 'columnWidths'
    );
    if (write) {
      const accepted = review.accepted.columnWidths;
      const replaced = isTableColumnSizes(accepted) ? accepted : undefined;
      if (
        replaced &&
        stored &&
        replaced.length === columnCount &&
        stored.length < columnCount
      ) {
        columnWidths = replaced;
      }
    }
  }

  const minimum = isPositiveFiniteNumber(state.minColumnWidth)
    ? state.minColumnWidth
    : 1;
  const fallbackWidth =
    isPositiveFiniteNumber(state.defaultTableWidth) && columnCount > 0
      ? Math.max(state.defaultTableWidth / columnCount, minimum)
      : minimum;

  return Array.from(
    { length: columnCount },
    (_, index) => columnWidths?.[index] ?? fallbackWidth
  );
};

const toDocxBorderStyle = (style: string | undefined): DocxBorder['style'] => {
  switch (style?.trim().toLowerCase()) {
    case 'dashed': {
      return 'dashed';
    }
    case 'dotted': {
      return 'dotted';
    }
    case 'double': {
      return 'double';
    }
    case 'none': {
      return 'none';
    }
    case 'solid':
    case 'single': {
      return 'single';
    }
    default: {
      return undefined;
    }
  }
};

const toDocxCellBorder = (
  border: TableCellBorder | undefined
): DocxBorder | undefined => {
  if (!border) return undefined;
  const style = toDocxBorderStyle(border.style);
  const sizePt =
    typeof border.width === 'number' && Number.isFinite(border.width)
      ? border.width * 0.75
      : undefined;

  return {
    ...(border.color ? { color: border.color } : {}),
    ...(sizePt === undefined ? {} : { sizePt }),
    ...(style === undefined ? {} : { style }),
  };
};

export const toDocxCellBorders = (
  borders: unknown
): DocxTableCell['borders'] | undefined => {
  if (!borders || typeof borders !== 'object') return undefined;
  const source = borders as TableCellBorders;
  const bottom = toDocxCellBorder(source.bottom);
  const left = toDocxCellBorder(source.left);
  const right = toDocxCellBorder(source.right);
  const top = toDocxCellBorder(source.top);

  if (!(bottom || left || right || top)) return undefined;

  return {
    ...(bottom ? { bottom } : {}),
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(top ? { top } : {}),
  };
};

const fromDocxBorderStyle = (
  style: DocxBorder['style']
): TableCellBorder['style'] | undefined => {
  switch (style) {
    case 'dashed':
    case 'dotted':
    case 'double':
    case 'none': {
      return style;
    }
    case 'single': {
      return 'solid';
    }
    default: {
      return undefined;
    }
  }
};

const fromDocxCellBorder = (
  border: DocxBorder | undefined
): TableCellBorder | undefined => {
  if (!border) return undefined;
  const style = fromDocxBorderStyle(border.style);
  const color =
    border.color && border.color.toLowerCase() !== 'auto'
      ? border.color
      : undefined;

  if (style === 'none' || border.sizePt === 0) {
    return { style: 'none', width: 0 };
  }

  const width =
    typeof border.sizePt === 'number' &&
    Number.isFinite(border.sizePt) &&
    border.sizePt > 0
      ? Math.round((border.sizePt / 0.75) * 100) / 100
      : undefined;

  if (color === undefined && style === undefined && width === undefined) {
    return undefined;
  }

  return {
    ...(color === undefined ? {} : { color }),
    ...(style === undefined ? {} : { style }),
    ...(width === undefined ? {} : { width }),
  };
};

export const fromDocxCellBorders = (
  borders: DocxTableCell['borders'] | undefined
): TableCellBorders | undefined => {
  if (!borders) return undefined;
  const bottom = fromDocxCellBorder(borders.bottom);
  const left = fromDocxCellBorder(borders.left);
  const right = fromDocxCellBorder(borders.right);
  const top = fromDocxCellBorder(borders.top);

  if (!(bottom || left || right || top)) return undefined;

  return {
    ...(bottom ? { bottom } : {}),
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(top ? { top } : {}),
  };
};

const sameTextMarks = (a: TextNode, b: TextNode): boolean => {
  const keysA = Object.keys(a).filter((k) => k !== 'text');
  const keysB = Object.keys(b).filter((k) => k !== 'text');
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (
      !sameValue(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key]
      )
    ) {
      return false;
    }
  }
  return true;
};

export const coalesceAdjacentText = <T extends Descendant>(
  descendants: readonly T[]
): readonly T[] => {
  let result: T[] | null = null;

  for (let index = 0; index < descendants.length; index += 1) {
    const node = descendants[index];
    let normalized: T = node;

    if (isElementNode(node)) {
      const nextChildren = coalesceAdjacentText(node.children);
      if (nextChildren !== node.children) {
        normalized = { ...node, children: nextChildren };
      }
    }

    const previous = result
      ? result.at(-1)
      : index > 0
        ? descendants[index - 1]
        : undefined;

    if (
      isTextNode(previous) &&
      isTextNode(normalized) &&
      sameTextMarks(previous, normalized)
    ) {
      result ??= descendants.slice(0, index);
      result[result.length - 1] = {
        ...previous,
        text: previous.text + normalized.text,
      };
      continue;
    }

    if (result) {
      result.push(normalized);
    } else if (normalized !== node) {
      result = descendants.slice(0, index);
      result.push(normalized);
    }
  }

  return result ?? descendants;
};

const BLOCK_EXCERPT_SEPARATOR = ' · ';

export const readCommentExcerpt = (editor: Editor, range: Range): string => {
  const blocks = nodesBlocks(editor, { at: range, mode: 'lowest' });

  if (blocks.length <= 1) {
    return textString(editor, range);
  }

  const fragments: string[] = [];

  for (const [block] of blocks) {
    const blockRange = rangesGet(editor, block);
    if (!blockRange) continue;

    const clipped = rangeIntersection(range, blockRange);
    if (!clipped) continue;

    const fragment = textString(editor, clipped).trim();
    if (fragment.length > 0) {
      fragments.push(fragment);
    }
  }

  return fragments.length > 0
    ? fragments.join(BLOCK_EXCERPT_SEPARATOR)
    : textString(editor, range);
};
