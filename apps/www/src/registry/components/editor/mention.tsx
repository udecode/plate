'use client';

import { cn } from 'cn';
import {
  AlarmClockIcon,
  CalendarIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  FilePlus2Icon,
} from 'lucide-react';
import {
  type NodeKey,
  type PluginTransaction,
  IS_APPLE,
  isGridSelection,
  isNodeSelection,
  rangeEnd,
  rangeStart,
  focusEditor,
  getEditorRootElement,
  isEditorFocused,
  nodesGet,
  nodesPath,
  selectionGet,
  selectionIntersects,
  selectionSet,
  textDelete,
  hasPlugin,
  provide,
  slotFacet,
} from 'platejs';
import { formatDateValue, DatePlugin, dateInsert } from 'platejs/date';
import { isComposingKeyEvent } from 'platejs/dom';
import { MentionPlugin, mentionInsert } from 'platejs/mention';
import {
  getActiveCombobox,
  type EditableSiblingProps,
  type Editor,
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorReadOnly,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { useMounted } from '@/registry/hooks/use-mounted';
import {
  createTomorrowReminderValue,
  formatDateChipLabel,
} from '@/registry/lib/date-reminder';
import { inlineSuggestionVariants } from '@/registry/lib/inline-suggestion';
import { observeResize } from '@/registry/lib/resize-observer';

import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from './floating-popover';
import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxMatch,
  useInlineComboboxQuery,
} from './inline-combobox';

export type MentionPreviewElement = {
  label?: string;
  ref: string;
};

export type MentionSourceItem = {
  description?: string;
  group?: string;
  icon?: React.ReactNode;
  keywords?: readonly string[];
  label: string;
  /** Replaces the default mention insert, e.g. to insert a chip or block. */
  onSelect?: (tx: PluginTransaction) => void;
  preview?: string;
  ref: string;
};

export type MentionContextSource = {
  icon?: React.ReactNode;
  id: string;
  items: readonly MentionSourceItem[];
  label: string;
  /** Optional async source search with abort and stale-result protection. */
  search?: (
    query: string,
    signal: AbortSignal
  ) => Promise<readonly MentionSourceItem[]>;
};

const HOVER_OPEN_DELAY = 150;
const HOVER_CLOSE_DELAY = 150;
const DEFAULT_SEARCH_TIMEOUT_MS = 5000;
const EMPTY_MENTION_ITEMS: readonly MentionSourceItem[] = [];

const MENTION_SOURCE_VALUE_PREFIX = 'source:';

/**
 * Shared keyboard navigation for hierarchical `@` mention source submenus:
 * ArrowRight (ArrowLeft in RTL) drills into an active source row via combobox state;
 * Escape, or Backspace / ArrowLeft (ArrowRight in RTL) on an empty query, exits back.
 */
export function handleMentionSubmenuKeyDown({
  activeSourceId,
  editable,
  editor,
  event,
  onDrillSource,
  onExitSubmenu,
  query,
}: {
  activeSourceId: string | null;
  editable: HTMLElement | null;
  editor?: Editor | null;
  event: React.KeyboardEvent<HTMLDivElement>;
  onDrillSource?: (sourceId: string) => void;
  onExitSubmenu: () => void;
  query: string;
}): boolean {
  const isRtl =
    editable !== null &&
    editable.ownerDocument.defaultView?.getComputedStyle(editable).direction ===
      'rtl';
  const drillInKey = isRtl ? 'ArrowLeft' : 'ArrowRight';
  const backOutKey = isRtl ? 'ArrowRight' : 'ArrowLeft';

  if (event.key === 'Escape' && activeSourceId) {
    onExitSubmenu();

    return true;
  }
  if (
    (event.key === 'Backspace' || event.key === backOutKey) &&
    activeSourceId &&
    query.length === 0
  ) {
    onExitSubmenu();

    return true;
  }
  if (event.key === drillInKey && !activeSourceId && editor && onDrillSource) {
    const activeValue = getActiveCombobox(editor)?.activeValue;

    if (activeValue?.startsWith(MENTION_SOURCE_VALUE_PREFIX)) {
      onDrillSource(activeValue.slice(MENTION_SOURCE_VALUE_PREFIX.length));

      return true;
    }
  }

  return false;
}

const sourceSearchIds = new WeakMap<(...args: never[]) => unknown, number>();
let nextSourceSearchId = 1;

const getSourceSearchId = (fn: (...args: never[]) => unknown): number => {
  const existing = sourceSearchIds.get(fn);

  if (existing !== undefined) return existing;

  const id = nextSourceSearchId;

  nextSourceSearchId += 1;
  sourceSearchIds.set(fn, id);

  return id;
};

type AsyncPreviewState =
  | { status: 'empty' }
  | { error: string; status: 'error' }
  | { status: 'idle' }
  | { status: 'loading' }
  | { content: React.ReactNode; status: 'ready' };

type MentionPreviewEntry = {
  close: () => void;
  element: EditorElementProps<typeof MentionPlugin>['element'];
  isOpen: () => boolean;
  toggle: () => void;
};

