'use client';

import { cn } from 'cn';
import {
  BoldIcon,
  CheckIcon,
  ClipboardCopyIcon,
  Code2Icon,
  Columns2Icon,
  Columns3Icon,
  EyeIcon,
  FileCodeIcon,
  ImageIcon,
  ItalicIcon,
  MinusIcon,
  PlusIcon,
  Rows3Icon,
  StrikethroughIcon,
  TableIcon,
  Trash2Icon,
} from 'lucide-react';
import {
  BoldRules,
  CodeRules,
  domLeafSpecFacet,
  ItalicRules,
  MarkComboRules,
  provide,
  slotFacet,
  StrikethroughRules,
  TrailingBlockPlugin,
  focusEditor,
  keymap,
} from 'platejs';
import { HtmlPlugin } from 'platejs/html';
import { MarkdownPlugin } from 'platejs/markdown';
import { useMarkdownSpanSession } from 'platejs/markdown/react';
import { ImageRules, ImagePlugin, imageInsert } from 'platejs/media';
import {
  BoldPlugin,
  CodePlugin,
  definePlugin,
  EditorRoot,
  ItalicPlugin,
  StrikethroughPlugin,
  useDocumentStats,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  horizontalRuleInsert,
  nodeView,
} from 'platejs/react';
import {
  tableInsert,
  tableInsertColumn,
  tableInsertRow,
  tableRemove,
  tableRemoveColumn,
  tableRemoveRow,
  tableSelection,
} from 'platejs/table';
import {
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
} from 'platejs/table/react';
import * as React from 'react';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/bidi';
import remarkCjkFriendly from 'remark-cjk-friendly/bidi';
import remarkGfm from 'remark-gfm';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { CodeLeaf } from '@/registry/components/editor/code';
import { CodeBlockKit } from '@/registry/components/editor/code-block';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ExitBreakKit } from '@/registry/components/editor/exit-break';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { FloatingToolbar } from '@/registry/components/editor/floating-toolbar';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { LinkKit } from '@/registry/components/editor/link';
import { LinkToolbarButton } from '@/registry/components/editor/link-toolbar-button';
import { ListKit } from '@/registry/components/editor/list';
import {
  BulletedListToolbarButton,
  NumberedListToolbarButton,
  TodoListToolbarButton,
} from '@/registry/components/editor/list-toolbar-button';
import { MarkToolbarButton } from '@/registry/components/editor/mark-toolbar-button';
import {
  MarkdownImageElement,
  MarkdownTableCellElement,
  MarkdownTableElement,
  MarkdownTableRowElement,
} from '@/registry/components/editor/markdown-elements';
import { SlashKit } from '@/registry/components/editor/slash';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import { TooltipProvider } from '@/registry/components/editor/tooltip';
import { TurnIntoToolbarButton } from '@/registry/components/editor/turn-into-toolbar-button';

type MarkdownEditorMode = 'rich' | 'source' | 'split';

const MARKDOWN_EDITOR_MODES: ReadonlyArray<{
  icon: React.ReactNode;
  id: MarkdownEditorMode;
  label: string;
}> = [
  { icon: <EyeIcon className="size-3.5" />, id: 'rich', label: 'Rich' },
  { icon: <Columns2Icon className="size-3.5" />, id: 'split', label: 'Split' },
  {
    icon: <FileCodeIcon className="size-3.5" />,
    id: 'source',
    label: 'Source',
  },
];

const pluralRules = new Intl.PluralRules('en');

function renderMarkButtons() {
  return [
    <MarkToolbarButton key="bold" plugin={BoldPlugin} tooltip="Bold (⌘+B)">
      <BoldIcon />
    </MarkToolbarButton>,
    <MarkToolbarButton
      key="italic"
      plugin={ItalicPlugin}
      tooltip="Italic (⌘+I)"
    >
      <ItalicIcon />
    </MarkToolbarButton>,
    <MarkToolbarButton
      key="strikethrough"
      plugin={StrikethroughPlugin}
      tooltip="Strikethrough (⌘+⇧+X)"
    >
      <StrikethroughIcon />
    </MarkToolbarButton>,
    <MarkToolbarButton
      key="code"
      plugin={CodePlugin}
      tooltip="Inline code (⌘+E)"
    >
      <Code2Icon />
    </MarkToolbarButton>,
  ];
}

