import type { EditorJsonValue } from '../../../interfaces/json';
import { compareCodePoints } from '../../shape-filter';
import type { GroupedTopKGroup, QuerySortSpec } from '../types';
import { type IvmWorkCounter, OrderStatBTree } from './btree';
import { createIvmSortTopK, type IvmSortTopKOperator } from './operators';
import {
  compareGroupKeyValues,
  encodeTypedValueKey,
  jsonDeepEqual,
} from './values';
import type { ZSetChange, ZSetDelta } from './zset';

export type IvmGroupedTopKOptions<TRow, TOutRow = TRow> = Readonly<{
  compareRows: (left: TRow, right: TRow) => number;
  counter?: IvmWorkCounter;
  groupOrderBy: ReadonlyArray<Required<QuerySortSpec>>;
  maxGroups: number;
  perGroupLimit: number;
  perGroupOffset: number;
  projectItems?: (rows: readonly TRow[]) => readonly TOutRow[];
  readGroupKey: (row: TRow) => EditorJsonValue | undefined;
  tieDirection?: 'asc' | 'desc';
}>;

type IvmGroupedTopKStepResult<TOutRow> = Readonly<{
  changed: boolean;
  data: ReadonlyArray<GroupedTopKGroup<TOutRow>>;
  totalCount: number;
}>;

export type IvmGroupedTopKOperator<TRow, TOutRow = TRow> = Readonly<{
  reset: () => IvmGroupedTopKStepResult<TOutRow>;
  snapshot: () => IvmGroupedTopKStepResult<TOutRow>;
  step: (delta: ZSetDelta<TRow>) => IvmGroupedTopKStepResult<TOutRow>;
}>;

interface LaneDirectoryEntry {
  count: number;
  key: string;
  rawGroupKey: EditorJsonValue | undefined;
}

interface LaneState<TRow, TOutRow> {
  dirEntry: LaneDirectoryEntry;
  groupKey: EditorJsonValue | null;
  key: string;
  missing: boolean;
  publishedItems: readonly TOutRow[];
  publishedLane: GroupedTopKGroup<TOutRow> | null;
  rawGroupKey: EditorJsonValue | undefined;
  sortOp: IvmSortTopKOperator<TRow>;
}

const createLaneComparator =
  (
    groupOrderBy: ReadonlyArray<Required<QuerySortSpec>>
  ): ((left: LaneDirectoryEntry, right: LaneDirectoryEntry) => number) =>
  (left, right) => {
    for (const term of groupOrderBy) {
      let cmp = 0;

      if (term.field === 'count') {
        cmp = left.count < right.count ? -1 : left.count > right.count ? 1 : 0;
      } else {
        cmp = compareGroupKeyValues(left.rawGroupKey, right.rawGroupKey);
      }
      if (term.direction === 'desc') cmp = -cmp;
      if (cmp !== 0) return cmp;
    }

    const base = compareGroupKeyValues(left.rawGroupKey, right.rawGroupKey);

    if (base !== 0) return base;

    return compareCodePoints(left.key, right.key);
  };

/**
 * Stateful Kanban per-group top-K operator backed by a group directory `OrderStatBTree`
 * and one `OrderStatBTree` per lane. Preserves unchanged lane object and `items` array
 * references on edits outside `[perGroupOffset, perGroupOffset + perGroupLimit)` or in other lanes.
 */
