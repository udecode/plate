import { isString } from '../../core/plugin-utils';
import {
  DEFAULT_NAVIGATION_SCHEMES as DEFAULT_LINK_ALLOWED_SCHEMES,
  decideLinkInput,
  isScriptCapableUrl,
  schemeOf,
} from '../../interchange/url-policy';

const DRAFT_HIERARCHICAL_RE = /^[a-z][a-z\d+.-]*:\/\//iu;
const DRAFT_RELATIVE_RE = /^(?:[#/?]|\.{1,2}\/)/u;
const DRAFT_WEB_WITHOUT_SLASHES_RE = /^https?:(?!\/\/)/iu;
const DRAFT_EMAIL_RE = /^[^\s#/:?@]+@[^\s#/:?@]+\.[^\s#/:?@]+$/u;
const DRAFT_LOCALHOST_RE = /^localhost(?::\d+)?(?:[#/?][^\t\n\r]*)?$/iu;
const DRAFT_HOST_RE =
  /^(?:(?:\d{1,3}\.){3}\d{1,3}|(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:\p{L}{2,}|xn--[a-z\d-]+))(?::\d+)?(?:[#/?][^\t\n\r]*)?$/iu;

export function resolveLinkAllowedSchemes(
  store: Readonly<{ get: (key: string) => unknown }> | undefined,
  options: unknown
): readonly string[] {
  const own = options as
    | Readonly<{
        allowedSchemes?: unknown;
        initialState?: Readonly<{ allowedSchemes?: unknown }>;
      }>
    | undefined;
  const found = [
    store?.get('allowedSchemes'),
    own?.allowedSchemes ?? own?.initialState?.allowedSchemes,
  ].find(Array.isArray);
  return found?.filter(isString) ?? DEFAULT_LINK_ALLOWED_SCHEMES;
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
    const scheme = schemeOf(draft);
    if (
      scheme !== undefined &&
      (allowedSchemes.some((allowed) => allowed.toLowerCase() === scheme) ||
        DEFAULT_LINK_ALLOWED_SCHEMES.includes(scheme))
    ) {
      candidate = draft;
    } else if (isScriptCapableUrl(draft)) {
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

  const decision = decideLinkInput(candidate, allowedSchemes);
  if (decision.ok) return { ok: true, url: decision.url };
  return {
    ok: false,
    reason: decision.reason === 'scheme' ? 'disallowed' : 'invalid',
  };
}

export function admitLinkUrl(
  rawUrl: string,
  allowedSchemes: readonly string[] = DEFAULT_LINK_ALLOWED_SCHEMES
): string | null {
  const decision = decideLinkInput(rawUrl, allowedSchemes);
  return decision.ok ? decision.url : null;
}
