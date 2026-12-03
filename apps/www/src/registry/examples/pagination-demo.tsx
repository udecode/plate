'use client';

import { FileTextIcon, PrinterIcon, ScrollTextIcon } from 'lucide-react';
import { createEditor } from 'platejs';
import { CommentsPlugin } from 'platejs/comments/react';
import type { PagePreset } from 'platejs/pagination';
import {
  PaginationContent,
  PaginationPlugin,
  usePageLayout,
} from 'platejs/pagination/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { CalloutKit } from '@/registry/components/editor/callout';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import { DndKit } from '@/registry/components/editor/dnd';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';
import { TableKit } from '@/registry/components/editor/table';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import {
  createProposalComments,
  proposalUsers,
  proposalValue,
} from '@/registry/examples/values/pagination-value';

const ProposalKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...ListKit,
  ...CalloutKit,
  ...TableKit,
  ...DndKit,
  ...LinkKit,
  ...DiscussionKit,
];

// Comment anchors resolve against node ids, so the editor must open the exact
// value the anchors were encoded on.
const proposal = createEditor({
  initialValue: proposalValue,
  plugins: [...ProposalKit, CommentsPlugin],
  userId: 'jordan',
});
const initialValue = proposal.read.value();
const initialComments = createProposalComments(proposal);

const pill =
  'inline-flex h-7 items-center gap-1.5 rounded-full border bg-background px-2.5 text-xs font-medium text-muted-foreground tabular-nums [&>svg]:size-3.5';

function ProposalToolbar() {
  const editor = useEditor();
  const layout = usePageLayout();
  const paged = layout !== null;

  return (
    <div className="flex items-center gap-2 border-b bg-background px-3 py-2 print:hidden">
      <output className={pill} data-testid="pagination-page-count">
        {paged ? <FileTextIcon /> : <ScrollTextIcon />}
        {paged ? `${layout.pageCount} pages` : 'Pageless'}
      </output>
      {paged && (
        <NativeSelect
          aria-label="Paper preset"
          className="w-28"
          size="sm"
          value={layout.settings.preset}
          onChange={(e) =>
            editor.plugin(PaginationPlugin).api.setPage({
              margins: layout.settings.margins,
              preset: e.target.value as PagePreset,
            })
          }
        >
          <NativeSelectOption value="letter">Letter</NativeSelectOption>
          <NativeSelectOption value="a4">A4</NativeSelectOption>
        </NativeSelect>
      )}

      <div className="ms-auto flex items-center gap-1.5">
        <Button
          className="text-muted-foreground"
          size="sm"
          variant="ghost"
          onClick={() => window.print()}
          onMouseDown={(e) => e.preventDefault()}
        >
          <PrinterIcon />
          Print
        </Button>
        <Button
          className="rounded-full px-3.5"
          data-editor-keep-selection-visible=""
          data-testid="pagination-toggle"
          size="sm"
          onClick={() => editor.plugin(PaginationPlugin).api.toggle()}
          onMouseDown={(e) => e.preventDefault()}
        >
          {paged ? <ScrollTextIcon /> : <FileTextIcon />}
          {paged ? 'Switch to Pageless' : 'Switch to Paged'}
        </Button>
      </div>
    </div>
  );
}

function ProposalSurface() {
  const paged = usePageLayout() !== null;

  return (
    <EditorContainer
      className={
        paged
          ? 'overflow-x-auto bg-muted/50 py-6 dark:bg-muted/20'
          : 'overflow-x-auto bg-background py-6'
      }
    >
      <Editor aria-label="Paged document" className="[&_h1]:mt-0" />
    </EditorContainer>
  );
}

export default function PaginationDemo() {
  const editor = useCreateEditor({
    initialValue,
    plugins: [
      ...ProposalKit,
      CommentsPlugin.configure({ initialState: { initialComments } }),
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
                <div className="flex h-full items-start justify-between px-18 pt-7 text-[11px] text-muted-foreground tabular-nums">
                  <span>Alder & Finch Advisory</span>
                  <span>
                    Page {page.index + 1} of {pageCount}
                  </span>
                </div>
              )}
              renderHeader={() => (
                <div className="flex h-full items-end justify-between px-18 pb-7 text-[10px] font-medium tracking-[0.14em] text-muted-foreground/80 uppercase">
                  <span>Meridian · Q4 Platform Renewal</span>
                  <span>Confidential draft</span>
                </div>
              )}
              renderPage={() => (
                <div className="h-full w-full rounded-[3px] bg-background shadow-sm ring-1 ring-border/80 dark:bg-card dark:shadow-md dark:shadow-black/30 dark:ring-border" />
              )}
            />
          ),
        },
      }),
    ],
    userId: 'jordan',
  });

  return (
    <div
      className="flex h-[720px] flex-col bg-background"
      data-slot="pagination-demo"
    >
      <UserDirectoryProvider initialUsers={proposalUsers}>
        <EditorRoot editor={editor}>
          <ProposalToolbar />
          <ProposalSurface />
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}
