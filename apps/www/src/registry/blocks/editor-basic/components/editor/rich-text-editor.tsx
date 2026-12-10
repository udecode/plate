'use client';

import { cn } from 'cn';
import {
  BoldIcon,
  Code2Icon,
  ItalicIcon,
  StrikethroughIcon,
  UnderlineIcon,
} from 'lucide-react';
import { NodeApi, TrailingBlockPlugin, type Value } from 'platejs';
import {
  BoldPlugin,
  CodePlugin,
  definePlugin,
  EditorRoot,
  ItalicPlugin,
  StrikethroughPlugin,
  UnderlinePlugin,
  useCreateEditor,
  useEditorSelector,
} from 'platejs/react';

import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { BlockquoteToolbarButton } from '@/registry/components/editor/blockquote-toolbar-button';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ExitBreakKit } from '@/registry/components/editor/exit-break';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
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
} from '@/registry/components/editor/list-toolbar-button';
import { MarkToolbarButton } from '@/registry/components/editor/mark-toolbar-button';
import { ToolbarGroup } from '@/registry/components/editor/toolbar';
import { TooltipProvider } from '@/registry/components/editor/tooltip';
import { TurnIntoToolbarButton } from '@/registry/components/editor/turn-into-toolbar-button';

function renderMarkButtons() {
  return [
    <MarkToolbarButton key="bold" plugin={BoldPlugin} tooltip="Bold">
      <BoldIcon />
    </MarkToolbarButton>,
    <MarkToolbarButton key="italic" plugin={ItalicPlugin} tooltip="Italic">
      <ItalicIcon />
    </MarkToolbarButton>,
    <MarkToolbarButton
      key="underline"
      plugin={UnderlinePlugin}
      tooltip="Underline"
    >
      <UnderlineIcon />
    </MarkToolbarButton>,
    <MarkToolbarButton
      key="strikethrough"
      plugin={StrikethroughPlugin}
      tooltip="Strikethrough"
    >
      <StrikethroughIcon />
    </MarkToolbarButton>,
    <MarkToolbarButton key="code" plugin={CodePlugin} tooltip="Code">
      <Code2Icon />
    </MarkToolbarButton>,
  ];
}

function BasicFloatingToolbar() {
  return (
    <FloatingToolbar>
      <ToolbarGroup>{renderMarkButtons()}</ToolbarGroup>
      <ToolbarGroup>
        <LinkToolbarButton />
      </ToolbarGroup>
    </FloatingToolbar>
  );
}

const BasicEditorKit = [
  ...BasicNodesKit,
  ...ListKit,
  ...LinkKit,
  ...ExitBreakKit,
  TrailingBlockPlugin,
  definePlugin('basicFloatingToolbar', {
    slots: { caret: BasicFloatingToolbar },
  }),
] as const;

const pluralRules = new Intl.PluralRules('en');

function countLabel(count: number, one: string, other: string) {
  return `${count.toLocaleString('en')} ${pluralRules.select(count) === 'one' ? one : other}`;
}

function EditorCountFooter() {
  const count = useEditorSelector(
    (current) => {
      let characters = 0;
      let words = 0;

      for (const node of current.read.children()) {
        const text = NodeApi.string(node);

        characters += text.length;
        words += text.split(/\s+/).filter(Boolean).length;
      }

      return { characters, words };
    },
    {
      dependsOn: ['document'],
      equalityFn: (a, b) =>
        a.characters === b.characters && a.words === b.words,
    }
  );

  return (
    <div
      className="flex shrink-0 items-center justify-end gap-2 border-t bg-muted/20 px-4 py-1.5 text-xs text-muted-foreground tabular-nums"
      data-slot="basic-editor-footer"
    >
      <span>{countLabel(count.words, 'word', 'words')}</span>
      <span aria-hidden>·</span>
      <span>{countLabel(count.characters, 'character', 'characters')}</span>
    </div>
  );
}

export function RichTextEditor({
  className,
  initialValue = defaultValue,
  onValueChange,
  placeholder = 'Write something...',
  showCount = true,
}: {
  className?: string;
  initialValue?: Value;
  onValueChange?: (value: Value) => void;
  placeholder?: string;
  showCount?: boolean;
}) {
  const editor = useCreateEditor({
    initialValue,
    plugins: BasicEditorKit,
  });

  return (
    <TooltipProvider>
      <div
        className={cn(
          'flex min-h-[360px] w-full flex-col overflow-clip rounded-xl border bg-card text-card-foreground shadow-xs transition-[border-color,box-shadow] focus-within:border-ring/60 focus-within:ring-[3px] focus-within:ring-ring/15',
          className
        )}
        data-slot="basic-editor"
      >
        <EditorRoot
          editor={editor}
          onValueChange={({ value }) => onValueChange?.(value.children)}
        >
          <FixedToolbar className="justify-start gap-1 rounded-none rounded-t-[11px] border-b bg-background px-2 py-1.5">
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
            </ToolbarGroup>
            <ToolbarGroup>
              <LinkToolbarButton />
              <BlockquoteToolbarButton />
            </ToolbarGroup>
          </FixedToolbar>
          <EditorFrame className="flex-1">
            <EditorContainer className="h-full min-h-[300px]">
              <Editor
                aria-label="Rich text editor"
                className="size-full px-4 py-4 text-base sm:px-5 sm:text-sm [&>:first-child]:mt-0"
                placeholder={placeholder}
                variant="none"
              />
            </EditorContainer>
          </EditorFrame>
          {showCount && <EditorCountFooter />}
        </EditorRoot>
      </div>
    </TooltipProvider>
  );
}

const defaultValue: Value = [
  {
    children: [{ text: 'Project Brief' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Use this fixed-toolbar field for forms, bios, emails, or CMS descriptions. Format text with ',
      },
      { bold: true, text: 'bold' },
      { text: ', ' },
      { italic: true, text: 'italic' },
      { text: ', ' },
      { text: 'underline', underline: true },
      { text: ', ' },
      { strikethrough: true, text: 'strikethrough' },
      { text: ', ' },
      { code: true, text: 'inline code' },
      { text: ', and ' },
      {
        children: [{ text: 'inline links' }],
        type: 'link',
        url: 'https://platejs.org',
      },
      { text: '. Select any text to format it from the floating toolbar.' },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: 'Organize key steps with bulleted or numbered lists' }],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [{ text: 'Undo and redo every edit with standard shortcuts' }],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [
          {
            text: 'Blockquotes stand out cleanly inside cards without extra chrome.',
          },
        ],
        type: 'paragraph',
      },
    ],
    type: 'blockquote',
  },
];
