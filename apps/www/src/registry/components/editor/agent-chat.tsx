'use client';

import { useChat } from '@ai-sdk/react';
import {
  type UIMessage,
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithToolCalls,
} from 'ai';
import { cn } from 'cn';
import {
  FileTextIcon,
  Loader2Icon,
  MessageSquareTextIcon,
  QuoteIcon,
  SquarePenIcon,
  XIcon,
} from 'lucide-react';
import { byId, elementOf, point } from 'platejs';
import {
  createPromptCiteSelector,
  expandPromptCitations,
  formatPromptMention,
  parsePromptMessage,
  type PromptCite,
} from 'platejs/agent/prompt';
import type { AIActivity, EditorAI, EditorAIOptions } from 'platejs/ai';
import {
  type UseWebMCPOptions,
  useEditorAI,
  useWebMCP,
} from 'platejs/ai/react';
import { scrollEditorIntoView } from 'platejs/dom';
import { useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { InputGroup, InputGroupAddon } from '@/components/ui/input-group';
import { aiVisibilityLens } from '@/registry/components/editor/ai-lens';
import { getAIConfig } from '@/registry/components/editor/ai-models';
import {
  PromptCiteSelectionPopover,
  useChatResizeScrollPin,
} from '@/registry/components/editor/chat-cite-reader';
import {
  Marker,
  MarkerContent,
  MarkerIcon,
} from '@/registry/components/editor/marker';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from '@/registry/components/editor/message-scroller';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  type PromptCiteSourceAnchor,
  scrollAndHighlightCite,
} from '@/registry/components/editor/prompt-cite-dom';
import {
  PromptEditor,
  type PromptEditorHandle,
} from '@/registry/components/editor/prompt-editor';
import {
  PromptComposerActions,
  PromptQueueRail,
} from '@/registry/components/editor/prompt-queue';
import { aiUser } from '@/registry/components/editor/use-chat';
import { usePromptComposer } from '@/registry/components/editor/use-prompt-composer';

import {
  countRecentAssistantSteps,
  HOSTED_CHAT_BYOK_BODY_LIMIT_BYTES,
  HOSTED_CHAT_BYOK_MAX_BYTES,
  HOSTED_CHAT_ENVELOPE_SAFETY_BYTES,
  HOSTED_CHAT_PREPAID_BODY_LIMIT_BYTES,
  HOSTED_CHAT_PREPAID_MAX_BYTES,
  useAgentChatEditorContext,
  utf8ByteLength,
  windowAgentChatMessages,
} from './agent-chat-context';
import {
  type AgentChatInkRequest,
  isRecord,
  prunePriorInkMessages,
  useAgentChatInkReview,
} from './agent-chat-ink';
import { AgentMessage } from './agent-chat-message';
import { STREAMING_MARKDOWN_PLUGINS } from './streaming-markdown';

export type { AgentChatInkRequest };

const denyAllBrowserTools = () => false;

const MAX_AGENT_AUTO_STEPS = 12;

const describeError = (error: Error) => {
  try {
    const parsed: unknown = JSON.parse(error.message);

    if (isRecord(parsed) && typeof parsed.error === 'string') {
      return parsed.error;
    }
  } catch {
    // Not a JSON error body.
  }

  return error.message || 'The agent request failed.';
};

