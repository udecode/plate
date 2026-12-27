import { isRecord } from '../values';
import { cloneJsonValue } from './fields';
import { SYNCED_COMPONENT_STATE_TYPE } from './graph';
import { type StatusTrackerData, isStatusTrackerData } from './status';
import { type VotingTableData, isVotingTableData } from './voting';

/** Allowed synced component kind values ('portal' | 'status_tracker' | 'voting_table') in the workspace synced block graph, projection, and voting engine. */
export type SyncedComponentKind = 'portal' | 'status_tracker' | 'voting_table';

/** Allowed structured synced component kind values ('status_tracker' | 'voting_table') in the workspace synced block graph, projection, and voting engine. */
export type StructuredSyncedComponentKind = 'status_tracker' | 'voting_table';

/** Union of 2 synced component root state shapes in the workspace synced block graph, projection, and voting engine. */
export type SyncedComponentRootState =
  | Readonly<{
      componentData: VotingTableData;
      componentKind: 'voting_table';
    }>
  | Readonly<{
      componentData: StatusTrackerData;
      componentKind: 'status_tracker';
    }>;

/** Evaluates is synced component data in the workspace synced block graph, projection, and voting engine. */
export function isSyncedComponentData(
  kind: SyncedComponentKind,
  value: unknown
): boolean {
  if (kind === 'voting_table') return isVotingTableData(value);
  if (kind === 'status_tracker') return isStatusTrackerData(value);
  return value === undefined || value === null;
}

/** Structured component state inspection contract in the workspace synced block graph, projection, and voting engine. */
export type ComponentStateInspection = Readonly<{
  count: number;
  hasMalformed: boolean;
  hasNested: boolean;
  hasVotingTable: boolean;
  primary: SyncedComponentRootState | null;
}>;

/** Evaluates inspect component state nodes in the workspace synced block graph, projection, and voting engine. */
export function inspectComponentStateNodes(
  rootNodes: readonly unknown[]
): ComponentStateInspection {
  let count = 0;
  let hasMalformed = false;
  let hasNested = false;
  let hasVotingTable = false;
  let primary: SyncedComponentRootState | null = null;

  const visit = (nodes: readonly unknown[], depth: number): void => {
    for (const node of nodes) {
      if (!isRecord(node)) continue;
      if (node.type === SYNCED_COMPONENT_STATE_TYPE) {
        count += 1;
        if (depth > 0) {
          hasNested = true;
        }
        if (node.componentKind === 'voting_table') {
          hasVotingTable = true;
          if (isVotingTableData(node.componentData)) {
            if (depth === 0 && primary === null) {
              primary = {
                componentData: node.componentData,
                componentKind: 'voting_table',
              };
            }
          } else {
            hasMalformed = true;
          }
        } else if (node.componentKind === 'status_tracker') {
          if (isStatusTrackerData(node.componentData)) {
            if (depth === 0 && primary === null) {
              primary = {
                componentData: node.componentData,
                componentKind: 'status_tracker',
              };
            }
          } else {
            hasMalformed = true;
          }
        } else {
          hasMalformed = true;
        }
      }
      if (Array.isArray(node.children)) {
        visit(node.children, depth + 1);
      }
    }
  };

  visit(rootNodes, 0);
  return { count, hasMalformed, hasNested, hasVotingTable, primary };
}

/** Evaluates extract component state from root in the workspace synced block graph, projection, and voting engine. */
export function extractComponentStateFromRoot(
  rootNodes: readonly unknown[]
): SyncedComponentRootState | null {
  return inspectComponentStateNodes(rootNodes).primary;
}

/** Evaluates build component state root in the workspace synced block graph, projection, and voting engine. */
export function buildComponentStateRoot(
  kind: 'voting_table',
  data: VotingTableData
): ReadonlyArray<Record<string, unknown>>;

/** Evaluates build component state root in the workspace synced block graph, projection, and voting engine. */
export function buildComponentStateRoot(
  kind: 'status_tracker',
  data: StatusTrackerData
): ReadonlyArray<Record<string, unknown>>;

/** Evaluates build component state root in the workspace synced block graph, projection, and voting engine. */
export function buildComponentStateRoot(
  kind: StructuredSyncedComponentKind,
  data: StatusTrackerData | VotingTableData
): ReadonlyArray<Record<string, unknown>> {
  return [
    {
      children: [{ text: '' }],
      componentData: cloneJsonValue(data),
      componentKind: kind,
      type: SYNCED_COMPONENT_STATE_TYPE,
    },
  ];
}
