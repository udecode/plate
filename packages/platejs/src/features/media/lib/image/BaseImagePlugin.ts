import {
  isUrl,
  type Descendant,
  definePlugin,
  type DefinitionOf,
  type ElementOf,
  NodeApi,
  PLUGINS,
  property,
  schema,
  TextApi,
} from '../../../../core';
import { domCommands } from '../../../../dom/plite-dom.internal';
import { imageLink } from '../../../../internal/plugin/imageLink';
import { getMarkdownParagraphType } from '../../../../internal/plugin/markdownParagraph';
import { isScriptUrl, isStoredUrl } from '../../../../internal/utils/urlPolicy';
import { isPlainTextPasteTarget } from '../../../../lib/plugins/dom/isPlainTextPasteTarget.internal';
import {
  defineMediaPlugin,
  mediaElementProperties,
  type MediaPluginState,
} from '../BaseMediaPlugin';
import { readHtmlMediaWidth, writeHtmlMediaWidth } from '../mediaHtml.internal';

export type ImagePluginState = {
  /** Disable url embed on insert data. */
  disableEmbedInsert: boolean;
} & MediaPluginState;

const initialState: ImagePluginState = {
  disableEmbedInsert: false,
  isUrl: null,
  transformUrl: null,
};

const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const readPositiveNumber = (value: null | string) => {
  if (value === null) return undefined;

  const parsed = Number(value);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const readPositiveSafeInteger = (value: null | string) => {
  const parsed = readPositiveNumber(value);

  return isPositiveSafeInteger(parsed) ? parsed : undefined;
};

const readImageSize = (
  image: HTMLElement,
  preserve: (
    element: globalThis.Element,
    ...attributes: readonly string[]
  ) => void
) => {
  const naturalHeight = readPositiveSafeInteger(
    image.getAttribute('data-editor-html-natural-height')
  );
  const naturalWidth = readPositiveSafeInteger(
    image.getAttribute('data-editor-html-natural-width')
  );

  if (naturalHeight !== undefined) {
    preserve(image, 'data-editor-html-natural-height');
  }
  if (naturalWidth !== undefined) {
    preserve(image, 'data-editor-html-natural-width');
  }
  const width =
    readHtmlMediaWidth(image.style.width) ??
    (naturalWidth === undefined
      ? readPositiveNumber(image.getAttribute('width'))
      : undefined);

  return {
    ...(naturalHeight === undefined ? {} : { naturalHeight }),
    ...(naturalWidth === undefined ? {} : { naturalWidth }),
    ...(width === undefined ? {} : { width }),
  };
};

const readImageText = (image: HTMLElement) => {
  const alt = image.getAttribute('alt');
  const title = image.getAttribute('title');

  return {
    ...(alt === null ? {} : { alt }),
    ...(title === null ? {} : { title }),
  };
};

// `<img>` names the intrinsic height `height` and the source `src`.
const markdownImageAttributes = {
  naturalHeight: 'height',
  url: 'src',
} as const;

/**
 * An `<img>` whose `src` is unusable, such as an unsafe one, is removed; its
 * caption, or else its alt text, stays as a paragraph.
 */
/**
 * An image whose `src` cannot load keeps its caption, or else its alt text, as
 * a paragraph. Markdown already reported a script `src` as a lossless removal;
 * any other source loses a visible image.
 */
const markdownImageFallback = (
  { alt, src }: Readonly<{ alt: unknown; src: string }>,
  captionChildren: readonly Descendant[],
  paragraphType: string,
  report: (
    diagnostic: Readonly<{
      action: 'unwrapped';
      message: string;
      nodeType: string;
    }>
  ) => void,
  nodeType: 'figure' | 'img'
): Descendant[] => {
  if (!isScriptUrl(src)) {
    report({
      action: 'unwrapped',
      message:
        '<img> has an invalid "src" value; the image was removed and its caption or alt text kept.',
      nodeType,
    });
  }
  const children = captionChildren.some(
    (child) => !TextApi.isText(child) || child.text !== ''
  )
    ? [...captionChildren]
    : typeof alt === 'string' && alt !== ''
      ? [{ text: alt }]
      : undefined;

  return children ? [{ children, type: paragraphType }] : [];
};

/** Enables support for images. */
export const BaseImagePlugin = definePlugin(PLUGINS.image, {
  initialState,
  schema: {
    element: schema.element.textBlock({
      object: true,
      properties: {
        url: property.string({
          required: true,
          validate: isStoredUrl('image'),
          validationVersion: 1,
        }),
        ...mediaElementProperties,
        alt: property.string(),
        naturalHeight: property.number({
          validate: isPositiveSafeInteger,
          validationVersion: 1,
        }),
        naturalWidth: property.number({
          validate: isPositiveSafeInteger,
          validationVersion: 1,
        }),
        title: property.string(),
      },
    }),
  },
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        encode: ({ encodeInlines, node }) => {
          if (typeof node.url !== 'string' || node.url.length === 0) {
            return null;
          }
          const widthPx =
            typeof node.width === 'number' &&
            Number.isFinite(node.width) &&
            node.width > 0
              ? node.width
              : typeof node.width === 'string' &&
                  /^\d+(?:\.\d+)?px$/i.test(node.width.trim())
                ? Number.parseFloat(node.width)
                : node.naturalWidth;
          const heightPx =
            widthPx !== undefined && node.naturalWidth && node.naturalHeight
              ? Math.round((widthPx / node.naturalWidth) * node.naturalHeight)
              : node.naturalHeight;
          const caption =
            NodeApi.string(node).length > 0 ? encodeInlines() : undefined;

          return {
            ...(node.alt ? { alt: node.alt } : {}),
            ...(caption ? { caption } : {}),
            ...(heightPx === undefined ? {} : { heightPx }),
            kind: 'blockImage',
            url: node.url,
            ...(widthPx === undefined ? {} : { widthPx }),
          };
        },
      },
      plainText: {
        encode: ({ children, node }) => {
          const label = children || node.alt || node.title || node.url;

          return label === node.url ? node.url : `${label} (${node.url})`;
        },
      },
      html: [
        {
          decode: ({ element, preserve }) => {
            const image = element.querySelector<HTMLElement>(':scope > img');

            if (!image) return undefined;

            const url = image.getAttribute('src');

            if (!url) return undefined;

            return {
              ...readImageText(image),
              ...readImageSize(image, preserve),
              url,
            };
          },
          encode: ({ content, node, preserve }) => {
            if (typeof node.url !== 'string' || node.url.length === 0) {
              return null;
            }

            preserve(
              'alt',
              'naturalHeight',
              'naturalWidth',
              'title',
              'url',
              'width'
            );

            return {
              attributes: { class: 'editor-image' },
              children: [
                {
                  attributes: {
                    alt: node.alt,
                    'data-editor-html-natural-height': node.naturalHeight,
                    'data-editor-html-natural-width': node.naturalWidth,
                    height: node.naturalHeight,
                    src: node.url,
                    title: node.title,
                    width: node.naturalWidth,
                  },
                  style: { width: writeHtmlMediaWidth(node.width) },
                  tag: 'img',
                },
                { children: content, tag: 'figcaption' },
              ],
              tag: 'figure',
            };
          },
          match: [{ className: 'editor-image', tag: 'figure' }],
          priority: 20,
        },
        {
          decode: ({ element, preserve }) => {
            if (element.parentElement?.matches('figure.editor-image')) {
              return undefined;
            }

            const url = element.getAttribute('src');

            if (!url) return undefined;

            return {
              ...readImageText(element),
              children: [{ text: '' }],
              ...readImageSize(element, preserve),
              url,
            };
          },
          decodeOnly: true,
          match: [{ tag: 'img' }],
        },
      ],
      markdown: [
        {
          node: 'image',
          decode: ({ node }) => ({
            ...(node.alt === null || node.alt === undefined
              ? {}
              : { alt: node.alt }),
            ...(node.title ? { title: node.title } : {}),
            children: [{ text: '' }],
            type,
            url: node.url,
          }),
        },
        {
          tag: 'img',
          attributes: markdownImageAttributes,
          decode: ({
            caption,
            decode,
            node,
            readTagAttributes,
            refuse,
            registry,
            report,
          }) => {
            const { attributes, properties } = readTagAttributes();
            const captionChildren =
              node.children.length > 0
                ? caption(decode(node.children))
                : [{ text: '' }];

            if (!captionChildren) {
              return refuse(
                'Media captions must contain one Markdown paragraph.'
              );
            }
            if (
              typeof attributes.src === 'string' &&
              typeof properties.url !== 'string'
            ) {
              return markdownImageFallback(
                { alt: properties.alt, src: attributes.src },
                captionChildren,
                getMarkdownParagraphType(registry),
                report,
                'img'
              );
            }

            return {
              ...properties,
              children: captionChildren,
              type,
              url: typeof properties.url === 'string' ? properties.url : '',
            };
          },
          encode: ({
            encodeNodeAttributes,
            encodePhrasing,
            node,
            readPlainInline,
          }) => {
            const { alt, children, title, url } = node;
            const plainCaption = readPlainInline(children);
            const attributes = encodeNodeAttributes();
            // `![alt](src "title")` carries nothing else.
            const needsTag = attributes.some(
              ({ name }) => name !== 'alt' && name !== 'src' && name !== 'title'
            );

            if (plainCaption !== '') {
              const serializedChildren =
                plainCaption === null
                  ? encodePhrasing(children)
                  : [{ type: 'text' as const, value: plainCaption }];

              return {
                attributes: [],
                children: [
                  {
                    attributes,
                    children: [],
                    name: 'img',
                    type: 'mdxJsxFlowElement',
                  },
                  {
                    attributes: [],
                    children: [
                      { children: serializedChildren, type: 'paragraph' },
                    ],
                    name: 'figcaption',
                    type: 'mdxJsxFlowElement',
                  },
                ],
                name: 'figure',
                type: 'mdxJsxFlowElement',
              };
            }

            if (needsTag) {
              return {
                attributes,
                children: [],
                name: 'img',
                type: 'mdxJsxFlowElement',
              };
            }

            return {
              children: [
                {
                  alt: alt ?? '',
                  title,
                  type: 'image',
                  url: typeof url === 'string' ? url : '',
                },
              ],
              type: 'paragraph',
            };
          },
        },
        {
          nestedTags: ['figcaption'],
          tag: 'figure',
          attributes: markdownImageAttributes,
          decode: ({
            caption,
            decode,
            node,
            readTagAttributes,
            refuse,
            registry,
            report,
          }) => {
            const [image, figcaption] = node.children;

            if (
              node.children.length > 2 ||
              image?.type !== 'mdxJsxFlowElement' ||
              image.name !== 'img' ||
              image.children.length > 0 ||
              (figcaption !== undefined &&
                (figcaption.type !== 'mdxJsxFlowElement' ||
                  figcaption.name !== 'figcaption'))
            ) {
              return undefined;
            }

            const captionChildren = figcaption
              ? caption(decode(figcaption.children))
              : [{ text: '' }];

            if (!captionChildren) {
              return refuse(
                'Media captions must contain one Markdown paragraph.'
              );
            }

            const aliasedProps = new Set<string>(
              Object.keys(markdownImageAttributes)
            );
            const aliasByAttribute = new Map<string, string>(
              Object.entries(markdownImageAttributes).map(([prop, attr]) => [
                attr,
                prop,
              ])
            );
            const reportIgnoredWrapperAttributes = (
              target: typeof node,
              decoded: ReturnType<typeof readTagAttributes>
            ) => {
              for (const [key, value] of Object.entries(decoded.attributes)) {
                if (aliasedProps.has(key) && !aliasByAttribute.has(key)) {
                  continue;
                }
                const ownedKey = aliasByAttribute.get(key) ?? key;

                if (
                  key === 'src' &&
                  typeof decoded.properties.url !== 'string' &&
                  !(typeof value === 'string' && isScriptUrl(value))
                ) {
                  report({
                    key: 'src',
                    message: `Markdown attribute "src" on <${target.name}> is not supported and was omitted.`,
                  });
                  continue;
                }
                if (Object.hasOwn(decoded.properties, ownedKey)) {
                  report({
                    key,
                    message: `Markdown attribute "${key}" on <${target.name}> is not supported and was omitted.`,
                  });
                }
              }
            };

            reportIgnoredWrapperAttributes(node, readTagAttributes());
            if (figcaption) {
              reportIgnoredWrapperAttributes(
                figcaption,
                readTagAttributes(figcaption)
              );
            }
            const { attributes, properties } = readTagAttributes(image);
            if (
              typeof attributes.src === 'string' &&
              typeof properties.url !== 'string'
            ) {
              return markdownImageFallback(
                { alt: properties.alt, src: attributes.src },
                captionChildren,
                getMarkdownParagraphType(registry),
                report,
                'figure'
              );
            }

            return {
              ...properties,
              children: captionChildren,
              type,
              url: typeof properties.url === 'string' ? properties.url : '',
            };
          },
        },
      ],
    }),
})
  .extend(
    defineMediaPlugin('image', (options, url) => ({
      url: options.transformUrl?.(url) ?? url,
    }))
  )
  .extend(({ api, editor, schema: { type }, store }) => {
    const embedsUrl = (text: string) => {
      const extension = isUrl(text)
        ? new URL(text).pathname.split('.').pop()?.toLowerCase()
        : undefined;

      return (
        !store.get().disableEmbedInsert &&
        extension !== undefined &&
        imageExtensions.has(extension)
      );
    };

    return {
      commands: ({ around }) => [
        around(domCommands.insertData, ({ input, next, state }) => {
          const text = input.getData('text/plain');

          if (
            !embedsUrl(text) ||
            isPlainTextPasteTarget(state) ||
            editor.api.dom.clipboard.readSlice(input).kind === 'slice'
          ) {
            return next();
          }

          let inserted = false;
          const transaction = state.transaction((tx) => {
            inserted = tx.image.insert({ url: text });
          });

          return inserted ? transaction : next();
        }),
      ],
      contributions: [
        imageLink.of((text) => {
          const properties = embedsUrl(text)
            ? api.normalizeUrl(text)
            : undefined;

          return (
            properties && { ...properties, children: [{ text: '' }], type }
          );
        }),
      ],
    };
  });

