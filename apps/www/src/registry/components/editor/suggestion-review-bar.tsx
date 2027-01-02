'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MoreHorizontalIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import { hasPlugin } from 'platejs';
import { type AuthoredChange, AuthoredPlugin } from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { getEditableElement } from 'platejs/dom';
import { type Editor, useEditor, useEditorHistory } from 'platejs/react';
import { userColorOf } from 'platejs/sync';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/registry/components/editor/popover';
import {
  type SuggestionReviewSummary,
  type SuggestionReviewView,
  useSuggestionReviewQueue,
} from '@/registry/components/editor/suggestion-review-queue';
import {
  isAIAuthorId,
  useUser,
} from '@/registry/components/editor/user-directory';
import {
  buildActiveSuggestionCss,
  type SuggestionDecisionAction,
} from '@/registry/lib/suggestion-review';

function ReviewTargetStyles({
  editor,
  group,
}: {
  editor: Editor;
  group: AuthoredChange;
}) {
  const scopeId = React.useId();

  React.useEffect(() => {
    const editable = getEditableElement(editor);
    if (!editable) return undefined;

    editable.setAttribute('data-editor-review-scope', scopeId);

    return () => {
      if (editable.getAttribute('data-editor-review-scope') === scopeId) {
        editable.removeAttribute('data-editor-review-scope');
      }
    };
  }, [editor, scopeId]);

  const colorSlot = userColorOf(group.author, {
    self: editor.userId,
  });

  return (
    <style data-editor-review-target={group.id}>
      {buildActiveSuggestionCss({
        colorSlot,
        groupId: group.id,
        scopeAttr: 'data-editor-review-scope',
        scopeId,
      })}
    </style>
  );
}

const REVIEW_VIEWS = [
  {
    label: 'Show changes',
    title: 'Show changes inline',
    value: 'markup',
  },
  {
    label: 'Final',
    title: 'Clean preview with changes applied',
    value: 'final',
  },
  {
    label: 'Original',
    title: 'Preview original without changes',
    value: 'original',
  },
] as const satisfies ReadonlyArray<{
  label: string;
  title: string;
  value: SuggestionReviewView;
}>;

const REVIEW_BAR_ICON_BUTTON =
  'extend-touch-target h-10 min-h-10 min-w-8 px-1 md:h-6 md:min-h-0 md:min-w-0 md:px-1 md:@[34rem]/bar:px-1.5 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:min-w-8 pointer-coarse:px-1 pointer-coarse:after:-inset-1';
const REVIEW_BAR_ACTION_BUTTON =
  'extend-touch-target h-10 min-h-10 min-w-0 gap-1 px-2 md:h-6 md:min-h-0 md:px-1.5 md:@[34rem]/bar:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-2 pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1';
const REVIEW_BAR_SECONDARY_BUTTON =
  'extend-touch-target h-10 min-h-10 min-w-10 px-2.5 md:h-6 md:min-h-0 md:min-w-0 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10 pointer-coarse:px-2.5 pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1';

