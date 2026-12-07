'use client';

import {
  ChevronDownIcon,
  DownloadIcon,
  FileTextIcon,
  PrinterIcon,
  RefreshCwIcon,
  ScrollTextIcon,
} from 'lucide-react';
import type { Descendant } from 'platejs';
import { PaginationPlugin, usePageLayout } from 'platejs/pagination/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';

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
import {
  PageChromeContent,
  PageChromeKit,
  PageChromeWorkspace,
  PageSetupPopover,
  usePageChrome,
} from '@/registry/components/editor/page-chrome';
import { refreshPageChrome } from '@/registry/components/editor/page-chrome-plugin';
import { TableKit } from '@/registry/components/editor/table';
import { DEFAULT_WATERMARK_CONFIG } from '@/registry/lib/page-chrome-engine';

const text = (value: string, marks: Record<string, boolean> = {}) => ({
  ...marks,
  text: value,
});
const p = (...children: Descendant[]) => ({ children, type: 'paragraph' });
const h = (value: string, props: object = {}) => ({
  children: [text(value)],
  level: 2,
  type: 'heading',
  ...props,
});
const ref = (targetId: string) => ({
  children: [text('')],
  targetId,
  type: 'crossRef',
});
const field = (instruction: 'NUMPAGES' | 'PAGE', value: string) => ({
  children: [text('')],
  fieldId: `f_${instruction.toLowerCase()}`,
  kind: 'text',
  label: instruction,
  role: 'word',
  type: 'field',
  value,
  wordInstruction: instruction,
});
const caption = (captionKind: string, bookmark: string, value: string) => ({
  bookmark,
  captionKind,
  children: [text(value)],
  type: 'inlineCaption',
});
const table = (rows: string[][]) => ({
  children: rows.map((cells, index) => ({
    children: cells.map((cell) => ({
      children: [p(text(cell))],
      header: index === 0,
      type: 'tableCell',
    })),
    type: 'tableRow',
  })),
  type: 'table',
});
const clause = (lead: string, body: string) =>
  p(text(`${lead} `, { bold: true }), text(body));

const initialValue = {
  children: [
    h('Cloud Infrastructure Master Services Agreement', { level: 1 }),
    p(text('Acme Infrastructure × Northwind Logistics · Rev. 4')),
    { captionKind: 'all', children: [text('')], type: 'tableOfCaptions' },
    h('1. Platform architecture', { bookmark: 'sec_arch', keepWithNext: true }),
    p(
      text(
        'Acme runs Northwind in two active regions. Traffic fails over as in '
      ),
      ref('fig_failover'),
      text(', and every outage is credited under '),
      ref('tbl_sla'),
      text('.')
    ),
    {
      children: [
        p(text('eu-central-1 (primary) ⇄ eu-west-1 (warm standby)')),
        p(text('Health checks every 10 s · DNS failover under 60 s')),
      ],
      keepWithNext: true,
      type: 'blockquote',
    },
    caption('figure', 'fig_failover', 'Multi-region failover topology'),
    clause(
      '1.1 Data residency.',
      'Customer data stays inside the European Economic Area. Backups are encrypted with customer-managed keys and retained for 35 days.'
    ),
    clause(
      '1.2 Change windows.',
      'Planned maintenance runs Sundays 02:00 to 05:00 CET with 7 days of written notice. Emergency patches follow the incident process in Section 2.'
    ),
    h('2. Service levels and credits', {
      bookmark: 'sec_sla',
      keepWithNext: true,
    }),
    table([
      ['Monthly availability', 'Service credit', 'P1 response'],
      ['99.95% or higher', 'None', '15 minutes'],
      ['99.90% to 99.95%', '10% of monthly fee', '15 minutes'],
      ['99.50% to 99.90%', '25% of monthly fee', '30 minutes'],
      ['Below 99.50%', '50% of monthly fee + exit right', '30 minutes'],
    ]),
    caption('table', 'tbl_sla', 'SLA service-level credits'),
    clause(
      '2.1 Exclusions.',
      'Credits do not apply to outages caused by Customer configuration, force majeure, or scheduled maintenance announced under Section 1.2.'
    ),
    clause(
      '2.2 Claims.',
      'Customer files credit claims within 30 days. Acme answers within 10 business days with the measured availability and the credit applied.'
    ),
    {
      breakType: 'nextPage',
      children: [text('')],
      lineNumbers: { enabled: true, restart: 'newPage', start: 1, step: 1 },
      orientation: 'landscape',
      type: 'sectionBreak',
    },
    h('Appendix A. Regional capacity schedule', { bookmark: 'app_capacity' }),
    table([
      ['Region', 'vCPU', 'Memory (GiB)', 'Storage (TiB)', 'Committed until'],
      ['eu-central-1', '1,536', '6,144', '420', 'Dec 31, 2028'],
      ['eu-west-1', '768', '3,072', '420', 'Dec 31, 2028'],
    ]),
    clause(
      'A.1 Burst capacity.',
      'Acme reserves 20% burst headroom per region. Bursts beyond 20% for more than 72 hours convert to committed capacity.'
    ),
  ],
  roots: {
    'footer:default': [
      p(
        text('MSA-2026-114 · Page '),
        field('PAGE', '1'),
        text(' of '),
        field('NUMPAGES', '3')
      ),
    ],
    'header:default': [
      p(text('CONFIDENTIAL — ACME INFRASTRUCTURE', { bold: true })),
    ],
  },
};

function DocumentToolbar() {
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
      <span className="min-w-0 truncate text-sm font-medium">
        Acme × Northwind MSA
      </span>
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

export default function PageChromeDemo() {
  const editor = useCreateEditor({
    initialValue,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...TableKit,
      ...FieldKit,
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
    <div
      className="flex h-[760px] max-h-full w-full min-w-0 flex-col bg-background print:h-auto!"
      data-slot="page-chrome-demo"
    >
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
          <DocumentToolbar />
          <EditorContainer className="overflow-x-auto bg-muted/50 py-6 dark:bg-muted/20">
            <Editor
              aria-label="Master services agreement"
              className="[&_h1]:mt-0"
            />
          </EditorContainer>
        </PageChromeWorkspace>
      </EditorRoot>
    </div>
  );
}
