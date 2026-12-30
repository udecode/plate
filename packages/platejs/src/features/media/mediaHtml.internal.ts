import type {
  ElementNode,
  NodeJSON,
  NodeSchema,
  PropertySchema,
} from '../../core';
import { isCanonicalBlobUri, sanitizeInterchangeUrl } from '../../interchange';
import type { ImageCrop, ImageFocus, ImageWrap } from './index';

export function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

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

type MediaKind = 'image' | 'file' | 'video' | 'audio' | 'mediaEmbed';
type HtmlElement = {
  readonly attributes: Readonly<Record<string, string>>;
  readonly children?: readonly HtmlElement[];
  readonly style: Readonly<Record<string, string>>;
  readonly tagName: string;
  readonly textContent?: string;
};
const dimensions = /^(\d+(?:\.\d+)?)(px|%)$/;

function mediaUrl(type: MediaKind, raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  if (type !== 'mediaEmbed' && isCanonicalBlobUri(raw)) return raw;
  return (
    sanitizeInterchangeUrl(
      raw,
      type === 'image' ? 'image' : type === 'mediaEmbed' ? 'embed' : 'media'
    ) ?? undefined
  );
}

const COMMON_MEDIA_PROPS: Readonly<Record<string, PropertySchema>> = {
  url: { kind: 'string' },
  width: {
    kind: 'json',
    validate: (v) => typeof v === 'number' || typeof v === 'string',
  },
};

export function mediaNode(type: MediaKind): NodeSchema {
  const extra: Readonly<Record<string, PropertySchema>> =
    type === 'image'
      ? {
          alt: { kind: 'string' },
          crop: { kind: 'object' },
          focus: { kind: 'object' },
          naturalHeight: { kind: 'number' },
          naturalWidth: { kind: 'number' },
          title: { kind: 'string' },
          wrap: { kind: 'enum', values: ['left', 'right'] },
          wrapMargin: { kind: 'number' },
        }
      : type === 'file'
        ? { name: { kind: 'string' } }
        : type === 'video' || type === 'mediaEmbed'
          ? {
              provider: { kind: 'string' },
              sourceUrl: { kind: 'string' },
            }
          : {};
  return {
    content: '(text|inline)*',
    group: 'block',
    isolating: true,
    properties: {
      ...COMMON_MEDIA_PROPS,
      ...extra,
    },
    type,
  };
}

function decodeImage(image: HtmlElement, figure: HtmlElement | undefined) {
  const attrs = image.attributes;
  const own = figure?.style.width ? attrs : {};
  const naturalWidth = Number(
    attrs['data-editor-html-natural-width'] ?? own.width
  );
  const naturalHeight = Number(
    attrs['data-editor-html-natural-height'] ?? own.height
  );
  const width = Number(attrs.width);
  const wrap =
    figure?.attributes['data-editor-html-wrap'] ?? figure?.style.float;
  const wrapMargin = Number(figure?.attributes['data-editor-html-wrap-margin']);
  const [top, right, bottom, left] = (
    attrs['data-editor-html-crop'] ??
    image.style.clipPath?.match(/^inset\(([^)]+)\)$/)?.[1] ??
    ''
  )
    .split(/[,\s]+/)
    .map((x) => Number(x.replace(/%$/, '')));
  const crop = { bottom, left, right, top };
  const [x, y] = (
    attrs['data-editor-html-focus'] ??
    image.style.objectPosition ??
    ''
  )
    .split(/[,\s]+/)
    .map((n) => Number(n.replace(/%$/, '')));
  const focus = { x, y };
  return {
    ...(attrs.alt ? { alt: attrs.alt } : {}),
    ...(attrs.title ? { title: attrs.title } : {}),
    ...(isPositiveSafeInteger(naturalHeight) ? { naturalHeight } : {}),
    ...(isPositiveSafeInteger(naturalWidth) ? { naturalWidth } : {}),
    ...(isPositiveSafeInteger(width) && width !== naturalWidth
      ? { width }
      : {}),
    ...(isImageWrap(wrap) ? { wrap } : {}),
    ...(isNonNegativeFiniteNumber(wrapMargin) ? { wrapMargin } : {}),
    ...(isImageCrop(crop) ? { crop } : {}),
    ...(isImageFocus(focus) ? { focus } : {}),
  };
}

const attribute = (name: string, value: unknown) =>
  typeof value === 'string' || typeof value === 'number'
    ? ` ${name}="${escapeHtmlAttr(String(value))}"`
    : '';

