import { isRecord, isPrototypeKey } from '../values';
import { ENTITY_ID_RE } from './fields';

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
  value === 'not_started' ||
  value === 'in_progress' ||
  value === 'blocked' ||
  value === 'completed';

/** Evaluates is status tracker data in the workspace synced block graph, projection, and voting engine. */
export function isStatusTrackerData(
  value: unknown
): value is StatusTrackerData {
  if (!isRecord(value)) return false;
  if (typeof value.title !== 'string' || value.title.length > 200) return false;
  if (!Array.isArray(value.items) || value.items.length > MAX_TRACKER_ITEMS) {
    return false;
  }
  const seen = new Set<string>();
  for (const item of value.items) {
    if (!isRecord(item)) return false;
    if (
      typeof item.id !== 'string' ||
      !ENTITY_ID_RE.test(item.id) ||
      isPrototypeKey(item.id) ||
      seen.has(item.id)
    ) {
      return false;
    }
    seen.add(item.id);
    if (
      typeof item.title !== 'string' ||
      item.title.trim().length === 0 ||
      item.title.length > 240
    ) {
      return false;
    }
    if (typeof item.owner !== 'string' || item.owner.length > 120) return false;
    if (!isValidStatus(item.status)) return false;
    if (
      item.dueDate !== undefined &&
      (typeof item.dueDate !== 'string' || item.dueDate.length > 64)
    ) {
      return false;
    }
    if (
      item.notes !== undefined &&
      (typeof item.notes !== 'string' || item.notes.length > 500)
    ) {
      return false;
    }
  }
  return true;
}

/** Evaluates create status tracker data in the workspace synced block graph, projection, and voting engine. */
export function createStatusTrackerData(input?: {
  items?: readonly StatusTrackerItem[];
  title?: string;
}): StatusTrackerData {
  return {
    items: (input?.items ?? []).map((item) => ({
      ...(item.dueDate !== undefined ? { dueDate: item.dueDate } : {}),
      id: item.id,
      ...(item.notes !== undefined ? { notes: item.notes } : {}),
      owner: item.owner,
      status: item.status,
      title: item.title,
    })),
    title: input?.title ?? 'Status Tracker',
  };
}

/** Evaluates apply status tracker mutation in the workspace synced block graph, projection, and voting engine. */
export function applyStatusTrackerMutation(
  data: StatusTrackerData,
  mutation: StatusTrackerMutation
): StatusTrackerMutationResult {
  switch (mutation.type) {
    case 'set_title': {
      if (typeof mutation.title !== 'string') {
        return { ok: false, reason: 'invalid-title' };
      }
      const title = mutation.title.trim();
      if (title.length === 0 || title.length > 200) {
        return { ok: false, reason: 'invalid-title' };
      }
      return { data: { ...data, title }, ok: true };
    }

    case 'add_item': {
      if (data.items.length >= MAX_TRACKER_ITEMS) {
        return { ok: false, reason: 'max-items-exceeded' };
      }
      if (
        typeof mutation.id !== 'string' ||
        typeof mutation.title !== 'string' ||
        typeof mutation.owner !== 'string' ||
        (mutation.dueDate !== undefined &&
          typeof mutation.dueDate !== 'string') ||
        (mutation.notes !== undefined && typeof mutation.notes !== 'string')
      ) {
        return { ok: false, reason: 'invalid-item' };
      }
      const title = mutation.title.trim();
      const status = mutation.status ?? 'not_started';
      if (
        !ENTITY_ID_RE.test(mutation.id) ||
        isPrototypeKey(mutation.id) ||
        title.length === 0 ||
        title.length > 240 ||
        !isValidStatus(status)
      ) {
        return { ok: false, reason: 'invalid-item' };
      }
      if (data.items.some((item) => item.id === mutation.id)) {
        return { ok: false, reason: 'duplicate-item-id' };
      }
      const nextItem: StatusTrackerItem = {
        ...(mutation.dueDate !== undefined
          ? { dueDate: mutation.dueDate.slice(0, 64) }
          : {}),
        id: mutation.id,
        ...(mutation.notes !== undefined
          ? { notes: mutation.notes.slice(0, 500) }
          : {}),
        owner: mutation.owner.slice(0, 120),
        status,
        title,
      };
      return { data: { ...data, items: [...data.items, nextItem] }, ok: true };
    }

    case 'update_item': {
      if (
        typeof mutation.id !== 'string' ||
        (mutation.title !== undefined && typeof mutation.title !== 'string') ||
        (mutation.owner !== undefined && typeof mutation.owner !== 'string') ||
        (mutation.dueDate !== undefined &&
          typeof mutation.dueDate !== 'string') ||
        (mutation.notes !== undefined && typeof mutation.notes !== 'string')
      ) {
        return { ok: false, reason: 'invalid-item' };
      }
      const idx = data.items.findIndex((item) => item.id === mutation.id);
      const current = idx === -1 ? undefined : data.items[idx];
      if (!current) return { ok: false, reason: 'unknown-item' };
      const nextTitle =
        mutation.title !== undefined ? mutation.title.trim() : current.title;
      const nextStatus = mutation.status ?? current.status;
      if (
        nextTitle.length === 0 ||
        nextTitle.length > 240 ||
        !isValidStatus(nextStatus)
      ) {
        return { ok: false, reason: 'invalid-item' };
      }
      const updated: StatusTrackerItem = {
        ...current,
        ...(mutation.dueDate !== undefined
          ? { dueDate: mutation.dueDate.slice(0, 64) }
          : {}),
        ...(mutation.notes !== undefined
          ? { notes: mutation.notes.slice(0, 500) }
          : {}),
        owner:
          mutation.owner !== undefined
            ? mutation.owner.slice(0, 120)
            : current.owner,
        status: nextStatus,
        title: nextTitle,
      };
      return {
        data: {
          ...data,
          items: data.items.map((item, i) => (i === idx ? updated : item)),
        },
        ok: true,
      };
    }

    case 'cycle_status': {
      const idx = data.items.findIndex((item) => item.id === mutation.id);
      const current = idx === -1 ? undefined : data.items[idx];
      if (!current) return { ok: false, reason: 'unknown-item' };
      const nextIndex =
        (STATUS_ORDER.indexOf(current.status) + 1) % STATUS_ORDER.length;
      const nextStatus = STATUS_ORDER[nextIndex] ?? 'not_started';
      return {
        data: {
          ...data,
          items: data.items.map((item, i) =>
            i === idx ? { ...item, status: nextStatus } : item
          ),
        },
        ok: true,
      };
    }

    case 'remove_item': {
      if (!data.items.some((item) => item.id === mutation.id)) {
        return { ok: false, reason: 'unknown-item' };
      }
      return {
        data: {
          ...data,
          items: data.items.filter((item) => item.id !== mutation.id),
        },
        ok: true,
      };
    }

    default: {
      return { ok: false, reason: 'invalid-item' };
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
