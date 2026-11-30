'use client';

import { Command as CommandPrimitive } from 'cmdk';
import { cn } from 'cn';
import {
  Album,
  BadgeHelp,
  BookOpenCheck,
  Check,
  CornerUpLeft,
  FeatherIcon,
  ListEnd,
  ListMinus,
  ListPlus,
  Loader2Icon,
  PauseIcon,
  PenLine,
  PencilLine,
  SmileIcon,
  Wand,
  X,
} from 'lucide-react';
import { definePlugin, ElementApi, NodeApi, RangeApi, TextApi } from 'platejs';
import { type AIDraftActionResult, AIPlugin } from 'platejs/ai/react';
import { CommentsPlugin } from 'platejs/comments/react';
import { isHotkey } from 'platejs/dom';
import {
  type Editor,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useFocusedLast,
  usePluginStore,
} from 'platejs/react';
import { BaseTablePlugin } from 'platejs/table';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Command,
  CommandGroup,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import { InertRemoteMediaPlugin } from '@/registry/components/editor/inert-remote-media';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';
import { useYieldFloatingToolbar } from '@/registry/components/editor/toolbar-overlay';
import {
  type InlineAIChat,
  type InlineAIIntent,
  InlineAIChatContext,
} from '@/registry/components/editor/use-chat';

import { EditorStatic } from './editor-static';

// The preview renders a document through this plugin's editor, so its
// decoration reads that document from the rendering view in its context.
const AIPreviewEndPlugin = definePlugin('aiPreviewEnd', {
  decorate: {
    // The end marker sits on the draft's last text, so only the last block
    // decorates. Only the last character carries it, so it stays one element
    // when other decorations, such as code highlighting, split that text.
    read: ({ editor, entry: [node, path] }) => {
      if (path.length !== 1 || node !== editor.read.children().at(-1)) {
        return [];
      }

      const [last, lastPath] = NodeApi.last(node, []);

      if (!TextApi.isText(last) || last.text.length === 0) return [];

      const textPath = [...path, ...lastPath];
      const end = last.text.length;
      // The last code point: a surrogate pair is two UTF-16 units.
      const start =
        end - ((last.text.codePointAt(end - 2) ?? 0) > 0xff_ff ? 2 : 1);

      return [
        {
          key: 'ai-preview-end',
          range: {
            anchor: { path: textPath, offset: start },
            focus: { path: textPath, offset: end },
          },
          attributes: { 'data-editor-ai-end': '' },
        },
      ];
    },
  },
});

const scrollAIPreviewEnd = (editor: Editor, draft: HTMLElement | null) => {
  const scrollElement = editor.api.dom.scroll();
  const target = draft?.querySelector<HTMLElement>('[data-editor-ai-end]');
  if (!scrollElement || !target) return;

  const scrollBounds = scrollElement.getBoundingClientRect();
  const targetBounds = target.getBoundingClientRect();

  scrollElement.scrollTop +=
    targetBounds.top +
    targetBounds.height / 2 -
    (scrollBounds.top + scrollBounds.height / 2);
};

/**
 * Renders the streaming draft below its anchor block. Its editor is inert for
 * remote media, so a URL the model writes never loads while it streams.
 */
