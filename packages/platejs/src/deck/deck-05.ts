import {
  type ArrowEndValue,
  type BoardFrameInfo,
  type DeckHiddenSlideCandidate,
  type DeckJsonNode,
  type DeckNodeTypes,
  type DeckSlide,
  type DeckSlideLensTarget,
  type DeckSpeakerNoteContext,
  type DeckSplitMode,
  DEFAULT_DECK_NODE_TYPES,
  isArrowEnd,
  isBoundArrowEnd,
  isFramedShapePlace,
  type ProjectDeckOptions,
} from './deck-01';
import {
  collectFootnoteRefs,
  defaultIsHiddenSlide,
  defaultIsSpeakerNote,
  extractDeckNodeText,
  getBoardShapesRootKey,
  parseDetailsNoteSummary,
  resolveHeadingLevel,
} from './deck-02';
import { isFramedBoardRoot, pointInsideFrame, readBoardFrame } from './deck-03';

function isDeckSlide(
  value: DeckSlide | DeckSlideLensTarget
): value is DeckSlide {
  return 'source' in value;
}

function normalizeSlideLensTarget(
  slide: DeckSlide | DeckSlideLensTarget
): DeckSlideLensTarget {
  if (isDeckSlide(slide)) {
    return {
      anchorBlockId: slide.source.anchorBlockId,
      blockIds: slide.source.blockIds,
      boardRootKey: slide.source.boardRootKey,
      documentSlideIndex: slide.source.documentSlideIndex,
      excludedBoardRootKeys: slide.source.excludedBoardRootKeys,
      frameId: slide.source.frameId,
      id: slide.id,
      kind: slide.kind,
      slideIndex: slide.index,
    };
  }

  return slide;
}

/**
 * Return a stable slide identity key that stays constant while editing blocks
 * inside the slide so mounted `<EditorRoot lens={...}>` views preserve focus
 * and selection.
 */
export function getDeckSlideKey(
  slide: DeckSlide | DeckSlideLensTarget
): string {
  const target = normalizeSlideLensTarget(slide);

  if (target.kind === 'frame') {
    return `frame:${target.boardRootKey ?? 'board'}:${target.frameId ?? target.id ?? String(target.slideIndex ?? 0)}`;
  }

  if (target.anchorBlockId) {
    return `block:${target.anchorBlockId}`;
  }

  return `doc:${target.documentSlideIndex ?? target.slideIndex ?? 0}`;
}

