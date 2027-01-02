import {
  elementOf,
  ends,
  hasPlugin,
  historyOf,
  type NodeKey,
  point,
  type Point,
  select,
  selectionOf,
  type Span,
} from 'platejs';
import {
  authoredAccept,
  type AuthoredChange,
  authoredChange,
  authoredChanges,
  AuthoredPlugin,
  authoredRanges,
  authoredReject,
  authoredRevert,
  authoredWithdraw,
} from 'platejs/authored';
import {
  commentsAttachment,
  commentsGetThreads,
  commentsResolve,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { isLocked, isLockRefusal, LockPlugin } from 'platejs/lock';
import type { Editor } from 'platejs/react';
import { toast } from 'sonner';

import { isSyncRefusal } from '@/registry/lib/sync-status';

export const EMPTY_CONFLICT_AUTHORS: readonly string[] = Object.freeze([]);

type SuggestionFocusListener = (changeId: string) => void;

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

/** Build scoped CSS rules highlighting the active suggestion across text and table rows. */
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
  const activeBg = `color-mix(in oklab, ${color} 22%, transparent)`;
  const activeFg = `color-mix(in oklab, ${color} 72%, var(--foreground))`;
  const activeRing = `color-mix(in oklab, var(--suggestion-fg, ${color}) 58%, transparent)`;
  const delBg = 'color-mix(in oklab, var(--destructive) 20%, transparent)';
  const delRing = 'color-mix(in oklab, var(--destructive) 75%, transparent)';
  const attr = `[data-suggestion="${escaped}"]`;
  const sel = `${scope} ${attr}`;

  return [
    `${sel}{--suggestion-bg:${activeBg};--suggestion-fg:${activeFg};--suggestion-hover:${activeBg};}`,
    `${sel}:not([data-suggestion-kind="delete"]){color:var(--suggestion-active-fg,var(--suggestion-fg));background-color:var(--suggestion-active-bg,var(--suggestion-bg));box-shadow:inset 0 0 0 1px ${activeRing};border-radius:3px;box-decoration-break:clone;-webkit-box-decoration-break:clone;}`,
    `${sel}:not([data-suggestion-kind="delete"]) ${attr}:not([data-suggestion-kind="delete"]){background-color:transparent;box-shadow:none;}`,
    `${sel}[data-suggestion-kind="delete"]{background-color:${delBg};box-shadow:inset 0 0 0 1px ${delRing};border-radius:3px;}`,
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
  | Readonly<{ status: 'applied' }>
  | Readonly<{ status: 'unchanged' }>
  | Readonly<{ status: 'stale' }>
  | Readonly<{ status: 'invalid' }>
  | Readonly<{ status: 'locked' }>
  | Readonly<{ status: 'refused' }>
  | Readonly<{ status: 'sync-decide-denied' }>
  | Readonly<{ status: 'blocked'; with: readonly string[] }>;

export type SuggestionBatchScope =
  | Readonly<{ kind: 'all' }>
  | Readonly<{ authorId: string; kind: 'author' }>
  | Readonly<{ kind: 'selection'; places: ReadonlyArray<Span | NodeKey> }>;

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
          .then(() => commentsResolve(editor, id))
          .catch(() => undefined);
      }
    }
  };
};

/** Classify a refusal code or object from a suggestion decision. */
export const classifySuggestionRefusal = (
  refusal: unknown
): SuggestionDecisionOutcome => {
  if (typeof refusal === 'string') {
    if (refusal === 'grown') return { status: 'stale' };
    if (refusal === 'invalid-content') return { status: 'invalid' };
    if (refusal === 'block-locked') return { status: 'locked' };
    if (refusal === 'sync-decide-denied') {
      return { status: 'sync-decide-denied' };
    }
    return { status: 'refused' };
  }
  if (isSyncRefusal(refusal) && refusal.reason === 'sync-decide-denied') {
    return { status: 'sync-decide-denied' };
  }
  if (isLockRefusal(refusal)) {
    return { status: 'locked' };
  }

  return { status: 'refused' };
};

/** Return the first range belonging to a suggestion in the editor's view, if any. */
export const firstSuggestionGroupRange = (
  editor: Editor,
  changeId: string
): Span | null => {
  if (!hasPlugin(editor, AuthoredPlugin)) return null;
  const ranges = authoredRanges(editor, changeId);
  if (ranges[0]) return ranges[0];
  return authoredChange(editor, changeId)?.parts[0]?.base ?? null;
};

