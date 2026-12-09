'use client';

import {
  ArrowUpIcon,
  CheckCheckIcon,
  Code2Icon,
  FileCodeIcon,
  FileTextIcon,
  GitBranchIcon,
  PlusIcon,
  SearchIcon,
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
import { CommandBar } from '@/registry/components/editor/command-bar';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  type PromptCommand,
  PromptEditor,
} from '@/registry/components/editor/prompt-editor';
import {
  activeCommandFor,
  AGENT_COMMANDS,
  ALL_CONTEXT_ITEMS,
  appendToDraft,
  askAgent,
  CONTEXT_GROUPS,
  contextItem,
  draftSourcesLabel,
  INITIAL_COMMAND,
  INITIAL_DRAFT,
  keyedPromptParts,
  type Message,
  mentionToken,
  SEED_MESSAGES,
  submitLabel,
} from '@/registry/examples/values/context-chips-value';

function GroupIcon({ group }: { group?: string }) {
  if (group === 'Diffs') return <Code2Icon className="size-3.5" />;
  if (group === 'Files') return <FileCodeIcon className="size-3.5" />;
  if (group === 'People') return <UsersIcon className="size-3.5" />;
  return <FileTextIcon className="size-3.5" />;
}

const COMMAND_ICONS: Record<string, React.ReactNode> = {
  review: <CheckCheckIcon className="size-4" />,
  summarize: <PlateAiIcon className="size-4" />,
};

const CONTEXT_SOURCES = CONTEXT_GROUPS.map((group) => ({
  ...group,
  icon: <GroupIcon group={group.label} />,
}));

function ContextChip({ refId }: { refId: string }) {
  const item = contextItem(refId);

  return (
    <span className="mx-0.5 inline-flex items-center gap-1 rounded-md border bg-background px-1.5 py-px align-baseline text-[13px] font-medium text-foreground shadow-xs [&>svg]:size-3 [&>svg]:text-muted-foreground">
      <GroupIcon group={item?.group} />
      {item?.label ?? refId}
    </span>
  );
}

const AgentAvatar = () => (
  <div className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
    <PlateAiIcon className="size-3.5" />
  </div>
);

