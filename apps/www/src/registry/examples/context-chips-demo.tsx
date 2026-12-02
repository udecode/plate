'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  CheckCheckIcon,
  Code2Icon,
  FileCodeIcon,
  FileTextIcon,
  HashIcon,
  PlusIcon,
  SearchIcon,
  SparklesIcon,
  UsersIcon,
  XIcon,
} from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group';
import {
  CommandBar,
  type CommandBarAction,
} from '@/registry/components/editor/command-bar';
import {
  type PromptCommand,
  type PromptContextSource,
  PromptEditor,
} from '@/registry/components/editor/prompt-editor';
import {
  formatPromptMention,
  parsePromptMessage,
} from '@/registry/components/editor/prompt-message';

function renderGroupIcon(group: string | undefined) {
  switch (group) {
    case 'Diffs': {
      return <Code2Icon className="size-3 text-muted-foreground" />;
    }
    case 'Files': {
      return <FileCodeIcon className="size-3 text-muted-foreground" />;
    }
    case 'People': {
      return <UsersIcon className="size-3 text-muted-foreground" />;
    }
    default: {
      return <FileTextIcon className="size-3 text-muted-foreground" />;
    }
  }
}

const CONTEXT_SOURCES: readonly PromptContextSource[] = [
  {
    icon: <FileCodeIcon className="size-3.5" />,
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
    icon: <Code2Icon className="size-3.5" />,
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
    icon: <FileTextIcon className="size-3.5" />,
    id: 'docs',
    items: [
      {
        description: 'Payments Architecture',
        group: 'Docs',
        label: 'Checkout API Spec',
        preview:
          'Every POST must send an Idempotency-Key. Keys stay valid for 24 hours, and a repeated key returns the original response.',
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
    icon: <UsersIcon className="size-3.5" />,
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

const ALL_CONTEXT_ITEMS = CONTEXT_SOURCES.flatMap(
  (source) => source.items ?? []
);

const FOCUS_OPTIONS = [
  { label: 'Security & ACLs', value: 'security' },
  { label: 'Reliability', value: 'reliability' },
  { label: 'Performance', value: 'performance' },
];

const LENGTH_OPTIONS = [
  { label: 'Concise bullets', value: 'concise' },
  { label: 'Executive brief', value: 'executive' },
];

type Severity = 'high' | 'low' | 'medium';

type Finding = { severity?: Severity; text: string };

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
      text: 'The spec promises a 24-hour idempotency window. Raise the key TTL to 86,400 seconds to match it.',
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

type ActiveCommand = { detail: string; name: 'review' | 'summarize' };

type Message =
  | { command?: ActiveCommand; id: string; role: 'user'; text: string }
  | {
      findings: readonly Finding[];
      id: string;
      role: 'assistant';
      sources: readonly string[];
      summary: string;
      title: string;
    };

const SEED_MESSAGES: readonly Message[] = [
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
      {
        text: 'Verifies the Stripe signature before the body is parsed.',
      },
    ],
    id: 'seed-assistant',
    role: 'assistant',
    sources: ['diff:pr-418'],
    summary: 'This PR makes the billing webhook safe to retry.',
    title: 'Summary',
  },
];

const INITIAL_DRAFT = `Check ${formatPromptMention({ label: 'billing-webhook.ts', ref: 'file:src/api/billing-webhook.ts' })} against ${formatPromptMention({ label: 'Checkout API Spec', ref: 'doc:checkout-api-spec' })} for retry edge cases`;

const appendToDraft = (draft: string, text: string) =>
  draft.trim() ? `${draft.trimEnd()} ${text}` : text;

const optionLabel = (
  options: ReadonlyArray<{ label: string; value: string }>,
  value: string
) => options.find((option) => option.value === value)?.label ?? value;

const joinLabels = (labels: readonly string[]) =>
  labels.length <= 1
    ? (labels[0] ?? '')
    : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;

const composeReply = (
  text: string,
  command: ActiveCommand | null
): Extract<Message, { role: 'assistant' }> => {
  const refs = [
    ...new Set(
      parsePromptMessage(text).flatMap((part) =>
        part.type === 'mention' ? [part.ref] : []
      )
    ),
  ];
  const labels = refs.map(
    (ref) => ALL_CONTEXT_ITEMS.find((item) => item.ref === ref)?.label ?? ref
  );
  const findings = refs.flatMap((ref) => FINDINGS[ref] ?? []);
  const subject = labels.length > 0 ? joinLabels(labels) : 'this release';

  return {
    findings:
      findings.length > 0
        ? findings
        : [{ text: 'No blocking issues. The release looks ready to ship.' }],
    id: crypto.randomUUID(),
    role: 'assistant',
    sources: refs,
    summary:
      command?.name === 'summarize'
        ? `Here is what stands out in ${subject}.`
        : `Reviewed ${subject}${command ? ` for ${command.detail.toLowerCase()}` : ''}.`,
    title:
      command?.name === 'summarize'
        ? 'Summary'
        : `${findings.length} ${findings.length === 1 ? 'finding' : 'findings'}`,
  };
};

const SEVERITY_STYLES: Record<Severity, string> = {
  high: 'bg-red-500/10 text-red-700 dark:text-red-400',
  low: 'bg-muted text-muted-foreground',
  medium: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
};

function ContextChip({ label, refId }: { label: string; refId: string }) {
  const group = ALL_CONTEXT_ITEMS.find((item) => item.ref === refId)?.group;

  return (
    <span className="mx-0.5 inline-flex items-center gap-1 rounded-md border bg-background px-1.5 py-px align-baseline text-[13px] font-medium text-foreground">
      {renderGroupIcon(group)}
      {label}
    </span>
  );
}

function CommandPill({
  command,
  onRemove,
}: {
  command: ActiveCommand;
  onRemove?: () => void;
}) {
  return (
    <span
      className="inline-flex h-6 items-center gap-1.5 rounded-md bg-primary/10 ps-2 pe-1 text-xs font-medium text-primary"
      data-slot="command-pill"
    >
      {command.name === 'review' ? (
        <CheckCheckIcon className="size-3.5" />
      ) : (
        <SparklesIcon className="size-3.5" />
      )}
      /{command.name}
      <span className="text-primary/70">· {command.detail}</span>
      {onRemove ? (
        <button
          aria-label={`Remove /${command.name}`}
          className="inline-flex size-4 items-center justify-center rounded-sm hover:bg-primary/15"
          type="button"
          onClick={onRemove}
        >
          <XIcon className="size-3" />
        </button>
      ) : (
        <span className="w-1" />
      )}
    </span>
  );
}

function keyedPromptParts(text: string) {
  let cursor = 0;

  return parsePromptMessage(text).map((part) => {
    const start = cursor;

    cursor +=
      part.type === 'mention'
        ? part.ref.length + part.label.length + 1
        : part.text.length;

    return { key: `${part.type}-${start}`, part };
  });
}

function MessageView({ message }: { message: Message }) {
  if (message.role === 'user') {
    const parts = keyedPromptParts(message.text);

    return (
      <div className="flex justify-end">
        <div className="flex max-w-[85%] flex-col items-end gap-1.5">
          {message.command ? <CommandPill command={message.command} /> : null}
          <div className="rounded-2xl rounded-ee-md bg-muted px-3.5 py-2 text-sm leading-6">
            {parts.map(({ key, part }) =>
              part.type === 'mention' ? (
                <ContextChip key={key} label={part.label} refId={part.ref} />
              ) : (
                <React.Fragment key={key}>{part.text}</React.Fragment>
              )
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-3">
      <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
        <SparklesIcon className="size-3.5" />
      </div>
      <div className="min-w-0 flex-1 rounded-xl border bg-background p-4 shadow-xs">
        <div className="text-sm font-semibold">{message.title}</div>
        <p className="mt-1 text-sm text-muted-foreground">{message.summary}</p>
        <ul className="mt-3 flex flex-col gap-2.5">
          {message.findings.map((finding) => (
            <li key={finding.text} className="flex gap-2.5 text-sm leading-6">
              {finding.severity ? (
                <span
                  className={cn(
                    'mt-0.5 h-5 shrink-0 rounded px-1.5 text-[11px] leading-5 font-medium capitalize',
                    SEVERITY_STYLES[finding.severity]
                  )}
                >
                  {finding.severity}
                </span>
              ) : (
                <span className="mt-2.5 size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
              )}
              <span>{finding.text}</span>
            </li>
          ))}
        </ul>
        {message.sources.length > 0 ? (
          <div className="mt-4 flex flex-wrap items-center gap-1 border-t pt-3 text-xs text-muted-foreground">
            <span className="me-1">Sources</span>
            {message.sources.map((ref) => (
              <ContextChip
                key={ref}
                label={
                  ALL_CONTEXT_ITEMS.find((item) => item.ref === ref)?.label ??
                  ref
                }
                refId={ref}
              />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default function ContextChipsDemo() {
  const [draft, setDraft] = React.useState(INITIAL_DRAFT);
  const [activeCommand, setActiveCommand] =
    React.useState<ActiveCommand | null>({
      detail: 'Security & ACLs',
      name: 'review',
    });
  const [messages, setMessages] =
    React.useState<readonly Message[]>(SEED_MESSAGES);
  const [pendingReply, setPendingReply] = React.useState<Extract<
    Message,
    { role: 'assistant' }
  > | null>(null);
  const [commandBarOpen, setCommandBarOpen] = React.useState(false);
  const promptRef = React.useRef<{ focus: () => void }>(null);
  const threadRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!pendingReply) return undefined;

    const timeout = setTimeout(() => {
      setMessages((prev) => [...prev, pendingReply]);
      setPendingReply(null);
    }, 900);

    return () => clearTimeout(timeout);
  }, [pendingReply]);

  React.useEffect(() => {
    const thread = threadRef.current;

    if (thread && messages.length > SEED_MESSAGES.length) {
      thread.scrollTo({ behavior: 'smooth', top: thread.scrollHeight });
    }
  }, [messages.length, pendingReply]);

  const promptCommands = React.useMemo<readonly PromptCommand[]>(
    () => [
      {
        arguments: [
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
        ],
        description: 'Review the attached context',
        group: 'Agent',
        icon: <CheckCheckIcon className="size-4" />,
        keywords: ['audit', 'check'],
        label: 'Review',
        name: 'review',
        onRun: ({ args, insertText }) => {
          setActiveCommand({
            detail: optionLabel(FOCUS_OPTIONS, args.focus),
            name: 'review',
          });
          if (args.notes?.trim()) insertText(`${args.notes.trim()} `);
        },
      },
      {
        arguments: [
          {
            defaultValue: 'concise',
            label: 'Length',
            name: 'length',
            options: LENGTH_OPTIONS,
            required: true,
            type: 'select',
          },
        ],
        description: 'Summarize the attached docs and diffs',
        group: 'Agent',
        icon: <SparklesIcon className="size-4" />,
        keywords: ['tldr', 'brief'],
        label: 'Summarize',
        name: 'summarize',
        onRun: ({ args }) => {
          setActiveCommand({
            detail: optionLabel(LENGTH_OPTIONS, args.length),
            name: 'summarize',
          });
        },
      },
    ],
    []
  );

  const barActions = React.useMemo<readonly CommandBarAction[]>(
    () =>
      promptCommands.map((command) => ({
        arguments: command.arguments,
        description: command.description,
        group: command.group,
        icon: command.icon,
        id: command.name,
        keywords: command.keywords,
        label: command.label,
        onRun: (args) => {
          command.onRun({
            args,
            insertMention: (item) =>
              setDraft((prev) =>
                appendToDraft(prev, `${formatPromptMention(item)} `)
              ),
            insertText: (text) => setDraft((prev) => appendToDraft(prev, text)),
            message: draft,
            setMessage: setDraft,
          });
          promptRef.current?.focus();
        },
      })),
    [draft, promptCommands]
  );

  const attachedCount = parsePromptMessage(draft).filter(
    (part) => part.type === 'mention'
  ).length;

  const send = (event: React.FormEvent) => {
    event.preventDefault();
    const text = draft.trim();

    if (!text || pendingReply) return;

    setMessages((prev) => [
      ...prev,
      {
        command: activeCommand ?? undefined,
        id: crypto.randomUUID(),
        role: 'user',
        text,
      },
    ]);
    setPendingReply(composeReply(text, activeCommand));
    setDraft('');
    setActiveCommand(null);
  };

  return (
    <div className="px-4 py-6">
      <div
        className="mx-auto flex h-[min(640px,calc(100dvh-3rem))] min-h-[540px] w-full max-w-3xl flex-col overflow-hidden rounded-xl border bg-card shadow-xs"
        data-slot="context-chips-demo"
      >
        <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium">Release review</span>
            <span className="inline-flex min-w-0 items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
              <HashIcon className="size-3 shrink-0" />
              <span className="truncate">feat/stripe-idempotency</span>
            </span>
          </div>
          <Button
            className="h-7 gap-1.5 px-2 text-muted-foreground"
            size="sm"
            type="button"
            variant="outline"
            onClick={() => setCommandBarOpen(true)}
          >
            <SearchIcon className="size-3.5" />
            <kbd className="font-sans text-xs">⌘K</kbd>
          </Button>
        </header>

        <div
          ref={threadRef}
          className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-5 sm:px-6"
        >
          {messages.map((message) => (
            <MessageView key={message.id} message={message} />
          ))}
          {pendingReply ? (
            <div className="flex items-center gap-3 text-sm text-muted-foreground">
              <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                <SparklesIcon className="size-3.5 animate-pulse" />
              </div>
              {pendingReply.sources.length === 0
                ? 'Reviewing the release…'
                : `Reviewing ${pendingReply.sources.length} ${pendingReply.sources.length === 1 ? 'source' : 'sources'}…`}
            </div>
          ) : null}
        </div>

        <form className="shrink-0 px-4 pb-4 sm:px-6" onSubmit={send}>
          <InputGroup className="bg-background">
            {activeCommand ? (
              <InputGroupAddon align="block-start" className="pb-0">
                <CommandPill
                  command={activeCommand}
                  onRemove={() => setActiveCommand(null)}
                />
              </InputGroupAddon>
            ) : null}
            <PromptEditor
              ref={promptRef}
              aria-label="Review prompt"
              className="px-3 py-2.5"
              commands={promptCommands}
              placeholder="Ask about this release, @ to add context, / for commands"
              sources={CONTEXT_SOURCES}
              value={draft}
              onChange={setDraft}
            />
            <InputGroupAddon align="block-end">
              <InputGroupButton
                aria-label="Add context"
                size="icon-xs"
                type="button"
                variant="ghost"
                onClick={() => setCommandBarOpen(true)}
              >
                <PlusIcon />
              </InputGroupButton>
              {attachedCount > 0 ? (
                <span className="text-xs font-normal text-muted-foreground">
                  {attachedCount} {attachedCount === 1 ? 'source' : 'sources'}
                </span>
              ) : null}
              <InputGroupButton
                aria-label="Send prompt"
                className="ms-auto rounded-full"
                disabled={!draft.trim() || Boolean(pendingReply)}
                size="icon-xs"
                type="submit"
                variant="default"
              >
                <ArrowUpIcon />
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </form>
      </div>

      <CommandBar
        commands={barActions}
        items={ALL_CONTEXT_ITEMS}
        open={commandBarOpen}
        onOpenChange={setCommandBarOpen}
        onSelectItem={(item) => {
          setDraft((prev) =>
            appendToDraft(prev, `${formatPromptMention(item)} `)
          );
          promptRef.current?.focus();
        }}
      />
    </div>
  );
}
