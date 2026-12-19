import { ElementApi, TextApi, type Descendant } from '../../../core';
import { parseCssColorToHex } from '../../internal/colors';
import {
  dequal,
  type EditorStateSchemaApi,
} from '../../internal/plateAdapter.internal';
import type { ElementDecoderEntry } from './verifyRestoredReview';

type ReviewNormalizeContext = Readonly<{
  defaultBlockType: string;
  editorSchema: EditorStateSchemaApi;
  generated: Readonly<{
    element: ReadonlySet<string>;
    text: ReadonlySet<string>;
  }>;
  imageDecoders: readonly ElementDecoderEntry[];
}>;

export const createReviewTreeNormalizer = ({
  defaultBlockType,
  editorSchema,
  generated,
  imageDecoders,
}: ReviewNormalizeContext) => {
  const canonicalizeValue = (value: unknown): unknown => {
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
  const normalizeLatex = (value: string): string =>
    value.replaceAll(/\s+/g, '').replaceAll(/\{([A-Za-z0-9])\}/g, '$1');
  const INLINE_IGNORED_KEYS = new Set(['authored', 'children', 'id', 'type']);
  const inlinePropsOf = (record: Record<string, unknown>): string => {
    const payload: Record<string, unknown> = {};

    for (const key of Object.keys(record).sort()) {
      if (INLINE_IGNORED_KEYS.has(key) || generated.element.has(key)) {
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
  const canonicalColor = (value: unknown): string => {
    if (typeof value !== 'string') return '';
    const trimmed = value.trim();

    if (trimmed.length === 0) return '';

    return parseCssColorToHex(trimmed) ?? trimmed.toLowerCase();
  };

  type TextMarksSig = Readonly<{
    color: string;
    fill: string;
    highlight: boolean;
    other: string;
  }>;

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
  const isLightHighlightHex = (hex: string): boolean => {
    if (hex.length !== 6 || hex === 'FFFFFF') return false;
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);

    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 128;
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

  type InlineToken =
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

  const collectInlines = (
    nodes: readonly Descendant[],
    out: InlineToken[] = []
  ): InlineToken[] => {
    for (const node of nodes) {
      if (TextApi.isText(node)) {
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
  const canonicalAlign = (value: unknown): string => {
    if (typeof value !== 'string') return '';
    if (value === 'end' || value === 'right') return 'right';
    if (value === 'center' || value === 'justify') return value;

    return '';
  };
  const defaultListStyleForType = (
    listType: string | undefined
  ): string | undefined => {
    if (listType === 'numbered') return 'decimal';
    if (listType === 'bulleted') return 'disc';

    return undefined;
  };
  const canonicalListStyle = (
    listType: string | undefined,
    listStyle: unknown,
    listLevels: unknown,
    indent: number
  ): string | undefined => {
    if (typeof listStyle === 'string' && listStyle.length > 0) {
      return listStyle;
    }
    if (
      listType &&
      listLevels &&
      typeof listLevels === 'object' &&
      !Array.isArray(listLevels)
    ) {
      const depthKey = String(Math.max(1, indent));
      const levelEntry = (listLevels as Record<string, unknown>)[depthKey];

      if (
        levelEntry &&
        typeof levelEntry === 'object' &&
        !Array.isArray(levelEntry)
      ) {
        const levelStyle = (levelEntry as Record<string, unknown>).style;

        if (typeof levelStyle === 'string' && levelStyle.length > 0) {
          return levelStyle;
        }
      }
    }

    return defaultListStyleForType(listType);
  };
  type NormalizedListLevelEntry = Readonly<{
    extra: string | undefined;
    label: string | undefined;
    restartAfter: number | undefined;
    start: number | undefined;
    style: string | undefined;
  }>;
  const parseListLevels = (
    value: unknown
  ): Readonly<{
    levels: Readonly<Record<string, NormalizedListLevelEntry>> | undefined;
    raw: string | undefined;
  }> => {
    if (value === undefined) {
      return { levels: undefined, raw: undefined };
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {
        levels: undefined,
        raw: JSON.stringify(canonicalizeValue(value)),
      };
    }
    const levels: Record<string, NormalizedListLevelEntry> = {};

    for (const key of Object.keys(value).sort()) {
      const entry = (value as Record<string, unknown>)[key];

      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return {
          levels: undefined,
          raw: JSON.stringify(canonicalizeValue(value)),
        };
      }
      const rec = entry as Record<string, unknown>;
      const extraRecord: Record<string, unknown> = {};
      let label: string | undefined;
      let restartAfter: number | undefined;
      let start: number | undefined;
      let style: string | undefined;

      for (const prop of Object.keys(rec).sort()) {
        const val = rec[prop];

        if (val === undefined) continue;
        if (prop === 'label' && typeof val === 'string') {
          if (val !== `%${key}.`) label = val;
        } else if (
          prop === 'start' &&
          typeof val === 'number' &&
          Number.isFinite(val)
        ) {
          if (val !== 1) start = val;
        } else if (
          prop === 'restartAfter' &&
          typeof val === 'number' &&
          Number.isFinite(val)
        ) {
          restartAfter = val;
        } else if (
          prop === 'style' &&
          typeof val === 'string' &&
          val.length > 0
        ) {
          style = val;
        } else {
          extraRecord[prop] = canonicalizeValue(val);
        }
      }
      const extra =
        Object.keys(extraRecord).length > 0
          ? JSON.stringify(extraRecord)
          : undefined;

      if (
        label !== undefined ||
        restartAfter !== undefined ||
        start !== undefined ||
        style !== undefined ||
        extra !== undefined
      ) {
        levels[key] = { extra, label, restartAfter, start, style };
      }
    }

    return {
      levels: Object.keys(levels).length > 0 ? levels : undefined,
      raw: undefined,
    };
  };
  const listLevelsMatch = (a: NormalizedBlock, b: NormalizedBlock): boolean => {
    if (a.listLevelsRaw !== b.listLevelsRaw) return false;
    if (a.listLevels === undefined) return true;
    const defaultStyle = defaultListStyleForType(a.listType);
    const depthKey = String(Math.max(1, a.indent));
    const keys = new Set([
      ...Object.keys(a.listLevels),
      ...(b.listLevels ? Object.keys(b.listLevels) : []),
    ]);

    for (const key of keys) {
      const aEntry = a.listLevels[key];
      const bEntry = b.listLevels?.[key];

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
  type TwipScalar = Readonly<{
    num: number | undefined;
    raw: string | undefined;
  }>;
  const parseTwipScalar = (value: unknown): TwipScalar => {
    if (value === undefined) {
      return { num: undefined, raw: undefined };
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return { num: value, raw: undefined };
    }

    return {
      num: undefined,
      raw: JSON.stringify(canonicalizeValue(value)),
    };
  };
  const twipScalarMatch = (a: TwipScalar, b: TwipScalar): boolean => {
    if (a.raw !== b.raw) return false;
    if (a.num === undefined && b.num === undefined) return true;
    if (a.num === undefined || b.num === undefined) return false;

    return Math.abs(a.num - b.num) <= 0.1;
  };
  type NormalizedTabStops = Readonly<{
    raw: string | undefined;
    stops:
      | ReadonlyArray<Readonly<{ alignment: string; positionPx: number }>>
      | undefined;
  }>;
  const parseNormalizedTabStops = (value: unknown): NormalizedTabStops => {
    if (value === undefined) {
      return { raw: undefined, stops: undefined };
    }
    if (!Array.isArray(value)) {
      return {
        raw: JSON.stringify(canonicalizeValue(value)),
        stops: undefined,
      };
    }
    const stops: Array<Readonly<{ alignment: string; positionPx: number }>> =
      [];

    for (const item of value) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return {
          raw: JSON.stringify(canonicalizeValue(value)),
          stops: undefined,
        };
      }
      const rec = item as Record<string, unknown>;
      const keys = Object.keys(rec).filter((k) => rec[k] !== undefined);

      if (
        keys.length !== 2 ||
        typeof rec.alignment !== 'string' ||
        typeof rec.positionPx !== 'number' ||
        !Number.isFinite(rec.positionPx)
      ) {
        return {
          raw: JSON.stringify(canonicalizeValue(value)),
          stops: undefined,
        };
      }
      stops.push({
        alignment: rec.alignment,
        positionPx: rec.positionPx,
      });
    }

    return {
      raw: undefined,
      stops: stops.length > 0 ? stops : undefined,
    };
  };
  const tabStopsMatch = (
    a: NormalizedTabStops,
    b: NormalizedTabStops
  ): boolean => {
    if (a.raw !== b.raw) return false;
    const aStops = a.stops;
    const bStops = b.stops;

    if (aStops === undefined && bStops === undefined) return true;
    if (!aStops || !bStops || aStops.length !== bStops.length) {
      return false;
    }

    return aStops.every((stop, idx) => {
      const other = bStops[idx];

      return (
        other !== undefined &&
        stop.alignment === other.alignment &&
        Math.abs(stop.positionPx - other.positionPx) <= 0.1
      );
    });
  };
  const parseColumnWidths = (
    value: unknown
  ): Readonly<{
    nums: readonly number[] | undefined;
    raw: string | undefined;
  }> => {
    if (value === undefined) {
      return { nums: undefined, raw: undefined };
    }
    if (
      Array.isArray(value) &&
      value.every(
        (entry) =>
          typeof entry === 'number' && Number.isFinite(entry) && entry > 0
      )
    ) {
      return { nums: value as number[], raw: undefined };
    }

    return {
      nums: undefined,
      raw: JSON.stringify(canonicalizeValue(value)),
    };
  };
  const columnWidthsMatch = (
    reviewWidths: readonly number[] | undefined,
    wordWidths: readonly number[] | undefined
  ): boolean => {
    if (reviewWidths === undefined) return true;
    if (!wordWidths || reviewWidths.length !== wordWidths.length) {
      return false;
    }

    return reviewWidths.every((w, idx) => Math.abs(w - wordWidths[idx]) <= 3);
  };
  const parsePxNumber = (value: unknown): number | undefined => {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return value;
    }
    if (typeof value === 'string' && /^\d+(?:\.\d+)?px$/i.test(value.trim())) {
      const parsed = Number.parseFloat(value);

      return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
    }

    return undefined;
  };
  const nonPxDimension = (value: unknown): string | undefined => {
    if (value === undefined) return undefined;
    if (parsePxNumber(value) !== undefined) return undefined;

    return JSON.stringify(canonicalizeValue(value));
  };
  const effectiveImageDimensions = (
    record: Record<string, unknown>
  ): Readonly<{
    height: number | undefined;
    rawHeight: string | undefined;
    rawWidth: string | undefined;
    width: number | undefined;
  }> => {
    const rawWidth = nonPxDimension(record.width);
    const rawHeight = nonPxDimension(record.height);
    const naturalWidth = parsePxNumber(record.naturalWidth);
    const naturalHeight = parsePxNumber(record.naturalHeight);
    const width = parsePxNumber(record.width) ?? naturalWidth;
    const explicitHeight = parsePxNumber(record.height);
    const height =
      explicitHeight ??
      (width !== undefined &&
      naturalWidth !== undefined &&
      naturalHeight !== undefined
        ? Math.round((width / naturalWidth) * naturalHeight)
        : naturalHeight);

    return { height, rawHeight, rawWidth, width };
  };
  const imageDimensionsMatch = (
    reviewDim: number | undefined,
    wordDim: number | undefined
  ): boolean => {
    if (reviewDim === undefined) return true;
    if (wordDim === undefined) return false;

    return Math.abs(reviewDim - wordDim) <= 2;
  };

  type NormalizedBlock = Readonly<{
    alt: string | undefined;
    backgroundColor: string;
    checked: boolean | undefined;
    children: readonly NormalizedBlock[];
    colSpan: number;
    columnWidths: readonly number[] | undefined;
    columnWidthsRaw: string | undefined;
    firstLineIndent: TwipScalar;
    ignoreIndent: boolean;
    imageHeight: number | undefined;
    imageRawHeight: string | undefined;
    imageRawWidth: string | undefined;
    imageWidth: number | undefined;
    indent: number;
    indentEnd: TwipScalar;
    indentStart: TwipScalar;
    inlines: readonly InlineToken[];
    isLeaf: boolean;
    latex: string | undefined;
    level: number | undefined;
    lineHeight: number | undefined;
    listLevels: Readonly<Record<string, NormalizedListLevelEntry>> | undefined;
    listLevelsRaw: string | undefined;
    listRestart: number | undefined;
    listStyle: string | undefined;
    listType: string | undefined;
    otherProps: string;
    ref: string | undefined;
    rowSpan: number;
    spaceAfter: TwipScalar;
    spaceBefore: TwipScalar;
    tabStops: NormalizedTabStops;
    textAlign: string;
    type: string;
    url: string | undefined;
  }>;

  const isNormalizedListedNonPlainQuote = (block: NormalizedBlock): boolean => {
    if (block.type !== 'blockquote' || block.listType === undefined) {
      return false;
    }
    const first = block.children[0];

    if (!first) return false;

    return first.type !== defaultBlockType || first.listType !== undefined;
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
  const emptyTwip: TwipScalar = {
    num: undefined,
    raw: undefined,
  };
  const emptyNormalizedBlock: NormalizedBlock = {
    alt: undefined,
    backgroundColor: '',
    checked: undefined,
    children: [],
    colSpan: 1,
    columnWidths: undefined,
    columnWidthsRaw: undefined,
    firstLineIndent: emptyTwip,
    ignoreIndent: false,
    imageHeight: undefined,
    imageRawHeight: undefined,
    imageRawWidth: undefined,
    imageWidth: undefined,
    indent: 0,
    indentEnd: emptyTwip,
    indentStart: emptyTwip,
    inlines: [],
    isLeaf: true,
    latex: undefined,
    level: undefined,
    lineHeight: undefined,
    listLevels: undefined,
    listLevelsRaw: undefined,
    listRestart: undefined,
    listStyle: undefined,
    listType: undefined,
    otherProps: '',
    ref: undefined,
    rowSpan: 1,
    spaceAfter: emptyTwip,
    spaceBefore: emptyTwip,
    tabStops: { raw: undefined, stops: undefined },
    textAlign: '',
    type: defaultBlockType,
    url: undefined,
  };
  const makeNormalizedBlock = (
    fields: Partial<NormalizedBlock>
  ): NormalizedBlock => ({
    ...emptyNormalizedBlock,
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
    const listLevels = parseListLevels(record.listLevels);

    return {
      alt:
        typeof record.alt === 'string' && record.alt.length > 0
          ? record.alt
          : undefined,
      firstLineIndent: parseTwipScalar(record.firstLineIndent),
      ignoreIndent,
      indent,
      indentEnd: parseTwipScalar(record.indentEnd),
      indentStart: parseTwipScalar(record.indentStart),
      listLevels: listLevels.levels,
      listLevelsRaw: listLevels.raw,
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
      spaceAfter: parseTwipScalar(record.spaceAfter),
      spaceBefore: parseTwipScalar(record.spaceBefore),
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
      if (!ElementApi.isElement(node) || editorSchema.isInline(node)) {
        continue;
      }
      const record = node as Record<string, unknown>;
      const isVoid = editorSchema.isVoid(node);
      const isImageBlock = imageDecoders.some(
        (entry) => entry.targetType === node.type
      );
      const listType =
        typeof record.listType === 'string' ? record.listType : undefined;
      const common = sharedBlockFields(
        record,
        node.type,
        listType,
        ignoreQuoteChildIndent
      );

      if (isImageBlock) {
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

      const hasElementChild =
        !isVoid &&
        node.children.some(
          (c) => ElementApi.isElement(c) && !editorSchema.isInline(c)
        );
      const isLeaf = isVoid || !hasElementChild;
      const inlines = isLeaf && !isVoid ? collectInlines(node.children) : [];

      const childBlocks = isLeaf
        ? []
        : normalizeTree(
            node.children,
            ignoreQuoteChildIndent || node.type === 'blockquote'
          );
      const colWidths = parseColumnWidths(record.columnWidths);

      out.push(
        makeNormalizedBlock({
          ...common,
          backgroundColor: canonicalColor(record.backgroundColor),
          checked:
            typeof record.checked === 'boolean' ? record.checked : undefined,
          children: childBlocks,
          colSpan:
            typeof record.colSpan === 'number' && record.colSpan > 1
              ? record.colSpan
              : 1,
          columnWidths: colWidths.nums,
          columnWidthsRaw: colWidths.raw,
          inlines,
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
