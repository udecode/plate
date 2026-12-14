import {
  createPromptQueueState,
  type PromptQueueAction,
  type PromptQueueEffect,
  type PromptQueueItem,
  type PromptQueueState,
  type PromptSlotSpec,
  reducePromptQueue,
} from 'platejs/ai/prompt';

import type {
  PromptContextSource,
  PromptSkill,
} from '@/registry/components/editor/prompt-editor';
import {
  formatPromptMention,
  parsePromptMessage,
} from '@/registry/components/editor/prompt-message';

export type ChatMessage =
  | Readonly<{
      attachments?: number;
      id: string;
      role: 'user';
      steer?: boolean;
      text: string;
    }>
  | Readonly<{
      id: string;
      points: readonly string[];
      role: 'assistant';
      title: string;
    }>;

export const CONTEXT_SOURCES: readonly PromptContextSource[] = [
  {
    id: 'files',
    items: [
      {
        description: 'src/queue/worker.ts',
        label: 'worker.ts',
        ref: 'file:src/queue/worker.ts',
      },
      {
        description: 'src/queue/backoff.ts',
        label: 'backoff.ts',
        ref: 'file:src/queue/backoff.ts',
      },
      {
        description: 'src/app/layout.tsx',
        label: 'layout.tsx',
        ref: 'file:src/app/layout.tsx',
      },
    ],
    label: 'Files',
  },
  {
    id: 'docs',
    items: [
      {
        description: 'Runbook · Queue incidents',
        label: 'Queue runbook',
        ref: 'doc:queue-runbook',
      },
      {
        description: 'Architecture · Auth flow',
        label: 'Auth flow',
        ref: 'doc:auth-flow',
      },
    ],
    label: 'Docs',
  },
];

export const REF_SOURCES: readonly PromptContextSource[] = [
  {
    id: 'prs',
    items: [
      {
        description: 'Retry backoff on queue worker',
        label: 'pr:418',
        ref: 'pr:418',
      },
      {
        description: 'Cache session lookups in middleware',
        label: 'pr:421',
        ref: 'pr:421',
      },
    ],
    label: 'Pull requests',
  },
  {
    id: 'issues',
    items: [
      {
        description: 'Fix mobile sticky header',
        label: 'issue:192',
        ref: 'issue:192',
      },
      {
        description: 'Flaky retry test on CI',
        label: 'issue:205',
        ref: 'issue:205',
      },
    ],
    label: 'Issues',
  },
];

export const COMMAND_PRESETS = [
  {
    description: 'Review a change for risk and missing tests',
    label: 'Review',
    name: 'review',
    template: '**Review** the change for {{scope}} ',
  },
  {
    description: 'Summarize the thread for a reader',
    label: 'Summarize',
    name: 'summarize',
    template: 'Summarize this thread for {{audience}} ',
  },
] as const;

export const SKILLS: readonly PromptSkill[] = [
  {
    description: 'Flag risky changes and missing coverage',
    label: 'Review',
    name: 'review',
  },
  {
    description: 'Propose a smaller, clearer shape',
    label: 'Refactor',
    name: 'refactor',
  },
  {
    description: 'Write focused tests for the change',
    label: 'Tests',
    name: 'tests',
    template: 'Add tests for {{scope}} ',
  },
  {
    description: 'Draft docs a new teammate can follow',
    label: 'Docs',
    name: 'docs',
  },
];

export const PROMPT_SLOTS: readonly PromptSlotSpec[] = [
  {
    label: 'Scope',
    name: 'scope',
    options: ['retry logic', 'error handling', 'test coverage'],
    required: true,
  },
  { label: 'Audience', name: 'audience', placeholder: 'on-call team' },
];

export const STARTER_PROMPT = `Review ${formatPromptMention({ label: 'pr:418', ref: 'pr:418' })} for {{scope}} in ${formatPromptMention({ label: 'worker.ts', ref: 'file:src/queue/worker.ts' })} and explain it for {{audience}}`;

export const SIMULATED_PROMPT = `Check ${formatPromptMention({ label: 'issue:205', ref: 'issue:205' })} against the retry changes and list likely causes`;

export const VOICE_CUE = 'scratch that';

export const VOICE_ALIASES: Readonly<Record<string, string>> = {
  'next js': 'Next.js',
  'oh auth': 'OAuth',
};

export const VOICE_TERMS = ['Next.js', 'Vite', 'PostgreSQL', 'OAuth'];

