import type { EditorJsonValue } from '../interfaces/json';
import { cloneJson } from './change/json';
import { normalizeV4SetValues } from './change/v4/types';
import {
  type RecordStamp,
  addORSet,
  clampBigIntToSafeNumber,
  compareRecordStamp,
  createORSet,
  maxRecordStamp,
  observeORSetAdds,
  sumRecordCrdtCounterCell,
} from './crdt-aggregates';
import type { RecordCrdtEntry, RecordCrdtState } from './record-crdt';
import { canonicalRecordJson } from './record-store';

const EMPTY_ENTRY: RecordCrdtEntry = Object.freeze({
  dropStamp: null,
  fields: Object.freeze({}),
  putStamp: null,
  resetStamp: null,
});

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
    (entry.putStamp !== null &&
      (entry.dropStamp === null ||
        compareRecordStamp(entry.putStamp, entry.dropStamp) >= 0)) ||
    (entry.reviveStamp !== null &&
      entry.reviveStamp !== undefined &&
      (entry.dropStamp === null ||
        compareRecordStamp(entry.reviveStamp, entry.dropStamp) > 0));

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
    const scalarSupersededBySetReset =
      scalar !== undefined &&
      cell.setResetStamp !== null &&
      cell.setResetStamp !== undefined &&
      compareRecordStamp(cell.setResetStamp, scalar.stamp) > 0;
    const scalarIsLiveArray =
      scalarLive && !scalarSupersededBySetReset && Array.isArray(scalar.value);
    const hasSurvivingSetReset =
      cell.setResetStamp !== null &&
      cell.setResetStamp !== undefined &&
      stampSurvivesDrop(cell.setResetStamp, entry) &&
      (entry.resetStamp === null ||
        compareRecordStamp(cell.setResetStamp, entry.resetStamp) >= 0) &&
      (!scalarLive || compareRecordStamp(cell.setResetStamp, scalar.stamp) > 0);
    const hasSurvivingSetTouch =
      cell.setTouchStamp !== null &&
      cell.setTouchStamp !== undefined &&
      stampSurvivesDrop(cell.setTouchStamp, entry) &&
      (effectiveSetReset === null ||
        compareRecordStamp(cell.setTouchStamp, effectiveSetReset) >= 0) &&
      (!scalarLive ||
        (Array.isArray(scalar.value)
          ? compareRecordStamp(cell.setTouchStamp, scalar.stamp) >= 0
          : compareRecordStamp(cell.setTouchStamp, scalar.stamp) > 0));
    const hasSetSurface =
      (orSet !== undefined && Object.keys(orSet).length > 0) ||
      (cell.setResetStamp !== null && cell.setResetStamp !== undefined) ||
      (cell.setTouchStamp !== null && cell.setTouchStamp !== undefined) ||
      (cell.untaggedRemoves !== undefined &&
        Object.keys(cell.untaggedRemoves).length > 0);

    // Compute latest surviving set activity stamp and drop-revival liveness
    // independently of counter arbitration so (a) stale counters never resurrect
    // over an empty tombstoned set, (b) pre-set increments are never double-counted
    // when a newer counter supersedes a set, (c) a record revived by a live `add`
    // after `drop` never vanishes when a newer `increment` wins that field (while
    // a tombstoned add after `drop` never resurrects), and (d) orphan removes on
    // a non-set field never wipe out live counters.
    let maxSetActivityStamp: RecordStamp | null = null;
    let setRevivedAfterDrop = false;
    let hasSurvivingOrSetActivity = false;

    if (hasSetSurface) {
      if (hasSurvivingSetReset && cell.setResetStamp) {
        maxSetActivityStamp = maxRecordStamp(
          maxSetActivityStamp,
          cell.setResetStamp
        );
        if (
          entry.dropStamp === null ||
          compareRecordStamp(cell.setResetStamp, entry.dropStamp) > 0
        ) {
          setRevivedAfterDrop = true;
        }
      }

      if (hasSurvivingSetTouch && cell.setTouchStamp) {
        maxSetActivityStamp = maxRecordStamp(
          maxSetActivityStamp,
          cell.setTouchStamp
        );
      }

      if (scalarIsLiveArray) {
        maxSetActivityStamp = maxRecordStamp(maxSetActivityStamp, scalar.stamp);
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
            !scalarIsLiveArray
          );

          if (check.hasActivity) {
            hasSurvivingOrSetActivity = true;
            for (const addStamp of Object.values(member.adds)) {
              if (!stampSurvivesDrop(addStamp, entry)) continue;
              if (
                effectiveSetReset !== null &&
                compareRecordStamp(addStamp, effectiveSetReset) < 0
              ) {
                continue;
              }
              if (scalarLive) {
                const cmp = compareRecordStamp(addStamp, scalar.stamp);

                if (scalarIsLiveArray ? cmp < 0 : cmp <= 0) continue;
              }
              maxSetActivityStamp = maxRecordStamp(
                maxSetActivityStamp,
                addStamp
              );
            }
            if (
              check.live &&
              check.maxLiveAdd !== null &&
              (entry.dropStamp === null ||
                compareRecordStamp(check.maxLiveAdd, entry.dropStamp) > 0)
            ) {
              setRevivedAfterDrop = true;
            }
          }
        }
      }

      const hasRealSurvivingSet =
        scalarIsLiveArray ||
        hasSurvivingSetReset ||
        hasSurvivingSetTouch ||
        hasSurvivingOrSetActivity;

      if (hasRealSurvivingSet) {
        if (orSet) {
          for (const member of Object.values(orSet)) {
            for (const remStamp of Object.values(member.removed)) {
              if (!stampSurvivesDrop(remStamp, entry)) continue;
              if (
                effectiveSetReset !== null &&
                compareRecordStamp(remStamp, effectiveSetReset) < 0
              ) {
                continue;
              }
              if (
                scalarLive &&
                compareRecordStamp(remStamp, scalar.stamp) <= 0
              ) {
                continue;
              }
              maxSetActivityStamp = maxRecordStamp(
                maxSetActivityStamp,
                remStamp
              );
            }
          }
        }

        if (cell.untaggedRemoves) {
          for (const remStamp of Object.values(cell.untaggedRemoves)) {
            if (!stampSurvivesDrop(remStamp, entry)) continue;
            if (
              effectiveSetReset !== null &&
              compareRecordStamp(remStamp, effectiveSetReset) < 0
            ) {
              continue;
            }
            if (scalarLive && compareRecordStamp(remStamp, scalar.stamp) <= 0) {
              continue;
            }
            maxSetActivityStamp = maxRecordStamp(maxSetActivityStamp, remStamp);
          }
        }
      }
    }

    const hasRealSurvivingSet =
      scalarIsLiveArray ||
      hasSurvivingSetReset ||
      hasSurvivingSetTouch ||
      hasSurvivingOrSetActivity;

    // Counter cell (pure increments or scalar base + later increments).
    // Counter increments never resurrect a dropped record on their own (drop wins
    // over concurrent counter patch), and supersede a set surface only when a
    // live counter slot is strictly newer than all surviving set activity.
    if (counter) {
      const baseThreshold = maxRecordStamp(
        maxRecordStamp(entry.dropStamp, entry.resetStamp),
        scalar?.stamp ?? null
      );
      const effectiveThreshold = maxRecordStamp(
        baseThreshold,
        maxSetActivityStamp
      );
      const { hasLiveSlot, maxLiveStamp, sum } = sumRecordCrdtCounterCell(
        counter,
        effectiveThreshold
      );
      const counterWinsOverSet =
        !hasRealSurvivingSet ||
        (hasLiveSlot &&
          maxLiveStamp !== null &&
          (maxSetActivityStamp === null ||
            compareRecordStamp(maxLiveStamp, maxSetActivityStamp) > 0));

      if (counterWinsOverSet) {
        if (scalarLive && scalar.value !== undefined) {
          const scalarAfterSet =
            maxSetActivityStamp === null ||
            compareRecordStamp(scalar.stamp, maxSetActivityStamp) >= 0;

          if (
            scalarAfterSet &&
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
        if (setRevivedAfterDrop) hasLiveFieldAfterDrop = true;
        continue;
      }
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

    if (scalarIsLiveArray) {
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
    let hasSurvivingSetActivity = hasSurvivingSetReset || hasSurvivingSetTouch;

    if (
      hasSurvivingSetReset &&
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
