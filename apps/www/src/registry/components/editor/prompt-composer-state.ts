import {
  applyPromptSlotValues,
  type PromptDraftSnapshot,
  type PromptQueueAction,
  type PromptQueueEffect,
  type PromptQueueItem,
  type PromptQueueState,
  type PromptSlotSpec,
  type PromptStashEntry,
  pushPromptStash,
  validatePromptSlots,
} from 'platejs/ai/prompt';
import type * as React from 'react';

import type {
  PromptComposerAttachment,
  PromptComposerItem,
} from './prompt-composer-attachments';

export const EMPTY_NAMES: readonly string[] = [];
export const EMPTY_SLOTS: readonly PromptSlotSpec[] = [];
export const EMPTY_VALUES: Readonly<Record<string, string>> = {};

/** Options for the unified `usePromptComposer` state owner. */
export type PromptComposerOptions = Readonly<{
  /** Enable `Cmd/Ctrl+S` draft stashing; opt-in for hosts that render `PromptStashDrawer`. */
  enableStash?: boolean;
  followUpBehavior?: 'queue' | 'steer';
  foldLines?: number;
  foldMaxChars?: number;
  initialFiles?: readonly File[];
  initialHistory?: readonly PromptDraftSnapshot[];
  initialMessage?: string;
  initialPinned?: readonly string[];
  initialWebSearch?: boolean;
  pasteFilename?: string;
  slots?: readonly PromptSlotSpec[];
  status?: 'error' | 'ready' | 'streaming' | 'submitted';
  onFocus?: () => void;
  onQueueEffect?: (effect: PromptQueueEffect) => void;
  onSend?: (item: PromptComposerItem, steer: boolean) => Promise<void> | void;
  onStash?: (snapshot: PromptDraftSnapshot) => boolean | void;
}>;

/** Unified draft state owned by `usePromptComposer`. */
export type PromptComposerDraftState = Readonly<{
  activeSlot: string | null;
  attachments: readonly PromptComposerAttachment[];
  message: string;
  missing: readonly string[];
  pinned: readonly string[];
  slotValues: Readonly<Record<string, string>>;
}>;

/** Mutable non-render refs shared by `usePromptComposer` event handlers and effects. */
export type PromptComposerRefs = {
  awaitingTurn: boolean;
  editingId: string | null;
  editStash: PromptDraftSnapshot | null;
  manualStreaming: boolean;
  queue: PromptQueueState;
  resetEpoch: number;
  sending: boolean;
  seq: number;
};

type SendRecoveryMeta = Readonly<{
  foregroundItem?: PromptComposerItem;
  steer?: Readonly<{
    deliveryId: string;
    queueItem: PromptComposerItem;
    runId: string;
  }>;
}>;

export type PromptSendContext = Readonly<{
  commitQueue: (next: PromptQueueState) => void;
  onFocus?: () => void;
  onSend?: (item: PromptComposerItem, steer: boolean) => Promise<void> | void;
  reduce: (action: PromptQueueAction) => PromptQueueEffect | undefined;
  refs: React.RefObject<PromptComposerRefs>;
  restore: (
    snapshot: PromptQueueItem | PromptStashEntry | PromptDraftSnapshot | null
  ) => void;
  setPaused: (paused: boolean) => void;
  setSending: (sending: boolean) => void;
}>;

/** Generates a monotonically increasing event-scoped ID. */
export const nextPromptComposerId = (
  refs: React.RefObject<PromptComposerRefs>,
  prefix: string
): string => {
  refs.current.seq += 1;
  return `${prefix}-${Date.now()}-${refs.current.seq}`;
};

/** Converts any snapshot or queue item into a fresh `PromptComposerDraftState`. */
export const toDraftState = (
  snapshot?: PromptQueueItem | PromptStashEntry | PromptDraftSnapshot | null
): PromptComposerDraftState => ({
  activeSlot: null,
  attachments:
    (snapshot?.attachments as readonly PromptComposerAttachment[]) ?? [],
  message: snapshot?.message ?? '',
  missing: EMPTY_NAMES,
  pinned: snapshot?.pinnedSkillIds ?? EMPTY_NAMES,
  slotValues: snapshot?.slotValues ?? EMPTY_VALUES,
});

/** Builds initial `PromptComposerDraftState` from hook options and attachment stubs. */
export const createInitialDraftState = (
  options: PromptComposerOptions,
  attachments: readonly PromptComposerAttachment[]
): PromptComposerDraftState => ({
  activeSlot: null,
  attachments,
  message: options.initialMessage ?? '',
  missing: EMPTY_NAMES,
  pinned: options.initialPinned ?? EMPTY_NAMES,
  slotValues: EMPTY_VALUES,
});

/** Extracts a serializable `PromptDraftSnapshot` from the active draft state. */
export const toDraftSnapshot = (
  state: PromptComposerDraftState,
  message?: string
): PromptDraftSnapshot => ({
  attachments: state.attachments,
  message: message ?? state.message,
  pinnedSkillIds: state.pinned,
  slotValues: state.slotValues,
});

