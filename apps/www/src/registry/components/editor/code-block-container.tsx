'use client';

import { cn } from 'cn';
import { DiffMatchPatch, DiffOp } from 'diff-match-patch-ts';
import {
  BracesIcon,
  Check,
  CheckIcon,
  CopyIcon,
  FileTextIcon,
  TriangleAlertIcon,
  WrapTextIcon,
} from 'lucide-react';
import { CodeBlockRules, type ElementNode, ElementApi, NodeApi } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  CodeBlockPlugin,
  type Editor,
  EditorElement,
  type EditorElementProps,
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
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/registry/components/editor/command';
import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

/** What a wrapper such as `withDiagrams` adds to either code-block variant. */
export type CodeBlockAddon = Readonly<{
  languageOptions?: readonly CodeBlockLanguageOption[];
  toolbar?: React.ReactNode;
  wrapSource?: (source: React.ReactNode) => React.ReactNode;
}>;

export type CodeBlockElementProps = EditorElementProps<
  typeof CodeBlockPlugin
> & {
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
  elementProps: EditorElementProps<typeof CodeBlockPlugin>;
  addon?: CodeBlockAddon;
  languageOptions?: readonly CodeBlockLanguageOption[];
  lineWrap?: boolean;
  onLineWrapChange?: (wrapped: boolean) => void;
  showLanguageLabel?: boolean;
};

