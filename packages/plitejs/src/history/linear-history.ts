import type { AnyEditor, Plugin, Selection } from '../interfaces/editor';
import {
  type EditorKernel,
  ensureEditorKernel,
  installKernelCapability,
  KERNEL_PLUGIN_INSTALL,
  KERNEL_PLUGIN_META,
  type KernelPluginMeta,
} from '../kernel/editor-kernel';
import {
  createChangeSet,
  EMPTY_CHANGE_SET,
  invertStep,
  type KernelStep,
  mapPointThroughStep,
  mapStepThroughStep,
  type TextSpliceStep,
} from '../kernel/steps';

export interface LinearHistoryBatch {
  author?: string;
  origin?: string;
  selectionAfter: Selection;
  selectionBefore: Selection;
  steps: KernelStep[];
  tags?: readonly string[];
  timestamp: number;
}

export interface LinearHistoryReplayOptions {
  authors?: readonly string[];
  ignoredOrigins?: readonly string[];
  matchEntry?: (
    entry: Readonly<{
      change: ReturnType<typeof createChangeSet>;
      effects: readonly never[];
      selectionAfter: Selection;
      selectionBefore: Selection;
    }>,
    direction: 'redo' | 'undo'
  ) => boolean;
  origins?: readonly string[];
  root?: string;
}

export interface LinearHistoryResult {
  readonly reason?: string;
  readonly status: 'applied' | 'blocked' | 'empty' | 'refused';
}

export interface LinearHistoryApi {
  readonly canRedo: (options?: LinearHistoryReplayOptions) => boolean;
  readonly canUndo: (options?: LinearHistoryReplayOptions) => boolean;
  readonly clear: () => void;
  readonly hasRedo: (options?: LinearHistoryReplayOptions) => boolean;
  readonly hasUndo: (options?: LinearHistoryReplayOptions) => boolean;
  readonly redo: (options?: LinearHistoryReplayOptions) => LinearHistoryResult;
  readonly redos: readonly LinearHistoryBatch[];
  readonly undo: (options?: LinearHistoryReplayOptions) => LinearHistoryResult;
  readonly undos: readonly LinearHistoryBatch[];
  readonly withMerging: <T>(fn: () => T) => T;
  readonly withNewBatch: <T>(fn: () => T) => T;
  readonly withoutSaving: <T>(fn: () => T) => T;
}

export interface LinearHistoryOptions {
  getConfig?: () => Partial<LinearHistoryOptions> | undefined;
  ignoredOrigins?: readonly string[] | null;
  maxDepth?: number;
  mergeWindowMs?: number;
  newBatchDelay?: number;
  trackedOrigins?: readonly string[] | null;
}

export type LinearHistoryPluginTypes = {
  api: {
    history: LinearHistoryApi;
  };
};

export type LinearHistoryPlugin = Plugin<{
  activate: true;
  api: LinearHistoryApi;
  name: 'history';
}>;

const REPLAY_TAG = 'history-replay';
const PROVENANCE_CONTROL_TAGS = new Set([
  'history-merge',
  'history-skip',
  'history-split',
]);

const canCoalesce = (
  prev: KernelStep | undefined,
  next: KernelStep | undefined
): TextSpliceStep | null => {
  if (
    prev?.kind !== 'text-splice' ||
    next?.kind !== 'text-splice' ||
    prev.path.length !== next.path.length ||
    !prev.path.every((v, i) => v === next.path[i])
  ) {
    return null;
  }
  if (
    !prev.removed.length &&
    !next.removed.length &&
    next.offset === prev.offset + prev.inserted.length &&
    next.inserted.length <= 2 &&
    next.inserted !== ' ' &&
    next.inserted !== '\n'
  ) {
    return { ...prev, inserted: prev.inserted + next.inserted };
  }
  if (
    !prev.inserted.length &&
    !next.inserted.length &&
    next.offset + next.removed.length === prev.offset &&
    next.removed.length <= 2
  ) {
    return {
      ...prev,
      offset: next.offset,
      removed: next.removed + prev.removed,
    };
  }

  return null;
};

const mapSel = (sel: Selection, step: KernelStep): Selection => {
  if (!sel || typeof sel !== 'object' || !('anchor' in sel && 'focus' in sel)) {
    return sel;
  }
  const a = mapPointThroughStep(sel.anchor, step);
  const f = mapPointThroughStep(sel.focus, step);

  if (!a || !f) return null;

  return a === sel.anchor && f === sel.focus
    ? sel
    : { ...sel, anchor: a, focus: f };
};