export type ImageDefinition = DefinitionOf<typeof BaseImagePlugin>;
export type ImageElement = ElementOf<typeof BaseImagePlugin>;

const imageExtensions = new Set([
  '3dv',
  'ai',
  'amf',
  'art',
  'ase',
  'awg',
  'blp',
  'bmp',
  'bw',
  'cd5',
  'cdr',
  'cgm',
  'cit',
  'cmx',
  'cpt',
  'cr2',
  'cur',
  'cut',
  'dds',
  'dib',
  'djvu',
  'dxf',
  'e2d',
  'ecw',
  'egt',
  'emf',
  'eps',
  'exif',
  'fs',
  'gbr',
  'gif',
  'gpl',
  'grf',
  'hdp',
  'icns',
  'ico',
  'iff',
  'int',
  'inta',
  'jfif',
  'jng',
  'jp2',
  'jpeg',
  'jpg',
  'jps',
  'jxr',
  'lbm',
  'liff',
  'max',
  'miff',
  'mng',
  'msp',
  'nitf',
  'nrrd',
  'odg',
  'ota',
  'pam',
  'pbm',
  'pc1',
  'pc2',
  'pc3',
  'pcf',
  'pct',
  'pcx',
  'pdd',
  'pdn',
  'pgf',
  'pgm',
  'pi1',
  'pi2',
  'pi3',
  'pict',
  'png',
  'pnm',
  'pns',
  'ppm',
  'psb',
  'psd',
  'psp',
  'px',
  'pxm',
  'pxr',
  'qfx',
  'ras',
  'raw',
  'rgb',
  'rgba',
  'rle',
  'sct',
  'sgi',
  'sid',
  'stl',
  'sun',
  'svg',
  'sxd',
  'tga',
  'tif',
  'tiff',
  'v2d',
  'vnd',
  'vrml',
  'vtf',
  'wdp',
  'webp',
  'wmf',
  'x3d',
  'xar',
  'xbm',
  'xcf',
  'xpm',
]);
