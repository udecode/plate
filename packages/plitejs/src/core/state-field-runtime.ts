import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  EditorEffectType,
  EditorStateField,
  StateFieldTransition,
  StateFieldValueInput,
} from '../interfaces/editor';
import type { DocumentChangeStep } from './change/builder';
import { createRegisterDocumentChange } from './change/document-change';
import { isRecord } from './change/json';
import { applyV4RegisterSteps } from './change/v4/apply';
import { V4_REGISTER_SET, type V4RegisterStep } from './change/v4/types';
import { cloneFrozen, containsMutableBuiltin, isolateReadValue } from './clone';
import {
  type ApplyDocumentChangeOptions,
  bumpMutationVersion,
  getDocumentState,
  getEditorDocumentRecords,
  getOwnerStore,
  getTransactionSnapshot,
  markTransactionChanged,
  setDocumentState,
  stateFieldValuesEqual,
  type TransactionSnapshot,
} from './owner-store';
import { getCompiledEditorSchema, getPluginRegistry } from './plugin-registry';
import {
  canonicalRecordJson,
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  recordSetIds,
  type RecordStore,
} from './record-store';
import {
  getInstalledStateField,
  getStateFieldMap,
  isStateFieldHydrated,
  markStateFieldHydrated,
  resolveStateFieldInitial,
  resolveStateFieldValue,
  restoreStateFieldHydration,
} from './state-fields';
import { createEditorEffect } from './transaction-values';
import { areEditorJsonValuesEqual } from './value-codec';

export type StateFieldRuntimeHost = Readonly<{
  applyTransactionSpecDocumentChangeStep: (
    editor: Editor,
    step: DocumentChangeStep,
    options?: ApplyDocumentChangeOptions
  ) => void;
}>;

let host: StateFieldRuntimeHost | undefined;

export const registerStateFieldRuntimeHost = (next: StateFieldRuntimeHost) => {
  host = next;
};

const getStateFieldRuntimeHost = (): StateFieldRuntimeHost => {
  if (!host) {
    throw new Error('state-field-runtime host has not been registered.');
  }
  return host;
};

const SHARED_FIELD_DECODE_CACHE = new WeakMap<
  object,
  WeakMap<object, Readonly<{ found: boolean; value: unknown }>>
>();

export const readSharedFieldFromRecords = <TValue>(
  field: EditorStateField<TValue>,
  records: RecordStore
): Readonly<{ found: boolean; value: TValue }> => {
  const version = getRecordSetVersion(records, V4_REGISTER_SET);

  if (version === null) {
    return { found: false, value: resolveStateFieldInitial(field) as TValue };
  }

  let perVersion = SHARED_FIELD_DECODE_CACHE.get(version);

  if (!perVersion) {
    perVersion = new WeakMap();
    SHARED_FIELD_DECODE_CACHE.set(version, perVersion);
  }

  const cached = perVersion.get(field);

  if (cached) {
    return cached.found
      ? { found: true, value: isolateReadValue(cached.value) as TValue }
      : { found: false, value: resolveStateFieldInitial(field) as TValue };
  }

  const entry = readRecord(version, field.key);

  if (
    isRecord(entry) &&
    typeof entry.encoded === 'string' &&
    typeof entry.writeId === 'string'
  ) {
    const decoded = cloneFrozen(field.deserialize(JSON.parse(entry.encoded)));

    perVersion.set(field, Object.freeze({ found: true, value: decoded }));

    return {
      found: true,
      value: isolateReadValue(decoded),
    };
  }

  perVersion.set(field, Object.freeze({ found: false, value: undefined }));

  return { found: false, value: resolveStateFieldInitial(field) as TValue };
};

/** @internal */
export const readStateFieldFromDocumentValue = <TValue>(
  editor: Editor,
  field: EditorStateField<TValue>,
  document: EditorDocumentValue
): TValue => {
  getInstalledStateField(editor, field);

  if (field.collab === 'shared') {
    const fromRecords = readSharedFieldFromRecords(
      field,
      getValueRecords(document)
    );

    if (fromRecords.found) return fromRecords.value;
    if (document.meta && Object.hasOwn(document.meta, field.key)) {
      return isolateReadValue(
        cloneFrozen(field.deserialize(document.meta[field.key]))
      );
    }

    return fromRecords.value;
  }

  if (document.meta && Object.hasOwn(document.meta, field.key)) {
    if (!field.persist) {
      throw new Error(
        `State field "${field.key}" cannot load persisted metadata without persistence.`
      );
    }

    return isolateReadValue(
      cloneFrozen(field.deserialize(document.meta[field.key]))
    );
  }

  return resolveStateFieldInitial(field) as TValue;
};

