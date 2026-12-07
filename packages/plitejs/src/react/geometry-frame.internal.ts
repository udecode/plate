import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { getOwnerStore } from '../core/owner-store';
import { createViewportRect, type ViewportRect } from '../dom/internal';
import {
  intersectClipChain,
  walkClipChain,
} from '../dom/plugin/dom-drag-scroll';
import {
  type ContainerFrame,
  projectViewportRectToContainer,
  readContainerFrame,
} from '../dom/utils/container-frame';
import { getFlatTreeParentElement } from '../dom/utils/dom';
import type { AnyEditor as Editor } from '../interfaces/editor';
import { flushMeasure, requestMeasure } from './request-measure';

export type { ContainerFrame };
export { projectViewportRectToContainer, readContainerFrame };

const EVERYWHERE: ViewportRect = createViewportRect(-1e9, -1e9, 1e9, 1e9);

/** Discriminated clip-chain result separating unbounded editables from zero-intersection clips. */
export type EditableClipResult =
  | Readonly<{ clipRect: ViewportRect | null; kind: 'bounded' }>
  | Readonly<{ kind: 'unbounded' }>;

/**
 * Per-frame read cache shared across all geometry observers batched inside one
 * `#17` `requestMeasure` `'dom-read'` pass. Reads container scale/origin and
 * Editable clip chains at most once per distinct element per frame.
 */
export type GeometryFrameReadCache = Readonly<{
  getClipResult: (editable: HTMLElement) => EditableClipResult;
  getContainerFrame: (container: HTMLElement) => ContainerFrame | null;
  getTargetClipResult: (element: HTMLElement) => EditableClipResult;
}>;

export const readElementClipResult = (
  element: HTMLElement,
  options?: Readonly<{ self?: boolean }>
): EditableClipResult => {
  const chain = walkClipChain(element, { self: options?.self ?? true });

  if (!chain) return { kind: 'unbounded' };

  const docEl = element.ownerDocument.documentElement;

  if (docEl.clientWidth > 0 || docEl.clientHeight > 0) {
    return {
      clipRect: intersectClipChain(chain, EVERYWHERE),
      kind: 'bounded',
    };
  }
  if (chain.boxes.length === 0) return { kind: 'unbounded' };

  let left = -Infinity;
  let top = -Infinity;
  let right = Infinity;
  let bottom = Infinity;

  for (const box of chain.boxes) {
    const clip = box.element.getBoundingClientRect();

    if (box.x) {
      left = Math.max(left, clip.left + box.clientLeft);
      right = Math.min(right, clip.left + box.clientLeft + box.clientWidth);
    }
    if (box.y) {
      top = Math.max(top, clip.top + box.clientTop);
      bottom = Math.min(bottom, clip.top + box.clientTop + box.clientHeight);
    }
  }

  if (
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(right) ||
    !Number.isFinite(bottom)
  ) {
    return { kind: 'unbounded' };
  }

  return {
    clipRect:
      right > left && bottom > top
        ? createViewportRect(left, top, right, bottom)
        : null,
    kind: 'bounded',
  };
};

export const readEditableClipResult = (
  editable: HTMLElement
): EditableClipResult => readElementClipResult(editable, { self: true });

export type BindGeometryDOMObserversOptions = Readonly<{
  doc: Document;
  includeFontsReady?: boolean;
  mutationTargets?: ReadonlyArray<
    Readonly<{
      element: HTMLElement;
      options: MutationObserverInit;
    }>
  >;
  onLayoutChange: () => void;
  onMutation?: () => void;
  resizeTargets?: ReadonlyArray<HTMLElement | null | undefined>;
  shadowSeeds?: ReadonlyArray<Element | null | undefined>;
}>;

/**
 * Attach cross-realm (`ownerDocument.defaultView`) layout, scroll, Shadow DOM,
 * `visualViewport`, font, resize, and mutation observers for one geometry owner.
 */
