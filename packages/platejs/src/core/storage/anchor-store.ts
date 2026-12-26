import { getOrInit } from '../plugin-utils';
import { isCrossRootMovedPath, mapPoint } from '../step-mapping';
import type { Point, Step } from '../types';

const CHUNK_SIZE = 250;
const cp = (p: Point): Point => ({
  offset: p.offset,
  path: [...p.path],
  ...(p.root !== undefined && { root: p.root }),
});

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

interface Entry {
  a: Point | null;
  b: number;
  c: Chunk | null;
  f: Point | null | undefined;
  readonly id: number;
  r?: string;
}
interface Chunk {
  b: number;
  es: Entry[];
  s: number;
}

const rkOf = (r?: string) => r ?? 'main';
const clr = (e: Entry) => {
  e.a = null;
  e.f = null;
  e.c = null;
};
const sh = (p: Point, d: number): Point =>
  p.path.length ? { ...p, path: [p.path[0] + d, ...p.path.slice(1)] } : p;
const bnd = (a: Point, f?: Point | null): readonly [number, number] => {
  const x = a.path[0] ?? 0;
  const y = f ? (f.path[0] ?? 0) : x;
  return x <= y ? [x, y] : [y, x];
};
const sync = (e: Entry) => {
  const { a, c } = e;
  if (!c || !a) return;
  const d = c.b - e.b;
  if (!d) return;
  e.b = c.b;
  e.a = sh(a, d);
  if (e.f) e.f = sh(e.f, d);
};
const mkChunk = (es: Entry[]): Chunk => {
  let b = Infinity;
  let mx = -Infinity;
  for (const e of es) {
    if (!e.a) continue;
    const [s, en] = bnd(e.a, e.f);
    if (s < b) b = s;
    if (en > mx) mx = en;
  }
  const c: Chunk = { b, es, s: mx - b };
  for (const e of es) {
    e.c = c;
    e.b = b;
  }
  return c;
};

