import type { EditorJsonValue } from '../interfaces/json';
import { cloneJson } from './change/json';
import {
  type V4RecordPropDelta,
  normalizeV4SetValues,
} from './change/v4/types';
import {
  type ORSetState,
  type RecordCrdtCounterCell,
  type RecordStamp,
  addORSet,
  clampBigIntToSafeNumber,
  compareRecordStamp,
  createCounterSlotKey,
  createORSet,
  createRecordStamp,
  maxRecordStamp,
  mergeORSet,
  mergeRecordCrdtCounterCell,
  observeORSetAdds,
  pruneRecordCrdtCounterCell,
  removeORSet,
  sumRecordCrdtCounterCell,
} from './crdt-aggregates';
import { canonicalRecordJson } from './record-store';

export { compareRecordStamp, createRecordStamp, type RecordStamp };

/** Last-write-wins scalar cell holding a stamped JSON value (or `undefined` when unset). */
export type RecordCrdtScalarCell = Readonly<{
  stamp: RecordStamp;
  value: EditorJsonValue | undefined;
}>;

/**
 * Causal observed-remove context for a record set removal, keyed by
 * `field -> canonicalMemberKey -> writer -> observedAddStamp`.
 */
export type ObservedRecordSetRemovals = Readonly<
  Record<
    string,
    Readonly<Record<string, Readonly<Record<string, RecordStamp>>>>
  >
>;

/**
 * Product-lattice cell combining LWW scalar/unset writes, stamp-keyed PN-Counter
 * increments, and `O(writers)` Observed-Remove Set (`OR-Set`) membership so
 * `mergeFieldCells` is unconditionally commutative, associative, and idempotent.
 */
export type RecordCrdtFieldCell = Readonly<{
  counter?: RecordCrdtCounterCell;
  scalar?: RecordCrdtScalarCell;
  set?: ORSetState;
  setResetStamp?: RecordStamp | null;
  untaggedRemoves?: Readonly<Record<string, RecordStamp>>;
}>;

/** CRDT state for a single record, holding lifecycle stamps and per-field cells. */
export type RecordCrdtEntry = Readonly<{
  dropStamp: RecordStamp | null;
  fields: Readonly<Record<string, RecordCrdtFieldCell>>;
  putStamp: RecordStamp | null;
  resetStamp: RecordStamp | null;
}>;

/**
 * Pure bounded join-semilattice CRDT state for mutable typed records,
 * keyed by `recordSet -> id -> RecordCrdtEntry`.
 */
export type RecordCrdtState = Readonly<
  Record<string, Readonly<Record<string, RecordCrdtEntry>>>
>;

/** Stamped CRDT record mutation (`put`, `patch`, or `drop`) for a `recordSet` and `id`. */
export type RecordCrdtOp =
  | Readonly<{
      action: 'put';
      id: string;
      record: Readonly<Record<string, EditorJsonValue>>;
      recordSet: string;
      setFields?: readonly string[];
      stamp: RecordStamp;
    }>
  | Readonly<{
      action: 'patch';
      delta: V4RecordPropDelta;
      id: string;
      observedSetRemovals?: ObservedRecordSetRemovals;
      recordSet: string;
      stamp: RecordStamp;
      stepIndex?: number;
    }>
  | Readonly<{
      action: 'drop';
      id: string;
      recordSet: string;
      stamp: RecordStamp;
    }>;

/** Create an empty frozen `RecordCrdtState`. */
export const createRecordCrdtState = (): RecordCrdtState => Object.freeze({});

const EMPTY_ENTRY: RecordCrdtEntry = Object.freeze({
  dropStamp: null,
  fields: Object.freeze({}),
  putStamp: null,
  resetStamp: null,
});

const compareOptionalJson = (
  left: EditorJsonValue | undefined,
  right: EditorJsonValue | undefined
): number => {
  if (left === undefined && right === undefined) return 0;
  if (left === undefined) return -1;
  if (right === undefined) return 1;

  const leftJson = canonicalRecordJson(left);
  const rightJson = canonicalRecordJson(right);

  return leftJson < rightJson ? -1 : leftJson > rightJson ? 1 : 0;
};

