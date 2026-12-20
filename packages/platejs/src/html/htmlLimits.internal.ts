import { getHtmlDocument } from '#html-platform-source';

import { utf8ByteLength } from '../core/utf8';
import type { HtmlParseLimits } from './types';

export const DEFAULT_TEXT_PARSE_LIMITS = {
  maxBytes: 5 * 1024 * 1024,
  maxDepth: 256,
  maxNodes: 100_000,
};
export function resolveTextParseLimits(
  label: string,
  limits?: Partial<HtmlParseLimits>
) {
  if (limits === undefined) return DEFAULT_TEXT_PARSE_LIMITS;
  if (!limits || typeof limits !== 'object' || Array.isArray(limits)) {
    throw new TypeError(`${label} limits must be an object.`);
  }
  const result = { ...DEFAULT_TEXT_PARSE_LIMITS };
  for (const key of ['maxBytes', 'maxDepth', 'maxNodes'] as const) {
    const value = limits[key];
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new TypeError(`${label} ${key} must be a positive safe integer.`);
    }
    result[key] = value;
  }
  return result;
}

export const getHtmlByteLength = (source: string) => utf8ByteLength(source);

export const fitsHtmlByteLimit = (source: string) =>
  getHtmlByteLength(source) <= DEFAULT_TEXT_PARSE_LIMITS.maxBytes;

/** MathML elements of which MathML Core draws only the first child. */
export const MATHML_FIRST_CHILD_DRAWN: ReadonlySet<string> = new Set([
  'maction',
  'semantics',
]);

export const createBrowserHtmlDocument = (): Document => {
  const host = getHtmlDocument();
  if (!host) {
    throw new Error(
      'platejs/html requires a browser DOM. Use platejs/html/server in Node.js.'
    );
  }

  return host.implementation.createHTMLDocument('');
};
