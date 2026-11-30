'use client';

import { createEditor } from 'platejs';
import { encodeCommentAnchor, type SavedComments } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import type { PagePreset } from 'platejs/pagination';
import {
  PaginationContent,
  PaginationPlugin,
  usePageLayout,
} from 'platejs/pagination/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { CalloutKit } from '@/registry/components/editor/callout';
import { createCommentValue } from '@/registry/components/editor/comment';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import { DndKit } from '@/registry/components/editor/dnd';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';
import { TableKit } from '@/registry/components/editor/table';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

const PAGINATION_USERS = { ada: { id: 'ada', name: 'Ada' } };

const paragraph = (text: string) => ({
  children: [{ text }],
  type: 'paragraph',
});

const cell = (text: string, header = false) => ({
  children: [paragraph(text)],
  header,
  type: 'tableCell',
});

const value = [
  { children: [{ text: 'Paged documents' }], level: 1, type: 'heading' },
  {
    children: [
      { text: 'Every Plate plugin renders natively on pages: ' },
      { bold: true, text: 'bold marks' },
      { text: ', ' },
      { highlight: true, text: 'highlighted words' },
      { text: ' and ' },
      { code: true, text: 'inline code' },
      {
        text: ' keep normal browser typography, selection, and editing with zero JS font mirrors. Read the ',
      },
      {
        children: [{ text: 'pagination guide' }],
        type: 'link',
        url: 'https://platejs.org/docs/pagination',
      },
      { text: '.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [
          {
            text: 'Switch between Pageless and Paged mode in the toolbar without unmounting the editor or losing your caret.',
          },
        ],
        type: 'paragraph',
      },
    ],
    icon: '💡',
    type: 'callout',
  },
  {
    checked: true,
    children: [{ text: 'Checkboxes stay clickable right beside their text' }],
    indent: 1,
    listId: 'pagination-tasks',
    listType: 'task',
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Indented lists align natively without overlapping markers' },
    ],
    indent: 2,
    listId: 'pagination-bullets',
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Blockquotes keep their border, padding, and normal selection.' },
    ],
    type: 'blockquote',
  },
  { children: [{ text: 'Tables' }], level: 2, type: 'heading' },
  paragraph(
    'Multi-line tables split row by row across page breaks while preserving borders, column widths, and native cell editing.'
  ),
  {
    children: [
      {
        children: [cell('Feature', true), cell('On pages', true)],
        type: 'tableRow',
      },
      ...[
        [
          'Marks and highlights',
          'Native browser rendering on every line with zero JS typography mirrors',
        ],
        [
          'Lists and checkboxes',
          'Exact CSS alignment and real pointer clicks beside each item',
        ],
        [
          'Callouts and quotes',
          'Normal padding, borders, and selection without vertical clipping',
        ],
        ['Comments', 'Anchored to their text ranges across page boundaries'],
        [
          'Drag handles',
          'Positioned beside each block with zero gutter stretching',
        ],
        [
          'Pageless <-> Paged',
          'Zero-remount view toggle preserving host identity, focus, and caret',
        ],
        [
          'Paper presets',
          'Letter and A4 persisted in shared undoable document state',
        ],
        [
          'Margins',
          'Applied through CSS custom properties without rewriting block styles',
        ],
        [
          'Table splitting',
          'React-owned spacer rows move overflowing rows onto the next page',
        ],
        [
          'Page 2 top border',
          'Restored cleanly on the first row after every table page break',
        ],
        [
          'Row edits & undo',
          'Inserting or deleting rows across a split reflows without orphan rows',
        ],
        [
          'Clipboard copy',
          'Strips internal spacer rows and emits zero pagination styles',
        ],
        [
          'Print layout',
          'Screen-only page gaps collapse automatically under @media print',
        ],
        [
          'Strict CSP',
          'Constructed adoptedStyleSheet rules inject zero inline style tags',
        ],
      ].map((row) => ({
        children: row.map((text) => cell(text)),
        type: 'tableRow',
      })),
    ],
    type: 'table',
  },
  ...Array.from({ length: 14 }, (_, index) =>
    paragraph(
      `Section ${index + 1}. Pages fill from top to bottom in native browser flow. When a block reaches the bottom margin it moves cleanly to the next page while preserving native selection, arrows, and undo.`
    )
  ),
];

