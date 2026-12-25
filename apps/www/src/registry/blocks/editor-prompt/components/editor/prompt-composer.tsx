'use client';

import { cn } from 'cn';
import {
  BookOpenIcon,
  FileCodeIcon,
  FileTextIcon,
  PanelRightIcon,
  PaperclipIcon,
  PlusIcon,
  QuoteIcon,
  XIcon,
  ZapIcon,
  AtSignIcon,
} from 'lucide-react';
import { classifyPromptChipKind } from 'platejs/ai/prompt';
import * as React from 'react';

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  type PromptCommand,
  type PromptContextSource,
  PromptEditor,
  type PromptEditorHandle,
  type PromptSkill,
} from '@/registry/components/editor/prompt-editor';
import {
  formatPromptCite,
  formatPromptMention,
  parsePromptMessage,
  type PromptCite,
  type PromptEditorItem,
} from '@/registry/components/editor/prompt-message';
import {
  PromptComposerActions,
  PromptQueueRail,
  usePromptQueue,
} from '@/registry/components/editor/prompt-queue';
import { useBottomPin } from '@/registry/hooks/use-bottom-pin';
import { useFileAttachments } from '@/registry/hooks/use-file-attachments';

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

/** A one-click starter prompt shown above the composer. */
export type PromptSuggestion = Readonly<{ label: string; prompt: string }>;

/** A card in the context rail (desktop) and context sheet (mobile). */
export type PromptContextItem = Readonly<{
  badge?: string;
  content: React.ReactNode;
  icon?: 'code' | 'file' | 'quote';
  id: string;
  mono?: boolean;
  title: string;
}>;