export function AIChatEditor() {
  const editor = useEditor();
  const draftRef = React.useRef<HTMLDivElement>(null);
  // Supplies the preview plugins; the draft renders as its document.
  const aiEditor = useCreateEditor({
    plugins: [...BaseEditorKit, AIPreviewEndPlugin, InertRemoteMediaPlugin],
  });
  const draftNodes = usePluginStore(AIPlugin, 'draftNodes');
  const streaming = usePluginStore(AIPlugin, 'status') === 'streaming';
  // Renders the latest draft when rendering falls behind the stream,
  // skipping drafts that were never shown.
  const draftDocument = React.useDeferredValue(
    React.useMemo(
      () => (draftNodes.length > 0 ? { children: draftNodes } : undefined),
      [draftNodes]
    )
  );

  // The draft resizes as it streams. Scrolling from the resize callback reads
  // layout the browser has already computed, rather than forcing it after
  // every render.
  React.useEffect(() => {
    const draft = draftRef.current;
    const Observer = draft?.ownerDocument.defaultView?.ResizeObserver;
    if (!draft || !Observer) return undefined;

    const observer = new Observer(() => scrollAIPreviewEnd(editor, draft));
    observer.observe(draft);

    return () => observer.disconnect();
  }, [editor]);

  const last = draftDocument
    ? NodeApi.last({ children: draftDocument.children, type: '' }, [])[0]
    : null;

  // Rendering reads every block's decorations, so the preview renders only
  // when its document or appearance changes, not on each update's urgent pass.
  const preview = React.useMemo(
    () => (
      <EditorStatic
        variant="none"
        document={draftDocument}
        editor={aiEditor}
        className={cn(
          '[&_[data-editor-string]]:border-b-2 [&_[data-editor-string]]:border-b-purple-100 [&_[data-editor-string]]:bg-purple-50 [&_[data-editor-string]]:text-purple-800 dark:[&_[data-editor-string]]:border-b-purple-800 dark:[&_[data-editor-string]]:bg-purple-950/60 dark:[&_[data-editor-string]]:text-purple-200',
          streaming &&
            '[&_[data-editor-ai-end]]:after:ms-1.5 [&_[data-editor-ai-end]]:after:inline-block [&_[data-editor-ai-end]]:after:size-3 [&_[data-editor-ai-end]]:after:rounded-full [&_[data-editor-ai-end]]:after:bg-purple-600 [&_[data-editor-ai-end]]:after:align-middle [&_[data-editor-ai-end]]:after:content-[""] dark:[&_[data-editor-ai-end]]:after:bg-purple-400'
        )}
      />
    ),
    [aiEditor, draftDocument, streaming]
  );

  const endWithoutText =
    streaming && (!last || !TextApi.isText(last) || !last.text);

  return (
    <div ref={draftRef} data-editor-ai-draft="">
      {preview}
      {/* Stays mounted: adding or removing it flips whether the preview is
          the last child, and `:last-child` descendant rules then restyle the
          whole preview. */}
      <span
        data-editor-ai-end={endWithoutText ? '' : undefined}
        className={cn(
          'size-3 rounded-full bg-purple-600 align-middle dark:bg-purple-400',
          endWithoutText ? 'inline-block' : 'hidden'
        )}
      />
    </div>
  );
}

const isChatBusy = (chat: InlineAIChat | null) =>
  chat?.status === 'submitted' || chat?.status === 'streaming';

