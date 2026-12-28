'use client';

import { cn } from 'cn';
import {
  ChevronDownIcon,
  DownloadIcon,
  FileTextIcon,
  MoreHorizontalIcon,
  PrinterIcon,
  RefreshCwIcon,
  ScrollTextIcon,
} from 'lucide-react';
import { provide, slotFacet } from 'platejs';
import { ImagePlugin } from 'platejs/media';
import {
  DEFAULT_WATERMARK_CONFIG,
  type PagePreset,
  paginationGetPage,
  paginationSetPage,
} from 'platejs/pagination';
import {
  PaginationPlugin,
  usePageLayout,
  paginationToggle,
} from 'platejs/pagination/react';
import {
  EditorRoot,
  IndentPlugin,
  useCreateEditor,
  useEditor,
  nodeView,
} from 'platejs/react';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { FieldKit } from '@/registry/components/editor/field';
import { FootnoteKit } from '@/registry/components/editor/footnote';
import { ImageElement } from '@/registry/components/editor/media-image';
import {
  PageChromeContent,
  PageChromeKit,
  PageChromeWorkspace,
  PageSetupPopover,
  usePageChrome,
} from '@/registry/components/editor/page-chrome';
import { refreshPageChrome } from '@/registry/components/editor/page-chrome-plugin';
import { PageRuler } from '@/registry/components/editor/page-ruler';
import { TableKit } from '@/registry/components/editor/table';
import { observeResize } from '@/registry/lib/resize-observer';

import { pageChromeValue } from './values/page-chrome-value';

export type PaginationZoomSetting = 'fit' | number;

export const PAGINATION_ZOOM_OPTIONS = [
  0.5, 0.75, 0.9, 1, 1.25, 1.5, 2,
] as const;

export const PAGE_COUNT_PILL_CLASS =
  'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border bg-background px-2.5 text-xs font-medium text-muted-foreground tabular-nums [&>svg]:size-3.5';

export function PageLayoutModeToggle({
  paged,
  testId,
  onSelectPaged,
}: {
  paged: boolean;
  testId?: string;
  onSelectPaged: (nextPaged: boolean) => void;
}) {
  return (
    <div
      aria-label="Page layout mode"
      className="ms-auto flex h-8 shrink-0 items-center gap-0.5 rounded-md border bg-muted/50 p-0.5 sm:ms-0"
      data-editor-keep-selection-visible=""
      data-testid={testId}
      role="group"
    >
      <Button
        aria-pressed={paged}
        className={cn(
          'h-full rounded-sm px-2 text-xs shadow-none sm:px-2.5',
          paged
            ? 'bg-background font-medium text-foreground shadow-xs hover:bg-background'
            : 'text-muted-foreground hover:text-foreground'
        )}
        size="xs"
        type="button"
        variant="ghost"
        onClick={() => {
          if (!paged) onSelectPaged(true);
        }}
        onMouseDown={(e) => e.preventDefault()}
      >
        <FileTextIcon />
        Paged
      </Button>
      <Button
        aria-pressed={!paged}
        className={cn(
          'h-full rounded-sm px-2 text-xs shadow-none sm:px-2.5',
          !paged
            ? 'bg-background font-medium text-foreground shadow-xs hover:bg-background'
            : 'text-muted-foreground hover:text-foreground'
        )}
        size="xs"
        type="button"
        variant="ghost"
        onClick={() => {
          if (paged) onSelectPaged(false);
        }}
        onMouseDown={(e) => e.preventDefault()}
      >
        <ScrollTextIcon />
        Pageless
      </Button>
    </div>
  );
}

