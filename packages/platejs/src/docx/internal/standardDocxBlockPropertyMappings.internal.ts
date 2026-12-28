import { isValidBookmarkSlug } from '../../page-chrome';
import type {
  DocxDecodeContext,
  DocxEncodeContext,
  DocxImportBlockProps,
  DocxPropertyDecodeContext,
  DocxPropertyEncodeContext,
} from './docxMappingTypes.internal';
import {
  clampIndentPxToMax,
  clampToIndentMax,
  isAlignment,
  isDurableHeadingId,
  isExactIndentStep,
  isLineHeight,
  isNonZeroIndentPx,
  isParagraphSpacing,
  isParagraphTabStops,
  isPositiveFiniteNumber,
  isPositiveSafeInteger,
  normalizeTabStops,
  resolveOffsetPx,
  type StandardDocxMappingEntry,
} from './standardDocxMappingHelpers.internal';

const isBoolean = (value: unknown): value is boolean =>
  typeof value === 'boolean';
const isTrue = (value: unknown): value is true => value === true;
const isFalse = (value: unknown): value is false => value === false;

const createPropertyMapping = <K extends keyof DocxImportBlockProps>(
  property: string,
  docxKey: K,
  decodeGuard: (value: unknown) => boolean,
  encodeGuard: (value: unknown) => boolean = decodeGuard
): StandardDocxMappingEntry => ({
  decode: ({ props }: DocxPropertyDecodeContext) =>
    decodeGuard(props[docxKey]) ? props[docxKey] : undefined,
  encode: ({ value }: DocxPropertyEncodeContext) =>
    encodeGuard(value) ? { [docxKey]: value } : null,
  property,
});

const LIST_PROPERTY_KEYS = [
  'listType',
  'listStyle',
  'listId',
  'listRestart',
  'listLevels',
  'checked',
] as const;

const buildStaticPropertyMappings = (): Readonly<
  Record<string, readonly StandardDocxMappingEntry[]>
> => ({
  bookmark: [
    createPropertyMapping('bookmark', 'bookmark', isValidBookmarkSlug),
  ],
  details: [
    {
      encode: ({ encodeBlocks }: DocxEncodeContext) => ({
        children: encodeBlocks(),
        kind: 'group',
      }),
    },
  ],
  lineHeight: [
    createPropertyMapping('lineHeight', 'lineHeight', isLineHeight),
    createPropertyMapping('spaceBefore', 'spaceBeforePx', isParagraphSpacing),
    createPropertyMapping('spaceAfter', 'spaceAfterPx', isParagraphSpacing),
  ],
  list: LIST_PROPERTY_KEYS.map((property) => ({
    decode: ({ props }: { props: DocxImportBlockProps }) =>
      props.list?.[property],
    property,
  })),
  lock: [
    {
      dropped: 'Block lock settings are not exported to Word documents.',
      property: 'locked',
    },
  ],
  pageFlow: [
    createPropertyMapping('keepWithNext', 'keepNext', isBoolean),
    createPropertyMapping('keepLinesTogether', 'keepLines', isBoolean),
    createPropertyMapping(
      'pageBreakBefore',
      'pageBreakBefore',
      isBoolean,
      isTrue
    ),
    createPropertyMapping(
      'pageBreakAfter',
      'pageBreakAfter',
      isBoolean,
      isTrue
    ),
    createPropertyMapping('widowControl', 'widowControl', isFalse, isBoolean),
  ],
  textAlign: [createPropertyMapping('textAlign', 'align', isAlignment)],
});

const buildIndentMappings = (): readonly StandardDocxMappingEntry[] => [
  {
    decode: ({ pluginState, props }: DocxPropertyDecodeContext<'indent'>) => {
      if (props.list) {
        return (
          clampToIndentMax(props.list.indent, pluginState.indentMax) ??
          undefined
        );
      }
      if (!isPositiveFiniteNumber(props.indentPx)) return undefined;
      const offsetPx = resolveOffsetPx(pluginState.offset, pluginState.unit);
      if (!isExactIndentStep(props.indentPx, offsetPx)) return undefined;
      return (
        clampToIndentMax(
          Math.round(props.indentPx / offsetPx),
          pluginState.indentMax
        ) ?? undefined
      );
    },
    encode: ({
      node,
      pluginState,
      value,
    }: DocxPropertyEncodeContext<'indent'>) => {
      if (
        !isPositiveSafeInteger(value) ||
        isPositiveFiniteNumber(node.indentStart)
      ) {
        return null;
      }
      const offsetPx = resolveOffsetPx(pluginState.offset, pluginState.unit);
      return offsetPx > 0 ? { indentPx: value * offsetPx } : null;
    },
    property: 'indent',
  },
  {
    decode: ({
      pluginState,
      props,
    }: DocxPropertyDecodeContext<'indentStart'>) => {
      if (props.list || !isPositiveFiniteNumber(props.indentPx)) {
        return undefined;
      }
      const offsetPx = resolveOffsetPx(pluginState.offset, pluginState.unit);
      if (isExactIndentStep(props.indentPx, offsetPx)) return undefined;
      return (
        clampIndentPxToMax(props.indentPx, pluginState.indentMax, offsetPx) ??
        undefined
      );
    },
    encode: ({ value }: DocxPropertyEncodeContext<'indentStart'>) =>
      isPositiveFiniteNumber(value) ? { indentPx: value } : null,
    property: 'indentStart',
  },
  createPropertyMapping('indentEnd', 'indentEndPx', isPositiveFiniteNumber),
  {
    decode: ({ props }: DocxPropertyDecodeContext<'firstLineIndent'>) =>
      !props.list && isNonZeroIndentPx(props.firstLineIndentPx)
        ? props.firstLineIndentPx
        : undefined,
    encode: ({ node, value }: DocxPropertyEncodeContext<'firstLineIndent'>) =>
      !node.listType && isNonZeroIndentPx(value)
        ? { firstLineIndentPx: value }
        : null,
    property: 'firstLineIndent',
  },
  {
    decode: ({ props }: DocxPropertyDecodeContext<'tabStops'>) => {
      const stops = normalizeTabStops(props.tabStops);
      return stops.length > 0 ? stops : undefined;
    },
    encode: ({ value }: DocxPropertyEncodeContext<'tabStops'>) =>
      isParagraphTabStops(value) ? { tabStops: value } : null,
    property: 'tabStops',
  },
];

