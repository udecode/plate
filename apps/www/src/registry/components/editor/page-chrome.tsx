'use client';

import { cn } from 'cn';
import {
  HashIcon,
  FileTextIcon,
  RefreshCwIcon,
  ScrollTextIcon,
  ScissorsIcon,
  SlidersHorizontalIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import {
  type PageMargins,
  type PageSectionSettings,
  type PageSettings,
  pageSettingsCodec,
  paginationPageField,
} from 'platejs/pagination';
import {
  type PaginationRenderPageProps,
  PaginationContent,
  PaginationPlugin,
  usePageLayout,
} from 'platejs/pagination/react';
import {
  BookmarkPlugin as PlateBookmarkPlugin,
  type Editor,
  type EditorElementProps,
  type WrapContentProps,
  EditorContent,
  EditorElement,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useElementSelected,
  useModelEditor,
  usePath,
  usePluginStore,
  useStateFieldValue,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  type PageChromeConfig,
  type PageChromeNodeLike,
  type PageLineNumbersConfig,
  type PagelessWidthPreset,
  type WatermarkLayout,
  DEFAULT_LINE_NUMBERS_CONFIG,
  DEFAULT_WATERMARK_CONFIG,
  INLINE_CAPTION_LABELS,
  PAGE_CHROME_SECTION_BREAK_TYPE,
  PAGELESS_WIDTH_PRESETS,
  PAGELESS_WIDTH_PX,
  UNRESOLVED_CROSS_REF_LABEL,
  formatCrossRefLabel,
  isInlineCaptionKind,
  isSafeCoverImageUrl,
  projectPageSettingsFromNodes,
  resolvePageHeaderFooterRoots,
} from '@/registry/lib/page-chrome-engine';

import {
  BaseCrossRefPlugin,
  BaseInlineCaptionPlugin,
  BasePageFlowPlugin,
  BaseSectionBreakPlugin,
  BaseTableOfCaptionsPlugin,
  PAGE_CHROME_BOOKMARK_TARGET_PLUGINS,
  PAGE_CHROME_PRINT_CSS,
  getCaptionBookmark,
  getCaptionNumber,
  insertSectionBreak,
  readPageChromeIndex,
  readSectionBreakProps,
  refreshPageChrome,
  transformPageChromeBookmarkProps,
  updateSectionBreak,
} from './page-chrome-plugin';
import {
  StoryPreview,
  describeSectionBreak,
  watermarkImageSrc,
} from './page-chrome-static';

export const SectionBreakPlugin = toReactPlugin(BaseSectionBreakPlugin);
export const PageFlowPlugin = toReactPlugin(BasePageFlowPlugin);
export const BookmarkPlugin = PlateBookmarkPlugin.extend({
  inject: {
    isBlock: true,
    nodeProps: {
      nodeKey: 'bookmark',
      transformProps: transformPageChromeBookmarkProps,
    },
  },
  render: { readsDocument: true },
  targetPlugins: [...PAGE_CHROME_BOOKMARK_TARGET_PLUGINS],
});
export const InlineCaptionPlugin = toReactPlugin(BaseInlineCaptionPlugin);
export const CrossRefPlugin = toReactPlugin(BaseCrossRefPlugin);
export const TableOfCaptionsPlugin = toReactPlugin(BaseTableOfCaptionsPlugin);

type StoryArea = 'footer' | 'header';
export type StoryActivationPoint = Readonly<{
  offsetX: number;
  offsetY: number;
}>;
type ActiveStory = Readonly<{
  area: StoryArea;
  pageIndex: number;
  point?: StoryActivationPoint;
}>;

export function getStoryActivationPoint(
  event: React.MouseEvent<HTMLElement>
): StoryActivationPoint {
  const rect = event.currentTarget.getBoundingClientRect();

  return {
    offsetX: event.clientX - rect.left,
    offsetY: event.clientY - rect.top,
  };
}
type ChromeState = Readonly<{
  cover: PageChromeConfig['cover'];
  lineNumbers: PageLineNumbersConfig;
  pagelessWidth: PagelessWidthPreset;
  watermark: NonNullable<PageChromeConfig['watermark']>;
}>;
type ChromeRenderProps = PaginationRenderPageProps &
  Readonly<{
    section?: PageSectionSettings;
    sectionIndex?: number;
    sectionPageIndex?: number;
  }>;

const DEFAULT_CHROME: ChromeState = {
  cover: null,
  lineNumbers: DEFAULT_LINE_NUMBERS_CONFIG,
  pagelessWidth: 'medium',
  watermark: DEFAULT_WATERMARK_CONFIG,
};
const LINE_PITCH_PX = 24;
const FIT_HORIZONTAL_GUTTER = 16;
const MIN_FIT_ZOOM = 0.2;
const ZOOM_EPSILON = 1e-4;

function fallbackPageWidth(page: PageSettings): number {
  const baseWidth = page.preset === 'a4' ? 794 : 816;
  const baseHeight = page.preset === 'a4' ? 1123 : 1056;
  const hasLandscape =
    page.orientation === 'landscape' ||
    page.sections?.some((section) => section.orientation === 'landscape') ===
      true;

  return hasLandscape ? baseHeight : baseWidth;
}

function resolvePagedFitLayout({
  containerWidth,
  contentHeight,
  isPaged,
  pageWidth,
}: {
  containerWidth: number;
  contentHeight: number;
  isPaged: boolean;
  pageWidth: number;
}) {
  const normalizedPageWidth = pageWidth > 0 ? pageWidth : 816;
  const fitZoom =
    isPaged &&
    containerWidth > 0 &&
    containerWidth < normalizedPageWidth + FIT_HORIZONTAL_GUTTER
      ? Math.min(
          1,
          Math.max(
            MIN_FIT_ZOOM,
            (containerWidth - FIT_HORIZONTAL_GUTTER) / normalizedPageWidth
          )
        )
      : 1;
  const isZoomed = isPaged && Math.abs(fitZoom - 1) > ZOOM_EPSILON;
  const unscaledWidth = isZoomed
    ? Math.max(
        normalizedPageWidth,
        Math.floor((containerWidth - 0.5) / fitZoom)
      )
    : normalizedPageWidth;
  const scaledHeight =
    isZoomed && contentHeight > 0 ? Math.ceil(contentHeight * fitZoom) : 0;

  return {
    fitZoom,
    isZoomed,
    scaledHeight,
    unscaledWidth,
  };
}

const PageChromeContext = React.createContext<{
  active: ActiveStory | null;
  chrome: ChromeState;
  setActive: React.Dispatch<React.SetStateAction<ActiveStory | null>>;
  setChrome: (patch: Partial<ChromeState>) => void;
}>({
  active: null,
  chrome: DEFAULT_CHROME,
  setActive: () => {},
  setChrome: () => {},
});

export const usePageChrome = () => React.use(PageChromeContext);

/** Holds view-only chrome (watermark, Pageless width, cover, line numbers). */
export function PageChromeWorkspace({
  children,
  initialChrome,
}: {
  children: React.ReactNode;
  initialChrome?: PageChromeConfig;
}) {
  const [chrome, setChromeState] = React.useState<ChromeState>(() => ({
    cover: initialChrome?.cover ?? null,
    lineNumbers: initialChrome?.lineNumbers ?? DEFAULT_LINE_NUMBERS_CONFIG,
    pagelessWidth: initialChrome?.pagelessWidth ?? 'medium',
    watermark: initialChrome?.watermark ?? DEFAULT_WATERMARK_CONFIG,
  }));
  const [active, setActive] = React.useState<ActiveStory | null>(null);
  const value = React.useMemo(
    () => ({
      active,
      chrome,
      setActive,
      setChrome: (patch: Partial<ChromeState>) =>
        setChromeState((prev) => ({ ...prev, ...patch })),
    }),
    [active, chrome]
  );

  return <PageChromeContext value={value}>{children}</PageChromeContext>;
}

const toMargins = (margins: PageMargins | undefined) =>
  typeof margins === 'object'
    ? margins
    : {
        bottom: margins ?? 72,
        left: margins ?? 72,
        right: margins ?? 72,
        top: margins ?? 72,
      };

const usePageSettings = (): PageSettings => {
  const persisted = useStateFieldValue(paginationPageField);
  const defaultPage = usePluginStore(PaginationPlugin, 'page');
  return persisted ?? defaultPage;
};

/** Point a story slot at its root, creating the root on first use. */
function ensureStoryRoots(
  editor: Editor,
  slot: 'default' | 'even' | 'first',
  patch: Partial<PageSettings> = {}
) {
  const fallback = editor.plugin(PaginationPlugin).api.getPage();
  editor.update((tx) => {
    const page = tx.getField(paginationPageField) ?? fallback;
    const roots = tx.value().roots ?? {};
    for (const area of ['header', 'footer'] as const) {
      const key = `${area}:${slot}` as const;
      if (roots[key] === undefined) {
        tx.roots.create(key, [{ children: [{ text: '' }], type: 'paragraph' }]);
      }
    }
    tx.setField(
      paginationPageField,
      pageSettingsCodec.decode({
        ...page,
        ...patch,
        footerRoots: { ...page.footerRoots, [slot]: `footer:${slot}` },
        headerRoots: { ...page.headerRoots, [slot]: `header:${slot}` },
      })
    );
  });
}

function sectionLineNumbers(
  nodes: readonly PageChromeNodeLike[],
  sectionIndex: number
): PageLineNumbersConfig | undefined {
  let section = 0;
  for (const node of nodes) {
    if (node.type !== PAGE_CHROME_SECTION_BREAK_TYPE) continue;
    section += 1;
    if (section === sectionIndex) {
      return readSectionBreakProps(node).lineNumbers;
    }
  }
  return undefined;
}

export function PageChromeStoryEditor({
  area,
  label,
  pageCount,
  pageIndex,
  rootKey,
}: {
  area: StoryArea;
  label: string;
  pageCount: number;
  pageIndex: number;
  rootKey: string;
}) {
  const editor = useEditor();
  const modelEditor = useModelEditor();
  const { active, setActive } = usePageChrome();
  const ref = React.useRef<HTMLDivElement>(null);
  const initialPoint =
    active?.area === area && active.pageIndex === pageIndex
      ? active.point
      : undefined;
  const consumedPointRef = React.useRef<StoryActivationPoint | null>(null);

  React.useLayoutEffect(() => {
    if (!initialPoint || consumedPointRef.current === initialPoint) return;
    consumedPointRef.current = initialPoint;

    const editable =
      modelEditor.api.dom.editable(rootKey) ??
      ref.current?.querySelector<HTMLElement>('[data-editor="true"]') ??
      null;
    if (!editable) return;

    const rect = editable.getBoundingClientRect();
    const style = getComputedStyle(editable);
    const scaleX =
      editable.offsetWidth > 0 ? rect.width / editable.offsetWidth : 1;
    const scaleY =
      editable.offsetHeight > 0 ? rect.height / editable.offsetHeight : 1;
    const padLeft = (Number.parseFloat(style.paddingLeft) || 0) * scaleX;
    const padTop = (Number.parseFloat(style.paddingTop) || 0) * scaleY;
    const clientX = Math.min(
      rect.right - 1,
      Math.max(rect.left + 1, rect.left + padLeft + initialPoint.offsetX)
    );
    const clientY = Math.min(
      rect.bottom - 1,
      Math.max(rect.top + 1, rect.top + padTop + initialPoint.offsetY)
    );
    const range = modelEditor.api.dom.resolveEventRange({
      clientX,
      clientY,
      target: editable,
    });

    if (range) {
      modelEditor.update((tx) => {
        tx.selection.set(range);
      });
      modelEditor.api.dom.focus();
      return;
    }

    editable.focus({ preventScroll: true });
  }, [initialPoint, modelEditor, rootKey]);

  // When the slot unmounts (Pageless, page gone) while focused, hand focus
  // back to the body text instead of dropping it on <body>.
  React.useLayoutEffect(() => {
    const node = ref.current;
    return () => {
      const hadFocus = node?.contains(document.activeElement) ?? false;
      queueMicrotask(() => {
        if (node?.isConnected) return;
        setActive((current) =>
          current?.area === area && current.pageIndex === pageIndex
            ? null
            : current
        );
        if (
          hadFocus &&
          (!document.activeElement || document.activeElement === document.body)
        ) {
          editor.api.dom.focus();
        }
      });
    };
  }, [area, editor, pageIndex, setActive]);

  return (
    <div
      className="flex min-w-0 flex-col gap-0.5"
      data-page-count={pageCount}
      data-page-number={pageIndex + 1}
      data-slot="page-chrome-story-editor"
      ref={ref}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (
          next instanceof Element &&
          !event.currentTarget.contains(next) &&
          !next.closest('[data-slot=page-chrome-setup]')
        ) {
          setActive(null);
        }
      }}
    >
      <span
        className="text-xs leading-4 font-medium text-muted-foreground select-none"
        data-slot="page-chrome-story-label"
      >
        {label} · Esc to return
      </span>
      <EditorContent
        aria-label={label}
        autoFocus={!initialPoint}
        className="rounded-sm border border-primary/50 bg-background px-2 py-0.5 text-xs leading-5 text-muted-foreground ring-2 ring-primary/20 outline-none [&_p]:m-0"
        root={rootKey}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return false;
          event.preventDefault();
          setActive(null);
          editor.api.dom.focus();
          return true;
        }}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      />
    </div>
  );
}

