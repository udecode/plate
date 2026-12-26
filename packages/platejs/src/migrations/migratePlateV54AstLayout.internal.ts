import { type ElementNode, isElementNode } from '../core';
import { isRecord, withoutKeys } from './migratePlateV54Stage.internal';

const BORDER_DIRECTIONS = new Set(['bottom', 'left', 'right', 'top']);
const LEGACY_COLUMN_WIDTH_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))%?$/;

const parseLegacyColumnWidth = (value: unknown): number | undefined => {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  if (typeof value !== 'string') return undefined;

  const match = LEGACY_COLUMN_WIDTH_RE.exec(value.trim());

  if (!match) return undefined;

  const parsed = Number(match[1]);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

export const normalizeColumnGroupLayout = (
  element: ElementNode,
  columnType: string | undefined,
  location: string
): ElementNode => {
  let next = element;
  const layout = Reflect.get(next, 'layout');

  if (columnType) {
    const columnCount = next.children.filter(
      (child) => isElementNode(child) && child.type === columnType
    ).length;
    const hasLegacyScale =
      Array.isArray(layout) ||
      next.children.some(
        (child) =>
          isElementNode(child) &&
          child.type === columnType &&
          typeof child.width === 'string'
      );
    const fallbackWidth = hasLegacyScale ? 100 / Math.max(columnCount, 1) : 1;
    const resolvedWidths = next.children.map((child, index) => {
      if (!isElementNode(child) || child.type !== columnType) {
        return undefined;
      }

      const rawLayout: unknown = Array.isArray(layout)
        ? layout[index]
        : undefined;
      const layoutWidth =
        typeof rawLayout === 'number' &&
        Number.isFinite(rawLayout) &&
        rawLayout > 0
          ? rawLayout
          : undefined;
      const childWidth = parseLegacyColumnWidth(child.width);

      if (
        childWidth !== undefined &&
        layoutWidth !== undefined &&
        Math.abs(childWidth - layoutWidth) > 1e-6
      ) {
        throw new Error(
          `Plate v54 migration collision at ${location}.children.${index}: layout width "${layoutWidth}%" conflicts with property "width" value "${String(child.width)}".`
        );
      }

      return childWidth ?? layoutWidth ?? fallbackWidth;
    });

    const numericWidths = resolvedWidths.filter(
      (value): value is number => value !== undefined
    );
    const allEqual =
      numericWidths.length > 0 &&
      numericWidths.every((value) => Math.abs(value - numericWidths[0]) < 1e-6);

    const nextChildren = next.children.map((child, index) => {
      if (!isElementNode(child) || child.type !== columnType) {
        return child;
      }

      const resolved = resolvedWidths[index] ?? 1;
      const targetWidth =
        allEqual || Math.abs(resolved - 1) < 1e-9 ? undefined : resolved;

      if (targetWidth === undefined) {
        return withoutKeys(child, ['width']);
      }

      return child.width === targetWidth
        ? child
        : { ...child, width: targetWidth };
    });

    if (nextChildren.some((child, index) => child !== next.children[index])) {
      next = { ...next, children: nextChildren };
    }
  }

  return withoutKeys(next, ['layout']);
};

export const normalizeStandaloneColumnWidth = (
  element: ElementNode
): ElementNode => {
  if (!Object.hasOwn(element, 'width')) return element;

  const rawWidth = Reflect.get(element, 'width');
  const parsed = parseLegacyColumnWidth(rawWidth);

  if (parsed === undefined || Math.abs(parsed - 1) < 1e-9) {
    return withoutKeys(element, ['width']);
  }

  return parsed === rawWidth ? element : { ...element, width: parsed };
};

export const normalizeTableCellBorders = (
  element: ElementNode
): ElementNode => {
  if (!Object.hasOwn(element, 'borders')) return element;

  const borders = Reflect.get(element, 'borders');

  if (!isRecord(borders)) return withoutKeys(element, ['borders']);

  let bordersChanged = false;
  const nextBorders = Object.fromEntries(
    Object.entries(borders).flatMap(([direction, border]) => {
      if (!BORDER_DIRECTIONS.has(direction) || !isRecord(border)) {
        bordersChanged = true;

        return [];
      }

      const nextBorder: Record<string, unknown> = {};

      if (typeof border.color === 'string') {
        nextBorder.color = border.color;
      }
      if (typeof border.style === 'string') {
        nextBorder.style = border.style;
      }
      if (typeof border.width === 'number' && Number.isFinite(border.width)) {
        nextBorder.width = Math.max(0, border.width);
      }

      if (
        Object.keys(border).length !== Object.keys(nextBorder).length ||
        Object.entries(nextBorder).some(
          ([key, value]) => !Object.is(border[key], value)
        )
      ) {
        bordersChanged = true;
      }

      return [[direction, nextBorder]];
    })
  );

  return bordersChanged ? { ...element, borders: nextBorders } : element;
};

export const normalizeTableColumnWidths = (
  element: ElementNode
): ElementNode => {
  const columnWidths = Reflect.get(element, 'columnWidths');

  if (Array.isArray(columnWidths)) {
    let widthsChanged = false;
    const nextColumnWidths = columnWidths.map((width) => {
      const normalized =
        typeof width === 'number' && Number.isFinite(width) && width > 0
          ? width
          : null;

      if (!Object.is(normalized, width)) widthsChanged = true;

      return normalized;
    });

    return widthsChanged
      ? { ...element, columnWidths: nextColumnWidths }
      : element;
  }

  return Object.hasOwn(element, 'columnWidths')
    ? withoutKeys(element, ['columnWidths'])
    : element;
};
