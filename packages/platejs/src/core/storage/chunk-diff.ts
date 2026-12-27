import type { ChunkedList, ChunkSummary } from '../chunk-list';
import { chunkedGet } from '../chunk-list';
import { getOrInit, isString } from '../plugin-utils';

const EMPTY_ARRAY: readonly never[] =
  /*#__PURE__*/
  Object.freeze([]);

/** Index span describing the changed slice between two ChunkedList versions. */
export interface ChunkDiffRange {
  readonly nextEnd: number;
  readonly prevEnd: number;
  readonly start: number;
}

/** Exact disjoint changed index span between two ChunkedList versions. */
export interface ChunkDiffSpan {
  readonly nextEnd: number;
  readonly nextStart: number;
  readonly prevEnd: number;
  readonly prevStart: number;
}

/** Measures total UTF-16 code units and UTF-8 byte length across a node subtree. */
export function measureNodeUtf16AndBytes(
  node: unknown
): readonly [number, number] {
  if (!node || typeof node !== 'object') return [0, 0];
  const rec = node as {
    readonly children?: readonly unknown[];
    readonly text?: string;
  };
  if (isString(rec.text)) {
    let bytes = 0;
    const s = rec.text;
    for (let i = 0; i < s.length; i += 1) {
      const c = s.charCodeAt(i);
      if (
        c >= 0xd8_00 &&
        c <= 0xdb_ff &&
        s.charCodeAt(i + 1) >= 0xdc_00 &&
        s.charCodeAt(i + 1) <= 0xdf_ff
      ) {
        bytes += 4;
        i += 1;
      } else {
        bytes += c < 0x80 ? 1 : c < 0x8_00 ? 2 : 3;
      }
    }
    return [s.length, bytes];
  }
  if (!Array.isArray(rec.children)) return [0, 0];
  let utf16 = 0;
  let bytes = 0;
  for (const child of rec.children) {
    const [u, b] = measureNodeUtf16AndBytes(child);
    utf16 += u;
    bytes += b;
  }
  return [utf16, bytes];
}

const CHUNK_METRICS_CACHE =
  /*#__PURE__*/
  new WeakMap<readonly unknown[], readonly [number, number]>();

/** Returns cached copy-on-write multi-dimensional summary (blocks, utf16, bytes) for a ChunkedList. */
export function chunkedSummary<T>(list: ChunkedList<T>): ChunkSummary {
  if (list.summaryCache) return list.summaryCache.total;
  const { chunks } = list;
  const prefixUtf16 = new Int32Array(chunks.length + 1);
  let utf16 = 0;
  let bytes = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    const [u, b] = getOrInit(CHUNK_METRICS_CACHE, chunks[i], () => {
      let cu = 0;
      let cb = 0;
      for (const item of chunks[i]) {
        const [iu, ib] = measureNodeUtf16AndBytes(item);
        cu += iu;
        cb += ib;
      }
      return [cu, cb] as const;
    });
    utf16 += u;
    bytes += b;
    prefixUtf16[i + 1] = utf16;
  }
  const total: ChunkSummary = { blocks: list.length, bytes, utf16 };
  list.summaryCache = { prefixUtf16, total };
  return total;
}

/** Locates the chunk index containing `utf16Offset` in O(log(N/64)) via prefix sums. */
export function locateChunkByUtf16<T>(
  list: ChunkedList<T>,
  utf16Offset: number
): { readonly chunkIndex: number; readonly chunkStartUtf16: number } {
  const total = chunkedSummary(list);
  const prefix = list.summaryCache?.prefixUtf16;
  const n = list.chunks.length;
  if (!prefix || !n || utf16Offset <= 0) {
    return { chunkIndex: 0, chunkStartUtf16: 0 };
  }
  if (utf16Offset >= total.utf16) {
    return { chunkIndex: n - 1, chunkStartUtf16: prefix[n - 1] ?? 0 };
  }
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (prefix[mid + 1] > utf16Offset) hi = mid;
    else lo = mid + 1;
  }
  return { chunkIndex: lo, chunkStartUtf16: prefix[lo] ?? 0 };
}

/** Returns the indices into `values[start..end)` forming a longest strictly increasing subsequence within `(loBound, hiBound)`. */
export function computeLisIndices(
  values: readonly number[],
  start = 0,
  end = values.length,
  loBound = -Infinity,
  hiBound = Infinity
): number[] {
  const tails: number[] = [];
  const prev: number[] = [];
  for (let idx = start; idx < end; idx += 1) {
    const v = values[idx];
    if (v <= loBound || v >= hiBound) continue;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const m = (lo + hi) >>> 1;
      if (values[tails[m]] < v) lo = m + 1;
      else hi = m;
    }
    prev[idx] = lo ? tails[lo - 1] : -1;
    tails[lo] = idx;
  }
  const res: number[] = [];
  for (let k = tails.at(-1) ?? -1; k >= 0; k = prev[k]) res.push(k);
  return res.reverse();
}

