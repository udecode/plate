import type {
  Editor,
  EditorEffect,
  EditorEffectHistoryKind,
  EditorEffectHistoryReplayContext,
  EditorEffectHistoryReplayResult,
  EditorEffectType,
  EditorStateField,
  EditorUpdateAnnotation,
  EditorValuePersistence,
  SerializedEditorValue,
  StateFieldHistoryPolicy,
  StateFieldInitial,
  StateFieldTransition,
} from '../interfaces/editor';
import type { EditorJsonValue } from '../interfaces/json';
import type { DocumentChange } from './change/document-change';

export type EffectSessionHistoryRuntime<TValue = unknown> = Readonly<{
  replay: (
    editor: Editor,
    value: TValue,
    context: EditorEffectHistoryReplayContext<TValue>
  ) =>
    | EditorEffectHistoryReplayResult<TValue>
    | Promise<EditorEffectHistoryReplayResult<TValue>>;
}>;

export type EffectTypeRuntime<
  TValue = unknown,
  TEncoded extends EditorJsonValue = EditorJsonValue,
> = Readonly<{
  history: EffectSessionHistoryRuntime<TValue> | StateFieldHistoryPolicy;
  invert: (value: TValue) => TValue;
  key: string;
  map: (value: TValue, changes: DocumentChange) => TValue | undefined;
  persist?: EditorValuePersistence<TValue, TEncoded>;
}>;

export type StateFieldRuntime<
  TValue = unknown,
  TEncoded extends EditorJsonValue = EditorJsonValue,
> = Readonly<{
  collab: 'local' | 'shared';
  compare: (left: TValue, right: TValue) => boolean;
  deserialize: (value: unknown) => TValue;
  effect?: EditorEffectType<
    StateFieldTransition<TValue>,
    StateFieldHistoryPolicy
  >;
  history?: StateFieldHistoryPolicy;
  initial?: StateFieldInitial<TValue>;
  key: string;
  name: string;
  persist?:
    | EditorValuePersistence<Exclude<TValue, undefined>, TEncoded>
    | EditorValuePersistence<TValue, TEncoded>;
  reduce?: (value: TValue, effect: EditorEffect) => TValue;
  serialize: (
    value: Exclude<TValue, undefined>
  ) => SerializedEditorValue<TEncoded>;
}>;

export type UpdateAnnotationRuntime<TValue = unknown> = Readonly<{
  combine: (previous: TValue, next: TValue) => TValue;
  key: string;
}>;

const STATE_FIELD_RUNTIMES = new WeakMap<
  EditorStateField<any>,
  StateFieldRuntime<any, any>
>();
const DEFINED_STATE_FIELD_EFFECTS = new WeakSet<EditorEffectType>();
const EFFECT_TYPE_RUNTIMES = new WeakMap<
  EditorEffectType<any, any>,
  EffectTypeRuntime<any, any>
>();
const UPDATE_ANNOTATION_RUNTIMES = new WeakMap<
  EditorUpdateAnnotation<any>,
  UpdateAnnotationRuntime<any>
>();

export const registerStateFieldRuntime = <
  TValue,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(
  field: EditorStateField<TValue>,
  runtime: StateFieldRuntime<TValue, TEncoded>
) => {
  STATE_FIELD_RUNTIMES.set(field, runtime);
  if (runtime.effect) {
    DEFINED_STATE_FIELD_EFFECTS.add(runtime.effect);
  }
};

const readHandleKey = (handle: unknown): string =>
  typeof handle === 'object' &&
  handle !== null &&
  typeof (handle as { key?: unknown }).key === 'string'
    ? (handle as { key: string }).key
    : '';

export const peekStateFieldRuntime = <TValue>(
  field: EditorStateField<TValue>
): StateFieldRuntime<TValue> | undefined =>
  typeof field === 'object' && field !== null
    ? STATE_FIELD_RUNTIMES.get(field)
    : undefined;

export const getStateFieldRuntime = <TValue>(
  field: EditorStateField<TValue>
): StateFieldRuntime<TValue> => {
  const runtime = peekStateFieldRuntime(field);

  if (!runtime) {
    throw new Error(
      `State field "${readHandleKey(field)}" must be created with defineStateField().`
    );
  }

  return runtime;
};

export const isDefinedStateField = (
  value: unknown
): value is EditorStateField<any> =>
  typeof value === 'object' &&
  value !== null &&
  STATE_FIELD_RUNTIMES.has(value as EditorStateField<any>);

export const isStateFieldEffect = (type: EditorEffectType) =>
  DEFINED_STATE_FIELD_EFFECTS.has(type);

/** @internal */
export const isPersistedEffect = (type: EditorEffectType) =>
  Boolean(peekEffectTypeRuntime(type)?.persist);

export const registerEffectTypeRuntime = <
  TValue,
  TEncoded extends EditorJsonValue = EditorJsonValue,
  THistory extends EditorEffectHistoryKind = EditorEffectHistoryKind,
>(
  type: EditorEffectType<TValue, THistory>,
  runtime: EffectTypeRuntime<TValue, TEncoded>
) => {
  EFFECT_TYPE_RUNTIMES.set(type, runtime);
};

export const isDefinedEffectType = (
  value: unknown
): value is EditorEffectType =>
  typeof value === 'object' &&
  value !== null &&
  EFFECT_TYPE_RUNTIMES.has(value as EditorEffectType);

export const peekEffectTypeRuntime = <
  TValue,
  THistory extends EditorEffectHistoryKind = EditorEffectHistoryKind,
>(
  type: EditorEffectType<TValue, THistory>
): EffectTypeRuntime<TValue> | undefined =>
  typeof type === 'object' && type !== null
    ? EFFECT_TYPE_RUNTIMES.get(type)
    : undefined;

export const getEffectTypeRuntime = <
  TValue,
  THistory extends EditorEffectHistoryKind = EditorEffectHistoryKind,
>(
  type: EditorEffectType<TValue, THistory>
): EffectTypeRuntime<TValue> => {
  const runtime = peekEffectTypeRuntime(type);

  if (!runtime) {
    throw new Error(
      `Editor effect "${readHandleKey(type)}" must be created with defineEffect().`
    );
  }

  return runtime;
};

export const registerUpdateAnnotationRuntime = <TValue>(
  annotation: EditorUpdateAnnotation<TValue>,
  runtime: UpdateAnnotationRuntime<TValue>
) => {
  UPDATE_ANNOTATION_RUNTIMES.set(annotation, runtime);
};

export const peekUpdateAnnotationRuntime = <TValue>(
  annotation: EditorUpdateAnnotation<TValue>
): UpdateAnnotationRuntime<TValue> | undefined =>
  typeof annotation === 'object' && annotation !== null
    ? UPDATE_ANNOTATION_RUNTIMES.get(annotation)
    : undefined;

export const getUpdateAnnotationRuntime = <TValue>(
  annotation: EditorUpdateAnnotation<TValue>
): UpdateAnnotationRuntime<TValue> => {
  const runtime = peekUpdateAnnotationRuntime(annotation);

  if (!runtime) {
    throw new Error(
      `Editor update annotation "${readHandleKey(annotation)}" must be created with defineUpdateAnnotation().`
    );
  }

  return runtime;
};
