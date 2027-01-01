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
  dateInsert,
  DatePlugin,
  deleteRange,
  elementOf,
  ends,
  formatDateValue,
  hasPlugin,
  type MentionElement as MentionElementNode,
  mentionInsert,
  MentionPlugin,
  type NodeKey,
  point,
  rangeOf,
  select,
  selectionOf,
  span,
  type Transaction,
  widthOf,
} from 'platejs';
import {
  focusEditor,
  getEditableElement,
  isComposingKeyEvent,
  isEditorFocused,
  usesAppleDOMHotkeys,
} from 'platejs/dom';
import {
  EditorElement,
  getActiveCombobox,
  nodeView,
  slotView,
  type Editor,
  type EditorElementProps,
  type SlotProps,
  useEditor,
  useEditorReadOnly,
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
import {
  type MentionContextSource,
  type MentionSourceItem,
  toMentionOptions,
  useMentionSources,
  useMentionSourceSearch,
} from './mention-sources';

export { MentionSourcesProvider } from './mention-sources';
export type { MentionContextSource, MentionSourceItem };

export type MentionPreviewElement = {
  label?: string;
  ref: string;
};

const HOVER_OPEN_DELAY = 150;
const HOVER_CLOSE_DELAY = 150;
const DEFAULT_SEARCH_TIMEOUT_MS = 5000;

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

type AsyncPreviewState =
  | { status: 'empty' }
  | { error: string; status: 'error' }
  | { status: 'loading' }
  | { content: React.ReactNode; status: 'ready' };

type MentionPreviewEntry = {
  close: () => void;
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
    const root = getEditableElement(editor);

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

        const selection = selectionOf(editor);
        const range = rangeOf(selection);

        if (!range) return;

        const sel = ends(range);

        for (const [entryKey, candidate] of currentRegistry.entries) {
          const block = elementOf(editor, entryKey);

          if (
            block &&
            block.root === sel.root &&
            sel.to >= block.at &&
            sel.from <= block.at + widthOf(editor.state, block.node)
          ) {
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
  props: EditorElementProps<MentionElementNode> & {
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
  const [pillEl, setPillEl] = React.useState<HTMLElement | null>(null);
  const [asyncResult, setAsyncResult] = React.useState<{
    key: string;
    state: AsyncPreviewState;
  } | null>(null);
  const loadPreviewRef = React.useRef(loadPreview);
  const previewOpenRef = React.useRef(previewOpen);
  const hoverTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const asyncKey = `${element.label ?? ''}\0${element.ref}`;
  const asyncState: AsyncPreviewState =
    asyncResult?.key === asyncKey ? asyncResult.state : { status: 'loading' };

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
    if (readOnly || editor.readOnly) {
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

    return registerMentionPreview(editor, props.nodeKey, {
      close: () => onClosePreview(),
      isOpen: () => previewOpenRef.current,
      toggle: () => onTogglePreview(),
    });
  }, [editor, hasPreview, props.nodeKey]);

  // Aborts the preview request on close, unmount, or ref change.
  React.useEffect(() => {
    if (!previewOpen || !loadPreviewRef.current) return undefined;

    const controller = new AbortController();

    Promise.resolve()
      .then(() =>
        loadPreviewRef.current?.(
          { label: element.label, ref: element.ref },
          controller.signal
        )
      )
      .then((content) => {
        if (controller.signal.aborted) return;
        setAsyncResult({
          key: asyncKey,
          state:
            content === null || content === undefined || content === ''
              ? { status: 'empty' }
              : { content, status: 'ready' },
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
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

    return () => controller.abort();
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
      // Chromium paints the caret before a wrapped chip on the chip's line; an
      // empty inline-block anchor keeps it beside preceding text while unselected.
      className="before:inline-block before:content-[''] in-data-[editor-selection-mode]:before:content-none in-data-[selected=true]:before:content-none data-[editor-selection-mode]:before:content-none data-[selected=true]:before:content-none"
      contentEditable={false}
      data-editor-value={label}
      data-state={hasPreview ? (previewOpen ? 'open' : 'closed') : undefined}
      draggable={!readOnly && (!previewOpen || hoverPreview)}
      tabIndex={hasPreview && readOnly ? 0 : undefined}
      onClick={
        hasPreview
          ? (event: React.MouseEvent<HTMLSpanElement>) => {
              event.stopPropagation();
              clearHoverTimer();
              if (previewOpen) {
                closePreview();
              } else {
                setPreviewOpen(true);
              }
            }
          : undefined
      }
      onDragStart={
        hasPreview
          ? () => {
              clearHoverTimer();
              handlePreviewOpenChange(false);
            }
          : undefined
      }
      onPointerCancel={hoverPreview ? clearHoverTimer : undefined}
      onPointerDown={hoverPreview ? clearHoverTimer : undefined}
      onPointerEnter={
        hoverPreview
          ? (event: React.PointerEvent<HTMLSpanElement>) => {
              if (event.pointerType === 'touch') return;
              scheduleHoverOpen();
            }
          : undefined
      }
      onPointerLeave={
        hoverPreview
          ? (event: React.PointerEvent<HTMLSpanElement>) => {
              if (event.pointerType === 'touch') return;
              scheduleHoverClose();
            }
          : undefined
      }
    >
      <span
        ref={hasPreview ? setPillEl : undefined}
        className={cn(
          'inline-block indent-0 rounded-md bg-muted px-1.5 py-0.5 align-baseline font-medium text-sm in-data-[editor-focused=true]:data-[editor-selection-mode~=text]:ring-2 in-data-[editor-focused=true]:data-[editor-selection-mode~=text]:ring-ring',
          hasPreview && 'cursor-pointer hover:bg-muted/80',
          inlineSuggestionVariants(),
          leaf.bold === true && 'font-bold',
          leaf.italic === true && 'italic',
          hasUnderline && hasStrikethrough
            ? '[text-decoration-line:underline_line-through]'
            : cn(
                hasUnderline && 'underline',
                hasStrikethrough && 'line-through'
              ),
          className
        )}
      >
        {mounted && usesAppleDOMHotkeys() ? (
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
      </span>
    </EditorElement>
  );

  if (!hasPreview) return chip;

  const previewAnchor = pillEl ?? chipEl;

  return (
    <>
      {chip}
      {previewOpen && previewAnchor ? (
        <FloatingPopover
          open={previewOpen}
          onOpenChange={handlePreviewOpenChange}
        >
          <FloatingPopoverAnchor element={previewAnchor} />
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
            onPointerEnter={hoverPreview ? clearHoverTimer : undefined}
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
                ) : (
                  <div>{asyncState.content}</div>
                )}
              </div>
            ) : null}
          </FloatingPopoverContent>
        </FloatingPopover>
      ) : null}
    </>
  );
}

function MentionOption({
  detail,
  icon,
  label,
  trailing,
  ...props
}: Omit<React.ComponentProps<typeof InlineComboboxItem>, 'children'> & {
  detail?: string;
  icon?: React.ReactNode;
  label: string;
  trailing?: React.ReactNode;
}) {
  return (
    <InlineComboboxItem {...props}>
      {icon ? (
        <span className="me-2 flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4">
          {icon}
        </span>
      ) : null}
      <span className="truncate">{label}</span>
      {detail ? (
        <span className="ms-auto ps-3 text-xs whitespace-nowrap text-muted-foreground">
          {detail}
        </span>
      ) : null}
      {trailing}
    </InlineComboboxItem>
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
        <MentionOption
          key={option.label}
          detail={formatDateChipLabel(option.value, {
            relative: option.label === 'Remind me',
          })}
          icon={option.icon}
          label={option.label}
          onSelect={(tx) => {
            dateInsert(tx, { value: option.value });
          }}
        />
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

const selectSourceItem = (tx: Transaction, item: MentionSourceItem) => {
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
  mounted,
  onCreateSubPage,
  placement,
  searchTimeoutMs = DEFAULT_SEARCH_TIMEOUT_MS,
  sources,
}: SlotProps & {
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
  const editableRef = React.useMemo(
    () => ({
      current:
        typeof HTMLDivElement !== 'undefined' &&
        mounted?.host instanceof HTMLDivElement
          ? mounted.host
          : null,
    }),
    [mounted]
  );
  const [drillState, setDrillState] = React.useState<{
    anchorKey: string;
    sourceId: string;
  } | null>(null);
  const activeSourceRef = React.useRef<string | null>(null);
  const drillSourceRef = React.useRef<((sourceId: string) => void) | null>(
    null
  );
  const queryRef = React.useRef('');
  const contextSources = useMentionSources();
  const resolvedSources = sources ?? contextSources;

  return (
    <InlineCombobox
      editableRef={editableRef}
      trigger="@"
      triggerPreviousCharPattern={MENTION_PREVIOUS_CHAR_PATTERN}
      onKeyDown={(event) =>
        handleMentionSubmenuKeyDown({
          activeSourceId: activeSourceRef.current,
          editable: mounted?.host ?? null,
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
    ? `${ends(match.range).root ?? ''}:${match.range.anchor.pos}`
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

  const { isSearching, items: asyncItems } = useMentionSourceSearch({
    activeSourceId,
    enabled: hasMatch,
    query,
    sources,
    timeoutMs: searchTimeoutMs,
  });

  const clearPostTriggerQuery = React.useCallback(() => {
    if (!match || !match.query) return;

    const { from, to, root } = ends(match.range);
    const queryStart = point(from + match.trigger.length, root);

    editor.update(
      (tx) => {
        deleteRange(tx, span(queryStart.pos, to, root));
        select(tx, queryStart);
      },
      { save: false }
    );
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
      const items = rankOptions(
        toMentionOptions([...activeSource.items, ...asyncItems]),
        query
      );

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
            {items.map((item) => (
              <MentionOption
                key={item.ref}
                detail={item.description}
                icon={item.icon ?? activeSource.icon}
                label={item.label}
                onSelect={(tx) => selectSourceItem(tx, item)}
              />
            ))}
          </InlineComboboxGroup>
          <MentionScrollFade />
        </InlineComboboxContent>
      );
    }

    const showCategories = sources.length > 1 && query.trim().length === 0;
    const allItems = toMentionOptions([
      ...sources.flatMap((source) =>
        source.items.map((item) => ({
          ...item,
          group: item.group ?? source.label,
          icon: item.icon ?? source.icon,
          keywords: [source.label, ...(item.keywords ?? [])],
        }))
      ),
      ...asyncItems.map((item) => ({
        ...item,
        keywords: [
          ...(item.group ? [item.group] : []),
          ...(item.keywords ?? []),
        ],
      })),
    ]);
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
              <MentionOption
                key={`${MENTION_SOURCE_VALUE_PREFIX}${source.id}`}
                complete={false}
                data-source-id={source.id}
                icon={source.icon}
                label={source.label}
                trailing={
                  <ChevronRightIcon className="ms-auto size-3.5 text-muted-foreground rtl:rotate-180" />
                }
                value={`${MENTION_SOURCE_VALUE_PREFIX}${source.id}`}
                onClick={() => {
                  clearPostTriggerQuery();
                  setDrillState({ anchorKey, sourceId: source.id });
                }}
              />
            ))}
          </InlineComboboxGroup>
        ) : null}
        <InlineComboboxGroup>
          {showCategories ? (
            <InlineComboboxGroupLabel>Suggested</InlineComboboxGroupLabel>
          ) : null}
          {ranked.map((item) => (
            <MentionOption
              key={item.ref}
              detail={item.description}
              icon={item.icon}
              label={item.label}
              onSelect={(tx) => selectSourceItem(tx, item)}
            />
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
            onSelect={(tx) => selectSourceItem(tx, item)}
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
  { ref: '2', label: 'Admiral Dodd Rancit' },
  { ref: '3', label: 'Admiral Firmus Piett' },
  { ref: '4', label: 'Admiral Gial Ackbar' },
  { ref: '5', label: 'Admiral Ozzel' },
  { ref: '6', label: 'Admiral Raddus' },
  { ref: '7', label: 'Admiral Terrinald Screed' },
  { ref: '8', label: 'Admiral Trench' },
  { ref: '9', label: 'Admiral U.O. Statura' },
  { ref: '10', label: 'Agen Kolar' },
  { ref: '11', label: 'Agent Kallus' },
  { ref: '12', label: 'Aiolin and Morit Astarte' },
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
  { ref: '37', label: 'Biggs Darklighter' },
  { ref: '38', label: 'Black Krrsantan' },
  { ref: '39', label: 'Bo-Katan Kryze' },
  { ref: '40', label: 'Boba Fett' },
  { ref: '41', label: 'Bobbajo' },
  { ref: '42', label: 'Bodhi Rook' },
  { ref: '43', label: 'Borvo the Hutt' },
  { ref: '44', label: 'Boss Nass' },
  { ref: '45', label: 'Bossk' },
  { ref: '46', label: 'Breha Antilles-Organa' },
  { ref: '47', label: 'Bren Derlin' },
  { ref: '48', label: 'Brendol Hux' },
  { ref: '49', label: 'BT-1' },
];

export const MentionKit = [
  MentionPlugin,
  nodeView({
    component: MentionElement,
    type: MentionPlugin.key,
  }),
  slotView('afterEditable', MentionCombobox),
];
