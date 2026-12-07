'use client';

import { Chat, useChat } from '@ai-sdk/react';
import { convertFileListToFileUIParts, type UIMessage } from 'ai';
import { FileTextIcon, PlusIcon, XIcon } from 'lucide-react';
import * as React from 'react';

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
import {
  createPromptDemoTransport,
  formatFilePartData,
  PROMPT_INITIAL_MESSAGES,
  PROMPT_MENTION_ITEMS,
  suggestPromptContinuation,
  type PromptDemoModelParts,
} from '@/registry/examples/values/prompt-editor-value';

const LARGE_PASTE_CHARS = 2000;
const LARGE_PASTE_LINES = 20;

export default function PromptEditorDemo() {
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
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4 px-4 py-6">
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
              className="group/cite-source relative flex flex-col gap-1.5 rounded-md border p-3"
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
      <form data-status={status} onSubmit={queue.onSubmit}>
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
        <InputGroup>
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
            className="p-3"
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
    </div>
  );
}
