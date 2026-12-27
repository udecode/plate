import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import type { Editor } from '../core/editor-types';
import type { StateStore } from '../core/facets';
import { isString } from '../core/plugin-utils';
import { EDITOR_PLUGIN_STORES, type SessionHost } from '../core/ports';
import type { Commit, Step } from '../core/types';
import {
  type createListenerBus,
  type HistoryConfig,
  type HistoryEntry,
  type HistoryOptions,
  type HistoryReplayOutcomeEvent,
  type HistoryState,
  isPlainObj,
  trimStackToMaxDepth,
} from './types';

export interface HistorySessionContext {
  readonly defs: Map<string, { readonly invert?: (v: unknown) => unknown }>;
  destroyed: boolean;
  dir: 'redo' | 'undo' | null;
  epoch: number;
  readonly historyBus: ReturnType<typeof createListenerBus<[]>>;
  readonly host: SessionHost;
  inReplay: boolean;
  mergeBreak: boolean;
  readonly options: HistoryOptions;
  readonly outcomeBus: ReturnType<
    typeof createListenerBus<[HistoryReplayOutcomeEvent]>
  >;
  pendingReactiveSteps: Step[] | null;
  replayCommitInFlight: boolean;
  readonly replayCommits: WeakMap<
    Commit,
    { readonly direction: 'redo' | 'undo'; readonly epoch: number }
  >;
  replayCommitted: boolean;
  replayEpoch: number;
  readonly state: HistoryState;
  readonly stepArrays: WeakMap<readonly Step[], 'redo' | 'undo'>;
  unsub: (() => void) | null;
}

export const sessionEditor = (ctx: HistorySessionContext): Editor | undefined =>
  ctx.host.getEditor?.() as Editor | undefined;

export const sessionInternals = (ctx: HistorySessionContext) => {
  const ed = sessionEditor(ctx);
  return ed ? EDITOR_INTERNALS.get(ed) : undefined;
};

export const sessionLiveConfig = (
  ctx: HistorySessionContext
): Partial<HistoryConfig> | undefined => {
  const ed = sessionEditor(ctx);
  return (
    (ed
      ? (
          EDITOR_PLUGIN_STORES.get(ed)?.get('history') as
            | StateStore<HistoryConfig>
            | undefined
        )?.get()
      : undefined) ?? ctx.options.initialState
  );
};

export const sessionCanMutate = (ctx: HistorySessionContext): boolean =>
  !ctx.destroyed && (ctx.host.canMutate ? ctx.host.canMutate() : true);

export const sessionRefusalReason = (
  ctx: HistorySessionContext
): string | undefined => {
  const ref = sessionInternals(ctx)?.getLastRefusal?.();
  return isPlainObj(ref) && isString(ref.reason) ? ref.reason : undefined;
};

export const sessionDiscardRedos = (ctx: HistorySessionContext): void => {
  ctx.state.redoStack.length = 0;
  ctx.state.writeGeneration += 1;
};

export const sessionPushCapped = (
  ctx: HistorySessionContext,
  stack: HistoryEntry[],
  entry: HistoryEntry
): void => {
  stack.push(entry);
  trimStackToMaxDepth(stack, ctx.state.maxDepth, ctx.state.provisionalEntries);
};

export const sessionSetPendingDirection = (
  ctx: HistorySessionContext,
  next: 'redo' | 'undo' | null
): void => {
  if (ctx.state.pendingDirection === next) return;
  ctx.state.pendingDirection = next;
  ctx.historyBus.notify();
};

export const sessionClearHistory = (ctx: HistorySessionContext): void => {
  const { state } = ctx;
  ctx.replayEpoch += 1;
  state.clearDeferred?.();
  state.undoStack.length = 0;
  state.redoStack.length = 0;
  state.provisionalEntries.clear();
  ctx.mergeBreak = false;
  state.pendingEffects.length = 0;
  state.writeGeneration += 1;
  ctx.historyBus.notify();
};
