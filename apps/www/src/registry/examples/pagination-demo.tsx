'use client';

import {
  ChevronDownIcon,
  DownloadIcon,
  FileTextIcon,
  PrinterIcon,
  RefreshCwIcon,
  ScrollTextIcon,
} from 'lucide-react';
import { DEFAULT_WATERMARK_CONFIG } from 'platejs/page-chrome';
import { PaginationPlugin, usePageLayout } from 'platejs/pagination/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { FieldKit } from '@/registry/components/editor/field';
import { FootnoteKit } from '@/registry/components/editor/footnote';
import {
  PageChromeContent,
  PageChromeKit,
  PageChromeWorkspace,
  PageSetupPopover,
  usePageChrome,
} from '@/registry/components/editor/page-chrome';
import { refreshPageChrome } from '@/registry/components/editor/page-chrome-plugin';
import { TableKit } from '@/registry/components/editor/table';

import { pageChromeValue } from './values/page-chrome-value';

function ContractToolbar({ switcher }: { switcher?: React.ReactNode }) {
  const editor = useEditor();
  const { setActive } = usePageChrome();
  const layout = usePageLayout();
  const paged = layout !== null;
  const page = () => editor.plugin(PaginationPlugin).api.getPage();

  const downloadWord = async () => {
    refreshPageChrome(editor, page());
    const { exportDocx } = await import('platejs/docx/export');
    const result = await exportDocx(editor, {
      lossPolicy: 'allow',
      projection: 'accepted',
    });
    if (!result.ok) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(result.blob);
    link.download = 'acme-northwind-msa.docx';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b bg-background px-3 py-2 print:hidden">
      {switcher ?? (
        <span className="min-w-0 truncate text-sm font-medium">
          Acme × Northwind MSA
        </span>
      )}
      <output className="hidden shrink-0 rounded-full border px-2 py-0.5 text-xs text-muted-foreground tabular-nums sm:inline">
        {paged ? `${layout.pageCount} pages` : 'Pageless'}
      </output>
      <div className="flex flex-wrap items-center gap-1 sm:ms-auto">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setActive(null);
            editor.plugin(PaginationPlugin).api.toggle();
          }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {paged ? <ScrollTextIcon /> : <FileTextIcon />}
          {paged ? 'Pageless' : 'Paged'}
        </Button>
        <PageSetupPopover />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => refreshPageChrome(editor, page())}
        >
          <RefreshCwIcon />
          Refresh captions
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline">
              <PrinterIcon />
              Print / Export
              <ChevronDownIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => window.print()}>
              <PrinterIcon />
              Print
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void downloadWord()}>
              <DownloadIcon />
              Word document (.docx)
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

export function PageChromePanel({ switcher }: { switcher?: React.ReactNode }) {
  const editor = useCreateEditor({
    initialValue: pageChromeValue,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...TableKit,
      ...FieldKit,
      ...FootnoteKit,
      ...PageChromeKit,
      PaginationPlugin.configure({
        initialState: {
          enabled: true,
          page: {
            footerRoots: { default: 'footer:default' },
            headerRoots: { default: 'header:default' },
            margins: 72,
            preset: 'letter',
          },
          pageGap: 24,
        },
        slots: { wrapContent: PageChromeContent },
      }),
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <PageChromeWorkspace
        initialChrome={{
          watermark: {
            ...DEFAULT_WATERMARK_CONFIG,
            enabled: true,
            text: 'CONFIDENTIAL DRAFT',
          },
        }}
      >
        <ContractToolbar switcher={switcher} />
        <EditorContainer className="min-h-0 flex-1 overflow-x-auto bg-muted/50 py-6 dark:bg-muted/20">
          <Editor
            aria-label="Master services agreement"
            className="[&_h1]:mt-0"
          />
        </EditorContainer>
      </PageChromeWorkspace>
    </EditorRoot>
  );
}

export default function PaginationDemo() {
  return (
    <div
      className="flex h-[760px] max-h-full w-full min-w-0 flex-col bg-background print:h-auto!"
      data-slot="pagination-demo"
    >
      <PageChromePanel />
    </div>
  );
}