let cachedStaticPropertyMappings:
  | Readonly<Record<string, readonly StandardDocxMappingEntry[]>>
  | undefined;
let cachedIndentMappings: readonly StandardDocxMappingEntry[] | undefined;

export const getStandardBlockPropertyDocxMappings = (
  pluginName: string,
  elementType: string | null
): readonly StandardDocxMappingEntry[] | undefined => {
  cachedStaticPropertyMappings ??= buildStaticPropertyMappings();
  if (Object.hasOwn(cachedStaticPropertyMappings, pluginName)) {
    return cachedStaticPropertyMappings[pluginName];
  }
  if (pluginName === 'indent') {
    cachedIndentMappings ??= buildIndentMappings();
    return cachedIndentMappings;
  }

  const type = elementType ?? pluginName;
  switch (pluginName) {
    case 'paragraph': {
      return [
        {
          decode: ({
            decodeInlines,
            node,
          }: DocxDecodeContext<'paragraph'>) => ({
            children: decodeInlines(node.children),
            type,
          }),
          encode: ({ encodeInlines }: DocxEncodeContext) => ({
            children: encodeInlines(),
            kind: 'paragraph',
          }),
          node: 'paragraph',
        },
      ];
    }
    case 'heading': {
      return [
        {
          decode: ({ decodeInlines, node }: DocxDecodeContext<'heading'>) => ({
            children: decodeInlines(node.children),
            level: node.level,
            type,
          }),
          encode: ({ encodeInlines, key, node }: DocxEncodeContext) => {
            const bookmark = key();
            const rawLevel = Number(node.level);
            const level = Number.isFinite(rawLevel)
              ? Math.min(6, Math.max(1, Math.floor(rawLevel)))
              : 1;
            return {
              ...(bookmark === undefined ? {} : { bookmark }),
              ...(isDurableHeadingId(node.id)
                ? { bookmarkAliases: [`heading-${node.id}`] }
                : {}),
              children: encodeInlines(),
              kind: 'paragraph',
              style: `Heading${level}`,
            };
          },
          node: 'heading',
        },
      ];
    }
    case 'blockquote': {
      return [
        {
          decode: ({
            decodeBlocks,
            node,
          }: DocxDecodeContext<'blockquote'>) => ({
            children: decodeBlocks(node.children),
            type,
          }),
          encode: ({ encodeBlocks }: DocxEncodeContext) => ({
            children: encodeBlocks(),
            kind: 'blockquote',
          }),
          node: 'blockquote',
        },
      ];
    }
    case 'horizontalRule': {
      return [
        {
          decode: () => ({ children: [{ text: '' }], type }),
          encode: () => ({ kind: 'horizontalRule' }),
          node: 'horizontalRule',
        },
      ];
    }
    case 'page_break': {
      return [
        {
          decode: () => ({ children: [{ text: '' }], type }),
          encode: () => ({ kind: 'pageBreak' }),
          node: 'pageBreak',
        },
      ];
    }
    case 'codeBlock': {
      return [
        {
          decode: ({ decodeInlines, node }: DocxDecodeContext<'codeBlock'>) => {
            const children = decodeInlines(node.children);
            return {
              children: children.length > 0 ? children : [{ text: '' }],
              type,
            };
          },
          encode: ({ encodeInlines, node }: DocxEncodeContext) => ({
            children: encodeInlines(),
            ...(typeof node.language === 'string' && node.language
              ? { codeLanguage: node.language }
              : {}),
            isCodeBlock: true,
            kind: 'paragraph',
          }),
          node: 'codeBlock',
        },
      ];
    }
    case 'detailsSummary': {
      return [
        {
          encode: ({ encodeInlines, key, node }: DocxEncodeContext) => {
            const rawLevel = Number(node.level);
            const level =
              Number.isFinite(rawLevel) && rawLevel >= 1 && rawLevel <= 6
                ? Math.floor(rawLevel)
                : undefined;
            const bookmark = level ? key() : undefined;
            return {
              ...(bookmark === undefined ? {} : { bookmark }),
              children: encodeInlines(),
              kind: 'paragraph',
              ...(level ? { style: `Heading${level}` } : {}),
            };
          },
        },
      ];
    }
    case 'footnoteDefinition': {
      return [
        {
          decode: ({
            decodeBlocks,
            node,
          }: DocxDecodeContext<'footnoteDefinition'>) => ({
            children: decodeBlocks(node.children),
            ref: node.ref,
            type,
          }),
          encode: ({ encodeBlocks, node }: DocxEncodeContext) => ({
            children: encodeBlocks(),
            kind: 'footnoteDefinition',
            ref:
              typeof node.ref === 'string' && node.ref.length > 0
                ? node.ref
                : typeof node.footnoteId === 'string'
                  ? node.footnoteId
                  : '',
          }),
          node: 'footnoteDefinition',
        },
      ];
    }
    default: {
      return undefined;
    }
  }
};