const commentText = 'highlighted words';

const paginationBasePlugins = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...ListKit,
  ...CalloutKit,
  ...TableKit,
  ...DndKit,
  ...LinkKit,
  ...DiscussionKit,
];

const paginationFixture = createEditor({
  initialValue: value,
  plugins: [...paginationBasePlugins, CommentsPlugin],
  userId: 'ada',
});
const paginationValue = paginationFixture.read.value();

const pagedAnchor = encodeCommentAnchor(paginationFixture, {
  anchor: { offset: 0, path: [1, 3] },
  focus: { offset: commentText.length, path: [1, 3] },
});
if (!pagedAnchor) {
  throw new Error('Failed to encode pagination demo anchor');
}

const initialComments: SavedComments = {
  anchors: {
    'paged-comment': pagedAnchor,
  },
  threads: [
    {
      createdAt: '2026-10-06T12:00:00.000Z',
      excerpt: commentText,
      id: 'paged-comment',
      messages: [
        {
          body: createCommentValue('Comments keep their anchor on pages.'),
          createdAt: '2026-10-06T12:00:00.000Z',
          id: 'paged-comment-message',
          userId: 'ada',
        },
      ],
      resolution: null,
      target: { type: 'range' },
      userId: 'ada',
    },
  ],
};

function PaginationToolbar() {
  const editor = useEditor();
  const layout = usePageLayout();
  const paged = layout !== null;
  const preset = layout?.settings.preset ?? 'letter';

  return (
    <div className="flex items-center gap-4 border-b bg-background px-4 py-2 text-sm">
      <button
        className="rounded-md border px-2.5 py-1 font-medium hover:bg-muted"
        data-editor-keep-selection-visible=""
        data-testid="pagination-toggle"
        onClick={() => editor.plugin(PaginationPlugin).api.toggle()}
        onMouseDown={(event) => event.preventDefault()}
        type="button"
      >
        {paged ? 'Switch to Pageless' : 'Switch to Paged'}
      </button>
      {paged && (
        <label className="flex items-center gap-2">
          <span>Paper</span>
          <select
            aria-label="Paper preset"
            className="rounded-md border bg-background px-2 py-1"
            onChange={(event) =>
              editor.plugin(PaginationPlugin).api.setPage({
                margins: layout.settings.margins,
                preset: event.target.value as PagePreset,
              })
            }
            value={preset}
          >
            <option value="letter">Letter</option>
            <option value="a4">A4</option>
          </select>
        </label>
      )}
      <output data-testid="pagination-page-count">
        {paged ? `${layout.pageCount} pages` : 'Pageless'}
      </output>
    </div>
  );
}

export default function PaginationDemo() {
  const editor = useCreateEditor({
    initialValue: paginationValue,
    plugins: [
      ...paginationBasePlugins,
      CommentsPlugin.configure({
        initialState: {
          initialComments,
        },
      }),
      PaginationPlugin.configure({
        initialState: {
          enabled: true,
          page: { margins: 72, preset: 'letter' },
          pageGap: 24,
        },
        slots: {
          wrapContent: (props) => (
            <PaginationContent
              {...props}
              renderFooter={({ page, pageCount }) => (
                <div className="flex h-full items-center justify-end px-12 text-xs text-muted-foreground">
                  Page {page.index + 1} of {pageCount}
                </div>
              )}
              renderPage={() => (
                <div className="h-full w-full rounded-sm bg-background shadow-sm ring-1 ring-border" />
              )}
            />
          ),
        },
      }),
    ],
    userId: 'ada',
  });

  return (
    <div className="flex h-[720px] flex-col bg-muted/40">
      <UserDirectoryProvider initialUsers={PAGINATION_USERS}>
        <EditorRoot editor={editor}>
          <PaginationToolbar />
          <EditorContainer className="py-6">
            <Editor aria-label="Paged document" />
          </EditorContainer>
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}
