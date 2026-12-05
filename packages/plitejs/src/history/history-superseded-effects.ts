import { DocumentChange, type EditorDocumentValue, type Value } from '..';
import type { ChangeFacts } from '../core/change/record';
import { mapEffect } from '../core/transaction-values';
import type { Batch } from './history';
import { copyBatchMeta } from './history-step-id';

export type SupersededPendingMapping<V extends Value> = Readonly<{
  absorbDeleted?: true;
  after: EditorDocumentValue<V>;
  change: DocumentChange;
  isRestore?: true;
  otherWriter?: true;
  textOnly: boolean;
  anchors?: true;
  crossing?: ChangeFacts;
  supersededEffectKeys?: ReadonlySet<string>;
}>;

export type SupersededMappingJournal<V extends Value> = Readonly<{
  entry: SupersededPendingMapping<V>;
  previous: SupersededMappingJournal<V> | null;
}>;

export const journalEntries = <V extends Value>(
  journal: SupersededMappingJournal<V>
): ReadonlyArray<SupersededPendingMapping<V>> => {
  const entries: Array<SupersededPendingMapping<V>> = [];

  for (
    let item: SupersededMappingJournal<V> | null = journal;
    item;
    item = item.previous
  ) {
    entries.push(item.entry);
  }

  return entries.reverse();
};

export const collectSupersededEffectKeys = <V extends Value>(
  entries: ReadonlyArray<SupersededPendingMapping<V>>
): ReadonlySet<string> | undefined => {
  let combined: Set<string> | null = null;
  let single: ReadonlySet<string> | undefined;

  for (const entry of entries) {
    const keys = entry.supersededEffectKeys;

    if (!keys || keys.size === 0) continue;
    if (!single && !combined) {
      single = keys;
      continue;
    }
    if (!combined) {
      combined = new Set(single);
      single = undefined;
    }
    for (const key of keys) combined.add(key);
  }

  return combined ?? single;
};

export const appendPendingMapping = <V extends Value>(
  previous: SupersededMappingJournal<V> | null,
  entry: SupersededPendingMapping<V>,
  carries: boolean
): SupersededMappingJournal<V> => {
  const coalescedSuperseded =
    previous?.entry.change.empty &&
    entry.change.empty &&
    previous.entry.supersededEffectKeys &&
    entry.supersededEffectKeys
      ? collectSupersededEffectKeys([previous.entry, entry])
      : undefined;

  if (coalescedSuperseded && previous) {
    return Object.freeze({
      entry: Object.freeze({
        after: entry.after,
        change: DocumentChange.empty,
        supersededEffectKeys: coalescedSuperseded,
        textOnly: false,
      }),
      previous: previous.previous,
    });
  }

  if (
    !carries &&
    previous?.entry.textOnly &&
    entry.textOnly &&
    !previous.entry.isRestore &&
    !entry.isRestore &&
    previous.entry.otherWriter === entry.otherWriter
  ) {
    return Object.freeze({
      entry: Object.freeze({
        after: entry.after,
        change: previous.entry.change.compose(entry.change),
        ...(entry.otherWriter ? { otherWriter: true as const } : {}),
        textOnly: true,
      }),
      previous: previous.previous,
    });
  }

  return Object.freeze({ entry, previous });
};

export const mapBatchEffects = <V extends Value>(
  effects: Batch<V>['effects'],
  mapping: SupersededPendingMapping<V>
) =>
  effects.flatMap((effect) => {
    if (mapping.supersededEffectKeys?.has(effect.type.key)) return [];

    const mappedEffect = mapEffect(effect, mapping.change);

    return mappedEffect ? [mappedEffect] : [];
  });