function ReviewViewToggle({
  className,
  fullWidth = false,
  onChange,
  value,
}: {
  className?: string;
  fullWidth?: boolean;
  onChange: (value: SuggestionReviewView) => void;
  value: SuggestionReviewView;
}) {
  return (
    <div
      aria-label="Review view"
      className={cn(
        'flex shrink-0 items-center rounded-md border border-border/80 bg-muted/50 p-0.5 md:h-6 pointer-coarse:h-auto',
        fullWidth && 'w-full',
        className
      )}
      data-slot="suggestion-review-view"
      role="group"
    >
      {REVIEW_VIEWS.map((option) => (
        <Button
          key={option.value}
          aria-pressed={value === option.value}
          className={cn(
            'extend-touch-target h-10 min-h-10 px-2 text-xs font-medium text-foreground/75 hover:bg-transparent hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-2xs md:h-4.5 md:min-h-0 dark:hover:bg-transparent dark:data-[state=active]:bg-background pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1',
            fullWidth && 'flex-auto'
          )}
          data-slot={
            option.value === 'markup' ? 'suggestion-show-changes' : undefined
          }
          data-state={value === option.value ? 'active' : 'inactive'}
          onClick={() => onChange(option.value)}
          size="xs"
          title={option.title}
          type="button"
          variant="ghost"
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
}

// Prefixed author values never collide with the all-authors value, and the
// select never receives an empty string, which Radix reserves for clearing.
const ALL_AUTHORS_VALUE = 'all';
const AUTHOR_VALUE_PREFIX = 'author:';

function AuthorOption({
  authorId,
  count,
}: {
  authorId: string;
  count: number;
}) {
  const user = useUser(authorId);

  return (
    <SelectItem className="text-xs" value={`${AUTHOR_VALUE_PREFIX}${authorId}`}>
      {`${user?.name ?? authorId} (${count})`}
    </SelectItem>
  );
}

function AuthorFilterSelect({
  allCount,
  authorCounts,
  authors,
  label,
  onValueChange,
  triggerClassName,
  value,
}: {
  allCount: number;
  authorCounts: ReadonlyMap<string, number>;
  authors: readonly string[];
  label: string;
  onValueChange: (value: string | null) => void;
  triggerClassName: string;
  value: string;
}) {
  return (
    <Select onValueChange={onValueChange} value={value}>
      <SelectTrigger
        aria-label="Filter suggestions by author"
        className={triggerClassName}
        size="sm"
      >
        <SelectValue>{label}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        <SelectItem className="text-xs" value={ALL_AUTHORS_VALUE}>
          {`All authors (${allCount})`}
        </SelectItem>
        {authors.map((authorId) => (
          <AuthorOption
            key={authorId}
            authorId={authorId}
            count={authorCounts.get(authorId) ?? 0}
          />
        ))}
      </SelectContent>
    </Select>
  );
}

function ActiveAuthorLabel({
  authorId,
  className,
}: {
  authorId: string;
  className?: string;
}) {
  const user = useUser(authorId);
  const name = user?.name ?? authorId;

  return (
    <span
      className={cn(
        'inline-flex min-w-0 shrink items-center gap-1 font-medium text-foreground @[48rem]/bar:shrink-0',
        className
      )}
      data-slot="suggestion-review-author"
      title={name}
    >
      {isAIAuthorId(authorId) && (
        <PlateAiIcon className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <span className="max-w-32 truncate">{name}</span>
    </span>
  );
}

function ActiveSuggestionMeta({
  authorId,
  compact = false,
  conflictLabel,
  hideOnNarrowBar = false,
  isPreview,
  previewEditBlocked,
  summary,
  variant,
}: {
  authorId: string;
  compact?: boolean;
  conflictLabel: string | null;
  hideOnNarrowBar?: boolean;
  isPreview: boolean;
  previewEditBlocked: boolean;
  summary: SuggestionReviewSummary;
  variant: 'inline' | 'popover';
}) {
  if (variant === 'popover') {
    return (
      <div className="space-y-1 text-muted-foreground">
        <div className="flex flex-wrap items-center gap-1.5">
          <ActiveAuthorLabel authorId={authorId} className="shrink-0" />
          <span>· {summary.label}</span>
          {conflictLabel && (
            <span
              className="text-amber-600 dark:text-amber-400"
              data-slot="suggestion-review-conflict"
            >
              · {conflictLabel}
            </span>
          )}
          {isPreview && !previewEditBlocked && (
            <span className="text-amber-600 dark:text-amber-400">
              · Read-only preview
            </span>
          )}
        </div>
        {summary.reason && (
          <p className="text-foreground/80">{summary.reason}</p>
        )}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex min-w-0 flex-1 overflow-hidden text-muted-foreground',
        hideOnNarrowBar && '@max-[28rem]/bar:hidden',
        compact
          ? 'items-center gap-1.5'
          : 'flex-col justify-center @[46rem]/bar:flex-row @[46rem]/bar:items-center @[46rem]/bar:justify-start @[46rem]/bar:gap-1.5'
      )}
      data-slot="suggestion-review-meta"
      title={[summary.label, conflictLabel, summary.reason]
        .filter(Boolean)
        .join(' — ')}
    >
      <ActiveAuthorLabel
        authorId={authorId}
        className={!compact ? 'leading-tight' : undefined}
      />
      {!compact && (
        <span className="truncate text-[11px] leading-tight text-muted-foreground @[46rem]/bar:shrink-0 @[46rem]/bar:overflow-visible @[46rem]/bar:text-xs @[46rem]/bar:leading-normal @[46rem]/bar:whitespace-nowrap">
          <span aria-hidden="true" className="hidden @[46rem]/bar:inline">
            ·{' '}
          </span>
          {summary.label}
        </span>
      )}
      {conflictLabel && (
        <span
          className="hidden shrink-0 whitespace-nowrap text-amber-600 @[40rem]/bar:inline dark:text-amber-400"
          data-slot="suggestion-review-conflict"
        >
          · {conflictLabel}
        </span>
      )}
      {isPreview && !previewEditBlocked && (
        <span
          className="hidden shrink-0 whitespace-nowrap text-amber-600 @[48rem]/bar:inline dark:text-amber-400"
          data-slot="suggestion-review-preview-notice"
        >
          · Read-only preview
        </span>
      )}
      {summary.reason && (
        <span
          className={cn(
            '@container/reason hidden min-w-0 flex-1',
            compact ? '@[20rem]/bar:block' : '@[48rem]/bar:block'
          )}
        >
          <span
            className="hidden truncate text-foreground/80 @[5.5rem]/reason:block"
            data-slot="suggestion-review-reason"
            title={summary.reason}
          >
            · {summary.reason}
          </span>
        </span>
      )}
    </div>
  );
}

function BulkDecisionButtons({
  disabled,
  filterName,
  onDecideAll,
}: {
  disabled: boolean;
  filterName: string | null;
  onDecideAll: (action: SuggestionDecisionAction) => void;
}) {
  return (
    <>
      <Button
        aria-label={`Accept all suggestions${filterName ? ` by ${filterName}` : ''}`}
        className={cn(
          REVIEW_BAR_SECONDARY_BUTTON,
          'hover:bg-emerald-500/10 hover:text-emerald-700 dark:hover:bg-emerald-500/15 dark:hover:text-emerald-300'
        )}
        disabled={disabled}
        onClick={() => onDecideAll('accept')}
        size="xs"
        title={
          filterName
            ? `Accept every suggestion by ${filterName}`
            : 'Accept every suggestion'
        }
        type="button"
        variant="ghost"
      >
        Accept all
        {filterName && (
          <span className="max-w-24 truncate">by {filterName}</span>
        )}
      </Button>
      <Button
        aria-label={`Reject all suggestions${filterName ? ` by ${filterName}` : ''}`}
        className={cn(
          REVIEW_BAR_SECONDARY_BUTTON,
          'hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/15'
        )}
        disabled={disabled}
        onClick={() => onDecideAll('reject')}
        size="xs"
        title={
          filterName
            ? `Reject every suggestion by ${filterName}`
            : 'Reject every suggestion'
        }
        type="button"
        variant="ghost"
      >
        Reject all
        {filterName && (
          <span className="max-w-24 truncate">by {filterName}</span>
        )}
      </Button>
    </>
  );
}

function AuthorUndoButton({
  authorName,
  className,
  disabled,
}: {
  authorName: string;
  className?: string;
  disabled: boolean;
}) {
  const { canUndo, undo } = useEditorHistory();

  if (!canUndo) return null;

  return (
    <Button
      aria-label={`Undo last edit by ${authorName}`}
      className={cn(REVIEW_BAR_SECONDARY_BUTTON, className)}
      disabled={disabled}
      onClick={undo}
      size="xs"
      title={`Undo last edit by ${authorName}`}
      type="button"
      variant="ghost"
    >
      <Undo2Icon className="size-3.5" />
      Undo
      <span className="max-w-24 truncate">{authorName}</span>
    </Button>
  );
}

/**
 * Keyboard multi-hunk review bar over pending `AuthoredPlugin` suggestion
 * groups. Supports Prev/Next stepping (`Shift+F7` / `F7` and `Mod+Alt+[/]`),
 * Accept/Reject and advance (`Mod+Shift+Y` / `Mod+Shift+U` and `Mod+Alt+Y/N`),
 * author filtering, related-change resolution, undoable bulk decisions, and a
 * `Markup | Final | Original` view toggle.
 */
export function SuggestionReviewBar({
  align = 'default',
  className,
  compact = false,
  focusGroupId = null,
  showDecisionButtons = true,
  showViewToggle = true,
  showWhenProposing = false,
  suppressDecisionToast = false,
}: {
  /** Align horizontal padding with the document column (`'editor'`) or full-bleed bar (`'default'`). */
  align?: 'default' | 'editor';
  className?: string;
  /** Compact single-row layout that omits the stepper on single-group queues and surfaces reasons earlier. */
  compact?: boolean;
  /** Focus this suggestion group in the bar when it arrives without opening an inline discussion popover. */
  focusGroupId?: string | null;
  scrollMargin?: number;
  /** Show per-suggestion Accept and Reject buttons in the bar. */
  showDecisionButtons?: boolean;
  /** Show the `Markup | Final | Original` view toggle. */
  showViewToggle?: boolean;
  /** Reserve the bar with a `0 suggestions` state while Suggesting mode is active so the first edit never shifts layout. */
  showWhenProposing?: boolean;
  /** Omit the decision toast when the surrounding workspace already confirms approvals inline. */
  suppressDecisionToast?: boolean;
}) {
  const editor = useEditor();

  if (
    !hasPlugin(editor, AuthoredPlugin) ||
    !hasPlugin(editor, AuthoredReactPlugin)
  ) {
    return null;
  }

  return (
    <SuggestionReviewBarContent
      align={align}
      className={className}
      compact={compact}
      editor={editor}
      focusGroupId={focusGroupId}
      showDecisionButtons={showDecisionButtons}
      showViewToggle={showViewToggle}
      showWhenProposing={showWhenProposing}
      suppressDecisionToast={suppressDecisionToast}
    />
  );
}

function SuggestionReviewBarContent({
  align,
  className,
  compact,
  editor,
  focusGroupId,
  showDecisionButtons,
  showViewToggle,
  showWhenProposing,
  suppressDecisionToast,
}: {
  align: 'default' | 'editor';
  className?: string;
  compact: boolean;
  editor: Editor;
  focusGroupId: string | null;
  showDecisionButtons: boolean;
  showViewToggle: boolean;
  showWhenProposing: boolean;
  suppressDecisionToast: boolean;
}) {
  const {
    activeGroup,
    allGroups,
    authorCounts,
    authorFilter,
    authors,
    barRef,
    canAccept,
    canDecideAll,
    canReject,
    canRejectRelated,
    conflictLabel,
    decideAll,
    decideGroup,
    effectiveIndex,
    filterByAuthor,
    filterName,
    groups,
    intent,
    isPreview,
    outcome,
    outcomeMessage,
    previewEditBlocked,
    readOnly,
    relatedIds,
    reviewView,
    setReviewView,
    step,
    summary,
  } = useSuggestionReviewQueue({
    editor,
    focusGroupId,
    suppressDecisionToast,
  });

  const barClassName = cn(
    '@container/bar flex min-h-10 min-w-0 items-center gap-x-1 gap-y-1.5 border-b border-border bg-background text-xs md:gap-x-1.5 @[34rem]/bar:gap-x-2 print:hidden',
    compact
      ? 'flex-nowrap py-1'
      : 'flex-wrap py-1 md:min-h-11 md:py-1.5 pointer-coarse:py-1.5',
    align === 'editor'
      ? 'px-3 @[40rem]/bar:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] @[40rem]/bar:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))] max-lg:pointer-coarse:ps-3 max-lg:pointer-coarse:pe-3'
      : 'px-1.5 md:px-2 @[34rem]/bar:px-3',
    className
  );

  if (allGroups.length === 0) {
    if (!showWhenProposing || intent !== 'propose') return null;

    return (
      <div
        ref={barRef}
        aria-label="Suggestion review queue"
        className={barClassName}
        data-editor-keep-selection-visible=""
        data-slot="suggestion-review-bar"
        data-state="empty"
        role="region"
      >
        <div
          className={cn(
            'flex min-w-0 items-center gap-1.5',
            compact
              ? 'min-h-7 md:min-h-6'
              : 'min-h-10 md:min-h-6 pointer-coarse:min-h-10'
          )}
        >
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-full bg-emerald-600/80 dark:bg-emerald-400/80"
          />
          <span className="shrink-0 font-medium text-foreground">
            Suggesting
          </span>
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
          <span
            aria-live="polite"
            className="shrink-0 font-medium text-muted-foreground tabular-nums"
            data-slot="suggestion-review-counter"
          >
            0 suggestions
          </span>
          <span className="hidden truncate text-muted-foreground @[28rem]/bar:inline">
            · Edits are tracked for review
          </span>
        </div>
      </div>
    );
  }

  const handleAuthorFilterChange = (value: string | null) => {
    filterByAuthor(
      value?.startsWith(AUTHOR_VALUE_PREFIX)
        ? value.slice(AUTHOR_VALUE_PREFIX.length)
        : null
    );
  };

  const authorFilterValue = authorFilter
    ? `${AUTHOR_VALUE_PREFIX}${authorFilter}`
    : ALL_AUTHORS_VALUE;

  const authorFilterLabel = filterName
    ? `${filterName} (${groups.length})`
    : `All authors (${allGroups.length})`;

  const stepDisabled = groups.length === 0 || isPreview;

  const bulkFlexClass = showViewToggle
    ? '@[56rem]/bar:flex'
    : authors.length > 1
      ? '@[52rem]/bar:flex'
      : '@[42rem]/bar:flex';
  const moreHiddenClass =
    groups.length > 1
      ? showViewToggle
        ? '@[56rem]/bar:hidden'
        : authors.length > 1
          ? '@[52rem]/bar:hidden'
          : '@[42rem]/bar:hidden'
      : authors.length > 1
        ? '@[52rem]/bar:hidden'
        : '@[34rem]/bar:hidden';

  const showStepper = !compact || groups.length > 1;
  const hasOverflowActions =
    showViewToggle || authors.length > 1 || groups.length > 1;
  const showMorePopover = !compact || hasOverflowActions;
  const iconButtonClass = compact
    ? 'extend-touch-target h-7 min-h-0 min-w-7 px-1 md:h-6 md:min-w-0 md:px-1.5'
    : REVIEW_BAR_ICON_BUTTON;
  const actionButtonClass = compact
    ? 'extend-touch-target h-7 min-h-0 px-2 md:h-6'
    : REVIEW_BAR_ACTION_BUTTON;

  return (
    <div
      ref={barRef}
      aria-label="Suggestion review queue"
      className={barClassName}
      data-editor-keep-selection-visible=""
      data-slot="suggestion-review-bar"
      role="region"
    >
      {activeGroup && !isPreview && (
        <ReviewTargetStyles editor={editor} group={activeGroup} />
      )}
      {showStepper &&
        (groups.length > 1 ? (
          <div className="me-1.5 inline-flex shrink-0 items-center rounded-md border border-border/80 bg-background">
            <Button
              aria-label="Previous suggestion (Shift+F7)"
              className={cn(
                iconButtonClass,
                'rounded-none rounded-s-md border-0'
              )}
              disabled={stepDisabled}
              onClick={() => step(-1)}
              size="xs"
              title={
                isPreview
                  ? 'Switch to Markup to step through suggestions'
                  : 'Previous suggestion (Shift+F7 / Mod+Alt+[)'
              }
              type="button"
              variant="ghost"
            >
              <ChevronLeftIcon className="size-4 md:size-3.5 pointer-coarse:size-4" />
            </Button>
            <span
              aria-live="polite"
              className="min-w-10 border-x border-border/80 px-1.5 text-center font-medium text-muted-foreground tabular-nums"
              data-slot="suggestion-review-counter"
            >
              {effectiveIndex >= 0
                ? `${effectiveIndex + 1} / ${groups.length}`
                : `0 / ${groups.length}`}
            </span>
            <Button
              aria-label="Next suggestion (F7)"
              className={cn(
                iconButtonClass,
                'rounded-none rounded-e-md border-0'
              )}
              disabled={stepDisabled}
              onClick={() => step(1)}
              size="xs"
              title={
                isPreview
                  ? 'Switch to Markup to step through suggestions'
                  : 'Next suggestion (F7 / Mod+Alt+])'
              }
              type="button"
              variant="ghost"
            >
              <ChevronRightIcon className="size-4 md:size-3.5 pointer-coarse:size-4" />
            </Button>
          </div>
        ) : (
          <Button
            aria-label="Jump to suggestion (F7)"
            className={cn(
              REVIEW_BAR_SECONDARY_BUTTON,
              'me-1.5 shrink-0 bg-muted/50 font-medium text-muted-foreground tabular-nums hover:bg-muted hover:text-foreground'
            )}
            data-slot="suggestion-review-counter"
            disabled={stepDisabled}
            onClick={() => step(1)}
            size="xs"
            title={
              isPreview
                ? 'Switch to Markup to jump to suggestion'
                : 'Jump to suggestion (F7)'
            }
            type="button"
            variant="ghost"
          >
            1 change
          </Button>
        ))}

      {activeGroup && (
        <ActiveSuggestionMeta
          authorId={activeGroup.author}
          compact={compact}
          conflictLabel={conflictLabel}
          hideOnNarrowBar={showMorePopover && showDecisionButtons}
          isPreview={isPreview}
          previewEditBlocked={previewEditBlocked}
          summary={summary}
          variant="inline"
        />
      )}

      <div className="ml-auto flex shrink-0 items-center gap-1 @[34rem]/bar:gap-1.5">
        {authors.length > 1 && (
          <AuthorFilterSelect
            allCount={allGroups.length}
            authorCounts={authorCounts}
            authors={authors}
            label={authorFilterLabel}
            onValueChange={handleAuthorFilterChange}
            triggerClassName="hidden h-10 min-h-10 max-w-full min-w-0 text-xs data-[size=sm]:h-10 *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:truncate md:h-6 md:min-h-0 md:py-0 md:data-[size=sm]:h-6 @[52rem]/bar:inline-flex pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:py-2 pointer-coarse:data-[size=sm]:h-10"
            value={authorFilterValue}
          />
        )}

        {authorFilter && filterName && (
          <AuthorUndoButton
            authorName={filterName}
            className="hidden @[52rem]/bar:inline-flex"
            disabled={readOnly || isPreview}
          />
        )}

        {groups.length > 1 && (
          <div
            className={cn('hidden shrink-0 items-center gap-1', bulkFlexClass)}
          >
            <BulkDecisionButtons
              disabled={!canDecideAll}
              filterName={filterName}
              onDecideAll={decideAll}
            />
            {(showViewToggle || showDecisionButtons) && (
              <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border" />
            )}
          </div>
        )}

        {showMorePopover && (
          <Popover>
            <PopoverTrigger
              aria-label="Review options"
              className={cn(
                iconButtonClass,
                'md:px-1.5',
                moreHiddenClass,
                (isPreview || authorFilter) &&
                  'border-foreground/30 bg-muted text-foreground'
              )}
              title="Review view, details, and bulk actions"
              render={
                <Button
                  data-slot="suggestion-review-more"
                  size="xs"
                  variant="outline"
                />
              }
            >
              <MoreHorizontalIcon className="size-4 md:size-3.5 pointer-coarse:size-4" />
            </PopoverTrigger>
            <PopoverContent
              align="center"
              className="flex w-72 max-w-[calc(100vw-1rem)] flex-col gap-2.5 p-3 text-xs"
              data-slot="suggestion-review-more-content"
            >
              {activeGroup && (
                <ActiveSuggestionMeta
                  authorId={activeGroup.author}
                  conflictLabel={conflictLabel}
                  isPreview={isPreview}
                  previewEditBlocked={previewEditBlocked}
                  summary={summary}
                  variant="popover"
                />
              )}

              {showViewToggle && (
                <ReviewViewToggle
                  fullWidth
                  onChange={setReviewView}
                  value={reviewView}
                />
              )}

              {authors.length > 1 && (
                <AuthorFilterSelect
                  allCount={allGroups.length}
                  authorCounts={authorCounts}
                  authors={authors}
                  label={authorFilterLabel}
                  onValueChange={handleAuthorFilterChange}
                  triggerClassName="h-10 min-h-10 w-full text-xs data-[size=sm]:h-10 *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:truncate md:h-8 md:min-h-0 md:data-[size=sm]:h-8 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:data-[size=sm]:h-10"
                  value={authorFilterValue}
                />
              )}

              {authorFilter && filterName && (
                <AuthorUndoButton
                  authorName={filterName}
                  className="justify-start"
                  disabled={readOnly || isPreview}
                />
              )}

              {groups.length > 1 && (
                <div className="flex items-center justify-end gap-1.5 border-t border-border pt-2">
                  <BulkDecisionButtons
                    disabled={!canDecideAll}
                    filterName={filterName}
                    onDecideAll={decideAll}
                  />
                </div>
              )}
            </PopoverContent>
          </Popover>
        )}

        {showViewToggle && (
          <ReviewViewToggle
            className="hidden @[34rem]/bar:flex"
            onChange={setReviewView}
            value={reviewView}
          />
        )}

        {showDecisionButtons && (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              aria-label="Accept suggestion (Mod+Shift+Y)"
              className={actionButtonClass}
              disabled={!canAccept}
              onClick={() => decideGroup('accept')}
              size="xs"
              title="Accept suggestion and move to next (Mod+Shift+Y)"
              type="button"
              variant="default"
            >
              <CheckIcon className="size-3.5 shrink-0" />
              <span>Accept</span>
            </Button>
            <Button
              aria-label="Reject suggestion (Mod+Shift+U)"
              className={cn(
                actionButtonClass,
                'text-foreground/75 hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/15'
              )}
              disabled={!canReject}
              onClick={() => decideGroup('reject')}
              size="xs"
              title="Reject suggestion and move to next (Mod+Shift+U)"
              type="button"
              variant="ghost"
            >
              <XIcon className="size-3.5 shrink-0" />
              <span>Reject</span>
            </Button>
          </div>
        )}
      </div>

      {isPreview && previewEditBlocked && (
        <div
          className="order-last flex w-full items-center gap-2 rounded-sm bg-amber-500/10 px-2 py-1 text-amber-700 dark:text-amber-300"
          data-slot="suggestion-review-preview-blocked"
          role="status"
        >
          <span>
            {reviewView === 'original' ? 'Original' : 'Final'} preview is
            read-only. Switch back to Show changes to edit.
          </span>
          {showViewToggle && (
            <Button
              className={REVIEW_BAR_SECONDARY_BUTTON}
              onClick={() => setReviewView('markup')}
              size="xs"
              type="button"
              variant="outline"
            >
              Show changes
            </Button>
          )}
        </div>
      )}

      {outcomeMessage && (
        <div
          className="order-last flex w-full items-center gap-2 rounded-sm bg-destructive/10 px-2 py-1 text-destructive"
          data-slot="suggestion-review-outcome"
          role="status"
        >
          <span>{outcomeMessage}</span>
          {outcome?.result.status === 'blocked' && relatedIds.length > 0 && (
            <Button
              className={REVIEW_BAR_SECONDARY_BUTTON}
              disabled={
                outcome.scope === 'all'
                  ? !canDecideAll
                  : outcome.action === 'accept'
                    ? !canAccept
                    : !canRejectRelated
              }
              onClick={() =>
                outcome.scope === 'all'
                  ? decideAll(outcome.action, relatedIds)
                  : decideGroup(outcome.action, relatedIds)
              }
              size="xs"
              type="button"
              variant="outline"
            >
              {outcome.action === 'accept'
                ? 'Accept related'
                : 'Reject related'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
