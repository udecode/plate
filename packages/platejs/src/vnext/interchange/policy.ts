import type { DocumentValue } from '../core';
import type { InterchangeUrlRole } from './types';
import { decideInterchangeUrl } from './url-policy';

const DEFAULT_NAVIGATION_SCHEMES = ['http', 'https', 'mailto', 'tel'] as const;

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

export function isSafeUrl(url: string): boolean {
  return sanitizeInterchangeUrl(url) !== null;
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
