import { getHtmlDocument } from '#html-platform-source';

import { utf8ByteLength } from '../core/utf8';
import {
  assertOptionsObject,
  DEFAULT_TEXT_PARSE_LIMITS,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../interchange/conversion-laws';

export {
  assertOptionsObject,
  DEFAULT_TEXT_PARSE_LIMITS,
  resolveLossPolicy,
  resolveTextParseLimits,
};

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
