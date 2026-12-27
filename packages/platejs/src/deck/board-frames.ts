import { isRecord } from '../internal/engine-kit';
import {
  type DeckJsonNode,
  type DeckNodeTypes,
  type DeckHiddenSlideCandidate,
  type DeckFrameOrder,
  type DeckSpeakerNoteContext,
  extractBlockLines,
  stripStickyNotePrefix,
  type DeckSlideNoteSource,
  resolveHeadingLevel,
  extractDeckNodeText,
  extractNoteTextFromBlock,
  getBoardShapesRootKey,
} from './slides';

type BoardPoint = Readonly<{ x: number; y: number }>;

type BoardSize = Readonly<{ height: number; width: number }>;

export type BoardFrameInfo = Readonly<{
  hidden: boolean;
  name: string;
  node: DeckJsonNode;
  origin: BoardPoint;
  place: BoardPoint;
  shapeId: string;
  size: BoardSize;
  storedIndex: number;
  zIndex: string;
}>;

type FramePlaceValue = Readonly<{
  frame: string;
  frameOrigin: BoardPoint;
  x: number;
  y: number;
}>;

export type ArrowEndValue =
  | BoardPoint
  | Readonly<{
      anchor: readonly [number, number];
      shape: string;
      x: number;
      y: number;
    }>;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPoint(value: unknown): value is BoardPoint {
  return isRecord(value) && isFiniteNumber(value.x) && isFiniteNumber(value.y);
}

function isSize(value: unknown): value is BoardSize {
  return (
    isRecord(value) &&
    isFiniteNumber(value.width) &&
    isFiniteNumber(value.height) &&
    value.width > 0 &&
    value.height > 0
  );
}

export function isFramedShapePlace(value: unknown): value is FramePlaceValue {
  return (
    isRecord(value) &&
    typeof value.frame === 'string' &&
    value.frame.length > 0 &&
    isPoint(value.frameOrigin) &&
    isFiniteNumber(value.x) &&
    isFiniteNumber(value.y)
  );
}

export function isArrowEnd(value: unknown): value is ArrowEndValue {
  if (
    !isRecord(value) ||
    !isFiniteNumber(value.x) ||
    !isFiniteNumber(value.y)
  ) {
    return false;
  }

  if (value.shape === undefined && value.anchor === undefined) return true;

  return (
    typeof value.shape === 'string' &&
    value.shape.length > 0 &&
    Array.isArray(value.anchor) &&
    value.anchor.length === 2 &&
    isFiniteNumber(value.anchor[0]) &&
    isFiniteNumber(value.anchor[1])
  );
}

export function isBoundArrowEnd(
  end: ArrowEndValue
): end is Extract<ArrowEndValue, { shape: string }> {
  return 'shape' in end;
}

export function readBoardFrame(
  node: DeckJsonNode,
  storedIndex: number,
  types: DeckNodeTypes,
  isHidden: (candidate: DeckHiddenSlideCandidate) => boolean,
  boardRootKey?: string
): BoardFrameInfo | null {
  if (node.type !== types.boardFrame) return null;
  if (!isRecord(node.place) || !isSize(node.size)) return null;

  const rawPlace = node.place;

  if (
    !isFiniteNumber(rawPlace.x) ||
    !isFiniteNumber(rawPlace.y) ||
    !isPoint(rawPlace.origin)
  ) {
    return null;
  }

  const shapeId =
    typeof node.shapeId === 'string' && node.shapeId.length > 0
      ? node.shapeId
      : `frame-${storedIndex}`;
  const rawName = typeof node.name === 'string' ? node.name.trim() : '';
  const hidden = isHidden({
    ...(boardRootKey ? { boardRootKey } : {}),
    frameId: shapeId,
    kind: 'frame',
    title: rawName,
  });

  return {
    hidden,
    name: rawName,
    node,
    origin: { x: rawPlace.origin.x, y: rawPlace.origin.y },
    place: { x: rawPlace.x, y: rawPlace.y },
    shapeId,
    size: { height: node.size.height, width: node.size.width },
    storedIndex,
    zIndex: typeof node.zIndex === 'string' ? node.zIndex : '',
  };
}