export const createIvmGroupedTopK = <TRow, TOutRow = TRow>(
  options: IvmGroupedTopKOptions<TRow, TOutRow>
): IvmGroupedTopKOperator<TRow, TOutRow> => {
  const {
    compareRows,
    counter,
    groupOrderBy,
    maxGroups,
    perGroupLimit,
    perGroupOffset,
    projectItems,
    readGroupKey,
    tieDirection,
  } = options;

  const lanesByKey = new Map<string, LaneState<TRow, TOutRow>>();
  const directory = new OrderStatBTree<LaneDirectoryEntry>(
    createLaneComparator(groupOrderBy),
    counter
  );
  let publishedData: ReadonlyArray<GroupedTopKGroup<TOutRow>> = Object.freeze(
    []
  );
  let publishedTotal = 0;

  return {
    reset: () => {
      const hadData = publishedData.length > 0 || publishedTotal !== 0;

      lanesByKey.clear();
      directory.clear();
      publishedData = Object.freeze([]);
      publishedTotal = 0;

      return {
        changed: hadData,
        data: publishedData,
        totalCount: 0,
      };
    },

    snapshot: () => ({
      changed: false,
      data: publishedData,
      totalCount: publishedTotal,
    }),

    step: (delta) => {
      if (delta.length === 0) {
        return {
          changed: false,
          data: publishedData,
          totalCount: publishedTotal,
        };
      }

      const deltaByLane = new Map<
        string,
        {
          changes: Array<ZSetChange<TRow>>;
          rawGroupKey: EditorJsonValue | undefined;
        }
      >();

      for (const change of delta) {
        if (change.weight === 0) continue;
        const rawGroupKey = readGroupKey(change.row);
        const laneKey = `k:${encodeTypedValueKey(rawGroupKey)}`;
        let entry = deltaByLane.get(laneKey);

        if (entry === undefined) {
          entry = { changes: [], rawGroupKey };
          deltaByLane.set(laneKey, entry);
        }
        entry.changes.push(change);
      }

      let anyVisibleChange = false;

      for (const [laneKey, packet] of deltaByLane) {
        let lane = lanesByKey.get(laneKey);

        if (lane === undefined) {
          const hasPositive = packet.changes.some((c) => c.weight > 0);

          if (!hasPositive) continue;
          const dirEntry: LaneDirectoryEntry = {
            count: 0,
            key: laneKey,
            rawGroupKey: packet.rawGroupKey,
          };

          lane = {
            dirEntry,
            groupKey:
              packet.rawGroupKey === undefined ? null : packet.rawGroupKey,
            key: laneKey,
            missing: packet.rawGroupKey === undefined,
            publishedItems: Object.freeze([]),
            publishedLane: null,
            rawGroupKey: packet.rawGroupKey,
            sortOp: createIvmSortTopK<TRow>({
              compare: compareRows,
              counter,
              limit: perGroupLimit,
              offset: perGroupOffset,
              tieDirection,
            }),
          };
          lanesByKey.set(laneKey, lane);
        }

        const prevCount = lane.dirEntry.count;
        const snap = lane.sortOp.step(packet.changes);
        const nextCount = snap.totalCount;

        if (nextCount !== prevCount) {
          if (prevCount > 0) {
            const oldRank = directory.delete(lane.dirEntry);

            if (oldRank !== -1 && oldRank < maxGroups) {
              anyVisibleChange = true;
            }
          }
          if (nextCount <= 0) {
            lanesByKey.delete(laneKey);
            continue;
          }
          const nextDirEntry: LaneDirectoryEntry = {
            count: nextCount,
            key: laneKey,
            rawGroupKey: lane.rawGroupKey,
          };

          lane.dirEntry = nextDirEntry;
          const { rank } = directory.insert(nextDirEntry);

          if (rank < maxGroups) {
            anyVisibleChange = true;
          }
        } else if (nextCount <= 0) {
          lanesByKey.delete(laneKey);
          continue;
        }

        // Preserve `publishedItems` reference unless the lane's visible slice actually changed.
        if (snap.itemsChanged) {
          if (projectItems === undefined) {
            lane.publishedItems = snap.items as unknown as readonly TOutRow[];
          } else {
            const nextProjected = projectItems(snap.items);
            const same =
              nextProjected.length === lane.publishedItems.length &&
              nextProjected.every((item, idx) =>
                jsonDeepEqual(item, lane.publishedItems[idx])
              );

            if (!same) {
              lane.publishedItems = nextProjected;
            }
          }
        }

        const laneChanged =
          lane.publishedLane === null ||
          lane.publishedLane.totalCount !== nextCount ||
          lane.publishedLane.items !== lane.publishedItems;

        if (laneChanged) {
          lane.publishedLane = Object.freeze({
            groupKey: lane.groupKey,
            items: lane.publishedItems,
            key: lane.key,
            missing: lane.missing,
            totalCount: nextCount,
          });
          anyVisibleChange = true;
        }
      }

      const nextTotal = directory.size;
      const totalChanged = nextTotal !== publishedTotal;

      if (!anyVisibleChange && !totalChanged) {
        return {
          changed: false,
          data: publishedData,
          totalCount: publishedTotal,
        };
      }

      const slicedDir = directory.slice(0, maxGroups);
      const nextLanes: Array<GroupedTopKGroup<TOutRow>> = [];

      for (const dirEntry of slicedDir) {
        const lane = lanesByKey.get(dirEntry.key);

        if (lane?.publishedLane !== undefined && lane.publishedLane !== null) {
          nextLanes.push(lane.publishedLane);
        }
      }

      const sameRefs =
        nextLanes.length === publishedData.length &&
        nextLanes.every((lane, idx) => lane === publishedData[idx]);

      if (sameRefs && !totalChanged) {
        return {
          changed: false,
          data: publishedData,
          totalCount: publishedTotal,
        };
      }

      if (!sameRefs) {
        publishedData = Object.freeze(nextLanes);
      }
      publishedTotal = nextTotal;

      return {
        changed: true,
        data: publishedData,
        totalCount: publishedTotal,
      };
    },
  };
};
