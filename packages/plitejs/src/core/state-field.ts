import type {
  EditorEffect,
  EditorStateField,
  EditorValuePersistence,
  PluginReference,
  StateFieldDescriptor,
  StateFieldHistoryPolicy,
  StateFieldInitial,
  StateFieldTransition,
} from '../interfaces/editor';
import type { EditorJsonValue } from '../interfaces/json';
import { cloneFrozen } from './clone';
import { compilePlugin } from './plugin';
import { markDefinedStateField } from './plugin-registry';
import { defineEffect } from './transaction-values';
import {
  decodeVersionedValue,
  encodeVersionedValue,
  normalizeEditorValuePersistence,
} from './value-codec';

type SerializedStateFieldTransition<TEncoded extends EditorJsonValue> =
  Readonly<{
    previousValue?: TEncoded;
    value?: TEncoded;
  }>;

const decodeTransitionObject = <TValue>(
  key: string,
  value: unknown,
  decodeSide: (encoded: unknown) => TValue
): StateFieldTransition<TValue> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Invalid state field "${key}" transition.`);
  }

  const raw = value as Record<string, unknown>;
  const hasPrevious = Object.hasOwn(raw, 'previousValue');
  const hasNext = Object.hasOwn(raw, 'value');

  for (const prop of Object.keys(raw)) {
    if (prop !== 'previousValue' && prop !== 'value') {
      throw new Error(`Invalid state field "${key}" transition.`);
    }
  }

  return Object.freeze({
    previousValue: (hasPrevious
      ? decodeSide(raw.previousValue)
      : undefined) as TValue,
    value: (hasNext ? decodeSide(raw.value) : undefined) as TValue,
  });
};

/**
 * Creates an editor-scoped state field from a keyed descriptor.
 *
 * State fields register when their plugin is installed and are read through
 * the editor state API.
 */
export function defineStateField<
  TValue,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(
  descriptor: Readonly<{
    collab?: 'local';
    compare?: (left: TValue, right: TValue) => boolean;
    history?: StateFieldHistoryPolicy;
    initial: StateFieldInitial<TValue>;
    key: string;
    persist?: EditorValuePersistence<TValue, TEncoded>;
    reduce?: (value: TValue, effect: EditorEffect) => TValue;
  }>
): EditorStateField<TValue, TEncoded, 'local'>;
export function defineStateField<
  TValue,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(
  descriptor: Readonly<{
    collab: 'shared';
    compare?: (left: TValue, right: TValue) => boolean;
    history?: StateFieldHistoryPolicy;
    initial: StateFieldInitial<TValue>;
    key: string;
    persist: EditorValuePersistence<TValue, TEncoded>;
    reduce?: never;
  }>
): EditorStateField<TValue, TEncoded, 'shared'>;
export function defineStateField<
  TValue,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(
  descriptor: Readonly<{
    collab?: 'local';
    compare?: (left: TValue | undefined, right: TValue | undefined) => boolean;
    history?: StateFieldHistoryPolicy;
    initial?: undefined;
    key: string;
    persist?: EditorValuePersistence<TValue, TEncoded>;
    reduce?: (
      value: TValue | undefined,
      effect: EditorEffect
    ) => TValue | undefined;
  }>
): EditorStateField<TValue | undefined, TEncoded, 'local'>;
export function defineStateField<
  TValue,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(
  descriptor: Readonly<{
    collab: 'shared';
    compare?: (left: TValue | undefined, right: TValue | undefined) => boolean;
    history?: StateFieldHistoryPolicy;
    initial?: undefined;
    key: string;
    persist: EditorValuePersistence<TValue, TEncoded>;
    reduce?: never;
  }>
): EditorStateField<TValue | undefined, TEncoded, 'shared'>;
export function defineStateField<
  TValue,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(
  descriptor: StateFieldDescriptor<TValue, TEncoded>
): EditorStateField<TValue, TEncoded>;
export function defineStateField<
  TValue,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(
  descriptor: StateFieldDescriptor<TValue, TEncoded>
): EditorStateField<TValue, TEncoded> {
  if (!descriptor.key) throw new Error('State field key cannot be empty.');
  if (descriptor.key === '__proto__') {
    throw new Error('State field key cannot be "__proto__".');
  }

  const normalizedPersist = descriptor.persist
    ? normalizeEditorValuePersistence(descriptor.persist)
    : undefined;
  const normalizedDescriptor = Object.freeze({
    ...descriptor,
    compare: descriptor.compare ?? Object.is,
    ...(normalizedPersist ? { persist: normalizedPersist } : {}),
    ...(descriptor.initial !== undefined &&
    typeof descriptor.initial !== 'function'
      ? { initial: cloneFrozen(descriptor.initial) }
      : {}),
  });

  const runtimeDescriptor: Readonly<{
    collab?: string;
    key: string;
    persist?: unknown;
    reduce?: unknown;
  }> = normalizedDescriptor;

  if (runtimeDescriptor.collab === 'shared' && !runtimeDescriptor.persist) {
    throw new Error(
      `Shared state field "${runtimeDescriptor.key}" requires persistence.`
    );
  }
  if (runtimeDescriptor.collab === 'shared' && runtimeDescriptor.reduce) {
    throw new Error(
      `Shared state field "${runtimeDescriptor.key}" cannot define reduce. Set it with tx.setField so every peer receives the value.`
    );
  }

  const isShared = runtimeDescriptor.collab === 'shared';
  const transitionCodec =
    !isShared && normalizedPersist
      ? normalizeEditorValuePersistence<
          StateFieldTransition<TValue>,
          SerializedStateFieldTransition<TEncoded>
        >({
          decode: (value) =>
            decodeTransitionObject<TValue>(
              descriptor.key,
              value,
              normalizedPersist.decode
            ),
          encode: ({ previousValue, value }) => ({
            ...(previousValue !== undefined
              ? {
                  previousValue: normalizedPersist.encode(previousValue),
                }
              : {}),
            ...(value !== undefined
              ? { value: normalizedPersist.encode(value) }
              : {}),
          }),
          ...(normalizedPersist.legacyDecoders
            ? {
                legacyDecoders: Object.fromEntries(
                  Object.entries(normalizedPersist.legacyDecoders).map(
                    ([version, decode]) => [
                      version,
                      (value: unknown) =>
                        decodeTransitionObject<TValue>(
                          descriptor.key,
                          value,
                          decode
                        ),
                    ]
                  )
                ),
              }
            : {}),
          version: normalizedPersist.version,
        })
      : undefined;
  const effect = isShared
    ? undefined
    : defineEffect<StateFieldTransition<TValue>>({
        collab: 'local',
        history: normalizedDescriptor.history,
        invert: ({ previousValue, value }) => ({
          previousValue: value,
          value: previousValue,
        }),
        key: `state:${normalizedDescriptor.key}`,
        ...(transitionCodec ? { persist: transitionCodec } : {}),
      });
  let field!: EditorStateField<TValue, TEncoded>;
  const definition = {
    ...normalizedDescriptor,
    deserialize(value) {
      if (!normalizedPersist) {
        throw new Error(
          `State field "${normalizedDescriptor.key}" does not define persistence.`
        );
      }

      return decodeVersionedValue(
        normalizedPersist,
        value,
        `state field "${normalizedDescriptor.key}"`
      );
    },
    effectTypes: Object.freeze(effect ? [effect] : []),
    ...(effect ? { effect } : {}),
    stateFields: [] as ReadonlyArray<EditorStateField<TValue>>,
    name: `state-field:${normalizedDescriptor.key}`,
    ...(effect
      ? {
          reduce(value: TValue, nextEffect: EditorEffect) {
            if (nextEffect.type === effect) {
              return (nextEffect.value as StateFieldTransition<TValue>).value;
            }

            return normalizedDescriptor.reduce?.(value, nextEffect) ?? value;
          },
        }
      : {}),
    serialize(value) {
      if (!normalizedPersist) {
        throw new Error(
          `State field "${normalizedDescriptor.key}" does not define persistence.`
        );
      }

      return encodeVersionedValue(
        normalizedPersist,
        value,
        `state field "${normalizedDescriptor.key}"`
      );
    },
  } satisfies Omit<EditorStateField<TValue, TEncoded>, keyof PluginReference> &
    Readonly<{ name: string }>;

  field = definition as unknown as EditorStateField<TValue, TEncoded>;
  definition.stateFields = Object.freeze([field]);
  field = compilePlugin(definition) as unknown as EditorStateField<
    TValue,
    TEncoded
  >;
  markDefinedStateField(field);

  return field;
}