function AgentChatResizeScrollPin({
  active,
  contentRef,
  viewportRef,
}: {
  active: boolean;
  contentRef: React.RefObject<HTMLDivElement | null>;
  viewportRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { scrollToEnd } = useMessageScroller();

  useChatResizeScrollPin({
    active,
    containerRef: viewportRef,
    contentRef,
    onPinEnd: () => scrollToEnd({ behavior: 'auto' }),
    reversed: false,
  });

  return null;
}

/** Optional browser `window.toolManager` exposure policy for `AgentChat`. */
type AgentChatBrowserWebMCPOptions = Readonly<{
  allow: UseWebMCPOptions['allow'];
  enabled?: boolean;
  onError?: UseWebMCPOptions['onError'];
  prefix?: UseWebMCPOptions['prefix'];
  toolManager?: UseWebMCPOptions['toolManager'];
}>;

/** A one-click prompt shown while the chat is empty. */
export type AgentChatStarterPrompt = Readonly<{
  label: string;
  prompt: string;
}>;

const DEFAULT_STARTER_PROMPTS: readonly AgentChatStarterPrompt[] = [
  {
    label: 'Summarize this document',
    prompt: 'Summarize this document in three short bullet points.',
  },
  {
    label: 'Tighten the opening',
    prompt:
      'Tighten the opening paragraph so it states the main point in two sentences.',
  },
  {
    label: 'Flag unclear sentences',
    prompt:
      'Find the least clear sentences in this document and suggest clearer wording.',
  },
];

type AgentChatAccess = NonNullable<EditorAIOptions['access']>;

const ACCESS_OPTIONS: ReadonlyArray<{
  label: string;
  value: AgentChatAccess;
}> = [
  { label: 'Suggest', value: 'suggest' },
  { label: 'Direct', value: 'edit' },
];

type AgentChatProps = {
  access?: AgentChatAccess;
  agent?: EditorAI;
  browserWebMCP?: false | AgentChatBrowserWebMCPOptions;
  className?: string;
  initialMessages?: UIMessage[];
  /** Shows the `Suggest | Direct` toggle in the header when provided. */
  onAccessChange?: (access: AgentChatAccess) => void;
  onClose?: () => void;
  onInkRequestHandled?: (id: number) => void;
  pendingInkRequest?: AgentChatInkRequest | null;
  starterPrompts?: readonly AgentChatStarterPrompt[];
};

/**
 * A sidebar chat with an agent that reads and edits the document through the
 * editor tools. Defaults to `access = 'suggest'` so edits land as reviewable
 * suggestions unless the caller opts into `access = 'edit'` direct editing.
 * Render it inside the editor's `EditorRoot`.
 */
export function AgentChat(props: AgentChatProps) {
  if (props.agent) {
    return <AgentChatSession {...props} agent={props.agent} />;
  }

  return <ManagedAgentChat {...props} />;
}

function ManagedAgentChat(props: AgentChatProps) {
  const agent = useEditorAI({
    access: props.access ?? 'suggest',
    authorId: aiUser.id,
    lens: aiVisibilityLens,
  });

  return <AgentChatSession {...props} agent={agent} />;
}

function AgentChatSession({
  access = 'suggest',
  agent,
  browserWebMCP = false,
  className,
  initialMessages,
  onAccessChange,
  onClose,
  onInkRequestHandled,
  pendingInkRequest,
  starterPrompts = DEFAULT_STARTER_PROMPTS,
}: AgentChatProps & { agent: EditorAI }) {
  const hasComments = agent.tools.some(
    (tool) => tool.name === 'editor_comment'
  );
  const hasInk = agent.tools.some((tool) => tool.name === 'editor_read_ink');
  const browserOptions = browserWebMCP || undefined;

  useWebMCP(agent, {
    allow: browserOptions?.allow ?? denyAllBrowserTools,
    enabled: Boolean(browserOptions) && (browserOptions?.enabled ?? true),
    ...(browserOptions?.onError !== undefined
      ? { onError: browserOptions.onError }
      : {}),
    ...(browserOptions?.prefix !== undefined
      ? { prefix: browserOptions.prefix }
      : {}),
    ...(browserOptions?.toolManager !== undefined
      ? { toolManager: browserOptions.toolManager }
      : {}),
  });

  const editor = useEditor();
  const markdownEditor = useCreateEditor({
    plugins: STREAMING_MARKDOWN_PLUGINS,
  });
  // Counts New chat presses, so a steer that resolves after one sends nothing.
  const chatSessionRef = React.useRef(0);
  const editorRef = React.useRef<PromptEditorHandle>(null);
  const messagesRef = React.useRef<HTMLDivElement>(null);
  const scrollerViewportRef = React.useRef<HTMLDivElement>(null);
  const toolAbortRef = React.useRef<AbortController | null>(null);
  const stoppedRef = React.useRef(false);
  const unmountedRef = React.useRef(false);
  const ownedPresenceRef = React.useRef<AIActivity | null>(null);

  const clearChatPresence = React.useCallback(() => {
    const owned = ownedPresenceRef.current;

    ownedPresenceRef.current = null;
    if (owned !== null && agent.activity.get() === owned) {
      agent.activity.set(null);
    }
  }, [agent]);

  const resetToolAbort = React.useCallback(() => {
    stoppedRef.current = false;
    toolAbortRef.current?.abort();
    const next = new AbortController();

    toolAbortRef.current = next;

    return next;
  }, []);

  React.useEffect(() => {
    unmountedRef.current = false;

    return () => {
      unmountedRef.current = true;
      stoppedRef.current = true;
      toolAbortRef.current?.abort();
      toolAbortRef.current = null;
      clearChatPresence();
    };
  }, [clearChatPresence]);

  const transport = React.useMemo(
    () =>
      new DefaultChatTransport<UIMessage>({
        prepareSendMessagesRequest: ({ body, id, messages }) => {
          const { api: apiEndpoint, apiKey, model } = getAIConfig();
          const envelope = {
            ...body,
            agent: {
              access,
              comments: hasComments,
              ink: hasInk,
              prefix: 'editor',
            },
            apiKey: apiKey || undefined,
            id,
            messages: [] as UIMessage[],
            mode: 'agent',
            model: model || undefined,
          };
          const bodyLimit = apiKey
            ? HOSTED_CHAT_BYOK_BODY_LIMIT_BYTES
            : HOSTED_CHAT_PREPAID_BODY_LIMIT_BYTES;
          const envelopeBytes = utf8ByteLength(JSON.stringify(envelope));
          const maxBytes = Math.min(
            apiKey ? HOSTED_CHAT_BYOK_MAX_BYTES : HOSTED_CHAT_PREPAID_MAX_BYTES,
            Math.max(
              8 * 1024,
              bodyLimit - envelopeBytes - HOSTED_CHAT_ENVELOPE_SAFETY_BYTES
            )
          );

          return {
            api: apiEndpoint,
            body: {
              ...envelope,
              messages: windowAgentChatMessages(
                prunePriorInkMessages(messages).map((msg) =>
                  msg.role === 'user'
                    ? {
                        ...msg,
                        parts: msg.parts.map((part) =>
                          part.type === 'text'
                            ? {
                                ...part,
                                text: expandPromptCitations(part.text),
                              }
                            : part
                        ),
                      }
                    : msg
                ),
                { maxBytes }
              ),
            },
          };
        },
      }),
    [access, hasComments, hasInk]
  );

  const chat = useChat({
    ...(initialMessages ? { messages: initialMessages } : {}),
    transport,
    sendAutomaticallyWhen: (options) =>
      !stoppedRef.current &&
      countRecentAssistantSteps(options.messages) < MAX_AGENT_AUTO_STEPS &&
      lastAssistantMessageIsCompleteWithToolCalls(options),
    onToolCall: async ({ toolCall }) => {
      const controller = toolAbortRef.current;
      const settleAborted = () => {
        if (unmountedRef.current) return;

        void chat.addToolOutput({
          errorText: 'Stopped by user.',
          state: 'output-error',
          tool: toolCall.toolName,
          toolCallId: toolCall.toolCallId,
        });
      };

      if (!controller || controller.signal.aborted) {
        settleAborted();

        return;
      }

      try {
        const isReadInk = toolCall.toolName === 'editor_read_ink';
        const rawInput = isRecord(toolCall.input) ? toolCall.input : {};
        const result = await agent.run(
          toolCall.toolName,
          isReadInk ? { ...rawInput, includeImages: false } : rawInput,
          { signal: controller.signal }
        );

        if (controller.signal.aborted) {
          settleAborted();

          return;
        }

        ownedPresenceRef.current = agent.activity.get();

        void chat.addToolOutput({
          output: result,
          tool: toolCall.toolName,
          toolCallId: toolCall.toolCallId,
        });
      } catch (error) {
        if (controller.signal.aborted) {
          settleAborted();

          return;
        }

        void chat.addToolOutput({
          errorText:
            error instanceof Error ? error.message : 'The tool call failed.',
          state: 'output-error',
          tool: toolCall.toolName,
          toolCallId: toolCall.toolCallId,
        });
      }
    },
  });

  const busy = chat.status === 'submitted' || chat.status === 'streaming';
  const {
    clearInkHistory,
    clearInkTurnActive,
    inkNotice,
    isInkTurnActive,
    setInkNotice,
  } = useAgentChatInkReview({
    agent,
    busy,
    clearChatPresence,
    editor,
    onInkRequestHandled,
    onPresenceCaptured: (presence) => {
      ownedPresenceRef.current = presence;
    },
    onSendMessage: (message) => {
      void chat.sendMessage(message);
    },
    pendingInkRequest,
    resetToolAbort,
    unmountedRef,
  });

  React.useEffect(() => {
    if (chat.status === 'submitted') {
      agent.activity.set({
        label: isInkTurnActive() ? 'Reviewing ink' : 'Thinking',
        selection: null,
        state: 'thinking',
      });
      ownedPresenceRef.current = agent.activity.get();
    } else if (chat.status === 'ready' || chat.status === 'error') {
      clearInkTurnActive();
      clearChatPresence();
    }
  }, [
    agent,
    chat.status,
    clearChatPresence,
    clearInkTurnActive,
    isInkTurnActive,
  ]);

  const { activeCommentId, activeSelection, mentionItems } =
    useAgentChatEditorContext(editor, agent);

  const focusComposer = () => editorRef.current?.focus();
  const promptQueue = usePromptComposer({
    status: chat.status,
    onFocus: focusComposer,
    onSend: async (item, steer) => {
      const session = chatSessionRef.current;

      if (steer) {
        stoppedRef.current = true;
        toolAbortRef.current?.abort();
        await chat.stop();
      }
      // A New chat during the stop drops the steered message.
      if (unmountedRef.current || session !== chatSessionRef.current) return;

      resetToolAbort();
      void chat.sendMessage({
        parts: [{ text: item.message, type: 'text' }],
        role: 'user',
      });
    },
  });
  const { draft: input, setDraft: setInput } = promptQueue;

  const citeInComposer = (
    cite: PromptCite,
    sourceAnchor?: PromptCiteSourceAnchor
  ) => {
    editorRef.current?.cite(cite, {
      openComment: Boolean(sourceAnchor),
      sourceAnchor,
    });
  };

  const jumpToCite = (cite: PromptCite) => {
    if (cite.source === 'document' && cite.blockId) {
      const key = byId(editor, cite.blockId);
      const target = key ? elementOf(editor, key) : null;

      if (target) {
        void scrollEditorIntoView(editor, point(target.start, target.root));

        return;
      }
    }
    scrollAndHighlightCite(messagesRef.current, cite);
  };

  const initialMessageIds = React.useMemo(
    () => new Set(initialMessages?.map((message) => message.id)),
    [initialMessages]
  );
  const showStarterPrompts =
    starterPrompts.length > 0 &&
    !busy &&
    (chat.messages.length === 0 ||
      chat.messages.every((message) => initialMessageIds.has(message.id)));

  const canClear =
    chat.messages.some((message) => !initialMessageIds.has(message.id)) ||
    Boolean(chat.error) ||
    Boolean(inkNotice);

  const clearChat = () => {
    stoppedRef.current = true;
    toolAbortRef.current?.abort();
    clearChatPresence();
    void chat.stop();
    chat.setMessages([]);
    chat.clearError();
    clearInkHistory();
    setInput('');
    promptQueue.reset();
    chatSessionRef.current += 1;
  };

  return (
    <aside
      aria-label="Document agent"
      className={cn(
        'flex h-full min-h-0 w-full min-w-0 flex-col bg-background',
        className
      )}
      data-slot="agent-chat"
      data-status={chat.status}
    >
      <header className="flex h-11 shrink-0 items-center gap-1.5 border-b px-3">
        <PlateAiIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
          state={
            chat.status === 'submitted'
              ? 'thinking'
              : chat.status === 'streaming'
                ? 'writing'
                : chat.status === 'error'
                  ? 'blocked'
                  : 'idle'
          }
        />
        <h2 className="min-w-0 grow truncate text-sm font-medium">
          Document agent
        </h2>
        {onAccessChange && (
          <div
            aria-label="Agent access"
            className="inline-flex h-7 shrink-0 items-center rounded-md bg-muted p-0.5"
            data-slot="agent-chat-access"
            role="group"
          >
            {ACCESS_OPTIONS.map((option) => (
              <button
                key={option.value}
                aria-pressed={access === option.value}
                className={cn(
                  'inline-flex h-6 cursor-pointer items-center rounded-sm px-2 text-xs font-medium transition-[color,background-color,box-shadow] outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                  access === option.value
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-foreground/70 hover:text-foreground dark:text-muted-foreground dark:hover:text-foreground'
                )}
                data-agent-access={option.value}
                onClick={() => onAccessChange(option.value)}
                type="button"
              >
                {option.label}
              </button>
            ))}
          </div>
        )}
        {(canClear || onClose) && (
          <div className="-me-1.5 flex shrink-0 items-center">
            {canClear && (
              <Button
                aria-label="New chat"
                className="size-7"
                data-slot="agent-chat-clear"
                onClick={clearChat}
                size="icon-sm"
                title="New chat"
                variant="ghost"
              >
                <SquarePenIcon />
              </Button>
            )}
            {onClose && (
              <Button
                aria-label="Close agent chat"
                className="size-7"
                onClick={onClose}
                size="icon-sm"
                variant="ghost"
              >
                <XIcon />
              </Button>
            )}
          </div>
        )}
      </header>

      <MessageScrollerProvider autoScroll defaultScrollPosition="end">
        <AgentChatResizeScrollPin
          active={busy}
          contentRef={messagesRef}
          viewportRef={scrollerViewportRef}
        />
        <MessageScroller className="min-h-0 grow">
          <MessageScrollerViewport
            ref={scrollerViewportRef}
            aria-label="Agent messages"
          >
            <MessageScrollerContent ref={messagesRef} className="gap-4 p-3">
              {chat.messages.length === 0 && (
                <div className="flex flex-col items-center gap-1 px-4 pt-8 text-center text-sm text-muted-foreground">
                  <p className="font-medium text-foreground">
                    Ask about this document
                  </p>
                  <p className="min-h-10 leading-5">
                    {access === 'edit'
                      ? 'Type @ to cite a block. Edits apply directly to the document.'
                      : 'Type @ to cite a block. Edits land as suggestions to review.'}
                  </p>
                </div>
              )}
              {chat.messages.map((message, index) => (
                <MessageScrollerItem
                  key={message.id}
                  messageId={message.id}
                  scrollAnchor={message.role === 'user'}
                >
                  <AgentMessage
                    markdownEditor={markdownEditor}
                    message={message}
                    onCite={citeInComposer}
                    onJumpToCite={jumpToCite}
                    streaming={
                      chat.status === 'streaming' &&
                      index === chat.messages.length - 1
                    }
                  />
                </MessageScrollerItem>
              ))}
              {showStarterPrompts && (
                <div
                  className="flex flex-col gap-1.5 pt-1"
                  data-slot="agent-chat-starters"
                >
                  {starterPrompts.map((item) => (
                    <Button
                      key={item.label}
                      className="h-8 w-full min-w-0 justify-start px-3 text-xs font-normal text-foreground"
                      data-slot="agent-chat-starter"
                      disabled={busy}
                      onClick={() => {
                        resetToolAbort();
                        void chat.sendMessage({
                          parts: [{ text: item.prompt, type: 'text' }],
                          role: 'user',
                        });
                      }}
                      size="sm"
                      title={item.prompt}
                      type="button"
                      variant="outline"
                    >
                      <span className="truncate">{item.label}</span>
                    </Button>
                  ))}
                </div>
              )}
              {chat.status === 'submitted' && (
                <Marker data-slot="agent-chat-thinking">
                  <MarkerIcon>
                    <Loader2Icon className="animate-spin" />
                  </MarkerIcon>
                  <MarkerContent>Thinking...</MarkerContent>
                </Marker>
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>
      <PromptCiteSelectionPopover
        containerRef={messagesRef}
        onCite={citeInComposer}
      />

      {inkNotice && (
        <div
          className="flex items-center gap-2 border-t px-3 py-2 text-xs text-muted-foreground"
          data-slot="agent-chat-ink-notice"
          role="status"
        >
          <p className="min-w-0 grow">{inkNotice}</p>
          <Button
            aria-label="Dismiss ink notice"
            onClick={() => setInkNotice(null)}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      )}

      {chat.error && (
        <div
          className="flex items-start gap-2 border-t px-3 py-2 text-sm"
          data-slot="agent-chat-error"
        >
          <p className="min-w-0 grow text-destructive" role="alert">
            {describeError(chat.error)}
          </p>
          <Button
            onClick={() => {
              resetToolAbort();
              void chat.regenerate();
            }}
            size="sm"
            variant="outline"
          >
            Try again
          </Button>
        </div>
      )}

      <form className="border-t p-2.5 md:p-3" onSubmit={promptQueue.onSubmit}>
        <PromptQueueRail {...promptQueue.railProps} className="mb-2" />
        {(activeSelection || activeCommentId) && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {activeSelection &&
              (activeSelection.firstBlockId ? (
                <Button
                  className="h-6 max-w-full gap-1.5 rounded-md px-2 text-xs text-muted-foreground"
                  data-slot="agent-chat-selection"
                  onClick={() => {
                    const id = activeSelection.firstBlockId;

                    if (!id) return;

                    const mention = formatPromptMention({
                      label: activeSelection.preview,
                      ref: id,
                    });

                    setInput((current) =>
                      parsePromptMessage(current).some(
                        (part) => part.type === 'mention' && part.ref === id
                      )
                        ? current
                        : `${mention} ${current}`
                    );
                  }}
                  size="xs"
                  title="Insert selected block reference"
                  type="button"
                  variant="secondary"
                >
                  <FileTextIcon className="size-3 shrink-0" />
                  <span className="truncate">{activeSelection.preview}</span>
                </Button>
              ) : (
                <span
                  className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-md bg-secondary px-2 text-xs text-muted-foreground"
                  data-slot="agent-chat-selection"
                >
                  <FileTextIcon className="size-3 shrink-0" />
                  <span className="truncate">{activeSelection.preview}</span>
                </span>
              ))}
            {activeSelection?.selectedText && (
              <Button
                className="h-6 gap-1.5 rounded-md px-2 text-xs text-muted-foreground"
                data-slot="agent-chat-cite-selection"
                onClick={() => {
                  const selector = createPromptCiteSelector(
                    activeSelection.selectedText,
                    0,
                    activeSelection.selectedText.length
                  );

                  if (!selector) return;
                  citeInComposer({
                    ...(activeSelection.firstBlockId
                      ? { blockId: activeSelection.firstBlockId }
                      : {}),
                    ...selector,
                    label: activeSelection.label,
                    source: 'document',
                    sourceId: activeSelection.firstBlockId ?? 'document',
                  });
                }}
                size="xs"
                title="Cite the selected text"
                type="button"
                variant="secondary"
              >
                <QuoteIcon className="size-3 shrink-0" />
                Cite
              </Button>
            )}
            {activeCommentId && (
              <Button
                className="h-6 max-w-full gap-1.5 rounded-md px-2 text-xs text-muted-foreground"
                data-slot="agent-chat-comment"
                onClick={() => {
                  const ref = `comment:${activeCommentId}`;
                  const mention = formatPromptMention({
                    label: 'Active comment',
                    ref,
                  });

                  setInput((current) =>
                    parsePromptMessage(current).some(
                      (part) => part.type === 'mention' && part.ref === ref
                    )
                      ? current
                      : `${mention} ${current}`
                  );
                }}
                onPointerDown={(event) => {
                  event.preventDefault();
                  event.nativeEvent.stopPropagation();
                }}
                size="xs"
                title="Insert active comment thread reference"
                type="button"
                variant="secondary"
              >
                <MessageSquareTextIcon className="size-3 shrink-0" />
                <span className="truncate">Active comment</span>
              </Button>
            )}
          </div>
        )}
        <InputGroup>
          <PromptEditor
            ref={editorRef}
            aria-label="Message the document agent"
            menuPlacement="top"
            citeContainerRef={messagesRef}
            className="max-h-40 min-h-10 overflow-y-auto px-3 py-2 text-base md:min-h-16 md:py-3 md:text-sm"
            items={mentionItems}
            placeholder={
              busy
                ? 'Queue a follow-up, or ⌘↵ to steer...'
                : access === 'edit'
                  ? 'Ask the agent to edit directly...'
                  : 'Ask the agent to suggest edits...'
            }
            value={input}
            onChange={setInput}
            onJumpToCite={jumpToCite}
            onKeyDown={promptQueue.onKeyDown}
          />
          <InputGroupAddon align="block-end">
            <PromptComposerActions
              queue={promptQueue}
              onStop={() => {
                stoppedRef.current = true;
                toolAbortRef.current?.abort();
                clearChatPresence();
                void chat.stop();
              }}
            />
          </InputGroupAddon>
        </InputGroup>
        {onAccessChange && (
          <p className="mt-2 truncate text-xs text-muted-foreground">
            {access === 'edit'
              ? 'Direct mode · edits apply directly to the document.'
              : 'Suggest mode · edits land as suggestions to review.'}
          </p>
        )}
      </form>
    </aside>
  );
}
