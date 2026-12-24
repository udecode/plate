'use client';

import { cn } from 'cn';
import {
  BoldIcon,
  CheckCheckIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  EyeIcon,
  HistoryIcon,
  MoreHorizontalIcon,
  PenIcon,
  RotateCcwIcon,
  SaveIcon,
  SquarePenIcon,
  XIcon,
} from 'lucide-react';
import {
  type InitialValue,
  HistoryPlugin,
  focusEditor,
  persistedGet,
  scrollEditorIntoView,
} from 'platejs';
import {
  type AuthoredChangeGroup,
  type AuthoredView,
  authoredGroupOf,
  authoredGroups,
  authoredSetView,
  authoredView,
  suggestionColorOf,
} from 'platejs/authored';
import { useActiveAuthored, useAuthoredGroups } from 'platejs/authored/react';
import {
  type SavedComments,
  commentsAnchors,
  commentsGetThreads,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { isHotkey } from 'platejs/dom';
import {
  BoldPlugin,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FloatingDiscussionKit } from '@/registry/components/editor/floating-discussion';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { MarkToolbarButton } from '@/registry/components/editor/mark-toolbar-button';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { TableKit } from '@/registry/components/editor/table';
import { TableToolbarButton } from '@/registry/components/editor/table-toolbar-button';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import {
  UserDirectoryProvider,
  useUserDirectory,
} from '@/registry/components/editor/user-directory';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';
import {
  type SuggestionDecisionAction,
  type SuggestionDecisionOutcome,
  buildActiveSuggestionCss,
  canRewindSuggestionDecision,
  decideSuggestionBatch,
  decideSuggestionGroup,
  firstSuggestionGroupRange,
  formatSuggestionAppliedMessage,
  formatSuggestionOutcomeMessage,
  rewindSuggestionDecision,
} from '@/registry/lib/suggestion-review';

import {
  createFormattingDocument,
  createSuggestionDocument,
  createTableDocument,
  suggestionUserId,
  suggestionUsers,
} from './values/suggestion-document';

const PREVIOUS_KEYS = ['shift+f7', 'mod+alt+bracketleft', 'mod+alt+['];
const NEXT_KEYS = ['f7', 'mod+alt+bracketright', 'mod+alt+]'];
const ACCEPT_KEYS = ['mod+shift+y'];
const REJECT_KEYS = ['mod+shift+u'];

const ALL_AUTHORS = 'all';

const suggestionDemoKit = [
  HistoryPlugin,
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...TableKit,
  ...SuggestionKit,
  ...FloatingDiscussionKit,
];

const MODES = {
  suggesting: {
    icon: <SquarePenIcon />,
    label: 'Suggesting',
    view: { intent: 'propose' },
  },
  editing: { icon: <PenIcon />, label: 'Editing', view: { intent: 'edit' } },
  final: {
    icon: <EyeIcon />,
    label: 'Final preview',
    view: { preview: 'proposed' },
  },
  original: {
    icon: <HistoryIcon />,
    label: 'Original preview',
    view: { preview: 'accepted' },
  },
} satisfies Record<
  string,
  {
    icon: React.ReactNode;
    label: string;
    view: Parameters<typeof authoredSetView>[1];
  }
>;

type Mode = keyof typeof MODES;

const modeOf = (view: AuthoredView): Mode => {
  if ('preview' in view) {
    return view.preview === 'proposed' ? 'final' : 'original';
  }

  return view.intent === 'propose' ? 'suggesting' : 'editing';
};

// The margin card already marks the active suggestion, so only its Accept is
// filled and only it offers a reply.
const ACTIVE_CARD_CLASS = cn(
  "[&_[data-floating-discussion-card][data-active=true]_button[aria-label='Accept_suggestion']]:border-primary",
  "[&_[data-floating-discussion-card][data-active=true]_button[aria-label='Accept_suggestion']]:bg-primary",
  "[&_[data-floating-discussion-card][data-active=true]_button[aria-label='Accept_suggestion']]:text-primary-foreground",
  "[&_[data-floating-discussion-card][data-active=true]_button[aria-label='Accept_suggestion']:hover]:bg-primary/90",
  '[&_[data-floating-discussion-card][data-active=false]_[data-slot=comment-composer]]:hidden'
);

// Previews show a finished document, so nothing in them offers a decision. The
// margin keeps its width, so the text does not reflow on the way in or out.
const PREVIEW_CLASS =
  '[&_[data-floating-discussion]]:invisible [&_div:has(>[data-discussion-block-trigger])]:hidden';

const READ_ONLY_CLASS =
  '[&_.editor-suggestion-actions]:hidden [&_[data-slot=comment-composer]]:hidden';

/** Whether the margin shows the suggestion cards, rather than the popover. */
function useMarginCards(frame: HTMLElement | null) {
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      if (!frame) return () => {};

      const observer = new MutationObserver(onChange);

      observer.observe(frame, {
        attributeFilter: ['data-floating-discussion-active'],
        attributes: true,
        subtree: true,
      });

      return () => observer.disconnect();
    },
    [frame]
  );
  const read = React.useCallback(
    () =>
      Boolean(frame?.querySelector('[data-floating-discussion-active="true"]')),
    [frame]
  );

  return React.useSyncExternalStore(subscribe, read, () => false);
}

