import type { PromptStashAttachment } from './drafts';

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

type PromptQueueStep = Readonly<{
  effect?: PromptQueueEffect;
  state: PromptQueueState;
}>;

const MAX_QUEUE_ITEMS = 100;
const MAX_RECENT_MUTATION_IDS = 128;

/** Creates an empty queue. Without an active run, a submitted prompt starts one. */
export const createPromptQueueState = (
  followUpBehavior: 'queue' | 'steer' = 'queue'
): PromptQueueState => ({
  activeRunId: null,
  followUpBehavior,
  inFlightSteer: null,
  items: [],
  nextOrdinal: 1,
  recentMutationIds: [],
  stopReachedRun: false,
});

type RejectReason = Extract<PromptQueueEffect, { type: 'rejected' }>['reason'];

const reject = (
  state: PromptQueueState,
  reason: RejectReason
): PromptQueueStep => ({ effect: { reason, type: 'rejected' }, state });

const remember = (state: PromptQueueState, id: string | undefined) =>
  id
    ? [...state.recentMutationIds, id].slice(-MAX_RECENT_MUTATION_IDS)
    : state.recentMutationIds;

/** Sends an item into the active run, which takes one steer at a time and no slash command. */
function steer(
  state: PromptQueueState,
  runId: string,
  item: PromptQueueItem & { deliveryId: string },
  next: Partial<PromptQueueState>,
  order: readonly RejectReason[]
): PromptQueueStep {
  const refusals: Partial<Record<RejectReason, boolean>> = {
    'slash-command': item.message.trimStart().startsWith('/'),
    'steer-in-flight': state.inFlightSteer !== null,
    'stop-reached-run': state.stopReachedRun,
  };
  const refusal = order.find((reason) => refusals[reason]);
  if (refusal) return reject(state, refusal);
  return {
    effect: {
      deliveryId: item.deliveryId,
      item,
      runId,
      type: 'dispatch-steer',
    },
    state: { ...state, ...next, inFlightSteer: item },
  };
}

/** Puts a steer that the run never read back before the prompts that came after it. */
function recoverSteer(
  items: readonly PromptQueueItem[],
  { deliveryId: _delivered, ...steered }: PromptQueueItem,
  nextOrdinal: number
) {
  const item: PromptQueueItem = { ...steered, recovered: true };
  const ordinal = item.steerFollowUpAfterOrdinal ?? nextOrdinal;
  const isEarlier = (other: PromptQueueItem) =>
    (other.steerFollowUpAfterOrdinal ?? Number.MAX_SAFE_INTEGER) < ordinal;
  return {
    item,
    items: [
      ...items.filter(isEarlier),
      item,
      ...items.filter((other) => !isEarlier(other)),
    ],
  };
}

function endRun(
  state: PromptQueueState,
  lastConsumed: string | undefined
): PromptQueueStep {
  const { inFlightSteer, items, nextOrdinal, stopReachedRun } = state;
  const idle: PromptQueueState = {
    ...state,
    activeRunId: null,
    inFlightSteer: null,
    stopReachedRun: false,
  };
  if (inFlightSteer && inFlightSteer.deliveryId !== lastConsumed) {
    const recovered = recoverSteer(items, inFlightSteer, nextOrdinal);
    return {
      effect: { item: recovered.item, type: 'requeued-unread-steer' },
      state: { ...idle, items: recovered.items },
    };
  }
  const [item, ...rest] = items;
  if (stopReachedRun || !item) return { state: idle };
  return {
    effect: { item, type: 'dispatch-foreground' },
    state: { ...idle, items: rest },
  };
}

