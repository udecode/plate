import type { InkCopy, InkLine, InkMarkBlock } from './BaseInkPlugin';
import { type InkMatchedRun, lineOf } from './inkAnchor.internal';
import type { InkBox, InkLiveBlock } from './inkMatch.internal';

export type InkLiveSegment = Readonly<{
  box: InkBox;
  end: number;
  line: InkLine;
  start: number;
}>;

export type Pt = readonly [x: number, y: number];

const ISO = 0.5;

// Directed Marching Squares segments keeping val >= ISO on the right (CW in screen coords).
// Edge indices: 0 = top, 1 = right, 2 = bottom, 3 = left. Cases 5 & 10 handled via center average.
const MS_EDGES: Readonly<Record<number, readonly [number, number]>> = {
  1: [3, 2],
  2: [2, 1],
  3: [3, 1],
  4: [1, 0],
  6: [2, 0],
  7: [3, 0],
  8: [0, 3],
  9: [0, 2],
  11: [0, 1],
  12: [1, 3],
  13: [1, 2],
  14: [2, 3],
};

export const clamp = (v: number, lo: number, hi: number) =>
  v < lo ? lo : v > hi ? hi : v;

const sdRect = (px: number, py: number, box: InkBox) => {
  const hw = box.width * 0.5;
  const hh = box.height * 0.5;
  const dx = Math.abs(px - (box.left + hw)) - hw;
  const dy = Math.abs(py - (box.top + hh)) - hh;

  return (
    Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0)
  );
};

const pointInPolygon = (px: number, py: number, poly: readonly Pt[]) => {
  let inside = false;

  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];

    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }

  return inside;
};

export const signedArea = (poly: readonly Pt[]) => {
  let area = 0;

  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    area += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  }

  return area * 0.5;
};

export const minDistToBoxes = (
  px: number,
  py: number,
  boxes: readonly InkBox[]
) => {
  let best = Number.POSITIVE_INFINITY;

  for (const box of boxes) {
    const d = sdRect(px, py, box);

    if (d < best) best = d;
  }

  return best;
};

const MAX_MULTI_BLOCKS = 8;
const MAX_MULTI_SEGS = 24;
const MAX_GRID_CELLS = 6400;

export const measureLiveRunSegments = (
  live: InkLiveBlock,
  runs: readonly InkMatchedRun[]
): InkLiveSegment[] | undefined => {
  const raw: InkLiveSegment[] = [];

  for (const run of runs) {
    if (run.end <= run.start) continue;

    let cursor = run.start;

    while (cursor < run.end) {
      const line = live.line(cursor);

      if (!line || line.end <= cursor) return undefined;

      const segEnd = Math.min(run.end, line.end);
      const box = live.measure(cursor, segEnd);

      if (!box) return undefined;

      raw.push({ box, end: segEnd, line, start: cursor });
      cursor = segEnd;
    }
  }

  if (raw.length === 0) return undefined;

  raw.sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: InkLiveSegment[] = [];

  for (const seg of raw) {
    const prev = merged.at(-1);

    if (
      prev &&
      prev.line.end === seg.line.end &&
      Math.abs(prev.line.top - seg.line.top) <= 0.5 &&
      seg.start >= prev.end &&
      /^\s*$/u.test(live.text.slice(prev.end, seg.start))
    ) {
      const left = Math.min(prev.box.left, seg.box.left);
      const right = Math.max(
        prev.box.left + prev.box.width,
        seg.box.left + seg.box.width
      );
      const top = Math.min(prev.box.top, seg.box.top);
      const bottom = Math.max(
        prev.box.top + prev.box.height,
        seg.box.top + seg.box.height
      );

      merged[merged.length - 1] = {
        box: { height: bottom - top, left, top, width: right - left },
        end: seg.end,
        line: prev.line,
        start: prev.start,
      };
    } else {
      merged.push(seg);
    }
  }

  return merged;
};

