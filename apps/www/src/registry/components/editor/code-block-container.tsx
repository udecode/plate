'use client';

import { cn } from 'cn';
import {
  BracesIcon,
  Check,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  FileTextIcon,
  MoreHorizontalIcon,
  TriangleAlertIcon,
  WrapTextIcon,
} from 'lucide-react';
import {
  CodeBlockPlugin,
  CodeBlockRules,
  codeBlockSet,
  codeBlockToggle,
  elementOf,
  type ElementNode,
  hasPlugin,
  isElementNode,
  isTextNode,
  keymap,
  type NodeJSON,
  type NodeKey,
  pluginElementType,
  replace,
  setProps,
  span,
  textOf,
} from 'platejs';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  type Editor,
  EditorElement,
  type EditorElementProps,
  nodeView,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  type CodeBlockLanguageOption,
  codeBlockLanguages,
  codeSyntaxClassName,
  findCodeBlockLanguage,
  getCodeBlockLanguageLabel,
  getCodeBlockTitle,
  matchesCodeBlockLanguageQuery,
  resolveCodeBlockLanguage,
  setCodeBlockTitle,
} from '@/registry/components/editor/code-block-languages';
import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { lazyComponent } from '@/registry/components/editor/lazy-component';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { isEditorReviewReadOnlyMode } from '@/registry/lib/editor-facets';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

/** What a wrapper such as `withDiagrams` adds to either code-block variant. */
export type CodeBlockAddon = Readonly<{
  languageOptions?: readonly CodeBlockLanguageOption[];
  overflowMenu?: (close: () => void) => React.ReactNode;
  toolbar?: React.ReactNode;
  wrapSource?: (source: React.ReactNode) => React.ReactNode;
}>;

export type CodeBlockElementProps = EditorElementProps & {
  addon?: CodeBlockAddon;
  /** Whether long lines wrap when the block first renders. Each block toggles its own wrap afterwards. */
  defaultLineWrap?: boolean;
  showLanguageLabel?: boolean;
};

/** What `createCodeBlockPlugin` takes: `CodeBlockElement`, `CodeBlockCodeMirrorElement` or a wrapped one. */
export type CodeBlockComponent = (
  props: CodeBlockElementProps
) => React.ReactElement;

type CodeBlockContainerProps = {
  children: React.ReactNode;
  elementProps: EditorElementProps;
  addon?: CodeBlockAddon;
  languageOptions?: readonly CodeBlockLanguageOption[];
  lineWrap?: boolean;
  onLineWrapChange?: (wrapped: boolean) => void;
  showLanguageLabel?: boolean;
};

const hasAuthoredPlugin = (editor: Editor): boolean =>
  hasPlugin(editor, 'authored');

export function CodeBlockContainer(props: CodeBlockContainerProps) {
  const [authoredInstalled] = React.useState(() =>
    hasAuthoredPlugin(props.elementProps.editor)
  );

  if (authoredInstalled) {
    return <AuthoredCodeBlockContainer {...props} />;
  }

  return <StandardCodeBlockContainer {...props} />;
}

function StandardCodeBlockContainer(props: CodeBlockContainerProps) {
  const readOnly = useEditorReadOnly();

  return <CodeBlockContainerBody {...props} canEdit={!readOnly} />;
}

function AuthoredCodeBlockContainer(props: CodeBlockContainerProps) {
  const { element, nodeKey } = props.elementProps;
  const canEdit = useEditorSelector((current) =>
    canEditCodeBlock(current, element, nodeKey)
  );

  return <CodeBlockContainerBody {...props} canEdit={canEdit} />;
}

