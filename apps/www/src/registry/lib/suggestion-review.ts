import {
  HistoryPlugin,
  type Location,
  type NodeKey,
  type Point,
  type Range,
  pointCompare,
  rangeEnd,
  selectionGet,
  selectionSet,
  hasPlugin,
  updateResult,
} from 'platejs';
import {
  type AuthoredChange,
  type AuthoredChangeGroup,
  type AuthoredDroppedChange,
  AuthoredPlugin,
  type AuthoredResult,
  authoredDecide,
  authoredCanRewind,
  authoredChange,
  authoredChanges,
  authoredConflicts,
  authoredGroupMembers,
  authoredGroupOf,
  authoredGroups,
  authoredRewind,
  authoredWithdraw,
} from 'platejs/authored';
import {
  commentsAttachment,
  commentsGetThreads,
  commentsResolve,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { LockPlugin, isLockRefusal, isLocked } from 'platejs/lock';
import type { Editor } from 'platejs/react';

import { isSyncRefusal } from '@/registry/lib/sync-status';

export const EMPTY_CONFLICT_AUTHORS: readonly string[] = Object.freeze([]);

type SuggestionFocusListener = (groupId: string) => void;

type SuggestionFocusBus = {
  listeners: Set<SuggestionFocusListener>;
  pendingGroupId: string | null;
};

const SUGGESTION_FOCUS_BUSES = new Map<string, SuggestionFocusBus>();

const focusBusKey = (editor: Editor): string => editor.id;

const getSuggestionFocusBus = (editor: Editor): SuggestionFocusBus => {
  const key = focusBusKey(editor);
  let bus = SUGGESTION_FOCUS_BUSES.get(key);
  if (!bus) {
    bus = { listeners: new Set(), pendingGroupId: null };
    SUGGESTION_FOCUS_BUSES.set(key, bus);
  }
  return bus;
};

/** Select and scroll to `groupId` in any mounted `SuggestionReviewBar` for `editor`. */
export function requestSuggestionGroupFocus(
  editor: Editor,
  groupId: string
): void {
  const bus = getSuggestionFocusBus(editor);
  if (bus.listeners.size === 0) {
    bus.pendingGroupId = groupId;
    return;
  }
  bus.pendingGroupId = null;
  for (const listener of [...bus.listeners]) {
    listener(groupId);
  }
}

/** Subscribe a `SuggestionReviewBar` to programmatic focus requests for `editor`. */
export function subscribeSuggestionGroupFocus(
  editor: Editor,
  listener: SuggestionFocusListener
): () => void {
  const key = focusBusKey(editor);
  const bus = getSuggestionFocusBus(editor);
  bus.listeners.add(listener);
  if (bus.pendingGroupId) {
    const pending = bus.pendingGroupId;
    bus.pendingGroupId = null;
    listener(pending);
  }
  return () => {
    bus.listeners.delete(listener);
    if (bus.listeners.size === 0 && !bus.pendingGroupId) {
      SUGGESTION_FOCUS_BUSES.delete(key);
    }
  };
}

/** Escape a string for safe interpolation inside a quoted CSS attribute selector. */
export const escapeSuggestionCssString = (value: string) =>
  Array.from(value)
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;

      if (character === '"' || character === '\\') return `\\${character}`;
      if (code < 0x20 || code === 0x7f) return `\\${code.toString(16)} `;

      return character;
    })
    .join('');