const mapStepsThrough = (
  steps: readonly KernelStep[],
  through: readonly KernelStep[],
  footprint: 'after' | 'before'
): KernelStep[] | null => {
  let cur: KernelStep[] = steps.slice();

  for (const t of through) {
    const next: KernelStep[] = [];

    for (const s of cur) {
      const m = mapStepThroughStep(s, t, footprint);

      if (!m) return null;
      next.push(m);
    }
    cur = next;
  }

  return cur;
};

const rebaseBatchThroughSteps = (
  batch: LinearHistoryBatch,
  through: readonly KernelStep[],
  footprint: 'after' | 'before'
): LinearHistoryBatch | null => {
  let { steps } = batch;
  let sb = batch.selectionBefore;
  let sa = batch.selectionAfter;

  for (const t of through) {
    const next: KernelStep[] = [];

    for (const s of steps) {
      const m = mapStepThroughStep(s, t, footprint);

      if (!m) return null;
      next.push(m);
    }
    steps = next;
    sb = mapSel(sb, t);
    sa = mapSel(sa, t);
  }

  return {
    ...(batch.author !== undefined ? { author: batch.author } : {}),
    ...(batch.origin !== undefined ? { origin: batch.origin } : {}),
    selectionAfter: sa,
    selectionBefore: sb,
    steps,
    ...(batch.tags ? { tags: batch.tags } : {}),
    timestamp: batch.timestamp,
  };
};

const mapStack = (
  stack: LinearHistoryBatch[],
  through: readonly KernelStep[],
  footprint: 'after' | 'before'
) => {
  if (!stack.length || !through.length) return;
  const keptRev: LinearHistoryBatch[] = [];
  let activeThrough: KernelStep[] = through.slice();

  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const b = stack[i];
    const rebased = rebaseBatchThroughSteps(b, activeThrough, footprint);
    const bridgeToOlder =
      footprint === 'after'
        ? b.steps
        : b.steps.slice().reverse().map(invertStep);

    if (rebased) {
      const crossFootprint = footprint === 'after' ? 'before' : 'after';
      const crossSteps =
        footprint === 'after'
          ? b.steps.slice().reverse().map(invertStep)
          : b.steps;
      const nextThrough = mapStepsThrough(
        activeThrough,
        crossSteps,
        crossFootprint
      );

      if (nextThrough) {
        keptRev.push(rebased);
        activeThrough = nextThrough;
        continue;
      }
    }
    activeThrough = [...bridgeToOlder, ...activeThrough];
  }

  stack.length = keptRev.length;
  for (let i = 0; i < keptRev.length; i += 1) {
    stack[i] = keptRev[keptRev.length - 1 - i];
  }
};

const sameProvenanceTags = (
  left?: readonly string[],
  right?: readonly string[]
): boolean => {
  const a = left?.filter((t) => !PROVENANCE_CONTROL_TAGS.has(t)) ?? [];
  const b = right?.filter((t) => !PROVENANCE_CONTROL_TAGS.has(t)) ?? [];

  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }

  return true;
};

type KernelCommitLike = Readonly<{
  author?: string;
  origin?: string;
  selectionAfter: Selection;
  selectionBefore: Selection;
  steps?: readonly KernelStep[];
  tags?: readonly string[];
  timestamp?: number;
}>;

