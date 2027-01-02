export const DiffOp = { Delete: -1, Equal: 0, Insert: 1 } as const;

type Chunk = readonly [(typeof DiffOp)[keyof typeof DiffOp], string];
type Point = { x: number; y: number; prev: Point | undefined };
/** A run of tokens of one list that others take the place of. */
export type TokenChange = {
  from: number;
  to: number;
  newFrom: number;
  newTo: number;
};
const maxEdits = 128;
let graphemes: Intl.Segmenter | undefined;

function tokenize(text: string, pattern: RegExp) {
  const tokens: string[] = [];
  let starts: Set<number> | undefined;
  if (!/^[ -~]*$/.test(text)) {
    graphemes ??= new Intl.Segmenter('en');
    starts = new Set(Array.from(graphemes.segment(text), (part) => part.index));
  }
  for (const { 0: token, index } of text.matchAll(pattern)) {
    if (!starts || starts.has(index)) tokens.push(token);
    else tokens[tokens.length - 1] += token;
  }
  return tokens;
}

export function trimDiff<T>(
  before: readonly T[],
  after: readonly T[],
  equal: (left: T, right: T) => boolean
) {
  const isSame = (i: number, j: number) => {
    const left = before[i];
    const right = after[j];
    return left !== undefined && right !== undefined && equal(left, right);
  };
  let start = 0;
  let m = before.length;
  let n = after.length;
  while (isSame(start, start)) start += 1;
  while (m > start && n > start && isSame(m - 1, n - 1)) {
    m -= 1;
    n -= 1;
  }
  return { start, m, n };
}

