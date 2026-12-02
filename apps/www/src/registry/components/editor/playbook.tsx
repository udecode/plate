'use client';

import { cn } from 'cn';
import { BookOpenCheck, FlagIcon, LockIcon } from 'lucide-react';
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
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

import { LockKit } from './lock';
import {
  type ClauseEvaluationResult,
  type ClauseMatch,
  type ClausePlaybook,
  type ClausePosition,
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
  const { clauseId } = props.element;
  const path = usePath();
  const ownLocked = useIsOwnLocked(path ?? undefined);

  return (
    <EditorElement
      {...props}
      className="relative my-3 border-s-2 border-border ps-4 data-[locked=true]:border-primary/40"
      data-clause-id={clauseId}
      data-locked={ownLocked || undefined}
      data-slot="clause"
    >
      {ownLocked && (
        <span
          className="absolute end-0 top-1 inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground select-none"
          contentEditable={false}
          data-editor-root-chrome-ignore="true"
        >
          <LockIcon aria-hidden="true" className="size-3" />
          Locked
        </span>
      )}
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

const TONE = {
  danger: 'bg-destructive/10 text-destructive',
  ok: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  warn: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
} as const;

const describeClause = (
  result: ClauseEvaluationResult,
  rule: PlaybookClauseRule
): Readonly<{ detail?: string; label: string; tone: keyof typeof TONE }> => {
  if (result.status === 'preferred') {
    return { label: 'On playbook', tone: 'ok' };
  }
  if (result.status === 'fallback') {
    const position = rule.fallbacks.find(
      (item) => item.id === result.matchedPositionId
    );

    return {
      detail: position ? `Fallback: ${position.label}` : undefined,
      label: 'On playbook',
      tone: 'ok',
    };
  }
  if (result.status === 'missing') {
    return {
      detail: 'Required clause not found',
      label: 'Missing',
      tone: 'danger',
    };
  }
  if (result.redFlagHits.length > 0 || result.status === 'prohibited') {
    return {
      detail:
        result.redFlagHits.length > 0
          ? `Mentions ${result.redFlagHits.map((term) => `“${term}”`).join(', ')}`
          : 'Not allowed in this contract',
      label: 'Red flag',
      tone: 'danger',
    };
  }
  if (result.status === 'duplicate') {
    return {
      detail: 'Appears more than once',
      label: 'Duplicate',
      tone: 'danger',
    };
  }

  return {
    detail:
      result.missingRequiredTerms.length > 0
        ? `Missing ${result.missingRequiredTerms.map((term) => `“${term}”`).join(', ')}`
        : 'Differs from the standard wording',
    label: 'Off playbook',
    tone: 'warn',
  };
};

function PositionSelect({
  onChange,
  positions,
  rule,
  value,
}: {
  onChange: (id: string) => void;
  positions: readonly ClausePosition[];
  rule: PlaybookClauseRule;
  value: string;
}) {
  return (
    <NativeSelect
      aria-label={`${rule.title} position`}
      className="h-7 text-xs"
      size="sm"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {positions.map((position) => (
        <NativeSelectOption key={position.id} value={position.id}>
          {position.id === rule.preferred.id
            ? `Standard: ${position.label}`
            : position.label}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

function ReviewCard({
  disabled,
  onInsert,
  onSwap,
  result,
  rule,
}: {
  disabled: boolean;
  onInsert: () => void;
  onSwap: (position: ClausePosition) => void;
  result: ClauseEvaluationResult;
  rule: PlaybookClauseRule;
}) {
  const { detail, label, tone } = describeClause(result, rule);
  const positions = [rule.preferred, ...rule.fallbacks].filter(
    (position) => position.id !== result.matchedPositionId
  );
  const [positionId, setPositionId] = React.useState<string | null>(null);
  const selected =
    positions.find((position) => position.id === positionId) ??
    positions.find((position) => position.id !== rule.preferred.id) ??
    positions[0];
  const swappable = result.status === 'deviated' && selected !== undefined;

  return (
    <li
      className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3"
      data-clause-review={result.clauseId}
      data-status={result.status}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{result.title}</span>
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
            TONE[tone]
          )}
        >
          {tone === 'danger' && label === 'Red flag' && (
            <FlagIcon className="size-3" />
          )}
          {label}
        </span>
      </div>
      {detail && <p className="text-xs text-muted-foreground">{detail}</p>}

      {result.status === 'missing' && (
        <Button
          className="h-7 self-start text-xs"
          disabled={disabled}
          size="sm"
          type="button"
          onClick={onInsert}
        >
          Insert clause
        </Button>
      )}
      {swappable && (
        <div className="flex flex-col gap-1.5">
          {positions.length > 1 && (
            <PositionSelect
              positions={positions}
              rule={rule}
              value={selected.id}
              onChange={setPositionId}
            />
          )}
          <Button
            className="h-7 self-start text-xs"
            disabled={disabled}
            size="sm"
            type="button"
            onClick={() => onSwap(selected)}
          >
            {selected.id === rule.preferred.id
              ? 'Apply standard'
              : 'Apply fallback'}
          </Button>
        </div>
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
  onInsert: (position: ClausePosition) => void;
  rule: PlaybookClauseRule;
}) {
  const positions = [rule.preferred, ...rule.fallbacks];
  const [positionId, setPositionId] = React.useState<string | null>(null);
  const selected =
    positions.find((position) => position.id === positionId) ?? rule.preferred;

  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{rule.title}</span>
        {rule.lockMode === 'locked' && (
          <LockIcon
            aria-label="Inserted locked"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        )}
      </div>
      {positions.length > 1 && (
        <PositionSelect
          positions={positions}
          rule={rule}
          value={selected.id}
          onChange={setPositionId}
        />
      )}
      <Button
        className="h-7 self-start text-xs"
        disabled={disabled}
        size="sm"
        type="button"
        variant="outline"
        onClick={() => onInsert(selected)}
      >
        Insert clause
      </Button>
    </li>
  );
}

const describeFailure = (
  result: ClauseInsertionResult | FallbackSwapResult
): string | null => {
  if (result.ok) return null;
  if (result.reason === 'stale-match') {
    return 'The clause changed since the review ran. Try again.';
  }
  if (result.reason === 'clause-locked') return 'This clause is locked.';

  return 'The change could not be applied.';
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

  const swap = (result: ClauseEvaluationResult, position: ClausePosition) => {
    const rule = rulesById.get(result.clauseId);
    const match = review?.matches.find(
      (candidate) =>
        candidate.clauseId === result.clauseId &&
        sameIds(candidate.blockIds, result.blockIds)
    );

    if (!rule || !match) return;
    setNotice(
      describeFailure(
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
    setNotice(
      describeFailure(
        applyClauseInsertion(editor, rule, position, {
          ...options,
          playbookId: playbook.id,
          playbookVersion: playbook.version,
        })
      )
    );
  };

  const unmatchedRedFlags = review
    ? [...new Set(review.proposed.unmatchedRedFlagHits.map((hit) => hit.term))]
    : [];

  return (
    <aside
      aria-label="Playbook"
      className={cn(
        'flex min-h-0 min-w-0 flex-col rounded-lg border border-border bg-card text-card-foreground',
        className
      )}
      data-slot="playbook-panel"
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <BookOpenCheck className="size-4 shrink-0" />
        <span className="truncate text-sm font-semibold">{playbook.name}</span>
        <div
          aria-label="Playbook views"
          className="ms-auto flex shrink-0 gap-0.5"
          role="tablist"
        >
          {(['review', 'library'] as const).map((key) => (
            <Button
              key={key}
              aria-selected={tab === key}
              className="h-6 px-2 text-xs"
              role="tab"
              size="sm"
              type="button"
              variant={tab === key ? 'secondary' : 'ghost'}
              onClick={() => setTab(key)}
            >
              {key === 'review' ? 'Review' : 'Library'}
            </Button>
          ))}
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
            <div className="flex flex-col gap-2">
              <ul className="flex flex-col gap-2">
                {review.proposed.results.map((result) => {
                  const rule = rulesById.get(result.clauseId);

                  return rule ? (
                    <ReviewCard
                      key={result.clauseId}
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
              {unmatchedRedFlags.length > 0 && (
                <p
                  className="flex items-start gap-1.5 rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive"
                  role="alert"
                >
                  <FlagIcon className="mt-0.5 size-3.5 shrink-0" />
                  Also mentions{' '}
                  {unmatchedRedFlags.map((term) => `“${term}”`).join(', ')}
                </p>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              This document cannot be reviewed right now.
            </p>
          ))}

        {tab === 'library' && (
          <ul className="flex flex-col gap-2">
            {playbook.clauses.map((rule) => (
              <LibraryCard
                key={rule.clauseId}
                disabled={readOnly}
                rule={rule}
                onInsert={(position) =>
                  insert(rule, position, {
                    locked: rule.lockMode === 'locked',
                  })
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
