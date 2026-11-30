import type { Element } from '../facade';
import type { BoardStyleSize } from '../features/board/lib/boardStyle.internal';
import type { DocumentMigrationTarget } from './documentMigrations';

const DEFAULT_EXCALIDRAW_STROKES = new Set(['#000', '#000000', '#1e1e1e']);

export type RecordValue = Readonly<Record<string, unknown>>;

export type NormalizedBox = Readonly<{
  height: number;
  width: number;
  x: number;
  y: number;
}>;

export const isRecord = (value: unknown): value is RecordValue =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

export const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export const toFraction = (value: number, from: number, length: number) =>
  length > 0 ? Math.round(((value - from) / length) * 10_000) / 10_000 : 0.5;

export const mapStrokeWidth = (value: unknown): BoardStyleSize | undefined => {
  if (!isFiniteNumber(value)) return undefined;
  if (value <= 1) return 's';
  if (value <= 2) return 'm';
  if (value <= 4) return 'l';

  return 'xl';
};

export const mapTextSize = (value: unknown): BoardStyleSize | undefined => {
  if (!isFiniteNumber(value)) return undefined;
  if (value <= 14) return 's';
  if (value <= 20) return 'm';
  if (value <= 28) return 'l';

  return 'xl';
};

export const mapDash = (
  value: unknown
): 'dashed' | 'dotted' | 'solid' | undefined => {
  if (value === 'dashed' || value === 'dotted' || value === 'solid') {
    return value;
  }

  return undefined;
};

export const readExcalidrawText = (el: RecordValue): string => {
  if (typeof el.originalText === 'string') return el.originalText;
  if (typeof el.text === 'string') return el.text;

  return '';
};

export const mapOpacity = (value: unknown): number | undefined => {
  if (!isFiniteNumber(value)) return undefined;

  return Math.min(1, Math.max(0.1, Math.round(value) / 100));
};

export const mapFill = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();

  if (trimmed === '' || trimmed.toLowerCase() === 'transparent') {
    return 'none';
  }

  return trimmed;
};

export const mapStrokeColor = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();

  if (trimmed === '' || DEFAULT_EXCALIDRAW_STROKES.has(trimmed.toLowerCase())) {
    return undefined;
  }

  return trimmed;
};

export const normalizeBox = (
  el: RecordValue,
  minWidth = 1,
  minHeight = 1
): NormalizedBox | null => {
  const { height, width, x, y } = el;

  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isFiniteNumber(width) ||
    !isFiniteNumber(height)
  ) {
    return null;
  }

  return {
    height: Math.max(minHeight, Math.abs(height)),
    width: Math.max(minWidth, Math.abs(width)),
    x: width < 0 ? x + width : x,
    y: height < 0 ? y + height : y,
  };
};

export const readPoints = (
  el: RecordValue
): Array<readonly [number, number]> => {
  const { points, x, y } = el;

  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !Array.isArray(points)) {
    return [];
  }

  const out: Array<readonly [number, number]> = [];

  for (const pt of points) {
    if (
      !Array.isArray(pt) ||
      pt.length < 2 ||
      !isFiniteNumber(pt[0]) ||
      !isFiniteNumber(pt[1])
    ) {
      return [];
    }
    out.push([x + pt[0], y + pt[1]]);
  }

  return out;
};

export const resolveLabelBlockType = (
  target: DocumentMigrationTarget,
  shapeType: string,
  paragraphType: string | undefined
): string | null => {
  const content = target.schema.element(shapeType)?.content;

  if (!content) return null;
  if (
    paragraphType &&
    (content.allowsUnknownElements ||
      content.allowedElementTypes.includes(paragraphType))
  ) {
    return paragraphType;
  }
  if (typeof content.default === 'object' && content.default !== null) {
    return content.default.type;
  }

  return content.allowedElementTypes[0] ?? null;
};

export const textToBlocks = (text: string, blockType: string): Element[] =>
  text.split('\n').map((line) => ({
    children: [{ text: line }],
    type: blockType,
  }));
