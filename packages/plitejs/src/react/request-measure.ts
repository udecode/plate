import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { readMountedRootViewEditors } from '../core/root-target';
import {
  EDITOR_TO_ELEMENT,
  getEditorDOMHostScrollElement,
  scheduleEditorDOMPhase,
} from '../dom/internal';
import type { AnyEditor as Editor } from '../interfaces/editor';
import { findScrollableAncestor } from './scroll-root';

/** Live DOM handles exposed to batched `requestMeasure` callbacks. */
export type MeasureView<TEditor extends Editor = Editor> = Readonly<{
  editable: HTMLElement | null;
  editor: TEditor;
  scrollElement: HTMLElement | null;
}>;

/**
 * Paired DOM read/write request executed inside one editor animation frame:
 * every queued `read` runs in `'dom-read'` before any queued `write` runs in
 * `'dom-write'`.
 */
export type MeasureRequest<T, TEditor extends Editor = Editor> = Readonly<{
  key?: object | string;
  read: (view: MeasureView<TEditor>) => T;
  write?: (measure: T, view: MeasureView<TEditor>) => void;
}>;

type PendingMeasureEntry = {
  cancelled: boolean;
  key: object | string | symbol;
  read: (view: MeasureView) => unknown;
  write?: (measure: unknown, view: MeasureView) => void;
};

type CompletedMeasureEntry = {
  entry: PendingMeasureEntry;
  result: unknown;
};

type EditorMeasureQueue = {
  armed: boolean;
  cancelRead: (() => void) | null;
  cancelWrite: (() => void) | null;
  completed: CompletedMeasureEntry[];
  draining: boolean;
  nextFrame: Map<object | string | symbol, PendingMeasureEntry>;
  pending: Map<object | string | symbol, PendingMeasureEntry>;
  readDoneForCurrentBatch: boolean;
};

const READ_PHASE_KEY = 'editor:request-measure:read';
const WRITE_PHASE_KEY = 'editor:request-measure:write';

const QUEUES_BY_EDITOR = new WeakMap<Editor, EditorMeasureQueue>();

const getOrCreateQueue = (editor: Editor): EditorMeasureQueue => {
  let queue = QUEUES_BY_EDITOR.get(editor);

  if (!queue) {
    queue = {
      armed: false,
      cancelRead: null,
      cancelWrite: null,
      completed: [],
      draining: false,
      nextFrame: new Map(),
      pending: new Map(),
      readDoneForCurrentBatch: false,
    };
    QUEUES_BY_EDITOR.set(editor, queue);
  }

  return queue;
};

const resolveEditableElement = (editor: Editor): HTMLElement | null => {
  const direct = EDITOR_TO_ELEMENT.get(editor);

  if (direct?.isConnected) return direct;

  const owner = getEditorRuntimeOwner(editor);

  for (const candidate of readMountedRootViewEditors(owner)) {
    const el = EDITOR_TO_ELEMENT.get(candidate);

    if (el?.isConnected) return el;
  }

  return direct ?? null;
};

const buildMeasureView = <TEditor extends Editor>(
  editor: TEditor
): MeasureView<TEditor> => {
  const editable = resolveEditableElement(editor);
  const hostScroll = getEditorDOMHostScrollElement(editor);
  const scrollElement =
    hostScroll ?? (editable ? findScrollableAncestor(editable) : null);

  return {
    editable,
    editor,
    scrollElement,
  };
};

const promoteNextFrameIfNeeded = (
  editor: Editor,
  queue: EditorMeasureQueue
) => {
  if (queue.nextFrame.size === 0) return;

  for (const [key, entry] of queue.nextFrame) {
    if (!entry.cancelled) {
      queue.pending.set(key, entry);
    }
  }
  queue.nextFrame.clear();
  if (queue.pending.size > 0) {
    armQueue(editor, queue);
  }
};

const drainReadPhase = (editor: Editor, queue: EditorMeasureQueue) => {
  if (queue.pending.size === 0) {
    queue.readDoneForCurrentBatch = true;
    return;
  }

  const batch = Array.from(queue.pending.values());

  queue.pending.clear();
  queue.completed = [];
  queue.draining = true;

  const view = buildMeasureView(editor);
  let firstError: unknown;
  let hasError = false;

  try {
    for (const entry of batch) {
      if (entry.cancelled) continue;
      try {
        const result = entry.read(view);

        if (!entry.cancelled && entry.write) {
          queue.completed.push({ entry, result });
        }
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
      }
    }
  } finally {
    queue.draining = false;
    queue.readDoneForCurrentBatch = true;
  }

  if (hasError) {
    throw firstError;
  }
};