const mergeScalarCells = (
  left: RecordCrdtScalarCell,
  right: RecordCrdtScalarCell
): RecordCrdtScalarCell => {
  const cmp = compareRecordStamp(left.stamp, right.stamp);

  if (cmp > 0) return left;
  if (cmp < 0) return right;

  return compareOptionalJson(left.value, right.value) >= 0 ? left : right;
};

const mergeUntaggedRemoves = (
  left: Readonly<Record<string, RecordStamp>> | undefined,
  right: Readonly<Record<string, RecordStamp>> | undefined
): Readonly<Record<string, RecordStamp>> | undefined => {
  if (!left) return right;
  if (!right) return left;

  const merged: Record<string, RecordStamp> = {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);

  for (const key of [...keys].sort()) {
    const next = maxRecordStamp(left[key] ?? null, right[key] ?? null);

    if (next !== null) merged[key] = next;
  }

  return Object.keys(merged).length > 0 ? Object.freeze(merged) : undefined;
};

const mergeFieldCells = (
  left: RecordCrdtFieldCell,
  right: RecordCrdtFieldCell,
  entryThreshold: RecordStamp | null
): RecordCrdtFieldCell => {
  const scalar =
    left.scalar && right.scalar
      ? mergeScalarCells(left.scalar, right.scalar)
      : (left.scalar ?? right.scalar);
  const mergedCounter = mergeRecordCrdtCounterCell(left.counter, right.counter);
  const counterThreshold = maxRecordStamp(
    entryThreshold,
    scalar?.stamp ?? null
  );
  const counter = pruneRecordCrdtCounterCell(mergedCounter, counterThreshold);
  const set =
    left.set && right.set
      ? mergeORSet(left.set, right.set)
      : (left.set ?? right.set);
  const setResetStamp = maxRecordStamp(
    left.setResetStamp ?? null,
    right.setResetStamp ?? null
  );
  const untaggedRemoves = mergeUntaggedRemoves(
    left.untaggedRemoves,
    right.untaggedRemoves
  );

  return Object.freeze({
    ...(counter !== undefined ? { counter } : {}),
    ...(scalar !== undefined ? { scalar } : {}),
    ...(set !== undefined && Object.keys(set).length > 0 ? { set } : {}),
    ...(setResetStamp !== null ? { setResetStamp } : {}),
    ...(untaggedRemoves !== undefined ? { untaggedRemoves } : {}),
  });
};

const mergeRecordCrdtEntry = (
  left: RecordCrdtEntry,
  right: RecordCrdtEntry
): RecordCrdtEntry => {
  const dropStamp = maxRecordStamp(left.dropStamp, right.dropStamp);
  const putStamp = maxRecordStamp(left.putStamp, right.putStamp);
  const resetStamp = maxRecordStamp(left.resetStamp, right.resetStamp);
  const entryThreshold = maxRecordStamp(dropStamp, resetStamp);

  const fields: Record<string, RecordCrdtFieldCell> = {};
  const keys = new Set([
    ...Object.keys(left.fields),
    ...Object.keys(right.fields),
  ]);

  for (const key of [...keys].sort()) {
    const a = left.fields[key];
    const b = right.fields[key];

    if (a && b) {
      fields[key] = mergeFieldCells(a, b, entryThreshold);
    } else if (a) {
      const pruned = pruneRecordCrdtCounterCell(
        a.counter,
        maxRecordStamp(entryThreshold, a.scalar?.stamp ?? null)
      );

      fields[key] =
        pruned === a.counter
          ? a
          : Object.freeze({
              ...a,
              ...(pruned !== undefined
                ? { counter: pruned }
                : { counter: undefined }),
            });
    } else if (b) {
      const pruned = pruneRecordCrdtCounterCell(
        b.counter,
        maxRecordStamp(entryThreshold, b.scalar?.stamp ?? null)
      );

      fields[key] =
        pruned === b.counter
          ? b
          : Object.freeze({
              ...b,
              ...(pruned !== undefined
                ? { counter: pruned }
                : { counter: undefined }),
            });
    }
  }

  // Strip explicit `counter: undefined` keys so structurally identical cells match.
  const cleanedFields: Record<string, RecordCrdtFieldCell> = {};

  for (const [key, cell] of Object.entries(fields)) {
    if (cell.counter === undefined && Object.hasOwn(cell, 'counter')) {
      const { counter: _omitted, ...rest } = cell;

      cleanedFields[key] = Object.freeze(rest);
    } else {
      cleanedFields[key] = cell;
    }
  }

  return Object.freeze({
    dropStamp,
    fields: Object.freeze(cleanedFields),
    putStamp,
    resetStamp,
  });
};

