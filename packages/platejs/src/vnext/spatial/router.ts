import {
  type AABB,
  type CardinalSide,
  type Vec2,
  aabbExpand,
  aabbIntersects,
  aabbUnion,
  isFiniteAabb,
  isFiniteVec2,
} from './geometry';
import {
  buildEdgeBitsets,
  capAxisCoordinates,
  collectNarrowGapMidpoints,
  connectOrthogonally,
  fallbackOrthogonalPath,
  findCoordIndex,
  ROUTER_EPS,
  runGridAStar,
  sideToDir,
  simplifyOrthogonal,
} from './router-grid';
import type { ReadonlySpatialTree } from './rtree';

/** Start or end anchor for orthogonal connector routing, with optional host bounds and preferred exit side. */
export type ConnectorEndpoint = Readonly<{
  bounds?: AABB;
  point: Vec2;
  side?: CardinalSide;
}>;

/** Named axis-aligned obstacle box avoided by orthogonal connector routing. */
export type ConnectorObstacle = Readonly<{
  bounds: AABB;
  id: string;
}>;

/** Parameters for orthogonal A* connector routing, including endpoints, obstacle source, padding, stub length, and bend cost. */
export type ConnectorRouteInput = Readonly<{
  bendPenalty?: number;
  corridorMargin?: number;
  end: ConnectorEndpoint;
  excludeIds?: ReadonlySet<string> | readonly string[];
  maxExpansions?: number;
  obstacles: ReadonlySpatialTree | readonly ConnectorObstacle[];
  padding?: number;
  start: ConnectorEndpoint;
  stubLength?: number;
}>;

/** Computed orthogonal polyline route with inferred endpoint sides, bend count, total length, and detour status. */
export type ConnectorRoute = Readonly<{
  bends: number;
  endSide: CardinalSide;
  length: number;
  points: readonly Vec2[];
  routedAroundObstacles: boolean;
  startSide: CardinalSide;
}>;

const EPS = ROUTER_EPS;
const MAX_GRID_AXIS = 64;
const DEFAULT_PADDING = 12;
const DEFAULT_BEND_PENALTY = 40;
const DEFAULT_MAX_EXPANSIONS = 4096;

const sideVector = (side: CardinalSide): Vec2 => {
  switch (side) {
    case 'right': {
      return { x: 1, y: 0 };
    }
    case 'left': {
      return { x: -1, y: 0 };
    }
    case 'bottom': {
      return { x: 0, y: 1 };
    }
    default: {
      return { x: 0, y: -1 };
    }
  }
};

const inferSide = (
  endpoint: ConnectorEndpoint,
  other: Vec2,
  fallback: CardinalSide
): CardinalSide => {
  if (endpoint.side) return endpoint.side;

  const { bounds, point } = endpoint;

  if (bounds) {
    const dLeft = Math.abs(point.x - bounds.minX);
    const dRight = Math.abs(point.x - bounds.maxX);
    const dTop = Math.abs(point.y - bounds.minY);
    const dBottom = Math.abs(point.y - bounds.maxY);
    const minDist = Math.min(dLeft, dRight, dTop, dBottom);
    const matches: CardinalSide[] = [];

    if (Math.abs(dLeft - minDist) <= 1e-3) matches.push('left');
    if (Math.abs(dRight - minDist) <= 1e-3) matches.push('right');
    if (Math.abs(dTop - minDist) <= 1e-3) matches.push('top');
    if (Math.abs(dBottom - minDist) <= 1e-3) matches.push('bottom');

    if (matches.length === 1) return matches[0];
  }

  const dx = other.x - point.x;
  const dy = other.y - point.y;

  if (Math.abs(dx) <= EPS && Math.abs(dy) <= EPS) return fallback;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'right' : 'left';

  return dy >= 0 ? 'bottom' : 'top';
};

