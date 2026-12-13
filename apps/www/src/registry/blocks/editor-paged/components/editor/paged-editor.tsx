'use client';

import { cn } from 'cn';
import {
  BaselineIcon,
  BoldIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  HighlighterIcon,
  ItalicIcon,
  PaintBucketIcon,
  SlidersHorizontalIcon,
  StrikethroughIcon,
  UnderlineIcon,
} from 'lucide-react';
import {
  type EditorDocumentValue,
  NodeApi,
  TrailingBlockPlugin,
} from 'platejs';
import type { PagePreset } from 'platejs/pagination';
import {
  normalizePageMargins,
  PaginationPlugin,
  usePageLayout,
} from 'platejs/pagination/react';
import {
  BoldPlugin,
  definePlugin,
  EditorRoot,
  FontBackgroundColorPlugin,
  FontColorPlugin,
  HighlightPlugin,
  ItalicPlugin,
  StrikethroughPlugin,
  UnderlinePlugin,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
  useGlobalHistoryShortcuts,
} from 'platejs/react';
import { BaseTablePlugin } from 'platejs/table';
import { BaseTocPlugin } from 'platejs/toc';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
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
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { ExitBreakKit } from '@/registry/components/editor/exit-break';
import { FieldKit } from '@/registry/components/editor/field';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import { FloatingToolbar } from '@/registry/components/editor/floating-toolbar';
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
const SERIF_CLASS =
  '[&_[data-editor=true]]:font-[Iowan_Old_Style,Palatino_Linotype,Palatino,Georgia,serif]';
const MENU_TRIGGER_CLASS =
  'inline-flex h-7 shrink-0 cursor-pointer items-center rounded-md px-2 text-[13px] text-foreground/80 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:bg-muted';
const PageColorContext = React.createContext<string | null>(null);

function PagedEditorChromeContent(
  props: React.ComponentProps<typeof PageChromeContent>
) {
  const pageColor = React.useContext(PageColorContext);

  return <PageChromeContent {...props} pageColor={pageColor} />;
}

function PagedFloatingToolbar() {
  return (
    <FloatingToolbar>
      <ToolbarGroup>
        <MarkToolbarButton plugin={BoldPlugin} tooltip="Bold (⌘+B)">
          <BoldIcon />
        </MarkToolbarButton>
        <MarkToolbarButton plugin={ItalicPlugin} tooltip="Italic (⌘+I)">
          <ItalicIcon />
        </MarkToolbarButton>
        <MarkToolbarButton plugin={UnderlinePlugin} tooltip="Underline (⌘+U)">
          <UnderlineIcon />
        </MarkToolbarButton>
        <MarkToolbarButton plugin={HighlightPlugin} tooltip="Highlight">
          <HighlighterIcon />
        </MarkToolbarButton>
      </ToolbarGroup>
      <ToolbarGroup>
        <LinkToolbarButton />
      </ToolbarGroup>
    </FloatingToolbar>
  );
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
  definePlugin('pagedFloatingToolbar', {
    slots: { caret: PagedFloatingToolbar },
  }),
] as const;

const pluralRules = new Intl.PluralRules('en');

function countLabel(count: number, one: string, other: string) {
  return `${count.toLocaleString('en')} ${pluralRules.select(count) === 'one' ? one : other}`;
}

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