/** Build scoped CSS rules highlighting the active suggestion group across text and table rows. */
export const buildActiveSuggestionCss = ({
  colorSlot,
  groupId,
  scopeAttr,
  scopeId,
}: Readonly<{
  colorSlot: number;
  groupId: string;
  scopeAttr: string;
  scopeId: string;
}>): string => {
  const scope = `[${scopeAttr}="${escapeSuggestionCssString(scopeId)}"]`;
  const escaped = escapeSuggestionCssString(groupId);
  const color = `var(--editor-suggestion-${colorSlot + 1})`;
  const activeBg = `color-mix(in oklab, ${color} 28%, transparent)`;
  const activeFg = `color-mix(in oklab, ${color} 78%, var(--foreground))`;
  const activeRing = `color-mix(in oklab, var(--suggestion-fg, ${color}) 58%, transparent)`;
  const delBg = 'color-mix(in oklab, var(--destructive) 20%, transparent)';
  const delRing = 'color-mix(in oklab, var(--destructive) 75%, transparent)';
  const groupSel = `${scope} [data-editor-authored-change][data-editor-authored-groups~="${escaped}"]`;
  const textSel = `${scope} [data-editor-node=text][data-editor-authored-change][data-editor-authored-groups~="${escaped}"]`;
  const breakSel = `${scope} [data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join])[data-editor-authored-groups~="${escaped}"]:not([data-editor-inline])`;
  const rowSel = `${scope} tr[data-editor-authored-change][data-editor-authored-groups~="${escaped}"]`;
  const delRowSel = `${scope} tr[data-editor-authored-kind~=delete][data-editor-authored-groups~="${escaped}"]`;

  return [
    `${groupSel}{--suggestion-bg:${activeBg};--suggestion-fg:${activeFg};--suggestion-hover:${activeBg};}`,
    `${textSel}:not([data-editor-authored-kind~=delete]){color:var(--suggestion-active-fg,var(--suggestion-fg));background-color:var(--suggestion-active-bg,var(--suggestion-bg));box-shadow:inset 0 0 0 1px ${activeRing};border-radius:3px;box-decoration-break:clone;-webkit-box-decoration-break:clone;}`,
    `${textSel}[data-editor-authored-kind~=delete]{background-color:${delBg};box-shadow:inset 0 0 0 1px ${delRing};border-radius:3px;box-decoration-break:clone;-webkit-box-decoration-break:clone;}`,
    `${breakSel}::after{color:var(--suggestion-active-fg,var(--suggestion-fg));background-color:var(--suggestion-active-bg,var(--suggestion-bg));box-shadow:0 0 0 1.5px ${activeRing};border-radius:3px;padding:0 2px;}`,
    `${rowSel}>:is(td,th){box-shadow:inset 0 1.5px 0 var(--suggestion-fg),inset 0 -1.5px 0 var(--suggestion-fg);}`,
    `${rowSel}>:is(td,th):first-child{box-shadow:inset 1.5px 1.5px 0 var(--suggestion-fg),inset 0 -1.5px 0 var(--suggestion-fg);}`,
    `${rowSel}>:is(td,th):last-child{box-shadow:inset -1.5px 1.5px 0 var(--suggestion-fg),inset 0 -1.5px 0 var(--suggestion-fg);}`,
    `${delRowSel}>:is(td,th){background-color:${delBg};box-shadow:inset 0 1.5px 0 ${delRing},inset 0 -1.5px 0 ${delRing};}`,
    `${delRowSel}>:is(td,th):first-child{box-shadow:inset 1.5px 1.5px 0 ${delRing},inset 0 -1.5px 0 ${delRing};}`,
    `${delRowSel}>:is(td,th):last-child{box-shadow:inset -1.5px 1.5px 0 ${delRing},inset 0 -1.5px 0 ${delRing};}`,
  ].join('');
};

const BUILTIN_AI_AUTHOR_NAMES: Readonly<Record<string, string>> = Object.freeze(
  {
    ai: 'AI',
    'agent:ai-block': 'AI block',
    'ai:workspace': 'Workspace AI',
  }
);

const resolveDisplayName = (
  authorId: string,
  resolveAuthorName?: (authorId: string) => string | undefined
): string =>
  resolveAuthorName?.(authorId) ??
  (Object.hasOwn(BUILTIN_AI_AUTHOR_NAMES, authorId)
    ? BUILTIN_AI_AUTHOR_NAMES[authorId]
    : authorId);

/** Shallow equality check for string arrays used in React editor selectors. */
export const sameStringArray = (
  left: readonly string[],
  right: readonly string[]
): boolean =>
  left.length === right.length &&
  left.every((item, index) => item === right[index]);

export type SuggestionDecisionAction = 'accept' | 'reject';

export type SuggestionDecisionOutcome =
  | AuthoredResult
  | Readonly<{ status: 'locked' }>
  | Readonly<{ status: 'refused' }>
  | Readonly<{ status: 'sync-decide-denied' }>;

