import { type Descendant, isTextNode } from '../../../core';
import { parseCssColorToHex } from '../../internal/colors';
import {
  dequal,
  type EditorStateSchemaApi,
  type EditorDocumentRecords,
} from '../../internal/plateAdapter.internal';
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';
import {
  type ReviewNormalizedBlock,
  type ReviewTreeNormalizer,
  TWIP_BLOCK_KEYS,
} from './verifyReviewNormalize';

type TextMarksSig = Readonly<{
  color: string;
  fill: string;
  highlight: boolean;
  other: string;
}>;

export type InlineToken =
  | Readonly<{
      children: readonly InlineToken[];
      detail: string;
      kind: 'inline';
      type: string;
    }>
  | Readonly<{
      kind: 'text';
      marks: TextMarksSig;
      text: string;
    }>;

export const normalizeLatex = (value: string): string =>
  value.replaceAll(/\s+/g, '').replaceAll(/\{([A-Za-z0-9])\}/g, '$1');

export const canonicalColor = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();

  if (trimmed.length === 0) return '';

  return parseCssColorToHex(trimmed) ?? trimmed.toLowerCase();
};

export const canonicalAlign = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  if (value === 'end' || value === 'right') return 'right';
  if (value === 'center' || value === 'justify') return value;

  return '';
};

const INLINE_IGNORED_KEYS = new Set(['authored', 'children', 'id', 'type']);

const isLightHighlightHex = (hex: string): boolean => {
  if (hex.length !== 6 || hex === 'FFFFFF') return false;
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);

  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 128;
};

const textMarksOf = (record: Record<string, unknown>): TextMarksSig => {
  const otherParts: string[] = [];

  for (const key of Object.keys(record).sort()) {
    if (
      key === 'text' ||
      key === 'authored' ||
      key === 'color' ||
      key === 'backgroundColor' ||
      key === 'highlight'
    ) {
      continue;
    }
    const value = record[key];

    if (value === undefined || value === false) continue;
    otherParts.push(`${key}=${JSON.stringify(canonicalizeValue(value))}`);
  }

  return {
    color: canonicalColor(record.color),
    fill:
      canonicalColor(record.backgroundColor) ||
      (record.highlight === true ? '' : canonicalColor(record.highlight)),
    highlight: record.highlight === true,
    other: otherParts.join(';'),
  };
};

const textMarksMatch = (
  reviewMarks: TextMarksSig,
  wordMarks: TextMarksSig
): boolean => {
  if (
    reviewMarks.other !== wordMarks.other ||
    reviewMarks.color !== wordMarks.color
  ) {
    return false;
  }
  if (reviewMarks.highlight && reviewMarks.fill === '') {
    return wordMarks.highlight || isLightHighlightHex(wordMarks.fill);
  }

  return (
    reviewMarks.fill === wordMarks.fill &&
    reviewMarks.highlight === wordMarks.highlight
  );
};

const inlineTokensMatch = (
  reviewTokens: readonly InlineToken[],
  wordTokens: readonly InlineToken[]
): boolean => {
  if (reviewTokens.length !== wordTokens.length) return false;
  for (let i = 0; i < reviewTokens.length; i += 1) {
    const a = reviewTokens[i];
    const b = wordTokens[i];

    if (a.kind !== b.kind) {
      return false;
    }
    if (a.kind === 'text' && b.kind === 'text') {
      if (a.text !== b.text || !textMarksMatch(a.marks, b.marks)) {
        return false;
      }
    } else if (
      a.kind === 'inline' &&
      b.kind === 'inline' &&
      (a.type !== b.type ||
        a.detail !== b.detail ||
        !inlineTokensMatch(a.children, b.children))
    ) {
      return false;
    }
  }

  return true;
};

export const createInlineTokenCollector = (
  editorSchema: EditorStateSchemaApi,
  generatedElementKeys: ReadonlySet<string>
) => {
  const inlinePropsOf = (record: Record<string, unknown>): string => {
    const payload: Record<string, unknown> = {};

    for (const key of Object.keys(record).sort()) {
      if (INLINE_IGNORED_KEYS.has(key) || generatedElementKeys.has(key)) {
        continue;
      }
      const value = record[key];

      if (value !== undefined) {
        payload[key] =
          key === 'latex' && typeof value === 'string'
            ? normalizeLatex(value)
            : canonicalizeValue(value);
      }
    }

    return Object.keys(payload).length > 0 ? JSON.stringify(payload) : '';
  };

  const collectInlines = (
    nodes: readonly Descendant[],
    out: InlineToken[] = []
  ): InlineToken[] => {
    for (const node of nodes) {
      if (isTextNode(node)) {
        if (node.text.length === 0) continue;
        const marks = textMarksOf(node);
        const prev = out.at(-1);

        if (prev?.kind === 'text' && dequal(prev.marks, marks)) {
          out[out.length - 1] = {
            kind: 'text',
            marks,
            text: prev.text + node.text,
          };
        } else {
          out.push({
            kind: 'text',
            marks,
            text: node.text,
          });
        }
      } else if (editorSchema.isInline(node)) {
        out.push({
          children: editorSchema.isVoid(node)
            ? []
            : collectInlines(node.children),
          detail: inlinePropsOf(node),
          kind: 'inline',
          type: node.type,
        });
      }
    }

    return out;
  };

  return collectInlines;
};