/**
 * Join two `RecordCrdtState` snapshots. Strictly commutative, associative, and
 * idempotent (`merge(a, b) == merge(b, a)`, `merge(merge(a, b), c) == merge(a, merge(b, c))`,
 * `merge(a, a) == a`).
 */
export const mergeRecordCrdtState = (
  left: RecordCrdtState,
  right: RecordCrdtState
): RecordCrdtState => {
  const merged: Record<string, Readonly<Record<string, RecordCrdtEntry>>> = {};
  const sets = new Set([...Object.keys(left), ...Object.keys(right)]);

  for (const set of [...sets].sort()) {
    const leftSet = left[set];
    const rightSet = right[set];

    if (!leftSet) {
      if (rightSet) merged[set] = rightSet;
      continue;
    }
    if (!rightSet) {
      merged[set] = leftSet;
      continue;
    }

    const entries: Record<string, RecordCrdtEntry> = {};
    const ids = new Set([...Object.keys(leftSet), ...Object.keys(rightSet)]);

    for (const id of [...ids].sort()) {
      const a = leftSet[id];
      const b = rightSet[id];

      if (a && b) {
        entries[id] = mergeRecordCrdtEntry(a, b);
      } else if (a) {
        entries[id] = a;
      } else if (b) {
        entries[id] = b;
      }
    }

    merged[set] = Object.freeze(entries);
  }

  return Object.freeze(merged);
};

/**
 * Capture causal per-writer add stamps currently observed in `state` for each
 * member listed in `removals`. Persist the returned map alongside the change
 * (e.g. in `OplogEntry.observedSetRemovals`) so concurrent adds survive merges
 * regardless of Lamport clock skew.
 */
export const observeRecordSetRemovals = (
  state: RecordCrdtState,
  recordSet: string,
  id: string,
  removals: Readonly<Record<string, readonly unknown[]>>
): ObservedRecordSetRemovals => {
  const entry = state[recordSet]?.[id];
  const out: Record<
    string,
    Readonly<Record<string, Readonly<Record<string, RecordStamp>>>>
  > = {};

  for (const [field, items] of Object.entries(removals).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  )) {
    const cell = entry?.fields[field];
    const fieldMap: Record<string, Readonly<Record<string, RecordStamp>>> = {};

    for (const item of normalizeV4SetValues(items)) {
      const memberKey = canonicalRecordJson(item);
      const observedFromSet = cell?.set
        ? observeORSetAdds(cell.set, item as EditorJsonValue)
        : Object.freeze({});

      // Include scalar array origin stamp if the member also came from a scalar array `set`/`put`.
      const combined: Record<string, RecordStamp> = { ...observedFromSet };

      if (
        cell?.scalar &&
        Array.isArray(cell.scalar.value) &&
        cell.scalar.value.some((v) => canonicalRecordJson(v) === memberKey)
      ) {
        const scalarAdds = observeORSetAdds(
          addORSet(createORSet(), item as EditorJsonValue, cell.scalar.stamp),
          item as EditorJsonValue
        );

        for (const [writer, stamp] of Object.entries(scalarAdds)) {
          const prev = combined[writer] ?? null;

          if (prev === null || compareRecordStamp(stamp, prev) > 0) {
            combined[writer] = stamp;
          }
        }
      }

      if (Object.keys(combined).length > 0) {
        const sorted: Record<string, RecordStamp> = {};

        for (const writer of Object.keys(combined).sort()) {
          const stamp = combined[writer];

          if (stamp) sorted[writer] = stamp;
        }
        fieldMap[memberKey] = Object.freeze(sorted);
      }
    }

    if (Object.keys(fieldMap).length > 0) {
      out[field] = Object.freeze(fieldMap);
    }
  }

  return Object.freeze(out);
};

