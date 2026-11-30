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
import { V4_REGISTER_SET } from './change/v4/types';
import { cloneFrozen, containsMutableBuiltin, isolateReadValue } from './clone';
import {
  type ApplyDocumentChangeOptions,
  buildStagedSharedFieldSteps,
  bumpMutationVersion,
  getDocumentState,
  getEditorDocumentRecords,
  getOwnerStore,
  getTransactionSnapshot,
  markTransactionChanged,
  peekOwnerStore,
  setDocumentState,
  stateFieldValuesEqual,
  type TransactionSnapshot,
} from './owner-store';
import { getCompiledEditorSchema, getPluginRegistry } from './plugin-registry';
import {
  canonicalRecordJson,
  EMPTY_RECORD_STORE,
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  recordSetIds,
  type RecordStore,
} from './record-store';
import { isBoundToSharedRoom } from './shared-room';
import {
  getInstalledStateField,
  getStateFieldMap,
  isStateFieldHydrated,
  markStateFieldHydrated,
  resolveStateFieldInitial,
  resolveStateFieldValue,
  restoreStateFieldHydration,
} from './state-fields';
import { getStateFieldRuntime } from './state-handles';
import { getStateFieldRuntimeHost } from './state-hosts';
import { createEditorEffect } from './transaction-values';
import { areEditorJsonValuesEqual } from './value-codec';

export type StateFieldRuntimeHost = Readonly<{
  applyTransactionSpecDocumentChangeStep: (
    editor: Editor,
    step: DocumentChangeStep,
    options?: ApplyDocumentChangeOptions
  ) => void;
}>;

const SHARED_FIELD_DECODE_CACHE = new WeakMap<
  object,
  WeakMap<object, Readonly<{ found: boolean; hasRaw: boolean; value: unknown }>>
>();

export const readSharedFieldFromRecords = <TValue>(
  field: EditorStateField<TValue>,
  records: RecordStore
): Readonly<{ found: boolean; hasRaw: boolean; value: TValue }> => {
  const version = getRecordSetVersion(records, V4_REGISTER_SET);

  if (version === null) {
    return {
      found: false,
      hasRaw: false,
      value: resolveStateFieldInitial(field) as TValue,
    };
  }

  let perVersion = SHARED_FIELD_DECODE_CACHE.get(version);

  if (!perVersion) {
    perVersion = new WeakMap();
    SHARED_FIELD_DECODE_CACHE.set(version, perVersion);
  }

  const cached = perVersion.get(field);

  if (cached) {
    return cached.found
      ? {
          found: true,
          hasRaw: true,
          value: isolateReadValue(cached.value) as TValue,
        }
      : {
          found: false,
          hasRaw: cached.hasRaw,
          value: resolveStateFieldInitial(field) as TValue,
        };
  }

  const entry = readRecord(version, field.key);

  if (
    isRecord(entry) &&
    typeof entry.encoded === 'string' &&
    typeof entry.writeId === 'string'
  ) {
    const rawDecoded = getStateFieldRuntime(field).deserialize(
      JSON.parse(entry.encoded)
    );

    if (rawDecoded !== undefined) {
      const decoded = cloneFrozen(rawDecoded);

      perVersion.set(
        field,
        Object.freeze({ found: true, hasRaw: true, value: decoded })
      );

      return {
        found: true,
        hasRaw: true,
        value: isolateReadValue(decoded),
      };
    }

    perVersion.set(
      field,
      Object.freeze({ found: false, hasRaw: true, value: undefined })
    );

    return {
      found: false,
      hasRaw: true,
      value: resolveStateFieldInitial(field) as TValue,
    };
  }

  perVersion.set(
    field,
    Object.freeze({ found: false, hasRaw: false, value: undefined })
  );

  return {
    found: false,
    hasRaw: false,
    value: resolveStateFieldInitial(field) as TValue,
  };
};