export const VOICE_SAMPLES = [
  'check next js route handler scratch that check vite config for oauth middleware',
  'migrate the session table to postgress and add an index on user id',
  'wire next js middleware to refresh the oh auth token before redirect',
];

export const PASTE_FOLD_LINES = 12;

export const PASTE_SAMPLE = `[12:04:11] worker started pid=4182 queue=emails
[12:04:12] job 9f2a picked attempt=1
[12:04:12] job 9f2a failed: ETIMEDOUT upstream=smtp
[12:04:13] backoff scheduled delay=200ms attempt=2
[12:04:13] job 9f2a picked attempt=2
[12:04:14] job 9f2a failed: ETIMEDOUT upstream=smtp
[12:04:14] backoff scheduled delay=400ms attempt=3
[12:04:15] job 9f2a picked attempt=3
[12:04:16] job 9f2a failed: ECONNRESET upstream=smtp
[12:04:16] backoff scheduled delay=800ms attempt=4
[12:04:17] job 9f2a picked attempt=4
[12:04:18] job 9f2a failed: ETIMEDOUT upstream=smtp
[12:04:18] retry budget exhausted, moving 9f2a to dead letter
[12:04:18] worker idle queue=emails depth=0`;

export const SEED_MESSAGES: readonly ChatMessage[] = [
  {
    id: 'seed-user-auth',
    role: 'user',
    text: `Check whether ${formatPromptMention({ label: 'Auth flow', ref: 'doc:auth-flow' })} shares the same SMTP queue`,
  },
  {
    id: 'seed-agent-auth',
    points: [
      'Password-reset and login-link emails enqueue onto the same emails worker.',
      'An upstream timeout storm stalls auth mail right behind bulk notifications.',
    ],
    role: 'assistant',
    title: 'Auth mail shares the queue',
  },
  {
    id: 'seed-user',
    role: 'user',
    text: `Why does ${formatPromptMention({ label: 'worker.ts', ref: 'file:src/queue/worker.ts' })} retry instantly after a timeout?`,
  },
  {
    id: 'seed-agent',
    points: [
      'The catch block re-enqueues with delay 0, so retries hammer the upstream.',
      'Backoff exists in backoff.ts but the worker never calls it.',
    ],
    role: 'assistant',
    title: 'Retries skip the backoff helper',
  },
  {
    id: 'seed-user-runbook',
    role: 'user',
    text: `Does the ${formatPromptMention({ label: 'Queue runbook', ref: 'doc:queue-runbook' })} cover jobs that land in dead letter?`,
  },
  {
    id: 'seed-agent-runbook',
    points: [
      'It covers draining the queue, but not replaying dead-lettered jobs.',
      'No alert fires when a job runs out of retries, so on-call finds out from users.',
    ],
    role: 'assistant',
    title: 'The runbook stops at the retry budget',
  },
  {
    id: 'seed-user-backoff',
    role: 'user',
    text: `Wire ${formatPromptMention({ label: 'backoff.ts', ref: 'file:src/queue/backoff.ts' })} into the worker`,
  },
  {
    id: 'seed-agent-backoff',
    points: [
      'The catch block now waits for nextDelay(attempt) before re-enqueueing.',
      'Delays double from 200ms to 800ms, matching the pasted worker log.',
      'Jobs that exhaust the retry budget still move to dead letter.',
    ],
    role: 'assistant',
    title: 'Backoff wired in',
  },
];

const RUN_MS = 6000;
const STEER_READ_MS = 1800;

const REJECT_COPY = {
  'duplicate-mutation': 'That follow-up was already sent.',
  'no-active-run': 'Nothing is running, so there is nothing to steer.',
  'queue-full': 'The queue is full. Remove an item first.',
  'slash-command': 'Commands can only be queued, not steered.',
  'stop-reached-run': 'The run is stopping, so it can no longer be steered.',
} as const;

const SKILL_REPLIES: Readonly<
  Record<string, Readonly<{ points: readonly string[]; title: string }>>
> = {
  docs: {
    points: [
      'Added a short "Retries" section to the queue runbook.',
      'Linked the backoff table from the incident checklist.',
    ],
    title: 'Docs draft ready',
  },
  refactor: {
    points: [
      'Moved retry policy into one `nextDelay(attempt)` call.',
      'The worker loop now reads top to bottom with no nested catch.',
    ],
    title: 'Refactor proposal',
  },
  review: {
    points: [
      'Backoff caps at 800ms, which is shorter than the upstream timeout.',
      'Jitter is missing, so workers retry in lockstep.',
    ],
    title: 'Review notes',
  },
  tests: {
    points: [
      'Added a fake clock test for 200, 400 and 800ms delays.',
      'Added a dead-letter test once the retry budget runs out.',
    ],
    title: 'Tests added',
  },
};