type MentionPreviewRegistry = {
  entries: Map<NodeKey, MentionPreviewEntry>;
  teardown: (() => void) | null;
};

const mentionPreviewRegistries = new WeakMap<Editor, MentionPreviewRegistry>();

function registerMentionPreview(
  editor: Editor,
  key: NodeKey,
  entry: MentionPreviewEntry
) {
  let registry = mentionPreviewRegistries.get(editor);

  if (!registry) {
    registry = { entries: new Map(), teardown: null };
    mentionPreviewRegistries.set(editor, registry);
  }

  registry.entries.set(key, entry);

  if (!registry.teardown) {
    const root = getEditorRootElement(editor);

    if (root) {
      const currentRegistry = registry;
      const handleKeyDown = (event: KeyboardEvent) => {
        if (isComposingKeyEvent(event)) return;

        if (event.key === 'Escape') {
          for (const candidate of currentRegistry.entries.values()) {
            if (candidate.isOpen()) {
              event.preventDefault();
              event.stopPropagation();
              candidate.close();
              return;
            }
          }
          return;
        }

        if (!event.altKey || event.key !== 'Enter') return;
        if (!isEditorFocused(editor)) return;

        const selection = selectionGet(editor);

        if (
          !selection ||
          isNodeSelection(selection) ||
          isGridSelection(selection)
        ) {
          return;
        }

        for (const candidate of currentRegistry.entries.values()) {
          const path = nodesPath(editor, candidate.element);

          if (path && selectionIntersects(editor, path)) {
            event.preventDefault();
            event.stopPropagation();
            candidate.toggle();
            return;
          }
        }
      };

      root.addEventListener('keydown', handleKeyDown, true);
      registry.teardown = () => {
        root.removeEventListener('keydown', handleKeyDown, true);
      };
    }
  }

  return () => {
    registry.entries.delete(key);

    if (registry.entries.size === 0 && registry.teardown) {
      registry.teardown();
      registry.teardown = null;
    }
  };
}

