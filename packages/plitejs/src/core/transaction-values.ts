import type {
  Editor,
  EditorCoreStateView,
  EditorEffect,
  EditorEffectHistoryKind,
  EditorEffectHistoryReplayContext,
  EditorEffectHistoryReplayResult,
  EditorEffectType,
  EditorUpdateAnnotation,
  EditorValuePersistence,
  StateFieldHistoryPolicy,
} from '../interfaces/editor';
import type { EditorJsonValue } from '../interfaces/json';
import { type Range, RangeApi } from '../interfaces/range';
import type { DocumentChange } from './change/document-change';
import { cloneFrozen } from './clone';
import {
  getEffectTypeRuntime,
  registerEffectTypeRuntime,
  registerUpdateAnnotationRuntime,
} from './state-handles';
import { normalizeEditorValuePersistence } from './value-codec';

type DefineEffectBaseOptions<
  TValue,
  TEncoded extends EditorJsonValue,
> = Readonly<{
  invert?: (value: TValue) => TValue;
  key: string;
  map?: (value: TValue, changes: DocumentChange) => TValue | undefined;
  persist?: EditorValuePersistence<TValue, TEncoded>;
}>;

type DefineEffectSessionHistory<TValue> = Readonly<{
  replay: (
    editor: Editor,
    value: TValue,
    context: EditorEffectHistoryReplayContext<TValue>
  ) =>
    | EditorEffectHistoryReplayResult<TValue>
    | Promise<EditorEffectHistoryReplayResult<TValue>>;
}>;

type DefineLocalEffectOptions<
  TValue,
  TEncoded extends EditorJsonValue,
> = DefineEffectBaseOptions<TValue, TEncoded> &
  Readonly<{
    history?: DefineEffectSessionHistory<TValue> | StateFieldHistoryPolicy;
  }>;

type DefineSessionEffectOptions<
  TValue,
  TEncoded extends EditorJsonValue,
> = DefineLocalEffectOptions<TValue, TEncoded> &
  Readonly<{ history: DefineEffectSessionHistory<TValue> }>;

type DefineStandardLocalEffectOptions<
  TValue,
  TEncoded extends EditorJsonValue,
> = DefineLocalEffectOptions<TValue, TEncoded> &
  Readonly<{ history?: StateFieldHistoryPolicy }>;

export type DefineEffectOptions<
  TValue,
  TEncoded extends EditorJsonValue = EditorJsonValue,
> = DefineLocalEffectOptions<TValue, TEncoded>;

/** Define a session effect, which History replays through its owner. */
export function defineEffect<
  TValue = null,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(
  options: DefineSessionEffectOptions<TValue, TEncoded>
): EditorEffectType<TValue, 'session'>;
/** Define an effect that rides along with the update that emits it. */
export function defineEffect<
  TValue = null,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(
  options: DefineStandardLocalEffectOptions<TValue, TEncoded>
): EditorEffectType<TValue, StateFieldHistoryPolicy>;
export function defineEffect<
  TValue = null,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(options: DefineEffectOptions<TValue, TEncoded>): EditorEffectType<TValue> {
  const { key } = options;
  const history = options.history ?? 'push';
  const sessionHistory =
    typeof history === 'object' &&
    history !== null &&
    !Array.isArray(history) &&
    Object.keys(history).length === 1 &&
    Object.hasOwn(history, 'replay') &&
    typeof history.replay === 'function';

  if (!key) throw new Error('Editor effect key cannot be empty.');
  if (history !== 'push' && history !== 'skip' && !sessionHistory) {
    throw new Error(`Editor effect "${key}" has an invalid history policy.`);
  }
  const rawCollab = (options as Readonly<{ collab?: unknown }>).collab;

  if (rawCollab !== undefined) {
    throw new Error(
      rawCollab === 'shared'
        ? `Editor effect "${key}" cannot set collab: "shared". Shared state belongs in defineStateField({ collab: "shared" }).`
        : `Editor effect "${key}" does not accept a collab option; effects are always local.`
    );
  }
  if (options.invert !== undefined && typeof options.invert !== 'function') {
    throw new Error(`Editor effect "${key}" invert must be a function.`);
  }
  if (options.map !== undefined && typeof options.map !== 'function') {
    throw new Error(`Editor effect "${key}" map must be a function.`);
  }
  const persistence = options.persist
    ? normalizeEditorValuePersistence(options.persist)
    : undefined;
  const handle = Object.freeze({ key }) as unknown as EditorEffectType<TValue>;

  registerEffectTypeRuntime<TValue, TEncoded>(
    handle,
    Object.freeze({
      history: sessionHistory
        ? Object.freeze({ replay: history.replay })
        : history,
      invert: options.invert ?? ((value) => value),
      key,
      map: options.map ?? ((value) => value),
      ...(persistence ? { persist: persistence } : {}),
    })
  );

  return handle;
}

export const createEditorEffect = <
  TValue,
  THistory extends EditorEffectHistoryKind = EditorEffectHistoryKind,
>(
  type: EditorEffectType<TValue, THistory>,
  value: TValue
): EditorEffect<TValue, THistory> =>
  Object.freeze({
    type,
    value: cloneFrozen(value),
  });

export const mapEffect = <TValue>(
  effect: EditorEffect<TValue>,
  changes: DocumentChange
): EditorEffect<TValue> | undefined => {
  const value = getEffectTypeRuntime(effect.type).map(effect.value, changes);

  return value === undefined
    ? undefined
    : createEditorEffect(effect.type, value);
};

export const invertEffect = <TValue>(
  effect: EditorEffect<TValue>
): EditorEffect<TValue> =>
  createEditorEffect(
    effect.type,
    getEffectTypeRuntime(effect.type).invert(effect.value)
  );

export type DefineUpdateAnnotationOptions<TValue> = Readonly<{
  combine?: (previous: TValue, next: TValue) => TValue;
  key: string;
}>;

export const readLastCommitAnnotation = <TValue>(
  state: EditorCoreStateView,
  annotation: EditorUpdateAnnotation<TValue>,
  selection: Range
) => {
  const commit = state.lastCommit();
  const value = commit?.annotations[annotation.key] as TValue | undefined;

  return value !== undefined &&
    RangeApi.isRange(commit?.selectionAfter) &&
    RangeApi.equals(commit.selectionAfter, selection)
    ? value
    : null;
};

export const defineUpdateAnnotation = <TValue>(
  options: DefineUpdateAnnotationOptions<TValue>
): EditorUpdateAnnotation<TValue> => {
  if (!options.key) throw new Error('Editor annotation key cannot be empty.');

  const handle = Object.freeze({
    key: options.key,
  }) as unknown as EditorUpdateAnnotation<TValue>;

  registerUpdateAnnotationRuntime(
    handle,
    Object.freeze({
      combine: options.combine ?? ((_previous, next) => next),
      key: options.key,
    })
  );

  return handle;
};