function useSuggestionReview(frame: HTMLElement | null) {
  const editor = useEditor();
  const userDirectory = useUserDirectory();
  const marginCards = useMarginCards(frame);
  const { activeId, setActiveId } = useActiveAuthored();
  const readOnly = useEditorSelector((current) => current.state.readOnly, {
    dependsOn: 'readOnly',
  });
  const mode = useEditorSelector((current) => modeOf(authoredView(current)), {
    dependsOn: 'authored',
  });
  const isPreview = mode === 'final' || mode === 'original';

  const allGroups = useAuthoredGroups();
  const [selectedAuthor, setSelectedAuthor] = React.useState<string | null>(
    null
  );
  const authorId = allGroups.some((group) => group.authorId === selectedAuthor)
    ? selectedAuthor
    : null;
  const activeAuthorId = allGroups.find(
    (group) => group.id === activeId
  )?.authorId;

  // Opening another author's card ends the filter, so the bar and the shortcuts
  // always act on the card that is highlighted.
  if (authorId && activeAuthorId && activeAuthorId !== authorId) {
    setSelectedAuthor(null);
  }

  const groups = authorId
    ? allGroups.filter((group) => group.authorId === authorId)
    : allGroups;

  // The place in the queue outlives the active card, so deciding a suggestion
  // lands on the one after it and leaving a preview returns to the same one.
  const [lastIndex, setLastIndex] = React.useState(0);
  const activeIndex = groups.findIndex((group) => group.id === activeId);
  const index =
    activeIndex !== -1 ? activeIndex : Math.min(lastIndex, groups.length - 1);
  const current: AuthoredChangeGroup | null = groups[index] ?? null;

  if (activeIndex !== -1 && activeIndex !== lastIndex) {
    setLastIndex(activeIndex);
  }

  const currentId = current?.id ?? null;

  React.useEffect(() => {
    if (marginCards && !isPreview && !activeId && currentId) {
      setActiveId(currentId);
    }
  }, [activeId, currentId, isPreview, marginCards, setActiveId]);

  // Below the margin width an active suggestion opens the popover, which only
  // a press on the text should do.
  React.useEffect(() => {
    if (!marginCards) return undefined;

    return () => setActiveId(null);
  }, [marginCards, setActiveId]);

  const nameOf = (id: string) => userDirectory.getUser(id)?.name ?? id;
  const canStep = !isPreview && groups.length > 1;
  const canDecide = !readOnly && !isPreview && current !== null;

  const queueOf = (author: string | null) =>
    authoredGroups(editor, author ? { authorId: author } : undefined);

  const goTo = (queue: readonly AuthoredChangeGroup[], nextIndex: number) => {
    const next = queue[nextIndex];

    setLastIndex(Math.max(0, nextIndex));
    if (marginCards || activeId) setActiveId(next?.id ?? null);

    const range = next ? firstSuggestionGroupRange(editor, next.id) : null;

    if (range) {
      scrollEditorIntoView(editor, range, {
        block: 'nearest',
        scrollMargin: 72,
        scrollMode: 'if-needed',
      });
    }
  };

  const step = (direction: -1 | 1) => {
    if (!canStep) return;
    goTo(groups, (index + direction + groups.length) % groups.length);
  };

  /** Confirms an applied decision, or explains why nothing changed. */
  const report = (
    action: SuggestionDecisionAction,
    result: SuggestionDecisionOutcome,
    options: {
      count?: number;
      filterName?: string;
      queueAuthorId?: string | null;
      retry?: (related: readonly string[]) => void;
    } = {}
  ) => {
    const { count, filterName, queueAuthorId = null, retry } = options;

    if (result.status === 'applied') {
      const [changeId] = result.ids;

      toast(
        formatSuggestionAppliedMessage({
          action,
          count,
          dropped: result.dropped,
          filterName,
        }),
        {
          action:
            changeId && canRewindSuggestionDecision(editor, changeId)
              ? {
                  label: 'Undo',
                  onClick: () => {
                    if (!rewindSuggestionDecision(editor, changeId)) {
                      toast.info('That decision can no longer be undone.');

                      return;
                    }

                    const restored = authoredGroupOf(editor, changeId);
                    const queue = queueOf(queueAuthorId);

                    goTo(
                      queue,
                      queue.findIndex((group) => group.id === restored?.id)
                    );
                  },
                }
              : undefined,
          id: 'suggestion-decision',
        }
      );

      return;
    }

    const message = formatSuggestionOutcomeMessage(result);

    if (!message) return;
    toast.info(message, {
      action:
        result.status === 'blocked' && result.with.length > 0 && retry
          ? {
              label: action === 'accept' ? 'Accept related' : 'Reject related',
              onClick: () => retry(result.with),
            }
          : undefined,
      id: 'suggestion-decision',
    });
  };

  const decide = (
    action: SuggestionDecisionAction,
    related: readonly string[] = []
  ) => {
    if (!canDecide || !current) return;

    const result = decideSuggestionGroup({
      action,
      editor,
      group: current,
      related,
    });

    if (result.status === 'applied' || result.status === 'unchanged') {
      const remaining = queueOf(authorId);

      goTo(remaining, Math.min(index, remaining.length - 1));
    }
    report(action, result, {
      queueAuthorId: authorId,
      retry: (ids) => decide(action, ids),
    });
  };

  const decideAll = (action: SuggestionDecisionAction) => {
    if (!canDecide) return;

    const { outcome } = decideSuggestionBatch({
      action,
      editor,
      scope: authorId ? { authorId, kind: 'author' } : { kind: 'all' },
    });

    if (outcome.status === 'applied') {
      setLastIndex(0);
      setSelectedAuthor(null);
    }
    report(action, outcome, {
      count: groups.length,
      filterName: authorId ? nameOf(authorId) : undefined,
    });
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      (event.target instanceof Element &&
        event.target.closest('[data-slot="comment-composer"], input, textarea'))
    ) {
      return;
    }

    const run = isHotkey(PREVIOUS_KEYS, event)
      ? canStep && (() => step(-1))
      : isHotkey(NEXT_KEYS, event)
        ? canStep && (() => step(1))
        : isHotkey(ACCEPT_KEYS, event)
          ? canDecide && (() => decide('accept'))
          : isHotkey(REJECT_KEYS, event)
            ? canDecide && (() => decide('reject'))
            : false;

    if (!run) return;
    event.preventDefault();
    run();
  };

  return {
    activeId,
    allGroups,
    authorId,
    canDecide,
    canStep,
    current,
    decide,
    decideAll,
    groups,
    index,
    isPreview,
    mode,
    nameOf,
    onKeyDown,
    readOnly,
    setAuthorId: (next: string | null) => {
      setActiveId(null);
      setSelectedAuthor(next);
      setLastIndex(0);
    },
    step,
  };
}

