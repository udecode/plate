import type { EditorJsonValue } from '../interfaces/json';
import { cloneJson } from './change/json';
import { type V4PropDelta, normalizeV4SetValues } from './change/v4/types';
import { canonicalRecordJson } from './record-store';

/**
 * Totally-ordered Lamport stamp string (`<lamport_base36_padded>:<writer>:<seq_base36_padded>`),
 * ordered strictly by UTF-16 code units.
 */
export type RecordStamp = string;

/** Last-write-wins scalar cell holding a stamped JSON value (or `undefined` when unset). */
export type RecordCrdtScalarCell = Readonly<{
  stamp: RecordStamp;
  value: EditorJsonValue | undefined;
}>;

/** Add-wins set member entry tracking its latest add stamp, remove stamp, and JSON value. */
export type RecordCrdtSetMember = Readonly<{
  addStamp: RecordStamp | null;
  removeStamp: RecordStamp | null;
  value: EditorJsonValue;
}>;

/**
 * Product-lattice cell combining LWW scalar/unset writes and add-wins set
 * membership so `mergeFieldCells` is unconditionally commutative, associative,
 * and idempotent even when scalar and set operations target the same key.
 */
export type RecordCrdtFieldCell = Readonly<{
  members?: Readonly<Record<string, RecordCrdtSetMember>>;
  scalar?: RecordCrdtScalarCell;
  setResetStamp?: RecordStamp | null;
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
      delta: V4PropDelta;
      id: string;
      recordSet: string;
      stamp: RecordStamp;
    }>
  | Readonly<{
      action: 'drop';
      id: string;
      recordSet: string;
      stamp: RecordStamp;
    }>;

// Number.MAX_SAFE_INTEGER.toString(36) is 11 chars ("2gosa7pa2gv").
const STAMP_INT_WIDTH = 11;

/** Compare two `RecordStamp` values in total UTF-16 order, treating `null` as less than any stamp. */
export const compareRecordStamp = (
  left: RecordStamp | null,
  right: RecordStamp | null
): number => {
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;

  return left < right ? -1 : left > right ? 1 : 0;
};

const maxStamp = (
  left: RecordStamp | null,
  right: RecordStamp | null
): RecordStamp | null => (compareRecordStamp(left, right) >= 0 ? left : right);

/**
 * Create a canonical totally-ordered Lamport `RecordStamp`.
 * Fixed-width base-36 padding guarantees numeric order equals UTF-16 order
 * across all safe non-negative integers.
 */
export const createRecordStamp = (
  lamport: number,
  writer: string,
  seq = 0
): RecordStamp => {
  if (!Number.isSafeInteger(lamport) || lamport < 0) {
    throw new RangeError(
      `Invalid RecordStamp lamport "${String(lamport)}": expected non-negative integer.`
    );
  }
  if (typeof writer !== 'string' || writer.length === 0) {
    throw new TypeError('RecordStamp writer must be a non-empty string.');
  }
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new RangeError(
      `Invalid RecordStamp seq "${String(seq)}": expected non-negative integer.`
    );
  }

  return `${lamport.toString(36).padStart(STAMP_INT_WIDTH, '0')}:${writer}:${seq.toString(36).padStart(STAMP_INT_WIDTH, '0')}`;
};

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

const mergeSetMemberMaps = (
  left: Readonly<Record<string, RecordCrdtSetMember>> | undefined,
  right: Readonly<Record<string, RecordCrdtSetMember>> | undefined
): Readonly<Record<string, RecordCrdtSetMember>> | undefined => {
  if (!left) return right;
  if (!right) return left;

  const members: Record<string, RecordCrdtSetMember> = {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);

  for (const key of [...keys].sort()) {
    const a = left[key];
    const b = right[key];

    if (a && b) {
      members[key] = Object.freeze({
        addStamp: maxStamp(a.addStamp, b.addStamp),
        removeStamp: maxStamp(a.removeStamp, b.removeStamp),
        value: a.value,
      });
    } else if (a) {
      members[key] = a;
    } else if (b) {
      members[key] = b;
    }
  }

  return Object.freeze(members);
};

const mergeFieldCells = (
  left: RecordCrdtFieldCell,
  right: RecordCrdtFieldCell
): RecordCrdtFieldCell => {
  const scalar =
    left.scalar && right.scalar
      ? mergeScalarCells(left.scalar, right.scalar)
      : (left.scalar ?? right.scalar);
  const members = mergeSetMemberMaps(left.members, right.members);
  const setResetStamp = maxStamp(
    left.setResetStamp ?? null,
    right.setResetStamp ?? null
  );

  return Object.freeze({
    ...(members !== undefined ? { members } : {}),
    ...(scalar !== undefined ? { scalar } : {}),
    ...(setResetStamp !== null ? { setResetStamp } : {}),
  });
};

