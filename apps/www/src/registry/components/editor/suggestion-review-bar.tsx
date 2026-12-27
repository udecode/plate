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
import {
  createView,
  type Range,
  selectionGet,
  selectionRoot,
  getEditableElement,
  revealEditorTarget,
  scrollEditorIntoView,
  hasPlugin,
} from 'platejs';
import {
  type AuthoredChange,
  type AuthoredChangeGroup,
  type AuthoredGroupQuery,
  AuthoredPlugin,
  suggestionColorOf,
  authoredChanges,
  authoredGroupDetails,
  authoredGroups,
  authoredSetView,
  authoredView,
} from 'platejs/authored';
import {
  AuthoredReactPlugin,
  useActiveAuthored,
  useAuthoredGroups,
} from 'platejs/authored/react';
import { isHotkey } from 'platejs/dom';
import {
  type Editor,
  type EditorRootAreas,
  useEditor,
  useEditorHistory,
  useEditorRootAreas,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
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
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  isAIAuthorId,
  useUser,
  useUserDirectory,
} from '@/registry/components/editor/user-directory';
import {
  areRelatedSuggestionsOwnedByEditor,
  buildActiveSuggestionCss,
  canRewindSuggestionDecision,
  decideSuggestionBatch,
  decideSuggestionGroup,
  EMPTY_CONFLICT_AUTHORS,
  escapeSuggestionCssString,
  firstSuggestionGroupRange,
  formatConflictAuthorsLabel,
  formatSuggestionAppliedMessage,
  formatSuggestionOutcomeMessage,
  readGroupConflictAuthors,
  rewindSuggestionDecision,
  sameStringArray,
  snapshotConflictAuthorById,
  subscribeSuggestionGroupFocus,
  type SuggestionDecisionAction,
  type SuggestionDecisionOutcome,
} from '@/registry/lib/suggestion-review';
import {
  getOptionalSyncApi,
  useOptionalSyncStatus,
} from '@/registry/lib/sync-status';

const PREV_HUNK_KEYS = [
  'shift+f7',
  'mod+alt+bracketleft',
  'mod+alt+[',
] as const;
const NEXT_HUNK_KEYS = ['f7', 'mod+alt+bracketright', 'mod+alt+]'] as const;
const ACCEPT_HUNK_KEYS = ['mod+shift+y', 'mod+alt+y'] as const;
const REJECT_HUNK_KEYS = ['mod+shift+u', 'mod+alt+n'] as const;
const MAX_SUMMARY_MEMBERS = 16;

const FORM_CONTROL_TAGS = new Set(['INPUT', 'OPTION', 'SELECT', 'TEXTAREA']);

type ReviewSummary = Readonly<{
  label: string;
  reason: string | null;
}>;