function MessageView({ message }: { message: Message }) {
  if (message.role === 'user') {
    return (
      <div className="max-w-[85%] self-end rounded-2xl rounded-ee-sm border bg-background px-3.5 py-1.5 text-sm leading-6 shadow-xs">
        {message.command ? (
          <span className="me-1 font-medium text-primary">
            /{message.command.name}
          </span>
        ) : null}
        {keyedPromptParts(message.text).map((item) =>
          'ref' in item ? (
            <ContextChip key={item.key} refId={item.ref} />
          ) : (
            <React.Fragment key={item.key}>{item.text}</React.Fragment>
          )
        )}
      </div>
    );
  }

  return (
    <div className="flex gap-2.5">
      <AgentAvatar />
      <div className="min-w-0 flex-1 rounded-xl border bg-background p-3 shadow-xs">
        <div className="text-sm font-semibold">{message.title}</div>
        <p className="text-[13px] text-muted-foreground">{message.summary}</p>
        <ul className="mt-2.5 flex flex-col gap-1.5">
          {message.findings.map(({ severity, text }) => (
            <li key={text} className="flex gap-2.5 text-sm leading-5">
              {severity ? (
                <span
                  className="mt-0.5 inline-flex h-5 w-14 shrink-0 items-center justify-center rounded-md border text-[11px] font-medium capitalize data-[severity=high]:border-red-500/20 data-[severity=high]:bg-red-500/10 data-[severity=high]:text-red-700 data-[severity=low]:bg-muted data-[severity=low]:text-muted-foreground data-[severity=medium]:border-amber-500/25 data-[severity=medium]:bg-amber-500/10 data-[severity=medium]:text-amber-700 dark:data-[severity=high]:text-red-300 dark:data-[severity=medium]:text-amber-300"
                  data-severity={severity}
                >
                  {severity}
                </span>
              ) : (
                <span className="mt-2 size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
              )}
              <span>{text}</span>
            </li>
          ))}
        </ul>
        {message.sources.length > 0 ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-1 border-t pt-2 text-xs text-muted-foreground">
            <span className="me-1">Sources</span>
            {message.sources.map((ref) => (
              <ContextChip key={ref} refId={ref} />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default function ContextChipsDemo() {
  const [draft, setDraft] = React.useState(INITIAL_DRAFT);
  const [command, setCommand] = React.useState(INITIAL_COMMAND);
  const [messages, setMessages] = React.useState(SEED_MESSAGES);
  const [thinking, setThinking] = React.useState<string | null>(null);
  const [barOpen, setBarOpen] = React.useState(false);
  const promptRef = React.useRef<{ focus: () => void }>(null);
  const timerRef = React.useRef<number | undefined>(undefined);

  React.useEffect(() => () => clearTimeout(timerRef.current), []);

  const attach = (text: string) => {
    setDraft((prev) => appendToDraft(prev, text));
    promptRef.current?.focus();
  };

  const promptCommands = React.useMemo<readonly PromptCommand[]>(
    () =>
      AGENT_COMMANDS.map((spec) => ({
        ...spec,
        icon: COMMAND_ICONS[spec.name],
        onRun: ({ args, insertText }) => {
          setCommand(activeCommandFor(spec.name, args));
          if (args.notes?.trim()) insertText(`${args.notes.trim()} `);
        },
      })),
    []
  );

  const send = (event: React.FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || thinking) return;
    const { question, reply, status } = askAgent(text, command);
    setMessages((prev) => [...prev, question]);
    setThinking(status);
    setDraft('');
    setCommand(null);
    timerRef.current = window.setTimeout(() => {
      setMessages((prev) => [...prev, reply]);
      setThinking(null);
    }, 450);
  };

  return (
    <div className="mx-auto max-w-3xl p-3 sm:p-4">
      <div
        className="flex h-[min(524px,calc(100dvh-1.5rem))] min-h-[460px] w-full flex-col overflow-hidden rounded-xl border bg-card shadow-xs"
        data-slot="context-chips-demo"
      >
        <header className="flex h-11 shrink-0 items-center gap-2 border-b bg-muted/30 px-3">
          <span className="shrink-0 text-sm font-semibold">Release review</span>
          <span className="inline-flex min-w-0 items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
            <GitBranchIcon className="size-3 shrink-0" />
            <span className="truncate">feat/stripe-idempotency</span>
          </span>
          <Button
            className="ms-auto h-7 gap-1.5 px-2 text-muted-foreground"
            size="sm"
            variant="outline"
            onClick={() => setBarOpen(true)}
          >
            <SearchIcon className="size-3.5" />
            <span className="sr-only text-xs sm:not-sr-only">Commands</span>
            <kbd className="rounded border px-1 font-sans text-[10px]">⌘K</kbd>
          </Button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto bg-muted/20 px-3 py-3.5 sm:px-5">
          <div className="mb-auto flex flex-col gap-3">
            {messages.map((message) => (
              <MessageView key={message.id} message={message} />
            ))}
            {thinking ? (
              <div className="flex animate-pulse items-center gap-2.5 text-sm text-muted-foreground">
                <AgentAvatar />
                {thinking}
              </div>
            ) : null}
          </div>
        </div>

        <form className="shrink-0 border-t p-2" onSubmit={send}>
          <InputGroup className="bg-background">
            {command ? (
              <InputGroupAddon align="block-start" className="pt-2 pb-0">
                <span
                  className="inline-flex h-6 items-center gap-1.5 rounded-md bg-primary/10 ps-2 pe-1 text-xs font-medium text-primary"
                  data-slot="command-pill"
                >
                  /{command.name}
                  <span className="text-primary/70">· {command.detail}</span>
                  <button
                    aria-label={`Remove /${command.name}`}
                    className="inline-flex size-4 items-center justify-center rounded-sm hover:bg-primary/15"
                    type="button"
                    onClick={() => setCommand(null)}
                  >
                    <XIcon className="size-3" />
                  </button>
                </span>
              </InputGroupAddon>
            ) : null}
            <PromptEditor
              ref={promptRef}
              aria-label="Review prompt"
              className="max-h-24 min-h-10 px-3 py-2"
              commands={promptCommands}
              placeholder="Ask about this release, @ to add context, / for commands"
              sources={CONTEXT_SOURCES}
              value={draft}
              onChange={setDraft}
            />
            <InputGroupAddon align="block-end" className="gap-2 pt-1 pb-2">
              <InputGroupButton
                className="text-muted-foreground"
                onClick={() => setBarOpen(true)}
              >
                <PlusIcon />
                Add context
              </InputGroupButton>
              <span className="text-xs font-normal text-muted-foreground/80">
                {draftSourcesLabel(draft)}
              </span>
              <InputGroupButton
                className="ms-auto h-7 rounded-full ps-3 pe-2.5"
                disabled={!draft.trim() || Boolean(thinking)}
                size="sm"
                type="submit"
                variant="default"
              >
                {submitLabel(command)}
                <ArrowUpIcon className="size-3.5" />
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </form>
      </div>

      <CommandBar
        commands={promptCommands.map(({ name, onRun, ...spec }) => ({
          ...spec,
          id: name,
          onRun: (args) =>
            onRun({
              args,
              insertMention: (item) => attach(mentionToken(item)),
              insertText: attach,
              message: draft,
              setMessage: setDraft,
            }),
        }))}
        items={ALL_CONTEXT_ITEMS}
        open={barOpen}
        onOpenChange={setBarOpen}
        onSelectItem={(item) => attach(mentionToken(item))}
      />
    </div>
  );
}