/** @internal */
export const readStateFieldFromDocumentValue = <TValue>(
  editor: Editor,
  field: EditorStateField<TValue>,
  document: EditorDocumentValue
): TValue => {
  getInstalledStateField(editor, field);
  const runtime = getStateFieldRuntime(field);

  if (runtime.collab === 'shared') {
    const fromRecords = readSharedFieldFromRecords(
      field,
      getValueRecords(document)
    );

    if (fromRecords.found || fromRecords.hasRaw) return fromRecords.value;
    if (document.meta && Object.hasOwn(document.meta, field.key)) {
      const decoded = runtime.deserialize(document.meta[field.key]);

      if (decoded !== undefined) {
        return isolateReadValue(cloneFrozen(decoded));
      }
    }

    return fromRecords.value;
  }

  if (document.meta && Object.hasOwn(document.meta, field.key)) {
    if (!runtime.persist) {
      throw new Error(
        `State field "${field.key}" cannot load persisted metadata without persistence.`
      );
    }

    const decoded = runtime.deserialize(document.meta[field.key]);

    if (decoded !== undefined) {
      return isolateReadValue(cloneFrozen(decoded));
    }
  }

  return resolveStateFieldInitial(field) as TValue;
};

const stripDocumentStateKey = (editor: Editor, key: string): boolean => {
  const existingState = getDocumentState(editor);

  if (!existingState || !Object.hasOwn(existingState, key)) return false;

  const nextState = { ...existingState };

  delete nextState[key];
  setDocumentState(
    editor,
    Object.keys(nextState).length === 0 ? undefined : nextState
  );

  return true;
};

const readVisibleSharedFieldValue = <TValue>(
  editor: Editor,
  field: EditorStateField<TValue>
): TValue => {
  const contexts = peekOwnerStore(editor)?.draft.specContexts;

  if (contexts) {
    for (let i = contexts.length - 1; i >= 0; i -= 1) {
      const staged = contexts[i]?.snapshot.stagedSharedFields.get(field.key);

      if (staged !== undefined && staged.rawEncoded === undefined) {
        return isolateReadValue(staged.value) as TValue;
      }
    }
  }

  const topContext = contexts?.at(-1);
  const records = topContext
    ? getValueRecords(topContext.snapshot.builder.value)
    : (peekOwnerStore(editor)?.records ?? EMPTY_RECORD_STORE);

  return readSharedFieldFromRecords(field, records).value;
};

