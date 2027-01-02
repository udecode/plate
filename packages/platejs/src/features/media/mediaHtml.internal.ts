import type {
  ElementNode,
  NodeJSON,
  NodeSchema,
  PropertySchema,
} from '../../core';
import { isCanonicalBlobUri, sanitizeInterchangeUrl } from '../../interchange';
import {
  hasDangerousUrlScheme,
  isWellFormedBlobUrl,
} from '../../interchange/url-policy';
import type { ImageCrop, ImageFocus, ImageWrap } from './index';

export function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isNonNegativeFiniteNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;

const isImageWrap = (v: unknown): v is ImageWrap =>
  v === 'left' || v === 'right';

const isImageCrop = (v: unknown): v is ImageCrop => {
  if (!isRecord(v) || Object.keys(v).length !== 4) return false;
  const { bottom, left, right, top } = v;
  return (
    isNonNegativeFiniteNumber(top) &&
    isNonNegativeFiniteNumber(right) &&
    isNonNegativeFiniteNumber(bottom) &&
    isNonNegativeFiniteNumber(left) &&
    top + bottom < 100 &&
    left + right < 100
  );
};

const isPercentCoord = (v: unknown): v is number =>
  isNonNegativeFiniteNumber(v) && v <= 100;

const isImageFocus = (v: unknown): v is ImageFocus =>
  isRecord(v) &&
  Object.keys(v).length === 2 &&
  isPercentCoord(v.x) &&
  isPercentCoord(v.y);

const isPositiveSafeInteger = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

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

const isValidMediaUrl = (type: MediaKind, value: unknown): boolean =>
  typeof value === 'string' &&
  (/^ *$/.test(value) ||
    mediaUrl(type, value) !== undefined ||
    (type !== 'mediaEmbed' &&
      isWellFormedBlobUrl(value.trim()) &&
      !hasDangerousUrlScheme(value)));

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
              sourceUrl: {
                kind: 'string',
                validate: (v) =>
                  typeof v === 'string' &&
                  (v === '' || sanitizeInterchangeUrl(v) !== null),
              },
            }
          : {};
  return {
    content: '(text|inline)*',
    group: 'block',
    isolating: true,
    properties: {
      url: { kind: 'string', validate: (v) => isValidMediaUrl(type, v) },
      width: {
        kind: 'json',
        validate: (v) => typeof v === 'number' || typeof v === 'string',
      },
      ...extra,
    },
    type,
  };
}

const parseNums = (s: string) =>
  s.split(/[,\s]+/).map((n) => Number(n.replace(/%$/, '')));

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
  const [top, right, bottom, left] = parseNums(
    attrs['data-editor-html-crop'] ??
      image.style.clipPath?.match(/^inset\(([^)]+)\)$/)?.[1] ??
      ''
  );
  const [x, y] = parseNums(
    attrs['data-editor-html-focus'] ?? image.style.objectPosition ?? ''
  );
  const crop = { bottom, left, right, top };
  const focus = { x, y };
  return {
    ...(attrs.alt && { alt: attrs.alt }),
    ...(attrs.title && { title: attrs.title }),
    ...(isPositiveSafeInteger(naturalHeight) && { naturalHeight }),
    ...(isPositiveSafeInteger(naturalWidth) && { naturalWidth }),
    ...(isPositiveSafeInteger(width) && width !== naturalWidth && { width }),
    ...(isImageWrap(wrap) && { wrap }),
    ...(isNonNegativeFiniteNumber(wrapMargin) && { wrapMargin }),
    ...(isImageCrop(crop) && { crop }),
    ...(isImageFocus(focus) && { focus }),
  };
}

const findChild = (el: HtmlElement | undefined, name: string) =>
  el?.children?.find((child) => child.tagName.toLowerCase() === name);

export function mediaFormats(type: MediaKind) {
  const tag = {
    audio: 'audio',
    file: 'a',
    image: 'img',
    mediaEmbed: 'iframe',
    video: 'video',
  }[type];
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
        const media = findChild(figure, tag) ?? element;
        const source = findChild(media, 'source');
        const caption = findChild(figure, 'figcaption');
        const attrs = element.attributes;
        const raw = (
          attrs['data-editor-html-media-url'] ??
          media.attributes[type === 'file' ? 'href' : 'src'] ??
          source?.attributes.src
        )?.trim();
        if (!raw) return undefined;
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
      encode: ({
        node,
        content,
        preserve,
      }: {
        node: ElementNode;
        content: unknown;
        preserve?: (...keys: string[]) => void;
      }) => {
        const url = mediaUrl(type, node.url);
        if (!url) return content;
        const width =
          typeof node.width === 'number'
            ? `${String(node.width)}px`
            : typeof node.width === 'string' && dimensions.test(node.width)
              ? node.width
              : undefined;
        preserve?.('url', 'provider', 'sourceUrl');
        if (width) preserve?.('width');
        const styles = width ? [`width:${width}`] : [];
        const figure: Record<string, unknown> = {
          class: className,
          'data-editor-html-media-url': type === 'image' ? undefined : url,
          'data-editor-html-media-width': width,
          'data-editor-html-media-provider': node.provider,
          'data-editor-html-media-source-url': node.sourceUrl,
        };
        const attrs: Record<string, unknown> = {
          [type === 'file' ? 'href' : 'src']: url,
        };
        if (type === 'image') {
          preserve?.('alt', 'title', 'naturalWidth', 'naturalHeight');
          Object.assign(attrs, {
            alt: node.alt,
            title: node.title || undefined,
            width: node.naturalWidth,
            height: node.naturalHeight,
            'data-editor-html-natural-width': node.naturalWidth,
            'data-editor-html-natural-height': node.naturalHeight,
          });
          if (isImageWrap(node.wrap)) {
            preserve?.('wrap', 'wrapMargin');
            const margin = isNonNegativeFiniteNumber(node.wrapMargin)
              ? node.wrapMargin
              : 12;
            figure['data-editor-html-wrap'] = node.wrap;
            figure['data-editor-html-wrap-margin'] = node.wrapMargin;
            figure.style = `float:${node.wrap};margin-${node.wrap === 'left' ? 'right' : 'left'}:${margin}px`;
          }
          if (isImageCrop(node.crop)) {
            preserve?.('crop');
            const { bottom, left, right, top } = node.crop;
            const values = [top, right, bottom, left];
            attrs['data-editor-html-crop'] = values.join(',');
            styles.push(`clip-path:inset(${values.join('% ')}%)`);
          }
          if (isImageFocus(node.focus)) {
            preserve?.('focus');
            const { x, y } = node.focus;
            attrs['data-editor-html-focus'] = [x, y].join(',');
            styles.push(`object-position:${x}% ${y}%`);
          }
        } else if (type === 'file') {
          preserve?.('name');
          figure['data-editor-html-file-name'] = node.name;
        } else if (type === 'mediaEmbed') {
          Object.assign(attrs, {
            allowfullscreen: true,
            sandbox: 'allow-scripts allow-same-origin allow-presentation',
            referrerpolicy: 'strict-origin-when-cross-origin',
          });
        } else attrs.controls = true;
        if (styles.length) attrs.style = styles.join(';');
        return {
          tag: 'figure',
          attributes: figure,
          children: [
            {
              tag,
              attributes: attrs,
              children: type === 'file' ? [{ text: node.name ?? url }] : [],
            },
            { tag: 'figcaption', children: content },
          ],
        };
      },
    },
  });
}