export const applyEmptyChangeMapping = <V extends Value, TBranch>(
  batchValue: Batch<V>,
  next: TBranch | null,
  nextBase: EditorDocumentValue<V>,
  mapping: SupersededPendingMapping<V>,
  freezeBatch: (batch: Batch<V>) => Batch<V>,
  attach: (
    branch: TBranch | null,
    entry: SupersededPendingMapping<V>
  ) => TBranch | null
): Readonly<{ batchValue: Batch<V>; next: TBranch | null }> => {
  const superseded = mapping.supersededEffectKeys;

  if (!superseded || superseded.size === 0) return { batchValue, next };

  const effects = batchValue.effects.filter(
    (effect) => !superseded.has(effect.type.key)
  );

  return {
    batchValue:
      effects.length === batchValue.effects.length
        ? batchValue
        : copyBatchMeta(batchValue, freezeBatch({ ...batchValue, effects })),
    next: attach(next, {
      after: nextBase,
      change: DocumentChange.empty,
      supersededEffectKeys: superseded,
      textOnly: false,
    }),
  };
};

export const buildDropMapping = <V extends Value>(
  after: EditorDocumentValue<V>,
  change: DocumentChange,
  supersededEffectKeys: ReadonlySet<string> | undefined,
  textOnly: boolean
): SupersededPendingMapping<V> | null => {
  if (change.empty && !supersededEffectKeys) return null;

  return {
    after,
    change,
    ...(supersededEffectKeys ? { supersededEffectKeys } : {}),
    textOnly: !supersededEffectKeys && textOnly,
  };
};

export const buildPropagatedMapping = <V extends Value>(
  after: EditorDocumentValue<V>,
  change: DocumentChange,
  source: Pick<
    SupersededPendingMapping<V>,
    'absorbDeleted' | 'isRestore' | 'otherWriter' | 'supersededEffectKeys'
  >
): SupersededPendingMapping<V> | null => {
  const { absorbDeleted, isRestore, otherWriter, supersededEffectKeys } =
    source;
  if (change.empty && !supersededEffectKeys) return null;

  return {
    ...(absorbDeleted ? { absorbDeleted } : {}),
    after,
    change,
    ...(isRestore ? { isRestore } : {}),
    ...(otherWriter ? { otherWriter } : {}),
    textOnly: false,
    ...(supersededEffectKeys ? { supersededEffectKeys } : {}),
  };
};

export const buildQueuedHistoryMapping = <V extends Value>(
  after: EditorDocumentValue<V>,
  change: DocumentChange,
  skipped: Readonly<{
    absorbDeleted?: boolean;
    facts: ChangeFacts;
    isRestore?: boolean;
    otherWriter?: boolean;
    supersededEffectKeys?: ReadonlySet<string>;
  }>,
  textOnly: boolean
): SupersededPendingMapping<V> => {
  const supersededEffectKeys =
    skipped.supersededEffectKeys && skipped.supersededEffectKeys.size > 0
      ? skipped.supersededEffectKeys
      : undefined;

  return Object.freeze({
    ...(skipped.absorbDeleted ? { absorbDeleted: true as const } : {}),
    after,
    ...(change.empty ? {} : { anchors: true as const }),
    change,
    ...(skipped.isRestore ? { isRestore: true as const } : {}),
    ...(skipped.otherWriter ? { otherWriter: true as const } : {}),
    ...(supersededEffectKeys ? { supersededEffectKeys } : {}),
    textOnly:
      !supersededEffectKeys &&
      !skipped.absorbDeleted &&
      !skipped.isRestore &&
      textOnly,
  });
};

export const forwardedSupersededMapping = <V extends Value>(
  from: Readonly<{
    mappings: SupersededMappingJournal<V> | null;
  }>,
  next: Readonly<{
    base: EditorDocumentValue<V>;
    mappings: SupersededMappingJournal<V> | null;
  }> | null
): SupersededPendingMapping<V> | null => {
  if (!next || !from.mappings) return null;

  const supersededEffectKeys = collectSupersededEffectKeys(
    journalEntries(from.mappings)
  );

  if (!supersededEffectKeys) return null;

  return {
    after: next.mappings?.entry.after ?? next.base,
    change: DocumentChange.empty,
    supersededEffectKeys,
    textOnly: false,
  };
};