const isSpatialTree = (
  obstacles: ReadonlySpatialTree | readonly ConnectorObstacle[]
): obstacles is ReadonlySpatialTree =>
  !Array.isArray(obstacles) &&
  typeof (obstacles as ReadonlySpatialTree).queryViewport === 'function';

const toExcludeSet = (
  excludeIds?: ReadonlySet<string> | readonly string[]
): ReadonlySet<string> | null => {
  if (!excludeIds) return null;
  if (Array.isArray(excludeIds)) {
    return excludeIds.length > 0 ? new Set(excludeIds) : null;
  }

  return (excludeIds as ReadonlySet<string>).size > 0
    ? (excludeIds as ReadonlySet<string>)
    : null;
};

const queryObstaclesIn = (
  source: ReadonlySpatialTree | readonly ConnectorObstacle[],
  area: AABB,
  excluded: ReadonlySet<string> | null
): AABB[] => {
  const result: AABB[] = [];

  if (isSpatialTree(source)) {
    for (const id of source.queryViewport(area)) {
      if (excluded?.has(id)) continue;

      const box = source.get(id);

      if (box) result.push(box);
    }

    return result;
  }

  for (const obs of source) {
    if (excluded?.has(obs.id)) continue;
    if (aabbIntersects(obs.bounds, area)) {
      result.push(obs.bounds);
    }
  }

  return result;
};

const computeStubPoint = (
  endpoint: ConnectorEndpoint,
  side: CardinalSide,
  stubLength: number
): Vec2 => {
  const { bounds, point } = endpoint;

  if (bounds) {
    switch (side) {
      case 'right': {
        return { x: Math.max(point.x, bounds.maxX) + stubLength, y: point.y };
      }
      case 'left': {
        return { x: Math.min(point.x, bounds.minX) - stubLength, y: point.y };
      }
      case 'bottom': {
        return { x: point.x, y: Math.max(point.y, bounds.maxY) + stubLength };
      }
      default: {
        return { x: point.x, y: Math.min(point.y, bounds.minY) - stubLength };
      }
    }
  }

  const vec = sideVector(side);

  return {
    x: point.x + vec.x * stubLength,
    y: point.y + vec.y * stubLength,
  };
};

const shortenStubIfBlocked = (
  origin: Vec2,
  stub: Vec2,
  side: CardinalSide,
  obstacles: readonly AABB[]
): Vec2 => {
  let sx = stub.x;
  let sy = stub.y;

  for (const obs of obstacles) {
    if (side === 'right') {
      if (
        origin.y > obs.minY + EPS &&
        origin.y < obs.maxY - EPS &&
        obs.minX > origin.x + EPS &&
        obs.minX < sx
      ) {
        sx = origin.x + Math.max(1, (obs.minX - origin.x) / 2);
      }
    } else if (side === 'left') {
      if (
        origin.y > obs.minY + EPS &&
        origin.y < obs.maxY - EPS &&
        obs.maxX < origin.x - EPS &&
        obs.maxX > sx
      ) {
        sx = origin.x - Math.max(1, (origin.x - obs.maxX) / 2);
      }
    } else if (side === 'bottom') {
      if (
        origin.x > obs.minX + EPS &&
        origin.x < obs.maxX - EPS &&
        obs.minY > origin.y + EPS &&
        obs.minY < sy
      ) {
        sy = origin.y + Math.max(1, (obs.minY - origin.y) / 2);
      }
    } else if (
      origin.x > obs.minX + EPS &&
      origin.x < obs.maxX - EPS &&
      obs.maxY < origin.y - EPS &&
      obs.maxY > sy
    ) {
      sy = origin.y - Math.max(1, (origin.y - obs.maxY) / 2);
    }
  }

  return { x: sx, y: sy };
};

