import { getPlainText } from '../../core';
import { decideInterchangeUrl as decideUrl } from '../../interchange/url-policy';
import type {
  DocxBlock,
  DocxDecodeContext,
  DocxEncodeContext,
  DocxMarkDecodeContext,
  DocxMarkEncodeContext,
} from './docxMappingTypes.internal';
import {
  type BooleanDocxMarkKey,
  createBooleanMarkMapping,
  createStringMarkMapping,
  isNonBlankString,
  isPositiveFiniteNumber,
  isPositiveSafeInteger,
  parseFontSizePt,
  type StandardDocxMappingEntry,
  type StringDocxMarkKey,
} from './standardDocxMappingHelpers.internal';

const BOOLEAN_MARK_KEYS = new Set<string>([
  'bold',
  'code',
  'highlight',
  'italic',
  'kbd',
  'strikethrough',
  'underline',
]);
const STRING_MARK_KEYS = new Set<string>(['backgroundColor', 'color']);
const MEDIA_LINK_PLUGINS = new Set(['audio', 'file', 'mediaEmbed', 'video']);

const STATIC_INLINE_MAPPINGS: Readonly<
  Record<string, readonly StandardDocxMappingEntry[]>
> = {
  board: [{ encode: () => null }],
  date: [
    {
      encode: ({ node }: DocxEncodeContext) => ({
        kind: 'text',
        text: typeof node.value === 'string' ? node.value : '',
      }),
    },
  ],
  fontFamily: [
    {
      encode: ({ value }: DocxMarkEncodeContext) =>
        isNonBlankString(value) ? { fontFamily: value } : null,
    },
  ],
  fontSize: [
    {
      encode: ({ value }: DocxMarkEncodeContext) => {
        const fontSizePt =
          typeof value === 'string' ? parseFontSizePt(value) : undefined;
        return fontSizePt === undefined ? null : { fontSizePt };
      },
    },
  ],
  reference: [
    {
      encode: ({ node }: DocxEncodeContext) => ({
        kind: 'text',
        text:
          (typeof node.alias === 'string' && node.alias) ||
          (typeof node.label === 'string' && node.label) ||
          (typeof node.ref === 'string' && node.ref) ||
          '',
      }),
    },
  ],
  script: [
    {
      decode: ({ value }: DocxMarkDecodeContext<'script'>) => value,
      encode: ({ value }: DocxMarkEncodeContext) =>
        value === 'sub' || value === 'sup' ? { script: value } : null,
      mark: 'script',
    },
  ],
  upload: [{ encode: () => null }],
};

const createMediaLinkMapping = (
  pluginName: string
): readonly StandardDocxMappingEntry[] => [
  {
    encode: ({ encodeInlines, node }: DocxEncodeContext) => {
      const destination =
        (typeof node.sourceUrl === 'string' && node.sourceUrl) ||
        (typeof node.url === 'string' && node.url) ||
        '';
      if (!destination) return null;
      const label =
        pluginName === 'file' && typeof node.name === 'string' && node.name
          ? node.name
          : destination;
      const linkParagraph: DocxBlock = {
        children: [
          {
            children: [{ kind: 'text', text: label }],
            kind: 'link',
            url: destination,
          },
        ],
        kind: 'paragraph',
      };
      return getPlainText(node.children).length > 0
        ? [linkParagraph, { children: encodeInlines(), kind: 'paragraph' }]
        : linkParagraph;
    },
  },
];

