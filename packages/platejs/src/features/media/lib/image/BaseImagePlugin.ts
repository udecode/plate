import {
  type BaseInputRule,
  defineInputRule,
  isUrl,
  type Descendant,
  definePlugin,
  type ElementOf,
  type InsertDataInputRuleReadContext,
  NodeApi,
  PLUGINS,
  property,
  schema,
  TextApi,
} from '../../../../core';
import { imageLink } from '../../../../internal/plugin/imageLink';
import { getMarkdownParagraphType } from '../../../../internal/plugin/markdownParagraph';
import { isScriptUrl, isStoredUrl } from '../../../../internal/utils/urlPolicy';
import type { MediaPluginState } from '../BaseMediaPlugin';
import { holdsOneLink } from '../media/parseMediaEmbedUrl.internal';
import { readHtmlMediaWidth, writeHtmlMediaWidth } from '../mediaHtml.internal';
import {
  applyBarePasteFollowUp,
  resolveBarePasteMatch,
} from '../mediaPasteRule.internal';
import {
  defineMediaPlugin,
  formatMediaPlainText,
  mediaElementProperties,
} from '../mediaPlugin.internal';

const WEB_IMAGE_EXTENSIONS = new Set([
  'apng',
  'avif',
  'bmp',
  'gif',
  'ico',
  'jfif',
  'jpeg',
  'jpg',
  'png',
  'svg',
  'webp',
]);

const ALLOWED_IMAGE_LINK_PROTOCOLS = new Set(['http:', 'https:']);

/** Floating text-wrap side for an image element. */
export type ImageWrap = 'left' | 'right';

/** Non-destructive crop insets in normalized percentages (`0` to `< 100`). */
export type ImageCrop = {
  bottom: number;
  left: number;
  right: number;
  top: number;
};

/** Focal point coordinates in percentages (`0` to `100`) for responsive crops. */
export type ImageFocus = {
  x: number;
  y: number;
};

const DEFAULT_HTML_WRAP_MARGIN = 12;
const IMAGE_WRAPS = ['left', 'right'] as const;
const HTML_CROP_ATTRIBUTE = 'data-editor-html-crop';
const HTML_FOCUS_ATTRIBUTE = 'data-editor-html-focus';
const HTML_WRAP_ATTRIBUTE = 'data-editor-html-wrap';
const HTML_WRAP_MARGIN_ATTRIBUTE = 'data-editor-html-wrap-margin';
const OBJECT_POSITION_PCT_RE =
  /^([+-]?\d+(?:\.\d+)?)%\s+([+-]?\d+(?:\.\d+)?)%$/i;
const CLIP_PATH_INSET_RE =
  /^inset\(\s*([+-]?\d+(?:\.\d+)?)%?\s+([+-]?\d+(?:\.\d+)?)%?\s+([+-]?\d+(?:\.\d+)?)%?\s+([+-]?\d+(?:\.\d+)?)%?\s*\)$/i;

const initialState: MediaPluginState = {
  isUrl: null,
  transformUrl: null,
};

const isNonNegativeFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

const isImageWrap = (value: unknown): value is ImageWrap =>
  value === 'left' || value === 'right';

const isImageCrop = (value: unknown): value is ImageCrop => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const keys = Object.keys(value);

  if (keys.length !== 4) return false;

  const { bottom, left, right, top } = value as Record<string, unknown>;

  if (
    !isNonNegativeFiniteNumber(top) ||
    !isNonNegativeFiniteNumber(right) ||
    !isNonNegativeFiniteNumber(bottom) ||
    !isNonNegativeFiniteNumber(left)
  ) {
    return false;
  }

  return top + bottom < 100 && left + right < 100;
};

const isPercentCoord = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 100;

const isImageFocus = (value: unknown): value is ImageFocus => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  if (Object.keys(value).length !== 2) return false;

  const { x, y } = value as Record<string, unknown>;

  return isPercentCoord(x) && isPercentCoord(y);
};

const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const readNonNegativeNumber = (value: null | string) => {
  if (value === null) return undefined;

  const trimmed = value.trim();

  if (trimmed.length === 0) return undefined;

  const parsed = Number(trimmed);

  return isNonNegativeFiniteNumber(parsed) ? parsed : undefined;
};