function MarkdownFloatingToolbar() {
  return (
    <FloatingToolbar>
      <ToolbarGroup>{renderMarkButtons()}</ToolbarGroup>
      <ToolbarGroup>
        <LinkToolbarButton />
      </ToolbarGroup>
    </FloatingToolbar>
  );
}

function MarkdownScrollFade() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-10 bg-linear-to-t from-(--markdown-pane-bg) via-(--markdown-pane-bg)/80 to-transparent"
      data-slot="markdown-scroll-fade"
    />
  );
}

function MarkdownCopyButton({ markdown }: { markdown: string }) {
  const [status, setStatus] = React.useState<'copied' | 'failed' | 'idle'>(
    'idle'
  );
  const resetRef = React.useRef<ReturnType<typeof setTimeout>>(undefined);

  React.useEffect(() => () => clearTimeout(resetRef.current), []);

  const showStatus = (next: 'copied' | 'failed') => {
    clearTimeout(resetRef.current);
    setStatus(next);
    resetRef.current = setTimeout(() => setStatus('idle'), 1800);
  };

  const label =
    status === 'copied'
      ? 'Copied'
      : status === 'failed'
        ? 'Copy failed'
        : 'Copy .md';

  return (
    <>
      <Button
        className="extend-touch-target h-7 text-foreground/80 hover:text-foreground max-sm:w-7 max-sm:px-0 max-sm:has-[>svg]:px-0"
        data-slot="markdown-copy-button"
        size="xs"
        title={status === 'idle' ? 'Copy Markdown' : label}
        type="button"
        variant="ghost"
        onClick={() => {
          navigator.clipboard.writeText(markdown).then(
            () => showStatus('copied'),
            () => showStatus('failed')
          );
        }}
      >
        {status === 'copied' ? (
          <CheckIcon className="size-3.5" />
        ) : (
          <ClipboardCopyIcon className="size-3.5" />
        )}
        <span className="max-sm:sr-only">{label}</span>
      </Button>
      <span aria-live="polite" className="sr-only" role="status">
        {status === 'idle' ? '' : label}
      </span>
    </>
  );
}
type ToMarkdownTableHandler = (...args: readonly unknown[]) => string;

type ToMarkdownExtensionLike = {
  extensions?: readonly ToMarkdownExtensionLike[];
  handlers?: Record<string, ToMarkdownTableHandler | undefined>;
};

const findLastTableHandler = (
  extensions: readonly ToMarkdownExtensionLike[]
): ToMarkdownTableHandler | undefined => {
  for (let i = extensions.length - 1; i >= 0; i -= 1) {
    const ext = extensions[i];
    if (!ext) continue;
    if (ext.handlers?.table) return ext.handlers.table;
    if (ext.extensions) {
      const nested = findLastTableHandler(ext.extensions);
      if (nested) return nested;
    }
  }

  return undefined;
};

// remark-gfm with tablePipeAlign: false emits single-dash delimiter rows (`| - | - |`);
// pad delimiter cells to at least three dashes so table edits keep standard `| --- |` rows.
function remarkCompactTableDelimiter(this: { data: () => unknown }) {
  const data = this.data() as {
    toMarkdownExtensions?: ToMarkdownExtensionLike[];
  };
  const extensions = data.toMarkdownExtensions;
  if (!extensions) return;

  const baseTable = findLastTableHandler(extensions);
  if (!baseTable) return;

  extensions.push({
    handlers: {
      table: (...args) => {
        const serialized = baseTable(...args);
        const lines = serialized.split('\n');

        if (lines.length >= 2) {
          lines[1] = lines[1].replaceAll(/-+/g, (dashes) =>
            dashes.length < 3 ? '---' : dashes
          );
        }

        return lines.join('\n');
      },
    },
  });
}