export function MentionElement(
  props: EditorElementProps<typeof MentionPlugin> & {
    className?: string;
    /** Leading icon rendered inside the chip, before the prefix. */
    icon?: React.ReactNode;
    /** Optional async preview loader with abort and stale-result protection. */
    loadPreview?: (
      element: MentionPreviewElement,
      signal: AbortSignal
    ) => Promise<React.ReactNode>;
    prefix?: string;
    /** How pointer interaction opens the preview card. Defaults to `'click'`. */
    previewTrigger?: 'click' | 'hover';
    /** Optional synchronous preview renderer (or header/actions around async content). */
    renderPreview?: (
      element: MentionPreviewElement,
      controls: { close: () => void }
    ) => React.ReactNode;
  }
) {
  const {
    className,
    element,
    icon,
    loadPreview,
    prefix,
    previewTrigger = 'click',
    renderPreview,
    ...elementProps
  } = props;
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const mounted = useMounted();
  const label = element.label ?? element.ref;
  const leaf = element.children[0];
  const hasUnderline = leaf.underline === true;
  const hasStrikethrough = leaf.strikethrough === true;
  const hasPreview = Boolean(renderPreview || loadPreview);
  const hoverPreview = hasPreview && previewTrigger === 'hover';

  const [previewOpen, setPreviewOpen] = React.useState(false);
  const [chipEl, setChipEl] = React.useState<HTMLElement | null>(null);
  const [asyncResult, setAsyncResult] = React.useState<{
    key: string;
    state: AsyncPreviewState;
  } | null>(null);
  const requestIdRef = React.useRef(0);
  const loadPreviewRef = React.useRef(loadPreview);
  const previewOpenRef = React.useRef(previewOpen);
  const hoverTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const asyncKey = `${element.label ?? ''}\0${element.ref}`;
  const asyncState: AsyncPreviewState =
    !previewOpen || !loadPreview
      ? { status: 'idle' }
      : asyncResult?.key === asyncKey
        ? asyncResult.state
        : { status: 'loading' };

  React.useLayoutEffect(() => {
    loadPreviewRef.current = loadPreview;
    previewOpenRef.current = previewOpen;
  });

  const clearHoverTimer = React.useCallback(() => {
    if (hoverTimerRef.current !== null) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    clearHoverTimer();

    return clearHoverTimer;
  }, [clearHoverTimer, hoverPreview, previewOpen]);

  const handlePreviewOpenChange = React.useCallback((nextOpen: boolean) => {
    setPreviewOpen(nextOpen);
    if (!nextOpen) setAsyncResult(null);
  }, []);

  const scheduleHoverOpen = React.useCallback(() => {
    clearHoverTimer();
    if (previewOpenRef.current) return;

    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null;
      setPreviewOpen(true);
    }, HOVER_OPEN_DELAY);
  }, [clearHoverTimer]);

  const scheduleHoverClose = React.useCallback(() => {
    clearHoverTimer();
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null;
      handlePreviewOpenChange(false);
    }, HOVER_CLOSE_DELAY);
  }, [clearHoverTimer, handlePreviewOpenChange]);

  const closePreview = React.useCallback(() => {
    handlePreviewOpenChange(false);
    if (readOnly || editor.state.readOnly) {
      chipEl?.focus({ preventScroll: true });
    } else {
      focusEditor(editor);
    }
  }, [chipEl, editor, handlePreviewOpenChange, readOnly]);

  const onClosePreview = React.useEffectEvent(closePreview);
  const onTogglePreview = React.useEffectEvent(() => {
    if (previewOpenRef.current) {
      closePreview();
    } else {
      handlePreviewOpenChange(true);
    }
  });

  // Keyboard toggle (`Alt+Enter`) when selected and `Escape` dismiss while preview is open.
  React.useEffect(() => {
    if (!hasPreview) return undefined;

    const entry = nodesGet(editor, element);

    if (!entry) return undefined;

    return registerMentionPreview(editor, editor.key(entry[0]), {
      close: () => onClosePreview(),
      element,
      isOpen: () => previewOpenRef.current,
      toggle: () => onTogglePreview(),
    });
  }, [editor, element, hasPreview]);

  // Abort in-flight async preview requests on close, unmount, or ref change
  // and guard against A -> B -> A stale responses via monotonic request id.
  React.useEffect(() => {
    if (!previewOpen || !loadPreviewRef.current) {
      requestIdRef.current += 1;

      return undefined;
    }

    requestIdRef.current += 1;
    const requestId = requestIdRef.current;
    const controller = new AbortController();

    Promise.resolve()
      .then(() =>
        loadPreviewRef.current?.(
          { label: element.label, ref: element.ref },
          controller.signal
        )
      )
      .then((content) => {
        if (controller.signal.aborted || requestIdRef.current !== requestId) {
          return;
        }
        setAsyncResult({
          key: asyncKey,
          state:
            content === null || content === undefined || content === ''
              ? { status: 'empty' }
              : { content, status: 'ready' },
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || requestIdRef.current !== requestId) {
          return;
        }
        setAsyncResult({
          key: asyncKey,
          state: {
            error:
              error instanceof Error && error.message
                ? error.message
                : 'Failed to load preview.',
            status: 'error',
          },
        });
      });

    return () => {
      controller.abort();
      requestIdRef.current += 1;
    };
  }, [asyncKey, element.label, element.ref, previewOpen]);

  const iconNode = icon ? (
    <span
      aria-hidden
      className="me-1 inline-flex align-[-0.125em] text-muted-foreground [&>svg]:size-3"
    >
      {icon}
    </span>
  ) : null;

  const chip = (
    <EditorElement
      {...elementProps}
      ref={hasPreview ? setChipEl : undefined}
      element={element}
      as="span"
      className={cn(
        'inline-block indent-0 rounded-md bg-muted px-1.5 py-0.5 align-baseline font-medium text-sm in-data-[editor-focused=true]:data-[editor-selection-mode~=text]:ring-2 in-data-[editor-focused=true]:data-[editor-selection-mode~=text]:ring-ring',
        hasPreview && 'cursor-pointer hover:bg-muted/80',
        inlineSuggestionVariants(),
        leaf.bold === true && 'font-bold',
        leaf.italic === true && 'italic',
        hasUnderline && hasStrikethrough
          ? '[text-decoration-line:underline_line-through]'
          : cn(hasUnderline && 'underline', hasStrikethrough && 'line-through'),
        className
      )}
      attributes={{
        ...props.attributes,
        contentEditable: false,
        'data-editor-value': label,
        'data-state': hasPreview
          ? previewOpen
            ? 'open'
            : 'closed'
          : undefined,
        draggable: !readOnly && (!previewOpen || hoverPreview),
        tabIndex: hasPreview && readOnly ? 0 : undefined,
        onClick: hasPreview
          ? (event: React.MouseEvent<HTMLSpanElement>) => {
              event.stopPropagation();
              clearHoverTimer();
              if (previewOpen) {
                closePreview();
              } else {
                setPreviewOpen(true);
              }
            }
          : undefined,
        onDragStart: hasPreview
          ? () => {
              clearHoverTimer();
              handlePreviewOpenChange(false);
            }
          : undefined,
        onPointerCancel: hoverPreview
          ? () => {
              clearHoverTimer();
            }
          : undefined,
        onPointerDown: hoverPreview
          ? () => {
              clearHoverTimer();
            }
          : undefined,
        onPointerEnter: hoverPreview
          ? (event: React.PointerEvent<HTMLSpanElement>) => {
              if (event.pointerType === 'touch') return;
              scheduleHoverOpen();
            }
          : undefined,
        onPointerLeave: hoverPreview
          ? (event: React.PointerEvent<HTMLSpanElement>) => {
              if (event.pointerType === 'touch') return;
              scheduleHoverClose();
            }
          : undefined,
      }}
    >
      {mounted && IS_APPLE ? (
        // Mac OS IME https://github.com/ianstormtaylor/slate/issues/3490
        <>
          {props.children}
          {iconNode}
          {prefix}
          {label}
        </>
      ) : (
        // Others like Android https://github.com/ianstormtaylor/slate/pull/5360
        <>
          {iconNode}
          {prefix}
          {label}
          {props.children}
        </>
      )}
    </EditorElement>
  );

  if (!hasPreview) return chip;

  return (
    <>
      {chip}
      {previewOpen && chipEl ? (
        <FloatingPopover
          open={previewOpen}
          onOpenChange={handlePreviewOpenChange}
        >
          <FloatingPopoverAnchor element={chipEl} />
          <FloatingPopoverContent
            align="start"
            className="w-72 p-3 text-sm"
            data-slot="mention-preview"
            side="bottom"
            sideOffset={6}
            onEscapeKeyDown={(event) => {
              event.preventDefault();
              closePreview();
            }}
            onInitialFocus={(event) => {
              event.preventDefault();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !isComposingKeyEvent(event)) {
                event.preventDefault();
                event.stopPropagation();
                closePreview();
              }
            }}
            onPointerEnter={hoverPreview ? () => clearHoverTimer() : undefined}
            onPointerLeave={
              hoverPreview
                ? (event) => {
                    if (event.pointerType === 'touch') return;
                    scheduleHoverClose();
                  }
                : undefined
            }
          >
            {renderPreview?.(
              { label: element.label, ref: element.ref },
              { close: closePreview }
            )}
            {loadPreview ? (
              <div className="mt-2" data-slot="mention-preview-async">
                {asyncState.status === 'loading' ? (
                  <p className="text-xs text-muted-foreground">
                    Loading preview…
                  </p>
                ) : asyncState.status === 'error' ? (
                  <p className="text-xs text-destructive" role="alert">
                    {asyncState.error}
                  </p>
                ) : asyncState.status === 'empty' ? (
                  <p className="text-xs text-muted-foreground">
                    No preview available.
                  </p>
                ) : asyncState.status === 'ready' ? (
                  <div>{asyncState.content}</div>
                ) : null}
              </div>
            ) : null}
          </FloatingPopoverContent>
        </FloatingPopover>
      ) : null}
    </>
  );
}