/** Validates required slots, interpolates values, and builds a composer item. */
export const buildPromptComposerItem = (
  state: PromptComposerDraftState,
  slots: readonly PromptSlotSpec[],
  id: string
): Readonly<{
  item: PromptComposerItem | null;
  missing: readonly string[];
}> => {
  const check = validatePromptSlots(state.message, state.slotValues, slots);
  if (!check.ok) return { item: null, missing: check.missing };
  const message = applyPromptSlotValues(
    state.message,
    state.slotValues,
    slots
  ).trim();
  if (!message && state.attachments.length === 0) {
    return { item: null, missing: check.missing };
  }
  return {
    item: {
      attachments: state.attachments,
      createdAt: Date.now(),
      id,
      message,
      pinnedSkillIds: state.pinned,
      slotValues: state.slotValues,
    },
    missing: check.missing,
  };
};

/** Pushes the active draft onto the stash stack and returns the updated entries. */
export const pushComposerDraftToStash = (
  draftState: PromptComposerDraftState,
  stash: readonly PromptStashEntry[],
  id: string,
  onStash?: (snapshot: PromptDraftSnapshot) => boolean | void
): readonly PromptStashEntry[] | null => {
  const snapshot = toDraftSnapshot(draftState);
  if (onStash?.(snapshot) === false) return null;
  const result = pushPromptStash(stash, {
    ...snapshot,
    createdAt: Date.now(),
    id,
  });
  return result.ok ? result.entries : null;
};

/** Recovers a rejected foreground or steer dispatch back to the head of the queue. */
export const recoverRejectedPromptSend = (
  current: PromptQueueState,
  meta?: SendRecoveryMeta
): { nextState: PromptQueueState; pauseQueue: boolean } | null => {
  if (meta?.steer) {
    if (current.inFlightSteer?.deliveryId !== meta.steer.deliveryId) {
      return null;
    }
    const recovered: PromptQueueItem = Object.freeze({
      ...meta.steer.queueItem,
      deliveryId: undefined,
      recovered: true,
    });
    return {
      nextState: Object.freeze({
        ...current,
        inFlightSteer: null,
        items: Object.freeze([recovered, ...current.items]),
      }),
      pauseQueue: false,
    };
  }
  if (
    meta?.foregroundItem &&
    !current.items.some((entry) => entry.id === meta.foregroundItem?.id)
  ) {
    return {
      nextState: Object.freeze({
        ...current,
        items: Object.freeze([meta.foregroundItem, ...current.items]),
      }),
      pauseQueue: true,
    };
  }
  return null;
};

const dispatchPromptSend = (
  item: PromptComposerItem,
  isSteer: boolean,
  meta: SendRecoveryMeta | undefined,
  ctx: PromptSendContext
): boolean => {
  if (!ctx.onSend || ctx.refs.current.sending) return false;
  const epoch = ctx.refs.current.resetEpoch;
  ctx.refs.current.sending = true;
  if (!isSteer) ctx.refs.current.awaitingTurn = true;
  ctx.setSending(true);
  ctx.setPaused(false);
  const { onSend } = ctx;
  void Promise.resolve()
    .then(() => onSend(item, isSteer))
    .then(
      () => {
        if (ctx.refs.current.resetEpoch !== epoch) return;
        if (meta?.steer) {
          ctx.reduce({
            deliveryId: meta.steer.deliveryId,
            runId: meta.steer.runId,
            type: 'ack-steer',
          });
        }
      },
      () => {
        if (ctx.refs.current.resetEpoch !== epoch) return;
        if (!isSteer) ctx.refs.current.awaitingTurn = false;
        const recovered = recoverRejectedPromptSend(
          ctx.refs.current.queue,
          meta
        );
        if (recovered) {
          ctx.commitQueue(recovered.nextState);
          if (recovered.pauseQueue) ctx.setPaused(true);
        }
      }
    )
    .finally(() => {
      if (ctx.refs.current.resetEpoch !== epoch) return;
      ctx.refs.current.sending = false;
      ctx.setSending(false);
    });
  return true;
};

/** Executes a reducer side effect against the host's `onSend` or composer draft. */
export const deliverPromptQueueEffect = (
  effect: PromptQueueEffect | undefined,
  ctx: PromptSendContext
): boolean => {
  if (!effect) return false;
  if (effect.type === 'dispatch-foreground') {
    const item = effect.item as PromptComposerItem;
    return dispatchPromptSend(item, false, { foregroundItem: item }, ctx);
  }
  if (effect.type === 'dispatch-steer') {
    const item = effect.item as PromptComposerItem;
    return dispatchPromptSend(
      item,
      true,
      {
        steer: {
          deliveryId: effect.deliveryId,
          queueItem: item,
          runId: effect.runId,
        },
      },
      ctx
    );
  }
  if (effect.type === 'load-into-composer') {
    ctx.restore(effect.item);
    ctx.onFocus?.();
    return true;
  }
  return false;
};