const MarkdownEditorKit = [
  ...BasicBlocksKit,
  BoldPlugin.configure({
    inputRules: [
      BoldRules.markdown({ variant: '*' }),
      BoldRules.markdown({ variant: '_' }),
      MarkComboRules.markdown({ variant: 'boldItalic' }),
    ],
  }),
  ItalicPlugin.configure({
    inputRules: [
      ItalicRules.markdown({ variant: '*' }),
      ItalicRules.markdown({ variant: '_' }),
    ],
  }),
  StrikethroughPlugin.configure({
    inputRules: [StrikethroughRules.markdown()],
  }),
  keymap(StrikethroughPlugin.key, { toggle: { keys: 'mod+shift+x' } }),
  CodePlugin.configure({ inputRules: [CodeRules.markdown()] }),
  provide(domLeafSpecFacet, (marks) =>
    marks[CodePlugin.key] ? CodeLeaf.domSpec() : {}
  ),
  keymap(CodePlugin.key, { toggle: { keys: 'mod+e' } }),
  ...ListKit,
  ...LinkKit,
  ...CodeBlockKit,
  TablePlugin,
  nodeView({
    component: MarkdownTableElement,
    hydrate: 'eager',
    type: TablePlugin.key,
  }),
  TableRowPlugin,
  nodeView({
    component: MarkdownTableRowElement,
    hydrate: 'eager',
    type: TableRowPlugin.key,
  }),
  TableCellPlugin,
  nodeView({
    component: MarkdownTableCellElement,
    hydrate: 'eager',
    type: TableCellPlugin.key,
  }),
  ImagePlugin.configure({
    inputRules: [ImageRules.autoImage({ variant: 'paste' })],
  }),
  nodeView({
    component: MarkdownImageElement,
    hydrate: 'eager',
    type: ImagePlugin.key,
  }),
  ...ExitBreakKit,
  ...SlashKit,
  HtmlPlugin,
  TrailingBlockPlugin,
  definePlugin({
    key: 'markdownFloatingToolbar',
    build() {
      return [
        provide(slotFacet, {
          component: MarkdownFloatingToolbar,
          name: 'caret',
          pluginKey: 'markdownFloatingToolbar',
        }),
      ];
    },
  }),
  MarkdownPlugin.configure({
    initialState: {
      remarkPlugins: [
        [remarkGfm, { tablePipeAlign: false }],
        remarkCompactTableDelimiter,
        remarkCjkFriendly,
        remarkCjkFriendlyGfmStrikethrough,
      ],
    },
  }),
] as const;

