import { type Descendant, isElementNode } from '../../../core';
import type { EditorStateSchemaApi } from '../../internal/plateAdapter.internal';
import type { ElementDecoderEntry } from './verifyReviewAdmission.internal';
import {
  canonicalListStyle,
  columnWidthsMatch,
  defaultListStyleForType,
  effectiveImageDimensions,
  imageDimensionsMatch,
  type NormalizedListLevelEntry,
  type NormalizedTabStops,
  parseColumnWidths,
  parseListLevels,
  parseNormalizedTabStops,
  parseTwipScalar,
  type RawOrParsed,
  tabStopsMatch,
  type TwipScalar,
  twipScalarMatch,
} from './verifyReviewScalars.internal';
import { canonicalizeValue } from './verifyReviewShared.internal';
import {
  canonicalAlign,
  canonicalColor,
  createInlineTokenCollector,
  type InlineToken,
  inlineTokensMatch,
  normalizeLatex,
} from './verifyReviewTokens.internal';

type ReviewNormalizeContext = Readonly<{
  defaultBlockType: string;
  editorSchema: EditorStateSchemaApi;
  generated: Readonly<{
    element: ReadonlySet<string>;
    text: ReadonlySet<string>;
  }>;
  imageDecoders: readonly ElementDecoderEntry[];
}>;

export const TWIP_BLOCK_KEYS = [
  'firstLineIndent',
  'indentEnd',
  'indentStart',
  'spaceAfter',
  'spaceBefore',
] as const;

const BLOCK_CHECKED_OR_EPHEMERAL_KEYS = new Set([
  'align',
  'alt',
  'authored',
  'backgroundColor',
  'caption',
  'checked',
  'children',
  'colSizes',
  'colSpan',
  'columnWidths',
  'firstLineIndent',
  'height',
  'heightPx',
  'id',
  'indent',
  'indentEnd',
  'indentStart',
  'latex',
  'level',
  'lineHeight',
  'listId',
  'listLevels',
  'listRestart',
  'listStyle',
  'listType',
  'naturalHeight',
  'naturalWidth',
  'ref',
  'rowSpan',
  'size',
  'spaceAfter',
  'spaceBefore',
  'tabStops',
  'textAlign',
  'type',
  'url',
  'width',
  'widthPx',
]);

type NormalizedBlock = Readonly<{
  alt?: string;
  backgroundColor: string;
  checked?: boolean;
  children: readonly NormalizedBlock[];
  colSpan: number;
  columnWidths?: RawOrParsed<readonly number[]>;
  firstLineIndent?: TwipScalar;
  ignoreIndent: boolean;
  imageHeight?: number;
  imageRawHeight?: string;
  imageRawWidth?: string;
  imageWidth?: number;
  indent: number;
  indentEnd?: TwipScalar;
  indentStart?: TwipScalar;
  inlines: readonly InlineToken[];
  isLeaf: boolean;
  latex?: string;
  level?: number;
  lineHeight?: number;
  listLevels?: RawOrParsed<Readonly<Record<string, NormalizedListLevelEntry>>>;
  listRestart?: number;
  listStyle?: string;
  listType?: string;
  otherProps: string;
  ref?: string;
  rowSpan: number;
  spaceAfter?: TwipScalar;
  spaceBefore?: TwipScalar;
  tabStops?: NormalizedTabStops;
  textAlign: string;
  type: string;
  url?: string;
}>;

const listLevelsMatch = (a: NormalizedBlock, b: NormalizedBlock): boolean => {
  if (a.listLevels?.raw !== b.listLevels?.raw) return false;
  const aLevels = a.listLevels?.value;

  if (aLevels === undefined) return true;
  const bLevels = b.listLevels?.value;
  const defaultStyle = defaultListStyleForType(a.listType);
  const depthKey = String(Math.max(1, a.indent));
  const keys = new Set([
    ...Object.keys(aLevels),
    ...(bLevels ? Object.keys(bLevels) : []),
  ]);

  for (const key of keys) {
    const aEntry = aLevels[key];
    const bEntry = bLevels?.[key];

    if (!aEntry) {
      if (!bEntry) continue;
      // ooxmlBuilder pads omitted levels 1..9 with default format/label/start.
      if (
        bEntry.extra !== undefined ||
        bEntry.label !== undefined ||
        bEntry.start !== undefined ||
        bEntry.restartAfter !== undefined ||
        (bEntry.style !== undefined && bEntry.style !== defaultStyle)
      ) {
        return false;
      }
      continue;
    }
    if (
      aEntry.extra !== bEntry?.extra ||
      aEntry.label !== bEntry?.label ||
      aEntry.start !== bEntry?.start ||
      aEntry.restartAfter !== bEntry?.restartAfter
    ) {
      return false;
    }
    const aStyle =
      aEntry.style ??
      (key === depthKey ? a.listStyle : undefined) ??
      defaultStyle;
    const bStyle =
      bEntry?.style ??
      (key === depthKey ? b.listStyle : undefined) ??
      defaultStyle;

    if (aStyle !== bStyle) return false;
  }

  return true;
};

