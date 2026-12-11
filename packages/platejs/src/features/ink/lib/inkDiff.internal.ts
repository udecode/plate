import type { InkCopy } from './BaseInkPlugin';

export const INK_VOID = String.fromCodePoint(0xff_fc);

export type InkText = Readonly<{ text: string; voids?: string }>;

const MAX_DIFF_TOKENS = 4096;
const MAX_DIFF_OPS = 256;

export const inkWorkMetrics = {
  blockDiffs: 0,
  candidateMarks: 0,
  contourGridPoints: 0,
  contourSolves: 0,
  exactFastPaths: 0,
  indexBuilds: 0,
  marksDecoded: 0,
  matchCalls: 0,
  myersSteps: 0,
  pairChecks: 0,
  pngRasterizations: 0,
  projectionsComputed: 0,
  typoDistanceCalls: 0,
};

const DIFF_TOKEN =
  /\s+|\uFFFC|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]|[^\s\uFFFC\p{P}\p{S}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+|[\p{P}\p{S}]/gu;

type DiffToken = Readonly<{
  end: number;
  start: number;
  text: string;
}>;

export type EqualStretch = Readonly<{
  aStart: number;
  bStart: number;
  length: number;
}>;

export type InkTextAlignment = Readonly<{
  stretches: readonly EqualStretch[];
}>;

const tokenizeForDiff = (text: string): DiffToken[] => {
  const tokens: DiffToken[] = [];

  for (const match of text.matchAll(DIFF_TOKEN)) {
    const start = match.index;

    tokens.push({ end: start + match[0].length, start, text: match[0] });
  }

  return tokens;
};

const mergeStretches = (stretches: readonly EqualStretch[]): EqualStretch[] => {
  const merged: EqualStretch[] = [];

  for (const stretch of stretches) {
    if (stretch.length <= 0) continue;

    const prev = merged.at(-1);

    if (
      prev &&
      prev.aStart + prev.length === stretch.aStart &&
      prev.bStart + prev.length === stretch.bStart
    ) {
      merged[merged.length - 1] = {
        aStart: prev.aStart,
        bStart: prev.bStart,
        length: prev.length + stretch.length,
      };
    } else {
      merged.push(stretch);
    }
  }

  return merged;
};

const myersEqualTokenStretches = (
  a: readonly DiffToken[],
  b: readonly DiffToken[],
  maxOps: number
): EqualStretch[] | null => {
  const n = a.length;
  const m = b.length;

  if (n === 0 || m === 0) return [];

  const maxD = Math.min(maxOps, n + m);
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];
  let foundD = -1;

  for (let d = 0; d <= maxD; d += 1) {
    trace.push(v.slice());

    for (let k = -d; k <= d; k += 2) {
      inkWorkMetrics.myersSteps += 1;
      let x =
        k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])
          ? v[offset + k + 1]
          : v[offset + k - 1] + 1;
      let y = x - k;

      while (x < n && y < m && a[x].text === b[y].text) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;

      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD !== -1) break;
  }

  if (foundD === -1) return null;

  const reversed: EqualStretch[] = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d -= 1) {
    const prev = trace[d];
    const k = x - y;
    const prevK =
      k === -d || (k !== d && prev[offset + k - 1] < prev[offset + k + 1])
        ? k + 1
        : k - 1;
    const prevX = prev[offset + prevK];
    const prevY = prevX - prevK;
    const diagStartX = prevK === k + 1 ? prevX : prevX + 1;
    const diagStartY = prevK === k + 1 ? prevY + 1 : prevY;

    if (x > diagStartX) {
      reversed.push({
        aStart: diagStartX,
        bStart: diagStartY,
        length: x - diagStartX,
      });
    }
    x = prevX;
    y = prevY;
  }

  if (x > 0 && y > 0) {
    reversed.push({ aStart: 0, bStart: 0, length: Math.min(x, y) });
  }
  reversed.reverse();

  return mergeStretches(reversed);
};

const emitTokenStretch = (
  out: EqualStretch[],
  aTokens: readonly DiffToken[],
  bTokens: readonly DiffToken[],
  aStart: number,
  bStart: number,
  length: number
) => {
  for (let i = 0; i < length; i += 1) {
    const aTok = aTokens[aStart + i];
    const bTok = bTokens[bStart + i];

    out.push({
      aStart: aTok.start,
      bStart: bTok.start,
      length: aTok.end - aTok.start,
    });
  }
};

