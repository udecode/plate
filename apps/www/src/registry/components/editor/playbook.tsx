'use client';

import { cn } from 'cn';
import {
  BookOpenCheck,
  CheckCheck,
  FileTextIcon,
  FlagIcon,
  LockIcon,
} from 'lucide-react';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
import { BaseLockPlugin } from 'platejs/lock';
import { useIsOwnLocked } from 'platejs/lock/react';
import {
  type Editor,
  type EditorElementProps,
  EditorElement,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  usePath,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

import { LockKit } from './lock';
import {
  type BlacklineToken,
  type ClauseEvaluationResult,
  type ClauseMatch,
  type ClausePlaybook,
  type ClausePosition,
  type ClauseStatus,
  type FieldTransferRecord,
  type PlaybookClauseRule,
  buildClauseContainer,
  evaluatePlaybook,
  matchDocumentClauses,
  planFallbackSwap,
} from './playbook-engine';
import { BaseClausePlugin, CLAUSE_TYPE } from './playbook-plugin';

export const ClausePlugin = toReactPlugin(BaseClausePlugin);

export function ClauseElement(props: EditorElementProps<typeof ClausePlugin>) {
  const { clauseId, clauseVersion } = props.element;
  const path = usePath();
  const ownLocked = useIsOwnLocked(path ?? undefined);

  return (
    <EditorElement
      {...props}
      className="relative my-3 border-s-2 border-primary/30 ps-4 data-[locked=true]:border-primary/60"
      data-clause-id={clauseId}
      data-locked={ownLocked || undefined}
      data-slot="clause"
    >
      <div
        className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground select-none"
        contentEditable={false}
        data-editor-root-chrome-ignore="true"
      >
        <span className="rounded-sm bg-muted px-1.5 py-0.5 font-mono">
          {clauseId ?? 'clause'}
        </span>
        {clauseVersion && (
          <span className="rounded-sm border border-border px-1.5 py-0.5 font-mono">
            v{clauseVersion}
          </span>
        )}
        {ownLocked && (
          <LockIcon aria-label="Locked clause" className="size-3" />
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

export const PlaybookKit = [
  ClausePlugin.configure({ component: ClauseElement }),
  ...LockKit,
];

const createOccurrenceId = (clauseId: string) =>
  `occ_${clauseId}_${crypto.randomUUID().slice(0, 8)}`;

const readTopLevel = (editor: Editor) =>
  editor.read((state) => state.value().children);

const findOccurrenceKey = (editor: Editor, occurrenceId: string) => {
  const node = readTopLevel(editor).find(
    (block) =>
      block.type === CLAUSE_TYPE && block.clauseOccurrenceId === occurrenceId
  );

  return node?.id
    ? editor.read((state) => state.nodes.byId(node.id)?.key)
    : undefined;
};

const resolveInsertIndex = (editor: Editor) =>
  editor.read((state) => {
    const selection = state.selection();
    const count = state.value().children.length;

    if (!selection || !('anchor' in selection)) return count;

    const top = selection.anchor.path[0];

    return top === undefined ? count : Math.min(top + 1, count);
  });

export type ClauseInsertionResult =
  | Readonly<{ clauseOccurrenceId: string; locked: boolean; ok: true }>
  | Readonly<{ ok: false; reason: 'lock-refused'; rolledBack: boolean }>
  | Readonly<{ ok: false; reason: 'refused' }>;

/**
 * Inserts a playbook clause container after the selected block (or at the
 * end). A tracked insertion is never locked: locking a pending suggestion
 * would block its own review. If a direct locked insertion cannot be locked,
 * the inserted node is rolled back so an unlocked clause is never left behind.
 */
export function applyClauseInsertion(
  editor: Editor,
  rule: PlaybookClauseRule,
  position: ClausePosition,
  options?: Readonly<{
    fieldValues?: Readonly<Record<string, unknown>>;
    locked?: boolean;
    playbookId?: string;
    playbookVersion?: string;
    tracked?: boolean;
  }>
): ClauseInsertionResult {
  const wantsLock = Boolean(options?.locked && !options?.tracked);
  if (wantsLock && !editor.plugin(BaseLockPlugin).installed) {
    return { ok: false, reason: 'lock-refused', rolledBack: true };
  }

  const clauseOccurrenceId = createOccurrenceId(rule.clauseId);
  const node = buildClauseContainer(rule, position, {
    clauseOccurrenceId,
    fieldValues: options?.fieldValues,
    playbookVersion: options?.playbookVersion,
  });
  const at = resolveInsertIndex(editor);
  const inserted = editor.update.result((tx) => {
    if (options?.tracked) {
      tx.plugin(AuthoredPlugin).propose({
        data: {
          clauseId: rule.clauseId,
          occurrenceId: clauseOccurrenceId,
          ...(options.playbookVersion
            ? { clauseVersion: options.playbookVersion }
            : {}),
          ...(options.playbookId ? { playbookId: options.playbookId } : {}),
        },
      });
    }
    tx.nodes.insert(node, { at: [at] });
  });

  if (inserted.status !== 'committed') return { ok: false, reason: 'refused' };
  if (!wantsLock) {
    return { clauseOccurrenceId, locked: false, ok: true };
  }

  const key = findOccurrenceKey(editor, clauseOccurrenceId);
  let locked = false;
  if (key !== undefined) {
    try {
      locked =
        editor.update.result((tx) =>
          tx.plugin(BaseLockPlugin).lock({ at: key })
        ).status === 'committed';
    } catch {
      locked = false;
    }
  }

  if (locked) {
    return { clauseOccurrenceId, locked: true, ok: true };
  }

  let rolledBack = false;
  if (key !== undefined) {
    try {
      const removed = editor.update.result((tx) => {
        const entry = tx.nodes.get(key);
        if (!entry) return false;
        const [, path] = entry;
        tx.nodes.remove({ at: path });
        return true;
      });
      rolledBack = removed.status === 'committed' && removed.value;
    } catch {
      rolledBack = false;
    }
  }

  return { ok: false, reason: 'lock-refused', rolledBack };
}

export type FallbackSwapResult =
  | Readonly<{
      clauseOccurrenceId: string;
      fieldsDropped: readonly FieldTransferRecord[];
      fieldsPreserved: readonly FieldTransferRecord[];
      ok: true;
      unlocked: boolean;
    }>
  | Readonly<{
      ok: false;
      reason:
        | 'clause-locked'
        | 'duplicate-clause'
        | 'projection-refused'
        | 'refused'
        | 'stale-match';
      rolledBackLock?: boolean;
    }>;

const sameIds = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((id, i) => id === right[i]);

const collectOwnLockedKeys = (editor: Editor, blockIds: readonly string[]) => {
  const lock = editor.plugin(BaseLockPlugin);
  if (!lock.installed) return [];

  const keys: Array<Parameters<typeof lock.read.isOwnLocked>[0]> = [];
  const seen = new Set<unknown>();

  editor.read((state) => {
    for (const id of blockIds) {
      const rootEntry = state.nodes.byId(id);
      if (!rootEntry) continue;
      for (const [node, path] of state.nodes.entries({ at: rootEntry.path })) {
        if (
          typeof node === 'object' &&
          node !== null &&
          'locked' in node &&
          (node as { locked?: unknown }).locked === true
        ) {
          const key = state.key(node);
          if (
            key !== undefined &&
            !seen.has(key) &&
            lock.read.isOwnLocked(path)
          ) {
            seen.add(key);
            keys.push(key);
          }
        }
      }
    }
  });

  return keys;
};

/**
 * Replaces a matched clause with a playbook position as one tracked change.
 * The proposal stores opaque ids only. A locked clause (or a clause with locked
 * descendants) is refused unless `unlockLocked` is set; then only the exact
 * own-locked nodes are unlocked first and restored if the proposal fails or
 * throws.
 */
export function applyFallbackSwap(
  editor: Editor,
  match: ClauseMatch,
  rule: PlaybookClauseRule,
  targetPosition: ClausePosition,
  playbook: ClausePlaybook,
  options?: Readonly<{ unlockLocked?: boolean }>
): FallbackSwapResult {
  const projected = projectAuthoredDocument(
    editor.read((state) => state.value()),
    { editor, projection: 'proposed' }
  );

  if (!projected.ok) return { ok: false, reason: 'projection-refused' };

  const fresh = matchDocumentClauses(projected.document, playbook).matches.find(
    (candidate) =>
      candidate.clauseId === match.clauseId &&
      sameIds(candidate.blockIds, match.blockIds)
  );

  if (
    !fresh ||
    fresh.blockIds.length === 0 ||
    fresh.fingerprint !== match.fingerprint
  ) {
    return { ok: false, reason: 'stale-match' };
  }

  if (fresh.duplicateOccurrences && fresh.duplicateOccurrences.length > 0) {
    return { ok: false, reason: 'duplicate-clause' };
  }

  const lockedKeys = collectOwnLockedKeys(editor, fresh.blockIds);

  if (lockedKeys.length > 0 && !options?.unlockLocked) {
    return { ok: false, reason: 'clause-locked' };
  }

  const plan = planFallbackSwap(
    projected.document,
    fresh,
    rule,
    targetPosition,
    playbook.version
  );

  if (lockedKeys.length > 0) {
    const unlocked = editor.update.result((tx) => {
      for (const key of lockedKeys) {
        tx.plugin(BaseLockPlugin).unlock({ at: key });
      }
    });

    if (unlocked.status !== 'committed') {
      return { ok: false, reason: 'refused' };
    }
  }

  let swapped: ReturnType<typeof editor.update.result<boolean>> | undefined;
  try {
    swapped = editor.update.result((tx) => {
      const liveProjected = projectAuthoredDocument(tx.value(), {
        editor,
        projection: 'proposed',
      });
      if (!liveProjected.ok) return false;
      const liveMatch = matchDocumentClauses(
        liveProjected.document,
        playbook
      ).matches.find(
        (candidate) =>
          candidate.clauseId === match.clauseId &&
          sameIds(candidate.blockIds, fresh.blockIds)
      );
      if (
        !liveMatch ||
        liveMatch.fingerprint !== fresh.fingerprint ||
        (liveMatch.duplicateOccurrences &&
          liveMatch.duplicateOccurrences.length > 0)
      ) {
        return false;
      }

      const paths: number[] = [];

      for (const id of fresh.blockIds) {
        const entry = tx.nodes.byId(id);

        if (!entry || entry.path.length !== 1) return false;
        paths.push(entry.path[0]);
      }
      for (let i = 1; i < paths.length; i += 1) {
        if (paths[i] !== paths[i - 1] + 1) return false;
      }

      tx.plugin(AuthoredPlugin).propose({
        data: {
          clauseId: plan.clauseId,
          clauseVersion: plan.clauseVersion,
          occurrenceId: plan.clauseOccurrenceId,
          playbookId: playbook.id,
          positionId: plan.positionId,
        },
      });

      for (const index of [...paths].sort((a, b) => b - a)) {
        tx.nodes.remove({ at: [index] });
      }

      // A tracked removal keeps the old blocks in place, so the replacement
      // lands after whichever of them survive.
      const surviving = fresh.blockIds.flatMap((id) => {
        const entry = tx.nodes.byId(id);

        return entry ? [entry.path[0]] : [];
      });
      const at =
        surviving.length > 0 ? Math.max(...surviving) + 1 : Math.min(...paths);

      tx.nodes.insert(plan.replacementNode, { at: [at] });

      return true;
    });
  } catch {
    swapped = undefined;
  }

  if (!swapped || swapped.status !== 'committed' || !swapped.value) {
    let rolledBackLock: boolean | undefined;
    if (lockedKeys.length > 0) {
      const relocked = editor.update.result((tx) => {
        for (const key of lockedKeys) {
          tx.plugin(BaseLockPlugin).lock({ at: key });
        }
      });
      rolledBackLock = relocked.status === 'committed';
    }

    return {
      ok: false,
      reason: 'refused',
      ...(rolledBackLock === undefined ? {} : { rolledBackLock }),
    };
  }

  return {
    clauseOccurrenceId: plan.clauseOccurrenceId,
    fieldsDropped: plan.fieldsDropped,
    fieldsPreserved: plan.fieldsPreserved,
    ok: true,
    unlocked: lockedKeys.length > 0,
  };
}

function usePlaybookReview(playbook: ClausePlaybook) {
  const editor = useEditor();
  const document = useEditorSelector(
    (innerEditor) => innerEditor.read((state) => state.value()),
    { dependsOn: ['text', 'structure', 'properties', 'authored'] }
  );

  return React.useMemo(() => {
    const proposed = projectAuthoredDocument(document, {
      editor,
      projection: 'proposed',
    });
    const accepted = projectAuthoredDocument(document, {
      editor,
      projection: 'accepted',
    });

    if (!proposed.ok || !accepted.ok) return null;

    return {
      accepted: evaluatePlaybook(accepted.document, playbook, {
        includeBlackline: false,
      }),
      matches: matchDocumentClauses(proposed.document, playbook).matches,
      proposed: evaluatePlaybook(proposed.document, playbook),
    };
  }, [document, editor, playbook]);
}

const STATUS_LABEL: Record<ClauseStatus, string> = {
  deviated: 'Deviated',
  duplicate: 'Duplicate',
  fallback: 'Fallback',
  missing: 'Missing',
  preferred: 'Preferred',
  prohibited: 'Prohibited',
};

const STATUS_TONE: Record<ClauseStatus, string> = {
  deviated: 'bg-destructive/10 text-destructive',
  duplicate: 'bg-destructive/10 text-destructive',
  fallback: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  missing: 'bg-destructive/10 text-destructive',
  preferred: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  prohibited: 'bg-destructive/10 text-destructive',
};

function StatusBadge({
  label,
  status,
}: {
  label?: string;
  status: ClauseStatus;
}) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
        STATUS_TONE[status]
      )}
      data-status={status}
    >
      {label && <span className="opacity-70">{label}</span>}
      {STATUS_LABEL[status]}
    </span>
  );
}

function Blackline({ tokens }: { tokens: readonly BlacklineToken[] }) {
  return (
    <p className="rounded-md bg-muted/50 p-2 text-xs leading-relaxed break-words">
      {tokens.map((token, index) =>
        token.kind === 'delete' ? (
          <del
            key={index}
            className="text-destructive decoration-destructive/70"
          >
            {token.text}{' '}
          </del>
        ) : token.kind === 'insert' ? (
          <ins
            key={index}
            className="text-emerald-700 underline decoration-emerald-600/60 dark:text-emerald-400"
          >
            {token.text}{' '}
          </ins>
        ) : (
          <span key={index}>{token.text} </span>
        )
      )}
    </p>
  );
}

function ReviewCard({
  accepted,
  disabled,
  onInsert,
  onSwap,
  result,
  rule,
}: {
  accepted?: ClauseEvaluationResult;
  disabled: boolean;
  onInsert: () => void;
  onSwap: (position: ClausePosition) => void;
  result: ClauseEvaluationResult;
  rule: PlaybookClauseRule;
}) {
  const swappable =
    result.status !== 'missing' &&
    result.status !== 'preferred' &&
    result.status !== 'prohibited' &&
    result.status !== 'duplicate';

  return (
    <li
      className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3"
      data-clause-review={result.clauseId}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold">{result.title}</div>
          <div className="text-xs text-muted-foreground">
            {rule.lockMode} · {rule.presence}
            {result.matchedFallbackRank
              ? ` · fallback #${result.matchedFallbackRank}`
              : ''}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <StatusBadge label="Proposed" status={result.status} />
          {accepted && accepted.status !== result.status && (
            <StatusBadge label="Accepted" status={accepted.status} />
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-1 text-xs">
        {result.metadataStripped && (
          <span
            className="rounded-sm bg-sky-500/10 px-1.5 py-0.5 text-sky-700 dark:text-sky-400"
            data-reanchored={result.anchorMethod}
          >
            Re-anchored by {result.anchorMethod}
          </span>
        )}
        {result.locked && (
          <span className="inline-flex items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5">
            <LockIcon className="size-3" />
            Locked
          </span>
        )}
        {result.versionDrifted && (
          <span className="rounded-sm bg-muted px-1.5 py-0.5">
            v{result.clauseVersion} drift
          </span>
        )}
      </div>

      {result.redFlagHits.length > 0 && (
        <div
          className="flex items-start gap-1.5 rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive"
          role="alert"
        >
          <FlagIcon className="mt-0.5 size-3.5 shrink-0" />
          Red flag: {result.redFlagHits.join(', ')}
        </div>
      )}
      {result.missingRequiredTerms.length > 0 &&
        result.status !== 'missing' && (
          <div className="text-xs text-muted-foreground">
            Missing required terms: {result.missingRequiredTerms.join(', ')}
          </div>
        )}
      {result.wordDiff.length > 0 && result.status !== 'missing' && (
        <Blackline tokens={result.wordDiff} />
      )}

      {result.status === 'missing' && (
        <Button
          className="h-7 self-start text-xs"
          disabled={disabled}
          size="sm"
          type="button"
          variant="outline"
          onClick={onInsert}
        >
          Insert Missing Clause (Tracked)
        </Button>
      )}
      {swappable && (
        <div className="flex flex-wrap gap-1.5">
          <Button
            className="h-7 text-xs"
            disabled={disabled}
            size="sm"
            type="button"
            onClick={() => onSwap(rule.preferred)}
          >
            Swap to Preferred (Tracked)
          </Button>
          {rule.fallbacks.map((position, index) =>
            position.id === result.matchedPositionId ? null : (
              <Button
                key={position.id}
                className="h-7 text-xs"
                disabled={disabled}
                size="sm"
                title={position.label}
                type="button"
                variant="outline"
                onClick={() => onSwap(position)}
              >
                Swap to Fallback #{index + 1} (Tracked)
              </Button>
            )
          )}
        </div>
      )}
      {swappable && result.locked && (
        <p className="text-xs text-muted-foreground">
          Swapping unlocks this clause first and relocks it if the proposal
          fails.
        </p>
      )}
    </li>
  );
}

function LibraryCard({
  disabled,
  onInsert,
  rule,
}: {
  disabled: boolean;
  onInsert: (position: ClausePosition, locked: boolean) => void;
  rule: PlaybookClauseRule;
}) {
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3">
      <div>
        <div className="text-sm font-semibold">{rule.title}</div>
        <div className="text-xs text-muted-foreground">
          {rule.lockMode} · {rule.presence}
          {rule.escalationRole ? ` · escalate to ${rule.escalationRole}` : ''}
        </div>
      </div>
      <ul className="flex flex-col gap-2">
        {[rule.preferred, ...rule.fallbacks].map((position, index) => (
          <li
            key={position.id}
            className="flex flex-col gap-1.5 rounded-md bg-muted/40 p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="text-xs font-medium">
                {index === 0 ? 'Preferred' : `Fallback #${index}`}:{' '}
                {position.label}
              </span>
              {position.approvalRole && (
                <span className="text-xs text-muted-foreground">
                  {position.approvalRole}
                </span>
              )}
            </div>
            {position.rationale && (
              <p className="text-xs text-muted-foreground">
                {position.rationale}
              </p>
            )}
            <div className="flex flex-wrap gap-1.5">
              <Button
                className="h-7 text-xs"
                disabled={disabled}
                size="sm"
                type="button"
                variant="outline"
                onClick={() => onInsert(position, false)}
              >
                Insert
              </Button>
              <Button
                className="h-7 gap-1 text-xs"
                disabled={disabled}
                size="sm"
                type="button"
                variant="outline"
                onClick={() => onInsert(position, true)}
              >
                <LockIcon className="size-3" />
                Insert Locked
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </li>
  );
}

const describeSwap = (result: FallbackSwapResult) => {
  if (!result.ok) {
    if (result.reason === 'stale-match') {
      return 'The clause changed since the review ran. Try again.';
    }
    if (result.rolledBackLock === false) {
      return `Swap refused (${result.reason}); lock could not be restored.`;
    }
    return `Swap refused (${result.reason}).`;
  }

  const kept = result.fieldsPreserved.map((field) => field.name).join(', ');

  return kept ? `Swap proposed. Kept fields: ${kept}.` : 'Swap proposed.';
};

export function PlaybookPanel({
  className,
  playbook,
}: {
  className?: string;
  playbook: ClausePlaybook;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const review = usePlaybookReview(playbook);
  const [tab, setTab] = React.useState<'library' | 'review'>('review');
  const [notice, setNotice] = React.useState<string | null>(null);

  const rulesById = new Map(
    playbook.clauses.map((rule) => [rule.clauseId, rule])
  );
  const acceptedById = new Map(
    review?.accepted.results.map((result) => [result.clauseId, result])
  );
  const onPlaybook = review
    ? review.proposed.summary.preferredCount +
      review.proposed.summary.fallbackCount
    : 0;
  const acceptedOnPlaybook = review
    ? review.accepted.summary.preferredCount +
      review.accepted.summary.fallbackCount
    : 0;

  const swap = (result: ClauseEvaluationResult, position: ClausePosition) => {
    const rule = rulesById.get(result.clauseId);
    const match = review?.matches.find(
      (candidate) =>
        candidate.clauseId === result.clauseId &&
        sameIds(candidate.blockIds, result.blockIds)
    );

    if (!rule || !match) return;
    setNotice(
      describeSwap(
        applyFallbackSwap(editor, match, rule, position, playbook, {
          unlockLocked: match.locked,
        })
      )
    );
  };

  const insert = (
    rule: PlaybookClauseRule,
    position: ClausePosition,
    options: Readonly<{ locked?: boolean; tracked?: boolean }>
  ) => {
    const result = applyClauseInsertion(editor, rule, position, {
      ...options,
      playbookId: playbook.id,
      playbookVersion: playbook.version,
    });

    setNotice(
      result.ok
        ? `Inserted ${rule.title}${result.locked ? ' (locked)' : ''}.`
        : `Insert refused (${result.reason}).`
    );
  };

  return (
    <aside
      aria-label="Playbook"
      className={cn(
        'flex min-h-0 min-w-0 flex-col rounded-lg border border-border bg-card text-card-foreground',
        className
      )}
      data-slot="playbook-panel"
    >
      <div className="flex flex-col gap-2 border-b border-border p-3">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <BookOpenCheck className="size-4 shrink-0" />
          <span className="truncate">{playbook.name}</span>
          <span className="ms-auto shrink-0 font-mono text-xs font-normal text-muted-foreground">
            v{playbook.version}
          </span>
        </div>
        <div className="flex gap-1" role="tablist" aria-label="Playbook views">
          <Button
            aria-selected={tab === 'review'}
            className="h-7 gap-1.5 px-2.5 text-xs"
            role="tab"
            size="sm"
            type="button"
            variant={tab === 'review' ? 'secondary' : 'ghost'}
            onClick={() => setTab('review')}
          >
            <CheckCheck className="size-3.5" />
            Playbook Review
          </Button>
          <Button
            aria-selected={tab === 'library'}
            className="h-7 gap-1.5 px-2.5 text-xs"
            role="tab"
            size="sm"
            type="button"
            variant={tab === 'library' ? 'secondary' : 'ghost'}
            onClick={() => setTab('library')}
          >
            <FileTextIcon className="size-3.5" />
            Clause Library
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3" role="tabpanel">
        {notice && (
          <p
            className="mb-3 rounded-md bg-muted px-2 py-1.5 text-xs"
            role="status"
          >
            {notice}
          </p>
        )}

        {tab === 'review' &&
          (review ? (
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-md border border-border p-2">
                  <div className="text-muted-foreground">Proposed</div>
                  <div
                    className="text-base font-semibold"
                    data-posture="proposed"
                  >
                    {onPlaybook}/{review.proposed.summary.totalRules} on
                    playbook
                  </div>
                </div>
                <div className="rounded-md border border-border p-2">
                  <div className="text-muted-foreground">Accepted</div>
                  <div
                    className="text-base font-semibold"
                    data-posture="accepted"
                  >
                    {acceptedOnPlaybook}/{review.accepted.summary.totalRules} on
                    playbook
                  </div>
                </div>
              </div>
              {review.proposed.escalations.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  Escalate to:{' '}
                  {[
                    ...new Set(
                      review.proposed.escalations.map((item) => item.role)
                    ),
                  ].join(', ')}
                </p>
              )}
              <ul className="flex flex-col gap-2">
                {review.proposed.results.map((result) => {
                  const rule = rulesById.get(result.clauseId);

                  return rule ? (
                    <ReviewCard
                      key={result.clauseId}
                      accepted={acceptedById.get(result.clauseId)}
                      disabled={readOnly}
                      result={result}
                      rule={rule}
                      onInsert={() =>
                        insert(rule, rule.preferred, { tracked: true })
                      }
                      onSwap={(position) => swap(result, position)}
                    />
                  ) : null;
                })}
              </ul>
              {review.proposed.unmatchedRedFlagHits.length > 0 && (
                <div
                  className="flex items-start gap-1.5 rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive"
                  role="alert"
                >
                  <FlagIcon className="mt-0.5 size-3.5 shrink-0" />
                  Unmatched red flags:{' '}
                  {[
                    ...new Set(
                      review.proposed.unmatchedRedFlagHits.map((h) => h.term)
                    ),
                  ].join(', ')}
                </div>
              )}
              {review.proposed.unrecognizedSections.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {review.proposed.unrecognizedSections.length} section(s) match
                  no playbook clause.
                </p>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              This document cannot be projected for review.
            </p>
          ))}

        {tab === 'library' && (
          <ul className="flex flex-col gap-2">
            {playbook.clauses.map((rule) => (
              <LibraryCard
                key={rule.clauseId}
                disabled={readOnly}
                rule={rule}
                onInsert={(position, locked) =>
                  insert(rule, position, { locked })
                }
              />
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

export function PlaybookToolbarButton({
  onClick,
  playbook,
  pressed,
}: {
  onClick?: () => void;
  playbook: ClausePlaybook;
  pressed?: boolean;
}) {
  const review = usePlaybookReview(playbook);
  const issues = review?.proposed.deviations.length ?? 0;

  return (
    <ToolbarButton
      aria-label="Playbook review"
      pressed={pressed}
      tooltip="Toggle playbook review"
      onClick={onClick}
    >
      <BookOpenCheck className="size-4" />
      <span>Playbook</span>
      {issues > 0 && (
        <span
          className="rounded-full bg-destructive/15 px-1.5 text-xs font-medium text-destructive"
          data-playbook-issues={issues}
        >
          {issues}
        </span>
      )}
    </ToolbarButton>
  );
}