function selectDocumentSlideMainIndices(
  children: readonly DeckJsonNode[],
  target: DeckSlideLensTarget,
  options: ProjectDeckOptions
): readonly number[] {
  const types: DeckNodeTypes = {
    ...DEFAULT_DECK_NODE_TYPES,
    ...options.types,
  };
  const splitBy: DeckSplitMode = options.splitBy ?? 'auto';
  const includeHidden = options.includeHidden ?? false;
  const headingLevels = new Set<number>(options.headingLevels ?? [1, 2]);
  const isNote = options.isSpeakerNote ?? defaultIsSpeakerNote;
  const isHidden = options.isHiddenSlide ?? defaultIsHiddenSlide;
  const excludedBoards = new Set<string>(target.excludedBoardRootKeys);

  if (splitBy === 'frames') return [];

  const footnoteDefIndexByRef = new Map<string, number>();
  const mainBlocks: Array<{ block: DeckJsonNode; index: number }> = [];
  let scanHiddenLevel: number | null = null;

  for (let i = 0; i < children.length; i += 1) {
    const block = children[i];

    if (!block) continue;

    const scanLevel = resolveHeadingLevel(
      block,
      types,
      options.getHeadingLevel
    );

    if (scanLevel !== null) {
      const rawTitle = extractDeckNodeText(block).trim();
      const headingHidden = isHidden({ kind: 'document', title: rawTitle });

      if (scanHiddenLevel !== null && scanLevel <= scanHiddenLevel) {
        scanHiddenLevel = null;
      }

      if (headingHidden && scanHiddenLevel === null) {
        scanHiddenLevel = scanLevel;
      }
    } else if (block.type === types.horizontalRule && splitBy === 'hr') {
      scanHiddenLevel = null;
    }

    if (
      block.type === types.footnoteDefinition &&
      typeof block.ref === 'string' &&
      block.ref.length > 0
    ) {
      if (includeHidden || scanHiddenLevel === null) {
        footnoteDefIndexByRef.set(block.ref, i);
      }
      continue;
    }

    mainBlocks.push({ block, index: i });
  }

  type SlidePartition = {
    blockIds: Set<string>;
    blockIndices: number[];
    blocks: DeckJsonNode[];
    hidden: boolean;
  };

  const partitions: SlidePartition[] = [];
  const state: { current: SlidePartition | null } = { current: null };
  let hiddenHeadingLevel: number | null = null;
  let hiddenHeadingIsSplit = false;

  const flush = () => {
    if (!state.current) return;
    if (state.current.blockIndices.length > 0) {
      partitions.push(state.current);
    }
    state.current = null;
  };

  const ensure = (hidden: boolean): SlidePartition => {
    if (!state.current) {
      state.current = {
        blockIds: new Set<string>(),
        blockIndices: [],
        blocks: [],
        hidden,
      };
    }

    return state.current;
  };

  const pushBlock = (
    partition: SlidePartition,
    block: DeckJsonNode,
    index: number
  ) => {
    partition.blocks.push(block);
    partition.blockIndices.push(index);
    if (typeof block.id === 'string' && block.id.length > 0) {
      partition.blockIds.add(block.id);
    }
  };

  const expandBoards = splitBy === 'auto';
  const splitOnHeadings = splitBy === 'auto' || splitBy === 'headings';
  const splitOnHr = splitBy === 'auto' || splitBy === 'hr';

  for (let pos = 0; pos < mainBlocks.length; pos += 1) {
    const entry = mainBlocks[pos];

    if (!entry) continue;

    const { block, index } = entry;
    const headingLevel = resolveHeadingLevel(
      block,
      types,
      options.getHeadingLevel
    );

    if (headingLevel !== null) {
      const rawTitle = extractDeckNodeText(block).trim();
      const headingHidden = isHidden({ kind: 'document', title: rawTitle });
      const isSplitHeading = splitOnHeadings && headingLevels.has(headingLevel);

      if (hiddenHeadingLevel !== null && headingLevel <= hiddenHeadingLevel) {
        hiddenHeadingLevel = null;
        hiddenHeadingIsSplit = false;
      }

      if (headingHidden && hiddenHeadingLevel === null) {
        hiddenHeadingLevel = headingLevel;
        hiddenHeadingIsSplit = isSplitHeading;
      }

      const effectiveHidden = hiddenHeadingLevel !== null || headingHidden;

      if (isSplitHeading && state.current && state.current.blocks.length > 0) {
        flush();
      } else if (!isSplitHeading && effectiveHidden && !includeHidden) {
        continue;
      }

      const partition = ensure(isSplitHeading ? effectiveHidden : false);

      if (isSplitHeading && effectiveHidden) partition.hidden = true;
      pushBlock(partition, block, index);
      continue;
    }

    if (block.type === types.horizontalRule) {
      if (splitOnHr) {
        flush();
        if (splitBy === 'hr' || !hiddenHeadingIsSplit) {
          hiddenHeadingLevel = null;
          hiddenHeadingIsSplit = false;
        }
      } else {
        pushBlock(ensure(hiddenHeadingLevel !== null), block, index);
      }
      continue;
    }

    if (block.type === types.board && expandBoards) {
      const rootKey = getBoardShapesRootKey(block);

      if (rootKey && excludedBoards.has(rootKey)) {
        flush();
        while (pos + 1 < mainBlocks.length) {
          const nextEntry = mainBlocks[pos + 1];

          if (!nextEntry) break;
          const summaryCheck = parseDetailsNoteSummary(nextEntry.block, types);

          if (!summaryCheck.matched || !summaryCheck.targetFrameName) break;
          pos += 1;
        }
        continue;
      }
    }

    if (
      hiddenHeadingLevel !== null &&
      !includeHidden &&
      !hiddenHeadingIsSplit &&
      (!state.current || !state.current.hidden)
    ) {
      continue;
    }

    if (isNote(block, { inBoard: false, types })) {
      continue;
    }

    pushBlock(ensure(hiddenHeadingLevel !== null), block, index);
  }

  flush();

  const visiblePartitions = includeHidden
    ? partitions
    : partitions.filter((partition) => !partition.hidden);

  let matched: SlidePartition | undefined;

  const { anchorBlockId } = target;

  if (anchorBlockId) {
    matched = visiblePartitions.find((partition) =>
      partition.blockIds.has(anchorBlockId)
    );
  }

  if (!matched && target.blockIds && target.blockIds.length > 0) {
    for (const id of target.blockIds) {
      const found = visiblePartitions.find((partition) =>
        partition.blockIds.has(id)
      );

      if (found) {
        matched = found;
        break;
      }
    }
  }

  const hasIdAnchor = Boolean(
    target.anchorBlockId || (target.blockIds && target.blockIds.length > 0)
  );

  if (!matched && !hasIdAnchor) {
    const fallbackIdx = target.documentSlideIndex ?? target.slideIndex ?? 0;

    matched = visiblePartitions[fallbackIdx];
  }

  if (!matched) return [];

  const selected = new Set<number>(matched.blockIndices);
  const refs = collectFootnoteRefs(matched.blocks, types.footnote);

  for (const ref of refs) {
    const defIndex = footnoteDefIndexByRef.get(ref);

    if (defIndex !== undefined) selected.add(defIndex);
  }

  return [...selected].sort((a, b) => a - b);
}