function CodeBlockContainerBody({
  addon,
  canEdit,
  children,
  elementProps,
  languageOptions = codeBlockLanguages,
  lineWrap = false,
  onLineWrapChange,
  showLanguageLabel = true,
}: CodeBlockContainerProps & { canEdit: boolean }) {
  const { editor, element, nodeKey } = elementProps;
  const addedOptions = addon?.languageOptions;
  const options = React.useMemo(
    () =>
      addedOptions
        ? [
            ...languageOptions,
            ...addedOptions.filter(
              (added) =>
                !languageOptions.some((own) => own.value === added.value)
            ),
          ]
        : languageOptions,
    [addedOptions, languageOptions]
  );
  const meta = typeof element.meta === 'string' ? element.meta : undefined;
  const title = getCodeBlockTitle(meta);
  const compactTitle = React.useMemo(() => {
    if (!title) return undefined;
    const trimmed = title.replace(/\/+$/u, '');
    const slash = trimmed.lastIndexOf('/');
    return slash !== -1 && slash < trimmed.length - 1
      ? trimmed.slice(slash + 1)
      : title;
  }, [title]);
  const [editingTitle, setEditingTitle] = React.useState(false);
  const [titleDraft, setTitleDraft] = React.useState('');
  const titleInputRef = React.useRef<HTMLInputElement>(null);
  const titleTriggerRef = React.useRef<HTMLButtonElement>(null);
  const addTitleButtonRef = React.useRef<HTMLButtonElement>(null);
  const skipTitleBlurRef = React.useRef(false);
  const restoreTitleFocusRef = React.useRef(false);

  if (!canEdit && editingTitle) {
    setEditingTitle(false);
  }

  const isEditingTitle = canEdit && editingTitle;
  const hasFormatControl =
    canEdit && element.language === 'json' && element.children.length === 1;
  const hasOverflowActions = Boolean(addon?.overflowMenu);

  React.useEffect(() => {
    if (isEditingTitle) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
      return;
    }

    if (restoreTitleFocusRef.current) {
      restoreTitleFocusRef.current = false;
      (titleTriggerRef.current ?? addTitleButtonRef.current)?.focus();
    }
  }, [isEditingTitle]);

  const startEditingTitle = () => {
    if (!canEdit) return;
    skipTitleBlurRef.current = false;
    restoreTitleFocusRef.current = false;
    setTitleDraft(title ?? '');
    setEditingTitle(true);
  };

  const cancelEditingTitle = () => {
    skipTitleBlurRef.current = true;
    restoreTitleFocusRef.current = true;
    setEditingTitle(false);
  };

  const commitTitle = () => {
    setEditingTitle(false);

    if (!canEditCodeBlock(editor, element, nodeKey)) return;

    const nextTitle = titleDraft.trim();

    if (nextTitle === (title ?? '')) return;

    const nextMeta = setCodeBlockTitle(meta, nextTitle);
    const patch: Record<string, string | null> = {
      meta: nextMeta ?? null,
    };

    if (nextMeta && !element.language) {
      patch.language = 'plaintext';
    }

    codeBlockSet(editor, patch, { at: nodeKey });
  };

  const controls = (
    <>
      {addon?.toolbar && (
        <div className="hidden items-center gap-0.5 @[540px]/code-block:flex">
          {addon.toolbar}
        </div>
      )}

      {hasFormatControl && (
        <Button
          size="sm"
          variant="ghost"
          className="h-6 gap-1 px-2 text-xs font-medium text-foreground/85 hover:bg-accent hover:text-foreground has-[>svg]:px-2 pointer-coarse:h-9"
          onClick={() => formatJsonCodeBlock(editor, element, nodeKey)}
          title="Format code"
        >
          <BracesIcon className="!size-3.5 shrink-0" />
          <span className="@max-[320px]/code-block:hidden">Format</span>
        </Button>
      )}

      {onLineWrapChange && (
        <CodeBlockWrapButton
          className={
            hasOverflowActions
              ? 'hidden @[540px]/code-block:inline-flex'
              : undefined
          }
          lineWrap={lineWrap}
          onLineWrapChange={onLineWrapChange}
        />
      )}

      <CodeBlockCombobox
        canEdit={canEdit}
        editor={editor}
        element={element}
        languageOptions={options}
        nodeKey={nodeKey}
        showLanguageLabel={showLanguageLabel}
      />

      <CodeBlockCopyButton
        editor={editor}
        element={element}
        nodeKey={nodeKey}
      />

      {hasOverflowActions && (
        <CodeBlockOverflowMenu
          lineWrap={lineWrap}
          onLineWrapChange={onLineWrapChange}
          overflowMenu={addon?.overflowMenu}
        />
      )}
    </>
  );

  return (
    <EditorElement
      {...elementProps}
      className={cn('max-w-full min-w-0 py-1', codeSyntaxClassName)}
      dir="ltr"
    >
      <div
        className="group/code-block @container/code-block relative max-w-full min-w-0 overflow-hidden rounded-md bg-muted/50 @max-[260px]/code-block:[&_.cm-content]:p-2.5! @max-[260px]/code-block:[&_pre]:p-2.5!"
        data-code-block-header=""
      >
        <div
          className={cn(
            'relative z-20 flex min-h-9 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border/60 px-3 py-1.5 select-none @[260px]/code-block:flex-nowrap @[260px]/code-block:px-4',
            !title && 'print:hidden'
          )}
          contentEditable={false}
          data-slot="code-block-header"
        >
          {isEditingTitle ? (
            <input
              ref={titleInputRef}
              aria-label="Code block filename"
              className="h-6 min-w-0 flex-1 basis-full rounded-sm bg-background/80 px-1.5 font-mono text-xs text-foreground ring-1 ring-ring/60 outline-none placeholder:text-muted-foreground @[260px]/code-block:basis-0 pointer-coarse:h-9"
              data-slot="code-block-title-input"
              placeholder="filename.ts"
              type="text"
              value={titleDraft}
              onBlur={() => {
                if (skipTitleBlurRef.current) {
                  skipTitleBlurRef.current = false;
                  return;
                }
                commitTitle();
              }}
              onChange={(event) => setTitleDraft(event.target.value)}
              onKeyDown={(event) => {
                if (isComposingKeyEvent(event)) return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.stopPropagation();
                  skipTitleBlurRef.current = true;
                  restoreTitleFocusRef.current = true;
                  commitTitle();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  cancelEditingTitle();
                }
              }}
            />
          ) : title ? (
            canEdit ? (
              <button
                ref={titleTriggerRef}
                aria-label={`Edit filename ${title}`}
                className="flex max-w-full min-w-0 basis-full cursor-text items-center rounded-sm px-0.5 text-left font-mono text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring @[160px]/code-block:-ms-1 @[160px]/code-block:px-1 @[260px]/code-block:basis-auto pointer-coarse:h-9"
                data-slot="code-block-title"
                title={title}
                type="button"
                onClick={startEditingTitle}
              >
                <span
                  aria-hidden="true"
                  className="truncate @[480px]/code-block:hidden"
                >
                  {compactTitle}
                </span>
                <span className="hidden min-w-0 @[480px]/code-block:inline-flex">
                  <MiddleTruncate title="">{title}</MiddleTruncate>
                </span>
              </button>
            ) : (
              <span className="flex max-w-full min-w-0 basis-full items-center font-mono text-xs text-muted-foreground @[260px]/code-block:basis-auto">
                <span
                  aria-hidden="true"
                  className="truncate @[480px]/code-block:hidden"
                  title={undefined}
                >
                  {compactTitle}
                </span>
                <span className="hidden min-w-0 @[480px]/code-block:inline-flex">
                  <MiddleTruncate>{title}</MiddleTruncate>
                </span>
              </span>
            )
          ) : canEdit ? (
            <Button
              ref={addTitleButtonRef}
              size="sm"
              variant="ghost"
              className="-ms-1.5 h-6 min-w-0 shrink gap-1.5 rounded-sm px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground has-[>svg]:px-1.5 pointer-coarse:h-9"
              aria-label="Add filename"
              onClick={startEditingTitle}
              title="Add filename"
            >
              <FileTextIcon className="!size-3.5 shrink-0" />
              <span className="truncate @max-[260px]/code-block:hidden">
                Add filename
              </span>
            </Button>
          ) : null}
          <div className="ms-auto flex max-w-full min-w-0 flex-wrap items-center justify-end @[160px]/code-block:gap-0.5 @[260px]/code-block:shrink-0 @[260px]/code-block:flex-nowrap print:hidden pointer-coarse:gap-1">
            {controls}
          </div>
        </div>

        {addon?.wrapSource ? addon.wrapSource(children) : children}
      </div>
    </EditorElement>
  );
}