export type SuggestionBatchScope =
  | Readonly<{ kind: 'all' }>
  | Readonly<{ authorId: string; kind: 'author' }>
  | Readonly<{ kind: 'selection'; places: ReadonlyArray<Location | NodeKey> }>;

export type SuggestionBatchResult = Readonly<{
  allLocked: boolean;
  outcome: SuggestionDecisionOutcome;
  skipped: number;
}>;

/**
 * Snapshot pending change-target comment threads before a decision and resolve
 * every thread whose suggestion settled without pushing extra undo steps.
 */
export const watchSuggestionThreads = (editor: Editor) => {
  const pending = hasPlugin(editor, CommentsPlugin)
    ? commentsGetThreads(editor).flatMap(({ id, resolution, target }) => {
        if (resolution !== null || target.type !== 'change') return [];
        const attachment = commentsAttachment(editor, id);

        return attachment?.type === 'change' && attachment.status === 'pending'
          ? [id]
          : [];
      })
    : [];

  return () => {
    for (const id of pending) {
      const attachment = commentsAttachment(editor, id);

      if (attachment?.type === 'change' && attachment.status !== 'pending') {
        void Promise.resolve()
          .then(() => commentsResolve(editor, id, { history: 'skip' }))
          .catch(() => undefined);
      }
    }
  };
};

/** Classify an editor update refusal from a suggestion decision transaction. */
export const classifySuggestionRefusal = (
  refusal: unknown
): Readonly<{ status: 'locked' | 'refused' | 'sync-decide-denied' }> => {
  if (isSyncRefusal(refusal) && refusal.reason === 'sync-decide-denied') {
    return { status: 'sync-decide-denied' };
  }
  if (isLockRefusal(refusal)) {
    return { status: 'locked' };
  }

  return { status: 'refused' };
};

/** Return the first stored range belonging to a suggestion group, if any. */
export const firstSuggestionGroupRange = (
  editor: Editor,
  groupId: string
): Range | null => {
  if (!hasPlugin(editor, AuthoredPlugin)) return null;

  const members = authoredGroupMembers(editor, groupId);

  if (members) {
    for (const member of members) {
      const range = authoredChange(editor, member.id)?.ranges[0];

      if (range) return range;
    }
  }

  return authoredChange(editor, groupId)?.ranges[0] ?? null;
};

/** Check whether every related change ID belongs to the current editor user. */
export const areRelatedSuggestionsOwnedByEditor = (
  editor: Editor,
  relatedIds: readonly string[]
): boolean => {
  if (relatedIds.length === 0) return true;
  if (editor.userId === undefined) return false;
  if (!hasPlugin(editor, AuthoredPlugin)) return false;

  return relatedIds.every((id) => {
    const change = authoredChange(editor, id);

    return change !== null && change.authorId === editor.userId;
  });
};

const readChangesById = (
  editor: Editor,
  ids: readonly string[]
): AuthoredChange[] =>
  ids.flatMap((id) => {
    const change = authoredChange(editor, id);

    return change ? [change] : [];
  });

const lastSuggestionGroupEndPoint = (
  editor: Editor,
  groupId: string
): Point | null => {
  if (!hasPlugin(editor, AuthoredPlugin)) return null;

  let lastEnd: Point | null = null;
  const consider = (ranges: readonly Range[] | undefined) => {
    if (!ranges) return;
    for (const range of ranges) {
      const end = rangeEnd(range);

      if (!lastEnd || pointCompare(end, lastEnd) > 0) {
        lastEnd = end;
      }
    }
  };

  const members = authoredGroupMembers(editor, groupId);

  if (members) {
    for (const member of members) {
      consider(authoredChange(editor, member.id)?.ranges);
    }
  }
  consider(authoredChange(editor, groupId)?.ranges);

  return lastEnd;
};

/**
 * Accept or reject one pending suggestion group (with optional dependent
 * related changes), withdrawing own changes when the sync grant forbids
 * `decide`, and resolving linked comment threads on success.
 */
