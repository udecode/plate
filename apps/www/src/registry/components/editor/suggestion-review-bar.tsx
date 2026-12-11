'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  MoreHorizontalIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import { createEditorView, type Range, SelectionApi } from 'platejs';
import {
  type AuthoredChange,
  type AuthoredChangeGroup,
  type AuthoredGroupQuery,
  AuthoredPlugin,
  type AuthoredResult,
} from 'platejs/authored';
import {
  AuthoredReactPlugin,
  useActiveAuthored,
  useAuthoredGroups,
} from 'platejs/authored/react';
import { isHotkey } from 'platejs/dom';
import { isLockRefusal } from 'platejs/lock';
import {
  type Editor,
  type EditorRootAreas,
  useEditor,
  useEditorHistory,
  useEditorRootAreas,
  useEditorSelector,
} from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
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
} from '@/registry/components/editor/user-directory';
import { watchSuggestionThreads } from '@/registry/lib/suggestion-threads';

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

type ReviewOutcome =
  | AuthoredResult
  | Readonly<{ status: 'locked' }>
  | Readonly<{ status: 'refused' }>
  | Readonly<{ status: 'sync-decide-denied' }>;

type ReviewSummary = Readonly<{
  label: string;
  reason: string | null;
}>;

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
  const mainHost = editor.api.dom.editable();

  if (mainHost && containsShadowAware(mainHost, target)) return mainHost;

  for (const root of areas.standaloneRoots) {
    const standaloneHost = createEditorView(editor, {
      readOnly: true,
      root,
    }).api.dom.editable();

    if (standaloneHost && containsShadowAware(standaloneHost, target)) {
      return standaloneHost;
    }
  }

  return null;
};