const alignTokens = (
  aTokens: readonly DiffToken[],
  bTokens: readonly DiffToken[],
  order: 'prefix' | 'suffix'
): EqualStretch[] | null => {
  let prefix = 0;
  let suffix = 0;
  const trimPrefix = () => {
    while (
      prefix + suffix < aTokens.length &&
      prefix + suffix < bTokens.length &&
      aTokens[prefix].text === bTokens[prefix].text
    ) {
      prefix += 1;
    }
  };
  const trimSuffix = () => {
    while (
      prefix + suffix < aTokens.length &&
      prefix + suffix < bTokens.length &&
      aTokens[aTokens.length - 1 - suffix].text ===
        bTokens[bTokens.length - 1 - suffix].text
    ) {
      suffix += 1;
    }
  };

  if (order === 'prefix') {
    trimPrefix();
    trimSuffix();
  } else {
    trimSuffix();
    trimPrefix();
  }

  const midA = aTokens.slice(prefix, aTokens.length - suffix);
  const midB = bTokens.slice(prefix, bTokens.length - suffix);

  if (midA.length + midB.length > MAX_DIFF_TOKENS) return null;

  const mid =
    order === 'prefix'
      ? myersEqualTokenStretches(midA, midB, MAX_DIFF_OPS)
      : myersEqualTokenStretches(
          midA.toReversed(),
          midB.toReversed(),
          MAX_DIFF_OPS
        );

  if (!mid) return null;

  const out: EqualStretch[] = [];

  if (prefix > 0) emitTokenStretch(out, aTokens, bTokens, 0, 0, prefix);
  if (order === 'prefix') {
    for (const stretch of mid) {
      emitTokenStretch(
        out,
        aTokens,
        bTokens,
        stretch.aStart + prefix,
        stretch.bStart + prefix,
        stretch.length
      );
    }
  } else {
    for (let i = mid.length - 1; i >= 0; i -= 1) {
      const stretch = mid[i];

      emitTokenStretch(
        out,
        aTokens,
        bTokens,
        prefix + midA.length - stretch.aStart - stretch.length,
        prefix + midB.length - stretch.bStart - stretch.length,
        stretch.length
      );
    }
  }
  if (suffix > 0) {
    emitTokenStretch(
      out,
      aTokens,
      bTokens,
      aTokens.length - suffix,
      bTokens.length - suffix,
      suffix
    );
  }

  return mergeStretches(out);
};

const intersectAlignments = (
  first: readonly EqualStretch[],
  second: readonly EqualStretch[]
): EqualStretch[] => {
  const agreed: EqualStretch[] = [];
  let i = 0;
  let j = 0;

  while (i < first.length && j < second.length) {
    const s1 = first[i];
    const s2 = second[j];
    const s1End = s1.aStart + s1.length;
    const s2End = s2.aStart + s2.length;
    const lo = Math.max(s1.aStart, s2.aStart);
    const hi = Math.min(s1End, s2End);

    if (lo < hi && s1.bStart - s1.aStart === s2.bStart - s2.aStart) {
      agreed.push({
        aStart: lo,
        bStart: lo + (s1.bStart - s1.aStart),
        length: hi - lo,
      });
    }
    if (s1End <= s2End) i += 1;
    else j += 1;
  }

  return mergeStretches(agreed);
};

const alignmentCache = new WeakMap<
  InkCopy,
  WeakMap<InkText, InkTextAlignment | null>
>();

const diffInkStrings = (
  copyText: string,
  liveText: string
): InkTextAlignment | null => {
  if (copyText === liveText) {
    return {
      stretches:
        copyText.length > 0
          ? [{ aStart: 0, bStart: 0, length: copyText.length }]
          : [],
    };
  }

  const aTokens = tokenizeForDiff(copyText);
  const bTokens = tokenizeForDiff(liveText);
  const first = alignTokens(aTokens, bTokens, 'prefix');

  if (!first) return null;

  const second = alignTokens(aTokens, bTokens, 'suffix');

  if (!second) return null;

  return { stretches: intersectAlignments(first, second) };
};

export const diffInkCopy = (
  copy: InkCopy,
  now: InkText,
  onCompute?: () => void
): InkTextAlignment | null => {
  let byNow = alignmentCache.get(copy);

  if (!byNow) {
    byNow = new WeakMap();
    alignmentCache.set(copy, byNow);
  }
  if (byNow.has(now)) return byNow.get(now) ?? null;

  onCompute?.();

  const computed = diffInkStrings(copy.text, now.text);

  byNow.set(now, computed);

  return computed;
};