/** Syncs reducer run lifecycle with external `status` (`ready`/`streaming`/`error`). */
export const syncPromptQueueLifecycle = (
  status: 'error' | 'ready' | 'streaming' | 'submitted' | undefined,
  busy: boolean,
  ready: boolean,
  paused: boolean,
  ctx: Readonly<{
    commitQueue: (next: PromptQueueState) => void;
    reduce: (action: PromptQueueAction) => PromptQueueEffect | undefined;
    refs: React.RefObject<PromptComposerRefs>;
  }>
) => {
  if (status === undefined) return;
  const current = ctx.refs.current.queue;
  const { activeRunId } = current;
  if (busy) {
    ctx.refs.current.awaitingTurn = false;
    if (!activeRunId) {
      ctx.reduce({
        runId: nextPromptComposerId(ctx.refs, 'run'),
        type: 'run-started',
      });
    }
    return;
  }
  if (status === 'error') {
    ctx.refs.current.awaitingTurn = false;
    if (!activeRunId) return;
    if (current.inFlightSteer) {
      ctx.reduce({ runId: activeRunId, type: 'run-ended' });
    } else {
      ctx.commitQueue(
        Object.freeze({ ...current, activeRunId: null, stopReachedRun: false })
      );
    }
    return;
  }
  if (ready && activeRunId && paused) {
    ctx.reduce({ runId: activeRunId, type: 'run-ended' });
  }
};

/** Drains the next queued prompt when the host returns to `ready`. */
export const drainReadyPromptQueue = (
  status: 'error' | 'ready' | 'streaming' | 'submitted' | undefined,
  ready: boolean,
  paused: boolean,
  ctx: Readonly<{
    deliverEffect: (effect: PromptQueueEffect | undefined) => boolean;
    reduce: (action: PromptQueueAction) => PromptQueueEffect | undefined;
    refs: React.RefObject<PromptComposerRefs>;
  }>
) => {
  if (
    status === undefined ||
    !ready ||
    paused ||
    ctx.refs.current.editingId !== null ||
    ctx.refs.current.sending ||
    ctx.refs.current.awaitingTurn
  ) {
    return;
  }
  const { activeRunId, items: currentItems } = ctx.refs.current.queue;
  if (activeRunId) {
    ctx.deliverEffect(ctx.reduce({ runId: activeRunId, type: 'run-ended' }));
  } else if (currentItems.length > 0) {
    ctx.deliverEffect(
      ctx.reduce({
        deliveryId: nextPromptComposerId(ctx.refs, 'drain'),
        type: 'promote-next',
      })
    );
  }
};

type PromptActionContext = Readonly<{
  buildItem: (id?: string) => PromptComposerItem | null;
  busy: boolean;
  cancelEdit: () => void;
  commit: (message?: string) => void;
  deliverEffect: (effect: PromptQueueEffect | undefined) => boolean;
  draftState: PromptComposerDraftState;
  hasDraft: boolean;
  hasSend: boolean;
  reduce: (action: PromptQueueAction) => PromptQueueEffect | undefined;
  refs: React.RefObject<PromptComposerRefs>;
}>;

/** Submits the active draft or saves/removes the queued item being edited. */
export const submitPromptDraft = (
  ctx: PromptActionContext
): PromptComposerItem | null => {
  if (ctx.refs.current.editingId !== null) {
    const id = ctx.refs.current.editingId;
    if (ctx.hasDraft) {
      const built = ctx.buildItem(id);
      if (!built) return null;
      ctx.reduce({
        attachments: built.attachments,
        itemId: id,
        message: built.message,
        pinnedSkillIds: built.pinnedSkillIds,
        slotValues: built.slotValues,
        type: 'update-item',
      });
    } else {
      ctx.reduce({ itemId: id, type: 'remove' });
    }
    ctx.cancelEdit();
    return null;
  }
  const item = ctx.buildItem();
  if (!item || !ctx.hasSend) return item;
  if (!ctx.busy && ctx.refs.current.sending) return null;
  const effect = ctx.reduce({ item, mode: 'default', type: 'submit' });
  if (effect?.type === 'rejected') return null;
  if (
    (effect?.type === 'dispatch-foreground' ||
      effect?.type === 'dispatch-steer') &&
    !ctx.deliverEffect(effect)
  ) {
    return null;
  }
  ctx.commit(item.message);
  return item;
};

/** Steers the active draft (or edited queued item) immediately into the active run. */
export const steerPromptDraft = (ctx: PromptActionContext) => {
  if (!ctx.hasSend || !ctx.hasDraft || ctx.refs.current.sending) return;
  const editingExisting = ctx.refs.current.editingId !== null;
  const item = ctx.buildItem(ctx.refs.current.editingId ?? undefined);
  if (!item) return;
  const effect = ctx.reduce({
    deliveryId: nextPromptComposerId(ctx.refs, 'steer'),
    item,
    mode: 'steer',
    type: 'submit',
  });
  if (
    (effect?.type !== 'dispatch-steer' &&
      effect?.type !== 'dispatch-foreground') ||
    !ctx.deliverEffect(effect)
  ) {
    return;
  }
  if (editingExisting) {
    ctx.reduce({ itemId: item.id, type: 'remove' });
    ctx.cancelEdit();
  } else {
    ctx.commit(item.message);
  }
};
