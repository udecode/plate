import {
  type ElementNode,
  type Path,
  type Descendant,
  isElementNode,
} from '../../../core';
import { docxUnsupportedContent } from '../../internal/diagnostics';
import type {
  DocxBlockProps,
  DocxFormatDiagnosticInput,
  DocxBlock,
} from '../../internal/docxMappingTypes.internal';
import {
  type AuthoredDocumentReview,
  type AuthoredDocumentReviewMark,
  MAIN_ROOT_KEY,
} from '../../internal/plateAdapter.internal';
import type {
  CompiledParagraph,
  DocxListItem,
  PendingBlock,
} from './compileAstTypes';
import {
  coverVoidBlockReviewRuns,
  compileVoidTextAnchors,
  createEncodeContext,
  type EncodeListCallbacks,
} from './compileEncodeContext';
import { createInlineElementCompiler } from './compileInlineLowering';
import {
  copyDefinedKeys,
  mergeBlockProps,
  SHARED_BLOCK_PROP_KEYS,
  listItemOf,
} from './compileStoryHelpers';
import type { StoryLowerer } from './compileStoryLowering';
import type { StoryCompileState } from './compileStorySync';
import {
  type DocxRevision,
  type ParagraphBreakRevision,
  reviewTargetKey,
} from './reviewProjection';

const PREVIOUS_PROP_PAIRS = [
  ['align', 'previousAlign'],
  ['firstLineIndentPx', 'previousFirstLineIndentPx'],
  ['indentEndPx', 'previousIndentEndPx'],
  ['indentPx', 'previousIndentPx'],
  ['lineHeight', 'previousLineHeight'],
  ['spaceAfterPx', 'previousSpaceAfterPx'],
  ['spaceBeforePx', 'previousSpaceBeforePx'],
] as const;

const collectElementProperties = (
  state: StoryCompileState,
  pushFormatDiagnostic: (
    input: DocxFormatDiagnosticInput,
    root: string,
    path: Path
  ) => void,
  element: ElementNode,
  root: string,
  path: Path
): DocxBlockProps => {
  const { bumpDropped, droppedPropertyCounts, formats, readFormatContext } =
    state;
  let props: DocxBlockProps = {};

  for (const [property, encoders] of formats.propertyEncoders) {
    const value = element[property];

    if (value === undefined) continue;
    for (const entry of encoders) {
      const formatContext = readFormatContext(root, entry.owner);
      const encoded = entry.encode({
        ...formatContext,
        key: property,
        node: element,
        report: (input: DocxFormatDiagnosticInput) =>
          pushFormatDiagnostic(input, root, path),
        value,
      });

      props = mergeBlockProps(props, encoded);
    }
  }

  for (const dropped of formats.propertyDropped) {
    const value = element[dropped.property];

    if (value !== undefined && value !== false) {
      bumpDropped(
        droppedPropertyCounts,
        `${dropped.plugin}:${dropped.property}`,
        dropped.plugin,
        dropped.dropped
      );
    }
  }

  return props;
};

