import { defineIndex, defineRecordFoldIndex } from '../core/index-definition';
import type {
  EditorIndex,
  EditorKeyedIndex,
  IndexReadContext,
} from '../interfaces/index-engine';
import type {
  RecordSetHandle,
  RecordValueOfSpec,
  SchemaRecordSet,
} from '../interfaces/schema';
import {
  type AABB,
  aabbExpand,
  aabbIntersects,
  aabbUnion,
  isFiniteAabb,
} from './geometry';
import {
  type ConnectorEndpoint,
  type ConnectorObstacle,
  type ConnectorRoute,
  computeRouteCorridorBox,
  routeOrthogonalConnector,
} from './router';
import {
  createSpatialTree,
  type ReadonlySpatialTree,
  type SpatialEntry,
  type SpatialTree,
} from './rtree';

/** Specification for a `#2`-driven incremental R-tree spatial index over a `#1` record set. */
export type SpatialIndexSpec<TSpec extends SchemaRecordSet> = Readonly<{
  /** Extract finite bounds for one record, or return `null`/`undefined` to omit it from the spatial tree. */
  bounds: (
    record: RecordValueOfSpec<TSpec>,
    id: string
  ) => AABB | null | undefined;
  /** Source `#1` record set handle. */
  from: RecordSetHandle<string, TSpec>;
  /** Maximum entries per R-tree node (default `9`). */
  maxEntries?: number;
}>;

/**
 * Define a `#2`-reactive incremental R-tree spatial index over a `#1` record set.
 *
 * Returns a standard `EditorIndex<ReadonlySpatialTree<string>>` readable through
 * `editor.read.index(handle)`, `state.index(handle)`, `tx.index(handle)`,
 * `ctx.index(handle)`, and `useEditorIndex(handle)`. Committed edits apply only
 * touched record IDs in O(k log N) with AABB early cutoff and return O(1)
 * immutable snapshots; draft, `#4` lens, and frozen reads evaluate cleanly from
 * their active projected record store.
 */
export function defineSpatialIndex<TSpec extends SchemaRecordSet>(
  name: string,
  spec: SpatialIndexSpec<TSpec>
): EditorIndex<ReadonlySpatialTree> {
  const { bounds, from, maxEntries } = spec;

  if (typeof bounds !== 'function') {
    throw new TypeError('defineSpatialIndex requires a `bounds` function.');
  }

  return defineRecordFoldIndex<TSpec, SpatialTree, ReadonlySpatialTree>(name, {
    apply(tree, changes) {
      // Stage every user `bounds()` callback before mutating `tree` so a throw
      // never leaves the spatial tree half-updated.
      const staged: Array<Readonly<{ bounds: AABB | null; id: string }>> = [];

      for (const change of changes) {
        if (change.record === undefined) {
          staged.push({ bounds: null, id: change.id });
          continue;
        }

        const next = bounds(
          change.record as RecordValueOfSpec<TSpec>,
          change.id
        );

        staged.push({
          bounds:
            next && isFiniteAabb(next)
              ? {
                  maxX: next.maxX,
                  maxY: next.maxY,
                  minX: next.minX,
                  minY: next.minY,
                }
              : null,
          id: change.id,
        });
      }

      let mutated = false;

      for (const entry of staged) {
        if (entry.bounds === null) {
          if (tree.remove(entry.id)) mutated = true;
        } else if (tree.update(entry.id, entry.bounds)) {
          mutated = true;
        }
      }

      return mutated;
    },
    from,
    init(entries) {
      const tree = createSpatialTree(
        maxEntries === undefined ? undefined : { maxEntries }
      );
      const initial: SpatialEntry[] = [];

      for (const [id, record] of entries) {
        const next = bounds(record as RecordValueOfSpec<TSpec>, id);

        if (next && isFiniteAabb(next)) {
          initial.push({
            bounds: {
              maxX: next.maxX,
              maxY: next.maxY,
              minX: next.minX,
              minY: next.minY,
            },
            id,
          });
        }
      }

      if (initial.length > 0) {
        tree.load(initial);
      }

      return tree;
    },
    snapshot(tree) {
      return tree.snapshot();
    },
  });
}

