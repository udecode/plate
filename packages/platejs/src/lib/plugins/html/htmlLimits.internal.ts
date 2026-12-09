import { utf8ByteLength } from '../../../interchange';
import { DEFAULT_TEXT_PARSE_LIMITS } from '../../../internal/plugin/conversionLaws';

export const getHtmlByteLength = (source: string) => utf8ByteLength(source);

export const fitsHtmlByteLimit = (source: string) =>
  getHtmlByteLength(source) <= DEFAULT_TEXT_PARSE_LIMITS.maxBytes;

/** MathML elements of which MathML Core draws only the first child. */
export const MATHML_FIRST_CHILD_DRAWN: ReadonlySet<string> = new Set([
  'maction',
  'semantics',
]);

export const createBrowserHtmlDocument = (): Document => {
  if (typeof document === 'undefined') {
    throw new Error(
      'platejs/html requires a browser DOM. Use platejs/html/server in Node.js.'
    );
  }

  return document.implementation.createHTMLDocument('');
};
