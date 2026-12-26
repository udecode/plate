import {
  decodeHtmlEntities,
  decodeUrlEntities,
  urlHead,
  stripCssComments,
  splitSrcsetCandidates,
  hasAsciiControl as hasControl,
} from '../html/html-scan';
import { decodeCssEscapeAt } from './css-safety';
/** URL security sink role governing allowed schemes and normalization. */
export type InterchangeUrlRole =
  | 'embed'
  | 'file'
  | 'image'
  | 'media'
  | 'navigation';

/** Outcome of evaluating a URL against an `InterchangeUrlRole`. */
export type InterchangeUrlDecision =
  | Readonly<{ ok: true; url: string }>
  | Readonly<{ ok: false; reason: 'empty' | 'malformed' | 'scheme' }>;

const SCHEME = /^([a-z][a-z\d+.-]*):/iu;
const CANONICAL_BLOB_URI = /^blob:[0-9a-f]{64}$/;
const SHA256_BLOB_URI = /^blob:sha256:[0-9a-f]{64}$/;
const RASTER_DATA_URL =
  /^data:image\/(?:avif|bmp|gif|ico|jpe?g|png|webp|x-icon);base64,[a-z\d+/]+={0,2}$/iu;

// Script-capable destinations a reader must never open, whatever the app allows.
const NAVIGATION_FLOOR =
  /*#__PURE__*/
  new Set([
    'blob',
    'data',
    'filesystem',
    'javascript',
    'jscript',
    'livescript',
    'vbscript',
  ]);
const WEB_SCHEMES =
  /*#__PURE__*/
  new Set(['http', 'https']);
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
export const hasAsciiControl = (raw: string): boolean => hasControl(raw);

/**
 * Whether `value` is a base64-encoded raster `data:image/*` URL
 * (`avif`, `bmp`, `gif`, `ico`, `jpeg`, `jpg`, `png`, `webp`, `x-icon`).
 * Never allows `image/svg+xml`.
 */
export const isSafeRasterDataImageUrl = (value: unknown): boolean =>
  typeof value === 'string' &&
  !hasAsciiControl(value) &&
  RASTER_DATA_URL.test(value);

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

/**
 * Whether `raw` encodes a script, non-raster `data:`, or CSS resource
 * (`url()`, `image-set()`, `src()`, `@import`) dangerous scheme after iterative
 * HTML entity decoding, CSS comment/escape decoding, and whitespace/BOM stripping.
 */
