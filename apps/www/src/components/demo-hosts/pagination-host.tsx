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
import { PageRuler } from '@/registry/components/editor/page-ruler';
import { TableKit } from '@/registry/components/editor/table';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import { PageChromePanel } from '@/registry/examples/pagination-demo';
import {
  createProposalComments,
  proposalUsers,
  proposalValue,
} from '@/registry/examples/values/pagination-value';

type PaginationTab = 'chrome' | 'pages';

const TABS: ReadonlyArray<{ id: PaginationTab; label: string }> = [
  { id: 'pages', label: 'Multi-Page Editor' },
  { id: 'chrome', label: 'Paged Contract' },
];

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
  'inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border bg-background px-2.5 text-xs font-medium text-muted-foreground tabular-nums [&>svg]:size-3.5';

const ZOOM_OPTIONS = [0.5, 0.75, 0.9, 1, 1.25, 1.5, 2] as const;

function resolveZoomStyles(
  canvasWidth: number,
  contentHeight: number,
  isPaged: boolean,
  pageWidth: number,
  rawZoom: number
) {
  const userZoom = Number.isFinite(rawZoom)
    ? Math.min(2, Math.max(0.5, rawZoom))
    : 1;
  const width = pageWidth > 0 ? pageWidth : 816;
  const fitZoom =
    isPaged && canvasWidth > 0 && canvasWidth < width + 16
      ? Math.min(1, Math.max(0.2, (canvasWidth - 16) / width))
      : 1;
  const zoom = Math.min(2, Math.max(0.2, fitZoom * userZoom));
  if (!isPaged || Math.abs(zoom - 1) <= 1e-4) {
    return { unscaledWidth: width, zoom: 1 };
  }
  const minWidth = fitZoom < 1 ? width + Math.floor(16 / zoom) : width + 64;
  const unscaledWidth =
    canvasWidth > 0
      ? Math.max(
          userZoom <= 1 ? width : minWidth,
          Math.floor((canvasWidth - (userZoom <= 1 ? 0.5 : 0)) / zoom)
        )
      : width;
  const rawScaled = unscaledWidth * zoom;
  const scaledWidth =
    canvasWidth > 0 && userZoom <= 1 && rawScaled <= canvasWidth + 1
      ? Math.min(canvasWidth, Math.floor(rawScaled))
      : Math.ceil(rawScaled);
  return {
    contentStyle: {
      left: 0,
      position: 'absolute' as const,
      top: 0,
      transform: `scale(${zoom})`,
      transformOrigin: 'top left',
      width: `${unscaledWidth}px`,
    },
    sizerStyle: {
      height:
        contentHeight > 0 ? `${Math.ceil(contentHeight * zoom)}px` : undefined,
      width: `max(100%, ${scaledWidth}px)`,
    },
    unscaledWidth,
    zoom,
  };
}

