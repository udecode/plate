'use client';

import { Chat, useChat } from '@ai-sdk/react';
import { convertFileListToFileUIParts, type UIMessage } from 'ai';
import {
  ArrowUpIcon,
  CheckCheckIcon,
  ClipboardPasteIcon,
  Code2Icon,
  FileCodeIcon,
  FileTextIcon,
  GitBranchIcon,
  PlayIcon,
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
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  PromptCiteEmbed,
  PromptCiteReplyButton,
  PromptCiteSelectionPopover,
  scrollAndHighlightCite,
} from '@/registry/components/editor/prompt-cite';
import {
  PinnedSkillBar,
  PromptAttachmentStrip,
  PromptQueueRail as ComposerQueueRail,
  PromptSlotStrip,
  PromptStashDrawer,
  PromptVoiceControl,
  usePromptComposer,
} from '@/registry/components/editor/prompt-composer-bar';
import {
  type PromptCommand,
  PromptEditor,
  type PromptEditorHandle,
} from '@/registry/components/editor/prompt-editor';
import {
  formatPromptMention,
  parsePromptMessage,
} from '@/registry/components/editor/prompt-message';
import {
  PromptComposerActions,
  PromptQueueRail,
  usePromptQueue,
} from '@/registry/components/editor/prompt-queue';
import {
  type ChatMessage as ComposerMessage,
  COMMAND_PRESETS,
  CONTEXT_SOURCES as COMPOSER_CONTEXT_SOURCES,
  createAgentSession,
  keyedParts,
  PASTE_FOLD_LINES,
  PASTE_SAMPLE,
  PROMPT_SLOTS,
  REF_SOURCES,
  SKILLS,
  STARTER_PROMPT,
  VOICE_ALIASES,
  VOICE_CUE,
  VOICE_SAMPLES,
  VOICE_TERMS,
} from '@/registry/examples/values/agent-composer-presets';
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
import {
  createPromptDemoTransport,
  formatFilePartData,
  PROMPT_INITIAL_MESSAGES,
  PROMPT_MENTION_ITEMS,
  type PromptDemoModelParts,
  suggestPromptContinuation,
} from '@/registry/examples/values/prompt-editor-value';

const LARGE_PASTE_CHARS = 2000;
const LARGE_PASTE_LINES = 20;

const COMMAND_ICONS: Record<string, React.ReactNode> = {
  review: <CheckCheckIcon className="size-4" />,
  summarize: <PlateAiIcon className="size-4" />,
};

const COMPOSER_COMMANDS: readonly PromptCommand[] = COMMAND_PRESETS.map(
  ({ template, ...spec }) => ({
    ...spec,
    onRun: ({ insertText }) => insertText(template),
  })
);

function GroupIcon({ group }: { group?: string }) {
  if (group === 'Diffs') return <Code2Icon className="size-3.5" />;
  if (group === 'Files') return <FileCodeIcon className="size-3.5" />;
  if (group === 'People') return <UsersIcon className="size-3.5" />;
  return <FileTextIcon className="size-3.5" />;
}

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

function ChipsMessageView({ message }: { message: Message }) {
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

export function ContextChipsPanel({
  modeSwitcher,
}: {
  modeSwitcher: React.ReactNode;
}) {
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
    <>
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-1.5">
        {modeSwitcher}
        <span className="hidden min-w-0 items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground md:inline-flex">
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
            <ChipsMessageView key={message.id} message={message} />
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
    </>
  );
}