export const bindGeometryDOMObservers = ({
  doc,
  includeFontsReady = false,
  mutationTargets = [],
  onLayoutChange,
  onMutation = onLayoutChange,
  resizeTargets = [],
  shadowSeeds = [],
}: BindGeometryDOMObserversOptions): (() => void) => {
  const win = doc.defaultView;
  let disposed = false;

  const onLayout = () => {
    if (!disposed) onLayoutChange();
  };
  const onDomMutation = () => {
    if (!disposed) onMutation();
  };

  let resizeObserver: ResizeObserver | null = null;
  if (win?.ResizeObserver) {
    const uniqueResizeTargets = new Set<HTMLElement>();

    for (const target of resizeTargets) {
      if (target) uniqueResizeTargets.add(target);
    }
    if (uniqueResizeTargets.size > 0) {
      resizeObserver = new win.ResizeObserver(onLayout);
      for (const target of uniqueResizeTargets) {
        resizeObserver.observe(target);
      }
    }
  }

  let mutationObserver: MutationObserver | null = null;
  if (win?.MutationObserver && mutationTargets.length > 0) {
    mutationObserver = new win.MutationObserver(onDomMutation);
    for (const { element, options } of mutationTargets) {
      mutationObserver.observe(element, options);
    }
  }

  doc.addEventListener('scroll', onLayout, { capture: true, passive: true });
  doc.addEventListener('load', onLayout, true);
  win?.addEventListener('resize', onLayout, { passive: true });
  win?.visualViewport?.addEventListener('resize', onLayout, { passive: true });
  win?.visualViewport?.addEventListener('scroll', onLayout, { passive: true });

  const shadowRoots = new Set<ShadowRoot>();
  if (win?.ShadowRoot) {
    for (const seed of shadowSeeds) {
      let current: Element | null = seed ?? null;

      while (current) {
        const rootNode = current.getRootNode();

        if (rootNode instanceof win.ShadowRoot) {
          shadowRoots.add(rootNode);
        }
        current = getFlatTreeParentElement(current);
      }
    }
  }

  for (const root of shadowRoots) {
    root.addEventListener('scroll', onLayout, { capture: true, passive: true });
  }

  const { fonts } = doc;
  if (fonts) {
    if (includeFontsReady) {
      void fonts.ready.then(onLayout);
    }
    fonts.addEventListener?.('loadingdone', onLayout);
  }

  return () => {
    if (disposed) return;
    disposed = true;
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    doc.removeEventListener('scroll', onLayout, true);
    doc.removeEventListener('load', onLayout, true);
    win?.removeEventListener('resize', onLayout);
    win?.visualViewport?.removeEventListener('resize', onLayout);
    win?.visualViewport?.removeEventListener('scroll', onLayout);
    for (const root of shadowRoots) {
      root.removeEventListener('scroll', onLayout, true);
    }
    shadowRoots.clear();
    fonts?.removeEventListener?.('loadingdone', onLayout);
  };
};

export const createGeometryFrameReadCache = (): GeometryFrameReadCache => {
  const containerFrames = new Map<HTMLElement, ContainerFrame | null>();
  const clipResults = new Map<HTMLElement, EditableClipResult>();
  const targetClipResults = new Map<HTMLElement, EditableClipResult>();

  return {
    getClipResult(editable) {
      const existing = clipResults.get(editable);

      if (existing) return existing;
      const result = readEditableClipResult(editable);

      clipResults.set(editable, result);

      return result;
    },
    getContainerFrame(container) {
      if (containerFrames.has(container)) {
        return containerFrames.get(container) ?? null;
      }
      const frame = readContainerFrame(container);

      containerFrames.set(container, frame);

      return frame;
    },
    getTargetClipResult(element) {
      const existing = targetClipResults.get(element);

      if (existing) return existing;
      const result = readElementClipResult(element, { self: false });

      targetClipResults.set(element, result);

      return result;
    },
  };
};

export type GeometryBatchTask = Readonly<{
  read: (cache: GeometryFrameReadCache) => unknown;
  write?: (result: unknown) => void;
}>;

type BatchEntry = {
  cancelled: boolean;
  key: object;
  read: (cache: GeometryFrameReadCache) => unknown;
  write?: (result: unknown) => void;
};

type ViewGeometryBatch = {
  armed: boolean;
  cancelMeasure: (() => void) | null;
  inFlight: Map<object, BatchEntry>;
  tasks: Map<object, BatchEntry>;
};

const BATCHES_BY_VIEW = new WeakMap<Editor, ViewGeometryBatch>();
const GEOMETRY_BATCH_KEY = 'editor:geometry-batch';

const getOrCreateViewGeometryBatch = (view: Editor): ViewGeometryBatch => {
  let batch = BATCHES_BY_VIEW.get(view);

  if (!batch) {
    batch = {
      armed: false,
      cancelMeasure: null,
      inFlight: new Map(),
      tasks: new Map(),
    };
    BATCHES_BY_VIEW.set(view, batch);

    const createdBatch = batch;
    const owner = getEditorRuntimeOwner(view);
    const ownerStore = getOwnerStore(owner);

    ownerStore.timelineCleanups ??= new Set();
    ownerStore.timelineCleanups.add(() => {
      createdBatch.cancelMeasure?.();
      createdBatch.cancelMeasure = null;
      createdBatch.armed = false;
      for (const entry of createdBatch.tasks.values()) entry.cancelled = true;
      for (const entry of createdBatch.inFlight.values()) {
        entry.cancelled = true;
      }
      createdBatch.tasks.clear();
      createdBatch.inFlight.clear();
    });
  }

  return batch;
};

