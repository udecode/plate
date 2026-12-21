'use client';

import { Chat, useChat } from '@ai-sdk/react';
import { convertFileListToFileUIParts, type UIMessage } from 'ai';
import {
  ArrowUpIcon,
  AtSignIcon,
  ClipboardPasteIcon,
  FileTextIcon,
  PlayIcon,
  PlusIcon,
  XIcon,
} from 'lucide-react';
import { classifyPromptChipKind } from 'platejs/ai/prompt';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group';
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
import ContextChipsDemo from '@/registry/examples/context-chips-demo';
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
  createPromptDemoTransport,
  formatFilePartData,
  PROMPT_INITIAL_MESSAGES,
  PROMPT_MENTION_ITEMS,
  type PromptDemoModelParts,
  suggestPromptContinuation,
} from '@/registry/examples/values/prompt-editor-value';

export type ContextChipsMode = 'basic' | 'chips' | 'skills';

const LARGE_PASTE_CHARS = 2000;
const LARGE_PASTE_LINES = 20;

const COMPOSER_MODES: ReadonlyArray<{ id: ContextChipsMode; label: string }> = [
  { id: 'chips', label: 'Context Chips' },
  { id: 'skills', label: 'Skills & Slots' },
  { id: 'basic', label: 'Prompt Chat' },
];

const COMPOSER_COMMANDS: readonly PromptCommand[] = COMMAND_PRESETS.map(
  ({ template, ...spec }) => ({
    ...spec,
    onRun: ({ insertText }) => insertText(template),
  })
);

const AgentAvatar = () => (
  <div className="flex size-6 shrink-0 items-center justify-center text-foreground">
    <PlateAiIcon className="size-5" />
  </div>
);

const USER_BUBBLE_CLASS =
  'max-w-[85%] self-end rounded-2xl rounded-ee-sm border bg-background px-3.5 py-1.5 text-sm leading-6 shadow-xs';

function MessageChip({ chipRef, label }: { chipRef: string; label: string }) {
  const kind = classifyPromptChipKind(chipRef);

  return (
    <span className="inline-block rounded-md border border-border/80 bg-muted/60 px-1.5 py-0.5 align-baseline text-[13px] leading-5 font-medium text-foreground shadow-2xs">
      {kind === 'skill' ? '$' : kind === 'ref' ? '#' : '@'}
      {label}
    </span>
  );
}