const opToEntry = (op: RecordCrdtOp): RecordCrdtEntry => {
  if (op.action === 'drop') {
    return Object.freeze({
      dropStamp: op.stamp,
      fields: Object.freeze({}),
      putStamp: null,
      resetStamp: null,
    });
  }

  if (op.action === 'put') {
    const setFieldNames = new Set(op.setFields);
    const fields: Record<string, RecordCrdtFieldCell> = {};

    for (const [key, value] of Object.entries(op.record).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    )) {
      if (setFieldNames.has(key) && Array.isArray(value)) {
        let orSet = createORSet();

        for (const item of normalizeV4SetValues(value)) {
          orSet = addORSet(orSet, item as EditorJsonValue, op.stamp);
        }
        fields[key] = Object.freeze({
          ...(Object.keys(orSet).length > 0 ? { set: orSet } : {}),
          setResetStamp: op.stamp,
        });
      } else {
        fields[key] = Object.freeze({
          scalar: Object.freeze({
            stamp: op.stamp,
            value: cloneJson(value),
          }),
        });
      }
    }

    return Object.freeze({
      dropStamp: null,
      fields: Object.freeze(fields),
      putStamp: op.stamp,
      resetStamp: op.stamp,
    });
  }

  const fields: Record<string, RecordCrdtFieldCell> = {};
  const { delta } = op;

  if (delta.unset) {
    for (const key of delta.unset) {
      fields[key] = Object.freeze({
        scalar: Object.freeze({
          stamp: op.stamp,
          value: undefined,
        }),
      });
    }
  }
  if (delta.set) {
    for (const [key, value] of Object.entries(delta.set)) {
      fields[key] = Object.freeze({
        scalar: Object.freeze({
          stamp: op.stamp,
          value: cloneJson(value) as EditorJsonValue,
        }),
      });
    }
  }
  if (delta.increment) {
    const slotKey = createCounterSlotKey(op.stamp, op.stepIndex ?? 0);

    for (const [key, amount] of Object.entries(delta.increment)) {
      if (
        typeof amount !== 'number' ||
        !Number.isSafeInteger(amount) ||
        amount === 0
      ) {
        continue;
      }

      const counter: RecordCrdtCounterCell = Object.freeze({
        negative:
          amount < 0
            ? Object.freeze({ [slotKey]: -amount })
            : Object.freeze({}),
        positive:
          amount > 0 ? Object.freeze({ [slotKey]: amount }) : Object.freeze({}),
      });

      fields[key] = Object.freeze({
        ...fields[key],
        counter,
      });
    }
  }
  if (delta.add || delta.remove) {
    const setKeys = new Set([
      ...Object.keys(delta.add ?? {}),
      ...Object.keys(delta.remove ?? {}),
    ]);

    for (const key of setKeys) {
      let orSet = createORSet();
      const untaggedRemoves: Record<string, RecordStamp> = {};
      const added = normalizeV4SetValues(delta.add?.[key] ?? []);
      const removed = normalizeV4SetValues(delta.remove?.[key] ?? []);
      const observedForField = op.observedSetRemovals?.[key];

      for (const item of added) {
        orSet = addORSet(orSet, item as EditorJsonValue, op.stamp);
      }
      for (const item of removed) {
        const memberKey = canonicalRecordJson(item);
        const observed = observedForField?.[memberKey];

        if (observed && Object.keys(observed).length > 0) {
          orSet = removeORSet(orSet, item as EditorJsonValue, observed);
        } else {
          untaggedRemoves[memberKey] = op.stamp;
        }
      }

      const existingCell = fields[key];
      const setProp = Object.keys(orSet).length > 0 ? { set: orSet } : {};
      const untaggedProp =
        Object.keys(untaggedRemoves).length > 0
          ? { untaggedRemoves: Object.freeze(untaggedRemoves) }
          : {};

      if (existingCell?.scalar) {
        if (existingCell.scalar.value === undefined) {
          fields[key] =
            added.length > 0
              ? Object.freeze({
                  ...setProp,
                  setResetStamp: op.stamp,
                  ...untaggedProp,
                })
              : Object.freeze({
                  ...setProp,
                  scalar: existingCell.scalar,
                  ...untaggedProp,
                });
        } else if (Array.isArray(existingCell.scalar.value)) {
          const baseArray =
            removed.length > 0
              ? normalizeV4SetValues(
                  existingCell.scalar.value.filter(
                    (item) =>
                      !removed.some(
                        (rem) =>
                          canonicalRecordJson(item) === canonicalRecordJson(rem)
                      )
                  )
                )
              : existingCell.scalar.value;

          fields[key] = Object.freeze({
            ...setProp,
            scalar: Object.freeze({
              stamp: existingCell.scalar.stamp,
              value: cloneJson(baseArray) as EditorJsonValue,
            }),
            ...untaggedProp,
          });
        } else {
          fields[key] = Object.freeze({
            ...setProp,
            scalar: existingCell.scalar,
            ...untaggedProp,
          });
        }
      } else {
        fields[key] = Object.freeze({
          ...setProp,
          ...untaggedProp,
        });
      }
    }
  }

  return Object.freeze({
    dropStamp: null,
    fields: Object.freeze(fields),
    putStamp: null,
    resetStamp: null,
  });
};

