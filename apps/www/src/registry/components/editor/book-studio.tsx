'use client';

import { cn } from 'cn';
import {
  BookIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CornerUpLeftIcon,
  MoreHorizontalIcon,
  FileTextIcon,
  ListIcon,
  PrinterIcon,
  ScrollTextIcon,
  SearchIcon,
  ShareIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import {
  type Point,
  isElementNode,
  nodeText,
  nodeTexts,
  pointCompare,
  blurEditor,
  focusEditor,
  getEditableElement,
  isEditorFocused,
  resolveDOMNode,
  selectionGet,
  selectionSet,
  valueGet,
  nodeKey,
  provide,
  slotFacet,
} from 'platejs';
import { authoredChange } from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import {
  normalizePageMargins,
  type PageLayoutPage,
  pageSettingsCodec,
  paginationPageField,
} from 'platejs/pagination';
import {
  PaginationContent,
  PaginationPlugin,
  useLayoutIntrospector,
  usePageLayout,
  paginationGetPage,
} from 'platejs/pagination/react';
import {
  BlockquotePlugin,
  type Editor as PlateEditor,
  PlateView,
  EditorRoot,
  HeadingPlugin,
  PageFlowPlugin,
  ParagraphPlugin,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
  nodeView,
  reactRenderFacet,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  blockCharOffset,
  blockPoint,
  Bookplate,
  CoverLayer,
  decideBookRewrite,
  expandWordOffsets,
  findBookMatches,
  type FindMatch,
  findPageIndexForOffsetTop,
  FindResults,
  ForeEdgeScrubber,
  PageMirror,
  PageStack,
  pickRewriteTarget,
  proposeBookRewrite,
  readScrollMetrics,
  type RenderFace,
  resolvePageBlockElements,
  resolvePointInBlocks,
  RunningHead,
  SpineShade,
  TurnLayer,
  type TurnSpec,
} from '@/registry/components/editor/book-studio-mirror';
import {
  BOOK_ASSET_URL,
  BOOK_CHANGE_ID,
  BOOK_INITIAL_EXCERPT,
  BOOK_MOBILE_PAGE_GEOMETRY,
  BOOK_PAGE_GEOMETRY,
  BOOK_PAPER_THEMES,
  BOOK_REWRITE_PRESETS,
  BOOK_SERIF,
  type BookChapterMeta,
  type BookDocumentAsset,
  type BookFlipDirection,
  type BookOverlay,
  type BookPageSlice,
  type BookPaperThemeId,
  type BookRewritePreset,
  type BookViewMode,
  clampPageIndex,
  COMPACT_MAX_WIDTH,
  computeBookPageSlices,
  DIFF_COLORS,
  findPageIndexForBlock,
  formatBookTransform,
  getAdjacentBookTarget,
  getBookPaperTheme,
  getBookStackThickness,
  getBookTypeClass,
  INITIAL_BOOK_STAGE,
  initialCoverShiftPx,
  isCoverShadowConfined,
  isLivePageHidden,
  nodePlainText,
  PAGE_H,
  PAGE_W,
  reduceBookStage,
  resolveBookSpread,
  SPREAD_MIN_WIDTH,
  toEditorValue,
  valueChildren,
} from '@/registry/components/editor/book-studio-model';
import {
  EditorContainer,
  editorViewFeatures,
} from '@/registry/components/editor/editor';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { observeResize } from '@/registry/lib/resize-observer';

export {
  BOOK_3D_PERSPECTIVE_PX,
  BOOK_ASSET_URL,
  BOOK_DRAG_COMMIT_THRESHOLD,
  BOOK_DRAG_VELOCITY_THRESHOLD,
  BOOK_INITIAL_EXCERPT,
  BOOK_MOBILE_PAGE_GEOMETRY,
  BOOK_PAGE_GEOMETRY,
  BOOK_PAPER_THEMES,
  BOOK_REWRITE_PRESETS,
  type BookBlockNode,
  type BookChapterMeta,
  type BookCoverPhase,
  type BookCoverTurn3D,
  type BookDocumentAsset,
  type BookFlipDirection,
  type BookLeafTurn3D,
  type BookOverlay,
  type BookPageGeometry,
  type BookPageSlice,
  type BookPaperTheme,
  type BookPaperThemeId,
  type BookRewritePreset,
  type BookScrubberTick,
  type BookSpreadState,
  type BookStackThickness,
  type BookStageAction,
  type BookStageState,
  type BookTextLeaf,
  type BookTurnDrag,
  type BookTurnSpec,
  type BookViewMode,
  buildScrubberChapterTicks,
  clampPageIndex,
  computeBookPageSlices,
  findPageIndexForBlock,
  getAdjacentBookTarget,
  getBookPaperTheme,
  getBookStackThickness,
  INITIAL_BOOK_STAGE,
  initialCoverShiftPx,
  isCoverShadowConfined,
  isLivePageHidden,
  reduceBookStage,
  resolveBookSpread,
  resolvePageBlockRange,
  resolveScrubberPageIndex,
  sampleBookCover3D,
  sampleBookLeafTurn3D,
} from '@/registry/components/editor/book-studio-model';

// Tailwind only sees literal class strings, so each selector is spelled out.
const BOOK_DIFF_CLASS = [
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-xs',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-(--book-del-bg)',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-(--book-del)',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:line-through',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:rounded-xs',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-(--book-ins-bg)',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-(--book-ins)',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:shadow-[inset_0_-1.5px_0_var(--book-ins)]',
  '[&_h2+p[data-book-first-authored~=delete]]:first-letter:rounded-xs',
  '[&_h2+p[data-book-first-authored~=delete]]:first-letter:[background-image:linear-gradient(to_top,var(--book-paper)_0_var(--book-cap-ul,4.5px),var(--book-del-solid)_var(--book-cap-ul,4.5px)_100%)]',
  '[&_h2+p[data-book-first-authored~=delete]]:first-letter:text-(--book-del)',
  '[&_h2+p[data-book-first-authored~=delete]]:first-letter:opacity-45',
  '[&_p:has([data-editor-node=text][data-editor-authored-kind~=delete]+[data-editor-node=text][data-editor-authored-kind~=insert],[data-editor-node=text][data-editor-authored-kind~=insert]+[data-editor-node=text][data-editor-authored-kind~=delete])]:text-start',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]+[data-editor-node=text][data-editor-authored-kind~=insert]]:before:block',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]+[data-editor-node=text][data-editor-authored-kind~=insert]]:before:clear-both',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]+[data-editor-node=text][data-editor-authored-kind~=insert]]:before:h-1.5',
  "[&_[data-editor-node=text][data-editor-authored-kind~=delete]+[data-editor-node=text][data-editor-authored-kind~=insert]]:before:content-['']",
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]+[data-editor-node=text][data-editor-authored-kind~=delete]]:before:block',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]+[data-editor-node=text][data-editor-authored-kind~=delete]]:before:clear-both',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]+[data-editor-node=text][data-editor-authored-kind~=delete]]:before:h-1.5',
  "[&_[data-editor-node=text][data-editor-authored-kind~=insert]+[data-editor-node=text][data-editor-authored-kind~=delete]]:before:content-['']",
  '[&_h2+p[data-book-first-authored~=insert]]:first-letter:rounded-xs',
  '[&_h2+p[data-book-first-authored~=insert]]:first-letter:[background-image:linear-gradient(to_top,var(--book-paper)_0_var(--book-cap-ul,4.5px),var(--book-ins)_var(--book-cap-ul,4.5px)_calc(var(--book-cap-ul,4.5px)+1.5px),var(--book-ins-solid)_calc(var(--book-cap-ul,4.5px)+1.5px)_100%)]',
  '[&_h2+p[data-book-first-authored~=insert]]:first-letter:text-(--book-ins)',
].join(' ');

function BookFolio({ pageIndex }: { pageIndex: number }) {
  return (
    <div
      className={cn(
        'pointer-events-none flex h-full items-end bg-(--book-paper) px-(--book-pad-x,36px) pb-(--book-folio-pb,16px) text-[11px] text-(--book-muted) select-none tabular-nums [font-family:var(--book-serif)]',
        pageIndex % 2 === 1 ? 'justify-start' : 'justify-end'
      )}
    >
      {pageIndex + 1}
    </div>
  );
}

const BookPaginationContent = (
  props: React.ComponentProps<typeof PaginationContent>
) => (
  <PaginationContent
    {...props}
    fitToContainer
    renderFooter={({ page }) => <BookFolio pageIndex={page.index} />}
    renderPage={() => <div className="size-full bg-(--book-paper)" />}
  />
);

// Intrinsic HTML tags keep all 2,277 blocks on Plate's native BlockFlow path
// (zero React element fibers per paragraph/heading/blockquote).
const BOOK_PLUGINS = [
  ParagraphPlugin,
  nodeView({
    spec: () => ({
      className: 'm-0 text-justify indent-[1.4em] hyphens-auto',
      tag: 'p',
    }),
    type: ParagraphPlugin.key,
  }),
  HeadingPlugin,
  nodeView({
    spec: () => ({
      attrs: {
        'data-editor-keep-with-next': 'true',
      },
      className:
        'm-0 pt-6 pb-4 text-center text-[12px] font-normal tracking-[0.34em] text-(--book-muted) uppercase after:mx-auto after:mt-3 after:block after:h-px after:w-8 after:bg-(--book-accent)',
      tag: 'h2',
    }),
    type: HeadingPlugin.key,
  }),
  BlockquotePlugin,
  nodeView({
    spec: () => ({
      className: 'm-0 py-0.5 ps-7 pe-4 italic',
      tag: 'blockquote',
    }),
    type: BlockquotePlugin.key,
  }),
  PageFlowPlugin,
  ...BasicMarksKit,
  AuthoredReactPlugin,
  provide(reactRenderFacet, {
    pluginKey: AuthoredReactPlugin.key,
    render: { contentAttributes: { className: BOOK_DIFF_CLASS } },
    type: AuthoredReactPlugin.key,
  }),
  PaginationPlugin.configure({
    initialState: {
      enabled: true,
      page: {
        margins: { ...BOOK_PAGE_GEOMETRY.margins },
        preset: 'letter',
        size: { heightPx: PAGE_H, widthPx: PAGE_W },
      },
      pageGap: BOOK_PAGE_GEOMETRY.pageGap,
    },
  }),
  provide(slotFacet, {
    component: BookPaginationContent,
    name: 'wrapContent',
    pluginKey: PaginationPlugin.key,
  }),
];

const iconButton =
  'extend-touch-target size-9 shrink-0 text-muted-foreground hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground sm:size-8';

const EMPTY_PAGES: readonly PageLayoutPage[] = [];
const assetWordCountCache = new WeakMap<BookDocumentAsset, number>();

function countDocumentWords(
  nodes: ReadonlyArray<{ readonly children?: readonly unknown[] }>
) {
  let words = 0;

  for (const node of nodes) {
    const trimmed = nodePlainText(node).trim();

    if (trimmed) words += trimmed.split(/\s+/u).length;
  }

  return words;
}

function getBaseAssetWordCount(asset: BookDocumentAsset) {
  const cached = assetWordCountCache.get(asset);

  if (cached !== undefined) return cached;
  const counted = countDocumentWords(asset.nodes);

  assetWordCountCache.set(asset, counted);
  return counted;
}

type BookDocumentStructure = {
  blockKeys: ReadonlyArray<string | null>;
  liveChapters: readonly BookChapterMeta[];
};

function extractLiveChapterPreview(
  nodes: readonly unknown[],
  headingIndex: number,
  nextHeadingIndex: number,
  fallback: string
): string {
  for (let i = headingIndex + 1; i < nextHeadingIndex; i += 1) {
    const node = nodes[i];

    if (!isElementNode(node) || node.type === 'heading') continue;
    let raw = '';

    for (const [leaf] of nodeTexts(node)) {
      const { authored } = leaf as {
        readonly authored?: ReadonlyArray<{ readonly kind?: string }>;
      };

      if (authored?.some((entry) => entry.kind === 'insert')) continue;
      raw += leaf.text;
    }

    const cleaned = raw.replaceAll(/\s+/gu, ' ').trim();

    if (cleaned) {
      return cleaned.length > 140
        ? `${cleaned.slice(0, 140).trimEnd()}…`
        : cleaned;
    }
  }

  return fallback;
}

function sameDocumentStructure(
  a: BookDocumentStructure,
  b: BookDocumentStructure
) {
  if (
    a.blockKeys.length !== b.blockKeys.length ||
    a.liveChapters.length !== b.liveChapters.length
  ) {
    return false;
  }
  for (let i = 0; i < a.blockKeys.length; i += 1) {
    if (a.blockKeys[i] !== b.blockKeys[i]) return false;
  }
  for (let i = 0; i < a.liveChapters.length; i += 1) {
    const ca = a.liveChapters[i];
    const cb = b.liveChapters[i];

    if (
      ca.blockIndex !== cb.blockIndex ||
      ca.title !== cb.title ||
      ca.preview !== cb.preview
    ) {
      return false;
    }
  }

  return true;
}

