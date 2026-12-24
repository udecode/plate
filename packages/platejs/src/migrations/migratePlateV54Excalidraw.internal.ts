import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
  isElementNode,
  isNodeSelection,
  isRange,
  pathEquals,
} from '../core';
import type {
  DocumentMigrationContext,
  DocumentMigrationTarget,
} from './document-migrations';
import type { AuthoredMark } from './documentMigrationAuthored.internal';
import { resolveV54BuiltIns } from './migratePlateV54BuiltIns.internal';
import {
  clamp01,
  isFiniteNumber,
  isNonEmptyString,
  isRecord,
  mapDash,
  mapFill,
  mapOpacity,
  mapStrokeColor,
  mapStrokeWidth,
  mapTextSize,
  normalizeBox,
  readExcalidrawText,
  readPoints,
  type RecordValue,
  resolveLabelBlockType,
  textToBlocks,
  toFraction,
} from './migratePlateV54ExcalidrawHelpers.internal';
import {
  createRangeMapper,
  mapNodeSelectionPaths,
  pathKey,
  type PlateV54StageResult,
} from './migratePlateV54Stage.internal';
import { migratePlateV54DrawingCodeText } from './migratePlateV54Suggestions.internal';
import {
  BOARD_SHAPES_SLOT,
  BOARD_STROKE_REACH,
  type BoardPlace,
} from './migration-builtins.internal';
import { deriveDocumentValue, type Value } from './migration-schema.internal';

const BASE_62_DIGITS =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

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

const BOARD_MIN_HEIGHT = 320;
const BOARD_DEFAULT_HEIGHT = 480;
const BOARD_MAX_HEIGHT = 640;
const SCENE_PADDING = 40;
const TEXT_MIN_WIDTH = 24;
const TEXT_MIN_HEIGHT = 32;

const GEO_TYPES = new Set(['diamond', 'ellipse', 'rectangle']);

type FrameInfo = Readonly<{
  origin: BoardPlace;
  shapeId: string;
}>;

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

  visit(document.children);
  for (const [rootKey, children] of Object.entries(document.roots ?? {})) {
    usedRoots.add(rootKey);
    visit(children);
  }
};

