'use client';

import {
  BoldIcon,
  FileUpIcon,
  ItalicIcon,
  MoreHorizontalIcon,
} from 'lucide-react';
import type { Descendant, Editor as PlateEditor, Value } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { encodeCommentAnchor } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  BoldPlugin,
  createEditor,
  EditorRoot,
  ItalicPlugin,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { createCommentValue } from '@/registry/components/editor/comment';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import { DocxSourceProvider } from '@/registry/components/editor/docx-source';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ExportToolbarButton } from '@/registry/components/editor/export-toolbar-button';
import { FixedToolbarPlugin } from '@/registry/components/editor/fixed-toolbar-buttons';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import {
  ImportDropzone,
  useImportFilePicker,
} from '@/registry/components/editor/import-toolbar-button';
import { MarkToolbarButton } from '@/registry/components/editor/mark-toolbar-button';
import { EditorKit } from '@/registry/components/editor/plugins';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import { TurnIntoToolbarButton } from '@/registry/components/editor/turn-into-toolbar-button';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

const ExportKit = [
  ...EditorKit.filter((plugin) => plugin.name !== FixedToolbarPlugin.name),
  ...DiscussionKit,
] as const;

const reviewer = (id: string, name: string) => ({
  avatarUrl: `https://api.dicebear.com/9.x/glass/svg?seed=${id}`,
  id,
  name,
});

const demoUsers = {
  david: reviewer('david', 'David Park'),
  maya: reviewer('maya', 'Maya Chen'),
  priya: reviewer('priya', 'Priya Nair'),
};

const DEMO_COLUMN_CLASS =
  'px-3 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))] xl:ps-[max(clamp(24px,12.5%,64px),calc(50%-384px))]! xl:pe-[max(clamp(52px,12.5%,64px),calc(50%-316px))]!';

function MoreMenu() {
  const editor = useEditor();
  const { browse, disabled, input } = useImportFilePicker();
  const suggesting = useEditorSelector(
    (current) =>
      current.plugin(AuthoredPlugin).read.view().intent === 'propose',
    { dependsOn: 'authored' }
  );
  const [open, setOpen] = React.useState(false);

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenuTrigger>
          <ToolbarButton pressed={open} tooltip="More options">
            <MoreHorizontalIcon />
          </ToolbarButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          <DropdownMenuItem
            disabled={disabled}
            finalFocus={false}
            onSelect={browse}
          >
            <FileUpIcon />
            Import (.docx, .md, .html)
          </DropdownMenuItem>
          <DropdownMenuCheckboxItem
            checked={suggesting}
            onCheckedChange={(checked) =>
              editor
                .plugin(AuthoredPlugin)
                .api.setView({ intent: checked ? 'propose' : 'edit' })
            }
          >
            Suggesting
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {input}
    </>
  );
}

function ExportEditor() {
  const [editor, setEditor] = React.useState<PlateEditor>(createBriefEditor);

  return (
    <EditorRoot editor={editor}>
      <ImportDropzone
        className="h-full min-h-[650px] in-data-[block-preview]:min-h-0"
        onImport={setEditor}
        plugins={ExportKit}
      >
        <EditorFrame className="flex-1">
          <Toolbar
            className={`shrink-0 flex-nowrap gap-1 border-b bg-background py-1.5 ${DEMO_COLUMN_CLASS}`}
          >
            <UndoToolbarButton aria-label="Undo" />
            <RedoToolbarButton aria-label="Redo" />
            <div className="hidden items-center gap-1 sm:flex">
              <div aria-hidden className="mx-1.5 h-4 w-px shrink-0 bg-border" />
              <TurnIntoToolbarButton />
              <MarkToolbarButton plugin={BoldPlugin} tooltip="Bold">
                <BoldIcon />
              </MarkToolbarButton>
              <MarkToolbarButton plugin={ItalicPlugin} tooltip="Italic">
                <ItalicIcon />
              </MarkToolbarButton>
            </div>
            <div className="ms-auto flex items-center gap-1.5">
              <MoreMenu />
              <ExportToolbarButton align="end" variant="primary" />
            </div>
          </Toolbar>
          <EditorContainer>
            <Editor
              aria-label="Launch brief"
              className={`min-w-0 pt-2 pb-16 sm:pt-3 [&_h1]:mt-3 sm:[&_h1]:mt-5 ${DEMO_COLUMN_CLASS}`}
              variant="demo"
            />
          </EditorContainer>
        </EditorFrame>
      </ImportDropzone>
    </EditorRoot>
  );
}