const createLinearHistoryRuntime = (
  editor: AnyEditor,
  kernel: EditorKernel,
  options: LinearHistoryOptions
): Readonly<{
  api: LinearHistoryApi;
  cleanup: () => void;
}> => {
  const undos: LinearHistoryBatch[] = [];
  const redos: LinearHistoryBatch[] = [];
  let savingDepth = 0;
  let forceMergeDepth = 0;
  let forceNewBatch = false;
  let replaying = false;

  const readConfig = () => {
    const live = options.getConfig?.();
    const maxDepth = live?.maxDepth ?? options.maxDepth ?? 100;
    const mergeWindowMs =
      live?.mergeWindowMs ??
      live?.newBatchDelay ??
      options.mergeWindowMs ??
      options.newBatchDelay ??
      500;
    const ignoredOrigins =
      live?.ignoredOrigins ?? options.ignoredOrigins ?? null;
    const trackedOrigins =
      live?.trackedOrigins ?? options.trackedOrigins ?? null;

    return { ignoredOrigins, maxDepth, mergeWindowMs, trackedOrigins };
  };

  const matchesReplayFilter = (
    batch: LinearHistoryBatch,
    replayOpts: LinearHistoryReplayOptions | undefined,
    direction: 'redo' | 'undo'
  ): boolean => {
    if (!replayOpts) return true;
    if (
      replayOpts.authors &&
      (batch.author === undefined || !replayOpts.authors.includes(batch.author))
    ) {
      return false;
    }
    if (
      replayOpts.origins &&
      (batch.origin === undefined || !replayOpts.origins.includes(batch.origin))
    ) {
      return false;
    }
    if (
      replayOpts.ignoredOrigins &&
      batch.origin !== undefined &&
      replayOpts.ignoredOrigins.includes(batch.origin)
    ) {
      return false;
    }
    if (replayOpts.matchEntry) {
      const change = batch.steps.length
        ? createChangeSet(batch.steps)
        : EMPTY_CHANGE_SET;

      return replayOpts.matchEntry(
        {
          change,
          effects: [],
          selectionAfter: batch.selectionAfter,
          selectionBefore: batch.selectionBefore,
        },
        direction
      );
    }

    return true;
  };

  const findMatchingIndex = (
    stack: readonly LinearHistoryBatch[],
    replayOpts: LinearHistoryReplayOptions | undefined,
    direction: 'redo' | 'undo'
  ): number => {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (matchesReplayFilter(stack[i], replayOpts, direction)) return i;
    }

    return -1;
  };

  const replay = (
    direction: 'redo' | 'undo',
    replayOpts?: LinearHistoryReplayOptions
  ): LinearHistoryResult => {
    const from = direction === 'undo' ? undos : redos;
    const to = direction === 'undo' ? redos : undos;
    const idx = findMatchingIndex(from, replayOpts, direction);

    if (idx < 0) return { status: 'empty' };
    if (idx !== from.length - 1) {
      return { reason: 'blocked', status: 'blocked' };
    }
    const batch = from[idx];
    const stepsToApply =
      direction === 'undo'
        ? batch.steps.slice().reverse().map(invertStep)
        : batch.steps;
    const selAfter =
      direction === 'undo' ? batch.selectionBefore : batch.selectionAfter;

    if (!kernel.applySteps) {
      return { reason: 'unsupported', status: 'refused' };
    }

    replaying = true;
    let res;

    try {
      res = kernel.applySteps(stepsToApply, {
        origin: 'history',
        selectionAfter: selAfter,
        tags: [REPLAY_TAG],
      });
    } finally {
      replaying = false;
    }

    if (res.status !== 'applied') {
      if (res.status === 'stale') from.pop();

      return { reason: res.reason, status: 'refused' };
    }

    from.pop();
    to.push(batch);
    const { maxDepth } = readConfig();

    if (to.length > maxDepth) to.splice(0, to.length - maxDepth);

    return { status: 'applied' };
  };

  const onCommit = (rawCommit: unknown) => {
    const commit = rawCommit as KernelCommitLike;
    const { steps } = commit;

    if (!steps || steps.length === 0) return;
    if (replaying) return;

    const tags = commit.tags ?? [];
    const { ignoredOrigins, maxDepth, mergeWindowMs, trackedOrigins } =
      readConfig();
    const { origin } = commit;
    const skip =
      savingDepth > 0 ||
      tags.includes('history-skip') ||
      tags.includes(REPLAY_TAG) ||
      (origin !== undefined && ignoredOrigins?.includes(origin) === true) ||
      (trackedOrigins !== null &&
        (origin === undefined || !trackedOrigins.includes(origin)));

    if (skip) {
      mapStack(undos, steps, 'after');
      mapStack(redos, steps, 'before');

      return;
    }

    redos.length = 0;
    const now = commit.timestamp ?? Date.now();
    const top = undos.at(-1);
    const explicitMerge = forceMergeDepth > 0 || tags.includes('history-merge');
    const explicitSplit = forceNewBatch || tags.includes('history-split');

    forceNewBatch = false;

    const canMerge =
      top !== undefined &&
      !explicitSplit &&
      top.author === commit.author &&
      top.origin === origin &&
      sameProvenanceTags(top.tags, tags) &&
      (explicitMerge || now - top.timestamp <= mergeWindowMs);

    if (canMerge) {
      if (steps.length === 1 && top.steps.length > 0) {
        const coalesced = canCoalesce(top.steps.at(-1), steps[0]);

        if (coalesced) {
          top.steps[top.steps.length - 1] = coalesced;
        } else {
          top.steps.push(steps[0]);
        }
      } else {
        for (const step of steps) {
          top.steps.push(step);
        }
      }
      top.selectionAfter = commit.selectionAfter;
      top.timestamp = now;

      return;
    }

    undos.push({
      ...(commit.author !== undefined ? { author: commit.author } : {}),
      ...(origin !== undefined ? { origin } : {}),
      selectionAfter: commit.selectionAfter,
      selectionBefore: commit.selectionBefore,
      steps: steps.slice(),
      ...(tags.length > 0 ? { tags } : {}),
      timestamp: now,
    });
    if (undos.length > maxDepth) {
      undos.splice(0, undos.length - maxDepth);
    }
  };

  const api: LinearHistoryApi = Object.freeze({
    canRedo: (opts?: LinearHistoryReplayOptions) =>
      findMatchingIndex(redos, opts, 'redo') === redos.length - 1 &&
      redos.length > 0,
    canUndo: (opts?: LinearHistoryReplayOptions) =>
      findMatchingIndex(undos, opts, 'undo') === undos.length - 1 &&
      undos.length > 0,
    clear: () => {
      undos.length = 0;
      redos.length = 0;
    },
    hasRedo: (opts?: LinearHistoryReplayOptions) =>
      findMatchingIndex(redos, opts, 'redo') >= 0,
    hasUndo: (opts?: LinearHistoryReplayOptions) =>
      findMatchingIndex(undos, opts, 'undo') >= 0,
    redo: (opts?: LinearHistoryReplayOptions) => replay('redo', opts),
    redos,
    undo: (opts?: LinearHistoryReplayOptions) => replay('undo', opts),
    undos,
    withMerging: <T>(fn: () => T): T => {
      forceMergeDepth += 1;
      try {
        return fn();
      } finally {
        forceMergeDepth -= 1;
      }
    },
    withNewBatch: <T>(fn: () => T): T => {
      forceNewBatch = true;

      return fn();
    },
    withoutSaving: <T>(fn: () => T): T => {
      savingDepth += 1;
      try {
        return fn();
      } finally {
        savingDepth -= 1;
      }
    },
  });

  const unsubCap = installKernelCapability(editor, 'history', {
    enabled: true,
    kind: 'linear',
    runtime: api,
  });
  const unsubCommit = editor.subscribeCommit(onCommit);

  return {
    api,
    cleanup: () => {
      unsubCommit();
      unsubCap();
    },
  };
};