export function isFramedBoardRoot(
  shapes: readonly DeckJsonNode[],
  types: DeckNodeTypes
): boolean {
  for (const shape of shapes) {
    if (shape.type === types.boardFrame) return true;
    if (isFramedShapePlace(shape.place)) return true;
  }

  return false;
}

export function orderBoardFrames(
  frames: readonly BoardFrameInfo[],
  order: DeckFrameOrder
): readonly BoardFrameInfo[] {
  if (order === 'stored' || frames.length <= 1) {
    return [...frames];
  }

  const byY = [...frames].sort((a, b) => {
    if (a.place.y !== b.place.y) return a.place.y - b.place.y;
    if (a.place.x !== b.place.x) return a.place.x - b.place.x;
    if (a.shapeId !== b.shapeId) return a.shapeId.localeCompare(b.shapeId);

    return a.storedIndex - b.storedIndex;
  });

  const rows: BoardFrameInfo[][] = [];

  for (const frame of byY) {
    const currentRow = rows.at(-1);

    if (!currentRow) {
      rows.push([frame]);
      continue;
    }

    const firstInRow = currentRow[0];

    if (!firstInRow) {
      rows.push([frame]);
      continue;
    }

    const rowTop = firstInRow.place.y;
    let rowMinHeight = firstInRow.size.height;

    for (const item of currentRow) {
      if (item.size.height < rowMinHeight) rowMinHeight = item.size.height;
    }

    const threshold = Math.max(rowMinHeight * 0.5, 40);

    if (frame.place.y < rowTop + threshold) {
      currentRow.push(frame);
    } else {
      rows.push([frame]);
    }
  }

  const ordered: BoardFrameInfo[] = [];

  for (const row of rows) {
    row.sort((a, b) => {
      if (a.place.x !== b.place.x) return a.place.x - b.place.x;
      if (a.place.y !== b.place.y) return a.place.y - b.place.y;
      if (a.shapeId !== b.shapeId) return a.shapeId.localeCompare(b.shapeId);

      return a.storedIndex - b.storedIndex;
    });
    ordered.push(...row);
  }

  return ordered;
}

function sortBoardShapesPaintOrder(
  shapes: readonly DeckJsonNode[],
  frameType: string
): DeckJsonNode[] {
  return [...shapes].sort((a, b) => {
    const layerA = a.type === frameType ? 0 : 1;
    const layerB = b.type === frameType ? 0 : 1;

    if (layerA !== layerB) return layerA - layerB;

    const zA = typeof a.zIndex === 'string' ? a.zIndex : '';
    const zB = typeof b.zIndex === 'string' ? b.zIndex : '';

    if (zA !== zB) return zA < zB ? -1 : 1;

    const idA = typeof a.shapeId === 'string' ? a.shapeId : '';
    const idB = typeof b.shapeId === 'string' ? b.shapeId : '';

    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });
}

export function pointInsideFrame(
  point: BoardPoint,
  frame: BoardFrameInfo
): boolean {
  return (
    point.x >= frame.place.x &&
    point.x <= frame.place.x + frame.size.width &&
    point.y >= frame.place.y &&
    point.y <= frame.place.y + frame.size.height
  );
}

function shiftArrowEnd(
  end: ArrowEndValue,
  dx: number,
  dy: number
): ArrowEndValue {
  if (isBoundArrowEnd(end)) {
    return {
      anchor: [end.anchor[0], end.anchor[1]],
      shape: end.shape,
      x: end.x - dx,
      y: end.y - dy,
    };
  }

  return {
    x: end.x - dx,
    y: end.y - dy,
  };
}