function ComposerMessageView({ message }: { message: ComposerMessage }) {
  if (message.role === 'assistant') {
    return (
      <div className="flex gap-2.5">
        <AgentAvatar />
        <div className="min-w-0 flex-1 rounded-xl border bg-background p-3 shadow-xs">
          <div className="text-sm font-semibold">{message.title}</div>
          <ul className="mt-2 flex flex-col gap-1.5">
            {message.points.map((point) => (
              <li className="flex gap-2.5 text-sm leading-5" key={point}>
                <span className="mt-2 size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
                <span>{point}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  return (
    <div className={USER_BUBBLE_CLASS}>
      {message.steer ? (
        <span className="me-1.5 text-xs font-medium text-primary">Steer</span>
      ) : null}
      {keyedParts(message.text).map(({ key, part }) =>
        part.type === 'mention' ? (
          <MessageChip chipRef={part.ref} key={key} label={part.label} />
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

function AgentComposerPanel({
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

  const send = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const item = composer.submit();

    if (!item || session.submit(item)?.type === 'rejected') return;
    composer.commit(item.message);
  };

  return (
    <>
      <header className="flex min-h-11 shrink-0 items-center gap-2 border-b bg-muted/30 px-3 py-1.5">
        {modeSwitcher}
        <div className="ms-auto flex shrink-0 items-center gap-1">
          <Button
            className="h-7 w-7 gap-1.5 px-0 text-xs sm:w-auto sm:px-2"
            disabled={running}
            onClick={session.simulate}
            size="sm"
            variant="outline"
          >
            <PlayIcon className="size-3.5" />
            <span className="sr-only sm:not-sr-only">Simulate run</span>
          </Button>
          <Button
            className="h-7 w-7 gap-1.5 px-0 text-xs sm:w-auto sm:px-2"
            onClick={() => {
              composer.addPaste(PASTE_SAMPLE);
              promptRef.current?.focus();
            }}
            size="sm"
            variant="outline"
          >
            <ClipboardPasteIcon className="size-3.5" />
            <span className="sr-only sm:not-sr-only">Paste log</span>
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto bg-muted/20 px-3 py-3.5 sm:px-5">
        <div className="mt-auto flex flex-col gap-3">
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
          state={queue}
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
                onUnpin={composer.unpin}
                pinned={composer.pinned}
                skills={SKILLS}
              />
              <PromptAttachmentStrip
                attachments={composer.attachments}
                onRemove={composer.removeAttachment}
              />
            </InputGroupAddon>
          ) : null}
          <PromptEditor
            {...composer.editorProps}
            aria-label="Message the agent"
            className="max-h-24 min-h-10 px-3 py-2"
            commands={COMPOSER_COMMANDS}
            markdownReveal
            placeholder="Ask the agent, @ for context, # for refs, $ for skills"
            ref={promptRef}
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
              onChange={composer.updateSlot}
              slots={PROMPT_SLOTS}
              values={composer.slotValues}
            />
            <div className="flex min-w-0 items-center gap-1">
              <PromptVoiceControl
                aliases={VOICE_ALIASES}
                correctionCue={VOICE_CUE}
                onTranscript={composer.appendText}
                samples={VOICE_SAMPLES}
                terms={VOICE_TERMS}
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

function PromptEditorPanel({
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
    status,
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
      <header className="flex min-h-11 shrink-0 items-center gap-2 border-b bg-muted/30 px-3 py-1.5">
        {modeSwitcher}
        <Button
          className="ms-auto h-7 w-7 shrink-0 gap-1.5 px-0 text-xs sm:w-auto sm:px-2"
          onClick={() => {
            editorRef.current?.focus();
            editorRef.current?.insertMention(PROMPT_MENTION_ITEMS[0]);
          }}
          size="sm"
          variant="outline"
        >
          <AtSignIcon className="size-3.5" />
          <span className="sr-only sm:not-sr-only">Try @Spec</span>
        </Button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto bg-muted/20 px-3 py-3.5 sm:px-5">
        <ol
          className="mt-auto flex flex-col gap-3 text-sm"
          data-slot="chat-messages"
          ref={listRef}
        >
          {messages.map((message) => {
            const reply = message.parts
              .map((part) => (part.type === 'text' ? part.text : ''))
              .join('');

            if (message.role === 'user') {
              const sentParts = modelParts[message.id];

              return (
                <li
                  className={`${USER_BUBBLE_CLASS} flex flex-col gap-1.5`}
                  data-role="user"
                  data-slot="chat-message"
                  key={message.id}
                >
                  {sentParts ? (
                    sentParts.map((part, index) => {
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
                                cite={cite}
                                key={`${cite.sourceId}-${citeIndex}`}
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
                          <span
                            className="truncate"
                            data-slot="model-part-data"
                          >
                            {formatFilePartData(part.data)}
                          </span>
                        </div>
                      );
                    })
                  ) : (
                    <p className="whitespace-pre-wrap">
                      {keyedParts(reply).map(({ key, part }) =>
                        part.type === 'mention' ? (
                          <MessageChip
                            chipRef={part.ref}
                            key={key}
                            label={part.label}
                          />
                        ) : (
                          <React.Fragment key={key}>
                            {part.type === 'cite'
                              ? (part.cite.comment ?? part.cite.text)
                              : part.text}
                          </React.Fragment>
                        )
                      )}
                    </p>
                  )}
                </li>
              );
            }

            return (
              <li
                className="group/cite-source flex gap-2.5"
                data-role={message.role}
                data-slot="chat-message"
                key={message.id}
              >
                <AgentAvatar />
                <div className="relative min-w-0 flex-1 rounded-xl border bg-background p-3 leading-6 shadow-xs">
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
                      onCite={(cite) => editorRef.current?.cite(cite)}
                      sourceId={message.id}
                      text={reply}
                    />
                  )}
                </div>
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
          className="sr-only"
          multiple
          onChange={(event) => {
            addFiles(Array.from(event.target.files ?? []));
            event.target.value = '';
          }}
          ref={inputRef}
          tabIndex={-1}
          type="file"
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
                    onClick={() => {
                      setFiles(files.filter((f) => f !== file));
                      focus();
                    }}
                    size="icon-xs"
                  >
                    <XIcon />
                  </InputGroupButton>
                </span>
              ))}
            </InputGroupAddon>
          )}
          <PromptEditor
            aria-label="Message"
            citeContainerRef={listRef}
            className="min-h-10 px-3 py-2"
            complete={suggestPromptContinuation}
            items={PROMPT_MENTION_ITEMS}
            onChange={setText}
            onFiles={addFiles}
            onJumpToCite={jumpToCite}
            onKeyDown={queue.onKeyDown}
            onPaste={handlePaste}
            placeholder="Ask the agent to change your code..."
            ref={editorRef}
            value={text}
          />
          <InputGroupAddon align="block-end" className="gap-2 pt-1 pb-2">
            <InputGroupButton
              className="text-muted-foreground"
              onClick={() => inputRef.current?.click()}
            >
              <PlusIcon />
              Attach files
            </InputGroupButton>
            <PromptComposerActions
              labeled
              onStop={() => void stop()}
              queue={queue}
            />
          </InputGroupAddon>
        </InputGroup>
      </form>
    </>
  );
}

export default function ContextChipsHost({
  defaultMode = 'chips',
}: {
  defaultMode?: ContextChipsMode;
}) {
  const [mode, setMode] = React.useState<ContextChipsMode>(defaultMode);

  const modeSwitcher = (
    <div
      aria-label="Composer mode"
      className="inline-flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-muted p-0.5"
      role="tablist"
    >
      {COMPOSER_MODES.map((item) => (
        <button
          aria-selected={mode === item.id}
          className="h-6 shrink-0 rounded-md px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-xs sm:px-2"
          data-composer-mode={item.id}
          key={item.id}
          onClick={() => setMode(item.id)}
          role="tab"
          type="button"
        >
          {item.label}
        </button>
      ))}
    </div>
  );

  if (mode === 'chips') {
    return <ContextChipsDemo headerStart={modeSwitcher} />;
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col p-3 in-data-[block-preview]:h-full in-data-[block-preview]:max-w-5xl sm:p-4">
      <div
        className="flex h-[min(560px,calc(100dvh-1.5rem))] min-h-[460px] w-full flex-col overflow-hidden rounded-xl border bg-card shadow-xs in-data-[block-preview]:h-full in-data-[block-preview]:min-h-0"
        data-slot={
          mode === 'skills' ? 'agent-composer-demo' : 'context-chips-demo'
        }
      >
        {mode === 'skills' ? (
          <AgentComposerPanel modeSwitcher={modeSwitcher} />
        ) : (
          <PromptEditorPanel modeSwitcher={modeSwitcher} />
        )}
      </div>
    </div>
  );
}
