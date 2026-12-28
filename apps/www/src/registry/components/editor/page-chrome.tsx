'use client';

import { cn } from 'cn';
import {
  ChevronDownIcon,
  FileTextIcon,
  HashIcon,
  ListOrderedIcon,
  RefreshCwIcon,
  ScissorsIcon,
  ScrollTextIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import {
  focusEditor,
  getEditableElement,
  nodesInsert,
  resolveEventRange,
  rootsCreate,
  rootsReplace,
  selectionSet,
  fieldGet,
  indexGet,
  valueGet,
  hasPlugin,
  getPluginStore,
  provide,
  injectFacet,
  slotFacet,
} from 'platejs';
import { AuthoredPlugin, authoredView } from 'platejs/authored';
import { getActiveElement, isComposingKeyEvent } from 'platejs/dom';
import {
  type PageChromeConfig,
  type PageLineNumbersConfig,
  type PagelessWidthPreset,
  type WatermarkLayout,
  DEFAULT_LINE_NUMBERS_CONFIG,
  DEFAULT_WATERMARK_CONFIG,
  INLINE_CAPTION_LABELS,
  PAGELESS_WIDTH_PRESETS,
  PAGELESS_WIDTH_PX,
  UNRESOLVED_CROSS_REF_LABEL,
  collectPageChromePrintStoryRootKeys,
  compilePageChromeBrowserPrintCss,
  formatCrossRefLabel,
  isInlineCaptionKind,
  isSafeCoverImageUrl,
  projectPageSettingsFromSectionBreaks,
  resolvePageHeaderFooterRoots,
  resolvePageNumberDisplay,
  type PageChromeSectionBreakEntry,
  DEFAULT_PAGE_SETTINGS,
  PAGE_PRESETS,
  PageBreakPlugin,
  pageBreakInsert,
  type PageNumberPosition,
  type PageSectionSettings,
  type PageSettings,
  normalizePageMargins,
  pageSettingsCodec,
  paginationPageField,
  paginationGetPage,
  paginationSetPage,
} from 'platejs/pagination';
import {
  type PageBox,
  PageOverlay,
  type PageOverlayProps,
  type PaginationContentProps,
  type PaginationRenderPageProps,
  PaginationContent,
  PaginationPlugin,
  useIsInsidePagination,
  useLayoutIntrospector,
  usePageLayout,
  usePageOfBlock,
  paginationSetEnabled,
  paginationSetPageGap,
} from 'platejs/pagination/react';
import {
  BookmarkPlugin as PlateBookmarkPlugin,
  PageFlowPlugin as PlatePageFlowPlugin,
  type Editor,
  type EditorElementProps,
  PlateView,
  EditorElement,
  useEditor,
  useEditorIndex,
  useEditorReadOnly,
  useEditorSelector,
  useForeignSurface,
  useModelEditor,
  usePath,
  reactRenderFacet,
  withReactExtensions,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
import { BookmarkOverlay } from '@/registry/components/editor/bookmark-toolbar-button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { editorViewFeatures } from '@/registry/components/editor/editor';

import {
  BaseCrossRefPlugin,
  BaseInlineCaptionPlugin,
  BaseSectionBreakPlugin,
  BaseTableOfCaptionsPlugin,
  PAGE_CHROME_BOOKMARK_TARGET_PLUGINS,
  PAGE_CHROME_PRINT_CSS,
  applyPageNumberSettings,
  createPageChromeFieldNode,
  getCaptionBookmark,
  getCaptionNumber,
  hasPageNumberField,
  insertSectionBreak,
  pageChromePrintRootsIndex,
  pageChromeSectionBreaksIndex,
  pageChromeStoryRootIndex,
  readPageChromeIndex,
  refreshPageChrome,
  removePageNumbers,
  removeStoryArea,
  sectionLineNumbersFromBreaks,
  transformPageChromeBookmarkProps,
  updateSectionBreak,
} from './page-chrome-plugin';
import {
  StoryPreview,
  describeSectionBreak,
  watermarkImageSrc,
} from './page-chrome-shell';

export const SectionBreakPlugin = BaseSectionBreakPlugin;
export const PageFlowPlugin = PlatePageFlowPlugin;
export const BookmarkPlugin = withReactExtensions(PlateBookmarkPlugin, () => [
  PlateBookmarkPlugin.configure({
    targetPlugins: [...PAGE_CHROME_BOOKMARK_TARGET_PLUGINS],
  }),
  provide(injectFacet, {
    inject: {
      isBlock: true,
      nodeProps: {
        nodeKey: 'bookmark',
        transformProps: transformPageChromeBookmarkProps,
      },
    },
    pluginKey: PlateBookmarkPlugin.key,
  }),
  provide(reactRenderFacet, {
    pluginKey: PlateBookmarkPlugin.key,
    render: { readsDocument: true },
    type: PlateBookmarkPlugin.key,
  }),
  provide(slotFacet, {
    component: BookmarkOverlay,
    name: 'afterEditable',
    pluginKey: PlateBookmarkPlugin.key,
  }),
]);
export const InlineCaptionPlugin = withReactExtensions(
  BaseInlineCaptionPlugin,
  () => [
    provide(reactRenderFacet, {
      pluginKey: BaseInlineCaptionPlugin.key,
      render: { readsDocument: true },
      type: BaseInlineCaptionPlugin.key,
    }),
  ]
);
export const CrossRefPlugin = withReactExtensions(BaseCrossRefPlugin, () => [
  provide(reactRenderFacet, {
    pluginKey: BaseCrossRefPlugin.key,
    render: { readsDocument: true },
    type: BaseCrossRefPlugin.key,
  }),
]);
export const TableOfCaptionsPlugin = withReactExtensions(
  BaseTableOfCaptionsPlugin,
  () => [
    provide(reactRenderFacet, {
      pluginKey: BaseTableOfCaptionsPlugin.key,
      render: { readsDocument: true },
      type: BaseTableOfCaptionsPlugin.key,
    }),
  ]
);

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
  printLayout: boolean;
  watermark: NonNullable<PageChromeConfig['watermark']>;
}>;
/** View-only chrome held by `PageChromeWorkspace`. */
export type PageChromeState = ChromeState;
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
  printLayout: true,
  watermark: DEFAULT_WATERMARK_CONFIG,
};
const LINE_PITCH_PX = 24;

