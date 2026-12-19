import type { AABB, CardinalSide, Vec2 } from './geometry';

export const ROUTER_EPS = 1e-6;
const ROUTER_COORD_EPS = 1e-6;

const DIR_RIGHT = 0;
const DIR_LEFT = 1;
const DIR_BOTTOM = 2;
const DIR_TOP = 3;

export const sideToDir = (side: CardinalSide): number => {
  switch (side) {
    case 'right': {
      return DIR_RIGHT;
    }
    case 'left': {
      return DIR_LEFT;
    }
    case 'bottom': {
      return DIR_BOTTOM;
    }
    default: {
      return DIR_TOP;
    }
  }
};

const oppositeDir = (dir: number): number => dir ^ 1;

const dedupSorted = (values: number[]): number[] => {
  if (values.length === 0) return [];

  values.sort((a, b) => a - b);

  const out: number[] = [values[0]];

  for (let i = 1; i < values.length; i += 1) {
    const v = values[i];
    const prev = out.at(-1);

    if (prev !== undefined && v - prev > ROUTER_COORD_EPS) {
      out.push(v);
    }
  }

  return out;
};

export const capAxisCoordinates = (
  mandatory: number[],
  optional: number[],
  focusMin: number,
  focusMax: number,
  maxCount: number
): number[] => {
  const required = dedupSorted(mandatory);

  if (required.length >= maxCount) {
    return required;
  }

  const allOptional = dedupSorted(optional).filter((v) => {
    for (const r of required) {
      if (Math.abs(r - v) <= ROUTER_COORD_EPS) return false;
    }

    return true;
  });

  const remainingSlots = maxCount - required.length;

  if (allOptional.length <= remainingSlots) {
    return dedupSorted([...required, ...allOptional]);
  }

  const mid = (focusMin + focusMax) / 2;
  const half = Math.floor(remainingSlots / 2);
  const picked = new Set<number>();

  const byFocus = allOptional
    .map((value, index) => ({
      dist:
        value < focusMin
          ? focusMin - value
          : value > focusMax
            ? value - focusMax
            : Math.abs(value - mid) * 0.25,
      index,
      value,
    }))
    .sort((a, b) => a.dist - b.dist);

  for (let i = 0; i < Math.min(half, byFocus.length); i += 1) {
    picked.add(byFocus[i].value);
  }

  const spreadNeeded = remainingSlots - picked.size;

  if (spreadNeeded > 0) {
    const step = (allOptional.length - 1) / Math.max(1, spreadNeeded - 1);

    for (let i = 0; i < spreadNeeded; i += 1) {
      const idx = Math.min(allOptional.length - 1, Math.round(i * step));

      picked.add(allOptional[idx]);
    }
  }

  return dedupSorted([...required, ...picked]);
};

export const collectNarrowGapMidpoints = (
  obstacles: readonly AABB[],
  padding: number
): Readonly<{ xs: number[]; ys: number[] }> => {
  const xs: number[] = [];
  const ys: number[] = [];

  if (obstacles.length < 2 || padding <= 0) return { xs, ys };

  const maxGap = padding * 2;
  const sortedX = obstacles.slice().sort((a, b) => a.minX - b.minX);

  for (let i = 0; i < sortedX.length; i += 1) {
    const a = sortedX[i];

    for (let j = i + 1; j < sortedX.length; j += 1) {
      const b = sortedX[j];
      const gap = b.minX - a.maxX;

      if (gap >= maxGap) break;
      if (gap > ROUTER_EPS && a.minY < b.maxY && b.minY < a.maxY) {
        xs.push((a.maxX + b.minX) / 2);
      }
    }
  }

  const sortedY = obstacles.slice().sort((a, b) => a.minY - b.minY);

  for (let i = 0; i < sortedY.length; i += 1) {
    const a = sortedY[i];

    for (let j = i + 1; j < sortedY.length; j += 1) {
      const b = sortedY[j];
      const gap = b.minY - a.maxY;

      if (gap >= maxGap) break;
      if (gap > ROUTER_EPS && a.minX < b.maxX && b.minX < a.maxX) {
        ys.push((a.maxY + b.minY) / 2);
      }
    }
  }

  return { xs, ys };
};

