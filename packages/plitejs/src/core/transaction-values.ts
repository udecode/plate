import type {
  EditorCoreStateView,
  EditorEffect,
  EditorEffectHistoryKind,
  EditorEffectHistoryReplayContext,
  EditorEffectHistoryReplayResult,
  EditorEffectType,
  EditorUpdateAnnotation,
  Editor,
  StateFieldHistoryPolicy,
} from '../interfaces/editor';
import type { EditorJsonValue } from '../interfaces/json';
import { type Range, RangeApi } from '../interfaces/range';
import { cloneFrozen } from './clone';
import { normalizeEditorValuePersistence } from './value-codec';

type DefineEffectBaseOptions<
  TValue,
  TEncoded extends EditorJsonValue,
> = Readonly<{
  invert?: (value: TValue) => TValue;
  key: string;
  map?: EditorEffectType<TValue, TEncoded>['map'];
  persist?: EditorEffectType<TValue, TEncoded>['persist'];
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
    collab?: 'local';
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
): EditorEffectType<TValue, TEncoded, 'session'>;
/** Define an effect that rides along with the update that emits it. */
export function defineEffect<
  TValue = null,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(
  options: DefineStandardLocalEffectOptions<TValue, TEncoded>
): EditorEffectType<TValue, TEncoded, StateFieldHistoryPolicy>;
export function defineEffect<
  TValue = null,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(
  options: DefineEffectOptions<TValue, TEncoded>
): EditorEffectType<TValue, TEncoded> {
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
  if (options.collab !== undefined && options.collab !== 'local') {
    throw new Error(
      `Editor effect "${key}" has invalid collaboration policy "${String(options.collab)}". Shared state belongs in defineStateField({ collab: "shared" }).`
    );
  }
  const persistence = options.persist
    ? normalizeEditorValuePersistence(options.persist)
    : undefined;

  return Object.freeze({
    collab: 'local',
    history: sessionHistory
      ? Object.freeze({ replay: history.replay })
      : history,
    invert: options.invert ?? ((value) => value),
    key,
    map: options.map ?? ((value) => value),
    ...(persistence ? { persist: persistence } : {}),
  });
}

export const createEditorEffect = <
  TValue,
  TEncoded extends EditorJsonValue,
  THistory extends EditorEffectHistoryKind = EditorEffectHistoryKind,
>(
  type: EditorEffectType<TValue, TEncoded, THistory>,
  value: TValue
): EditorEffect<TValue, TEncoded, THistory> =>
  Object.freeze({
    type,
    value: cloneFrozen(value),
  });

export const mapEffect = <TValue, TEncoded extends EditorJsonValue>(
  effect: EditorEffect<TValue, TEncoded>,
  changes: Parameters<EditorEffectType<TValue, TEncoded>['map']>[1]
): EditorEffect<TValue, TEncoded> | undefined => {
  const value = effect.type.map(effect.value, changes);

  return value === undefined
    ? undefined
    : createEditorEffect(effect.type, value);
};

export const invertEffect = <TValue, TEncoded extends EditorJsonValue>(
  effect: EditorEffect<TValue, TEncoded>
): EditorEffect<TValue, TEncoded> =>
  createEditorEffect(effect.type, effect.type.invert(effect.value));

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

  return Object.freeze({
    combine: options.combine ?? ((_previous, next) => next),
    key: options.key,
  });
};
