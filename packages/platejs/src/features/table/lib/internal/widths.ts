import type { Editor, Element } from '../../../../core';
import type {
  AuthoredDocumentReview,
  AuthoredDocumentReviewMark,
} from '../../../../facade';
import { getOptionalAuthoredRead } from '../../../../internal/authored/optionalAuthored.internal';
import type {
  TableColumnResize,
  TableResize,
  TableResizeTarget,
} from '../types';
import {
  compileTableGrid,
  getTableColumnCount,
  getTableColumnSizes,
  isTableColumnSizes,
} from './grid';

export type TableWidthState = {
  defaultTableWidth: number | null;
  minColumnWidth: number;
};

export const isPositiveFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export const getFallbackColumnWidth = ({
  columnCount,
  defaultTableWidth,
  minColumnWidth,
}: {
  columnCount: number;
  defaultTableWidth: number | null;
  minColumnWidth?: number;
}) => {
  const minimum = isPositiveFiniteNumber(minColumnWidth) ? minColumnWidth : 1;

  return isPositiveFiniteNumber(defaultTableWidth) && columnCount > 0
    ? Math.max(defaultTableWidth / columnCount, minimum)
    : minimum;
};

export type NodeReviewReader = (node: unknown) => AuthoredDocumentReview;

const getColumnWidthsWriteFromReader = (
  reviewOf: NodeReviewReader | undefined,
  table: Element
) => {
  if (!('authored' in table) || !reviewOf) return null;
  const review = reviewOf(table);
  const write = review.marks.find(
    (mark) => mark.kind === 'format' && mark.key === 'columnWidths'
  );

  return write ? { review, reviewOf, write } : null;
};

export const getColumnWidthsWrite = (editor: Editor, table: Element) => {
  if (!('authored' in table)) return null;
  const authored = getOptionalAuthoredRead(editor);

  if (!authored) return null;
  const review = authored.reviewOf(table);
  const write = review.marks.find(
    (mark) => mark.kind === 'format' && mark.key === 'columnWidths'
  );

  return write ? { read: authored, review, write } : null;
};

const struckColumnsCache = new WeakMap<
  Element,
  Readonly<{
    struck: readonly boolean[];
    write: AuthoredDocumentReviewMark;
  }>
>();

const getShownColumnSizesForReview = (
  table: Element,
  reviewOf: NodeReviewReader | undefined
): ReadonlyArray<number | null> | undefined => {
  const stored = getTableColumnSizes(table);
  const pending = getColumnWidthsWriteFromReader(reviewOf, table);

  if (!pending) return stored;
  const { review, write } = pending;
  const accepted = review.accepted.columnWidths;
  const replaced = isTableColumnSizes(accepted) ? accepted : undefined;
  const cached = struckColumnsCache.get(table);
  let struck = cached?.write === write ? cached.struck : undefined;

  if (!struck) {
    const grid = compileTableGrid(table);
    const rowDeletedByWrite = table.children.map((row) =>
      pending
        .reviewOf(row)
        .marks.some(
          (mark) => mark.change === write.change && mark.kind === 'delete'
        )
    );

    struck = Array.from({ length: grid.width }, (_, col) =>
      grid.slots.some((row, rowIndex) => {
        if (rowDeletedByWrite[rowIndex]) return false;
        const cell = row[col]?.cell;

        return (
          !!cell &&
          pending
            .reviewOf(cell)
            .marks.some(
              (mark) => mark.change === write.change && mark.kind === 'delete'
            )
        );
      })
    );
    struckColumnsCache.set(table, { struck, write });
  }
  let storedIndex = 0;

  return struck.map((isStruck, col) => {
    if (isStruck) return replaced?.[col] ?? null;
    storedIndex += 1;

    return stored?.[storedIndex - 1] ?? null;
  });
};

export const getShownColumnSizes = (
  editor: Editor,
  table: Element
): ReadonlyArray<number | null> | undefined => {
  const authored = getOptionalAuthoredRead(editor);

  return getShownColumnSizesForReview(
    table,
    authored ? (node) => authored.reviewOf(node) : undefined
  );
};

export const getResolvedColumnWidthsForReview = (
  table: Element,
  reviewOf: NodeReviewReader | undefined,
  state: TableWidthState
): readonly number[] => {
  const columnCount = getTableColumnCount(table);
  const columnWidths = getShownColumnSizesForReview(table, reviewOf);
  const fallbackWidth = getFallbackColumnWidth({
    columnCount,
    defaultTableWidth: state.defaultTableWidth,
    minColumnWidth: state.minColumnWidth,
  });

  return Array.from(
    { length: columnCount },
    (_, index) => columnWidths?.[index] ?? fallbackWidth
  );
};

export const getResolvedColumnWidths = (
  editor: Editor,
  table: Element,
  state: TableWidthState
): readonly number[] => {
  const authored = getOptionalAuthoredRead(editor);

  return getResolvedColumnWidthsForReview(
    table,
    authored ? (node) => authored.reviewOf(node) : undefined,
    state
  );
};

export const computeEqualColumnWidths = (
  columnCount: number,
  targetWidth: number,
  minColumnWidth: number
): number[] => {
  const minimum = isPositiveFiniteNumber(minColumnWidth) ? minColumnWidth : 1;
  const total = Math.max(
    Math.round(targetWidth),
    Math.ceil(minimum) * columnCount
  );
  const base = Math.floor(total / columnCount);
  const remainder = total - base * columnCount;

  return Array.from(
    { length: columnCount },
    (_, index) => base + (index < remainder ? 1 : 0)
  );
};