function PagedMenubar({
  onExportDocx,
  onHideMenus,
  onPageSetup,
  onPresetChange,
  onPrint,
  onPrintLayoutChange,
  onSerifChange,
  paged,
  preset,
  serif,
}: {
  onExportDocx: () => void;
  onHideMenus: () => void;
  onPageSetup: () => void;
  onPresetChange: (preset: PagePreset) => void;
  onPrint: () => void;
  onPrintLayoutChange: (enabled: boolean) => void;
  onSerifChange: (serif: boolean) => void;
  paged: boolean;
  preset: PagePreset;
  serif: boolean;
}) {
  const editor = useEditor();
  const { canRedo, canUndo, redo, undo } = useEditorHistory();
  const { setPageNumbersOpen } = usePageChrome();
  const switchId = React.useId();

  return (
    <div
      className="flex h-9 shrink-0 items-center justify-between gap-2 border-b bg-background px-2 print:hidden"
      data-slot="paged-menubar"
    >
      <div
        aria-label="Document menu"
        className="flex min-w-0 items-center"
        role="menubar"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;

          const items = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>(
              ':scope > [role="menuitem"]'
            )
          );
          const index = items.findIndex((item) =>
            item.contains(document.activeElement)
          );
          if (index === -1) return;

          event.preventDefault();
          const step = event.key === 'ArrowRight' ? 1 : -1;
          items[(index + step + items.length) % items.length]?.focus();
        }}
      >
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger>
            <button
              className={MENU_TRIGGER_CLASS}
              role="menuitem"
              type="button"
            >
              File
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-56">
            <DropdownMenuItem onSelect={onPageSetup}>
              Page setup…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onExportDocx}>
              Download as Word (.docx)
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onPrint}>
              Print / Save as PDF
              <DropdownMenuShortcut>⌘P</DropdownMenuShortcut>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger>
            <button
              className={MENU_TRIGGER_CLASS}
              role="menuitem"
              type="button"
            >
              Edit
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-48">
            <DropdownMenuItem disabled={!canUndo} onSelect={undo}>
              Undo
              <DropdownMenuShortcut>⌘Z</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!canRedo} onSelect={redo}>
              Redo
              <DropdownMenuShortcut>⇧⌘Z</DropdownMenuShortcut>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger>
            <button
              className={MENU_TRIGGER_CLASS}
              role="menuitem"
              type="button"
            >
              Insert
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-48">
            <DropdownMenuItem
              onSelect={() => {
                editor.update((tx) => {
                  tx.plugin(BaseTablePlugin).insert(
                    { header: true },
                    { select: true }
                  );
                });
              }}
            >
              Table
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                editor.update((tx) => {
                  tx.plugin(BaseTocPlugin).insert({}, { select: true });
                });
              }}
            >
              Table of contents
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setPageNumbersOpen(true)}>
              Page numbers…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger>
            <button
              className={MENU_TRIGGER_CLASS}
              role="menuitem"
              type="button"
            >
              View
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-52">
            <DropdownMenuCheckboxItem
              checked={paged}
              onCheckedChange={(checked) =>
                onPrintLayoutChange(Boolean(checked))
              }
            >
              Print layout
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            <DropdownMenuRadioGroup
              value={paged ? preset : ''}
              onValueChange={(value) => {
                if (value === 'letter' || value === 'a4') onPresetChange(value);
              }}
            >
              <DropdownMenuRadioItem value="letter">
                Letter
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="a4">A4</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={serif}
              onCheckedChange={(checked) => onSerifChange(Boolean(checked))}
            >
              Serif typography
            </DropdownMenuCheckboxItem>
            <DropdownMenuItem inset onSelect={onHideMenus}>
              Hide menus
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <Switch
          id={switchId}
          checked={paged}
          data-slot="print-layout-switch"
          size="sm"
          onCheckedChange={onPrintLayoutChange}
        />
        <label
          className="cursor-pointer text-xs whitespace-nowrap text-muted-foreground select-none"
          htmlFor={switchId}
        >
          Print layout
        </label>
      </div>
    </div>
  );
}

const WORD_RE = /\S+/g;

