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

/** MathML elements of which MathML Core draws only the first child. */
export const MATHML_FIRST_CHILD_DRAWN: ReadonlySet<string> =
  /*#__PURE__*/
  new Set(['maction', 'semantics']);
