'use client';

import { cn } from 'cn';
import { FileTextIcon, PaperclipIcon, XIcon } from 'lucide-react';
import * as React from 'react';

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  type PromptCommand,
  type PromptContextSource,
  PromptEditor,
  type PromptEditorHandle,
  type PromptSkill,
} from '@/registry/components/editor/prompt-editor';
import { parsePromptMessage } from '@/registry/components/editor/prompt-message';
import {
  PromptComposerActions,
  PromptQueueRail,
  usePromptQueue,
} from '@/registry/components/editor/prompt-queue';

const LARGE_PASTE_CHARS = 2000;
const LARGE_PASTE_LINES = 20;

let nextMessageSeq = 0;

const createMessageId = (prefix: 'a' | 'u') => {
  nextMessageSeq += 1;
  return `${prefix}-${nextMessageSeq}`;
};

export type PromptChatMessage = Readonly<{
  attachments?: readonly string[];
  id: string;
  role: 'assistant' | 'user';
  text: string;
}>;

const DEFAULT_SOURCES: readonly PromptContextSource[] = [
  {
    id: 'files',
    items: [
      {
        description: 'App shell and global metadata',
        label: 'src/app/layout.tsx',
        ref: 'file:src/app/layout.tsx',
      },
      {
        description: 'Session middleware and token checks',
        label: 'src/lib/auth.ts',
        ref: 'file:src/lib/auth.ts',
      },
      {
        description: 'Database client and query helpers',
        label: 'src/lib/db.ts',
        ref: 'file:src/lib/db.ts',
      },
    ],
    label: 'Files',
  },
  {
    id: 'docs',
    items: [
      {
        description: 'REST endpoints and rate limits',
        label: 'docs/api.md',
        ref: 'doc:docs/api.md',
      },
      {
        description: 'Deployment checklist and env vars',
        label: 'docs/deploy.md',
        ref: 'doc:docs/deploy.md',
      },
    ],
    label: 'Docs',
  },
];

const DEFAULT_COMMANDS: readonly PromptCommand[] = [
  {
    description: 'Audit a diff or file for edge cases and regressions',
    label: 'review',
    name: 'review',
    onRun: ({ insertText }) =>
      insertText('Review for edge cases, race conditions, and missing tests: '),
  },
  {
    description: 'Write focused unit or integration tests',
    label: 'test',
    name: 'test',
    onRun: ({ insertText }) =>
      insertText('Add focused regression tests covering: '),
  },
  {
    description: 'Simplify structure without changing external behavior',
    label: 'refactor',
    name: 'refactor',
    onRun: ({ insertText }) =>
      insertText('Simplify and remove redundant layers in: '),
  },
  {
    description: 'Walk through how a module works step by step',
    label: 'explain',
    name: 'explain',
    onRun: ({ insertText }) =>
      insertText('Trace the runtime flow and invariants of: '),
  },
];

const DEFAULT_SKILLS: readonly PromptSkill[] = [
  {
    description: 'Verify public contracts and edge cases before merging',
    label: 'review',
    name: 'review',
  },
  {
    description: 'Write a failing test first, then implement the fix',
    label: 'tdd',
    name: 'tdd',
  },
  {
    description: 'Update user-facing guides alongside code changes',
    label: 'docs',
    name: 'docs',
  },
];

const INITIAL_MESSAGES: readonly PromptChatMessage[] = [
  {
    id: 'welcome',
    role: 'assistant',
    text: 'Ready when you are. Type @ to attach files or docs, / for commands, $ for skills, or paste images and long logs directly into the composer.',
  },
];

function renderUserText(text: string) {
  return parsePromptMessage(text).map((segment, index) => {
    if (segment.type === 'mention') {
      return (
        <span
          key={`m-${index}`}
          className="mx-0.5 inline-flex items-center rounded-md border bg-muted/60 px-1.5 py-0.5 align-baseline text-xs font-medium"
        >
          @{segment.label || segment.ref}
        </span>
      );
    }

    if (segment.type === 'cite') {
      return (
        <React.Fragment key={`c-${index}`}>
          {segment.cite.comment ?? segment.cite.text}
        </React.Fragment>
      );
    }

    return <React.Fragment key={`t-${index}`}>{segment.text}</React.Fragment>;
  });
}

/** A one-click starter prompt shown above the composer. */
export type PromptSuggestion = Readonly<{ label: string; prompt: string }>;

