import type { PromptStashAttachment } from './stash-history-paste';

/** Queued or steering follow-up prompt waiting for an active assistant run. */
export type PromptQueueItem = Readonly<{
  attachments?: readonly PromptStashAttachment[];
  clientMutationId?: string;
  createdAt: number;
  deliveryId?: string;
  id: string;
  message: string;
  pinnedSkillIds: readonly string[];
  recovered?: boolean;
  slotValues?: Readonly<Record<string, string>>;
  steerFollowUpAfterOrdinal?: number;
}>;

/** Reducer state governing active runs, queued follow-ups, and single in-flight steer messages. */
export type PromptQueueState = Readonly<{
  activeRunId: string | null;
  followUpBehavior: 'queue' | 'steer';
  inFlightSteer: PromptQueueItem | null;
  items: readonly PromptQueueItem[];
  nextOrdinal: number;
  recentMutationIds: readonly string[];
  stopReachedRun: boolean;
}>;

/** Action union driving enqueue, steer, run lifecycle, reorder, edit, and cancellation transitions. */
export type PromptQueueAction =
  | Readonly<{ behavior: 'queue' | 'steer'; type: 'set-behavior' }>
  | Readonly<{ runId: string; type: 'run-started' }>
  | Readonly<{ runId: string; type: 'stop-reached-run' }>
  | Readonly<{
      lastConsumedSteerDeliveryId?: string;
      runId: string;
      type: 'run-ended';
    }>
  | Readonly<{
      clientMutationId?: string;
      deliveryId?: string;
      item: Omit<
        PromptQueueItem,
        | 'clientMutationId'
        | 'deliveryId'
        | 'recovered'
        | 'steerFollowUpAfterOrdinal'
      >;
      mode?: 'alternate' | 'default' | 'queue' | 'steer';
      type: 'submit';
    }>
  | Readonly<{
      clientMutationId?: string;
      deliveryId: string;
      itemId?: string;
      type: 'promote-next';
    }>
  | Readonly<{ deliveryId: string; runId: string; type: 'ack-steer' }>
  | Readonly<{ type: 'edit-latest' }>
  | Readonly<{
      attachments?: readonly PromptStashAttachment[];
      itemId: string;
      message: string;
      pinnedSkillIds?: readonly string[];
      slotValues?: Readonly<Record<string, string>>;
      type: 'update-item';
    }>
  | Readonly<{ itemId: string; type: 'remove' }>;

/** Side-effect command emitted by the prompt queue reducer for host execution. */
export type PromptQueueEffect =
  | Readonly<{ item: PromptQueueItem; type: 'dispatch-foreground' }>
  | Readonly<{
      deliveryId: string;
      item: PromptQueueItem;
      runId: string;
      type: 'dispatch-steer';
    }>
  | Readonly<{ item: PromptQueueItem; type: 'load-into-composer' }>
  | Readonly<{ item: PromptQueueItem; type: 'requeued-unread-steer' }>
  | Readonly<{
      reason:
        | 'duplicate-mutation'
        | 'queue-full'
        | 'slash-command'
        | 'steer-in-flight'
        | 'stop-reached-run';
      type: 'rejected';
    }>;

const DEFAULT_MAX_QUEUE_ITEMS = 100;
const MAX_RECENT_MUTATION_IDS = 128;

/** Creates an empty prompt queue state with the chosen default follow-up behavior. */
export function createPromptQueueState(
  followUpBehavior: 'queue' | 'steer' = 'queue'
): PromptQueueState {
  return Object.freeze({
    activeRunId: null,
    followUpBehavior,
    inFlightSteer: null,
    items: Object.freeze([]),
    nextOrdinal: 1,
    recentMutationIds: Object.freeze([]),
    stopReachedRun: false,
  });
}

const isSlashCommandMessage = (message: string): boolean =>
  message.trimStart().startsWith('/');

type PromptQueueRejectReason = Extract<
  PromptQueueEffect,
  { readonly type: 'rejected' }
>['reason'];

const reject = (
  state: PromptQueueState,
  reason: PromptQueueRejectReason
): Readonly<{ effect: PromptQueueEffect; state: PromptQueueState }> =>
  Object.freeze({
    effect: Object.freeze({ reason, type: 'rejected' }),
    state,
  });

const appendMutationId = (
  recent: readonly string[],
  clientMutationId: string | undefined
): readonly string[] => {
  if (!clientMutationId) return recent;

  return Object.freeze(
    [...recent, clientMutationId].slice(-MAX_RECENT_MUTATION_IDS)
  );
};

/**
 * Deterministic Queue & Steer state machine shared across MIT client rail and
 * Pro single-row CAS D1/DO Worker. Guards against duplicate retries
 * (`clientMutationId`), steering slash commands, steering after
 * `stopReachedRun`, wrong-run `run-ended` events, and silently dropped unread
 * steers (re-queueing unacknowledged steers ahead of later queued items).
 */
