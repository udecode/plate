/** The first number for which a test fails, up to `end`. The test holds for all numbers before it and for none after it. */
export function firstNot(end: number, test: (at: number) => boolean): number {
  let low = 0;
  let high = end;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (test(mid)) low = mid + 1;
    else high = mid;
  }
  return low;
}
