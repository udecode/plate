import type { ElementNode } from '../core';
import type { DocumentMigrationTarget } from './document-migrations';
import type { resolveV54BuiltIns } from './migratePlateV54BuiltIns.internal';
import { isNonEmptyString, isRecord } from './migratePlateV54Stage.internal';
import type { BoardStyleSize } from './migration-builtins.internal';

const DEFAULT_EXCALIDRAW_STROKES = new Set(['#000', '#000000', '#1e1e1e']);
const BASE_62_DIGITS =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export type RecordValue = Readonly<Record<string, unknown>>;

export type BoardShapeDraft = ElementNode & Record<string, unknown>;

export type NormalizedBox = Readonly<{
  height: number;
  width: number;
  x: number;
  y: number;
}>;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

const toFraction = (value: number, from: number, length: number) =>
  length > 0 ? Math.round(((value - from) / length) * 10_000) / 10_000 : 0.5;

export const generateBase62OrderKeys = (count: number): string[] => {
  if (count <= 0) return [];
  const keys: string[] = [];
  let headCode = 97;
  let digits = [0];

  for (let i = 0; i < count; i += 1) {
    let key = String.fromCharCode(headCode);

    for (const digit of digits) {
      key += BASE_62_DIGITS[digit];
    }
    keys.push(key);

    let carry = true;

    for (let j = digits.length - 1; j >= 0 && carry; j -= 1) {
      digits[j] += 1;
      if (digits[j] < 62) {
        carry = false;
      } else {
        digits[j] = 0;
      }
    }
    if (carry) {
      headCode += 1;
      digits = new Array<number>(digits.length + 1).fill(0);
    }
  }

  return keys;
};

export const allocateUniqueId = (
  preferred: unknown,
  fallbackPrefix: string,
  used: Set<string>
): string => {
  const base = isNonEmptyString(preferred)
    ? preferred.trim()
    : `${fallbackPrefix}-1`;

  if (!used.has(base)) {
    used.add(base);

    return base;
  }

  let suffix = 2;
  let candidate = `${base}-${suffix}`;

  while (used.has(candidate)) {
    suffix += 1;
    candidate = `${base}-${suffix}`;
  }
  used.add(candidate);

  return candidate;
};

const mapSize = (
  value: unknown,
  [s, m, l]: readonly [number, number, number]
): BoardStyleSize | undefined => {
  if (!isFiniteNumber(value)) return undefined;
  if (value <= s) return 's';
  if (value <= m) return 'm';

  return value <= l ? 'l' : 'xl';
};

const mapStrokeWidth = (value: unknown) => mapSize(value, [1, 2, 4]);

const mapTextSize = (value: unknown) => mapSize(value, [14, 20, 28]);

const mapDash = (value: unknown): 'dashed' | 'dotted' | 'solid' | undefined =>
  value === 'dashed' || value === 'dotted' || value === 'solid'
    ? value
    : undefined;

export const readExcalidrawText = (el: RecordValue): string =>
  typeof el.originalText === 'string'
    ? el.originalText
    : typeof el.text === 'string'
      ? el.text
      : '';

const mapOpacity = (value: unknown): number | undefined =>
  isFiniteNumber(value)
    ? Math.min(1, Math.max(0.1, Math.round(value) / 100))
    : undefined;

const mapFill = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();

  return trimmed === '' || trimmed.toLowerCase() === 'transparent'
    ? 'none'
    : trimmed;
};

const mapStrokeColor = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();

  return trimmed === '' || DEFAULT_EXCALIDRAW_STROKES.has(trimmed.toLowerCase())
    ? undefined
    : trimmed;
};

