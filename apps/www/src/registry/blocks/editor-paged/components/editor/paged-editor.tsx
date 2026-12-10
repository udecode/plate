'use client';

import { cn } from 'cn';
import {
  BaselineIcon,
  BoldIcon,
  ChevronDownIcon,
  DownloadIcon,
  FileTextIcon,
  ItalicIcon,
  PaintBucketIcon,
  PrinterIcon,
  ScrollTextIcon,
  SlidersHorizontalIcon,
  StrikethroughIcon,
  UnderlineIcon,
} from 'lucide-react';
import { type EditorDocumentValue, TrailingBlockPlugin } from 'platejs';
import type { PagePreset } from 'platejs/pagination';
import { PaginationPlugin, usePageLayout } from 'platejs/pagination/react';
import {
  BoldPlugin,
  EditorRoot,
  FontBackgroundColorPlugin,
  FontColorPlugin,
  ItalicPlugin,
  StrikethroughPlugin,
  UnderlinePlugin,
  useCreateEditor,
  useEditor,
  useGlobalHistoryShortcuts,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { AlignKit } from '@/registry/components/editor/align';
import { AlignToolbarButton } from '@/registry/components/editor/align-toolbar-button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BookmarkToolbarButton } from '@/registry/components/editor/bookmark-toolbar-button';
import { CapitalizationToolbarButton } from '@/registry/components/editor/capitalization-toolbar-button';
import { ClearFormattingToolbarButton } from '@/registry/components/editor/clear-formatting-toolbar-button';
import { DOCX_EXPORT_STYLES } from '@/registry/components/editor/docx-export';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { ExitBreakKit } from '@/registry/components/editor/exit-break';
import { FieldKit } from '@/registry/components/editor/field';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import { FontKit } from '@/registry/components/editor/font';
import {
  DEFAULT_BACKGROUND_COLORS,
  DEFAULT_COLORS,
  FontColorToolbarButton,
} from '@/registry/components/editor/font-color-toolbar-button';
import { FontSizeToolbarButton } from '@/registry/components/editor/font-size-toolbar-button';
import { FormattingKit } from '@/registry/components/editor/formatting';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { LineHeightKit } from '@/registry/components/editor/line-height';
import { LineHeightToolbarButton } from '@/registry/components/editor/line-height-toolbar-button';
import { LinkKit } from '@/registry/components/editor/link';
import { LinkToolbarButton } from '@/registry/components/editor/link-toolbar-button';
import { ListKit } from '@/registry/components/editor/list';
import {
  BulletedListToolbarButton,
  NumberedListToolbarButton,
} from '@/registry/components/editor/list-toolbar-button';
import { MarkToolbarButton } from '@/registry/components/editor/mark-toolbar-button';
import {
  ensureStoryRoots,
  PageChromeContent,
  PageChromeKit,
  PageChromeWorkspace,
  PageNumbersDialog,
  usePageChrome,
} from '@/registry/components/editor/page-chrome';
import { refreshPageChrome } from '@/registry/components/editor/page-chrome-plugin';
import { PageRuler } from '@/registry/components/editor/page-ruler';
import {
  normalizePageMargins,
  type PageSetupApplyPayload,
  PageSetupDialog,
} from '@/registry/components/editor/page-setup-dialog';
import { TableKit } from '@/registry/components/editor/table';
import { TableToolbarButton } from '@/registry/components/editor/table-toolbar-button';
import { TocKit } from '@/registry/components/editor/toc';
import { ToolbarGroup } from '@/registry/components/editor/toolbar';
import { TooltipProvider } from '@/registry/components/editor/tooltip';
import { TurnIntoToolbarButton } from '@/registry/components/editor/turn-into-toolbar-button';

import { pagedEditorValue } from './paged-editor-value';

const ZOOM_OPTIONS = [0.5, 0.75, 0.9, 1, 1.25, 1.5, 2] as const;
const PageColorContext = React.createContext<string | null>(null);

function PagedEditorChromeContent(
  props: React.ComponentProps<typeof PageChromeContent>
) {
  const pageColor = React.useContext(PageColorContext);

  return <PageChromeContent {...props} pageColor={pageColor} />;
}

const PagedEditorKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...FontKit,
  ...FormattingKit,
  ...AlignKit,
  ...LineHeightKit,
  ...ListKit,
  ...LinkKit,
  ...TableKit,
  ...TocKit,
  ...FieldKit,
  ...PageChromeKit,
  ...ExitBreakKit,
  TrailingBlockPlugin,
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
    slots: { wrapContent: PagedEditorChromeContent },
  }),
] as const;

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

