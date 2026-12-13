import type { Location, NodeKey, Range } from 'platejs';
import {
  type AuthoredChange,
  type AuthoredChangeGroup,
  AuthoredPlugin,
  type AuthoredResult,
} from 'platejs/authored';
import { CommentsPlugin } from 'platejs/comments/react';
import { BaseLockPlugin, isLockRefusal } from 'platejs/lock';
import type { Editor } from 'platejs/react';
import { isSyncRefusal } from 'platejs/sync';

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
  const comments = editor.plugin(CommentsPlugin);
  const pending = comments.installed
    ? comments.api.getThreads().flatMap(({ id, resolution, target }) => {
        if (resolution !== null || target.type !== 'change') return [];
        const attachment = comments.api.attachment(id);

        return attachment?.type === 'change' && attachment.status === 'pending'
          ? [id]
          : [];
      })
    : [];

  return () => {
    for (const id of pending) {
      const attachment = comments.api.attachment(id);

      if (attachment?.type === 'change' && attachment.status !== 'pending') {
        void Promise.resolve()
          .then(() => comments.api.resolve(id, { history: 'skip' }))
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
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return null;

  const members = authored.read.groupMembers(groupId);

  if (members) {
    for (const member of members) {
      const range = authored.read.change(member.id)?.ranges[0];

      if (range) return range;
    }
  }

  return authored.read.change(groupId)?.ranges[0] ?? null;
};

/** Check whether every related change ID belongs to the current editor user. */
export const areRelatedSuggestionsOwnedByEditor = (
  editor: Editor,
  relatedIds: readonly string[]
): boolean => {
  if (relatedIds.length === 0) return true;
  if (editor.userId === undefined) return false;

  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return false;

  return relatedIds.every((id) => {
    const change = authored.read.change(id);

    return change !== null && change.authorId === editor.userId;
  });
};

const readChangesById = (
  editor: Editor,
  ids: readonly string[]
): AuthoredChange[] => {
  const authored = editor.plugin(AuthoredPlugin);

  return ids.flatMap((id) => {
    const change = authored.read.change(id);

    return change ? [change] : [];
  });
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
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return { status: 'refused' };

  const relatedChanges = readChangesById(editor, related);
  const isOwnGroup =
    editor.userId !== undefined && group.authorId === editor.userId;
  const groupChanges =
    action === 'reject' && syncDecideDenied && isOwnGroup
      ? (authored.read.groupMembers(group.id)?.flatMap((member) => {
          const change = authored.read.change(member.id);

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

  const outcomeResult = editor.update.result((tx) =>
    shouldWithdrawOwn
      ? tx.plugin(AuthoredPlugin).withdraw(withdrawChanges)
      : tx
          .plugin(AuthoredPlugin)
          .decide([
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

  if (result.status === 'applied' || result.status === 'unchanged') {
    resolveSettledThreads();
  }

  return result;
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
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) {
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

  let fast = editor.update.result((tx) =>
    tx.plugin(AuthoredPlugin).decide(allDecisions)
  );

  // A selection over part of a card whose touched changes wait on the card's
  // other changes decides the whole card rather than leave it blocked.
  if (
    scope.kind === 'selection' &&
    fast.status !== 'refused' &&
    fast.value.status === 'blocked'
  ) {
    const touching = new Map(
      scope.places
        .flatMap((at) => authored.read.groups({ at }))
        .map((group) => [group.id, group])
    );
    const { with: needed } = fast.value;

    if (
      needed.every((id) => {
        const group = authored.read.groupOf(id);

        return group !== null && touching.has(group.id);
      })
    ) {
      fast = editor.update.result((tx) =>
        tx
          .plugin(AuthoredPlugin)
          .decide({ action, groups: [...touching.values()] })
      );
    }
  }

  if (fast.status !== 'refused') {
    const result = fast.value;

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
      const page = authored.read.changes({ ...query, cursor, limit: 200 });

      for (const change of page.items) changes.set(change.id, change);
      if (!page.cursor) break;
      ({ cursor } = page);
    }
  }

  const lock = editor.plugin(BaseLockPlugin);
  const scoped = [...changes.values()];
  const decidable = lock.installed
    ? scoped.filter(
        (change) => !change.ranges.some((range) => lock.read.isLocked(range))
      )
    : scoped;
  const skipped = scoped.length - decidable.length;

  if (decidable.length === 0) {
    return { allLocked: true, outcome: { status: 'locked' }, skipped };
  }

  const fallback = editor.update.result((tx) =>
    tx.plugin(AuthoredPlugin).decide({ action, changes: decidable })
  );

  if (fallback.status === 'refused') {
    return {
      allLocked: false,
      outcome: classifySuggestionRefusal(fallback.refusal),
      skipped,
    };
  }

  const result = fallback.value;

  if (result.status === 'applied' || result.status === 'unchanged') {
    resolveSettledThreads();
  }

  return { allLocked: false, outcome: result, skipped };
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