const mergeRecordCrdtEntry = (
  left: RecordCrdtEntry,
  right: RecordCrdtEntry
): RecordCrdtEntry => {
  const fields: Record<string, RecordCrdtFieldCell> = {};
  const keys = new Set([
    ...Object.keys(left.fields),
    ...Object.keys(right.fields),
  ]);

  for (const key of [...keys].sort()) {
    const a = left.fields[key];
    const b = right.fields[key];

    if (a && b) {
      fields[key] = mergeFieldCells(a, b);
    } else if (a) {
      fields[key] = a;
    } else if (b) {
      fields[key] = b;
    }
  }

  return Object.freeze({
    dropStamp: maxStamp(left.dropStamp, right.dropStamp),
    fields: Object.freeze(fields),
    putStamp: maxStamp(left.putStamp, right.putStamp),
    resetStamp: maxStamp(left.resetStamp, right.resetStamp),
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
        const members: Record<string, RecordCrdtSetMember> = {};

        for (const item of normalizeV4SetValues(value)) {
          const memberKey = canonicalRecordJson(item);

          members[memberKey] = Object.freeze({
            addStamp: op.stamp,
            removeStamp: null,
            value: cloneJson(item) as EditorJsonValue,
          });
        }
        fields[key] = Object.freeze({
          members: Object.freeze(members),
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
  if (delta.add || delta.remove) {
    const setKeys = new Set([
      ...Object.keys(delta.add ?? {}),
      ...Object.keys(delta.remove ?? {}),
    ]);

    for (const key of setKeys) {
      const members: Record<string, RecordCrdtSetMember> = {};
      const added = normalizeV4SetValues(delta.add?.[key] ?? []);
      const removed = normalizeV4SetValues(delta.remove?.[key] ?? []);

      for (const item of added) {
        const memberKey = canonicalRecordJson(item);

        members[memberKey] = Object.freeze({
          addStamp: op.stamp,
          removeStamp: null,
          value: cloneJson(item) as EditorJsonValue,
        });
      }
      for (const item of removed) {
        const memberKey = canonicalRecordJson(item);
        const existingMember = members[memberKey];

        members[memberKey] = Object.freeze({
          addStamp: existingMember?.addStamp ?? null,
          removeStamp: op.stamp,
          value: existingMember?.value ?? (cloneJson(item) as EditorJsonValue),
        });
      }

      const existingCell = fields[key];

      if (existingCell?.scalar) {
        if (existingCell.scalar.value === undefined) {
          fields[key] =
            added.length > 0
              ? Object.freeze({
                  members: Object.freeze(members),
                  setResetStamp: op.stamp,
                })
              : Object.freeze({
                  members: Object.freeze(members),
                  scalar: existingCell.scalar,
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
            members: Object.freeze(members),
            scalar: Object.freeze({
              stamp: existingCell.scalar.stamp,
              value: cloneJson(baseArray) as EditorJsonValue,
            }),
          });
        } else {
          fields[key] = Object.freeze({
            members: Object.freeze(members),
            scalar: existingCell.scalar,
          });
        }
      } else {
        fields[key] = Object.freeze({
          members: Object.freeze(members),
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
    const { scalar } = cell;
    const scalarLive =
      scalar !== undefined &&
      stampSurvivesDrop(scalar.stamp, entry) &&
      (entry.resetStamp === null ||
        compareRecordStamp(scalar.stamp, entry.resetStamp) >= 0);
    const effectiveSetReset = maxStamp(
      entry.resetStamp,
      cell.setResetStamp ?? null
    );
    const memberMap = cell.members;

    if (!memberMap) {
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
        const rec = memberMap[memberKey];
        const removedAfterScalar =
          rec?.removeStamp !== null &&
          rec?.removeStamp !== undefined &&
          compareRecordStamp(rec.removeStamp, scalar.stamp) > 0 &&
          (rec.addStamp === null ||
            compareRecordStamp(rec.addStamp, rec.removeStamp) < 0);

        if (!removedAfterScalar) {
          mergedMembers.set(memberKey, cloneJson(item) as EditorJsonValue);
        }
      }

      for (const [memberKey, member] of Object.entries(memberMap)) {
        if (member.addStamp === null) continue;
        if (!stampSurvivesDrop(member.addStamp, entry)) continue;
        if (
          effectiveSetReset !== null &&
          compareRecordStamp(member.addStamp, effectiveSetReset) < 0
        ) {
          continue;
        }
        if (compareRecordStamp(member.addStamp, scalar.stamp) < 0) continue;
        if (
          member.removeStamp !== null &&
          compareRecordStamp(member.addStamp, member.removeStamp) < 0
        ) {
          continue;
        }
        mergedMembers.set(memberKey, cloneJson(member.value));
        if (
          entry.dropStamp === null ||
          compareRecordStamp(member.addStamp, entry.dropStamp) > 0
        ) {
          hasLiveFieldAfterDrop = true;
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

    for (const member of Object.values(memberMap)) {
      if (member.addStamp === null) continue;
      if (!stampSurvivesDrop(member.addStamp, entry)) continue;
      if (
        effectiveSetReset !== null &&
        compareRecordStamp(member.addStamp, effectiveSetReset) < 0
      ) {
        continue;
      }
      if (
        scalarLive &&
        compareRecordStamp(member.addStamp, scalar.stamp) <= 0
      ) {
        continue;
      }

      hasSurvivingSetActivity = true;
      if (
        entry.dropStamp === null ||
        compareRecordStamp(member.addStamp, entry.dropStamp) > 0
      ) {
        memberAfterDrop = true;
      }

      if (
        member.removeStamp !== null &&
        compareRecordStamp(member.addStamp, member.removeStamp) < 0
      ) {
        continue;
      }

      liveMembers.push(cloneJson(member.value));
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