export function projectSingleFrameShapes(
  shapes: readonly DeckJsonNode[],
  frame: BoardFrameInfo,
  types: DeckNodeTypes,
  isNote: (node: DeckJsonNode, context: DeckSpeakerNoteContext) => boolean
): Readonly<{
  extractedNoteBlocks: readonly DeckJsonNode[];
  extractedNoteLines: readonly string[];
  shapes: readonly DeckJsonNode[];
  strippedOffFrameCount: number;
}> {
  const keptMembers: DeckJsonNode[] = [];
  const keptMemberIds = new Set<string>();
  const extractedNoteBlocks: DeckJsonNode[] = [];
  const extractedNoteLines: string[] = [];
  const candidateArrows: DeckJsonNode[] = [];
  let strippedOffFrameCount = 0;

  for (const shape of shapes) {
    if (shape.type === types.boardFrame) continue;

    if (shape.type === types.boardArrow) {
      candidateArrows.push(shape);
      continue;
    }

    if (
      !isFramedShapePlace(shape.place) ||
      shape.place.frame !== frame.shapeId
    ) {
      strippedOffFrameCount += 1;
      continue;
    }

    if (isNote(shape, { inBoard: true, types })) {
      extractedNoteBlocks.push(shape);
      const rawText = extractBlockLines(
        Array.isArray(shape.children) ? shape.children : [shape]
      );
      const cleaned = stripStickyNotePrefix(rawText);

      if (cleaned.length > 0) extractedNoteLines.push(cleaned);
      continue;
    }

    const projectedX = frame.origin.x + shape.place.x - frame.place.x;
    const projectedY = frame.origin.y + shape.place.y - frame.place.y;
    const projectedShape: DeckJsonNode = {
      ...shape,
      place: { x: projectedX, y: projectedY },
    };

    keptMembers.push(projectedShape);
    if (typeof shape.shapeId === 'string' && shape.shapeId.length > 0) {
      keptMemberIds.add(shape.shapeId);
    }
  }

  const keptArrows: DeckJsonNode[] = [];

  for (const arrow of candidateArrows) {
    if (!isArrowEnd(arrow.start) || !isArrowEnd(arrow.end)) {
      strippedOffFrameCount += 1;
      continue;
    }

    const startOk = isBoundArrowEnd(arrow.start)
      ? keptMemberIds.has(arrow.start.shape)
      : pointInsideFrame(arrow.start, frame);
    const endOk = isBoundArrowEnd(arrow.end)
      ? keptMemberIds.has(arrow.end.shape)
      : pointInsideFrame(arrow.end, frame);

    if (!startOk || !endOk) {
      strippedOffFrameCount += 1;
      continue;
    }

    keptArrows.push({
      ...arrow,
      end: shiftArrowEnd(arrow.end, frame.place.x, frame.place.y),
      start: shiftArrowEnd(arrow.start, frame.place.x, frame.place.y),
    });
  }

  return {
    extractedNoteBlocks,
    extractedNoteLines,
    shapes: sortBoardShapesPaintOrder(
      [...keptMembers, ...keptArrows],
      types.boardFrame
    ),
    strippedOffFrameCount,
  };
}