const stripDocumentStateKey = (editor: Editor, key: string) => {
  const existingState = getDocumentState(editor);

  if (!existingState || !Object.hasOwn(existingState, key)) return;

  const nextState = { ...existingState };

  delete nextState[key];
  setDocumentState(
    editor,
    Object.keys(nextState).length === 0 ? undefined : nextState
  );
};

export const stageSharedFieldWrite = <TValue>(
  editor: Editor,
  snapshot: TransactionSnapshot,
  field: EditorStateField<TValue>,
  storedValue: TValue,
  options?: Readonly<{ clearRegister?: boolean; forceRegisterWrite?: boolean }>
) => {
  const existing = snapshot.stagedSharedFields.get(field.key);
  const baselineValue = existing
    ? existing.baselineValue
    : readSharedFieldFromRecords(field, getValueRecords(snapshot.builder.value))
        .value;

  snapshot.stagedSharedFields.set(field.key, {
    baselineValue,
    ...(options?.clearRegister ? { clearRegister: true } : {}),
    compare: (left, right) => field.compare(left as TValue, right as TValue),
    effect: field.effect,
    ...(options?.forceRegisterWrite || existing?.forceRegisterWrite
      ? { forceRegisterWrite: true }
      : {}),
    key: field.key,
    serialize: (value) => field.serialize(value as TValue),
    value: storedValue,
  });
  bumpMutationVersion(editor);
  markTransactionChanged(editor);
};

export const reconcileStagedSharedFields = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  options?: Readonly<{ notifyTransactionListeners?: boolean }>
) => {
  while (snapshot.stagedSharedFields.size > 0) {
    const entries = [...snapshot.stagedSharedFields.values()];

    snapshot.stagedSharedFields.clear();

    const steps: V4RegisterStep[] = [];

    for (const entry of entries) {
      if (
        !entry.clearRegister &&
        !entry.forceRegisterWrite &&
        entry.compare(entry.baselineValue, entry.value)
      ) {
        for (let i = snapshot.effects.length - 1; i >= 0; i -= 1) {
          if (snapshot.effects[i]?.type === entry.effect) {
            snapshot.effects.splice(i, 1);
          }
        }
        snapshot.dirtyStateKeys.delete(entry.key);
        continue;
      }

      const writeId = getCompiledEditorSchema(editor).elementIdMint.next();
      const after =
        entry.clearRegister || entry.value === undefined
          ? null
          : canonicalRecordJson(entry.serialize(entry.value));

      steps.push({
        after,
        id: entry.key,
        op: 'set_register',
        set: V4_REGISTER_SET,
        writeId,
      });
    }

    if (steps.length > 0) {
      getStateFieldRuntimeHost().applyTransactionSpecDocumentChangeStep(
        editor,
        snapshot.builder.applyRecordChange(createRegisterDocumentChange(steps)),
        options?.notifyTransactionListeners === false
          ? { notifyTransactionListeners: false }
          : {}
      );
    }
  }
};

export const syncDirtySharedStateKeysAndEffects = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  beforeRecords: RecordStore,
  afterRecords: RecordStore
) => {
  const beforeVer = getRecordSetVersion(beforeRecords, V4_REGISTER_SET);
  const afterVer = getRecordSetVersion(afterRecords, V4_REGISTER_SET);

  if (beforeVer === afterVer) return;

  const fields = getStateFieldMap(editor);
  const keys = new Set([...recordSetIds(beforeVer), ...recordSetIds(afterVer)]);

  for (const key of keys) {
    if (
      areEditorJsonValuesEqual(
        readRecord(beforeVer, key),
        readRecord(afterVer, key)
      )
    ) {
      continue;
    }

    snapshot.dirtyStateKeys.add(key);

    const field = fields.get(key);

    if (
      field?.collab === 'shared' &&
      !snapshot.tags.has('collaboration') &&
      !snapshot.effects.some((effect) => effect.type === field.effect)
    ) {
      const previousValue = readSharedFieldFromRecords(
        field,
        beforeRecords
      ).value;
      const nextValue = readSharedFieldFromRecords(field, afterRecords).value;

      if (!field.compare(previousValue, nextValue)) {
        snapshot.effects.push(
          createEditorEffect(field.effect, {
            previousValue: isolateReadValue(previousValue),
            value: isolateReadValue(nextValue),
          })
        );
      }
    }
  }
};