export const hasDangerousUrlScheme = (raw: string): boolean => {
  const decoded = decodeUrlEntities(raw);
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
    stripCssComments(decodeCssEscapesForUrlProbe(stripCssComments(decoded)))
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
// In Unicode mode the surrogate range matches only unpaired code units.
const isMalformedUrl = (url: string): boolean =>
  url.startsWith('//') ||
  hasControl(url, true) ||
  /[\\\uD800-\uDFFF]/u.test(url);

const WEB_AUTHORITY_RE = /^https?:\/\/[^/?#]/iu;

const isValidAbsoluteUrl = (
  url: string,
  scheme: string,
  origin?: string
): boolean => {
  if (WEB_SCHEMES.has(scheme) && !WEB_AUTHORITY_RE.test(url)) return false;
  try {
    const parsed = new URL(url);
    if (origin && parsed.origin !== origin) return false;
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

  return (
    !!innerScheme &&
    WEB_SCHEMES.has(innerScheme) &&
    isValidAbsoluteUrl(inner, innerScheme, allowedOrigin)
  );
};

const trimAsciiSpaces = (value: string): string => {
  let start = 0;
  let end = value.length;

  while (start < end && value.charCodeAt(start) === 0x20) start += 1;
  while (end > start && value.charCodeAt(end - 1) === 0x20) end -= 1;

  return start === 0 && end === value.length ? value : value.slice(start, end);
};

const extractSchemeProbe = (value: string): string =>
  stripUnicodeWhitespaceAndControls(urlHead(value));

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
  const reject = (reason: 'empty' | 'malformed' | 'scheme') =>
    Object.freeze({ ok: false, reason });

  if (url === '') return reject('empty');
  if (isMalformedUrl(url)) {
    return reject('malformed');
  }

  const decoded = decodeUrlEntities(url);

  if (decoded.includes('&') && decodeHtmlEntities(decoded) !== decoded) {
    return reject('malformed');
  }

  const hasMalformedDecoded =
    isMalformedUrl(decoded) ||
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
      return reject('malformed');
    }
    if (hasMalformedDecoded || /\s/u.test(url) || /\s/u.test(decoded)) {
      return reject('malformed');
    }

    return role === 'embed'
      ? reject('scheme')
      : Object.freeze({ ok: true, url });
  }

  const allowed =
    role === 'navigation'
      ? !NAVIGATION_FLOOR.has(scheme) &&
        (options.allowedSchemes?.some(
          (name) => name.toLowerCase() === scheme
        ) ??
          true)
      : WEB_SCHEMES.has(scheme) ||
        (role !== 'embed' &&
          scheme === 'blob' &&
          isSafeBlobUrl(url, options.origin)) ||
        (role === 'image' &&
          scheme === 'data' &&
          isSafeRasterDataImageUrl(url));

  if (!allowed) return reject('scheme');
  if (
    literalScheme !== scheme ||
    hasMalformedDecoded ||
    (scheme !== 'data' && !isValidAbsoluteUrl(url, scheme))
  ) {
    return reject('malformed');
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
  const decoded = decodeUrlEntities(url);
  const compact = stripUnicodeWhitespaceAndControls(decoded);

  return SCRIPT_SCHEME.test(compact);
};

/**
 * Whether a navigation destination could run script: a floor scheme such as
 * `javascript:`, `data:` or `blob:`, including control- or entity-obfuscated forms.
 */
export const isScriptCapableUrl = (url: string): boolean => {
  const decoded = decodeUrlEntities(url);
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
  const candidates = splitSrcsetCandidates(raw);
  // Parentheses are invalid in every descriptor, including those containing commas.
  for (const { descriptor } of candidates) {
    if (descriptor && !SRCSET_DESCRIPTOR_RE.test(descriptor)) {
      return { ok: false };
    }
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
 * Whether `value` is a canonical content-addressed blob URI (`blob:<64-lowercase-hex>`
 * or `blob:sha256:<64-lowercase-hex>`), disjoint from ephemeral browser `URL.createObjectURL` strings.
 */
export const isCanonicalBlobUri = (value: unknown): value is string =>
  typeof value === 'string' &&
  (CANONICAL_BLOB_URI.test(value) || SHA256_BLOB_URI.test(value));

export const isWellFormedBlobUrl = (url: string): boolean => {
  if (!/^blob:/i.test(url)) return false;
  if (
    hasControl(url, true) ||
    INVISIBLE_FORMAT_RE.test(url) ||
    /[\s\\\uD800-\uDFFF]/u.test(url)
  ) {
    return false;
  }
  const inner = url.slice(5);
  if (!inner) return false;
  if (/^null\/[^\s\\]+$/i.test(inner)) return true;
  if (!/^https?:\/\/[^/?#]/i.test(inner)) return false;
  try {
    const parsed = new URL(inner);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.host.length > 0 &&
      parsed.pathname.length > 1
    );
  } catch {
    return false;
  }
};

/** Whether `url` is a bare `http://` or `https://` autolink literal. */
export const isBareAutolinkLiteral = (url: string): boolean =>
  BARE_AUTOLINK_LITERAL_RE.test(url);

/**
 * Percent-encodes raw characters outside existing `%XX` escapes so pasted or
 * typed URLs stay valid without double-encoding percent escapes.
 */
export const encodeInterchangeUrlInput = (url: string): string => {
  try {
    return encodeURI(url).replaceAll('%25', '%');
  } catch (error) {
    if (error instanceof URIError) return url;
    throw error;
  }
};