const orthoSegmentHitsBox = (a: Vec2, b: Vec2, box: AABB): boolean => {
  if (Math.abs(a.y - b.y) <= EPS) {
    const { y } = a;

    if (y <= box.minY + EPS || y >= box.maxY - EPS) return false;

    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);

    return maxX > box.minX + EPS && minX < box.maxX - EPS;
  }

  const { x } = a;

  if (x <= box.minX + EPS || x >= box.maxX - EPS) return false;

  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);

  return maxY > box.minY + EPS && minY < box.maxY - EPS;
};

const measurePolyline = (
  points: readonly Vec2[]
): Readonly<{ bends: number; length: number }> => {
  let length = 0;

  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];

    length += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
  }

  return {
    bends: Math.max(0, points.length - 2),
    length,
  };
};

const pathRespectsSides = (
  points: readonly Vec2[],
  startSide: CardinalSide,
  endSide: CardinalSide
): boolean => {
  if (points.length < 2) return true;

  const [s0, s1] = points;
  const sv = sideVector(startSide);

  if (sv.x !== 0) {
    if (Math.abs(s1.y - s0.y) > EPS || (s1.x - s0.x) * sv.x < -EPS) {
      return false;
    }
  } else if (Math.abs(s1.x - s0.x) > EPS || (s1.y - s0.y) * sv.y < -EPS) {
    return false;
  }

  const e0 = points.at(-2);
  const e1 = points.at(-1);

  if (!e0 || !e1) return true;
  const ev = sideVector(endSide);

  if (ev.x !== 0) {
    if (Math.abs(e1.y - e0.y) > EPS || (e1.x - e0.x) * -ev.x < -EPS) {
      return false;
    }
  } else if (Math.abs(e1.x - e0.x) > EPS || (e1.y - e0.y) * -ev.y < -EPS) {
    return false;
  }

  return true;
};

const polylineClearsObstacles = (
  points: readonly Vec2[],
  paddedExternal: readonly AABB[],
  endpointBoxes: readonly AABB[]
): boolean => {
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];

    for (const obs of paddedExternal) {
      if (orthoSegmentHitsBox(a, b, obs)) return false;
    }
    for (const box of endpointBoxes) {
      if (orthoSegmentHitsBox(a, b, box)) return false;
    }
  }

  return true;
};

const tryFastPath = (
  start: ConnectorEndpoint,
  end: ConnectorEndpoint,
  startSide: CardinalSide,
  endSide: CardinalSide,
  startStub: Vec2,
  endStub: Vec2,
  paddedExternal: readonly AABB[],
  endpointBoxes: readonly AABB[],
  bendPenalty: number
): Vec2[] | null => {
  const sp = start.point;
  const ep = end.point;
  const candidates: Vec2[][] = [];

  if (Math.abs(sp.y - ep.y) <= EPS || Math.abs(sp.x - ep.x) <= EPS) {
    candidates.push([sp, ep]);
  }

  candidates.push([sp, { x: ep.x, y: sp.y }, ep]);
  candidates.push([sp, { x: sp.x, y: ep.y }, ep]);

  const midX = (startStub.x + endStub.x) / 2;
  const midY = (startStub.y + endStub.y) / 2;

  candidates.push([sp, { x: midX, y: sp.y }, { x: midX, y: ep.y }, ep]);
  candidates.push([sp, { x: sp.x, y: midY }, { x: ep.x, y: midY }, ep]);

  if (startSide === 'right' && endSide === 'right') {
    const outerX = Math.max(startStub.x, endStub.x);

    candidates.push([sp, { x: outerX, y: sp.y }, { x: outerX, y: ep.y }, ep]);
  } else if (startSide === 'left' && endSide === 'left') {
    const outerX = Math.min(startStub.x, endStub.x);

    candidates.push([sp, { x: outerX, y: sp.y }, { x: outerX, y: ep.y }, ep]);
  } else if (startSide === 'bottom' && endSide === 'bottom') {
    const outerY = Math.max(startStub.y, endStub.y);

    candidates.push([sp, { x: sp.x, y: outerY }, { x: ep.x, y: outerY }, ep]);
  } else if (startSide === 'top' && endSide === 'top') {
    const outerY = Math.min(startStub.y, endStub.y);

    candidates.push([sp, { x: sp.x, y: outerY }, { x: ep.x, y: outerY }, ep]);
  }

  let best: Vec2[] | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const raw of candidates) {
    const simplified = simplifyOrthogonal(raw);

    if (!pathRespectsSides(simplified, startSide, endSide)) continue;
    if (!polylineClearsObstacles(simplified, paddedExternal, endpointBoxes)) {
      continue;
    }

    const { bends, length } = measurePolyline(simplified);
    const score = length + bends * bendPenalty;

    if (score < bestScore) {
      bestScore = score;
      best = simplified;
    }
  }

  return best;
};

