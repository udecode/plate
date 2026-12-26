import type { DocxBorder } from '../../internal/docxMappingTypes.internal';
import {
  wordAttr,
  wordChild,
  xmlChildElements,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  dropProperty,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import type {
  ParsedBorderEdge,
  ParsedCellBorders,
  ParsedTableBorders,
} from './readWordHelpers';
import { readWordColor } from './wordStyleClassify.internal';

const readWordBorderEdge = (
  ctx: ReadWordStoryContext,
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
  let style: DocxBorder['style'];
  const isNativeSingle = rawVal === 'single';

  switch (rawVal) {
    case 'dashed':
    case 'dotted':
    case 'double':
    case 'single': {
      style = rawVal;
      break;
    }
    default: {
      dropProperty(ctx, 'border-style');
      style = 'single';
    }
  }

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

const readFourEdgeBorders = (
  ctx: ReadWordStoryContext,
  bordersEl: XmlElement,
  isRtl: boolean
): ParsedCellBorders => {
  const top = readWordBorderEdge(ctx, wordChild(bordersEl, 'top'));
  const bottom = readWordBorderEdge(ctx, wordChild(bordersEl, 'bottom'));
  const left = readWordBorderEdge(
    ctx,
    wordChild(bordersEl, 'left') ??
      wordChild(bordersEl, isRtl ? 'end' : 'start')
  );
  const right = readWordBorderEdge(
    ctx,
    wordChild(bordersEl, 'right') ??
      wordChild(bordersEl, isRtl ? 'start' : 'end')
  );

  return {
    ...(bottom ? { bottom } : {}),
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(top ? { top } : {}),
  };
};

export const readTableBorders = (
  ctx: ReadWordStoryContext,
  bordersEl: XmlElement | undefined,
  isRtl: boolean
): ParsedTableBorders | undefined => {
  if (!bordersEl) return undefined;
  const edges = readFourEdgeBorders(ctx, bordersEl, isRtl);
  const insideH = readWordBorderEdge(ctx, wordChild(bordersEl, 'insideH'));
  const insideV = readWordBorderEdge(ctx, wordChild(bordersEl, 'insideV'));
  const out: ParsedTableBorders = {
    ...edges,
    ...(insideH ? { insideH } : {}),
    ...(insideV ? { insideV } : {}),
  };

  return Object.keys(out).length > 0 ? out : undefined;
};

export const readCellBorders = (
  ctx: ReadWordStoryContext,
  bordersEl: XmlElement | undefined,
  isRtl: boolean
): ParsedCellBorders | undefined => {
  if (!bordersEl) return undefined;
  const edges = readFourEdgeBorders(ctx, bordersEl, isRtl);

  return Object.keys(edges).length > 0 ? edges : undefined;
};

export const readWordVAlign = (
  vAlignEl: XmlElement | undefined
): 'bottom' | 'center' | 'top' | undefined => {
  const val = wordAttr(vAlignEl, 'val')?.trim().toLowerCase();

  if (val === 'top' || val === 'center' || val === 'bottom') {
    return val;
  }

  return undefined;
};

const serializeXmlElementCanonical = (element: XmlElement): string => {
  const attrs = element.attributes
    .filter((attr) => attr.prefix !== 'xmlns' && attr.name !== 'xmlns')
    .map((attr) => `${attr.uri}:${attr.local}=${attr.value}`)
    .sort()
    .join(',');
  const children = xmlChildElements(element)
    .map(serializeXmlElementCanonical)
    .join('');

  return `<${element.uri}:${element.local}[${attrs}]>${children}</>`;
};

export const xmlSubsetSignature = (
  parent: XmlElement | undefined,
  excludedLocals: ReadonlySet<string>
): string => {
  if (!parent) return '';

  return xmlChildElements(parent)
    .filter((child) => !excludedLocals.has(child.local))
    .map(serializeXmlElementCanonical)
    .join('');
};
