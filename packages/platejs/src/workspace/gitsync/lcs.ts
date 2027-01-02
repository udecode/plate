/** Pairs the items that two lists share, in order. Over `maxCells`, it takes the next equal item, not the best one. */
export function pairEqualItems(
  before: readonly string[],
  after: readonly string[],
  maxCells: number
): ReadonlyArray<readonly [before: number, after: number]> {
  const pairs: Array<[number, number]> = [];
  let start = 0;
  while (start < before.length && before[start] === after[start]) {
    pairs.push([start, start]);
    start += 1;
  }
  let [m, n] = [before.length, after.length];
  while (m > start && n > start && before[m - 1] === after[n - 1]) {
    m -= 1;
    n -= 1;
  }

  const width = n - start + 1;
  let [i, j] = [start, start];
  if ((m - start) * (n - start) > maxCells) {
    const places = new Map<string, number[]>();
    for (let at = n - 1; at >= start; at -= 1) {
      const list = places.get(after[at]) ?? [];
      list.push(at);
      places.set(after[at], list);
    }
    for (; i < m; i += 1) {
      const list = places.get(before[i]) ?? [];
      while ((list.at(-1) ?? n) < j) list.pop();
      const at = list.pop();
      if (at === undefined) continue;
      pairs.push([i, at]);
      j = at + 1;
    }
  } else {
    /** How many pairs the rest of both lists can have, by where the rests start. */
    const best = new Int32Array((m - start + 1) * width);
    const cell = (a: number, b: number) => (a - start) * width + b - start;
    for (let a = m - 1; a >= start; a -= 1) {
      for (let b = n - 1; b >= start; b -= 1) {
        best[cell(a, b)] =
          before[a] === after[b]
            ? best[cell(a + 1, b + 1)] + 1
            : Math.max(best[cell(a + 1, b)], best[cell(a, b + 1)]);
      }
    }
    while (i < m && j < n) {
      if (before[i] === after[j]) {
        pairs.push([i, j]);
        i += 1;
        j += 1;
      } else if (best[cell(i + 1, j)] >= best[cell(i, j + 1)]) i += 1;
      else j += 1;
    }
  }
  for (; m < before.length; m += 1, n += 1) pairs.push([m, n]);
  return pairs;
}