const hasAuthoredPlugin = (editor: Editor): boolean =>
  editor.plugin(AuthoredPlugin).installed;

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
  const { editor, element } = props.elementProps;
  const nodeKey = editor.key(element);
  const canEdit = useEditorSelector(
    (current) => canEditCodeBlock(current, element),
    { dependsOn: ['readOnly', 'authored', { nodeKey }] }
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
  const { editor, element, attributes, plugin, ref, slots } = elementProps;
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
  const title = getCodeBlockTitle(element.meta);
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
  const showHeader = Boolean(title) || isEditingTitle;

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

    const path = editor.read.nodes.path(element);

    if (!path || !canEditCodeBlock(editor, element, path)) return;

    const nextTitle = titleDraft.trim();

    if (nextTitle === (title ?? '')) return;

    const nextMeta = setCodeBlockTitle(element.meta, nextTitle);
    const patch: { language?: string; meta: string | undefined } = {
      meta: nextMeta,
    };

    if (nextMeta && !element.language) {
      patch.language = 'plaintext';
    }

    editor.plugin(CodeBlockPlugin).update.set(patch, { at: path });
  };

  const controls = (
    <>
      {addon?.toolbar}

      {canEdit &&
        element.language === 'json' &&
        element.children.length === 1 && (
          <Button
            size="icon"
            variant="ghost"
            className="size-6 text-xs pointer-coarse:size-9"
            onClick={() => formatJsonCodeBlock(editor, element)}
            title="Format code"
          >
            <BracesIcon className="!size-3.5 text-muted-foreground" />
          </Button>
        )}

      {canEdit && !showHeader && (
        <Button
          ref={addTitleButtonRef}
          size="icon"
          variant="ghost"
          className="size-6 text-muted-foreground pointer-coarse:size-9"
          aria-label="Add filename"
          onClick={startEditingTitle}
          title="Add filename"
        >
          <FileTextIcon className="!size-3.5" />
        </Button>
      )}

      {onLineWrapChange && (
        <CodeBlockWrapButton
          lineWrap={lineWrap}
          onLineWrapChange={onLineWrapChange}
        />
      )}

      <CodeBlockCombobox
        canEdit={canEdit}
        editor={editor}
        element={element}
        languageOptions={options}
        showLanguageLabel={showLanguageLabel}
      />

      <CodeBlockCopyButton editor={editor} element={element} />
    </>
  );

  return (
    <EditorElement
      className={cn('max-w-full min-w-0 py-1', codeSyntaxClassName)}
      attributes={{ ...attributes, dir: 'ltr' }}
      element={element}
      plugin={plugin}
      ref={ref}
      slots={slots}
    >
      <div
        className="group/code-block @container/code-block relative max-w-full min-w-0 overflow-hidden rounded-md bg-muted/50 @max-[260px]/code-block:[&_.cm-content]:p-2.5! @max-[260px]/code-block:[&_pre]:p-2.5!"
        data-code-block-header={showHeader ? '' : undefined}
      >
        <div
          className={cn(
            'select-none',
            showHeader
              ? 'relative z-20 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border/60 px-1.5 py-1.5 @[160px]/code-block:px-2 @[260px]/code-block:flex-nowrap @[260px]/code-block:px-4'
              : 'flex max-w-full min-w-0 flex-wrap items-center justify-end border-b border-border/60 p-1 print:hidden @[260px]/code-block:absolute @[260px]/code-block:end-2 @[260px]/code-block:top-1.5 @[260px]/code-block:z-20 @[260px]/code-block:flex-nowrap @[260px]/code-block:border-b-0 @[260px]/code-block:p-0 pointer-coarse:static pointer-coarse:border-b pointer-coarse:p-1'
          )}
          contentEditable={false}
          data-slot={showHeader ? 'code-block-header' : undefined}
        >
          {isEditingTitle ? (
            <input
              ref={titleInputRef}
              aria-label="Code block filename"
              className="h-6 min-w-0 flex-1 basis-full rounded-sm bg-background/80 px-1.5 font-mono text-xs text-foreground ring-1 ring-ring/60 outline-none placeholder:text-muted-foreground/70 @[260px]/code-block:basis-0 pointer-coarse:h-9"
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
                title="Edit filename"
                type="button"
                onClick={startEditingTitle}
              >
                <MiddleTruncate>{title}</MiddleTruncate>
              </button>
            ) : (
              <MiddleTruncate className="basis-full font-mono text-xs text-muted-foreground @[260px]/code-block:basis-auto">
                {title}
              </MiddleTruncate>
            )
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

const canEditCodeBlock = (
  editor: Editor,
  element: ElementNode,
  path?: readonly number[] | null
) => {
  if (editor.read.view.isReadOnly()) return false;
  const authored = editor.plugin(AuthoredPlugin);
  if (!authored.installed) return true;
  const authoredView = authored.read.view();
  if (authoredView && 'preview' in authoredView) return false;

  const resolvedPath = path ?? editor.read.nodes.path(element);
  if (!resolvedPath) return false;

  const probeLanguage =
    element.language === 'plaintext' ? 'javascript' : 'plaintext';

  return editor.can((tx) => {
    tx.nodes.set({ language: probeLanguage }, { at: resolvedPath });
  });
};

export function formatJsonCodeBlock(editor: Editor, element: ElementNode) {
  const blockPath = editor.read.nodes.path(element);

  if (!blockPath || !canEditCodeBlock(editor, element, blockPath)) return;

  const block = editor.read.nodes.get(blockPath)?.[0];

  if (
    block !== element ||
    !ElementApi.isElement(block) ||
    block.type !== editor.plugin(CodeBlockPlugin).schema.type ||
    block.language !== 'json' ||
    block.children.length !== 1
  ) {
    return;
  }

  const [child] = block.children;

  if (!NodeApi.isText(child)) return;

  const { text } = child;
  let formatted: string;

  try {
    formatted = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return;
  }

  if (formatted === text) return;

  const diff = new DiffMatchPatch().diff_main(text, formatted, false);
  const edits: Array<{ end: number; start: number; text: string }> = [];
  let oldOffset = 0;
  let start: number | null = null;
  let replacement = '';

  for (const [operation, value] of diff) {
    if (operation === DiffOp.Equal) {
      if (start !== null) {
        edits.push({ start, end: oldOffset, text: replacement });
        start = null;
        replacement = '';
      }
      oldOffset += value.length;
    } else if (operation === DiffOp.Delete) {
      start ??= oldOffset;
      oldOffset += value.length;
    } else {
      start ??= oldOffset;
      replacement += value;
    }
  }

  if (start !== null) {
    edits.push({ start, end: oldOffset, text: replacement });
  }

  editor.update((tx) => {
    for (const edit of edits.reverse()) {
      const at = {
        anchor: { path: [...blockPath, 0], offset: edit.start },
        focus: { path: [...blockPath, 0], offset: edit.end },
      };

      if (edit.text) {
        tx.text.insert(edit.text, { at });
      } else {
        tx.text.delete({ at });
      }
    }
  });
}

function CodeBlockWrapButton({
  lineWrap,
  onLineWrapChange,
}: {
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
        lineWrap && 'bg-accent text-accent-foreground'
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

function CodeBlockCopyButton({
  editor,
  element,
}: {
  editor: Editor;
  element: ElementNode;
}) {
  return (
    <CopyButton
      size="icon"
      variant="ghost"
      className="size-6 gap-1 text-xs text-muted-foreground pointer-coarse:size-9"
      value={() => {
        const path = editor.read.nodes.path(element);
        if (!path) return '';
        const node = editor.read.nodes.get(path)?.[0];
        if (!node || !ElementApi.isElement(node)) {
          return editor.read.text.string(path);
        }
        let text = '';
        for (const child of node.children) {
          if (editor.read.nodes.isContent(child)) {
            text += NodeApi.string(child);
          }
        }
        return text;
      }}
    />
  );
}

// Below 160px the language takes its own row so the icon buttons stay on one row instead of staircasing.
const LANGUAGE_TRIGGER_CLASS =
  'h-6 max-w-full min-w-0 shrink justify-between gap-1 px-1.5 text-xs text-muted-foreground select-none @[260px]/code-block:px-2 @max-[160px]/code-block:order-first @max-[160px]/code-block:basis-full pointer-coarse:h-9 pointer-coarse:px-2.5';

function CodeBlockCombobox({
  canEdit,
  editor,
  element,
  languageOptions,
  showLanguageLabel,
}: {
  canEdit: boolean;
  editor: Editor;
  element: ElementNode;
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
      </Button>
    );
  }

  const activeValue = findCodeBlockLanguage(value, languageOptions)?.value;
  const items = languageOptions.filter((language) =>
    matchesCodeBlockLanguageQuery(language, searchValue)
  );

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
        </Button>
      </FloatingPopoverTrigger>
      <FloatingPopoverContent className="w-[200px] p-0" id={listId}>
        <Command
          filter={false}
          query={searchValue}
          onQueryChange={setSearchValue}
        >
          <CommandInput
            className="h-9"
            placeholder="Search language..."
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || isComposingKeyEvent(event)) {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              restoreFocusRef.current = true;
              setSearchValue('');
              setOpen(false);
            }}
          />
          <CommandEmpty>No language found.</CommandEmpty>

          <CommandList className="max-h-[344px] overflow-y-auto">
            <CommandGroup>
              {items.map((language) => (
                <CommandItem
                  key={language.value}
                  className="cursor-pointer"
                  label={language.label}
                  value={language.value}
                  onSelect={() => {
                    const path = editor.read.nodes.path(element);

                    if (!path) return;

                    editor
                      .plugin(CodeBlockPlugin)
                      .update.set({ language: language.value }, { at: path });
                    restoreFocusRef.current = true;
                    setSearchValue('');
                    setOpen(false);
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

  return CodeBlockPlugin.configure({
    component,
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
    shortcuts: { toggle: { keys: 'mod+alt+digit8' } },
  });
};
