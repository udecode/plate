'use client';

import { cn } from 'cn';
import { BoldIcon, ItalicIcon, QuoteIcon, UnderlineIcon } from 'lucide-react';
import { TrailingBlockPlugin, type Value } from 'platejs';
import {
  BlockquotePlugin,
  BoldPlugin,
  EditorRoot,
  ItalicPlugin,
  UnderlinePlugin,
  useCreateEditor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';

import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ExitBreakKit } from '@/registry/components/editor/exit-break';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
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
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import { TooltipProvider } from '@/registry/components/editor/tooltip';
import { TurnIntoToolbarButton } from '@/registry/components/editor/turn-into-toolbar-button';

const BasicEditorKit = [
  ...BasicNodesKit,
  ...ListKit,
  ...LinkKit,
  ...ExitBreakKit,
  TrailingBlockPlugin,
] as const;

function QuoteToolbarButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const pressed = useEditorSelector(
    (current) =>
      current.read.nodes.above({
        match: (node) => 'type' in node && node.type === BlockquotePlugin.name,
      }) !== undefined,
    { dependsOn: ['document', 'selection'] }
  );

  return (
    <ToolbarButton
      disabled={readOnly}
      pressed={pressed}
      tooltip="Blockquote"
      onClick={() => {
        editor.plugin(BlockquotePlugin).update.toggle();
      }}
    >
      <QuoteIcon />
    </ToolbarButton>
  );
}

export function RichTextEditor({
  className,
  initialValue = defaultValue,
  onValueChange,
  placeholder = 'Write something...',
}: {
  className?: string;
  initialValue?: Value;
  onValueChange?: (value: Value) => void;
  placeholder?: string;
}) {
  const editor = useCreateEditor({
    initialValue,
    plugins: BasicEditorKit,
  });

  return (
    <TooltipProvider>
      <div
        className={cn(
          'flex min-h-[360px] w-full flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xs',
          className
        )}
        data-slot="basic-editor"
      >
        <EditorRoot
          editor={editor}
          onValueChange={({ value }) => onValueChange?.(value.children)}
        >
          <FixedToolbar className="justify-start gap-1 rounded-none border-b bg-background/95 px-2 py-1.5 backdrop-blur-sm">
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
                plugin={UnderlinePlugin}
                tooltip="Underline (⌘+U)"
              >
                <UnderlineIcon />
              </MarkToolbarButton>
            </ToolbarGroup>
            <ToolbarGroup>
              <BulletedListToolbarButton />
              <NumberedListToolbarButton />
            </ToolbarGroup>
            <ToolbarGroup>
              <LinkToolbarButton />
              <QuoteToolbarButton />
            </ToolbarGroup>
          </FixedToolbar>
          <EditorFrame className="flex-1">
            <EditorContainer className="h-full min-h-[300px]">
              <Editor
                aria-label="Rich text editor"
                className="px-5 py-4 text-base sm:text-sm"
                placeholder={placeholder}
              />
            </EditorContainer>
          </EditorFrame>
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
      { text: ', and ' },
      {
        children: [{ text: 'inline links' }],
        type: 'link',
        url: 'https://platejs.org',
      },
      { text: '.' },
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