function sanitizeInlineBoardRoot(
  shapes: readonly DeckJsonNode[],
  types: DeckNodeTypes,
  isNote: (node: DeckJsonNode, context: DeckSpeakerNoteContext) => boolean,
  isHidden: (candidate: DeckHiddenSlideCandidate) => boolean,
  includeHidden: boolean,
  boardRootKey?: string
): Readonly<{
  dropBoard: boolean;
  extractedNoteBlocks: readonly DeckJsonNode[];
  extractedNoteLines: readonly string[];
  extractedNoteSources: readonly DeckSlideNoteSource[];
  shapes: readonly DeckJsonNode[];
  strippedOffFrameCount: number;
}> {
  const frames = new Map<string, BoardFrameInfo>();

  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i];

    if (!shape) continue;

    const info = readBoardFrame(shape, i, types, isHidden, boardRootKey);

    if (info) frames.set(info.shapeId, info);
  }

  const hasAnyFrame = frames.size > 0 || isFramedBoardRoot(shapes, types);
  const visibleFrameIds = new Set<string>();

  for (const [id, info] of frames) {
    if (includeHidden || !info.hidden) visibleFrameIds.add(id);
  }

  if (hasAnyFrame && visibleFrameIds.size === 0) {
    return {
      dropBoard: true,
      extractedNoteBlocks: [],
      extractedNoteLines: [],
      extractedNoteSources: [],
      shapes: [],
      strippedOffFrameCount: shapes.filter(
        (shape) => shape.type !== types.boardFrame
      ).length,
    };
  }

  const keptNonArrows: DeckJsonNode[] = [];
  const keptIds = new Set<string>();
  const shapeFrameById = new Map<string, string>();
  const extractedNoteBlocks: DeckJsonNode[] = [];
  const extractedNoteLines: string[] = [];
  const extractedNoteSources: DeckSlideNoteSource[] = [];
  const candidateArrows: DeckJsonNode[] = [];
  let strippedOffFrameCount = 0;

  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i];

    if (!shape) continue;
    if (shape.type === types.boardArrow) {
      candidateArrows.push(shape);
      continue;
    }

    if (shape.type === types.boardFrame) {
      const id =
        typeof shape.shapeId === 'string' && shape.shapeId.length > 0
          ? shape.shapeId
          : `frame-${i}`;

      if (visibleFrameIds.has(id)) {
        keptNonArrows.push(shape);
        keptIds.add(id);
        shapeFrameById.set(id, id);
      } else {
        strippedOffFrameCount += 1;
      }

      continue;
    }

    if (
      hasAnyFrame &&
      (!isFramedShapePlace(shape.place) ||
        !visibleFrameIds.has(shape.place.frame))
    ) {
      strippedOffFrameCount += 1;
      continue;
    }

    if (isNote(shape, { inBoard: true, types })) {
      extractedNoteBlocks.push(shape);
      extractedNoteSources.push({
        ...(boardRootKey ? { boardRootKey } : {}),
        ...(typeof shape.shapeId === 'string' && shape.shapeId.length > 0
          ? { shapeId: shape.shapeId }
          : {}),
      });
      const cleaned = stripStickyNotePrefix(
        extractBlockLines(
          Array.isArray(shape.children) ? shape.children : [shape]
        )
      );

      if (cleaned.length > 0) extractedNoteLines.push(cleaned);
      continue;
    }

    keptNonArrows.push(shape);
    if (typeof shape.shapeId === 'string' && shape.shapeId.length > 0) {
      keptIds.add(shape.shapeId);
      if (isFramedShapePlace(shape.place)) {
        shapeFrameById.set(shape.shapeId, shape.place.frame);
      }
    }
  }

  const resolveArrowEndVisibleFrame = (end: ArrowEndValue): string | null => {
    if (isBoundArrowEnd(end)) {
      return shapeFrameById.get(end.shape) ?? null;
    }

    for (const frameId of visibleFrameIds) {
      const info = frames.get(frameId);

      if (info && pointInsideFrame(end, info)) {
        return frameId;
      }
    }

    return null;
  };

  const keptArrows: DeckJsonNode[] = [];

  for (const arrow of candidateArrows) {
    if (!isArrowEnd(arrow.start) || !isArrowEnd(arrow.end)) {
      strippedOffFrameCount += 1;
      continue;
    }

    const startBoundMissing =
      isBoundArrowEnd(arrow.start) && !keptIds.has(arrow.start.shape);
    const endBoundMissing =
      isBoundArrowEnd(arrow.end) && !keptIds.has(arrow.end.shape);

    if (startBoundMissing || endBoundMissing) {
      strippedOffFrameCount += 1;
      continue;
    }

    if (hasAnyFrame) {
      const startFrame = resolveArrowEndVisibleFrame(arrow.start);
      const endFrame = resolveArrowEndVisibleFrame(arrow.end);

      if (!startFrame || !endFrame || startFrame !== endFrame) {
        strippedOffFrameCount += 1;
        continue;
      }
    }

    keptArrows.push(arrow);
  }

  return {
    dropBoard: false,
    extractedNoteBlocks,
    extractedNoteLines,
    extractedNoteSources,
    shapes: sortBoardShapesPaintOrder(
      [...keptNonArrows, ...keptArrows],
      types.boardFrame
    ),
    strippedOffFrameCount,
  };
}