export const stageSharedFieldWrite = <TValue>(
  editor: Editor,
  snapshot: TransactionSnapshot,
  field: EditorStateField<TValue>,
  storedValue: TValue,
  options?: Readonly<{
    clearRegister?: boolean;
    replaceFromAbsent?: boolean;
    sourceWriteId?: string;
  }>
) => {
  const runtime = getStateFieldRuntime(field);
  const existing = snapshot.stagedSharedFields.get(field.key);
  const baselineValue = existing
    ? existing.baselineValue
    : readVisibleSharedFieldValue(editor, field);

  snapshot.stagedSharedFields.set(field.key, {
    baselineValue,
    ...(options?.clearRegister ? { clearRegister: true } : {}),
    compare: (left, right) => runtime.compare(left as TValue, right as TValue),
    key: field.key,
    ...(options?.replaceFromAbsent ? { replaceFromAbsent: true } : {}),
    serialize: (value) =>
      runtime.serialize(value as Exclude<TValue, undefined>),
    ...(options?.sourceWriteId !== undefined
      ? { sourceWriteId: options.sourceWriteId }
      : {}),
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

    const steps = buildStagedSharedFieldSteps(
      entries,
      (entry) =>
        entry.sourceWriteId !== undefined &&
        !isBoundToSharedRoom(editor) &&
        (snapshot.tags.has('history-restore') ||
          entry.replaceFromAbsent === true)
          ? entry.sourceWriteId
          : getCompiledEditorSchema(editor).elementIdMint.next(),
      (entry) => {
        snapshot.dirtyStateKeys.delete(entry.key);
      }
    );

    if (steps.length > 0) {
      getStateFieldRuntimeHost().applyTransactionSpecDocumentChangeStep(
        editor,
        snapshot.builder.applyRecordChange(createRegisterDocumentChange(steps)),
        {
          ...(options?.notifyTransactionListeners === false
            ? { notifyTransactionListeners: false }
            : {}),
          reconcilingSharedFields: true,
        }
      );
    }
  }
};

export const syncDirtySharedStateKeys = (
  snapshot: TransactionSnapshot,
  beforeRecords: RecordStore,
  afterRecords: RecordStore
) => {
  const beforeVer = getRecordSetVersion(beforeRecords, V4_REGISTER_SET);
  const afterVer = getRecordSetVersion(afterRecords, V4_REGISTER_SET);

  if (beforeVer === afterVer) return;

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
  const wasDirtyBefore = snapshot?.dirtyStateKeys.has(field.key) ?? false;
  const hadStagedShared = snapshot?.stagedSharedFields.has(field.key) ?? false;
  const previousStagedShared = snapshot?.stagedSharedFields.get(field.key);
  const rollback = () => {
    setDocumentState(editor, previousState);
    if (!snapshot) {
      getOwnerStore(editor).records = previousRecords;
    } else {
      if (hadStagedShared && previousStagedShared) {
        snapshot.stagedSharedFields.set(field.key, previousStagedShared);
      } else {
        snapshot.stagedSharedFields.delete(field.key);
      }
      if (!wasDirtyBefore) {
        snapshot.dirtyStateKeys.delete(field.key);
      }
    }
    restoreStateFieldHydration(editor, field.key, wasHydrated);
  };

  try {
    const runtime = getStateFieldRuntime(field);

    if (runtime.collab === 'shared') {
      const { found, hasRaw } = readSharedFieldFromRecords(
        field,
        previousRecords
      );
      const existingState = getDocumentState(editor);

      if (found || hasRaw) {
        if (stripDocumentStateKey(editor, field.key) && snapshot) {
          snapshot.dirtyStateKeys.add(field.key);
        }
        if (!found && hasRaw) {
          if (snapshot) {
            stageSharedFieldWrite(
              editor,
              snapshot,
              field,
              resolveStateFieldInitial(field) as TValue,
              { clearRegister: true }
            );
          } else {
            getOwnerStore(editor).records = applyV4RegisterSteps(
              getEditorDocumentRecords(editor),
              [
                {
                  after: null,
                  id: field.key,
                  op: 'set_register',
                  set: V4_REGISTER_SET,
                  writeId: `init:${field.key}`,
                },
              ]
            );
          }
        }
        markStateFieldHydrated(editor, field.key);
        return rollback;
      }

      if (existingState && Object.hasOwn(existingState, field.key)) {
        const hydratedValue = isStateFieldHydrated(editor, field.key)
          ? (existingState[field.key] as TValue)
          : cloneFrozen(runtime.deserialize(existingState[field.key]));

        const stripped = stripDocumentStateKey(editor, field.key);
        markStateFieldHydrated(editor, field.key);

        const initialValue = resolveStateFieldInitial(field) as TValue;

        if (
          hydratedValue !== undefined &&
          !stateFieldValuesEqual(field, hydratedValue, initialValue)
        ) {
          if (snapshot) {
            stageSharedFieldWrite(editor, snapshot, field, hydratedValue);
          } else {
            getOwnerStore(editor).records = applyV4RegisterSteps(
              getEditorDocumentRecords(editor),
              [
                {
                  after: canonicalRecordJson(
                    runtime.serialize(
                      hydratedValue as Exclude<TValue, undefined>
                    )
                  ),
                  id: field.key,
                  op: 'set_register',
                  set: V4_REGISTER_SET,
                  writeId: `init:${field.key}`,
                },
              ]
            );
          }
        } else if (stripped && snapshot) {
          snapshot.dirtyStateKeys.add(field.key);
        }

        return rollback;
      }

      markStateFieldHydrated(editor, field.key);
      return rollback;
    }

    const existingState = getDocumentState(editor);

    if (existingState && Object.hasOwn(existingState, field.key)) {
      if (!isStateFieldHydrated(editor, field.key)) {
        if (!runtime.persist) {
          throw new Error(
            `State field "${field.key}" cannot load persisted metadata without persistence.`
          );
        }

        const rawBefore = existingState[field.key];
        const decoded = cloneFrozen(runtime.deserialize(rawBefore));

        if (decoded === undefined) {
          const initial = resolveStateFieldInitial(field);

          if (initial === undefined) {
            stripDocumentStateKey(editor, field.key);
          } else {
            setDocumentState(editor, {
              ...existingState,
              [field.key]: cloneFrozen(initial),
            });
          }
          markStateFieldHydrated(editor, field.key);
          if (snapshot) {
            snapshot.dirtyStateKeys.add(field.key);
          }
        } else {
          setDocumentState(editor, {
            ...existingState,
            [field.key]: decoded,
          });
          markStateFieldHydrated(editor, field.key);
          if (
            snapshot &&
            !areEditorJsonValuesEqual(
              rawBefore,
              runtime.serialize(decoded as Exclude<TValue, undefined>)
            )
          ) {
            snapshot.dirtyStateKeys.add(field.key);
          }
        }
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
    if (snapshot && runtime.persist) {
      snapshot.dirtyStateKeys.add(field.key);
    }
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

  if (getStateFieldRuntime(field).collab === 'shared') {
    return readVisibleSharedFieldValue(editor, field);
  }

  const state = getDocumentState(editor);

  if (
    state &&
    Object.hasOwn(state, field.key) &&
    state[field.key] !== undefined
  ) {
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
  const runtime = getStateFieldRuntime(field);

  const previousValue = getStateFieldValue(editor, field);
  const nextValue = resolveStateFieldValue(previousValue, value);

  if (runtime.compare(previousValue, nextValue)) {
    return;
  }

  const storedValue = cloneFrozen(nextValue);

  if (runtime.collab === 'shared') {
    const snapshot = getTransactionSnapshot(editor);

    if (!snapshot) {
      throw new Error('State fields can only be updated during editor.update');
    }

    stageSharedFieldWrite(editor, snapshot, field, storedValue);
    return;
  }

  if (options?.emitEffect !== false && runtime.effect) {
    const snapshot = getTransactionSnapshot(editor);
    const previousEffect = snapshot?.effects.at(-1);

    emitEditorEffectInternal(editor, runtime.effect, {
      previousValue,
      value: storedValue,
    });

    if (snapshot && previousEffect?.type === runtime.effect) {
      const baseline = (previousEffect.value as StateFieldTransition<TValue>)
        .previousValue;

      snapshot.effects.splice(
        -2,
        2,
        ...(runtime.compare(baseline, storedValue)
          ? []
          : [
              Object.freeze({
                type: runtime.effect,
                value: Object.freeze({
                  previousValue: cloneFrozen(baseline),
                  value: cloneFrozen(storedValue),
                }),
              }),
            ])
      );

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
  value: TValue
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
    const runtime = getStateFieldRuntime(field);

    if (runtime.collab === 'shared' || !runtime.reduce) continue;

    const previous = getStateFieldValue(editor, field);
    const reducerEffect = containsMutableBuiltin(effect.value)
      ? Object.freeze({
          type: effect.type,
          value: isolateReadValue(effect.value),
        })
      : effect;
    const next = runtime.reduce(previous, reducerEffect);

    if (Object.is(next, previous)) continue;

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
    [...getStateFieldMap(editor).values()].flatMap((field) => {
      const { effect } = getStateFieldRuntime(field);

      return effect ? [effect] : [];
    })
  );