const MENTION_PREVIOUS_CHAR_PATTERN = /^$|^[\s"']$/;

const dayValue = (offset: number) => {
  const now = new Date();

  return formatDateValue(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12)
  );
};

/**
 * `Date` group: `Today` and `Remind me` up front, plus `Tomorrow` and
 * `Yesterday` once the query matches them. Inserts a date chip.
 */
export function MentionDateGroup() {
  const query = useInlineComboboxQuery();
  const searching = query.trim().length > 0;
  const options = [
    {
      icon: <ClockIcon />,
      keywords: ['date', 'now'],
      label: 'Today',
      value: dayValue(0),
    },
    {
      icon: <AlarmClockIcon />,
      keywords: ['reminder', 'alarm', 'remind'],
      label: 'Remind me',
      value: createTomorrowReminderValue(),
    },
    ...(searching
      ? [
          {
            icon: <CalendarIcon />,
            keywords: ['date'],
            label: 'Tomorrow',
            value: dayValue(1),
          },
          {
            icon: <CalendarIcon />,
            keywords: ['date'],
            label: 'Yesterday',
            value: dayValue(-1),
          },
        ]
      : []),
  ];
  const ranked = rankOptions(options, query);

  if (ranked.length === 0) return null;

  return (
    <InlineComboboxGroup>
      <InlineComboboxGroupLabel>Date</InlineComboboxGroupLabel>
      {ranked.map((option) => (
        <InlineComboboxItem
          key={option.label}
          onSelect={(tx) => {
            dateInsert(tx, { value: option.value });
          }}
        >
          <span className="me-2 flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4">
            {option.icon}
          </span>
          <span className="truncate">{option.label}</span>
          <span className="ms-auto ps-3 text-xs whitespace-nowrap text-muted-foreground">
            {formatDateChipLabel(option.value, {
              relative: option.label === 'Remind me',
            })}
          </span>
        </InlineComboboxItem>
      ))}
    </InlineComboboxGroup>
  );
}

type CreateSubPage = (editor: Editor, title: string) => void;

const MentionSubPageContext = React.createContext<CreateSubPage | undefined>(
  undefined
);

/** Lets the `@` menu create a sub-page and link to it. */
export function MentionSubPageProvider({
  children,
  onCreateSubPage,
}: {
  children: React.ReactNode;
  onCreateSubPage?: CreateSubPage;
}) {
  return (
    <MentionSubPageContext.Provider value={onCreateSubPage}>
      {children}
    </MentionSubPageContext.Provider>
  );
}

export const useMentionSubPage = () => React.useContext(MentionSubPageContext);

