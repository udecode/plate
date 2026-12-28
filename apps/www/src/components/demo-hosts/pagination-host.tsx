'use client';

import { cn } from 'cn';
import { FileTextIcon, MoreHorizontalIcon, PrinterIcon } from 'lucide-react';
import { createEditor, valueGet, provide, slotFacet } from 'platejs';
import { CommentsPlugin } from 'platejs/comments/react';
import type { PagePreset } from 'platejs/pagination';
import { paginationSetPage } from 'platejs/pagination';
import {
  PaginationContent,
  PaginationPlugin,
  usePageLayout,
  paginationToggle,
} from 'platejs/pagination/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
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
import {
  PAGE_COUNT_PILL_CLASS,
  PageChromePanel,
  PageLayoutModeToggle,
  PageZoomSelect,
  type PaginationZoomSetting,
  PaperPresetSelect,
  resolvePageZoomStyles,
} from '@/registry/examples/pagination-demo';
import {
  createProposalComments,
  proposalUsers,
  proposalValue,
} from '@/registry/examples/values/pagination-value';
import { observeResize } from '@/registry/lib/resize-observer';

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
const initialValue = valueGet(proposal);
const initialComments = createProposalComments(proposal);

function ProposalWorkspace({ switcher }: { switcher: React.ReactNode }) {
  const editor = useEditor();
  const layout = usePageLayout();
  const paged = layout !== null;
  const [zoomSetting, setZoomSetting] =
    React.useState<PaginationZoomSetting>('fit');
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [size, setSize] = React.useState({ height: 0, width: 0 });
  const pageWidth =
    layout?.pages.reduce((max, item) => Math.max(max, item.width), 0) ||
    (layout?.settings.preset === 'a4' ? 794 : 816);
  const {
    contentStyle,
    fitZoom,
    sizerStyle,
    zoom: effectiveZoom,
  } = resolvePageZoomStyles({
    canvasWidth: size.width,
    contentHeight: size.height,
    isPaged: paged,
    pageWidth,
    zoomSetting,
  });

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
    const targets = content ? [canvas, content] : [canvas];
    const stopResize = observeResize(targets, update);
    update();
    return stopResize;
  }, [layout?.pageCount]);

  const setPreset = (preset: PagePreset) => {
    if (!layout) return;
    paginationSetPage(editor, {
      margins: layout.settings.margins,
      preset,
    });
  };

  const preset = layout?.settings.preset ?? 'letter';

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b bg-background px-3 py-2 print:hidden">
        {switcher}
        {paged && (
          <output
            className={cn(PAGE_COUNT_PILL_CLASS, 'ms-auto sm:ms-0')}
            data-testid="pagination-page-count"
          >
            <FileTextIcon />
            {`${layout.pageCount} pages`}
          </output>
        )}
        <div aria-hidden="true" className="-my-0.75 h-0 basis-full sm:hidden" />
        {paged && (
          <>
            <div className="hidden sm:block">
              <PaperPresetSelect value={preset} onChange={setPreset} />
            </div>
            <PageZoomSelect
              className="gap-1 px-2 text-xs tabular-nums sm:gap-1.5 sm:px-2.5"
              fitZoom={fitZoom}
              value={zoomSetting}
              onChange={setZoomSetting}
            />
          </>
        )}

        <div className="flex flex-1 items-center gap-1.5 sm:ms-auto sm:flex-none">
          <Button
            className="hidden text-xs sm:inline-flex"
            size="sm"
            variant="outline"
            onClick={() => window.print()}
            onMouseDown={(e) => e.preventDefault()}
          >
            <PrinterIcon /> Print
          </Button>
          <div className="sm:hidden">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  aria-label="Page options"
                  size="icon-sm"
                  variant="outline"
                >
                  <MoreHorizontalIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                {paged && (
                  <>
                    <DropdownMenuLabel>Paper size</DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                      value={preset}
                      onValueChange={(next) => {
                        if (next === 'a4' || next === 'letter') {
                          setPreset(next);
                        }
                      }}
                    >
                      <DropdownMenuRadioItem value="letter">
                        Letter
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="a4">
                        A4
                      </DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuItem onSelect={() => window.print()}>
                  <PrinterIcon />
                  Print
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <PageLayoutModeToggle
            paged={paged}
            testId="pagination-toggle"
            onSelectPaged={() => paginationToggle(editor)}
          />
        </div>
      </div>
      <PageRuler scrollContainerRef={canvasRef} zoom={effectiveZoom} />
      <EditorContainer
        className={
          paged
            ? 'min-h-0 flex-1 overflow-x-auto bg-muted/50 dark:bg-muted/20 print:overflow-visible! print:bg-transparent!'
            : 'min-h-0 flex-1 overflow-x-auto bg-background print:overflow-visible!'
        }
        ref={canvasRef}
      >
        <div className="py-6 print:py-0">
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
      }),
      provide(slotFacet, {
        component: createPaginationWrap,
        name: 'wrapContent',
        pluginKey: PaginationPlugin.key,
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
      className="flex h-8 shrink-0 items-center gap-0.5 rounded-md border bg-muted/50 p-0.5"
      role="tablist"
    >
      {TABS.map((tab) => {
        const active = activeTab === tab.id;

        return (
          <Button
            key={tab.id}
            aria-selected={active}
            className={cn(
              'h-full rounded-sm px-2.5 text-xs shadow-none',
              active
                ? 'bg-background font-medium text-foreground shadow-xs hover:bg-background'
                : 'text-muted-foreground hover:text-foreground'
            )}
            role="tab"
            size="xs"
            type="button"
            variant="ghost"
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </Button>
        );
      })}
    </div>
  );

  return (
    <div
      className="flex h-[760px] max-h-full w-full min-w-0 flex-col bg-background print:block! print:h-auto! print:max-h-none! print:overflow-visible!"
      data-slot="pagination-demo"
    >
      {activeTab === 'chrome' ? (
        <div
          className="flex min-h-0 w-full min-w-0 flex-1 flex-col print:block! print:h-auto! print:overflow-visible!"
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