export const decideSuggestionGroup = ({
  action,
  editor,
  group,
  related = [],
  syncDecideDenied = false,
}: Readonly<{
  action: SuggestionDecisionAction;
  editor: Editor;
  group: AuthoredChangeGroup;
  related?: readonly string[];
  syncDecideDenied?: boolean;
}>): SuggestionDecisionOutcome => {
  if (!hasPlugin(editor, AuthoredPlugin)) return { status: 'refused' };

  const relatedChanges = readChangesById(editor, related);
  const isOwnGroup =
    editor.userId !== undefined && group.authorId === editor.userId;
  const groupChanges =
    action === 'reject' && syncDecideDenied && isOwnGroup
      ? (authoredGroupMembers(editor, group.id)?.flatMap((member) => {
          const change = authoredChange(editor, member.id);

          return change ? [change] : [];
        }) ?? [])
      : [];
  const withdrawChanges = [...groupChanges, ...relatedChanges];
  const shouldWithdrawOwn =
    action === 'reject' &&
    syncDecideDenied &&
    isOwnGroup &&
    groupChanges.length > 0 &&
    withdrawChanges.every((change) => change.authorId === editor.userId);
  const resolveSettledThreads = watchSuggestionThreads(editor);
  const hadSelection = selectionGet(editor) !== null;
  const endPoint = hadSelection
    ? null
    : lastSuggestionGroupEndPoint(editor, group.id);
  const endAnchor = endPoint ? editor.createAnchor(endPoint) : null;

  try {
    const outcomeResult = updateResult(editor, (tx) =>
      shouldWithdrawOwn
        ? authoredWithdraw(tx, withdrawChanges)
        : authoredDecide(tx, [
            { action, groups: [group] },
            ...(relatedChanges.length > 0
              ? [{ action, changes: relatedChanges }]
              : []),
          ])
    );

    if (outcomeResult.status === 'refused') {
      return classifySuggestionRefusal(outcomeResult.refusal);
    }

    const result = outcomeResult.value;
    if (!result) return { status: 'refused' };

    if (result.status === 'applied' || result.status === 'unchanged') {
      resolveSettledThreads();
      if (!hadSelection && selectionGet(editor) === null) {
        const landed = endAnchor?.read();

        if (landed && !editor.state.readOnly) {
          editor.update({ history: 'skip' }, (tx) => {
            selectionSet(tx, landed);
          });
        }
      }
    }

    return result;
  } finally {
    endAnchor?.destroy();
  }
};

/**
 * Decide a batch of pending suggestions (all, by author, or within selection
 * places), optionally expanding blocked partial selections to full groups and
 * skipping suggestions inside locked blocks.
 */