export const activateStateField = <TValue>(
  editor: Editor,
  field: EditorStateField<TValue>
) => {
  const snapshot = getTransactionSnapshot(editor);
  const previousState = getDocumentState(editor);
  const previousRecords = getEditorDocumentRecords(editor);
  const wasHydrated = isStateFieldHydrated(editor, field.key);
  const hadStagedShared = snapshot?.stagedSharedFields.has(field.key) ?? false;
  const previousStagedShared = snapshot?.stagedSharedFields.get(field.key);
  const rollback = () => {
    setDocumentState(editor, previousState);
    if (!snapshot) {
      getOwnerStore(editor).records = previousRecords;
    } else if (hadStagedShared && previousStagedShared) {
      snapshot.stagedSharedFields.set(field.key, previousStagedShared);
    } else {
      snapshot.stagedSharedFields.delete(field.key);
    }
    restoreStateFieldHydration(editor, field.key, wasHydrated);
  };

  try {
    if (field.collab === 'shared') {
      const { found } = readSharedFieldFromRecords(field, previousRecords);
      const existingState = getDocumentState(editor);

      if (found) {
        stripDocumentStateKey(editor, field.key);
        markStateFieldHydrated(editor, field.key);
        return rollback;
      }

      if (existingState && Object.hasOwn(existingState, field.key)) {
        const hydratedValue = isStateFieldHydrated(editor, field.key)
          ? (existingState[field.key] as TValue)
          : cloneFrozen(field.deserialize(existingState[field.key]));

        stripDocumentStateKey(editor, field.key);
        markStateFieldHydrated(editor, field.key);

        const initialValue = resolveStateFieldInitial(field) as TValue;

        if (!stateFieldValuesEqual(field, hydratedValue, initialValue)) {
          if (snapshot) {
            stageSharedFieldWrite(editor, snapshot, field, hydratedValue);
          } else {
            getOwnerStore(editor).records = applyV4RegisterSteps(
              getEditorDocumentRecords(editor),
              [
                {
                  after: canonicalRecordJson(field.serialize(hydratedValue)),
                  id: field.key,
                  op: 'set_register',
                  set: V4_REGISTER_SET,
                  writeId: `init:${field.key}`,
                },
              ]
            );
          }
        }

        return rollback;
      }

      markStateFieldHydrated(editor, field.key);
      return rollback;
    }

    const existingState = getDocumentState(editor);

    if (existingState && Object.hasOwn(existingState, field.key)) {
      if (!isStateFieldHydrated(editor, field.key)) {
        if (!field.persist) {
          throw new Error(
            `State field "${field.key}" cannot load persisted metadata without persistence.`
          );
        }

        const decoded = cloneFrozen(
          field.deserialize(existingState[field.key])
        );
        setDocumentState(editor, {
          ...existingState,
          [field.key]: decoded,
        });
        markStateFieldHydrated(editor, field.key);
      }

      return rollback;
    }

    const initial = resolveStateFieldInitial(field);

    if (initial === undefined) {
      markStateFieldHydrated(editor, field.key);
      return rollback;
    }

    setDocumentState(editor, {
      ...existingState,
      [field.key]: cloneFrozen(initial),
    });
    markStateFieldHydrated(editor, field.key);
    return rollback;
  } catch (error) {
    rollback();
    throw error;
  }
};

export const getStateFieldValue = <TValue>(
  editor: Editor,
  field: EditorStateField<TValue>
): TValue => {
  getInstalledStateField(editor, field);

  if (field.collab === 'shared') {
    const staged = getTransactionSnapshot(editor)?.stagedSharedFields.get(
      field.key
    );

    if (staged !== undefined) {
      return isolateReadValue(staged.value) as TValue;
    }

    return readSharedFieldFromRecords(field, getEditorDocumentRecords(editor))
      .value;
  }

  const state = getDocumentState(editor);

  if (state && Object.hasOwn(state, field.key)) {
    return isolateReadValue(state[field.key]) as TValue;
  }

  return resolveStateFieldInitial(field) as TValue;
};

