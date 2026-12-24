import {
  type BoardFrameInfo,
  type DeckDocumentInput,
  type DeckFrameOrder,
  type DeckJsonNode,
  type DeckNodeTypes,
  type DeckProjection,
  type DeckSlide,
  type DeckSlideDocument,
  type DeckSlideNoteSource,
  type DeckSlideSource,
  type DeckSplitMode,
  type DeckStageSize,
  DEFAULT_DECK_NODE_TYPES,
  DEFAULT_DECK_STAGE_SIZE,
  FRAME_SLIDE_SOURCE,
  type MutableSlideDraft,
  type ProjectDeckOptions,
} from './deck-01';
import {
  collectFootnoteRefs,
  collectReferencedRoots,
  collectSlideScopedLiveBlockRecords,
  defaultIsHiddenSlide,
  defaultIsSpeakerNote,
  extractDeckNodeText,
  extractDurationFromNotes,
  extractNoteTextFromBlock,
  extractTitleDuration,
  getBoardShapesRootKey,
  parseDetailsNoteSummary,
  resolveHeadingLevel,
} from './deck-02';
import {
  isFramedBoardRoot,
  orderBoardFrames,
  projectSingleFrameShapes,
  readBoardFrame,
  stripNotesRecursively,
} from './deck-03';

/**
 * Project a serialized document into ordered presentation slides, splitting on
 * headings, horizontal rules, and framed boards while stripping speaker notes,
 * hidden sections, and off-frame board scratchpads.
 */
