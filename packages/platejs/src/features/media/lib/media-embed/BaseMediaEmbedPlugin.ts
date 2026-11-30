import {
  type BaseInputRule,
  defineInputRule,
  definePlugin,
  type ElementOf,
  type InsertDataInputRuleReadContext,
  NodeApi,
  PLUGINS,
  property,
  schema,
} from '../../../../core';
import { decideUrl, isStoredUrl } from '../../../../internal/utils/urlPolicy';
import type { MediaPluginState } from '../BaseMediaPlugin';
import { parseMediaEmbedUrl } from '../media/parseMediaEmbedUrl';
import {
  extractMediaEmbedInput,
  holdsOneLink,
  parseExactProviderLink,
} from '../media/parseMediaEmbedUrl.internal';
import {
  readHtmlMediaProvider,
  readHtmlMediaWidth,
  writeHtmlMediaProvider,
  writeHtmlMediaWidth,
} from '../mediaHtml.internal';
import {
  applyBarePasteFollowUp,
  resolveBarePasteMatch,
} from '../mediaPasteRule.internal';
import {
  defineMediaPlugin,
  mediaElementProperties,
} from '../mediaPlugin.internal';

const MEDIA_EMBED_URL_ATTRIBUTE = 'data-editor-html-media-url';
const MEDIA_EMBED_WIDTH_ATTRIBUTE = 'data-editor-html-media-width';

const sanitizeMediaEmbedUrl = (url: string | null | undefined) => {
  const decision = url ? decideUrl('embed', url) : undefined;

  return decision?.ok ? decision.url : undefined;
};

const normalizeMediaEmbedWidth = (
  element: HTMLElement,
  width: string | null
) => {
  if (!width) return undefined;
  const { style } = element.ownerDocument.createElement('div');

  style.width = width;

  return style.width || undefined;
};

/** Plugin state for {@link BaseMediaEmbedPlugin}. */
export type MediaEmbedPluginState = MediaPluginState & {
  transformUrl: (url: string) => string;
};

const initialState: MediaEmbedPluginState = {
  isUrl: null,
  transformUrl: extractMediaEmbedInput,
};

/**
 * Embeds third-party media. Links to YouTube, Vimeo, Dailymotion, Youku, and
 * Coub videos are stored as each provider's player URL, and X (Twitter) post
 * links as the post URL. Any other URL is stored as `transformUrl` returns it;
 * the default extracts `src` from a pasted `<iframe>` snippet or allowlisted
 * X/Twitter embed markup.
 */