export const decideSuggestionBatch = ({
  action,
  editor,
  related = [],
  scope,
  skipLocked = false,
}: Readonly<{
  action: SuggestionDecisionAction;
  editor: Editor;
  related?: readonly string[];
  scope: SuggestionBatchScope;
  skipLocked?: boolean;
}>): SuggestionBatchResult => {
  if (!hasPlugin(editor, AuthoredPlugin)) {
    return { allLocked: false, outcome: { status: 'refused' }, skipped: 0 };
  }

  const relatedChanges = readChangesById(editor, related);
  const resolveSettledThreads = watchSuggestionThreads(editor);
  const primaryDecisions =
    scope.kind === 'selection'
      ? scope.places.map((at) => ({ action, at }))
      : scope.kind === 'author'
        ? [{ action, all: true as const, authorId: scope.authorId }]
        : [{ action, all: true as const }];
  const allDecisions =
    relatedChanges.length > 0
      ? [...primaryDecisions, { action, changes: relatedChanges }]
      : primaryDecisions;

  let fast = updateResult(editor, (tx) => authoredDecide(tx, allDecisions));

  // A selection over part of a card whose touched changes wait on the card's
  // other changes decides the whole card rather than leave it blocked.
  if (
    scope.kind === 'selection' &&
    fast.status !== 'refused' &&
    fast.value?.status === 'blocked'
  ) {
    const touching = new Map(
      scope.places
        .flatMap((at) => authoredGroups(editor, { at }))
        .map((group) => [group.id, group])
    );
    const { with: needed } = fast.value;

    if (
      needed.every((id) => {
        const group = authoredGroupOf(editor, id);

        return group !== null && touching.has(group.id);
      })
    ) {
      fast = updateResult(editor, (tx) =>
        authoredDecide(tx, { action, groups: [...touching.values()] })
      );
    }
  }

  if (fast.status !== 'refused') {
    const result = fast.value ?? { status: 'refused' as const };

    if (result.status === 'applied' || result.status === 'unchanged') {
      resolveSettledThreads();
    }

    return { allLocked: false, outcome: result, skipped: 0 };
  }

  if (!skipLocked || !isLockRefusal(fast.refusal)) {
    return {
      allLocked: false,
      outcome: classifySuggestionRefusal(fast.refusal),
      skipped: 0,
    };
  }

  const changes = new Map<string, AuthoredChange>();
  const queries =
    scope.kind === 'selection'
      ? scope.places.map((at) => ({ at }))
      : [{ authorId: scope.kind === 'author' ? scope.authorId : undefined }];

  for (const query of queries) {
    for (let cursor: string | undefined; ;) {
      const page = authoredChanges(editor, { ...query, cursor, limit: 200 });

      for (const change of page.items) changes.set(change.id, change);
      if (!page.cursor) break;
      ({ cursor } = page);
    }
  }
  const scoped = [...changes.values()];
  const decidable = hasPlugin(editor, LockPlugin)
    ? scoped.filter(
        (change) => !change.ranges.some((range) => isLocked(editor, range))
      )
    : scoped;
  const skipped = scoped.length - decidable.length;

  if (decidable.length === 0) {
    return { allLocked: true, outcome: { status: 'locked' }, skipped };
  }

  const fallback = updateResult(editor, (tx) =>
    authoredDecide(tx, { action, changes: decidable })
  );

  if (fallback.status === 'refused') {
    return {
      allLocked: false,
      outcome: classifySuggestionRefusal(fallback.refusal),
      skipped,
    };
  }

  const result = fallback.value ?? { status: 'refused' as const };

  if (result.status === 'applied' || result.status === 'unchanged') {
    resolveSettledThreads();
  }

  return { allLocked: false, outcome: result, skipped };
};

/**
 * Return deduplicated competing author IDs that conflict with a pending
 * suggestion group, or a stable empty array when none exist.
 */
export const readGroupConflictAuthors = (
  editor: Editor,
  groupId: string
): readonly string[] => {
  if (!hasPlugin(editor, AuthoredPlugin)) return EMPTY_CONFLICT_AUTHORS;

  const group = authoredGroupOf(editor, groupId);

  if (!group) return EMPTY_CONFLICT_AUTHORS;

  const conflicts = authoredConflicts(editor, { groupId: group.id });

  if (conflicts.length === 0) return EMPTY_CONFLICT_AUTHORS;

  const seen = new Set<string>();
  const competing: string[] = [];

  for (const conflict of conflicts) {
    for (const authorId of conflict.authorIds) {
      if (authorId !== group.authorId && !seen.has(authorId)) {
        seen.add(authorId);
        competing.push(authorId);
      }
    }
  }

  return competing.length > 0 ? competing : EMPTY_CONFLICT_AUTHORS;
};

/** Format competing conflict author IDs into a short review label. */
export const formatConflictAuthorsLabel = (
  authorIds: readonly string[],
  resolveAuthorName?: (authorId: string) => string | undefined
): string | null => {
  if (authorIds.length === 0) return null;

  const names = authorIds.map((id) =>
    resolveDisplayName(id, resolveAuthorName)
  );

  return `Conflicts with ${names.join(', ')}`;
};

/** Check whether a decided change can be rewound back to pending. */
export const canRewindSuggestionDecision = (
  editor: Editor,
  changeId: string | undefined
): boolean => {
  if (!changeId || !hasPlugin(editor, HistoryPlugin)) return false;
  return (
    hasPlugin(editor, AuthoredPlugin) && authoredCanRewind(editor, { changeId })
  );
};

/** Selectively rewind one decided suggestion step back to pending. */
export const rewindSuggestionDecision = (
  editor: Editor,
  changeId: string
): boolean =>
  hasPlugin(editor, AuthoredPlugin) &&
  authoredRewind(editor, { changeId }).status === 'applied';

