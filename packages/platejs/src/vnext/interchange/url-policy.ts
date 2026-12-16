import { decodeHtmlEntities } from '../core';
import { decodeCssEscapeAt } from './css-safety';
import type { InterchangeUrlDecision, InterchangeUrlRole } from './types';

const SCHEME = /^([a-z][a-z\d+.-]*):/iu;
const CANONICAL_BLOB_URI = /^blob:[0-9a-f]{64}$/;
const SHA256_BLOB_URI = /^blob:sha256:[0-9a-f]{64}$/;
const RASTER_DATA_URL =
  /^data:image\/(?:avif|bmp|gif|ico|jpe?g|png|webp|x-icon);base64,[a-z\d+/]+={0,2}$/iu;

// Script-capable destinations a reader must never open, whatever the app allows.
const NAVIGATION_FLOOR = new Set([
  'blob',
  'data',
  'filesystem',
  'javascript',
  'jscript',
  'livescript',
  'vbscript',
]);
const WEB_SCHEMES = new Set(['http', 'https']);
const BARE_AUTOLINK_LITERAL_RE = /^https?:\/\/[^\s<>\\]+$/i;
const SCRIPT_SCHEME = /^(?:javascript|jscript|livescript|vbscript):/iu;
const DANGEROUS_DATA_SCHEME = /^data:/iu;
const CSS_RESOURCE_CARRIER_RE =
  /(?:(?:url|-webkit-image-set|image-set|src)\(|@import)/iu;
const ANY_DANGEROUS_SCHEME_RE =
  /(?:javascript|jscript|livescript|vbscript|data):/iu;
const SRCSET_DESCRIPTOR_RE = /^(?:[1-9]\d*w|(?:\d+(?:\.\d+)?|\.\d+)x)$/i;
const UNICODE_WS_OR_INVISIBLE_RE = /[\s\p{Cf}\u180E]/u;
const INVISIBLE_FORMAT_RE = /[\p{Cf}\u180E\u2028\u2029]/u;

const isIgnoredUrlCode = (code: number, ch: string): boolean =>
  code <= 0x20 ||
  (code >= 0x7f && code <= 0x9f) ||
  UNICODE_WS_OR_INVISIBLE_RE.test(ch);

/** Whether `raw` contains any ASCII control character (`0x00..0x1f` or `0x7f`). */
export const hasAsciiControl = (raw: string): boolean => {
  for (let index = 0; index < raw.length; index += 1) {
    const code = raw.charCodeAt(index);

    if (code <= 0x1f || code === 0x7f) return true;
  }

  return false;
};

/**
 * Whether `value` is a base64-encoded raster `data:image/*` URL
 * (`avif`, `bmp`, `gif`, `ico`, `jpeg`, `jpg`, `png`, `webp`, `x-icon`).
 * Never allows `image/svg+xml`.
 */
export const isSafeRasterDataImageUrl = (value: unknown): boolean =>
  typeof value === 'string' &&
  !hasAsciiControl(value) &&
  RASTER_DATA_URL.test(value);

/** Decodes nested HTML entities up to `maxPasses` until stable. */
const decodeHtmlEntitiesIteratively = (raw: string, maxPasses = 5): string => {
  let cur = raw;

  for (let pass = 0; pass < maxPasses; pass += 1) {
    if (!cur.includes('&')) break;
    const next = decodeHtmlEntities(cur);

    if (next === cur) break;
    cur = next;
  }

  return cur;
};

const decodeCssEscapesForUrlProbe = (raw: string): string => {
  if (!raw.includes('\\')) return raw;
  let out = '';
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === '\\') {
      const escaped = decodeCssEscapeAt(raw, i);
      if (escaped) {
        out += escaped.char;
        i = escaped.end;
      } else {
        i += raw[i + 1] === '\r' && raw[i + 2] === '\n' ? 3 : 2;
      }
      continue;
    }
    out += raw[i];
    i += 1;
  }
  return out;
};

/** Strips ASCII controls, Unicode whitespace, BOM, and zero-width format characters. */
const stripUnicodeWhitespaceAndControls = (raw: string): string => {
  let out = '';

  for (let index = 0; index < raw.length; index += 1) {
    const ch = raw[index];

    if (!isIgnoredUrlCode(raw.charCodeAt(index), ch)) {
      out += ch;
    }
  }

  return out;
};

const stripAllCssComments = (raw: string): string =>
  raw.includes('/*') ? raw.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '') : raw;

