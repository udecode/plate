import type { CommandArgument } from '@/registry/components/editor/command-arguments';
import {
  formatPromptMention,
  parsePromptMessage,
} from '@/registry/components/editor/prompt-message';

export type Severity = 'high' | 'low' | 'medium';

export type Finding = { severity?: Severity; text: string };

export type ActiveCommand = { detail: string; name: 'review' | 'summarize' };

export type AssistantMessage = {
  findings: readonly Finding[];
  id: string;
  role: 'assistant';
  sources: readonly string[];
  summary: string;
  title: string;
};

export type Message =
  | { command?: ActiveCommand; id: string; role: 'user'; text: string }
  | AssistantMessage;

export const CONTEXT_GROUPS = [
  {
    id: 'files',
    items: [
      {
        description: 'src/api/billing-webhook.ts',
        group: 'Files',
        label: 'billing-webhook.ts',
        preview: `const event = stripe.webhooks.constructEvent(body, signature, secret);

if (await seen.has(event.id)) return res.status(200).end();
await handle(event);
await seen.add(event.id, { ttl: 3600 });`,
        ref: 'file:src/api/billing-webhook.ts',
      },
      {
        description: 'src/api/checkout-session.ts',
        group: 'Files',
        label: 'checkout-session.ts',
        preview: `for (let attempt = 1; attempt <= 3; attempt++) {
  const res = await createSession(params, { idempotencyKey });
  if (res.ok || res.status !== 409) return res;
  await sleep(250 * 2 ** attempt);
}`,
        ref: 'file:src/api/checkout-session.ts',
      },
    ],
    label: 'Files',
  },
  {
    id: 'diffs',
    items: [
      {
        description: '+94 -12 across 3 files',
        group: 'Diffs',
        label: 'PR #418 · Webhook retries',
        preview: `- await handle(event);
+ if (await seen.has(event.id)) return;
+ await handle(event);
+ await seen.add(event.id, { ttl: 3600 });`,
        ref: 'diff:pr-418',
      },
    ],
    label: 'Diffs',
  },
  {
    id: 'docs',
    items: [
      {
        description: 'Payments Architecture',
        group: 'Docs',
        label: 'Checkout API Spec',
        preview:
          "Every POST must send an Idempotency-Key. Keys stay valid for 72 hours to cover Stripe's 3-day retry window, and a repeated key returns the original response.",
        ref: 'doc:checkout-api-spec',
      },
      {
        description: 'On-call Guide',
        group: 'Docs',
        label: 'Incident Runbook',
        preview: `1. Pause the webhook consumer.
2. Replay failed events from the Stripe dashboard.
3. Confirm ledger totals before resuming.`,
        ref: 'doc:incident-runbook',
      },
    ],
    label: 'Docs',
  },
  {
    id: 'people',
    items: [
      {
        description: 'Payments Lead',
        group: 'People',
        label: 'Maya Lin',
        ref: 'person:maya-lin',
      },
      {
        description: 'Security Engineering',
        group: 'People',
        label: 'David Park',
        ref: 'person:david-park',
      },
    ],
    label: 'People',
  },
];

export const ALL_CONTEXT_ITEMS = CONTEXT_GROUPS.flatMap((group) => group.items);

export const contextItem = (ref: string) =>
  ALL_CONTEXT_ITEMS.find((item) => item.ref === ref);

const FOCUS_OPTIONS = [
  { label: 'Security & ACLs', value: 'security' },
  { label: 'Reliability', value: 'reliability' },
  { label: 'Performance', value: 'performance' },
];

const LENGTH_OPTIONS = [
  { label: 'Concise bullets', value: 'concise' },
  { label: 'Executive brief', value: 'executive' },
];

const optionLabel = (
  options: ReadonlyArray<{ label: string; value: string }>,
  value: string
) => options.find((option) => option.value === value)?.label ?? value;

const REVIEW_ARGUMENTS: readonly CommandArgument[] = [
  {
    defaultValue: 'security',
    label: 'Focus',
    name: 'focus',
    options: FOCUS_OPTIONS,
    required: true,
    type: 'select',
  },
  {
    label: 'Notes',
    name: 'notes',
    placeholder: 'Anything specific to check?',
    type: 'text',
  },
];