function promote(
  state: PromptQueueState,
  action: Extract<PromptQueueAction, { type: 'promote-next' }>
): PromptQueueStep {
  const index = action.itemId
    ? state.items.findIndex((item) => item.id === action.itemId)
    : 0;
  const target = state.items[index];
  if (!target) return { state };
  const item: PromptQueueItem = {
    ...target,
    clientMutationId: action.clientMutationId ?? target.clientMutationId,
  };
  const next = {
    items: state.items.toSpliced(index, 1),
    recentMutationIds: remember(state, action.clientMutationId),
  };
  if (!state.activeRunId) {
    return {
      effect: { item, type: 'dispatch-foreground' },
      state: { ...state, ...next },
    };
  }
  return steer(
    state,
    state.activeRunId,
    { ...item, deliveryId: action.deliveryId },
    next,
    ['stop-reached-run', 'steer-in-flight', 'slash-command']
  );
}

function submit(
  state: PromptQueueState,
  action: Extract<PromptQueueAction, { type: 'submit' }>
): PromptQueueStep {
  const ordinal = state.nextOrdinal;
  const item: PromptQueueItem = {
    ...action.item,
    clientMutationId: action.clientMutationId,
    steerFollowUpAfterOrdinal: ordinal,
  };
  const next = {
    nextOrdinal: ordinal + 1,
    recentMutationIds: remember(state, action.clientMutationId),
  };
  if (!state.activeRunId) {
    return {
      effect: { item, type: 'dispatch-foreground' },
      state: { ...state, ...next },
    };
  }

  const { mode = 'default' } = action;
  const isSteer =
    mode === 'steer' ||
    (mode === 'default' && state.followUpBehavior === 'steer') ||
    (mode === 'alternate' && state.followUpBehavior === 'queue');
  if (isSteer) {
    const deliveryId =
      action.deliveryId ?? `steer-${ordinal}-${action.item.id}`;
    return steer(state, state.activeRunId, { ...item, deliveryId }, next, [
      'slash-command',
      'stop-reached-run',
      'steer-in-flight',
    ]);
  }
  if (state.items.length >= MAX_QUEUE_ITEMS) return reject(state, 'queue-full');
  return { state: { ...state, ...next, items: [...state.items, item] } };
}

/**
 * Decides what happens to each prompt sent while a run is active: it waits, or
 * it steers the run. A retry with the same `clientMutationId` counts once, and
 * a steer that the run never read returns to the queue in its old place.
 */
export function reducePromptQueue(
  state: PromptQueueState,
  action: PromptQueueAction
): PromptQueueStep {
  if (
    'clientMutationId' in action &&
    action.clientMutationId &&
    state.recentMutationIds.includes(action.clientMutationId)
  ) {
    return reject(state, 'duplicate-mutation');
  }
  switch (action.type) {
    case 'ack-steer': {
      return state.activeRunId === action.runId &&
        state.inFlightSteer?.deliveryId === action.deliveryId
        ? { state: { ...state, inFlightSteer: null } }
        : { state };
    }
    case 'edit-latest': {
      const item = state.items.at(-1);
      if (!item) return { state };
      return {
        effect: { item, type: 'load-into-composer' },
        state: { ...state, items: state.items.slice(0, -1) },
      };
    }
    case 'promote-next': {
      return promote(state, action);
    }
    case 'remove': {
      const items = state.items.filter((item) => item.id !== action.itemId);
      return { state: { ...state, items } };
    }
    case 'run-ended': {
      return state.activeRunId === action.runId
        ? endRun(state, action.lastConsumedSteerDeliveryId)
        : { state };
    }
    case 'run-started': {
      return {
        state: {
          ...state,
          activeRunId: action.runId,
          inFlightSteer: null,
          stopReachedRun: false,
        },
      };
    }
    case 'set-behavior': {
      return { state: { ...state, followUpBehavior: action.behavior } };
    }
    case 'stop-reached-run': {
      return state.activeRunId === action.runId
        ? { state: { ...state, stopReachedRun: true } }
        : { state };
    }
    case 'submit': {
      return submit(state, action);
    }
    default: {
      if (!state.items.some((item) => item.id === action.itemId)) {
        return { state };
      }
      const { itemId, type: _type, ...patch } = action;
      const defined = Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined)
      );
      const items = state.items.map((item) =>
        item.id === itemId ? { ...item, ...defined } : item
      );
      return { state: { ...state, items } };
    }
  }
}