const applyElementBlockProps = (
  blocks: PendingBlock[],
  props: DocxBlockProps,
  listItem: DocxListItem | undefined,
  structureRevision: DocxRevision | undefined,
  previousListItem?: DocxListItem,
  previousStyle?: CompiledParagraph['previousStyle'],
  previousProps?: DocxBlockProps,
  paragraphBreakRevision?: ParagraphBreakRevision
) => {
  let appliedBookmark = false;

  for (const block of blocks) {
    if (block.kind === 'paragraph') {
      copyDefinedKeys(block, props, SHARED_BLOCK_PROP_KEYS, false);
      if (
        !appliedBookmark &&
        props.bookmark !== undefined &&
        block.namedBookmark === undefined
      ) {
        block.namedBookmark = props.bookmark;
        appliedBookmark = true;
      }
      if (structureRevision && !block.structureRevision) {
        block.structureRevision = structureRevision;
        if (previousListItem) block.previousListItem = previousListItem;
        if (previousStyle) block.previousStyle = previousStyle;
        if (previousProps) {
          for (const [srcKey, destKey] of PREVIOUS_PROP_PAIRS) {
            const val = previousProps[srcKey];

            if (val !== undefined) {
              (block as Record<string, unknown>)[destKey] = val;
            }
          }
        }
      }
    } else if (block.kind === 'blockquote' || block.kind === 'toc') {
      const childProps =
        block.kind === 'toc' || appliedBookmark
          ? { ...props, bookmark: undefined }
          : props;

      applyElementBlockProps(
        block.children,
        childProps,
        undefined,
        structureRevision,
        undefined,
        previousStyle,
        previousProps
      );
      if (block.kind === 'blockquote' && props.bookmark !== undefined) {
        appliedBookmark = true;
      }
    }
  }
  if (paragraphBreakRevision && blocks.length > 0) {
    const last = blocks.at(-1);

    if (last?.kind === 'paragraph') {
      last.paragraphBreakRevision = paragraphBreakRevision;
    } else if (last?.kind === 'blockquote' && last.children.length > 0) {
      const lastInner = last.children.at(-1);

      if (lastInner?.kind === 'paragraph') {
        lastInner.paragraphBreakRevision = paragraphBreakRevision;
      }
    }
  }
  if (listItem && blocks.length > 0) {
    blocks[0].listItem = listItem;
    const isCheckedTask =
      listItem.marker.kind === 'task' &&
      listItem.marker.checked &&
      listItem.marker.strikethrough;

    for (let i = 1; i < blocks.length; i += 1) {
      const b = blocks[i];

      if (isCheckedTask) b.isCheckedTaskContinuation = true;
      if (b.kind === 'paragraph' && b.indentPx === undefined) {
        b.indentPx = (listItem.level + 1) * 24;
      }
    }
  }
};

const resolvePreviousBlockState = (
  state: StoryCompileState,
  lowerer: StoryLowerer,
  element: ElementNode,
  root: string,
  path: Path,
  structureKind: AuthoredDocumentReviewMark['kind'] | undefined,
  structurePrevious: AuthoredDocumentReview['accepted'] | undefined
): Readonly<{
  previousListItem?: DocxListItem;
  previousProps?: DocxBlockProps;
  previousStyle?: CompiledParagraph['previousStyle'];
}> => {
  if (!structurePrevious) return {};

  const { defaultLevelStyles, listInstalled, storyName, storyRuntime } = state;
  const prevRecord: Record<string, unknown> = { ...element };

  for (const [key, value] of Object.entries(structurePrevious)) {
    if (value === undefined) {
      delete prevRecord[key];
    } else {
      prevRecord[key] = value;
    }
  }
  const prevElement = prevRecord as ElementNode;
  const previousProps = collectElementProperties(
    state,
    lowerer.pushFormatDiagnostic,
    prevElement,
    root,
    path
  );
  const previousListItem = listItemOf(
    listInstalled,
    () => storyRuntime.listOrdinal(root, prevElement, path),
    prevElement,
    {
      id: typeof prevElement.listId === 'string' ? prevElement.listId : '',
      root,
      story: storyName,
    },
    defaultLevelStyles
  );
  let previousStyle: CompiledParagraph['previousStyle'];

  if (structureKind === 'wrap' && element.type === 'blockquote') {
    previousStyle = 'Normal';
  } else if (
    prevElement.type === 'heading' &&
    typeof prevElement.level === 'number' &&
    prevElement.level >= 1 &&
    prevElement.level <= 6
  ) {
    previousStyle =
      `Heading${prevElement.level}` as CompiledParagraph['previousStyle'];
  } else if (prevElement.type === 'blockquote') {
    previousStyle = 'Quote';
  } else if (prevElement.type === 'codeBlock') {
    previousStyle = 'HTMLPreformatted';
  } else {
    previousStyle = 'Normal';
  }

  return { previousListItem, previousProps, previousStyle };
};

