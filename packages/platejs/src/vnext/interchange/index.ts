import { type DocumentValue, sanitizeUrl } from '../core';

/**
 * Canonical URL safety policy delegating to Layer 0 allowlist sanitizer.
 */
export function isSafeUrl(url: string): boolean {
  return sanitizeUrl(url) !== null;
}

export function sanitizeInterchangeUrl(url: string): string | null {
  return sanitizeUrl(url);
}

export interface InterchangeEnvelope {
  readonly document: DocumentValue;
  readonly format: 'platejs-vnext';
  readonly schemaVersion: number;
}

export function wrapInterchangeEnvelope(
  document: DocumentValue,
  schemaVersion = 1
): InterchangeEnvelope {
  return { document, format: 'platejs-vnext', schemaVersion };
}
