import { getViewLensSession } from '../../core/lens-host';
import { filterRecordSelectionIds } from '../../core/selection-helpers';
import type { AnyEditor } from '../../interfaces/editor';
import { SelectionApi } from '../../interfaces/selection';
import type { SyncRemoteRecordSelection } from './presence';

const sameMeta = (
  left: Readonly<Record<string, unknown>> | undefined,
  right: Readonly<Record<string, unknown>> | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key) || left[key] !== right[key]) return false;
  }
  return true;
};

/**
 * Structural equality for projected remote record selection snapshots so
 * lens-backed hooks return stable references across unrelated commits.
 */
export function sameRemoteRecordSelection(
  left: SyncRemoteRecordSelection | null,
  right: SyncRemoteRecordSelection | null
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.actor !== right.actor ||
    left.peer !== right.peer ||
    left.recordSelection.recordSet !== right.recordSelection.recordSet ||
    left.recordSelection.anchorId !== right.recordSelection.anchorId ||
    left.recordSelection.focusId !== right.recordSelection.focusId ||
    left.recordSelection.ids.length !== right.recordSelection.ids.length ||
    !sameMeta(left.meta, right.meta)
  ) {
    return false;
  }
  for (let i = 0; i < left.recordSelection.ids.length; i++) {
    if (left.recordSelection.ids[i] !== right.recordSelection.ids[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Projects a remote collaborator's record selection through `view`'s client-side
 * `#4` lens, filtering out hidden record sets and hidden record IDs without
 * mutating the source entry.
 */
export function projectRemoteRecordSelection(
  view: AnyEditor | null | undefined,
  entry: SyncRemoteRecordSelection | null
): SyncRemoteRecordSelection | null {
  if (!entry || !view) return entry;

  const session = getViewLensSession(view);

  if (!session) return entry;

  const snapshot = session.projectCurrent();
  const { recordSelection } = entry;

  if (snapshot.recordPolicies.get(recordSelection.recordSet)?.mode === 'deny') {
    return null;
  }

  const filtered = filterRecordSelectionIds(
    SelectionApi.records(recordSelection.recordSet, recordSelection.ids, {
      anchorId: recordSelection.anchorId,
      focusId: recordSelection.focusId,
    }),
    (id) => snapshot.recordsApi.has(recordSelection.recordSet, id)
  );

  if (!filtered) return null;
  if (filtered.ids.length === recordSelection.ids.length) return entry;

  return Object.freeze({
    actor: entry.actor,
    ...(entry.meta === undefined ? {} : { meta: entry.meta }),
    peer: entry.peer,
    recordSelection: Object.freeze({
      anchorId: filtered.anchorId,
      focusId: filtered.focusId,
      ids: filtered.ids,
      recordSet: filtered.recordSet,
    }),
  });
}

/**
 * Projects a list of remote collaborators' record selections through `view`'s
 * client-side `#4` lens, omitting peers whose entire selection is hidden.
 */
export function projectRemoteRecordSelections(
  view: AnyEditor | null | undefined,
  entries: readonly SyncRemoteRecordSelection[]
): readonly SyncRemoteRecordSelection[] {
  if (!view || entries.length === 0) return entries;
  if (!getViewLensSession(view)) return entries;

  const projected: SyncRemoteRecordSelection[] = [];

  for (const entry of entries) {
    const next = projectRemoteRecordSelection(view, entry);
    if (next) projected.push(next);
  }

  return Object.freeze(projected);
}
