import type {
  EditorEffect,
  EditorStateField,
  EditorValuePersistence,
  StateFieldDescriptor,
  StateFieldHistoryPolicy,
  StateFieldInitial,
  StateFieldTransition,
} from '../interfaces/editor';
import type { EditorJsonValue } from '../interfaces/json';
import { cloneFrozen } from './clone';
import { registerAuthoredPlugin } from './public-plugin';
import { registerStateFieldRuntime } from './state-handles';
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
): EditorStateField<TValue>;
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
): EditorStateField<TValue>;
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
): EditorStateField<TValue | undefined>;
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
): EditorStateField<TValue | undefined>;
export function defineStateField<
  TValue,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(descriptor: StateFieldDescriptor<TValue, TEncoded>): EditorStateField<TValue>;
export function defineStateField<
  TValue,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(
  descriptor: StateFieldDescriptor<TValue, TEncoded>
): EditorStateField<TValue> {
  if (!descriptor.key) throw new Error('State field key cannot be empty.');
  if (descriptor.key === '__proto__') {
    throw new Error('State field key cannot be "__proto__".');
  }

  const normalizedPersist = descriptor.persist
    ? normalizeEditorValuePersistence(descriptor.persist)
    : undefined;
  const normalizedInitial =
    descriptor.initial !== undefined && typeof descriptor.initial !== 'function'
      ? cloneFrozen(descriptor.initial)
      : descriptor.initial;
  const compare = descriptor.compare ?? Object.is;
  const collab = descriptor.collab === 'shared' ? 'shared' : 'local';

  if (collab === 'shared' && !normalizedPersist) {
    throw new Error(
      `Shared state field "${descriptor.key}" requires persistence.`
    );
  }
  if (collab === 'shared' && descriptor.reduce) {
    throw new Error(
      `Shared state field "${descriptor.key}" cannot define reduce. Set it with tx.setField so every peer receives the value.`
    );
  }

  const { key } = descriptor;
  const customReduce = descriptor.reduce;
  const historyPolicy = descriptor.history;
  const isShared = collab === 'shared';
  const transitionCodec =
    !isShared && normalizedPersist
      ? normalizeEditorValuePersistence<
          StateFieldTransition<TValue>,
          SerializedStateFieldTransition<TEncoded>
        >({
          decode: (value) =>
            decodeTransitionObject<TValue>(
              key,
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
                        decodeTransitionObject<TValue>(key, value, decode),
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
        history: historyPolicy,
        invert: ({ previousValue, value }) => ({
          previousValue: value,
          value: previousValue,
        }),
        key: `state:${key}`,
        ...(transitionCodec ? { persist: transitionCodec } : {}),
      });
  const name = `state-field:${key}`;
  const rawHandle = Object.freeze({
    key,
    name,
  });
  const field = rawHandle as unknown as EditorStateField<TValue>;

  registerStateFieldRuntime<TValue, TEncoded>(
    field,
    Object.freeze({
      collab,
      compare,
      deserialize(value: unknown) {
        if (!normalizedPersist) {
          throw new Error(`State field "${key}" does not define persistence.`);
        }

        return decodeVersionedValue(
          normalizedPersist,
          value,
          `state field "${key}"`
        );
      },
      ...(effect ? { effect } : {}),
      ...(historyPolicy !== undefined ? { history: historyPolicy } : {}),
      ...(normalizedInitial !== undefined
        ? { initial: normalizedInitial }
        : {}),
      key,
      name,
      ...(normalizedPersist ? { persist: normalizedPersist } : {}),
      ...(effect
        ? {
            reduce(value: TValue, nextEffect: EditorEffect) {
              if (nextEffect.type === effect) {
                return (nextEffect.value as StateFieldTransition<TValue>).value;
              }

              return customReduce?.(value, nextEffect) ?? value;
            },
          }
        : {}),
      serialize(value: Exclude<TValue, undefined>) {
        if (!normalizedPersist) {
          throw new Error(`State field "${key}" does not define persistence.`);
        }

        return encodeVersionedValue(
          normalizedPersist,
          value,
          `state field "${key}"`
        );
      },
    })
  );

  registerAuthoredPlugin(rawHandle, {
    effectTypes: Object.freeze(effect ? [effect] : []),
    name,
    stateFields: Object.freeze([field]),
  });

  return field;
}
