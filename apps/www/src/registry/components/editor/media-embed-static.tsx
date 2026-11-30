import {
  type BaseMediaEmbedPlugin,
  type MediaEmbedProvider,
  parseMediaEmbedUrl,
} from 'platejs/media';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import { CaptionStatic, getMediaTextAlign } from './caption-static';
import {
  isInertRemoteMedia,
  PendingRemoteMediaCard,
} from './inert-remote-media';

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
  props: EditorElementProps<typeof BaseMediaEmbedPlugin>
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
