'use no memo';

import { cn } from 'cn';
import { type ElementNode, isElementNode, type NodeJSON } from 'platejs';
import {
  type AudioElement,
  AudioPlugin,
  type FileElement,
  FilePlugin,
  type ImageCrop,
  type ImageElement,
  ImagePlugin,
  type ImageWrap,
  type MediaEmbedElement,
  MediaEmbedPlugin,
  type MediaEmbedProvider,
  type VideoElement,
  VideoPlugin,
  parseMediaEmbedUrl,
} from 'platejs/media';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import type * as React from 'react';

import {
  isInertRemoteMedia,
  PendingRemoteMediaCard,
} from './inert-remote-media';
import { MiddleTruncate } from './middle-truncate';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export const getMediaTextAlign = (element: object) => {
  if (!('textAlign' in element)) return 'center';

  switch (element.textAlign) {
    case 'end':
    case 'left':
    case 'right': {
      return element.textAlign;
    }
    case 'justify':
    case 'start': {
      return 'start';
    }
    default: {
      return 'center';
    }
  }
};

export function CaptionStatic({
  align = 'center',
  children,
  className,
  element,
  ...props
}: React.ComponentProps<'figcaption'> & {
  align?: ReturnType<typeof getMediaTextAlign>;
  element: ElementNode;
}) {
  if (nodeText(element).length === 0) return null;

  return (
    <figcaption
      {...props}
      className={cn(
        'mt-2 min-h-6 max-w-full',
        align === 'center' && 'mx-auto text-center',
        align === 'start' && 'me-auto text-start',
        align === 'end' && 'ms-auto text-end',
        align === 'left' && '[margin-right:auto] [text-align:left]',
        align === 'right' && '[margin-left:auto] [text-align:right]',
        className
      )}
    >
      {children}
    </figcaption>
  );
}

/**
 * Parses a media element's provider embed. A Vimeo embed saved before Plate
 * kept the privacy hash recovers it from the element's `sourceUrl`.
 */
export const resolveMediaEmbed = ({
  sourceUrl,
  url,
}: {
  sourceUrl?: string;
  url: string;
}) => {
  const embed = parseMediaEmbedUrl(url);

  if (embed?.provider !== 'vimeo' || embed.url.includes('?h=') || !sourceUrl) {
    return embed;
  }

  const source = parseMediaEmbedUrl(sourceUrl);

  return source?.provider === 'vimeo' &&
    source.id === embed.id &&
    source.url.includes('?h=')
    ? source
    : embed;
};

const hasUnsafeUrlCharacter = (url: string) =>
  Array.from(url).some((character) => {
    const code = character.charCodeAt(0);

    return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || character === '\\';
  });

/**
 * Parses a URL no provider recognizes as an absolute `http:` or `https:` URL
 * safe to frame, or returns undefined.
 */