const drainWritePhase = (editor: Editor, queue: EditorMeasureQueue) => {
  const writes = queue.completed;

  queue.completed = [];
  queue.armed = false;
  queue.cancelRead = null;
  queue.cancelWrite = null;
  queue.readDoneForCurrentBatch = false;

  const view = buildMeasureView(editor);
  let firstError: unknown;
  let hasError = false;

  queue.draining = true;
  try {
    for (const item of writes) {
      if (item.entry.cancelled) continue;
      try {
        item.entry.write?.(item.result, view);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
      }
    }
  } finally {
    queue.draining = false;
    promoteNextFrameIfNeeded(editor, queue);
  }

  if (hasError) {
    throw firstError;
  }
};

const armQueue = (editor: Editor, queue: EditorMeasureQueue) => {
  if (queue.armed) return;
  queue.armed = true;
  queue.readDoneForCurrentBatch = false;

  queue.cancelRead = scheduleEditorDOMPhase(
    editor,
    'dom-read',
    'requestMeasure:read',
    () => {
      drainReadPhase(editor, queue);
    },
    { key: READ_PHASE_KEY, timing: 'animation-frame' }
  );

  queue.cancelWrite = scheduleEditorDOMPhase(
    editor,
    'dom-write',
    'requestMeasure:write',
    () => {
      if (!queue.readDoneForCurrentBatch && queue.pending.size > 0) {
        drainReadPhase(editor, queue);
      }
      drainWritePhase(editor, queue);
    },
    { key: WRITE_PHASE_KEY, timing: 'animation-frame' }
  );
};

/**
 * Schedule a paired DOM read/write pass on the editor's single-frame DOM phase
 * scheduler. All queued `read` callbacks run together in `'dom-read'` before
 * any `write` callback runs in `'dom-write'`. Requests sharing `key` coalesce
 * within the same frame; requests added while a batch is draining defer cleanly
 * to the next frame.
 */
export function requestMeasure<T, TEditor extends Editor = Editor>(
  editor: TEditor,
  request: MeasureRequest<T, TEditor>
): () => void {
  const queue = getOrCreateQueue(editor);
  const key: object | string | symbol =
    request.key === undefined ? Symbol('measure') : request.key;
  const entry: PendingMeasureEntry = {
    cancelled: false,
    key,
    read: request.read as (view: MeasureView) => unknown,
    write: request.write as
      | ((measure: unknown, view: MeasureView) => void)
      | undefined,
  };

  const targetMap =
    queue.draining || queue.readDoneForCurrentBatch
      ? queue.nextFrame
      : queue.pending;
  const previous = targetMap.get(key);

  if (previous) {
    previous.cancelled = true;
  }
  targetMap.set(key, entry);

  if (!queue.draining && !queue.readDoneForCurrentBatch) {
    armQueue(editor, queue);
  }

  return () => {
    entry.cancelled = true;
    if (queue.pending.get(key) === entry) {
      queue.pending.delete(key);
    }
    if (queue.nextFrame.get(key) === entry) {
      queue.nextFrame.delete(key);
    }
  };
}

/**
 * Internal synchronous drain for this editor's measure queue only (never forces
 * unrelated `DOMPhaseScheduler` timeout or focus tasks).
 */
export function flushMeasure(editor: Editor): void {
  const queue = QUEUES_BY_EDITOR.get(editor);

  if (!queue || queue.draining) return;
  if (
    queue.pending.size === 0 &&
    queue.completed.length === 0 &&
    queue.nextFrame.size === 0
  ) {
    return;
  }

  queue.cancelRead?.();
  queue.cancelWrite?.();
  queue.cancelRead = null;
  queue.cancelWrite = null;
  queue.armed = false;

  if (!queue.readDoneForCurrentBatch && queue.pending.size > 0) {
    drainReadPhase(editor, queue);
  }
  drainWritePhase(editor, queue);
}