type SuggestionReview = ReturnType<typeof useSuggestionReview>;

function SuggestionShell({
  'aria-label': ariaLabel,
  tools,
}: {
  'aria-label': string;
  tools?: React.ReactNode;
}) {
  const editor = useEditor();
  const scopeId = React.useId();
  const [frame, setFrame] = React.useState<HTMLDivElement | null>(null);
  const review = useSuggestionReview(frame);
  const { activeId, current, isPreview, onKeyDown, readOnly } = review;

  return (
    <EditorFrame
      ref={setFrame}
      className={cn(
        'min-h-[360px] bg-background outline-none in-data-[block-preview]:min-h-0',
        ACTIVE_CARD_CLASS,
        isPreview && PREVIEW_CLASS,
        readOnly && READ_ONLY_CLASS
      )}
      data-suggestion-review-scope={scopeId}
      onKeyDown={onKeyDown}
      // Pressing a card focuses the frame, so the shortcuts still reach it.
      tabIndex={-1}
    >
      {current && !isPreview && current.id !== activeId && (
        <style>
          {buildActiveSuggestionCss({
            colorSlot: suggestionColorOf(current.authorId, {
              userId: editor.userId,
            }),
            groupId: current.id,
            scopeAttr: 'data-suggestion-review-scope',
            scopeId,
          })}
        </style>
      )}
      <SuggestionBar review={review} tools={tools} />
      <EditorContainer>
        <Editor
          aria-label={ariaLabel}
          className="h-auto pb-24"
          readOnly={readOnly}
          variant="demo"
        />
      </EditorContainer>
    </EditorFrame>
  );
}