export function AIMenu() {
  const editor = useEditor();
  const chat = React.use(InlineAIChatContext);
  const storeOpen = usePluginStore(AIPlugin, 'open');
  useYieldFloatingToolbar(storeOpen, { mode: 'all' });
  const status = usePluginStore(AIPlugin, 'status');
  const mode = usePluginStore(AIPlugin, 'mode');
  const anchorKey = usePluginStore(AIPlugin, 'anchorKey');
  const changeId = usePluginStore(AIPlugin, 'changeId');
  const hasDraft = usePluginStore(
    AIPlugin,
    (state) => state.draftNodes.length > 0
  );
  const error = usePluginStore(AIPlugin, 'error');
  const isFocusedLast = useFocusedLast();
  const [input, setInput] = React.useState('');
  const [value, setValue] = React.useState('');
  const [anchorElement, setAnchorElement] = React.useState<HTMLElement | null>(
    null
  );
  const busy = status === 'streaming' || isChatBusy(chat);
  const anchorNode = useEditorSelector((current) => {
    if (!storeOpen) return null;

    if (anchorKey) {
      const byKey = current.read.nodes.get(anchorKey, {
        match: ElementApi.isElement,
      });

      if (byKey) return byKey[0];
    }

    const selectedNodes = current.read.selection.nodes();
    const lastSelected = selectedNodes.at(-1);

    if (lastSelected) return lastSelected[0];

    const table = current.plugin(BaseTablePlugin);

    if (table.installed) {
      const lastCell = table.read.selection()?.cells?.at(-1);

      if (lastCell) return lastCell[0];
    }

    const selection = current.read.selection();

    if (selection) {
      const [, end] = RangeApi.edges(selection);
      const endBlock = current.read.nodes.block({ at: end });

      if (endBlock) return endBlock[0];
    }

    return current.read.nodes.block()?.[0] ?? null;
  });

  // The anchor moves when the menu opens on another block, when the anchored
  // block is replaced, and when a draft wraps its block, so it resolves once
  // after each of those commits.
  React.useEffect(() => {
    if (!storeOpen) return undefined;

    const frame = window.requestAnimationFrame(() => {
      const dom = anchorNode ? editor.api.dom.resolveDOMNode(anchorNode) : null;

      setAnchorElement(
        dom?.closest<HTMLElement>('[data-editor-ai-preview-wrapper]') ??
          dom ??
          null
      );
    });

    return () => window.cancelAnimationFrame(frame);
  }, [anchorNode, changeId, editor, hasDraft, storeOpen]);

  const allowPresetHighlightRef = React.useRef(true);
  const lastMatchedValueRef = React.useRef('');

  const close = () => {
    allowPresetHighlightRef.current = true;
    lastMatchedValueRef.current = '';
    setInput('');
    editor.plugin(AIPlugin).api.hide();
  };

  const submit = (prompt: string, intent?: InlineAIIntent) => {
    if (chat?.submit(prompt, { editor, ...(intent ? { intent } : {}) })) {
      allowPresetHighlightRef.current = true;
      lastMatchedValueRef.current = '';
      setInput('');
    }
  };

  // A detached draft streams in place with the loading bar, and comments
  // stream into threads, so the menu waits for them.
  if (!chat || !anchorElement) return null;
  if (busy && (mode === 'detached' || chat.intent === 'comment')) return null;

  return (
    <FloatingPopover
      open={storeOpen && isFocusedLast}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      modal={false}
    >
      <FloatingPopoverAnchor element={anchorElement} />

      <FloatingPopoverContent
        className="w-(--floating-popover-anchor-width) max-w-[calc(100vw-16px)] border-none bg-transparent p-0 shadow-none ring-0"
        onEscapeKeyDown={(event) => {
          event.preventDefault();

          if (busy) chat.stop();
          else {
            close();
            editor.api.dom.focus();
          }
        }}
        align="center"
        side="bottom"
      >
        <Command
          className={cn(
            'w-full rounded-lg border shadow-md',
            !value &&
              input.trim().length > 0 &&
              '[&_[cmdk-item][data-selected=true]]:bg-transparent [&_[cmdk-item][data-selected=true]]:text-foreground'
          )}
          value={value}
          onValueChange={(next) => {
            lastMatchedValueRef.current = next;
            if (allowPresetHighlightRef.current) setValue(next);
          }}
        >
          {error && (
            <div
              className="flex items-start gap-2 border-b px-3 py-2 text-sm"
              data-slot="ai-error"
            >
              <p className="min-w-0 grow text-destructive" role="alert">
                {error}
              </p>
              {chat.intent && (
                <Button
                  onClick={() => chat.reload()}
                  size="sm"
                  variant="outline"
                >
                  Try again
                </Button>
              )}
              <Button
                aria-label="Dismiss error"
                onClick={() => editor.plugin(AIPlugin).api.setError(null)}
                size="icon-sm"
                variant="ghost"
              >
                <X />
              </Button>
            </div>
          )}

          {busy ? (
            <div className="flex grow items-center gap-2 p-2 text-sm text-muted-foreground select-none">
              <Loader2Icon className="size-4 animate-spin" />
              <span className="grow">
                {chat.status === 'submitted' ? 'Thinking...' : 'Editing...'}
              </span>
              <Button onClick={() => chat.stop()} size="sm" variant="ghost">
                <PauseIcon />
                Stop
              </Button>
            </div>
          ) : (
            <CommandPrimitive.Input
              className={cn(
                'flex h-9 w-full min-w-0 border-input bg-transparent px-3 py-1 text-base outline-none transition-[color,box-shadow] placeholder:text-muted-foreground md:text-sm dark:bg-input/30',
                'aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40',
                'border-b focus-visible:ring-transparent'
              )}
              value={input}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.key === 'Process') {
                  return;
                }
                if (
                  event.key === 'ArrowDown' ||
                  event.key === 'ArrowUp' ||
                  event.key === 'Home' ||
                  event.key === 'End' ||
                  (event.ctrlKey &&
                    (event.key === 'n' ||
                      event.key === 'p' ||
                      event.key === 'j' ||
                      event.key === 'k'))
                ) {
                  allowPresetHighlightRef.current = true;
                  if (!value && lastMatchedValueRef.current) {
                    event.preventDefault();
                    setValue(lastMatchedValueRef.current);
                  }

                  return;
                }
                if (isHotkey('backspace', event) && input.length === 0) {
                  event.preventDefault();
                  close();
                  editor.api.dom.focus();
                }
                if (isHotkey('enter', event) && !event.shiftKey && !value) {
                  event.preventDefault();
                  event.stopPropagation();
                  submit(input);
                }
              }}
              onValueChange={(next) => {
                setInput(next);
                if (next.trim().length > 0) {
                  allowPresetHighlightRef.current = false;
                  lastMatchedValueRef.current = '';
                  setValue('');
                } else {
                  allowPresetHighlightRef.current = true;
                }
              }}
              placeholder="Ask AI anything..."
              data-editor-keep-selection-visible
              autoFocus
            />
          )}

          {!busy && (
            <CommandList>
              <AIMenuItems
                chat={chat}
                hasDraft={hasDraft}
                hasSuggestion={mode === 'suggestion' && changeId !== null}
                inputEmpty={input.trim().length === 0}
                onSubmit={submit}
                setValue={setValue}
              />
            </CommandList>
          )}
        </Command>
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