// Myers only needs the furthest point on each diagonal. Bound the predecessor
// chains so a complete rewrite cannot consume quadratic time and space.
function shortestPath(
  a: string[],
  b: string[],
  start: number,
  m: number,
  n: number
) {
  const row: Point[] = [];
  for (let d = 0; d <= maxEdits; d++) {
    for (let k = -d; k <= d; k += 2) {
      const i = maxEdits + k;
      const down =
        k === -d || (k < d && (row[i - 1]?.x ?? 0) < (row[i + 1]?.x ?? 0));
      const prev = d ? row[down ? i + 1 : i - 1] : undefined;
      let x = prev ? prev.x + Number(!down) : start;
      let y = x - k;
      while (x < m && y < n && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      row[i] = { x, y, prev };
      if (x === m && y === n) return row[i];
    }
  }
  return undefined;
}

/** What to replace in one list of tokens to get another, from the start to the end. */
export function diffTokens(a: string[], b: string[]): TokenChange[] {
  const { start, m, n } = trimDiff(a, b, Object.is);
  const edits: TokenChange[] = [];
  if (start === m || start === n) {
    return [{ from: start, to: m, newFrom: start, newTo: n }];
  }

  // A surrounding insertion may repeat words at either boundary.
  if (b.length - a.length > 1) {
    const at = b.join('').indexOf(a.join(''));
    if (at > 0) {
      let pos = 0;
      let k = 0;
      for (const token of b) {
        if (pos >= at) break;
        pos += token.length;
        k += 1;
      }
      if (pos === at && a.every((t, j) => t === b[j + k])) {
        edits.push({ from: 0, to: 0, newFrom: 0, newTo: k });
        if (k + a.length < b.length) {
          edits.push({
            from: a.length,
            to: a.length,
            newFrom: k + a.length,
            newTo: b.length,
          });
        }
        return edits;
      }
    }
  }

  let point = shortestPath(a, b, start, m, n);
  if (point) {
    while (point.prev) {
      const { x: from, y: newFrom } = point.prev;
      const deleted = point.x - point.y > from - newFrom;
      const to = from + Number(deleted);
      const newTo = newFrom + Number(!deleted);
      const last = edits.at(-1);
      if (last && last.from === to && last.newFrom === newTo) {
        last.from = from;
        last.newFrom = newFrom;
      } else {
        edits.push({ from, to, newFrom, newTo });
      }
      point = point.prev;
    }
    return edits.reverse();
  }

  // Beyond the edit limit, anchor unchanged runs with two monotone cursors.
  let from = start;
  let newFrom = start;
  const positions = new Map<string, number>();
  const width = Math.min(5, m - start, n - start);
  const key = (tokens: string[], i: number) =>
    tokens.slice(i, i + width).join('');
  for (let j = n - width; j >= start; j--) positions.set(key(b, j), j);
  for (let i = start; i <= m - width; i++) {
    const j = positions.get(key(a, i));
    if (j === undefined || j < newFrom || a[i] !== b[j]) continue;
    if (from !== i || newFrom !== j) {
      edits.push({ from, to: i, newFrom, newTo: j });
    }
    from = i;
    newFrom = j;
    while (from < m && newFrom < n && a[from] === b[newFrom]) {
      from += 1;
      newFrom += 1;
    }
    i = from - 1;
  }
  if (from !== m || newFrom !== n) {
    edits.push({ from, to: m, newFrom, newTo: n });
  }
  return edits;
}

function boundaryScore(tokens: string[], at: number) {
  if (!at || at === tokens.length) return 5;
  const pair = `${tokens[at - 1]?.slice(-1) ?? ''}${tokens[at]?.[0] ?? ''}`;
  if (/[\r\n]/.test(pair)) return 4;
  if (/[.!?]\s/.test(pair)) return 3;
  if (/\s/.test(pair)) return 2;
  return /[^\p{L}\p{N}]/u.test(pair) ? 1 : 0;
}

function cleanupSemantic(a: string[], b: string[]) {
  const stack: TokenChange[] = [];
  const weight = (edit: TokenChange) =>
    Math.max(edit.to - edit.from, edit.newTo - edit.newFrom);
  for (const edit of diffTokens(a, b)) {
    let prev = stack.at(-1);
    while (prev) {
      const gap = edit.from - prev.to;
      const limit = Math.min(weight(prev), weight(edit));
      // Keep a full overlap between a deletion and insertion.
      const overlap =
        (prev.from === prev.to && edit.newFrom === edit.newTo) ||
        (prev.newFrom === prev.newTo && edit.from === edit.to);
      if (gap > limit || (gap === limit && overlap)) break;
      edit.from = prev.from;
      edit.newFrom = prev.newFrom;
      stack.pop();
      prev = stack.at(-1);
    }
    stack.push(edit);
  }

  // Rotate equivalent insertion/deletion boundaries toward natural breaks.
  for (const [i, edit] of stack.entries()) {
    const { from, to, newFrom, newTo } = edit;
    if (from !== to && newFrom !== newTo) continue;
    const start = stack[i - 1]?.to ?? 0;
    const end = stack[i + 1]?.from ?? a.length;
    let d = 0;
    while (from + d > start && a[to + d - 1] === b[newTo + d - 1]) d -= 1;
    let best = -1;
    for (; ; d++) {
      const rank =
        boundaryScore(a, from + d) +
        boundaryScore(b, newFrom + d) +
        boundaryScore(a, to + d) +
        boundaryScore(b, newTo + d);
      if (rank >= best) {
        best = rank;
        edit.from = from + d;
        edit.newFrom = newFrom + d;
        edit.to = to + d;
        edit.newTo = newTo + d;
      }
      if (to + d >= end || a[from + d] !== b[newFrom + d]) break;
    }
  }
  return stack;
}

export function semanticWordDiff(
  before: string,
  after: string,
  tokenizer: RegExp
): readonly Chunk[] {
  if (before === after) return before ? [[DiffOp.Equal, before]] : [];
  if (!before) return [[DiffOp.Insert, after]];
  if (!after) return [[DiffOp.Delete, before]];
  const a = tokenize(before, tokenizer);
  const b = tokenize(after, tokenizer);
  const chunks: Chunk[] = [];
  let i = 0;
  for (const { from, to, newFrom, newTo } of cleanupSemantic(a, b)) {
    if (i < from) chunks.push([DiffOp.Equal, a.slice(i, from).join('')]);
    if (to > from) chunks.push([DiffOp.Delete, a.slice(from, to).join('')]);
    if (newTo > newFrom) {
      chunks.push([DiffOp.Insert, b.slice(newFrom, newTo).join('')]);
    }
    i = to;
  }
  if (i < a.length) chunks.push([DiffOp.Equal, a.slice(i).join('')]);
  return chunks;
}