function isBoardShapesRoot(
  children: readonly DeckJsonNode[],
  types: DeckNodeTypes
): boolean {
  for (const node of children) {
    if (
      node.type === types.boardFrame ||
      node.type === types.boardNote ||
      node.type === types.boardArrow
    ) {
      return true;
    }
  }

  return false;
}

function selectInlineBoardRootIndices(
  shapes: readonly DeckJsonNode[],
  types: DeckNodeTypes,
  isNote: (node: DeckJsonNode, context: DeckSpeakerNoteContext) => boolean,
  isHidden: (candidate: DeckHiddenSlideCandidate) => boolean,
  includeHidden: boolean,
  boardRootKey: string
): readonly number[] {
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

  if (hasAnyFrame && visibleFrameIds.size === 0) return [];

  const keptIndices: number[] = [];
  const keptIds = new Set<string>();
  const shapeFrameById = new Map<string, string>();
  const candidateArrows: Array<{ index: number; shape: DeckJsonNode }> = [];

  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i];

    if (!shape) continue;
    if (shape.type === types.boardArrow) {
      candidateArrows.push({ index: i, shape });
      continue;
    }

    if (shape.type === types.boardFrame) {
      const id =
        typeof shape.shapeId === 'string' && shape.shapeId.length > 0
          ? shape.shapeId
          : `frame-${i}`;

      if (visibleFrameIds.has(id)) {
        keptIndices.push(i);
        keptIds.add(id);
        shapeFrameById.set(id, id);
      }
      continue;
    }

    if (
      hasAnyFrame &&
      (!isFramedShapePlace(shape.place) ||
        !visibleFrameIds.has(shape.place.frame))
    ) {
      continue;
    }

    if (isNote(shape, { inBoard: true, types })) {
      continue;
    }

    keptIndices.push(i);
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

      if (info && pointInsideFrame(end, info)) return frameId;
    }

    return null;
  };

  for (const { index, shape: arrow } of candidateArrows) {
    if (!isArrowEnd(arrow.start) || !isArrowEnd(arrow.end)) continue;

    const startMissing =
      isBoundArrowEnd(arrow.start) && !keptIds.has(arrow.start.shape);
    const endMissing =
      isBoundArrowEnd(arrow.end) && !keptIds.has(arrow.end.shape);

    if (startMissing || endMissing) continue;

    if (hasAnyFrame) {
      const startFrame = resolveArrowEndVisibleFrame(arrow.start);
      const endFrame = resolveArrowEndVisibleFrame(arrow.end);

      if (!startFrame || !endFrame || startFrame !== endFrame) continue;
    }

    keptIndices.push(index);
  }

  return keptIndices.sort((a, b) => a - b);
}

function selectFrameBoardMainIndices(
  children: readonly DeckJsonNode[],
  boardRootKey: string,
  options: ProjectDeckOptions
): readonly number[] {
  const types: DeckNodeTypes = {
    ...DEFAULT_DECK_NODE_TYPES,
    ...options.types,
  };
  const includeHidden = options.includeHidden ?? false;
  const isHidden = options.isHiddenSlide ?? defaultIsHiddenSlide;
  const splitBy: DeckSplitMode = options.splitBy ?? 'auto';
  let hiddenHeadingLevel: number | null = null;

  for (let i = 0; i < children.length; i += 1) {
    const block = children[i];

    if (!block) continue;

    const headingLevel = resolveHeadingLevel(
      block,
      types,
      options.getHeadingLevel
    );

    if (headingLevel !== null) {
      const rawTitle = extractDeckNodeText(block).trim();
      const headingHidden = isHidden({ kind: 'document', title: rawTitle });

      if (hiddenHeadingLevel !== null && headingLevel <= hiddenHeadingLevel) {
        hiddenHeadingLevel = null;
      }

      if (headingHidden && hiddenHeadingLevel === null) {
        hiddenHeadingLevel = headingLevel;
      }
      continue;
    }

    if (block.type === types.horizontalRule && splitBy === 'hr') {
      hiddenHeadingLevel = null;
      continue;
    }

    if (block.type === types.board) {
      const rootKey = getBoardShapesRootKey(block);

      if (rootKey === boardRootKey) {
        if (!includeHidden && hiddenHeadingLevel !== null) return [];

        return [i];
      }
    }
  }

  return [];
}