function ComposerMessageView({ message }: { message: ComposerMessage }) {
  if (message.role === 'assistant') {
    return (
      <div className="flex gap-2.5">
        <AgentAvatar />
        <div className="min-w-0 flex-1 rounded-xl border bg-background p-3 shadow-xs">
          <div className="text-sm font-semibold">{message.title}</div>
          <ul className="mt-1.5 flex list-disc flex-col gap-1 ps-4 text-sm leading-5 text-muted-foreground">
            {message.points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[85%] self-end rounded-2xl rounded-ee-sm border bg-background px-3.5 py-1.5 text-sm leading-6 shadow-xs">
      {message.steer ? (
        <span className="me-1.5 text-xs font-medium text-primary">Steer</span>
      ) : null}
      {keyedParts(message.text).map(({ key, part }) =>
        part.type === 'mention' ? (
          <span
            key={key}
            className="mx-0.5 inline-flex items-center rounded-md border bg-muted/40 px-1.5 align-baseline text-[13px] font-medium"
          >
            {part.label}
          </span>
        ) : part.type === 'cite' ? (
          <React.Fragment key={key}>
            {part.cite.comment ?? part.cite.text}
          </React.Fragment>
        ) : (
          <React.Fragment key={key}>
            {part.text.replace(/\*\*|`/g, '')}
          </React.Fragment>
        )
      )}
      {message.attachments ? (
        <span className="ms-1.5 text-xs text-muted-foreground">
          +{message.attachments} attached
        </span>
      ) : null}
    </div>
  );
}

export function SkillsSlotsPanel({
  modeSwitcher,
}: {
  modeSwitcher: React.ReactNode;
}) {
  const composer = usePromptComposer({
    foldLines: PASTE_FOLD_LINES,
    initialMessage: STARTER_PROMPT,
    initialPinned: ['review'],
    slots: PROMPT_SLOTS,
  });
  const [session] = React.useState(createAgentSession);
  const { messages, notice, queue } = React.useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot
  );
  const promptRef = React.useRef<{ focus: () => void }>(null);
  const running = Boolean(queue.activeRunId);
  const hint =
    composer.missing.length > 0
      ? `Fill ${composer.missing.join(', ')} before sending.`
      : notice;

  React.useEffect(() => () => session.cancel(), [session]);

  const send = (event: React.FormEvent) => {
    event.preventDefault();
    const item = composer.submit();

    if (!item || session.submit(item)?.type === 'rejected') return;
    composer.commit(item.message);
  };

  return (
    <>
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-1.5">
        {modeSwitcher}
        <div className="ms-auto flex shrink-0 items-center gap-1">
          <Button
            className="h-7 gap-1.5 px-2 text-xs"
            disabled={running}
            size="sm"
            variant="outline"
            onClick={session.simulate}
          >
            <PlayIcon className="size-3.5" />
            <span className="hidden sm:inline">Simulate run</span>
          </Button>
          <Button
            className="h-7 gap-1.5 px-2 text-xs"
            size="sm"
            variant="outline"
            onClick={() => {
              composer.addPaste(PASTE_SAMPLE);
              promptRef.current?.focus();
            }}
          >
            <ClipboardPasteIcon className="size-3.5" />
            <span className="hidden sm:inline">Paste log</span>
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto bg-muted/20 px-3 py-3.5 sm:px-5">
        <div className="mb-auto flex flex-col gap-3">
          {messages.map((message) => (
            <ComposerMessageView key={message.id} message={message} />
          ))}
        </div>
      </div>

      <form
        className="flex shrink-0 flex-col gap-1.5 border-t p-2 sm:p-2.5"
        onSubmit={send}
      >
        <ComposerQueueRail
          state={queue}
          onBehaviorChange={(behavior) =>
            session.dispatch({ behavior, type: 'set-behavior' })
          }
          onEditLatest={() => {
            const effect = session.dispatch({ type: 'edit-latest' });

            if (effect?.type === 'load-into-composer') {
              composer.restore(effect.item);
              promptRef.current?.focus();
            }
          }}
          onRemove={(itemId) => session.dispatch({ itemId, type: 'remove' })}
          onSteerNow={session.sendNext}
        />
        {hint ? (
          <p className="px-1 text-xs text-muted-foreground" role="status">
            {hint}
          </p>
        ) : (
          <p className="hidden px-1 text-xs text-muted-foreground/80 sm:block">
            Tab fills slots · ⌘S stashes · ↑ recalls · Alt+Enter pins a $skill ·
            ⌘⇧V pastes raw
          </p>
        )}
        <InputGroup className="bg-background">
          {composer.pinned.length > 0 || composer.attachments.length > 0 ? (
            <InputGroupAddon
              align="block-start"
              className="flex-wrap gap-1 pt-2 pb-0"
            >
              <PinnedSkillBar
                pinned={composer.pinned}
                skills={SKILLS}
                onUnpin={composer.unpin}
              />
              <PromptAttachmentStrip
                attachments={composer.attachments}
                onRemove={composer.removeAttachment}
              />
            </InputGroupAddon>
          ) : null}
          <PromptEditor
            {...composer.editorProps}
            ref={promptRef}
            aria-label="Message the agent"
            className="max-h-24 min-h-10 px-3 py-2"
            commands={COMPOSER_COMMANDS}
            markdownReveal
            placeholder="Ask the agent, @ for context, # for refs, $ for skills"
            refSources={REF_SOURCES}
            skills={SKILLS}
            sources={COMPOSER_CONTEXT_SOURCES}
          />
          <InputGroupAddon
            align="block-end"
            className="flex-col items-stretch gap-1.5 pt-1 pb-2"
          >
            <PromptSlotStrip
              activeSlot={composer.activeSlot}
              message={composer.draft}
              missing={composer.missing}
              slots={PROMPT_SLOTS}
              values={composer.slotValues}
              onChange={composer.updateSlot}
            />
            <div className="flex min-w-0 items-center gap-1">
              <PromptVoiceControl
                aliases={VOICE_ALIASES}
                correctionCue={VOICE_CUE}
                samples={VOICE_SAMPLES}
                terms={VOICE_TERMS}
                onTranscript={composer.appendText}
              />
              <PromptStashDrawer
                entries={composer.stash}
                onRestore={composer.restoreStash}
              />
              <InputGroupButton
                className="ms-auto h-7 shrink-0 rounded-full ps-3 pe-2.5"
                disabled={
                  !composer.draft.trim() && composer.attachments.length === 0
                }
                size="sm"
                type="submit"
                variant="default"
              >
                {running
                  ? queue.followUpBehavior === 'steer'
                    ? 'Steer'
                    : 'Queue'
                  : 'Send'}
                <ArrowUpIcon className="size-3.5" />
              </InputGroupButton>
            </div>
          </InputGroupAddon>
        </InputGroup>
      </form>
    </>
  );
}

export function PromptChatPanel({
  modeSwitcher,
}: {
  modeSwitcher: React.ReactNode;
}) {
  const [text, setText] = React.useState('');
  const [files, setFiles] = React.useState<File[]>([]);
  const [modelParts, setParts] = React.useState<
    Record<string, PromptDemoModelParts>
  >({});
  const [chat] = React.useState(
    () =>
      new Chat<UIMessage>({
        messages: PROMPT_INITIAL_MESSAGES,
        transport: createPromptDemoTransport((id, parts) =>
          setParts((current) => ({ ...current, [id]: parts }))
        ),
      })
  );
  const { messages, sendMessage, status, stop } = useChat({ chat });
  const inputRef = React.useRef<HTMLInputElement>(null);
  const editorRef = React.useRef<PromptEditorHandle>(null);
  const listRef = React.useRef<HTMLOListElement>(null);
  const focus = () => editorRef.current?.focus();

  const queue = usePromptQueue({
    draft: { files, text },
    status,
    onLoad: (draft) => {
      setText(draft?.text ?? '');
      setFiles([...(draft?.files ?? [])]);
      focus();
    },
    onSend: async (item, steer) => {
      if (steer) await stop();

      const attached = new DataTransfer();

      for (const file of item.files ?? []) attached.items.add(file);
      void sendMessage({
        files: await convertFileListToFileUIParts(attached.files),
        text: item.text,
      });
    },
  });

  const addFiles = (added: File[]) => setFiles((cur) => [...cur, ...added]);
  const jumpToCite = (cite: Parameters<typeof scrollAndHighlightCite>[1]) => {
    scrollAndHighlightCite(listRef.current, cite);
  };

  const handlePaste: React.ClipboardEventHandler<HTMLDivElement> = (event) => {
    const pasted = event.clipboardData.getData('text/plain');

    if (
      (pasted.length < LARGE_PASTE_CHARS &&
        pasted.split('\n').length < LARGE_PASTE_LINES) ||
      event.clipboardData.files.length > 0 ||
      event.clipboardData.getData('application/x-slate-fragment')
    ) {
      return;
    }

    event.preventDefault();
    addFiles([new File([pasted], 'pasted-text.txt', { type: 'text/plain' })]);
  };

  return (
    <>
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-1.5">
        {modeSwitcher}
        <span className="ms-auto hidden text-xs text-muted-foreground sm:inline">
          Tab completes · Select a reply to quote
        </span>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto bg-muted/20 px-3 py-3.5 sm:px-5">
        <ol
          ref={listRef}
          className="flex flex-col gap-3 text-sm"
          data-slot="chat-messages"
        >
          {messages.map((message) => {
            const reply = message.parts
              .map((part) => (part.type === 'text' ? part.text : ''))
              .join('');

            return (
              <li
                key={message.id}
                className="group/cite-source relative flex flex-col gap-1.5 rounded-xl border bg-background p-3 shadow-xs"
                data-role={message.role}
                data-slot="chat-message"
              >
                {message.role === 'user' ? (
                  modelParts[message.id]?.map((part, index) => {
                    if (part.type === 'text') {
                      const parsed = parsePromptMessage(part.text);
                      const cites = parsed.flatMap((segment) =>
                        segment.type === 'cite' ? [segment.cite] : []
                      );
                      const modelText = parsed
                        .flatMap((segment) =>
                          segment.type === 'cite'
                            ? []
                            : [
                                segment.type === 'mention'
                                  ? formatPromptMention(segment)
                                  : segment.text,
                              ]
                        )
                        .join('')
                        .trimStart();

                      return (
                        // oxlint-disable-next-line react-doctor/no-array-index-as-key -- A sent message's parts never change.
                        <div key={index}>
                          {cites.map((cite, citeIndex) => (
                            <PromptCiteEmbed
                              key={`${cite.sourceId}-${citeIndex}`}
                              cite={cite}
                              onJump={jumpToCite}
                            />
                          ))}
                          <p
                            className="whitespace-pre-wrap"
                            data-slot="model-part"
                            data-type="text"
                          >
                            {modelText}
                          </p>
                        </div>
                      );
                    }
                    if (part.type !== 'file') return null;

                    return (
                      <div
                        // oxlint-disable-next-line react-doctor/no-array-index-as-key -- A sent message's parts never change.
                        key={index}
                        className="flex min-w-0 items-center gap-2 font-mono text-xs text-muted-foreground"
                        data-filename={part.filename}
                        data-slot="model-part"
                        data-type="file"
                      >
                        <FileTextIcon className="size-4 shrink-0" />
                        <span className="shrink-0">{part.filename}</span>
                        <span className="truncate" data-slot="model-part-data">
                          {formatFilePartData(part.data)}
                        </span>
                      </div>
                    );
                  })
                ) : (
                  <>
                    <p
                      className="pe-6 whitespace-pre-wrap"
                      data-cite-kind="assistant"
                      data-cite-source={message.id}
                    >
                      {reply}
                    </p>
                    {!(queue.busy && message.id === messages.at(-1)?.id) && (
                      <PromptCiteReplyButton
                        className="absolute top-2 right-2"
                        sourceId={message.id}
                        text={reply}
                        onCite={(cite) => editorRef.current?.cite(cite)}
                      />
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ol>
        <PromptCiteSelectionPopover
          containerRef={listRef}
          onCite={(cite, sourceAnchor) =>
            editorRef.current?.cite(cite, { sourceAnchor })
          }
        />
      </div>

      <form
        className="shrink-0 border-t p-2"
        data-status={status}
        onSubmit={queue.onSubmit}
      >
        <PromptQueueRail {...queue.railProps} className="mb-2" />
        <input
          ref={inputRef}
          className="sr-only"
          multiple
          tabIndex={-1}
          type="file"
          onChange={(event) => {
            addFiles(Array.from(event.target.files ?? []));
            event.target.value = '';
          }}
        />
        <InputGroup className="bg-background">
          {files.length > 0 && (
            <InputGroupAddon align="block-start" className="flex-wrap">
              {files.map((file, index) => (
                <span
                  // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Attachment chips hold no state, and two files can share a name.
                  key={`${index}-${file.name}`}
                  className="flex max-w-full min-w-0 items-center gap-1.5 rounded-md border py-0.5 pr-0.5 pl-2 text-xs text-foreground"
                  data-filename={file.name}
                  data-slot="attachment"
                >
                  <FileTextIcon className="shrink-0" />
                  <MiddleTruncate>{file.name}</MiddleTruncate>
                  <InputGroupButton
                    aria-label={`Remove ${file.name}`}
                    size="icon-xs"
                    onClick={() => {
                      setFiles(files.filter((f) => f !== file));
                      focus();
                    }}
                  >
                    <XIcon />
                  </InputGroupButton>
                </span>
              ))}
            </InputGroupAddon>
          )}
          <PromptEditor
            ref={editorRef}
            aria-label="Message"
            citeContainerRef={listRef}
            className="max-h-24 min-h-10 px-3 py-2"
            complete={suggestPromptContinuation}
            items={PROMPT_MENTION_ITEMS}
            placeholder="Ask the agent to change your code..."
            value={text}
            onChange={setText}
            onFiles={addFiles}
            onJumpToCite={jumpToCite}
            onKeyDown={queue.onKeyDown}
            onPaste={handlePaste}
          />
          <InputGroupAddon align="block-end">
            <InputGroupButton
              aria-label="Attach files"
              className="rounded-full"
              size="icon-sm"
              variant="outline"
              onClick={() => inputRef.current?.click()}
            >
              <PlusIcon />
            </InputGroupButton>
            <PromptComposerActions queue={queue} onStop={() => void stop()} />
          </InputGroupAddon>
        </InputGroup>
      </form>
    </>
  );
}
