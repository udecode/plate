import type { Descendant } from '../../../core';
import {
  type ReviewNormalizedBlock,
  type ReviewTreeNormalizer,
  TWIP_BLOCK_KEYS,
} from './verifyReviewNormalize';

const EXACT_BLOCK_KEYS = [
  'type',
  'isLeaf',
  'level',
  'checked',
  'url',
  'alt',
  'latex',
  'ref',
  'textAlign',
  'lineHeight',
  'listType',
  'listStyle',
  'listRestart',
  'imageRawWidth',
  'imageRawHeight',
  'colSpan',
  'rowSpan',
  'backgroundColor',
  'otherProps',
] as const;

export const createReviewTreeMatcher = (normalizer: ReviewTreeNormalizer) => {
  const {
    columnWidthsMatch,
    defaultBlockType,
    imageDimensionsMatch,
    inlineTokensMatch,
    isNormalizedListedNonPlainQuote,
    listLevelsMatch,
    normalizeTree,
    tabStopsMatch,
    twipScalarMatch,
  } = normalizer;

  const isEmptyNormalizedBlock = (block: ReviewNormalizedBlock): boolean => {
    if (block.type === defaultBlockType && block.isLeaf) {
      return block.inlines.length === 0 && block.otherProps === '';
    }
    if (block.type === 'blockquote' && !block.isLeaf) {
      return block.children.every(isEmptyNormalizedBlock);
    }

    return false;
  };

  const isEmptyNormalizedTableRow = (block: ReviewNormalizedBlock): boolean =>
    block.type === 'tableRow' &&
    !block.isLeaf &&
    block.children.every(
      (cell) =>
        cell.type === 'tableCell' &&
        cell.backgroundColor === '' &&
        cell.children.every(isEmptyNormalizedBlock)
    );

  const stripEmpties = (
    reviewLen: number,
    blocks: readonly ReviewNormalizedBlock[],
    pred: (b: ReviewNormalizedBlock) => boolean
  ): readonly ReviewNormalizedBlock[] => {
    if (blocks.length <= reviewLen || !blocks.some(pred)) return blocks;
    const filtered = blocks.filter((b) => !pred(b));

    return filtered.length === reviewLen ? filtered : blocks;
  };

  const singleNormalizedBlockMatches = (
    a: ReviewNormalizedBlock,
    b: ReviewNormalizedBlock,
    stripEmptyParagraphs: boolean,
    stripEmptyTableRows: boolean
  ): boolean => {
    if (
      EXACT_BLOCK_KEYS.some((key) => a[key] !== b[key]) ||
      TWIP_BLOCK_KEYS.some((key) => !twipScalarMatch(a[key], b[key])) ||
      !listLevelsMatch(a, b) ||
      !columnWidthsMatch(a.columnWidths, b.columnWidths) ||
      !tabStopsMatch(a.tabStops, b.tabStops) ||
      !imageDimensionsMatch(a.imageWidth, b.imageWidth) ||
      !imageDimensionsMatch(a.imageHeight, b.imageHeight) ||
      (!a.ignoreIndent && !b.ignoreIndent && a.indent !== b.indent)
    ) {
      return false;
    }

    return (
      inlineTokensMatch(a.inlines, b.inlines) &&
      normalizedBlocksMatch(
        a.children,
        b.children,
        stripEmptyParagraphs,
        stripEmptyTableRows
      )
    );
  };

  const matchListedNonPlainQuoteLocally = (
    quote: ReviewNormalizedBlock,
    wordBlocks: readonly ReviewNormalizedBlock[],
    startIdx: number,
    stripEmptyParagraphs: boolean,
    stripEmptyTableRows: boolean
  ): number => {
    const marker = wordBlocks[startIdx];

    if (
      !marker ||
      !isEmptyNormalizedBlock(marker) ||
      marker.type !== defaultBlockType ||
      marker.listType !== quote.listType ||
      marker.listStyle !== quote.listStyle ||
      marker.listRestart !== quote.listRestart ||
      marker.indent !== quote.indent
    ) {
      return -1;
    }
    let cursor = startIdx + 1;

    for (const child of quote.children) {
      if (cursor >= wordBlocks.length) return -1;
      const wordBlock = wordBlocks[cursor];
      const matchesChild = (target: ReviewNormalizedBlock) =>
        singleNormalizedBlockMatches(
          { ...child, ignoreIndent: true },
          { ...target, ignoreIndent: true },
          stripEmptyParagraphs,
          stripEmptyTableRows
        );

      if (
        child.type === defaultBlockType &&
        wordBlock.type === 'blockquote' &&
        wordBlock.children.length === 1 &&
        matchesChild(wordBlock.children[0])
      ) {
        cursor += 1;
        continue;
      }
      if (!matchesChild(wordBlock)) return -1;
      cursor += 1;
      if (
        child.type === 'table' &&
        cursor < wordBlocks.length &&
        isEmptyNormalizedBlock(wordBlocks[cursor]) &&
        wordBlocks[cursor].listType === undefined
      ) {
        cursor += 1;
      }
    }

    return cursor;
  };

  const normalizedBlocksMatch = (
    reviewBlocks: readonly ReviewNormalizedBlock[],
    wordBlocks: readonly ReviewNormalizedBlock[],
    stripEmptyParagraphs: boolean,
    stripEmptyTableRows: boolean
  ): boolean => {
    let alignedWordBlocks = wordBlocks;

    if (stripEmptyParagraphs) {
      alignedWordBlocks = stripEmpties(
        reviewBlocks.length,
        alignedWordBlocks,
        isEmptyNormalizedBlock
      );
    }
    if (stripEmptyTableRows) {
      alignedWordBlocks = stripEmpties(
        reviewBlocks.length,
        alignedWordBlocks,
        isEmptyNormalizedTableRow
      );
    }
    let wordIdx = 0;

    for (const a of reviewBlocks) {
      if (isNormalizedListedNonPlainQuote(a)) {
        const nextIdx = matchListedNonPlainQuoteLocally(
          a,
          alignedWordBlocks,
          wordIdx,
          stripEmptyParagraphs,
          stripEmptyTableRows
        );

        if (nextIdx !== -1) {
          wordIdx = nextIdx;
          continue;
        }
      }
      if (
        wordIdx >= alignedWordBlocks.length ||
        !singleNormalizedBlockMatches(
          a,
          alignedWordBlocks[wordIdx],
          stripEmptyParagraphs,
          stripEmptyTableRows
        )
      ) {
        return false;
      }
      wordIdx += 1;
    }

    return wordIdx === alignedWordBlocks.length;
  };

  return (
    reviewNodes: readonly Descendant[],
    wordNodes: readonly Descendant[],
    stripEmptyParagraphs: boolean,
    stripEmptyTableRows: boolean
  ): boolean =>
    normalizedBlocksMatch(
      normalizeTree(reviewNodes),
      normalizeTree(wordNodes),
      stripEmptyParagraphs,
      stripEmptyTableRows
    );
};