function PagedStatusBar({
  canvasRef,
  onExportDocx,
}: {
  canvasRef: React.RefObject<HTMLDivElement | null>;
  onExportDocx: () => void;
}) {
  const layout = usePageLayout();
  const [page, setPage] = React.useState(1);
  const pageCount = layout?.pageCount ?? 1;
  const words = useEditorSelector(
    (current) =>
      current.read
        .children()
        .reduce(
          (total, node) =>
            total + (NodeApi.string(node).match(WORD_RE)?.length ?? 0),
          0
        ),
    { dependsOn: ['document'] }
  );

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const update = () => {
      if (canvas.scrollTop <= 1) {
        setPage(1);
        return;
      }
      const perPage = canvas.scrollHeight / pageCount;
      const middle = canvas.scrollTop + canvas.clientHeight / 2;

      setPage(Math.min(pageCount, Math.max(1, Math.ceil(middle / perPage))));
    };

    update();
    canvas.addEventListener('scroll', update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(canvas);
    if (canvas.firstElementChild) observer.observe(canvas.firstElementChild);

    return () => {
      canvas.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, [canvasRef, pageCount]);

  return (
    <div
      className="flex h-7 shrink-0 items-center justify-between gap-3 border-t bg-background px-3 text-xs text-muted-foreground tabular-nums print:hidden"
      data-slot="paged-status"
    >
      <span className="min-w-0 truncate">
        {layout === null ? 'Web layout' : `Page ${page} of ${pageCount}`}
        {` · ${countLabel(words, 'word', 'words')}`}
      </span>
      <button
        className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 font-mono text-xs text-foreground hover:bg-muted"
        title="Download as Word (.docx)"
        type="button"
        onClick={onExportDocx}
      >
        DOCX ⇄
      </button>
    </div>
  );
}

function PagedEditorSurface({
  exportFilename,
  footer,
  header,
  onPageColorChange,
  onSerifChange,
  pageColor,
  serif,
  showMenubar,
  showStatusBar,
}: {
  exportFilename: string;
  footer: React.ReactNode;
  header: React.ReactNode;
  onPageColorChange: (color: string | null) => void;
  onSerifChange: (serif: boolean) => void;
  pageColor: string | null;
  serif: boolean;
  showMenubar: boolean;
  showStatusBar: boolean;
}) {
  const editor = useEditor();
  const layout = usePageLayout();
  const paged = layout !== null;
  const pagination = editor.plugin(PaginationPlugin).api;
  const { chrome, setActive, setChrome, setPageNumbersOpen } = usePageChrome();
  const [setupOpen, setSetupOpen] = React.useState(false);
  const [menusHidden, setMenusHidden] = React.useState(false);
  const [zoom, setZoom] = React.useState(1);
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [size, setSize] = React.useState({ height: 0, width: 0 });
  const mobileCheckedRef = React.useRef(false);
  const ownsMenubar = showMenubar && header === undefined;

  // Reflow to readable 16px web layout below md instead of shrinking an
  // 816px Letter sheet to ~6px type; Print layout stays one switch away.
  React.useEffect(() => {
    if (mobileCheckedRef.current) return;
    mobileCheckedRef.current = true;
    if (window.matchMedia('(max-width: 767px)').matches) {
      pagination.setEnabled(false);
    }
  }, [pagination]);

  React.useEffect(() => {
    const handleBeforePrint = () => {
      refreshPageChrome(editor, pagination.getPage());
    };

    window.addEventListener('beforeprint', handleBeforePrint);

    return () => window.removeEventListener('beforeprint', handleBeforePrint);
  }, [editor, pagination]);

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

  const handlePrintLayoutChange = (enabled: boolean) => {
    if (!enabled) setActive(null);
    pagination.setEnabled(enabled);
  };

  const handlePresetChange = (preset: PagePreset) => {
    pagination.setEnabled(true);
    pagination.setPage({ ...pagination.getPage(), preset });
  };

  const handlePrint = () => {
    refreshPageChrome(editor, pagination.getPage());
    window.print();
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
    const { exportPagedDocx } = await import('platejs/docx/export');
    const result = await exportPagedDocx(editor, {
      fallbackPage: pagination.getPage(),
      styles: DOCX_EXPORT_STYLES,
    });
    if (!result.ok) return;

    const url = URL.createObjectURL(result.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = exportFilename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <>
      {header ??
        (ownsMenubar && !menusHidden ? (
          <PagedMenubar
            paged={paged}
            preset={currentPage.preset}
            serif={serif}
            onExportDocx={() => void handleExportDocx()}
            onHideMenus={() => setMenusHidden(true)}
            onPageSetup={() => setSetupOpen(true)}
            onPresetChange={handlePresetChange}
            onPrint={handlePrint}
            onPrintLayoutChange={handlePrintLayoutChange}
            onSerifChange={onSerifChange}
          />
        ) : null)}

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
          {paged ? (
            <Select
              value={String(zoom)}
              onValueChange={(value) => {
                if (value) setZoom(Number(value));
              }}
            >
              <SelectTrigger
                aria-label="Zoom"
                className="hidden h-7! w-[4.75rem] border-input px-2 text-xs shadow-none lg:inline-flex"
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
            className="hidden h-7 gap-1 px-2 text-xs shadow-none sm:inline-flex"
            size="sm"
            type="button"
            variant="outline"
            onClick={() => setSetupOpen(true)}
            onMouseDown={(event) => event.preventDefault()}
          >
            <SlidersHorizontalIcon className="size-3.5" />
            <span className="hidden xl:inline">Page setup</span>
          </Button>
          {ownsMenubar ? (
            <Button
              aria-label={menusHidden ? 'Show menus' : 'Hide menus'}
              className="extend-touch-target size-7 p-0 text-muted-foreground shadow-none"
              size="sm"
              title={menusHidden ? 'Show menus' : 'Hide menus'}
              type="button"
              variant="ghost"
              onClick={() => setMenusHidden((hidden) => !hidden)}
              onMouseDown={(event) => event.preventDefault()}
            >
              {menusHidden ? (
                <ChevronDownIcon className="size-4" />
              ) : (
                <ChevronUpIcon className="size-4" />
              )}
            </Button>
          ) : null}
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
                !paged &&
                  'ps-5 pe-5 py-4 sm:ps-10 sm:pe-10 sm:py-6 max-sm:[&_h1]:text-2xl max-sm:[&_h1]:leading-tight'
              )}
            />
          </div>
        </div>
      </EditorContainer>

      {footer ??
        (showStatusBar ? (
          <PagedStatusBar
            canvasRef={canvasRef}
            onExportDocx={() => void handleExportDocx()}
          />
        ) : null)}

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
  exportFilename = 'document.docx',
  footer,
  header,
  initialValue = pagedEditorValue,
  serif = false,
  showMenubar = true,
  showStatusBar = true,
}: {
  className?: string;
  exportFilename?: string;
  /** Replaces the default status bar under the canvas. */
  footer?: React.ReactNode;
  /** Replaces the default menubar above the toolbar. */
  header?: React.ReactNode;
  initialValue?: EditorDocumentValue;
  serif?: boolean;
  showMenubar?: boolean;
  showStatusBar?: boolean;
}) {
  const [pageColor, setPageColor] = React.useState<string | null>(null);
  const [useSerif, setUseSerif] = React.useState(serif);
  const [serifProp, setSerifProp] = React.useState(serif);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const editor = useCreateEditor({
    initialValue,
    plugins: PagedEditorKit,
  });

  if (serifProp !== serif) {
    setSerifProp(serif);
    setUseSerif(serif);
  }

  useGlobalHistoryShortcuts({ editor, scope: containerRef });

  return (
    <TooltipProvider>
      <PageColorContext value={pageColor}>
        <div
          ref={containerRef}
          className={cn(
            'flex h-dvh w-full min-w-0 flex-col bg-background print:h-auto!',
            useSerif && SERIF_CLASS,
            className
          )}
          data-slot="paged-editor"
        >
          <EditorRoot editor={editor}>
            <PageChromeWorkspace>
              <PagedEditorSurface
                exportFilename={exportFilename}
                footer={footer}
                header={header}
                pageColor={pageColor}
                serif={useSerif}
                showMenubar={showMenubar}
                showStatusBar={showStatusBar}
                onPageColorChange={setPageColor}
                onSerifChange={setUseSerif}
              />
            </PageChromeWorkspace>
          </EditorRoot>
        </div>
      </PageColorContext>
    </TooltipProvider>
  );
}
