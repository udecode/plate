import type { DocxBorder, DocxTableCell } from '../../../../core';
import type { TableCellBorder, TableCellBorders } from '../types';

export const toDocxBorderStyle = (
  style: string | undefined
): DocxBorder['style'] => {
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

export const toDocxCellBorder = (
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