/** Apply one `RecordCrdtOp` by joining its singleton delta state into `state`. */
export const applyRecordCrdtOp = (
  state: RecordCrdtState,
  op: RecordCrdtOp
): RecordCrdtState => {
  const deltaState: RecordCrdtState = Object.freeze({
    [op.recordSet]: Object.freeze({
      [op.id]: opToEntry(op),
    }),
  });

  return mergeRecordCrdtState(state, deltaState);
};

const stampSurvivesDrop = (
  stamp: RecordStamp,
  entry: RecordCrdtEntry
): boolean => {
  if (entry.dropStamp === null) return true;

  const cmp = compareRecordStamp(stamp, entry.dropStamp);

  if (cmp > 0) return true;

  return (
    cmp === 0 &&
    entry.putStamp !== null &&
    compareRecordStamp(entry.putStamp, entry.dropStamp) >= 0
  );
};

const isMemberLiveAfterThresholds = (
  adds: Readonly<Record<string, RecordStamp>>,
  removed: Readonly<Record<string, RecordStamp>>,
  untaggedRemove: RecordStamp | null,
  entry: RecordCrdtEntry,
  effectiveSetReset: RecordStamp | null,
  scalarMinStamp: RecordStamp | null,
  scalarStrict: boolean
): Readonly<{
  hasActivity: boolean;
  live: boolean;
  maxLiveAdd: RecordStamp | null;
}> => {
  let hasActivity = false;
  let live = false;
  let maxLiveAdd: RecordStamp | null = null;

  for (const [writer, addStamp] of Object.entries(adds)) {
    if (!stampSurvivesDrop(addStamp, entry)) continue;
    if (
      effectiveSetReset !== null &&
      compareRecordStamp(addStamp, effectiveSetReset) < 0
    ) {
      continue;
    }
    if (scalarMinStamp !== null) {
      const cmp = compareRecordStamp(addStamp, scalarMinStamp);

      if (scalarStrict ? cmp <= 0 : cmp < 0) continue;
    }

    hasActivity = true;

    const observedRemoved = removed[writer] ?? null;

    if (
      observedRemoved !== null &&
      compareRecordStamp(addStamp, observedRemoved) <= 0
    ) {
      continue;
    }
    if (
      untaggedRemove !== null &&
      compareRecordStamp(addStamp, untaggedRemove) < 0
    ) {
      continue;
    }

    live = true;
    maxLiveAdd = maxRecordStamp(maxLiveAdd, addStamp);
  }

  return { hasActivity, live, maxLiveAdd };
};