const parseImageCropAttribute = (
  value: null | string
): ImageCrop | undefined => {
  if (value === null) return undefined;

  const parts = value.split(',').map((part) => part.trim());

  if (parts.length !== 4 || parts.some((part) => part.length === 0)) {
    return undefined;
  }

  const [top, right, bottom, left] = parts.map(Number);
  const candidate = { bottom, left, right, top };

  return isImageCrop(candidate) ? candidate : undefined;
};

const parseClipPathCrop = (
  value: string | undefined
): ImageCrop | undefined => {
  if (!value) return undefined;

  const match = CLIP_PATH_INSET_RE.exec(value.trim());

  if (!match) return undefined;

  const candidate = {
    bottom: Number(match[3]),
    left: Number(match[4]),
    right: Number(match[2]),
    top: Number(match[1]),
  };

  return isImageCrop(candidate) ? candidate : undefined;
};

const writeImageCropAttribute = (crop: ImageCrop | undefined) =>
  crop ? `${crop.top},${crop.right},${crop.bottom},${crop.left}` : undefined;

const writeImageCropClipPath = (crop: ImageCrop | undefined) =>
  crop
    ? `inset(${crop.top}% ${crop.right}% ${crop.bottom}% ${crop.left}%)`
    : undefined;

const parseImageFocusAttribute = (
  value: null | string
): ImageFocus | undefined => {
  if (value === null) return undefined;

  const parts = value.split(',').map((part) => part.trim());

  if (parts.length !== 2 || parts.some((part) => part.length === 0)) {
    return undefined;
  }

  const [x, y] = parts.map(Number);
  const candidate = { x, y };

  return isImageFocus(candidate) ? candidate : undefined;
};

const parseObjectPositionFocus = (
  value: string | undefined
): ImageFocus | undefined => {
  if (!value) return undefined;

  const match = OBJECT_POSITION_PCT_RE.exec(value.trim());

  if (!match) return undefined;

  const candidate = { x: Number(match[1]), y: Number(match[2]) };

  return isImageFocus(candidate) ? candidate : undefined;
};

const writeImageFocusAttribute = (focus: ImageFocus | undefined) =>
  focus ? `${focus.x},${focus.y}` : undefined;

const writeImageFocusObjectPosition = (focus: ImageFocus | undefined) =>
  focus ? `${focus.x}% ${focus.y}%` : undefined;