let defaultLinearHistoryPlugin: LinearHistoryPlugin | null = null;

/**
 * Lightweight linear undo/redo history plugin backed directly by `EditorKernel`
 * steps (~2-3 KB gz, zero v4/selective/coordinator overhead).
 */
export function linearHistory(
  options: LinearHistoryOptions = {}
): LinearHistoryPlugin {
  if (Object.keys(options).length === 0) {
    defaultLinearHistoryPlugin ??= createLinearHistoryPlugin({});

    return defaultLinearHistoryPlugin;
  }

  return createLinearHistoryPlugin(options);
}

function createLinearHistoryPlugin(
  options: LinearHistoryOptions
): LinearHistoryPlugin {
  const frozenOptions = Object.freeze({ ...options });
  const runtimes = new WeakMap<
    AnyEditor,
    Readonly<{ api: LinearHistoryApi; cleanup: () => void }>
  >();
  const ensureRuntime = (editor: AnyEditor, kernel: EditorKernel) => {
    const existing = runtimes.get(editor);

    if (existing) return existing;
    const created = createLinearHistoryRuntime(editor, kernel, frozenOptions);

    runtimes.set(editor, created);

    return created;
  };
  const install = (editor: AnyEditor, kernel: EditorKernel) => {
    const entry = ensureRuntime(editor, kernel);

    if (!kernel.coreHydrated && Object.isExtensible(editor.api)) {
      (editor.api as Record<string, unknown>).history = entry.api;
    }

    return () => {
      runtimes.delete(editor);
      entry.cleanup();
      if (
        !kernel.coreHydrated &&
        Object.isExtensible(editor.api) &&
        (editor.api as Record<string, unknown>).history === entry.api
      ) {
        delete (editor.api as Record<string, unknown>).history;
      }
    };
  };
  const meta: KernelPluginMeta = Object.freeze({
    apiKey: 'history',
    createCoreDefinition: () => ({
      activate(context: {
        editor: AnyEditor;
        onCleanup: (fn: () => void) => void;
      }) {
        const entry = ensureRuntime(
          context.editor,
          ensureEditorKernel(context.editor)
        );

        context.onCleanup(() => {
          runtimes.delete(context.editor);
          entry.cleanup();
        });
      },
      api: ({ editor }: { editor: AnyEditor }) =>
        ensureRuntime(editor, ensureEditorKernel(editor)).api,
      name: 'history' as const,
    }),
    install,
    name: 'history',
    options: frozenOptions,
  });
  const plugin = Object.freeze({
    [KERNEL_PLUGIN_INSTALL]: install,
    [KERNEL_PLUGIN_META]: meta,
    name: 'history' as const,
  });

  return plugin as unknown as LinearHistoryPlugin;
}
