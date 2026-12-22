import type {
  HistoryEffectRegistration,
  HistoryRecordResult,
  HistoryReplayExtensions,
  HistoryReplayPortApi,
  HistoryResult,
  StateStore,
} from '../core';
import { isObj } from '../core/plugin-utils';
import { withFullPluginHooks } from '../core/plugins';
import { HistoryReplayPort } from '../core/ports';
import { HistoryPlugin as LinearHistoryPlugin } from './linear';
import type { HistoryReplayOutcomeEvent } from './rebase';
import {
  type HistoryConfig,
  type HistoryOptions,
  liveHistoryConfig,
} from './runtime';
import type { HistorySnapshot } from './snapshot-types';

const NOOP_EFFECT = () => {};

type ExtendedHistoryPort = HistoryReplayPortApi &
  HistoryReplayExtensions & {
    readonly subscribeReplayOutcome?: (
      listener: (event: HistoryReplayOutcomeEvent) => void
    ) => () => void;
  };

function getEditorHistoryPort(
  editor: unknown
): ExtendedHistoryPort | undefined {
  if (!isObj(editor)) return undefined;
  return (
    editor as {
      readonly getPort?: (
        token: typeof HistoryReplayPort
      ) => ExtendedHistoryPort | undefined;
    }
  ).getPort?.(HistoryReplayPort);
}

function historyReads(getPort: () => ExtendedHistoryPort | undefined) {
  const canRedo = (options?: Readonly<Record<string, unknown>>) =>
    getPort()?.canRedo(options) ?? false;
  const canUndo = (options?: Readonly<Record<string, unknown>>) =>
    getPort()?.canUndo(options) ?? false;
  return {
    canRedo,
    canUndo,
    hasRedo: canRedo,
    hasUndo: canUndo,
    pending: () => getPort()?.pending?.() ?? null,
  };
}

/**
 * Linear undo/redo plugin for Plate editors (0 B of collaborative rebasing).
 * Automatically upgrades when `CollabHistoryPlugin` or `SyncPlugin` is installed.
 */
export const PlateHistoryPlugin =
  /*#__PURE__*/
  withFullPluginHooks(LinearHistoryPlugin).extend({
    options: LinearHistoryPlugin.defaultOptions,
    activate(ctx) {
      const store = ctx.state as StateStore<HistoryConfig>;
      liveHistoryConfig.set(ctx.editor, store);
      const { maxDepth, mergeWindowMs, initialState } = ctx.options as Required<
        Pick<HistoryOptions, 'maxDepth' | 'mergeWindowMs'>
      > & {
        initialState?: Record<string, unknown>;
      };
      store.set({ maxDepth, newBatchDelay: mergeWindowMs, ...initialState });
    },
    initialState: {
      ignoredOrigins: null as readonly string[] | null,
      maxDepth: 100,
      newBatchDelay: 500,
      trackedOrigins: null as readonly string[] | null,
    },
    api: ({ editor }) => {
      const getPort = () => getEditorHistoryPort(editor);
      return {
        ...historyReads(getPort),
        clear: () => {
          getPort()?.clear();
        },
        record: (
          effect: unknown,
          value: unknown,
          options?: Readonly<Record<string, unknown>>
        ): HistoryRecordResult =>
          getPort()?.record?.(effect, value, options) ?? {
            status: 'skipped',
          },
        recordEffect: (label: string, undo: () => void, redo: () => void) => {
          getPort()?.recordEffect?.(label, undo, redo);
        },
        redo: (options?: Readonly<Record<string, unknown>>): HistoryResult => {
          const port = getPort();
          if (!port) return { status: 'empty' };
          if (port.redoResult) return port.redoResult(options);
          return port.redo() ? { status: 'applied' } : { status: 'empty' };
        },
        register: <T = any>(
          effect: unknown,
          options: HistoryEffectRegistration<T>
        ) => getPort()?.register?.(effect, options) ?? NOOP_EFFECT,
        restore: (snapshot: HistorySnapshot): boolean =>
          getPort()?.restore?.(snapshot) ?? false,
        revert: (
          target: unknown,
          options?: Readonly<Record<string, unknown>>
        ): HistoryResult =>
          getPort()?.revert?.(target, options) ?? { status: 'empty' },
        subscribeReplayOutcome: (
          listener: (event: HistoryReplayOutcomeEvent) => void
        ): (() => void) =>
          getPort()?.subscribeReplayOutcome?.(listener) ?? NOOP_EFFECT,
        undo: (options?: Readonly<Record<string, unknown>>): HistoryResult => {
          const port = getPort();
          if (!port) return { status: 'empty' };
          if (port.undoResult) return port.undoResult(options);
          return port.undo() ? { status: 'applied' } : { status: 'empty' };
        },
      };
    },
    read: ({ editor }) => historyReads(() => getEditorHistoryPort(editor)),
  });