const lowerBound = (arr: readonly number[], target: number): number => {
  let lo = 0;
  let hi = arr.length;

  while (lo < hi) {
    const mid = (lo + hi) >>> 1;

    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }

  return lo;
};

export const findCoordIndex = (
  arr: readonly number[],
  value: number
): number => {
  const idx = lowerBound(arr, value - ROUTER_COORD_EPS);

  if (idx < arr.length && Math.abs(arr[idx] - value) <= ROUTER_COORD_EPS * 2) {
    return idx;
  }

  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;

  for (let i = 0; i < arr.length; i += 1) {
    const dist = Math.abs(arr[i] - value);

    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }

  return bestIdx;
};

export const buildEdgeBitsets = (
  xs: readonly number[],
  ys: readonly number[],
  boxes: readonly AABB[]
): Readonly<{ hBlocked: Uint8Array; vBlocked: Uint8Array }> => {
  const nx = xs.length;
  const ny = ys.length;
  const hStride = nx - 1;
  const hBlocked = new Uint8Array(Math.max(0, hStride * ny));
  const vBlocked = new Uint8Array(Math.max(0, nx * (ny - 1)));

  for (const box of boxes) {
    if (hStride > 0) {
      const iyStart = lowerBound(ys, box.minY + ROUTER_EPS);
      const iyEnd = lowerBound(ys, box.maxY - ROUTER_EPS);
      const ixFirst = Math.max(0, lowerBound(xs, box.minX + ROUTER_EPS) - 1);
      const ixLast = Math.min(hStride, lowerBound(xs, box.maxX - ROUTER_EPS));

      for (let iy = iyStart; iy < iyEnd; iy += 1) {
        const rowOffset = iy * hStride;

        for (let ix = ixFirst; ix < ixLast; ix += 1) {
          if (
            xs[ix + 1] > box.minX + ROUTER_EPS &&
            xs[ix] < box.maxX - ROUTER_EPS
          ) {
            hBlocked[rowOffset + ix] = 1;
          }
        }
      }
    }

    if (ny > 1) {
      const ixStart = lowerBound(xs, box.minX + ROUTER_EPS);
      const ixEnd = lowerBound(xs, box.maxX - ROUTER_EPS);
      const iyFirst = Math.max(0, lowerBound(ys, box.minY + ROUTER_EPS) - 1);
      const iyLast = Math.min(ny - 1, lowerBound(ys, box.maxY - ROUTER_EPS));

      for (let iy = iyFirst; iy < iyLast; iy += 1) {
        if (
          ys[iy + 1] <= box.minY + ROUTER_EPS ||
          ys[iy] >= box.maxY - ROUTER_EPS
        ) {
          continue;
        }

        const rowOffset = iy * nx;

        for (let ix = ixStart; ix < ixEnd; ix += 1) {
          vBlocked[rowOffset + ix] = 1;
        }
      }
    }
  }

  return { hBlocked, vBlocked };
};

