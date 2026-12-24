import type { Editor } from './editor-types';
import {
  type EditorSurfaceRuntime,
  getSurfaceRuntime,
  writableSurface,
} from './surface-runtime';
import type {
  HistoryEffectRegistration,
  HistoryRecordResult,
  HistoryResult,
} from './types';

const NOOP = () => {};

export const historyBlocked = (
  rt: EditorSurfaceRuntime | undefined
): HistoryResult => ({
  reason: rt?.isDestroyed() ? 'destroyed' : 'read-only',
  status: 'blocked',
});

const writableHistoryPort = (editor: Editor) =>
  writableSurface(editor)?.getHistoryPort() as Record<string, any> | undefined;

export const runHistoryMeta = (
  editor: Editor,
  meta: { merge?: boolean; save?: boolean },
  fn?: () => void
): void => {
  const rt = writableSurface(editor);
  if (!rt) return;
  const ov =
    fn && (meta.merge === false ? rt.withoutMerging : rt.withoutSaving);
  if (ov) {
    ov(fn);
    return;
  }
  rt.historyMetaStack?.push(meta);
  if (fn) {
    try {
      fn();
    } finally {
      rt.historyMetaStack?.pop();
    }
  }
};

/** Clears history stacks on `editor`. */
export const historyClear = (editor: Editor): void => {
  writableHistoryPort(editor)?.clear();
};

/** Records an effect entry into `editor`'s history stack. */
export const historyRecord = (
  editor: Editor,
  effect: unknown,
  payload?: unknown,
  options?: Readonly<Record<string, unknown>>
): HistoryRecordResult =>
  writableHistoryPort(editor)?.record?.(effect, payload, options) ?? {
    status: 'skipped',
  };

/** Registers a history effect handler on `editor`. */
export const historyRegister = <T = any>(
  editor: Editor,
  effect: unknown,
  options: HistoryEffectRegistration<T>
): (() => void) =>
  writableHistoryPort(editor)?.register?.(effect, options) ?? NOOP;

/** Reverts a recorded history entry or target on `editor`. */
export const historyRevert = (
  editor: Editor,
  target: unknown,
  options?: Readonly<Record<string, unknown>>
): HistoryResult => {
  const port = writableHistoryPort(editor);
  return port
    ? (port.revert?.(target, options) ?? { status: 'empty' })
    : historyBlocked(getSurfaceRuntime(editor));
};

/** Runs `fn` without merging commits into the previous history batch. */
export const historyWithoutMerging = (editor: Editor, fn: () => void): void =>
  runHistoryMeta(editor, { merge: false }, fn);

/** Runs `fn` without recording commits into the history stack. */
export const historyWithoutSaving = (editor: Editor, fn: () => void): void =>
  runHistoryMeta(editor, { save: false }, fn);

/** Marks the next commit on `editor` to start a new history batch. */
export const historyNewBatch = (editor: Editor): void =>
  runHistoryMeta(editor, { merge: false });

/** Marks the next commit on `editor` to skip history recording. */
export const historySkip = (editor: Editor): void =>
  runHistoryMeta(editor, { save: false });
