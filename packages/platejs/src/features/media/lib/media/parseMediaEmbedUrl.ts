import {
  type MediaEmbedProvider,
  type ParsedMediaEmbed,
  parseMediaEmbedUrlInternal,
} from './parseMediaEmbedUrl.internal';

export type { MediaEmbedProvider, ParsedMediaEmbed };

/**
 * Parses a YouTube, Vimeo, Dailymotion, Youku, Coub, or X (Twitter) URL into
 * its provider, media ID, canonical embed URL, and optional source page URL.
 * Preserves YouTube start times (`?start=`) and Vimeo privacy hashes (`?h=`).
 * Returns `undefined` when the URL does not match a recognized provider or uses
 * an unsupported protocol.
 */
export const parseMediaEmbedUrl = (url: string): ParsedMediaEmbed | undefined =>
  parseMediaEmbedUrlInternal(url);