export const runGridAStar = (
  xs: readonly number[],
  ys: readonly number[],
  hBlocked: Uint8Array,
  vBlocked: Uint8Array,
  startIx: number,
  startIy: number,
  startDir: number,
  endIx: number,
  endIy: number,
  endSide: CardinalSide,
  bendPenalty: number,
  maxExpansions: number
): Vec2[] | null => {
  const nx = xs.length;
  const ny = ys.length;
  const hStride = nx - 1;
  const gridStates = nx * ny * 4;
  const goalState = gridStates;
  const totalStates = gridStates + 1;

  const gScore = new Float64Array(totalStates);
  const parent = new Int32Array(totalStates);
  const closed = new Uint8Array(totalStates);

  gScore.fill(Number.POSITIVE_INFINITY);
  parent.fill(-1);

  const endX = xs[endIx];
  const endY = ys[endIy];
  const endOutDir = sideToDir(endSide);
  const endEnterDir = oppositeDir(endOutDir);

  let heapCap = 256;
  let heapSize = 0;
  let heapState = new Int32Array(heapCap);
  let heapF = new Float64Array(heapCap);

  const push = (state: number, f: number): void => {
    if (heapSize >= heapCap) {
      heapCap *= 2;
      const nextState = new Int32Array(heapCap);
      const nextF = new Float64Array(heapCap);

      nextState.set(heapState);
      nextF.set(heapF);
      heapState = nextState;
      heapF = nextF;
    }

    let i = heapSize;

    heapSize += 1;

    while (i > 0) {
      const p = (i - 1) >>> 1;

      if (heapF[p] <= f) break;

      heapState[i] = heapState[p];
      heapF[i] = heapF[p];
      i = p;
    }

    heapState[i] = state;
    heapF[i] = f;
  };

  const pop = (): number => {
    const [top] = heapState;

    heapSize -= 1;

    const lastState = heapState[heapSize];
    const lastF = heapF[heapSize];

    if (heapSize > 0) {
      let i = 0;

      while (true) {
        const left = (i << 1) + 1;

        if (left >= heapSize) break;

        const right = left + 1;
        const smallest =
          right < heapSize && heapF[right] < heapF[left] ? right : left;

        if (lastF <= heapF[smallest]) break;

        heapState[i] = heapState[smallest];
        heapF[i] = heapF[smallest];
        i = smallest;
      }

      heapState[i] = lastState;
      heapF[i] = lastF;
    }

    return top;
  };

  const heuristic = (ix: number, iy: number, dir: number): number => {
    const dx = endX - xs[ix];
    const dy = endY - ys[iy];
    let h = Math.abs(dx) + Math.abs(dy);

    if (Math.abs(dx) > ROUTER_EPS && Math.abs(dy) > ROUTER_EPS) {
      h += bendPenalty;
    } else if (
      Math.abs(dx) <= ROUTER_EPS &&
      Math.abs(dy) > ROUTER_EPS &&
      dir < 2
    ) {
      h += bendPenalty;
    } else if (
      Math.abs(dy) <= ROUTER_EPS &&
      Math.abs(dx) > ROUTER_EPS &&
      dir >= 2
    ) {
      h += bendPenalty;
    }

    return h;
  };

  const startState = ((startIy * nx + startIx) << 2) | startDir;

  gScore[startState] = 0;
  push(startState, heuristic(startIx, startIy, startDir));

  let expansions = 0;

  while (true) {
    if (heapSize === 0) break;

    const state = pop();

    if (closed[state] === 1) continue;

    closed[state] = 1;

    if (state === goalState) {
      const reversed: Vec2[] = [];
      let cur = parent[goalState];

      while (cur !== -1) {
        const cell = cur >>> 2;
        const ix = cell % nx;
        const iy = (cell - ix) / nx;

        reversed.push({ x: xs[ix], y: ys[iy] });
        cur = parent[cur];
      }

      reversed.reverse();

      return reversed;
    }

    expansions += 1;

    if (expansions > maxExpansions) return null;

    const g = gScore[state];
    const dir = state & 3;
    const cell = state >>> 2;
    const ix = cell % nx;
    const iy = (cell - ix) / nx;

    if (ix === endIx && iy === endIy && dir !== endOutDir) {
      const turnCost = dir === endEnterDir ? 0 : bendPenalty;
      const nextG = g + turnCost;

      if (nextG < gScore[goalState]) {
        gScore[goalState] = nextG;
        parent[goalState] = state;
        push(goalState, nextG);
      }
    }

    const revDir = oppositeDir(dir);

    if (
      revDir !== DIR_RIGHT &&
      ix + 1 < nx &&
      hBlocked[iy * hStride + ix] === 0
    ) {
      const nextIx = ix + 1;
      const nextState = ((iy * nx + nextIx) << 2) | DIR_RIGHT;

      if (closed[nextState] === 0) {
        const nextG =
          g + (xs[nextIx] - xs[ix]) + (dir === DIR_RIGHT ? 0 : bendPenalty);

        if (nextG < gScore[nextState]) {
          gScore[nextState] = nextG;
          parent[nextState] = state;
          push(nextState, nextG + heuristic(nextIx, iy, DIR_RIGHT));
        }
      }
    }

    if (
      revDir !== DIR_LEFT &&
      ix > 0 &&
      hBlocked[iy * hStride + (ix - 1)] === 0
    ) {
      const nextIx = ix - 1;
      const nextState = ((iy * nx + nextIx) << 2) | DIR_LEFT;

      if (closed[nextState] === 0) {
        const nextG =
          g + (xs[ix] - xs[nextIx]) + (dir === DIR_LEFT ? 0 : bendPenalty);

        if (nextG < gScore[nextState]) {
          gScore[nextState] = nextG;
          parent[nextState] = state;
          push(nextState, nextG + heuristic(nextIx, iy, DIR_LEFT));
        }
      }
    }

    if (revDir !== DIR_BOTTOM && iy + 1 < ny && vBlocked[iy * nx + ix] === 0) {
      const nextIy = iy + 1;
      const nextState = ((nextIy * nx + ix) << 2) | DIR_BOTTOM;

      if (closed[nextState] === 0) {
        const nextG =
          g + (ys[nextIy] - ys[iy]) + (dir === DIR_BOTTOM ? 0 : bendPenalty);

        if (nextG < gScore[nextState]) {
          gScore[nextState] = nextG;
          parent[nextState] = state;
          push(nextState, nextG + heuristic(ix, nextIy, DIR_BOTTOM));
        }
      }
    }

    if (revDir !== DIR_TOP && iy > 0 && vBlocked[(iy - 1) * nx + ix] === 0) {
      const nextIy = iy - 1;
      const nextState = ((nextIy * nx + ix) << 2) | DIR_TOP;

      if (closed[nextState] === 0) {
        const nextG =
          g + (ys[iy] - ys[nextIy]) + (dir === DIR_TOP ? 0 : bendPenalty);

        if (nextG < gScore[nextState]) {
          gScore[nextState] = nextG;
          parent[nextState] = state;
          push(nextState, nextG + heuristic(ix, nextIy, DIR_TOP));
        }
      }
    }
  }

  return null;
};