const AICommentIcon = () => (
  <svg
    fill="none"
    height="24"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth="2"
    viewBox="0 0 24 24"
    width="24"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path d="M0 0h24v24H0z" fill="none" stroke="none" />
    <path d="M8 9h8" />
    <path d="M8 13h4.5" />
    <path d="M10 19l-1 -1h-3a3 3 0 0 1 -3 -3v-8a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v4.5" />
    <path d="M17.8 20.817l-2.172 1.138a.392 .392 0 0 1 -.568 -.41l.415 -2.411l-1.757 -1.707a.389 .389 0 0 1 .217 -.665l2.428 -.352l1.086 -2.193a.392 .392 0 0 1 .702 0l1.086 2.193l2.428 .352a.39 .39 0 0 1 .217 .665l-1.757 1.707l.414 2.41a.39 .39 0 0 1 -.567 .411l-2.172 -1.138z" />
  </svg>
);

type AIMenuItem = Readonly<{
  icon: React.ReactNode;
  label: string;
  value: string;
}> &
  (
    | Readonly<{ intent: InlineAIIntent; prompt: string }>
    | Readonly<{
        run: (ctx: Readonly<{ chat: InlineAIChat; editor: Editor }>) => void;
      }>
  );

const landed = (editor: Editor, result: AIDraftActionResult) => {
  if (result.status === 'applied') {
    editor.api.dom.focus();

    return;
  }

  editor
    .plugin(AIPlugin)
    .api.setError(
      result.status === 'stale'
        ? 'The document changed since the AI wrote this. Try again.'
        : 'Could not apply the AI output.'
    );
};

const commentItem: AIMenuItem = {
  icon: <AICommentIcon />,
  intent: 'comment',
  label: 'Comment',
  prompt:
    'Comment on the content and give concise, meaningful feedback on specific passages.',
  value: 'comment',
};