const resolveCodeBlockKey = (
  editor: Editor,
  element: ElementNode,
  key?: NodeKey | null
): NodeKey | null => {
  if (key) return key;
  if (typeof element.id === 'string') {
    const byId = editor.doc.byId(element.id);
    if (byId) return byId;
  }
  for (const [k, , candidate] of editor.doc.nodes(span(0, editor.doc.size()))) {
    if (candidate === element) return k;
  }
  return null;
};

const canEditCodeBlock = (
  editor: Editor,
  element: ElementNode,
  key?: NodeKey | null
) => {
  if (editor.readOnly) return false;
  if (!hasPlugin(editor, 'authored')) return true;
  if (isEditorReviewReadOnlyMode(editor)) {
    return false;
  }

  const resolvedKey = resolveCodeBlockKey(editor, element, key);
  if (!resolvedKey) return false;

  const probeLanguage =
    element.language === 'plaintext' ? 'javascript' : 'plaintext';

  return editor.can((tx) => {
    setProps(tx, resolvedKey, { language: probeLanguage });
  });
};

export function formatJsonCodeBlock(
  editor: Editor,
  element: ElementNode,
  key?: NodeKey | null
) {
  const resolvedKey = resolveCodeBlockKey(editor, element, key);

  if (!resolvedKey || !canEditCodeBlock(editor, element, resolvedKey)) return;

  const entry = elementOf(editor, resolvedKey);
  const block = entry?.node;

  if (
    !entry ||
    !block ||
    block.type !== pluginElementType(editor, CodeBlockPlugin) ||
    block.language !== 'json' ||
    block.children.length === 0 ||
    !block.children.every(isTextNode)
  ) {
    return;
  }

  const text = block.children.map((child) => child.text).join('');
  let formatted: string;

  try {
    formatted = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return;
  }

  if (formatted === text) return;

  // Match complete JSON strings so spaces and escaped quotes inside them stay put.
  const tokens = /"(?:\\.|[^"\\])*"|[-\d][\d.eE+-]*|true|false|null|\S/gu;
  const source = text.matchAll(tokens);
  const edits: Array<{ end: number; start: number; text: string }> = [];
  let from = 0;
  let to = 0;

  const replaceUntil = (sourceEnd: number, targetEnd: number) => {
    // String escapes and numbers can change spelling during serialization.
    let start = from;
    let offset = to;
    let end = sourceEnd;
    let next = targetEnd;
    from = sourceEnd;
    to = targetEnd;
    while (start < end && offset < next && text[start] === formatted[offset]) {
      start += 1;
      offset += 1;
    }
    while (
      start < end &&
      offset < next &&
      text[end - 1] === formatted[next - 1]
    ) {
      end -= 1;
      next -= 1;
    }
    if (start < end || offset < next) {
      edits.push({ start, end, text: formatted.slice(offset, next) });
    }
  };

  for (const token of formatted.matchAll(tokens)) {
    const original = source.next().value;
    if (!original) break;
    replaceUntil(original.index, token.index);
    replaceUntil(from + original[0].length, to + token[0].length);
  }
  replaceUntil(text.length, formatted.length);

  editor.update((tx) => {
    for (const edit of edits.reverse()) {
      replace(
        tx,
        entry.start + edit.start,
        entry.start + edit.end,
        entry.root,
        edit.text ? [{ text: edit.text }] : []
      );
    }
  });
}