export function PromptComposer({
  className,
  commands = DEFAULT_COMMANDS,
  initialFiles,
  initialMessages = INITIAL_MESSAGES,
  initialValue = '',
  onSubmitPrompt,
  placeholder = 'Ask anything... Type @ for context, / for commands, Shift+Enter for newline',
  skills = DEFAULT_SKILLS,
  sources = DEFAULT_SOURCES,
  suggestions,
}: {
  className?: string;
  commands?: readonly PromptCommand[];
  /** Files attached to the first draft. */
  initialFiles?: readonly File[];
  initialMessages?: readonly PromptChatMessage[];
  /** First draft, in the `<mention>` and `<cite>` message format. */
  initialValue?: string;
  onSubmitPrompt?: (payload: {
    files: readonly File[];
    text: string;
  }) => Promise<string | void> | string | void;
  placeholder?: string;
  skills?: readonly PromptSkill[];
  sources?: readonly PromptContextSource[];
  suggestions?: readonly PromptSuggestion[];
}) {
  const [text, setText] = React.useState(initialValue);
  const [files, setFiles] = React.useState<File[]>(() => [
    ...(initialFiles ?? []),
  ]);
  const [messages, setMessages] =
    React.useState<readonly PromptChatMessage[]>(initialMessages);
  const [status, setStatus] = React.useState<'ready' | 'streaming'>('ready');
  const timerRef = React.useRef<number | null>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const editorRef = React.useRef<PromptEditorHandle>(null);

  const focus = () => editorRef.current?.focus();
  const addFiles = (added: File[]) => {
    if (added.length === 0) return;
    setFiles((current) => [...current, ...added]);
  };

  const stopRun = React.useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setStatus('ready');
  }, []);

  React.useEffect(() => () => stopRun(), [stopRun]);

  const queue = usePromptQueue({
    draft: { files, text },
    status,
    onLoad: (draft) => {
      setText(draft?.text ?? '');
      setFiles([...(draft?.files ?? [])]);
      focus();
    },
    onSend: async (item, steer) => {
      if (steer) stopRun();

      const itemFiles = item.files ?? [];
      const userId = createMessageId('u');

      setMessages((current) => [
        ...current,
        {
          attachments: itemFiles.map((file) => file.name),
          id: userId,
          role: 'user',
          text: item.text,
        },
      ]);

      setStatus('streaming');

      if (onSubmitPrompt) {
        try {
          const reply = await onSubmitPrompt({
            files: itemFiles,
            text: item.text,
          });
          if (typeof reply === 'string' && reply.length > 0) {
            setMessages((current) => [
              ...current,
              {
                id: createMessageId('a'),
                role: 'assistant',
                text: reply,
              },
            ]);
          }
        } finally {
          setStatus('ready');
        }
        return;
      }

      const mentions = parsePromptMessage(item.text).filter(
        (segment) => segment.type === 'mention'
      );

      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const summaryParts: string[] = [];
        if (mentions.length > 0) {
          summaryParts.push(
            `Context: ${mentions.map((m) => m.label).join(', ')}`
          );
        }
        if (itemFiles.length > 0) {
          summaryParts.push(
            `Attachments: ${itemFiles.map((file) => file.name).join(', ')}`
          );
        }
        const details =
          summaryParts.length > 0 ? ` (${summaryParts.join(' · ')})` : '';

        setMessages((current) => [
          ...current,
          {
            id: createMessageId('a'),
            role: 'assistant',
            text: `Queued prompt received${details}. Wire onSubmitPrompt to connect your model endpoint.`,
          },
        ]);
        setStatus('ready');
      }, 900);
    },
  });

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
    addFiles([
      new File([pasted], 'pasted-context.txt', { type: 'text/plain' }),
    ]);
  };

  return (
    <div
      className={cn('mx-auto flex w-full max-w-2xl flex-col gap-4', className)}
      data-slot="prompt-composer"
    >
      <ol
        aria-live="polite"
        className="flex flex-col gap-3 text-sm"
        data-slot="prompt-messages"
      >
        {messages.map((message) =>
          message.role === 'assistant' ? (
            <li key={message.id} className="flex items-start gap-2.5">
              <div className="flex size-7 shrink-0 items-center justify-center text-foreground">
                <PlateAiIcon
                  blink={message === messages.at(-1)}
                  className="size-5"
                  still={message !== messages.at(-1)}
                />
              </div>
              <div className="min-w-0 flex-1 rounded-xl border bg-card px-3.5 py-2.5 leading-6 text-card-foreground shadow-2xs">
                {message.text}
              </div>
            </li>
          ) : (
            <li
              key={message.id}
              className="flex flex-col items-end gap-1.5 self-end"
            >
              <div className="max-w-[85%] rounded-2xl rounded-ee-sm border bg-background px-3.5 py-2 leading-6 whitespace-pre-wrap shadow-2xs">
                {renderUserText(message.text)}
              </div>
              {message.attachments && message.attachments.length > 0 ? (
                <div className="flex flex-wrap justify-end gap-1.5">
                  {message.attachments.map((filename, index) => (
                    <span
                      // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Sent message attachments are immutable.
                      key={`${filename}-${index}`}
                      className="inline-flex max-w-48 items-center gap-1 rounded-md border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
                    >
                      <FileTextIcon className="size-3 shrink-0" />
                      <MiddleTruncate>{filename}</MiddleTruncate>
                    </span>
                  ))}
                </div>
              ) : null}
            </li>
          )
        )}
        {status === 'streaming' ? (
          <li className="flex items-center gap-2.5 text-xs text-muted-foreground">
            <div className="flex size-7 shrink-0 items-center justify-center text-foreground">
              <PlateAiIcon className="size-5" state="thinking" />
            </div>
            <span>Working... Send another prompt to queue or steer.</span>
          </li>
        ) : null}
      </ol>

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
        {suggestions && suggestions.length > 0 ? (
          <div
            className="mb-2 no-scrollbar flex flex-nowrap gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible"
            data-slot="prompt-suggestions"
          >
            {suggestions.map((suggestion) => (
              <button
                key={suggestion.label}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full border bg-background px-2.5 text-xs font-medium whitespace-nowrap text-foreground shadow-2xs transition-colors hover:bg-muted motion-reduce:transition-none pointer-coarse:h-9 pointer-coarse:px-3"
                type="button"
                onClick={() => {
                  if (text.trim().length === 0) {
                    setText(suggestion.prompt);
                    focus();
                  } else if (
                    !editorRef.current?.insertText(suggestion.prompt, {
                      focus: true,
                    })
                  ) {
                    setText(
                      (current) => `${current.trimEnd()} ${suggestion.prompt}`
                    );
                    focus();
                  }
                }}
              >
                {suggestion.label}
              </button>
            ))}
          </div>
        ) : null}
        <InputGroup className="rounded-xl bg-background shadow-xs">
          {files.length > 0 ? (
            <InputGroupAddon align="block-start" className="flex-wrap gap-1.5">
              {files.map((file, index) => (
                <span
                  // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Two attached files may share a name.
                  key={`${index}-${file.name}`}
                  className="flex max-w-full min-w-0 items-center gap-1.5 rounded-md border bg-muted/40 py-0.5 ps-2 pe-0.5 text-xs text-foreground"
                  data-filename={file.name}
                  data-slot="attachment"
                >
                  <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <MiddleTruncate>{file.name}</MiddleTruncate>
                  <InputGroupButton
                    aria-label={`Remove ${file.name}`}
                    className="size-4 text-muted-foreground hover:text-foreground"
                    size="icon-xs"
                    onClick={() => {
                      setFiles((current) =>
                        current.filter((candidate) => candidate !== file)
                      );
                      focus();
                    }}
                  >
                    <XIcon className="size-3" />
                  </InputGroupButton>
                </span>
              ))}
            </InputGroupAddon>
          ) : null}
          <PromptEditor
            ref={editorRef}
            aria-label="Prompt message"
            className="min-h-20 p-3.5"
            commands={commands}
            markdownReveal
            placeholder={placeholder}
            skills={skills}
            sources={sources}
            value={text}
            onChange={setText}
            onFiles={addFiles}
            onKeyDown={queue.onKeyDown}
            onPaste={handlePaste}
          />
          <InputGroupAddon
            align="block-end"
            className="items-center justify-between gap-2"
          >
            <div className="flex items-center gap-1">
              <InputGroupButton
                aria-label="Attach files"
                size="icon-sm"
                variant="ghost"
                onClick={() => inputRef.current?.click()}
              >
                <PaperclipIcon />
              </InputGroupButton>
              <span className="hidden text-xs text-muted-foreground sm:inline">
                @ context · / commands · $ skills
              </span>
            </div>
            <PromptComposerActions queue={queue} onStop={stopRun} />
          </InputGroupAddon>
        </InputGroup>
      </form>
    </div>
  );
}
