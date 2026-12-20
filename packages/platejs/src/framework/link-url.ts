import { sanitizeInterchangeUrl } from '../interchange/policy';
import {
  decideInterchangeUrl,
  isStoredInterchangeUrl,
} from '../interchange/url-policy';

/** Type guard narrowing out null and undefined values. */
export function isDefined<T>(value: T | null | undefined): value is T {
  return value !== undefined && value !== null;
}

/** Recognizes absolute URLs. Use getLinkHref to check a navigation target. */
export function isUrl(value: unknown): value is string {
  if (typeof value !== 'string' || /\s/.test(value)) return false;
  const url = URL.parse(value);
  if (!url) return false;
  if (url.protocol === 'mailto:') {
    return /^[^@]+@[^@]+\.[^.]+$/.test(url.pathname);
  }
  return (
    value.includes('://') &&
    (url.hostname === 'localhost' || /^.+\.[^.]+$/.test(url.hostname))
  );
}

/** Sanitizes a candidate link URL and returns undefined when invalid. */
export function getLinkHref(
  url: string | null | undefined,
  options?: Readonly<{ readonly allowedSchemes?: readonly string[] }> &
    Record<string, unknown>
): string | undefined {
  if (!url) return undefined;
  const rawAllowed = options?.allowedSchemes;
  if (Array.isArray(rawAllowed)) {
    const allowedSchemes = rawAllowed.filter(
      (s): s is string => typeof s === 'string'
    );
    const decision = decideInterchangeUrl('navigation', url, {
      allowedSchemes,
    });
    return decision.ok ? decision.url : undefined;
  }
  return sanitizeInterchangeUrl(url) ?? undefined;
}

const validateLinkUrl: (url: unknown) => boolean =
  /*#__PURE__*/
  isStoredInterchangeUrl('navigation');

/** Validates stored destinations against the navigation URL policy. */
export const linkUrlValidation =
  /*#__PURE__*/
  Object.freeze(
    /*#__PURE__*/
    Object.assign((url: unknown): boolean => validateLinkUrl(url), {
      validate: validateLinkUrl,
      validationVersion: 1,
    })
  );