const readPositiveNumber = (value: null | string) => {
  if (value === null) return undefined;

  const parsed = Number(value);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const readPositiveSafeInteger = (value: null | string) => {
  const parsed = readPositiveNumber(value);

  return isPositiveSafeInteger(parsed) ? parsed : undefined;
};

const readWebImageLink = (
  text: string
): { href: string; url: string } | undefined => {
  if (!isUrl(text)) return undefined;

  let parsed: URL;

  try {
    parsed = new URL(text);
  } catch {
    return undefined;
  }

  if (!ALLOWED_IMAGE_LINK_PROTOCOLS.has(parsed.protocol)) return undefined;

  const segment = parsed.pathname.split('/').findLast(Boolean);

  if (!segment) return undefined;

  const dot = segment.lastIndexOf('.');

  if (dot <= 0) return undefined;

  const extension = segment.slice(dot + 1).toLowerCase();

  return WEB_IMAGE_EXTENSIONS.has(extension)
    ? { href: parsed.href, url: text }
    : undefined;
};

const readPastedImageLink = (text: string) => {
  const url = text.replace(/^[ \t]+|[ \t]+$/g, '');

  return url && holdsOneLink(url) ? readWebImageLink(url) : undefined;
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

const readCssFloatWrap = (element: HTMLElement): ImageWrap | undefined => {
  const floatValue = element.style.cssFloat || element.style.float;
  const normalized = floatValue.trim().toLowerCase();

  return isImageWrap(normalized) ? normalized : undefined;
};

const readImageLayout = (
  container: HTMLElement,
  image: HTMLElement,
  preserve: (
    element: globalThis.Element,
    ...attributes: readonly string[]
  ) => void
) => {
  const wrapOwner = container.hasAttribute(HTML_WRAP_ATTRIBUTE)
    ? container
    : image;
  const rawWrap = wrapOwner.getAttribute(HTML_WRAP_ATTRIBUTE);
  const wrapFromAttr = isImageWrap(rawWrap) ? rawWrap : undefined;

  if (wrapFromAttr !== undefined) {
    preserve(wrapOwner, HTML_WRAP_ATTRIBUTE);
  }

  const wrap =
    wrapFromAttr ?? readCssFloatWrap(container) ?? readCssFloatWrap(image);

  const wrapMarginOwner = container.hasAttribute(HTML_WRAP_MARGIN_ATTRIBUTE)
    ? container
    : image;
  const wrapMargin = readNonNegativeNumber(
    wrapMarginOwner.getAttribute(HTML_WRAP_MARGIN_ATTRIBUTE)
  );

  if (wrapMargin !== undefined) {
    preserve(wrapMarginOwner, HTML_WRAP_MARGIN_ATTRIBUTE);
  }

  const cropOwner = image.hasAttribute(HTML_CROP_ATTRIBUTE) ? image : container;
  const cropFromAttr = parseImageCropAttribute(
    cropOwner.getAttribute(HTML_CROP_ATTRIBUTE)
  );

  if (cropFromAttr !== undefined) {
    preserve(cropOwner, HTML_CROP_ATTRIBUTE);
  }

  const crop = cropFromAttr ?? parseClipPathCrop(image.style.clipPath);

  const focusOwner = image.hasAttribute(HTML_FOCUS_ATTRIBUTE)
    ? image
    : container;
  const focusFromAttr = parseImageFocusAttribute(
    focusOwner.getAttribute(HTML_FOCUS_ATTRIBUTE)
  );

  if (focusFromAttr !== undefined) {
    preserve(focusOwner, HTML_FOCUS_ATTRIBUTE);
  }

  const focus =
    focusFromAttr ?? parseObjectPositionFocus(image.style.objectPosition);

  return {
    ...(crop === undefined ? {} : { crop }),
    ...(focus === undefined ? {} : { focus }),
    ...(wrap === undefined ? {} : { wrap }),
    ...(wrapMargin === undefined ? {} : { wrapMargin }),
  };
};

const writeHtmlImageWrapStyle = (node: Readonly<Record<string, unknown>>) => {
  const wrap = isImageWrap(node.wrap) ? node.wrap : undefined;

  if (!wrap) return undefined;

  const wrapMargin = isNonNegativeFiniteNumber(node.wrapMargin)
    ? node.wrapMargin
    : DEFAULT_HTML_WRAP_MARGIN;
  const marginPx = `${wrapMargin}px`;

  return {
    float: wrap,
    marginBottom: marginPx,
    ...(wrap === 'right'
      ? { marginLeft: marginPx }
      : { marginRight: marginPx }),
  };
};

// `<img>` names the intrinsic height `height` and the source `src`.
const markdownImageAttributes = {
  naturalHeight: 'height',
  url: 'src',
} as const;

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

/** Enables support for image elements with direct editable captions. */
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
        crop: property.json({
          validate: isImageCrop,
          validationVersion: 1,
        }),
        focus: property.json({
          validate: isImageFocus,
          validationVersion: 1,
        }),
        naturalHeight: property.number({
          validate: isPositiveSafeInteger,
          validationVersion: 1,
        }),
        naturalWidth: property.number({
          validate: isPositiveSafeInteger,
          validationVersion: 1,
        }),
        title: property.string(),
        wrap: property.enum(IMAGE_WRAPS),
        wrapMargin: property.number({
          validate: isNonNegativeFiniteNumber,
          validationVersion: 1,
        }),
      },
    }),
  },
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        decode: ({ node }) => {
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
        encode: ({ encodeInlines, node }) => {
          const url = typeof node.url === 'string' ? node.url : '';
          const parsedWidthPx =
            typeof node.width === 'string' &&
            /^\d+(?:\.\d+)?px$/i.test(node.width.trim())
              ? Number.parseFloat(node.width)
              : undefined;
          const widthPx =
            typeof node.width === 'number' &&
            Number.isFinite(node.width) &&
            node.width > 0
              ? node.width
              : parsedWidthPx !== undefined && parsedWidthPx > 0
                ? parsedWidthPx
                : node.naturalWidth;
          const heightPx =
            widthPx !== undefined && node.naturalWidth && node.naturalHeight
              ? Math.max(
                  1,
                  Math.round((widthPx / node.naturalWidth) * node.naturalHeight)
                )
              : node.naturalHeight;
          const caption =
            NodeApi.string(node).length > 0 ? encodeInlines() : undefined;

          return {
            ...(node.alt ? { alt: node.alt } : {}),
            ...(caption ? { caption } : {}),
            ...(heightPx === undefined ? {} : { heightPx }),
            kind: 'blockImage',
            url,
            ...(widthPx === undefined ? {} : { widthPx }),
          };
        },
        node: 'blockImage',
      },
      plainText: {
        encode: ({ children, node }) =>
          formatMediaPlainText(children, node.url, node.alt || node.title),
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
              ...readImageLayout(element, image, preserve),
              url,
            };
          },
          encode: ({ content, node, preserve }) => {
            if (typeof node.url !== 'string' || node.url.length === 0) {
              return null;
            }

            preserve(
              'alt',
              'crop',
              'focus',
              'naturalHeight',
              'naturalWidth',
              'title',
              'url',
              'width',
              'wrap',
              'wrapMargin'
            );

            const figureStyle = writeHtmlImageWrapStyle(node);
            const clipPath = writeImageCropClipPath(node.crop);
            const objectPosition = writeImageFocusObjectPosition(node.focus);

            return {
              attributes: {
                class: 'editor-image',
                [HTML_WRAP_ATTRIBUTE]: node.wrap,
                [HTML_WRAP_MARGIN_ATTRIBUTE]: node.wrapMargin,
              },
              children: [
                {
                  attributes: {
                    alt: node.alt,
                    [HTML_CROP_ATTRIBUTE]: writeImageCropAttribute(node.crop),
                    [HTML_FOCUS_ATTRIBUTE]: writeImageFocusAttribute(
                      node.focus
                    ),
                    'data-editor-html-natural-height': node.naturalHeight,
                    'data-editor-html-natural-width': node.naturalWidth,
                    height: node.naturalHeight,
                    src: node.url,
                    title: node.title,
                    width: node.naturalWidth,
                  },
                  style: {
                    ...(clipPath === undefined ? {} : { clipPath }),
                    ...(objectPosition === undefined ? {} : { objectPosition }),
                    width: writeHtmlMediaWidth(node.width),
                  },
                  tag: 'img',
                },
                { children: content, tag: 'figcaption' },
              ],
              ...(figureStyle === undefined ? {} : { style: figureStyle }),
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
              ...readImageLayout(element, element, preserve),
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
  .extend(({ api, schema: { type } }) => ({
    contributions: [
      imageLink.of((text) => {
        const properties = readWebImageLink(text)
          ? api.normalizeUrl(text)
          : undefined;

        return properties && { ...properties, children: [{ text: '' }], type };
      }),
    ],
  }));

/** Input rules that turn a pasted image link into an image block. */
export const ImageRules = {
  /**
   * An image link pasted alone on an empty paragraph becomes an image block
   * above that paragraph, as its own undo step after the paste. The paragraph
   * stays, empty.
   */
  autoImage: ({
    variant: _,
    ...options
  }: { variant: 'paste' } & BaseInputRule<InsertDataInputRuleReadContext>) =>
    defineInputRule(BaseImagePlugin, {
      ...options,
      target: 'insertData',
      resolve: (context) => resolveBarePasteMatch(context, readPastedImageLink),
      followUp: ({ tx }, match) =>
        applyBarePasteFollowUp(tx, match, {
          insert: (link, before) =>
            tx.image.insert({ url: link.url }, { before, select: false }),
          matches: (initial, committed) => initial.href === committed.href,
          readCandidate: readPastedImageLink,
        }),
    }),
};

/** Image element shape derived from {@link BaseImagePlugin}. */
export type ImageElement = ElementOf<typeof BaseImagePlugin>;