const CURSOR_COMMANDS: readonly AIMenuItem[] = [
  commentItem,
  {
    icon: <BookOpenCheck />,
    intent: 'generate',
    label: 'Generate Markdown sample',
    prompt:
      'Generate a short Markdown sample with a heading, a list, emphasis and a table.',
    value: 'generateMarkdownSample',
  },
  {
    icon: <PenLine />,
    intent: 'generate',
    label: 'Continue writing',
    prompt:
      'Continue writing after the <selection> block with only one sentence. Do not repeat its text. If it is empty, start a new paragraph that fits the document.',
    value: 'continueWrite',
  },
  {
    icon: <Album />,
    intent: 'generate',
    label: 'Add a summary',
    prompt: 'Summarize the document in a short paragraph.',
    value: 'summarize',
  },
  {
    icon: <BadgeHelp />,
    intent: 'generate',
    label: 'Explain',
    prompt: 'Explain the <selection> block in plain words.',
    value: 'explain',
  },
];

const SELECTION_COMMANDS: readonly AIMenuItem[] = [
  {
    icon: <Wand />,
    intent: 'edit',
    label: 'Improve writing',
    prompt:
      'Improve the writing for clarity and flow, without changing meaning or adding new information.',
    value: 'improveWriting',
  },
  commentItem,
  {
    icon: <SmileIcon />,
    intent: 'edit',
    label: 'Emojify',
    prompt:
      'Add a small number of contextually relevant emojis within each block only. You may insert emojis, but do not remove, replace, or rewrite existing text, and do not modify Markdown syntax, links, or line breaks.',
    value: 'emojify',
  },
  {
    icon: <ListPlus />,
    intent: 'edit',
    label: 'Make longer',
    prompt:
      'Make the content longer by elaborating on existing ideas within each block only, without changing meaning or adding new information.',
    value: 'makeLonger',
  },
  {
    icon: <ListMinus />,
    intent: 'edit',
    label: 'Make shorter',
    prompt:
      'Make the content shorter by reducing verbosity within each block only, without changing meaning or removing essential information.',
    value: 'makeShorter',
  },
  {
    icon: <Check />,
    intent: 'edit',
    label: 'Fix spelling & grammar',
    prompt:
      'Fix spelling, grammar, and punctuation errors within each block only, without changing meaning, tone, or adding new information.',
    value: 'fixSpelling',
  },
  {
    icon: <FeatherIcon />,
    intent: 'edit',
    label: 'Simplify language',
    prompt:
      'Simplify the language by using clearer and more straightforward wording within each block only, without changing meaning or adding new information.',
    value: 'simplifyLanguage',
  },
];

const tryAgainItem: AIMenuItem = {
  icon: <CornerUpLeft />,
  label: 'Try again',
  run: ({ chat }) => {
    chat.reload();
  },
  value: 'tryAgain',
};

const SUGGESTION_REVIEW: readonly AIMenuItem[] = [
  {
    icon: <Check />,
    label: 'Accept',
    run: ({ editor }) => landed(editor, editor.plugin(AIPlugin).api.accept()),
    value: 'accept',
  },
  {
    icon: <X />,
    label: 'Discard',
    run: ({ editor }) => {
      editor.plugin(AIPlugin).api.reject();
      editor.api.dom.focus();
    },
    value: 'discard',
  },
  tryAgainItem,
];

const discardDraftItem: AIMenuItem = {
  icon: <X />,
  label: 'Discard',
  run: ({ editor }) => {
    editor.plugin(AIPlugin).api.hide();
    editor.api.dom.focus();
  },
  value: 'discard',
};

const DRAFT_REVIEW: readonly AIMenuItem[] = [
  {
    icon: <Check />,
    label: 'Accept',
    run: ({ editor }) => landed(editor, editor.plugin(AIPlugin).api.apply()),
    value: 'accept',
  },
  discardDraftItem,
  tryAgainItem,
];

