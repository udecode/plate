import { type Descendant, type ElementNode, isElementNode } from '../core';
import type {
  NodeContext,
  PropertyOwnership,
} from './migratePlateV54Ownership.internal';
import { isRecord } from './migratePlateV54Stage.internal';

const readPositiveSafeInt = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : 1;

const deriveTableColumnWidths = (
  input: ElementNode,
  strippedCellSizes: WeakMap<Descendant, unknown>
): number[] | undefined => {
  const rows = input.children.filter((child): child is ElementNode =>
    isElementNode(child)
  );
  const widths: Array<number | undefined> = [];
  const occupiedRows: number[] = [];
  let columnCount = 0;

  rows.forEach((row, rowIndex) => {
    if (rowIndex > 0) {
      occupiedRows.forEach((remaining, index) => {
        occupiedRows[index] = Math.max(0, remaining - 1);
      });
    }

    let column = 0;

    row.children.forEach((cell) => {
      if (!isElementNode(cell)) return;

      const columnSpan = readPositiveSafeInt(cell.colSpan);

      while (
        Array.from(
          { length: columnSpan },
          (_, offset) => occupiedRows[column + offset] ?? 0
        ).some((remaining) => remaining > 0)
      ) {
        column += 1;
      }

      const rowSpan = readPositiveSafeInt(cell.rowSpan);
      const strippedSize = strippedCellSizes.get(cell);
      const size =
        typeof strippedSize === 'number' && Number.isFinite(strippedSize)
          ? strippedSize
          : undefined;
      const spanIndices = Array.from(
        { length: columnSpan },
        (_, offset) => column + offset
      );
      const unknownIndices = spanIndices.filter(
        (index) => widths[index] === undefined
      );
      const knownWidth = spanIndices.reduce(
        (total, index) => total + (widths[index] ?? 0),
        0
      );
      const unknownWidth =
        size !== undefined && unknownIndices.length > 0
          ? Math.max(0, size - knownWidth) / unknownIndices.length
          : undefined;

      for (const index of spanIndices) {
        if (unknownWidth !== undefined && widths[index] === undefined) {
          widths[index] = unknownWidth;
        }
        if (rowSpan > 1) {
          occupiedRows[index] = Math.max(occupiedRows[index] ?? 0, rowSpan);
        }
      }

      column += columnSpan;
      columnCount = Math.max(columnCount, column);
    });
  });

  widths.length = columnCount;
  const normalizedWidths = Array.from(
    { length: columnCount },
    (_, index) => widths[index]
  );

  return normalizedWidths.some((width) => width !== undefined)
    ? normalizedWidths.map((width) => width ?? 0)
    : undefined;
};

export const migrateProfileTableElement = (
  element: ElementNode,
  input: ElementNode,
  location: string,
  context: NodeContext,
  strippedCellSizes: WeakMap<Descendant, unknown>,
  ownership: PropertyOwnership
): ElementNode => {
  let next = ownership.renameElementProperty(
    element,
    'colSizes',
    'columnWidths',
    location,
    context
  );

  if (!Object.hasOwn(next, 'columnWidths')) {
    const columnWidths = deriveTableColumnWidths(input, strippedCellSizes);

    if (columnWidths) {
      next = { ...next, columnWidths };
    }
  }

  return next;
};

export const migrateProfileTableCellElement = (
  element: ElementNode,
  input: ElementNode,
  location: string,
  context: NodeContext,
  strippedCellSizes: WeakMap<Descendant, unknown>,
  ownership: PropertyOwnership
): ElementNode => {
  let next = ownership.renameElementProperty(
    element,
    'background',
    'backgroundColor',
    location,
    context
  );

  if (Object.hasOwn(next, 'borders')) {
    const borders = Reflect.get(next, 'borders');

    if (!isRecord(borders)) {
      throw new Error(
        `Legacy table borders at ${location}.borders must be an object.`
      );
    }

    let bordersChanged = false;
    const nextBorders = Object.fromEntries(
      Object.entries(borders).map(([direction, border]) => {
        if (!isRecord(border) || !Object.hasOwn(border, 'size')) {
          return [direction, border];
        }
        if (Object.hasOwn(border, 'width')) {
          throw new Error(
            `Plate v53 migration collision at ${location}.borders.${direction}: properties "size" and "width" are both present.`
          );
        }

        const { size, ...rest } = border;

        bordersChanged = true;

        return [direction, { ...rest, width: size }];
      })
    );

    if (bordersChanged) next = { ...next, borders: nextBorders };
  }

  if (
    Object.hasOwn(next, 'size') &&
    !ownership.ownsProperty(next.type, 'size', context)
  ) {
    const { size, ...withoutSize } = next;

    strippedCellSizes.set(input, size);
    next = withoutSize;
  }

  return next;
};