const attachBlockReviewRevisions = (
  state: StoryCompileState,
  options: Readonly<{
    blocks: PendingBlock[];
    element: ElementNode;
    elementTargetKey: string;
    isCaptionlessBlockImage: boolean;
    isVoid: boolean;
    path: Path;
    root: string;
    structurePrevious: AuthoredDocumentReview['accepted'] | undefined;
    structureRevision: DocxRevision | undefined;
  }>
) => {
  const { review } = state;
  const {
    blocks,
    element,
    elementTargetKey,
    isCaptionlessBlockImage,
    isVoid,
    path,
    root,
    structurePrevious,
    structureRevision,
  } = options;

  if (blocks.length !== 1 || !review) return;
  const firstBlock = blocks[0];

  if (!firstBlock) return;

  if (firstBlock.kind === 'paragraph') {
    const elementRun = review.runsByTarget.get(elementTargetKey);

    if (elementRun) {
      firstBlock.reviewRun = elementRun;
    }
    return;
  }

  if (firstBlock.kind === 'table') {
    const gridRev = review.tableGridRevisionByTarget.get(elementTargetKey);

    if (gridRev) {
      firstBlock.gridRevision = gridRev;
    }
    const tablePropRev =
      review.tablePropertyRevisionByTarget.get(elementTargetKey);

    if (tablePropRev) {
      firstBlock.propertyRevision = tablePropRev;
    }
    firstBlock.rows.forEach((row, rowIndex) => {
      const rowKey = reviewTargetKey(root, 'element', [...path, rowIndex]);
      const rowRev = review.rowRevisionsByTarget.get(rowKey);

      if (rowRev) {
        row.rowRevision = rowRev;
      }
      const rowPropRev = review.rowPropertyRevisionByTarget.get(rowKey);

      if (rowPropRev) {
        row.propertyRevision = rowPropRev;
      }
      row.cells.forEach((cell, cellIndex) => {
        const cellKey = reviewTargetKey(root, 'element', [
          ...path,
          rowIndex,
          cellIndex,
        ]);
        const cellRev = review.cellRevisionsByTarget.get(cellKey);

        if (cellRev) {
          cell.cellRevision = cellRev;
        }
        const cellPropRev = review.cellPropertyRevisionByTarget.get(cellKey);

        if (cellPropRev) {
          cell.propertyRevision = cellPropRev;
        }
      });
    });
    return;
  }

  if (
    firstBlock.kind !== 'blockImage' &&
    !(
      isVoid &&
      (firstBlock.kind === 'horizontalRule' ||
        firstBlock.kind === 'blockEquation' ||
        firstBlock.kind === 'pageBreak' ||
        firstBlock.kind === 'toc')
    )
  ) {
    return;
  }

  const elementRun = review.runsByTarget.get(elementTargetKey);
  const voidRun =
    elementRun ??
    (isCaptionlessBlockImage || isVoid
      ? review.runsByTarget.get(reviewTargetKey(root, 'text', [...path, 0]))
      : undefined);

  if (voidRun) {
    if (isCaptionlessBlockImage || isVoid) {
      coverVoidBlockReviewRuns(state, element, root, path);
    }
    firstBlock.reviewRun = voidRun;
  }
  if (!structureRevision) return;

  if (firstBlock.kind === 'blockImage') {
    firstBlock.structureRevision = structureRevision;
    if (
      typeof structurePrevious?.url === 'string' &&
      structurePrevious.url !== firstBlock.url
    ) {
      firstBlock.previousUrl = structurePrevious.url;
    }
    if (
      typeof structurePrevious?.width === 'number' &&
      structurePrevious.width !== firstBlock.widthPx
    ) {
      firstBlock.previousWidthPx = structurePrevious.width;
    }
    const prevNaturalWidth =
      typeof structurePrevious?.naturalWidth === 'number'
        ? structurePrevious.naturalWidth
        : typeof (element as Record<string, unknown>).naturalWidth === 'number'
          ? ((element as Record<string, unknown>).naturalWidth as number)
          : undefined;
    const prevNaturalHeight =
      typeof structurePrevious?.naturalHeight === 'number'
        ? structurePrevious.naturalHeight
        : typeof (element as Record<string, unknown>).naturalHeight === 'number'
          ? ((element as Record<string, unknown>).naturalHeight as number)
          : undefined;

    if (
      typeof structurePrevious?.height === 'number' &&
      structurePrevious.height !== firstBlock.heightPx
    ) {
      firstBlock.previousHeightPx = structurePrevious.height;
    } else if (
      firstBlock.previousWidthPx !== undefined &&
      prevNaturalWidth &&
      prevNaturalHeight
    ) {
      firstBlock.previousHeightPx = Math.round(
        (firstBlock.previousWidthPx / prevNaturalWidth) * prevNaturalHeight
      );
    }
  } else if (firstBlock.kind === 'blockEquation') {
    firstBlock.structureRevision = structureRevision;
    if (
      typeof structurePrevious?.latex === 'string' &&
      structurePrevious.latex !== firstBlock.latex
    ) {
      firstBlock.previousLatex = structurePrevious.latex;
    }
  }
};

