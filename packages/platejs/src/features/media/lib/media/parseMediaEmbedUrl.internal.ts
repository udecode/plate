import { isUrl } from '../../../../core';

/** Third-party media providers recognized by Plate's embed URL parser. */
export type MediaEmbedProvider =
  | 'coub'
  | 'dailymotion'
  | 'twitter'
  | 'vimeo'
  | 'youku'
  | 'youtube';

/** Normalized embed metadata returned by {@link parseMediaEmbedUrl}. */
export type ParsedMediaEmbed =
  | {
      id: string;
      kind: 'tweet';
      provider: 'twitter';
      sourceUrl?: string;
      url: string;
    }
  | {
      id: string;
      kind: 'video';
      provider: Exclude<MediaEmbedProvider, 'twitter'>;
      sourceUrl?: string;
      url: string;
    };

export type StrictProviderLink = {
  embedUrl: string;
  id: string;
  provider: MediaEmbedProvider;
  url: string;
};

type VideoProvider = Exclude<MediaEmbedProvider, 'twitter'>;

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
const PREFIXED_HOSTS = new Set([
  'coub.com',
  'dailymotion.com',
  'twitter.com',
  'vimeo.com',
  'x.com',
  'youtube.com',
]);
const YOUTUBE_ID = /^[\w-]{11}$/;
const YOUTUBE_TIME = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/;
const NUMERIC_ID = /^\d+$/;
const ALPHANUMERIC_ID = /^[a-z\d]+$/i;
const VIMEO_HASH = /^[a-z\d]+$/i;
const SCHEME = /[a-z][a-z\d+.-]*:/gi;
const LEADING_SCHEME = /^[a-z][a-z\d+.-]*:/i;
const IFRAME_SRC_REGEX = /<iframe\b[^>]*\bsrc=(?:"([^"]*)"|'([^']*)')/i;
const TWITTER_SNIPPET_REGEX =
  /https?:\/\/(?:(?:m|mobile|www)\.)?(?:twitter|x)\.com\/(?:#!\/)?(?:i\/web|\w+)\/status(?:es)?\/\d+/i;

const PROVIDER_EMBED_BASES: Record<VideoProvider, string> = {
  coub: 'https://coub.com/embed/',
  dailymotion: 'https://www.dailymotion.com/embed/video/',
  vimeo: 'https://player.vimeo.com/video/',
  youku: 'https://player.youku.com/embed/',
  youtube: 'https://www.youtube.com/embed/',
};

const schemesIn = (text: string) => text.match(SCHEME)?.length ?? 0;

const isOneLink = (text: string) =>
  schemesIn(text) === 1 && LEADING_SCHEME.test(text);

export const holdsOneLink = (url: string) => {
  const [beforeFragment, ...fragment] = url.split('#');
  const [address, ...query] = beforeFragment.split('?');

  return (
    isOneLink(address) &&
    schemesIn(fragment.join('#')) === 0 &&
    query
      .join('?')
      .split('&')
      .every((param) => {
        const [key, ...rest] = param.split('=');
        const value = rest.join('=');

        return (
          schemesIn(key) === 0 && (schemesIn(value) === 0 || isOneLink(value))
        );
      })
  );
};

export const extractMediaEmbedInput = (url: string) => {
  const trimmed = url.trim();

  if (!/^https?:/i.test(trimmed)) {
    const twitterStatusUrl = TWITTER_SNIPPET_REGEX.exec(trimmed)?.[0];

    if (twitterStatusUrl) return twitterStatusUrl;

    const iframeMatch = IFRAME_SRC_REGEX.exec(trimmed);
    const iframeSrc = iframeMatch?.[1] ?? iframeMatch?.[2];

    if (iframeSrc) return iframeSrc;
  }

  return url;
};

const parseHttpUrl = (url: string): URL | undefined => {
  if (!isUrl(url)) return undefined;

  try {
    const parsed = new URL(url);

    return ALLOWED_PROTOCOLS.has(parsed.protocol) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

const getPathSegments = (url: URL) => url.pathname.split('/').filter(Boolean);

const getSegmentAfter = (segments: readonly string[], value: string) => {
  const index = segments.indexOf(value);

  return index !== -1 ? segments[index + 1] : undefined;
};

const stripNonAlphaNumericSuffix = (value: string | undefined) => {
  if (!value) return undefined;

  const match = /^[a-z\d]+/i.exec(value);

  return match?.[0];
};

const isValidYoutubeId = (value: string | undefined): value is string =>
  value !== undefined &&
  YOUTUBE_ID.test(value) &&
  value.toLowerCase() !== 'videoseries';

const parseYoutubeStartSeconds = (url: URL) => {
  const raw =
    url.searchParams.get('t') ??
    url.searchParams.get('start') ??
    new URLSearchParams(url.hash.slice(1)).get('t');
  const match = raw ? YOUTUBE_TIME.exec(raw) : null;

  if (!match) return undefined;

  const [, hours = '0', minutes = '0', seconds = '0'] = match;
  const total = Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);

  return total > 0 ? total : undefined;
};

const parseYoutubeIdPermissive = (url: URL): string | undefined => {
  const host = url.hostname.toLowerCase();
  const segments = getPathSegments(url);

  if (host === 'youtu.be') {
    const id = segments[0];

    return isValidYoutubeId(id) ? id : undefined;
  }
  if (host !== 'youtube.com' && !host.endsWith('.youtube.com')) {
    return undefined;
  }

  // Prefer explicit player/short/live path IDs over an unrelated `?v=` query.
  const pathId =
    getSegmentAfter(segments, 'embed') ??
    getSegmentAfter(segments, 'live') ??
    getSegmentAfter(segments, 'shorts') ??
    getSegmentAfter(segments, 'v') ??
    getSegmentAfter(segments, 'vi') ??
    getSegmentAfter(segments, 'videos');

  if (isValidYoutubeId(pathId)) return pathId;

  const queryId = url.searchParams.get('v') ?? url.searchParams.get('ci');

  return queryId !== null && isValidYoutubeId(queryId) ? queryId : undefined;
};

const readStrictYoutubeId = (
  host: string,
  path: readonly string[],
  url: URL
) => {
  if (host === 'youtu.be') return path.length === 1 ? path[0] : undefined;
  if (host !== 'youtube.com') return undefined;
  if (path.length === 1 && path[0] === 'watch') {
    return url.searchParams.get('v') ?? undefined;
  }

  return path.length === 2 && ['embed', 'live', 'shorts'].includes(path[0])
    ? path[1]
    : undefined;
};

const readVimeoHashParam = (
  url: URL,
  strict: boolean
): { hash: string | undefined; ok: boolean } => {
  if (!url.searchParams.has('h')) return { hash: undefined, ok: true };

  const raw = url.searchParams.get('h');

  if (raw && VIMEO_HASH.test(raw)) return { hash: raw, ok: true };

  return strict
    ? { hash: undefined, ok: false }
    : { hash: undefined, ok: true };
};

const parseVimeoTail = (
  id: string | undefined,
  pathHash: string | undefined,
  extra: string | undefined,
  queryHash: { hash: string | undefined; ok: boolean },
  strict: boolean
): { hash?: string; id: string } | undefined => {
  if (!queryHash.ok || extra !== undefined || !id || !NUMERIC_ID.test(id)) {
    return undefined;
  }
  if (pathHash !== undefined && !VIMEO_HASH.test(pathHash)) {
    return undefined;
  }
  if (
    strict &&
    pathHash !== undefined &&
    queryHash.hash !== undefined &&
    pathHash !== queryHash.hash
  ) {
    return undefined;
  }

  const hash = pathHash ?? queryHash.hash;

  return hash ? { hash, id } : { id };
};

const parseVimeoPermissive = (
  url: URL
): { hash?: string; id: string } | undefined => {
  const host = url.hostname.toLowerCase();
  const isVimeoHost = host === 'vimeo.com' || host.endsWith('.vimeo.com');
  const isVimeoProHost =
    host === 'vimeopro.com' || host.endsWith('.vimeopro.com');

  if (!isVimeoHost && !isVimeoProHost) return undefined;

  const segments = getPathSegments(url);
  const queryHash = readVimeoHashParam(url, false);

  if (host === 'player.vimeo.com') {
    if (segments[0] !== 'video') return undefined;

    return parseVimeoTail(
      segments[1],
      undefined,
      segments[2],
      queryHash,
      false
    );
  }
  if (isVimeoProHost) {
    const videoIndex = segments.indexOf('video');

    if (videoIndex < 1) return undefined;

    return parseVimeoTail(
      segments[videoIndex + 1],
      segments[videoIndex + 2],
      segments[videoIndex + 3],
      queryHash,
      false
    );
  }

  const [first, second, third, fourth, fifth] = segments;

  if (first && NUMERIC_ID.test(first)) {
    return parseVimeoTail(first, second, third, queryHash, false);
  }
  if (first === 'channels' && second) {
    return parseVimeoTail(third, fourth, fifth, queryHash, false);
  }
  if (
    (first === 'album' || first === 'showcase') &&
    second &&
    third === 'video'
  ) {
    return parseVimeoTail(fourth, fifth, segments[5], queryHash, false);
  }
  if (first === 'groups' && second && third === 'videos') {
    return parseVimeoTail(fourth, fifth, segments[5], queryHash, false);
  }

  return undefined;
};

const parseDailymotionIdPermissive = (url: URL): string | undefined => {
  const host = url.hostname.toLowerCase();

  if (
    host !== 'dai.ly' &&
    host !== 'dailymotion.com' &&
    !host.endsWith('.dailymotion.com')
  ) {
    return undefined;
  }

  const segments = getPathSegments(url);
  const segment =
    host === 'dai.ly' ? segments[0] : getSegmentAfter(segments, 'video');

  return stripNonAlphaNumericSuffix(segment);
};

const parseYoukuIdPermissive = (url: URL): string | undefined => {
  const host = url.hostname.toLowerCase();

  if (host !== 'youku.com' && !host.endsWith('.youku.com')) return undefined;

  const segments = getPathSegments(url);
  const videoIdParam = url.searchParams.get('VideoIDS') ?? undefined;
  const pathId =
    getSegmentAfter(segments, 'embed') ??
    getSegmentAfter(segments, 'sid') ??
    segments
      .find((segment) => segment.startsWith('id_'))
      ?.slice('id_'.length)
      .split('.')[0];

  return stripNonAlphaNumericSuffix(videoIdParam ?? pathId);
};

const parseCoubIdPermissive = (url: URL): string | undefined => {
  const host = url.hostname.toLowerCase();

  if (host !== 'coub.com' && !host.endsWith('.coub.com')) return undefined;

  const segments = getPathSegments(url);
  const id =
    getSegmentAfter(segments, 'view') ?? getSegmentAfter(segments, 'embed');

  return id && ALPHANUMERIC_ID.test(id) ? id : undefined;
};

const parseTwitterIdPermissive = (url: URL): string | undefined => {
  const bareHost = url.hostname
    .toLowerCase()
    .replace(/^(?:m|mobile|www)\./, '');

  if (bareHost !== 'x.com' && bareHost !== 'twitter.com') return undefined;

  const rawSegments = getPathSegments(url);
  const hashSegments = url.hash.startsWith('#!/')
    ? url.hash.slice(3).split('/').filter(Boolean)
    : [];
  const segments = rawSegments.length > 0 ? rawSegments : hashSegments;

  if (segments[0] === 'i' && segments[1] === 'web') {
    const id =
      segments[2] === 'status' || segments[2] === 'statuses'
        ? segments[3]
        : undefined;

    return id && NUMERIC_ID.test(id) ? id : undefined;
  }

  if (
    /^\w+$/.test(segments[0] ?? '') &&
    (segments[1] === 'status' || segments[1] === 'statuses') &&
    segments[2] &&
    NUMERIC_ID.test(segments[2])
  ) {
    return segments[2];
  }

  return undefined;
};

const readStrictTweetId = (path: readonly string[]) => {
  const status =
    path[0] === 'i' && path[1] === 'web' ? path.slice(2) : path.slice(1);

  return /^\w+$/.test(path[0] ?? '') &&
    status[0] === 'status' &&
    (status.length === 2 ||
      (status.length === 4 &&
        ['photo', 'video'].includes(status[2]) &&
        NUMERIC_ID.test(status[3])))
    ? status[1]
    : undefined;
};

export const formatVimeoEmbedUrl = (id: string, hash?: string) =>
  `${PROVIDER_EMBED_BASES.vimeo}${id}${hash ? `?h=${encodeURIComponent(hash)}` : ''}`;

export const parseMediaEmbedUrlInternal = (
  url: string
): ParsedMediaEmbed | undefined => {
  const parsed = parseHttpUrl(url);

  if (!parsed) return undefined;

  const tweetId = parseTwitterIdPermissive(parsed);

  if (tweetId) {
    return {
      id: tweetId,
      kind: 'tweet',
      provider: 'twitter',
      url,
    };
  }

  const youtubeId = parseYoutubeIdPermissive(parsed);

  if (youtubeId) {
    const start = parseYoutubeStartSeconds(parsed);
    const embedUrl = `${PROVIDER_EMBED_BASES.youtube}${youtubeId}${start ? `?start=${start}` : ''}`;

    return {
      id: youtubeId,
      kind: 'video',
      provider: 'youtube',
      sourceUrl: embedUrl === url ? undefined : url,
      url: embedUrl,
    };
  }

  const vimeo = parseVimeoPermissive(parsed);

  if (vimeo) {
    const embedUrl = formatVimeoEmbedUrl(vimeo.id, vimeo.hash);

    return {
      id: vimeo.id,
      kind: 'video',
      provider: 'vimeo',
      sourceUrl: embedUrl === url ? undefined : url,
      url: embedUrl,
    };
  }

  const dailymotionId = parseDailymotionIdPermissive(parsed);

  if (dailymotionId) {
    const embedUrl = `${PROVIDER_EMBED_BASES.dailymotion}${dailymotionId}`;

    return {
      id: dailymotionId,
      kind: 'video',
      provider: 'dailymotion',
      sourceUrl: embedUrl === url ? undefined : url,
      url: embedUrl,
    };
  }

  const youkuId = parseYoukuIdPermissive(parsed);

  if (youkuId) {
    const embedUrl = `${PROVIDER_EMBED_BASES.youku}${youkuId}`;

    return {
      id: youkuId,
      kind: 'video',
      provider: 'youku',
      sourceUrl: embedUrl === url ? undefined : url,
      url: embedUrl,
    };
  }

  const coubId = parseCoubIdPermissive(parsed);

  if (coubId) {
    const embedUrl = `${PROVIDER_EMBED_BASES.coub}${coubId}`;

    return {
      id: coubId,
      kind: 'video',
      provider: 'coub',
      sourceUrl: embedUrl === url ? undefined : url,
      url: embedUrl,
    };
  }

  return undefined;
};

export const parseExactProviderLink = (
  text: string
): StrictProviderLink | undefined => {
  let url: URL;

  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (
    url.href.toLowerCase() !== text.toLowerCase() ||
    !ALLOWED_PROTOCOLS.has(url.protocol) ||
    url.username ||
    url.password ||
    url.port
  ) {
    return undefined;
  }

  const bareHost = url.hostname.replace(/^(?:m|mobile|www)\./, '');
  const host = PREFIXED_HOSTS.has(bareHost) ? bareHost : url.hostname;
  const path = url.pathname.slice(1).replace(/\/$/, '').split('/');

  if (path.includes('')) return undefined;

  const youtube = readStrictYoutubeId(host, path, url);

  if (youtube !== undefined) {
    if (!isValidYoutubeId(youtube)) return undefined;

    const rawStart =
      url.searchParams.get('t') ??
      url.searchParams.get('start') ??
      new URLSearchParams(url.hash.slice(1)).get('t');
    const startSeconds = parseYoutubeStartSeconds(url);

    return {
      embedUrl: `${PROVIDER_EMBED_BASES.youtube}${youtube}${startSeconds ? `?start=${startSeconds}` : ''}`,
      id: youtube,
      provider: 'youtube',
      url: `https://www.youtube.com/watch?v=${youtube}${rawStart ? `&t=${encodeURIComponent(rawStart)}` : ''}`,
    };
  }

  const [first, second, third] = path;

  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const queryHash = readVimeoHashParam(url, true);
    const vimeo =
      host === 'vimeo.com'
        ? parseVimeoTail(first, second, third, queryHash, true)
        : first === 'video'
          ? parseVimeoTail(second, undefined, third, queryHash, true)
          : undefined;

    if (vimeo) {
      return {
        embedUrl: formatVimeoEmbedUrl(vimeo.id, vimeo.hash),
        id: vimeo.id,
        provider: 'vimeo',
        url: `https://vimeo.com/${vimeo.id}${vimeo.hash ? `/${encodeURIComponent(vimeo.hash)}` : ''}`,
      };
    }

    return undefined;
  }

  if (
    (host === 'dailymotion.com' &&
      path.length === 2 &&
      first === 'video' &&
      ALPHANUMERIC_ID.test(second)) ||
    (host === 'dai.ly' && path.length === 1 && ALPHANUMERIC_ID.test(first))
  ) {
    const id = host === 'dai.ly' ? first : second;

    return {
      embedUrl: `${PROVIDER_EMBED_BASES.dailymotion}${id}`,
      id,
      provider: 'dailymotion',
      url: `https://www.dailymotion.com/video/${id}`,
    };
  }

  const youku =
    host === 'v.youku.com' && path.length === 2 && first === 'v_show'
      ? /^id_([a-z\d]+)(?:==)?\.html$/i.exec(second)?.[1]
      : undefined;

  if (youku) {
    return {
      embedUrl: `${PROVIDER_EMBED_BASES.youku}${youku}`,
      id: youku,
      provider: 'youku',
      url: `https://v.youku.com/v_show/id_${youku}.html`,
    };
  }

  if (
    host === 'coub.com' &&
    path.length === 2 &&
    (first === 'view' || first === 'embed') &&
    ALPHANUMERIC_ID.test(second)
  ) {
    return {
      embedUrl: `${PROVIDER_EMBED_BASES.coub}${second}`,
      id: second,
      provider: 'coub',
      url: `https://coub.com/view/${second}`,
    };
  }

  const tweet =
    host === 'x.com' || host === 'twitter.com'
      ? readStrictTweetId(path)
      : undefined;

  if (tweet !== undefined && NUMERIC_ID.test(tweet)) {
    const canonical = `https://x.com/i/status/${tweet}`;

    return {
      embedUrl: canonical,
      id: tweet,
      provider: 'twitter',
      url: canonical,
    };
  }

  return undefined;
};