export const setStateFieldValue = <TValue>(
  editor: Editor,
  field: EditorStateField<TValue>,
  value: StateFieldValueInput<TValue>,
  options?: { emitEffect?: boolean }
) => {
  getInstalledStateField(editor, field);

  const previousValue = getStateFieldValue(editor, field);
  const nextValue = resolveStateFieldValue(previousValue, value);

  if (field.compare(previousValue, nextValue)) {
    return;
  }

  const storedValue = cloneFrozen(nextValue);

  if (options?.emitEffect !== false) {
    const snapshot = getTransactionSnapshot(editor);
    const previousEffect = snapshot?.effects.at(-1);

    emitEditorEffectInternal(
      editor,
      field.effect,
      {
        previousValue,
        value: storedValue,
      },
      { fromSetField: true }
    );

    if (snapshot && previousEffect?.type === field.effect) {
      const baseline = (previousEffect.value as StateFieldTransition<TValue>)
        .previousValue;

      snapshot.effects.splice(
        -2,
        2,
        ...(field.compare(baseline, storedValue)
          ? []
          : [
              Object.freeze({
                type: field.effect,
                value: Object.freeze({
                  previousValue: cloneFrozen(baseline),
                  value: cloneFrozen(storedValue),
                }),
              }),
            ])
      );

      if (field.collab !== 'shared') {
        const currentState = getDocumentState(editor);
        const currentHasValue = currentState
          ? Object.hasOwn(currentState, field.key)
          : false;
        const baselineHasValue = snapshot.documentState
          ? Object.hasOwn(snapshot.documentState, field.key)
          : false;

        const current = currentState?.[field.key] as TValue;
        const before = snapshot.documentState?.[field.key] as TValue;

        if (
          currentHasValue === baselineHasValue &&
          (!currentHasValue || stateFieldValuesEqual(field, current, before))
        ) {
          snapshot.dirtyStateKeys.delete(field.key);
        }
      }
    }

    return;
  }

  if (field.collab === 'shared') {
    const snapshot = getTransactionSnapshot(editor);

    if (snapshot) {
      stageSharedFieldWrite(editor, snapshot, field, storedValue);
    }

    return;
  }

  setStateValueByKey(editor, field.key, storedValue, previousValue);
};

export const getOwnStateValue = (
  state: Readonly<Record<string, unknown>> | undefined,
  key: string
) => (state && Object.hasOwn(state, key) ? state[key] : undefined);

export const setStateValueByKey = (
  editor: Editor,
  key: string,
  nextValue: unknown,
  previousValue = getOwnStateValue(getDocumentState(editor), key)
) => {
  const existingState = getDocumentState(editor);
  const hadKey = existingState ? Object.hasOwn(existingState, key) : false;

  if (
    Object.is(previousValue, nextValue) &&
    (nextValue !== undefined || !hadKey)
  ) {
    return;
  }

  const nextState = { ...existingState };

  if (nextValue === undefined) {
    delete nextState[key];
  } else {
    nextState[key] = cloneFrozen(nextValue);
  }

  if (Object.keys(nextState).length === 0) {
    setDocumentState(editor, undefined);
  } else {
    setDocumentState(editor, nextState);
  }

  const snapshot = getTransactionSnapshot(editor);
  if (snapshot) {
    snapshot.dirtyStateKeys.add(key);
  }

  bumpMutationVersion(editor);
  markTransactionChanged(editor);
};

const emitEditorEffectInternal = <TValue>(
  editor: Editor,
  type: EditorEffectType<TValue>,
  value: TValue,
  options?: Readonly<{ fromSetField?: boolean }>
) => {
  const snapshot = getTransactionSnapshot(editor);
  const installed = getPluginRegistry(editor).effectTypes.get(type.key);

  if (!snapshot) {
    throw new Error('Effects can only be emitted during editor.update');
  }

  if (!installed) {
    throw new Error(
      `Editor effect "${type.key}" is not installed. Add it to an plugin's effects.`
    );
  }
  if (installed.type !== type) {
    throw new Error(
      `Editor effect "${type.key}" does not match the installed descriptor from "${installed.pluginName}".`
    );
  }

  const effect = createEditorEffect(type, value);

  snapshot.effects.push(effect);

  for (const field of getStateFieldMap(editor).values()) {
    if (!field.reduce) continue;

    const previous = getStateFieldValue(editor, field);
    const reducerEffect = containsMutableBuiltin(effect.value)
      ? Object.freeze({
          type: effect.type,
          value: isolateReadValue(effect.value),
        })
      : effect;
    const next = field.reduce(previous, reducerEffect);

    if (field.collab === 'shared' && Object.is(effect.type, field.effect)) {
      stageSharedFieldWrite(
        editor,
        snapshot,
        field,
        cloneFrozen(next),
        options?.fromSetField ? undefined : { forceRegisterWrite: true }
      );
      continue;
    }

    setStateFieldValue(editor, field, next, { emitEffect: false });
  }

  markTransactionChanged(editor);
};

/** @internal */
export function emitAnyEditorEffect<TValue>(
  editor: Editor,
  type: EditorEffectType<TValue>,
  value: TValue
) {
  emitEditorEffectInternal(editor, type, value);
}

export const getStateFieldEffectTypes = (
  editor: Editor
): readonly EditorEffectType[] =>
  Object.freeze(
    [...getStateFieldMap(editor).values()].map((field) => field.effect)
  );