const ROUTE_CELL_SIZE = 256;
const MAX_CELLS_PER_OBSTACLE = 64;
const MAX_CORRIDOR_CELLS = 256;
const LARGE_OBSTACLE_BUCKET = '__large__';

const cellKey = (cx: number, cy: number): string => `${cx},${cy}`;

const obstacleCellsForAabb = (box: AABB): readonly string[] => {
  if (!isFiniteAabb(box)) return [];

  const minCx = Math.floor(box.minX / ROUTE_CELL_SIZE);
  const maxCx = Math.floor(box.maxX / ROUTE_CELL_SIZE);
  const minCy = Math.floor(box.minY / ROUTE_CELL_SIZE);
  const maxCy = Math.floor(box.maxY / ROUTE_CELL_SIZE);
  const spanX = maxCx - minCx + 1;
  const spanY = maxCy - minCy + 1;

  if (
    !Number.isFinite(spanX) ||
    !Number.isFinite(spanY) ||
    spanX <= 0 ||
    spanY <= 0 ||
    spanX * spanY > MAX_CELLS_PER_OBSTACLE
  ) {
    return [LARGE_OBSTACLE_BUCKET];
  }

  const keys: string[] = [];

  for (let cx = minCx; cx <= maxCx; cx += 1) {
    for (let cy = minCy; cy <= maxCy; cy += 1) {
      keys.push(cellKey(cx, cy));
    }
  }

  return keys;
};

const sameConnectorRoute = (
  left: ConnectorRoute | null,
  right: ConnectorRoute | null
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.bends !== right.bends ||
    left.length !== right.length ||
    left.startSide !== right.startSide ||
    left.endSide !== right.endSide ||
    left.routedAroundObstacles !== right.routedAroundObstacles ||
    left.points.length !== right.points.length
  ) {
    return false;
  }

  for (let i = 0; i < left.points.length; i += 1) {
    if (
      left.points[i].x !== right.points[i].x ||
      left.points[i].y !== right.points[i].y
    ) {
      return false;
    }
  }

  return true;
};

/** Resolved routing request returned by `defineConnectorRouteIndex.resolve`. */
export type ResolvedConnectorRouteRequest = Readonly<{
  bendPenalty?: number;
  corridorMargin?: number;
  end: ConnectorEndpoint;
  excludeIds?: ReadonlySet<string> | readonly string[];
  maxExpansions?: number;
  padding?: number;
  start: ConnectorEndpoint;
  stubLength?: number;
}>;

/** Specification for a `#2`-cached orthogonal connector route index. */
export type ConnectorRouteIndexSpec<TObstacleSpec extends SchemaRecordSet> =
  Readonly<{
    maxEntries?: number;
    obstacles: Readonly<{
      bounds: (
        record: RecordValueOfSpec<TObstacleSpec>,
        id: string
      ) => AABB | null | undefined;
      from: RecordSetHandle<string, TObstacleSpec>;
    }>;
    resolve: (
      ctx: IndexReadContext,
      connectorId: string
    ) => ResolvedConnectorRouteRequest | null | undefined;
  }>;

/**
 * Define a `#2` keyed Salsa index caching obstacle-avoiding orthogonal
 * connector routes with corridor-scoped invalidation and structural waypoint
 * early cutoff.
 *
 * Obstacles are partitioned into internal spatial grid cells plus an overflow
 * lane for oversized frames, and each candidate obstacle record is read through
 * `ctx.records.get` so in-cell moves also invalidate cleanly while unrelated
 * obstacles outside the searched corridor trigger zero recomputations.
 */
export function defineConnectorRouteIndex<
  TObstacleSpec extends SchemaRecordSet,