export function mediaFormats(type: MediaKind) {
  const tag =
    type === 'image'
      ? 'img'
      : type === 'mediaEmbed'
        ? 'iframe'
        : type === 'file'
          ? 'a'
          : type;
  const className = `editor-${type === 'mediaEmbed' ? 'media-embed' : type}`;
  return () => ({
    html: {
      decode: ({
        decodeInline,
        element,
        preserve,
        report,
      }: {
        decodeInline?: (child: HtmlElement) => NodeJSON[];
        element: HtmlElement;
        preserve?: (...keys: string[]) => void;
        report?: (diagnostic: {
          action: string;
          kind: string;
          message: string;
        }) => void;
      }) => {
        const figure = element.tagName === 'FIGURE' ? element : undefined;
        const media =
          figure?.children?.find(
            (child) => child.tagName.toLowerCase() === tag
          ) ?? element;
        const source = media.children?.find(
          (child) => child.tagName === 'SOURCE'
        );
        const caption = figure?.children?.find(
          (child) => child.tagName === 'FIGCAPTION'
        );
        const attrs = element.attributes;
        const raw = (
          attrs['data-editor-html-media-url'] ??
          media.attributes[type === 'file' ? 'href' : 'src'] ??
          source?.attributes.src
        )?.trim();
        if (!raw) return null;
        const localImage =
          type === 'image' &&
          (/^blob:(?:null\/|[a-z][\d+.a-z-]*:)/i.test(raw) ||
            /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,/i.test(raw));
        const url = localImage ? raw : mediaUrl(type, raw);
        if (!url) {
          if (figure) {
            report?.({
              action: 'dropped',
              kind: 'element',
              message: 'Dropped media with an invalid URL.',
            });
          }
          return null;
        }
        preserve?.(
          'data-editor-html-media-url',
          'data-editor-html-media-width',
          'data-editor-html-file-name',
          'data-editor-html-media-provider',
          'data-editor-html-media-source-url',
          'data-editor-html-wrap',
          'data-editor-html-wrap-margin',
          'data-editor-html-natural-height',
          'data-editor-html-natural-width',
          'data-editor-html-focus',
          'data-editor-html-crop'
        );
        const width = dimensions.exec(
          attrs['data-editor-html-media-width'] ??
            media.style.width ??
            figure?.style.width ??
            ''
        );
        const provider = attrs['data-editor-html-media-provider'];
        const sourceUrl = attrs['data-editor-html-media-source-url'];
        const name = attrs['data-editor-html-file-name'];
        return {
          children: caption
            ? (decodeInline?.(caption) ?? [{ text: caption.textContent ?? '' }])
            : [{ text: '' }],
          url,
          ...(type === 'image' ? decodeImage(media, figure) : {}),
          ...(width
            ? { width: width[2] === 'px' ? Number(width[1]) : width[0] }
            : {}),
          ...(type === 'file' && name ? { name } : {}),
          ...(provider ? { provider } : {}),
          ...(sourceUrl && sanitizeInterchangeUrl(sourceUrl)
            ? { sourceUrl }
            : {}),
        };
      },
      match: [
        { attributes: { class: className }, tag: 'figure' },
        ...(type === 'file' ? [] : [{ tag }]),
      ],
      serialize: (
        node: ElementNode,
        { childrenHtml = '' }: { childrenHtml?: string } = {}
      ) => {
        const url = mediaUrl(type, node.url);
        if (!url) return childrenHtml;
        const width =
          typeof node.width === 'number'
            ? `${String(node.width)}px`
            : typeof node.width === 'string' && dimensions.test(node.width)
              ? node.width
              : undefined;
        const styles = width ? [`width:${width}`] : [];
        let figure =
          attribute('class', className) +
          (type === 'image'
            ? ''
            : attribute('data-editor-html-media-url', url)) +
          attribute('data-editor-html-media-width', width) +
          attribute('data-editor-html-media-provider', node.provider) +
          attribute('data-editor-html-media-source-url', node.sourceUrl);
        let attrs = attribute(type === 'file' ? 'href' : 'src', url);
        if (type === 'image') {
          attrs +=
            attribute('alt', node.alt) +
            attribute('title', node.title || undefined) +
            attribute('width', node.naturalWidth) +
            attribute('height', node.naturalHeight) +
            attribute('data-editor-html-natural-width', node.naturalWidth) +
            attribute('data-editor-html-natural-height', node.naturalHeight);
          if (isImageWrap(node.wrap)) {
            const margin = isNonNegativeFiniteNumber(node.wrapMargin)
              ? node.wrapMargin
              : 12;
            figure +=
              attribute('data-editor-html-wrap', node.wrap) +
              attribute('data-editor-html-wrap-margin', node.wrapMargin) +
              attribute(
                'style',
                `float:${node.wrap};margin-${node.wrap === 'left' ? 'right' : 'left'}:${String(margin)}px`
              );
          }
          if (isImageCrop(node.crop)) {
            const { bottom, left, right, top } = node.crop;
            const values = [top, right, bottom, left];
            attrs += attribute('data-editor-html-crop', values.join(','));
            styles.push(`clip-path:inset(${values.join('% ')}%)`);
          }
          if (isImageFocus(node.focus)) {
            const { x, y } = node.focus;
            attrs += attribute('data-editor-html-focus', [x, y].join(','));
            styles.push(`object-position:${String(x)}% ${String(y)}%`);
          }
        } else if (type === 'mediaEmbed') {
          attrs +=
            ' allowfullscreen sandbox="allow-scripts allow-same-origin allow-presentation" referrerpolicy="strict-origin-when-cross-origin"';
        } else if (type === 'file') {
          figure += attribute('data-editor-html-file-name', node.name);
        } else {
          attrs += ' controls';
        }
        if (styles.length) attrs += attribute('style', styles.join(';'));
        const body =
          type === 'file'
            ? escapeHtmlAttr(typeof node.name === 'string' ? node.name : url)
            : '';
        const media = `<${tag}${attrs}>${
          type === 'image' ? '' : `${body}</${tag}>`
        }`;
        return `<figure${figure}>${media}<figcaption>${childrenHtml}</figcaption></figure>`;
      },
    },
  });
}