const BAR_ICON_BUTTON =
  'extend-touch-target @max-[30rem]/bar:w-7 @max-[30rem]/bar:min-w-7 @max-[30rem]/bar:px-0';

// A narrow docs embed has no room for history next to a demo's own tools.
const NARROW_TOOLS_HIDDEN = '@max-[24rem]/bar:hidden';

function BarDivider({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn('mx-1 h-4 w-px shrink-0 bg-border', className)}
    />
  );
}

function SuggestionBar({
  review,
  tools,
}: {
  review: SuggestionReview;
  tools?: React.ReactNode;
}) {
  return (
    <Toolbar
      aria-label="Suggestion review"
      className="@container/bar h-11 shrink-0 gap-0.5 overflow-x-clip border-b bg-background px-1.5 sm:px-2 print:hidden"
      data-editor-keep-selection-visible=""
      data-slot="suggestion-demo-bar"
    >
      {!review.readOnly && (
        <>
          <div
            className={cn(
              'flex shrink-0 items-center gap-0.5',
              Boolean(tools) && NARROW_TOOLS_HIDDEN
            )}
          >
            <UndoToolbarButton aria-label="Undo" className={BAR_ICON_BUTTON} />
            <RedoToolbarButton aria-label="Redo" className={BAR_ICON_BUTTON} />
          </div>
          {tools}
          <BarDivider />
        </>
      )}
      <SuggestionStepper review={review} />
      <div className="ms-auto flex shrink-0 items-center gap-0.5 @min-[30rem]/bar:gap-1">
        {review.readOnly ? (
          <ReviewViewToggle mode={review.mode} />
        ) : (
          <>
            <DecisionButtons compact={Boolean(tools)} review={review} />
            <ModeMenu
              expanded={review.isPreview || review.groups.length === 0}
              mode={review.mode}
            />
            <ReviewOptionsMenu review={review} />
          </>
        )}
      </div>
    </Toolbar>
  );
}

function SuggestionStepper({ review }: { review: SuggestionReview }) {
  const { canStep, groups, index, step } = review;
  const previousProps = useShortcutProps(
    { tooltip: 'Previous suggestion' },
    PREVIOUS_KEYS
  );
  const nextProps = useShortcutProps({ tooltip: 'Next suggestion' }, NEXT_KEYS);

  if (groups.length === 0) {
    return (
      <span
        aria-live="polite"
        className="px-1.5 text-xs whitespace-nowrap text-muted-foreground"
      >
        No suggestions
      </span>
    );
  }

  return (
    <div className="flex shrink-0 items-center">
      <ToolbarButton
        className={BAR_ICON_BUTTON}
        disabled={!canStep}
        onClick={() => step(-1)}
        tooltip="Previous suggestion"
        {...previousProps}
      >
        <ChevronUpIcon />
      </ToolbarButton>
      <span
        aria-live="polite"
        className="min-w-9 text-center text-xs font-medium whitespace-nowrap text-muted-foreground tabular-nums"
        data-slot="suggestion-demo-counter"
      >
        {index + 1} / {groups.length}
      </span>
      <ToolbarButton
        className={BAR_ICON_BUTTON}
        disabled={!canStep}
        onClick={() => step(1)}
        tooltip="Next suggestion"
        {...nextProps}
      >
        <ChevronDownIcon />
      </ToolbarButton>
    </div>
  );
}

/**
 * Accept and Reject for the current suggestion, shown while the frame is too
 * narrow for the margin cards that otherwise hold them.
 */