function ins(byR: Map<string, Chunk[]>, e: Entry): void {
  if (!e.a) return;
  const cs = getOrInit(byR, rkOf(e.r), () => []);
  const [s, en] = bnd(e.a, e.f);
  if (!cs.length) {
    cs.push(mkChunk([e]));
    return;
  }
  let lo = 0;
  let hi = cs.length - 1;
  let ci = 0;
  while (lo <= hi) {
    const m = (lo + hi) >>> 1;
    if (cs[m].b <= s) {
      ci = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  const c = cs[ci];
  if (s < c.b) {
    for (const x of c.es) {
      sync(x);
      x.b = s;
    }
    c.s += c.b - s;
    c.b = s;
  }
  e.c = c;
  e.b = c.b;
  if (en - c.b > c.s) c.s = en - c.b;
  c.es.push(e);
  if (c.es.length > CHUNK_SIZE * 2) {
    c.es.forEach(sync);
    c.es.sort(
      (x, y) => (x.a ? bnd(x.a, x.f)[0] : 0) - (y.a ? bnd(y.a, y.f)[0] : 0)
    );
    const mid = c.es.length >>> 1;
    cs.splice(ci, 1, mkChunk(c.es.slice(0, mid)), mkChunk(c.es.slice(mid)));
  }
}

function remap(
  byI: Map<number, Entry>,
  cs: Chunk[],
  ci: number,
  step: Step,
  re: Entry[]
): number {
  const { es } = cs[ci];
  const surv: Entry[] = [];
  const or = es[0]?.r;
  for (const e of es) {
    sync(e);
    const { a, f, r } = e;
    const mv = a ? isCrossRootMovedPath(a.path, step, r) : false;
    if (
      a &&
      f !== null &&
      (!f || mv === isCrossRootMovedPath(f.path, step, r)) &&
      (e.a = mapPoint(a, step, r)) &&
      (!f || (e.f = mapPoint(f, step, r)) !== null)
    ) {
      if (mv && step.kind === 'moveNode') e.r = step.toRoot;
      if (e.r !== or) {
        e.c = null;
        re.push(e);
      } else surv.push(e);
    } else {
      byI.delete(e.id);
      clr(e);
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
export class AnchorRegistry {
  private readonly _r = new Map<string, Chunk[]>();
  private readonly _i = new Map<number, Entry>();
  private _n = 1;

  get size() {
    return this._i.size;
  }
  clear(): void {
    this._i.forEach(clr);
    this._i.clear();
    this._r.clear();
  }
  mapSteps(steps: readonly Step[]): void {
    const { _i: byI, _r: byR } = this;
    if (!byI.size) return;
    for (const s of steps) {
      const k = s.kind;
      const re: Entry[] = [];
      if (k === 'moveNode' || k === 'rootOp') {
        for (const rk of new Set(
          k === 'moveNode' ? [rkOf(s.fromRoot), rkOf(s.toRoot)] : [rkOf(s.root)]
        )) {
          const cs = byR.get(rk);
          if (!cs?.length) continue;
          for (let ci = 0; ci < cs.length; ci += 1) {
            ci += remap(byI, cs, ci, s, re);
          }
          if (!cs.length) byR.delete(rk);
          else if (cs.length > 1) cs.sort((a, b) => a.b - b.b);
        }
      } else if (
        k === 'spliceText' ||
        k === 'spliceChildren' ||
        k === 'splitNode' ||
        k === 'joinNodes'
      ) {
        const cs = byR.get(rkOf(s.root));
        if (!cs?.length) continue;
        const spl = k === 'spliceChildren' && !s.path.length;
        const sj =
          (k === 'splitNode' || k === 'joinNodes') && s.path.length === 1;
        const p0 = s.path[0] ?? 0;
        const lo = spl
          ? s.index
          : sj && k === 'joinNodes'
            ? Math.max(0, p0 - 1)
            : p0;
        const hi = spl ? s.index + s.removed.length : sj ? p0 + 1 : lo;
        const d = spl
          ? s.insert.length - s.removed.length
          : sj
            ? k === 'splitNode'
              ? 1
              : -1
            : 0;
        for (let ci = 0; ci < cs.length; ci += 1) {
          const c = cs[ci];
          if (d && c.b >= hi) c.b += d;
          else if (!d && c.b > lo) break;
          else if (c.b + c.s >= lo) ci += remap(byI, cs, ci, s, re);
        }
      }
      for (const e of re) ins(byR, e);
    }
  }
  private _reg<T>(
    a: Point,
    f: Point | undefined,
    r: string | undefined,
    rd: (e: Entry) => T
  ) {
    const id = this._n;
    this._n += 1;
    const e: Entry = { a: cp(a), b: 0, c: null, f: f && cp(f), id, r };
    this._i.set(id, e);
    ins(this._r, e);
    return {
      destroy: () => {
        if (!this._i.delete(id)) return;
        const { c } = e;
        if (c) {
          const i = c.es.indexOf(e);
          if (i !== -1) c.es.splice(i, 1);
          if (!c.es.length) {
            const rk = rkOf(e.r);
            const cs = this._r.get(rk);
            const ci = cs ? cs.indexOf(c) : -1;
            if (cs && ci !== -1) cs.splice(ci, 1);
            if (cs && !cs.length) this._r.delete(rk);
          }
        }
        clr(e);
      },
      id,
      read: () => rd(e),
      get root() {
        return e.r;
      },
    };
  }
  createPoint(point: Point, root?: string): AnchorHandle {
    return this._reg(point, undefined, root, (e) => {
      sync(e);
      return e.a && cp(e.a);
    });
  }
  createRange(anchor: Point, focus: Point, root?: string): RangeAnchorHandle {
    return this._reg(anchor, focus, root, (e) => {
      sync(e);
      return e.a && e.f ? { anchor: cp(e.a), focus: cp(e.f) } : null;
    });
  }
}