const allocateUniqueId = (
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

type BoardShapeDraft = ElementNode & Record<string, unknown>;

type PendingShape = {
  element: BoardShapeDraft;
  layer: 0 | 1;
  sourceIndex: number;
};

const convertScene = ({
  allowedShapes,
  boardTypes,
  data,
  imageType,
  paragraphType,
  target,
  usedShapeIds,
}: Readonly<{
  allowedShapes: ReadonlySet<string> | null;
  boardTypes: ReturnType<typeof resolveV54BuiltIns>['board'];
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

  const geoLabelBlock = geoType
    ? resolveLabelBlockType(target, geoType, paragraphType)
    : null;
  const textLabelBlock = textType
    ? resolveLabelBlockType(target, textType, paragraphType)
    : null;
  const arrowLabelBlock = arrowType
    ? resolveLabelBlockType(target, arrowType, paragraphType)
    : null;

  const labelContainerIds = new Set<string>();

  for (const el of rawElements) {
    const id = typeof el.id === 'string' ? el.id : '';

    if (
      id &&
      ((typeof el.type === 'string' &&
        GEO_TYPES.has(el.type) &&
        geoType !== undefined &&
        geoLabelBlock !== null &&
        normalizeBox(el) !== null) ||
        (el.type === 'arrow' &&
          arrowType !== undefined &&
          arrowLabelBlock !== null &&
          readPoints(el).length >= 2))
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

  for (const el of rawElements) {
    if (consumedTextElements.has(el)) continue;
    const kind = el.type;

    if ((kind === 'frame' || kind === 'magicframe') && frameType) {
      const box = normalizeBox(el);

      if (box) {
        includeBounds(box.x, box.y, box.x + box.width, box.y + box.height);
      }
    } else if (
      typeof kind === 'string' &&
      GEO_TYPES.has(kind) &&
      geoType &&
      geoLabelBlock
    ) {
      const box = normalizeBox(el);

      if (box) {
        includeBounds(box.x, box.y, box.x + box.width, box.y + box.height);
      }
    } else if (kind === 'text' && textType && textLabelBlock) {
      const box = normalizeBox(el, TEXT_MIN_WIDTH, TEXT_MIN_HEIGHT);

      if (box) {
        includeBounds(box.x, box.y, box.x + box.width, box.y + box.height);
      }
    } else if ((kind === 'freedraw' || kind === 'line') && strokeType) {
      const pts = readPoints(el);

      if (pts.length === 0) continue;
      for (const [px, py] of pts) {
        includeBounds(
          px - BOARD_STROKE_REACH,
          py - BOARD_STROKE_REACH,
          px + BOARD_STROKE_REACH,
          py + BOARD_STROKE_REACH
        );
      }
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
        box &&
        isNonEmptyString(dataURL) &&
        (!imageUrlValidator || imageUrlValidator(dataURL))
      ) {
        includeBounds(box.x, box.y, box.x + box.width, box.y + box.height);
      }
    } else if (kind === 'arrow' && arrowType && arrowLabelBlock) {
      const pts = readPoints(el);

      if (pts.length < 2) continue;
      for (const [px, py] of pts) includeBounds(px, py, px, py);
    }
  }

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

  const elementShapeIds = new Map<RecordValue, string>();
  const elementIndex = new Map<RecordValue, number>();

  rawElements.forEach((el, index) => {
    elementIndex.set(el, index);
    if (consumedTextElements.has(el)) return;
    const shapeId = allocateUniqueId(el.id, `excal-${index + 1}`, usedShapeIds);

    elementShapeIds.set(el, shapeId);
  });

  const pending: PendingShape[] = [];
  const framesByRawId = new Map<string, FrameInfo>();
  const arrowTargetShapeIdByRawId = new Map<string, string>();

  if (frameType) {
    for (const el of rawElements) {
      if (el.type !== 'frame' && el.type !== 'magicframe') continue;
      const box = normalizeBox(el);

      if (!box) continue;
      const shapeId = elementShapeIds.get(el);

      if (!shapeId) continue;
      const origin: BoardPlace = { x: box.x + dx, y: box.y + dy };
      const node: BoardShapeDraft = {
        children: [{ text: '' }],
        place: { origin, x: origin.x, y: origin.y },
        shapeId,
        size: { height: box.height, width: box.width },
        type: frameType,
      };

      if (typeof el.name === 'string' && el.name.length > 0) {
        node.name = el.name;
      }
      pending.push({
        element: node,
        layer: 0,
        sourceIndex: elementIndex.get(el) ?? 0,
      });
      if (typeof el.id === 'string' && el.id.length > 0) {
        if (!framesByRawId.has(el.id)) {
          framesByRawId.set(el.id, { origin, shapeId });
        }
        if (!arrowTargetShapeIdByRawId.has(el.id)) {
          arrowTargetShapeIdByRawId.set(el.id, shapeId);
        }
      }
    }
  }

  const placeFor = (el: RecordValue, absX: number, absY: number) => {
    const rawFrameId = typeof el.frameId === 'string' ? el.frameId : '';
    const frame = rawFrameId ? framesByRawId.get(rawFrameId) : undefined;

    if (frame) {
      return {
        frame: frame.shapeId,
        frameOrigin: frame.origin,
        x: absX - frame.origin.x,
        y: absY - frame.origin.y,
      };
    }

    return { x: absX, y: absY };
  };

  for (const el of rawElements) {
    if (consumedTextElements.has(el)) continue;
    const shapeId = elementShapeIds.get(el);

    if (!shapeId) continue;
    const kind = el.type;

    if (
      typeof kind === 'string' &&
      GEO_TYPES.has(kind) &&
      geoType &&
      geoLabelBlock
    ) {
      const box = normalizeBox(el);

      if (!box) continue;
      const rawId = typeof el.id === 'string' ? el.id : '';
      const bound = rawId ? boundTextByContainer.get(rawId) : undefined;
      const dash = mapDash(el.strokeStyle);
      const fill = mapFill(el.backgroundColor);
      const opacity = mapOpacity(el.opacity);
      const strokeColor = mapStrokeColor(el.strokeColor);
      const strokeWidth = mapStrokeWidth(el.strokeWidth);
      const textSize = bound ? mapTextSize(bound.fontSize) : undefined;
      const node: BoardShapeDraft = {
        children: textToBlocks(bound?.text ?? '', geoLabelBlock),
        geo: kind,
        place: placeFor(el, box.x + dx, box.y + dy),
        shapeId,
        size: { height: box.height, width: box.width },
        type: geoType,
      };

      if (dash !== undefined) node.dash = dash;
      if (fill !== undefined) node.fill = fill;
      if (opacity !== undefined) node.opacity = opacity;
      if (strokeColor !== undefined) node.strokeColor = strokeColor;
      if (strokeWidth !== undefined) node.strokeWidth = strokeWidth;
      if (textSize !== undefined) node.textSize = textSize;

      pending.push({
        element: node,
        layer: 1,
        sourceIndex: elementIndex.get(el) ?? 0,
      });
      if (rawId && !arrowTargetShapeIdByRawId.has(rawId)) {
        arrowTargetShapeIdByRawId.set(rawId, shapeId);
      }
      continue;
    }

    if (kind === 'text' && textType && textLabelBlock) {
      const box = normalizeBox(el, TEXT_MIN_WIDTH, TEXT_MIN_HEIGHT);

      if (!box) continue;
      const opacity = mapOpacity(el.opacity);
      const textSize = mapTextSize(el.fontSize);
      const node: BoardShapeDraft = {
        autoSize: false,
        children: textToBlocks(readExcalidrawText(el), textLabelBlock),
        place: placeFor(el, box.x + dx, box.y + dy),
        shapeId,
        size: { height: box.height, width: box.width },
        type: textType,
      };

      if (opacity !== undefined) node.opacity = opacity;
      if (textSize !== undefined) node.textSize = textSize;

      pending.push({
        element: node,
        layer: 1,
        sourceIndex: elementIndex.get(el) ?? 0,
      });
      if (
        typeof el.id === 'string' &&
        el.id.length > 0 &&
        !arrowTargetShapeIdByRawId.has(el.id)
      ) {
        arrowTargetShapeIdByRawId.set(el.id, shapeId);
      }
      continue;
    }

    if ((kind === 'freedraw' || kind === 'line') && strokeType) {
      const pts = readPoints(el);

      if (pts.length === 0) continue;
      const translated = pts.map(([px, py]) => [px + dx, py + dy] as const);
      const xs = translated.map(([px]) => px);
      const ys = translated.map(([, py]) => py);
      const fromX = Math.min(...xs);
      const fromY = Math.min(...ys);
      const extentW = Math.max(...xs) - fromX;
      const extentH = Math.max(...ys) - fromY;
      const absX = fromX - BOARD_STROKE_REACH;
      const absY = fromY - BOARD_STROKE_REACH;
      const width = extentW + 2 * BOARD_STROKE_REACH;
      const boxHeight = extentH + 2 * BOARD_STROKE_REACH;
      const pressures = Array.isArray(el.pressures) ? el.pressures : [];
      const flatPoints: number[] = [];

      for (let i = 0; i < translated.length; i += 1) {
        const [px, py] = translated[i];
        const rawPressure = pressures[i];
        const pressure = isFiniteNumber(rawPressure)
          ? clamp01(rawPressure)
          : 0.5;

        flatPoints.push(
          toFraction(px, fromX, extentW),
          toFraction(py, fromY, extentH),
          pressure
        );
      }

      const opacity = mapOpacity(el.opacity);
      const strokeColor = mapStrokeColor(el.strokeColor);
      const node: BoardShapeDraft = {
        children: [{ text: '' }],
        place: placeFor(el, absX, absY),
        points: flatPoints,
        shapeId,
        size: { height: boxHeight, width },
        type: strokeType,
      };

      if (opacity !== undefined) node.opacity = opacity;
      if (strokeColor !== undefined) node.strokeColor = strokeColor;

      pending.push({
        element: node,
        layer: 1,
        sourceIndex: elementIndex.get(el) ?? 0,
      });
      continue;
    }

    if (kind === 'image' && boardImageType && imageChildAllowed && imageType) {
      const box = normalizeBox(el);
      const fileId = typeof el.fileId === 'string' ? el.fileId : '';
      const file = fileId ? files[fileId] : undefined;
      const dataURL = isRecord(file) ? file.dataURL : undefined;

      if (!box || !isNonEmptyString(dataURL)) continue;
      if (imageUrlValidator && !imageUrlValidator(dataURL)) continue;

      const node: BoardShapeDraft = {
        children: [{ children: [{ text: '' }], type: imageType, url: dataURL }],
        place: placeFor(el, box.x + dx, box.y + dy),
        shapeId,
        size: { height: box.height, width: box.width },
        type: boardImageType,
      };

      pending.push({
        element: node,
        layer: 1,
        sourceIndex: elementIndex.get(el) ?? 0,
      });
      if (
        typeof el.id === 'string' &&
        el.id.length > 0 &&
        !arrowTargetShapeIdByRawId.has(el.id)
      ) {
        arrowTargetShapeIdByRawId.set(el.id, shapeId);
      }
    }
  }

  if (arrowType && arrowLabelBlock) {
    for (const el of rawElements) {
      if (el.type !== 'arrow') continue;
      const shapeId = elementShapeIds.get(el);
      const pts = readPoints(el);

      if (!shapeId || pts.length < 2) continue;

      const startPt = pts[0];
      const endPt = pts.at(-1);

      if (!startPt || !endPt) continue;
      const resolveEnd = (
        binding: unknown,
        pt: readonly [number, number]
      ): Record<string, unknown> => {
        const targetRawId =
          isRecord(binding) && typeof binding.elementId === 'string'
            ? binding.elementId
            : '';
        const targetShapeId = targetRawId
          ? arrowTargetShapeIdByRawId.get(targetRawId)
          : undefined;

        if (targetShapeId) {
          return {
            anchor: [0.5, 0.5],
            shape: targetShapeId,
            x: pt[0] + dx,
            y: pt[1] + dy,
          };
        }

        return { x: pt[0] + dx, y: pt[1] + dy };
      };

      const rawId = typeof el.id === 'string' ? el.id : '';
      const bound = rawId ? boundTextByContainer.get(rawId) : undefined;
      const dash = mapDash(el.strokeStyle);
      const opacity = mapOpacity(el.opacity);
      const strokeColor = mapStrokeColor(el.strokeColor);
      const strokeWidth = mapStrokeWidth(el.strokeWidth);
      const textSize = bound ? mapTextSize(bound.fontSize) : undefined;
      const node: BoardShapeDraft = {
        children: textToBlocks(bound?.text ?? '', arrowLabelBlock),
        end: resolveEnd(el.endBinding, endPt),
        shapeId,
        start: resolveEnd(el.startBinding, startPt),
        type: arrowType,
      };

      if (dash !== undefined) node.dash = dash;
      if (opacity !== undefined) node.opacity = opacity;
      if (strokeColor !== undefined) node.strokeColor = strokeColor;
      if (strokeWidth !== undefined) node.strokeWidth = strokeWidth;
      if (textSize !== undefined) node.textSize = textSize;

      pending.push({
        element: node,
        layer: 1,
        sourceIndex: elementIndex.get(el) ?? 0,
      });
    }
  }

  const ordered = [...pending].sort(
    (left, right) =>
      left.layer - right.layer || left.sourceIndex - right.sourceIndex
  );
  const keys = generateBase62OrderKeys(ordered.length);
  const shapes: ElementNode[] = ordered.map((item, index) => ({
    ...item.element,
    zIndex: keys[index],
  }));

  return { height, shapes };
};

export const migratePlateV54Excalidraw = ({
  document,
  target,
}: Pick<
  DocumentMigrationContext,
  'document' | 'target'
>): PlateV54StageResult => {
  if (target.schema.element('excalidraw')) {
    return { document };
  }

  const builtIns = resolveV54BuiltIns(target);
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

  const migrateElement = (
    input: ElementNode,
    path: Path,
    root: string
  ): ElementNode => {
    if (input.type === 'excalidraw') {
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
      const { height, shapes } = convertScene({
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

      const {
        data: _data,
        width: _width,
        ...rest
      } = input as Record<string, unknown>;

      return {
        ...rest,
        childRoots: { [BOARD_SHAPES_SLOT]: rootKey },
        children: [migratePlateV54DrawingCodeText(input, '')],
        height,
        type: boardType,
      };
    }

    let changed = false;
    const nextChildren = input.children.map((child, index) => {
      if (!isElementNode(child)) return child;
      const migrated = migrateElement(child, [...path, index], root);

      if (migrated !== child) changed = true;

      return migrated;
    });

    return changed ? { ...input, children: nextChildren } : input;
  };

  const migrateRoot = (children: Value, root: string): Value => {
    let changed = false;
    const next = children.map((node, index) => {
      if (!isElementNode(node)) return node;
      const migrated = migrateElement(node, [index], root);

      if (migrated !== node) changed = true;

      return migrated;
    });

    return changed ? next : children;
  };

  const nextChildren = migrateRoot(document.children, MAIN_ROOT_KEY);
  let nextRoots = document.roots;

  if (document.roots) {
    let rootsChanged = false;
    const mappedEntries = Object.entries(document.roots).map(
      ([rootKey, rootChildren]) => {
        const migrated = migrateRoot(rootChildren, rootKey);

        if (migrated !== rootChildren) rootsChanged = true;

        return [rootKey, migrated] as const;
      }
    );

    if (rootsChanged) {
      nextRoots = Object.fromEntries(mappedEntries);
    }
  }

  if (Object.keys(addedRoots).length === 0) {
    return { document };
  }

  const nextDocument: DocumentValue = deriveDocumentValue(document, {
    children: nextChildren,
    roots: { ...nextRoots, ...addedRoots },
  });

  const clampPoint = (point: Point): Point => {
    const root = point.root ?? MAIN_ROOT_KEY;

    for (let depth = point.path.length - 1; depth >= 1; depth -= 1) {
      const prefix = point.path.slice(0, depth);

      if (convertedPaths.has(pathKey(root, prefix))) {
        return {
          ...(point.root === undefined ? {} : { root: point.root }),
          offset: 0,
          path: [...prefix, 0],
        };
      }
    }

    return point;
  };

  const mapRange = createRangeMapper((point) => clampPoint(point));

  return {
    document: nextDocument,
    mapRange,
    mapSelection: (selection) => {
      if (!selection) return selection;
      if (isRange(selection)) {
        const anchor = clampPoint(selection.anchor);
        const focus = clampPoint(selection.focus);

        if (
          pathEquals(anchor.path, selection.anchor.path) &&
          anchor.offset === selection.anchor.offset &&
          pathEquals(focus.path, selection.focus.path) &&
          focus.offset === selection.focus.offset
        ) {
          return selection;
        }

        return { ...selection, anchor, focus };
      }

      if (isNodeSelection(selection)) {
        return mapNodeSelectionPaths(selection, (root, path) => {
          for (let depth = path.length - 1; depth >= 1; depth -= 1) {
            const prefix = path.slice(0, depth);

            if (convertedPaths.has(pathKey(root, prefix))) {
              return prefix;
            }
          }

          return path;
        });
      }

      return selection;
    },
  };
};
