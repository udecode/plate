import {
  definePlugin,
  type Descendant,
  type ElementOf,
  NodeApi,
  PLUGINS,
  property,
  schema,
} from '../../../core';
import { decideUrl, isStoredUrl } from '../../../internal/utils/urlPolicy';
import {
  readHtmlMediaProvider,
  readHtmlMediaWidth,
  writeHtmlMediaProvider,
  writeHtmlMediaWidth,
} from './mediaHtml.internal';
import {
  defineMediaPlugin,
  mediaElementProperties,
} from './mediaPlugin.internal';

const readMediaWidth = (media: HTMLElement) => {
  const width = readHtmlMediaWidth(media.style.width);

  return width === undefined ? {} : { width };
};

// Media names its source in `src` or its first `<source>` child.
const readMediaSource = (media: HTMLElement) =>
  media.getAttribute('src') ||
  media.querySelector(':scope > source[src]')?.getAttribute('src') ||
  undefined;

/** Shared URL validation and transform state for media plugins. */
export type MediaPluginState = {
  /** Overrides default URL validation for this media plugin. */
  isUrl: ((text: string) => boolean) | null;

  /** Transforms a URL before validation and storage. */
  transformUrl: ((url: string) => string) | null;
};

/** Construction input shared by scoped media insert commands. */
export type MediaInsertInput = {
  url: string;
  /**
   * Initial caption content compiled into the media element's direct children.
   * This construction-only field is never persisted.
   */
  caption?: string | readonly Descendant[];
  id?: string;
  width?: number | string;
};

/** Construction input for inserting a file element. */
export type FileInsertInput = MediaInsertInput & {
  name?: string;
};

/** Construction input for block media elements that accept text alignment. */
export type AlignedMediaInsertInput = MediaInsertInput & {
  textAlign?: 'center' | 'end' | 'justify' | 'left' | 'right' | 'start';
};

/** Construction input for inserting an image element. */
export type ImageInsertInput = AlignedMediaInsertInput & {
  alt?: string;
  naturalHeight?: number;
  naturalWidth?: number;
  title?: string;
};

/** Construction input for media elements that carry provider metadata. */
export type ProviderMediaInsertInput = AlignedMediaInsertInput & {
  provider?: string;
  sourceUrl?: string;
};

/** Enables support for audio elements with direct editable captions. */
export const BaseAudioPlugin = definePlugin(PLUGINS.audio, {
  initialState: (): MediaPluginState => ({ isUrl: null, transformUrl: null }),
  schema: {
    element: schema.element.textBlock({
      object: true,
      properties: {
        url: property.string({
          required: true,
          validate: isStoredUrl('media'),
          validationVersion: 1,
        }),
        ...mediaElementProperties,
      },
    }),
  },
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        encode: ({ encodeInlines, node }) => {
          if (!node.url) return null;
          const linkParagraph = {
            children: [
              {
                children: [{ kind: 'text' as const, text: node.url }],
                kind: 'link' as const,
                url: node.url,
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
          decode: ({ element }) => {
            const media = element.querySelector<HTMLElement>(':scope > audio');
            const url = media ? readMediaSource(media) : undefined;

            if (!media || !url) return undefined;

            return { ...readMediaWidth(media), url };
          },
          encode: ({ content, node, preserve }) => {
            if (typeof node.url !== 'string' || node.url.length === 0) {
              return null;
            }

            preserve('url', 'width');

            return {
              attributes: { class: 'editor-audio' },
              children: [
                {
                  attributes: { controls: true, src: node.url },
                  children: [],
                  style: { width: writeHtmlMediaWidth(node.width) },
                  tag: 'audio',
                },
                { children: content, tag: 'figcaption' },
              ],
              tag: 'figure',
            };
          },
          match: [{ className: 'editor-audio', tag: 'figure' }],
          priority: 16,
        },
        {
          decode: ({ element }) => {
            if (element.parentElement?.matches('figure.editor-audio')) {
              return undefined;
            }

            const url = readMediaSource(element);

            if (!url) return undefined;

            // Fallback text is for browsers without media support, not a caption.
            return {
              children: [{ text: '' }],
              ...readMediaWidth(element),
              url,
            };
          },
          decodeOnly: true,
          match: [{ tag: 'audio' }],
        },
      ],
      plainText: {
        encode: ({ children, node }) =>
          children && children !== node.url
            ? `${children} (${node.url})`
            : node.url,
      },
      markdown: { tag: type, attributes: { url: 'src' } },
    }),
}).extend(defineMediaPlugin('media'));

/** Audio element shape derived from {@link BaseAudioPlugin}. */
export type AudioElement = ElementOf<typeof BaseAudioPlugin>;