/**
 * Shared corridor box derivation for both `routeOrthogonalConnector` and
 * `defineConnectorRouteIndex` so cached corridor queries always cover endpoint
 * bounds, stubs, and margin identically.
 *
 * @internal
 */
export const computeRouteCorridorBox = (input: {
  corridorMargin?: number;
  end: ConnectorEndpoint;
  padding?: number;
  start: ConnectorEndpoint;
  stubLength?: number;
}): Readonly<{ corridor: AABB; coreBox: AABB; padding: number }> => {
  const padding = Math.max(0, input.padding ?? DEFAULT_PADDING);
  const stubLength = Math.max(1, input.stubLength ?? Math.max(padding, 16));
  const corridorMargin = Math.max(
    padding * 2,
    input.corridorMargin ?? Math.max(padding * 4, 80)
  );
  const startSide = inferSide(input.start, input.end.point, 'right');
  const endSide = inferSide(input.end, input.start.point, 'left');
  const rawStartStub = computeStubPoint(input.start, startSide, stubLength);
  const rawEndStub = computeStubPoint(input.end, endSide, stubLength);

  let coreBox: AABB = {
    maxX: Math.max(
      input.start.point.x,
      rawStartStub.x,
      input.end.point.x,
      rawEndStub.x
    ),
    maxY: Math.max(
      input.start.point.y,
      rawStartStub.y,
      input.end.point.y,
      rawEndStub.y
    ),
    minX: Math.min(
      input.start.point.x,
      rawStartStub.x,
      input.end.point.x,
      rawEndStub.x
    ),
    minY: Math.min(
      input.start.point.y,
      rawStartStub.y,
      input.end.point.y,
      rawEndStub.y
    ),
  };

  if (input.start.bounds && isFiniteAabb(input.start.bounds)) {
    coreBox = aabbUnion(coreBox, input.start.bounds);
  }
  if (input.end.bounds && isFiniteAabb(input.end.bounds)) {
    coreBox = aabbUnion(coreBox, input.end.bounds);
  }

  return {
    coreBox,
    corridor: aabbExpand(coreBox, corridorMargin),
    padding,
  };
};

const tryOuterPerimeterDetour = (
  start: ConnectorEndpoint,
  end: ConnectorEndpoint,
  startSide: CardinalSide,
  endSide: CardinalSide,
  startStub: Vec2,
  endStub: Vec2,
  outerEnv: AABB,
  paddedExternal: readonly AABB[],
  endpointBoxes: readonly AABB[],
  bendPenalty: number
): Vec2[] | null => {
  const sp = start.point;
  const ep = end.point;
  const candidates: Vec2[][] = [
    [
      sp,
      startStub,
      { x: startStub.x, y: outerEnv.minY },
      { x: endStub.x, y: outerEnv.minY },
      endStub,
      ep,
    ],
    [
      sp,
      startStub,
      { x: startStub.x, y: outerEnv.maxY },
      { x: endStub.x, y: outerEnv.maxY },
      endStub,
      ep,
    ],
    [
      sp,
      startStub,
      { x: outerEnv.minX, y: startStub.y },
      { x: outerEnv.minX, y: endStub.y },
      endStub,
      ep,
    ],
    [
      sp,
      startStub,
      { x: outerEnv.maxX, y: startStub.y },
      { x: outerEnv.maxX, y: endStub.y },
      endStub,
      ep,
    ],
  ];

  let best: Vec2[] | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const raw of candidates) {
    const simplified = simplifyOrthogonal(raw);

    if (!pathRespectsSides(simplified, startSide, endSide)) continue;
    if (!polylineClearsObstacles(simplified, paddedExternal, endpointBoxes)) {
      continue;
    }
    const { bends, length } = measurePolyline(simplified);
    const score = length + bends * bendPenalty;

    if (score < bestScore) {
      bestScore = score;
      best = simplified;
    }
  }

  return best;
};

