'use client';

import { cn } from 'cn';
import {
  AtSignIcon,
  BookOpenIcon,
  FileTextIcon,
  PaperclipIcon,
  PlusIcon,
  ZapIcon,
} from 'lucide-react';
import type { PromptEditorItem } from 'platejs/ai/prompt';
import * as React from 'react';

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { PromptAttachmentStrip } from '@/registry/components/editor/prompt-composer-bar';
import {
  type PromptCommand,
  type PromptContextSource,
  PromptEditor,
  type PromptEditorHandle,
  type PromptSkill,
} from '@/registry/components/editor/prompt-editor';
import {
  PromptComposerActions,
  PromptQueueRail,
} from '@/registry/components/editor/prompt-queue';
import {
  promptAttachmentFiles,
  usePromptComposer,
} from '@/registry/components/editor/use-prompt-composer';
import { useBottomPin } from '@/registry/hooks/use-bottom-pin';

import {
  PromptContextPanels,
  resolveDisplayedPromptContext,
} from './prompt-composer-context';
import {
  DEFAULT_COMMANDS,
  DEFAULT_CONTEXT_FOOTER,
  DEFAULT_CONTEXT_ITEMS,
  DEFAULT_INITIAL_FILES,
  DEFAULT_INITIAL_SAMPLE_REPLY,
  DEFAULT_INITIAL_VALUE,
  DEFAULT_ITEMS,
  DEFAULT_MESSAGES,
  DEFAULT_SKILLS,
  DEFAULT_SUGGESTIONS,
  type PromptChatMessage,
  type PromptContextItem,
  type PromptSuggestion,
} from './prompt-composer-defaults';
import {
  PromptComposerKbd,
  PromptMessageList,
  PromptSuggestionsStrip,
  resolveSimulatedPromptReply,
} from './prompt-composer-messages';

export type { PromptChatMessage, PromptContextItem, PromptSuggestion };

let nextMessageSeq = 0;

const createMessageId = (prefix: 'a' | 'u') => {
  nextMessageSeq += 1;
  return `${prefix}-${nextMessageSeq}`;
};

const NARROW_QUERY = '(max-width: 639px)';

const subscribeNarrow = (onChange: () => void) => {
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener('change', onChange);

  return () => query.removeEventListener('change', onChange);
};