function BookReader({
  asset,
  loadError,
  loading,
}: {
  asset: BookDocumentAsset;
  loadError: string | null;
  loading: boolean;
}) {
  const editor = useEditor();
  const layout = usePageLayout();
  const introspector = useLayoutIntrospector();
  const selectDocumentStructure = React.useCallback(
    (current: PlateEditor) => {
      const liveNodes = valueChildren(valueGet(current));
      const liveCount = liveNodes.length;
      const headingIndices: number[] = [];
      const headingByTitle = new Map<string, number>();

      for (let i = 0; i < liveCount; i += 1) {
        const node = liveNodes[i];

        if (isElementNode(node) && node.type === 'heading') {
          headingIndices.push(i);
          const key = nodeText(node).trim().toLowerCase();

          if (key && !headingByTitle.has(key)) headingByTitle.set(key, i);
        }
      }

      const baseChapters: readonly BookChapterMeta[] =
        headingIndices.length === asset.chapters.length
          ? asset.chapters.map((chapter, idx) => ({
              ...chapter,
              blockIndex: headingIndices[idx] ?? chapter.blockIndex,
            }))
          : asset.chapters.map((chapter) => {
              const byTitle = headingByTitle.get(chapter.title.toLowerCase());
              const fallback = Math.min(
                Math.max(0, liveCount - 1),
                chapter.blockIndex
              );

              return {
                ...chapter,
                blockIndex: byTitle ?? fallback,
              };
            });

      const liveChapters: readonly BookChapterMeta[] = baseChapters.map(
        (chapter, idx) => {
          const nextBlockIndex = baseChapters[idx + 1]?.blockIndex ?? liveCount;

          return {
            ...chapter,
            preview: extractLiveChapterPreview(
              liveNodes,
              chapter.blockIndex,
              nextBlockIndex,
              chapter.preview
            ),
          };
        }
      );

      const blockKeys = new Array<string | null>(liveCount);

      for (let i = 0; i < liveCount; i += 1) {
        blockKeys[i] = nodeKey(current, [i]);
      }

      return { blockKeys, liveChapters };
    },
    [asset.chapters]
  );
  const { blockKeys, liveChapters } = useEditorSelector(
    selectDocumentStructure,
    { dependsOn: 'document', equalityFn: sameDocumentStructure }
  );
  const blockCount = blockKeys.length;
  const pending = useEditorSelector(
    (current) => Boolean(authoredChange(current, BOOK_CHANGE_ID)),
    { dependsOn: 'document' }
  );
  const { canUndo, undo } = useEditorHistory({ editor });

  const rootRef = React.useRef<HTMLDivElement>(null);
  const stageRef = React.useRef<HTMLDivElement>(null);
  const bookRef = React.useRef<HTMLDivElement>(null);
  const livePageRef = React.useRef<HTMLDivElement>(null);
  const frameRef = React.useRef<HTMLDivElement>(null);
  const partnerRef = React.useRef<HTMLDivElement>(null);
  const offsetRef = React.useRef(0);
  const fitZoomRef = React.useRef(1);
  const expectedTopRef = React.useRef(0);
  const isMouseSelectingRef = React.useRef(false);
  const dragCleanupRef = React.useRef<(() => void) | null>(null);
  const clickStreakRef = React.useRef({
    count: 0,
    page: -1,
    time: 0,
    x: 0,
    y: 0,
  });
  const lastCaretPageRef = React.useRef(-1);
  const turnIdRef = React.useRef(0);
  const docEditTimeRef = React.useRef(0);
  const pulseTimerRef = React.useRef(0);
  const scrollRafRef = React.useRef(0);
  const lastProgrammaticScrollTopRef = React.useRef<number | null>(null);
  const pendingBlockJumpRef = React.useRef<{
    blockIndex: number;
    selectEndOffset?: number;
    selectOffset?: number;
  } | null>(null);

  const [themeId, setThemeId] = React.useState<BookPaperThemeId>('archival');
  const [preferredMode, setPreferredMode] =
    React.useState<BookViewMode>('spread');
  const [stageSize, setStageSize] = React.useState({ height: 0, width: 0 });
  const [activePageRaw, setActivePage] = React.useState(0);
  const [stage, dispatchStage] = React.useReducer(
    reduceBookStage,
    INITIAL_BOOK_STAGE
  );
  const [turnDisplay, setTurnDisplay] = React.useState<{
    id: number;
    page: number;
  } | null>(null);
  const [editorFocused, setEditorFocused] = React.useState(false);
  const [printing, setPrinting] = React.useState(false);
  const [docVersion, setDocVersion] = React.useState(0);
  const [returnTo, setReturnTo] = React.useState<number | null>(null);
  const [pulse, setPulse] = React.useState<{ from: number; to: number } | null>(
    null
  );
  const [rewriteSession, setRewriteSession] = React.useState<{
    baseEndBlockIndex: number;
    basePageIndex: number;
    basePages: number;
    blockIndex: number;
  } | null>(null);
  const [acceptedReflow, setAcceptedReflow] = React.useState<{
    baseEndBlockIndex: number;
    basePages: number;
    pageIndex: number;
  } | null>(null);
  const [highlightedReflow, setHighlightedReflow] = React.useState<{
    endBlock: number;
    pageIndex: number;
    startBlock: number;
  } | null>(null);
  const reflowHighlightRef = React.useRef<HTMLDivElement>(null);
  const [activeOverlay, setActiveOverlay] = React.useState<BookOverlay | null>(
    null
  );
  const [findQuery, setFindQuery] = React.useState('');

  const turn = stage.kind === 'turning' ? stage.turn : null;
  const cover = stage.kind === 'cover' ? stage : null;
  const coverMode = cover?.phase ?? null;
  const tocOpen = activeOverlay === 'toc';
  const findOpen = activeOverlay === 'find';
  const jumpOpen = activeOverlay === 'jump';
  const rewriteOpen = activeOverlay === 'rewrite';
  const exportOpen = activeOverlay === 'export';
  const anyOverlayOpen = activeOverlay !== null;
  const setOverlayOpen = (overlay: BookOverlay) => (open: boolean) =>
    setActiveOverlay((prev) =>
      open ? overlay : prev === overlay ? null : prev
    );

  const dark = themeId === 'night';
  const deferredQuery = React.useDeferredValue(findQuery);
  const theme = getBookPaperTheme(themeId);
  const pages = layout?.pages ?? EMPTY_PAGES;
  const pageCount = Math.max(1, layout?.pageCount ?? 1);
  const activePage = clampPageIndex(activePageRaw, pageCount);
  const displayPage = clampPageIndex(
    turn
      ? turn.drag
        ? turnDisplay?.id === turn.id
          ? turnDisplay.page
          : turn.from
        : turn.to
      : activePage,
    pageCount
  );
  const mode: BookViewMode =
    preferredMode === 'spread' &&
    stageSize.width > 0 &&
    stageSize.width < SPREAD_MIN_WIDTH
      ? 'single'
      : preferredMode;
  const paged = mode !== 'scroll';
  const spread = mode === 'spread';
  const pagedRef = React.useRef(paged);

  React.useLayoutEffect(() => {
    pagedRef.current = paged;
  }, [paged]);

  const { chapterPageIndices, slices } = React.useMemo(() => {
    if (!layout || layout.pages.length === 0 || !introspector) {
      return {
        chapterPageIndices: [] as readonly number[],
        slices: [] as readonly BookPageSlice[],
      };
    }

    const liveCount = blockKeys.length;
    const blockPages = new Array<number>(liveCount);
    const blockEndPages = new Array<number>(liveCount);
    let prevPage = 0;

    for (let i = 0; i < liveCount; i += 1) {
      const key = blockKeys[i];
      const loc = key ? introspector.getPageOfBlock(key) : null;
      const startPage = loc ? loc.pageIndex : prevPage;
      const endPage = loc ? Math.max(startPage, loc.endPageIndex) : startPage;

      blockPages[i] = startPage;
      blockEndPages[i] = endPage;
      prevPage = startPage;
    }

    return computeBookPageSlices(
      blockPages,
      layout.pages.length,
      liveChapters,
      blockEndPages
    );
  }, [blockKeys, introspector, layout, liveChapters]);

  const openingPages = React.useMemo(
    () => new Set(chapterPageIndices),
    [chapterPageIndices]
  );
  const compact =
    !printing && stageSize.width > 0 && stageSize.width < COMPACT_MAX_WIDTH;
  const pageGeometry = compact ? BOOK_MOBILE_PAGE_GEOMETRY : BOOK_PAGE_GEOMETRY;
  const pageW = pageGeometry.width;
  const pageH = pageGeometry.height;
  const spreadState = resolveBookSpread(activePage, pageCount);
  const liveLeft =
    spread && spreadState.rightPageIndex === activePage ? pageW : 0;
  const partnerIndex = spread
    ? liveLeft === 0
      ? spreadState.rightPageIndex
      : spreadState.leftPageIndex
    : null;
  const stacksRaw = getBookStackThickness(activePage, pageCount);
  const stacks = compact
    ? {
        leftLayers: Math.min(stacksRaw.leftLayers, 5),
        leftWidthPx: Math.min(stacksRaw.leftWidthPx, 10),
        rightLayers: Math.min(stacksRaw.rightLayers, 5),
        rightWidthPx: Math.min(stacksRaw.rightWidthPx, 10),
      }
    : stacksRaw;
  const pagesWidth = spread ? pageW * 2 : pageW;
  const scale =
    stageSize.width > 0 && stageSize.height > 0
      ? Math.max(
          0.3,
          Math.min(
            1,
            compact
              ? (stageSize.width - 24) / (pagesWidth + 14)
              : (stageSize.width - 120) / (pagesWidth + 44),
            compact
              ? (stageSize.height - 20) / (pageH + 8)
              : (stageSize.height - 44) / (pageH + 12)
          )
        )
      : 0.87;

  React.useLayoutEffect(() => {
    const current = paginationGetPage(editor);
    const margins = normalizePageMargins(current.margins);

    if (
      current.size?.widthPx === pageGeometry.width &&
      current.size?.heightPx === pageGeometry.height &&
      margins.left === pageGeometry.margins.left &&
      margins.top === pageGeometry.margins.top
    ) {
      return;
    }

    editor.update({ history: 'skip' }, (tx) => {
      tx.setField(
        paginationPageField,
        pageSettingsCodec.decode({
          margins: { ...pageGeometry.margins },
          preset: 'letter',
          size: { heightPx: pageGeometry.height, widthPx: pageGeometry.width },
        })
      );
    });
  }, [editor, pageGeometry]);
  const chapterTitleFor = (pageIndex: number) =>
    slices[pageIndex]?.chapterTitle ?? 'Chapter I';

  React.useEffect(() => {
    const onBeforePrint = () => setPrinting(true);
    const onAfterPrint = () => setPrinting(false);
    const media =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('print')
        : null;
    const onMediaChange = (event: MediaQueryListEvent) =>
      setPrinting(event.matches);

    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    media?.addEventListener('change', onMediaChange);

    return () => {
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
      media?.removeEventListener('change', onMediaChange);
    };
  }, []);

  React.useEffect(() => {
    const frame = frameRef.current;

    if (!frame) return undefined;
    const onFocusIn = () => setEditorFocused(true);
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget;

      if (next instanceof Node && frame.contains(next)) return;
      setEditorFocused(false);
      if (next === null && !isMouseSelectingRef.current) {
        blurEditor(editor);
      }
    };

    frame.addEventListener('focusin', onFocusIn);
    frame.addEventListener('focusout', onFocusOut);

    return () => {
      frame.removeEventListener('focusin', onFocusIn);
      frame.removeEventListener('focusout', onFocusOut);
    };
  }, [editor]);

  React.useEffect(() => {
    if (paged) cancelAnimationFrame(scrollRafRef.current);

    return () => cancelAnimationFrame(scrollRafRef.current);
  }, [paged]);

  React.useLayoutEffect(() => {
    const element = stageRef.current;

    if (!element) return undefined;
    const update = () =>
      setStageSize((prev) =>
        prev.width === element.clientWidth &&
        prev.height === element.clientHeight
          ? prev
          : { height: element.clientHeight, width: element.clientWidth }
      );
    update();

    return observeResize(element, update);
  }, []);

  const prevPagedRef = React.useRef(paged);

  // Lock the clipped frame onto the active page whenever the spread changes, and sync scroll metrics in Scroll mode.
  React.useLayoutEffect(() => {
    const frame = frameRef.current;
    const page = layout?.pages[activePage];
    const wasPaged = prevPagedRef.current;

    prevPagedRef.current = paged;
    if (!frame || !page || printing) return;
    if (!paged) {
      const metrics = readScrollMetrics(frame, getEditableElement(editor));

      offsetRef.current = metrics.offset;
      fitZoomRef.current = metrics.fitZoom;
      if (wasPaged) {
        frame.scrollTop = metrics.offset + page.top * metrics.fitZoom - 16;
      }
      return;
    }
    offsetRef.current = 0;
    fitZoomRef.current = 1;
    expectedTopRef.current = page.top;
    frame.scrollTop = expectedTopRef.current;
  }, [activePage, editor, layout, liveLeft, paged, printing, stageSize]);

  const scrollBlockIntoContinuousFrame = (blockIndex: number): boolean => {
    const frame = frameRef.current;

    if (!frame) return false;
    const targetKey = nodeKey(editor, [blockIndex]);
    const blockEl = targetKey ? resolveDOMNode(editor, targetKey) : null;

    if (!(blockEl instanceof HTMLElement)) return false;

    const delta =
      blockEl.getBoundingClientRect().top -
      frame.getBoundingClientRect().top -
      24;
    const maxScrollTop = Math.max(0, frame.scrollHeight - frame.clientHeight);
    const desiredScrollTop = Math.min(
      maxScrollTop,
      Math.max(0, frame.scrollTop + delta)
    );

    if (Math.abs(desiredScrollTop - frame.scrollTop) > 4) {
      frame.scrollTop = desiredScrollTop;
      lastProgrammaticScrollTopRef.current = frame.scrollTop;
      return false;
    }

    return true;
  };

  // Resolve a pending block jump as PaginationSurface settles its layout and introspector.
  const resolvePendingJump = React.useEffectEvent(() => {
    const pendingJump =
      stage.kind === 'cover' ? null : pendingBlockJumpRef.current;

    if (!pendingJump || !layout || !introspector) return;

    const targetKey = nodeKey(editor, [pendingJump.blockIndex]);
    const loc = targetKey ? introspector.getPageOfBlock(targetKey) : null;

    if (!paged) {
      if (loc && loc.pageIndex !== activePage) {
        setActivePage(loc.pageIndex);
      }
      if (scrollBlockIntoContinuousFrame(pendingJump.blockIndex)) {
        pendingBlockJumpRef.current = null;
        lastProgrammaticScrollTopRef.current = null;
      } else if (!targetKey && loc) {
        const frame = frameRef.current;
        const targetBound = layout.pages[loc.pageIndex];

        if (frame && targetBound) {
          const metrics = readScrollMetrics(frame, getEditableElement(editor));

          offsetRef.current = metrics.offset;
          fitZoomRef.current = metrics.fitZoom;
          frame.scrollTo({
            top: metrics.offset + targetBound.top * metrics.fitZoom - 16,
          });
          lastProgrammaticScrollTopRef.current = frame.scrollTop;
        }
      }
      return;
    }

    if (!loc) return;
    pendingBlockJumpRef.current = null;

    if (loc.pageIndex !== activePage) {
      setActivePage(loc.pageIndex);
    }

    if (
      pendingJump.selectOffset !== undefined &&
      pendingJump.selectEndOffset !== undefined
    ) {
      const block = valueChildren(valueGet(editor))[pendingJump.blockIndex];

      if (block && isElementNode(block)) {
        const anchor = blockPoint(
          block,
          pendingJump.blockIndex,
          pendingJump.selectOffset
        );
        const focus = blockPoint(
          block,
          pendingJump.blockIndex,
          pendingJump.selectEndOffset
        );

        if (anchor && focus) {
          if (!editor.state.readOnly) {
            editor.update((tx) => {
              selectionSet(tx, { anchor, focus });
            });
          }
          focusEditor(editor);
        }
      }
    }
  });

  React.useEffect(() => {
    resolvePendingJump();
  }, [introspector, layout]);

  const rewritePageIndex =
    pending && rewriteSession && slices.length > 0
      ? findPageIndexForBlock(slices, rewriteSession.blockIndex)
      : null;
  const showMobileDockReview =
    pending &&
    !spread &&
    paged &&
    coverMode === null &&
    !printing &&
    (rewritePageIndex === null || rewritePageIndex === activePage);
  const showInlineReview =
    pending &&
    paged &&
    coverMode === null &&
    !printing &&
    !turn &&
    !showMobileDockReview &&
    (rewritePageIndex === null || rewritePageIndex === activePage);
  const rewritePulse =
    pending &&
    rewriteSession &&
    rewriteSession.basePages > 1 &&
    pageCount !== rewriteSession.basePages
      ? { from: rewriteSession.basePages, to: pageCount }
      : null;
  const activePulse = rewritePulse ?? pulse;
  const rewritePageDelta = rewritePulse
    ? rewritePulse.to - rewritePulse.from
    : 0;
  const rewriteCurrentEndBlock =
    rewritePageIndex !== null
      ? (slices[rewritePageIndex]?.endBlockIndex ?? -1)
      : -1;
  const rewriteMovedBlocks =
    pending &&
    rewriteSession &&
    rewriteSession.baseEndBlockIndex >= 0 &&
    rewriteCurrentEndBlock >= 0 &&
    rewriteCurrentEndBlock < rewriteSession.baseEndBlockIndex
      ? rewriteSession.baseEndBlockIndex - rewriteCurrentEndBlock
      : 0;
  const rewriteReflowLabel =
    rewritePageDelta !== 0
      ? `${rewritePageDelta > 0 ? '+' : ''}${rewritePageDelta} ${Math.abs(rewritePageDelta) === 1 ? 'page' : 'pages'}`
      : rewriteMovedBlocks > 0
        ? `Reflowed → p. ${(rewritePageIndex ?? activePage) + 2}`
        : null;
  const acceptedCurrentEndBlock =
    acceptedReflow !== null
      ? (slices[acceptedReflow.pageIndex]?.endBlockIndex ?? -1)
      : -1;
  const acceptedMovedBlocks =
    acceptedReflow !== null &&
    acceptedReflow.baseEndBlockIndex >= 0 &&
    acceptedCurrentEndBlock >= 0 &&
    acceptedCurrentEndBlock < acceptedReflow.baseEndBlockIndex
      ? acceptedReflow.baseEndBlockIndex - acceptedCurrentEndBlock
      : 0;
  const acceptedPageDelta = acceptedReflow
    ? pageCount - acceptedReflow.basePages
    : 0;
  const reflowFollowUpLabel =
    !pending &&
    acceptedReflow !== null &&
    acceptedReflow.pageIndex === 0 &&
    activePage === 0 &&
    (acceptedMovedBlocks > 0 || acceptedPageDelta !== 0)
      ? acceptedMovedBlocks > 0
        ? `See ${acceptedMovedBlocks} ${acceptedMovedBlocks === 1 ? 'paragraph' : 'paragraphs'} on p. 2 →`
        : 'See what moved to p. 2 →'
      : null;
  const liveWordCount = React.useMemo(() => {
    if (loading || pending || docVersion === 0) return asset.totalWords;
    const base = getBaseAssetWordCount(asset);
    const current = countDocumentWords(valueChildren(valueGet(editor)));

    return Math.max(0, asset.totalWords + (current - base));
  }, [asset, docVersion, editor, loading, pending]);

  const highlightedCount = highlightedReflow
    ? Math.max(0, highlightedReflow.endBlock - highlightedReflow.startBlock + 1)
    : 0;
  const showReflowNote =
    !pending &&
    paged &&
    coverMode === null &&
    !printing &&
    !turn &&
    highlightedReflow !== null &&
    highlightedCount > 0 &&
    activePage === highlightedReflow.pageIndex;

  React.useLayoutEffect(() => {
    const marked = new Set<HTMLElement>();
    let rafId = 0;
    const syncAuthoredParagraphAttrs = () => {
      const hasChange = Boolean(authoredChange(editor, BOOK_CHANGE_ID));

      if (!hasChange && marked.size === 0) return;
      const editable = getEditableElement(editor);

      if (!editable) return;
      const next = new Set<HTMLElement>();

      if (hasChange) {
        for (const mark of editable.querySelectorAll<HTMLElement>(
          '[data-editor-authored-kind]'
        )) {
          const p = mark.closest<HTMLElement>('p');

          if (!p || !editable.contains(p) || next.has(p)) continue;
          next.add(p);
          if (p.getAttribute('data-book-has-authored') !== 'true') {
            p.setAttribute('data-book-has-authored', 'true');
          }
          const firstText = p.querySelector<HTMLElement>(
            '[data-editor-node="text"]'
          );
          const firstKind = firstText?.getAttribute(
            'data-editor-authored-kind'
          );

          if (firstKind) {
            if (p.getAttribute('data-book-first-authored') !== firstKind) {
              p.setAttribute('data-book-first-authored', firstKind);
            }
          } else {
            p.removeAttribute('data-book-first-authored');
          }
        }
      }
      for (const p of marked) {
        if (next.has(p)) continue;
        p.removeAttribute('data-book-has-authored');
        p.removeAttribute('data-book-first-authored');
      }
      marked.clear();
      for (const p of next) marked.add(p);
    };
    const scheduleSync = () => {
      syncAuthoredParagraphAttrs();
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(syncAuthoredParagraphAttrs);
    };
    scheduleSync();

    const unsub = editor.subscribeCommit(({ changed }) => {
      if (changed.has('document') || marked.size > 0) {
        scheduleSync();
      }
    });

    return () => {
      cancelAnimationFrame(rafId);
      unsub();
    };
  }, [editor, pending, docVersion]);

  React.useLayoutEffect(() => {
    const highlight = reflowHighlightRef.current;

    if (!highlight) return;
    if (!showReflowNote || !highlightedReflow || scale <= 0) {
      highlight.style.display = 'none';
      return;
    }
    const livePage = livePageRef.current;

    if (!livePage) {
      highlight.style.display = 'none';
      return;
    }
    const children = valueChildren(valueGet(editor));
    const liveRect = livePage.getBoundingClientRect();
    let minTop = Number.POSITIVE_INFINITY;
    let maxBottom = Number.NEGATIVE_INFINITY;

    for (
      let i = highlightedReflow.startBlock;
      i <= highlightedReflow.endBlock && i < children.length;
      i += 1
    ) {
      const node = children[i];
      const dom = node ? resolveDOMNode(editor, node) : null;

      if (!(dom instanceof HTMLElement)) continue;
      const rect = dom.getBoundingClientRect();

      if (rect.height <= 0) continue;
      const relTop = (rect.top - liveRect.top) / scale;
      const relBottom = (rect.bottom - liveRect.top) / scale;

      if (
        relBottom < pageGeometry.margins.top - 4 ||
        relTop > pageH - pageGeometry.margins.bottom + 4
      ) {
        continue;
      }
      minTop = Math.min(minTop, relTop);
      maxBottom = Math.max(maxBottom, relBottom);
    }

    if (!Number.isFinite(minTop) || !Number.isFinite(maxBottom)) {
      highlight.style.display = 'none';
      return;
    }

    const top = Math.max(pageGeometry.margins.top - 4, Math.round(minTop) - 3);
    const bottom = Math.min(
      pageH - pageGeometry.margins.bottom + 4,
      Math.round(maxBottom) + 3
    );
    const height = Math.max(0, bottom - top);

    if (height <= 0) {
      highlight.style.display = 'none';
      return;
    }

    highlight.style.display = 'block';
    highlight.style.top = `${top}px`;
    highlight.style.height = `${height}px`;
  }, [
    activePage,
    docVersion,
    editor,
    highlightedReflow,
    layout,
    pageGeometry,
    pageH,
    scale,
    showReflowNote,
  ]);

  React.useLayoutEffect(() => {
    const book = bookRef.current;

    if (!book) return;
    if (!paged || printing) {
      book.style.transform = '';
      return;
    }
    if (stage.kind !== 'cover') {
      book.style.transform = formatBookTransform(scale, '0px');
    }
  }, [paged, printing, scale, stage.kind]);

  React.useEffect(
    () => () => {
      dragCleanupRef.current?.();
      window.clearTimeout(pulseTimerRef.current);
    },
    []
  );

  const previousCount = React.useRef({ page: activePage, total: pageCount });

  React.useEffect(() => {
    const before = previousCount.current;

    previousCount.current = { page: activePage, total: pageCount };
    const editedRecently = performance.now() - docEditTimeRef.current < 2500;

    if (
      loading ||
      !canUndo ||
      !editedRecently ||
      before.page !== activePage ||
      before.total === pageCount ||
      before.total <= 1
    ) {
      return undefined;
    }

    const nextPulse = { from: before.total, to: pageCount };
    const frame = window.requestAnimationFrame(() => {
      setPulse(nextPulse);
      window.clearTimeout(pulseTimerRef.current);
      pulseTimerRef.current = window.setTimeout(() => setPulse(null), 2200);
    });

    return () => window.cancelAnimationFrame(frame);
  }, [activePage, canUndo, loading, pageCount]);

  const startTurn = (
    to: number,
    direction: BookFlipDirection,
    drag: TurnSpec['drag'] = null
  ) => {
    turnIdRef.current += 1;
    dispatchStage({
      turn: { direction, drag, from: activePage, id: turnIdRef.current, to },
      type: 'start-turn',
    });
  };

  const blurEditorIfFocused = () => {
    if (
      isEditorFocused(editor) &&
      document.activeElement instanceof HTMLElement
    ) {
      document.activeElement.blur();
    }
  };

  const jumpTo = (
    pageIndex: number,
    options?: {
      clearPendingBlock?: boolean;
      keepFocus?: boolean;
      recordReturn?: boolean;
    }
  ) => {
    const target = clampPageIndex(pageIndex, pageCount);

    if (!options?.keepFocus && target !== activePage) {
      blurEditorIfFocused();
    }
    if (options?.clearPendingBlock !== false) {
      pendingBlockJumpRef.current = null;
    }
    if (options?.recordReturn !== false && Math.abs(target - activePage) > 4) {
      setReturnTo(activePage);
    }
    if (highlightedReflow && target !== highlightedReflow.pageIndex) {
      setHighlightedReflow(null);
    }
    dispatchStage({ type: 'reset' });
    if (!paged) {
      const frame = frameRef.current;
      const page = layout?.pages[target];

      if (frame && page) {
        const metrics = readScrollMetrics(frame, getEditableElement(editor));

        offsetRef.current = metrics.offset;
        fitZoomRef.current = metrics.fitZoom;
        frame.scrollTo({
          top: metrics.offset + page.top * metrics.fitZoom - 16,
        });
        lastProgrammaticScrollTopRef.current = frame.scrollTop;
      }
      setActivePage(target);
      return;
    }

    const sameSpread =
      spread &&
      resolveBookSpread(target, pageCount).spreadIndex ===
        spreadState.spreadIndex;

    if (
      target === activePage ||
      sameSpread ||
      stage.kind === 'cover' ||
      Math.abs(target - activePage) > 4
    ) {
      setActivePage(target);
      return;
    }
    startTurn(target, target > activePage ? 'next' : 'prev');
  };

  const jumpToBlock = (
    blockIndex: number,
    options?: {
      recordReturn?: boolean;
      selectEndOffset?: number;
      selectOffset?: number;
    }
  ) => {
    const targetKey = nodeKey(editor, [blockIndex]);
    const loc = targetKey ? introspector?.getPageOfBlock(targetKey) : null;
    const targetPage =
      loc?.pageIndex ?? findPageIndexForBlock(slices, blockIndex);

    if (
      options?.recordReturn !== false &&
      Math.abs(targetPage - activePage) > 4
    ) {
      setReturnTo(activePage);
    }
    if (!paged) {
      pendingBlockJumpRef.current = {
        blockIndex,
        selectEndOffset: options?.selectEndOffset,
        selectOffset: options?.selectOffset,
      };
      jumpTo(targetPage, { clearPendingBlock: false, recordReturn: false });
      scrollBlockIntoContinuousFrame(blockIndex);
      if (
        options?.selectOffset !== undefined &&
        options?.selectEndOffset !== undefined
      ) {
        const block = valueChildren(valueGet(editor))[blockIndex];

        if (block && isElementNode(block)) {
          const anchor = blockPoint(block, blockIndex, options.selectOffset);
          const focus = blockPoint(block, blockIndex, options.selectEndOffset);

          if (anchor && focus) {
            if (!editor.state.readOnly) {
              editor.update((tx) => {
                selectionSet(tx, { anchor, focus });
              });
            }
            focusEditor(editor);
          }
        }
      }
      return;
    }
    if (loc) {
      pendingBlockJumpRef.current = null;
      jumpTo(loc.pageIndex, { recordReturn: false });
      if (
        options?.selectOffset !== undefined &&
        options?.selectEndOffset !== undefined
      ) {
        const block = valueChildren(valueGet(editor))[blockIndex];

        if (block && isElementNode(block)) {
          const anchor = blockPoint(block, blockIndex, options.selectOffset);
          const focus = blockPoint(block, blockIndex, options.selectEndOffset);

          if (anchor && focus) {
            if (!editor.state.readOnly) {
              editor.update((tx) => {
                selectionSet(tx, { anchor, focus });
              });
            }
            focusEditor(editor);
          }
        }
      }
      return;
    }

    pendingBlockJumpRef.current = {
      blockIndex,
      selectEndOffset: options?.selectEndOffset,
      selectOffset: options?.selectOffset,
    };
    jumpTo(targetPage, { clearPendingBlock: false, recordReturn: false });
  };

  const flip = (
    direction: BookFlipDirection,
    drag: TurnSpec['drag'] = null
  ) => {
    blurEditorIfFocused();
    if (stage.kind === 'cover') {
      if (direction === 'next' && stage.phase === 'closed') {
        dispatchStage({ type: 'open-cover' });
      }
      return;
    }
    if (turn?.drag) return;

    const base = turn ? turn.to : activePage;
    const target = getAdjacentBookTarget(base, pageCount, mode, direction);

    if (!target) {
      if (turn) {
        setActivePage(turn.to);
        dispatchStage({ type: 'reset' });
      }
      return;
    }
    if (!paged) {
      jumpTo(target.pageIndex);
      return;
    }
    if (target.coverClosed) {
      pendingBlockJumpRef.current = null;
      dispatchStage({ drag, type: 'close-cover' });
      return;
    }
    if (turn) {
      dispatchStage({ type: 'reset' });
      if (
        highlightedReflow &&
        target.pageIndex !== highlightedReflow.pageIndex
      ) {
        setHighlightedReflow(null);
      }
      setActivePage(target.pageIndex);
      return;
    }
    turnIdRef.current += 1;
    dispatchStage({
      turn: {
        direction,
        drag,
        from: base,
        id: turnIdRef.current,
        to: target.pageIndex,
      },
      type: 'start-turn',
    });
  };

  const shouldStayOnCurrentPage = (targetPage: number) => {
    const sel = selectionGet(editor);

    if (!sel || pointCompare(sel.anchor, sel.focus) === 0) return false;
    const aBlock = sel.anchor.path[0] ?? 0;
    const fBlock = sel.focus.path[0] ?? 0;

    if (
      Math.min(aBlock, fBlock) === 0 &&
      Math.max(aBlock, fBlock) >= blockCount - 1
    ) {
      return true;
    }
    if (spread && (targetPage === activePage || targetPage === partnerIndex)) {
      return true;
    }

    return false;
  };

  // Single unified caret-follow controller using LayoutIntrospector with collapsed-caret Y fallback inside straddling blocks.
  const syncCaretPage = React.useEffectEvent(() => {
    if (
      !paged ||
      !layout ||
      stage.kind !== 'idle' ||
      isMouseSelectingRef.current ||
      pendingBlockJumpRef.current !== null ||
      !isEditorFocused(editor)
    ) {
      return;
    }

    const sel = selectionGet(editor);
    const idx = sel?.focus.path[0];
    const blockKey = typeof idx === 'number' ? nodeKey(editor, [idx]) : null;

    if (!blockKey) return;

    const loc = introspector?.getPageOfBlock(blockKey) ?? null;
    let realPage = loc?.pageIndex ?? -1;

    if (!loc || loc.endPageIndex > loc.pageIndex) {
      const editable = getEditableElement(editor);
      const domSel = window.getSelection();

      if (editable && domSel && domSel.rangeCount > 0 && domSel.isCollapsed) {
        const range = domSel.getRangeAt(0);
        const caretRect =
          range.getClientRects()[0] ?? range.getBoundingClientRect();

        if (caretRect.height > 0) {
          const editRect = editable.getBoundingClientRect();
          const invScale =
            editRect.width > 0 && editable.offsetWidth > 0
              ? editable.offsetWidth / editRect.width
              : scale > 0
                ? 1 / scale
                : 1;

          realPage = findPageIndexForOffsetTop(
            layout.pages,
            (caretRect.top - editRect.top) * invScale
          );
        }
      }
      if (realPage < 0) {
        const blockEl = resolveDOMNode(editor, blockKey);

        if (blockEl) {
          realPage = findPageIndexForOffsetTop(layout.pages, blockEl.offsetTop);
        }
      }
    }

    if (realPage < 0) return;
    if (realPage === activePage) {
      lastCaretPageRef.current = activePage;
      return;
    }
    if (
      realPage === lastCaretPageRef.current ||
      shouldStayOnCurrentPage(realPage)
    ) {
      lastCaretPageRef.current = realPage;
      return;
    }
    lastCaretPageRef.current = realPage;
    jumpTo(realPage, { keepFocus: true });
  });

  React.useEffect(() => {
    let rafId = 0;
    const scheduleSync = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => syncCaretPage());
    };

    const unsubscribe = editor.subscribeCommit(({ changed }) => {
      if (changed.has('document')) {
        docEditTimeRef.current = performance.now();
        setDocVersion((prev) => prev + 1);
      }
      if (changed.has('document') || changed.has('selection')) {
        scheduleSync();
      }
    });

    if (paged) scheduleSync();

    return () => {
      cancelAnimationFrame(rafId);
      unsubscribe();
    };
  }, [editor, introspector, layout, paged]);

  const onKey = React.useEffectEvent((event: KeyboardEvent) => {
    const target =
      event.target instanceof HTMLElement
        ? event.target
        : event.target instanceof Node
          ? event.target.parentElement
          : null;
    const activeEl =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const isEditable = (el: HTMLElement | null) =>
      Boolean(
        el &&
        (el.isContentEditable ||
          el.closest('[contenteditable], input, textarea, select'))
      );
    const typing =
      isEditorFocused(editor) || isEditable(target) || isEditable(activeEl);
    const inBook =
      !target ||
      target === document.body ||
      rootRef.current?.contains(target) ||
      Boolean(target.closest('[data-book-portal="true"]'));

    if (!inBook || typeof event.key !== 'string') return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      setActiveOverlay('find');
      return;
    }
    if (event.key === 'Escape' && typing && !anyOverlayOpen) {
      blurEditorIfFocused();
      return;
    }
    if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (anyOverlayOpen || target?.closest('[role="dialog"], [role="slider"]')) {
      return;
    }

    const { key } = event;

    if (target?.closest('button') && (key === ' ' || key === 'Enter')) {
      return;
    }

    if (key === 'PageDown' && !event.shiftKey) {
      event.preventDefault();
      flip('next');
    } else if (key === 'PageUp' && !event.shiftKey) {
      event.preventDefault();
      flip('prev');
    } else if (!paged && !event.shiftKey && key === 'ArrowDown') {
      event.preventDefault();
      frameRef.current?.scrollBy({ behavior: 'smooth', top: 120 });
    } else if (!paged && !event.shiftKey && key === 'ArrowUp') {
      event.preventDefault();
      frameRef.current?.scrollBy({ behavior: 'smooth', top: -120 });
    } else if (
      !event.shiftKey &&
      (key === 'ArrowRight' || key === 'j' || key === ' ')
    ) {
      event.preventDefault();
      flip('next');
    } else if (
      (!event.shiftKey && (key === 'ArrowLeft' || key === 'k')) ||
      (event.shiftKey && key === ' ')
    ) {
      event.preventDefault();
      flip('prev');
    } else if (!event.shiftKey && key === 'g') {
      event.preventDefault();
      setActiveOverlay('jump');
    }
  });

  // Wheel and trackpad swipes turn pages instead of scrolling the clipped page.
  const wheelRef = React.useRef({ at: 0, delta: 0 });
  const onWheel = React.useEffectEvent((event: WheelEvent) => {
    if (!paged || event.ctrlKey || anyOverlayOpen) return;
    event.preventDefault();
    const wheel = wheelRef.current;

    if (wheel.delta === Number.POSITIVE_INFINITY) {
      if (event.timeStamp - wheel.at < 260) return;
      wheel.delta = 0;
    } else if (event.timeStamp - wheel.at > 250) {
      wheel.delta = 0;
    }
    wheel.at = event.timeStamp;
    if (turn) return;
    wheel.delta += event.deltaY + event.deltaX;
    if (Math.abs(wheel.delta) < 80) return;
    flip(wheel.delta > 0 ? 'next' : 'prev');
    wheel.delta = Number.POSITIVE_INFINITY;
  });

  React.useEffect(() => {
    const stageElement = stageRef.current;
    const handler = (event: WheelEvent) => onWheel(event);

    stageElement?.addEventListener('wheel', handler, { passive: false });

    return () => stageElement?.removeEventListener('wheel', handler);
  }, []);

  React.useEffect(() => {
    const handler = (event: KeyboardEvent) => onKey(event);

    window.addEventListener('keydown', handler);

    return () => window.removeEventListener('keydown', handler);
  }, []);

  const runRewrite = (preset: BookRewritePreset) => {
    setActiveOverlay(null);
    blurEditorIfFocused();
    if (stage.kind === 'cover') {
      dispatchStage({ type: 'reset' });
    }
    const children = valueChildren(valueGet(editor));
    let blockIndex = pickRewriteTarget(children, slices[activePage], preset);

    if (blockIndex < 0 && partnerIndex !== null) {
      blockIndex = pickRewriteTarget(children, slices[partnerIndex], preset);
    }
    if (blockIndex < 0) return;

    const basePageIndex =
      slices.length > 0
        ? findPageIndexForBlock(slices, blockIndex)
        : activePage;
    const baseEndBlockIndex = slices[basePageIndex]?.endBlockIndex ?? -1;

    setAcceptedReflow(null);
    setHighlightedReflow(null);
    decideBookRewrite(editor, 'reject', false);
    setRewriteSession((prev) => ({
      baseEndBlockIndex:
        pending && prev && prev.basePageIndex === basePageIndex
          ? prev.baseEndBlockIndex
          : baseEndBlockIndex,
      basePageIndex,
      basePages: pending && prev ? prev.basePages : pageCount,
      blockIndex,
    }));
    const updatedChildren = valueChildren(valueGet(editor));
    const before = nodePlainText(updatedChildren[blockIndex]);
    const replacementText =
      preset.id === 'expand-reflow' && pageCount > 1
        ? preset.replacement.replace(
            /\b638-page edition\b/,
            `${pageCount}-page edition`
          )
        : preset.replacement;
    const after =
      preset.id === 'expand-reflow'
        ? `${before} ${replacementText}`
        : replacementText;

    if (proposeBookRewrite(editor, blockIndex, after, preset.label)) {
      const page = findPageIndexForBlock(slices, blockIndex);

      if (slices.length > 0 && page !== activePage) jumpToBlock(blockIndex);
    }
  };

  const resolveRewrite = (action: 'accept' | 'reject') => {
    if (action === 'accept' && rewriteSession) {
      setAcceptedReflow({
        baseEndBlockIndex: rewriteSession.baseEndBlockIndex,
        basePages: rewriteSession.basePages,
        pageIndex: rewriteSession.basePageIndex,
      });
    } else if (action === 'reject') {
      setAcceptedReflow(null);
    }
    decideBookRewrite(editor, action);
    setRewriteSession(null);
  };

  const inspectReflow = () => {
    if (
      acceptedReflow &&
      acceptedCurrentEndBlock >= 0 &&
      acceptedReflow.baseEndBlockIndex > acceptedCurrentEndBlock
    ) {
      setHighlightedReflow({
        endBlock: acceptedReflow.baseEndBlockIndex,
        pageIndex: acceptedReflow.pageIndex + 1,
        startBlock: acceptedCurrentEndBlock + 1,
      });
    }
    setAcceptedReflow(null);
    flip('next');
  };

  const pickMatch = (match: FindMatch) => {
    setActiveOverlay(null);
    jumpToBlock(match.blockIndex, {
      selectEndOffset: match.endOffset,
      selectOffset: match.offset,
    });
  };

  const describePage = (pageIndex: number) => {
    const slice = slices[pageIndex];
    const anchorBlock =
      slice && slice.startBlockIndex >= 0
        ? slice.startBlockIndex
        : (slice?.firstCoveringBlockIndex ?? -1);
    const chapter = liveChapters[(slice?.chapterNumber ?? 1) - 1];
    let text = '';

    if (anchorBlock >= 0) {
      const children = valueChildren(valueGet(editor));
      const parts: string[] = [];
      let totalLen = 0;

      for (
        let i = anchorBlock;
        i < children.length && i <= anchorBlock + 3 && totalLen < 160;
        i += 1
      ) {
        const node = children[i];
        const raw = nodePlainText(node).replaceAll(/\s+/gu, ' ').trim();

        if (!raw) continue;
        const isHeading =
          (isElementNode(node) && node.type === 'heading') ||
          (i === anchorBlock &&
            (raw === slice?.chapterTitle ||
              (chapter !== undefined && i === chapter.blockIndex)));

        if (isHeading) {
          if (parts.length > 0) break;
          continue;
        }
        parts.push(raw);
        totalLen += raw.length + 1;
      }

      text = parts.join(' ').slice(0, 160) || chapter?.preview || '';
    }

    return {
      text,
      title: chapterTitleFor(pageIndex),
    };
  };

  const renderFace: RenderFace = (pageIndex, slot, interactive = false) => {
    if (pageIndex === null) {
      return slot === 'left' ? (
        <Bookplate
          asset={asset}
          loading={loading}
          pending={pending}
          reflowFollowUpLabel={reflowFollowUpLabel}
          totalWords={liveWordCount}
        />
      ) : (
        <div className="absolute inset-0 bg-(--book-paper)" />
      );
    }

    return (
      <div className="absolute inset-0 overflow-hidden bg-(--book-paper)">
        <PageMirror
          compact={compact}
          diffClassName={BOOK_DIFF_CLASS}
          editorFocused={editorFocused}
          interactive={interactive}
          key={pageIndex}
          margins={pageGeometry.margins}
          pageIndex={pageIndex}
          pages={pages}
          scale={scale}
          slices={slices}
          version={docVersion}
        />
        <RunningHead
          chapterTitle={chapterTitleFor(pageIndex)}
          hidden={openingPages.has(pageIndex)}
          pageIndex={pageIndex}
        />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-(--book-band-h,44px)">
          <BookFolio pageIndex={pageIndex} />
        </div>
        {spread && <SpineShade pageIndex={pageIndex} />}
      </div>
    );
  };

  const resolveSpreadPoint = (
    clientX: number,
    clientY: number
  ): { page: number; point: Point } | null => {
    const frame = frameRef.current;
    const editable = getEditableElement(editor);
    const partnerHost = partnerRef.current?.querySelector<HTMLElement>(
      '[data-book-mirror-host="true"]'
    );
    const frameRect = frame?.getBoundingClientRect();
    const partnerRect = partnerHost?.getBoundingClientRect();

    let usePartner = false;

    if (
      spread &&
      partnerIndex !== null &&
      partnerHost &&
      partnerRect &&
      frameRect
    ) {
      const partnerIsRight = partnerRect.left >= frameRect.left;

      usePartner = partnerIsRight
        ? clientX >= partnerRect.left
        : clientX <= partnerRect.right;
    }

    if (usePartner && partnerHost && partnerIndex !== null) {
      const partnerBlocks = Array.from(partnerHost.children).filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement && child.dataset.editorNode === 'element'
      );
      const point = resolvePointInBlocks(
        editor,
        partnerHost.ownerDocument,
        partnerBlocks,
        clientX,
        clientY
      );

      if (point) return { page: partnerIndex, point };
    }
    if (editable && frameRect) {
      const liveBlocks = resolvePageBlockElements(editor, slices, activePage);
      const point = resolvePointInBlocks(
        editor,
        editable.ownerDocument,
        liveBlocks,
        clientX,
        clientY,
        frameRect
      );

      if (point) return { page: activePage, point };
    }

    return null;
  };

  const handleSpreadPointerDown = (
    event: React.PointerEvent<HTMLDivElement>,
    originSide: 'live' | 'partner'
  ) => {
    if (!paged || turn || coverMode || event.button !== 0) return;
    const target = event.target instanceof HTMLElement ? event.target : null;

    if (target?.closest('[data-book-edge="true"], button, a')) return;
    if (originSide === 'partner' && partnerIndex === null) return;

    dragCleanupRef.current?.();
    const resolved = resolveSpreadPoint(event.clientX, event.clientY);

    if (!resolved) return;

    const existingSelection = selectionGet(editor);
    const existingAnchorPage = existingSelection
      ? findPageIndexForBlock(slices, existingSelection.anchor.path[0] ?? 0)
      : -1;
    const existingOnVisibleSpread =
      existingAnchorPage === activePage ||
      (partnerIndex !== null && existingAnchorPage === partnerIndex);
    const isShiftExtend = Boolean(
      event.shiftKey &&
      editorFocused &&
      existingSelection &&
      existingOnVisibleSpread
    );
    let anchor =
      isShiftExtend && existingSelection
        ? existingSelection.anchor
        : resolved.point;
    let focus = resolved.point;
    let originGranularity: {
      end: Point;
      kind: 'block' | 'word';
      start: Point;
    } | null = null;

    const expandGranular = (
      point: Point,
      kind: 'block' | 'word'
    ): { end: Point; start: Point } | null => {
      const idx = point.path[0] ?? 0;
      const modelBlock = valueChildren(valueGet(editor))[idx];

      if (!modelBlock || !isElementNode(modelBlock)) return null;
      const plain = nodeText(modelBlock);

      if (kind === 'block') {
        const start = blockPoint(modelBlock, idx, 0);
        const end = blockPoint(modelBlock, idx, plain.length);

        return start && end ? { end, start } : null;
      }
      const offset = blockCharOffset(modelBlock, point);
      const [wStart, wEnd] = expandWordOffsets(plain, offset);
      const start = blockPoint(modelBlock, idx, wStart);
      const end = blockPoint(modelBlock, idx, wEnd);

      return start && end ? { end, start } : null;
    };

    const now = performance.now();
    const prevClick = clickStreakRef.current;
    const isRepeat =
      !event.shiftKey &&
      prevClick.page === resolved.page &&
      now - prevClick.time < 500 &&
      Math.hypot(event.clientX - prevClick.x, event.clientY - prevClick.y) < 12;
    const clickCount = isRepeat ? Math.min(3, prevClick.count + 1) : 1;

    clickStreakRef.current = {
      count: clickCount,
      page: resolved.page,
      time: now,
      x: event.clientX,
      y: event.clientY,
    };

    if (!isShiftExtend && clickCount >= 2) {
      const kind: 'block' | 'word' = clickCount >= 3 ? 'block' : 'word';
      const range = expandGranular(resolved.point, kind);

      if (range) {
        anchor = range.start;
        focus = range.end;
        originGranularity = { end: range.end, kind, start: range.start };
      }
    }

    const lockPagedScrollTop = () => {
      const frame = frameRef.current;

      if (frame && Math.abs(frame.scrollTop - expectedTopRef.current) > 1) {
        frame.scrollTop = expectedTopRef.current;
      }
    };

    const takeOver =
      originSide === 'partner' ||
      event.shiftKey ||
      event.pointerType !== 'touch';

    if (takeOver) {
      event.preventDefault();
      if (!editor.state.readOnly) {
        editor.update((tx) => {
          selectionSet(tx, { anchor, focus });
        });
      }
      focusEditor(editor);
      lockPagedScrollTop();
    }

    const anchorPage = isShiftExtend ? existingAnchorPage : resolved.page;

    isMouseSelectingRef.current = true;
    const { pointerId } = event;
    let tookOver = takeOver;
    let latestPage = resolved.page;

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const liveRect = (
        livePageRef.current ?? frameRef.current
      )?.getBoundingClientRect();

      if (!tookOver && liveRect) {
        const partnerIsRight = liveLeft === 0;
        const crossedIntoPartner =
          spread &&
          partnerIndex !== null &&
          (partnerIsRight
            ? moveEvent.clientX >= liveRect.right
            : moveEvent.clientX <= liveRect.left);
        const outsideVertically =
          moveEvent.clientY < liveRect.top ||
          moveEvent.clientY > liveRect.bottom;

        if (!crossedIntoPartner && !outsideVertically) return;
        tookOver = true;
      }

      moveEvent.preventDefault();
      const next = resolveSpreadPoint(moveEvent.clientX, moveEvent.clientY);

      if (!next) return;
      latestPage = next.page;
      if (originGranularity) {
        const targetRange = expandGranular(next.point, originGranularity.kind);

        if (pointCompare(next.point, originGranularity.start) < 0) {
          anchor = originGranularity.end;
          focus = targetRange?.start ?? next.point;
        } else {
          anchor = originGranularity.start;
          focus = targetRange?.end ?? next.point;
        }
      } else {
        focus = next.point;
      }
      if (!editor.state.readOnly) {
        editor.update((tx) => {
          selectionSet(tx, { anchor, focus });
        });
      }
      lockPagedScrollTop();
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      isMouseSelectingRef.current = false;
      dragCleanupRef.current = null;
    };

    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      cleanup();
      if (originSide === 'partner' && partnerIndex !== null) {
        const finalSel = selectionGet(editor);
        const isCollapsed =
          !finalSel || pointCompare(finalSel.anchor, finalSel.focus) === 0;
        const entirelyOnPartner =
          isCollapsed ||
          (anchorPage === partnerIndex &&
            latestPage === partnerIndex &&
            resolved.page === partnerIndex);

        if (entirelyOnPartner) {
          lastCaretPageRef.current = partnerIndex;
          setActivePage(partnerIndex);
        }
        focusEditor(editor);
        lockPagedScrollTop();
      } else if (tookOver) {
        if (!editor.state.readOnly) {
          editor.update((tx) => {
            selectionSet(tx, { anchor, focus });
          });
        }
        focusEditor(editor);
        lockPagedScrollTop();
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const edgeStrip = (side: 'left' | 'right', hasVisibleArrow = false) => {
    const direction: BookFlipDirection = side === 'left' ? 'prev' : 'next';

    return (
      <>
        {hasVisibleArrow ? (
          <div
            aria-hidden
            className={cn(
              'absolute top-0 bottom-10 z-10 w-5 cursor-pointer',
              side === 'left' ? 'left-0' : 'right-0'
            )}
            data-book-edge="true"
            onClick={() => flip(direction)}
            onMouseDown={(event) => event.preventDefault()}
          />
        ) : (
          <button
            aria-label={direction === 'next' ? 'Next page' : 'Previous page'}
            className={cn(
              'absolute top-0 bottom-10 z-10 w-5 cursor-pointer outline-none',
              side === 'left' ? 'left-0' : 'right-0'
            )}
            data-book-edge="true"
            tabIndex={-1}
            type="button"
            onClick={() => flip(direction)}
            onMouseDown={(event) => event.preventDefault()}
          />
        )}
        <div
          aria-hidden
          className={cn(
            'group absolute bottom-0 z-10 size-9 cursor-grab touch-none active:cursor-grabbing',
            side === 'left' ? 'left-0' : 'right-0'
          )}
          data-book-edge="true"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            flip(direction, {
              pointerId: event.pointerId,
              startX: event.clientX,
            });
          }}
        >
          <span
            className={cn(
              'absolute bottom-0 size-0 shadow-[0_0_6px_rgb(0_0_0/0.18)] transition-[width,height] duration-200 group-hover:size-4',
              side === 'left'
                ? 'left-0 bg-[linear-gradient(45deg,var(--book-desk)_50%,color-mix(in_oklab,var(--book-paper),black_9%)_50%)]'
                : 'right-0 bg-[linear-gradient(315deg,var(--book-desk)_50%,color-mix(in_oklab,var(--book-paper),black_9%)_50%)]'
            )}
          />
        </div>
      </>
    );
  };

  const activeChapter = slices[activePage]?.chapterNumber ?? 1;
  const featuredChapter = liveChapters[55];
  const hasNextPage =
    getAdjacentBookTarget(activePage, pageCount, mode, 'next') !== null;
  const showMobilePageNav =
    !spread && paged && !coverMode && !printing && !pending && activePage > 0;
  const showDeskPrevArrow = !compact && activePage > 0;
  const showDeskNextArrow = !compact && hasNextPage;

  return (
    <div
      className={cn(
        'flex h-full min-h-0 w-full flex-col bg-(--book-desk) print:block print:h-auto print:bg-white',
        dark && !printing && 'dark'
      )}
      data-slot="book-studio"
      lang="en"
      ref={rootRef}
      style={
        {
          '--book-accent': printing ? '#8c3b2b' : theme.accent,
          '--book-band-h': compact ? '38px' : '54px',
          '--book-cap-ul': compact ? '3px' : '4.5px',
          '--book-desk': printing ? '#ffffff' : theme.deskBg,
          '--book-edge': theme.edgeLine,
          '--book-folio-pb': compact ? '12px' : '20px',
          '--book-head-pt': compact ? '14px' : '24px',
          '--book-ink': printing ? '#111111' : theme.inkText,
          '--book-muted': printing ? '#555555' : theme.inkMuted,
          '--book-pad-x': compact ? '26px' : '46px',
          '--book-paper': printing ? '#ffffff' : theme.paperBg,
          '--book-serif': BOOK_SERIF,
          ...DIFF_COLORS[printing ? 'ivory' : themeId],
        } as React.CSSProperties
      }
    >
      <div
        className={cn(
          'relative z-30 flex h-12 shrink-0 items-center gap-0.5 border-b px-1.5 sm:h-11 sm:gap-1 sm:px-3 print:hidden',
          dark
            ? 'dark border-[#2d2a26] bg-[#181614] text-[#e8e2d7]'
            : 'bg-background'
        )}
      >
        <Button
          aria-label={
            coverMode === 'closed' ? 'Open the cover' : 'Close the cover'
          }
          className={iconButton}
          disabled={
            !paged || coverMode === 'opening' || coverMode === 'closing'
          }
          size="icon"
          variant="ghost"
          onClick={() => {
            if (coverMode === 'closed') {
              dispatchStage({ type: 'open-cover' });
              return;
            }
            pendingBlockJumpRef.current = null;
            if (activePage > 4) setReturnTo(activePage);
            if (activePage !== 0) setActivePage(0);
            dispatchStage({ type: 'close-cover' });
          }}
          onMouseDown={(event) => event.preventDefault()}
        >
          <BookIcon />
        </Button>
        <div className="hidden min-w-0 flex-col leading-none md:flex">
          <span
            className={cn(
              'truncate font-serif text-sm',
              themeId === 'night' && 'text-[#e8e2d7]'
            )}
          >
            {asset.title}
          </span>
          <span
            className={cn(
              'mt-0.5 text-[10px]',
              themeId === 'night' ? 'text-[#9a9286]' : 'text-muted-foreground',
              loadError && 'text-destructive'
            )}
          >
            {loadError
              ? `${loadError}, showing Chapter I only`
              : loading
                ? 'Loading 61 chapters…'
                : 'Jane Austen · live Plate document'}
          </span>
        </div>
        <Popover open={jumpOpen} onOpenChange={setOverlayOpen('jump')}>
          <PopoverTrigger asChild>
            <Button
              className={cn(
                'ms-1 h-7 rounded-full px-2.5 text-xs font-medium tabular-nums',
                themeId === 'night' &&
                  'border-[#3a352e] bg-[#24211d] text-[#e8e2d7] hover:bg-[#2d2924] hover:text-[#e8e2d7]'
              )}
              size="sm"
              variant="outline"
              onMouseDown={(event) => event.preventDefault()}
            >
              {`p. ${displayPage + 1} of ${pageCount}`}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className={cn('w-56 p-3', dark && 'dark')}
            data-book-portal="true"
          >
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const input = new FormData(event.currentTarget).get('page');
                const raw = typeof input === 'string' ? input.trim() : '';

                if (!raw) return;
                const parsed = Number(raw);

                if (!Number.isFinite(parsed)) return;
                setActiveOverlay(null);
                jumpTo(parsed - 1);
              }}
            >
              <Input
                aria-label="Page number"
                autoFocus
                className="h-8"
                defaultValue={String(displayPage + 1)}
                max={pageCount}
                min={1}
                name="page"
                required
                type="number"
              />
              <Button size="sm" type="submit">
                Go
              </Button>
            </form>
            <p className="mt-2 text-[11px] text-muted-foreground">
              Press <kbd className="font-mono">G</kbd> anywhere to jump.
            </p>
          </PopoverContent>
        </Popover>
        {activePulse && (
          <span className="hidden shrink-0 animate-in rounded-full bg-(--book-accent)/10 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-(--book-accent) tabular-nums fade-in-0 zoom-in-95 sm:inline-flex">
            {`${activePulse.from} → ${activePulse.to} pages`}
          </span>
        )}
        {returnTo !== null && returnTo !== activePage && (
          <Button
            aria-label={`Back to p. ${returnTo + 1}`}
            className="h-7 shrink-0 rounded-full px-2 text-xs text-muted-foreground"
            size="sm"
            variant="ghost"
            onClick={() => {
              jumpTo(returnTo);
              setReturnTo(null);
            }}
            onMouseDown={(event) => event.preventDefault()}
          >
            <CornerUpLeftIcon />
            <span className="hidden sm:inline">{`Back to p. ${returnTo + 1}`}</span>
            <span className="sm:hidden">{`p. ${returnTo + 1}`}</span>
          </Button>
        )}
        <div className="ms-auto flex shrink-0 items-center gap-0.5">
          {pending && !showInlineReview && !showMobileDockReview && (
            <div className="me-1 hidden items-center gap-0.5 rounded-full border bg-background p-0.5 sm:flex">
              <Button
                className="h-6 rounded-full px-2 text-xs"
                size="sm"
                onClick={() => resolveRewrite('accept')}
                onMouseDown={(event) => event.preventDefault()}
              >
                <CheckIcon /> Accept
              </Button>
              <Button
                className="h-6 rounded-full px-2 text-xs"
                size="sm"
                variant="ghost"
                onClick={() => resolveRewrite('reject')}
                onMouseDown={(event) => event.preventDefault()}
              >
                <XIcon /> Reject
              </Button>
            </div>
          )}
          <Button
            aria-label="Undo"
            className={cn(iconButton, !canUndo && 'hidden sm:inline-flex')}
            disabled={!canUndo}
            size="icon"
            variant="ghost"
            onClick={() => undo()}
            onMouseDown={(event) => event.preventDefault()}
          >
            <Undo2Icon />
          </Button>
          <Popover open={rewriteOpen} onOpenChange={setOverlayOpen('rewrite')}>
            <PopoverTrigger asChild>
              <Button
                aria-label="Rewrite with AI"
                className="extend-touch-target h-9 shrink-0 gap-1.5 px-2.5 text-muted-foreground hover:text-foreground data-[state=open]:bg-accent sm:h-8"
                size="sm"
                variant="ghost"
                onMouseDown={(event) => event.preventDefault()}
              >
                <PlateAiIcon />
                <span
                  className={cn(
                    returnTo !== null ? 'hidden sm:inline' : 'inline'
                  )}
                >
                  Rewrite
                </span>
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className={cn('w-80 p-1', dark && 'dark')}
              data-book-portal="true"
            >
              <p className="px-2 pt-1.5 pb-1 text-[11px] text-muted-foreground">
                Tracked suggestions — accept or reject inline.
              </p>
              {BOOK_REWRITE_PRESETS.map((preset) => (
                <button
                  className="block w-full rounded-md px-2 py-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                  key={preset.id}
                  type="button"
                  onClick={() => runRewrite(preset)}
                >
                  <span className="block text-sm font-medium">
                    {preset.label}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {preset.description}
                  </span>
                </button>
              ))}
            </PopoverContent>
          </Popover>
          <Popover open={findOpen} onOpenChange={setOverlayOpen('find')}>
            <PopoverTrigger asChild>
              <Button
                aria-label="Find in book"
                className={iconButton}
                size="icon"
                variant="ghost"
                onMouseDown={(event) => event.preventDefault()}
              >
                <SearchIcon />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className={cn('w-[22rem] p-0', dark && 'dark')}
              data-book-portal="true"
            >
              <div className="p-2">
                <Input
                  aria-label="Find in book"
                  autoFocus
                  className="h-8"
                  placeholder="Find in Pride and Prejudice"
                  value={findQuery}
                  onChange={(event) => setFindQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return;
                    const found = findBookMatches(
                      editor,
                      valueGet(editor),
                      findQuery,
                      1
                    );
                    const first = found.matches[0];

                    if (!first) return;
                    event.preventDefault();
                    pickMatch(first);
                  }}
                />
              </div>
              {findOpen && (
                <FindResults
                  onPick={pickMatch}
                  query={deferredQuery}
                  slices={slices}
                />
              )}
            </PopoverContent>
          </Popover>
          <Button
            aria-label="Contents"
            className={cn(iconButton, 'hidden sm:inline-flex')}
            size="icon"
            variant="ghost"
            onClick={() => setActiveOverlay('toc')}
            onMouseDown={(event) => event.preventDefault()}
          >
            <ListIcon />
          </Button>
          <div className="mx-1 hidden items-center rounded-md border p-0.5 sm:flex">
            {(
              [
                ['spread', <BookOpenIcon key="spread" />, 'Two-page spread'],
                ['single', <FileTextIcon key="single" />, 'Single page'],
                [
                  'scroll',
                  <ScrollTextIcon key="scroll" />,
                  'Continuous scroll',
                ],
              ] as ReadonlyArray<[BookViewMode, React.ReactNode, string]>
            ).map(([id, icon, label]) => (
              <Button
                aria-label={label}
                aria-pressed={mode === id}
                className={cn(
                  'size-7 text-muted-foreground',
                  mode === id && 'bg-accent text-foreground'
                )}
                disabled={
                  id === 'spread' &&
                  stageSize.width > 0 &&
                  stageSize.width < SPREAD_MIN_WIDTH
                }
                key={id}
                size="icon"
                variant="ghost"
                onClick={() => {
                  blurEditorIfFocused();
                  dispatchStage({ type: 'reset' });
                  setPreferredMode(id);
                }}
                onMouseDown={(event) => event.preventDefault()}
              >
                {icon}
              </Button>
            ))}
          </div>
          <div className="hidden items-center gap-1 px-1 md:flex">
            {BOOK_PAPER_THEMES.map((option) => (
              <button
                aria-label={`${option.label} paper`}
                aria-pressed={option.id === themeId}
                className={cn(
                  'size-4 rounded-full border border-foreground/25 shadow-xs outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring',
                  option.id === themeId &&
                    'ring-2 ring-ring ring-offset-1 ring-offset-background'
                )}
                key={option.id}
                style={{ backgroundColor: option.swatch }}
                title={option.label}
                type="button"
                onClick={() => setThemeId(option.id)}
                onMouseDown={(event) => event.preventDefault()}
              />
            ))}
          </div>
          <Popover open={exportOpen} onOpenChange={setOverlayOpen('export')}>
            <PopoverTrigger asChild>
              <Button
                className={iconButton}
                size="icon"
                variant="ghost"
                onMouseDown={(event) => event.preventDefault()}
              >
                <MoreHorizontalIcon className="sm:hidden" />
                <ShareIcon className="max-sm:hidden" />
                <span className="sr-only sm:hidden">Export and more</span>
                <span className="sr-only max-sm:hidden">Export</span>
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className={cn('w-64 p-1', dark && 'dark')}
              data-book-portal="true"
            >
              <button
                className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none sm:hidden"
                type="button"
                onClick={() => setActiveOverlay('toc')}
              >
                <ListIcon className="size-4 text-muted-foreground" /> Contents
              </button>
              <div className="flex items-center justify-between gap-2 border-y px-2 py-2 sm:hidden">
                <span className="text-xs text-muted-foreground">View</span>
                <div className="flex items-center gap-0.5 rounded-md border p-0.5">
                  {(
                    [
                      ['single', 'Single'],
                      ['scroll', 'Scroll'],
                    ] as ReadonlyArray<[BookViewMode, string]>
                  ).map(([id, label]) => (
                    <button
                      aria-pressed={mode === id}
                      className={cn(
                        'extend-touch-target rounded px-2 py-0.5 text-xs',
                        mode === id
                          ? 'bg-accent text-foreground'
                          : 'text-muted-foreground'
                      )}
                      key={id}
                      type="button"
                      onClick={() => {
                        blurEditorIfFocused();
                        dispatchStage({ type: 'reset' });
                        setPreferredMode(id);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 border-b px-2 py-2 md:hidden">
                <span className="text-xs text-muted-foreground">Paper</span>
                <div className="flex items-center gap-1.5">
                  {BOOK_PAPER_THEMES.map((option) => (
                    <button
                      aria-label={`${option.label} paper`}
                      aria-pressed={option.id === themeId}
                      className={cn(
                        'extend-touch-target size-4 rounded-full border border-foreground/25 shadow-xs',
                        option.id === themeId &&
                          'ring-2 ring-ring ring-offset-1 ring-offset-background'
                      )}
                      key={option.id}
                      style={{ backgroundColor: option.swatch }}
                      type="button"
                      onClick={() => setThemeId(option.id)}
                    />
                  ))}
                </div>
              </div>
              <button
                className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent"
                type="button"
                onClick={() => {
                  setActiveOverlay(null);
                  setPrinting(true);
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => {
                      window.print();
                      window.setTimeout(() => setPrinting(false), 0);
                    })
                  );
                }}
              >
                <PrinterIcon className="size-4 text-muted-foreground" /> Print
                book PDF
              </button>
              <p className="border-t px-2 pt-2 pb-1.5 text-xs text-muted-foreground">
                Self-hosted, zero-network PDF export ships with{' '}
                <a
                  className="font-medium text-foreground underline-offset-2 hover:underline"
                  href="https://platejs.org/pricing"
                  rel="noreferrer"
                  target="_blank"
                >
                  Plate Business
                </a>
                .
              </p>
            </PopoverContent>
          </Popover>
        </div>
      </div>
      {pending && !showInlineReview && !showMobileDockReview && (
        <div
          className={cn(
            'relative z-30 flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 sm:hidden print:hidden',
            dark
              ? 'dark border-[#2d2a26] bg-[#181614] text-[#e8e2d7]'
              : 'bg-background'
          )}
        >
          <span className="truncate text-xs text-muted-foreground">
            Rewrite suggestion
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              className="h-6 rounded-full px-2.5 text-xs"
              size="sm"
              onClick={() => resolveRewrite('accept')}
              onMouseDown={(event) => event.preventDefault()}
            >
              <CheckIcon /> Accept
            </Button>
            <Button
              className="h-6 rounded-full px-2.5 text-xs"
              size="sm"
              variant="ghost"
              onClick={() => resolveRewrite('reject')}
              onMouseDown={(event) => event.preventDefault()}
            >
              <XIcon /> Reject
            </Button>
          </div>
        </div>
      )}

      <div
        className="relative z-20 min-h-0 flex-1 overflow-x-clip print:static print:overflow-visible"
        ref={stageRef}
      >
        <div
          className={cn(
            paged && !printing
              ? 'absolute top-1/2 left-1/2 print:static print:transform-none'
              : 'absolute inset-0 print:static'
          )}
          data-page-zoom={paged && !printing ? scale : 1}
          ref={bookRef}
          style={
            paged && !printing
              ? {
                  height: pageH,
                  transform: formatBookTransform(
                    scale,
                    initialCoverShiftPx(stage, spread)
                  ),
                  width: pagesWidth,
                }
              : undefined
          }
        >
          <div
            className="pointer-events-none absolute inset-0 print:hidden"
            data-slot="book-back-chrome"
          >
            {paged && !printing && !coverMode && (
              <PageStack
                activePage={activePage}
                disabled={activePage === 0}
                layers={stacks.leftLayers}
                pageCount={pageCount}
                side="left"
                width={stacks.leftWidthPx}
                onScrub={(delta) => jumpTo(activePage + delta)}
              />
            )}
            {paged && !printing && (
              <PageStack
                activePage={activePage}
                disabled={coverMode !== null || activePage >= pageCount - 1}
                layers={stacks.rightLayers}
                pageCount={pageCount}
                side="right"
                width={stacks.rightWidthPx}
                onScrub={(delta) => jumpTo(activePage + delta)}
              />
            )}
            {paged && !printing && (
              <div
                className="absolute inset-y-0 shadow-[0_14px_30px_-14px_rgb(0_0_0/0.36),0_2px_6px_rgb(0_0_0/0.1)] print:hidden"
                data-slot="book-shadow"
                style={
                  isCoverShadowConfined(stage, spread)
                    ? { left: pageW, width: pageW }
                    : { insetInline: 0 }
                }
              />
            )}
          </div>
          <div
            className={cn(
              'print:static print:h-auto print:w-auto print:overflow-visible print:opacity-100 print:[clip-path:none]',
              paged && !printing
                ? 'absolute top-0 h-(--page-h) w-(--page-w) overflow-hidden'
                : 'absolute inset-0',
              isLivePageHidden(stage, paged, printing, spread, liveLeft) &&
                'opacity-0 [clip-path:inset(50%)]'
            )}
            ref={livePageRef}
            role="presentation"
            style={
              paged && !printing
                ? ({
                    '--page-h': `${pageH}px`,
                    '--page-w': `${pageW}px`,
                    left: liveLeft,
                  } as React.CSSProperties)
                : undefined
            }
            onPointerDown={(event) => handleSpreadPointerDown(event, 'live')}
          >
            <EditorContainer
              className={cn(
                'print:static print:h-auto print:w-auto print:overflow-visible',
                paged && !printing
                  ? 'h-(--page-h) flex-none overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
                  : 'h-full w-full overflow-y-auto py-8'
              )}
              ref={frameRef}
              style={
                paged && !printing
                  ? { marginInline: -8, width: pageW + 16 }
                  : undefined
              }
              onScroll={(event) => {
                const frame = event.currentTarget;

                if (paged) {
                  if (Math.abs(frame.scrollTop - expectedTopRef.current) > 1) {
                    frame.scrollTop = expectedTopRef.current;
                  }
                  return;
                }

                if (
                  pendingBlockJumpRef.current &&
                  lastProgrammaticScrollTopRef.current !== null &&
                  Math.abs(
                    frame.scrollTop - lastProgrammaticScrollTopRef.current
                  ) > 40
                ) {
                  pendingBlockJumpRef.current = null;
                  lastProgrammaticScrollTopRef.current = null;
                }

                cancelAnimationFrame(scrollRafRef.current);
                scrollRafRef.current = requestAnimationFrame(() => {
                  if (pagedRef.current) return;
                  const zoom = fitZoomRef.current > 0 ? fitZoomRef.current : 1;
                  const probe =
                    (frame.scrollTop -
                      offsetRef.current +
                      frame.clientHeight * 0.3) /
                    zoom;
                  const scrollPages = layout?.pages ?? [];
                  const atBottom =
                    frame.scrollTop + frame.clientHeight >=
                    frame.scrollHeight - 4;
                  let found = atBottom
                    ? Math.max(0, scrollPages.length - 1)
                    : 0;

                  if (!atBottom) {
                    while (
                      found + 1 < scrollPages.length &&
                      (scrollPages[found + 1]?.top ?? 0) <= probe
                    ) {
                      found += 1;
                    }
                  }
                  if (found !== activePage) setActivePage(found);
                });
              }}
            >
              <PlateView
                features={editorViewFeatures}
                aria-label={`${asset.title} by ${asset.author}`}
                className={cn(
                  'relative w-full cursor-text select-text overflow-x-hidden whitespace-pre-wrap break-words selection:bg-(--book-accent)/22 focus-visible:outline-none [print-color-adjust:exact]',
                  getBookTypeClass(compact),
                  'caret-(--book-accent)'
                )}
                disableDefaultStyles
                spellCheck={false}
              />
            </EditorContainer>
          </div>
          <div
            className="pointer-events-none absolute inset-0 print:hidden"
            data-slot="book-front-chrome"
          >
            {spread && !coverMode && !printing && (
              <div
                className={cn(
                  'pointer-events-auto absolute inset-y-0 print:hidden',
                  partnerIndex !== null && 'cursor-text'
                )}
                ref={partnerRef}
                role="presentation"
                style={{ left: pageW - liveLeft, width: pageW }}
                onPointerDown={(event) =>
                  handleSpreadPointerDown(event, 'partner')
                }
              >
                {partnerIndex === null && spreadState.spreadIndex === 0 ? (
                  <Bookplate
                    asset={asset}
                    loading={loading}
                    pending={pending}
                    reflowFollowUpLabel={reflowFollowUpLabel}
                    totalWords={liveWordCount}
                    onFeaturedChapter={() =>
                      featuredChapter !== undefined &&
                      jumpToBlock(featuredChapter.blockIndex)
                    }
                    onInspectReflow={inspectReflow}
                    onRewrite={() => {
                      const preset = BOOK_REWRITE_PRESETS[0];

                      if (preset) runRewrite(preset);
                    }}
                  />
                ) : (
                  renderFace(
                    partnerIndex,
                    liveLeft === 0 ? 'right' : 'left',
                    true
                  )
                )}
              </div>
            )}
            {paged &&
              !printing &&
              (!cover || cover.phase !== 'closed' || cover.revealed) && (
                <div
                  className={cn(
                    'pointer-events-none absolute top-0 z-[5] h-(--page-h) w-(--page-w) print:hidden',
                    cover?.phase === 'closing' &&
                      spread &&
                      liveLeft === 0 &&
                      'invisible'
                  )}
                  style={
                    {
                      '--page-h': `${pageH}px`,
                      '--page-w': `${pageW}px`,
                      left: liveLeft,
                    } as React.CSSProperties
                  }
                >
                  <RunningHead
                    chapterTitle={chapterTitleFor(activePage)}
                    hidden={openingPages.has(activePage)}
                    pageIndex={activePage}
                  />
                  {showInlineReview && (
                    <div
                      className="pointer-events-auto absolute z-20 flex items-center gap-0.5 rounded-full border border-border/80 bg-background/95 p-0.5 font-sans shadow-sm backdrop-blur-xs print:hidden"
                      data-slot="book-inline-review"
                      style={{
                        bottom: compact ? 6 : 14,
                        ...(activePage % 2 === 1
                          ? { right: pageGeometry.margins.right }
                          : { left: pageGeometry.margins.left }),
                      }}
                    >
                      <Button
                        className="h-6 rounded-full px-2.5 text-xs"
                        size="sm"
                        onClick={() => resolveRewrite('accept')}
                        onMouseDown={(event) => event.preventDefault()}
                      >
                        <CheckIcon /> Accept
                      </Button>
                      <Button
                        className="h-6 rounded-full px-2.5 text-xs"
                        size="sm"
                        variant="ghost"
                        onClick={() => resolveRewrite('reject')}
                        onMouseDown={(event) => event.preventDefault()}
                      >
                        <XIcon /> Reject
                      </Button>
                      {rewriteReflowLabel && (
                        <span className="border-s border-border/70 ps-2 pe-2.5 text-[11px] font-medium whitespace-nowrap text-(--book-accent) tabular-nums">
                          {rewriteReflowLabel}
                        </span>
                      )}
                    </div>
                  )}
                  {showReflowNote && (
                    <div
                      aria-hidden
                      className="pointer-events-none absolute rounded-e-[3px] border-s-2 border-(--book-accent) bg-(--book-accent)/9 mix-blend-multiply dark:mix-blend-screen print:hidden"
                      data-slot="book-reflow-highlight"
                      ref={reflowHighlightRef}
                      style={{
                        display: 'none',
                        left: pageGeometry.margins.left - 8,
                        right: pageGeometry.margins.right - 4,
                      }}
                    />
                  )}
                  {showReflowNote && highlightedReflow && (
                    <div
                      className="pointer-events-none absolute z-20 flex items-center rounded-full border border-(--book-edge) bg-(--book-paper)/95 px-2.5 py-1 font-sans text-[11px] font-medium whitespace-nowrap text-(--book-accent) tabular-nums shadow-xs print:hidden"
                      data-slot="book-reflow-note"
                      style={{
                        bottom: compact ? 8 : 14,
                        ...(activePage % 2 === 1
                          ? { right: pageGeometry.margins.right }
                          : { left: pageGeometry.margins.left }),
                      }}
                    >
                      {`${highlightedCount} ${highlightedCount === 1 ? 'paragraph' : 'paragraphs'} moved from p. ${highlightedReflow.pageIndex}`}
                    </div>
                  )}
                  {spread && <SpineShade pageIndex={activePage} />}
                </div>
              )}
            {paged && spread && !coverMode && !printing && (
              <div
                className={cn(
                  'pointer-events-none absolute inset-y-0 left-1/2 z-[6] w-px -translate-x-1/2 print:hidden',
                  dark ? 'bg-white/10' : 'bg-black/10'
                )}
              />
            )}
            {paged && !turn && !coverMode && !printing && (
              <>
                <div
                  className="pointer-events-none absolute inset-y-0 left-0 z-10 *:pointer-events-auto print:hidden"
                  style={{ width: pageW }}
                >
                  {edgeStrip('left', showDeskPrevArrow || showMobilePageNav)}
                </div>
                {hasNextPage && (
                  <div
                    className="pointer-events-none absolute inset-y-0 right-0 z-10 *:pointer-events-auto print:hidden"
                    style={{ width: pageW }}
                  >
                    {edgeStrip('right', showDeskNextArrow || showMobilePageNav)}
                  </div>
                )}
                {showDeskPrevArrow && (
                  <button
                    aria-label="Previous page"
                    className="pointer-events-auto absolute top-1/2 z-10 flex size-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-(--book-edge) bg-(--book-paper)/90 text-(--book-muted) shadow-xs transition-colors hover:border-(--book-ink)/25 hover:bg-(--book-paper) hover:text-(--book-ink) focus-visible:ring-2 focus-visible:ring-(--book-accent) focus-visible:outline-none active:scale-[0.97] print:hidden"
                    data-book-edge="true"
                    style={{ left: -58 }}
                    type="button"
                    onClick={() => flip('prev')}
                    onMouseDown={(event) => event.preventDefault()}
                  >
                    <ChevronLeftIcon className="size-4" />
                  </button>
                )}
                {showDeskNextArrow && (
                  <button
                    aria-label="Next page"
                    className="pointer-events-auto absolute top-1/2 z-10 flex size-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-(--book-edge) bg-(--book-paper)/90 text-(--book-muted) shadow-xs transition-colors hover:border-(--book-ink)/25 hover:bg-(--book-paper) hover:text-(--book-ink) focus-visible:ring-2 focus-visible:ring-(--book-accent) focus-visible:outline-none active:scale-[0.97] print:hidden"
                    data-book-edge="true"
                    style={{ right: -58 }}
                    type="button"
                    onClick={() => flip('next')}
                    onMouseDown={(event) => event.preventDefault()}
                  >
                    <ChevronRightIcon className="size-4" />
                  </button>
                )}
              </>
            )}
            {paged && turn && !printing && (
              <TurnLayer
                key={turn.id}
                pageCount={pageCount}
                pageHeight={pageH}
                pageWidth={pageW}
                renderFace={renderFace}
                scale={scale}
                spread={spread}
                turn={turn}
                onDisplayPageChange={(pageIndex) =>
                  setTurnDisplay({ id: turn.id, page: pageIndex })
                }
                onSettle={(committed) => {
                  setTurnDisplay(null);
                  if (committed) {
                    setActivePage(turn.to);
                    if (
                      highlightedReflow &&
                      turn.to !== highlightedReflow.pageIndex
                    ) {
                      setHighlightedReflow(null);
                    }
                  }
                  dispatchStage({ type: 'settle-turn' });
                }}
              />
            )}
            {paged && cover && !printing && (
              <CoverLayer
                asset={asset}
                bookRef={bookRef}
                drag={cover.drag}
                key={`${cover.phase}:${cover.drag ? cover.drag.pointerId : 'auto'}`}
                loading={loading}
                mode={cover.phase}
                pageWidth={pageW}
                pending={pending}
                reflowFollowUpLabel={reflowFollowUpLabel}
                scale={scale}
                spread={spread}
                totalWords={liveWordCount}
                onOpenStart={() => dispatchStage({ type: 'reveal-cover' })}
                onSettle={(open) =>
                  dispatchStage({ open, type: 'settle-cover' })
                }
              />
            )}
          </div>
        </div>
      </div>

      {!spread && paged && !coverMode && !printing && (
        <div className="relative z-10 flex shrink-0 items-center justify-center px-3 pt-0.5 pb-2 print:hidden">
          {showMobileDockReview ? (
            <div
              className="flex h-9 items-center gap-0.5 rounded-full border border-border/80 bg-background/95 p-1 font-sans shadow-sm backdrop-blur-xs"
              data-slot="book-inline-review"
            >
              <Button
                className="h-7 rounded-full px-3 text-xs"
                size="sm"
                onClick={() => resolveRewrite('accept')}
                onMouseDown={(event) => event.preventDefault()}
              >
                <CheckIcon /> Accept
              </Button>
              <Button
                className="h-7 rounded-full px-3 text-xs"
                size="sm"
                variant="ghost"
                onClick={() => resolveRewrite('reject')}
                onMouseDown={(event) => event.preventDefault()}
              >
                <XIcon /> Reject
              </Button>
              {rewriteReflowLabel && (
                <span className="border-s border-border/70 ps-2.5 pe-2.5 text-xs font-medium whitespace-nowrap text-(--book-accent) tabular-nums">
                  {rewriteReflowLabel}
                </span>
              )}
            </div>
          ) : activePage === 0 ? (
            <Button
              className="h-9 rounded-full bg-(--book-ink) px-4 text-xs font-medium text-(--book-paper) shadow-sm hover:bg-(--book-ink)/90"
              size="sm"
              onClick={() => {
                if (reflowFollowUpLabel) {
                  inspectReflow();
                  return;
                }
                const preset = BOOK_REWRITE_PRESETS[0];

                if (preset) runRewrite(preset);
              }}
              onMouseDown={(event) => event.preventDefault()}
            >
              {reflowFollowUpLabel ?? (
                <>
                  <PlateAiIcon /> Rewrite Page 1 &amp; watch reflow
                </>
              )}
            </Button>
          ) : (
            <div className="flex h-9 items-center gap-0.5 rounded-full border border-(--book-edge) bg-(--book-paper)/95 p-1 font-sans shadow-xs">
              <Button
                aria-label="Previous page"
                className="h-7 rounded-full px-3 text-xs text-(--book-ink) hover:bg-(--book-ink)/8"
                size="sm"
                variant="ghost"
                onClick={() => flip('prev')}
                onMouseDown={(event) => event.preventDefault()}
              >
                <ChevronLeftIcon className="size-3.5" /> Prev
              </Button>
              <span className="h-3.5 w-px bg-(--book-edge)" />
              <Button
                aria-label="Next page"
                className="h-7 rounded-full px-3 text-xs text-(--book-ink) hover:bg-(--book-ink)/8"
                disabled={!hasNextPage}
                size="sm"
                variant="ghost"
                onClick={() => flip('next')}
                onMouseDown={(event) => event.preventDefault()}
              >
                Next <ChevronRightIcon className="size-3.5" />
              </Button>
            </div>
          )}
        </div>
      )}

      <ForeEdgeScrubber
        activePage={displayPage}
        chapterPageIndices={chapterPageIndices}
        chapters={asset.chapters}
        dark={dark}
        describePage={describePage}
        pageCount={pageCount}
        onCommit={jumpTo}
        onStep={(direction) => flip(direction)}
      />

      <Sheet open={tocOpen} onOpenChange={setOverlayOpen('toc')}>
        <SheetContent
          className={cn('w-[380px] gap-0 p-0 sm:max-w-[380px]', dark && 'dark')}
          data-book-portal="true"
          side="left"
        >
          <SheetHeader className="border-b">
            <SheetTitle className="font-serif text-lg font-normal">
              Contents
            </SheetTitle>
            <SheetDescription className="tabular-nums">
              {`${asset.chapters.length} chapters · ${pageCount} pages · live page numbers`}
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {tocOpen &&
              liveChapters.map((chapter, index) => {
                const page = chapterPageIndices[index] ?? 0;

                return (
                  <button
                    aria-current={
                      chapter.number === activeChapter ? 'true' : undefined
                    }
                    className="group flex w-full items-baseline gap-3 rounded-md px-2.5 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=true]:bg-accent"
                    key={chapter.id}
                    type="button"
                    onClick={() => {
                      setActiveOverlay(null);
                      jumpToBlock(chapter.blockIndex);
                    }}
                  >
                    <span className="w-11 shrink-0 font-serif text-xs text-muted-foreground group-aria-[current=true]:font-medium group-aria-[current=true]:text-(--book-accent)">
                      {chapter.roman}
                    </span>
                    <span className="line-clamp-2 min-w-0 flex-1 font-serif text-[13px] leading-snug">
                      {chapter.preview.replace(/\s*(?:\.{3}|…)\s*$/u, '')}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {page + 1}
                    </span>
                  </button>
                );
              })}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

let cachedBookAsset: BookDocumentAsset | null = null;

async function loadBookAsset(signal: AbortSignal): Promise<BookDocumentAsset> {
  if (cachedBookAsset) {
    return cachedBookAsset;
  }

  const response = await fetch(BOOK_ASSET_URL, { signal });

  if (!response.ok) {
    throw new Error(`Book request failed (${response.status})`);
  }

  const text = await response.text();

  if (!text.trim()) {
    throw new Error('Empty book payload');
  }

  const loaded = JSON.parse(text) as BookDocumentAsset;
  cachedBookAsset = loaded;

  return loaded;
}

/** Live, editable 600+ page book: one paginated Plate document read as a physical spread. */
export function BookStudioWorkspace() {
  const [asset, setAsset] =
    React.useState<BookDocumentAsset>(BOOK_INITIAL_EXCERPT);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const controller = new AbortController();

    loadBookAsset(controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) setAsset(loaded);
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError') ||
          (error instanceof Error && error.name === 'AbortError')
        ) {
          return;
        }
        setLoadError(
          error instanceof Error ? error.message : 'Book request failed'
        );
      });

    return () => {
      controller.abort();
    };
  }, []);

  const editor = useCreateEditor(
    {
      initialValue: toEditorValue(asset),
      plugins: BOOK_PLUGINS,
      userId: 'book-reader',
    },
    [asset]
  );

  return (
    <EditorRoot editor={editor}>
      <BookReader
        asset={asset}
        key={asset === BOOK_INITIAL_EXCERPT ? 'seed' : 'full'}
        loadError={loadError}
        loading={asset === BOOK_INITIAL_EXCERPT && !loadError}
      />
    </EditorRoot>
  );
}
