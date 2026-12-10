'use client';

import { cn } from 'cn';
import {
  BoldIcon,
  Code2Icon,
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
  type EditorDocumentValue,
  ItalicRules,
  MarkComboRules,
  StrikethroughRules,
  TrailingBlockPlugin,
} from 'platejs';
import {
  MarkdownPlugin,
  parseMarkdownWithSpans,
  serializeMarkdownPreservingSpans,
} from 'platejs/markdown';
import { ImageRules } from 'platejs/media';
import { ImagePlugin } from 'platejs/media/react';
import {
  BoldPlugin,
  CodePlugin,
  type EditorElementProps,
  EditorElement,
  EditorRoot,
  HorizontalRulePlugin,
  ItalicPlugin,
  StrikethroughPlugin,
  useCreateEditor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import {
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
} from 'platejs/table/react';
import { type BlockIdSpanMap, rebindDocumentIds } from 'platejs/workspace/fs';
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
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import { TooltipProvider } from '@/registry/components/editor/tooltip';
import { TurnIntoToolbarButton } from '@/registry/components/editor/turn-into-toolbar-button';

const MARKDOWN_SYNC_TAG = 'markdown-editor-sync';
const EMPTY_DOC: EditorDocumentValue = {
  children: [{ children: [{ text: '' }], type: 'paragraph' }],
};

type MarkdownSpanBase = Readonly<{
  doc: EditorDocumentValue;
  spans: BlockIdSpanMap;
  text: string;
}>;

function MarkdownTableElement(props: EditorElementProps<typeof TablePlugin>) {
  return (
    <EditorElement {...props} as="div" className="my-4 overflow-x-auto">
      <table className="w-full border-collapse border border-border text-sm">
        <tbody>{props.children}</tbody>
      </table>
    </EditorElement>
  );
}

function MarkdownTableRowElement(
  props: EditorElementProps<typeof TableRowPlugin>
) {
  return (
    <EditorElement
      {...props}
      as="tr"
      className="border-b border-border last:border-b-0"
    />
  );
}

function MarkdownTableCellElement(
  props: EditorElementProps<typeof TableCellPlugin>
) {
  const isHeader = Boolean(props.element.header);

  return (
    <EditorElement
      {...props}
      as={isHeader ? 'th' : 'td'}
      className={cn(
        'min-w-24 border-e border-border px-3 py-2 text-start align-top last:border-e-0',
        isHeader && 'bg-muted/50 font-semibold'
      )}
    />
  );
}

function MarkdownImageElement(props: EditorElementProps<typeof ImagePlugin>) {
  const { alt, url } = props.element;

  return (
    <EditorElement {...props} as="figure" className="my-4">
      <div contentEditable={false} className="select-none">
        {url ? (
          // oxlint-disable-next-line next/no-img-element -- Markdown images reference arbitrary user-provided URLs.
          <img
            alt={alt ?? ''}
            className="max-h-[420px] max-w-full rounded-md border bg-muted/30 object-contain"
            src={url}
          />
        ) : (
          <div className="flex h-32 items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
            Empty image
          </div>
        )}
        {alt ? (
          <figcaption className="mt-1.5 text-xs text-muted-foreground">
            {alt}
          </figcaption>
        ) : null}
      </div>
      {props.children}
    </EditorElement>
  );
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
    shortcuts: { toggle: { keys: 'mod+shift+x' } },
  }),
  CodePlugin.configure({
    component: CodeLeaf,
    inputRules: [CodeRules.markdown()],
    shortcuts: { toggle: { keys: 'mod+e' } },
  }),
  ...ListKit,
  ...LinkKit,
  ...CodeBlockKit,
  TablePlugin.configure({ component: MarkdownTableElement }),
  TableRowPlugin.configure({ component: MarkdownTableRowElement }),
  TableCellPlugin.configure({ component: MarkdownTableCellElement }),
  ImagePlugin.configure({
    component: MarkdownImageElement,
    inputRules: [ImageRules.autoImage({ variant: 'paste' })],
  }),
  ...ExitBreakKit,
  TrailingBlockPlugin,
  MarkdownPlugin.configure({
    initialState: {
      remarkPlugins: [
        remarkGfm,
        remarkCjkFriendly,
        remarkCjkFriendlyGfmStrikethrough,
      ],
    },
  }),
] as const;

