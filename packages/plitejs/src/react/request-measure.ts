import { readShownPreview } from '../core/authored-runtime';
import {
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
} from '../core/editor-runtime';
import { isEditorLensView } from '../core/lens-host';
import { getOwnerStore } from '../core/owner-store';
import { readMountedRootViewEditors } from '../core/root-target';
import {
  EDITOR_TO_ELEMENT,
  getEditorDOMHostScrollElement,
  getEditorDOMPhaseSchedulerBinding,
  scheduleEditorDOMPhase,
} from '../dom/internal';
import { subscribeEditorDOMScope } from '../dom/plugin/dom-editor';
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
  activeReadBatch: PendingMeasureEntry[];
  armed: boolean;
  armedRoot: HTMLElement | null;
  armedScheduler: object | null;
  cancelRead: (() => void) | null;
  cancelWrite: (() => void) | null;
  completed: CompletedMeasureEntry[];
  draining: boolean;
  generation: number;
  nextFrame: Map<object | string | symbol, PendingMeasureEntry>;
  pending: Map<object | string | symbol, PendingMeasureEntry>;
  readDoneForCurrentBatch: boolean;
  readGeneration: number;
  readView: MeasureView | null;
  unsubscribeScope: (() => void) | null;
  writing: boolean;
};

const READ_PHASE_KEY = 'editor:request-measure:read';
const WRITE_PHASE_KEY = 'editor:request-measure:write';

const QUEUES_BY_EDITOR = new WeakMap<Editor, EditorMeasureQueue>();

const retireAndRearmOnScopeChange = (
  editor: Editor,
  queue: EditorMeasureQueue
) => {
  if (
    !queue.armed &&
    !queue.writing &&
    queue.pending.size === 0 &&
    queue.completed.length === 0 &&
    queue.activeReadBatch.length === 0 &&
    queue.nextFrame.size === 0
  ) {
    queue.armedRoot = null;
    queue.armedScheduler = null;
    return;
  }

  const nextBinding = getEditorDOMPhaseSchedulerBinding(editor);

  // Ignore focus/pointer DOM-scope notifications that keep the same root and
  // scheduler binding so active read/write batches are never aborted mid-frame.
  if (
    nextBinding.root === queue.armedRoot &&
    nextBinding.scheduler === queue.armedScheduler
  ) {
    return;
  }

  queue.generation += 1;
  queue.cancelRead?.();
  queue.cancelWrite?.();
  queue.cancelRead = null;
  queue.cancelWrite = null;
  queue.armed = false;
  queue.armedRoot = null;
  queue.armedScheduler = null;
  queue.armedRoot = null;
  queue.armedScheduler = null;
  queue.readDoneForCurrentBatch = false;
  queue.readView = null;

  // Discard stale results from the retired DOM scheduler and re-queue all
  // non-cancelled entries (including entries from an in-progress read batch)
  // so they read fresh against the new DOM binding.
  if (queue.activeReadBatch.length > 0) {
    for (const entry of queue.activeReadBatch) {
      if (!entry.cancelled && !queue.pending.has(entry.key)) {
        queue.pending.set(entry.key, entry);
      }
    }
  }
  if (queue.completed.length > 0) {
    const stale = queue.completed;

    queue.completed = [];
    for (const item of stale) {
      if (!item.entry.cancelled && !queue.pending.has(item.entry.key)) {
        queue.pending.set(item.entry.key, item.entry);
      }
    }
  }

  if (!queue.draining && queue.nextFrame.size > 0) {
    for (const [key, entry] of queue.nextFrame) {
      if (!entry.cancelled) {
        queue.pending.set(key, entry);
      }
    }
    queue.nextFrame.clear();
  }

  if (!queue.draining && queue.pending.size > 0) {
    armQueue(editor, queue);
  }
};