export function reducePromptQueue(
  state: PromptQueueState,
  action: PromptQueueAction
): Readonly<{ effect?: PromptQueueEffect; state: PromptQueueState }> {
  if (action.type === 'set-behavior') {
    return Object.freeze({
      state: Object.freeze({ ...state, followUpBehavior: action.behavior }),
    });
  }

  if (action.type === 'run-started') {
    return Object.freeze({
      state: Object.freeze({
        ...state,
        activeRunId: action.runId,
        inFlightSteer: null,
        stopReachedRun: false,
      }),
    });
  }

  if (action.type === 'stop-reached-run') {
    if (state.activeRunId !== action.runId) {
      return Object.freeze({ state });
    }

    return Object.freeze({
      state: Object.freeze({ ...state, stopReachedRun: true }),
    });
  }

  if (action.type === 'ack-steer') {
    if (
      state.activeRunId !== action.runId ||
      !state.inFlightSteer ||
      state.inFlightSteer.deliveryId !== action.deliveryId
    ) {
      return Object.freeze({ state });
    }

    return Object.freeze({
      state: Object.freeze({ ...state, inFlightSteer: null }),
    });
  }

  if (action.type === 'run-ended') {
    if (state.activeRunId !== action.runId) {
      return Object.freeze({ state });
    }

    const unacked =
      state.inFlightSteer &&
      state.inFlightSteer.deliveryId !== action.lastConsumedSteerDeliveryId
        ? state.inFlightSteer
        : null;

    if (unacked) {
      const recoveredItem: PromptQueueItem = Object.freeze({
        ...unacked,
        deliveryId: undefined,
        recovered: true,
      });
      const targetOrdinal =
        unacked.steerFollowUpAfterOrdinal ?? state.nextOrdinal;
      const before: PromptQueueItem[] = [];
      const after: PromptQueueItem[] = [];

      for (const existing of state.items) {
        const existingOrdinal =
          existing.steerFollowUpAfterOrdinal ?? Number.MAX_SAFE_INTEGER;

        if (existingOrdinal < targetOrdinal) {
          before.push(existing);
        } else {
          after.push(existing);
        }
      }

      const nextItems = Object.freeze([...before, recoveredItem, ...after]);

      return Object.freeze({
        effect: Object.freeze({
          item: recoveredItem,
          type: 'requeued-unread-steer',
        }),
        state: Object.freeze({
          ...state,
          activeRunId: null,
          inFlightSteer: null,
          items: nextItems,
          stopReachedRun: false,
        }),
      });
    }

    if (state.stopReachedRun) {
      return Object.freeze({
        state: Object.freeze({
          ...state,
          activeRunId: null,
          inFlightSteer: null,
          stopReachedRun: false,
        }),
      });
    }

    if (state.items.length > 0) {
      const [nextItem, ...rest] = state.items;

      return Object.freeze({
        effect: Object.freeze({
          item: nextItem,
          type: 'dispatch-foreground',
        }),
        state: Object.freeze({
          ...state,
          activeRunId: null,
          inFlightSteer: null,
          items: Object.freeze(rest),
          stopReachedRun: false,
        }),
      });
    }

    return Object.freeze({
      state: Object.freeze({
        ...state,
        activeRunId: null,
        inFlightSteer: null,
        stopReachedRun: false,
      }),
    });
  }

  if (action.type === 'remove') {
    const nextItems = state.items.filter((item) => item.id !== action.itemId);

    return Object.freeze({
      state: Object.freeze({ ...state, items: Object.freeze(nextItems) }),
    });
  }

  if (action.type === 'edit-latest') {
    const latest = state.items.at(-1);

    if (!latest) {
      return Object.freeze({ state });
    }

    const nextItems = state.items.slice(0, -1);

    return Object.freeze({
      effect: Object.freeze({ item: latest, type: 'load-into-composer' }),
      state: Object.freeze({ ...state, items: Object.freeze(nextItems) }),
    });
  }

  if (action.type === 'update-item') {
    let changed = false;
    const nextItems = state.items.map((item) => {
      if (item.id !== action.itemId) return item;
      changed = true;

      return Object.freeze({
        ...item,
        ...(action.attachments !== undefined
          ? { attachments: action.attachments }
          : {}),
        ...(action.pinnedSkillIds !== undefined
          ? { pinnedSkillIds: action.pinnedSkillIds }
          : {}),
        ...(action.slotValues !== undefined
          ? { slotValues: action.slotValues }
          : {}),
        message: action.message,
      });
    });

    if (!changed) return Object.freeze({ state });

    return Object.freeze({
      state: Object.freeze({ ...state, items: Object.freeze(nextItems) }),
    });
  }

  if (action.type === 'promote-next') {
    if (
      action.clientMutationId &&
      state.recentMutationIds.includes(action.clientMutationId)
    ) {
      return reject(state, 'duplicate-mutation');
    }

    if (state.items.length === 0) return Object.freeze({ state });

    const targetIndex = action.itemId
      ? state.items.findIndex((item) => item.id === action.itemId)
      : 0;

    if (targetIndex < 0) return Object.freeze({ state });

    const target = state.items[targetIndex];
    const rest = [
      ...state.items.slice(0, targetIndex),
      ...state.items.slice(targetIndex + 1),
    ];

    if (!state.activeRunId) {
      const promoted: PromptQueueItem = Object.freeze({
        ...target,
        clientMutationId: action.clientMutationId ?? target.clientMutationId,
      });

      return Object.freeze({
        effect: Object.freeze({ item: promoted, type: 'dispatch-foreground' }),
        state: Object.freeze({
          ...state,
          items: Object.freeze(rest),
          recentMutationIds: appendMutationId(
            state.recentMutationIds,
            action.clientMutationId
          ),
        }),
      });
    }

    if (state.stopReachedRun) return reject(state, 'stop-reached-run');
    if (state.inFlightSteer) return reject(state, 'steer-in-flight');
    if (isSlashCommandMessage(target.message)) {
      return reject(state, 'slash-command');
    }

    const promoted: PromptQueueItem = Object.freeze({
      ...target,
      clientMutationId: action.clientMutationId ?? target.clientMutationId,
      deliveryId: action.deliveryId,
    });

    return Object.freeze({
      effect: Object.freeze({
        deliveryId: action.deliveryId,
        item: promoted,
        runId: state.activeRunId,
        type: 'dispatch-steer',
      }),
      state: Object.freeze({
        ...state,
        inFlightSteer: promoted,
        items: Object.freeze(rest),
        recentMutationIds: appendMutationId(
          state.recentMutationIds,
          action.clientMutationId
        ),
      }),
    });
  }

  // action.type === 'submit'
  if (
    action.clientMutationId &&
    state.recentMutationIds.includes(action.clientMutationId)
  ) {
    return reject(state, 'duplicate-mutation');
  }

  const ordinal = state.nextOrdinal;
  const recentMutationIds = appendMutationId(
    state.recentMutationIds,
    action.clientMutationId
  );

  if (!state.activeRunId) {
    const immediate: PromptQueueItem = Object.freeze({
      ...action.item,
      clientMutationId: action.clientMutationId,
      steerFollowUpAfterOrdinal: ordinal,
    });

    return Object.freeze({
      effect: Object.freeze({ item: immediate, type: 'dispatch-foreground' }),
      state: Object.freeze({
        ...state,
        nextOrdinal: ordinal + 1,
        recentMutationIds,
      }),
    });
  }

  const requestedMode = action.mode ?? 'default';
  const effectiveBehavior: 'queue' | 'steer' =
    requestedMode === 'queue' || requestedMode === 'steer'
      ? requestedMode
      : requestedMode === 'alternate'
        ? state.followUpBehavior === 'queue'
          ? 'steer'
          : 'queue'
        : state.followUpBehavior;

  if (effectiveBehavior === 'steer') {
    if (isSlashCommandMessage(action.item.message)) {
      return reject(state, 'slash-command');
    }
    if (state.stopReachedRun) return reject(state, 'stop-reached-run');
    if (state.inFlightSteer) return reject(state, 'steer-in-flight');

    const deliveryId =
      action.deliveryId ?? `steer-${ordinal}-${action.item.id}`;
    const steerItem: PromptQueueItem = Object.freeze({
      ...action.item,
      clientMutationId: action.clientMutationId,
      deliveryId,
      steerFollowUpAfterOrdinal: ordinal,
    });

    return Object.freeze({
      effect: Object.freeze({
        deliveryId,
        item: steerItem,
        runId: state.activeRunId,
        type: 'dispatch-steer',
      }),
      state: Object.freeze({
        ...state,
        inFlightSteer: steerItem,
        nextOrdinal: ordinal + 1,
        recentMutationIds,
      }),
    });
  }

  if (state.items.length >= DEFAULT_MAX_QUEUE_ITEMS) {
    return reject(state, 'queue-full');
  }

  const queuedItem: PromptQueueItem = Object.freeze({
    ...action.item,
    clientMutationId: action.clientMutationId,
    steerFollowUpAfterOrdinal: ordinal,
  });

  return Object.freeze({
    state: Object.freeze({
      ...state,
      items: Object.freeze([...state.items, queuedItem]),
      nextOrdinal: ordinal + 1,
      recentMutationIds,
    }),
  });
}