/** Soft bottom fade inside a scrollable mention menu when more items sit below the fold. */
export function MentionScrollFade() {
  const sentinelRef = React.useRef<HTMLDivElement>(null);
  const [visible, setVisible] = React.useState(false);

  React.useLayoutEffect(() => {
    const scroller = sentinelRef.current?.parentElement;

    if (!scroller) return undefined;

    const sync = () => {
      const remaining =
        scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;

      setVisible(remaining > 2);
    };

    sync();
    scroller.addEventListener('scroll', sync, { passive: true });

    const stopResize = observeResize(scroller, sync);

    const mutationObserver = new MutationObserver(sync);
    mutationObserver.observe(scroller, {
      characterData: true,
      childList: true,
      subtree: true,
    });

    return () => {
      scroller.removeEventListener('scroll', sync);
      stopResize();
      mutationObserver.disconnect();
    };
  }, []);

  return (
    <div
      ref={sentinelRef}
      aria-hidden="true"
      className={cn(
        'pointer-events-none sticky -bottom-1 -mx-1 -mt-6 h-6 rounded-b-xl bg-linear-to-t from-popover via-popover/85 to-transparent transition-opacity duration-150',
        visible ? 'opacity-100' : 'opacity-0'
      )}
      data-slot="mention-scroll-fade"
    />
  );
}

/** `New page` group, shown only when a sub-page creator is available. */
export function MentionSubPageGroup({
  onCreateSubPage,
}: {
  onCreateSubPage?: CreateSubPage;
}) {
  const editor = useEditor();
  const query = useInlineComboboxQuery();
  const contextCreate = useMentionSubPage();
  const create = onCreateSubPage ?? contextCreate;

  if (!create) return null;

  const title = query.trim();

  return (
    <InlineComboboxGroup>
      <InlineComboboxGroupLabel>New page</InlineComboboxGroupLabel>
      <InlineComboboxItem onClick={() => create(editor, title)}>
        <FilePlus2Icon className="me-2 size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">
          {title ? `Add "${title}" as sub-page` : 'Add new sub-page'}
        </span>
      </InlineComboboxItem>
    </InlineComboboxGroup>
  );
}

const MentionSourcesContext = React.createContext<
  readonly MentionContextSource[] | undefined
>(undefined);

/** Supplies live `@` context groups (`Docs`, `People`) to every mention menu below. */
export function MentionSourcesProvider({
  children,
  sources,
}: {
  children: React.ReactNode;
  sources?: readonly MentionContextSource[];
}) {
  return (
    <MentionSourcesContext.Provider value={sources}>
      {children}
    </MentionSourcesContext.Provider>
  );
}

const selectSourceItem = (tx: PluginTransaction, item: MentionSourceItem) => {
  if (item.onSelect) {
    item.onSelect(tx);
    return;
  }
  mentionInsert(
    tx,
    { label: item.label, ref: item.ref },
    { trailingSpace: true }
  );
};

export function MentionCombobox({
  editableRef,
  onCreateSubPage,
  placement,
  searchTimeoutMs = DEFAULT_SEARCH_TIMEOUT_MS,
  sources,
}: EditableSiblingProps & {
  /** Creates a sub-page titled with the query and links to it. */
  onCreateSubPage?: CreateSubPage;
  /** Preferred Floating UI placement for the popover. */
  placement?: React.ComponentProps<typeof InlineComboboxContent>['placement'];
  /** Maximum milliseconds to wait for an async source search before aborting. */
  searchTimeoutMs?: number;
  /** Optional multi-source context groups (`Files`, `Diffs`, `Docs`, `People`). */
  sources?: readonly MentionContextSource[];
}) {
  const editor = useEditor();
  const [drillState, setDrillState] = React.useState<{
    anchorKey: string;
    sourceId: string;
  } | null>(null);
  const activeSourceRef = React.useRef<string | null>(null);
  const drillSourceRef = React.useRef<((sourceId: string) => void) | null>(
    null
  );
  const queryRef = React.useRef('');
  const contextSources = React.useContext(MentionSourcesContext);
  const resolvedSources = sources ?? contextSources;

  return (
    <InlineCombobox
      editableRef={editableRef}
      trigger="@"
      triggerPreviousCharPattern={MENTION_PREVIOUS_CHAR_PATTERN}
      onKeyDown={(event) =>
        handleMentionSubmenuKeyDown({
          activeSourceId: activeSourceRef.current,
          editable: editableRef.current,
          editor,
          event,
          onDrillSource: (sourceId) => drillSourceRef.current?.(sourceId),
          onExitSubmenu: () => setDrillState(null),
          query: queryRef.current,
        })
      }
    >
      <MentionComboboxContent
        activeSourceRef={activeSourceRef}
        drillSourceRef={drillSourceRef}
        drillState={drillState}
        placement={placement}
        queryRef={queryRef}
        searchTimeoutMs={searchTimeoutMs}
        setDrillState={setDrillState}
        sources={resolvedSources}
        onCreateSubPage={onCreateSubPage}
      />
    </InlineCombobox>
  );
}