>(
  name: string,
  spec: ConnectorRouteIndexSpec<TObstacleSpec>
): EditorKeyedIndex<string, ConnectorRoute | null> {
  const { maxEntries, obstacles, resolve } = spec;

  if (typeof resolve !== 'function') {
    throw new TypeError(
      'defineConnectorRouteIndex requires a `resolve` function.'
    );
  }
  if (!obstacles || typeof obstacles.bounds !== 'function') {
    throw new TypeError(
      'defineConnectorRouteIndex requires `obstacles.from` and `obstacles.bounds`.'
    );
  }

  const obstacleCells = defineIndex(`${name}:obstacle-cells`, {
    from: obstacles.from,
    keys: (record, id) => {
      const box = obstacles.bounds(record, id);

      return box ? obstacleCellsForAabb(box) : [];
    },
  });

  return defineIndex<ConnectorRoute | null>(name, {
    compute(ctx, connectorId) {
      const req = resolve(ctx, connectorId);

      if (!req) return null;

      const { corridor, padding } = computeRouteCorridorBox({
        ...(req.corridorMargin === undefined
          ? {}
          : { corridorMargin: req.corridorMargin }),
        end: req.end,
        ...(req.padding === undefined ? {} : { padding: req.padding }),
        start: req.start,
        ...(req.stubLength === undefined ? {} : { stubLength: req.stubLength }),
      });
      const excluded =
        req.excludeIds === undefined
          ? null
          : req.excludeIds instanceof Set
            ? req.excludeIds
            : new Set(req.excludeIds);

      let searchBox: AABB = aabbExpand(corridor, padding);

      const queriedCells = new Set<string>();
      const candidateIds = new Set<string>();
      const collectedMap = new Map<string, AABB>();

      const collectLarge = () => {
        for (const id of ctx.index(obstacleCells, LARGE_OBSTACLE_BUCKET)) {
          candidateIds.add(id);
        }
      };

      collectLarge();

      let fullFallback = false;

      for (let pass = 0; pass < 3; pass += 1) {
        const minCx = Math.floor(searchBox.minX / ROUTE_CELL_SIZE);
        const maxCx = Math.floor(searchBox.maxX / ROUTE_CELL_SIZE);
        const minCy = Math.floor(searchBox.minY / ROUTE_CELL_SIZE);
        const maxCy = Math.floor(searchBox.maxY / ROUTE_CELL_SIZE);
        const cellCount = (maxCx - minCx + 1) * (maxCy - minCy + 1);

        if (
          !Number.isFinite(cellCount) ||
          cellCount <= 0 ||
          cellCount > MAX_CORRIDOR_CELLS
        ) {
          fullFallback = true;
          for (const [id] of ctx.records.entries(obstacles.from)) {
            candidateIds.add(id);
          }
        } else {
          for (let cx = minCx; cx <= maxCx; cx += 1) {
            for (let cy = minCy; cy <= maxCy; cy += 1) {
              const key = cellKey(cx, cy);

              if (queriedCells.has(key)) continue;
              queriedCells.add(key);
              for (const id of ctx.index(obstacleCells, key)) {
                candidateIds.add(id);
              }
            }
          }
        }

        let expanded = false;
        let nextBox = searchBox;

        for (const id of candidateIds) {
          if (excluded?.has(id) || collectedMap.has(id)) continue;
          const rec = ctx.records.get(obstacles.from, id);

          if (!rec) continue;
          const box = obstacles.bounds(
            rec as RecordValueOfSpec<TObstacleSpec>,
            id
          );

          if (!box || !isFiniteAabb(box)) continue;
          const inflated = aabbExpand(box, padding);

          if (aabbIntersects(inflated, searchBox)) {
            collectedMap.set(id, box);
            const grown = aabbUnion(nextBox, aabbExpand(box, padding * 2));

            if (
              grown.minX < nextBox.minX ||
              grown.minY < nextBox.minY ||
              grown.maxX > nextBox.maxX ||
              grown.maxY > nextBox.maxY
            ) {
              nextBox = grown;
              expanded = true;
            }
          }
        }

        if (!expanded || fullFallback) break;
        searchBox = nextBox;
      }

      const obstacleList: ConnectorObstacle[] = [];

      for (const [id, bounds] of collectedMap) {
        obstacleList.push({ bounds, id });
      }

      let route = routeOrthogonalConnector({
        ...(req.bendPenalty === undefined
          ? {}
          : { bendPenalty: req.bendPenalty }),
        ...(req.corridorMargin === undefined
          ? {}
          : { corridorMargin: req.corridorMargin }),
        end: req.end,
        ...(excluded ? { excludeIds: excluded } : {}),
        ...(req.maxExpansions === undefined
          ? {}
          : { maxExpansions: req.maxExpansions }),
        obstacles: obstacleList,
        padding,
        start: req.start,
        ...(req.stubLength === undefined ? {} : { stubLength: req.stubLength }),
      });

      // Register cell dependencies covering the actual returned route box (e.g.
      // perimeter detours outside the initial corridor) and re-route once if new
      // obstacles are discovered along that path.
      if (!fullFallback && route.points.length > 0) {
        let minX = Number.POSITIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;

        for (const pt of route.points) {
          if (pt.x < minX) minX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y > maxY) maxY = pt.y;
        }

        const routeBox = aabbExpand({ maxX, maxY, minX, minY }, padding);
        const minCx = Math.floor(routeBox.minX / ROUTE_CELL_SIZE);
        const maxCx = Math.floor(routeBox.maxX / ROUTE_CELL_SIZE);
        const minCy = Math.floor(routeBox.minY / ROUTE_CELL_SIZE);
        const maxCy = Math.floor(routeBox.maxY / ROUTE_CELL_SIZE);
        const cellCount = (maxCx - minCx + 1) * (maxCy - minCy + 1);

        if (
          !Number.isFinite(cellCount) ||
          cellCount <= 0 ||
          cellCount > MAX_CORRIDOR_CELLS
        ) {
          for (const [id] of ctx.records.entries(obstacles.from)) {
            candidateIds.add(id);
          }
        } else {
          for (let cx = minCx; cx <= maxCx; cx += 1) {
            for (let cy = minCy; cy <= maxCy; cy += 1) {
              const key = cellKey(cx, cy);

              if (queriedCells.has(key)) continue;
              queriedCells.add(key);
              for (const id of ctx.index(obstacleCells, key)) {
                candidateIds.add(id);
              }
            }
          }
        }

        let foundExtra = false;

        for (const id of candidateIds) {
          if (excluded?.has(id) || collectedMap.has(id)) continue;
          const rec = ctx.records.get(obstacles.from, id);

          if (!rec) continue;
          const box = obstacles.bounds(
            rec as RecordValueOfSpec<TObstacleSpec>,
            id
          );

          if (!box || !isFiniteAabb(box)) continue;
          if (aabbIntersects(aabbExpand(box, padding), routeBox)) {
            collectedMap.set(id, box);
            obstacleList.push({ bounds: box, id });
            foundExtra = true;
          }
        }

        if (foundExtra) {
          route = routeOrthogonalConnector({
            ...(req.bendPenalty === undefined
              ? {}
              : { bendPenalty: req.bendPenalty }),
            ...(req.corridorMargin === undefined
              ? {}
              : { corridorMargin: req.corridorMargin }),
            end: req.end,
            ...(excluded ? { excludeIds: excluded } : {}),
            ...(req.maxExpansions === undefined
              ? {}
              : { maxExpansions: req.maxExpansions }),
            obstacles: obstacleList,
            padding,
            start: req.start,
            ...(req.stubLength === undefined
              ? {}
              : { stubLength: req.stubLength }),
          });
        }
      }

      return route;
    },
    equals: sameConnectorRoute,
    keyed: true,
    ...(maxEntries === undefined ? {} : { maxEntries }),
  });
}
