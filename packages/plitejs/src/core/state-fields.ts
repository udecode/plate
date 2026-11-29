import type {
  AnyEditor as Editor,
  EditorStateField,
  StateFieldValueInput,
} from '../interfaces/editor';
import { areLiveValuesEqual, cloneFrozen, isolateReadValue } from './clone';
import { getPluginRegistry } from './plugin-registry';
import { areEditorJsonValuesEqual } from './value-codec';

const HYDRATED_STATE_FIELDS = new WeakMap<Editor, Set<string>>();
const DEFAULT_FIELD_EQUALITY = new WeakMap<
  object,
  (left: unknown, right: unknown) => boolean
>();

export const getStateFieldMap = (editor: Editor) =>
  new Map(
    [...getPluginRegistry(editor).stateFields].map(([key, registration]) => [
      key,
      registration.field,
    ])
  );

/**
 * All descriptors whose identity has belonged to this editor revision.
 *
 * Inactive descriptors remain serialization authorities for their stored
 * values, without becoming readable or participating in effects.
 */
export const getStateFieldIdentityMap = (editor: Editor) =>
  new Map(getPluginRegistry(editor).stateFieldIdentities);

export const getInstalledStateField = <TValue>(
  editor: Editor,
  field: EditorStateField<TValue>
): EditorStateField<TValue> => {
  const installed = getPluginRegistry(editor).stateFields.get(field.key);

  if (!installed) {
    throw new Error(`State field "${field.key}" is not installed.`);
  }
  if (installed.field !== field) {
    throw new Error(
      `State field "${field.key}" does not match the installed stable descriptor.`
    );
  }

  return field;
};

export const initializeStateFieldMap = (editor: Editor) => {
  HYDRATED_STATE_FIELDS.set(editor, new Set());
};

export const isStateFieldHydrated = (editor: Editor, key: string) =>
  HYDRATED_STATE_FIELDS.get(editor)?.has(key) ?? false;

export const markStateFieldHydrated = (editor: Editor, key: string) => {
  const hydrated = HYDRATED_STATE_FIELDS.get(editor) ?? new Set<string>();

  hydrated.add(key);
  HYDRATED_STATE_FIELDS.set(editor, hydrated);
};

export const restoreStateFieldHydration = (
  editor: Editor,
  key: string,
  hydrated: boolean
) => {
  const fields = HYDRATED_STATE_FIELDS.get(editor) ?? new Set<string>();

  if (hydrated) fields.add(key);
  else fields.delete(key);
  HYDRATED_STATE_FIELDS.set(editor, fields);
};

export const resolveStateFieldInitial = <TValue>(
  field: EditorStateField<TValue>
): TValue | undefined => {
  if (field.initial === undefined) return undefined;

  return typeof field.initial === 'function'
    ? cloneFrozen((field.initial as () => TValue)())
    : isolateReadValue(field.initial);
};

export const resolveStateFieldValue = <TValue>(
  previous: TValue,
  value: StateFieldValueInput<TValue>
): TValue =>
  typeof value === 'function'
    ? (value as (previous: TValue) => TValue)(previous)
    : value;

/**
 * Default selector equality for `useStateFieldValue` in `plitejs/react` and
 * `platejs/react`. Respects custom `field.compare` verbatim; when `compare` is
 * default `Object.is`, compares serialized JSON (if persisted) or cloned
 * mutable built-in structure so React selectors stay stable across read clones.
 *
 * @internal
 */
export const getStateFieldEqualityFn = <TValue>(
  field: EditorStateField<TValue>
): ((left: TValue, right: TValue) => boolean) => {
  if (field.compare !== Object.is) {
    return field.compare;
  }

  const cached = DEFAULT_FIELD_EQUALITY.get(field);

  if (cached) return cached;

  const equality = (left: unknown, right: unknown): boolean => {
    if (Object.is(left, right)) return true;
    if (left === undefined || right === undefined) return false;
    if (field.persist) {
      return areEditorJsonValuesEqual(
        field.serialize(left as TValue),
        field.serialize(right as TValue)
      );
    }

    return areLiveValuesEqual(left, right);
  };

  DEFAULT_FIELD_EQUALITY.set(field, equality);

  return equality;
};