function PagedEditorSurface({
  onPageColorChange,
  pageColor,
}: {
  onPageColorChange: (color: string | null) => void;
  pageColor: string | null;
}) {
  const editor = useEditor();
  const layout = usePageLayout();
  const paged = layout !== null;
  const pagination = editor.plugin(PaginationPlugin).api;
  const { chrome, setActive, setChrome, setPageNumbersOpen } = usePageChrome();
  const [setupOpen, setSetupOpen] = React.useState(false);
  const [zoom, setZoom] = React.useState(1);
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [size, setSize] = React.useState({ height: 0, width: 0 });
  const mobileCheckedRef = React.useRef(false);

  // Reflow to readable 16px pageless text on phone viewports instead of
  // shrinking an 816px Letter sheet to ~6px type; users can still pick Letter.
  React.useEffect(() => {
    if (mobileCheckedRef.current) return;
    mobileCheckedRef.current = true;
    if (window.matchMedia('(max-width: 639px)').matches) {
      pagination.setEnabled(false);
    }
  }, [pagination]);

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

  const currentPage = pagination.getPage();
  const presetValue = paged ? currentPage.preset : 'pageless';

  const handlePresetChange = (value: string) => {
    if (value === 'pageless') {
      setActive(null);
      pagination.setEnabled(false);
      return;
    }

    pagination.setEnabled(true);
    pagination.setPage({
      ...currentPage,
      preset: value as PagePreset,
    });
  };

  const handleApplySetup = (payload: PageSetupApplyPayload) => {
    if (payload.mode === 'pageless') {
      setActive(null);
    }
    pagination.setEnabled(payload.mode === 'paged');
    pagination.setPage({
      ...currentPage,
      differentFirstPage: payload.differentFirstPage,
      differentOddEven: payload.differentOddEven,
      margins: payload.margins,
      orientation: payload.orientation,
      preset: payload.preset,
    });
    onPageColorChange(payload.pageColor);
    setChrome({
      lineNumbers: {
        ...chrome.lineNumbers,
        ...payload.lineNumbers,
      },
      pagelessWidth: payload.pagelessWidth,
      watermark: {
        ...chrome.watermark,
        ...payload.watermark,
      },
    });
    setSetupOpen(false);
  };

  const handleExportDocx = async () => {
    refreshPageChrome(editor, pagination.getPage());
    const { exportDocx } = await import('platejs/docx/export');
    const result = await exportDocx(editor, {
      lossPolicy: 'allow',
      projection: 'accepted',
      styles: DOCX_EXPORT_STYLES,
    });
    if (!result.ok) return;

    const url = URL.createObjectURL(result.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'document.docx';
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <>
      <div className="flex items-center gap-2 border-b bg-background px-1 py-0.5 print:hidden">
        <FixedToolbar className="w-auto min-w-0 flex-1 shrink justify-start gap-0.5 rounded-none border-b-0 bg-background">
          <ToolbarGroup>
            <UndoToolbarButton />
            <RedoToolbarButton />
          </ToolbarGroup>
          <ToolbarGroup>
            <TurnIntoToolbarButton />
            <FontSizeToolbarButton />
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
            <MarkToolbarButton
              plugin={StrikethroughPlugin}
              tooltip="Strikethrough"
            >
              <StrikethroughIcon />
            </MarkToolbarButton>
            <FontColorToolbarButton
              colors={DEFAULT_COLORS}
              plugin={FontColorPlugin}
              tooltip="Text color"
            >
              <BaselineIcon />
            </FontColorToolbarButton>
            <FontColorToolbarButton
              colors={DEFAULT_BACKGROUND_COLORS}
              plugin={FontBackgroundColorPlugin}
              tooltip="Highlight color"
            >
              <PaintBucketIcon />
            </FontColorToolbarButton>
          </ToolbarGroup>
          <ToolbarGroup>
            <AlignToolbarButton />
            <LineHeightToolbarButton />
            <BulletedListToolbarButton />
            <NumberedListToolbarButton />
          </ToolbarGroup>
          <ToolbarGroup>
            <LinkToolbarButton />
            <BookmarkToolbarButton />
            <TableToolbarButton />
            <CapitalizationToolbarButton />
            <ClearFormattingToolbarButton />
          </ToolbarGroup>
        </FixedToolbar>

        <div className="flex shrink-0 items-center gap-1 pe-1">
          <output
            className="hidden items-center gap-1 rounded-md border bg-muted/40 px-2 py-1 text-xs font-medium text-muted-foreground tabular-nums 2xl:inline-flex"
            data-slot="page-count"
          >
            {paged ? (
              <FileTextIcon className="size-3.5" />
            ) : (
              <ScrollTextIcon className="size-3.5" />
            )}
            {paged ? `${layout.pageCount} pages` : 'Pageless'}
          </output>
          <Select
            value={presetValue}
            onValueChange={(value) => {
              if (value) handlePresetChange(value);
            }}
          >
            <SelectTrigger
              aria-label="Page format"
              className="h-7! w-auto min-w-[4.5rem] gap-1 border-input px-2 text-xs shadow-none"
              size="sm"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="letter">Letter</SelectItem>
              <SelectItem value="a4">A4</SelectItem>
              <SelectItem value="pageless">Pageless</SelectItem>
            </SelectContent>
          </Select>
          {paged ? (
            <Select
              value={String(zoom)}
              onValueChange={(value) => {
                if (value) setZoom(Number(value));
              }}
            >
              <SelectTrigger
                aria-label="Zoom"
                className="hidden h-7! w-20 border-input px-2 text-xs shadow-none 2xl:inline-flex"
                size="sm"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {ZOOM_OPTIONS.map((option) => (
                  <SelectItem key={option} value={String(option)}>
                    {`${Math.round(option * 100)}%`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          <Button
            aria-label="Page setup"
            className="h-7 gap-1 px-2 text-xs shadow-none"
            size="sm"
            type="button"
            variant="outline"
            onClick={() => setSetupOpen(true)}
            onMouseDown={(event) => event.preventDefault()}
          >
            <SlidersHorizontalIcon className="size-3.5" />
            <span className="hidden xl:inline">Page setup</span>
          </Button>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger>
              <Button
                className="h-7 gap-1 px-2 text-xs shadow-none"
                size="sm"
                type="button"
                variant="outline"
              >
                <PrinterIcon className="size-3.5" />
                <span className="hidden lg:inline">Export</span>
                <ChevronDownIcon className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onSelect={() => {
                  refreshPageChrome(editor, pagination.getPage());
                  window.print();
                }}
              >
                <PrinterIcon />
                Print / Save as PDF
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void handleExportDocx()}>
                <DownloadIcon />
                Export Word (.docx)
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="print:hidden">
        <PageRuler scrollContainerRef={canvasRef} zoom={effectiveZoom} />
      </div>

      <EditorContainer
        ref={canvasRef}
        className={cn(
          'flex-1 overflow-x-auto py-6 print:overflow-visible! print:bg-transparent! print:py-0!',
          paged
            ? 'bg-muted/50 dark:bg-muted/20'
            : 'bg-background [mask-image:linear-gradient(to_bottom,black_calc(100%-2.5rem),transparent)] pb-10'
        )}
      >
        <div
          className="relative print:static! print:h-auto! print:w-full!"
          style={sizerStyle}
        >
          <div
            ref={contentRef}
            className="print:static! print:w-full! print:transform-none!"
            data-page-zoom={String(effectiveZoom)}
            style={contentStyle}
          >
            <Editor
              aria-label="Paged document"
              className={cn(
                '[&_h1]:mt-0',
                !paged && 'px-5 py-4 sm:px-10 sm:py-6'
              )}
            />
          </div>
        </div>
      </EditorContainer>

      <PageSetupDialog
        defaultValues={{
          differentFirstPage: Boolean(currentPage.differentFirstPage),
          differentOddEven: Boolean(currentPage.differentOddEven),
          lineNumbers: {
            enabled: chrome.lineNumbers.enabled,
            restart: chrome.lineNumbers.restart,
            step: chrome.lineNumbers.step,
          },
          margins: normalizePageMargins(currentPage.margins),
          mode: paged ? 'paged' : 'pageless',
          orientation: currentPage.orientation ?? 'portrait',
          pageColor,
          pagelessWidth: chrome.pagelessWidth,
          preset: currentPage.preset === 'a4' ? 'a4' : 'letter',
          watermark: {
            enabled: chrome.watermark.enabled,
            layout: chrome.watermark.layout,
            text: chrome.watermark.text,
          },
        }}
        editor={editor}
        open={setupOpen}
        onApply={handleApplySetup}
        onConfigurePageNumbers={() => {
          setSetupOpen(false);
          setPageNumbersOpen(true);
        }}
        onEditStory={(area, options) => {
          ensureStoryRoots(editor, 'default', options);
          setSetupOpen(false);
          setActive({ area, pageIndex: 0 });
        }}
        onOpenChange={setSetupOpen}
      />
      <PageNumbersDialog />
    </>
  );
}

export function PagedEditor({
  className,
  footer,
  header,
  initialValue = pagedEditorValue,
}: {
  className?: string;
  /** Rendered under the canvas, inside the editor root. */
  footer?: React.ReactNode;
  /** Rendered above the toolbar, inside the editor root. */
  header?: React.ReactNode;
  initialValue?: EditorDocumentValue;
}) {
  const [pageColor, setPageColor] = React.useState<string | null>(null);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const editor = useCreateEditor({
    initialValue,
    plugins: PagedEditorKit,
  });

  useGlobalHistoryShortcuts({ editor, scope: containerRef });

  return (
    <TooltipProvider>
      <PageColorContext value={pageColor}>
        <div
          ref={containerRef}
          className={cn(
            'flex h-dvh w-full min-w-0 flex-col bg-background print:h-auto!',
            className
          )}
          data-slot="paged-editor"
        >
          <EditorRoot editor={editor}>
            <PageChromeWorkspace>
              {header}
              <PagedEditorSurface
                pageColor={pageColor}
                onPageColorChange={setPageColor}
              />
              {footer}
            </PageChromeWorkspace>
          </EditorRoot>
        </div>
      </PageColorContext>
    </TooltipProvider>
  );
}