const PageChromeContext = React.createContext<{
  active: ActiveStory | null;
  chrome: ChromeState;
  pageNumbersOpen: boolean;
  setActive: React.Dispatch<React.SetStateAction<ActiveStory | null>>;
  setChrome: (patch: Partial<ChromeState>) => void;
  setPageNumbersOpen: React.Dispatch<React.SetStateAction<boolean>>;
}>({
  active: null,
  chrome: DEFAULT_CHROME,
  pageNumbersOpen: false,
  setActive: () => {},
  setChrome: () => {},
  setPageNumbersOpen: () => {},
});

export const usePageChrome = () => React.use(PageChromeContext);

/**
 * Holds view-only chrome (watermark, Pageless width, cover, line numbers).
 * `onChromeChange` receives each committed change, e.g. to persist it.
 */
export function PageChromeWorkspace({
  children,
  initialChrome,
  onChromeChange,
}: {
  children: React.ReactNode;
  initialChrome?: PageChromeConfig;
  onChromeChange?: (chrome: PageChromeState) => void;
}) {
  const [chrome, setChromeState] = React.useState<ChromeState>(() => ({
    cover: initialChrome?.cover ?? null,
    lineNumbers: initialChrome?.lineNumbers ?? DEFAULT_LINE_NUMBERS_CONFIG,
    pagelessWidth: initialChrome?.pagelessWidth ?? 'medium',
    printLayout: true,
    watermark: initialChrome?.watermark ?? DEFAULT_WATERMARK_CONFIG,
  }));
  const [active, setActive] = React.useState<ActiveStory | null>(null);
  const [pageNumbersOpen, setPageNumbersOpen] = React.useState(false);
  const onChromeChangeRef = React.useRef(onChromeChange);
  const notifiedChromeRef = React.useRef(chrome);

  React.useLayoutEffect(() => {
    onChromeChangeRef.current = onChromeChange;
  });

  React.useEffect(() => {
    if (notifiedChromeRef.current === chrome) return;
    notifiedChromeRef.current = chrome;
    onChromeChangeRef.current?.(chrome);
  }, [chrome]);

  const value = React.useMemo(
    () => ({
      active,
      chrome,
      pageNumbersOpen,
      setActive,
      setChrome: (patch: Partial<ChromeState>) =>
        setChromeState((prev) => ({ ...prev, ...patch })),
      setPageNumbersOpen,
    }),
    [active, chrome, pageNumbersOpen]
  );

  return <PageChromeContext value={value}>{children}</PageChromeContext>;
}

const NOOP_SUBSCRIBE = () => () => {};

const usePageSettings = (): PageSettings => {
  const editor = useEditor();
  const persisted = useEditorSelector(
    (e) => {
      if (!hasPlugin(e, PaginationPlugin)) return null;
      try {
        return fieldGet(e, paginationPageField);
      } catch {
        return null;
      }
    },
    { dependsOn: paginationPageField }
  );
  const storePage = React.useSyncExternalStore(
    hasPlugin(editor, PaginationPlugin)
      ? getPluginStore(editor, PaginationPlugin).subscribe
      : NOOP_SUBSCRIBE,
    () =>
      hasPlugin(editor, PaginationPlugin)
        ? getPluginStore(editor, PaginationPlugin).get('page')
        : DEFAULT_PAGE_SETTINGS,
    () =>
      hasPlugin(editor, PaginationPlugin)
        ? getPluginStore(editor, PaginationPlugin).get('page')
        : DEFAULT_PAGE_SETTINGS
  );
  return persisted ?? storePage;
};

