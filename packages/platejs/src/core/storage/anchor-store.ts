import { cloneValue } from '../clone';
import { getOrInit } from '../plugin-utils';
import { isCrossRootMovedPath, mapPoint } from '../step-mapping';
import type { Point, Step } from '../types';

const CHUNK_SIZE = 250;

/** Live document point anchor that tracks edits across commits. */
export interface AnchorHandle {
  readonly destroy: () => void;
  readonly id: number;
  readonly read: () => Point | null;
  readonly root?: string;
}

/** Live document range anchor tracking anchor and focus points across edits. */
export interface RangeAnchorHandle {
  readonly destroy: () => void;
  readonly id: number;
  readonly read: () => { readonly anchor: Point; readonly focus: Point } | null;
  readonly root?: string;
}

interface ChunkedAnchorEntry {
  anchor: Point | null;
  base: number;
  chunk: AnchorChunk | null;
  focus: Point | null | undefined;
  readonly id: number;
  root?: string;
}

interface AnchorChunk {
  base: number;
  entries: ChunkedAnchorEntry[];
  maxSpan: number;
}

const rkOf = (r?: string) => r ?? 'main';
const shiftPt = (p: Point, d: number): Point =>
  p.path.length ? { ...p, path: [p.path[0] + d, ...p.path.slice(1)] } : p;
const bounds = (a: Point, f?: Point | null): readonly [number, number] => {
  const x = a.path[0] ?? 0;
  const y = f ? (f.path[0] ?? 0) : x;
  return x <= y ? [x, y] : [y, x];
};
const syncPt = (e: ChunkedAnchorEntry): void => {
  const { anchor, chunk } = e;
  if (!chunk || !anchor) return;
  const d = chunk.base - e.base;
  if (!d) return;
  e.base = chunk.base;
  e.anchor = shiftPt(anchor, d);
  if (e.focus) e.focus = shiftPt(e.focus, d);
};
const mkChunk = (entries: ChunkedAnchorEntry[]): AnchorChunk => {
  let base = Infinity;
  let maxEnd = -Infinity;
  for (const e of entries) {
    if (!e.anchor) continue;
    const [s, en] = bounds(e.anchor, e.focus);
    if (s < base) base = s;
    if (en > maxEnd) maxEnd = en;
  }
  const c: AnchorChunk = { base, entries, maxSpan: maxEnd - base };
  for (const e of entries) {
    e.chunk = c;
    e.base = base;
  }
  return c;
};

