import type { DocxBorder, DocxTableCell } from './docxMappingTypes.internal';

type PlateTableCellBorder = Readonly<{
  color?: string;
  style?: 'dashed' | 'dotted' | 'double' | 'none' | 'solid';
  width?: number;
}>;

type PlateTableCellBorders = Readonly<{
  bottom?: PlateTableCellBorder;
  left?: PlateTableCellBorder;
  right?: PlateTableCellBorder;
  top?: PlateTableCellBorder;
}>;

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
    case 'single':
    case 'solid': {
      return 'single';
    }
    default: {
      return undefined;
    }
  }
};

const toDocxCellBorder = (
  border: PlateTableCellBorder | undefined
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
  const source = borders as PlateTableCellBorders;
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
): PlateTableCellBorder['style'] | undefined => {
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
): PlateTableCellBorder | undefined => {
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
): PlateTableCellBorders | undefined => {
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
