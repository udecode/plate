import {
  isSafeStyleValue,
  normalizeCssPropertyName,
  safeInlineDeclarations,
} from './css-safety';
import type { InterchangeUrlRole } from './url-policy';
import {
  decideInterchangeUrl,
  DEFAULT_NAVIGATION_SCHEMES,
  hasAsciiControl,
  hasDangerousUrlScheme,
} from './url-policy';

const FORBIDDEN_CSS_PROPERTIES = new Set([
  '-moz-binding',
  'behavior',
  'mozbinding',
]);
const SAFE_FONT_FAMILY_QUOTED_RE =
  /^(?:\s*(?:"[^"<>\\=;()]+"|'[^'<>\\=;()]+'|[\w-]+(?:\s+[\w-]+)*)\s*)(?:,\s*(?:"[^"<>\\=;()]+"|'[^'<>\\=;()]+'|[\w-]+(?:\s+[\w-]+)*)\s*)*$/;

/**
 * Canonical URL safety policy delegating directly to `decideInterchangeUrl`.
 */
export function sanitizeInterchangeUrl(
  url: string,
  role: InterchangeUrlRole = 'navigation'
): string | null {
  if (typeof url !== 'string') return null;
  const decision = decideInterchangeUrl(
    role,
    url,
    role === 'navigation'
      ? { allowedSchemes: DEFAULT_NAVIGATION_SCHEMES }
      : undefined
  );
  return decision.ok ? decision.url : null;
}

/** Checks whether a CSS property name is disallowed by the interchange policy. */
export function isForbiddenCssProperty(rawProp: string): boolean {
  const normalized = normalizeCssPropertyName(rawProp);
  return normalized === null || FORBIDDEN_CSS_PROPERTIES.has(normalized);
}

/**
 * Validates a single CSS property value against resource/script injection and
 * HTML quote breakout.
 */
export function isSafeInterchangeCssValue(
  raw: string,
  property?: string
): boolean {
  if (
    typeof raw !== 'string' ||
    hasAsciiControl(raw) ||
    !isSafeStyleValue(raw) ||
    hasDangerousUrlScheme(raw)
  ) {
    return false;
  }
  if (raw.includes('"') || raw.includes("'")) {
    const normProp = property ? normalizeCssPropertyName(property) : null;
    const isFontFamily =
      normProp === 'font-family' || normProp === 'fontfamily';
    if (!isFontFamily || !SAFE_FONT_FAMILY_QUOTED_RE.test(raw)) {
      return false;
    }
  }
  return true;
}

/**
 * Sanitizes an inline CSS `style` declaration string against `</style>`,
 * attribute quote breakout, forbidden legacy properties, and unsafe values.
 */
export function sanitizeInterchangeStyleString(raw: string): string {
  if (
    typeof raw !== 'string' ||
    hasAsciiControl(raw) ||
    raw.includes('<') ||
    raw.includes('>')
  ) {
    return '';
  }
  const styles = safeInlineDeclarations(raw);
  const parts: string[] = [];
  for (const prop of [...styles.keys()].sort()) {
    const val = styles.get(prop);
    if (val === undefined) continue;
    if (!isForbiddenCssProperty(prop) && isSafeInterchangeCssValue(val, prop)) {
      parts.push(`${prop}: ${val}`);
    }
  }
  return parts.join('; ');
}