function MarkdownTableToolbarButton({ disabled }: { disabled?: boolean }) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const inTable = useEditorSelector(
    (current) => tableSelection(current) !== null,
    { dependsOn: ['document', 'selection'] }
  );

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          disabled={disabled || readOnly}
          pressed={inTable}
          tooltip="Table"
        >
          <TableIcon />
        </ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-44">
        <DropdownMenuItem
          onSelect={() => {
            tableInsert(
              editor,
              { columns: 3, header: true, rows: 3 },
              { select: true }
            );
          }}
        >
          <PlusIcon />
          Insert 3×3 table
        </DropdownMenuItem>
        {inTable ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => tableInsertRow(editor)}>
              <Rows3Icon />
              Add row below
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => tableInsertColumn(editor)}>
              <Columns3Icon />
              Add column right
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => tableRemoveRow(editor)}>
              <Trash2Icon />
              Delete row
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => tableRemoveColumn(editor)}>
              <Trash2Icon />
              Delete column
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => tableRemove(editor)}>
              <Trash2Icon />
              Delete table
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MarkdownImageToolbarButton({ disabled }: { disabled?: boolean }) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const [url, setUrl] = React.useState('');
  const [alt, setAlt] = React.useState('');

  const handleInsert = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) return;

    imageInsert(
      editor,
      { alt: alt.trim() || undefined, url: trimmed },
      { select: true }
    );
    setUrl('');
    setAlt('');
    setOpen(false);
    focusEditor(editor);
  };

  return (
    <FloatingPopover open={open} onOpenChange={setOpen}>
      <FloatingPopoverTrigger>
        <ToolbarButton disabled={disabled || readOnly} tooltip="Image">
          <ImageIcon />
        </ToolbarButton>
      </FloatingPopoverTrigger>
      <FloatingPopoverContent align="start" className="w-72 p-3">
        <form className="flex flex-col gap-2.5" onSubmit={handleInsert}>
          <div className="flex flex-col gap-1">
            <Label htmlFor="md-image-url" className="text-xs">
              Image URL
            </Label>
            <Input
              id="md-image-url"
              placeholder="https://example.com/diagram.png"
              type="url"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="md-image-alt" className="text-xs">
              Alt text
            </Label>
            <Input
              id="md-image-alt"
              placeholder="Describe the image"
              value={alt}
              onChange={(event) => setAlt(event.target.value)}
            />
          </div>
          <div className="flex justify-end gap-1.5">
            <Button
              size="sm"
              type="button"
              variant="ghost"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button disabled={!url.trim()} size="sm" type="submit">
              Insert
            </Button>
          </div>
        </form>
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

function MarkdownHorizontalRuleButton({ disabled }: { disabled?: boolean }) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();

  return (
    <ToolbarButton
      disabled={disabled || readOnly}
      tooltip="Horizontal rule"
      onClick={() => {
        horizontalRuleInsert(editor, {}, { select: true });
      }}
    >
      <MinusIcon />
    </ToolbarButton>
  );
}

function MarkdownSplitHeader({ lineCount }: { lineCount: number }) {
  const { words } = useDocumentStats();

  return (
    <div className="flex shrink-0 items-center justify-between border-b border-border/60 bg-muted/30 px-5 py-1.5 text-xs font-medium text-muted-foreground">
      <span>
        Markdown <span className="font-mono">.md</span>
      </span>
      <span className="tabular-nums">
        {words.toLocaleString('en')}{' '}
        {pluralRules.select(words) === 'one' ? 'word' : 'words'} ·{' '}
        {lineCount.toLocaleString('en')}{' '}
        {pluralRules.select(lineCount) === 'one' ? 'line' : 'lines'}
      </span>
    </div>
  );
}