export function projectDeck(
  document: DeckDocumentInput,
  options: ProjectDeckOptions = {}
): DeckProjection {
  const types: DeckNodeTypes = {
    ...DEFAULT_DECK_NODE_TYPES,
    ...options.types,
  };
  const splitBy: DeckSplitMode = options.splitBy ?? 'auto';
  const frameOrder: DeckFrameOrder = options.frameOrder ?? 'spatial';
  const defaultStageSize = options.defaultStageSize ?? DEFAULT_DECK_STAGE_SIZE;
  const includeHidden = options.includeHidden ?? false;
  const headingLevels = new Set<number>(options.headingLevels ?? [1, 2]);
  const isNote = options.isSpeakerNote ?? defaultIsSpeakerNote;
  const isHidden = options.isHiddenSlide ?? defaultIsHiddenSlide;

  const rawChildren = Array.isArray(document.children) ? document.children : [];
  const allRoots = document.roots;

  const footnoteDefsByRef = new Map<
    string,
    Readonly<{ blockIndex: number; node: DeckJsonNode }>
  >();
  const mainBlocks: Array<{ block: DeckJsonNode; index: number }> = [];
  let scanHiddenLevel: number | null = null;

  for (let i = 0; i < rawChildren.length; i += 1) {
    const block = rawChildren[i];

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
        footnoteDefsByRef.set(block.ref, { blockIndex: i, node: block });
      }

      continue;
    }

    mainBlocks.push({ block, index: i });
  }

  const emitted: Array<{
    document: DeckSlideDocument;
    durationSeconds?: number;
    hidden: boolean;
    kind: 'document' | 'frame';
    notesBlocks: DeckJsonNode[];
    notesText: string;
    source: DeckSlideSource;
    stageSize: DeckStageSize;
    title: string;
  }> = [];

  let extractedNoteCount = 0;
  let hiddenSlideCount = 0;
  let strippedOffFrameShapeCount = 0;
  let hiddenHeadingLevel: number | null = null;
  let hiddenHeadingIsSplit = false;
  const expandedBoardRootKeys: string[] = [];
  const draftState: { current: MutableSlideDraft | null } = { current: null };

  const flushCurrent = () => {
    const slideDraft = draftState.current;

    if (!slideDraft) return;

    draftState.current = null;

    const sanitizedRoots = new Map<string, readonly DeckJsonNode[]>();
    const notesOut = {
      blocks: [...slideDraft.notesBlocks],
      lines: [...slideDraft.notesLines],
      nestedRedactionCount: 0,
      sources: [...slideDraft.noteSources],
      strippedOffFrameCount: 0,
    };

    const cleanedBlocks: DeckJsonNode[] = [];
    const keptBlockIndices: number[] = [];

    for (let i = 0; i < slideDraft.blocks.length; i += 1) {
      const block = slideDraft.blocks[i];
      const blockIndex = slideDraft.blockIndices[i];

      if (!block || blockIndex === undefined) continue;

      const cleaned = stripNotesRecursively(
        [block],
        types,
        isNote,
        isHidden,
        includeHidden,
        allRoots,
        sanitizedRoots,
        notesOut,
        options.getHeadingLevel,
        false,
        new Set<string>(),
        blockIndex
      );

      for (const kept of cleaned) {
        cleanedBlocks.push(kept);
        keptBlockIndices.push(blockIndex);
      }
    }

    if (cleanedBlocks.length === 0) {
      strippedOffFrameShapeCount += notesOut.strippedOffFrameCount;
      extractedNoteCount +=
        notesOut.blocks.length - slideDraft.notesBlocks.length;

      return;
    }

    const refs = collectFootnoteRefs(cleanedBlocks, types.footnote);
    const attachedDefs: DeckJsonNode[] = [];
    const attachedDefIndices: number[] = [];

    for (const ref of refs) {
      const def = footnoteDefsByRef.get(ref);

      if (!def) continue;

      const cleanedDefs = stripNotesRecursively(
        [def.node],
        types,
        isNote,
        isHidden,
        includeHidden,
        allRoots,
        sanitizedRoots,
        notesOut,
        options.getHeadingLevel,
        false,
        new Set<string>(),
        def.blockIndex
      );

      for (const keptDef of cleanedDefs) {
        attachedDefs.push(keptDef);
        attachedDefIndices.push(def.blockIndex);
      }
    }

    strippedOffFrameShapeCount += notesOut.strippedOffFrameCount;
    extractedNoteCount +=
      notesOut.blocks.length - slideDraft.notesBlocks.length;

    const finalChildren =
      attachedDefs.length > 0
        ? [...cleanedBlocks, ...attachedDefs]
        : cleanedBlocks;
    const roots = collectReferencedRoots(
      finalChildren,
      allRoots,
      sanitizedRoots
    );
    const slideRecords = collectSlideScopedLiveBlockRecords(
      finalChildren,
      roots,
      document.records
    );

    const blockIds: string[] = [];

    for (const kept of cleanedBlocks) {
      if (typeof kept.id === 'string' && kept.id.length > 0) {
        blockIds.push(kept.id);
      }
    }

    const notesText = notesOut.lines.join('\n\n');
    const durationSeconds =
      slideDraft.durationSeconds ?? extractDurationFromNotes(notesText);

    emitted.push({
      document: {
        children: finalChildren,
        ...(slideRecords ? { records: slideRecords } : {}),
        ...(roots ? { roots } : {}),
      },
      ...(durationSeconds !== undefined ? { durationSeconds } : {}),
      hidden: slideDraft.hidden,
      kind: 'document',
      notesBlocks: notesOut.blocks,
      notesText,
      source: {
        ...(blockIds[0] ? { anchorBlockId: blockIds[0] } : {}),
        ...(blockIds.length > 0 ? { blockIds } : {}),
        blockIndices: keptBlockIndices,
        ...(attachedDefIndices.length > 0
          ? { footnoteDefBlockIndices: attachedDefIndices }
          : {}),
        ...(notesOut.nestedRedactionCount > 0
          ? { hasNestedRedactions: true }
          : {}),
        ...(notesOut.sources.length > 0
          ? { noteSources: notesOut.sources }
          : {}),
        titleSource: slideDraft.title ? 'heading' : 'fallback',
      },
      stageSize: defaultStageSize,
      title: slideDraft.title,
    });
  };

  const ensureCurrent = (hidden: boolean, title = ''): MutableSlideDraft => {
    if (!draftState.current) {
      draftState.current = {
        blockIndices: [],
        blocks: [],
        hidden,
        notesBlocks: [],
        notesLines: [],
        noteSources: [],
        title,
      };
    }

    return draftState.current;
  };

  const expandBoards = splitBy === 'auto' || splitBy === 'frames';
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

      if (splitBy === 'frames') continue;

      if (
        isSplitHeading &&
        draftState.current &&
        draftState.current.blocks.length > 0
      ) {
        flushCurrent();
      } else if (!isSplitHeading && effectiveHidden && !includeHidden) {
        // Non-splitting hidden subheading (for example `[hidden] h3` inside a
        // visible `h2` slide): drop its subtree without hiding the parent slide.
        continue;
      }

      const parsedHeading = extractTitleDuration(rawTitle);
      const target = ensureCurrent(
        isSplitHeading ? effectiveHidden : false,
        parsedHeading.title
      );

      if (!target.title) target.title = parsedHeading.title;
      if (
        target.durationSeconds === undefined &&
        parsedHeading.durationSeconds !== undefined
      ) {
        target.durationSeconds = parsedHeading.durationSeconds;
      }
      if (isSplitHeading && effectiveHidden) target.hidden = true;
      target.blocks.push(block);
      target.blockIndices.push(index);
      continue;
    }

    if (block.type === types.horizontalRule) {
      if (splitBy === 'frames') continue;
      if (splitOnHr) {
        flushCurrent();
        if (splitBy === 'hr' || !hiddenHeadingIsSplit) {
          hiddenHeadingLevel = null;
          hiddenHeadingIsSplit = false;
        }
      } else {
        const target = ensureCurrent(hiddenHeadingLevel !== null);

        target.blocks.push(block);
        target.blockIndices.push(index);
      }

      continue;
    }

    if (block.type === types.board) {
      const rootKey = getBoardShapesRootKey(block);
      const rawShapes =
        rootKey && allRoots && Object.hasOwn(allRoots, rootKey)
          ? allRoots[rootKey]
          : undefined;
      const isFramed =
        Array.isArray(rawShapes) && isFramedBoardRoot(rawShapes, types);

      if (expandBoards && rootKey && Array.isArray(rawShapes) && isFramed) {
        flushCurrent();
        if (!expandedBoardRootKeys.includes(rootKey)) {
          expandedBoardRootKeys.push(rootKey);
        }

        const rawFrames: BoardFrameInfo[] = [];

        for (let fi = 0; fi < rawShapes.length; fi += 1) {
          const shape = rawShapes[fi];

          if (!shape) continue;

          const info = readBoardFrame(shape, fi, types, isHidden, rootKey);

          if (info) rawFrames.push(info);
        }

        const boardInHiddenSection = hiddenHeadingLevel !== null;
        const framesToOrder: BoardFrameInfo[] = [];

        for (const frame of rawFrames) {
          const frameHidden = boardInHiddenSection || frame.hidden;

          if (frameHidden && !includeHidden) {
            hiddenSlideCount += 1;
            continue;
          }

          framesToOrder.push(frame);
        }

        const orderedFrames = orderBoardFrames(framesToOrder, frameOrder);

        // Consume consecutive following `details` blocks that target a board frame
        // (`Notes: <Frame Name>`) so they attach to matching frames and never leak
        // onto a subsequent document slide even when the targeted frame is hidden.
        const trailingFrameNotes = new Map<
          string,
          {
            blocks: DeckJsonNode[];
            lines: string[];
            sources: DeckSlideNoteSource[];
          }
        >();

        while (pos + 1 < mainBlocks.length) {
          const nextEntry = mainBlocks[pos + 1];

          if (!nextEntry) break;

          const nextBlock = nextEntry.block;
          const summaryCheck = parseDetailsNoteSummary(nextBlock, types);

          if (!summaryCheck.matched || !summaryCheck.targetFrameName) break;

          pos += 1;
          extractedNoteCount += 1;
          const key = summaryCheck.targetFrameName.toLowerCase();
          const bucket = trailingFrameNotes.get(key) ?? {
            blocks: [],
            lines: [],
            sources: [],
          };

          bucket.blocks.push(nextBlock);
          bucket.sources.push({ blockIndex: nextEntry.index });
          const text = extractNoteTextFromBlock(nextBlock, types);

          if (text.length > 0) bucket.lines.push(text);
          trailingFrameNotes.set(key, bucket);
        }

        for (const frame of orderedFrames) {
          const frameHidden = boardInHiddenSection || frame.hidden;
          const projected = projectSingleFrameShapes(
            rawShapes,
            frame,
            types,
            isNote
          );

          strippedOffFrameShapeCount += projected.strippedOffFrameCount;
          extractedNoteCount += projected.extractedNoteBlocks.length;

          const parsedFrameTitle = extractTitleDuration(frame.name);
          const cleanedFrameTitle = parsedFrameTitle.title;
          const rawFrameKey = frame.name.toLowerCase();
          const cleanedFrameKey = cleanedFrameTitle.toLowerCase();
          const matchedTrailing =
            (rawFrameKey.length > 0
              ? trailingFrameNotes.get(rawFrameKey)
              : undefined) ??
            (cleanedFrameKey.length > 0 && cleanedFrameKey !== rawFrameKey
              ? trailingFrameNotes.get(cleanedFrameKey)
              : undefined);
          const notesBlocks = [
            ...projected.extractedNoteBlocks,
            ...(matchedTrailing?.blocks ?? []),
          ];
          const notesLines = [
            ...projected.extractedNoteLines,
            ...(matchedTrailing?.lines ?? []),
          ];
          const frameNotesText = notesLines.join('\n\n');
          const frameDurationSeconds =
            parsedFrameTitle.durationSeconds ??
            extractDurationFromNotes(frameNotesText);
          const noteSources: DeckSlideNoteSource[] = [
            ...projected.extractedNoteBlocks.map((shape) => ({
              boardRootKey: rootKey,
              ...(typeof shape.shapeId === 'string' && shape.shapeId.length > 0
                ? { shapeId: shape.shapeId }
                : {}),
            })),
            ...(matchedTrailing?.sources ?? []),
          ];

          const frameBoardNode: DeckJsonNode = {
            ...block,
            childRoots: { shapes: rootKey },
            height: frame.size.height,
          };

          const frameRoots = collectReferencedRoots(
            [frameBoardNode],
            allRoots,
            new Map<string, readonly DeckJsonNode[]>([
              [rootKey, projected.shapes],
            ])
          ) ?? { [rootKey]: projected.shapes };

          const frameSlideRecords = collectSlideScopedLiveBlockRecords(
            [frameBoardNode],
            frameRoots,
            document.records
          );

          const frameSlideDocument: DeckSlideDocument = {
            children: [frameBoardNode],
            ...(frameSlideRecords ? { records: frameSlideRecords } : {}),
            roots: frameRoots,
          };

          FRAME_SLIDE_SOURCE.set(frameSlideDocument, {
            block,
            rawShapes,
            records: document.records?.liveBlockStateDoc,
          });

          emitted.push({
            document: frameSlideDocument,
            ...(frameDurationSeconds !== undefined
              ? { durationSeconds: frameDurationSeconds }
              : {}),
            hidden: frameHidden,
            kind: 'frame',
            notesBlocks,
            notesText: frameNotesText,
            source: {
              blockIndices: [index],
              boardRootKey: rootKey,
              frameId: frame.shapeId,
              frameName: frame.name || undefined,
              ...(noteSources.length > 0 ? { noteSources } : {}),
              titleSource: cleanedFrameTitle ? 'frame' : 'fallback',
            },
            stageSize: {
              height: frame.size.height,
              width: frame.size.width,
            },
            title: cleanedFrameTitle || 'Board frame',
          });
        }

        continue;
      }

      if (splitBy === 'frames') continue;

      if (isFramed && (!rootKey || !Array.isArray(rawShapes))) {
        continue;
      }
    }

    if (splitBy === 'frames') continue;

    if (
      hiddenHeadingLevel !== null &&
      !includeHidden &&
      !hiddenHeadingIsSplit &&
      (!draftState.current || !draftState.current.hidden)
    ) {
      continue;
    }

    if (isNote(block, { inBoard: false, types })) {
      extractedNoteCount += 1;
      if (draftState.current) {
        draftState.current.notesBlocks.push(block);
        draftState.current.noteSources.push({ blockIndex: index });
        const text = extractNoteTextFromBlock(block, types);

        if (text.length > 0) draftState.current.notesLines.push(text);
      }

      continue;
    }

    const target = ensureCurrent(hiddenHeadingLevel !== null);

    target.blocks.push(block);
    target.blockIndices.push(index);
  }

  flushCurrent();

  const visibleSlides: DeckSlide[] = [];
  let visibleDocumentSlideCount = 0;

  for (const item of emitted) {
    if (item.hidden && !includeHidden) {
      hiddenSlideCount += 1;
      continue;
    }

    const slideIndex = visibleSlides.length;
    const slideNumber = slideIndex + 1;
    const fallbackTitle = `Slide ${slideNumber}`;
    let { source } = item;

    if (item.kind === 'document') {
      source = {
        ...source,
        documentSlideIndex: visibleDocumentSlideCount,
        ...(expandedBoardRootKeys.length > 0
          ? { excludedBoardRootKeys: expandedBoardRootKeys }
          : {}),
      };
      visibleDocumentSlideCount += 1;
    }

    visibleSlides.push({
      document: item.document,
      ...(item.durationSeconds !== undefined
        ? { durationSeconds: item.durationSeconds }
        : {}),
      hidden: item.hidden,
      id: `slide-${slideNumber}`,
      index: slideIndex,
      kind: item.kind,
      notesBlocks: item.notesBlocks,
      notesText: item.notesText,
      slideNumber,
      source,
      stageSize: item.stageSize,
      title: item.title || fallbackTitle,
    });
  }

  const deckTitle =
    options.title?.trim() || visibleSlides[0]?.title || 'Presentation';

  return {
    slides: visibleSlides,
    stats: {
      extractedNoteCount,
      hiddenSlideCount,
      strippedOffFrameShapeCount,
      totalSourceSlides: visibleSlides.length + hiddenSlideCount,
    },
    title: deckTitle,
  };
}