function StoryBand({
  area,
  props,
}: {
  area: StoryArea;
  props: ChromeRenderProps;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { active, setActive } = usePageChrome();
  const { page, pageCount, settings } = props;
  const sectionIndex = props.sectionIndex ?? 0;
  const section = props.section ?? settings.sections?.[sectionIndex];
  const resolved = resolvePageHeaderFooterRoots({
    pageIndex: page.index,
    pageSettings: settings,
    section,
    sectionPageIndex: props.sectionPageIndex ?? page.index,
  });
  const rootKey = area === 'header' ? resolved.headerRoot : resolved.footerRoot;
  const nodes = useEditorSelector(
    (e) => (rootKey ? e.read.value().roots?.[rootKey] : undefined),
    { dependsOn: 'document' }
  );
  const margins = toMargins(section?.margins ?? settings.margins);
  const label =
    resolved.slot === 'first'
      ? `First-page ${area}`
      : resolved.slot === 'even'
        ? `Even-page ${area}`
        : area === 'header'
          ? 'Header'
          : 'Footer';
  const editing =
    !readOnly &&
    rootKey !== undefined &&
    nodes !== undefined &&
    active?.area === area &&
    active.pageIndex === page.index;

  return (
    <div
      className={cn(
        'group/story flex h-full flex-col',
        editing
          ? area === 'header'
            ? 'justify-end pb-1.5'
            : 'justify-start pt-1.5'
          : area === 'header'
            ? 'justify-end pb-4'
            : 'justify-start pt-4'
      )}
      data-slot={`page-chrome-${area}`}
      data-state={editing ? 'editing' : 'idle'}
      style={{ paddingLeft: margins.left, paddingRight: margins.right }}
    >
      {editing ? (
        <PageChromeStoryEditor
          area={area}
          label={label}
          pageCount={pageCount}
          pageIndex={page.index}
          rootKey={rootKey}
        />
      ) : (
        <button
          aria-label={`Edit ${label}`}
          className="w-full cursor-text rounded-sm text-start text-xs leading-5 text-muted-foreground transition-colors hover:bg-muted/60 disabled:cursor-default disabled:hover:bg-transparent"
          disabled={readOnly}
          type="button"
          onClick={(event) => event.stopPropagation()}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!rootKey) ensureStoryRoots(editor, resolved.slot);
            setActive({
              area,
              pageIndex: page.index,
              point: getStoryActivationPoint(event),
            });
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {nodes ? (
            <StoryPreview
              nodes={nodes}
              page={page.index + 1}
              pageCount={pageCount}
            />
          ) : (
            <span className="opacity-0 group-hover/story:opacity-100">
              Add {label}
            </span>
          )}
        </button>
      )}
    </div>
  );
}