function MentionComboboxContent({
  activeSourceRef,
  drillSourceRef,
  drillState,
  onCreateSubPage,
  placement,
  queryRef,
  searchTimeoutMs,
  setDrillState,
  sources,
}: {
  activeSourceRef: React.RefObject<string | null>;
  drillSourceRef: React.RefObject<((sourceId: string) => void) | null>;
  onCreateSubPage?: CreateSubPage;
  drillState: { anchorKey: string; sourceId: string } | null;
  placement?: React.ComponentProps<typeof InlineComboboxContent>['placement'];
  queryRef: React.RefObject<string>;
  searchTimeoutMs: number;
  setDrillState: React.Dispatch<
    React.SetStateAction<{ anchorKey: string; sourceId: string } | null>
  >;
  sources?: readonly MentionContextSource[];
}) {
  const editor = useEditor();
  const query = useInlineComboboxQuery();
  const match = useInlineComboboxMatch();
  const hasMatch = Boolean(match);
  const dateInstalled = hasPlugin(editor, DatePlugin);
  const anchorKey = match
    ? `${match.range.anchor.path.join(',')}:${match.range.anchor.offset}`
    : '';
  const activeSourceId =
    drillState && drillState.anchorKey === anchorKey
      ? drillState.sourceId
      : null;

  React.useLayoutEffect(() => {
    activeSourceRef.current = activeSourceId;
    queryRef.current = query;
  }, [activeSourceId, activeSourceRef, query, queryRef]);

  React.useEffect(() => {
    if (!hasMatch) {
      setDrillState(null);
    }
  }, [hasMatch, setDrillState]);

  const [asyncState, setAsyncState] = React.useState<{
    items: readonly MentionSourceItem[];
    scope: string;
  }>({ items: EMPTY_MENTION_ITEMS, scope: '' });
  const searchSeqRef = React.useRef(0);

  const activeSources = React.useMemo(() => {
    if (!sources || sources.length === 0) return [];

    return activeSourceId
      ? sources.filter((source) => source.id === activeSourceId)
      : sources;
  }, [activeSourceId, sources]);

  const searchableSources = React.useMemo(
    () =>
      activeSources.filter(
        (
          source
        ): source is MentionContextSource & {
          search: NonNullable<MentionContextSource['search']>;
        } => typeof source.search === 'function'
      ),
    [activeSources]
  );
  const searchableSourcesRef = React.useRef(searchableSources);

  React.useLayoutEffect(() => {
    searchableSourcesRef.current = searchableSources;
  });

  const searchableSignature = searchableSources
    .map((source) => `${source.id}:${getSourceSearchId(source.search)}`)
    .join('\0');
  const searchScope = `${activeSourceId ?? ''}\0${query}\0${searchableSignature}`;
  const isSearching =
    hasMatch &&
    searchableSources.length > 0 &&
    asyncState.scope !== searchScope;
  const asyncItems =
    asyncState.scope === searchScope ? asyncState.items : EMPTY_MENTION_ITEMS;

  React.useEffect(() => {
    if (!hasMatch) return undefined;

    const currentSources = searchableSourcesRef.current;

    if (currentSources.length === 0) {
      return undefined;
    }

    searchSeqRef.current += 1;
    const seq = searchSeqRef.current;
    let disposed = false;
    const controllers: AbortController[] = [];
    const timers: Array<ReturnType<typeof setTimeout>> = [];

    const runSource = (
      source: MentionContextSource & {
        search: NonNullable<MentionContextSource['search']>;
      }
    ): Promise<readonly MentionSourceItem[]> => {
      const controller = new AbortController();

      controllers.push(controller);

      return new Promise((resolve) => {
        let settled = false;
        const finish = (found: readonly MentionSourceItem[]) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(found);
        };
        const timer = setTimeout(() => {
          controller.abort();
          finish(EMPTY_MENTION_ITEMS);
        }, searchTimeoutMs);

        timers.push(timer);

        Promise.resolve()
          .then(() => source.search(query, controller.signal))
          .then(
            (found) => {
              if (controller.signal.aborted || !Array.isArray(found)) {
                finish(EMPTY_MENTION_ITEMS);

                return;
              }
              finish(
                found.map((item) => ({
                  ...item,
                  group: item.group ?? source.label,
                  icon: item.icon ?? source.icon,
                }))
              );
            },
            () => {
              finish(EMPTY_MENTION_ITEMS);
            }
          );
      });
    };

    void Promise.all(currentSources.map(runSource)).then((batches) => {
      if (disposed || searchSeqRef.current !== seq) return;

      setAsyncState({ items: batches.flat(), scope: searchScope });
    });

    return () => {
      disposed = true;
      for (const timer of timers) clearTimeout(timer);
      for (const controller of controllers) controller.abort();
      searchSeqRef.current += 1;
    };
  }, [
    activeSourceId,
    hasMatch,
    query,
    searchScope,
    searchTimeoutMs,
    searchableSignature,
  ]);

  const clearPostTriggerQuery = React.useCallback(() => {
    if (!match || !match.query) return;

    const triggerStart = rangeStart(match.range);
    const queryStart = {
      offset: triggerStart.offset + match.trigger.length,
      path: triggerStart.path,
    };
    const queryEnd = rangeEnd(match.range);

    editor.update({ history: 'skip' }, (tx) => {
      textDelete(tx, { at: { anchor: queryStart, focus: queryEnd } });
      selectionSet(tx, queryStart);
    });
  }, [editor, match]);

  React.useLayoutEffect(() => {
    drillSourceRef.current = (sourceId: string) => {
      clearPostTriggerQuery();
      setDrillState({ anchorKey, sourceId });
    };

    return () => {
      drillSourceRef.current = null;
    };
  }, [anchorKey, clearPostTriggerQuery, drillSourceRef, setDrillState]);

  if (sources && sources.length > 0) {
    const activeSource = activeSourceId
      ? sources.find((source) => source.id === activeSourceId)
      : undefined;

    if (activeSource) {
      const seenActiveRefs = new Set<string>();
      const combinedActiveItems: Array<
        MentionSourceItem & { keywords: string[] }
      > = [];

      for (const item of [...activeSource.items, ...asyncItems]) {
        if (seenActiveRefs.has(item.ref)) continue;
        seenActiveRefs.add(item.ref);
        combinedActiveItems.push({
          ...item,
          keywords: [
            item.ref,
            ...(item.description ? [item.description] : []),
            ...(item.keywords ?? []),
          ],
        });
      }

      const items = rankOptions(combinedActiveItems, query);

      return (
        <InlineComboboxContent
          aria-busy={isSearching || undefined}
          className="my-1.5"
          placement={placement}
        >
          <div className="flex items-center gap-1 border-b px-2 py-1.5 text-xs">
            <button
              className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              type="button"
              onClick={() => setDrillState(null)}
            >
              <ChevronLeftIcon className="size-3.5 rtl:rotate-180" />
              All sources
            </button>
            <span className="text-muted-foreground">/</span>
            <span className="font-medium text-foreground">
              {activeSource.label}
            </span>
          </div>
          <InlineComboboxEmpty role={isSearching ? 'status' : undefined}>
            {isSearching ? 'Searching…' : 'No results'}
          </InlineComboboxEmpty>
          <InlineComboboxGroup>
            {items.map((item) => {
              const icon = item.icon ?? activeSource.icon;

              return (
                <InlineComboboxItem
                  key={item.ref}
                  onSelect={(tx) => selectSourceItem(tx, item)}
                >
                  {icon ? (
                    <span className="me-2 flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4">
                      {icon}
                    </span>
                  ) : null}
                  <span className="truncate">{item.label}</span>
                  {item.description ? (
                    <span className="ms-auto ps-3 text-xs whitespace-nowrap text-muted-foreground">
                      {item.description}
                    </span>
                  ) : null}
                </InlineComboboxItem>
              );
            })}
          </InlineComboboxGroup>
          <MentionScrollFade />
        </InlineComboboxContent>
      );
    }

    const showCategories = sources.length > 1 && query.trim().length === 0;
    const seenRefs = new Set<string>();
    const allItems: Array<MentionSourceItem & { keywords: string[] }> = [];

    for (const source of sources) {
      for (const item of source.items) {
        if (seenRefs.has(item.ref)) continue;
        seenRefs.add(item.ref);
        allItems.push({
          ...item,
          group: item.group ?? source.label,
          icon: item.icon ?? source.icon,
          keywords: [
            source.label,
            item.ref,
            ...(item.description ? [item.description] : []),
            ...(item.keywords ?? []),
          ],
        });
      }
    }
    for (const item of asyncItems) {
      if (seenRefs.has(item.ref)) continue;
      seenRefs.add(item.ref);
      allItems.push({
        ...item,
        keywords: [
          ...(item.group ? [item.group] : []),
          item.ref,
          ...(item.description ? [item.description] : []),
          ...(item.keywords ?? []),
        ],
      });
    }
    const ranked = rankOptions(allItems, query).slice(0, 50);

    return (
      <InlineComboboxContent
        aria-busy={isSearching || undefined}
        className="my-1.5"
        placement={placement}
      >
        <InlineComboboxEmpty role={isSearching ? 'status' : undefined}>
          {isSearching ? 'Searching…' : 'No results'}
        </InlineComboboxEmpty>
        {dateInstalled ? <MentionDateGroup /> : null}
        {showCategories ? (
          <InlineComboboxGroup>
            <InlineComboboxGroupLabel>Sources</InlineComboboxGroupLabel>
            {sources.map((source) => (
              <InlineComboboxItem
                key={`source:${source.id}`}
                complete={false}
                data-source-id={source.id}
                value={`source:${source.id}`}
                onClick={() => {
                  clearPostTriggerQuery();
                  setDrillState({ anchorKey, sourceId: source.id });
                }}
              >
                {source.icon ? (
                  <span className="me-2 flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4">
                    {source.icon}
                  </span>
                ) : null}
                <span className="truncate">{source.label}</span>
                <ChevronRightIcon className="ms-auto size-3.5 text-muted-foreground rtl:rotate-180" />
              </InlineComboboxItem>
            ))}
          </InlineComboboxGroup>
        ) : null}
        <InlineComboboxGroup>
          {showCategories ? (
            <InlineComboboxGroupLabel>Suggested</InlineComboboxGroupLabel>
          ) : null}
          {ranked.map((item) => (
            <InlineComboboxItem
              key={item.ref}
              onSelect={(tx) => selectSourceItem(tx, item)}
            >
              {item.icon ? (
                <span className="me-2 flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4">
                  {item.icon}
                </span>
              ) : null}
              <span className="truncate">{item.label}</span>
              {item.description ? (
                <span className="ms-auto ps-3 text-xs whitespace-nowrap text-muted-foreground">
                  {item.description}
                </span>
              ) : null}
            </InlineComboboxItem>
          ))}
        </InlineComboboxGroup>
        <MentionSubPageGroup onCreateSubPage={onCreateSubPage} />
        <MentionScrollFade />
      </InlineComboboxContent>
    );
  }

  return (
    <InlineComboboxContent className="my-1.5" placement={placement}>
      <InlineComboboxEmpty>No results</InlineComboboxEmpty>

      {dateInstalled ? <MentionDateGroup /> : null}

      <InlineComboboxGroup>
        <InlineComboboxGroupLabel>People</InlineComboboxGroupLabel>
        {rankOptions(MENTIONABLES, query).map((item) => (
          <InlineComboboxItem
            key={item.ref}
            onSelect={(tx) => {
              mentionInsert(
                tx,
                {
                  label: item.label,
                  ref: item.ref,
                },
                { trailingSpace: true }
              );
            }}
          >
            {item.label}
          </InlineComboboxItem>
        ))}
      </InlineComboboxGroup>

      <MentionSubPageGroup onCreateSubPage={onCreateSubPage} />
      <MentionScrollFade />
    </InlineComboboxContent>
  );
}