function scanAnchored<K>(
  ps0: number,
  pe0: number,
  ns0: number,
  ne0: number,
  getP: (i: number) => K,
  getN: (j: number) => K,
  out: ChunkDiffSpan[],
  prefer?: K
): void {
  let ps = ps0;
  let pe = pe0;
  let ns = ns0;
  let ne = ne0;
  while (ps < pe && ns < ne && getP(ps) === getN(ns)) {
    ps += 1;
    ns += 1;
  }
  while (pe > ps && ne > ns && getP(pe - 1) === getN(ne - 1)) {
    pe -= 1;
    ne -= 1;
  }
  const emit = (p0: number, p1: number, n0: number, n1: number) => {
    if (p0 < p1 || n0 < n1) {
      out.push({ nextEnd: n1, nextStart: n0, prevEnd: p1, prevStart: p0 });
    }
  };
  if (ps === pe || ns === ne || (pe - ps <= 1 && ne - ns <= 1)) {
    emit(ps, pe, ns, ne);
    return;
  }
  const pos = new Map<K, number>();
  for (let j = ns; j < ne; j += 1) {
    const k = getN(j);
    pos.set(k, pos.has(k) ? -1 : j);
  }
  const mi: number[] = [];
  const mj: number[] = [];
  let pIdx = -1;
  for (let i = ps; i < pe; i += 1) {
    const k = getP(i);
    const j = pos.get(k) ?? -1;
    if (j >= 0) {
      if (k === prefer) pIdx = mi.length;
      mi.push(i);
      mj.push(j);
    }
  }
  if (!mi.length) {
    emit(ps, pe, ns, ne);
    return;
  }
  const seq =
    pIdx >= 0
      ? [
          ...computeLisIndices(mj, 0, pIdx, -1, mj[pIdx]),
          pIdx,
          ...computeLisIndices(mj, pIdx + 1, mi.length, mj[pIdx], ne),
        ]
      : computeLisIndices(mj, 0, mi.length, -1, ne);
  let sp = ps;
  let sn = ns;
  for (const k of seq) {
    emit(sp, mi[k], sn, mj[k]);
    sp = mi[k] + 1;
    sn = mj[k] + 1;
  }
  emit(sp, pe, sn, ne);
}

/** Finds exact disjoint changed spans between two flat arrays by pointer identity. */
export function diffArraySpans<T>(
  prev: readonly T[],
  next: readonly T[],
  prefer?: T
): readonly ChunkDiffSpan[] {
  if (prev === next) return EMPTY_ARRAY;
  const spans: ChunkDiffSpan[] = [];
  scanAnchored(
    0,
    prev.length,
    0,
    next.length,
    (i) => prev[i],
    (i) => next[i],
    spans,
    prefer
  );
  return spans;
}

/** Finds exact disjoint changed spans between two ChunkedLists by chunk and item pointer identity. */
export function diffChunkedListSpans<T>(
  prev: ChunkedList<T>,
  next: ChunkedList<T>,
  prefer?: T
): readonly ChunkDiffSpan[] {
  if (prev === next) return EMPTY_ARRAY;
  const spans: ChunkDiffSpan[] = [];
  const getP = (i: number) => chunkedGet(prev, i);
  const getN = (i: number) => chunkedGet(next, i);
  for (const s of diffArraySpans(prev.chunks, next.chunks)) {
    scanAnchored(
      prev.offsets[s.prevStart] ?? prev.length,
      prev.offsets[s.prevEnd] ?? prev.length,
      next.offsets[s.nextStart] ?? next.length,
      next.offsets[s.nextEnd] ?? next.length,
      getP,
      getN,
      spans,
      prefer
    );
  }
  return spans;
}

/** Finds the tightest changed index range between two ChunkedLists by structural sharing. */
export function diffChunkedLists<T>(
  prev: ChunkedList<T>,
  next: ChunkedList<T>
): ChunkDiffRange | null {
  const spans = diffChunkedListSpans(prev, next);
  if (!spans.length) return null;
  let start = spans[0].prevStart;
  let { nextEnd, prevEnd } = spans.at(-1) ?? spans[0];
  while (
    start < prevEnd &&
    start < nextEnd &&
    chunkedGet(prev, start) === chunkedGet(next, start)
  ) {
    start += 1;
  }
  while (
    prevEnd > start &&
    nextEnd > start &&
    chunkedGet(prev, prevEnd - 1) === chunkedGet(next, nextEnd - 1)
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }
  return start === prevEnd && start === nextEnd
    ? null
    : { nextEnd, prevEnd, start };
}
