import { parseCssColorToHex } from './colors';
import type { DocxBorder, DocxTableCell } from './docxMappingTypes.internal';
import { pointToEighthPt } from './units';
import { readWordColor } from './wordProperties';
import {
  wordAttr,
  wordChild,
  el,
  type XmlRaw,
  type XmlElement,
} from './xmlTree';

type PlateTableCellBorder = Readonly<{
  color?: string;
  style?: 'dashed' | 'dotted' | 'double' | 'none' | 'solid';
  width?: number;
}>;

const CELL_BORDER_SIDES = ['top', 'left', 'bottom', 'right'] as const;
export const TABLE_BORDER_SIDES = [
  ...CELL_BORDER_SIDES,
  'insideH',
  'insideV',
] as const;
type Edge = (typeof CELL_BORDER_SIDES)[number];
type Borders<T> = Partial<Record<Edge, T>>;
type PlateTableCellBorders = Readonly<Borders<PlateTableCellBorder>>;

const mapBorders = <A, B>(
  source: Borders<A> | undefined,
  convert: (edge: A | undefined) => B | undefined
) => {
  if (!source) return undefined;
  const edges: Borders<B> = {};
  for (const key of ['bottom', 'left', 'right', 'top'] as const) {
    const edge = convert(source[key]);
    if (edge) edges[key] = edge;
  }
  return Object.keys(edges).length ? edges : undefined;
};
const toDocxBorderStyle = (value: string | undefined): DocxBorder['style'] => {
  const style = value?.trim().toLowerCase();
  if (style === 'solid' || style === 'single') return 'single';
  if (
    style === 'dashed' ||
    style === 'dotted' ||
    style === 'double' ||
    style === 'none'
  ) {
    return style;
  }
  return undefined;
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
  return mapBorders(borders as PlateTableCellBorders, toDocxCellBorder);
};

const fromDocxCellBorder = (
  border: DocxBorder | undefined
): PlateTableCellBorder | undefined => {
  if (!border) return undefined;
  const style = border.style === 'single' ? 'solid' : border.style;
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
): PlateTableCellBorders | undefined => mapBorders(borders, fromDocxCellBorder);

export type ParsedBorderEdge = Readonly<{
  border: DocxBorder;
  isNativeSingle: boolean;
}>;
export type ParsedCellBorders = Readonly<Borders<ParsedBorderEdge>>;
export type ParsedTableBorders = Readonly<
  Partial<Record<(typeof TABLE_BORDER_SIDES)[number], ParsedBorderEdge>>
>;
const readWordBorderEdge = (
  unsupported: () => void,
  element: XmlElement | undefined
): ParsedBorderEdge | undefined => {
  if (!element) return undefined;
  const rawVal = wordAttr(element, 'val')?.trim().toLowerCase();

  if (!rawVal) return undefined;
  if (rawVal === 'none' || rawVal === 'nil') {
    return {
      border: { sizePt: 0, style: 'none' },
      isNativeSingle: false,
    };
  }
  const native =
    rawVal === 'single' ||
    rawVal === 'dashed' ||
    rawVal === 'dotted' ||
    rawVal === 'double';
  if (!native) unsupported();
  const style: DocxBorder['style'] = native ? rawVal : 'single';
  const isNativeSingle = rawVal === 'single';
  const szRaw = Number(wordAttr(element, 'sz'));
  const sizePt = Number.isFinite(szRaw) && szRaw > 0 ? szRaw / 8 : undefined;
  const colorRead = readWordColor(element, 'color');
  const color = colorRead.kind === 'value' ? `#${colorRead.hex}` : undefined;

  return {
    border: {
      ...(color ? { color } : {}),
      ...(sizePt === undefined ? {} : { sizePt }),
      style,
    },
    isNativeSingle,
  };
};

export const readBorders = (
  unsupported: () => void,
  node: XmlElement | undefined,
  rtl: boolean,
  table: boolean
) => {
  if (!node) return undefined;
  const edges: Partial<Record<keyof ParsedTableBorders, ParsedBorderEdge>> = {};
  for (const side of table ? TABLE_BORDER_SIDES : CELL_BORDER_SIDES) {
    const alias =
      side === 'left'
        ? rtl
          ? 'end'
          : 'start'
        : side === 'right'
          ? rtl
            ? 'start'
            : 'end'
          : undefined;
    const edge = readWordBorderEdge(
      unsupported,
      wordChild(node, side) ?? (alias ? wordChild(node, alias) : undefined)
    );
    if (edge) edges[side] = edge;
  }
  return Object.keys(edges).length ? edges : undefined;
};
const buildBorderEdgeXml = (
  side: string,
  border: DocxBorder | undefined,
  fallbackColor: string
): XmlRaw | null => {
  if (!border) return null;
  if (border.style === 'none' || border.sizePt === 0) {
    return el(`w:${side}`, { 'w:val': 'nil' });
  }
  const size =
    border.sizePt !== undefined
      ? Math.max(2, pointToEighthPt(border.sizePt))
      : 6;

  return el(`w:${side}`, {
    'w:color': parseCssColorToHex(border.color) ?? fallbackColor,
    'w:space': '0',
    'w:sz': size,
    'w:val': border.style ?? 'single',
  });
};

export const writeCellBorders = (
  borders: DocxTableCell['borders'],
  color: string
) => {
  if (!borders) return null;
  const edges = CELL_BORDER_SIDES.map((side) =>
    buildBorderEdgeXml(side, borders[side], color)
  ).filter((edge) => edge !== null);
  return edges.length ? el('w:tcBorders', undefined, edges) : null;
};
