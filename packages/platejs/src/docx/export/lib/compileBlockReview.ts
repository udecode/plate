import type { ElementNode, Path } from '../../../core';
import type { DocxBlockProps } from '../../internal/docxMappingTypes.internal';
import type {
  AuthoredDocumentReview,
  AuthoredDocumentReviewMark,
} from '../../internal/plateAdapter.internal';
import type {
  CompiledParagraph,
  DocxListItem,
  PendingBlock,
} from './compileAstTypes';
import { coverVoidBlockReviewRuns } from './compileEncodeContext';
import { listItemOf } from './compileStoryHelpers';
import type { StoryLowerer } from './compileStoryLowering';
import type { StoryCompileState } from './compileStoryRuntime';
import { type DocxRevision, reviewTargetKey } from './reviewProjection';

export const resolvePreviousBlockState = (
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
  const previousProps = lowerer.collectElementProperties(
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

export const attachBlockReviewRevisions = (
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