// An edit drafts instead of suggesting when the editor reviews no changes.
const EDIT_DRAFT_REVIEW: readonly AIMenuItem[] = [
  {
    icon: <PencilLine />,
    label: 'Replace selection',
    run: ({ editor }) =>
      landed(editor, editor.plugin(AIPlugin).api.apply({ mode: 'replace' })),
    value: 'replace',
  },
  {
    icon: <ListEnd />,
    label: 'Insert below',
    run: ({ editor }) =>
      landed(
        editor,
        editor.plugin(AIPlugin).api.apply({ mode: 'insert-below' })
      ),
    value: 'insertBelow',
  },
  discardDraftItem,
  tryAgainItem,
];

function AIMenuItems({
  chat,
  hasDraft,
  hasSuggestion,
  inputEmpty,
  onSubmit,
  setValue,
}: {
  chat: InlineAIChat;
  hasDraft: boolean;
  hasSuggestion: boolean;
  inputEmpty: boolean;
  onSubmit: (prompt: string, intent: InlineAIIntent) => void;
  setValue: (value: string) => void;
}) {
  const editor = useEditor();
  const commentsInstalled = editor.plugin(CommentsPlugin).installed;
  const isSelecting = useEditorSelector((current) => {
    const selection = current.read.selection();
    const table = current.plugin(BaseTablePlugin);
    const hasTableCells =
      table.installed && (table.read.selection()?.cells?.length ?? 0) > 0;

    return (
      (!!selection && RangeApi.isExpanded(selection)) ||
      current.read.selection.nodes().length > 0 ||
      hasTableCells
    );
  });

  const items = hasSuggestion
    ? SUGGESTION_REVIEW
    : hasDraft
      ? chat.intent === 'edit'
        ? EDIT_DRAFT_REVIEW
        : DRAFT_REVIEW
      : (isSelecting ? SELECTION_COMMANDS : CURSOR_COMMANDS).filter(
          (item) => commentsInstalled || item !== commentItem
        );
  const firstItemValue = items[0]?.value;

  React.useEffect(() => {
    if (inputEmpty && firstItemValue) setValue(firstItemValue);
  }, [firstItemValue, inputEmpty, setValue]);

  return (
    <CommandGroup>
      {items.map((item) => (
        <CommandItem
          key={item.value}
          className="[&_svg]:text-muted-foreground"
          value={item.value}
          onSelect={() => {
            if ('run' in item) item.run({ chat, editor });
            else onSubmit(item.prompt, item.intent);
          }}
        >
          {item.icon}
          <span>{item.label}</span>
        </CommandItem>
      ))}
    </CommandGroup>
  );
}

/** Shows progress and Stop while a draft or comments stream outside the menu. */
export function AILoadingBar() {
  const editor = useEditor();
  const chat = React.use(InlineAIChatContext);
  const status = usePluginStore(AIPlugin, 'status');
  const mode = usePluginStore(AIPlugin, 'mode');
  const writing = usePluginStore(
    AIPlugin,
    (state) => state.draftNodes.length > 0
  );

  if (status !== 'streaming' || mode !== 'detached') return null;

  const stop = () => {
    if (chat) {
      chat.stop();
    } else {
      editor.plugin(AIPlugin).api.stop();
    }
  };

  return (
    <div
      className="fixed inset-x-0 bottom-4 z-50 mx-auto flex w-fit items-center gap-3 rounded-md border border-border bg-muted px-3 py-1.5 text-sm text-muted-foreground shadow-md"
      data-slot="ai-loading-bar"
    >
      <span className="size-4 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
      <span>{writing ? 'Writing...' : 'Thinking...'}</span>
      <Button
        size="sm"
        variant="ghost"
        className="flex items-center gap-1 text-xs"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          stop();
        }}
        onClick={stop}
      >
        <PauseIcon className="size-4" />
        Stop
        <kbd className="ms-1 rounded bg-border px-1 font-mono text-[10px] text-muted-foreground shadow-sm">
          Esc
        </kbd>
      </Button>
    </div>
  );
}
