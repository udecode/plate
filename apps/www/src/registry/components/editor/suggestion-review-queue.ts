import { ends, rangeOf, selectionOf, type Span } from 'platejs';
import {
  type AuthoredChange,
  type AuthoredQuery,
  authoredChange,
  authoredChanges,
  authoredRanges,
  authoredSetView,
  authoredView,
} from 'platejs/authored';
import { useActiveAuthored, useAuthoredChanges } from 'platejs/authored/react';
import {
  getEditableElement,
  isHotkey,
  scrollEditorIntoView,
} from 'platejs/dom';
import { type Editor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import {
  useUser,
  useUserDirectory,
} from '@/registry/components/editor/user-directory';
import {
  areRelatedSuggestionsOwnedByEditor,
  collectDroppedSuggestions,
  decideSuggestionBatch,
  decideSuggestionGroup,
  EMPTY_CONFLICT_AUTHORS,
  escapeSuggestionCssString,
  firstSuggestionGroupRange,
  formatConflictAuthorsLabel,
  formatSuggestionOutcomeMessage,
  readGroupConflictAuthors,
  sameStringArray,
  snapshotConflictAuthorById,
  subscribeSuggestionGroupFocus,
  type SuggestionDecisionAction,
  type SuggestionDecisionOutcome,
  toastSuggestionDecision,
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

const FORM_CONTROL_TAGS = new Set(['INPUT', 'OPTION', 'SELECT', 'TEXTAREA']);

const KIND_LABELS = {
  delete: 'Deletion',
  format: 'Formatting',
  insert: 'Insertion',
  move: 'Move',
} as const;

export type SuggestionReviewView = 'final' | 'markup' | 'original';

export type SuggestionReviewSummary = Readonly<{
  label: string;
  reason: string | null;
}>;

const sameSummary = (
  left: SuggestionReviewSummary,
  right: SuggestionReviewSummary
) => left.label === right.label && left.reason === right.reason;

/**
 * The key target and its ancestors across shadow roots. Empty inside a document
 * diff, which handles its own keys.
 */
const keyTargetPath = (event: KeyboardEvent): readonly Node[] => {
  const target = event.composedPath?.()[0] ?? event.target;
  const path: Node[] = [];
  let node: Node | null = target instanceof Node ? target : null;

  while (node) {
    if (
      node instanceof Element &&
      node.getAttribute('data-slot') === 'document-diff'
    ) {
      return [];
    }
    path.push(node);
    node = node.parentNode ?? (node instanceof ShadowRoot ? node.host : null);
  }

  return path;
};

/** Whether the document takes the key, not a form control or nested editable in it. */
const isEditorKey = (editor: Editor, path: readonly Node[]): boolean => {
  const host = getEditableElement(editor);
  const hostIndex = host ? path.indexOf(host) : -1;

  for (const node of path.slice(0, Math.max(0, hostIndex))) {
    if (!(node instanceof Element)) continue;
    if (FORM_CONTROL_TAGS.has(node.tagName)) return false;
    if (node.hasAttribute('data-editor-root')) return true;

    const contentEditable = node.getAttribute('contenteditable')?.toLowerCase();

    if (
      contentEditable === '' ||
      contentEditable === 'true' ||
      contentEditable === 'plaintext-only'
    ) {
      return false;
    }
  }

  return hostIndex !== -1;
};

const isComposingKey = (event: KeyboardEvent) =>
  event.isComposing ||
  // oxlint-disable-next-line typescript/no-deprecated -- Safari can clear isComposing before the final IME key event.
  event.keyCode === 229;

const summarizeGroup = (
  editor: Editor,
  groupId: string
): SuggestionReviewSummary => {
  const change = authoredChange(editor, groupId);
  const rawReason = change?.data?.reason;
  const reason =
    typeof rawReason === 'string' && rawReason.trim() ? rawReason.trim() : null;
  const kinds = new Set(
    change?.parts.flatMap(({ kind }) =>
      kind === 'delete' ||
      kind === 'format' ||
      kind === 'insert' ||
      kind === 'move'
        ? [kind]
        : []
    )
  );
  const [onlyKind] = kinds.size === 1 ? kinds : [];

  return {
    label:
      kinds.has('insert') && kinds.has('delete')
        ? 'Replacement'
        : onlyKind
          ? KIND_LABELS[onlyKind]
          : 'Edit',
    reason,
  };
};

const isSuggestionGroupVisibleInViewport = ({
  barEl,
  editor,
  groupId,
  range,
}: {
  barEl: HTMLDivElement | null;
  editor: Editor;
  groupId: string;
  range: Span | null;
}): boolean => {
  if (typeof window === 'undefined') return true;
  const matchRoot = range ? ends(range).root : undefined;
  const editable = getEditableElement(
    editor,
    matchRoot ? { root: matchRoot } : undefined
  );
  if (!editable) return true;
  const escaped = escapeSuggestionCssString(groupId);
  const nodes = editable.querySelectorAll(`[data-suggestion~="${escaped}"]`);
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

/** Review queue state for a bar: the filtered groups, the current one, its decisions and keys. */
export function useSuggestionReviewQueue({
  editor,
  focusGroupId,
  suppressDecisionToast,
}: Readonly<{
  editor: Editor;
  focusGroupId: string | null;
  suppressDecisionToast: boolean;
}>) {
  const barRef = React.useRef<HTMLDivElement | null>(null);
  const lastIntentRef = React.useRef<'edit' | 'propose'>('propose');

  const readOnly = useEditorSelector((current) => current.readOnly, {
    dependsOn: 'configuration',
  });
  const view = useEditorSelector((current) => authoredView(current));
  const isPreview = view.mode === 'accepted' || view.mode === 'original';
  const intent = isPreview ? null : view.intent;
  const reviewView: SuggestionReviewView = !isPreview
    ? 'markup'
    : view.mode === 'accepted'
      ? 'final'
      : 'original';

  React.useEffect(() => {
    if (intent) lastIntentRef.current = intent;
  }, [intent]);

  const allGroups = useAuthoredChanges();
  const authorCounts = new Map<string, number>();

  for (const group of allGroups) {
    authorCounts.set(group.author, (authorCounts.get(group.author) ?? 0) + 1);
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
    ? allGroups.filter((group) => group.author === authorFilter)
    : allGroups;

  const activeChange = useActiveAuthored();
  const activeId = activeChange?.id ?? null;
  const setActiveId = React.useCallback(
    (nextId: string | null) => {
      authoredSetView(editor, { activeId: nextId });
    },
    [editor]
  );
  const caretGroupKey = useEditorSelector(
    (current) => {
      if (isPreview) return null;
      const range = rangeOf(selectionOf(current));
      if (!range) return null;
      const target = ends(range);
      const hit = authoredChanges(current).find((change) => {
        const spans = authoredRanges(current, change.id);
        const list = spans.length > 0 ? spans : change.parts.map((p) => p.base);
        return list.some((s) => {
          const e = ends(s);
          return (
            e.root === target.root &&
            e.from <= target.to &&
            e.to >= Math.max(0, target.from - 1)
          );
        });
      });
      return hit ? `${hit.id}:${hit.edits.length}` : null;
    },
    { dependsOn: ['document', 'selection', 'configuration'] }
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
        if (authorFilter && allGroups[liveIndex]?.author !== authorFilter) {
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
  const activeGroup: AuthoredChange | null =
    effectiveIndex >= 0 ? (groups[effectiveIndex] ?? null) : null;
  const activeGroupKey = activeGroup
    ? `${activeGroup.id}:${activeGroup.edits.length}`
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
  const syncOpening =
    syncApi !== null &&
    (syncStatus.connection === 'opening' ||
      syncStatus.connection === 'loading' ||
      syncStatus.connection === 'joining' ||
      syncStatus.connection === 'offline');
  const syncDecideDenied = syncApi !== null && syncStatus.decide === false;
  const isOwnActive =
    activeGroup !== null &&
    editor.userId !== undefined &&
    activeGroup.author === editor.userId;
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
    {}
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

  const setReviewView = (next: SuggestionReviewView) => {
    setOutcomeState(null);
    setBlockedInView(null);
    authoredSetView(
      editor,
      next === 'markup'
        ? { intent: lastIntentRef.current, mode: 'all' }
        : { mode: next === 'final' ? 'accepted' : 'original' }
    );
  };

  const scrollToGroup = (groupId: string) => {
    if (isPreview) return;
    const range = firstSuggestionGroupRange(editor, groupId);

    if (range) void scrollEditorIntoView(editor, range.anchor);
  };

  const handleRequestedGroupFocus = React.useEffectEvent((groupId: string) => {
    const liveGroups = authoredChanges(editor);
    const liveIndex = liveGroups.findIndex((group) => group.id === groupId);

    if (liveIndex === -1) return;
    if (authorFilter && liveGroups[liveIndex]?.author !== authorFilter) {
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
      const query: AuthoredQuery | undefined = authorFilter
        ? { author: authorFilter }
        : undefined;
      const remaining = authoredChanges(editor, query);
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
        toastSuggestionDecision({
          action,
          changeId: activeGroup.id,
          conflictAuthorById,
          dropped: collectDroppedSuggestions(editor, conflictAuthorById, [
            activeGroup.id,
            ...related,
          ]),
          editor,
          resolveAuthorName,
        });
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
        const remainingInScope = authoredChanges(
          editor,
          authorFilter ? { author: authorFilter } : undefined
        );
        const decidedCount =
          related.length === 0
            ? Math.max(1, groups.length - remainingInScope.length)
            : Math.max(
                groups.length,
                allGroups.length - authoredChanges(editor).length
              );

        toastSuggestionDecision({
          action,
          changeId: groups[0]?.id,
          conflictAuthorById,
          count: decidedCount,
          editor,
          filterName: related.length === 0 ? filterName : null,
          resolveAuthorName,
        });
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

    const path = keyTargetPath(event);
    const inBar = barRef.current !== null && path.includes(barRef.current);

    if (!inBar && !isEditorKey(editor, path)) return;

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

    return () => ownerDoc.removeEventListener('keydown', onKeyDownEvent);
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

    if (!isEditorKey(editor, keyTargetPath(event))) return;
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

  const filterByAuthor = (authorId: string | null) => {
    setSelectedAuthor(authorId);
    setLastIndex(0);
    setOutcomeState(null);
    setActiveId(null);
  };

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

  return {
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
  };
}
