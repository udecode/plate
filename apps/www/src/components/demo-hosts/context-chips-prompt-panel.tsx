'use client';

import { Chat, useChat } from '@ai-sdk/react';
import { convertFileListToFileUIParts, type UIMessage } from 'ai';
import { AtSignIcon, FileTextIcon, PlusIcon, XIcon } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import {
  PromptCiteEmbed,
  PromptCiteReplyButton,
  PromptCiteSelectionPopover,
  scrollAndHighlightCite,
} from '@/registry/components/editor/prompt-cite';
import {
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
import { keyedParts } from '@/registry/examples/values/agent-composer-presets';
import {
  createPromptDemoTransport,
  formatFilePartData,
  PROMPT_INITIAL_MESSAGES,
  PROMPT_MENTION_ITEMS,
  type PromptDemoModelParts,
  suggestPromptContinuation,
} from '@/registry/examples/values/prompt-editor-value';

import {
  AgentAvatar,
  MessageChip,
  USER_BUBBLE_CLASS,
} from './context-chips-message-view';

const LARGE_PASTE_CHARS = 2000;
const LARGE_PASTE_LINES = 20;

export function PromptEditorPanel({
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