function CodeBlockWrapButton({
  className,
  lineWrap,
  onLineWrapChange,
}: {
  className?: string;
  lineWrap: boolean;
  onLineWrapChange: (wrapped: boolean) => void;
}) {
  const label = lineWrap ? 'Disable line wrap' : 'Wrap lines';

  return (
    <Button
      size="icon"
      variant="ghost"
      className={cn(
        'size-6 text-muted-foreground pointer-coarse:size-9',
        lineWrap && 'bg-accent text-accent-foreground',
        className
      )}
      aria-label={label}
      aria-pressed={lineWrap}
      onClick={() => onLineWrapChange(!lineWrap)}
      title={label}
    >
      <WrapTextIcon className="!size-3.5" />
    </Button>
  );
}

function CodeBlockOverflowMenu({
  lineWrap,
  onLineWrapChange,
  overflowMenu,
}: {
  lineWrap: boolean;
  onLineWrapChange?: (wrapped: boolean) => void;
  overflowMenu?: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);

  return (
    <FloatingPopover open={open} onOpenChange={setOpen}>
      <FloatingPopoverTrigger>
        <Button
          size="icon"
          variant="ghost"
          className="size-6 text-muted-foreground @[540px]/code-block:hidden pointer-coarse:size-9"
          aria-label="More code block actions"
          title="More actions"
        >
          <MoreHorizontalIcon className="!size-3.5" />
        </Button>
      </FloatingPopoverTrigger>
      <FloatingPopoverContent align="end" className="w-44 p-1">
        <div className="flex flex-col gap-0.5" role="menu">
          {overflowMenu?.(() => setOpen(false))}
          {onLineWrapChange && (
            <button
              className={cn(
                'flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-xs text-foreground transition-colors hover:bg-accent',
                lineWrap && 'bg-accent text-accent-foreground'
              )}
              role="menuitemcheckbox"
              aria-checked={lineWrap}
              type="button"
              onClick={() => {
                onLineWrapChange(!lineWrap);
                setOpen(false);
              }}
            >
              <WrapTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span>Wrap lines</span>
              {lineWrap && (
                <Check className="ms-auto size-3.5 shrink-0 text-muted-foreground" />
              )}
            </button>
          )}
        </div>
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

function CodeBlockCopyButton({
  editor,
  element,
  nodeKey,
}: {
  editor: Editor;
  element: ElementNode;
  nodeKey: NodeKey;
}) {
  return (
    <CopyButton
      size="icon"
      variant="ghost"
      className="size-6 gap-1 text-xs text-muted-foreground pointer-coarse:size-9"
      value={() => textOf(editor, nodeKey) || nodeText(element)}
    />
  );
}

// Below 160px the language takes its own row so the icon buttons stay on one row instead of staircasing.
const LANGUAGE_TRIGGER_CLASS =
  'h-6 max-w-full min-w-0 shrink justify-between gap-1 px-2 text-xs text-muted-foreground select-none has-[>svg]:px-2 @max-[160px]/code-block:order-first @max-[160px]/code-block:basis-full pointer-coarse:h-9';

type CodeBlockLanguageCommandProps = {
  activeValue?: string;
  editor: Editor;
  items: readonly CodeBlockLanguageOption[];
  nodeKey: NodeKey;
  onClose: () => void;
  onSearchChange: (value: string) => void;
  searchValue: string;
};

const LazyCodeBlockLanguageCommand = lazyComponent(
  async () => {
    const {
      Command,
      CommandEmpty,
      CommandGroup,
      CommandInput,
      CommandItem,
      CommandList,
    } = await import('@/registry/components/editor/command');

    function CodeBlockLanguageCommand({
      activeValue,
      editor,
      items,
      nodeKey,
      onClose,
      onSearchChange,
      searchValue,
    }: CodeBlockLanguageCommandProps) {
      const listRef = React.useRef<HTMLDivElement>(null);
      const inputRef = React.useRef<HTMLInputElement>(null);

      React.useEffect(() => {
        inputRef.current?.focus({ preventScroll: true });
      }, []);

      React.useEffect(() => {
        if (!activeValue) return undefined;
        const frame = requestAnimationFrame(() => {
          listRef.current
            ?.querySelector<HTMLElement>('[data-active-language="true"]')
            ?.scrollIntoView({ block: 'center' });
        });

        return () => cancelAnimationFrame(frame);
      }, [activeValue]);

      return (
        <Command
          defaultValue={activeValue}
          filter={false}
          query={searchValue}
          onQueryChange={onSearchChange}
        >
          <CommandInput
            ref={inputRef}
            className="h-9"
            placeholder="Search language..."
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || isComposingKeyEvent(event)) {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              onClose();
            }}
          />
          <CommandEmpty>No language found.</CommandEmpty>

          <CommandList ref={listRef} className="max-h-[344px] overflow-y-auto">
            <CommandGroup>
              {items.map((language) => (
                <CommandItem
                  key={language.value}
                  className="cursor-pointer"
                  data-active-language={
                    activeValue === language.value ? 'true' : undefined
                  }
                  label={language.label}
                  value={language.value}
                  onSelect={() => {
                    codeBlockSet(
                      editor,
                      { language: language.value },
                      { at: nodeKey }
                    );
                    onClose();
                  }}
                >
                  <span className="truncate">{language.label}</span>
                  {activeValue === language.value && (
                    <Check className="ms-auto size-4 shrink-0" />
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      );
    }

    return { default: CodeBlockLanguageCommand };
  },
  {
    fallback: () => (
      <div className="p-3 text-center text-xs text-muted-foreground">
        Loading languages...
      </div>
    ),
  }
);

function CodeBlockCombobox({
  canEdit,
  editor,
  element,
  languageOptions,
  nodeKey,
  showLanguageLabel,
}: {
  canEdit: boolean;
  editor: Editor;
  element: ElementNode;
  nodeKey: NodeKey;
  languageOptions: readonly CodeBlockLanguageOption[];
  showLanguageLabel: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [searchValue, setSearchValue] = React.useState('');
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const restoreFocusRef = React.useRef(false);
  const listId = React.useId();
  const value =
    (typeof element.language === 'string' ? element.language : undefined) ||
    'plaintext';
  const activeValue = findCodeBlockLanguage(value, languageOptions)?.value;

  React.useLayoutEffect(() => {
    if (!open && restoreFocusRef.current) {
      restoreFocusRef.current = false;
      triggerRef.current?.focus();
    }
  }, [open]);

  if (!canEdit) {
    if (!showLanguageLabel) return null;

    return (
      <CodeBlockLanguageLabel
        languageOptions={languageOptions}
        lang={
          typeof element.language === 'string' ? element.language : undefined
        }
      />
    );
  }

  const label =
    getCodeBlockLanguageLabel(value, languageOptions) ?? 'Plain Text';

  if (!open) {
    return (
      <Button
        ref={triggerRef}
        size="sm"
        variant="ghost"
        className={LANGUAGE_TRIGGER_CLASS}
        aria-controls={listId}
        aria-expanded={false}
        onClick={() => setOpen(true)}
        role="combobox"
      >
        <span className="truncate">{label}</span>
        <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
      </Button>
    );
  }

  const items = languageOptions.filter((language) =>
    matchesCodeBlockLanguageQuery(language, searchValue)
  );

  const closeAndRestore = () => {
    restoreFocusRef.current = true;
    setSearchValue('');
    setOpen(false);
  };

  return (
    <FloatingPopover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setSearchValue('');
      }}
    >
      <FloatingPopoverTrigger>
        <Button
          size="sm"
          variant="ghost"
          className={LANGUAGE_TRIGGER_CLASS}
          aria-controls={listId}
          aria-expanded={open}
          role="combobox"
        >
          <span className="truncate">{label}</span>
          <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
        </Button>
      </FloatingPopoverTrigger>
      <FloatingPopoverContent
        className="w-[200px] p-0"
        id={listId}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || isComposingKeyEvent(event)) return;
          event.preventDefault();
          event.stopPropagation();
          closeAndRestore();
        }}
      >
        <LazyCodeBlockLanguageCommand
          activeValue={activeValue}
          editor={editor}
          items={items}
          nodeKey={nodeKey}
          searchValue={searchValue}
          onClose={closeAndRestore}
          onSearchChange={setSearchValue}
        />
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

function CodeBlockLanguageLabel({
  languageOptions,
  lang,
}: {
  languageOptions: readonly CodeBlockLanguageOption[];
  lang?: string | null;
}) {
  const label = getCodeBlockLanguageLabel(lang, languageOptions);

  if (!label) return null;

  return (
    <span className="flex h-6 max-w-full min-w-0 items-center px-1.5 text-xs text-muted-foreground select-none @max-[160px]/code-block:order-first @max-[160px]/code-block:basis-full @[260px]/code-block:px-2">
      <span className="truncate">{label}</span>
    </span>
  );
}

function CopiedResetTimer({ onReset }: { onReset: () => void }) {
  React.useEffect(() => {
    const timeout = setTimeout(onReset, 2000);

    return () => {
      clearTimeout(timeout);
    };
  }, [onReset]);

  return null;
}

function CopyButton({
  value,
  ...props
}: { value: (() => string) | string } & Omit<
  React.ComponentProps<typeof Button>,
  'value'
>) {
  const [status, setStatus] = React.useState<
    'idle' | 'copying' | 'copied' | 'failed'
  >('idle');

  return (
    <Button
      disabled={status === 'copying'}
      onClick={async () => {
        if (!navigator.clipboard?.writeText) {
          setStatus('failed');
          return;
        }
        setStatus('copying');
        try {
          await navigator.clipboard.writeText(
            typeof value === 'function' ? value() : value
          );
          setStatus('copied');
        } catch {
          setStatus('failed');
        }
      }}
      title={status === 'failed' ? 'Copy failed. Try again.' : 'Copy'}
      {...props}
    >
      {status === 'copied' && (
        <CopiedResetTimer onReset={() => setStatus('idle')} />
      )}
      <span
        className="sr-only"
        role={status === 'failed' ? 'alert' : undefined}
      >
        {status === 'failed' ? 'Copy failed. Try again.' : 'Copy'}
      </span>
      {status === 'copied' ? (
        <CheckIcon className="size-3!" />
      ) : status === 'failed' ? (
        <TriangleAlertIcon className="size-3! text-destructive" />
      ) : (
        <CopyIcon className="size-3!" />
      )}
    </Button>
  );
}

export const createCodeBlockPlugin = (
  component: CodeBlockComponent,
  options?: {
    normalizeLanguage?: (language: string) => string | undefined;
  }
) => {
  const normalizeLanguage =
    options?.normalizeLanguage ?? resolveCodeBlockLanguage;

  return [
    CodeBlockPlugin.configure({
      inputRules: [
        CodeBlockRules.markdown({
          normalizeLanguage,
          on: 'space',
        }),
        CodeBlockRules.markdown({
          normalizeLanguage,
          on: 'break',
        }),
      ],
    }),
    nodeView({
      component,
      type: CodeBlockPlugin.key,
    }),
    keymap(CodeBlockPlugin.key, {
      toggle: {
        handler: ({ editor }) => {
          codeBlockToggle(editor);
        },
        keys: 'mod+alt+digit8',
      },
    }),
  ] as const;
};