export const simplifyOrthogonal = (raw: readonly Vec2[]): Vec2[] => {
  const dedup: Vec2[] = [];

  for (const pt of raw) {
    const last = dedup.at(-1);

    if (
      !last ||
      Math.abs(last.x - pt.x) > ROUTER_EPS ||
      Math.abs(last.y - pt.y) > ROUTER_EPS
    ) {
      dedup.push(pt);
    }
  }

  if (dedup.length <= 2) {
    if (dedup.length === 1) return [dedup[0], dedup[0]];

    return dedup;
  }

  const out: Vec2[] = [dedup[0]];

  for (let i = 1; i < dedup.length - 1; i += 1) {
    const prev = out.at(-1);
    const cur = dedup[i];
    const next = dedup[i + 1];

    if (!prev) continue;
    const sameX =
      Math.abs(prev.x - cur.x) <= ROUTER_EPS &&
      Math.abs(cur.x - next.x) <= ROUTER_EPS;
    const sameY =
      Math.abs(prev.y - cur.y) <= ROUTER_EPS &&
      Math.abs(cur.y - next.y) <= ROUTER_EPS;

    if (!sameX && !sameY) {
      out.push(cur);
    }
  }

  const tail = dedup.at(-1);

  if (tail) out.push(tail);

  return out;
};

export const fallbackOrthogonalPath = (
  startPoint: Vec2,
  startStub: Vec2,
  endStub: Vec2,
  endPoint: Vec2
): Vec2[] => {
  const midX = (startStub.x + endStub.x) / 2;

  return simplifyOrthogonal([
    startPoint,
    startStub,
    { x: midX, y: startStub.y },
    { x: midX, y: endStub.y },
    endStub,
    endPoint,
  ]);
};

export const connectOrthogonally = (
  start: Vec2,
  startSide: CardinalSide,
  gridPath: readonly Vec2[],
  end: Vec2,
  endSide: CardinalSide
): Vec2[] => {
  const raw: Vec2[] = [start];
  const first = gridPath[0];

  if (first) {
    if (
      Math.abs(start.x - first.x) > ROUTER_EPS &&
      Math.abs(start.y - first.y) > ROUTER_EPS
    ) {
      if (startSide === 'left' || startSide === 'right') {
        raw.push({ x: first.x, y: start.y });
      } else {
        raw.push({ x: start.x, y: first.y });
      }
    }
    raw.push(...gridPath);
  }

  const last = gridPath.at(-1);

  if (
    last &&
    Math.abs(last.x - end.x) > ROUTER_EPS &&
    Math.abs(last.y - end.y) > ROUTER_EPS
  ) {
    if (endSide === 'left' || endSide === 'right') {
      raw.push({ x: last.x, y: end.y });
    } else {
      raw.push({ x: end.x, y: last.y });
    }
  }
  raw.push(end);

  return simplifyOrthogonal(raw);
};