export function MarkdownEditor({
  className,
  defaultMode = 'rich',
  defaultValue = '',
  onChange,
  placeholder = 'Write Markdown...',
  readOnly = false,
  value,
}: {
  className?: string;
  defaultMode?: MarkdownEditorMode;
  defaultValue?: string;
  onChange?: (markdown: string) => void;
  placeholder?: string;
  readOnly?: boolean;
  value?: string;
}) {
  const [mode, setMode] = React.useState(defaultMode);
  const isSource = mode === 'source';
  const isSplit = mode === 'split';
  const { editor, markdown, setMarkdown } = useMarkdownSpanSession({
    defaultValue,
    onChange,
    plugins: MarkdownEditorKit,
    syncToEditor: !isSource,
    value,
  });
  const lineCount = markdown ? markdown.split('\n').length : 0;

  return (
    <TooltipProvider>
      <div
        className={cn(
          'isolate flex min-h-[480px] w-full flex-col overflow-clip rounded-xl border bg-background shadow-xs [--markdown-pane-bg:var(--background)]',
          className
        )}
        data-slot="markdown-editor"
      >
        <EditorRoot editor={editor} readOnly={readOnly || isSource}>
          <div
            className="flex shrink-0 items-center justify-between gap-2 border-b bg-transparent px-2 py-1.5 print:hidden"
            data-editor-keep-selection-visible=""
          >
            <FixedToolbar
              className="w-auto min-w-0 flex-1 shrink justify-start gap-0.5 rounded-none border-b-0 bg-transparent p-0 [&_[data-slot=fixed-toolbar-overflow]]:ms-0"
              disabled={readOnly || isSource}
            >
              <ToolbarGroup>
                <UndoToolbarButton />
                <RedoToolbarButton />
              </ToolbarGroup>
              <ToolbarGroup>
                <TurnIntoToolbarButton />
              </ToolbarGroup>
              <ToolbarGroup>{renderMarkButtons()}</ToolbarGroup>
              <ToolbarGroup>
                <BulletedListToolbarButton />
                <NumberedListToolbarButton />
                <TodoListToolbarButton />
              </ToolbarGroup>
              <ToolbarGroup>
                <LinkToolbarButton />
                <MarkdownTableToolbarButton />
                <MarkdownImageToolbarButton />
                <MarkdownHorizontalRuleButton />
              </ToolbarGroup>
            </FixedToolbar>
            <div className="flex shrink-0 items-center gap-1">
              <MarkdownCopyButton markdown={markdown} />
              <div
                aria-label="Editor mode"
                className="inline-flex items-center rounded-md border bg-muted/50 p-0.5 text-xs"
                data-slot="markdown-mode-switch"
                role="group"
              >
                {MARKDOWN_EDITOR_MODES.map(({ icon, id, label }) => {
                  const active = mode === id;

                  return (
                    <button
                      key={id}
                      aria-pressed={active}
                      className={cn(
                        'inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-sm px-2 font-medium transition-colors',
                        active
                          ? 'bg-background text-foreground shadow-2xs'
                          : 'text-muted-foreground hover:text-foreground',
                        id === 'split' && 'hidden md:inline-flex',
                        id === 'rich' &&
                          isSplit &&
                          'max-md:bg-background max-md:text-foreground max-md:shadow-2xs'
                      )}
                      type="button"
                      onClick={() => setMode(id)}
                    >
                      {icon}
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div
            className={cn(
              'grid min-h-0 flex-1 grid-cols-1 grid-rows-1 overflow-hidden',
              isSplit && 'md:grid-cols-2 md:divide-x'
            )}
          >
            {!isSource && (
              <EditorFrame data-slot="markdown-rich-pane">
                <EditorContainer>
                  <Editor
                    aria-label="Markdown editor"
                    className={cn(
                      'min-h-full w-full pt-5 pb-12 text-base sm:text-sm [&>:first-child]:mt-0',
                      isSplit
                        ? 'px-5'
                        : 'px-5 sm:px-[max(1.5rem,calc(50%-24rem))]'
                    )}
                    placeholder={placeholder}
                    variant="none"
                  />
                </EditorContainer>
                <MarkdownScrollFade />
              </EditorFrame>
            )}
            {mode !== 'rich' && (
              <div
                className={cn(
                  'relative min-h-0 flex-col bg-(--markdown-pane-bg)',
                  isSplit
                    ? 'hidden [--markdown-pane-bg:color-mix(in_oklab,var(--muted)_20%,var(--background))] md:flex'
                    : 'flex'
                )}
                data-slot="markdown-source-pane"
              >
                {isSplit && <MarkdownSplitHeader lineCount={lineCount} />}
                <textarea
                  aria-label="Markdown source"
                  className={cn(
                    'min-h-0 w-full flex-1 resize-none overflow-y-auto bg-transparent pt-5 pb-12 font-mono text-base leading-6 text-foreground outline-none [font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none] sm:text-sm',
                    isSplit
                      ? 'px-5'
                      : 'px-5 sm:px-[max(1.5rem,calc(50%-24rem))]'
                  )}
                  placeholder={placeholder}
                  readOnly={readOnly}
                  spellCheck={false}
                  value={markdown}
                  onChange={(event) => {
                    setMarkdown(event.target.value);
                  }}
                />
                <MarkdownScrollFade />
              </div>
            )}
          </div>
        </EditorRoot>
      </div>
    </TooltipProvider>
  );
}
