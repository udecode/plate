import { type ExactNumber, makeWire } from '../internal/exact-number';
import type { DecimalValue } from './contract';
import { compare, format, fromNumber, toNumber } from './decimal';

export {
  compareExact,
  type ExactNumber,
  exactNumber,
  isWire,
  textOfNumber,
} from '../internal/exact-number';

/** The number as data holds it. A decimal of a formula has at most 38 digits, and all of them stay. */
export function wireOf(value: DecimalValue): ExactNumber {
  const near = toNumber(value);
  const back = fromNumber(near);
  return back && compare(back, value) === 0 ? near : makeWire(format(value));
}