export function PromptComposer({
  className,
  commands = DEFAULT_COMMANDS,
  contextFooter = DEFAULT_CONTEXT_FOOTER,
  contextItems = DEFAULT_CONTEXT_ITEMS,
  contextTitle = 'In context',
  defaultContextOpen = true,
  initialFiles = DEFAULT_INITIAL_FILES,
  initialMessages = DEFAULT_MESSAGES,
  initialSampleReply = DEFAULT_INITIAL_SAMPLE_REPLY,
  initialValue = DEFAULT_INITIAL_VALUE,
  items,
  mobilePlaceholder = 'Ask anything, @ for context',
  onSubmitPrompt,
  placeholder = 'Ask anything... Type @ for context, / for commands, Shift+Enter for newline',
  skills = DEFAULT_SKILLS,
  sources,
  suggestions = DEFAULT_SUGGESTIONS,
}: {
  className?: string;
  commands?: readonly PromptCommand[];
  /** Rendered below the context cards in the rail and the mobile sheet. */
  contextFooter?: React.ReactNode;
  /** Cards for the context rail; pass `[]` to hide the rail and its chip. */
  contextItems?: readonly PromptContextItem[];
  contextTitle?: string;
  /** Whether the desktop context rail starts open. */
  defaultContextOpen?: boolean;
  /** Files attached to the first draft. */
  initialFiles?: readonly File[];
  initialMessages?: readonly PromptChatMessage[];
  /** Sample reply shown when sending `initialValue` without `onSubmitPrompt`. */
  initialSampleReply?: string;
  /** First draft, in the `<mention>` and `<cite>` message format. */
  initialValue?: string;
  /** Flat grouped `@` context items (used by default when `sources` is omitted). */
  items?: readonly PromptEditorItem[];
  mobilePlaceholder?: string;
  onSubmitPrompt?: (payload: {
    files: readonly File[];
    text: string;
  }) => Promise<string | void> | string | void;
  placeholder?: string;
  skills?: readonly PromptSkill[];
  /** Optional multi-source `@` drill-in categories. */
  sources?: readonly PromptContextSource[];
  suggestions?: readonly PromptSuggestion[];
}) {
  const narrow = React.useSyncExternalStore(
    subscribeNarrow,
    () => window.matchMedia(NARROW_QUERY).matches,
    () => false
  );
  const resolvedItems = sources ? items : (items ?? DEFAULT_ITEMS);
  const hasMentionContext =
    (resolvedItems?.length ?? 0) > 0 || (sources?.length ?? 0) > 0;
  const [messages, setMessages] =
    React.useState<readonly PromptChatMessage[]>(initialMessages);
  const [status, setStatus] = React.useState<'ready' | 'streaming'>('ready');
  const [contextOpen, setContextOpen] = React.useState(defaultContextOpen);
  const [contextSheetOpen, setContextSheetOpen] = React.useState(false);
  const [lastSent, setLastSent] = React.useState<{
    files: readonly File[];
    text: string;
  } | null>(null);
  const timerRef = React.useRef<number | null>(null);
  const editorRef = React.useRef<PromptEditorHandle>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const pendingInsertRef = React.useRef<string | null>(null);
  const {
    contentRef: messagesListRef,
    hasTopOverflow: canScrollUp,
    pinToBottom,
    scrollerRef: messagesScrollRef,
  } = useBottomPin({
    scrollKey: `${messages.length}:${status}`,
    topOverflowThreshold: 4,
  });

  const focus = () => editorRef.current?.focus();

  const stopRun = React.useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setStatus('ready');
  }, []);

  React.useEffect(() => () => stopRun(), [stopRun]);

  const composer = usePromptComposer({
    foldMaxChars: 2000,
    initialFiles,
    initialMessage: initialValue,
    pasteFilename: 'pasted-context.txt',
    status,
    onFocus: focus,
    onSend: async (item, steer) => {
      if (steer) stopRun();

      const itemFiles = promptAttachmentFiles(item.attachments);

      setLastSent({ files: itemFiles, text: item.message });
      pinToBottom();
      setMessages((current) => [
        ...current,
        {
          attachments: itemFiles.map((file) => file.name),
          id: createMessageId('u'),
          role: 'user',
          text: item.message,
        },
      ]);
      setStatus('streaming');

      if (onSubmitPrompt) {
        try {
          const reply = await onSubmitPrompt({
            files: itemFiles,
            text: item.message,
          });
          if (typeof reply === 'string' && reply.length > 0) {
            setMessages((current) => [
              ...current,
              { id: createMessageId('a'), role: 'assistant', text: reply },
            ]);
          }
        } finally {
          setStatus('ready');
        }
        return;
      }

      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const simulated = resolveSimulatedPromptReply({
          files: itemFiles,
          initialSampleReply,
          initialValue,
          message: item.message,
          suggestions,
        });
        setMessages((current) => [
          ...current,
          {
            caption: simulated.caption,
            id: createMessageId('a'),
            role: 'assistant',
            text: simulated.text,
          },
        ]);
        setStatus('ready');
      }, 900);
    },
  });

  const hasContext = contextItems.length > 0;
  const displayedContext = resolveDisplayedPromptContext({
    contextItems,
    contextTitle,
    draftFiles: composer.files,
    draftText: composer.draft,
    initialFiles,
    initialValue,
    items: resolvedItems,
    lastSent,
    sources,
  });

  return (
    <div
      className={cn('flex size-full min-h-0 min-w-0', className)}
      data-slot="prompt-composer"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background px-3 py-3 sm:px-6 sm:py-5">
        <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col gap-3">
          <PromptMessageList
            canScrollUp={canScrollUp}
            listRef={messagesListRef}
            messages={messages}
            scrollRef={messagesScrollRef}
            status={status}
          />

          <form
            className="shrink-0"
            data-status={status}
            onSubmit={composer.onSubmit}
          >
            <PromptQueueRail {...composer.railProps} className="mb-2" />
            <input
              ref={fileInputRef}
              className="sr-only"
              multiple
              tabIndex={-1}
              type="file"
              onChange={(event) => {
                void composer.addFiles(event.target.files);
                event.target.value = '';
              }}
            />
            <PromptSuggestionsStrip
              suggestions={suggestions}
              onPick={(prompt) => {
                if (composer.draft.trim().length === 0) {
                  composer.setDraft(prompt);
                  focus();
                } else if (
                  !editorRef.current?.insertText(prompt, { focus: true })
                ) {
                  composer.appendText(prompt);
                  focus();
                }
              }}
            />
            <InputGroup className="rounded-xl border-input bg-background shadow-xs">
              {composer.attachments.length > 0 ? (
                <InputGroupAddon align="block-start" className="px-3">
                  <PromptAttachmentStrip
                    attachments={composer.attachments}
                    className="gap-1.5"
                    onRemove={(id) => {
                      composer.removeAttachment(id);
                      focus();
                    }}
                  />
                </InputGroupAddon>
              ) : null}
              <PromptEditor
                {...composer.editorProps}
                ref={editorRef}
                aria-label="Prompt message"
                className="min-h-20 p-3.5"
                commands={commands}
                items={resolvedItems}
                markdownReveal
                menuPlacement="top"
                placeholder={narrow ? mobilePlaceholder : placeholder}
                skills={skills}
                sources={sources}
              />
              <InputGroupAddon
                align="block-end"
                className="items-center justify-between gap-2 px-3"
              >
                <div className="flex min-w-0 items-center gap-1">
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger>
                      <InputGroupButton
                        aria-label="Insert files, context, commands, or skills"
                        className="extend-touch-target rounded-lg max-sm:size-9 pointer-coarse:size-9"
                        size="icon-sm"
                        type="button"
                        variant="ghost"
                      >
                        <PlusIcon className="size-4" />
                      </InputGroupButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="start"
                      className="w-56"
                      side="top"
                      sideOffset={8}
                      onFinalFocus={(event) => {
                        const trigger = pendingInsertRef.current;

                        if (!trigger) return;

                        // Refocusing the `+` button would close the inline menu
                        // the trigger character opens.
                        event.preventDefault();
                        pendingInsertRef.current = null;
                        editorRef.current?.insertText(trigger, {
                          typed: true,
                        });
                      }}
                    >
                      <DropdownMenuItem
                        onSelect={() => fileInputRef.current?.click()}
                      >
                        <PaperclipIcon />
                        Attach files
                      </DropdownMenuItem>
                      {hasMentionContext ||
                      commands.length > 0 ||
                      skills.length > 0 ? (
                        <DropdownMenuSeparator />
                      ) : null}
                      {hasMentionContext ? (
                        <DropdownMenuItem
                          onSelect={() => {
                            pendingInsertRef.current = '@';
                          }}
                        >
                          <AtSignIcon />
                          Add context
                          <DropdownMenuShortcut>@</DropdownMenuShortcut>
                        </DropdownMenuItem>
                      ) : null}
                      {commands.length > 0 ? (
                        <DropdownMenuItem
                          onSelect={() => {
                            pendingInsertRef.current = '/';
                          }}
                        >
                          <ZapIcon />
                          Run command
                          <DropdownMenuShortcut>/</DropdownMenuShortcut>
                        </DropdownMenuItem>
                      ) : null}
                      {skills.length > 0 ? (
                        <DropdownMenuItem
                          onSelect={() => {
                            pendingInsertRef.current = '$';
                          }}
                        >
                          <BookOpenIcon />
                          Use skill
                          <DropdownMenuShortcut>$</DropdownMenuShortcut>
                        </DropdownMenuItem>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {hasContext ? (
                    <button
                      aria-label={
                        displayedContext.items.length > 0
                          ? displayedContext.showingLastSent
                            ? `Show context used in last prompt (${displayedContext.items.length})`
                            : `Show context (${displayedContext.items.length})`
                          : 'Show context'
                      }
                      className={cn(
                        'extend-touch-target inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border bg-background px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none max-sm:h-9 max-sm:px-3 pointer-coarse:h-9 pointer-coarse:px-3',
                        contextOpen && 'lg:hidden'
                      )}
                      data-slot="prompt-context-trigger"
                      type="button"
                      onClick={() => {
                        if (window.matchMedia('(min-width: 64rem)').matches) {
                          setContextOpen(true);
                        } else {
                          setContextSheetOpen(true);
                        }
                      }}
                    >
                      <FileTextIcon className="size-3.5 text-muted-foreground" />
                      Context
                      {displayedContext.items.length > 0 ? (
                        <span className="text-muted-foreground tabular-nums">
                          {displayedContext.items.length}
                        </span>
                      ) : null}
                    </button>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span
                    className="hidden items-center gap-1.5 text-[11px] text-muted-foreground select-none sm:inline-flex"
                    title="Enter or ⌘↵ to send · Shift+Enter for newline"
                  >
                    {status === 'streaming' ? (
                      <>
                        <PromptComposerKbd>↵</PromptComposerKbd> queue ·{' '}
                        <PromptComposerKbd>⌘↵</PromptComposerKbd> steer
                      </>
                    ) : (
                      <>
                        <PromptComposerKbd>↵</PromptComposerKbd> /{' '}
                        <PromptComposerKbd>⌘↵</PromptComposerKbd> send
                      </>
                    )}
                  </span>
                  <PromptComposerActions
                    className="[&>button]:max-sm:h-9 [&>button]:max-sm:min-w-9 [&>button]:pointer-coarse:h-9 [&>button]:pointer-coarse:min-w-9"
                    queue={composer}
                    onStop={stopRun}
                  />
                </div>
              </InputGroupAddon>
            </InputGroup>
          </form>
        </div>
      </div>

      {hasContext ? (
        <PromptContextPanels
          contextDescription={displayedContext.description}
          contextFooter={contextFooter}
          contextOpen={contextOpen}
          contextSheetOpen={contextSheetOpen}
          contextTitle={displayedContext.title}
          hasActiveSkill={displayedContext.hasActiveSkill}
          items={displayedContext.items}
          onCloseDesktop={() => setContextOpen(false)}
          onSheetOpenChange={setContextSheetOpen}
        />
      ) : null}
    </div>
  );
}