/**
 * Whether `raw` encodes a script, non-raster `data:`, or CSS resource
 * (`url()`, `image-set()`, `src()`, `@import`) dangerous scheme after iterative
 * HTML entity decoding, CSS comment/escape decoding, and whitespace/BOM stripping.
 */
export const hasDangerousUrlScheme = (raw: string): boolean => {
  const decoded = decodeHtmlEntitiesIteratively(raw);
  const compact = stripUnicodeWhitespaceAndControls(decoded);

  if (SCRIPT_SCHEME.test(compact)) return true;
  if (
    DANGEROUS_DATA_SCHEME.test(compact) &&
    (hasAsciiControl(raw) ||
      INVISIBLE_FORMAT_RE.test(raw) ||
      !isSafeRasterDataImageUrl(trimAsciiSpaces(raw)))
  ) {
    return true;
  }
  const cssProbed = stripUnicodeWhitespaceAndControls(
    stripAllCssComments(
      decodeCssEscapesForUrlProbe(stripAllCssComments(decoded))
    )
  );
  if (
    (CSS_RESOURCE_CARRIER_RE.test(compact) &&
      ANY_DANGEROUS_SCHEME_RE.test(compact)) ||
    (CSS_RESOURCE_CARRIER_RE.test(cssProbed) &&
      ANY_DANGEROUS_SCHEME_RE.test(cssProbed))
  ) {
    return true;
  }
  if (decoded.includes('&') && decodeHtmlEntities(decoded) !== decoded) {
    return true;
  }

  return false;
};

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