export const stretchAt = (
  stretches: readonly EqualStretch[],
  offset: number
): EqualStretch | undefined => {
  let lo = 0;
  let hi = stretches.length - 1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const stretch = stretches[mid];

    if (offset < stretch.aStart) hi = mid - 1;
    else if (offset >= stretch.aStart + stretch.length) lo = mid + 1;
    else return stretch;
  }

  return undefined;
};

export const mapCopySpan = (
  alignment: InkTextAlignment,
  copyStart: number,
  copyEnd: number
): number | undefined => {
  if (copyEnd <= copyStart) return undefined;

  const stretch = stretchAt(alignment.stretches, copyStart);

  if (!stretch || copyEnd > stretch.aStart + stretch.length) return undefined;

  return stretch.bStart + (copyStart - stretch.aStart);
};

const MAX_TYPO_WORD_LEN = 64;

const damerauLevenshtein = (a: string, b: string, maxDist: number): number => {
  inkWorkMetrics.typoDistanceCalls += 1;

  const m = a.length;
  const n = b.length;

  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (a === b) return 0;

  const inf = maxDist + 1;
  let p2 = new Int32Array(n + 1).fill(inf);
  let p1 = new Int32Array(n + 1).fill(inf);
  let cur = new Int32Array(n + 1).fill(inf);

  for (let j = 0; j <= Math.min(n, maxDist); j += 1) p1[j] = j;

  for (let i = 1; i <= m; i += 1) {
    const jLo = Math.max(1, i - maxDist);
    const jHi = Math.min(n, i + maxDist);

    cur[0] = i <= maxDist ? i : inf;
    if (jLo > 1) cur[jLo - 1] = inf;
    if (jHi < n) cur[jHi + 1] = inf;

    let rowMin = cur[0];

    for (let j = jLo; j <= jHi; j += 1) {
      let val = Math.min(
        p1[j] + 1,
        cur[j - 1] + 1,
        p1[j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1)
      );

      if (
        i > 1 &&
        j > 1 &&
        a.charCodeAt(i - 1) === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === b.charCodeAt(j - 1)
      ) {
        val = Math.min(val, p2[j - 2] + 1);
      }
      cur[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return inf;
    [p2, p1, cur] = [p1, cur, p2];
  }

  return p1[n];
};

export const isTypoEdit = (savedWord: string, liveWord: string): boolean => {
  if (
    savedWord.length < 3 ||
    liveWord.length < 3 ||
    savedWord.length > MAX_TYPO_WORD_LEN ||
    liveWord.length > MAX_TYPO_WORD_LEN ||
    /\s/u.test(savedWord) ||
    /\s/u.test(liveWord) ||
    /\p{Nd}/u.test(savedWord) ||
    /\p{Nd}/u.test(liveWord) ||
    savedWord.includes(INK_VOID) ||
    liveWord.includes(INK_VOID)
  ) {
    return false;
  }

  const a = savedWord.toLowerCase();
  const b = liveWord.toLowerCase();

  if (a === b) return true;

  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);

  if (minLen === 3 && maxLen === 3) {
    return (
      (a.charCodeAt(0) === b.charCodeAt(1) &&
        a.charCodeAt(1) === b.charCodeAt(0) &&
        a.charCodeAt(2) === b.charCodeAt(2)) ||
      (a.charCodeAt(0) === b.charCodeAt(0) &&
        a.charCodeAt(1) === b.charCodeAt(2) &&
        a.charCodeAt(2) === b.charCodeAt(1))
    );
  }
  if (minLen < 4) return false;
  if (a.charCodeAt(0) !== b.charCodeAt(0)) return false;

  const maxDist = minLen >= 8 ? 2 : 1;
  const dist = damerauLevenshtein(a, b, maxDist);

  if (dist > maxDist || dist / maxLen > 0.28) return false;
  if (dist === 1 && a.length === b.length && minLen < 6) {
    // On 4-5 char words, allow single-char transpositions (e.g. "form"->"from")
    // or insertions/deletions ("quik"->"quick"), not 1-char substitutions ("hired"->"fired").
    let diff = 0;

    for (let i = 0; i < a.length; i += 1) {
      if (a.charCodeAt(i) !== b.charCodeAt(i)) diff += 1;
    }

    return diff === 2;
  }
  if (dist === 2 && a.slice(0, 2) !== b.slice(0, 2)) return false;

  return true;
};