/** Enables support for file attachment elements with direct editable captions. */
export const BaseFilePlugin = definePlugin(PLUGINS.file, {
  initialState: (): MediaPluginState => ({ isUrl: null, transformUrl: null }),
  schema: {
    element: schema.element.textBlock({
      object: true,
      properties: {
        url: property.string({
          required: true,
          validate: isStoredUrl('file'),
          validationVersion: 1,
        }),
        ...mediaElementProperties,
        name: property.string(),
      },
    }),
  },
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        encode: ({ encodeInlines, node }) => {
          if (!node.url) return null;
          const linkParagraph = {
            children: [
              {
                children: [
                  { kind: 'text' as const, text: node.name || node.url },
                ],
                kind: 'link' as const,
                url: node.url,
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
      html: {
        decode: ({ element, preserve, report }) => {
          const rawUrl = element.getAttribute('data-editor-html-file-url');

          if (rawUrl === null) return undefined;
          if (rawUrl !== '' && !decideUrl('file', rawUrl).ok) {
            report({
              action: 'dropped',
              kind: 'element',
              message: `HTML file URL "${rawUrl}" is not allowed; the file element was omitted.`,
            });

            return undefined;
          }

          preserve(
            'data-editor-html-file',
            'data-editor-html-file-name',
            'data-editor-html-file-url',
            'data-editor-html-file-width'
          );

          const name = element.getAttribute('data-editor-html-file-name');
          const rawWidth = element.getAttribute('data-editor-html-file-width');
          let width: number | string | undefined;

          if (rawWidth !== null) {
            let parsed: unknown;

            try {
              parsed = JSON.parse(rawWidth);
            } catch {
              parsed = undefined;
            }
            if (
              (typeof parsed === 'number' && Number.isFinite(parsed)) ||
              typeof parsed === 'string'
            ) {
              width = parsed;
            } else {
              report({
                action: 'dropped',
                kind: 'attribute',
                message: `HTML file width "${rawWidth}" is not a valid file width; it was omitted.`,
              });
            }
          }

          return {
            ...(name !== null ? { name } : {}),
            url: rawUrl,
            ...(width !== undefined ? { width } : {}),
          };
        },
        encode: ({ content, node, preserve }) => {
          preserve('name', 'url', 'width');

          return {
            attributes: {
              'data-editor-html-file': 'true',
              'data-editor-html-file-name': node.name,
              'data-editor-html-file-url': node.url,
              ...(node.width === undefined
                ? {}
                : {
                    'data-editor-html-file-width': JSON.stringify(node.width),
                  }),
            },
            children: [{ children: content, tag: 'figcaption' }],
            tag: 'figure',
          };
        },
        match: [
          { attributes: { 'data-editor-html-file': true }, tag: 'figure' },
        ],
        priority: 14,
      },
      plainText: {
        encode: ({ children, node }) => {
          const label = children || node.name || node.url;

          return label === node.url ? node.url : `${label} (${node.url})`;
        },
      },
      markdown: { tag: type, attributes: { url: 'src' } },
    }),
}).extend(defineMediaPlugin('file'));

/** File element shape derived from {@link BaseFilePlugin}. */
export type FileElement = ElementOf<typeof BaseFilePlugin>;

/** Enables support for video elements with direct editable captions. */
export const BaseVideoPlugin = definePlugin(PLUGINS.video, {
  initialState: (): MediaPluginState => ({ isUrl: null, transformUrl: null }),
  schema: {
    element: schema.element.textBlock({
      object: true,
      properties: {
        url: property.string({
          required: true,
          validate: isStoredUrl('media'),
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
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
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
            const media = element.querySelector<HTMLElement>(':scope > video');
            const url = media ? readMediaSource(media) : undefined;

            if (!media || !url) return undefined;

            return {
              ...readHtmlMediaProvider(element, { preserve, report }),
              ...readMediaWidth(media),
              url,
            };
          },
          encode: ({ content, node, preserve }) => {
            if (typeof node.url !== 'string' || node.url.length === 0) {
              return null;
            }

            preserve('provider', 'sourceUrl', 'url', 'width');

            return {
              attributes: {
                class: 'editor-video',
                ...writeHtmlMediaProvider(node),
              },
              children: [
                {
                  attributes: { controls: true, src: node.url },
                  children: [],
                  style: { width: writeHtmlMediaWidth(node.width) },
                  tag: 'video',
                },
                { children: content, tag: 'figcaption' },
              ],
              tag: 'figure',
            };
          },
          match: [{ className: 'editor-video', tag: 'figure' }],
          priority: 18,
        },
        {
          decode: ({ element }) => {
            if (element.parentElement?.matches('figure.editor-video')) {
              return undefined;
            }

            const url = readMediaSource(element);

            if (!url) return undefined;

            // Fallback text is for browsers without media support, not a caption.
            return {
              children: [{ text: '' }],
              ...readMediaWidth(element),
              url,
            };
          },
          decodeOnly: true,
          match: [{ tag: 'video' }],
        },
      ],
      plainText: {
        encode: ({ children, node }) =>
          children && children !== node.url
            ? `${children} (${node.url})`
            : node.url,
      },
      markdown: { tag: type, attributes: { url: 'src' } },
    }),
}).extend(defineMediaPlugin('media'));

/** Video element shape derived from {@link BaseVideoPlugin}. */
export type VideoElement = ElementOf<typeof BaseVideoPlugin>;