function DecisionButtons({
  compact,
  review,
}: {
  compact: boolean;
  review: SuggestionReview;
}) {
  const acceptProps = useShortcutProps({}, ACCEPT_KEYS);
  const rejectProps = useShortcutProps({}, REJECT_KEYS);

  if (!review.canDecide) return null;

  return (
    <div className="flex items-center gap-1 min-[1200px]:@min-[900px]/bar:hidden">
      <Button
        aria-label="Accept suggestion"
        className="extend-touch-target h-8 px-2.5 text-xs"
        onClick={() => review.decide('accept')}
        size="sm"
        type="button"
        {...acceptProps}
      >
        <CheckIcon className="size-3.5" />
        <span
          className={cn(
            'hidden',
            compact ? '@min-[30rem]/bar:inline' : '@min-[23rem]/bar:inline'
          )}
        >
          Accept
        </span>
      </Button>
      <Button
        aria-label="Reject suggestion"
        className="extend-touch-target size-8 text-muted-foreground"
        onClick={() => review.decide('reject')}
        size="icon-sm"
        type="button"
        variant="outline"
        {...rejectProps}
      >
        <XIcon className="size-3.5" />
      </Button>
    </div>
  );
}

function ModeMenu({ expanded, mode }: { expanded: boolean; mode: Mode }) {
  const editor = useEditor();
  const [open, setOpen] = React.useState(false);

  return (
    <DropdownMenu modal={false} onOpenChange={setOpen} open={open}>
      <DropdownMenuTrigger>
        <ToolbarButton
          aria-label={`Mode: ${MODES[mode].label}`}
          className="extend-touch-target @max-[30rem]/bar:ps-1.5"
          isDropdown
          pressed={open}
        >
          {MODES[mode].icon}
          <span
            className={expanded ? undefined : 'hidden @min-[30rem]/bar:inline'}
          >
            {MODES[mode].label}
          </span>
        </ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-44"
        onFinalFocus={(event) => {
          event.preventDefault();
          if ('intent' in authoredView(editor)) {
            focusEditor(editor, { preventScroll: true });
          }
        }}
      >
        <DropdownMenuRadioGroup
          onValueChange={(value) => {
            authoredSetView(editor, MODES[value as Mode].view);
          }}
          value={mode}
        >
          <ModeItem mode="suggesting" />
          <ModeItem mode="editing" />
          <DropdownMenuSeparator />
          <ModeItem mode="final" />
          <ModeItem mode="original" />
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ModeItem({ mode }: { mode: Mode }) {
  return (
    <DropdownMenuRadioItem
      className="*:[svg]:text-muted-foreground"
      value={mode}
    >
      {MODES[mode].icon}
      {MODES[mode].label}
    </DropdownMenuRadioItem>
  );
}

function ReviewOptionsMenu({ review }: { review: SuggestionReview }) {
  const { allGroups, authorId, canDecide, decideAll, nameOf, setAuthorId } =
    review;
  const [open, setOpen] = React.useState(false);
  const counts = new Map<string, number>();

  for (const group of allGroups) {
    counts.set(group.authorId, (counts.get(group.authorId) ?? 0) + 1);
  }

  const scope = authorId ? ` by ${nameOf(authorId)}` : '';

  return (
    <DropdownMenu modal={false} onOpenChange={setOpen} open={open}>
      <DropdownMenuTrigger>
        <ToolbarButton
          aria-label="Review options"
          className={cn(BAR_ICON_BUTTON, authorId && 'bg-accent')}
          disabled={!canDecide}
          pressed={open}
          tooltip="Review options"
        >
          <MoreHorizontalIcon />
        </ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        {counts.size > 1 && (
          <>
            <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
              Review by author
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              onValueChange={(value) =>
                setAuthorId(value === ALL_AUTHORS ? null : value)
              }
              value={authorId ?? ALL_AUTHORS}
            >
              <DropdownMenuRadioItem
                className="tabular-nums"
                value={ALL_AUTHORS}
              >
                All authors ({allGroups.length})
              </DropdownMenuRadioItem>
              {[...counts].map(([id, count]) => (
                <DropdownMenuRadioItem
                  className="tabular-nums"
                  key={id}
                  value={id}
                >
                  {nameOf(id)} ({count})
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={() => decideAll('accept')}>
          <CheckCheckIcon />
          Accept all{scope}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => decideAll('reject')}>
          <XIcon />
          Reject all{scope}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const REVIEW_VIEWS = [
  { label: 'Show changes', mode: 'editing' },
  { label: 'Final', mode: 'final' },
  { label: 'Original', mode: 'original' },
] as const;

function ReviewViewToggle({ mode }: { mode: Mode }) {
  const editor = useEditor();

  return (
    <div
      aria-label="Review view"
      className="flex h-8 items-center gap-0.5 rounded-lg bg-muted p-0.5"
      role="group"
    >
      {REVIEW_VIEWS.map((view) => (
        <Button
          key={view.mode}
          aria-pressed={view.mode === mode}
          className="extend-touch-target h-7 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs dark:hover:bg-transparent"
          onClick={() => authoredSetView(editor, MODES[view.mode].view)}
          size="sm"
          type="button"
          variant="ghost"
        >
          {view.label}
        </Button>
      ))}
    </div>
  );
}

export function SuggestionWorkspace({
  'aria-label': ariaLabel,
  createDocument,
  tools,
}: {
  'aria-label': string;
  createDocument: () => InitialValue;
  tools?: React.ReactNode;
}) {
  const [initialValue] = React.useState(createDocument);
  const editor = useCreateEditor({
    initialValue,
    plugins: suggestionDemoKit,
    userId: suggestionUserId,
  });

  return (
    <UserDirectoryProvider initialUsers={suggestionUsers}>
      <EditorRoot authored={{ intent: 'propose' }} editor={editor}>
        <SuggestionShell aria-label={ariaLabel} tools={tools} />
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

export function SuggestionFormatTab() {
  return (
    <SuggestionWorkspace
      aria-label="Launch announcement"
      createDocument={createFormattingDocument}
      tools={
        <MarkToolbarButton
          aria-label="Bold"
          className={BAR_ICON_BUTTON}
          plugin={BoldPlugin}
        >
          <BoldIcon />
        </MarkToolbarButton>
      }
    />
  );
}

export function SuggestionTableTab() {
  return (
    <SuggestionWorkspace
      aria-label="Launch readiness"
      createDocument={createTableDocument}
      tools={<TableToolbarButton />}
    />
  );
}

export function SuggestionViewTab() {
  const [initialValue] = React.useState(createSuggestionDocument);
  const editor = useCreateEditor({
    initialValue,
    plugins: suggestionDemoKit,
    userId: suggestionUserId,
  });

  return (
    <UserDirectoryProvider initialUsers={suggestionUsers}>
      <EditorRoot editor={editor} readOnly>
        <SuggestionShell aria-label="Q3 launch brief" />
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

type SuggestionSnapshot = {
  comments: SavedComments | null;
  document: InitialValue;
};

export function SuggestionPersistenceTab() {
  const [saved, setSaved] = React.useState<SuggestionSnapshot | null>(null);
  const [loaded, setLoaded] = React.useState<SuggestionSnapshot>(() => ({
    comments: null,
    document: createSuggestionDocument(),
  }));
  const editor = useCreateEditor(
    {
      initialValue: loaded.document,
      plugins: [
        ...suggestionDemoKit,
        CommentsPlugin.configure({
          initialState: { initialComments: loaded.comments },
        }),
      ],
      userId: suggestionUserId,
    },
    [loaded]
  );

  return (
    <UserDirectoryProvider initialUsers={suggestionUsers}>
      <EditorRoot
        key={editor.id}
        authored={{ intent: 'propose' }}
        editor={editor}
      >
        <SuggestionShell
          aria-label="Q3 launch brief"
          tools={
            <>
              <BarDivider className={NARROW_TOOLS_HIDDEN} />
              <ToolbarButton
                aria-label="Save snapshot"
                className={BAR_ICON_BUTTON}
                onClick={() => {
                  setSaved(
                    structuredClone({
                      comments: {
                        anchors: commentsAnchors(editor),
                        threads: commentsGetThreads(editor),
                      },
                      document: persistedGet(editor),
                    })
                  );
                  toast('Snapshot saved with its suggestions and replies.', {
                    id: 'suggestion-snapshot',
                  });
                }}
                tooltip="Save snapshot"
              >
                <SaveIcon />
                <span className="hidden @min-[42rem]/bar:inline">Save</span>
              </ToolbarButton>
              <ToolbarButton
                aria-label="Reload snapshot"
                className={BAR_ICON_BUTTON}
                disabled={!saved}
                onClick={() => {
                  if (!saved) return;
                  setLoaded(structuredClone(saved));
                  toast('Snapshot reloaded. Later changes were discarded.', {
                    id: 'suggestion-snapshot',
                  });
                }}
                tooltip="Reload snapshot"
              >
                <RotateCcwIcon />
                <span className="hidden @min-[42rem]/bar:inline">Reload</span>
              </ToolbarButton>
            </>
          }
        />
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