/** Route an orthogonal polyline between two endpoints around obstacles using a visibility-grid A* search with corridor cutoff. */
export const routeOrthogonalConnector = (
  input: ConnectorRouteInput
): ConnectorRoute => {
  const { end, start } = input;

  if (!isFiniteVec2(start.point) || !isFiniteVec2(end.point)) {
    throw new RangeError('Connector endpoints must have finite coordinates');
  }
  if (start.bounds && !isFiniteAabb(start.bounds)) {
    throw new RangeError('Connector start.bounds must be a finite AABB');
  }
  if (end.bounds && !isFiniteAabb(end.bounds)) {
    throw new RangeError('Connector end.bounds must be a finite AABB');
  }

  const padding = Math.max(0, input.padding ?? DEFAULT_PADDING);
  const stubLength = Math.max(1, input.stubLength ?? Math.max(padding, 16));
  const bendPenalty = Math.max(0, input.bendPenalty ?? DEFAULT_BEND_PENALTY);
  const corridorMargin = Math.max(
    padding * 2,
    input.corridorMargin ?? Math.max(padding * 4, 80)
  );
  const maxExpansions = Math.max(
    1,
    Math.floor(input.maxExpansions ?? DEFAULT_MAX_EXPANSIONS)
  );

  const startSide = inferSide(start, end.point, 'right');
  const endSide = inferSide(end, start.point, 'left');

  if (
    Math.abs(start.point.x - end.point.x) <= EPS &&
    Math.abs(start.point.y - end.point.y) <= EPS
  ) {
    return {
      bends: 0,
      endSide,
      length: 0,
      points: [start.point, end.point],
      routedAroundObstacles: false,
      startSide,
    };
  }

  const rawStartStub = computeStubPoint(start, startSide, stubLength);
  const rawEndStub = computeStubPoint(end, endSide, stubLength);

  let coreBox: AABB = {
    maxX: Math.max(start.point.x, rawStartStub.x, end.point.x, rawEndStub.x),
    maxY: Math.max(start.point.y, rawStartStub.y, end.point.y, rawEndStub.y),
    minX: Math.min(start.point.x, rawStartStub.x, end.point.x, rawEndStub.x),
    minY: Math.min(start.point.y, rawStartStub.y, end.point.y, rawEndStub.y),
  };

  if (start.bounds) coreBox = aabbUnion(coreBox, start.bounds);
  if (end.bounds) coreBox = aabbUnion(coreBox, end.bounds);

  const excluded = toExcludeSet(input.excludeIds);
  let corridor = aabbExpand(coreBox, corridorMargin);
  let corridorObstacles = queryObstaclesIn(input.obstacles, corridor, excluded);

  // Expand up to 2 passes when a blocking obstacle straddles the corridor edge.
  for (let pass = 0; pass < 2; pass += 1) {
    let expanded = corridor;

    for (const obs of corridorObstacles) {
      if (aabbIntersects(obs, aabbExpand(coreBox, padding * 2))) {
        expanded = aabbUnion(expanded, aabbExpand(obs, padding * 2));
      }
    }

    if (
      expanded.minX >= corridor.minX - EPS &&
      expanded.minY >= corridor.minY - EPS &&
      expanded.maxX <= corridor.maxX + EPS &&
      expanded.maxY <= corridor.maxY + EPS
    ) {
      break;
    }

    corridor = expanded;
    corridorObstacles = queryObstaclesIn(input.obstacles, corridor, excluded);
  }

  const startStub = shortenStubIfBlocked(
    start.point,
    rawStartStub,
    startSide,
    corridorObstacles
  );
  const endStub = shortenStubIfBlocked(
    end.point,
    rawEndStub,
    endSide,
    corridorObstacles
  );

  const paddedExternal = corridorObstacles.map((obs) =>
    padding > 0 ? aabbExpand(obs, padding) : obs
  );
  const endpointRawBoxes: AABB[] = [];

  if (start.bounds) endpointRawBoxes.push(start.bounds);
  if (end.bounds) endpointRawBoxes.push(end.bounds);

  const fastPath = tryFastPath(
    start,
    end,
    startSide,
    endSide,
    startStub,
    endStub,
    paddedExternal,
    endpointRawBoxes,
    bendPenalty
  );

  if (fastPath) {
    const { bends, length } = measurePolyline(fastPath);

    return {
      bends,
      endSide,
      length,
      points: fastPath,
      routedAroundObstacles: false,
      startSide,
    };
  }

  const mandatoryXs: number[] = [
    start.point.x,
    startStub.x,
    end.point.x,
    endStub.x,
    (startStub.x + endStub.x) / 2,
  ];
  const mandatoryYs: number[] = [
    start.point.y,
    startStub.y,
    end.point.y,
    endStub.y,
    (startStub.y + endStub.y) / 2,
  ];

  const startClearPad = start.bounds
    ? Math.min(
        padding,
        Math.max(
          0,
          Math.abs(startStub.x - start.point.x) +
            Math.abs(startStub.y - start.point.y)
        )
      )
    : 0;
  const endClearPad = end.bounds
    ? Math.min(
        padding,
        Math.max(
          0,
          Math.abs(endStub.x - end.point.x) + Math.abs(endStub.y - end.point.y)
        )
      )
    : 0;

  if (start.bounds) {
    const b = aabbExpand(start.bounds, startClearPad);

    mandatoryXs.push(b.minX, b.maxX);
    mandatoryYs.push(b.minY, b.maxY);
  }
  if (end.bounds) {
    const b = aabbExpand(end.bounds, endClearPad);

    mandatoryXs.push(b.minX, b.maxX);
    mandatoryYs.push(b.minY, b.maxY);
  }

  let envMinX = Math.min(...mandatoryXs);
  let envMaxX = Math.max(...mandatoryXs);
  let envMinY = Math.min(...mandatoryYs);
  let envMaxY = Math.max(...mandatoryYs);

  const optionalXs: number[] = [];
  const optionalYs: number[] = [];

  for (const box of paddedExternal) {
    optionalXs.push(box.minX, box.maxX);
    optionalYs.push(box.minY, box.maxY);

    if (box.minX < envMinX) envMinX = box.minX;
    if (box.maxX > envMaxX) envMaxX = box.maxX;
    if (box.minY < envMinY) envMinY = box.minY;
    if (box.maxY > envMaxY) envMaxY = box.maxY;
  }

  const allForGaps =
    endpointRawBoxes.length > 0
      ? [...corridorObstacles, ...endpointRawBoxes]
      : corridorObstacles;
  const narrowMids = collectNarrowGapMidpoints(allForGaps, padding);

  optionalXs.push(...narrowMids.xs);
  optionalYs.push(...narrowMids.ys);

  const outerPad = Math.max(padding, 16);

  mandatoryXs.push(envMinX - outerPad, envMaxX + outerPad);
  mandatoryYs.push(envMinY - outerPad, envMaxY + outerPad);

  const xs = capAxisCoordinates(
    mandatoryXs,
    optionalXs,
    Math.min(startStub.x, endStub.x),
    Math.max(startStub.x, endStub.x),
    MAX_GRID_AXIS
  );
  const ys = capAxisCoordinates(
    mandatoryYs,
    optionalYs,
    Math.min(startStub.y, endStub.y),
    Math.max(startStub.y, endStub.y),
    MAX_GRID_AXIS
  );

  const startIx = findCoordIndex(xs, startStub.x);
  const startIy = findCoordIndex(ys, startStub.y);
  const endIx = findCoordIndex(xs, endStub.x);
  const endIy = findCoordIndex(ys, endStub.y);
  const startDir = sideToDir(startSide);

  const tier1Boxes: AABB[] = [...paddedExternal];

  if (start.bounds) {
    tier1Boxes.push(aabbExpand(start.bounds, startClearPad));
  }
  if (end.bounds) {
    tier1Boxes.push(aabbExpand(end.bounds, endClearPad));
  }

  const bitsets1 = buildEdgeBitsets(xs, ys, tier1Boxes);
  let gridPath = runGridAStar(
    xs,
    ys,
    bitsets1.hBlocked,
    bitsets1.vBlocked,
    startIx,
    startIy,
    startDir,
    endIx,
    endIy,
    endSide,
    bendPenalty,
    maxExpansions
  );

  // If full-padding clearance is boxed in (e.g. narrow gap < 2*padding), retry
  // against raw obstacle interiors using the narrow-gap midpoint channels.
  if (!gridPath && padding > 0) {
    const tier2Boxes = [...corridorObstacles, ...endpointRawBoxes];
    const bitsets2 = buildEdgeBitsets(xs, ys, tier2Boxes);

    gridPath = runGridAStar(
      xs,
      ys,
      bitsets2.hBlocked,
      bitsets2.vBlocked,
      startIx,
      startIy,
      startDir,
      endIx,
      endIy,
      endSide,
      bendPenalty,
      maxExpansions
    );
  }

  if (gridPath) {
    const points = connectOrthogonally(
      start.point,
      startSide,
      gridPath,
      end.point,
      endSide
    );
    const { bends, length } = measurePolyline(points);

    return {
      bends,
      endSide,
      length,
      points,
      routedAroundObstacles: true,
      startSide,
    };
  }

  const outerEnv: AABB = {
    maxX: envMaxX + outerPad,
    maxY: envMaxY + outerPad,
    minX: envMinX - outerPad,
    minY: envMinY - outerPad,
  };
  // Re-query obstacles across `outerEnv` so perimeter detours never cross
  // obstacles outside the initial corridor while reporting `routedAroundObstacles: true`.
  const outerObstacles = queryObstaclesIn(
    input.obstacles,
    aabbExpand(outerEnv, padding),
    excluded
  );
  const outerPaddedExternal = outerObstacles.map((obs) =>
    aabbExpand(obs, padding)
  );
  const perimeterDetour =
    tryOuterPerimeterDetour(
      start,
      end,
      startSide,
      endSide,
      startStub,
      endStub,
      outerEnv,
      outerPaddedExternal,
      endpointRawBoxes,
      bendPenalty
    ) ??
    tryOuterPerimeterDetour(
      start,
      end,
      startSide,
      endSide,
      startStub,
      endStub,
      outerEnv,
      outerObstacles,
      endpointRawBoxes,
      bendPenalty
    );

  if (perimeterDetour) {
    const { bends, length } = measurePolyline(perimeterDetour);

    return {
      bends,
      endSide,
      length,
      points: perimeterDetour,
      routedAroundObstacles: true,
      startSide,
    };
  }

  const fallback = fallbackOrthogonalPath(
    start.point,
    startStub,
    endStub,
    end.point
  );
  const { bends, length } = measurePolyline(fallback);

  return {
    bends,
    endSide,
    length,
    points: fallback,
    routedAroundObstacles: false,
    startSide,
  };
};