function PageSurface(props: ChromeRenderProps) {
  const { chrome } = usePageChrome();
  const { page, settings } = props;
  const sectionIndex = props.sectionIndex ?? 0;
  const own = useEditorSelector(
    (e) => sectionLineNumbers(e.read.value().children, sectionIndex),
    {
      dependsOn: 'document',
      equalityFn: (a, b) =>
        a?.enabled === b?.enabled &&
        a?.restart === b?.restart &&
        a?.start === b?.start &&
        a?.step === b?.step,
    }
  );
  const lineNumbers = own ?? chrome.lineNumbers;
  const margins = toMargins(
    (props.section ?? settings.sections?.[sectionIndex])?.margins ??
      settings.margins
  );
  const lines = Math.max(
    0,
    Math.floor((page.height - margins.top - margins.bottom) / LINE_PITCH_PX)
  );
  const pageInRun =
    lineNumbers.restart === 'continuous'
      ? page.index
      : lineNumbers.restart === 'newSection'
        ? (props.sectionPageIndex ?? page.index)
        : 0;
  const first = lineNumbers.start + pageInRun * lines;
  const watermark = watermarkImageSrc(chrome.watermark);

  return (
    <div className="relative size-full overflow-hidden rounded-[3px] bg-background shadow-sm ring-1 ring-border/80 dark:bg-card dark:shadow-md dark:shadow-black/30 dark:ring-border">
      {watermark && (
        // oxlint-disable-next-line nextjs/no-img-element -- Engine-escaped watermark SVG travels only as a data: URL, never inline markup.
        <img
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 size-full select-none"
          data-slot="page-chrome-watermark"
          src={watermark}
        />
      )}
      {lineNumbers.enabled && (
        <ol
          aria-hidden="true"
          className="pointer-events-none absolute m-0 w-7 list-none border-e border-border/70 p-0 pe-1.5 text-end font-mono text-[10px] leading-6 text-muted-foreground/70 tabular-nums select-none"
          data-slot="page-chrome-line-numbers"
          style={{ left: Math.max(margins.left - 40, 4), top: margins.top }}
        >
          {Array.from({ length: lines }, (_, line) => first + line).map((n) => (
            <li key={n}>{n % lineNumbers.step === 0 ? n : ' '}</li>
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * `PaginationPlugin` `wrapContent` slot: Paged headers/footers with one
 * editable story at a time, watermark, line numbers, and Pageless width and
 * cover. Sections re-derive from `sectionBreak` blocks on every edit.
 */
export function PageChromeContent({ children }: WrapContentProps) {
  const { chrome } = usePageChrome();
  const base = usePageSettings();
  const page = useEditorSelector(
    (e) => projectPageSettingsFromNodes(e.read.value().children, base),
    {
      dependsOn: 'document',
      equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    }
  );
  const layout = usePageLayout();
  const paged = layout !== null;
  const width = PAGELESS_WIDTH_PX[chrome.pagelessWidth];
  const { cover } = chrome;
  const containerRef = React.useRef<HTMLDivElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = React.useState(0);
  const [contentHeight, setContentHeight] = React.useState(0);

  const pageWidth =
    layout?.pages.reduce((max, item) => Math.max(max, item.width), 0) ||
    fallbackPageWidth(page);
  const { fitZoom, isZoomed, scaledHeight, unscaledWidth } =
    resolvePagedFitLayout({
      containerWidth,
      contentHeight,
      isPaged: paged,
      pageWidth,
    });

  React.useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const update = () => {
      const next = container.clientWidth;
      setContainerWidth((prev) => (prev === next ? prev : next));
    };

    const observer = new ResizeObserver(update);
    observer.observe(container);
    update();

    return () => observer.disconnect();
  }, []);

  React.useLayoutEffect(() => {
    if (!isZoomed) return undefined;

    const content = contentRef.current;
    if (!content) return undefined;

    const update = () => {
      const next = content.offsetHeight;
      setContentHeight((prev) => (prev === next ? prev : next));
    };

    const observer = new ResizeObserver(update);
    observer.observe(content);
    update();

    return () => observer.disconnect();
  }, [isZoomed, layout?.pageCount, unscaledWidth]);

  return (
    <div
      className="relative mx-auto w-full min-w-0"
      data-layout={paged ? 'paged' : 'pageless'}
      data-slot="page-chrome-content"
      ref={containerRef}
      style={paged || width === null ? undefined : { maxWidth: width }}
    >
      <style>{PAGE_CHROME_PRINT_CSS}</style>
      {!paged && cover && isSafeCoverImageUrl(cover.url) ? (
        // oxlint-disable-next-line nextjs/no-img-element -- Copied UI renders the vetted cover URL without the Next image loader.
        <img
          alt={cover.alt ?? ''}
          className="mb-6 h-44 w-full rounded-xl object-cover"
          src={cover.url}
          style={{ objectPosition: `50% ${(cover.focalY ?? 0.5) * 100}%` }}
        />
      ) : null}
      <div
        className="relative print:static! print:h-auto! print:w-full!"
        data-page-fit-sizer=""
        style={
          isZoomed
            ? {
                height: scaledHeight > 0 ? `${scaledHeight}px` : undefined,
                width: '100%',
              }
            : undefined
        }
      >
        <div
          className="print:static! print:w-full! print:transform-none!"
          data-page-fit-content=""
          data-page-zoom={String(fitZoom)}
          ref={contentRef}
          style={
            isZoomed
              ? {
                  left: 0,
                  position: 'absolute',
                  top: 0,
                  transform: `scale(${fitZoom})`,
                  transformOrigin: 'top left',
                  width: `${unscaledWidth}px`,
                }
              : undefined
          }
        >
          <PaginationContent
            page={page}
            renderFooter={(props) => <StoryBand area="footer" props={props} />}
            renderHeader={(props) => <StoryBand area="header" props={props} />}
            renderPage={(props) => <PageSurface {...props} />}
          >
            {children}
          </PaginationContent>
        </div>
      </div>
    </div>
  );
}

function Row({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <Label className="text-xs font-normal text-muted-foreground">
        {label}
      </Label>
      {children}
    </div>
  );
}

/** Paged/Pageless, paper, headers, watermark, line numbers and refresh. */
export function PageSetupPopover({ className }: { className?: string }) {
  const editor = useEditor();
  const { chrome, setActive, setChrome } = usePageChrome();
  const page = usePageSettings();
  const paged = usePageLayout() !== null;
  const setPage = (patch: Partial<PageSettings>) =>
    editor.plugin(PaginationPlugin).api.setPage({ ...page, ...patch });

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button className={className} size="sm" variant="ghost">
          <SlidersHorizontalIcon />
          Page setup
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-80 max-w-[calc(100vw-1rem)] space-y-3"
        data-slot="page-chrome-setup"
      >
        <ToggleGroup
          className="w-full"
          size="sm"
          type="single"
          value={paged ? 'paged' : 'pageless'}
          variant="outline"
          onValueChange={(value) => {
            if (!value) return;
            setActive(null);
            editor.plugin(PaginationPlugin).api.setEnabled(value === 'paged');
          }}
        >
          <ToggleGroupItem className="flex-1" value="paged">
            <FileTextIcon /> Paged
          </ToggleGroupItem>
          <ToggleGroupItem className="flex-1" value="pageless">
            <ScrollTextIcon /> Pageless
          </ToggleGroupItem>
        </ToggleGroup>
        {paged ? (
          <>
            <Row label="Paper">
              <Select
                value={page.preset}
                onValueChange={(value) => {
                  if (!value) return;
                  setPage({ preset: value === 'a4' ? 'a4' : 'letter' });
                }}
              >
                <SelectTrigger
                  aria-label="Paper size"
                  className="w-28"
                  size="sm"
                >
                  <SelectValue>
                    {page.preset === 'a4' ? 'A4' : 'Letter'}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="letter">Letter</SelectItem>
                  <SelectItem value="a4">A4</SelectItem>
                </SelectContent>
              </Select>
            </Row>
            <Row label="Orientation">
              <Select
                value={page.orientation ?? 'portrait'}
                onValueChange={(value) => {
                  if (!value) return;
                  setPage({
                    orientation:
                      value === 'landscape' ? 'landscape' : 'portrait',
                  });
                }}
              >
                <SelectTrigger
                  aria-label="Orientation"
                  className="w-28"
                  size="sm"
                >
                  <SelectValue>
                    {page.orientation === 'landscape'
                      ? 'Landscape'
                      : 'Portrait'}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="portrait">Portrait</SelectItem>
                  <SelectItem value="landscape">Landscape</SelectItem>
                </SelectContent>
              </Select>
            </Row>
            <Row label="Different first page">
              <Switch
                checked={page.differentFirstPage === true}
                onCheckedChange={(on) =>
                  on
                    ? ensureStoryRoots(editor, 'first', {
                        differentFirstPage: true,
                      })
                    : setPage({ differentFirstPage: false })
                }
              />
            </Row>
            <Row label="Different odd & even">
              <Switch
                checked={page.differentOddEven === true}
                onCheckedChange={(on) =>
                  on
                    ? ensureStoryRoots(editor, 'even', {
                        differentOddEven: true,
                      })
                    : setPage({ differentOddEven: false })
                }
              />
            </Row>
            <Row label="Legal line numbers">
              <Switch
                checked={chrome.lineNumbers.enabled}
                onCheckedChange={(enabled) =>
                  setChrome({ lineNumbers: { ...chrome.lineNumbers, enabled } })
                }
              />
            </Row>
          </>
        ) : (
          <Row label="Width">
            <Select
              value={chrome.pagelessWidth}
              onValueChange={(value) => {
                if (!value) return;
                const next = PAGELESS_WIDTH_PRESETS.find((w) => w === value);
                if (next) setChrome({ pagelessWidth: next });
              }}
            >
              <SelectTrigger
                aria-label="Pageless width"
                className="w-28"
                size="sm"
              >
                <SelectValue>
                  {chrome.pagelessWidth.charAt(0).toUpperCase() +
                    chrome.pagelessWidth.slice(1)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {PAGELESS_WIDTH_PRESETS.map((preset) => (
                  <SelectItem key={preset} value={preset}>
                    {preset.charAt(0).toUpperCase() + preset.slice(1)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Row>
        )}
        <Separator />
        <Row label="Watermark">
          <Switch
            checked={chrome.watermark.enabled}
            onCheckedChange={(enabled) =>
              setChrome({ watermark: { ...chrome.watermark, enabled } })
            }
          />
        </Row>
        {chrome.watermark.enabled && (
          <div className="flex gap-2">
            <Input
              aria-label="Watermark text"
              className="h-8 text-xs"
              maxLength={60}
              value={chrome.watermark.text}
              onChange={(e) =>
                setChrome({
                  watermark: { ...chrome.watermark, text: e.target.value },
                })
              }
            />
            <Select
              value={chrome.watermark.layout}
              onValueChange={(value) => {
                if (!value) return;
                const layout = (['diagonal', 'tiled', 'banner'] as const).find(
                  (l): l is WatermarkLayout => l === value
                );
                if (layout) {
                  setChrome({ watermark: { ...chrome.watermark, layout } });
                }
              }}
            >
              <SelectTrigger
                aria-label="Watermark layout"
                className="w-28"
                size="sm"
              >
                <SelectValue>
                  {chrome.watermark.layout.charAt(0).toUpperCase() +
                    chrome.watermark.layout.slice(1)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="diagonal">Diagonal</SelectItem>
                <SelectItem value="tiled">Tiled</SelectItem>
                <SelectItem value="banner">Banner</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
        <Separator />
        <div className="flex gap-2">
          <Button
            className="flex-1"
            size="sm"
            variant="outline"
            onClick={() => insertSectionBreak(editor, {}, page)}
          >
            <ScissorsIcon /> Section break
          </Button>
          <Button
            className="flex-1"
            size="sm"
            variant="outline"
            onClick={() => refreshPageChrome(editor, page)}
          >
            <RefreshCwIcon /> Refresh all
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function SectionBreakElement(
  props: EditorElementProps<typeof SectionBreakPlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const selected = useElementSelected();
  const page = usePageSettings();
  const path = usePath();
  const { element } = props;
  const lineNumbers = element.lineNumbers ?? DEFAULT_LINE_NUMBERS_CONFIG;

  return (
    <EditorElement {...props} className="my-6">
      <div
        className={cn(
          'flex items-center gap-2 text-[11px] font-medium text-muted-foreground',
          selected && 'text-foreground'
        )}
        contentEditable={false}
        data-slot="section-break"
      >
        <span
          className={cn(
            'h-px flex-1 border-t border-dashed',
            selected && 'border-primary'
          )}
        />
        <span className="rounded-full border bg-background px-2.5 py-0.5 tracking-wide uppercase">
          Section break · {describeSectionBreak(element)}
        </span>
        {!readOnly && (
          <span className="flex gap-1">
            <Button
              className="h-6 px-2 text-[11px]"
              size="sm"
              variant="ghost"
              onClick={() =>
                updateSectionBreak(
                  editor,
                  path,
                  {
                    orientation:
                      element.orientation === 'landscape'
                        ? 'portrait'
                        : 'landscape',
                  },
                  page
                )
              }
            >
              {element.orientation === 'landscape' ? 'Portrait' : 'Landscape'}
            </Button>
            <Button
              className="h-6 px-2 text-[11px]"
              size="sm"
              variant="ghost"
              onClick={() =>
                updateSectionBreak(
                  editor,
                  path,
                  {
                    lineNumbers: {
                      ...lineNumbers,
                      enabled: !lineNumbers.enabled,
                    },
                  },
                  page
                )
              }
            >
              {lineNumbers.enabled ? 'Hide line numbers' : 'Line numbers'}
            </Button>
          </span>
        )}
        <span
          className={cn(
            'h-px flex-1 border-t border-dashed',
            selected && 'border-primary'
          )}
        />
      </div>
      {props.children}
    </EditorElement>
  );
}

export function InlineCaptionElement(
  props: EditorElementProps<typeof InlineCaptionPlugin>
) {
  const path = usePath();
  const { element } = props;
  const kind = isInlineCaptionKind(element.captionKind)
    ? element.captionKind
    : 'figure';
  const number = useEditorSelector(
    (e) => getCaptionNumber(e.read.value().children, path),
    {
      dependsOn: 'document',
    }
  );
  const explicit =
    'bookmark' in element && typeof element.bookmark === 'string';
  const bookmark = getCaptionBookmark(element, kind, number);

  return (
    <EditorElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-bookmark': bookmark,
        'data-slot': 'inline-caption',
        id: bookmark,
      }}
      className="mx-auto my-3 max-w-prose text-center text-sm text-muted-foreground"
    >
      <span
        className="me-1.5 inline-flex items-center gap-1 align-baseline"
        contentEditable={false}
      >
        <span className="rounded-md bg-foreground px-1.5 py-px text-xs font-semibold text-background tabular-nums">
          {INLINE_CAPTION_LABELS[kind]} {number}
        </span>
        {explicit && (
          <span
            className="inline-flex items-center gap-0.5 rounded border px-1 font-mono text-[10px]"
            title="Bookmark"
          >
            <HashIcon className="size-2.5" />
            {bookmark}
          </span>
        )}
      </span>
      {props.children}
    </EditorElement>
  );
}

export function CrossRefElement(
  props: EditorElementProps<typeof CrossRefPlugin>
) {
  const { element } = props;
  const selected = useElementSelected();
  const label = useEditorSelector(
    (e) => {
      const target = readPageChromeIndex(e.read.value().children).bookmarksById[
        element.targetId
      ];
      return target
        ? formatCrossRefLabel(target, element.format ?? 'label-and-number')
        : null;
    },
    { dependsOn: 'document' }
  );

  return (
    <EditorElement
      {...props}
      as="span"
      attributes={{ ...props.attributes, 'data-slot': 'cross-ref' }}
    >
      <button
        className={cn(
          'mx-px inline-flex items-center gap-1 rounded px-1 align-baseline text-[0.92em] font-medium transition-colors',
          label
            ? 'bg-primary/15 text-foreground hover:bg-primary/25'
            : 'border border-dashed border-amber-500/70 bg-amber-500/10 text-amber-800 dark:text-amber-300',
          selected && 'ring-2 ring-ring'
        )}
        contentEditable={false}
        title={label ? `Go to ${label}` : `Missing target: ${element.targetId}`}
        type="button"
        onClick={() =>
          document
            .getElementById(element.targetId)
            ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }
      >
        {!label && <TriangleAlertIcon className="size-3" />}
        {label ?? element.label ?? UNRESOLVED_CROSS_REF_LABEL}
      </button>
      {props.children}
    </EditorElement>
  );
}

export function TableOfCaptionsElement(
  props: EditorElementProps<typeof TableOfCaptionsPlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const page = usePageSettings();
  const { element } = props;
  const kind = element.captionKind ?? 'all';
  const entries = useEditorSelector(
    (e) =>
      readPageChromeIndex(e.read.value().children).captions.filter(
        (caption) => kind === 'all' || caption.captionKind === kind
      ),
    {
      dependsOn: 'document',
      equalityFn: (a, b) =>
        a.length === b.length &&
        a.every(
          (entry, i) =>
            entry.fullLabel === b[i]?.fullLabel &&
            entry.bookmark === b[i]?.bookmark
        ),
    }
  );
  const title =
    element.title ??
    (kind === 'all'
      ? 'List of Figures & Tables'
      : `List of ${INLINE_CAPTION_LABELS[kind]}s`);

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, 'data-slot': 'table-of-captions' }}
      className="my-5"
    >
      <nav
        aria-label={title}
        className="rounded-xl border bg-muted/30 p-4"
        contentEditable={false}
      >
        <div className="mb-2 flex items-center justify-between">
          <p className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {title}
          </p>
          {!readOnly && (
            <Button
              className="h-6 px-2 text-[11px] text-muted-foreground"
              size="sm"
              variant="ghost"
              onClick={() => refreshPageChrome(editor, page)}
            >
              <RefreshCwIcon className="size-3" /> Refresh all
            </Button>
          )}
        </div>
        {entries.length === 0 ? (
          <p className="m-0 text-sm text-muted-foreground">
            Add a caption to list it here.
          </p>
        ) : (
          <ol className="m-0 list-none space-y-0.5 p-0 text-sm">
            {entries.map((entry) => (
              <li key={entry.bookmark}>
                <button
                  className="flex w-full items-baseline gap-2 rounded px-1 py-0.5 text-start hover:bg-muted"
                  type="button"
                  onClick={() =>
                    document
                      .getElementById(entry.bookmark)
                      ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                  }
                >
                  <span className="shrink-0 font-medium tabular-nums">
                    {entry.displayLabel}
                  </span>
                  <span className="truncate text-muted-foreground">
                    {entry.captionText}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </nav>
      {props.children}
    </EditorElement>
  );
}

export const PageChromeKit = [
  SectionBreakPlugin.configure({ component: SectionBreakElement }),
  PageFlowPlugin,
  BookmarkPlugin,
  InlineCaptionPlugin.configure({ component: InlineCaptionElement }),
  CrossRefPlugin.configure({ component: CrossRefElement }),
  TableOfCaptionsPlugin.configure({ component: TableOfCaptionsElement }),
];