const getOrCreateQueue = (editor: Editor): EditorMeasureQueue => {
  let queue = QUEUES_BY_EDITOR.get(editor);

  if (!queue) {
    queue = {
      activeReadBatch: [],
      armed: false,
      armedRoot: null,
      armedScheduler: null,
      cancelRead: null,
      cancelWrite: null,
      completed: [],
      draining: false,
      generation: 0,
      nextFrame: new Map(),
      pending: new Map(),
      readDoneForCurrentBatch: false,
      readGeneration: -1,
      readView: null,
      unsubscribeScope: null,
      writing: false,
    };
    QUEUES_BY_EDITOR.set(editor, queue);

    const createdQueue = queue;

    createdQueue.unsubscribeScope = subscribeEditorDOMScope(editor, () => {
      retireAndRearmOnScopeChange(editor, createdQueue);
    });

    const owner = getEditorRuntimeOwner(editor);
    const ownerStore = getOwnerStore(owner);

    ownerStore.timelineCleanups ??= new Set();
    ownerStore.timelineCleanups.add(() => {
      createdQueue.generation += 1;
      createdQueue.cancelRead?.();
      createdQueue.cancelWrite?.();
      createdQueue.cancelRead = null;
      createdQueue.cancelWrite = null;
      createdQueue.armed = false;
      createdQueue.pending.clear();
      createdQueue.completed = [];
      createdQueue.nextFrame.clear();
      createdQueue.readView = null;
      createdQueue.unsubscribeScope?.();
      createdQueue.unsubscribeScope = null;
    });
  }

  return queue;
};