// Cumulative floor keeps integer seeded widths within the measured table width
// so fluid tables do not gain a 1px horizontal scrollbar on split.
const roundMeasuredColumnWidths = (
  measured: readonly number[],
  storedWidths: ReadonlyArray<number | null> | undefined
): number[] => {
  let acc = 0;
  let prev = 0;

  return measured.map((width, index) => {
    const explicit = storedWidths?.[index];

    if (typeof explicit === 'number') {
      return explicit;
    }

    acc += width;
    const next = Math.floor(acc);
    const rounded = Math.max(1, next - prev);

    prev = next;

    return rounded;
  });
};

export const computeSubdividedColumnWidths = ({
  colIndex,
  columnCount,
  defaultTableWidth,
  measuredWidths,
  minColumnWidth,
  storedWidths,
  subdivisionColumns,
}: Readonly<{
  colIndex: number;
  columnCount: number;
  defaultTableWidth: number | null;
  measuredWidths?: readonly number[];
  minColumnWidth: number;
  storedWidths: ReadonlyArray<number | null> | undefined;
  subdivisionColumns: number;
}>): Array<number | null> | null => {
  if (subdivisionColumns <= 1 || columnCount <= 0) return null;

  let baseWidths: Array<number | null> | null = null;

  if (
    storedWidths &&
    storedWidths.length >= columnCount &&
    storedWidths
      .slice(0, columnCount)
      .every((width) => typeof width === 'number')
  ) {
    baseWidths = storedWidths.slice(0, columnCount);
  } else if (isPositiveFiniteNumber(defaultTableWidth)) {
    const equalFallback = computeEqualColumnWidths(
      columnCount,
      defaultTableWidth,
      minColumnWidth
    );

    baseWidths = Array.from(
      { length: columnCount },
      (_, index) => storedWidths?.[index] ?? equalFallback[index]
    );
  } else if (
    measuredWidths &&
    measuredWidths.length === columnCount &&
    measuredWidths.every(isPositiveFiniteNumber)
  ) {
    baseWidths = roundMeasuredColumnWidths(measuredWidths, storedWidths);
  } else if (storedWidths) {
    baseWidths = Array.from(
      { length: columnCount },
      (_, index) => storedWidths[index] ?? null
    );
  }

  if (!baseWidths) return null;

  const currentWidth = baseWidths[colIndex] ?? null;
  const splitWidths: Array<number | null> =
    typeof currentWidth === 'number'
      ? computeEqualColumnWidths(
          subdivisionColumns,
          currentWidth,
          minColumnWidth
        )
      : Array.from({ length: subdivisionColumns }, () => null);
  const nextWidths = [...baseWidths];

  nextWidths.splice(colIndex, 1, ...splitWidths);

  return nextWidths;
};

export const createTableResize = (
  editor: Editor,
  table: Element,
  target: TableResizeTarget,
  state: TableWidthState
) => {
  const authored = getOptionalAuthoredRead(editor);

  if (authored?.gridLocked(table)) {
    throw new RangeError(
      'Table resize cannot start while the table waits for review as a deletion or holds a row, column or format change.'
    );
  }
  const minimum = isPositiveFiniteNumber(state.minColumnWidth)
    ? state.minColumnWidth
    : 1;

  if ('rowIndex' in target && target.rowIndex !== undefined) {
    const { height, rowIndex } = target;

    if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) {
      throw new TypeError(
        'Table resize requires a non-negative integer row index.'
      );
    }
    if (!isPositiveFiniteNumber(height)) {
      throw new TypeError('Table resize requires a positive row height.');
    }
    if (rowIndex >= table.children.length) {
      throw new RangeError('Table resize requires an existing row.');
    }

    return (delta: number): TableResize => {
      if (!Number.isFinite(delta)) {
        throw new TypeError('Table resize delta must be finite.');
      }

      return { height: Math.max(1, height + delta), rowIndex };
    };
  }

  const columnCount = getTableColumnCount(table);
  const index = target.colIndex;

  if (!Number.isSafeInteger(index) || index < 0 || index >= columnCount) {
    throw new RangeError('Table resize requires an existing column.');
  }

  const measured = target.widths;

  if (
    measured !== undefined &&
    (!Array.isArray(measured) ||
      measured.length !== columnCount ||
      !measured.every(isPositiveFiniteNumber))
  ) {
    throw new TypeError(
      'Table resize widths must be an array of positive finite numbers matching the column count.'
    );
  }

  const shownSizes = getShownColumnSizes(editor, table);
  const resolvedWidths = getResolvedColumnWidths(editor, table, state);
  const widths = resolvedWidths.map((fallback, col) => {
    const explicit = shownSizes?.[col];

    if (explicit !== null && explicit !== undefined) return explicit;

    return measured?.[col] ?? fallback;
  });
  const seedUnresized =
    measured !== undefined &&
    (!shownSizes ||
      shownSizes.length < columnCount ||
      shownSizes.some((size) => size === null));

  return (delta: number): TableResize => {
    if (!Number.isFinite(delta)) {
      throw new TypeError('Table resize delta must be finite.');
    }

    const initial = widths[index];
    const adjacent = widths[index + 1];
    const width = Math.max(
      Math.min(minimum, initial),
      Math.min(
        initial + delta,
        adjacent === undefined
          ? Number.POSITIVE_INFINITY
          : initial + adjacent - Math.min(minimum, adjacent)
      )
    );
    const columns: [TableColumnResize, ...TableColumnResize[]] = [
      { colIndex: index, width },
    ];

    if (adjacent !== undefined) {
      columns.push({ colIndex: index + 1, width: initial + adjacent - width });
    }
    if (seedUnresized) {
      for (let col = 0; col < columnCount; col++) {
        if (col === index || col === index + 1) continue;
        columns.push({ colIndex: col, width: widths[col] });
      }
    }

    return { columns };
  };
};
