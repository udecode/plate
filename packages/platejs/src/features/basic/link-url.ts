import { decodeHtmlEntities } from '../../core/render-values';

export const DEFAULT_LINK_ALLOWED_SCHEMES: readonly string[] =
  /*#__PURE__*/
  Object.freeze(['http', 'https', 'mailto', 'tel']);

const LINK_NAVIGATION_FLOOR =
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
const DRAFT_SCHEME_RE = /^([a-z][a-z\d+.-]*):/iu;
const DRAFT_HIERARCHICAL_RE = /^[a-z][a-z\d+.-]*:\/\//iu;
const DRAFT_RELATIVE_RE = /^(?:[#/?]|\.{1,2}\/)/u;
const DRAFT_WEB_WITHOUT_SLASHES_RE = /^https?:(?!\/\/)/iu;
const DRAFT_EMAIL_RE = /^[^\s#/:?@]+@[^\s#/:?@]+\.[^\s#/:?@]+$/u;
const DRAFT_LOCALHOST_RE = /^localhost(?::\d+)?(?:[#/?][^\t\n\r]*)?$/iu;
const DRAFT_HOST_RE =
  /^(?:(?:\d{1,3}\.){3}\d{1,3}|(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:\p{L}{2,}|xn--[a-z\d-]+))(?::\d+)?(?:[#/?][^\t\n\r]*)?$/iu;
const LINK_INVISIBLE_FORMAT_RE = /[\p{Cf}\u180E\u2028\u2029]/u;

function hasAsciiControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function trimAsciiSpaces(raw: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end && raw.charCodeAt(start) === 0x20) start += 1;
  while (end > start && raw.charCodeAt(end - 1) === 0x20) end -= 1;
  return raw.slice(start, end);
}

function isMalformedLinkUrl(raw: string): boolean {
  return (
    hasAsciiControlChar(raw) ||
    raw.includes('\\') ||
    raw.startsWith('//') ||
    LINK_INVISIBLE_FORMAT_RE.test(raw)
  );
}

function encodeSafeLinkUrlInput(raw: string): string | undefined {
  const trimmed = trimAsciiSpaces(raw);
  if (
    trimmed === '' ||
    trimmed !== trimmed.trim() ||
    isMalformedLinkUrl(trimmed)
  ) {
    return undefined;
  }
  try {
    return trimmed
      .split(/(%[\dA-Fa-f]{2})/)
      .map((part) =>
        /^%[\dA-Fa-f]{2}$/.test(part)
          ? part
          : encodeURI(part).replaceAll('%25', '%')
      )
      .join('');
  } catch (error) {
    if (error instanceof URIError) return undefined;
    throw error;
  }
}

function isScriptCapableLinkUrl(raw: string): boolean {
  let decoded = raw;
  for (let i = 0; i < 5; i += 1) {
    const next = decodeHtmlEntities(decoded);
    if (next === decoded) break;
    decoded = next;
  }
  let compact = '';
  for (const ch of decoded) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      code <= 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      /[\s\p{Cf}\u180E]/u.test(ch)
    ) {
      continue;
    }
    compact += ch;
  }
  const scheme = DRAFT_SCHEME_RE.exec(compact)?.[1]?.toLowerCase();
  return scheme !== undefined && LINK_NAVIGATION_FLOOR.has(scheme);
}

function decideNavigationLinkUrl(
  value: string,
  allowedSchemes: readonly string[]
):
  | Readonly<{ ok: true; url: string }>
  | Readonly<{ ok: false; reason: 'empty' | 'malformed' | 'scheme' }> {
  const url = trimAsciiSpaces(value);
  if (url === '') return { ok: false, reason: 'empty' };
  if (isMalformedLinkUrl(url) || url !== url.trim()) {
    return { ok: false, reason: 'malformed' };
  }
  if (isScriptCapableLinkUrl(url)) {
    return { ok: false, reason: 'scheme' };
  }
  const scheme = DRAFT_SCHEME_RE.exec(url)?.[1]?.toLowerCase();
  if (scheme === undefined) {
    if (/^[^/?#]*:/u.test(url) || /\s/u.test(url)) {
      return { ok: false, reason: 'malformed' };
    }
    return { ok: true, url };
  }
  if (
    LINK_NAVIGATION_FLOOR.has(scheme) ||
    !allowedSchemes.some((allowed) => allowed.toLowerCase() === scheme)
  ) {
    return { ok: false, reason: 'scheme' };
  }
  if (
    (scheme === 'http' || scheme === 'https') &&
    !DRAFT_HIERARCHICAL_RE.test(url)
  ) {
    return { ok: false, reason: 'malformed' };
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol.slice(0, -1).toLowerCase() !== scheme) {
      return { ok: false, reason: 'malformed' };
    }
    if (
      (scheme === 'http' || scheme === 'https') &&
      (!parsed.hostname || /\s/.test(url))
    ) {
      return { ok: false, reason: 'malformed' };
    }
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  return { ok: true, url };
}

export function resolveLinkAllowedSchemes(
  stateOrStore: unknown,
  options?: unknown
): readonly string[] {
  const fromStore =
    stateOrStore &&
    typeof stateOrStore === 'object' &&
    typeof (stateOrStore as { readonly get?: unknown }).get === 'function'
      ? (stateOrStore as { readonly get: (key: string) => unknown }).get(
          'allowedSchemes'
        )
      : undefined;
  if (Array.isArray(fromStore)) {
    return fromStore.filter((s): s is string => typeof s === 'string');
  }
  const optRec =
    options && typeof options === 'object'
      ? (options as {
          readonly allowedSchemes?: unknown;
          readonly initialState?: { readonly allowedSchemes?: unknown };
        })
      : undefined;
  const fromOpts =
    optRec?.allowedSchemes ?? optRec?.initialState?.allowedSchemes;
  if (Array.isArray(fromOpts)) {
    return fromOpts.filter((s): s is string => typeof s === 'string');
  }
  return DEFAULT_LINK_ALLOWED_SCHEMES;
}

export function parseLinkDraftUrl(
  rawInput: string,
  allowedSchemes: readonly string[] = DEFAULT_LINK_ALLOWED_SCHEMES
):
  | Readonly<{ ok: true; url: string }>
  | Readonly<{ ok: false; reason: 'disallowed' | 'empty' | 'invalid' }> {
  const draft = rawInput.trim();
  if (!draft) return { ok: false, reason: 'empty' };
  if (draft.startsWith('//') || DRAFT_WEB_WITHOUT_SLASHES_RE.test(draft)) {
    return { ok: false, reason: 'invalid' };
  }

  let candidate: string | undefined;
  if (DRAFT_RELATIVE_RE.test(draft) || DRAFT_HIERARCHICAL_RE.test(draft)) {
    candidate = draft;
  } else {
    const scheme = DRAFT_SCHEME_RE.exec(draft)?.[1]?.toLowerCase();
    if (
      scheme !== undefined &&
      (allowedSchemes.some((allowed) => allowed.toLowerCase() === scheme) ||
        DEFAULT_LINK_ALLOWED_SCHEMES.includes(scheme))
    ) {
      candidate = draft;
    } else if (isScriptCapableLinkUrl(draft)) {
      candidate = draft;
    } else if (DRAFT_EMAIL_RE.test(draft)) {
      candidate = `mailto:${draft}`;
    } else if (DRAFT_LOCALHOST_RE.test(draft)) {
      candidate = `http://${draft}`;
    } else if (DRAFT_HOST_RE.test(draft)) {
      candidate = `https://${draft}`;
    }
  }

  if (candidate === undefined) return { ok: false, reason: 'invalid' };

  const encoded = encodeSafeLinkUrlInput(candidate);
  if (encoded === undefined) return { ok: false, reason: 'invalid' };

  const decision = decideNavigationLinkUrl(encoded, allowedSchemes);
  if (decision.ok) return { ok: true, url: decision.url };
  return {
    ok: false,
    reason: decision.reason === 'scheme' ? 'disallowed' : 'invalid',
  };
}

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc_00 || next > 0xdf_ff) return true;
      i += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      return true;
    }
  }
  return false;
}

export function admitLinkUrl(
  rawUrl: string,
  allowedSchemes: readonly string[] = DEFAULT_LINK_ALLOWED_SCHEMES
): string | null {
  if (hasLoneSurrogate(rawUrl)) return null;
  const encoded = encodeSafeLinkUrlInput(rawUrl);
  if (encoded === undefined) return null;
  const decision = decideNavigationLinkUrl(encoded, allowedSchemes);
  return decision.ok ? decision.url : null;
}