/** Check whether every related change ID belongs to the current editor user. */
export const areRelatedSuggestionsOwnedByEditor = (
  editor: Editor,
  relatedIds: readonly string[]
): boolean => {
  if (relatedIds.length === 0) return true;
  if (!hasPlugin(editor, AuthoredPlugin)) return false;

  return relatedIds.every((id) => {
    const change = authoredChange(editor, id);
    return change !== null && change.author === editor.userId;
  });
};

const lastSuggestionEndPoint = (
  editor: Editor,
  changeId: string
): Point | null => {
  const ranges = authoredRanges(editor, changeId);
  let lastEnd: Point | null = null;
  for (const range of ranges) {
    const { to, root } = ends(range);
    if (!lastEnd || to > lastEnd.pos) {
      lastEnd = point(to, root);
    }
  }
  return lastEnd;
};

const COMPETING_DROPPED_BY_EDITOR = new Map<
  string,
  Map<string, readonly string[]>
>();

const getCompetingDroppedMap = (editor: Editor) => {
  let map = COMPETING_DROPPED_BY_EDITOR.get(editor.id);
  if (!map) {
    map = new Map();
    COMPETING_DROPPED_BY_EDITOR.set(editor.id, map);
  }
  return map;
};

const findCompetingPendingIds = (
  editor: Editor,
  group: AuthoredChange,
  excludedIds: ReadonlySet<string>
): readonly string[] => {
  const competing: string[] = [];
  for (const other of authoredChanges(editor)) {
    if (
      other.id === group.id ||
      excludedIds.has(other.id) ||
      other.author === group.author
    ) {
      continue;
    }
    const overlaps = group.parts.some((p1) =>
      other.parts.some((p2) => spansOverlap(p1.base, p2.base))
    );
    if (overlaps) competing.push(other.id);
  }
  return competing;
};