export const collectMultiBlockGeometry = (
  matchedBlocks: ReadonlyArray<
    Readonly<{
      block: InkMarkBlock;
      copy: InkCopy;
      now: InkLiveBlock;
      runs: readonly InkMatchedRun[];
    }>
  >,
  wordsOf: (
    text: string
  ) => ReadonlyArray<readonly [start: number, end: number]>
) => {
  if (matchedBlocks.length > MAX_MULTI_BLOCKS) return undefined;

  const first = matchedBlocks[0];
  const originX = first.now.box.left;
  const originY = first.now.box.top;
  let savedLeft = Number.POSITIVE_INFINITY;
  let savedTop = Number.POSITIVE_INFINITY;
  let savedRight = Number.NEGATIVE_INFINITY;
  let savedBottom = Number.NEGATIVE_INFINITY;
  let lhSum = 0;
  let lhCount = 0;
  let maxRight = first.now.box.width;
  const allSegs: InkLiveSegment[] = [];
  const allObstacles: InkBox[] = [];

  for (const item of matchedBlocks) {
    for (const run of item.block.runs) {
      const line = item.copy.lines[lineOf(item.copy.lines, run.start)];

      if (!line) continue;
      savedLeft = Math.min(savedLeft, item.block.left + run.left);
      savedRight = Math.max(savedRight, item.block.left + run.left + run.width);
      savedTop = Math.min(savedTop, item.block.top + line.top);
      savedBottom = Math.max(
        savedBottom,
        item.block.top + line.top + line.height
      );
    }
    for (const line of item.copy.lines) {
      lhSum += line.height;
      lhCount += 1;
    }

    const segs = measureLiveRunSegments(item.now, item.runs);

    if (
      !segs ||
      segs.length === 0 ||
      allSegs.length + segs.length > MAX_MULTI_SEGS
    ) {
      return undefined;
    }

    const offX = item.now.box.left - originX;
    const offY = item.now.box.top - originY;
    const blockLh =
      item.copy.lines.reduce((s, l) => s + l.height, 0) /
        Math.max(1, item.copy.lines.length) || 24;

    maxRight = Math.max(maxRight, offX + item.now.box.width);
    for (const s of segs) {
      allSegs.push({
        box: { ...s.box, left: s.box.left + offX, top: s.box.top + offY },
        end: s.end,
        line: { ...s.line, left: s.line.left + offX, top: s.line.top + offY },
        start: s.start,
      });
    }
    for (const o of collectObstacles(
      item.now,
      item.runs,
      segs,
      wordsOf(item.now.text),
      blockLh
    )) {
      allObstacles.push({ ...o, left: o.left + offX, top: o.top + offY });
    }
  }

  if (!Number.isFinite(savedLeft) || allSegs.length === 0) return undefined;

  return {
    allObstacles,
    allSegs,
    avgLh: lhCount > 0 ? lhSum / lhCount : 24,
    first,
    maxRight,
    originX,
    originY,
    savedBottom,
    savedLeft,
    savedRight,
    savedTop,
  };
};

export const collectObstacles = (
  now: InkLiveBlock,
  runs: readonly InkMatchedRun[],
  targets: readonly InkLiveSegment[],
  words: ReadonlyArray<readonly [start: number, end: number]>,
  lh: number
) => {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const t of targets) {
    if (t.line.top < minY) minY = t.line.top;
    if (t.line.top + t.line.height > maxY) maxY = t.line.top + t.line.height;
  }

  const obstacles: InkBox[] = [];

  for (const [wStart, wEnd] of words) {
    if (wEnd <= wStart || runs.some((r) => r.end > wStart && r.start < wEnd)) {
      continue;
    }

    const startLine = now.line(wStart);
    const endLine = now.line(wEnd - 1);

    if (
      !startLine ||
      !endLine ||
      endLine.top + endLine.height < minY - lh * 0.6 ||
      startLine.top > maxY + lh * 0.6
    ) {
      continue;
    }

    let cursor = wStart;

    while (cursor < wEnd) {
      const line = now.line(cursor);

      if (!line || line.end <= cursor) break;

      const segEnd = Math.min(wEnd, line.end);
      const box = now.measure(cursor, segEnd);

      if (box && box.width > 0 && box.height > 0) obstacles.push(box);
      cursor = segEnd;
    }
  }

  return obstacles;
};

const smoothClosedPoly = (
  pts: readonly Pt[],
  obstacles: readonly InkBox[],
  targets: readonly InkBox[]
) => {
  let current: Pt[] = [...pts];

  for (let iter = 0; iter < 3; iter += 1) {
    const n = current.length;
    const next: Pt[] = new Array(n);

    for (let i = 0; i < n; i += 1) {
      const prev = current[(i - 1 + n) % n];
      const cur = current[i];
      const nxt = current[(i + 1) % n];
      const cx = 0.25 * prev[0] + 0.5 * cur[0] + 0.25 * nxt[0];
      const cy = 0.25 * prev[1] + 0.5 * cur[1] + 0.25 * nxt[1];

      next[i] =
        minDistToBoxes(cx, cy, obstacles) >= 0.25 &&
        minDistToBoxes(cx, cy, targets) >= -0.25
          ? [cx, cy]
          : cur;
    }
    current = next;
  }

  return current;
};