export default function ExportDemo() {
  return (
    <UserDirectoryProvider initialUsers={demoUsers}>
      <DocxSourceProvider>
        <ExportEditor />
      </DocxSourceProvider>
    </UserDirectoryProvider>
  );
}

const paragraph = (...children: Descendant[]) => ({
  children,
  type: 'paragraph',
});
const heading = (level: number, text: string) => ({
  children: [{ text }],
  level,
  type: 'heading',
});
const bullet = (...children: Descendant[]) => ({
  ...paragraph(...children),
  indent: 1,
  listType: 'bulleted',
});
const row = (cells: readonly string[], header = false) => ({
  children: cells.map((text) => ({
    children: [paragraph(header ? { bold: true, text } : { text })],
    ...(header ? { header: true } : {}),
    type: 'tableCell',
  })),
  type: 'tableRow',
});
const mayaEdit = (kind: 'delete' | 'insert', text: string) => ({
  authored: [
    {
      at: Date.parse('2026-12-18T09:12:00.000Z'),
      author: 'maya',
      change: 'launch-date',
      kind,
    },
  ],
  text,
});

const residency = 'EU data residency';
const launchBrief: Value = [
  heading(1, 'Q3 Launch Brief'),
  paragraph(
    { text: 'Launch moves to ' },
    mayaEdit('delete', 'March 3'),
    mayaEdit('insert', 'March 10'),
    {
      text: ' across all Enterprise workspaces. Sales briefs named accounts one week ahead, and support staffs the migration queue through quarter end.',
    }
  ),
  heading(2, 'Rollout Plan'),
  bullet(
    { bold: true, text: residency },
    { text: ' starts for 12 design partners in ' },
    { code: true, text: 'eu-central-1' },
    { text: ', then all Enterprise plans.' }
  ),
  bullet(
    { bold: true, text: 'Webhook signing keys' },
    { text: ' rotate ' },
    { italic: true, text: 'before' },
    { text: ' cutover. Endpoints on ' },
    { code: true, text: 'v1' },
    { text: ' signatures keep working for 90 days.' }
  ),
  bullet(
    { bold: true, text: 'Itemized invoices' },
    { text: ' replace the monthly summary for accounts with 50+ seats.' }
  ),
  {
    children: [
      row(['Workstream', 'Owner', 'Status'], true),
      row([residency, 'David Park', 'Legal review']),
      row(['Webhook key rotation', 'Maya Chen', 'Ready']),
      row(['Enterprise billing PDFs', 'Priya Nair', 'In QA']),
    ],
    type: 'table',
  },
  {
    children: [
      paragraph(
        { bold: true, text: 'Executive sign-off: ' },
        {
          text: 'Approved to ship once legal clears the EU addendum. Scope stays frozen until general availability.',
        }
      ),
    ],
    type: 'blockquote',
  },
];

function createBriefEditor() {
  const editor = createEditor({
    initialValue: launchBrief,
    plugins: ExportKit,
    userId: 'priya',
  });
  const path = [3, 0];
  const createdAt = '2026-12-18T10:05:00.000Z';

  editor.plugin(CommentsPlugin).api.applyRemote({
    upserts: [
      {
        anchor:
          encodeCommentAnchor(editor, {
            anchor: { offset: 0, path },
            focus: { offset: residency.length, path },
          }) ?? undefined,
        thread: {
          createdAt,
          excerpt: residency,
          id: 'legal-review',
          messages: [
            {
              body: createCommentValue(
                'Legal needs an extra week for the EU addendum before we send this to customers.'
              ),
              createdAt,
              id: 'legal-review-1',
              userId: 'david',
            },
          ],
          resolution: null,
          target: { type: 'range' },
          userId: 'david',
        },
      },
    ],
  });

  return editor;
}
