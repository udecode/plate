import { isRecord } from '../../internal/engine-kit';
import {
  compact,
  isEntityId,
  isOptionalText,
  isText,
  isTitle,
  trimTitle,
} from './fields';

/** Constant max tracker items used by the workspace synced block graph, projection, and voting engine. */
export const MAX_TRACKER_ITEMS = 256;

/** Allowed status tracker status values ('blocked' | 'completed' | 'in_progress' | 'not_started') in the workspace synced block graph, projection, and voting engine. */
export type StatusTrackerStatus =
  | 'blocked'
  | 'completed'
  | 'in_progress'
  | 'not_started';

/** Structured status tracker item contract in the workspace synced block graph, projection, and voting engine. */
export type StatusTrackerItem = Readonly<{
  dueDate?: string;
  id: string;
  notes?: string;
  owner: string;
  status: StatusTrackerStatus;
  title: string;
}>;

/** Structured status tracker data contract in the workspace synced block graph, projection, and voting engine. */
export type StatusTrackerData = Readonly<{
  items: readonly StatusTrackerItem[];
  title: string;
}>;

/** Union of 5 status tracker mutation shapes in the workspace synced block graph, projection, and voting engine. */
export type StatusTrackerMutation =
  | Readonly<{
      dueDate?: string;
      id: string;
      notes?: string;
      owner: string;
      status?: StatusTrackerStatus;
      title: string;
      type: 'add_item';
    }>
  | Readonly<{
      dueDate?: string;
      id: string;
      notes?: string;
      owner?: string;
      status?: StatusTrackerStatus;
      title?: string;
      type: 'update_item';
    }>
  | Readonly<{
      id: string;
      type: 'cycle_status';
    }>
  | Readonly<{
      id: string;
      type: 'remove_item';
    }>
  | Readonly<{
      title: string;
      type: 'set_title';
    }>;

/** Allowed status tracker mutation failure reason values ('duplicate-item-id' | 'invalid-item' | 'invalid-title' | 'max-items-exceeded' | 'unknown-item') in the workspace synced block graph, projection, and voting engine. */
export type StatusTrackerMutationFailureReason =
  | 'duplicate-item-id'
  | 'invalid-item'
  | 'invalid-title'
  | 'max-items-exceeded'
  | 'unknown-item';

/** Union of 2 status tracker mutation result shapes in the workspace synced block graph, projection, and voting engine. */
export type StatusTrackerMutationResult =
  | Readonly<{ data: StatusTrackerData; ok: true }>
  | Readonly<{ ok: false; reason: StatusTrackerMutationFailureReason }>;

/** Structured status tracker summary contract in the workspace synced block graph, projection, and voting engine. */
export type StatusTrackerSummary = Readonly<{
  blockedCount: number;
  completedCount: number;
  completionPercent: number;
  counts: Readonly<Record<StatusTrackerStatus, number>>;
  inProgressCount: number;
  notStartedCount: number;
  totalItems: number;
}>;

const STATUS_ORDER: readonly StatusTrackerStatus[] = [
  'not_started',
  'in_progress',
  'blocked',
  'completed',
];

const isValidStatus = (value: unknown): value is StatusTrackerStatus =>
  STATUS_ORDER.some((status) => status === value);

/** Evaluates is status tracker data in the workspace synced block graph, projection, and voting engine. */
export function isStatusTrackerData(
  value: unknown
): value is StatusTrackerData {
  if (
    !isRecord(value) ||
    !isText(value.title, 200) ||
    !Array.isArray(value.items) ||
    value.items.length > MAX_TRACKER_ITEMS
  ) {
    return false;
  }
  const seen = new Set<string>();
  for (const item of value.items) {
    if (
      !isRecord(item) ||
      !isEntityId(item.id) ||
      seen.has(item.id) ||
      !isTitle(item.title, 240) ||
      !isText(item.owner, 120) ||
      !isValidStatus(item.status) ||
      !isOptionalText(item.dueDate, 64) ||
      !isOptionalText(item.notes, 500)
    ) {
      return false;
    }
    seen.add(item.id);
  }
  return true;
}