function ReviewTargetStyles({
  editor,
  group,
}: {
  editor: Editor;
  group: AuthoredChangeGroup;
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

  const colorSlot = suggestionColorOf(group.authorId, {
    userId: editor.userId,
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

const sameSummary = (left: ReviewSummary, right: ReviewSummary) =>
  left.label === right.label && left.reason === right.reason;

const getParentShadowAware = (node: Node): Node | null =>
  node.parentNode ?? (node instanceof ShadowRoot ? node.host : null);

const containsShadowAware = (container: Node, target: Node): boolean => {
  let current: Node | null = target;

  while (current) {
    if (current === container) return true;
    current = getParentShadowAware(current);
  }

  return false;
};

const isIgnoredKeyTarget = (target: Node, boundary: Element): boolean => {
  let current: Node | null = target;

  while (current && current !== boundary) {
    if (current instanceof Element) {
      if (FORM_CONTROL_TAGS.has(current.tagName)) return true;
      if (current.hasAttribute('data-editor-root')) return false;
      const contentEditable = current
        .getAttribute('contenteditable')
        ?.toLowerCase();

      if (
        contentEditable === '' ||
        contentEditable === 'true' ||
        contentEditable === 'plaintext-only'
      ) {
        return true;
      }
    }
    current = getParentShadowAware(current);
  }

  return false;
};

const isInsideDocumentDiff = (target: Node): boolean => {
  let current: Node | null = target;

  while (current) {
    if (
      current instanceof Element &&
      current.getAttribute('data-slot') === 'document-diff'
    ) {
      return true;
    }
    current = getParentShadowAware(current);
  }

  return false;
};

const isComposingKey = (event: KeyboardEvent) =>
  event.isComposing ||
  // oxlint-disable-next-line typescript/no-deprecated -- Safari can clear isComposing before the final IME key event.
  event.keyCode === 229;

const matchingEditorHost = (
  editor: Editor,
  areas: EditorRootAreas<Editor>,
  target: Node
): HTMLElement | null => {
  const mainHost = getEditableElement(editor);

  if (mainHost && containsShadowAware(mainHost, target)) return mainHost;

  for (const root of areas.standaloneRoots) {
    const standaloneHost = getEditableElement(
      createView(editor, {
        readOnly: true,
        root,
      })
    );

    if (standaloneHost && containsShadowAware(standaloneHost, target)) {
      return standaloneHost;
    }
  }

  return null;
};

const summarizeGroup = (editor: Editor, groupId: string): ReviewSummary => {
  const changes = authoredChanges(editor, {
    group: groupId,
    limit: MAX_SUMMARY_MEMBERS,
  }).items;

  let kind: AuthoredChange['kind'] | null = null;
  let reason: string | null = null;

  for (const { data, kind: changeKind } of changes) {
    if (kind === null) {
      kind = changeKind;
    } else if (kind !== changeKind) {
      kind = 'mixed';
    }
    if (reason === null && typeof data?.reason === 'string') {
      const trimmed = data.reason.trim();

      if (trimmed) reason = trimmed;
    }
  }

  let isReplacement = false;

  if (kind === 'insert' || kind === 'delete' || kind === 'mixed') {
    const parts =
      authoredGroupDetails(editor, groupId, { limit: MAX_SUMMARY_MEMBERS })
        ?.parts ?? [];

    if (parts.length > 0 && parts.every((part) => part.kind === 'content')) {
      let hasInsert = false;
      let hasDelete = false;

      for (const part of parts) {
        if (part.kind !== 'content') continue;
        if (part.action === 'replace') {
          isReplacement = true;
          break;
        }
        if (part.action === 'insert') hasInsert = true;
        if (part.action === 'delete') hasDelete = true;
      }

      if (hasInsert && hasDelete) isReplacement = true;
    }
  }

  const label = isReplacement
    ? 'Replacement'
    : {
        delete: 'Deletion',
        format: 'Formatting',
        insert: 'Insertion',
        mixed: 'Edit',
        move: 'Move',
        structure: 'Structure',
      }[kind ?? 'mixed'];

  return { label, reason };
};

const revealInDetails = (view: Editor | null | undefined, range: Range) =>
  Boolean(view ? revealEditorTarget(view, range) : undefined);

const isSuggestionGroupVisibleInViewport = ({
  barEl,
  editor,
  groupId,
  range,
}: {
  barEl: HTMLDivElement | null;
  editor: Editor;
  groupId: string;
  range: Range | null;
}): boolean => {
  if (typeof window === 'undefined') return true;
  const matchRoot = range ? selectionRoot(range) : undefined;
  const editable = getEditableElement(editor, matchRoot);
  if (!editable) return true;
  const escaped = escapeSuggestionCssString(groupId);
  const nodes = editable.querySelectorAll(
    `[data-editor-authored-change][data-editor-authored-groups~="${escaped}"]`
  );
  if (nodes.length === 0) return true;
  const rects = [...nodes]
    .map((node) => node.getBoundingClientRect())
    .filter((rect) => rect.width > 0 || rect.height > 0);
  if (rects.length === 0) return true;
  const win = editable.ownerDocument.defaultView ?? window;
  let visTop = barEl ? Math.max(0, barEl.getBoundingClientRect().bottom) : 0;
  let visBottom = win.innerHeight;
  let parent = editable.parentElement;
  while (parent) {
    const style = win.getComputedStyle(parent);
    if (
      style.overflowY === 'auto' ||
      style.overflowY === 'scroll' ||
      style.overflowY === 'hidden' ||
      style.overflowY === 'clip'
    ) {
      const parentRect = parent.getBoundingClientRect();
      if (parentRect.height > 0) {
        visTop = Math.max(visTop, parentRect.top);
        visBottom = Math.min(visBottom, parentRect.bottom);
      }
    }
    parent = parent.parentElement;
  }
  if (visBottom <= visTop) return true;
  return rects.some(
    (rect) => rect.bottom > visTop + 4 && rect.top < visBottom - 4
  );
};

const scrollGroupRangeIntoView = ({
  areas,
  editor,
  range,
  scrollMargin,
}: {
  areas: EditorRootAreas<Editor>;
  editor: Editor;
  range: Range;
  scrollMargin: number;
}) => {
  const viewRoot = editor.state.root;
  const matchRoot = selectionRoot(range);
  const mountedNested =
    matchRoot && matchRoot !== viewRoot ? areas.nestedView(matchRoot) : null;
  const revealed =
    revealInDetails(editor, range) || revealInDetails(mountedNested, range);
  const target =
    matchRoot === viewRoot || !matchRoot
      ? editor
      : (mountedNested ??
        createView(editor, { readOnly: true, root: matchRoot }));
  const run = () =>
    scrollEditorIntoView(target, range, {
      block: 'nearest',
      scrollMargin,
      scrollMode: 'if-needed',
    });

  if (!revealed || typeof requestAnimationFrame !== 'function') {
    return run();
  }

  let cancelScroll: (() => void) | undefined;
  const frame = requestAnimationFrame(() => {
    cancelScroll = run();
  });

  return () => {
    cancelAnimationFrame(frame);
    cancelScroll?.();
  };
};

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
] as const;

type ReviewView = (typeof REVIEW_VIEWS)[number]['value'];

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
  onChange: (value: ReviewView) => void;
  value: ReviewView;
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
  summary: ReviewSummary;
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
  authorId,
  authorName,
  className,
  disabled,
}: {
  authorId: string;
  authorName: string;
  className?: string;
  disabled: boolean;
}) {
  const { canUndo, undo } = useEditorHistory({
    filter: { authors: [authorId] },
  });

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
  scrollMargin = 72,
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
      scrollMargin={scrollMargin}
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
  scrollMargin,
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
  scrollMargin: number;
  showDecisionButtons: boolean;
  showViewToggle: boolean;
  showWhenProposing: boolean;
  suppressDecisionToast: boolean;
}) {
  const areas = useEditorRootAreas(editor);
  const barRef = React.useRef<HTMLDivElement | null>(null);
  const cancelScrollRef = React.useRef<(() => void) | null>(null);
  const lastIntentRef = React.useRef<'edit' | 'propose'>('propose');

  const readOnly = useEditorSelector((current) => current.state.readOnly, {
    dependsOn: 'readOnly',
  });
  const view = useEditorSelector((current) => authoredView(current), {
    dependsOn: 'authored',
  });
  const isPreview = 'preview' in view;
  const intent = 'intent' in view ? view.intent : null;
  const reviewView: ReviewView = !isPreview
    ? 'markup'
    : view.preview === 'proposed'
      ? 'final'
      : 'original';

  React.useEffect(() => {
    if (intent) lastIntentRef.current = intent;
  }, [intent]);

  const allGroups = useAuthoredGroups();
  const authorCounts = new Map<string, number>();

  for (const group of allGroups) {
    authorCounts.set(
      group.authorId,
      (authorCounts.get(group.authorId) ?? 0) + 1
    );
  }

  const authors = [...authorCounts.keys()];
  const [selectedAuthor, setSelectedAuthor] = React.useState<string | null>(
    null
  );
  const [blockedInView, setBlockedInView] = React.useState<
    'final' | 'original' | null
  >(null);

  const previewEditBlocked = isPreview && blockedInView === reviewView;
  const authorFilter =
    selectedAuthor && authors.length > 1 && authors.includes(selectedAuthor)
      ? selectedAuthor
      : null;

  if (selectedAuthor !== null && authorFilter === null) {
    setSelectedAuthor(null);
  }
  if (blockedInView !== null && (!isPreview || reviewView !== blockedInView)) {
    setBlockedInView(null);
  }
  const filterUser = useUser(authorFilter);
  const filterName = authorFilter ? (filterUser?.name ?? authorFilter) : null;

  const groups = authorFilter
    ? allGroups.filter((group) => group.authorId === authorFilter)
    : allGroups;

  const { activeId, setActiveId } = useActiveAuthored();
  const caretGroupKey = useEditorSelector(
    (current) => {
      if (isPreview) return null;
      const sel = selectionGet(current);
      if (!sel || !('anchor' in sel)) return null;
      const direct = authoredGroups(current, { at: sel })[0] ?? null;
      if (direct) return `${direct.id}:${direct.revision}`;
      if (sel.anchor.offset > 0) {
        const prev =
          authoredGroups(current, {
            at: { ...sel.anchor, offset: sel.anchor.offset - 1 },
          })[0] ?? null;
        if (prev) return `${prev.id}:${prev.revision}`;
      }
      return null;
    },
    { dependsOn: ['selection', 'document', 'authored'] }
  );
  const caretGroupId = caretGroupKey
    ? caretGroupKey.slice(0, caretGroupKey.lastIndexOf(':'))
    : null;
  const activeIndex = activeId
    ? groups.findIndex((group) => group.id === activeId)
    : -1;
  const [lastIndex, setLastIndex] = React.useState(0);
  const [handledCaretGroupKey, setHandledCaretGroupKey] = React.useState<
    string | null
  >(caretGroupKey);

  if (caretGroupKey !== handledCaretGroupKey) {
    setHandledCaretGroupKey(caretGroupKey);
    if (caretGroupId && !isPreview) {
      const liveIndex = allGroups.findIndex(
        (group) => group.id === caretGroupId
      );
      if (liveIndex !== -1) {
        if (authorFilter && allGroups[liveIndex]?.authorId !== authorFilter) {
          setSelectedAuthor(null);
        }
        if (lastIndex !== liveIndex) {
          setLastIndex(liveIndex);
        }
      }
    }
  }

  const lastCaretGroupKeyRef = React.useRef<string | null>(caretGroupKey);

  React.useEffect(() => {
    if (caretGroupKey === lastCaretGroupKeyRef.current) return;
    lastCaretGroupKeyRef.current = caretGroupKey;
    if (!caretGroupId || isPreview) return;
    if (
      activeId &&
      activeId !== caretGroupId &&
      allGroups.some((group) => group.id === caretGroupId)
    ) {
      setActiveId(null);
    }
  }, [
    activeId,
    allGroups,
    caretGroupId,
    caretGroupKey,
    isPreview,
    setActiveId,
  ]);
  const [handledFocusGroupId, setHandledFocusGroupId] = React.useState<
    string | null
  >(null);

  if (focusGroupId !== handledFocusGroupId) {
    if (!focusGroupId) {
      setHandledFocusGroupId(null);
    } else {
      const focusIdx = groups.findIndex((group) => group.id === focusGroupId);
      if (focusIdx !== -1) {
        setHandledFocusGroupId(focusGroupId);
        if (lastIndex !== focusIdx) {
          setLastIndex(focusIdx);
        }
      }
    }
  }

  React.useEffect(() => {
    if (!focusGroupId || !activeId || activeId === focusGroupId) return;
    if (groups.some((group) => group.id === focusGroupId)) {
      setActiveId(focusGroupId);
    }
  }, [activeId, focusGroupId, groups, setActiveId]);

  if (activeIndex >= 0 && lastIndex !== activeIndex) {
    setLastIndex(activeIndex);
  }

  const effectiveIndex =
    activeIndex >= 0
      ? activeIndex
      : groups.length > 0
        ? Math.min(lastIndex, groups.length - 1)
        : -1;
  const activeGroup: AuthoredChangeGroup | null =
    effectiveIndex >= 0 ? (groups[effectiveIndex] ?? null) : null;
  const activeGroupKey = activeGroup
    ? `${activeGroup.id}:${activeGroup.revision}`
    : null;

  const [outcomeState, setOutcomeState] = React.useState<{
    action: SuggestionDecisionAction;
    authorFilter: string | null;
    groupKey: string | null;
    result: SuggestionDecisionOutcome;
    scope: 'all' | 'group';
  } | null>(null);
  const outcome =
    outcomeState &&
    outcomeState.authorFilter === authorFilter &&
    (outcomeState.groupKey === null || outcomeState.groupKey === activeGroupKey)
      ? outcomeState
      : null;

  const syncApi = getOptionalSyncApi(editor);
  const syncStatus = useOptionalSyncStatus(syncApi ? editor : null);
  const syncOpening = syncApi !== null && syncStatus.connection === 'opening';
  const syncDecideDenied = syncApi !== null && syncStatus.decide === false;
  const isOwnActive =
    activeGroup !== null &&
    editor.userId !== undefined &&
    activeGroup.authorId === editor.userId;
  const canAccept =
    !readOnly &&
    !isPreview &&
    !syncOpening &&
    !syncDecideDenied &&
    activeGroup !== null;
  const canReject =
    !readOnly &&
    !isPreview &&
    !syncOpening &&
    (!syncDecideDenied || isOwnActive) &&
    activeGroup !== null;
  const canDecideAll =
    !readOnly && !isPreview && !syncOpening && !syncDecideDenied;

  const relatedIds =
    outcome?.result.status === 'blocked' ? outcome.result.with : [];
  const allRelatedOwned = useEditorSelector(
    (current) =>
      !syncDecideDenied ||
      areRelatedSuggestionsOwnedByEditor(current, relatedIds),
    { dependsOn: ['document', 'authored'] }
  );
  const canRejectRelated = canReject && (!syncDecideDenied || allRelatedOwned);

  const activeGroupId = activeGroup?.id ?? null;
  const userDirectory = useUserDirectory();
  const resolveAuthorName = (id: string) => userDirectory.getUser(id)?.name;
  const conflictAuthors = useEditorSelector(
    (current) =>
      activeGroupId
        ? readGroupConflictAuthors(current, activeGroupId)
        : EMPTY_CONFLICT_AUTHORS,
    {
      dependsOn: ['document', 'authored'],
      equalityFn: sameStringArray,
    }
  );
  const conflictLabel = formatConflictAuthorsLabel(
    conflictAuthors,
    resolveAuthorName
  );
  const summary = useEditorSelector(
    (current) =>
      activeGroupId
        ? summarizeGroup(current, activeGroupId)
        : { label: 'Edit', reason: null },
    {
      dependsOn: 'document',
      equalityFn: sameSummary,
    }
  );

  React.useEffect(
    () => () => {
      cancelScrollRef.current?.();
      cancelScrollRef.current = null;
    },
    []
  );

  const setReviewView = (next: ReviewView) => {
    setOutcomeState(null);
    setBlockedInView(null);
    authoredSetView(
      editor,
      next === 'markup'
        ? { intent: lastIntentRef.current }
        : { preview: next === 'final' ? 'proposed' : 'accepted' }
    );
  };

  const scrollToGroup = (groupId: string) => {
    if (isPreview) return;
    const range = firstSuggestionGroupRange(editor, groupId);

    if (!range) return;
    cancelScrollRef.current?.();
    cancelScrollRef.current = scrollGroupRangeIntoView({
      areas,
      editor,
      range,
      scrollMargin,
    });
  };

  const handleRequestedGroupFocus = React.useEffectEvent((groupId: string) => {
    const liveGroups = authoredGroups(editor);
    const liveIndex = liveGroups.findIndex((group) => group.id === groupId);

    if (liveIndex === -1) return;
    if (authorFilter && liveGroups[liveIndex]?.authorId !== authorFilter) {
      setSelectedAuthor(null);
    }
    setOutcomeState(null);
    setLastIndex(liveIndex);
    setActiveId(groupId);
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => scrollToGroup(groupId));
    } else {
      scrollToGroup(groupId);
    }
  });

  React.useEffect(
    () =>
      subscribeSuggestionGroupFocus(editor, (groupId) =>
        handleRequestedGroupFocus(groupId)
      ),
    [editor]
  );

  const step = (direction: -1 | 1) => {
    // Preview hides review marks, so there is nothing on screen to step to.
    if (groups.length === 0 || isPreview) return;
    const nextIndex =
      activeIndex < 0
        ? direction > 0
          ? Math.max(0, effectiveIndex)
          : effectiveIndex > 0
            ? effectiveIndex - 1
            : groups.length - 1
        : (activeIndex + direction + groups.length) % groups.length;
    const next = groups[nextIndex];

    if (!next) return;
    setOutcomeState(null);
    setLastIndex(nextIndex);
    setActiveId(next.id);
    scrollToGroup(next.id);
  };

  const decideGroup = (
    action: SuggestionDecisionAction,
    related: readonly string[] = []
  ) => {
    if (!activeGroup || readOnly || isPreview) return;
    if (action === 'accept' && !canAccept) return;
    if (action === 'reject' && !canReject) return;
    if (related.length === 0) {
      const targetRange = firstSuggestionGroupRange(editor, activeGroup.id);
      if (
        !isSuggestionGroupVisibleInViewport({
          barEl: barRef.current,
          editor,
          groupId: activeGroup.id,
          range: targetRange,
        })
      ) {
        setOutcomeState(null);
        setActiveId(activeGroup.id);
        scrollToGroup(activeGroup.id);
        return;
      }
    }
    const previousIndex = Math.max(0, effectiveIndex);
    const conflictAuthorById =
      action === 'accept' ? snapshotConflictAuthorById(editor) : undefined;
    const result = decideSuggestionGroup({
      action,
      editor,
      group: activeGroup,
      related,
      syncDecideDenied,
    });

    if (result.status === 'applied' || result.status === 'unchanged') {
      setOutcomeState(null);
      const query: AuthoredGroupQuery | undefined = authorFilter
        ? { authorId: authorFilter }
        : undefined;
      const remaining = authoredGroups(editor, query);
      const nextIndex =
        remaining.length === 0
          ? -1
          : previousIndex < remaining.length
            ? previousIndex
            : 0;
      const next = nextIndex >= 0 ? (remaining[nextIndex] ?? null) : null;

      setLastIndex(Math.max(0, nextIndex));
      setActiveId(activeId && next ? next.id : null);
      if (next) {
        scrollToGroup(next.id);
      }
      if (result.status === 'applied' && !suppressDecisionToast) {
        const rewindChangeId = result.ids[0];
        const canUndoDecision = canRewindSuggestionDecision(
          editor,
          rewindChangeId
        );

        toast(
          formatSuggestionAppliedMessage({
            action,
            conflictAuthorById,
            dropped: result.dropped,
            resolveAuthorName,
          }),
          {
            action:
              canUndoDecision && rewindChangeId
                ? {
                    label: 'Undo',
                    onClick: () => {
                      if (!rewindSuggestionDecision(editor, rewindChangeId)) {
                        toast.info('That decision can no longer be undone.', {
                          action: undefined,
                          id: 'suggestion-decision',
                        });
                      }
                    },
                  }
                : undefined,
            id: 'suggestion-decision',
          }
        );
      }
      return;
    }

    setOutcomeState({
      action,
      authorFilter,
      groupKey: activeGroupKey,
      result,
      scope: 'group',
    });
  };

  const decideAll = (
    action: SuggestionDecisionAction,
    related: readonly string[] = []
  ) => {
    if (!canDecideAll || groups.length === 0) return;
    const conflictAuthorById =
      action === 'accept' ? snapshotConflictAuthorById(editor) : undefined;
    const { outcome: result } = decideSuggestionBatch({
      action,
      editor,
      related,
      scope: authorFilter
        ? { authorId: authorFilter, kind: 'author' }
        : { kind: 'all' },
      skipLocked: false,
    });

    if (result.status === 'applied' || result.status === 'unchanged') {
      setOutcomeState(null);
      setLastIndex(0);
      setActiveId(null);
      if (authorFilter) {
        setSelectedAuthor(null);
      }
      if (result.status === 'applied' && !suppressDecisionToast) {
        const remainingInScope = authoredGroups(
          editor,
          authorFilter ? { authorId: authorFilter } : undefined
        );
        const decidedCount =
          related.length === 0
            ? Math.max(
                1,
                groups.length -
                  remainingInScope.length -
                  (authorFilter ? 0 : (result.dropped?.length ?? 0))
              )
            : Math.max(
                groups.length,
                allGroups.length -
                  authoredGroups(editor).length -
                  (result.dropped?.length ?? 0)
              );
        const rewindChangeId = result.ids[0];
        const canUndoDecision = canRewindSuggestionDecision(
          editor,
          rewindChangeId
        );

        toast(
          formatSuggestionAppliedMessage({
            action,
            conflictAuthorById,
            count: decidedCount,
            dropped: result.dropped,
            filterName: related.length === 0 ? filterName : null,
            resolveAuthorName,
          }),
          {
            action:
              canUndoDecision && rewindChangeId
                ? {
                    label: 'Undo',
                    onClick: () => {
                      if (!rewindSuggestionDecision(editor, rewindChangeId)) {
                        toast.info('That decision can no longer be undone.', {
                          action: undefined,
                          id: 'suggestion-decision',
                        });
                      }
                    },
                  }
                : undefined,
            id: 'suggestion-decision',
          }
        );
      }
      return;
    }

    setOutcomeState({
      action,
      authorFilter,
      groupKey: null,
      result,
      scope: 'all',
    });
  };

  const onKeyDownEvent = React.useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isComposingKey(event)) return;

    const isPrev = isHotkey(PREV_HUNK_KEYS, event);
    const isNext = isHotkey(NEXT_HUNK_KEYS, event);
    const isAccept = isHotkey(ACCEPT_HUNK_KEYS, event);
    const isReject = isHotkey(REJECT_HUNK_KEYS, event);

    if (!isPrev && !isNext && !isAccept && !isReject) return;

    const rawTarget = event.composedPath?.()[0] ?? event.target;
    const target = rawTarget instanceof Node ? rawTarget : null;

    if (!target || isInsideDocumentDiff(target)) return;

    const bar = barRef.current;
    const inBar = bar ? containsShadowAware(bar, target) : false;

    if (!inBar) {
      const editorHost = matchingEditorHost(editor, areas, target);

      if (!editorHost) return;
      if (isIgnoredKeyTarget(target, editorHost)) return;
    }

    if (isPrev || isNext) {
      if (isPreview) return;
      event.preventDefault();
      step(isPrev ? -1 : 1);
    } else if (isAccept && canAccept && (inBar || activeIndex >= 0)) {
      event.preventDefault();
      decideGroup('accept');
    } else if (isReject && canReject && (inBar || activeIndex >= 0)) {
      event.preventDefault();
      decideGroup('reject');
    }
  });

  React.useEffect(() => {
    if (groups.length === 0) return undefined;

    const ownerDoc = barRef.current?.ownerDocument ?? document;

    ownerDoc.addEventListener('keydown', onKeyDownEvent);

    return () => {
      ownerDoc.removeEventListener('keydown', onKeyDownEvent);
    };
  }, [groups.length]);

  const onPreviewKeyDownEvent = React.useEffectEvent((event: KeyboardEvent) => {
    if (
      isComposingKey(event) ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      typeof event.key !== 'string'
    ) {
      return;
    }

    const isEditKey =
      event.key.length === 1 ||
      event.key === 'Backspace' ||
      event.key === 'Delete' ||
      event.key === 'Enter';

    if (!isEditKey) return;

    const rawTarget = event.composedPath?.()[0] ?? event.target;
    const target = rawTarget instanceof Node ? rawTarget : null;

    if (!target || isInsideDocumentDiff(target)) return;

    const editorHost = matchingEditorHost(editor, areas, target);

    if (!editorHost || isIgnoredKeyTarget(target, editorHost)) return;

    if (reviewView === 'final' || reviewView === 'original') {
      setBlockedInView(reviewView);
    }
  });

  React.useEffect(() => {
    if (!isPreview) return undefined;

    const ownerDoc = barRef.current?.ownerDocument ?? document;

    ownerDoc.addEventListener('keydown', onPreviewKeyDownEvent, true);

    return () => {
      ownerDoc.removeEventListener('keydown', onPreviewKeyDownEvent, true);
    };
  }, [isPreview]);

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

  const outcomeMessage = formatSuggestionOutcomeMessage(
    outcome?.result ?? null,
    {
      compact: true,
      relatedDenied:
        syncDecideDenied &&
        outcome?.action === 'reject' &&
        (outcome.scope === 'all' ? !canDecideAll : !canRejectRelated),
    }
  );

  const handleAuthorFilterChange = (value: string | null) => {
    setSelectedAuthor(
      typeof value === 'string' && value.startsWith(AUTHOR_VALUE_PREFIX)
        ? value.slice(AUTHOR_VALUE_PREFIX.length)
        : null
    );
    setLastIndex(0);
    setOutcomeState(null);
    setActiveId(null);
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
          authorId={activeGroup.authorId}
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
            authorId={authorFilter}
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
            <PopoverTrigger asChild>
              <Button
                aria-label="Review options"
                className={cn(
                  iconButtonClass,
                  'md:px-1.5',
                  moreHiddenClass,
                  (isPreview || authorFilter) &&
                    'border-foreground/30 bg-muted text-foreground'
                )}
                data-slot="suggestion-review-more"
                size="xs"
                title="Review view, details, and bulk actions"
                type="button"
                variant="outline"
              >
                <MoreHorizontalIcon className="size-4 md:size-3.5 pointer-coarse:size-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="center"
              className="flex w-72 max-w-[calc(100vw-1rem)] flex-col gap-2.5 p-3 text-xs"
              data-slot="suggestion-review-more-content"
            >
              {activeGroup && (
                <ActiveSuggestionMeta
                  authorId={activeGroup.authorId}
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
                  authorId={authorFilter}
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
              onClick={() => {
                setBlockedInView(null);
                setReviewView('markup');
              }}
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