function parseMarkdownToSpanBase(
  source: string,
  previous?: MarkdownSpanBase | null
): MarkdownSpanBase {
  if (!source.trim()) {
    return { doc: EMPTY_DOC, spans: {}, text: source };
  }

  const parsed = parseMarkdownWithSpans(source, {
    lossPolicy: 'allow',
    plugins: MarkdownEditorKit,
  });

  if (!parsed.ok) {
    return { doc: EMPTY_DOC, spans: {}, text: source };
  }

  const rebound = rebindDocumentIds({
    baseDoc: previous?.doc ?? EMPTY_DOC,
    ...(previous?.spans ? { baseSpans: previous.spans } : {}),
    mintId: (index, _block, occupied) => {
      let id = `md-${index}`;
      for (let n = 1; occupied.has(id); n += 1) {
        id = `md-${index}-${n}`;
      }
      return id;
    },
    nextDoc: parsed.document,
    nextSpans: parsed.blockSpans,
  });

  const listIdMap = new Map<string, string>();
  const rawChildren =
    rebound.document.children.length > 0
      ? rebound.document.children
      : EMPTY_DOC.children;
  const children = rawChildren.map((node) => {
    if (!('listId' in node) || typeof node.listId !== 'string') return node;
    let stable = listIdMap.get(node.listId);
    if (!stable) {
      stable = `md-list-${listIdMap.size}`;
      listIdMap.set(node.listId, stable);
    }
    return { ...node, listId: stable };
  });

  return {
    doc: { ...rebound.document, children },
    spans: rebound.blockIdSpanMap,
    text: source,
  };
}