export const createReviewTreeNormalizer = ({
  defaultBlockType,
  editorSchema,
  generated,
  imageDecoders,
}: ReviewNormalizeContext) => {
  const collectInlines = createInlineTokenCollector(
    editorSchema,
    generated.element
  );

  const isNormalizedListedNonPlainQuote = (block: NormalizedBlock): boolean => {
    const first =
      block.type === 'blockquote' && block.listType !== undefined
        ? block.children[0]
        : undefined;

    return Boolean(
      first && (first.type !== defaultBlockType || first.listType !== undefined)
    );
  };

  const otherBlockPropsOf = (record: Record<string, unknown>): string => {
    const payload: Record<string, unknown> = {};

    for (const key of Object.keys(record).sort()) {
      if (
        BLOCK_CHECKED_OR_EPHEMERAL_KEYS.has(key) ||
        generated.element.has(key)
      ) {
        continue;
      }
      const value = record[key];

      if (value !== undefined) {
        payload[key] = canonicalizeValue(value);
      }
    }

    return Object.keys(payload).length > 0 ? JSON.stringify(payload) : '';
  };

  const makeNormalizedBlock = (
    fields: Partial<NormalizedBlock>
  ): NormalizedBlock => ({
    backgroundColor: '',
    children: [],
    colSpan: 1,
    ignoreIndent: false,
    indent: 0,
    inlines: [],
    isLeaf: true,
    otherProps: '',
    rowSpan: 1,
    textAlign: '',
    type: defaultBlockType,
    ...fields,
  });

  const sharedBlockFields = (
    record: Record<string, unknown>,
    nodeType: string,
    listType: string | undefined,
    ignoreIndent: boolean
  ): Partial<NormalizedBlock> => {
    const indent =
      typeof record.indent === 'number' && record.indent > 0
        ? record.indent
        : 0;
    const twips: Partial<Record<(typeof TWIP_BLOCK_KEYS)[number], TwipScalar>> =
      {};

    for (const key of TWIP_BLOCK_KEYS) {
      twips[key] = parseTwipScalar(record[key]);
    }

    return {
      ...twips,
      alt:
        typeof record.alt === 'string' && record.alt.length > 0
          ? record.alt
          : undefined,
      ignoreIndent,
      indent,
      listLevels: parseListLevels(record.listLevels),
      listRestart:
        typeof record.listRestart === 'number' ? record.listRestart : undefined,
      listStyle: canonicalListStyle(
        listType,
        record.listStyle,
        record.listLevels,
        indent
      ),
      listType,
      otherProps: otherBlockPropsOf(record),
      tabStops: parseNormalizedTabStops(record.tabStops),
      textAlign: canonicalAlign(record.textAlign),
      type: nodeType,
      url: typeof record.url === 'string' ? record.url : undefined,
    };
  };

  const normalizeTree = (
    nodes: readonly Descendant[],
    ignoreQuoteChildIndent = false
  ): NormalizedBlock[] => {
    const out: NormalizedBlock[] = [];

    for (const node of nodes) {
      if (!isElementNode(node) || editorSchema.isInline(node)) {
        continue;
      }
      const record = node as Record<string, unknown>;
      const isVoid = editorSchema.isVoid(node);
      const listType =
        typeof record.listType === 'string' ? record.listType : undefined;
      const common = sharedBlockFields(
        record,
        node.type,
        listType,
        ignoreQuoteChildIndent
      );

      if (imageDecoders.some((entry) => entry.targetType === node.type)) {
        const captionInlines = collectInlines(node.children);
        const dims = effectiveImageDimensions(record);

        out.push(
          makeNormalizedBlock({
            ...common,
            imageHeight: dims.height,
            imageRawHeight: dims.rawHeight,
            imageRawWidth: dims.rawWidth,
            imageWidth: dims.width,
          })
        );
        if (captionInlines.length > 0) {
          out.push(
            makeNormalizedBlock({
              ignoreIndent: true,
              inlines: captionInlines,
            })
          );
        }
        continue;
      }

      const isLeaf =
        isVoid ||
        !node.children.some(
          (c) => isElementNode(c) && !editorSchema.isInline(c)
        );

      out.push(
        makeNormalizedBlock({
          ...common,
          backgroundColor: canonicalColor(record.backgroundColor),
          checked:
            typeof record.checked === 'boolean' ? record.checked : undefined,
          children: isLeaf
            ? []
            : normalizeTree(
                node.children,
                ignoreQuoteChildIndent || node.type === 'blockquote'
              ),
          colSpan:
            typeof record.colSpan === 'number' && record.colSpan > 1
              ? record.colSpan
              : 1,
          columnWidths: parseColumnWidths(record.columnWidths),
          inlines: isLeaf && !isVoid ? collectInlines(node.children) : [],
          isLeaf,
          latex:
            typeof record.latex === 'string'
              ? normalizeLatex(record.latex)
              : undefined,
          level: typeof record.level === 'number' ? record.level : undefined,
          lineHeight:
            typeof record.lineHeight === 'number' &&
            Number.isFinite(record.lineHeight)
              ? Math.round(record.lineHeight * 100) / 100
              : undefined,
          ref: typeof record.ref === 'string' ? record.ref : undefined,
          rowSpan:
            typeof record.rowSpan === 'number' && record.rowSpan > 1
              ? record.rowSpan
              : 1,
        })
      );
    }

    return out;
  };

  return {
    columnWidthsMatch,
    defaultBlockType,
    imageDimensionsMatch,
    inlineTokensMatch,
    isNormalizedListedNonPlainQuote,
    listLevelsMatch,
    normalizeTree,
    tabStopsMatch,
    twipScalarMatch,
  };
};

export type ReviewTreeNormalizer = ReturnType<
  typeof createReviewTreeNormalizer
>;
export type ReviewNormalizedBlock = ReturnType<
  ReviewTreeNormalizer['normalizeTree']
>[number];
