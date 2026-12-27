import type { Editor } from '../core/editor-types';
import { provide } from '../core/facet';
import { capabilityFacet, keymapFacet, pluginStoreFacet } from '../core/facets';
import { definePlugin } from '../core/plugin';
import { nonEmptyString } from '../core/plugin-utils';
import {
  type CapabilitySlot,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
} from '../core/ports';
import { isPlainRecord } from '../core/step-validate';
import type {
  HistoryEntryView,
  HistoryReadSnapshot,
  HistoryResult,
} from '../core/types';
import {
  clearDeferredEffects,
  destroyEffectsState,
  prepareEffectCommit,
  recordHistoryEffect,
  registerHistoryEffect,
} from './effects';
import {
  extractAuthorFilter,
  findNextEntryIndex,
  rebasePendingRemoteStacks,
} from './rebase';
import { handleHistoryCommit } from './record-commit';
import { attachWrapForView, executeHistoryDirection } from './replay';
import {
  type HistorySessionContext,
  sessionCanMutate,
  sessionClearHistory,
  sessionLiveConfig,
} from './session-ctx';
import {
  createListenerBus,
  entryMeta,
  type ExtendedHistoryPort,
  HISTORY_CAPABILITY_ID,
  HISTORY_STATE_BY_PORT,
  type HistoryEntry,
  type HistoryOptions,
  type HistoryReplayOutcomeEvent,
  historyRestoreRef,
  type HistoryState,
  isNonNegFinite,
  type RecordedEffect,
} from './types';

const toEntryViews = (
  stack: readonly HistoryEntry[]
): readonly HistoryEntryView[] =>
  stack.map((e) => {
    const c = e.viewCache;
    if (
      c &&
      c.timestamp === e.timestamp &&
      c.effectsCount === e.effects.length
    ) {
      return c.view;
    }
    const view: HistoryEntryView = {
      effects: e.effects.map((eff) => ({
        label: eff.label,
        ...(eff.type !== undefined ? { type: eff.type } : {}),
        ...(eff.value !== undefined ? { value: eff.value } : {}),
      })),
      id: e.id,
      ...entryMeta(e),
    };
    e.viewCache = {
      effectsCount: e.effects.length,
      timestamp: e.timestamp,
      view,
    };
    return view;
  });