const SUMMARIZE_ARGUMENTS: readonly CommandArgument[] = [
  {
    defaultValue: 'concise',
    label: 'Length',
    name: 'length',
    options: LENGTH_OPTIONS,
    required: true,
    type: 'select',
  },
];

/** The `/` commands; the demo adds their icons and run handlers. */
export const AGENT_COMMANDS = [
  {
    arguments: REVIEW_ARGUMENTS,
    description: 'Review the attached context',
    group: 'Agent',
    keywords: ['audit', 'check'],
    label: 'Review',
    name: 'review',
  },
  {
    arguments: SUMMARIZE_ARGUMENTS,
    description: 'Summarize the attached docs and diffs',
    group: 'Agent',
    keywords: ['tldr', 'brief'],
    label: 'Summarize',
    name: 'summarize',
  },
];

export const activeCommandFor = (
  name: string,
  args: Record<string, string>
): ActiveCommand =>
  name === 'summarize'
    ? { detail: optionLabel(LENGTH_OPTIONS, args.length), name: 'summarize' }
    : { detail: optionLabel(FOCUS_OPTIONS, args.focus), name: 'review' };

const FINDINGS: Record<string, readonly Finding[]> = {
  'diff:pr-418': [
    {
      severity: 'low',
      text: 'Backoff caps at 32 seconds with no jitter, so retries from one outage land in bursts.',
    },
  ],
  'doc:checkout-api-spec': [
    {
      severity: 'high',
      text: 'The spec promises a 72-hour idempotency window. Raise the key TTL from 3,600 to 259,200 seconds to match it.',
    },
  ],
  'doc:incident-runbook': [
    {
      severity: 'low',
      text: 'Step 2 replays events the dedup table may still hold. Clear their IDs first, or the replay is skipped.',
    },
  ],
  'file:src/api/billing-webhook.ts': [
    {
      severity: 'high',
      text: 'Dedup keys expire after 1 hour, but Stripe retries for up to 3 days. A late retry runs the handler twice.',
    },
    {
      severity: 'medium',
      text: 'The event ID is saved after the handler runs, so two concurrent deliveries both pass the check. Claim it first with SET NX.',
    },
  ],
  'file:src/api/checkout-session.ts': [
    {
      severity: 'medium',
      text: 'A 409 means the idempotency key is already in use. Surface it to the caller instead of retrying with the same key.',
    },
  ],
};

export const SEED_MESSAGES: readonly Message[] = [
  {
    id: 'seed-user-runbook',
    role: 'user',
    text: `Check ${formatPromptMention({ label: 'Incident Runbook', ref: 'doc:incident-runbook' })} before we ship`,
  },
  {
    findings: [
      {
        text: 'Pauses the webhook consumer before replaying failed events from Stripe.',
      },
      {
        text: 'Verifies ledger totals before resuming traffic, though replay still depends on clearing cached event IDs first.',
      },
    ],
    id: 'seed-assistant-runbook',
    role: 'assistant',
    sources: ['doc:incident-runbook'],
    summary: 'The on-call recovery steps are short and mostly safe to run.',
    title: 'Runbook check',
  },
  {
    id: 'seed-user',
    role: 'user',
    text: `Summarize ${formatPromptMention({ label: 'PR #418 · Webhook retries', ref: 'diff:pr-418' })}`,
  },
  {
    findings: [
      {
        text: 'Retries failed webhook deliveries with exponential backoff, up to 6 attempts.',
      },
      {
        text: 'Skips events whose ID was already processed, using a Redis set.',
      },
      { text: 'Verifies the Stripe signature before the body is parsed.' },
    ],
    id: 'seed-assistant',
    role: 'assistant',
    sources: ['diff:pr-418'],
    summary: 'This PR makes the billing webhook safe to retry.',
    title: 'Summary',
  },
  {
    id: 'seed-user-checkout',
    role: 'user',
    text: `Does ${formatPromptMention({ label: 'checkout-session.ts', ref: 'file:src/api/checkout-session.ts' })} retry the same way?`,
  },
  {
    findings: [
      {
        text: 'Retries up to 3 times with exponential backoff: 500 ms, 1 s, then 2 s.',
      },
      {
        text: 'Reuses one Idempotency-Key across attempts, so Stripe never creates a second session.',
      },
      {
        text: 'Only a 409 triggers a retry, and a 409 means the key is still in use, so each retry hits the same conflict.',
      },
    ],
    id: 'seed-assistant-checkout',
    role: 'assistant',
    sources: ['file:src/api/checkout-session.ts'],
    summary: 'Checkout retries are bounded, but they retry the wrong status.',
    title: 'Checkout retries',
  },
];