/**
 * Accept or reject one pending suggestion (with optional dependent related
 * changes), withdrawing own changes when the sync grant forbids `decide`,
 * and resolving linked comment threads on success.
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
  group: AuthoredChange;
  related?: readonly string[];
  syncDecideDenied?: boolean;
}>): SuggestionDecisionOutcome => {
  if (!hasPlugin(editor, AuthoredPlugin)) return { status: 'refused' };

  const isOwnGroup = group.author === editor.userId;
  const shouldWithdrawOwn =
    action === 'reject' &&
    syncDecideDenied &&
    isOwnGroup &&
    areRelatedSuggestionsOwnedByEditor(editor, related);
  const resolveSettledThreads = watchSuggestionThreads(editor);
  const hadSelection = selectionOf(editor) !== null;
  const endPoint = hadSelection
    ? null
    : lastSuggestionEndPoint(editor, group.id);
  const endAnchor = endPoint ? editor.doc.anchor(endPoint) : null;

  const excludedIds = new Set<string>([group.id, ...related]);
  const missingRelated = (
    action === 'accept' ? group.needs : group.neededBy
  ).filter(
    (id) =>
      !excludedIds.has(id) && authoredChange(editor, id)?.state === 'pending'
  );
  if (missingRelated.length > 0) {
    return { status: 'blocked', with: [...new Set(missingRelated)] };
  }

  if (shouldWithdrawOwn) {
    const ids = [group.id, ...related];
    for (const id of ids) {
      const turn = authoredWithdraw(editor, id);
      if (!turn.ok) {
        if (turn.reason === 'dependents' && turn.blockers.length > 0) {
          return { status: 'blocked', with: turn.blockers };
        }
        return classifySuggestionRefusal(turn.reason);
      }
    }
    resolveSettledThreads();
    return { status: 'applied' };
  }

  const targets: Array<AuthoredChange | string> = [group, ...related];
  const competingBefore =
    action === 'accept'
      ? findCompetingPendingIds(editor, group, excludedIds)
      : [];
  const res =
    action === 'accept'
      ? authoredAccept(editor, targets)
      : authoredReject(editor, targets);

  if (res.status === 'refused') {
    return classifySuggestionRefusal(res.code);
  }

  if (action === 'accept' && res.status === 'committed') {
    const stillPendingCompeting = competingBefore.filter(
      (id) => authoredChange(editor, id)?.state === 'pending'
    );
    if (stillPendingCompeting.length > 0) {
      authoredReject(editor, stillPendingCompeting);
    }
    const droppedIds = competingBefore.filter(
      (id) => authoredChange(editor, id)?.state !== 'pending'
    );
    if (droppedIds.length > 0) {
      getCompetingDroppedMap(editor).set(group.id, droppedIds);
    } else {
      getCompetingDroppedMap(editor).delete(group.id);
    }
  }

  resolveSettledThreads();
  if (
    !hadSelection &&
    selectionOf(editor) === null &&
    endAnchor &&
    !editor.readOnly
  ) {
    const located = editor.doc.locate(endAnchor);
    const pos = located.pieces[0]?.focus ?? located.deleted[0]?.at ?? null;
    if (pos) {
      editor.update(
        (tx) => {
          select(tx, pos);
        },
        { save: false }
      );
    }
  }

  return res.status === 'committed'
    ? { status: 'applied' }
    : { status: 'unchanged' };
};

const changeTouchesPlace = (
  editor: Editor,
  change: AuthoredChange,
  place: Span | NodeKey
): boolean => {
  const ranges = authoredRanges(editor, change.id);
  const spans = ranges.length > 0 ? ranges : change.parts.map((p) => p.base);
  if (typeof place === 'string') {
    if (change.parts.some((part) => part.node === place)) return true;
    const block = elementOf(editor, place);
    if (!block) return false;
    return spans.some((s) => {
      const e = ends(s);
      return (
        e.root === block.root && e.from <= block.end + 1 && e.to >= block.at
      );
    });
  }
  const target = ends(place);
  return spans.some((s) => {
    const e = ends(s);
    return e.root === target.root && e.from <= target.to && e.to >= target.from;
  });
};

/**
 * Decide a batch of pending suggestions (all, by author, or within selection
 * places), optionally skipping suggestions inside locked blocks.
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

  const pending = authoredChanges(
    editor,
    scope.kind === 'author' ? { author: scope.authorId } : undefined
  );
  const scoped =
    scope.kind === 'selection'
      ? pending.filter((change) =>
          scope.places.some((place) =>
            changeTouchesPlace(editor, change, place)
          )
        )
      : pending;

  if (scoped.length === 0 && related.length === 0) {
    return { allLocked: false, outcome: { status: 'unchanged' }, skipped: 0 };
  }

  const resolveSettledThreads = watchSuggestionThreads(editor);
  const decidable =
    skipLocked && hasPlugin(editor, LockPlugin)
      ? scoped.filter(
          (change) =>
            !change.parts.some((part) =>
              isLocked(editor, part.node ?? part.base)
            )
        )
      : scoped;
  const skipped = scoped.length - decidable.length;

  if (decidable.length === 0 && skipped > 0) {
    return { allLocked: true, outcome: { status: 'locked' }, skipped };
  }

  const targets: Array<AuthoredChange | string> = [...decidable, ...related];
  const targetIdSet = new Set<string>([
    ...decidable.map((c) => c.id),
    ...related,
  ]);
  const missingRelated: string[] = [];
  for (const change of decidable) {
    const deps = action === 'accept' ? change.needs : change.neededBy;
    for (const depId of deps) {
      if (
        !targetIdSet.has(depId) &&
        authoredChange(editor, depId)?.state === 'pending'
      ) {
        missingRelated.push(depId);
      }
    }
  }
  if (missingRelated.length > 0) {
    return {
      allLocked: false,
      outcome: { status: 'blocked', with: [...new Set(missingRelated)] },
      skipped,
    };
  }
  const res =
    action === 'accept'
      ? authoredAccept(editor, targets)
      : authoredReject(editor, targets);

  if (res.status === 'refused') {
    return {
      allLocked: false,
      outcome: classifySuggestionRefusal(res.code),
      skipped,
    };
  }

  resolveSettledThreads();
  return {
    allLocked: false,
    outcome:
      res.status === 'committed'
        ? { status: 'applied' }
        : { status: 'unchanged' },
    skipped,
  };
};

const spansOverlap = (a: Span, b: Span): boolean => {
  const ea = ends(a);
  const eb = ends(b);
  if (ea.root !== eb.root) return false;
  if (ea.from === ea.to && eb.from === eb.to) return ea.from === eb.from;
  if (ea.from === ea.to) return ea.from >= eb.from && ea.from <= eb.to;
  if (eb.from === eb.to) return eb.from >= ea.from && eb.from <= ea.to;
  return ea.from < eb.to && eb.from < ea.to;
};

/**
 * Return deduplicated competing author IDs that overlap a pending suggestion,
 * or a stable empty array when none exist.
 */
