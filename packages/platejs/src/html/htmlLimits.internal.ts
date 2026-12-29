import { utf8ByteLength } from '../core/utf8';
import {
  DEFAULT_TEXT_PARSE_LIMITS,
  resolveTextParseLimits,
} from '../interchange/conversion-laws';

export { DEFAULT_TEXT_PARSE_LIMITS, resolveTextParseLimits };

export const getHtmlByteLength = (source: string) => utf8ByteLength(source);

/** MathML elements of which MathML Core draws only the first child. */
export const MATHML_FIRST_CHILD_DRAWN: ReadonlySet<string> =
  /*#__PURE__*/
  new Set(['maction', 'semantics']);