export function resolvePageZoomStyles({
  canvasWidth,
  contentHeight,
  isPaged,
  pageWidth,
  zoomSetting,
}: {
  canvasWidth: number;
  contentHeight: number;
  isPaged: boolean;
  pageWidth: number;
  zoomSetting: PaginationZoomSetting;
}) {
  const width = pageWidth > 0 ? pageWidth : 816;
  const fitZoom =
    isPaged && canvasWidth > 0 && canvasWidth < width + 16
      ? Math.min(1, Math.max(0.2, (canvasWidth - 16) / width))
      : 1;
  const rawZoom = zoomSetting === 'fit' ? fitZoom : zoomSetting;
  const zoom = isPaged
    ? Math.min(2, Math.max(0.2, Number.isFinite(rawZoom) ? rawZoom : 1))
    : 1;

  if (!isPaged || Math.abs(zoom - 1) <= 1e-4) {
    return {
      fitZoom,
      isFitted: zoomSetting === 'fit' && fitZoom < 0.999,
      unscaledWidth: width,
      zoom: 1,
    };
  }

  const fitsViewport = zoomSetting === 'fit' || zoom <= fitZoom + 1e-4;
  const minWidth = fitsViewport ? width + Math.floor(16 / zoom) : width + 64;
  const unscaledWidth =
    canvasWidth > 0
      ? Math.max(
          fitsViewport ? width : minWidth,
          Math.floor((canvasWidth - (fitsViewport ? 0.5 : 0)) / zoom)
        )
      : width;
  const rawScaled = unscaledWidth * zoom;
  const scaledWidth =
    canvasWidth > 0 && fitsViewport && rawScaled <= canvasWidth + 1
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
    fitZoom,
    isFitted: zoomSetting === 'fit' && fitZoom < 0.999,
    sizerStyle: {
      height:
        contentHeight > 0 ? `${Math.ceil(contentHeight * zoom)}px` : undefined,
      width: `max(100%, ${scaledWidth}px)`,
    },
    unscaledWidth,
    zoom,
  };
}

export function formatZoomLabel(
  zoomSetting: PaginationZoomSetting,
  fitZoom: number
) {
  if (zoomSetting === 'fit') {
    const pct = Math.round(fitZoom * 100);
    return fitZoom < 0.999 ? `Fit (${pct}%)` : '100%';
  }
  return `${Math.round(zoomSetting * 100)}%`;
}

export function PaperPresetSelect({
  className,
  onChange,
  value,
}: {
  className?: string;
  onChange: (preset: PagePreset) => void;
  value: PagePreset;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next === 'a4' || next === 'letter') onChange(next);
      }}
    >
      <SelectTrigger
        aria-label="Paper preset"
        className={className ?? 'w-24 text-xs'}
        size="sm"
      >
        <SelectValue>{value === 'a4' ? 'A4' : 'Letter'}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="letter">Letter</SelectItem>
        <SelectItem value="a4">A4</SelectItem>
      </SelectContent>
    </Select>
  );
}