const WEB_AUTHORITY_RE = /^https?:\/\/[^/?#]/iu;

const isValidAbsoluteUrl = (url: string, scheme: string): boolean => {
  if (WEB_SCHEMES.has(scheme) && !WEB_AUTHORITY_RE.test(url)) return false;
  try {
    const parsed = new URL(url);
    return WEB_SCHEMES.has(scheme)
      ? parsed.protocol === `${scheme}:` && parsed.host.length > 0
      : parsed.protocol !== '';
  } catch {
    return false;
  }
};

const isSafeBlobUrl = (url: string, allowedOrigin?: string): boolean => {
  if (CANONICAL_BLOB_URI.test(url) || SHA256_BLOB_URI.test(url)) return true;
  if (!allowedOrigin) return false;

  const inner = url.slice('blob:'.length);
  const innerScheme = SCHEME.exec(inner)?.[1]?.toLowerCase();

  if (
    !innerScheme ||
    !WEB_SCHEMES.has(innerScheme) ||
    !isValidAbsoluteUrl(inner, innerScheme)
  ) {
    return false;
  }

  try {
    return new URL(inner).origin === allowedOrigin;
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

const extractSchemeProbe = (value: string): string => {
  const sepIndex = value.search(/[/?#]/u);
  const head = sepIndex === -1 ? value : value.slice(0, sepIndex);

  return stripUnicodeWhitespaceAndControls(head);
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
  options: Readonly<{
    allowedSchemes?: readonly string[];
    origin?: string;
  }> = {}
): InterchangeUrlDecision => {
  const url = trimAsciiSpaces(value);

  if (url === '') return Object.freeze({ ok: false, reason: 'empty' });
  if (isMalformedUrl(url)) {
    return Object.freeze({ ok: false, reason: 'malformed' });
  }

  const decoded = decodeHtmlEntitiesIteratively(url);

  if (decoded.includes('&') && decodeHtmlEntities(decoded) !== decoded) {
    return Object.freeze({ ok: false, reason: 'malformed' });
  }

  const hasMalformedDecoded =
    isMalformedUrl(decoded) ||
    isMalformedUrl(decoded.trim()) ||
    INVISIBLE_FORMAT_RE.test(url) ||
    INVISIBLE_FORMAT_RE.test(decoded) ||
    url !== url.trim() ||
    decoded !== decoded.trim();

  const headProbe = extractSchemeProbe(decoded);
  const decodedScheme = SCHEME.exec(headProbe)?.[1]?.toLowerCase();
  const literalScheme = SCHEME.exec(url)?.[1]?.toLowerCase();
  const scheme = decodedScheme ?? literalScheme;

  if (scheme === undefined) {
    // A colon before any `/`, `?`, or `#` is a scheme, never a relative path.
    if (/^[^/?#]*:/u.test(url) || /^[^/?#]*:/u.test(headProbe)) {
      return Object.freeze({ ok: false, reason: 'malformed' });
    }
    if (hasMalformedDecoded || /\s/u.test(url) || /\s/u.test(decoded)) {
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
          (scheme === 'blob' && isSafeBlobUrl(url, options.origin)) ||
          (scheme === 'data' && isSafeRasterDataImageUrl(url))
        );
      }
      case 'embed': {
        return WEB_SCHEMES.has(scheme);
      }
      default: {
        return (
          WEB_SCHEMES.has(scheme) ||
          (scheme === 'blob' && isSafeBlobUrl(url, options.origin))
        );
      }
    }
  })();

  if (!allowed) return Object.freeze({ ok: false, reason: 'scheme' });
  if (
    literalScheme !== scheme ||
    hasMalformedDecoded ||
    (scheme !== 'data' && !isValidAbsoluteUrl(url, scheme))
  ) {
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
  const decoded = decodeHtmlEntitiesIteratively(url);
  const compact = stripUnicodeWhitespaceAndControls(decoded);

  return SCRIPT_SCHEME.test(compact);
};

/**
 * Whether a navigation destination could run script: a floor scheme such as
 * `javascript:`, `data:` or `blob:`, including control- or entity-obfuscated forms.
 */
export const isScriptCapableUrl = (url: string): boolean => {
  const decoded = decodeHtmlEntitiesIteratively(url);
  const scheme = SCHEME.exec(extractSchemeProbe(decoded))?.[1]?.toLowerCase();

  return scheme !== undefined && NAVIGATION_FLOOR.has(scheme);
};

export type ParsedSrcsetCandidate = Readonly<{
  descriptor: string;
  url: string;
}>;

/** Parses an HTML `srcset` attribute and validates each descriptor token. */
export const parseInterchangeSrcset = (
  raw: string
):
  | Readonly<{ candidates: readonly ParsedSrcsetCandidate[]; ok: true }>
  | Readonly<{ ok: false }> => {
  if (typeof raw !== 'string' || hasAsciiControl(raw)) return { ok: false };
  const n = raw.length;
  let i = 0;
  const candidates: ParsedSrcsetCandidate[] = [];
  const isWs = (c: number) =>
    c === 32 || c === 9 || c === 10 || c === 12 || c === 13;

  while (i < n) {
    while (i < n && (isWs(raw.charCodeAt(i)) || raw.charCodeAt(i) === 44)) {
      i += 1;
    }
    if (i >= n) break;
    const urlStart = i;
    while (i < n && !isWs(raw.charCodeAt(i))) i += 1;
    let urlEnd = i;
    let endedWithComma = false;
    while (urlEnd > urlStart && raw.charCodeAt(urlEnd - 1) === 44) {
      urlEnd -= 1;
      endedWithComma = true;
    }
    const url = raw.slice(urlStart, urlEnd);
    let descriptor = '';
    if (!endedWithComma) {
      const descStart = i;
      let parenDepth = 0;
      while (i < n) {
        const ch = raw.charCodeAt(i);
        if (ch === 40) parenDepth += 1;
        else if (ch === 41 && parenDepth > 0) parenDepth -= 1;
        else if (ch === 44 && parenDepth === 0) break;
        i += 1;
      }
      descriptor = raw.slice(descStart, i).trim();
      if (i < n && raw.charCodeAt(i) === 44) i += 1;
    }
    if (descriptor.length > 0 && !SRCSET_DESCRIPTOR_RE.test(descriptor)) {
      return { ok: false };
    }
    if (url.length > 0) candidates.push({ descriptor, url });
  }

  return candidates.length > 0 ? { candidates, ok: true } : { ok: false };
};

/** Validates and normalizes an HTML `srcset` attribute through `decideInterchangeUrl`. */
export const sanitizeInterchangeSrcset = (
  raw: string,
  role: InterchangeUrlRole = 'image'
): string | null => {
  const parsed = parseInterchangeSrcset(raw);
  if (!parsed.ok) return null;
  const out: string[] = [];
  for (const candidate of parsed.candidates) {
    const decision = decideInterchangeUrl(role, candidate.url);
    if (!decision.ok) return null;
    out.push(
      candidate.descriptor
        ? `${decision.url} ${candidate.descriptor}`
        : decision.url
    );
  }
  return out.join(', ');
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

  if (
    trimmed === '' ||
    trimmed !== trimmed.trim() ||
    INVISIBLE_FORMAT_RE.test(trimmed) ||
    isMalformedUrl(trimmed)
  ) {
    return undefined;
  }

  return encodeInterchangeUrlInput(trimmed);
};