export const BaseMediaEmbedPlugin = definePlugin(PLUGINS.mediaEmbed, {
  schema: {
    element: schema.element.textBlock({
      object: true,
      properties: {
        url: property.string({
          required: true,
          validate: isStoredUrl('embed'),
          validationVersion: 1,
        }),
        ...mediaElementProperties,
        provider: property.string(),
        sourceUrl: property.string({
          validate: isStoredUrl('navigation'),
          validationVersion: 1,
        }),
      },
    }),
  },
  initialState,

  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      plainText: {
        encode: ({ children, node }) => {
          const destination = node.sourceUrl || node.url;
          const caption = children.trim();

          if (!destination) return caption;

          return caption && caption !== destination
            ? `${caption} (${destination})`
            : destination;
        },
      },
      docx: {
        encode: ({ encodeInlines, node }) => {
          const destination = node.sourceUrl || node.url;

          if (!destination) return null;
          const linkParagraph = {
            children: [
              {
                children: [{ kind: 'text' as const, text: destination }],
                kind: 'link' as const,
                url: destination,
              },
            ],
            kind: 'paragraph' as const,
          };

          return NodeApi.string(node).length > 0
            ? [
                linkParagraph,
                { children: encodeInlines(), kind: 'paragraph' as const },
              ]
            : linkParagraph;
        },
      },
      html: [
        {
          decode: ({ element, preserve, report }) => {
            const iframe =
              element.querySelector<HTMLElement>(':scope > iframe');
            const dataUrl = element.getAttribute(MEDIA_EMBED_URL_ATTRIBUTE);
            const url =
              sanitizeMediaEmbedUrl(iframe?.getAttribute('src')) ??
              sanitizeMediaEmbedUrl(dataUrl);

            if (!url) {
              // HTML safety reports an unsafe iframe `src`; this attribute is
              // the embed's own.
              if (dataUrl) {
                report({
                  action: 'dropped',
                  kind: 'element',
                  message: `HTML media embed URL "${dataUrl}" cannot be embedded; the embed was removed.`,
                });
              }

              return undefined;
            }

            const width = readHtmlMediaWidth(
              iframe?.style.width ||
                normalizeMediaEmbedWidth(
                  element,
                  element.getAttribute(MEDIA_EMBED_WIDTH_ATTRIBUTE)
                )
            );

            // The embedded frame and these attributes carry the same values.
            preserve(MEDIA_EMBED_URL_ATTRIBUTE);
            if (width !== undefined) preserve(MEDIA_EMBED_WIDTH_ATTRIBUTE);

            return {
              ...readHtmlMediaProvider(element, { preserve, report }),
              ...(width === undefined ? {} : { width }),
              url,
            };
          },
          encode: ({ content, node, preserve }) => {
            const url =
              typeof node.url === 'string'
                ? sanitizeMediaEmbedUrl(node.url)
                : undefined;
            const width = writeHtmlMediaWidth(node.width);

            if (!url) {
              return null;
            }

            preserve('provider', 'sourceUrl', 'url', 'width');

            return {
              attributes: {
                class: 'editor-media-embed',
                [MEDIA_EMBED_URL_ATTRIBUTE]: url,
                [MEDIA_EMBED_WIDTH_ATTRIBUTE]: width,
                ...writeHtmlMediaProvider(node),
              },
              children: [
                {
                  attributes: {
                    allowfullscreen: true,
                    referrerpolicy: 'strict-origin-when-cross-origin',
                    // Providers play only with scripts and their own origin.
                    sandbox:
                      'allow-scripts allow-same-origin allow-presentation',
                    src: url,
                    title: 'Embedded media',
                  },
                  children: [],
                  style: { width },
                  tag: 'iframe',
                },
                { children: content, tag: 'figcaption' },
              ],
              tag: 'figure',
            };
          },
          match: [{ className: 'editor-media-embed', tag: 'figure' }],
          priority: 10,
        },
        {
          decode: ({ element }) => {
            if (element.parentElement?.matches('figure.editor-media-embed')) {
              return undefined;
            }

            const url = element.getAttribute('src');

            if (!url) return undefined;

            const width = readHtmlMediaWidth(element.style.width);

            return {
              children: [{ text: '' }],
              ...(width === undefined ? {} : { width }),
              url,
            };
          },
          decodeOnly: true,
          match: [{ tag: 'iframe' }],
        },
      ],
      markdown: { tag: type, attributes: { url: 'src' } },
    }),
}).extend(
  defineMediaPlugin('embed', (options, url) => {
    const transformedUrl = options.transformUrl?.(url) ?? url;
    const normalized = parseMediaEmbedUrl(transformedUrl);

    return {
      ...(normalized?.provider === undefined
        ? {}
        : { provider: normalized.provider }),
      ...(normalized?.sourceUrl === undefined
        ? {}
        : { sourceUrl: normalized.sourceUrl }),
      url: normalized?.url ?? transformedUrl,
    };
  })
);

const readPastedProviderLink = (text: string) => {
  const url = text.replace(/^[ \t]+|[ \t]+$/g, '');

  return url && holdsOneLink(url) ? parseExactProviderLink(url) : undefined;
};

/** Input rules that turn a pasted provider link into a media embed. */
export const MediaEmbedRules = {
  /**
   * A provider link pasted alone on an empty paragraph becomes a media embed
   * above that paragraph, as its own undo step after the paste. The paragraph
   * stays, empty.
   */
  autoEmbed: ({
    variant: _,
    ...options
  }: { variant: 'paste' } & BaseInputRule<InsertDataInputRuleReadContext>) =>
    defineInputRule(BaseMediaEmbedPlugin, {
      ...options,
      target: 'insertData',
      resolve: (context) =>
        resolveBarePasteMatch(context, readPastedProviderLink),
      followUp: ({ tx }, match) =>
        applyBarePasteFollowUp(tx, match, {
          insert: (link, before) =>
            tx.mediaEmbed.insert({ url: link.url }, { before, select: false }),
          matches: (initial, committed) =>
            initial.provider === committed.provider &&
            initial.id === committed.id &&
            initial.embedUrl === committed.embedUrl,
          readCandidate: readPastedProviderLink,
        }),
    }),
};

/** Media embed element shape derived from {@link BaseMediaEmbedPlugin}. */
export type MediaEmbedElement = ElementOf<typeof BaseMediaEmbedPlugin>;
