import {
  MAIN_ROOT_KEY,
  isElementNode,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  type Path,
  type Point,
} from '../core';
import type { AuthoredMark } from './authored.internal';
import type { DocumentMigrationTarget } from './document-migrations';
import { deriveDocumentValue, type Value } from './envelope.internal';
import {
  BOARD_SHAPES_SLOT,
  BOARD_STROKE_REACH,
  type BoardPlace,
  type BoardStyleSize,
} from './schema-builtins.internal';
import {
  mapStage,
  forEachDocumentRoot,
  hasText,
  isRecord,
  mapElements,
  pathKey,
  builtinsFor,
  type StageResult,
  type StageInput,
  withoutKeys,
} from './v54-context.internal';
import { drawingText } from './v54-review.internal';

const DEFAULT_EXCALIDRAW_STROKES = new Set(['#000', '#000000', '#1e1e1e']);
const BASE_62_DIGITS =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

type RecordValue = Readonly<Record<string, unknown>>;

type BoardShapeDraft = ElementNode & Record<string, unknown>;

type NormalizedBox = Readonly<{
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

const generateBase62OrderKeys = (count: number): string[] => {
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

const allocateUniqueId = (
  preferred: unknown,
  fallbackPrefix: string,
  used: Set<string>
): string => {
  const base = hasText(preferred) ? preferred.trim() : `${fallbackPrefix}-1`;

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

const readExcalidrawText = (el: RecordValue): string =>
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

const assignShapeStyles = (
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

const normalizeBox = (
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

const readPoints = (el: RecordValue): Array<readonly [number, number]> => {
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

const textToBlocks = (text: string, blockType: string): ElementNode[] =>
  text.split('\n').map((line) => ({
    children: [{ text: line }],
    type: blockType,
  }));

const resolveSceneCapabilities = ({
  allowedShapes,
  boardTypes,
  imageType,
  paragraphType,
  target,
}: Readonly<{
  allowedShapes: ReadonlySet<string> | null;
  boardTypes: ReturnType<typeof builtinsFor>['board'];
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

const GEO_TYPES = new Set(['diamond', 'ellipse', 'rectangle']);

const rawIdOf = (el: RecordValue) => (typeof el.id === 'string' ? el.id : '');

const collectBoundTexts = (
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

const resolveArrowEnd = (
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

const buildStrokeGeometry = (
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

const BOARD_MIN_HEIGHT = 320;
const BOARD_DEFAULT_HEIGHT = 480;
const BOARD_MAX_HEIGHT = 640;
const SCENE_PADDING = 40;
const TEXT_MIN_WIDTH = 24;
const TEXT_MIN_HEIGHT = 32;

type FrameInfo = Readonly<{ origin: BoardPlace; shapeId: string }>;
type PendingShape = Readonly<{
  element: BoardShapeDraft;
  layer: 0 | 1;
  sourceIndex: number;
}>;
type ParsedBase = Readonly<{
  el: RecordValue;
  shapeId: string;
  sourceIndex: number;
  type: string;
}>;
type ParsedFrame = ParsedBase & Readonly<{ box: NormalizedBox }>;
type ParsedArrow = ParsedBase &
  Readonly<{
    labelBlock: string;
    points: ReadonlyArray<readonly [number, number]>;
  }>;
type ParsedBody = ParsedBase &
  (
    | Readonly<{
        box: NormalizedBox;
        geo: string;
        kind: 'geo';
        labelBlock: string;
      }>
    | Readonly<{ box: NormalizedBox; kind: 'text'; labelBlock: string }>
    | Readonly<{
        kind: 'stroke';
        points: ReadonlyArray<readonly [number, number]>;
      }>
    | Readonly<{
        box: NormalizedBox;
        dataURL: string;
        imageType: string;
        kind: 'image';
      }>
  );

const convertExcalidrawScene = ({
  allowedShapes,
  boardTypes,
  data,
  imageType,
  paragraphType,
  target,
  usedShapeIds,
}: Readonly<{
  allowedShapes: ReadonlySet<string> | null;
  boardTypes: ReturnType<typeof builtinsFor>['board'];
  data: unknown;
  imageType: string | undefined;
  paragraphType: string | undefined;
  target: DocumentMigrationTarget;
  usedShapeIds: Set<string>;
}>): Readonly<{ height: number; shapes: ElementNode[] }> => {
  if (!isRecord(data) || !Array.isArray(data.elements)) {
    return { height: BOARD_DEFAULT_HEIGHT, shapes: [] };
  }

  const files = isRecord(data.files) ? data.files : {};
  const rawElements = data.elements.filter(
    (entry): entry is RecordValue => isRecord(entry) && entry.isDeleted !== true
  );
  const {
    arrowLabelBlock,
    arrowType,
    boardImageType,
    frameType,
    geoLabelBlock,
    geoType,
    imageChildAllowed,
    imageUrlValidator,
    strokeType,
    textLabelBlock,
    textType,
  } = resolveSceneCapabilities({
    allowedShapes,
    boardTypes,
    imageType,
    paragraphType,
    target,
  });

  const { boundTextByContainer, consumedTextElements } = collectBoundTexts(
    rawElements,
    geoType !== undefined && geoLabelBlock !== null,
    arrowType !== undefined && arrowLabelBlock !== null
  );

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const includeBounds = (x0: number, y0: number, x1: number, y1: number) => {
    if (x0 < minX) minX = x0;
    if (y0 < minY) minY = y0;
    if (x1 > maxX) maxX = x1;
    if (y1 > maxY) maxY = y1;
  };
  const includeBox = (box: NormalizedBox) =>
    includeBounds(box.x, box.y, box.x + box.width, box.y + box.height);

  const parsedFrames: ParsedFrame[] = [];
  const parsedBodies: ParsedBody[] = [];
  const parsedArrows: ParsedArrow[] = [];

  rawElements.forEach((el, sourceIndex) => {
    if (consumedTextElements.has(el)) return;
    const shapeId = allocateUniqueId(
      el.id,
      `excal-${sourceIndex + 1}`,
      usedShapeIds
    );
    const kind = el.type;

    if ((kind === 'frame' || kind === 'magicframe') && frameType) {
      const box = normalizeBox(el);

      if (!box) return;
      includeBox(box);
      parsedFrames.push({ box, el, shapeId, sourceIndex, type: frameType });
    } else if (
      typeof kind === 'string' &&
      GEO_TYPES.has(kind) &&
      geoType &&
      geoLabelBlock
    ) {
      const box = normalizeBox(el);

      if (!box) return;
      includeBox(box);
      parsedBodies.push({
        box,
        el,
        geo: kind,
        kind: 'geo',
        labelBlock: geoLabelBlock,
        shapeId,
        sourceIndex,
        type: geoType,
      });
    } else if (kind === 'text' && textType && textLabelBlock) {
      const box = normalizeBox(el, TEXT_MIN_WIDTH, TEXT_MIN_HEIGHT);

      if (!box) return;
      includeBox(box);
      parsedBodies.push({
        box,
        el,
        kind: 'text',
        labelBlock: textLabelBlock,
        shapeId,
        sourceIndex,
        type: textType,
      });
    } else if ((kind === 'freedraw' || kind === 'line') && strokeType) {
      const points = readPoints(el);

      if (points.length === 0) return;
      for (const [px, py] of points) {
        includeBounds(
          px - BOARD_STROKE_REACH,
          py - BOARD_STROKE_REACH,
          px + BOARD_STROKE_REACH,
          py + BOARD_STROKE_REACH
        );
      }
      parsedBodies.push({
        el,
        kind: 'stroke',
        points,
        shapeId,
        sourceIndex,
        type: strokeType,
      });
    } else if (
      kind === 'image' &&
      boardImageType &&
      imageChildAllowed &&
      imageType
    ) {
      const box = normalizeBox(el);
      const fileId = typeof el.fileId === 'string' ? el.fileId : '';
      const file = fileId ? files[fileId] : undefined;
      const dataURL = isRecord(file) ? file.dataURL : undefined;

      if (
        !box ||
        !hasText(dataURL) ||
        (imageUrlValidator && !imageUrlValidator(dataURL))
      ) {
        return;
      }
      includeBox(box);
      parsedBodies.push({
        box,
        dataURL,
        el,
        imageType,
        kind: 'image',
        shapeId,
        sourceIndex,
        type: boardImageType,
      });
    } else if (kind === 'arrow' && arrowType && arrowLabelBlock) {
      const points = readPoints(el);

      if (points.length < 2) return;
      for (const [px, py] of points) includeBounds(px, py, px, py);
      parsedArrows.push({
        el,
        labelBlock: arrowLabelBlock,
        points,
        shapeId,
        sourceIndex,
        type: arrowType,
      });
    }
  });

  const dx = Number.isFinite(minX) ? SCENE_PADDING - minX : 0;
  const dy = Number.isFinite(minY) ? SCENE_PADDING - minY : 0;
  const height =
    Number.isFinite(minY) && Number.isFinite(maxY)
      ? Math.min(
          BOARD_MAX_HEIGHT,
          Math.max(
            BOARD_MIN_HEIGHT,
            Math.round(maxY - minY + SCENE_PADDING * 2)
          )
        )
      : BOARD_DEFAULT_HEIGHT;

  const pending: PendingShape[] = [];
  const framesByRawId = new Map<string, FrameInfo>();
  const arrowTargets = new Map<string, string>();
  const registerArrowTarget = (el: RecordValue, shapeId: string) => {
    const id = rawIdOf(el);

    if (id && !arrowTargets.has(id)) arrowTargets.set(id, shapeId);
  };
  const pushBody = (
    element: BoardShapeDraft,
    sourceIndex: number,
    el?: RecordValue,
    shapeId?: string
  ) => {
    pending.push({ element, layer: 1, sourceIndex });
    if (el && shapeId) registerArrowTarget(el, shapeId);
  };

  for (const { box, el, shapeId, sourceIndex, type } of parsedFrames) {
    const origin: BoardPlace = { x: box.x + dx, y: box.y + dy };
    const node: BoardShapeDraft = {
      children: [{ text: '' }],
      place: { origin, x: origin.x, y: origin.y },
      shapeId,
      size: { height: box.height, width: box.width },
      type,
    };

    if (typeof el.name === 'string' && el.name.length > 0) node.name = el.name;
    pending.push({ element: node, layer: 0, sourceIndex });
    const id = rawIdOf(el);

    if (id && !framesByRawId.has(id)) {
      framesByRawId.set(id, { origin, shapeId });
    }

    registerArrowTarget(el, shapeId);
  }

  const placeFor = (el: RecordValue, absX: number, absY: number) => {
    const frameId = typeof el.frameId === 'string' ? el.frameId : '';
    const frame = frameId ? framesByRawId.get(frameId) : undefined;

    return frame
      ? {
          frame: frame.shapeId,
          frameOrigin: frame.origin,
          x: absX - frame.origin.x,
          y: absY - frame.origin.y,
        }
      : { x: absX, y: absY };
  };

  const boxDraft = (
    el: RecordValue,
    box: NormalizedBox,
    shapeId: string,
    type: string,
    children: ElementNode[]
  ): BoardShapeDraft => ({
    children,
    place: placeFor(el, box.x + dx, box.y + dy),
    shapeId,
    size: { height: box.height, width: box.width },
    type,
  });

  for (const item of parsedBodies) {
    const { el, shapeId, sourceIndex, type } = item;

    if (item.kind === 'geo') {
      const bound = boundTextByContainer.get(rawIdOf(el));
      const node: BoardShapeDraft = {
        children: textToBlocks(bound?.text ?? '', item.labelBlock),
        geo: item.geo,
        place: placeFor(el, item.box.x + dx, item.box.y + dy),
        shapeId,
        size: { height: item.box.height, width: item.box.width },
        type,
      };

      assignShapeStyles(node, el, {
        dash: true,
        fill: true,
        fontSize: bound?.fontSize,
        opacity: true,
        strokeColor: true,
        strokeWidth: true,
      });
      pushBody(node, sourceIndex, el, shapeId);
    } else if (item.kind === 'text') {
      const node: BoardShapeDraft = {
        autoSize: false,
        ...boxDraft(
          el,
          item.box,
          shapeId,
          type,
          textToBlocks(readExcalidrawText(el), item.labelBlock)
        ),
      };

      assignShapeStyles(node, el, { fontSize: el.fontSize, opacity: true });
      pushBody(node, sourceIndex, el, shapeId);
    } else if (item.kind === 'stroke') {
      const geom = buildStrokeGeometry(
        item.points,
        el.pressures,
        dx,
        dy,
        BOARD_STROKE_REACH
      );
      const node: BoardShapeDraft = {
        children: [{ text: '' }],
        place: placeFor(el, geom.absX, geom.absY),
        points: geom.flatPoints,
        shapeId,
        size: { height: geom.height, width: geom.width },
        type,
      };

      assignShapeStyles(node, el, { opacity: true, strokeColor: true });
      pushBody(node, sourceIndex);
    } else {
      const node = boxDraft(el, item.box, shapeId, type, [
        { children: [{ text: '' }], type: item.imageType, url: item.dataURL },
      ]);

      pushBody(node, sourceIndex, el, shapeId);
    }
  }

  for (const {
    el,
    labelBlock,
    points,
    shapeId,
    sourceIndex,
    type,
  } of parsedArrows) {
    const startPt = points[0];
    const endPt = points.at(-1);

    if (!startPt || !endPt) continue;
    const bound = boundTextByContainer.get(rawIdOf(el));
    const node: BoardShapeDraft = {
      children: textToBlocks(bound?.text ?? '', labelBlock),
      end: resolveArrowEnd(el.endBinding, endPt, dx, dy, arrowTargets),
      shapeId,
      start: resolveArrowEnd(el.startBinding, startPt, dx, dy, arrowTargets),
      type,
    };

    assignShapeStyles(node, el, {
      dash: true,
      fontSize: bound?.fontSize,
      opacity: true,
      strokeColor: true,
      strokeWidth: true,
    });
    pending.push({ element: node, layer: 1, sourceIndex });
  }

  const ordered = [...pending].sort(
    (left, right) =>
      left.layer - right.layer || left.sourceIndex - right.sourceIndex
  );
  const keys = generateBase62OrderKeys(ordered.length);

  return {
    height,
    shapes: ordered.map((item, index) => ({
      ...item.element,
      zIndex: keys[index],
    })),
  };
};

const collectExistingRootsAndShapeIds = (
  document: DocumentValue,
  usedRoots: Set<string>,
  usedShapeIds: Set<string>
) => {
  const visit = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const shapeId = Reflect.get(node, 'shapeId');

      if (typeof shapeId === 'string' && shapeId.length > 0) {
        usedShapeIds.add(shapeId);
      }

      const childRoots = Reflect.get(node, 'childRoots');

      if (isRecord(childRoots)) {
        for (const rootKey of Object.values(childRoots)) {
          if (typeof rootKey === 'string' && rootKey.length > 0) {
            usedRoots.add(rootKey);
          }
        }
      }
      visit(node.children);
    }
  };

  forEachDocumentRoot(document, (children, root) => {
    if (root !== MAIN_ROOT_KEY) usedRoots.add(root);
    visit(children);
  });
};

const allocateBoardRootKey = (boardType: string, usedRoots: Set<string>) => {
  let index = 1;
  let candidate = `${boardType}:excalidraw-${index}`;

  while (usedRoots.has(candidate)) {
    index += 1;
    candidate = `${boardType}:excalidraw-${index}`;
  }
  usedRoots.add(candidate);

  return candidate;
};

export const migrateExcalidraw = ({
  document,
  target,
}: StageInput): StageResult => {
  if (target.schema.element('excalidraw')) return { document };

  const builtIns = builtinsFor(target);
  const boardType = builtIns.board.board;
  const paragraphType = builtIns.elementType('paragraph');
  const imageType = builtIns.elementType('image');
  const boardRootContent = boardType
    ? target.schema.element(boardType)?.contentRoots[BOARD_SHAPES_SLOT]?.content
    : undefined;
  const allowedShapes =
    boardRootContent && !boardRootContent.allowsUnknownElements
      ? new Set(boardRootContent.allowedElementTypes)
      : null;

  const usedRoots = new Set<string>();
  const usedShapeIds = new Set<string>();
  let collected = false;
  const ensureCollected = () => {
    if (collected) return;
    collectExistingRootsAndShapeIds(document, usedRoots, usedShapeIds);
    collected = true;
  };

  const addedRoots: Record<string, Value> = {};
  const convertedPaths = new Map<string, Path>();

  const migrated = mapElements(document, (input, path, root) => {
    if (input.type !== 'excalidraw') return undefined;
    const location = `${root}[${path.join(', ')}]`;

    if (!boardType) {
      throw new Error(
        `Plate v54 migration encountered a legacy "excalidraw" element at ${location}, which requires BaseBoardPlugin (and board shape plugins) to convert it to a board, or a custom "excalidraw" element plugin.`
      );
    }

    const authored = Reflect.get(input, 'authored') as
      | readonly AuthoredMark[]
      | undefined;

    if (
      authored?.some(
        (mark) =>
          mark.kind === 'format' &&
          (mark.key === 'data' || mark.key === 'width')
      )
    ) {
      throw new Error(
        `Plate v54 migration cannot keep the suggested change to the Excalidraw drawing at ${location}, because the board it becomes has no data or width property.`
      );
    }

    ensureCollected();
    const rootKey = allocateBoardRootKey(boardType, usedRoots);
    const { height, shapes } = convertExcalidrawScene({
      allowedShapes,
      boardTypes: builtIns.board,
      data: Reflect.get(input, 'data'),
      imageType,
      paragraphType,
      target,
      usedShapeIds,
    });

    addedRoots[rootKey] = shapes;
    convertedPaths.set(pathKey(root, path), path);

    return {
      ...withoutKeys(input, ['data', 'width']),
      childRoots: { [BOARD_SHAPES_SLOT]: rootKey },
      children: [drawingText(input, '')],
      height,
      type: boardType,
    };
  });
  if (Object.keys(addedRoots).length === 0) return { document };

  const nextDocument: DocumentValue = deriveDocumentValue(migrated, {
    roots: { ...migrated.roots, ...addedRoots },
  });

  const boardPath = (root: string, path: Path) => {
    for (let depth = path.length - 1; depth > 0; depth--) {
      const board = convertedPaths.get(pathKey(root, path.slice(0, depth)));
      if (board) return board;
    }
    return undefined;
  };
  const clampPoint = (point: Point) => {
    const board = boardPath(point.root ?? MAIN_ROOT_KEY, point.path);
    return board
      ? {
          ...(point.root === undefined ? {} : { root: point.root }),
          offset: 0,
          path: [...board, 0],
        }
      : point;
  };
  return {
    document: nextDocument,
    ...mapStage(clampPoint, (root, path) => boardPath(root, path) ?? path),
  };
};