function MarkdownTableToolbarButton({ disabled }: { disabled?: boolean }) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const inTable = useEditorSelector(
    (current) => current.plugin(TablePlugin).read.selection() !== null,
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
            editor
              .plugin(TablePlugin)
              .update.insert(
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
            <DropdownMenuItem
              onSelect={() => editor.plugin(TablePlugin).update.insertRow()}
            >
              <Rows3Icon />
              Add row below
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => editor.plugin(TablePlugin).update.insertColumn()}
            >
              <Columns3Icon />
              Add column right
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => editor.plugin(TablePlugin).update.removeRow()}
            >
              <Trash2Icon />
              Delete row
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => editor.plugin(TablePlugin).update.removeColumn()}
            >
              <Trash2Icon />
              Delete column
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => editor.plugin(TablePlugin).update.remove()}
            >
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

  const handleInsert = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) return;

    editor
      .plugin(ImagePlugin)
      .update.insert(
        { alt: alt.trim() || undefined, url: trimmed },
        { select: true }
      );
    setUrl('');
    setAlt('');
    setOpen(false);
    editor.api.dom.focus();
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
        editor.plugin(HorizontalRulePlugin).update.insert({}, { select: true });
      }}
    >
      <MinusIcon />
    </ToolbarButton>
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
  defaultMode?: 'rich' | 'source';
  defaultValue?: string;
  onChange?: (markdown: string) => void;
  placeholder?: string;
  readOnly?: boolean;
  value?: string;
}) {
  const isControlled = value !== undefined;
  const [mode, setMode] = React.useState<'rich' | 'source'>(defaultMode);
  const [uncontrolledValue, setUncontrolledValue] =
    React.useState(defaultValue);
  const currentMarkdown = isControlled ? value : uncontrolledValue;
  const [initialBase] = React.useState(() =>
    parseMarkdownToSpanBase(currentMarkdown)
  );
  const spanBaseRef = React.useRef<MarkdownSpanBase>(initialBase);
  const lastEmittedRef = React.useRef<string>(currentMarkdown);

  const editor = useCreateEditor({
    initialValue: initialBase.doc,
    plugins: MarkdownEditorKit,
  });

  const syncMarkdownIntoEditor = React.useCallback(
    (nextMarkdown: string) => {
      const nextBase = parseMarkdownToSpanBase(
        nextMarkdown,
        spanBaseRef.current
      );
      spanBaseRef.current = nextBase;
      lastEmittedRef.current = nextMarkdown;
      editor.update({ history: 'skip', tags: MARKDOWN_SYNC_TAG }, (tx) => {
        tx.value.replace({ children: nextBase.doc.children });
      });
    },
    [editor]
  );

  React.useEffect(() => {
    if (currentMarkdown === lastEmittedRef.current) return;
    if (mode === 'rich') {
      syncMarkdownIntoEditor(currentMarkdown);
    }
  }, [currentMarkdown, mode, syncMarkdownIntoEditor]);

  const handleModeChange = (nextMode: 'rich' | 'source') => {
    if (nextMode === mode) return;
    if (nextMode === 'rich' && currentMarkdown !== lastEmittedRef.current) {
      syncMarkdownIntoEditor(currentMarkdown);
    }
    setMode(nextMode);
  };

  const emitMarkdown = (nextMarkdown: string) => {
    if (!isControlled) setUncontrolledValue(nextMarkdown);
    onChange?.(nextMarkdown);
  };

  const isSource = mode === 'source';

  return (
    <TooltipProvider>
      <div
        className={cn(
          'flex min-h-[480px] w-full flex-col overflow-hidden rounded-xl border bg-background shadow-xs',
          className
        )}
        data-slot="markdown-editor"
      >
        <EditorRoot
          editor={editor}
          readOnly={readOnly}
          onValueChange={({ commit }) => {
            if (commit.tags.includes(MARKDOWN_SYNC_TAG)) return;

            const currentDoc = editor.read.value();
            const spanResult = serializeMarkdownPreservingSpans({
              baseDoc: spanBaseRef.current.doc,
              baseSpans: spanBaseRef.current.spans,
              baseText: spanBaseRef.current.text,
              nextDoc: currentDoc,
              options: { lossPolicy: 'allow', plugins: MarkdownEditorKit },
            });

            let nextMarkdown: string;

            if (spanResult.ok) {
              nextMarkdown = spanResult.text;
            } else {
              const fallback = editor
                .plugin(MarkdownPlugin)
                .api.serialize({ lossPolicy: 'allow' });
              if (!fallback.ok) return;
              nextMarkdown = fallback.data;
            }

            if (nextMarkdown === lastEmittedRef.current) return;
            lastEmittedRef.current = nextMarkdown;
            emitMarkdown(nextMarkdown);
          }}
        >
          <div
            className="flex items-center justify-between gap-2 border-b bg-background/95 px-2 py-1.5 backdrop-blur-sm print:hidden"
            data-editor-keep-selection-visible=""
          >
            <FixedToolbar
              className={cn(
                'w-auto min-w-0 flex-1 shrink justify-start gap-0.5 rounded-none border-b-0 bg-transparent p-0',
                isSource && 'pointer-events-none opacity-40'
              )}
            >
              <ToolbarGroup>
                <UndoToolbarButton />
                <RedoToolbarButton />
              </ToolbarGroup>
              <ToolbarGroup>
                <TurnIntoToolbarButton />
              </ToolbarGroup>
              <ToolbarGroup>
                <MarkToolbarButton plugin={BoldPlugin} tooltip="Bold (⌘+B)">
                  <BoldIcon />
                </MarkToolbarButton>
                <MarkToolbarButton plugin={ItalicPlugin} tooltip="Italic (⌘+I)">
                  <ItalicIcon />
                </MarkToolbarButton>
                <MarkToolbarButton
                  plugin={StrikethroughPlugin}
                  tooltip="Strikethrough (⌘+⇧+X)"
                >
                  <StrikethroughIcon />
                </MarkToolbarButton>
                <MarkToolbarButton
                  plugin={CodePlugin}
                  tooltip="Inline code (⌘+E)"
                >
                  <Code2Icon />
                </MarkToolbarButton>
              </ToolbarGroup>
              <ToolbarGroup>
                <BulletedListToolbarButton />
                <NumberedListToolbarButton />
                <TodoListToolbarButton />
              </ToolbarGroup>
              <ToolbarGroup>
                <LinkToolbarButton />
                <MarkdownTableToolbarButton disabled={isSource} />
                <MarkdownImageToolbarButton disabled={isSource} />
                <MarkdownHorizontalRuleButton disabled={isSource} />
              </ToolbarGroup>
            </FixedToolbar>
            <div
              aria-label="Editor mode"
              className="inline-flex shrink-0 items-center rounded-md border bg-muted/50 p-0.5 text-xs"
              role="group"
            >
              <button
                aria-pressed={!isSource}
                className={cn(
                  'inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-sm px-2 font-medium transition-colors',
                  !isSource
                    ? 'bg-background text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                type="button"
                onClick={() => handleModeChange('rich')}
              >
                <EyeIcon className="size-3.5" />
                Rich
              </button>
              <button
                aria-pressed={isSource}
                className={cn(
                  'inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-sm px-2 font-medium transition-colors',
                  isSource
                    ? 'bg-background text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                type="button"
                onClick={() => handleModeChange('source')}
              >
                <FileCodeIcon className="size-3.5" />
                Source
              </button>
            </div>
          </div>

          {isSource ? (
            <textarea
              aria-label="Markdown source"
              className="min-h-[420px] w-full flex-1 resize-none bg-background px-6 py-5 font-mono text-sm leading-6 text-foreground outline-none sm:px-10"
              placeholder={placeholder}
              readOnly={readOnly}
              spellCheck={false}
              value={currentMarkdown}
              onChange={(event) => {
                emitMarkdown(event.target.value);
              }}
            />
          ) : (
            <EditorFrame className="flex-1">
              <EditorContainer className="h-full min-h-[420px]">
                <Editor
                  aria-label="Markdown editor"
                  className="px-6 py-5 text-base sm:px-10 sm:text-sm"
                  placeholder={placeholder}
                />
              </EditorContainer>
            </EditorFrame>
          )}
        </EditorRoot>
      </div>
    </TooltipProvider>
  );
}
