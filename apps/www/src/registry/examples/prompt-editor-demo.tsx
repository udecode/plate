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
import { PromptEditor } from '@/registry/components/editor/prompt-editor';
import {
  type PromptQuote,
  appendPromptQuote,
  formatQuotedPrompt,
  parseQuotedPrompt,
} from '@/registry/components/editor/prompt-message';
import {
  PromptComposerActions,
  PromptQueueRail,
  PromptQuoteChips,
  PromptQuoteEmbed,
  PromptQuoteReplyButton,
  PromptSelectionQuotePopover,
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
  const [quotes, setQuotes] = React.useState<readonly PromptQuote[]>([]);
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
  const editorRef = React.useRef<{ focus: () => void }>(null);
  const listRef = React.useRef<HTMLOListElement>(null);
  const focus = () => editorRef.current?.focus();

  const queue = usePromptQueue({
    draft: { files, quotes, text },
    status,
    onLoad: (draft) => {
      setText(draft?.text ?? '');
      setQuotes(draft?.quotes ?? []);
      setFiles([...(draft?.files ?? [])]);
      focus();
    },
    onSend: async (item, steer) => {
      if (steer) await stop();

      const attached = new DataTransfer();

      for (const file of item.files ?? []) attached.items.add(file);
      void sendMessage({
        files: await convertFileListToFileUIParts(attached.files),
        text: formatQuotedPrompt(item.quotes ?? [], item.text),
      });
    },
  });

  const addFiles = (added: File[]) => setFiles((cur) => [...cur, ...added]);
  const addQuote = (quote: Omit<PromptQuote, 'id'>) => {
    setQuotes((cur) => appendPromptQuote(cur, quote, crypto.randomUUID()));
    focus();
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
              className="group/quote-source relative flex flex-col gap-1.5 rounded-md border p-3"
              data-role={message.role}
              data-slot="chat-message"
            >
              {message.role === 'user' ? (
                modelParts[message.id]?.map((part, index) => {
                  if (part.type === 'text') {
                    const parsed = parseQuotedPrompt(part.text);

                    return (
                      // oxlint-disable-next-line react-doctor/no-array-index-as-key -- A sent message's parts never change.
                      <div key={index}>
                        <PromptQuoteEmbed quotes={parsed.quotes} />
                        <p
                          className="whitespace-pre-wrap"
                          data-slot="model-part"
                          data-type="text"
                        >
                          {parsed.text}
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
                    data-assistant-quote-source={message.id}
                  >
                    {reply}
                  </p>
                  {!(queue.busy && message.id === messages.at(-1)?.id) && (
                    <PromptQuoteReplyButton
                      className="absolute top-2 right-2"
                      text={reply}
                      onQuote={addQuote}
                    />
                  )}
                </>
              )}
            </li>
          );
        })}
      </ol>
      <PromptSelectionQuotePopover containerRef={listRef} onQuote={addQuote} />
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
          {(files.length > 0 || quotes.length > 0) && (
            <InputGroupAddon align="block-start" className="flex-wrap">
              <PromptQuoteChips
                quotes={quotes}
                onRemove={(quote) => {
                  setQuotes(quotes.filter((q) => q !== quote));
                  focus();
                }}
              />
              {files.map((file, index) => (
                <span
                  // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Attachment chips hold no state, and two files can share a name.
                  key={`${index}-${file.name}`}
                  className="flex items-center gap-1.5 rounded-md border py-0.5 pr-0.5 pl-2 text-xs text-foreground"
                  data-filename={file.name}
                  data-slot="attachment"
                >
                  <FileTextIcon />
                  {file.name}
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
            className="p-3"
            complete={suggestPromptContinuation}
            items={PROMPT_MENTION_ITEMS}
            placeholder="Ask the agent to change your code..."
            value={text}
            onChange={setText}
            onFiles={addFiles}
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