function ProposalWorkspace({ switcher }: { switcher: React.ReactNode }) {
  const editor = useEditor();
  const layout = usePageLayout();
  const paged = layout !== null;
  const pagination = editor.plugin(PaginationPlugin).api;
  const [zoom, setZoom] = React.useState(1);
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [size, setSize] = React.useState({ height: 0, width: 0 });
  const pageWidth =
    layout?.pages.reduce((max, item) => Math.max(max, item.width), 0) ||
    (layout?.settings.preset === 'a4' ? 794 : 816);
  const {
    contentStyle,
    sizerStyle,
    unscaledWidth,
    zoom: effectiveZoom,
  } = resolveZoomStyles(size.width, size.height, paged, pageWidth, zoom);

  React.useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const content = contentRef.current;
    if (!canvas) return undefined;
    const update = () => {
      const next = {
        height: content?.offsetHeight ?? 0,
        width: canvas.clientWidth,
      };
      setSize((prev) =>
        prev.width === next.width && prev.height === next.height ? prev : next
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(canvas);
    if (content) observer.observe(content);
    update();
    return () => observer.disconnect();
  }, [layout?.pageCount, unscaledWidth]);

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b bg-background px-3 py-2 print:hidden">
        {switcher}
        <output className={pill} data-testid="pagination-page-count">
          {paged ? <FileTextIcon /> : <ScrollTextIcon />}
          {paged ? `${layout.pageCount} pages` : 'Pageless'}
        </output>
        {paged && (
          <>
            <NativeSelect
              aria-label="Paper preset"
              className="w-24"
              size="sm"
              value={layout.settings.preset}
              onChange={(e) =>
                pagination.setPage({
                  margins: layout.settings.margins,
                  preset: e.target.value as PagePreset,
                })
              }
            >
              <NativeSelectOption value="letter">Letter</NativeSelectOption>
              <NativeSelectOption value="a4">A4</NativeSelectOption>
            </NativeSelect>
            <NativeSelect
              aria-label="Zoom"
              className="w-22"
              size="sm"
              value={String(zoom)}
              onChange={(e) => setZoom(Number(e.target.value))}
            >
              {ZOOM_OPTIONS.map((option) => (
                <NativeSelectOption key={option} value={String(option)}>
                  {`${Math.round(option * 100)}%`}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </>
        )}
        <div className="flex flex-wrap items-center gap-1.5 sm:ms-auto">
          <Button
            className="text-muted-foreground"
            size="sm"
            variant="ghost"
            onClick={() => window.print()}
            onMouseDown={(e) => e.preventDefault()}
          >
            <PrinterIcon /> Print
          </Button>
          <Button
            className="rounded-full px-3.5"
            data-editor-keep-selection-visible=""
            data-testid="pagination-toggle"
            size="sm"
            onClick={() => pagination.toggle()}
            onMouseDown={(e) => e.preventDefault()}
          >
            {paged ? <ScrollTextIcon /> : <FileTextIcon />}
            {paged ? 'Switch to Pageless' : 'Switch to Paged'}
          </Button>
        </div>
      </div>
      <PageRuler scrollContainerRef={canvasRef} zoom={effectiveZoom} />
      <EditorContainer
        className={
          paged
            ? 'min-h-0 flex-1 overflow-x-auto bg-muted/50 py-6 dark:bg-muted/20'
            : 'min-h-0 flex-1 overflow-x-auto bg-background py-6'
        }
        ref={canvasRef}
      >
        <div
          className="relative print:static! print:h-auto! print:w-full!"
          style={sizerStyle}
        >
          <div
            className="print:static! print:w-full! print:transform-none!"
            data-page-zoom={String(effectiveZoom)}
            ref={contentRef}
            style={contentStyle}
          >
            <Editor aria-label="Paged document" className="[&_h1]:mt-0" />
          </div>
        </div>
      </EditorContainer>
    </>
  );
}

const createPaginationWrap = (
  props: React.ComponentProps<typeof PaginationContent>
) => (
  <PaginationContent
    {...props}
    renderFooter={({ page, pageCount }) => (
      <div className="flex h-full items-start justify-between px-18 pt-7 text-[11px] text-muted-foreground tabular-nums">
        <span>Alder &amp; Finch Advisory</span>
        <span>{`Page ${page.index + 1} of ${pageCount}`}</span>
      </div>
    )}
    renderHeader={() => (
      <div className="flex h-full items-end justify-between px-18 pb-7 text-[10px] font-medium tracking-[0.14em] text-muted-foreground/80 uppercase">
        <span>Meridian · Q4 Platform Renewal</span>
        <span>Confidential draft</span>
      </div>
    )}
    renderPage={() => (
      <div className="size-full rounded-[3px] bg-background shadow-sm ring-1 ring-border/80 dark:bg-card dark:shadow-md dark:shadow-black/30 dark:ring-border" />
    )}
  />
);

function PaginationPagesPanel({ switcher }: { switcher: React.ReactNode }) {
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
        slots: { wrapContent: createPaginationWrap },
      }),
    ],
    userId: 'jordan',
  });

  return (
    <UserDirectoryProvider initialUsers={proposalUsers}>
      <EditorRoot editor={editor}>
        <ProposalWorkspace switcher={switcher} />
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

export default function PaginationHost({
  defaultTab = 'pages',
}: {
  defaultTab?: PaginationTab;
} = {}) {
  const [activeTab, setActiveTab] = React.useState<PaginationTab>(defaultTab);

  const switcher = (
    <div
      aria-label="Pagination demos"
      className="flex flex-wrap items-center gap-0.5 rounded-full border bg-muted/40 p-0.5"
      role="tablist"
    >
      {TABS.map((tab) => (
        <Button
          key={tab.id}
          aria-selected={activeTab === tab.id}
          className="h-6 rounded-full px-2.5 text-xs"
          role="tab"
          size="xs"
          type="button"
          variant={activeTab === tab.id ? 'secondary' : 'ghost'}
          onClick={() => setActiveTab(tab.id)}
        >
          {tab.label}
        </Button>
      ))}
    </div>
  );

  return (
    <div
      className="flex h-[760px] max-h-full w-full min-w-0 flex-col bg-background print:h-auto!"
      data-slot="pagination-demo"
    >
      {activeTab === 'chrome' ? (
        <div
          className="flex min-h-0 w-full min-w-0 flex-1 flex-col print:h-auto!"
          data-slot="page-chrome-demo"
        >
          <PageChromePanel switcher={switcher} />
        </div>
      ) : (
        <PaginationPagesPanel switcher={switcher} />
      )}
    </div>
  );
}