export const parseGenericEmbedUrl = (url: string) => {
  const trimmed = url.replace(/^ +| +$/g, '');

  if (!/^https?:\/\//i.test(trimmed) || hasUnsafeUrlCharacter(trimmed)) {
    return undefined;
  }

  try {
    const parsed = new URL(trimmed);

    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
};

/** The padding that gives each provider's player its aspect ratio. */
export const getMediaEmbedAspectClass = (provider: MediaEmbedProvider) => {
  switch (provider) {
    case 'coub': {
      return 'pb-[51.25%]';
    }
    case 'dailymotion': {
      return 'pb-[56.0417%]';
    }
    case 'vimeo': {
      return 'pb-[75%]';
    }
    default: {
      return 'pb-[56.25%]';
    }
  }
};

export function MediaEmbedElementStatic(
  props: EditorElementProps<MediaEmbedElement>
) {
  const { url, width } = props.element;
  const textAlign = getMediaTextAlign(props.element);
  const embed = resolveMediaEmbed(props.element);
  const generic = embed ? undefined : parseGenericEmbedUrl(url);

  return (
    <EditorElement className="py-2.5" {...props}>
      <div style={{ textAlign }}>
        <figure
          className="group relative m-0 inline-block max-w-full cursor-default"
          style={{ width }}
        >
          {isInertRemoteMedia(props.editor, url, props.attributes) ? (
            <PendingRemoteMediaCard label="Pending embed" url={url} />
          ) : embed?.kind === 'tweet' ? (
            <a
              href={embed.sourceUrl ?? embed.url}
              rel="noopener noreferrer"
              target="_blank"
            >
              View post
            </a>
          ) : embed ? (
            <iframe
              className="aspect-video w-full rounded-sm border-0"
              referrerPolicy="strict-origin-when-cross-origin"
              // oxlint-disable-next-line react/iframe-missing-sandbox -- [P0 behavior-boundary] External media providers need scripts and their own origin for playback; the remaining sandbox capabilities stay explicit.
              sandbox="allow-scripts allow-same-origin allow-presentation"
              src={embed.url}
              title="Embedded media"
              allowFullScreen
            />
          ) : generic ? (
            <iframe
              className="aspect-video w-full rounded-sm border-0"
              referrerPolicy="strict-origin-when-cross-origin"
              // An unknown page runs without its origin, so it cannot read
              // storage or cookies of the site it came from.
              sandbox="allow-scripts allow-presentation"
              src={generic.href}
              title="Embedded media"
              allowFullScreen
            />
          ) : null}
          <CaptionStatic align={textAlign} element={props.element}>
            {props.children}
          </CaptionStatic>
        </figure>
      </div>
    </EditorElement>
  );
}

export function AudioElementStatic(props: EditorElementProps<AudioElement>) {
  return (
    <EditorElement {...props} className="mb-1">
      <figure className="group relative cursor-default">
        <div>
          {isInertRemoteMedia(
            props.editor,
            props.element.url,
            props.attributes
          ) ? (
            <PendingRemoteMediaCard
              label="Pending audio"
              url={props.element.url}
            />
          ) : (
            // oxlint-disable-next-line jsx-a11y/media-has-caption -- [P0 behavior-boundary] User media has no caption-track field; an empty fabricated track would falsely claim accessibility.
            <audio className="block w-full" src={props.element.url} controls />
          )}
        </div>
        <CaptionStatic
          align={getMediaTextAlign(props.element)}
          element={props.element}
        >
          {props.children}
        </CaptionStatic>
      </figure>
    </EditorElement>
  );
}

const deriveExtension = (name?: string, url?: string) => {
  const source = name || url || '';
  const clean = source.split(/[?#]/u, 1)[0] ?? '';
  const leaf = clean.split('/').reverse().find(Boolean) ?? '';
  const dot = leaf.lastIndexOf('.');

  if (dot <= 0 || dot === leaf.length - 1) return undefined;

  const ext = leaf.slice(dot + 1);

  return /^[a-z0-9]{1,6}$/iu.test(ext) ? ext.toUpperCase() : undefined;
};

export function FileElementStatic(props: EditorElementProps<FileElement>) {
  const { name, url } = props.element;
  const extension = deriveExtension(name, url);

  return (
    <EditorElement className="my-2 rounded-md" {...props}>
      <figure className="group relative m-0 [&>figcaption]:text-start">
        <a
          aria-label={name || 'Download file'}
          className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-border bg-muted/40 p-3 text-sm transition-colors hover:bg-muted/70"
          download={name}
          href={url}
          rel="noopener noreferrer"
          target="_blank"
        >
          <div className="flex min-w-0 items-center">
            <div className="me-3 flex size-10 shrink-0 items-center justify-center rounded-sm bg-background/80 text-muted-foreground ring-1 ring-border/60">
              <svg
                aria-hidden="true"
                className="size-5"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                viewBox="0 0 24 24"
              >
                <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
                <path d="M14 2v4a2 2 0 0 0 2 2h4" />
                <path d="M10 9H8" />
                <path d="M16 13H8" />
                <path d="M16 17H8" />
              </svg>
            </div>
            <div className="min-w-0">
              <MiddleTruncate className="flex text-foreground/90">
                {String(name || url || '')}
              </MiddleTruncate>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {extension ? `${extension} file` : 'Attachment'}
              </div>
            </div>
          </div>
        </a>
        <CaptionStatic align="start" element={props.element}>
          {props.children}
        </CaptionStatic>
      </figure>
    </EditorElement>
  );
}

const DEFAULT_WRAP_MARGIN = 12;

const IMAGE_WRAP_STATIC_CSS = `
[data-editor="true"]::after {
  content: "";
  display: table;
  clear: both;
}
`;

const hasActiveCrop = (crop: ImageCrop | undefined): crop is ImageCrop =>
  crop !== undefined &&
  (crop.top > 0 || crop.right > 0 || crop.bottom > 0 || crop.left > 0);

const getStaticWrapElementStyle = (
  wrap: ImageWrap | undefined,
  wrapMargin: number,
  width: number | string | undefined
): React.CSSProperties => {
  if (!wrap) {
    return { clear: 'both' };
  }

  return {
    float: wrap,
    marginBottom: wrapMargin,
    ...(wrap === 'right'
      ? { marginLeft: wrapMargin }
      : { marginRight: wrapMargin }),
    maxWidth: '100%',
    position: 'relative',
    width: width ?? '50%',
    zIndex: 1,
  };
};

export function ImageElementStatic(props: EditorElementProps<ImageElement>) {
  const {
    alt,
    crop,
    focus,
    naturalHeight,
    naturalWidth,
    url,
    width,
    wrap,
    wrapMargin,
  } = props.element;
  const hasNaturalSize =
    typeof naturalWidth === 'number' &&
    Number.isFinite(naturalWidth) &&
    naturalWidth > 0 &&
    typeof naturalHeight === 'number' &&
    Number.isFinite(naturalHeight) &&
    naturalHeight > 0;
  const textAlign = getMediaTextAlign(props.element);
  const isWrapped = wrap === 'left' || wrap === 'right';
  const effectiveWrapMargin = wrapMargin ?? DEFAULT_WRAP_MARGIN;
  const wrapStyle = getStaticWrapElementStyle(wrap, effectiveWrapMargin, width);
  const inert = isInertRemoteMedia(props.editor, url, props.attributes);
  const cropped = hasActiveCrop(crop);

  const renderStaticImage = () => {
    if (inert) {
      return <PendingRemoteMediaCard label="Pending image" url={url} />;
    }

    if (cropped) {
      const visibleWidth = 100 - crop.left - crop.right;
      const visibleHeight = 100 - crop.top - crop.bottom;

      if (hasNaturalSize) {
        return (
          <div
            className="relative w-full overflow-hidden rounded-sm"
            data-cropped="true"
            data-slot="image-crop-frame"
            style={{
              aspectRatio: `${(naturalWidth * visibleWidth) / (naturalHeight * visibleHeight)}`,
            }}
          >
            {/* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] Static editor output preserves the document-owned runtime URL and non-destructive crop viewport without Next loader ownership. */}
            <img
              alt={alt}
              className="block max-w-none cursor-default px-0"
              height={naturalHeight}
              src={url}
              style={{
                height: `${(100 / visibleHeight) * 100}%`,
                left: `${(-crop.left / visibleWidth) * 100}%`,
                position: 'absolute',
                top: `${(-crop.top / visibleHeight) * 100}%`,
                width: `${(100 / visibleWidth) * 100}%`,
              }}
              width={naturalWidth}
            />
          </div>
        );
      }

      return (
        <div
          className="relative w-full overflow-hidden rounded-sm"
          data-cropped="true"
          data-slot="image-crop-frame"
        >
          {/* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] Static editor output preserves the document-owned runtime URL and clip-path crop without Next loader ownership. */}
          <img
            alt={alt}
            className="h-auto w-full max-w-full cursor-default object-cover px-0"
            src={url}
            style={{
              clipPath: `inset(${crop.top}% ${crop.right}% ${crop.bottom}% ${crop.left}%)`,
            }}
          />
        </div>
      );
    }

    return (
      // oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] Static editor output preserves the document-owned runtime URL and width without Next loader ownership.
      <img
        className={cn(
          'h-auto w-full max-w-full cursor-default object-cover px-0',
          'rounded-sm'
        )}
        alt={alt}
        data-image-focus={focus ? `${focus.x},${focus.y}` : undefined}
        height={hasNaturalSize ? naturalHeight : undefined}
        src={url}
        style={
          focus ? { objectPosition: `${focus.x}% ${focus.y}%` } : undefined
        }
        width={hasNaturalSize ? naturalWidth : undefined}
      />
    );
  };

  return (
    <EditorElement
      {...props}
      {...{
        ...(isWrapped
          ? { 'data-image-wrap': wrap }
          : { 'data-image-block': '' }),
      }}
      className={isWrapped ? 'py-1' : 'py-2.5'}
      style={wrapStyle}
    >
      {isWrapped && (
        <style href="image-wrap-static" precedence="default">
          {IMAGE_WRAP_STATIC_CSS}
        </style>
      )}
      <div style={{ textAlign: isWrapped ? wrap : textAlign }}>
        <figure
          className={cn(
            'group relative m-0',
            isWrapped ? 'block w-full' : 'inline-block'
          )}
          style={isWrapped ? undefined : { width }}
        >
          <div className="relative max-w-full min-w-[92px]">
            <div>{renderStaticImage()}</div>
          </div>
          <CaptionStatic
            align={isWrapped ? wrap : textAlign}
            element={props.element}
          >
            {props.children}
          </CaptionStatic>
        </figure>
      </div>
    </EditorElement>
  );
}

export function VideoElementStatic(props: EditorElementProps<VideoElement>) {
  const { provider, url, width } = props.element;
  const textAlign = getMediaTextAlign(props.element);
  const embed =
    provider === 'file' ? undefined : resolveMediaEmbed(props.element);

  return (
    <EditorElement className="py-2.5" {...props}>
      <div style={{ textAlign }}>
        <figure
          className="group relative m-0 inline-block cursor-default"
          style={{ width }}
        >
          <div>
            {isInertRemoteMedia(props.editor, url, props.attributes) ? (
              <PendingRemoteMediaCard label="Pending video" url={url} />
            ) : embed?.kind === 'video' ? (
              <iframe
                className="aspect-video w-full rounded-sm border-0"
                referrerPolicy="strict-origin-when-cross-origin"
                // oxlint-disable-next-line react/iframe-missing-sandbox -- [P0 behavior-boundary] External media providers need scripts and their own origin for playback; the remaining sandbox capabilities stay explicit.
                sandbox="allow-scripts allow-same-origin allow-presentation"
                src={embed.url}
                title="Embedded video"
                allowFullScreen
              />
            ) : (
              // oxlint-disable-next-line jsx-a11y/media-has-caption -- [P0 behavior-boundary] User media has no caption-track field; an empty fabricated track would falsely claim accessibility.
              <video
                className="w-full max-w-full rounded-sm object-cover px-0"
                src={url}
                controls
              />
            )}
          </div>
          <CaptionStatic align={textAlign} element={props.element}>
            {props.children}
          </CaptionStatic>
        </figure>
      </div>
    </EditorElement>
  );
}

export const BaseMediaKit = [
  ImagePlugin.configure({ component: ImageElementStatic }),
  VideoPlugin.configure({ component: VideoElementStatic }),
  AudioPlugin.configure({ component: AudioElementStatic }),
  FilePlugin.configure({ component: FileElementStatic }),
  MediaEmbedPlugin.configure({
    component: MediaEmbedElementStatic,
  }),
];