const summarizeGroup = (editor: Editor, groupId: string): ReviewSummary => {
  const authored = editor.plugin(AuthoredPlugin);
  const changes = authored.read.changes({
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

  const label = {
    delete: 'Deletion',
    format: 'Formatting',
    insert: 'Insertion',
    mixed: 'Edit',
    move: 'Move',
    structure: 'Structure',
  }[kind ?? 'mixed'];

  return { label, reason };
};

const firstGroupRange = (editor: Editor, groupId: string): Range | null => {
  const authored = editor.plugin(AuthoredPlugin);
  const members = authored.read.groupMembers(groupId);

  if (members) {
    for (const member of members) {
      const range = authored.read.change(member.id)?.ranges[0];

      if (range) return range;
    }
  }

  return authored.read.change(groupId)?.ranges[0] ?? null;
};

const revealInDetails = (view: Editor | null | undefined, range: Range) =>
  Boolean(view?.api.dom?.reveal(range));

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
  const viewRoot = editor.read.view.root();
  const matchRoot = SelectionApi.root(range);
  const mountedNested =
    matchRoot && matchRoot !== viewRoot ? areas.nestedView(matchRoot) : null;
  const revealed =
    revealInDetails(editor, range) || revealInDetails(mountedNested, range);
  const target =
    matchRoot === viewRoot || !matchRoot
      ? editor
      : (mountedNested ??
        createEditorView(editor, { readOnly: true, root: matchRoot }));
  const run = () =>
    target.api.dom.scrollIntoView(range, {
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

const outcomeMessageOf = (
  outcome: ReviewOutcome | null,
  relatedCount: number
): string | null => {
  if (!outcome) return null;

  switch (outcome.status) {
    case 'applied':
    case 'unchanged': {
      return null;
    }
    case 'blocked': {
      return `Affects ${relatedCount} related suggestion${relatedCount === 1 ? '' : 's'}.`;
    }
    case 'invalid': {
      return 'This decision would leave the document invalid.';
    }
    case 'locked': {
      return 'Unlock this block before accepting or rejecting.';
    }
    case 'refused': {
      return 'This suggestion could not be decided right now.';
    }
    case 'sync-decide-denied': {
      return "Room permission blocks deciding other authors' suggestions.";
    }
    case 'stale': {
      return 'This suggestion changed; review it again.';
    }
    default: {
      return null;
    }
  }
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
        'flex shrink-0 items-center rounded-md border border-border/80 bg-muted/50 p-0.5',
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
            'h-5.5 px-2 text-xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-2xs dark:hover:bg-transparent dark:data-[state=active]:bg-background',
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
        'inline-flex min-w-0 shrink items-center gap-1 font-medium text-foreground @[34rem]/bar:shrink-0',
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
      className={className}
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
  className,
  scrollMargin = 72,
  showViewToggle = true,
}: {
  className?: string;
  scrollMargin?: number;
  /** Show the `Markup | Final | Original` view toggle. */
  showViewToggle?: boolean;
}) {
  const editor = useEditor();

  if (
    !editor.plugin(AuthoredPlugin).installed ||
    !editor.plugin(AuthoredReactPlugin).installed
  ) {
    return null;
  }

  return (
    <SuggestionReviewBarContent
      className={className}
      editor={editor}
      scrollMargin={scrollMargin}
      showViewToggle={showViewToggle}
    />
  );
}

function SuggestionReviewBarContent({
  className,
  editor,
  scrollMargin,
  showViewToggle,
}: {
  className?: string;
  editor: Editor;
  scrollMargin: number;
  showViewToggle: boolean;
}) {
  const areas = useEditorRootAreas(editor);
  const barRef = React.useRef<HTMLDivElement | null>(null);
  const cancelScrollRef = React.useRef<(() => void) | null>(null);
  const lastIntentRef = React.useRef<'edit' | 'propose'>('propose');

  const readOnly = useEditorSelector(
    (current) => current.read.view.isReadOnly(),
    { dependsOn: 'readOnly' }
  );
  const view = useEditorSelector(
    (current) => current.plugin(AuthoredPlugin).read.view(),
    { dependsOn: 'authored' }
  );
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

  const setReviewView = (next: ReviewView) => {
    setOutcomeState(null);
    editor
      .plugin(AuthoredPlugin)
      .api.setView(
        next === 'markup'
          ? { intent: lastIntentRef.current }
          : { preview: next === 'final' ? 'proposed' : 'accepted' }
      );
  };

  const allGroups = useAuthoredGroups();
  const authorCounts = React.useMemo(() => {
    const counts = new Map<string, number>();

    for (const group of allGroups) {
      counts.set(group.authorId, (counts.get(group.authorId) ?? 0) + 1);
    }

    return counts;
  }, [allGroups]);
  const authors = [...authorCounts.keys()];
  const [selectedAuthor, setSelectedAuthor] = React.useState<string | null>(
    null
  );
  const [previewEditBlocked, setPreviewEditBlocked] = React.useState(false);

  if (
    selectedAuthor !== null &&
    (authors.length <= 1 || !authors.includes(selectedAuthor))
  ) {
    setSelectedAuthor(null);
  }
  if (!isPreview && previewEditBlocked) {
    setPreviewEditBlocked(false);
  }

  const authorFilter =
    selectedAuthor && authors.length > 1 && authors.includes(selectedAuthor)
      ? selectedAuthor
      : null;
  const filterUser = useUser(authorFilter);
  const filterName = authorFilter ? (filterUser?.name ?? authorFilter) : null;

  const groups = React.useMemo(
    () =>
      authorFilter
        ? allGroups.filter((group) => group.authorId === authorFilter)
        : allGroups,
    [allGroups, authorFilter]
  );

  const { activeId, setActiveId } = useActiveAuthored();
  const activeIndex = activeId
    ? groups.findIndex((group) => group.id === activeId)
    : -1;
  const [lastIndex, setLastIndex] = React.useState(0);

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
    action: 'accept' | 'reject';
    authorFilter: string | null;
    groupKey: string | null;
    result: ReviewOutcome;
    scope: 'all' | 'group';
  } | null>(null);
  const outcome =
    outcomeState &&
    outcomeState.authorFilter === authorFilter &&
    (outcomeState.groupKey === null || outcomeState.groupKey === activeGroupKey)
      ? outcomeState
      : null;

  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const syncDecideDenied = syncApi !== null && syncStatus.decide === false;
  const isOwnActive =
    activeGroup !== null &&
    editor.userId !== undefined &&
    activeGroup.authorId === editor.userId;
  const canAccept =
    !readOnly && !isPreview && !syncDecideDenied && activeGroup !== null;
  const canReject =
    !readOnly &&
    !isPreview &&
    (!syncDecideDenied || isOwnActive) &&
    activeGroup !== null;
  const canDecideAll = !readOnly && !isPreview && !syncDecideDenied;

  const activeGroupId = activeGroup?.id ?? null;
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

  const scrollToGroup = React.useCallback(
    (groupId: string) => {
      if (isPreview) return;
      const range = firstGroupRange(editor, groupId);

      if (!range) return;
      cancelScrollRef.current?.();
      cancelScrollRef.current = scrollGroupRangeIntoView({
        areas,
        editor,
        range,
        scrollMargin,
      });
    },
    [areas, editor, isPreview, scrollMargin]
  );

  const step = React.useCallback(
    (direction: -1 | 1) => {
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
    },
    [activeIndex, effectiveIndex, groups, isPreview, scrollToGroup, setActiveId]
  );

  const decideGroup = React.useCallback(
    (action: 'accept' | 'reject', related: readonly string[] = []) => {
      if (!activeGroup || readOnly || isPreview) return;
      if (action === 'accept' && !canAccept) return;
      if (action === 'reject' && !canReject) return;

      const authored = editor.plugin(AuthoredPlugin);
      const previousIndex = Math.max(0, effectiveIndex);
      const relatedChanges: AuthoredChange[] = related.flatMap((id) => {
        const change = authored.read.change(id);

        return change ? [change] : [];
      });
      const resolveSettledThreads = watchSuggestionThreads(editor);
      const groupChanges =
        action === 'reject' && syncDecideDenied && isOwnActive
          ? (authored.read.groupMembers(activeGroup.id)?.flatMap((member) => {
              const change = authored.read.change(member.id);

              return change ? [change] : [];
            }) ?? [])
          : [];
      const withdrawChanges = [...groupChanges, ...relatedChanges];
      const shouldWithdrawOwn =
        action === 'reject' &&
        syncDecideDenied &&
        isOwnActive &&
        groupChanges.length > 0 &&
        withdrawChanges.every((change) => change.authorId === editor.userId);

      const outcomeResult = editor.update.result((tx) =>
        shouldWithdrawOwn
          ? tx.plugin(AuthoredPlugin).withdraw(withdrawChanges)
          : tx
              .plugin(AuthoredPlugin)
              .decide([
                { action, groups: [activeGroup] },
                ...(relatedChanges.length > 0
                  ? [{ action, changes: relatedChanges }]
                  : []),
              ])
      );

      if (outcomeResult.status === 'refused') {
        const refusalReason =
          typeof outcomeResult.refusal === 'object' &&
          outcomeResult.refusal !== null
            ? (outcomeResult.refusal as { reason?: unknown }).reason
            : undefined;
        const result: ReviewOutcome =
          refusalReason === 'sync-decide-denied'
            ? { status: 'sync-decide-denied' }
            : isLockRefusal(outcomeResult.refusal)
              ? { status: 'locked' }
              : { status: 'refused' };

        setOutcomeState({
          action,
          authorFilter,
          groupKey: activeGroupKey,
          result,
          scope: 'group',
        });
        return;
      }

      const result = outcomeResult.value;

      if (result.status === 'applied' || result.status === 'unchanged') {
        resolveSettledThreads();
        setOutcomeState(null);
        const query: AuthoredGroupQuery | undefined = authorFilter
          ? { authorId: authorFilter }
          : undefined;
        const remaining = authored.read.groups(query);
        const nextIndex = Math.min(previousIndex, remaining.length - 1);
        const next = remaining[nextIndex] ?? null;

        setLastIndex(Math.max(0, nextIndex));
        setActiveId(next?.id ?? null);
        if (next) {
          scrollToGroup(next.id);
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
    },
    [
      activeGroup,
      activeGroupKey,
      authorFilter,
      canAccept,
      canReject,
      editor,
      effectiveIndex,
      isOwnActive,
      isPreview,
      readOnly,
      scrollToGroup,
      setActiveId,
      syncDecideDenied,
    ]
  );

  const decideAll = React.useCallback(
    (action: 'accept' | 'reject', related: readonly string[] = []) => {
      if (!canDecideAll || groups.length === 0) return;

      const authored = editor.plugin(AuthoredPlugin);
      const relatedChanges: AuthoredChange[] = related.flatMap((id) => {
        const change = authored.read.change(id);

        return change ? [change] : [];
      });
      const allDecision = {
        action,
        all: true as const,
        ...(authorFilter ? { authorId: authorFilter } : {}),
      };
      const resolveSettledThreads = watchSuggestionThreads(editor);
      const outcomeResult = editor.update.result((tx) =>
        tx
          .plugin(AuthoredPlugin)
          .decide(
            relatedChanges.length > 0
              ? [allDecision, { action, changes: relatedChanges }]
              : allDecision
          )
      );

      if (outcomeResult.status === 'refused') {
        const refusalReason =
          typeof outcomeResult.refusal === 'object' &&
          outcomeResult.refusal !== null
            ? (outcomeResult.refusal as { reason?: unknown }).reason
            : undefined;
        const result: ReviewOutcome =
          refusalReason === 'sync-decide-denied'
            ? { status: 'sync-decide-denied' }
            : isLockRefusal(outcomeResult.refusal)
              ? { status: 'locked' }
              : { status: 'refused' };

        setOutcomeState({
          action,
          authorFilter,
          groupKey: null,
          result,
          scope: 'all',
        });
        return;
      }

      const result = outcomeResult.value;

      if (result.status === 'applied' || result.status === 'unchanged') {
        resolveSettledThreads();
        setOutcomeState(null);
        setLastIndex(0);
        setActiveId(null);
        if (result.status === 'applied') {
          const decidedCount = Math.max(
            groups.length,
            allGroups.length - authored.read.groups().length
          );
          const scopeLabel =
            filterName && related.length === 0 ? ` by ${filterName}` : '';

          const rewindChangeId = result.ids[0];
          const canUndoDecision =
            rewindChangeId !== undefined &&
            authored.read.canRewind({ changeId: rewindChangeId });

          toast(
            `${action === 'accept' ? 'Accepted' : 'Rejected'} ${decidedCount} suggestion${
              decidedCount === 1 ? '' : 's'
            }${scopeLabel}`,
            canUndoDecision
              ? {
                  action: {
                    label: 'Undo',
                    onClick: () => {
                      editor
                        .plugin(AuthoredPlugin)
                        .api.rewind({ changeId: rewindChangeId });
                    },
                  },
                }
              : undefined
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
    },
    [
      allGroups.length,
      authorFilter,
      canDecideAll,
      editor,
      filterName,
      groups.length,
      setActiveId,
    ]
  );

  React.useEffect(() => {
    if (groups.length === 0) return undefined;

    const ownerDoc = barRef.current?.ownerDocument ?? document;

    const onKeyDown = (event: KeyboardEvent) => {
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
    };

    ownerDoc.addEventListener('keydown', onKeyDown);

    return () => {
      ownerDoc.removeEventListener('keydown', onKeyDown);
    };
  }, [
    activeIndex,
    areas,
    canAccept,
    canReject,
    decideGroup,
    editor,
    groups.length,
    isPreview,
    step,
  ]);

  React.useEffect(() => {
    if (!isPreview) return undefined;

    const ownerDoc = barRef.current?.ownerDocument ?? document;

    const onPreviewKeyDown = (event: KeyboardEvent) => {
      if (
        isComposingKey(event) ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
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

      setPreviewEditBlocked(true);
    };

    ownerDoc.addEventListener('keydown', onPreviewKeyDown, true);

    return () => {
      ownerDoc.removeEventListener('keydown', onPreviewKeyDown, true);
    };
  }, [areas, editor, isPreview]);

  if (allGroups.length === 0) return null;

  const relatedIds =
    outcome?.result.status === 'blocked' ? outcome.result.with : [];
  const outcomeMessage = outcomeMessageOf(
    outcome?.result ?? null,
    relatedIds.length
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

  return (
    <div
      ref={barRef}
      aria-label="Suggestion review queue"
      className={cn(
        '@container/bar flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1.5 border-b border-border bg-background px-2 py-1.5 text-xs print:hidden @[34rem]/bar:gap-x-2 @[34rem]/bar:px-3',
        // Touch targets: 32px controls on coarse pointers, whatever the bar width.
        'pointer-coarse:py-2 pointer-coarse:[&_[data-slot=button]]:h-8 pointer-coarse:[&_[data-slot=select-trigger]]:h-8',
        className
      )}
      data-editor-keep-selection-visible=""
      data-slot="suggestion-review-bar"
      role="region"
    >
      <div className="flex shrink-0 items-center gap-0.5 @[34rem]/bar:gap-1">
        <span
          aria-hidden="true"
          className="mr-0.5 size-1.5 shrink-0 rounded-full bg-emerald-500"
        />
        <Button
          aria-label="Previous suggestion (Shift+F7)"
          className="px-1 @[34rem]/bar:px-1.5"
          disabled={
            groups.length === 0 ||
            (groups.length === 1 && activeIndex >= 0) ||
            isPreview
          }
          onClick={() => step(-1)}
          size="xs"
          title={
            isPreview
              ? 'Switch to Markup to step through suggestions'
              : 'Previous suggestion (Shift+F7 / Mod+Alt+[)'
          }
          type="button"
          variant="outline"
        >
          <ChevronUpIcon className="size-3.5" />
        </Button>
        <span
          aria-live="polite"
          className="min-w-7 text-center font-medium text-muted-foreground tabular-nums @[34rem]/bar:min-w-12"
          data-slot="suggestion-review-counter"
        >
          {effectiveIndex >= 0
            ? `${effectiveIndex + 1} / ${groups.length}`
            : `0 / ${groups.length}`}
        </span>
        <Button
          aria-label="Next suggestion (F7)"
          className="px-1 @[34rem]/bar:px-1.5"
          disabled={
            groups.length === 0 ||
            (groups.length === 1 && activeIndex >= 0) ||
            isPreview
          }
          onClick={() => step(1)}
          size="xs"
          title={
            isPreview
              ? 'Switch to Markup to step through suggestions'
              : 'Next suggestion (F7 / Mod+Alt+])'
          }
          type="button"
          variant="outline"
        >
          <ChevronDownIcon className="size-3.5" />
        </Button>
      </div>

      {activeGroup && (
        <div
          className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground @[34rem]/bar:order-1 @[34rem]/bar:min-w-44 @[48rem]/bar:order-none @[48rem]/bar:min-w-56 @[48rem]/bar:basis-56"
          data-slot="suggestion-review-meta"
          title={
            summary.reason
              ? `${summary.label} — ${summary.reason}`
              : summary.label
          }
        >
          <ActiveAuthorLabel authorId={activeGroup.authorId} />
          <span className="hidden shrink-0 whitespace-nowrap @[34rem]/bar:inline">
            · {summary.label}
          </span>
          {isPreview && !previewEditBlocked && (
            <span
              className="hidden shrink-0 whitespace-nowrap text-amber-600 @[34rem]/bar:inline dark:text-amber-400"
              data-slot="suggestion-review-preview-notice"
            >
              · Read-only preview
            </span>
          )}
          {summary.reason && (
            <span className="@container/reason hidden min-w-0 flex-1 @[34rem]/bar:block">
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
      )}

      {showViewToggle && (
        <ReviewViewToggle
          className="hidden @[34rem]/bar:flex"
          onChange={setReviewView}
          value={reviewView}
        />
      )}

      {authors.length > 1 && (
        <Select
          onValueChange={handleAuthorFilterChange}
          value={authorFilterValue}
        >
          <SelectTrigger
            aria-label="Filter suggestions by author"
            className="hidden h-7 max-w-full min-w-0 text-xs data-[size=sm]:h-7 *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:truncate @[34rem]/bar:inline-flex"
            size="sm"
          >
            <SelectValue>{authorFilterLabel}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem className="text-xs" value={ALL_AUTHORS_VALUE}>
              {`All authors (${allGroups.length})`}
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
      )}

      {authorFilter && filterName && (
        <AuthorUndoButton
          authorId={authorFilter}
          authorName={filterName}
          className="hidden @[34rem]/bar:inline-flex"
          disabled={readOnly || isPreview}
        />
      )}

      <div className="ml-auto flex shrink-0 items-center gap-1 @[48rem]/bar:ml-0">
        <Button
          aria-label="Accept suggestion (Mod+Shift+Y)"
          className="px-1.5 hover:border-emerald-500/35 hover:bg-emerald-500/10 hover:text-emerald-700 @[34rem]/bar:px-2 dark:hover:border-emerald-400/35 dark:hover:bg-emerald-500/15 dark:hover:text-emerald-300"
          disabled={!canAccept}
          onClick={() => decideGroup('accept')}
          size="xs"
          title="Accept suggestion and move to next (Mod+Shift+Y)"
          type="button"
          variant="outline"
        >
          <CheckIcon className="size-3.5" />
          Accept
        </Button>
        <Button
          aria-label="Reject suggestion (Mod+Shift+U)"
          className="px-1.5 hover:border-destructive/35 hover:bg-destructive/10 hover:text-destructive @[34rem]/bar:px-2 dark:hover:border-destructive/35 dark:hover:bg-destructive/15"
          disabled={!canReject}
          onClick={() => decideGroup('reject')}
          size="xs"
          title="Reject suggestion and move to next (Mod+Shift+U)"
          type="button"
          variant="outline"
        >
          <XIcon className="size-3.5" />
          Reject
        </Button>
        <Popover>
          <PopoverTrigger asChild>
            <Button
              aria-label="Review options"
              className={cn(
                'px-1.5 @[34rem]/bar:hidden',
                (isPreview || authorFilter) &&
                  'border-foreground/30 bg-muted text-foreground'
              )}
              data-slot="suggestion-review-more"
              size="xs"
              title="Review view, details, and bulk actions"
              type="button"
              variant="outline"
            >
              <MoreHorizontalIcon className="size-3.5" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="flex w-72 max-w-[calc(100vw-1rem)] flex-col gap-2.5 p-3 text-xs"
            data-slot="suggestion-review-more-content"
          >
            {activeGroup && (
              <div className="space-y-1 text-muted-foreground">
                <div className="flex flex-wrap items-center gap-1.5">
                  <ActiveAuthorLabel
                    authorId={activeGroup.authorId}
                    className="shrink-0"
                  />
                  <span>· {summary.label}</span>
                  {isPreview && (
                    <span className="text-amber-600 dark:text-amber-400">
                      · Read-only preview
                    </span>
                  )}
                </div>
                {summary.reason && (
                  <p className="text-foreground/80">{summary.reason}</p>
                )}
              </div>
            )}

            {showViewToggle && (
              <ReviewViewToggle
                fullWidth
                onChange={setReviewView}
                value={reviewView}
              />
            )}

            {authors.length > 1 && (
              <Select
                onValueChange={handleAuthorFilterChange}
                value={authorFilterValue}
              >
                <SelectTrigger
                  aria-label="Filter suggestions by author"
                  className="h-8 w-full text-xs *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:truncate"
                  size="sm"
                >
                  <SelectValue>{authorFilterLabel}</SelectValue>
                </SelectTrigger>
                <SelectContent align="end">
                  <SelectItem className="text-xs" value={ALL_AUTHORS_VALUE}>
                    {`All authors (${allGroups.length})`}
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
                <Button
                  aria-label={`Accept all suggestions${filterName ? ` by ${filterName}` : ''}`}
                  className="hover:bg-emerald-500/10 hover:text-emerald-700 dark:hover:bg-emerald-500/15 dark:hover:text-emerald-300"
                  disabled={!canDecideAll}
                  onClick={() => decideAll('accept')}
                  size="xs"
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
                  className="hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/15"
                  disabled={!canDecideAll}
                  onClick={() => decideAll('reject')}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  Reject all
                  {filterName && (
                    <span className="max-w-24 truncate">by {filterName}</span>
                  )}
                </Button>
              </div>
            )}
          </PopoverContent>
        </Popover>
      </div>

      {groups.length > 1 && (
        <div className="hidden shrink-0 flex-wrap items-center gap-1 @[34rem]/bar:order-2 @[34rem]/bar:ml-auto @[34rem]/bar:flex @[48rem]/bar:order-none @[48rem]/bar:ml-0">
          <span
            aria-hidden="true"
            className="mx-0.5 hidden h-4 w-px bg-border @[48rem]/bar:block"
          />
          <Button
            aria-label={`Accept all suggestions${filterName ? ` by ${filterName}` : ''}`}
            className="hover:bg-emerald-500/10 hover:text-emerald-700 dark:hover:bg-emerald-500/15 dark:hover:text-emerald-300"
            disabled={!canDecideAll}
            onClick={() => decideAll('accept')}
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
            className="hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/15"
            disabled={!canDecideAll}
            onClick={() => decideAll('reject')}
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
        </div>
      )}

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
              onClick={() => {
                setPreviewEditBlocked(false);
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