export const INITIAL_DRAFT = `Check ${formatPromptMention({ label: 'billing-webhook.ts', ref: 'file:src/api/billing-webhook.ts' })} against ${formatPromptMention({ label: 'Checkout API Spec', ref: 'doc:checkout-api-spec' })} for retry edge cases`;

export const INITIAL_COMMAND: ActiveCommand | null = {
  detail: 'Security & ACLs',
  name: 'review',
};

const SUBMIT_LABELS = { review: 'Run review', summarize: 'Summarize' };

export const submitLabel = (command: ActiveCommand | null) =>
  command ? SUBMIT_LABELS[command.name] : 'Send';

export const appendToDraft = (draft: string, text: string) =>
  draft.trim() ? `${draft.trimEnd()} ${text}` : text;

export const mentionToken = (item: { label?: string; ref: string }) =>
  `${formatPromptMention(item)} `;

const countSources = (count: number) =>
  `${count} ${count === 1 ? 'source' : 'sources'}`;

export const draftSourcesLabel = (draft: string) => {
  const count = mentionRefs(draft).length;

  return count > 0 ? countSources(count) : null;
};

export const mentionRefs = (text: string) => [
  ...new Set(
    parsePromptMessage(text).flatMap((part) =>
      part.type === 'mention' ? [part.ref] : []
    )
  ),
];

/** Splits a stored prompt into parts keyed by their source offset. */
export const keyedPromptParts = (
  text: string
): Array<{ key: string; ref: string } | { key: string; text: string }> => {
  let cursor = 0;

  return parsePromptMessage(text).map((part) => {
    const key = `${part.type}-${cursor}`;

    if (part.type === 'mention') {
      cursor += part.ref.length + part.label.length + 1;

      return { key, ref: part.ref };
    }

    const content =
      part.type === 'cite' ? (part.cite.comment ?? part.cite.text) : part.text;

    cursor += content.length + 1;

    return { key, text: content };
  });
};

const joinLabels = (labels: readonly string[]) =>
  labels.length <= 1
    ? (labels[0] ?? '')
    : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;

const SEVERITY_ORDER: readonly Severity[] = ['high', 'medium', 'low'];

const severityRank = (severity?: Severity) =>
  severity ? SEVERITY_ORDER.indexOf(severity) : SEVERITY_ORDER.length;

const composeReply = (
  text: string,
  command: ActiveCommand | null
): AssistantMessage => {
  const refs = mentionRefs(text);
  const labels = refs.map((ref) => contextItem(ref)?.label ?? ref);
  const findings = refs
    .flatMap((ref) => FINDINGS[ref] ?? [])
    .toSorted((a, b) => severityRank(a.severity) - severityRank(b.severity));
  const subject = labels.length > 0 ? joinLabels(labels) : 'this release';
  const summarize = command?.name === 'summarize';

  return {
    findings:
      findings.length > 0
        ? findings
        : [{ text: 'No blocking issues. The release looks ready to ship.' }],
    id: crypto.randomUUID(),
    role: 'assistant',
    sources: refs,
    summary: summarize
      ? `Here is what stands out in ${subject}.`
      : `Reviewed ${subject}${command ? ` (${command.detail})` : ''}.`,
    title: summarize
      ? 'Summary'
      : `${findings.length} ${findings.length === 1 ? 'finding' : 'findings'}`,
  };
};

/** Turns a submitted prompt into its user message, the agent's reply and the status shown while it thinks. */
export const askAgent = (text: string, command: ActiveCommand | null) => {
  const question: Message = {
    command: command ?? undefined,
    id: crypto.randomUUID(),
    role: 'user',
    text,
  };
  const reply = composeReply(text, command);
  const status =
    reply.sources.length > 0
      ? `Reading ${countSources(reply.sources.length)}…`
      : 'Reviewing the release…';

  return { question, reply, status };
};