export const partitionTargetComponents = (
  segs: readonly InkLiveSegment[],
  obstacles: readonly InkBox[],
  lh: number
) => {
  const n = segs.length;

  if (n <= 1) return n === 1 ? [[segs[0]]] : [];

  const canMerge = (a: InkLiveSegment, b: InkLiveSegment) => {
    const dy = Math.abs(a.line.top - b.line.top);

    if (dy <= lh * 0.25) {
      const left = a.box.left <= b.box.left ? a.box : b.box;
      const right = a.box.left <= b.box.left ? b.box : a.box;

      if (right.left - (left.left + left.width) > lh * 0.45) return false;

      return !obstacles.some(
        (o) =>
          o.top < left.top + left.height &&
          o.top + o.height > left.top &&
          o.left + o.width > left.left + left.width &&
          o.left < right.left
      );
    }

    if (dy > lh * 1.45) return false;

    const upper = a.line.top < b.line.top ? a.box : b.box;
    const lower = a.line.top < b.line.top ? b.box : a.box;
    const ovL = Math.max(upper.left, lower.left);
    const ovR = Math.min(upper.left + upper.width, lower.left + lower.width);

    if (ovR - ovL < Math.min(upper.width, lower.width) * 0.25) return false;

    return !obstacles.some(
      (o) =>
        o.left < ovR &&
        o.left + o.width > ovL &&
        o.top + o.height > upper.top + upper.height - 1 &&
        o.top < lower.top + 1
    );
  };

  const visited = new Array<boolean>(n).fill(false);
  const components: InkLiveSegment[][] = [];

  for (let i = 0; i < n; i += 1) {
    if (visited[i]) continue;

    const comp: InkLiveSegment[] = [];
    const queue = [i];

    visited[i] = true;
    while (queue.length > 0) {
      const cur = queue.shift();

      if (cur === undefined) break;
      comp.push(segs[cur]);
      for (let j = 0; j < n; j += 1) {
        if (!visited[j] && canMerge(segs[cur], segs[j])) {
          visited[j] = true;
          queue.push(j);
        }
      }
    }
    components.push(comp);
  }

  return components;
};