const materializeEntry = (
  entry: RecordCrdtEntry
): Readonly<Record<string, EditorJsonValue>> | undefined => {
  const putAlive =
    entry.putStamp !== null &&
    (entry.dropStamp === null ||
      compareRecordStamp(entry.putStamp, entry.dropStamp) >= 0);

  const output: Record<string, EditorJsonValue> = {};
  let hasLiveFieldAfterDrop = false;

  for (const [key, cell] of Object.entries(entry.fields).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  )) {
    const { counter, scalar } = cell;
    const scalarLive =
      scalar !== undefined &&
      stampSurvivesDrop(scalar.stamp, entry) &&
      (entry.resetStamp === null ||
        compareRecordStamp(scalar.stamp, entry.resetStamp) >= 0);
    const effectiveSetReset = maxRecordStamp(
      entry.resetStamp,
      cell.setResetStamp ?? null
    );
    const orSet = cell.set;
    const hasSetSurface =
      (orSet !== undefined && Object.keys(orSet).length > 0) ||
      (cell.setResetStamp !== null && cell.setResetStamp !== undefined) ||
      (cell.untaggedRemoves !== undefined &&
        Object.keys(cell.untaggedRemoves).length > 0);

    // Counter cell (pure increments or scalar base + later increments).
    // Counter increments never resurrect a dropped record (drop wins over concurrent patch).
    if (counter && !hasSetSurface) {
      const threshold = maxRecordStamp(
        maxRecordStamp(entry.dropStamp, entry.resetStamp),
        scalar?.stamp ?? null
      );
      const { hasLiveSlot, sum } = sumRecordCrdtCounterCell(counter, threshold);

      if (scalarLive && scalar.value !== undefined) {
        if (
          typeof scalar.value === 'number' &&
          Number.isSafeInteger(scalar.value)
        ) {
          output[key] = clampBigIntToSafeNumber(BigInt(scalar.value) + sum);
        } else if (hasLiveSlot) {
          output[key] = clampBigIntToSafeNumber(sum);
        } else {
          output[key] = cloneJson(scalar.value);
        }
        if (
          entry.dropStamp === null ||
          compareRecordStamp(scalar.stamp, entry.dropStamp) > 0
        ) {
          hasLiveFieldAfterDrop = true;
        }
      } else if (hasLiveSlot) {
        output[key] = clampBigIntToSafeNumber(sum);
      }
      continue;
    }

    if (!hasSetSurface) {
      if (!scalarLive || scalar.value === undefined) continue;
      output[key] = cloneJson(scalar.value);
      if (
        entry.dropStamp === null ||
        compareRecordStamp(scalar.stamp, entry.dropStamp) > 0
      ) {
        hasLiveFieldAfterDrop = true;
      }
      continue;
    }

    const scalarSupersededBySetReset =
      scalar !== undefined &&
      cell.setResetStamp !== null &&
      cell.setResetStamp !== undefined &&
      compareRecordStamp(cell.setResetStamp, scalar.stamp) > 0;

    if (
      scalarLive &&
      !scalarSupersededBySetReset &&
      Array.isArray(scalar.value)
    ) {
      const mergedMembers = new Map<string, EditorJsonValue>();

      for (const item of normalizeV4SetValues(scalar.value)) {
        const memberKey = canonicalRecordJson(item);
        const orEntry = orSet?.[memberKey];
        const untaggedRemove = cell.untaggedRemoves?.[memberKey] ?? null;

        // Check whether scalar.stamp was observed-removed or untagged-removed.
        const scalarAdds = observeORSetAdds(
          addORSet(createORSet(), item as EditorJsonValue, scalar.stamp),
          item as EditorJsonValue
        );
        const scalarRemovedByOR =
          orEntry !== undefined &&
          Object.entries(scalarAdds).every(([writer, s]) => {
            const rem = orEntry.removed[writer] ?? null;

            return rem !== null && compareRecordStamp(s, rem) <= 0;
          });
        const scalarRemovedByUntagged =
          untaggedRemove !== null &&
          compareRecordStamp(untaggedRemove, scalar.stamp) > 0;

        if (!scalarRemovedByOR && !scalarRemovedByUntagged) {
          mergedMembers.set(memberKey, cloneJson(item) as EditorJsonValue);
        }
      }

      if (orSet) {
        for (const [memberKey, member] of Object.entries(orSet)) {
          const check = isMemberLiveAfterThresholds(
            member.adds,
            member.removed,
            cell.untaggedRemoves?.[memberKey] ?? null,
            entry,
            effectiveSetReset,
            scalar.stamp,
            false
          );

          if (!check.live) continue;
          mergedMembers.set(memberKey, cloneJson(member.value));
          if (
            check.maxLiveAdd !== null &&
            (entry.dropStamp === null ||
              compareRecordStamp(check.maxLiveAdd, entry.dropStamp) > 0)
          ) {
            hasLiveFieldAfterDrop = true;
          }
        }
      }

      output[key] = normalizeV4SetValues([
        ...mergedMembers.values(),
      ]) as EditorJsonValue;
      if (
        entry.dropStamp === null ||
        compareRecordStamp(scalar.stamp, entry.dropStamp) > 0
      ) {
        hasLiveFieldAfterDrop = true;
      }
      continue;
    }

    const liveMembers: EditorJsonValue[] = [];
    let memberAfterDrop = false;
    let hasSurvivingSetActivity =
      cell.setResetStamp !== null &&
      cell.setResetStamp !== undefined &&
      stampSurvivesDrop(cell.setResetStamp, entry) &&
      (entry.resetStamp === null ||
        compareRecordStamp(cell.setResetStamp, entry.resetStamp) >= 0) &&
      (!scalarLive || compareRecordStamp(cell.setResetStamp, scalar.stamp) > 0);

    if (
      hasSurvivingSetActivity &&
      cell.setResetStamp &&
      (entry.dropStamp === null ||
        compareRecordStamp(cell.setResetStamp, entry.dropStamp) > 0)
    ) {
      memberAfterDrop = true;
    }

    if (orSet) {
      for (const [memberKey, member] of Object.entries(orSet)) {
        const check = isMemberLiveAfterThresholds(
          member.adds,
          member.removed,
          cell.untaggedRemoves?.[memberKey] ?? null,
          entry,
          effectiveSetReset,
          scalarLive ? scalar.stamp : null,
          true
        );

        if (check.hasActivity) {
          hasSurvivingSetActivity = true;
          if (
            check.maxLiveAdd !== null &&
            (entry.dropStamp === null ||
              compareRecordStamp(check.maxLiveAdd, entry.dropStamp) > 0)
          ) {
            memberAfterDrop = true;
          }
        }
        if (check.live) {
          liveMembers.push(cloneJson(member.value));
        }
      }
    }

    if (liveMembers.length > 0 || hasSurvivingSetActivity) {
      output[key] = normalizeV4SetValues(liveMembers) as EditorJsonValue;
      if (memberAfterDrop) hasLiveFieldAfterDrop = true;
    } else if (scalarLive && scalar.value !== undefined) {
      output[key] = cloneJson(scalar.value);
      if (
        entry.dropStamp === null ||
        compareRecordStamp(scalar.stamp, entry.dropStamp) > 0
      ) {
        hasLiveFieldAfterDrop = true;
      }
    }
  }

  if (!putAlive && !hasLiveFieldAfterDrop) return undefined;

  return Object.freeze(output);
};

/**
 * Materialize clean user JSON records (`set -> id -> json`) from a
 * `RecordCrdtState` with zero internal CRDT metadata leaked into records.
 */
export const materializeRecordCrdtState = (
  state: RecordCrdtState
): Readonly<
  Record<
    string,
    Readonly<Record<string, Readonly<Record<string, EditorJsonValue>>>>
  >
> => {
  const result: Record<
    string,
    Readonly<Record<string, Readonly<Record<string, EditorJsonValue>>>>
  > = {};

  for (const [set, entries] of Object.entries(state).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  )) {
    const table: Record<string, Readonly<Record<string, EditorJsonValue>>> = {};

    for (const [id, entry] of Object.entries(entries).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    )) {
      const materialized = materializeEntry(entry ?? EMPTY_ENTRY);

      if (materialized !== undefined) {
        table[id] = materialized;
      }
    }

    if (Object.keys(table).length > 0) {
      result[set] = Object.freeze(table);
    }
  }

  return Object.freeze(result);
};