/** Point a story slot at its root, creating the root on first use. */
export function ensureStoryRoots(
  editor: Editor,
  slot: 'default' | 'even' | 'first',
  patch: Partial<PageSettings> = {}
) {
  if (!hasPlugin(editor, PaginationPlugin)) return;
  const fallback = paginationGetPage(editor);
  editor.update((tx) => {
    const page = tx.getField(paginationPageField) ?? fallback;
    const roots = tx.getValue().roots ?? {};
    for (const area of ['header', 'footer'] as const) {
      const key = `${area}:${slot}` as const;
      if (roots[key] === undefined) {
        rootsCreate(tx, key, [{ children: [{ text: '' }], type: 'paragraph' }]);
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

export function PageChromeStoryEditor({
  area,
  differentFirstPage = false,
  label,
  pageCount,
  pageIndex,
  pageNumber,
  rootKey,
  slot = 'default',
}: {
  area: StoryArea;
  differentFirstPage?: boolean;
  label: string;
  pageCount: number;
  pageIndex: number;
  pageNumber?: number | null;
  rootKey: string;
  slot?: 'default' | 'even' | 'first';
}) {
  const editor = useEditor();
  const modelEditor = useModelEditor();
  const { active, setActive, setPageNumbersOpen } = usePageChrome();
  const ref = React.useRef<HTMLDivElement>(null);
  const initialPoint =
    active?.area === area && active.pageIndex === pageIndex
      ? active.point
      : undefined;
  const consumedPointRef = React.useRef<StoryActivationPoint | null>(null);
  const effectivePageNumber =
    pageNumber === undefined ? pageIndex + 1 : pageNumber;

  const insertPageToken = (instruction: 'NUMPAGES' | 'PAGE') => {
    const fallbackValue =
      instruction === 'PAGE'
        ? String(effectivePageNumber ?? pageIndex + 1)
        : String(pageCount);
    const token = createPageChromeFieldNode(
      instruction,
      fallbackValue,
      `${area}_${slot}_${Date.now().toString(36)}`
    );

    modelEditor.update((tx) => {
      const selection = tx.selection();
      if (selection && (selection.root ?? tx['~state'].root) === rootKey) {
        nodesInsert(tx, token);
        return;
      }
      const existing = tx.getValue().roots?.[rootKey];
      const next = Array.isArray(existing)
        ? (structuredClone(existing) as Array<Record<string, unknown>>)
        : [];
      const last = next.at(-1);
      if (last && Array.isArray(last.children)) {
        last.children = [...last.children, token, { text: '' }];
      } else {
        next.push({
          children: [{ text: '' }, token, { text: '' }],
          type: 'paragraph',
        });
      }
      rootsReplace(tx, rootKey, next);
    });
    const editable =
      getEditableElement(modelEditor, rootKey) ??
      ref.current?.querySelector<HTMLElement>('[data-editor="true"]');
    editable?.focus({ preventScroll: true });
  };

  // Wait a microtask after layout so EditableBlockFlow's nested inline-void
  // portals (PAGE/NUMPAGES) mount and align before coordinate hit-testing.
  React.useLayoutEffect(() => {
    if (!initialPoint || consumedPointRef.current === initialPoint) {
      return undefined;
    }

    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || consumedPointRef.current === initialPoint) return;
      consumedPointRef.current = initialPoint;

      const editable =
        getEditableElement(modelEditor, rootKey) ??
        ref.current?.querySelector<HTMLElement>('[data-editor="true"]') ??
        null;
      if (!editable || !editable.isConnected) return;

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
      const range = resolveEventRange(modelEditor, {
        clientX,
        clientY,
        target: editable,
      });

      if (range) {
        if (!modelEditor.state.readOnly) {
          modelEditor.update((tx) => {
            selectionSet(tx, range);
          });
        }
        focusEditor(modelEditor, { preventScroll: true, root: rootKey });
        if (getActiveElement(editable.ownerDocument) !== editable) {
          editable.focus({ preventScroll: true });
        }
        return;
      }

      editable.focus({ preventScroll: true });
    });

    return () => {
      cancelled = true;
    };
  }, [initialPoint, modelEditor, rootKey]);

  // When the slot unmounts (Pageless, page gone) while focused, hand focus
  // back to the body text instead of dropping it on <body>.
  React.useLayoutEffect(() => {
    const node = ref.current;
    return () => {
      const ownerDocument = node?.ownerDocument ?? document;
      const activeBeforeUnmount = getActiveElement(ownerDocument);
      const hadFocus = Boolean(
        activeBeforeUnmount && node?.contains(activeBeforeUnmount)
      );
      queueMicrotask(() => {
        if (node?.isConnected) return;
        setActive((current) =>
          current?.area === area && current.pageIndex === pageIndex
            ? null
            : current
        );
        const activeAfterUnmount = getActiveElement(ownerDocument);
        if (
          hadFocus &&
          (!activeAfterUnmount || activeAfterUnmount === ownerDocument.body)
        ) {
          focusEditor(editor);
        }
      });
    };
  }, [area, editor, pageIndex, setActive]);

  return (
    <div
      className="flex min-w-0 flex-col gap-1"
      data-page-count={pageCount}
      data-page-number={
        effectivePageNumber === null ? '' : String(effectivePageNumber)
      }
      data-page-number-hidden={
        effectivePageNumber === null ? 'true' : undefined
      }
      data-slot="page-chrome-story-editor"
      ref={ref}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (
          next instanceof Element &&
          !event.currentTarget.contains(next) &&
          !next.closest(
            '[data-slot=page-chrome-setup],[data-slot=page-chrome-options],[data-slot=page-numbers-dialog],[role=menu],[role=dialog]'
          )
        ) {
          setActive(null);
        }
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className="truncate text-xs leading-4 font-medium text-muted-foreground select-none"
          data-slot="page-chrome-story-label"
        >
          {label}
          <span className="ml-1.5 text-muted-foreground/80">
            <kbd className="rounded border bg-muted px-1 font-sans text-[10px] leading-none">
              Esc
            </kbd>{' '}
            to return
          </span>
        </span>
        <div
          aria-label={`${area === 'header' ? 'Header' : 'Footer'} controls`}
          className="flex shrink-0 items-center gap-2"
          role="toolbar"
          tabIndex={-1}
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="inline-flex items-center gap-1.5">
            <Checkbox
              aria-label="Different first page"
              checked={differentFirstPage}
              className="size-3.5"
              id={`page-chrome-diff-first-${area}-${pageIndex}`}
              onCheckedChange={(checked) => {
                const nextOn = checked === true;
                if (nextOn) {
                  ensureStoryRoots(editor, 'first', {
                    differentFirstPage: true,
                  });
                } else {
                  if (!hasPlugin(editor, PaginationPlugin)) return;
                  const current = paginationGetPage(editor);
                  paginationSetPage(editor, {
                    ...current,
                    differentFirstPage: false,
                  });
                }
              }}
            />
            <Label
              className="hidden cursor-pointer text-xs leading-4 font-normal text-muted-foreground select-none sm:inline"
              htmlFor={`page-chrome-diff-first-${area}-${pageIndex}`}
            >
              Different first page
            </Label>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger>
              <Button
                aria-label={`${area === 'header' ? 'Header' : 'Footer'} options`}
                className="h-5 gap-0.5 px-1.5 text-xs text-muted-foreground"
                size="sm"
                type="button"
                variant="ghost"
              >
                Options
                <ChevronDownIcon className="size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-44"
              data-slot="page-chrome-options"
            >
              <DropdownMenuItem onSelect={() => setPageNumbersOpen(true)}>
                <ListOrderedIcon className="size-3.5" />
                Page numbers
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => insertPageToken('PAGE')}>
                <HashIcon className="size-3.5" />
                Insert page number
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => insertPageToken('NUMPAGES')}>
                <FileTextIcon className="size-3.5" />
                Insert page count
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  const current = hasPlugin(editor, PaginationPlugin)
                    ? paginationGetPage(editor)
                    : DEFAULT_PAGE_SETTINGS;
                  removeStoryArea(editor, area, slot, current);
                  setActive(null);
                  focusEditor(editor);
                }}
              >
                <Trash2Icon className="size-3.5" />
                Remove {area}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <PlateView
        features={editorViewFeatures}
        aria-label={label}
        autoFocus={!initialPoint}
        className="rounded-sm border border-primary/50 bg-background px-2 py-0.5 text-base/6 text-muted-foreground ring-2 ring-primary/20 outline-none sm:text-xs/5 pointer-coarse:text-base/6 [&_p]:m-0"
        root={rootKey}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return false;
          event.preventDefault();
          setActive(null);
          focusEditor(editor);
          return true;
        }}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      />
    </div>
  );
}