export const isPlainRecord = (
  value: unknown
): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export const canonicalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};

    for (const key of Object.keys(value).sort()) {
      const entry = (value as Record<string, unknown>)[key];

      if (entry !== undefined) {
        sorted[key] = canonicalizeValue(entry);
      }
    }

    return sorted;
  }

  return value;
};

const movedStandingOfMarks = (
  authored: readonly unknown[]
): ReadonlySet<string> => {
  const out = new Set<string>();

  for (const member of authored) {
    if (
      member &&
      typeof member === 'object' &&
      (member as Record<string, unknown>).kind === 'moved' &&
      typeof (member as Record<string, unknown>).of === 'string'
    ) {
      out.add((member as Record<string, unknown>).of as string);
    }
  }

  return out;
};

const isMovedStandingInsert = (
  entry: Record<string, unknown>,
  movedStandingOf: ReadonlySet<string>
): boolean =>
  entry.kind === 'insert' &&
  typeof entry.change === 'string' &&
  typeof entry.at === 'number' &&
  movedStandingOf.has(JSON.stringify([entry.change, entry.at]));

export const iterActiveAuthoredMembers = (
  authored: unknown,
  options?: Readonly<{
    excludeKinds?: ReadonlySet<string>;
    skipMovedInserts?: boolean;
  }>
): ReadonlyArray<Record<string, unknown>> => {
  if (!Array.isArray(authored)) return [];
  const excludeKinds = options?.excludeKinds;
  const skipMovedInserts =
    options?.skipMovedInserts ?? Boolean(excludeKinds?.has('moved'));
  const movedStandingOf = skipMovedInserts
    ? movedStandingOfMarks(authored)
    : null;
  const out: Array<Record<string, unknown>> = [];

  for (const member of authored) {
    if (!member || typeof member !== 'object' || Array.isArray(member)) {
      continue;
    }
    const entry = member as Record<string, unknown>;

    if (
      excludeKinds &&
      typeof entry.kind === 'string' &&
      excludeKinds.has(entry.kind)
    ) {
      continue;
    }
    if (movedStandingOf && isMovedStandingInsert(entry, movedStandingOf)) {
      continue;
    }
    out.push(entry);
  }

  return out;
};

export const walkOverEntries = (
  over: unknown,
  visit: (entry: Record<string, unknown>) => boolean | void
): boolean => {
  if (!Array.isArray(over)) return true;

  for (const item of over) {
    if (Array.isArray(item)) {
      if (!walkOverEntries(item, visit)) return false;
      continue;
    }
    if (
      item &&
      typeof item === 'object' &&
      visit(item as Record<string, unknown>) === false
    ) {
      return false;
    }
  }

  return true;
};

export const extractRecordNode = (entry: unknown): Descendant | undefined => {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return undefined;
  }
  const { node } = entry as Record<string, unknown>;

  return node && typeof node === 'object' && !Array.isArray(node)
    ? (node as Descendant)
    : undefined;
};

export const forEachReserveRecordNode = (
  records: EditorDocumentRecords | undefined,
  visit: (node: Descendant) => boolean | void
): boolean => {
  const reserveRecords = records?.['authored-reserves'];

  if (!reserveRecords || typeof reserveRecords !== 'object') return true;

  for (const entry of Object.values(reserveRecords)) {
    const node = extractRecordNode(entry);

    if (node && visit(node) === false) return false;
  }

  return true;
};

export const coalesceMappedBodySpans = (
  bodySpans: readonly DocxRawBodySpan[],
  resolveBlockRange: (
    blockIdx: number
  ) => Readonly<{ end: number; start: number }> | undefined
): readonly DocxRawBodySpan[] => {
  const mapped: DocxRawBodySpan[] = [];
  let cursor = 0;

  for (const span of bodySpans) {
    let blockStart: number;
    let blockEnd: number;

    if (span.blockStart < span.blockEnd) {
      let minStart = Number.POSITIVE_INFINITY;
      let maxEnd = -1;

      for (let idx = span.blockStart; idx < span.blockEnd; idx += 1) {
        const range = resolveBlockRange(idx);

        if (!range) continue;
        if (range.start < minStart) minStart = range.start;
        if (range.end > maxEnd) maxEnd = range.end;
      }
      if (maxEnd < 0) {
        blockStart = cursor;
        blockEnd = cursor;
      } else {
        blockStart = minStart;
        blockEnd = maxEnd;
        cursor = maxEnd;
      }
    } else {
      blockStart = cursor;
      blockEnd = cursor;
    }

    const prev = mapped.at(-1);

    if (
      prev &&
      blockStart < blockEnd &&
      prev.blockStart < prev.blockEnd &&
      blockStart < prev.blockEnd
    ) {
      mapped[mapped.length - 1] = Object.freeze({
        blockEnd: Math.max(prev.blockEnd, blockEnd),
        blockStart: Math.min(prev.blockStart, blockStart),
        xmlEnd: span.xmlEnd,
        xmlStart: prev.xmlStart,
      });
    } else {
      mapped.push(
        Object.freeze({
          blockEnd,
          blockStart,
          xmlEnd: span.xmlEnd,
          xmlStart: span.xmlStart,
        })
      );
    }
  }

  return Object.freeze(mapped);
};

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