export const assignShapeStyles = (
  node: BoardShapeDraft,
  el: RecordValue,
  options: Readonly<{
    dash?: boolean;
    fill?: boolean;
    fontSize?: unknown;
    opacity?: boolean;
    strokeColor?: boolean;
    strokeWidth?: boolean;
  }>
) => {
  const entries = [
    ['dash', options.dash ? mapDash(el.strokeStyle) : undefined],
    ['fill', options.fill ? mapFill(el.backgroundColor) : undefined],
    ['opacity', options.opacity ? mapOpacity(el.opacity) : undefined],
    [
      'strokeColor',
      options.strokeColor ? mapStrokeColor(el.strokeColor) : undefined,
    ],
    [
      'strokeWidth',
      options.strokeWidth ? mapStrokeWidth(el.strokeWidth) : undefined,
    ],
    [
      'textSize',
      options.fontSize !== undefined
        ? mapTextSize(options.fontSize)
        : undefined,
    ],
  ] as const;

  for (const [key, value] of entries) {
    if (value !== undefined) node[key] = value;
  }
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

const resolveLabelBlockType = (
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

export const textToBlocks = (text: string, blockType: string): ElementNode[] =>
  text.split('\n').map((line) => ({
    children: [{ text: line }],
    type: blockType,
  }));

export const resolveSceneCapabilities = ({
  allowedShapes,
  boardTypes,
  imageType,
  paragraphType,
  target,
}: Readonly<{
  allowedShapes: ReadonlySet<string> | null;
  boardTypes: ReturnType<typeof resolveV54BuiltIns>['board'];
  imageType: string | undefined;
  paragraphType: string | undefined;
  target: DocumentMigrationTarget;
}>) => {
  const canEmit = (shapeType: string | undefined): shapeType is string =>
    shapeType !== undefined &&
    (allowedShapes === null || allowedShapes.has(shapeType));

  const frameType = canEmit(boardTypes.frame) ? boardTypes.frame : undefined;
  const geoType = canEmit(boardTypes.geo) ? boardTypes.geo : undefined;
  const textType = canEmit(boardTypes.text) ? boardTypes.text : undefined;
  const arrowType = canEmit(boardTypes.arrow) ? boardTypes.arrow : undefined;
  const strokeType = canEmit(boardTypes.stroke) ? boardTypes.stroke : undefined;
  const boardImageType = canEmit(boardTypes.image)
    ? boardTypes.image
    : undefined;
  const boardImageContent = boardImageType
    ? target.schema.element(boardImageType)?.content
    : undefined;
  const imageChildAllowed = Boolean(
    boardImageContent &&
    imageType &&
    (boardImageContent.allowsUnknownElements ||
      boardImageContent.allowedElementTypes.includes(imageType))
  );
  const imageUrlValidator = imageChildAllowed
    ? target.schema.property({
        key: 'url',
        placement: 'element',
        type: imageType,
      })?.value.validate
    : undefined;

  const labelOf = (shapeType: string | undefined) =>
    shapeType ? resolveLabelBlockType(target, shapeType, paragraphType) : null;

  return {
    arrowLabelBlock: labelOf(arrowType),
    arrowType,
    boardImageType,
    frameType,
    geoLabelBlock: labelOf(geoType),
    geoType,
    imageChildAllowed,
    imageUrlValidator,
    strokeType,
    textLabelBlock: labelOf(textType),
    textType,
  };
};

export const GEO_TYPES = new Set(['diamond', 'ellipse', 'rectangle']);

export const rawIdOf = (el: RecordValue) =>
  typeof el.id === 'string' ? el.id : '';

export const collectBoundTexts = (
  rawElements: readonly RecordValue[],
  hasGeoLabels: boolean,
  hasArrowLabels: boolean
) => {
  const labelContainerIds = new Set<string>();

  for (const el of rawElements) {
    const id = rawIdOf(el);

    if (
      id &&
      ((hasGeoLabels &&
        typeof el.type === 'string' &&
        GEO_TYPES.has(el.type) &&
        normalizeBox(el) !== null) ||
        (hasArrowLabels && el.type === 'arrow' && readPoints(el).length >= 2))
    ) {
      labelContainerIds.add(id);
    }
  }

  const boundTextByContainer = new Map<
    string,
    Readonly<{ fontSize: unknown; text: string }>
  >();
  const consumedTextElements = new Set<RecordValue>();

  for (const el of rawElements) {
    if (el.type !== 'text') continue;
    const containerId =
      typeof el.containerId === 'string' ? el.containerId : '';

    if (
      containerId &&
      labelContainerIds.has(containerId) &&
      !boundTextByContainer.has(containerId)
    ) {
      boundTextByContainer.set(containerId, {
        fontSize: el.fontSize,
        text: readExcalidrawText(el),
      });
      consumedTextElements.add(el);
    }
  }

  return { boundTextByContainer, consumedTextElements };
};

export const resolveArrowEnd = (
  binding: unknown,
  pt: readonly [number, number],
  dx: number,
  dy: number,
  arrowTargets: ReadonlyMap<string, string>
): Record<string, unknown> => {
  const targetRawId =
    isRecord(binding) && typeof binding.elementId === 'string'
      ? binding.elementId
      : '';
  const targetShapeId = targetRawId ? arrowTargets.get(targetRawId) : undefined;

  return targetShapeId
    ? {
        anchor: [0.5, 0.5],
        shape: targetShapeId,
        x: pt[0] + dx,
        y: pt[1] + dy,
      }
    : { x: pt[0] + dx, y: pt[1] + dy };
};

export const buildStrokeGeometry = (
  points: ReadonlyArray<readonly [number, number]>,
  pressures: unknown,
  dx: number,
  dy: number,
  reach: number
): Readonly<{
  absX: number;
  absY: number;
  flatPoints: number[];
  height: number;
  width: number;
}> => {
  const translated = points.map(([px, py]) => [px + dx, py + dy] as const);
  const xs = translated.map(([px]) => px);
  const ys = translated.map(([, py]) => py);
  const fromX = Math.min(...xs);
  const fromY = Math.min(...ys);
  const extentW = Math.max(...xs) - fromX;
  const extentH = Math.max(...ys) - fromY;
  const rawPressures = Array.isArray(pressures) ? pressures : [];
  const flatPoints: number[] = [];

  for (let i = 0; i < translated.length; i += 1) {
    const [px, py] = translated[i];
    const rawPressure = rawPressures[i];

    flatPoints.push(
      toFraction(px, fromX, extentW),
      toFraction(py, fromY, extentH),
      isFiniteNumber(rawPressure) ? clamp01(rawPressure) : 0.5
    );
  }

  return {
    absX: fromX - reach,
    absY: fromY - reach,
    flatPoints,
    height: extentH + 2 * reach,
    width: extentW + 2 * reach,
  };
};