/** Creates the always-rebasing history capability slot attached by `HistoryPlugin`. */
export function createHistoryCapability(
  options: HistoryOptions = {}
): CapabilitySlot<HistoryState, HistoryReplayPortApi> {
  const defaultMaxDepth = isNonNegFinite(options.maxDepth)
    ? Math.floor(options.maxDepth)
    : 100;
  const defaultMergeWindow = isNonNegFinite(options.mergeWindowMs)
    ? options.mergeWindowMs
    : 500;

  return {
    createSessionState: (host) => {
      const undoStack: HistoryEntry[] = [];
      const redoStack: HistoryEntry[] = [];
      const pendingEffects: RecordedEffect[] = [];
      const isActive = () => !sessionCtx.destroyed;
      const reportError = (error: unknown) => host.reportError?.(error);
      const historyBus = createListenerBus<[]>(isActive, reportError);
      const outcomeBus = createListenerBus<[HistoryReplayOutcomeEvent]>(
        isActive,
        reportError
      );

      const state: HistoryState = {
        effectHandlers: new Map(),
        flushHandlers: new Set(),
        get maxDepth() {
          const v = sessionLiveConfig(sessionCtx)?.maxDepth;
          return isNonNegFinite(v) ? Math.floor(v) : defaultMaxDepth;
        },
        get mergeWindowMs() {
          const v = sessionLiveConfig(sessionCtx)?.newBatchDelay;
          return isNonNegFinite(v) ? v : defaultMergeWindow;
        },
        onRestore: () => {
          sessionCtx.replayEpoch += 1;
          state.writeGeneration += 1;
          historyBus.notify();
        },
        pendingDirection: null,
        pendingEffects,
        provisionalEntries: new Set(),
        redoStack,
        replayHandlers: new Map(),
        undoStack,
        writeGeneration: 0,
      };

      const sessionCtx: HistorySessionContext = {
        defs: new Map(),
        destroyed: false,
        dir: null,
        epoch: -1,
        historyBus,
        host,
        inReplay: false,
        mergeBreak: false,
        options,
        outcomeBus,
        pendingReactiveSteps: null,
        replayCommitInFlight: false,
        replayCommits: new WeakMap(),
        replayCommitted: false,
        replayEpoch: 0,
        state,
        stepArrays: new WeakMap(),
        unsub: null,
      };

      const canMutate = () => sessionCanMutate(sessionCtx);
      const clearPending = () => {
        pendingEffects.length = 0;
      };
      state.canMutate = canMutate;
      state.clearDeferred = () => clearDeferredEffects(sessionCtx);
      state.host = host;

      const executeDirection = (
        isUndo: boolean,
        o?: Readonly<Record<string, unknown>>
      ): HistoryResult => executeHistoryDirection(sessionCtx, isUndo, o);
      const dirApi =
        (isUndo: boolean) => (o?: Readonly<Record<string, unknown>>) => {
          const r = executeDirection(isUndo, o);
          return r.status === 'applied' || r.status === 'pending';
        };
      const nextEntryIdx = (
        stack: readonly HistoryEntry[],
        opts?: Readonly<Record<string, unknown>>
      ) => findNextEntryIndex(stack, stack.length, extractAuthorFilter(opts));

      const getPending = () => state.pendingDirection;
      const port: ExtendedHistoryPort = {
        allowsReplay: (editor, direction, replayOptions) => {
          const stack = direction === 'undo' ? undoStack : redoStack;
          return (
            stack[nextEntryIdx(stack, replayOptions)]?.visible?.(editor) ?? true
          );
        },
        canRedo: (o) =>
          canMutate() &&
          !state.provisionalEntries.size &&
          nextEntryIdx(redoStack, o) >= 0,
        canUndo: (o) => canMutate() && nextEntryIdx(undoStack, o) >= 0,
        clear: () => {
          if (canMutate()) sessionClearHistory(sessionCtx);
        },
        getSnapshot: (): HistoryReadSnapshot => ({
          pending: getPending,
          redos: toEntryViews(redoStack),
          undos: toEntryViews(undoStack),
        }),
        pending: getPending,
        rebasePendingRemote: (
          rawRemoteSteps,
          effectiveRemoteSteps,
          rebasedPending
        ) => {
          if (!undoStack.length && !redoStack.length) return;
          sessionCtx.mergeBreak = true;
          if (
            rebasePendingRemoteStacks(
              undoStack,
              redoStack,
              rawRemoteSteps,
              effectiveRemoteSteps,
              rebasedPending
            )
          ) {
            historyBus.notify();
          }
        },
        record: (effect, value, opts) =>
          recordHistoryEffect(sessionCtx, effect, value, opts),
        recordEffect: (label, undo, redo) => {
          if (state.pendingDirection !== null || !canMutate()) return;
          pendingEffects.push({ label, redo, trusted: true, undo });
        },
        redo: dirApi(false),
        redoResult: (o?: Readonly<Record<string, unknown>>): HistoryResult =>
          executeDirection(false, o),
        register: (effect, regOptions) =>
          registerHistoryEffect(sessionCtx, effect, regOptions),
        restore: (snapshot: unknown): boolean =>
          Boolean(historyRestoreRef.fn?.(state, snapshot)),
        revert: (target) =>
          !isPlainRecord(target) ||
          target.kind !== 'author' ||
          !nonEmptyString(target.author)
            ? { status: 'empty' }
            : executeDirection(true, { filter: { authors: [target.author] } }),
        subscribe: historyBus.subscribe,
        subscribeReplayOutcome: outcomeBus.subscribe,
        topEntry: (d: 'redo' | 'undo') =>
          (d === 'undo' ? undoStack : redoStack).at(-1),
        undo: dirApi(true),
        undoResult: (o?: Readonly<Record<string, unknown>>): HistoryResult =>
          executeDirection(true, o),
      };

      attachWrapForView(port);
      HISTORY_STATE_BY_PORT.set(port, state);
      host.registerPort(HistoryReplayPort, port);

      return {
        api: port,
        onAbort: clearPending,
        onCommit: (commit) => handleHistoryCommit(sessionCtx, commit),
        onDestroy: () => {
          sessionCtx.destroyed = true;
          sessionCtx.replayEpoch += 1;
          destroyEffectsState(sessionCtx);
          historyBus.clear();
          outcomeBus.clear();
          HISTORY_STATE_BY_PORT.delete(port);
          undoStack.length = 0;
          redoStack.length = 0;
          state.provisionalEntries.clear();
          clearPending();
          state.pendingDirection = null;
        },
        prepareCommit: (draft) => prepareEffectCommit(sessionCtx, draft),
        state,
      };
    },
    hookMask: HOOK_PREPARE_COMMIT | HOOK_ON_COMMIT,
    id: HISTORY_CAPABILITY_ID,
    priority: 100,
  };
}

const replayKey =
  (m: 'redo' | 'undo') =>
  ({ editor }: { editor: Editor }) =>
    editor.getPort(HistoryReplayPort)?.[m]() ?? false;

/** Always-rebasing undo/redo history plugin with effect replay and snapshot restore. */
export const HistoryPlugin =
  /*#__PURE__*/
  definePlugin<HistoryOptions>({
    build: ({ options }) => {
      if (options.enabled === false) return [];
      const redo = replayKey('redo');
      const cfgInit = {
        ignoredOrigins: null as readonly string[] | null,
        maxDepth: options.maxDepth ?? 100,
        newBatchDelay: options.mergeWindowMs ?? 500,
        trackedOrigins: null as readonly string[] | null,
        ...options.initialState,
      };
      return [
        provide(capabilityFacet, createHistoryCapability(options)),
        provide(pluginStoreFacet, { initialState: cfgInit, key: 'history' }),
        provide(keymapFacet, {
          pluginKey: 'history',
          shortcuts: {
            'Mod+Shift+z': redo,
            'Mod+y': redo,
            'Mod+z': replayKey('undo'),
          },
        }),
      ];
    },
    key: 'history',
    options: {
      maxDepth: 100,
      mergeWindowMs: 500,
    },
  });

/** Install `HistoryPlugin` with optional configuration. */
export function history(options?: HistoryOptions) {
  return options ? HistoryPlugin.configure(options) : HistoryPlugin;
}