function selectSingleFrameBoardIndices(
  shapes: readonly DeckJsonNode[],
  frameId: string,
  boardRootKey: string,
  options: ProjectDeckOptions
): readonly number[] {
  const types: DeckNodeTypes = {
    ...DEFAULT_DECK_NODE_TYPES,
    ...options.types,
  };
  const includeHidden = options.includeHidden ?? false;
  const isNote = options.isSpeakerNote ?? defaultIsSpeakerNote;
  const isHidden = options.isHiddenSlide ?? defaultIsHiddenSlide;

  let targetFrame: BoardFrameInfo | null = null;
  let targetFrameIndex = -1;

  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i];

    if (!shape) continue;
    const info = readBoardFrame(shape, i, types, isHidden, boardRootKey);

    if (info && info.shapeId === frameId) {
      targetFrame = info;
      targetFrameIndex = i;
      break;
    }
  }

  if (!targetFrame || (targetFrame.hidden && !includeHidden)) return [];

  const keptIndices: number[] = [targetFrameIndex];
  const keptMemberIds = new Set<string>([targetFrame.shapeId]);
  const candidateArrows: Array<{ index: number; shape: DeckJsonNode }> = [];

  for (let i = 0; i < shapes.length; i += 1) {
    if (i === targetFrameIndex) continue;
    const shape = shapes[i];

    if (!shape || shape.type === types.boardFrame) continue;
    if (shape.type === types.boardArrow) {
      candidateArrows.push({ index: i, shape });
      continue;
    }

    if (
      !isFramedShapePlace(shape.place) ||
      shape.place.frame !== targetFrame.shapeId
    ) {
      continue;
    }

    if (isNote(shape, { inBoard: true, types })) {
      continue;
    }

    keptIndices.push(i);
    if (typeof shape.shapeId === 'string' && shape.shapeId.length > 0) {
      keptMemberIds.add(shape.shapeId);
    }
  }

  for (const { index, shape: arrow } of candidateArrows) {
    if (!isArrowEnd(arrow.start) || !isArrowEnd(arrow.end)) continue;

    const startOk = isBoundArrowEnd(arrow.start)
      ? keptMemberIds.has(arrow.start.shape)
      : pointInsideFrame(arrow.start, targetFrame);
    const endOk = isBoundArrowEnd(arrow.end)
      ? keptMemberIds.has(arrow.end.shape)
      : pointInsideFrame(arrow.end, targetFrame);

    if (startOk && endOk) {
      keptIndices.push(index);
    }
  }

  return keptIndices.sort((a, b) => a - b);
}

/**
 * Select the visible top-level block indices for `root` belonging to one
 * projected slide while excluding speaker notes, `[draft]`/`[hidden]` sections,
 * other slides, and off-frame board scratchpads. Pure and zero-dependency so
 * both client lenses and server/worker bundles share identical selection rules.
 */
export function selectDeckSlideRootIndices(
  children: readonly DeckJsonNode[],
  root: string,
  slide: DeckSlide | DeckSlideLensTarget,
  options: ProjectDeckOptions = {}
): readonly number[] {
  const target = normalizeSlideLensTarget(slide);
  const types: DeckNodeTypes = {
    ...DEFAULT_DECK_NODE_TYPES,
    ...options.types,
  };
  const includeHidden = options.includeHidden ?? false;
  const isNote = options.isSpeakerNote ?? defaultIsSpeakerNote;
  const isHidden = options.isHiddenSlide ?? defaultIsHiddenSlide;

  if (target.kind === 'frame') {
    if (!target.boardRootKey || !target.frameId) return [];
    if (root === 'main') {
      return selectFrameBoardMainIndices(
        children,
        target.boardRootKey,
        options
      );
    }
    if (root === target.boardRootKey) {
      return selectSingleFrameBoardIndices(
        children,
        target.frameId,
        target.boardRootKey,
        options
      );
    }

    return children.map((_, idx) => idx);
  }

  if (root === 'main') {
    return selectDocumentSlideMainIndices(children, target, options);
  }

  if (isBoardShapesRoot(children, types)) {
    return selectInlineBoardRootIndices(
      children,
      types,
      isNote,
      isHidden,
      includeHidden,
      root
    );
  }

  return children.map((_, idx) => idx);
}