const resolveEditableElement = (editor: Editor): HTMLElement | null => {
  const direct = EDITOR_TO_ELEMENT.get(editor);

  if (direct?.isConnected) return direct;

  const owner = getEditorRuntimeOwner(editor);

  // Distinct lens, preview, or named-root views never fall back to sibling views.
  if (editor !== owner) return direct ?? null;

  const expectedPreview = readShownPreview(editor);
  const expectedRoot = getEditorRuntimeRoot(editor);

  for (const candidate of readMountedRootViewEditors(owner)) {
    if (isEditorLensView(candidate)) continue;
    if (readShownPreview(candidate) !== expectedPreview) continue;
    if (getEditorRuntimeRoot(candidate) !== expectedRoot) continue;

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

const hasPendingWrite = (queue: EditorMeasureQueue): boolean => {
  if (queue.completed.length > 0) return true;
  for (const entry of queue.pending.values()) {
    if (!entry.cancelled && entry.write) return true;
  }

  return false;
};

const armWritePhaseIfNeeded = (editor: Editor, queue: EditorMeasureQueue) => {
  if (queue.cancelWrite || !hasPendingWrite(queue)) return;

  const armedGeneration = queue.generation;

  queue.cancelWrite = scheduleEditorDOMPhase(
    editor,
    'dom-write',
    'requestMeasure:write',
    () => {
      if (queue.generation !== armedGeneration) return;
      let readError: unknown;
      let hasReadError = false;

      if (!queue.readDoneForCurrentBatch && queue.pending.size > 0) {
        try {
          drainReadPhase(editor, queue);
        } catch (error) {
          hasReadError = true;
          readError = error;
        }
      }
      if (queue.generation !== armedGeneration) {
        if (hasReadError) throw readError;
        return;
      }

      let writeError: unknown;
      let hasWriteError = false;

      try {
        drainWritePhase(editor, queue);
      } catch (error) {
        hasWriteError = true;
        writeError = error;
      }

      if (hasReadError) throw readError;
      if (hasWriteError) throw writeError;
    },
    { key: WRITE_PHASE_KEY, timing: 'animation-frame' }
  );
};

const drainReadPhase = (editor: Editor, queue: EditorMeasureQueue) => {
  const runGeneration = queue.generation;

  if (queue.pending.size === 0) {
    queue.readDoneForCurrentBatch = true;
    queue.readGeneration = runGeneration;
    queue.readView = buildMeasureView(editor);
    if (!queue.cancelWrite) {
      queue.armed = false;
      queue.armedRoot = null;
      queue.armedScheduler = null;
      queue.cancelRead = null;
      queue.readDoneForCurrentBatch = false;
      queue.readView = null;
      promoteNextFrameIfNeeded(editor, queue);
    }
    return;
  }

  const batch = Array.from(queue.pending.values());

  queue.pending.clear();
  queue.completed = [];
  queue.activeReadBatch = batch;
  queue.draining = true;

  const view = buildMeasureView(editor);
  let firstError: unknown;
  let hasError = false;

  try {
    for (const entry of batch) {
      if (entry.cancelled || queue.generation !== runGeneration) continue;
      try {
        const result = entry.read(view);

        if (
          !entry.cancelled &&
          entry.write &&
          queue.generation === runGeneration
        ) {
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
    queue.activeReadBatch = [];
    queue.draining = false;
    if (queue.generation === runGeneration) {
      if (queue.cancelWrite || queue.completed.length > 0) {
        queue.readDoneForCurrentBatch = true;
        queue.readGeneration = runGeneration;
        queue.readView = view;
      } else {
        queue.armed = false;
        queue.armedRoot = null;
        queue.armedScheduler = null;
        queue.cancelRead = null;
        queue.readDoneForCurrentBatch = false;
        queue.readView = null;
        promoteNextFrameIfNeeded(editor, queue);
        if (queue.pending.size > 0 && !queue.armed) {
          armQueue(editor, queue);
        }
      }
    } else {
      queue.completed = [];
      queue.readView = null;
      if (queue.pending.size > 0 || queue.nextFrame.size > 0) {
        promoteNextFrameIfNeeded(editor, queue);
        if (queue.pending.size > 0) armQueue(editor, queue);
      }
    }
  }

  if (hasError) {
    throw firstError;
  }
};

const drainWritePhase = (editor: Editor, queue: EditorMeasureQueue) => {
  const runGeneration = queue.generation;
  const writes = queue.readGeneration === runGeneration ? queue.completed : [];
  const view =
    queue.readGeneration === runGeneration && queue.readView
      ? queue.readView
      : buildMeasureView(editor);

  queue.completed = [];
  queue.armed = false;
  queue.armedRoot = null;
  queue.armedScheduler = null;
  queue.cancelRead = null;
  queue.cancelWrite = null;
  queue.readDoneForCurrentBatch = false;
  queue.readView = null;

  let firstError: unknown;
  let hasError = false;

  queue.draining = true;
  queue.writing = true;
  try {
    for (const item of writes) {
      if (item.entry.cancelled || queue.generation !== runGeneration) continue;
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
    queue.writing = false;
    queue.draining = false;
    promoteNextFrameIfNeeded(editor, queue);
    if (queue.pending.size > 0 && !queue.armed) {
      armQueue(editor, queue);
    }
  }

  if (hasError) {
    throw firstError;
  }
};

const armQueue = (editor: Editor, queue: EditorMeasureQueue) => {
  if (queue.armed) {
    armWritePhaseIfNeeded(editor, queue);
    return;
  }
  const binding = getEditorDOMPhaseSchedulerBinding(editor);

  queue.armed = true;
  queue.armedRoot = binding.root;
  queue.armedScheduler = binding.scheduler;
  queue.readDoneForCurrentBatch = false;

  const armedGeneration = queue.generation;

  queue.cancelRead = scheduleEditorDOMPhase(
    editor,
    'dom-read',
    'requestMeasure:read',
    () => {
      if (queue.generation !== armedGeneration) return;
      drainReadPhase(editor, queue);
    },
    { key: READ_PHASE_KEY, timing: 'animation-frame' }
  );

  armWritePhaseIfNeeded(editor, queue);
};

/**
 * Schedule a paired DOM read/write pass on the editor's single-frame DOM phase
 * scheduler. All queued `read` callbacks run together in `'dom-read'` before
 * any `write` callback runs in `'dom-write'`. Requests sharing `key` coalesce
 * within the same frame; requests added while a batch is draining defer cleanly
 * to the next frame. Survives Editable mount, unmount, remount, and root swaps
 * via DOM scope generation fencing.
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
    if (
      queue.armed &&
      !queue.draining &&
      queue.pending.size === 0 &&
      queue.completed.length === 0 &&
      queue.nextFrame.size === 0
    ) {
      queue.cancelRead?.();
      queue.cancelWrite?.();
      queue.cancelRead = null;
      queue.cancelWrite = null;
      queue.armed = false;
      queue.armedRoot = null;
      queue.armedScheduler = null;
      queue.readDoneForCurrentBatch = false;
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
  queue.armedRoot = null;
  queue.armedScheduler = null;

  let readError: unknown;
  let hasReadError = false;

  if (!queue.readDoneForCurrentBatch && queue.pending.size > 0) {
    try {
      drainReadPhase(editor, queue);
    } catch (error) {
      hasReadError = true;
      readError = error;
    }
  }

  let writeError: unknown;
  let hasWriteError = false;

  try {
    drainWritePhase(editor, queue);
  } catch (error) {
    hasWriteError = true;
    writeError = error;
  }

  if (hasReadError) throw readError;
  if (hasWriteError) throw writeError;
}