export const readGroupConflictAuthors = (
  editor: Editor,
  changeId: string
): readonly string[] => {
  if (!hasPlugin(editor, AuthoredPlugin)) return EMPTY_CONFLICT_AUTHORS;
  const change = authoredChange(editor, changeId);
  if (!change) return EMPTY_CONFLICT_AUTHORS;

  const seen = new Set<string>();
  const competing: string[] = [];
  const addAuthor = (author: string) => {
    if (author !== change.author && !seen.has(author)) {
      seen.add(author);
      competing.push(author);
    }
  };

  for (const id of [...change.needs, ...change.neededBy]) {
    const other = authoredChange(editor, id);
    if (other) addAuthor(other.author);
  }

  for (const other of authoredChanges(editor)) {
    if (other.id === change.id || other.author === change.author) continue;
    const overlaps = change.parts.some((p1) =>
      other.parts.some((p2) => spansOverlap(p1.base, p2.base))
    );
    if (overlaps) addAuthor(other.author);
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

/** Check whether a decided change can be reverted back to pending. */
export const canRewindSuggestionDecision = (
  editor: Editor,
  changeId: string | undefined
): boolean => {
  if (!changeId || !hasPlugin(editor, AuthoredPlugin) || !historyOf(editor)) {
    return false;
  }
  const change = authoredChange(editor, changeId);
  return (
    change !== null &&
    (change.state === 'accepted' || change.state === 'rejected')
  );
};

/** Revert one decided suggestion back to pending. */
export const rewindSuggestionDecision = (
  editor: Editor,
  changeId: string
): boolean => {
  if (!hasPlugin(editor, AuthoredPlugin)) return false;
  const droppedMap = COMPETING_DROPPED_BY_EDITOR.get(editor.id);
  const dropped = droppedMap?.get(changeId) ?? [];
  for (const droppedId of dropped) {
    authoredRevert(editor, droppedId);
  }
  const { ok } = authoredRevert(editor, changeId);
  if (ok && dropped.length > 0) {
    droppedMap?.delete(changeId);
  }
  return ok;
};

/**
 * Snapshot `changeId -> author` for pending suggestions before a decision.
 */
export const snapshotConflictAuthorById = (
  editor: Editor
): ReadonlyMap<string, string> => {
  if (!hasPlugin(editor, AuthoredPlugin)) return new Map();
  const authors = new Map<string, string>();
  for (const change of authoredChanges(editor)) {
    authors.set(change.id, change.author);
  }
  return authors;
};

/** Return previously pending change IDs dropped as collateral during a decision. */
export const collectDroppedSuggestions = (
  editor: Editor,
  beforePendingById: ReadonlyMap<string, string> | undefined,
  decidedIds: readonly string[]
): ReadonlyArray<{ readonly id: string }> => {
  if (!beforePendingById || !hasPlugin(editor, AuthoredPlugin)) return [];
  const decided = new Set(decidedIds);
  const dropped: Array<{ readonly id: string }> = [];
  for (const id of beforePendingById.keys()) {
    if (decided.has(id)) continue;
    const current = authoredChange(editor, id);
    if (!current || current.state !== 'pending') {
      dropped.push({ id });
    }
  }
  return dropped;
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
  dropped?: ReadonlyArray<{ id: string }>;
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

/** Confirm an applied decision in a toast that offers Undo while it can be undone. */
export const toastSuggestionDecision = ({
  changeId,
  editor,
  ...message
}: Parameters<typeof formatSuggestionAppliedMessage>[0] &
  Readonly<{ changeId: string | undefined; editor: Editor }>): void => {
  const id = 'suggestion-decision';

  toast(formatSuggestionAppliedMessage(message), {
    action:
      changeId && canRewindSuggestionDecision(editor, changeId)
        ? {
            label: 'Undo',
            onClick: () => {
              if (!rewindSuggestionDecision(editor, changeId)) {
                toast.info('That decision can no longer be undone.', {
                  action: undefined,
                  id,
                });
              }
            },
          }
        : undefined,
    id,
  });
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
      return "Your room permission does not allow accepting or rejecting other authors' suggestions.";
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