export function PageZoomSelect({
  className,
  fitZoom,
  onChange,
  value,
}: {
  className?: string;
  fitZoom: number;
  onChange: (zoom: PaginationZoomSetting) => void;
  value: PaginationZoomSetting;
}) {
  const fitPct = Math.round(fitZoom * 100);
  const label = formatZoomLabel(value, fitZoom);

  return (
    <Select
      value={String(value)}
      onValueChange={(next) => {
        if (next === 'fit') {
          onChange('fit');
          return;
        }
        const parsed = Number(next);
        if (Number.isFinite(parsed)) onChange(parsed);
      }}
    >
      <SelectTrigger
        aria-label="Zoom"
        className={className ?? 'gap-1.5 px-2.5 text-xs tabular-nums'}
        size="sm"
      >
        <SelectValue>{label}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="fit">
          {fitZoom < 0.999 ? `Fit (${fitPct}%)` : 'Fit to page'}
        </SelectItem>
        {PAGINATION_ZOOM_OPTIONS.map((option) => (
          <SelectItem key={option} value={String(option)}>
            {`${Math.round(option * 100)}%`}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ContractWorkspace({ switcher }: { switcher?: React.ReactNode }) {
  const editor = useEditor();
  const { setActive } = usePageChrome();
  const layout = usePageLayout();
  const paged = layout !== null;
  const page = () => paginationGetPage(editor);
  const [zoomSetting, setZoomSetting] =
    React.useState<PaginationZoomSetting>('fit');
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [size, setSize] = React.useState({ height: 0, width: 0 });

  const firstPageWidth =
    layout?.pages[0]?.width || (layout?.settings.preset === 'a4' ? 794 : 816);
  const maxPageWidth =
    layout?.pages.reduce((max, item) => Math.max(max, item.width), 0) ||
    firstPageWidth;
  const isManualZoom = zoomSetting !== 'fit';

  const {
    contentStyle,
    fitZoom,
    sizerStyle,
    zoom: effectiveZoom,
  } = resolvePageZoomStyles({
    canvasWidth: size.width,
    contentHeight: size.height,
    isPaged: paged,
    pageWidth: isManualZoom ? maxPageWidth : firstPageWidth,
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
    paginationSetPage(editor, { ...page(), preset });
  };

  const downloadWord = async () => {
    refreshPageChrome(editor, page());
    const { exportDocx } = await import('platejs/docx');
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

  const preset = layout?.settings.preset ?? 'letter';

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b bg-background px-3 py-2 print:hidden">
        {switcher ?? (
          <span className="min-w-0 truncate text-sm font-medium">
            Acme × Northwind MSA
          </span>
        )}
        {paged && (
          <output className={cn(PAGE_COUNT_PILL_CLASS, 'ms-auto sm:ms-0')}>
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
          <PageSetupPopover className="px-2.5 text-xs" variant="outline" />
          <div className="hidden sm:block">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button className="text-xs" size="sm" variant="outline">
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
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => refreshPageChrome(editor, page())}
                >
                  <RefreshCwIcon />
                  Refresh captions
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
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
              <DropdownMenuContent align="end" className="w-48">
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
                <DropdownMenuItem onSelect={() => void downloadWord()}>
                  <DownloadIcon />
                  Word document (.docx)
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => refreshPageChrome(editor, page())}
                >
                  <RefreshCwIcon />
                  Refresh captions
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <PageLayoutModeToggle
            paged={paged}
            onSelectPaged={() => {
              setActive(null);
              paginationToggle(editor);
            }}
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
            style={isManualZoom ? sizerStyle : undefined}
          >
            <div
              className="print:static! print:w-full! print:transform-none!"
              data-page-zoom={String(effectiveZoom)}
              ref={contentRef}
              style={isManualZoom ? contentStyle : undefined}
            >
              <Editor
                aria-label="Master services agreement"
                className="[&_h1]:mt-0"
              />
            </div>
          </div>
        </div>
      </EditorContainer>
    </>
  );
}

const PageChromeContentWithZoom = (
  props: React.ComponentProps<typeof PageChromeContent>
) => <PageChromeContent {...props} />;

export function PageChromePanel({ switcher }: { switcher?: React.ReactNode }) {
  const editor = useCreateEditor({
    initialValue: pageChromeValue,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      IndentPlugin,
      ...TableKit,
      ...FieldKit,
      ...FootnoteKit,
      ImagePlugin,
      nodeView({
        component: ImageElement,
        hydrate: 'eager',
        type: ImagePlugin.key,
      }),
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
      }),
      provide(slotFacet, {
        component: PageChromeContentWithZoom,
        name: 'wrapContent',
        pluginKey: PaginationPlugin.key,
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
        <ContractWorkspace switcher={switcher} />
      </PageChromeWorkspace>
    </EditorRoot>
  );
}

export default function PaginationDemo() {
  return (
    <div
      className="flex h-[760px] max-h-full w-full min-w-0 flex-col bg-background print:block! print:h-auto! print:max-h-none! print:overflow-visible!"
      data-slot="pagination-demo"
    >
      <PageChromePanel />
    </div>
  );
}