export function PageChromeStoryBand({
  area,
  props,
}: {
  area: StoryArea;
  props: ChromeRenderProps;
}) {
  const editor = useEditor();
  const isAuthoredPreview = useEditorSelector(
    (current) => {
      const view = hasPlugin(current, AuthoredPlugin)
        ? authoredView(current)
        : null;

      return view !== null && 'preview' in view;
    },
    { dependsOn: 'authored' }
  );
  const readOnly = useEditorReadOnly() || isAuthoredPreview;
  const introspector = useLayoutIntrospector();
  const { active, setActive } = usePageChrome();
  const { page, pageCount, settings } = props;
  const sectionIndex = props.sectionIndex ?? 0;
  const section = props.section ?? settings.sections?.[sectionIndex];
  const sectionPageIndex = props.sectionPageIndex ?? page.index;
  const resolved = resolvePageHeaderFooterRoots({
    pageIndex: page.index,
    pageSettings: settings,
    section,
    sectionPageIndex,
  });
  const numbering = resolvePageNumberDisplay({
    displayPageNumber: introspector?.getDisplayPageNumber(page.index),
    pageCount,
    pageIndex: page.index,
    pageSettings: settings,
    section,
    sectionPageIndex,
  });
  const rootKey = area === 'header' ? resolved.headerRoot : resolved.footerRoot;
  const nodes = useEditorIndex(pageChromeStoryRootIndex, rootKey ?? '');
  const margins = normalizePageMargins(section?.margins ?? settings.margins);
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
  const differentFirstPage = Boolean(
    section?.differentFirstPage ?? settings.differentFirstPage
  );

  const activateBand = (event?: React.MouseEvent<HTMLElement>) => {
    if (readOnly) return;
    if (!rootKey) ensureStoryRoots(editor, resolved.slot);
    setActive({
      area,
      pageIndex: page.index,
      ...(event ? { point: getStoryActivationPoint(event) } : {}),
    });
  };

  const isEmptyIdle = !editing && !nodes;

  return (
    <div
      className={cn(
        'group/story relative flex h-full flex-col',
        editing
          ? area === 'header'
            ? 'justify-end pt-2 pb-1.5'
            : 'justify-start pt-1.5 pb-2'
          : area === 'header'
            ? 'justify-end pt-2 pb-4'
            : 'justify-start pt-4 pb-2'
      )}
      data-slot={`page-chrome-${area}`}
      data-state={editing ? 'editing' : 'idle'}
      style={{ paddingLeft: margins.left, paddingRight: margins.right }}
      onDoubleClick={(event) => {
        if (editing || readOnly) return;
        event.stopPropagation();
        activateBand();
      }}
    >
      {editing ? (
        <PageChromeStoryEditor
          area={area}
          differentFirstPage={differentFirstPage}
          label={label}
          pageCount={pageCount}
          pageIndex={page.index}
          pageNumber={numbering.pageNumber}
          rootKey={rootKey}
          slot={resolved.slot}
        />
      ) : isEmptyIdle && readOnly ? null : (
        <button
          aria-label={`Edit ${label}`}
          className={cn(
            'cursor-text rounded-sm text-start text-xs leading-5 text-muted-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent',
            isEmptyIdle
              ? cn(
                  'absolute opacity-0 transition-[opacity,background-color] group-hover/story:opacity-100 focus-visible:opacity-100',
                  area === 'header' ? 'bottom-4' : 'top-4'
                )
              : 'w-full'
          )}
          disabled={readOnly}
          style={
            isEmptyIdle
              ? { left: margins.left, right: margins.right }
              : undefined
          }
          type="button"
          onClick={(event) => event.stopPropagation()}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            activateBand(event);
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {nodes ? (
            <StoryPreview
              nodes={nodes}
              page={numbering.pageNumber}
              pageCount={pageCount}
            />
          ) : (
            <span>Add {label}</span>
          )}
        </button>
      )}
    </div>
  );
}