/** Evaluates create status tracker data in the workspace synced block graph, projection, and voting engine. */
export function createStatusTrackerData(input?: {
  items?: readonly StatusTrackerItem[];
  title?: string;
}): StatusTrackerData {
  return {
    items: (input?.items ?? []).map(
      ({ dueDate, id, notes, owner, status, title }) =>
        compact({ dueDate, id, notes, owner, status, title })
    ),
    title: input?.title ?? 'Status Tracker',
  };
}

const refuse = (
  reason: StatusTrackerMutationFailureReason
): StatusTrackerMutationResult => ({ ok: false, reason });

/** Evaluates apply status tracker mutation in the workspace synced block graph, projection, and voting engine. */
export function applyStatusTrackerMutation(
  data: StatusTrackerData,
  mutation: StatusTrackerMutation
): StatusTrackerMutationResult {
  const withItems = (
    items: readonly StatusTrackerItem[]
  ): StatusTrackerMutationResult => ({ data: { ...data, items }, ok: true });
  const replaceItem = (before: StatusTrackerItem, after: StatusTrackerItem) =>
    withItems(data.items.map((item) => (item === before ? after : item)));

  switch (mutation.type) {
    case 'set_title': {
      const title = trimTitle(mutation.title);
      if (!isTitle(title, 200)) return refuse('invalid-title');
      return { data: { ...data, title }, ok: true };
    }

    case 'add_item': {
      const { dueDate, id, notes, owner } = mutation;
      const status = mutation.status ?? 'not_started';
      const title = trimTitle(mutation.title);
      if (data.items.length >= MAX_TRACKER_ITEMS) {
        return refuse('max-items-exceeded');
      }
      if (
        !isEntityId(id) ||
        !isTitle(title, 240) ||
        typeof owner !== 'string' ||
        !isValidStatus(status) ||
        !isOptionalText(dueDate) ||
        !isOptionalText(notes)
      ) {
        return refuse('invalid-item');
      }
      if (data.items.some((item) => item.id === id)) {
        return refuse('duplicate-item-id');
      }
      const item = compact({
        dueDate: dueDate?.slice(0, 64),
        id,
        notes: notes?.slice(0, 500),
        owner: owner.slice(0, 120),
        status,
        title,
      });
      return withItems([...data.items, item]);
    }

    case 'update_item': {
      const { dueDate, id, notes, owner } = mutation;
      if (
        typeof id !== 'string' ||
        ![dueDate, notes, owner, mutation.title].every((text) =>
          isOptionalText(text)
        )
      ) {
        return refuse('invalid-item');
      }
      const current = data.items.find((item) => item.id === id);
      if (!current) return refuse('unknown-item');
      const status = mutation.status ?? current.status;
      const title = mutation.title?.trim() ?? current.title;
      if (!title || !isText(title, 240) || !isValidStatus(status)) {
        return refuse('invalid-item');
      }
      const changes = compact({
        dueDate: dueDate?.slice(0, 64),
        notes: notes?.slice(0, 500),
        owner: owner?.slice(0, 120) ?? current.owner,
        status,
        title,
      });
      return replaceItem(current, { ...current, ...changes });
    }

    case 'cycle_status': {
      const current = data.items.find((item) => item.id === mutation.id);
      if (!current) return refuse('unknown-item');
      const next = STATUS_ORDER.indexOf(current.status) + 1;
      const status = STATUS_ORDER[next % STATUS_ORDER.length];
      return replaceItem(current, { ...current, status });
    }

    case 'remove_item': {
      const items = data.items.filter((item) => item.id !== mutation.id);
      return items.length < data.items.length
        ? withItems(items)
        : refuse('unknown-item');
    }

    default: {
      return refuse('invalid-item');
    }
  }
}

/** Evaluates summarize status tracker in the workspace synced block graph, projection, and voting engine. */
export function summarizeStatusTracker(
  data: StatusTrackerData
): StatusTrackerSummary {
  const counts: Record<StatusTrackerStatus, number> = {
    blocked: 0,
    completed: 0,
    in_progress: 0,
    not_started: 0,
  };
  for (const item of data.items) {
    counts[item.status] += 1;
  }
  const totalItems = data.items.length;
  const completionPercent =
    totalItems > 0 ? Math.round((counts.completed / totalItems) * 100) : 0;

  return {
    blockedCount: counts.blocked,
    completedCount: counts.completed,
    completionPercent,
    counts,
    inProgressCount: counts.in_progress,
    notStartedCount: counts.not_started,
    totalItems,
  };
}