export const getStandardInlineDocxMappings = (
  pluginName: string,
  elementType: string | null
): readonly StandardDocxMappingEntry[] | undefined => {
  if (BOOLEAN_MARK_KEYS.has(pluginName)) {
    return createBooleanMarkMapping(pluginName as BooleanDocxMarkKey);
  }
  if (STRING_MARK_KEYS.has(pluginName)) {
    return createStringMarkMapping(pluginName as StringDocxMarkKey);
  }
  if (Object.hasOwn(STATIC_INLINE_MAPPINGS, pluginName)) {
    return STATIC_INLINE_MAPPINGS[pluginName];
  }
  if (MEDIA_LINK_PLUGINS.has(pluginName)) {
    return createMediaLinkMapping(pluginName);
  }

  const type = elementType ?? pluginName;
  switch (pluginName) {
    case 'link': {
      return [
        {
          decode: ({
            decodeInlines,
            node,
            pluginState,
            report,
          }: DocxDecodeContext<'link'>) => {
            const children = decodeInlines(node.children);
            if (!node.url) return children;
            const allowedSchemes = Array.isArray(pluginState.allowedSchemes)
              ? (pluginState.allowedSchemes as readonly string[])
              : undefined;
            const decision = decideUrl('navigation', node.url, {
              ...(allowedSchemes ? { allowedSchemes } : {}),
            });
            if (!decision.ok) {
              report({
                action: 'unwrapped',
                code: 'property-dropped',
                feature: 'href',
                impact: 'lossy',
                message: `Refused unsafe DOCX link URL "${node.url}".`,
              });
              return children;
            }
            return { children, type, url: decision.url };
          },
          encode: ({ encodeInlines, node }: DocxEncodeContext) =>
            typeof node.url === 'string' && node.url
              ? { children: encodeInlines(), kind: 'link', url: node.url }
              : { children: encodeInlines(), kind: 'inlineGroup' },
          node: 'link',
        },
      ];
    }
    case 'footnote':
    case 'footnoteReference': {
      return [
        {
          decode: ({ node }: DocxDecodeContext<'footnoteReference'>) => ({
            children: [{ text: '' }],
            ref: node.ref,
            type: elementType ?? 'footnoteReference',
          }),
          encode: ({ node }: DocxEncodeContext) => ({
            kind: 'footnoteReference',
            ref:
              typeof node.ref === 'string' && node.ref.length > 0
                ? node.ref
                : typeof node.footnoteId === 'string'
                  ? node.footnoteId
                  : '',
          }),
          node: 'footnoteReference',
        },
      ];
    }
    case 'mention': {
      return [
        {
          decode: ({ node }: DocxDecodeContext<'mention'>) =>
            node.kind === 'mention' && isNonBlankString(node.ref)
              ? {
                  children: [{ text: '' }],
                  ...(isNonBlankString(node.label)
                    ? { label: node.label }
                    : {}),
                  ref: node.ref,
                  type,
                }
              : undefined,
          encode: ({ node }: DocxEncodeContext) => {
            const label = isNonBlankString(node.label)
              ? node.label
              : isNonBlankString(node.value)
                ? node.value
                : undefined;
            return {
              kind: 'mention',
              ...(label ? { label } : {}),
              ref: typeof node.ref === 'string' ? node.ref : '',
            };
          },
          node: 'mention',
        },
      ];
    }
    case 'image': {
      return [
        {
          decode: ({ node }: DocxDecodeContext<'blockImage'>) => {
            const heightPx = isPositiveSafeInteger(node.heightPx)
              ? node.heightPx
              : undefined;
            const widthPx = isPositiveSafeInteger(node.widthPx)
              ? node.widthPx
              : undefined;
            return {
              ...(node.alt ? { alt: node.alt } : {}),
              children: [{ text: '' }],
              ...(heightPx === undefined ? {} : { naturalHeight: heightPx }),
              ...(widthPx === undefined
                ? {}
                : { naturalWidth: widthPx, width: widthPx }),
              type,
              url: node.url,
            };
          },
          encode: ({ encodeInlines, node }: DocxEncodeContext) => {
            const parsedWidthPx =
              typeof node.width === 'string' &&
              /^\d+(?:\.\d+)?px$/i.test(node.width.trim())
                ? Number.parseFloat(node.width)
                : undefined;
            const naturalWidth = isPositiveFiniteNumber(node.naturalWidth)
              ? node.naturalWidth
              : undefined;
            const naturalHeight = isPositiveFiniteNumber(node.naturalHeight)
              ? node.naturalHeight
              : undefined;
            const widthPx = isPositiveFiniteNumber(node.width)
              ? node.width
              : parsedWidthPx !== undefined && parsedWidthPx > 0
                ? parsedWidthPx
                : naturalWidth;
            const heightPx =
              widthPx !== undefined && naturalWidth && naturalHeight
                ? Math.max(
                    1,
                    Math.round((widthPx / naturalWidth) * naturalHeight)
                  )
                : naturalHeight;
            return {
              ...(typeof node.alt === 'string' && node.alt
                ? { alt: node.alt }
                : {}),
              ...(getPlainText(node.children).length > 0
                ? { caption: encodeInlines() }
                : {}),
              ...(heightPx === undefined ? {} : { heightPx }),
              kind: 'blockImage',
              url: typeof node.url === 'string' ? node.url : '',
              ...(widthPx === undefined ? {} : { widthPx }),
            };
          },
          node: 'blockImage',
        },
      ];
    }
    default: {
      return undefined;
    }
  }
};
