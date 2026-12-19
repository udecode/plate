import type { DocumentValue } from '../core';
import {
  isSafeStyleValue,
  normalizeCssPropertyName,
  parseInlineCssDeclarations,
  serializeInlineCssDeclarations,
} from './css-safety';
import type { InterchangeUrlRole } from './types';
import {
  decideInterchangeUrl,
  hasAsciiControl,
  hasDangerousUrlScheme,
} from './url-policy';

const DEFAULT_NAVIGATION_SCHEMES = ['http', 'https', 'mailto', 'tel'] as const;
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

/** Checks whether a URL passes the interchange sanitization allowlist. */
export function isSafeUrl(url: string): boolean {
  return sanitizeInterchangeUrl(url) !== null;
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
  const { styles } = parseInlineCssDeclarations(raw);
  const safe: Record<string, string> = {};
  for (const [prop, val] of Object.entries(styles)) {
    if (!isForbiddenCssProperty(prop) && isSafeInterchangeCssValue(val, prop)) {
      safe[prop] = val;
    }
  }
  return serializeInlineCssDeclarations(safe);
}

/** Versioned interchange wrapper carrying a Plate document and its schema version. */
export interface InterchangeEnvelope {
  readonly document: DocumentValue;
  readonly format: 'platejs-vnext';
  readonly schemaVersion: number;
}

/** Wraps a document value in a versioned Plate interchange envelope. */
export function wrapInterchangeEnvelope(
  document: DocumentValue,
  schemaVersion = 1
): InterchangeEnvelope {
  return { document, format: 'platejs-vnext', schemaVersion };
}