function PageSurface({
  breaks,
  pageColor,
  props,
  surfaceClassName,
  surfaceProps,
}: {
  breaks: readonly PageChromeSectionBreakEntry[];
  pageColor?: string | null;
  props: ChromeRenderProps;
  surfaceClassName?: string;
  surfaceProps?: React.HTMLAttributes<HTMLDivElement> &
    Readonly<Record<`data-${string}`, string | undefined>>;
}) {
  const { chrome } = usePageChrome();
  const { page } = props;
  const sectionIndex = props.sectionIndex ?? 0;
  const own = sectionLineNumbersFromBreaks(breaks, sectionIndex);
  const lineNumbers = own ?? chrome.lineNumbers;
  const lines = Math.max(
    0,
    Math.floor(page.contentRect.height / LINE_PITCH_PX)
  );
  const pageInRun =
    lineNumbers.restart === 'continuous'
      ? page.index
      : lineNumbers.restart === 'newSection'
        ? (props.sectionPageIndex ?? page.index)
        : 0;
  const first = lineNumbers.start + pageInRun * lines;
  const watermark = watermarkImageSrc(chrome.watermark);
  const {
    className: surfacePropsClassName,
    style: surfacePropsStyle,
    ...restSurfaceProps
  } = surfaceProps ?? {};

  return (
    <div
      {...restSurfaceProps}
      className={cn(
        'relative size-full overflow-hidden',
        surfaceClassName ??
          'rounded-[3px] bg-background shadow-sm ring-1 ring-border/80 dark:bg-card dark:shadow-md dark:shadow-black/30 dark:ring-border',
        surfacePropsClassName
      )}
      style={{
        ...surfacePropsStyle,
        ...(pageColor ? { backgroundColor: pageColor } : undefined),
      }}
    >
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
          style={{
            left: Math.max(page.contentRect.left - 40, 4),
            top: page.contentRect.top,
          }}
        >
          {Array.from({ length: lines }, (_, line) => first + line).map((n) => (
            <li key={n}>{n % lineNumbers.step === 0 ? n : ' '}</li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** Configures dynamic page numbers: Header/Footer position, first-page visibility, and starting number. */
export function PageNumbersDialog({
  onOpenChange,
  open: openProp,
}: {
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
} = {}) {
  const { pageNumbersOpen, setPageNumbersOpen } = usePageChrome();
  const open = openProp ?? pageNumbersOpen;
  const setOpen = onOpenChange ?? setPageNumbersOpen;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {open ? <PageNumbersDialogBody onClose={() => setOpen(false)} /> : null}
    </Dialog>
  );
}

function PageNumbersDialogBody({ onClose }: { onClose: () => void }) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const page = usePageSettings();

  const existingRoots = useEditorSelector(
    (e) => {
      const { roots } = valueGet(e);
      const hasHeaderNum = hasPageNumberField(
        roots?.[page.headerRoots?.default ?? 'header:default']
      );
      const hasFooterNum = hasPageNumberField(
        roots?.[page.footerRoots?.default ?? 'footer:default']
      );
      return { hasFooterNum, hasHeaderNum };
    },
    {
      dependsOn: 'document',
      equalityFn: (a, b) =>
        a.hasHeaderNum === b.hasHeaderNum && a.hasFooterNum === b.hasFooterNum,
    }
  );

  const initialPosition: PageNumberPosition =
    page.pageNumbering?.position ??
    (existingRoots.hasHeaderNum && !existingRoots.hasFooterNum
      ? 'header'
      : 'footer');
  const initialShowOnFirstPage = page.pageNumbering?.showOnFirstPage ?? true;
  const initialStartAt = page.pageNumbering?.startAt ?? 1;

  const [position, setPosition] =
    React.useState<PageNumberPosition>(initialPosition);
  const [showOnFirstPage, setShowOnFirstPage] = React.useState(
    initialShowOnFirstPage
  );
  const [startAtInput, setStartAtInput] = React.useState(
    String(initialStartAt)
  );

  const parsedStartAt = Number.parseInt(startAtInput, 10);
  const validStartAt =
    Number.isSafeInteger(parsedStartAt) &&
    parsedStartAt >= 0 &&
    parsedStartAt <= 99_999;
  const previewStart = validStartAt ? parsedStartAt : 1;
  const firstPreviewLabel = showOnFirstPage ? String(previewStart) : null;
  const secondPreviewLabel = String(previewStart + 1);
  const hasExisting =
    existingRoots.hasHeaderNum ||
    existingRoots.hasFooterNum ||
    page.pageNumbering !== undefined;

  const handleApply = () => {
    if (!validStartAt || readOnly) return;
    applyPageNumberSettings(editor, {
      fallbackPage: page,
      position,
      showOnFirstPage,
      startAt: parsedStartAt,
    });
    onClose();
  };

  return (
    <DialogContent className="sm:max-w-[380px]" data-slot="page-numbers-dialog">
      <DialogHeader>
        <DialogTitle>Page numbers</DialogTitle>
        <DialogDescription>
          Choose where page numbers appear and how numbering starts.
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-4 py-1">
        <div className="space-y-1.5">
          <Label className="text-xs font-medium">Position</Label>
          <div
            aria-label="Page number position"
            className="grid h-8 w-full grid-cols-2 items-center rounded-lg bg-muted p-[3px] text-muted-foreground"
            role="group"
          >
            {(['header', 'footer'] as const).map((option) => {
              const active = position === option;

              return (
                <button
                  key={option}
                  aria-pressed={active}
                  className={cn(
                    'inline-flex h-[calc(100%-1px)] items-center justify-center rounded-md border border-transparent px-1.5 py-0.5 text-sm font-medium whitespace-nowrap outline-none transition-[color,background-color,border-color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
                    active
                      ? 'bg-background text-foreground shadow-sm dark:border-input dark:bg-input/30 dark:text-foreground'
                      : 'text-foreground/60 hover:text-foreground dark:text-muted-foreground dark:hover:text-foreground'
                  )}
                  disabled={readOnly}
                  type="button"
                  onClick={() => setPosition(option)}
                >
                  {option === 'header' ? 'Header' : 'Footer'}
                </button>
              );
            })}
          </div>
        </div>
        <Row label="Show on first page">
          <Switch
            aria-label="Show on first page"
            checked={showOnFirstPage}
            disabled={readOnly}
            onCheckedChange={setShowOnFirstPage}
          />
        </Row>
        <Row label="Start at">
          <Input
            aria-label="Start at"
            className="h-8 w-24 text-end text-base tabular-nums sm:text-xs pointer-coarse:text-base"
            disabled={readOnly}
            inputMode="numeric"
            max={99_999}
            min={0}
            type="number"
            value={startAtInput}
            onChange={(event) => setStartAtInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || isComposingKeyEvent(event)) return;
              event.preventDefault();
              handleApply();
            }}
          />
        </Row>
        {!validStartAt && (
          <p className="text-xs text-destructive">
            Enter a whole number between 0 and 99999.
          </p>
        )}
        <div
          aria-hidden="true"
          className="grid grid-cols-2 gap-3 rounded-lg border bg-muted/30 p-3"
        >
          {[
            { label: firstPreviewLabel, title: 'Page 1' },
            { label: secondPreviewLabel, title: 'Page 2' },
          ].map((item) => (
            <div
              className="flex h-20 flex-col justify-between rounded-sm border bg-background p-2 shadow-2xs"
              key={item.title}
            >
              <div className="flex h-3 items-center justify-end text-[10px] font-medium text-foreground tabular-nums">
                {position === 'header' ? (item.label ?? '') : ''}
              </div>
              <div className="space-y-1">
                <div className="h-1 w-4/5 rounded-full bg-muted-foreground/20" />
                <div className="h-1 w-3/5 rounded-full bg-muted-foreground/15" />
              </div>
              <div className="flex h-3 items-center justify-end text-[10px] font-medium text-foreground tabular-nums">
                {position === 'footer' ? (item.label ?? '') : ''}
              </div>
            </div>
          ))}
        </div>
      </div>
      <DialogFooter className="flex-row items-center justify-between gap-2">
        {hasExisting ? (
          <Button
            disabled={readOnly}
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => {
              removePageNumbers(editor, page);
              onClose();
            }}
          >
            Remove
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button size="sm" type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={readOnly || !validStartAt}
            size="sm"
            type="button"
            onClick={handleApply}
          >
            Apply
          </Button>
        </div>
      </DialogFooter>
    </DialogContent>
  );
}

export type PageChromeOverlayProps = Omit<PageOverlayProps, 'dataSlot'>;

/**
 * Zoom-invariant overlay slot bound to the active page's rendered content box
 * (or sheet box). Automatically portals out of ancestor CSS zoom/transform
 * containers and mirrors header/footer story-editing dimming state.
 */
export function PageChromeOverlay({
  className,
  ...props
}: PageChromeOverlayProps) {
  const { active } = usePageChrome();

  return (
    <PageOverlay
      {...props}
      className={cn(
        'pointer-events-none z-20 print:hidden',
        active && 'opacity-55 transition-opacity duration-150',
        className
      )}
      data-story-editing={active ? active.area : undefined}
      dataSlot="page-chrome-overlay"
    />
  );
}

export type PageChromeContentProps = PaginationContentProps &
  Readonly<{
    constrainPagelessWidth?: boolean;
    extraStyle?: string;
    pageColor?: string | null;
    pageSurfaceClassName?: string;
    pageSurfaceProps?: React.HTMLAttributes<HTMLDivElement> &
      Readonly<Record<`data-${string}`, string | undefined>>;
    /** Optional zoom-invariant overlay rendered inside the active page's visible content box. */
    renderOverlay?: (box: PageBox) => React.ReactNode;
  }>;

/**
 * `PaginationPlugin` `wrapContent` slot: Paged headers/footers with one
 * editable story at a time, watermark, line numbers, and Pageless width and
 * cover. Sections re-derive from `sectionBreak` blocks on every edit.
 */
export function PageChromeContent({
  children,
  constrainPagelessWidth = true,
  extraStyle,
  fitToContainer = true,
  matchRoot,
  pageColor,
  pageSurfaceClassName,
  pageSurfaceProps,
  renderOverlay,
  ...rest
}: PageChromeContentProps) {
  const insidePagination = useIsInsidePagination();
  const currentRoot = useEditorSelector((e) => e.state.root ?? 'main');
  const isMatched = matchRoot ? matchRoot(currentRoot) : currentRoot === 'main';

  if (insidePagination || !isMatched) {
    return <>{children}</>;
  }

  return (
    <PageChromeMainContent
      {...rest}
      constrainPagelessWidth={constrainPagelessWidth}
      currentRoot={currentRoot}
      extraStyle={extraStyle}
      fitToContainer={fitToContainer}
      matchRoot={matchRoot}
      pageColor={pageColor}
      pageSurfaceClassName={pageSurfaceClassName}
      pageSurfaceProps={pageSurfaceProps}
      renderOverlay={renderOverlay}
    >
      {children}
    </PageChromeMainContent>
  );
}

function PageChromeMainContent({
  children,
  constrainPagelessWidth = true,
  currentRoot,
  extraStyle,
  fitToContainer = true,
  matchRoot,
  pageColor,
  pageSurfaceClassName,
  pageSurfaceProps,
  renderOverlay,
  ...rest
}: PageChromeContentProps & { currentRoot: string }) {
  const editor = useEditor();
  const { active, chrome } = usePageChrome();
  const base = usePageSettings();
  const breaks = useEditorSelector(
    editor,
    (e) => indexGet(e, pageChromeSectionBreaksIndex, currentRoot),
    {
      dependsOn: { index: pageChromeSectionBreaksIndex, key: currentRoot },
      equalityFn: Object.is,
    }
  );
  const page = React.useMemo(() => {
    if (currentRoot === 'main') {
      return projectPageSettingsFromSectionBreaks(breaks, base);
    }
    const { sections: _mainSections, ...tabBase } = base;
    return projectPageSettingsFromSectionBreaks(breaks, tabBase);
  }, [base, breaks, currentRoot]);
  const printRootKeys = React.useMemo(
    () => collectPageChromePrintStoryRootKeys(page).join('\0'),
    [page]
  );
  const printRoots = useEditorSelector(
    editor,
    (e) => indexGet(e, pageChromePrintRootsIndex, printRootKeys),
    {
      dependsOn: { index: pageChromePrintRootsIndex, key: printRootKeys },
      equalityFn: Object.is,
    }
  );
  const printCss = React.useMemo(
    () =>
      compilePageChromeBrowserPrintCss({
        pageSettings: page,
        roots: printRoots,
      }),
    [page, printRoots]
  );
  const layout = usePageLayout();
  const paged = layout !== null;
  const width = PAGELESS_WIDTH_PX[chrome.pagelessWidth];
  const { cover } = chrome;

  const containerStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    if (paged || width === null) return undefined;
    if (constrainPagelessWidth) return { maxWidth: width };
    return {
      '--page-chrome-pageless-width': `${width}px`,
    } as React.CSSProperties;
  }, [constrainPagelessWidth, paged, width]);

  return (
    <div
      className="relative mx-auto w-full min-w-0"
      data-layout={paged ? 'paged' : 'pageless'}
      data-pageless-width={chrome.pagelessWidth}
      data-print-layout={chrome.printLayout ? 'true' : 'false'}
      data-slot="page-chrome-content"
      data-story-editing={active ? active.area : undefined}
      style={containerStyle}
    >
      <style>{PAGE_CHROME_PRINT_CSS}</style>
      <style>{`@media screen { [data-slot="page-chrome-content"][data-story-editing] [data-editor-paged-id] { opacity: 0.55; transition: opacity 150ms ease; } [data-slot="page-chrome-content"][data-print-layout="false"] [data-editor-page-surface="true"] { box-shadow: none !important; border-bottom: 1px dashed var(--border, #cbd5e1) !important; } [data-slot="page-chrome-content"][data-print-layout="false"] [data-editor-page-gutter] { background: transparent !important; } }${extraStyle ? `\n${extraStyle}` : ''}`}</style>
      <style data-slot="page-chrome-print-style">{printCss}</style>
      {!paged && cover && isSafeCoverImageUrl(cover.url) ? (
        // oxlint-disable-next-line nextjs/no-img-element -- Copied UI renders the vetted cover URL without the Next image loader.
        <img
          alt={cover.alt ?? ''}
          className="mx-auto mb-6 h-44 w-full rounded-xl object-cover"
          src={cover.url}
          style={{
            ...(!constrainPagelessWidth && width !== null
              ? { maxWidth: width }
              : undefined),
            objectPosition: `50% ${(cover.focalY ?? 0.5) * 100}%`,
          }}
        />
      ) : null}
      <PaginationContent
        {...rest}
        fitToContainer={fitToContainer}
        matchRoot={matchRoot}
        page={page}
        printPageRule={false}
        renderFooter={(props) => (
          <PageChromeStoryBand area="footer" props={props} />
        )}
        renderHeader={(props) => (
          <PageChromeStoryBand area="header" props={props} />
        )}
        renderPage={(props) => (
          <PageSurface
            breaks={breaks}
            pageColor={pageColor}
            props={props}
            surfaceClassName={pageSurfaceClassName}
            surfaceProps={pageSurfaceProps}
          />
        )}
      >
        {children}
      </PaginationContent>
      <PageNumbersDialog />
      {renderOverlay ? (
        <PageChromeOverlay>{renderOverlay}</PageChromeOverlay>
      ) : null}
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
export function PageSetupPopover({
  className,
  variant = 'ghost',
}: {
  className?: string;
  variant?: React.ComponentProps<typeof Button>['variant'];
}) {
  const editor = useEditor();
  const { chrome, setActive, setChrome, setPageNumbersOpen } = usePageChrome();
  const page = usePageSettings();
  const paged = usePageLayout() !== null;
  const setPage = (patch: Partial<PageSettings>) => {
    if (!hasPlugin(editor, PaginationPlugin)) return;
    paginationSetPage(editor, { ...page, ...patch });
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button className={className} size="sm" variant={variant}>
          <SlidersHorizontalIcon />
          Page setup
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-80 max-w-[calc(100vw-1rem)] space-y-3"
        data-slot="page-chrome-setup"
      >
        <div
          aria-label="Page mode"
          className="grid w-full grid-cols-2 gap-1 rounded-md border bg-muted/40 p-0.5"
          role="group"
        >
          <Button
            aria-pressed={paged}
            className="h-7"
            disabled={!hasPlugin(editor, PaginationPlugin)}
            size="sm"
            type="button"
            variant={paged ? 'secondary' : 'ghost'}
            onClick={() => {
              setActive(null);
              if (hasPlugin(editor, PaginationPlugin)) {
                paginationSetEnabled(editor, true);
              }
            }}
          >
            <FileTextIcon /> Paged
          </Button>
          <Button
            aria-pressed={!paged}
            className="h-7"
            size="sm"
            type="button"
            variant={!paged ? 'secondary' : 'ghost'}
            onClick={() => {
              setActive(null);
              if (hasPlugin(editor, PaginationPlugin)) {
                paginationSetEnabled(editor, false);
              }
            }}
          >
            <ScrollTextIcon /> Pageless
          </Button>
        </div>
        {paged ? (
          <>
            <Row label="Paper">
              <Select
                value={page.preset}
                onValueChange={(value) => {
                  if (!value) return;
                  const next = PAGE_PRESETS.find((p) => p === value);
                  if (next) setPage({ preset: next });
                }}
              >
                <SelectTrigger
                  aria-label="Paper size"
                  className="w-28"
                  size="sm"
                >
                  <SelectValue>
                    {page.preset.length <= 2
                      ? page.preset.toUpperCase()
                      : page.preset.charAt(0).toUpperCase() +
                        page.preset.slice(1)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {PAGE_PRESETS.map((preset) => (
                    <SelectItem key={preset} value={preset}>
                      {preset.length <= 2
                        ? preset.toUpperCase()
                        : preset.charAt(0).toUpperCase() + preset.slice(1)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Row>
            <Row label="Columns">
              <Select
                value={String(page.columns?.count ?? 1)}
                onValueChange={(value) => {
                  const count = Number(value);
                  if (count === 1) {
                    setPage({ columns: undefined });
                  } else if (count === 2 || count === 3) {
                    setPage({
                      columns: {
                        count,
                        separator: page.columns?.separator ?? false,
                        spacePx: page.columns?.spacePx ?? 24,
                      },
                    });
                  }
                }}
              >
                <SelectTrigger aria-label="Columns" className="w-28" size="sm">
                  <SelectValue>
                    {(page.columns?.count ?? 1) === 1
                      ? '1 column'
                      : `${page.columns?.count ?? 1} columns`}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">1 column</SelectItem>
                  <SelectItem value="2">2 columns</SelectItem>
                  <SelectItem value="3">3 columns</SelectItem>
                </SelectContent>
              </Select>
            </Row>
            {(page.columns?.count ?? 1) > 1 && (
              <Row label="Line between columns">
                <Switch
                  checked={page.columns?.separator === true}
                  onCheckedChange={(separator) =>
                    setPage({
                      columns: {
                        count: page.columns?.count ?? 2,
                        separator,
                        spacePx: page.columns?.spacePx ?? 24,
                      },
                    })
                  }
                />
              </Row>
            )}
            <Row label="Show print layout">
              <Switch
                checked={chrome.printLayout}
                onCheckedChange={(printLayout) => {
                  setChrome({ printLayout });
                  if (hasPlugin(editor, PaginationPlugin)) {
                    paginationSetPageGap(editor, printLayout ? 24 : 0);
                  }
                }}
              />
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
            <Row label="Page numbers">
              <Button
                className="w-28"
                size="sm"
                type="button"
                variant="outline"
                onClick={() => setPageNumbersOpen(true)}
              >
                <ListOrderedIcon />
                Configure
              </Button>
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
          <div className="space-y-2.5">
            <Input
              aria-label="Watermark text"
              className="h-8 w-full text-base sm:text-xs pointer-coarse:text-base"
              maxLength={60}
              value={chrome.watermark.text}
              onChange={(e) =>
                setChrome({
                  watermark: { ...chrome.watermark, text: e.target.value },
                })
              }
            />
            <Row label="Layout">
              <Select
                value={chrome.watermark.layout}
                onValueChange={(value) => {
                  if (!value) return;
                  const layout = (
                    ['diagonal', 'tiled', 'banner'] as const
                  ).find((l): l is WatermarkLayout => l === value);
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
            </Row>
          </div>
        )}
        <Separator />
        <div className="flex gap-2">
          <Button
            className="flex-1"
            size="sm"
            variant="outline"
            onClick={() => insertSectionBreak(editor)}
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

export function PageBreakElement(
  props: EditorElementProps<typeof PageBreakPlugin>
) {
  return (
    <EditorElement
      {...props}
      className="group/selected relative my-4 in-data-[editor-paged=true]:my-0 in-data-[editor-paged=true]:h-0 print:my-0"
      data-editor-page-break="true"
      data-editor-page-break-after="true"
      style={{ breakAfter: 'page' }}
    >
      <div
        className="flex items-center gap-3 text-[11px] font-medium tracking-wide text-muted-foreground uppercase select-none group-data-[editor-selected=true]/selected:text-foreground in-data-[editor-paged=true]:pointer-events-none in-data-[editor-paged=true]:absolute in-data-[editor-paged=true]:inset-x-0 in-data-[editor-paged=true]:top-0 in-data-[editor-paged=true]:-translate-y-1/2 in-data-[editor-paged=true]:opacity-0 in-data-[editor-paged=true]:group-data-[editor-selected=true]/selected:opacity-100 print:hidden"
        contentEditable={false}
        data-slot="page-break"
      >
        <span className="h-px flex-1 border-t border-dashed group-data-[editor-selected=true]/selected:border-primary" />
        <span className="rounded-full border bg-background px-2.5 py-0.5">
          Page break
        </span>
        <span className="h-px flex-1 border-t border-dashed group-data-[editor-selected=true]/selected:border-primary" />
      </div>
      {props.children}
    </EditorElement>
  );
}

export function SectionBreakElement(
  props: EditorElementProps<typeof SectionBreakPlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const currentRoot = useEditorSelector((e) => e.state.root ?? 'main');
  const path = usePath();
  const { element } = props;
  const lineNumbers = element.lineNumbers ?? DEFAULT_LINE_NUMBERS_CONFIG;
  const {
    attach: attachSectionBreakSurface,
    surfaceProps: sectionBreakSurfaceProps,
  } = useForeignSurface({
    at: element,
    exitOnEscape: readOnly ? false : 'block',
    undo: readOnly ? undefined : { focusPolicy: 'preserve', mode: 'host' },
  });

  return (
    <EditorElement {...props} className="group/selected my-6 print:my-0">
      <div
        {...sectionBreakSurfaceProps}
        ref={attachSectionBreakSurface}
        className="flex items-center gap-2 text-[11px] font-medium text-muted-foreground group-data-[editor-selected=true]/selected:text-foreground print:hidden"
        data-slot="section-break"
      >
        <span className="h-px flex-1 border-t border-dashed group-data-[editor-selected=true]/selected:border-primary" />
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
                  { root: currentRoot }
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
                    linkFooterToPrevious:
                      element.linkHeaderToPrevious === false,
                    linkHeaderToPrevious:
                      element.linkHeaderToPrevious === false,
                  },
                  { root: currentRoot }
                )
              }
            >
              {element.linkHeaderToPrevious === false
                ? 'Link to previous'
                : 'Unlink header/footer'}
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
                  { root: currentRoot }
                )
              }
            >
              {lineNumbers.enabled ? 'Hide line numbers' : 'Line numbers'}
            </Button>
          </span>
        )}
        <span className="h-px flex-1 border-t border-dashed group-data-[editor-selected=true]/selected:border-primary" />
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
    (e) => getCaptionNumber(valueGet(e).children, path),
    {
      dependsOn: 'document',
    }
  );
  const explicit =
    'bookmark' in element && typeof element.bookmark === 'string';
  const bookmark = getCaptionBookmark(element, kind, number);
  const { attach: attachBadgeSurface, surfaceProps: badgeSurfaceProps } =
    useForeignSurface({
      at: element,
      exitOnEscape: false,
    });

  return (
    <EditorElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-bookmark': bookmark,
        'data-slot': 'inline-caption',
        id: bookmark,
      }}
      className="group/caption my-3 text-center text-sm text-muted-foreground"
    >
      <span
        {...badgeSurfaceProps}
        ref={attachBadgeSurface}
        className="me-1.5 inline-flex items-center gap-1 align-baseline"
      >
        <span className="rounded-md bg-foreground px-1.5 py-px text-xs font-semibold text-background tabular-nums">
          {INLINE_CAPTION_LABELS[kind as keyof typeof INLINE_CAPTION_LABELS]}{' '}
          {number}
        </span>
        {explicit && (
          <span
            className="hidden items-center gap-0.5 rounded border px-1 font-mono text-[10px] group-hover/caption:inline-flex group-data-[editor-selected=true]/caption:inline-flex"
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
  const readOnly = useEditorReadOnly();
  const { element } = props;
  const { attach: attachRefSurface, surfaceProps: refSurfaceProps } =
    useForeignSurface({
      at: element,
      exitOnEscape: readOnly ? false : 'forward',
      undo: readOnly ? undefined : { focusPolicy: 'preserve', mode: 'host' },
    });
  const { target, targetBlockKey } = useEditorSelector(
    (e) => {
      const doc = valueGet(e);
      const viewRoot = e.state.root;
      const children = viewRoot?.startsWith('tab:')
        ? (doc.roots?.[viewRoot] ?? doc.children)
        : doc.children;
      const entry =
        readPageChromeIndex(children).bookmarksById[element.targetId] ?? null;
      const block = entry ? children[entry.blockIndex] : undefined;
      return {
        target: entry,
        targetBlockKey: block ? e.key(block) : null,
      };
    },
    {
      dependsOn: 'document',
      equalityFn: (a, b) =>
        a.targetBlockKey === b.targetBlockKey &&
        a.target?.displayLabel === b.target?.displayLabel &&
        a.target?.text === b.target?.text &&
        a.target?.sectionIndex === b.target?.sectionIndex,
    }
  );
  const format = element.format ?? 'label-and-number';
  const blockLocation = usePageOfBlock(
    format === 'page-number' ? targetBlockKey : null
  );
  const pageNumberHint =
    blockLocation?.displayPageNumber ??
    (blockLocation ? blockLocation.pageIndex + 1 : undefined);
  const label = target
    ? formatCrossRefLabel(target, format, pageNumberHint)
    : null;

  return (
    <EditorElement
      {...props}
      as="span"
      attributes={{ ...props.attributes, 'data-slot': 'cross-ref' }}
      className="group/selected"
    >
      <button
        {...refSurfaceProps}
        ref={attachRefSurface}
        className={cn(
          'mx-px inline-flex items-center gap-1 rounded px-1 align-baseline text-[0.92em] font-medium transition-colors group-data-[editor-selected=true]/selected:ring-2 group-data-[editor-selected=true]/selected:ring-ring',
          label
            ? 'bg-primary/15 text-foreground hover:bg-primary/25'
            : 'border border-dashed border-amber-500/70 bg-amber-500/10 text-amber-800 dark:text-amber-300'
        )}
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
  const kind: 'all' | keyof typeof INLINE_CAPTION_LABELS = isInlineCaptionKind(
    element.captionKind
  )
    ? element.captionKind
    : 'all';
  const entries = useEditorSelector(
    (e) =>
      readPageChromeIndex(valueGet(e).children).captions.filter(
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
  const { attach: attachNavSurface, surfaceProps: navSurfaceProps } =
    useForeignSurface({
      at: element,
      exitOnEscape: readOnly ? false : 'block',
      undo: readOnly ? undefined : { focusPolicy: 'preserve', mode: 'host' },
    });

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, 'data-slot': 'table-of-captions' }}
      className="my-5"
    >
      <nav
        {...navSurfaceProps}
        ref={attachNavSurface}
        aria-label={title}
        className="rounded-xl border bg-muted/30 p-4"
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
                  className="-mx-1 flex w-[calc(100%+0.5rem)] items-baseline gap-2 rounded px-1 py-0.5 text-start hover:bg-muted"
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

export { PageBreakPlugin, pageBreakInsert };

export const PageChromeKit = [
  SectionBreakPlugin,
  nodeView({
    component: SectionBreakElement,
    hydrate: 'eager',
    type: SectionBreakPlugin.key,
  }),
  PageBreakPlugin,
  nodeView({
    component: PageBreakElement,
    hydrate: 'eager',
    type: PageBreakPlugin.key,
  }),
  PageFlowPlugin,
  BookmarkPlugin,
  InlineCaptionPlugin,
  nodeView({
    component: InlineCaptionElement,
    hydrate: 'eager',
    type: InlineCaptionPlugin.key,
  }),
  CrossRefPlugin,
  nodeView({
    component: CrossRefElement,
    hydrate: 'eager',
    type: CrossRefPlugin.key,
  }),
  TableOfCaptionsPlugin,
  nodeView({
    component: TableOfCaptionsElement,
    hydrate: 'eager',
    type: TableOfCaptionsPlugin.key,
  }),
];