const DEFAULT_ITEMS: readonly PromptEditorItem[] = [
  {
    description: 'App shell and global metadata',
    group: 'Files',
    label: 'src/app/layout.tsx',
    ref: 'file:src/app/layout.tsx',
  },
  {
    description: 'Session middleware and token checks',
    group: 'Files',
    label: 'src/lib/auth.ts',
    ref: 'file:src/lib/auth.ts',
  },
  {
    description: 'Database client and query helpers',
    group: 'Files',
    label: 'src/lib/db.ts',
    ref: 'file:src/lib/db.ts',
  },
  {
    description: 'REST endpoints and rate limits',
    group: 'Docs',
    label: 'docs/api.md',
    ref: 'doc:docs/api.md',
  },
  {
    description: 'Deployment checklist and env vars',
    group: 'Docs',
    label: 'docs/deploy.md',
    ref: 'doc:docs/deploy.md',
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

const AUTH_FILE = { label: 'src/lib/auth.ts', ref: 'file:src/lib/auth.ts' };

const AUTH_SNIPPET = `async function refresh(req: Request) {
  const token = readCookie(req, 'sid');
  const row = await db.find(token);
  if (!row.refreshToken) {
    throw new Error('Missing token');
  }
  return verifySig(token, row);
}`;

const SESSION_DIFF = `{
  "file": "src/lib/auth.ts",
  "op": "replace",
  "verify": "before lookup",
  "missingRefreshToken": 401,
  "tests": ["expired", "tampered"]
}`;

const SESSION_FINDINGS =
  'Found 2 issues. refresh() looks up the cookie before verifying its signature, so a tampered token reaches the database. Expired sessions return 500 instead of 401 when the refresh token is missing. Rotation and logout look correct.';

const SESSION_CITE = 'Expired sessions return 500 instead of 401';

const DEFAULT_MESSAGES: readonly PromptChatMessage[] = [
  {
    id: 'review-1',
    role: 'user',
    text: `Review ${formatPromptMention(AUTH_FILE)} for session expiry edge cases before we ship token refresh.`,
  },
  { id: 'review-2', role: 'assistant', text: SESSION_FINDINGS },
  {
    attachments: ['session-diff.json'],
    id: 'review-3',
    role: 'user',
    text: 'Here is the proposed patch. Check that it covers both cases.',
  },
  {
    id: 'review-4',
    role: 'assistant',
    text: 'The patch verifies the signature before the lookup and maps a missing refresh token to 401. One gap remains: the 401 path still sets an empty session cookie. Clear it with Max-Age=0.',
  },
];

const citeStart = SESSION_FINDINGS.indexOf(SESSION_CITE);
const citeEnd = citeStart + SESSION_CITE.length;

const DEFAULT_INITIAL_VALUE = [
  formatPromptCite({
    end: citeEnd,
    prefix: SESSION_FINDINGS.slice(Math.max(0, citeStart - 32), citeStart),
    source: 'assistant',
    sourceId: 'review-2',
    start: citeStart,
    suffix: SESSION_FINDINGS.slice(citeEnd, citeEnd + 32),
    text: SESSION_CITE,
  }),
  ' Add a regression test for ',
  formatPromptMention(AUTH_FILE),
  ', run ',
  formatPromptMention({ label: 'review', ref: 'skill:review' }),
  ' and list any other status codes we leak.',
].join('');

const DEFAULT_SUGGESTIONS: readonly PromptSuggestion[] = [
  {
    label: 'Write tests',
    prompt: 'Write regression tests for the expired-session path.',
  },
  {
    label: 'Trace refresh',
    prompt: 'Trace the token refresh flow step by step.',
  },
  {
    label: 'Audit cookies',
    prompt: 'List every Set-Cookie header the refresh route sends.',
  },
];

// Guarded so server rendering on runtimes without a global `File` never throws.
const DEFAULT_INITIAL_FILES: readonly File[] =
  typeof File === 'undefined'
    ? []
    : [
        new File([SESSION_DIFF], 'session-diff.json', {
          type: 'application/json',
        }),
      ];

const DEFAULT_CONTEXT_ITEMS: readonly PromptContextItem[] = [
  {
    badge: 'L12–19',
    content: AUTH_SNIPPET,
    icon: 'code',
    id: 'auth',
    mono: true,
    title: `@${AUTH_FILE.label}`,
  },
  {
    content: SESSION_CITE,
    icon: 'quote',
    id: 'cite',
    title: 'Cited reply',
  },
  {
    content: SESSION_DIFF,
    icon: 'code',
    id: 'diff',
    mono: true,
    title: 'session-diff.json',
  },
];

const DEFAULT_CONTEXT_FOOTER = (
  <p className="text-xs leading-5 text-pretty text-muted-foreground">
    <span className="font-mono text-foreground">$review</span> runs your own
    review skill. Type @ for files, / for commands, or paste a long log to
    attach it.
  </p>
);

function renderContextIcon(icon: PromptContextItem['icon']) {
  if (icon === 'code') {
    return <FileCodeIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (icon === 'quote') {
    return <QuoteIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }

  return <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />;
}

function formatReplyCite(cite: PromptCite, maxLength = 64) {
  const raw = (cite.comment?.trim() || cite.text).replace(/\s+/g, ' ').trim();
  if (raw.length <= maxLength) return raw;

  const slice = raw.slice(0, maxLength);
  const lastSpace = slice.lastIndexOf(' ');
  const cut =
    lastSpace >= Math.floor(maxLength * 0.5)
      ? slice.slice(0, lastSpace)
      : slice;

  return `${cut.replace(/[,.;:\s]+$/, '')}…`;
}

function promptChipPrefix(ref: string) {
  const kind = classifyPromptChipKind(ref);
  if (kind === 'skill') return '$';
  if (kind === 'ref') return '#';

  return '@';
}

function renderUserText(text: string) {
  const segments = parsePromptMessage(text);
  const counts = new Map<string, number>();
  const nextKey = (base: string) => {
    const count = (counts.get(base) ?? 0) + 1;
    counts.set(base, count);

    return `${base}:${count}`;
  };

  return segments.map((segment, index) => {
    if (segment.type === 'mention') {
      const nextText =
        segments[index + 1]?.type === 'text' ? segments[index + 1] : null;
      const nextStartsWithPunctuation =
        nextText?.type === 'text' && /^[,.;:!?)]/.test(nextText.text);

      return (
        <span
          key={nextKey(`m:${segment.ref}`)}
          className={cn(
            'inline-flex items-center rounded-md border border-border/70 bg-background/90 px-1.5 py-0.5 align-baseline text-xs font-medium text-foreground',
            !nextStartsWithPunctuation && 'me-0.5'
          )}
        >
          {promptChipPrefix(segment.ref)}
          {segment.label || segment.ref}
        </span>
      );
    }

    if (segment.type === 'cite') {
      return (
        <span
          key={nextKey(`c:${segment.cite.sourceId}:${segment.cite.start}`)}
          className="my-1.5 block min-w-0 first:mt-0 last:mb-0"
          data-slot="prompt-sent-cite"
        >
          <span className="flex items-start gap-1.5 rounded-lg border border-border/70 bg-background/85 px-2.5 py-1.5 text-xs leading-5 text-muted-foreground">
            <QuoteIcon
              aria-hidden
              className="mt-1 size-3 shrink-0 text-muted-foreground/80"
            />
            <span className="line-clamp-2 min-w-0">{segment.cite.text}</span>
          </span>
          {segment.cite.comment ? (
            <span className="mt-1 block text-foreground">
              {segment.cite.comment}
            </span>
          ) : null}
        </span>
      );
    }

    let content = segment.text;
    if (segments[index - 1]?.type === 'cite') {
      content = content.replace(/^[ \t]+/, '');
    }
    if (segments[index + 1]?.type === 'cite') {
      content = content.replace(/[ \t]+$/, '');
    }
    if (!content) return null;

    return (
      <React.Fragment key={nextKey(`t:${content}`)}>{content}</React.Fragment>
    );
  });
}

function formatAttachmentSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function resolveActiveContextItems({
  contextItems,
  draftFiles,
  draftText,
  initialFiles,
  initialValue,
  items,
  sentMessages,
  sources,
}: {
  contextItems: readonly PromptContextItem[];
  draftFiles: readonly File[];
  draftText: string;
  initialFiles: readonly File[];
  initialValue: string;
  items?: readonly PromptEditorItem[];
  sentMessages: readonly PromptChatMessage[];
  sources?: readonly PromptContextSource[];
}): readonly PromptContextItem[] {
  if (contextItems.length === 0) return [];

  const initialParts = parsePromptMessage(initialValue);
  const initialMentionTitles = new Set(
    initialParts
      .filter(
        (part) =>
          part.type === 'mention' &&
          classifyPromptChipKind(part.ref) !== 'skill'
      )
      .map((part) =>
        part.type === 'mention'
          ? `${promptChipPrefix(part.ref)}${part.label || part.ref}`
          : ''
      )
  );
  const initialHasCite = initialParts.some((part) => part.type === 'cite');
  const initialFileNames = new Set(initialFiles.map((file) => file.name));

  const activeTexts = [draftText, ...sentMessages.map((msg) => msg.text)];
  const activeMentionMap = new Map<
    string,
    { label: string; ref: string; title: string }
  >();
  let activeHasCite = false;

  for (const currentText of activeTexts) {
    for (const part of parsePromptMessage(currentText)) {
      if (part.type === 'cite') {
        activeHasCite = true;
      } else if (
        part.type === 'mention' &&
        classifyPromptChipKind(part.ref) !== 'skill'
      ) {
        const label = part.label || part.ref;
        const title = `${promptChipPrefix(part.ref)}${label}`;
        if (!activeMentionMap.has(title)) {
          activeMentionMap.set(title, { label, ref: part.ref, title });
        }
      }
    }
  }

  const activeFilesMap = new Map<string, { name: string; size?: number }>();
  for (const file of draftFiles) {
    if (!activeFilesMap.has(file.name)) {
      activeFilesMap.set(file.name, { name: file.name, size: file.size });
    }
  }
  for (const msg of sentMessages) {
    for (const filename of msg.attachments ?? []) {
      if (!activeFilesMap.has(filename)) {
        activeFilesMap.set(filename, { name: filename });
      }
    }
  }

  const keptItems = contextItems.filter((item) => {
    if (item.icon === 'quote' && initialHasCite) return activeHasCite;
    if (initialMentionTitles.has(item.title)) {
      return activeMentionMap.has(item.title);
    }
    if (initialFileNames.has(item.title)) {
      return activeFilesMap.has(item.title);
    }

    return true;
  });

  const coveredTitles = new Set(keptItems.map((item) => item.title));
  const dynamicItems: PromptContextItem[] = [];

  for (const mention of activeMentionMap.values()) {
    if (coveredTitles.has(mention.title)) continue;
    let matchedGroup: string | undefined;
    let matchedDescription: string | undefined;

    for (const entry of items ?? []) {
      if (entry.ref === mention.ref || entry.label === mention.label) {
        matchedGroup = entry.group;
        matchedDescription = entry.description;
        break;
      }
    }

    if (!matchedDescription && sources) {
      for (const source of sources) {
        const entry = source.items?.find(
          (candidate) =>
            candidate.ref === mention.ref || candidate.label === mention.label
        );
        if (entry) {
          matchedGroup = source.label;
          matchedDescription = entry.description;
          break;
        }
      }
    }

    dynamicItems.push({
      badge: matchedGroup,
      content: matchedDescription ?? mention.ref,
      icon: 'file',
      id: `mention:${mention.ref}`,
      title: mention.title,
    });
    coveredTitles.add(mention.title);
  }

  for (const file of activeFilesMap.values()) {
    if (coveredTitles.has(file.name)) continue;
    dynamicItems.push({
      badge:
        file.size !== undefined ? formatAttachmentSize(file.size) : undefined,
      content: 'Attached to this prompt.',
      icon: 'file',
      id: `file:${file.name}`,
      title: file.name,
    });
    coveredTitles.add(file.name);
  }

  return [...keptItems, ...dynamicItems];
}

function ContextCard({ item }: { item: PromptContextItem }) {
  return (
    <section
      className="flex min-w-0 shrink-0 flex-col overflow-hidden rounded-lg border bg-background"
      data-slot="prompt-context-item"
    >
      <header className="flex min-w-0 items-center gap-2 border-b px-3 py-1.5 text-xs font-medium">
        {renderContextIcon(item.icon)}
        <span className={cn('flex min-w-0', item.mono && 'font-mono')}>
          <MiddleTruncate>{item.title}</MiddleTruncate>
        </span>
        {item.badge ? (
          <span className="ms-auto shrink-0 font-normal text-muted-foreground tabular-nums">
            {item.badge}
          </span>
        ) : null}
      </header>
      {item.icon === 'code' ? (
        <pre className="overflow-x-auto bg-muted/40 px-3 py-2 font-mono text-xs leading-[1.55] text-foreground/90">
          {item.content}
        </pre>
      ) : item.icon === 'quote' ? (
        <blockquote className="mx-3 my-2 border-s-2 border-foreground/30 ps-2.5 text-[13px] leading-5 text-muted-foreground">
          {item.content}
        </blockquote>
      ) : (
        <div className="px-3 py-2 text-[13px] leading-6">{item.content}</div>
      )}
    </section>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex h-4 min-w-4 items-center justify-center rounded-sm border bg-muted px-1 font-sans text-[10px] leading-none font-medium text-muted-foreground">
      {children}
    </kbd>
  );
}

export function PromptComposer({
  className,
  commands = DEFAULT_COMMANDS,
  contextFooter = DEFAULT_CONTEXT_FOOTER,
  contextItems = DEFAULT_CONTEXT_ITEMS,
  contextTitle = 'In context',
  defaultContextOpen = true,
  initialFiles = DEFAULT_INITIAL_FILES,
  initialMessages = DEFAULT_MESSAGES,
  initialValue = DEFAULT_INITIAL_VALUE,
  items,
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
  /** First draft, in the `<mention>` and `<cite>` message format. */
  initialValue?: string;
  /** Flat grouped `@` context items (used by default when `sources` is omitted). */
  items?: readonly PromptEditorItem[];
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
  const resolvedItems = sources ? items : (items ?? DEFAULT_ITEMS);
  const hasMentionContext =
    (resolvedItems?.length ?? 0) > 0 || (sources?.length ?? 0) > 0;
  const [text, setText] = React.useState(initialValue);
  const { addFiles, files, inputProps, openFilePicker, removeFile, setFiles } =
    useFileAttachments({ initialFiles });
  const [messages, setMessages] =
    React.useState<readonly PromptChatMessage[]>(initialMessages);
  const [status, setStatus] = React.useState<'ready' | 'streaming'>('ready');
  const [contextOpen, setContextOpen] = React.useState(defaultContextOpen);
  const [contextSheetOpen, setContextSheetOpen] = React.useState(false);
  const timerRef = React.useRef<number | null>(null);
  const editorRef = React.useRef<PromptEditorHandle>(null);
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

  const hasContext = contextItems.length > 0;
  const sentUserMessages = messages
    .slice(initialMessages.length)
    .filter((message) => message.role === 'user');
  const activeContextItems = resolveActiveContextItems({
    contextItems,
    draftFiles: files,
    draftText: text,
    initialFiles,
    initialValue,
    items: resolvedItems,
    sentMessages: sentUserMessages,
    sources,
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

      pinToBottom();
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

      const parsedParts = parsePromptMessage(item.text);
      const mentions = parsedParts.filter(
        (segment) => segment.type === 'mention'
      );
      const cites = parsedParts.filter((segment) => segment.type === 'cite');

      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const summaryParts: string[] = [];
        if (mentions.length > 0) {
          summaryParts.push(
            `Context: ${mentions.map((m) => `${promptChipPrefix(m.ref)}${m.label}`).join(', ')}`
          );
        }
        if (cites.length > 0) {
          summaryParts.push(
            `Quoted: ${cites.map((c) => `"${formatReplyCite(c.cite)}"`).join(', ')}`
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
            text: `Prompt received${details}. Wire onSubmitPrompt to connect your model endpoint.`,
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

  const contextCards = (
    <>
      {activeContextItems.length > 0 ? (
        activeContextItems.map((item) => (
          <ContextCard key={item.id} item={item} />
        ))
      ) : (
        <p className="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
          No files or quotes in context yet.
        </p>
      )}
      {contextFooter}
    </>
  );

  return (
    <div
      className={cn('flex size-full min-h-0 min-w-0', className)}
      data-slot="prompt-composer"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background px-3 py-3 sm:px-6 sm:py-5">
        <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col gap-3">
          <div
            ref={messagesScrollRef}
            className={cn(
              'min-h-0 flex-1 overflow-y-auto overscroll-contain',
              canScrollUp &&
                '[mask-image:linear-gradient(to_bottom,transparent,black_1.75rem)]'
            )}
          >
            <ol
              ref={messagesListRef}
              aria-live="polite"
              className="flex min-h-full flex-col justify-end gap-3 pt-3 pb-1 text-sm"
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
                    <div className="max-w-[85%] rounded-xl rounded-ee-sm bg-muted px-3.5 py-2 leading-6 whitespace-pre-wrap text-foreground">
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
          </div>

          <form
            className="shrink-0"
            data-status={status}
            onSubmit={queue.onSubmit}
          >
            <PromptQueueRail {...queue.railProps} className="mb-2" />
            <input {...inputProps} />
            {suggestions.length > 0 ? (
              <div
                className={cn(
                  'mb-2 no-scrollbar flex flex-nowrap gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible',
                  suggestions.length > 3 &&
                    'max-sm:pe-4 max-sm:[mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)]'
                )}
                data-slot="prompt-suggestions"
              >
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion.label}
                    className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-lg border bg-background px-2.5 text-xs font-medium whitespace-nowrap text-foreground shadow-2xs transition-colors hover:bg-muted motion-reduce:transition-none pointer-coarse:h-9 pointer-coarse:px-3"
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
                          (current) =>
                            `${current.trimEnd()} ${suggestion.prompt}`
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
            <InputGroup className="rounded-xl border-input bg-background shadow-xs">
              {files.length > 0 ? (
                <InputGroupAddon
                  align="block-start"
                  className="flex-wrap gap-1.5 px-3"
                >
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
                          removeFile(file);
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
                items={resolvedItems}
                markdownReveal
                menuPlacement="top"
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
                      onFinalFocus={(event) => {
                        const trigger = pendingInsertRef.current;

                        if (!trigger) return;

                        // Refocusing the `+` button would close the inline menu
                        // the trigger character opens.
                        event.preventDefault();
                        pendingInsertRef.current = null;
                        window.requestAnimationFrame(() => {
                          editorRef.current?.insertText(trigger, {
                            typed: true,
                          });
                        });
                      }}
                      side="top"
                      sideOffset={8}
                    >
                      <DropdownMenuItem onSelect={openFilePicker}>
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
                      aria-label={`Show context (${activeContextItems.length})`}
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
                      <span className="text-muted-foreground tabular-nums">
                        {activeContextItems.length}
                      </span>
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
                        <Kbd>↵</Kbd> queue · <Kbd>⌘↵</Kbd> steer
                      </>
                    ) : (
                      <>
                        <Kbd>↵</Kbd> / <Kbd>⌘↵</Kbd> send
                      </>
                    )}
                  </span>
                  <PromptComposerActions
                    className="[&>button]:max-sm:h-9 [&>button]:max-sm:min-w-9 [&>button]:pointer-coarse:h-9 [&>button]:pointer-coarse:min-w-9"
                    queue={queue}
                    onStop={stopRun}
                  />
                </div>
              </InputGroupAddon>
            </InputGroup>
          </form>
        </div>
      </div>

      {hasContext && contextOpen ? (
        <aside
          aria-label="Prompt context"
          className="hidden min-h-0 w-[21rem] shrink-0 flex-col gap-2.5 overflow-y-auto overscroll-contain border-l bg-muted/25 p-3.5 lg:flex dark:bg-muted/15"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {contextTitle}
            </p>
            <button
              aria-label="Hide context"
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
              title="Hide context"
              type="button"
              onClick={() => setContextOpen(false)}
            >
              <PanelRightIcon className="size-4" />
            </button>
          </div>
          {contextCards}
        </aside>
      ) : null}

      {hasContext ? (
        <Sheet open={contextSheetOpen} onOpenChange={setContextSheetOpen}>
          <SheetContent
            className="max-h-[78dvh] gap-0 rounded-t-2xl p-0 pb-[max(1rem,env(safe-area-inset-bottom))]"
            showCloseButton={false}
            side="bottom"
          >
            <SheetHeader className="flex-row items-center justify-between border-b px-4 py-2.5">
              <SheetTitle className="text-sm">{contextTitle}</SheetTitle>
              <SheetDescription className="sr-only">
                Files, citations, and attachments the prompt will send.
              </SheetDescription>
              <SheetClose
                aria-label="Close context"
                className="extend-touch-target inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
              >
                <XIcon className="size-4" />
              </SheetClose>
            </SheetHeader>
            <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain p-3.5">
              {contextCards}
            </div>
          </SheetContent>
        </Sheet>
      ) : null}
    </div>
  );
}
