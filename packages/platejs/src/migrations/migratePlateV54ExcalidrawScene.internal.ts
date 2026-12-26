import type { ElementNode } from '../core';
import type { DocumentMigrationTarget } from './document-migrations';
import type { resolveV54BuiltIns } from './migratePlateV54BuiltIns.internal';
import {
  allocateUniqueId,
  assignShapeStyles,
  type BoardShapeDraft,
  buildStrokeGeometry,
  collectBoundTexts,
  generateBase62OrderKeys,
  GEO_TYPES,
  normalizeBox,
  type NormalizedBox,
  rawIdOf,
  readExcalidrawText,
  readPoints,
  type RecordValue,
  resolveArrowEnd,
  resolveSceneCapabilities,
  textToBlocks,
} from './migratePlateV54ExcalidrawHelpers.internal';
import { isNonEmptyString, isRecord } from './migratePlateV54Stage.internal';
import {
  BOARD_STROKE_REACH,
  type BoardPlace,
} from './migration-builtins.internal';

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

export const convertExcalidrawScene = ({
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
        !isNonEmptyString(dataURL) ||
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