export function stripNotesRecursively(
  nodes: readonly DeckJsonNode[],
  types: DeckNodeTypes,
  isNote: (node: DeckJsonNode, context: DeckSpeakerNoteContext) => boolean,
  isHidden: (candidate: DeckHiddenSlideCandidate) => boolean,
  includeHidden: boolean,
  allRoots: Readonly<Record<string, readonly DeckJsonNode[]>> | undefined,
  sanitizedRoots: Map<string, readonly DeckJsonNode[]>,
  notesOut: {
    blocks: DeckJsonNode[];
    lines: string[];
    nestedRedactionCount: number;
    sources: DeckSlideNoteSource[];
    strippedOffFrameCount: number;
  },
  getHeadingLevel?: (node: DeckJsonNode) => number | null,
  stripNestedHiddenHeadings = false,
  visitedRoots = new Set<string>(),
  currentBlockIndex?: number
): DeckJsonNode[] {
  const out: DeckJsonNode[] = [];
  let nestedHiddenLevel: number | null = null;

  for (const node of nodes) {
    if (stripNestedHiddenHeadings && !includeHidden) {
      const level = resolveHeadingLevel(node, types, getHeadingLevel);

      if (level !== null) {
        const rawTitle = extractDeckNodeText(node).trim();
        const headingHidden = isHidden({ kind: 'document', title: rawTitle });

        if (nestedHiddenLevel !== null && level <= nestedHiddenLevel) {
          nestedHiddenLevel = null;
        }

        if (headingHidden && nestedHiddenLevel === null) {
          nestedHiddenLevel = level;
        }

        if (nestedHiddenLevel !== null || headingHidden) {
          notesOut.nestedRedactionCount += 1;
          continue;
        }
      } else if (nestedHiddenLevel !== null) {
        notesOut.nestedRedactionCount += 1;
        continue;
      }
    }

    if (isNote(node, { inBoard: false, types })) {
      if (stripNestedHiddenHeadings) {
        notesOut.nestedRedactionCount += 1;
      }
      notesOut.blocks.push(node);
      notesOut.sources.push(
        currentBlockIndex !== undefined ? { blockIndex: currentBlockIndex } : {}
      );
      const text = extractNoteTextFromBlock(node, types);

      if (text.length > 0) notesOut.lines.push(text);
      continue;
    }

    if (node.type === types.board) {
      const rootKey = getBoardShapesRootKey(node);
      const rawShapes =
        rootKey && allRoots && Object.hasOwn(allRoots, rootKey)
          ? allRoots[rootKey]
          : undefined;

      if (rootKey && Array.isArray(rawShapes)) {
        const sanitized = sanitizeInlineBoardRoot(
          rawShapes,
          types,
          isNote,
          isHidden,
          includeHidden,
          rootKey
        );

        notesOut.blocks.push(...sanitized.extractedNoteBlocks);
        notesOut.lines.push(...sanitized.extractedNoteLines);
        notesOut.sources.push(...sanitized.extractedNoteSources);
        notesOut.strippedOffFrameCount += sanitized.strippedOffFrameCount;
        if (sanitized.dropBoard) {
          notesOut.nestedRedactionCount += 1;
          continue;
        }
        sanitizedRoots.set(rootKey, sanitized.shapes);
      }

      out.push(node);
      continue;
    }

    if (isRecord(node.childRoots) && allRoots) {
      for (const rootKey of Object.values(node.childRoots)) {
        if (
          typeof rootKey !== 'string' ||
          rootKey.length === 0 ||
          visitedRoots.has(rootKey)
        ) {
          continue;
        }

        if (!Object.hasOwn(allRoots, rootKey)) continue;

        const rootNodes = allRoots[rootKey];

        if (!Array.isArray(rootNodes)) continue;

        visitedRoots.add(rootKey);
        const sanitizedRootNodes = stripNotesRecursively(
          rootNodes,
          types,
          isNote,
          isHidden,
          includeHidden,
          allRoots,
          sanitizedRoots,
          notesOut,
          getHeadingLevel,
          true,
          visitedRoots,
          currentBlockIndex
        );

        sanitizedRoots.set(rootKey, sanitizedRootNodes);
      }
    }

    if (Array.isArray(node.children)) {
      const hasElementChildren = node.children.some(
        (child) => isRecord(child) && typeof child.type === 'string'
      );

      if (hasElementChildren) {
        const origChildren = node.children as readonly DeckJsonNode[];
        const nextChildren = stripNotesRecursively(
          origChildren,
          types,
          isNote,
          isHidden,
          includeHidden,
          allRoots,
          sanitizedRoots,
          notesOut,
          getHeadingLevel,
          true,
          visitedRoots,
          currentBlockIndex
        );

        if (nextChildren.length === 0) continue;
        const childrenUnchanged =
          nextChildren.length === origChildren.length &&
          nextChildren.every((child, index) => child === origChildren[index]);
        out.push(
          childrenUnchanged ? node : { ...node, children: nextChildren }
        );
        continue;
      }
    }

    out.push(node);
  }

  return out;
}