export const extractBubbleContours = (
  targetBoxes: readonly InkBox[],
  obstacles: readonly InkBox[],
  lh: number,
  strokeRadius: number
): Pt[][] | null => {
  if (targetBoxes.length === 0) return null;

  const coreTargets = targetBoxes.map((b) => {
    const insetY = Math.min(2, b.height * 0.12);

    return {
      height: Math.max(2, b.height - insetY * 2),
      left: b.left,
      top: b.top + insetY,
      width: b.width,
    };
  });

  const posRadius = Math.max(5.5, Math.min(13, lh * 0.38));
  const obsClearance = Math.max(1.25, strokeRadius + 0.5);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const b of targetBoxes) {
    if (b.left < minX) minX = b.left;
    if (b.top < minY) minY = b.top;
    if (b.left + b.width > maxX) maxX = b.left + b.width;
    if (b.top + b.height > maxY) maxY = b.top + b.height;
  }

  const domainPad = posRadius + 6;
  const originX = minX - domainPad;
  const originY = minY - domainPad;
  const domainW = maxX - minX + domainPad * 2;
  const domainH = maxY - minY + domainPad * 2;
  const obsPad = obsClearance + 4;
  const localObstacles = obstacles.filter(
    (o) =>
      o.left + o.width >= originX - obsPad &&
      o.left <= originX + domainW + obsPad &&
      o.top + o.height >= originY - obsPad &&
      o.top <= originY + domainH + obsPad
  );
  const cell = Math.max(
    clamp(Math.max(domainW, domainH) / 76, 2.25, 4.5),
    Math.sqrt((domainW * domainH) / MAX_GRID_CELLS)
  );
  const nx = Math.max(4, Math.ceil(domainW / cell));
  const ny = Math.max(4, Math.ceil(domainH / cell));
  const cols = nx + 1;
  const grid = new Float32Array(cols * (ny + 1));

  for (let iy = 0; iy <= ny; iy += 1) {
    const py = originY + iy * cell;
    const rowOff = iy * cols;

    for (let ix = 0; ix <= nx; ix += 1) {
      if (ix === 0 || iy === 0 || ix === nx || iy === ny) {
        grid[rowOff + ix] = -1;
        continue;
      }

      const px = originX + ix * cell;
      let minObs = Number.POSITIVE_INFINITY;

      for (const o of localObstacles) {
        if (
          px < o.left - obsPad ||
          px > o.left + o.width + obsPad ||
          py < o.top - obsPad ||
          py > o.top + o.height + obsPad
        ) {
          continue;
        }

        const d = sdRect(px, py, o);

        if (d < minObs) minObs = d;
        if (minObs <= 0) break;
      }

      if (minObs <= 0) {
        grid[rowOff + ix] = -1;
        continue;
      }

      let pos = 0;
      let insideTarget = false;

      for (const t of coreTargets) {
        if (
          px < t.left - posRadius ||
          px > t.left + t.width + posRadius ||
          py < t.top - posRadius ||
          py > t.top + t.height + posRadius
        ) {
          continue;
        }

        const d = sdRect(px, py, t);

        if (d <= 0) {
          insideTarget = true;
          pos += 1.2;
        } else if (d < posRadius) {
          const u = 1 - d / posRadius;

          pos += u * u * (3 - 2 * u);
        }
      }

      let val = pos;

      if (!insideTarget && minObs < obsClearance + 3) {
        const rep = 1 - minObs / (obsClearance + 3);

        val -= 1.35 * rep * rep;
        if (minObs < obsClearance) {
          val = Math.min(val, ISO * (minObs / obsClearance) - 0.02);
        }
      }

      grid[rowOff + ix] = val;
    }
  }

  const edgePt = new Map<number, Pt>();
  const nextEdge = new Map<number, number>();
  const hEdge = (ix: number, iy: number) => (iy * cols + ix) * 2;
  const vEdge = (ix: number, iy: number) => (iy * cols + ix) * 2 + 1;

  for (let iy = 0; iy < ny; iy += 1) {
    const y0 = originY + iy * cell;
    const y1 = y0 + cell;
    const r0 = iy * cols;
    const r1 = r0 + cols;

    for (let ix = 0; ix < nx; ix += 1) {
      const v0 = grid[r0 + ix];
      const v1 = grid[r0 + ix + 1];
      const v2 = grid[r1 + ix + 1];
      const v3 = grid[r1 + ix];
      const code =
        (v0 >= ISO ? 8 : 0) |
        (v1 >= ISO ? 4 : 0) |
        (v2 >= ISO ? 2 : 0) |
        (v3 >= ISO ? 1 : 0);

      if (code === 0 || code === 15) continue;

      const x0 = originX + ix * cell;
      const x1 = x0 + cell;
      const ids = [
        hEdge(ix, iy),
        vEdge(ix + 1, iy),
        hEdge(ix, iy + 1),
        vEdge(ix, iy),
      ];
      const coords: ReadonlyArray<
        readonly [number, number, number, number, number, number]
      > = [
        [x0, y0, v0, x1, y0, v1],
        [x1, y0, v1, x1, y1, v2],
        [x0, y1, v3, x1, y1, v2],
        [x0, y0, v0, x0, y1, v3],
      ];

      const ensure = (side: number) => {
        const id = ids[side];

        if (edgePt.has(id)) return id;

        const [ax, ay, va, bx, by, vb] = coords[side];
        const denom = vb - va;
        const t =
          Math.abs(denom) > 1e-6 ? clamp((ISO - va) / denom, 0.01, 0.99) : 0.5;

        edgePt.set(id, [ax + (bx - ax) * t, ay + (by - ay) * t]);

        return id;
      };

      const link = (fromSide: number, toSide: number) => {
        nextEdge.set(ensure(fromSide), ensure(toSide));
      };

      if (code === 5) {
        if ((v0 + v1 + v2 + v3) * 0.25 >= ISO) {
          link(3, 0);
          link(1, 2);
        } else {
          link(3, 2);
          link(1, 0);
        }
      } else if (code === 10) {
        if ((v0 + v1 + v2 + v3) * 0.25 >= ISO) {
          link(0, 1);
          link(2, 3);
        } else {
          link(0, 3);
          link(2, 1);
        }
      } else {
        const seg = MS_EDGES[code];

        if (seg) link(seg[0], seg[1]);
      }
    }
  }

  const visited = new Set<number>();
  const rawLoops: Pt[][] = [];

  for (const start of nextEdge.keys()) {
    if (visited.has(start)) continue;

    const loop: Pt[] = [];
    let cur: number | undefined = start;

    while (cur !== undefined && !visited.has(cur)) {
      visited.add(cur);
      const pt = edgePt.get(cur);

      if (pt) loop.push(pt);
      cur = nextEdge.get(cur);
    }

    if (loop.length >= 6 && Math.abs(signedArea(loop)) >= 20) {
      rawLoops.push(smoothClosedPoly(loop, localObstacles, coreTargets));
    }
  }

  const kept = rawLoops.filter((poly) =>
    targetBoxes.some((t) =>
      pointInPolygon(t.left + t.width * 0.5, t.top + t.height * 0.5, poly)
    )
  );

  if (kept.length === 0) return null;

  for (const t of targetBoxes) {
    if (
      !kept.some((poly) =>
        pointInPolygon(t.left + t.width * 0.5, t.top + t.height * 0.5, poly)
      )
    ) {
      return null;
    }
  }

  for (const o of localObstacles) {
    if (
      kept.some((poly) =>
        pointInPolygon(o.left + o.width * 0.5, o.top + o.height * 0.5, poly)
      )
    ) {
      return null;
    }
  }

  return kept;
};