/**
 * Snapshot `changeId -> authorId` for every currently conflicting pending
 * change before a decision runs so dropped conflict partners can be attributed
 * in post-decision feedback.
 */
export const snapshotConflictAuthorById = (
  editor: Editor
): ReadonlyMap<string, string> => {
  if (!hasPlugin(editor, AuthoredPlugin)) return new Map();

  const conflicts = authoredConflicts(editor);

  if (conflicts.length === 0) return new Map();

  const authors = new Map<string, string>();

  for (const conflict of conflicts) {
    for (const id of conflict.changeIds) {
      if (authors.has(id)) continue;
      const change = authoredChange(editor, id);

      if (change) authors.set(id, change.authorId);
    }
  }

  return authors;
};

/** Format a user-facing toast message for an applied suggestion decision. */
export const formatSuggestionAppliedMessage = ({
  action,
  conflictAuthorById,
  count,
  dropped,
  filterName,
  resolveAuthorName,
}: Readonly<{
  action: SuggestionDecisionAction;
  conflictAuthorById?: ReadonlyMap<string, string>;
  count?: number;
  dropped?: readonly AuthoredDroppedChange[];
  filterName?: string | null;
  resolveAuthorName?: (authorId: string) => string | undefined;
}>): string => {
  const verb = action === 'accept' ? 'Accepted' : 'Rejected';
  const base =
    count === undefined
      ? `${verb} suggestion`
      : `${verb} ${count} suggestion${count === 1 ? '' : 's'}${
          filterName ? ` by ${filterName}` : ''
        }`;

  if (!dropped || dropped.length === 0) return base;

  const uniqueAuthors = [
    ...new Set(
      dropped.flatMap((item) => {
        const authorId = conflictAuthorById?.get(item.id);

        return authorId
          ? [resolveDisplayName(authorId, resolveAuthorName)]
          : [];
      })
    ),
  ];

  if (uniqueAuthors.length === 1) {
    const [author] = uniqueAuthors;

    return dropped.length === 1
      ? `${base} (replaced ${author}’s competing edit)`
      : `${base} (replaced ${dropped.length} competing edits by ${author})`;
  }

  return dropped.length === 1
    ? `${base} (replaced 1 competing edit)`
    : `${base} (replaced ${dropped.length} competing edits)`;
};

/** Format a user-facing status message for a non-applied suggestion outcome. */
export const formatSuggestionOutcomeMessage = (
  outcome: SuggestionDecisionOutcome | null,
  options?: Readonly<{
    compact?: boolean;
    relatedDenied?: boolean;
  }>
): string | null => {
  if (!outcome) return null;

  const compact = options?.compact ?? false;
  const relatedDenied = options?.relatedDenied ?? false;
  const { status } = outcome;

  switch (status) {
    case 'applied':
    case 'unchanged': {
      return null;
    }
    case 'blocked': {
      const count = outcome.with.length;
      const base = compact
        ? `Affects ${count} related suggestion${count === 1 ? '' : 's'}.`
        : `This decision also affects ${count} related suggestion${count === 1 ? '' : 's'}.`;

      return relatedDenied && count > 0
        ? `${base} Your room permission does not allow rejecting related suggestions by other authors.`
        : base;
    }
    case 'invalid': {
      return 'This decision would leave the document invalid.';
    }
    case 'locked': {
      return compact
        ? 'Unlock this block before accepting or rejecting.'
        : 'This suggestion is inside a locked block. Unlock the block to accept or reject it.';
    }
    case 'refused': {
      return 'This suggestion could not be decided right now.';
    }
    case 'sync-decide-denied': {
      return 'Your room permission does not allow accepting or rejecting other authors’ suggestions.';
    }
    case 'stale': {
      return compact
        ? 'This suggestion changed; review it again.'
        : 'This suggestion changed. Review it again before deciding.';
    }
    default: {
      const unsupportedStatus: never = status;

      throw new Error(
        `Unsupported authored result: ${String(unsupportedStatus)}`
      );
    }
  }
};
