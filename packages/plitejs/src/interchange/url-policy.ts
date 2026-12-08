import type { InterchangeUrlDecision, InterchangeUrlRole } from './types';

const SCHEME = /^([a-z][a-z\d+.-]*):/iu;
const CANONICAL_BLOB_URI = /^blob:[0-9a-f]{64}$/;
const RASTER_DATA_URL =
  /^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[a-z\d+/]*={0,2}$/iu;

// Script-capable destinations a reader must never open, whatever the app allows.
const NAVIGATION_FLOOR = new Set([
  'blob',
  'data',
  'filesystem',
  'javascript',
  'vbscript',
]);
const WEB_SCHEMES = new Set(['http', 'https']);
const BARE_AUTOLINK_LITERAL_RE = /^https?:\/\/[^\s<>\\]+$/i;
const SCRIPT_SCHEME = /^(?:javascript|vbscript):/iu;
const URL_TAB_OR_NEWLINE = /[\t\n\r]/gu;

// Browsers drop controls inside URLs and read `\` as `/`, which turns
// `java\tscript:` into a script URL and `\\host` into another origin.
const isMalformedUrl = (url: string): boolean => {
  for (let index = 0; index < url.length; index += 1) {
    const code = url.charCodeAt(index);

    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x5c) {
      return true;
    }
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = url.charCodeAt(index + 1);

      if (!(next >= 0xdc_00 && next <= 0xdf_ff)) return true;
      index += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      return true;
    }
  }

  return url.startsWith('//');
};

const isValidAbsoluteUrl = (url: string): boolean => {
  try {
    return new URL(url).protocol !== '';
  } catch {
    return false;
  }
};

const trimAsciiSpaces = (value: string): string => {
  let start = 0;
  let end = value.length;

  while (start < end && value.charCodeAt(start) === 0x20) start += 1;
  while (end > start && value.charCodeAt(end - 1) === 0x20) end -= 1;

  return start === 0 && end === value.length ? value : value.slice(start, end);
};

/**
 * Decide whether `value` may be an active destination for `role`. Only
 * surrounding ASCII spaces are trimmed; escapes are not decoded again and
 * relative URLs keep their meaning. `allowedSchemes` narrows navigation
 * schemes above the invariant script-capable floor.
 */
export const decideInterchangeUrl = (
  role: InterchangeUrlRole,
  value: string,
  options: Readonly<{ allowedSchemes?: readonly string[] }> = {}
): InterchangeUrlDecision => {
  const url = trimAsciiSpaces(value);

  if (url === '') return Object.freeze({ ok: false, reason: 'empty' });
  if (isMalformedUrl(url)) {
    return Object.freeze({ ok: false, reason: 'malformed' });
  }

  const scheme = SCHEME.exec(url)?.[1]?.toLowerCase();

  if (scheme === undefined) {
    // A colon before any `/`, `?`, or `#` is a scheme, never a relative path.
    if (/^[^/?#]*:/u.test(url)) {
      return Object.freeze({ ok: false, reason: 'malformed' });
    }

    return role === 'embed'
      ? Object.freeze({ ok: false, reason: 'scheme' })
      : Object.freeze({ ok: true, url });
  }

  const allowed = (() => {
    switch (role) {
      case 'navigation': {
        return (
          !NAVIGATION_FLOOR.has(scheme) &&
          (options.allowedSchemes?.some(
            (allowedScheme) => allowedScheme.toLowerCase() === scheme
          ) ??
            true)
        );
      }
      case 'image': {
        return (
          WEB_SCHEMES.has(scheme) ||
          scheme === 'blob' ||
          (scheme === 'data' && RASTER_DATA_URL.test(url))
        );
      }
      case 'embed': {
        return WEB_SCHEMES.has(scheme);
      }
      default: {
        return WEB_SCHEMES.has(scheme) || scheme === 'blob';
      }
    }
  })();

  if (!allowed) return Object.freeze({ ok: false, reason: 'scheme' });
  if (scheme !== 'data' && !isValidAbsoluteUrl(url)) {
    return Object.freeze({ ok: false, reason: 'malformed' });
  }

  return Object.freeze({ ok: true, url });
};

/**
 * Schema validator for a stored URL of `role`. The empty string is an inert,
 * unresolved value; every other value must meet the role's floor.
 */
export const isStoredInterchangeUrl =
  (role: InterchangeUrlRole) =>
  (value: unknown): value is string =>
    typeof value === 'string' &&
    (value === '' || decideInterchangeUrl(role, value).ok);

/**
 * Whether `url` runs script when followed or loaded. Browsers skip leading
 * controls and drop tabs and newlines inside a URL, so `java\tscript:` counts.
 */
export const isScriptUrl = (url: string): boolean => {
  const collapsed = url.replaceAll(URL_TAB_OR_NEWLINE, '');
  let start = 0;

  while (start < collapsed.length && collapsed.charCodeAt(start) <= 0x20) {
    start += 1;
  }

  return SCRIPT_SCHEME.test(collapsed.slice(start));
};

/**
 * Whether a navigation destination could run script: a floor scheme such as
 * `javascript:`, `data:` or `blob:`, or a script scheme hidden by controls.
 */
export const isScriptCapableUrl = (url: string): boolean => {
  if (isScriptUrl(url)) return true;
  const decision = decideInterchangeUrl('navigation', url);

  return !decision.ok && decision.reason === 'scheme';
};

/**
 * Whether `value` is a canonical content-addressed blob URI (`blob:<64-lowercase-hex>`),
 * disjoint from ephemeral browser `URL.createObjectURL` strings.
 */
export const isCanonicalBlobUri = (value: unknown): value is string =>
  typeof value === 'string' && CANONICAL_BLOB_URI.test(value);

/** Whether `url` is a bare `http://` or `https://` autolink literal. */
export const isBareAutolinkLiteral = (url: string): boolean =>
  BARE_AUTOLINK_LITERAL_RE.test(url);

/**
 * Percent-encodes raw characters outside existing `%XX` escapes so pasted or
 * typed URLs stay valid without double-encoding percent escapes.
 */
export const encodeInterchangeUrlInput = (url: string): string => {
  try {
    return url
      .split(/(%[\dA-Fa-f]{2})/)
      .map((part) =>
        /^%[\dA-Fa-f]{2}$/.test(part)
          ? part
          : encodeURI(part).replaceAll('%25', '%')
      )
      .join('');
  } catch (error) {
    if (error instanceof URIError) return url;
    throw error;
  }
};

/**
 * Trims surrounding ASCII spaces and rejects empty or malformed raw URL input
 * before encoding safe internal spaces and non-ASCII characters.
 */
export const encodeSafeInterchangeUrlInput = (
  url: string
): string | undefined => {
  const trimmed = trimAsciiSpaces(url);

  if (trimmed === '' || isMalformedUrl(trimmed)) return undefined;

  return encodeInterchangeUrlInput(trimmed);
};