const replyFor = (
  id: string,
  message: string,
  pinnedSkillIds: readonly string[]
): ChatMessage => {
  const skill = pinnedSkillIds.find((name) => name in SKILL_REPLIES);
  const preset = skill ? SKILL_REPLIES[skill] : undefined;
  const subject = message.replace(/<[^>]+>/g, '').slice(0, 60);

  return {
    id,
    points: preset?.points ?? [
      `Looked into "${subject.trim()}".`,
      'The timeout path retries before the upstream recovers.',
    ],
    role: 'assistant',
    title: preset?.title ?? 'Run finished',
  };
};

export const keyedParts = (text: string) => {
  let cursor = 0;

  return parsePromptMessage(text).map((part) => {
    const key = `${part.type}-${cursor}`;

    cursor +=
      part.type === 'mention'
        ? part.ref.length + part.label.length + 1
        : part.type === 'cite'
          ? part.cite.text.length + (part.cite.comment?.length ?? 0) + 1
          : part.text.length;

    return { key, part };
  });
};

export type AgentSessionSnapshot = Readonly<{
  messages: readonly ChatMessage[];
  notice: string | null;
  queue: PromptQueueState;
}>;

/**
 * Simulated agent run behind the composer: each run lasts `RUN_MS`, and the
 * agent reads a steer `STEER_READ_MS` after it arrives. A steer sent near the
 * end of a run goes unread and returns to the queue as recovered.
 */
export const createAgentSession = () => {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();
  let seq = 0;
  let snapshot: AgentSessionSnapshot = {
    messages: SEED_MESSAGES,
    notice: null,
    queue: createPromptQueueState(),
  };

  const after = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);

    timers.add(timer);
  };
  const set = (patch: Partial<AgentSessionSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  };
  const post = (message: ChatMessage) =>
    set({ messages: [...snapshot.messages, message] });
  const nextId = (prefix: string) => {
    seq += 1;

    return `${prefix}-${seq}`;
  };

  const dispatch = (
    action: PromptQueueAction
  ): PromptQueueEffect | undefined => {
    const { effect, state } = reducePromptQueue(snapshot.queue, action);

    set({ queue: state });
    if (effect?.type === 'dispatch-foreground') start(effect.item);
    if (effect?.type === 'dispatch-steer') {
      const { deliveryId, item, runId } = effect;

      after(STEER_READ_MS, () => {
        if (snapshot.queue.inFlightSteer?.deliveryId !== deliveryId) return;
        dispatch({ deliveryId, runId, type: 'ack-steer' });
        post({ id: item.id, role: 'user', steer: true, text: item.message });
      });
    }
    if (effect?.type === 'requeued-unread-steer') {
      set({
        notice:
          'The run finished before reading your steer, so it is back in the queue.',
      });
    }
    if (effect?.type === 'rejected') {
      set({ notice: REJECT_COPY[effect.reason] });
    }

    return effect;
  };

  function start(item: PromptQueueItem) {
    const runId = nextId('run');

    post({
      attachments: item.attachments?.length,
      id: item.id,
      role: 'user',
      text: item.message,
    });
    dispatch({ runId, type: 'run-started' });
    after(RUN_MS, () => {
      post(replyFor(nextId('reply'), item.message, item.pinnedSkillIds));
      dispatch({ runId, type: 'run-ended' });
    });
  }

  return {
    cancel: () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
    dispatch,
    getSnapshot: () => snapshot,
    /** Sends the next queued item: steers a running agent, or starts a run. */
    sendNext: () => {
      const [head] = snapshot.queue.items;

      if (snapshot.queue.activeRunId) {
        dispatch({ deliveryId: nextId('promote'), type: 'promote-next' });
      } else if (head) {
        dispatch({ itemId: head.id, type: 'remove' });
        start(head);
      }
    },
    simulate: () => {
      dispatch({
        item: {
          createdAt: Date.now(),
          id: nextId('simulated'),
          message: SIMULATED_PROMPT,
          pinnedSkillIds: [],
        },
        type: 'submit',
      });
    },
    submit: (item: PromptQueueItem) => {
      set({ notice: null });

      return dispatch({ clientMutationId: item.id, item, type: 'submit' });
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
};
