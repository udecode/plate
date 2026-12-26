import type {
  ChangeSet,
  ChunkedRangeEntry,
  ChunkedRangeSet,
} from '../contracts';

const CHUNK_SIZE = 250;

interface OffsetChunk<T> {
  readonly from: Int32Array;
  readonly maxLen: number;
  readonly to: Int32Array;
  readonly values: readonly T[];
}

function buildChunks<T>(entries: ReadonlyArray<ChunkedRangeEntry<T>>) {
  if (!entries.length) {
    return { p: [] as number[], c: [] as Array<OffsetChunk<T>> };
  }
  const s = entries.slice().sort((a, b) => a.from - b.from || a.to - b.to);
  const c: Array<OffsetChunk<T>> = [];
  const p: number[] = [];
  for (let i = 0; i < s.length; i += CHUNK_SIZE) {
    const len = Math.min(s.length, i + CHUNK_SIZE) - i;
    const base = s[i].from;
    const from = new Int32Array(len);
    const to = new Int32Array(len);
    const values = new Array<T>(len);
    let maxLen = 0;
    for (let j = 0; j < len; j += 1) {
      const e = s[i + j];
      const rt = e.to - base;
      from[j] = e.from - base;
      to[j] = rt;
      values[j] = e.value;
      if (rt > maxLen) maxLen = rt;
    }
    p.push(base);
    c.push({ from, maxLen, to, values });
  }
  return { p, c };
}

class ImplChunkedRangeSet<T> implements ChunkedRangeSet<T> {
  private readonly _c: ReadonlyArray<OffsetChunk<T>>;
  private readonly _p: readonly number[];
  readonly size: number;

  constructor(
    c: ReadonlyArray<OffsetChunk<T>>,
    p: readonly number[],
    size: number
  ) {
    this._c = c;
    this._p = p;
    this.size = size;
  }

  between(
    from: number,
    to: number,
    visit: (from: number, to: number, value: T) => boolean | void
  ): void {
    const { _c: chunks, _p: pos } = this;
    for (let ci = 0; ci < chunks.length; ci += 1) {
      const base = pos[ci];
      if (base > to) break;
      const ch = chunks[ci];
      if (base + ch.maxLen < from) continue;
      for (let i = 0; i < ch.values.length; i += 1) {
        const ef = base + ch.from[i];
        if (ef > to) break;
        const et = base + ch.to[i];
        if (et >= from && visit(ef, et, ch.values[i]) === false) return;
      }
    }
  }

  map(changes: ChangeSet): ChunkedRangeSet<T> {
    if (!this.size) return this;
    let minA = Infinity;
    let maxA = -Infinity;
    for (const eff of changes.effects) {
      if (eff.unit === 'utf16' && eff.before) {
        if (eff.before.from < minA) minA = eff.before.from;
        if (eff.before.to > maxA) maxA = eff.before.to;
      }
    }
    const nc: Array<OffsetChunk<T>> = [];
    const np: number[] = [];
    let total = 0;
    for (let ci = 0; ci < this._c.length; ci += 1) {
      const base = this._p[ci];
      const ch = this._c[ci];
      if (minA <= maxA && (base + ch.maxLen < minA || base > maxA)) {
        nc.push(ch);
        np.push(changes.mapPos(base, 1));
        total += ch.values.length;
        continue;
      }
      const mapped: Array<ChunkedRangeEntry<T>> = [];
      for (let i = 0; i < ch.values.length; i += 1) {
        const mf = changes.mapPos(base + ch.from[i], 1);
        const mt = changes.mapPos(base + ch.to[i], -1);
        if (mt >= mf) mapped.push({ from: mf, to: mt, value: ch.values[i] });
      }
      if (mapped.length) {
        const b = buildChunks(mapped);
        nc.push(...b.c);
        np.push(...b.p);
        total += mapped.length;
      }
    }
    return new ImplChunkedRangeSet(nc, np, total);
  }

  update(options: {
    readonly add?: ReadonlyArray<ChunkedRangeEntry<T>>;
    readonly filter?: (from: number, to: number, value: T) => boolean;
  }): ChunkedRangeSet<T> {
    const all: Array<ChunkedRangeEntry<T>> = [];
    const { filter } = options;
    for (let ci = 0; ci < this._c.length; ci += 1) {
      const base = this._p[ci];
      const ch = this._c[ci];
      for (let i = 0; i < ch.values.length; i += 1) {
        const ef = base + ch.from[i];
        const et = base + ch.to[i];
        const v = ch.values[i];
        if (!filter || filter(ef, et, v)) {
          all.push({ from: ef, to: et, value: v });
        }
      }
    }
    if (options.add?.length) all.push(...options.add);
    const b = buildChunks(all);
    return new ImplChunkedRangeSet(b.c, b.p, all.length);
  }
}

/** Creates a 250-entry relative-offset `ChunkedRangeSet<T>`. */
export function createChunkedRangeSet<T>(
  entries: ReadonlyArray<ChunkedRangeEntry<T>> = []
): ChunkedRangeSet<T> {
  const b = buildChunks(entries);
  return new ImplChunkedRangeSet(b.c, b.p, entries.length);
}