const MENTIONABLES = [
  { ref: '0', label: 'Aayla Secura' },
  { ref: '1', label: 'Adi Gallia' },
  {
    ref: '2',
    label: 'Admiral Dodd Rancit',
  },
  {
    ref: '3',
    label: 'Admiral Firmus Piett',
  },
  {
    ref: '4',
    label: 'Admiral Gial Ackbar',
  },
  { ref: '5', label: 'Admiral Ozzel' },
  { ref: '6', label: 'Admiral Raddus' },
  {
    ref: '7',
    label: 'Admiral Terrinald Screed',
  },
  { ref: '8', label: 'Admiral Trench' },
  {
    ref: '9',
    label: 'Admiral U.O. Statura',
  },
  { ref: '10', label: 'Agen Kolar' },
  { ref: '11', label: 'Agent Kallus' },
  {
    ref: '12',
    label: 'Aiolin and Morit Astarte',
  },
  { ref: '13', label: 'Aks Moe' },
  { ref: '14', label: 'Almec' },
  { ref: '15', label: 'Alton Kastle' },
  { ref: '16', label: 'Amee' },
  { ref: '17', label: 'AP-5' },
  { ref: '18', label: 'Armitage Hux' },
  { ref: '19', label: 'Artoo' },
  { ref: '20', label: 'Arvel Crynyd' },
  { ref: '21', label: 'Asajj Ventress' },
  { ref: '22', label: 'Aurra Sing' },
  { ref: '23', label: 'AZI-3' },
  { ref: '24', label: 'Bala-Tik' },
  { ref: '25', label: 'Barada' },
  { ref: '26', label: 'Bargwill Tomder' },
  { ref: '27', label: 'Baron Papanoida' },
  { ref: '28', label: 'Barriss Offee' },
  { ref: '29', label: 'Baze Malbus' },
  { ref: '30', label: 'Bazine Netal' },
  { ref: '31', label: 'BB-8' },
  { ref: '32', label: 'BB-9E' },
  { ref: '33', label: 'Ben Quadinaros' },
  { ref: '34', label: 'Berch Teller' },
  { ref: '35', label: 'Beru Lars' },
  { ref: '36', label: 'Bib Fortuna' },
  {
    ref: '37',
    label: 'Biggs Darklighter',
  },
  { ref: '38', label: 'Black Krrsantan' },
  { ref: '39', label: 'Bo-Katan Kryze' },
  { ref: '40', label: 'Boba Fett' },
  { ref: '41', label: 'Bobbajo' },
  { ref: '42', label: 'Bodhi Rook' },
  { ref: '43', label: 'Borvo the Hutt' },
  { ref: '44', label: 'Boss Nass' },
  { ref: '45', label: 'Bossk' },
  {
    ref: '46',
    label: 'Breha Antilles-Organa',
  },
  { ref: '47', label: 'Bren Derlin' },
  { ref: '48', label: 'Brendol Hux' },
  { ref: '49', label: 'BT-1' },
];

export const MentionKit = [
  MentionPlugin,
  nodeView({
    component: MentionElement,
    hydrate: 'eager',
    type: MentionPlugin.key,
  }),
  provide(slotFacet, {
    component: MentionCombobox,
    name: 'afterEditable',
    pluginKey: MentionPlugin.key,
  }),
];
