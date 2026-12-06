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

/** Supported text-wrapping layout modes for image elements. */
export const IMAGE_WRAP_MODES = [
  'inline',
  'wrap',
  'break',
  'behind',
  'in-front',
] as const;

/** Text-wrapping layout mode for an image element. */
export type ImageWrapMode = (typeof IMAGE_WRAP_MODES)[number];

/** Default margin in pixels around wrapped or text-breaking images. */
export const DEFAULT_IMAGE_WRAP_MARGIN = 12;

/** Non-destructive crop insets in normalized percentages (`0` to `< 100`). */
export type ImageCrop = {
  bottom: number;
  left: number;
  right: number;
  top: number;
};

const HTML_CROP_ATTRIBUTE = 'data-editor-html-crop';
const HTML_WRAP_MARGIN_ATTRIBUTE = 'data-editor-html-wrap-margin';
const HTML_WRAP_MODE_ATTRIBUTE = 'data-editor-html-wrap-mode';
const CLIP_PATH_INSET_RE =
  /^inset\(\s*([+-]?\d+(?:\.\d+)?)%?\s+([+-]?\d+(?:\.\d+)?)%?\s+([+-]?\d+(?:\.\d+)?)%?\s+([+-]?\d+(?:\.\d+)?)%?\s*\)$/i;

const initialState: MediaPluginState = {
  isUrl: null,
  transformUrl: null,
};

const isNonNegativeFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Returns whether a value is a supported {@link ImageWrapMode}. */
export const isImageWrapMode = (value: unknown): value is ImageWrapMode =>
  typeof value === 'string' &&
  (IMAGE_WRAP_MODES as readonly string[]).includes(value);

/** Returns whether a value is a valid normalized {@link ImageCrop} inset rect. */
export const isImageCrop = (value: unknown): value is ImageCrop => {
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

const roundCropPercent = (value: number) => Math.round(value * 100) / 100;

/**
 * Clamps partial crop insets to a valid normalized {@link ImageCrop}, returning
 * `undefined` when all four insets are zero.
 */
export const normalizeImageCrop = (
  crop: Partial<ImageCrop> | null | undefined,
  minVisiblePercent = 5
): ImageCrop | undefined => {
  if (!crop) return undefined;

  const minVisible = Math.min(99, Math.max(1, minVisiblePercent));
  const maxInset = 100 - minVisible;
  const clamp = (value: number | undefined) =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.min(maxInset, Math.max(0, value))
      : 0;

  let top = clamp(crop.top);
  let right = clamp(crop.right);
  let bottom = clamp(crop.bottom);
  let left = clamp(crop.left);

  if (top + bottom > maxInset) {
    const scale = maxInset / (top + bottom);

    top *= scale;
    bottom *= scale;
  }
  if (left + right > maxInset) {
    const scale = maxInset / (left + right);

    left *= scale;
    right *= scale;
  }

  const normalized: ImageCrop = {
    bottom: roundCropPercent(bottom),
    left: roundCropPercent(left),
    right: roundCropPercent(right),
    top: roundCropPercent(top),
  };

  if (
    normalized.top === 0 &&
    normalized.right === 0 &&
    normalized.bottom === 0 &&
    normalized.left === 0
  ) {
    return undefined;
  }

  return normalized;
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

const readImageLayout = (
  container: HTMLElement,
  image: HTMLElement,
  preserve: (
    element: globalThis.Element,
    ...attributes: readonly string[]
  ) => void
) => {
  const wrapModeOwner = container.hasAttribute(HTML_WRAP_MODE_ATTRIBUTE)
    ? container
    : image;
  const rawWrapMode = wrapModeOwner.getAttribute(HTML_WRAP_MODE_ATTRIBUTE);
  const wrapMode = isImageWrapMode(rawWrapMode) ? rawWrapMode : undefined;

  if (wrapMode !== undefined) {
    preserve(wrapModeOwner, HTML_WRAP_MODE_ATTRIBUTE);
  }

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

  return {
    ...(crop === undefined ? {} : { crop }),
    ...(wrapMargin === undefined ? {} : { wrapMargin }),
    ...(wrapMode === undefined ? {} : { wrapMode }),
  };
};

const writeHtmlImageWrapStyle = (node: Readonly<Record<string, unknown>>) => {
  const wrapMode = isImageWrapMode(node.wrapMode) ? node.wrapMode : undefined;

  if (!wrapMode || wrapMode === 'inline') return undefined;

  const wrapMargin = isNonNegativeFiniteNumber(node.wrapMargin)
    ? node.wrapMargin
    : DEFAULT_IMAGE_WRAP_MARGIN;
  const marginPx = `${wrapMargin}px`;

  if (wrapMode === 'wrap') {
    const textAlign =
      typeof node.textAlign === 'string' ? node.textAlign : undefined;
    const wrapSide =
      textAlign === 'right' || textAlign === 'end' ? 'right' : 'left';

    return {
      float: wrapSide,
      marginBottom: marginPx,
      ...(wrapSide === 'right'
        ? { marginLeft: marginPx }
        : { marginRight: marginPx }),
    };
  }
  if (wrapMode === 'break') {
    return {
      clear: 'both',
      marginBottom: marginPx,
      marginTop: marginPx,
    };
  }
  if (wrapMode === 'behind') {
    return {
      marginBottom: marginPx,
      marginTop: marginPx,
      position: 'relative',
      zIndex: '0',
    };
  }

  return {
    marginBottom: marginPx,
    marginTop: marginPx,
    position: 'relative',
    zIndex: '20',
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
        naturalHeight: property.number({
          validate: isPositiveSafeInteger,
          validationVersion: 1,
        }),
        naturalWidth: property.number({
          validate: isPositiveSafeInteger,
          validationVersion: 1,
        }),
        title: property.string(),
        wrapMargin: property.number({
          validate: isNonNegativeFiniteNumber,
          validationVersion: 1,
        }),
        wrapMode: property.enum(IMAGE_WRAP_MODES),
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
              'naturalHeight',
              'naturalWidth',
              'title',
              'url',
              'width',
              'wrapMargin',
              'wrapMode'
            );

            const figureStyle = writeHtmlImageWrapStyle(node);
            const clipPath = writeImageCropClipPath(node.crop);

            return {
              attributes: {
                class: 'editor-image',
                [HTML_WRAP_MARGIN_ATTRIBUTE]: node.wrapMargin,
                [HTML_WRAP_MODE_ATTRIBUTE]: node.wrapMode,
              },
              children: [
                {
                  attributes: {
                    alt: node.alt,
                    [HTML_CROP_ATTRIBUTE]: writeImageCropAttribute(node.crop),
                    'data-editor-html-natural-height': node.naturalHeight,
                    'data-editor-html-natural-width': node.naturalWidth,
                    height: node.naturalHeight,
                    src: node.url,
                    title: node.title,
                    width: node.naturalWidth,
                  },
                  style: {
                    ...(clipPath === undefined ? {} : { clipPath }),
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