export const createStoryBlockCompiler = (
  state: StoryCompileState,
  lowerer: StoryLowerer
) => {
  const {
    bumpDropped,
    defaultLevelStyles,
    diagnostics,
    droppedTextCounts,
    formats,
    listInstalled,
    nodeLocations,
    readBlockDecorations,
    review,
    storyName,
    storyRuntime,
  } = state;
  const { compileTextLeaf, lowerBlocks } = lowerer;

  let callbacks: EncodeListCallbacks;
  const { compileInlineList } = createInlineElementCompiler(
    state,
    lowerer,
    () => callbacks
  );

  const compileBlockElement = (
    element: ElementNode,
    root: string,
    path: Path,
    occurrence: number,
    rootStack: readonly string[],
    rootsUsed: Set<string>
  ): PendingBlock[] => {
    rootsUsed.add(root);
    const readSchema = storyRuntime.schema;
    const isVoid = readSchema.isVoid(element);
    const blockProps = collectElementProperties(
      state,
      lowerer.pushFormatDiagnostic,
      element,
      root,
      path
    );
    const listItem = listItemOf(
      listInstalled,
      () => storyRuntime.listOrdinal(root, element, path),
      element,
      {
        id: typeof element.listId === 'string' ? element.listId : '',
        root,
        story: storyName,
      },
      defaultLevelStyles
    );
    const elementTargetKey = reviewTargetKey(root, 'element', path);
    const structureRevision = review?.structuresByTarget.get(elementTargetKey);
    const structureKind = review?.structureKindByTarget.get(elementTargetKey);
    const structurePrevious =
      structureRevision && review
        ? review.structurePreviousByTarget.get(elementTargetKey)
        : undefined;
    const paragraphBreakRevision =
      review?.paragraphBreakByTarget.get(elementTargetKey);
    const { previousListItem, previousProps, previousStyle } =
      resolvePreviousBlockState(
        state,
        lowerer,
        element,
        root,
        path,
        structureKind,
        structurePrevious
      );
    const blockDecorations = readBlockDecorations(root, element, path);
    const textFormat = formats.elementTextFormats.get(element.type);

    if (textFormat) {
      bumpDropped(
        droppedTextCounts,
        element.type,
        textFormat.plugin,
        textFormat.dropped
      );
      const voidAnchors = isVoid
        ? compileVoidTextAnchors(
            state,
            element,
            root,
            path,
            occurrence,
            rootsUsed
          )
        : [];
      const renderedText = textFormat.text({ node: element });
      const blocks: PendingBlock[] = [
        {
          children: [
            ...voidAnchors,
            ...(renderedText
              ? [{ kind: 'text' as const, text: renderedText }]
              : []),
          ],
          kind: 'paragraph',
          roots: new Set([root]),
        },
      ];

      applyElementBlockProps(blocks, blockProps, listItem, structureRevision);

      return blocks;
    }

    const encoder = formats.elementEncoders.get(element.type);

    if (encoder) {
      if (isVoid) {
        coverVoidBlockReviewRuns(state, element, root, path);
      }
      const ctx = createEncodeContext(
        state,
        lowerer,
        callbacks,
        element,
        root,
        path,
        occurrence,
        rootStack,
        encoder,
        blockDecorations
      );
      const rawResult = storyRuntime.runInRoot(root, () => encoder.encode(ctx));

      if (rawResult === null || rawResult === undefined) {
        return [];
      }
      const list = Array.isArray(rawResult) ? rawResult : [rawResult];
      const blocks = lowerBlocks(list as DocxBlock[], rootsUsed, root);
      const firstBlock = blocks[0];
      const isCaptionlessBlockImage =
        !isVoid &&
        blocks.length === 1 &&
        firstBlock?.kind === 'blockImage' &&
        !firstBlock.caption;

      attachBlockReviewRevisions(state, {
        blocks,
        element,
        elementTargetKey,
        isCaptionlessBlockImage,
        isVoid,
        path,
        root,
        structurePrevious,
        structureRevision,
      });

      if ((isVoid || isCaptionlessBlockImage) && blocks.length > 0) {
        const voidAnchors = compileVoidTextAnchors(
          state,
          element,
          root,
          path,
          occurrence,
          rootsUsed
        );

        if (voidAnchors.length > 0) {
          if (blocks[0].kind === 'paragraph') {
            blocks[0].children.unshift(...voidAnchors);
          } else {
            blocks[0].voidAnchors = [
              ...(blocks[0].voidAnchors ?? []),
              ...voidAnchors,
            ];
          }
        }
      }
      applyElementBlockProps(
        blocks,
        blockProps,
        listItem,
        structureRevision,
        previousListItem,
        previousStyle,
        previousProps,
        paragraphBreakRevision
      );

      return blocks;
    }

    diagnostics.push(
      docxUnsupportedContent({
        action: isVoid ? 'dropped' : 'unwrapped',
        feature: element.type,
        impact: 'lossy',
        message: `Element "${element.type}" has no DOCX mapping, so it was ${isVoid ? 'dropped' : 'unwrapped'}.`,
        path,
        root,
      })
    );
    if (isVoid) return [];

    const hasBlockChild = element.children.some(
      (child) => isElementNode(child) && !readSchema.isInline(child)
    );

    if (hasBlockChild) {
      const blocks = compileBlockList(
        element.children,
        root,
        path,
        occurrence,
        rootStack,
        rootsUsed
      );

      applyElementBlockProps(blocks, blockProps, listItem, structureRevision);

      return blocks;
    }

    const inlines = compileInlineList(
      element.children,
      root,
      path,
      occurrence,
      rootStack,
      blockDecorations,
      rootsUsed
    );
    const blocks: PendingBlock[] = [
      { children: inlines, kind: 'paragraph', roots: new Set([root]) },
    ];

    applyElementBlockProps(blocks, blockProps, listItem, structureRevision);

    return blocks;
  };

  const compileBlockList = (
    nodes: readonly Descendant[],
    root: string,
    parentPath: Path,
    occurrence: number,
    rootStack: readonly string[],
    rootsUsed: Set<string>
  ): PendingBlock[] => {
    const out: PendingBlock[] = [];

    nodes.forEach((child, index) => {
      const loc = nodeLocations.get(child);
      const childPath =
        loc && loc.root === root ? loc.path : [...parentPath, index];

      if (isElementNode(child)) {
        const compiled = compileBlockElement(
          child,
          root,
          childPath,
          occurrence,
          rootStack,
          rootsUsed
        );

        for (const block of compiled) {
          if (block.sourcePath === undefined) {
            block.sourcePath = childPath;
            block.sourceRoot = root;
          }
          if (
            root === MAIN_ROOT_KEY &&
            parentPath.length === 0 &&
            block.mainBlockIndex === undefined
          ) {
            block.mainBlockIndex = childPath[0];
          }
        }
        out.push(...compiled);
      } else {
        const inlines = compileTextLeaf(
          child,
          root,
          childPath,
          occurrence,
          [],
          rootsUsed
        );

        if (inlines.length > 0) {
          out.push({
            children: inlines,
            kind: 'paragraph',
            roots: new Set([root]),
          });
        }
      }
    });

    return out;
  };

  callbacks = { compileBlockList, compileInlineList };

  return { compileBlockList };
};