/**
 * Enqueue a read/write geometry task for a specific mounted view editor inside
 * one shared `#17` `requestMeasure` frame. All observers sharing `view` share
 * one `GeometryFrameReadCache` (reading container scale/origin and clip chain
 * once per frame per element) and run every `read` before any `write`.
 *
 * Retains `inFlight` entries until `'dom-write'` finishes so a mid-frame DOM
 * scope remount replays all queued observers cleanly, while honoring per-task
 * cancellation before both `read` and `write`.
 */
const armGeometryBatch = (view: Editor, batch: ViewGeometryBatch): void => {
  if (batch.armed) return;
  batch.armed = true;
  batch.cancelMeasure = requestMeasure(view, {
    key: GEOMETRY_BATCH_KEY,
    read: () => {
      const merged = new Map<object, BatchEntry>();

      for (const [k, item] of batch.inFlight) {
        if (!item.cancelled) merged.set(k, item);
      }
      for (const [k, item] of batch.tasks) {
        if (!item.cancelled) merged.set(k, item);
      }
      batch.tasks.clear();
      batch.inFlight = merged;

      const cache = createGeometryFrameReadCache();
      const results: Array<{ entry: BatchEntry; result: unknown }> = [];
      let firstError: unknown;
      let hasError = false;

      for (const item of merged.values()) {
        if (item.cancelled) continue;
        try {
          const result = item.read(cache);

          if (!item.cancelled && item.write) {
            results.push({ entry: item, result });
          }
        } catch (error) {
          if (!hasError) {
            hasError = true;
            firstError = error;
          }
        }
      }

      if (hasError && results.length === 0) {
        batch.armed = false;
        batch.cancelMeasure = null;
        batch.inFlight.clear();
        rearmPendingTasks(view, batch);
        throw firstError;
      }

      return { firstError, hasError, results };
    },
    write: (payload) => {
      batch.armed = false;
      batch.cancelMeasure = null;
      batch.inFlight.clear();

      const {
        firstError: readError,
        hasError: hasReadError,
        results,
      } = payload;
      let firstError: unknown = readError;
      let hasError = hasReadError;

      for (const item of results) {
        if (item.entry.cancelled) continue;
        try {
          item.entry.write?.(item.result);
        } catch (error) {
          if (!hasError) {
            hasError = true;
            firstError = error;
          }
        }
      }

      rearmPendingTasks(view, batch);

      if (hasError) {
        throw firstError;
      }
    },
  });
};

const rearmPendingTasks = (view: Editor, batch: ViewGeometryBatch): void => {
  if (batch.armed || batch.tasks.size === 0) return;

  for (const [k, item] of batch.tasks) {
    if (item.cancelled) batch.tasks.delete(k);
  }
  if (batch.tasks.size === 0) return;

  armGeometryBatch(view, batch);
};

export const enqueueGeometryBatchTask = (
  view: Editor,
  key: object,
  task: GeometryBatchTask
): (() => void) => {
  const batch = getOrCreateViewGeometryBatch(view);
  const previousTask = batch.tasks.get(key);

  if (previousTask) previousTask.cancelled = true;
  const previousInFlight = batch.inFlight.get(key);

  if (previousInFlight) {
    previousInFlight.cancelled = true;
    batch.inFlight.delete(key);
  }

  const entry: BatchEntry = {
    cancelled: false,
    key,
    read: task.read,
    write: task.write,
  };

  batch.tasks.set(key, entry);
  armGeometryBatch(view, batch);

  return () => {
    entry.cancelled = true;
    if (batch.tasks.get(key) === entry) {
      batch.tasks.delete(key);
    }
    if (batch.inFlight.get(key) === entry) {
      batch.inFlight.delete(key);
    }
    if (batch.tasks.size === 0 && batch.inFlight.size === 0 && batch.armed) {
      batch.cancelMeasure?.();
      batch.cancelMeasure = null;
      batch.armed = false;
    }
  };
};

export const flushGeometryBatch = (view: Editor): void => {
  flushMeasure(view);
};