function insertEntry(
  byRoot: Map<string, AnchorChunk[]>,
  e: ChunkedAnchorEntry
): void {
  if (!e.anchor) return;
  const cs = getOrInit(byRoot, rkOf(e.root), () => []);
  const [s, en] = bounds(e.anchor, e.focus);
  if (!cs.length) {
    cs.push(mkChunk([e]));
    return;
  }
  let lo = 0;
  let hi = cs.length - 1;
  let ci = 0;
  while (lo <= hi) {
    const m = (lo + hi) >>> 1;
    if (cs[m].base <= s) {
      ci = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  const c = cs[ci];
  if (s < c.base) {
    for (const x of c.entries) {
      syncPt(x);
      x.base = s;
    }
    c.maxSpan += c.base - s;
    c.base = s;
  }
  e.chunk = c;
  e.base = c.base;
  if (en - c.base > c.maxSpan) c.maxSpan = en - c.base;
  c.entries.push(e);
  if (c.entries.length > CHUNK_SIZE * 2) {
    for (const x of c.entries) syncPt(x);
    c.entries.sort(
      (a, b) =>
        (a.anchor ? bounds(a.anchor, a.focus)[0] : 0) -
        (b.anchor ? bounds(b.anchor, b.focus)[0] : 0)
    );
    const mid = c.entries.length >>> 1;
    cs.splice(
      ci,
      1,
      mkChunk(c.entries.slice(0, mid)),
      mkChunk(c.entries.slice(mid))
    );
  }
}

function remapChunk(
  byId: Map<number, ChunkedAnchorEntry>,
  cs: AnchorChunk[],
  ci: number,
  step: Step,
  reinsert: ChunkedAnchorEntry[]
): number {
  const { entries } = cs[ci];
  const surv: ChunkedAnchorEntry[] = [];
  const origRoot = entries[0]?.root;
  for (const e of entries) {
    syncPt(e);
    const { anchor: a, focus: f, root: r } = e;
    const moved = a ? isCrossRootMovedPath(a.path, step, r) : false;
    if (
      a &&
      f !== null &&
      (!f || moved === isCrossRootMovedPath(f.path, step, r)) &&
      (e.anchor = mapPoint(a, step, r)) &&
      (!f || (e.focus = mapPoint(f, step, r)) !== null)
    ) {
      if (moved && step.kind === 'moveNode') e.root = step.toRoot;
      if (e.root !== origRoot) {
        e.chunk = null;
        reinsert.push(e);
      } else surv.push(e);
    } else {
      byId.delete(e.id);
      e.anchor = null;
      e.focus = null;
      e.chunk = null;
    }
  }
  if (!surv.length) {
    cs.splice(ci, 1);
    return -1;
  }
  cs[ci] = mkChunk(surv);
  return 0;
}

/** Per-root 250-entry block-chunked anchor registry mapping 10k unrelated anchors in O(M/250). */
export class ChunkedAnchorStore {
  private readonly _r = new Map<string, AnchorChunk[]>();
  private readonly _i = new Map<number, ChunkedAnchorEntry>();
  private _n = 1;

  get size() {
    return this._i.size;
  }
  add(e: ChunkedAnchorEntry): void {
    this._i.set(e.id, e);
    insertEntry(this._r, e);
  }
  delete(id: number): void {
    const e = this._i.get(id);
    if (!e) return;
    this._i.delete(id);
    const c = e.chunk;
    if (c) {
      const idx = c.entries.indexOf(e);
      if (idx !== -1) c.entries.splice(idx, 1);
      if (!c.entries.length) {
        const rk = rkOf(e.root);
        const cs = this._r.get(rk);
        const ci = cs ? cs.indexOf(c) : -1;
        if (cs && ci !== -1) cs.splice(ci, 1);
        if (cs && !cs.length) this._r.delete(rk);
      }
    }
    e.anchor = null;
    e.focus = null;
    e.chunk = null;
  }
  clear(): void {
    for (const e of this._i.values()) {
      e.anchor = null;
      e.focus = null;
      e.chunk = null;
    }
    this._i.clear();
    this._r.clear();
  }
  mapSteps(steps: readonly Step[]): void {
    const { _i: byId, _r: byRoot } = this;
    if (!byId.size) return;
    for (const step of steps) {
      const k = step.kind;
      const reinsert: ChunkedAnchorEntry[] = [];
      if (k === 'moveNode' || k === 'rootOp') {
        const rks = new Set(
          k === 'moveNode'
            ? [rkOf(step.fromRoot), rkOf(step.toRoot)]
            : [rkOf(step.root)]
        );
        for (const rk of rks) {
          const cs = byRoot.get(rk);
          if (!cs?.length) continue;
          for (let ci = 0; ci < cs.length; ci += 1) {
            ci += remapChunk(byId, cs, ci, step, reinsert);
          }
          if (!cs.length) byRoot.delete(rk);
        }
      } else if (
        k === 'spliceText' ||
        k === 'spliceChildren' ||
        k === 'splitNode' ||
        k === 'joinNodes'
      ) {
        const cs = byRoot.get(rkOf(step.root));
        if (!cs?.length) continue;
        const isSpl = k === 'spliceChildren' && !step.path.length;
        const isSJ =
          (k === 'splitNode' || k === 'joinNodes') && step.path.length === 1;
        const p0 = step.path[0] ?? 0;
        const lo = isSpl
          ? step.index
          : isSJ
            ? k === 'joinNodes'
              ? Math.max(0, p0 - 1)
              : p0
            : p0;
        const hi = isSpl
          ? step.index + step.removed.length
          : isSJ
            ? p0 + 1
            : lo;
        const delta = isSpl
          ? step.insert.length - step.removed.length
          : isSJ
            ? k === 'splitNode'
              ? 1
              : -1
            : 0;
        for (let ci = 0; ci < cs.length; ci += 1) {
          const c = cs[ci];
          if (delta && c.base >= hi) c.base += delta;
          else if (!delta && c.base > lo) break;
          else if (c.base + c.maxSpan >= lo) {
            ci += remapChunk(byId, cs, ci, step, reinsert);
          }
        }
      }
      for (const e of reinsert) insertEntry(byRoot, e);
    }
  }
  private _reg<T>(
    anchor: Point,
    focus: Point | null | undefined,
    root: string | undefined,
    read: (e: ChunkedAnchorEntry) => T
  ) {
    const id = this._n;
    this._n += 1;
    const e: ChunkedAnchorEntry = {
      anchor: cloneValue(anchor),
      base: 0,
      chunk: null,
      focus: focus && cloneValue(focus),
      id,
      root,
    };
    this.add(e);
    return {
      destroy: () => this.delete(id),
      id,
      read: () => read(e),
      get root() {
        return e.root;
      },
    };
  }
  createPoint(point: Point, root?: string): AnchorHandle {
    return this._reg(point, undefined, root, (e) => {
      syncPt(e);
      return e.anchor ? cloneValue(e.anchor) : null;
    });
  }
  createRange(anchor: Point, focus: Point, root?: string): RangeAnchorHandle {
    return this._reg(anchor, focus ?? null, root, (e) => {
      if (!e.anchor || !e.focus) return null;
      syncPt(e);
      return { anchor: cloneValue(e.anchor), focus: cloneValue(e.focus) };
    });
  }
}

export { ChunkedAnchorStore as AnchorRegistry };
