'use client';

import { cn } from 'cn';
import {
  BookOpenCheck,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FlagIcon,
  LockIcon,
  MapPinIcon,
  MessageSquareTextIcon,
} from 'lucide-react';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
import { BaseCommentsPlugin } from 'platejs/comments';
import { BaseLockPlugin } from 'platejs/lock';
import { useIsOwnLocked } from 'platejs/lock/react';
import {
  type ClauseEvaluationResult,
  type ClauseMatch,
  type ClausePlaybook,
  type ClausePosition,
  type FieldTransferRecord,
  type PlaybookClauseRule,
  buildClauseContainer,
  computeWordBlackline,
  evaluatePlaybook,
  getPositionCanonicalText,
  matchDocumentClauses,
  normalizeClauseText,
  planFallbackSwap,
} from 'platejs/playbook';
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
  const node = [...readTopLevel(editor)]
    .reverse()
    .find(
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
  | Readonly<{
      changeId?: string;
      clauseOccurrenceId: string;
      locked: boolean;
      ok: true;
    }>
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
  let changeId: string | undefined;
  const inserted = editor.update.result((tx) => {
    if (options?.tracked) {
      changeId = tx.plugin(AuthoredPlugin).propose({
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
    return {
      ...(changeId ? { changeId } : {}),
      clauseOccurrenceId,
      locked: false,
      ok: true,
    };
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
      changeId?: string;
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

  let changeId: string | undefined;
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

      changeId = tx.plugin(AuthoredPlugin).propose({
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
    ...(changeId ? { changeId } : {}),
    clauseOccurrenceId: plan.clauseOccurrenceId,
    fieldsDropped: plan.fieldsDropped,
    fieldsPreserved: plan.fieldsPreserved,
    ok: true,
    unlocked: lockedKeys.length > 0,
  };
}

export type ClauseProposalApplyInput = Readonly<
  | {
      kind: 'insert';
      playbook: ClausePlaybook;
      position: ClausePosition;
      rule: PlaybookClauseRule;
    }
  | {
      kind: 'swap';
      match: ClauseMatch;
      playbook: ClausePlaybook;
      position: ClausePosition;
      rule: PlaybookClauseRule;
      unlockLocked?: boolean;
    }
>;

export type ClauseProposalApplyResult =
  | Readonly<{
      changeId: string;
      clauseOccurrenceId: string;
      commentThreadId?: string;
      ok: true;
    }>
  | Readonly<{
      ok: false;
      reason:
        | 'clause-locked'
        | 'comment-refused'
        | 'duplicate-clause'
        | 'lock-refused'
        | 'projection-refused'
        | 'refused'
        | 'stale-match';
      rolledBack?: boolean;
    }>;

const buildProposalCommentBody = (
  rule: PlaybookClauseRule,
  position: ClausePosition,
  playbook: ClausePlaybook
) => {
  const headline = `Proposed "${position.label}" for ${rule.title}.`;
  const rationale = position.rationale?.trim();

  if (rationale) {
    return `${headline} ${rationale}`;
  }

  return `${headline} Aligned with ${playbook.name}.`;
};

/**
 * Commits a tracked playbook proposal (`AuthoredPlugin.propose`) together with
 * an explanatory `CommentsPlugin` margin comment when comments are installed.
 * If attaching the margin comment fails, the tracked proposal is withdrawn (and
 * any unlocked blocks re-locked) so redline and comment stay atomic.
 */
export async function applyClauseProposal(
  editor: Editor,
  input: ClauseProposalApplyInput,
  options?: Readonly<{
    commentBody?: string;
    excerpt?: string;
  }>
): Promise<ClauseProposalApplyResult> {
  const lockedKeys =
    input.kind === 'swap' && input.unlockLocked
      ? collectOwnLockedKeys(editor, input.match.blockIds)
      : [];

  const applied =
    input.kind === 'swap'
      ? applyFallbackSwap(
          editor,
          input.match,
          input.rule,
          input.position,
          input.playbook,
          { unlockLocked: input.unlockLocked }
        )
      : applyClauseInsertion(editor, input.rule, input.position, {
          playbookId: input.playbook.id,
          playbookVersion: input.playbook.version,
          tracked: true,
        });

  if (!applied.ok) {
    return { ok: false, reason: applied.reason };
  }

  const { changeId, clauseOccurrenceId } = applied;
  if (!changeId) {
    return { ok: false, reason: 'refused' };
  }

  const comments = editor.plugin(BaseCommentsPlugin);
  if (!comments.installed) {
    return { changeId, clauseOccurrenceId, ok: true };
  }

  const authored = editor.plugin(AuthoredPlugin);
  const group = authored.read.groupOf(changeId);
  const targetId = group?.id ?? changeId;
  const members = group
    ? authored.read.groupMembers(group.id)?.map((member) => ({
        id: member.id,
        incarnations: [...member.incarnations],
      }))
    : undefined;

  const commentText =
    options?.commentBody?.trim() ||
    buildProposalCommentBody(input.rule, input.position, input.playbook);

  let threadResult: Awaited<ReturnType<typeof comments.api.createThread>>;
  try {
    threadResult = await comments.api.createThread({
      body: commentText,
      data: {
        clauseId: input.rule.clauseId,
        occurrenceId: clauseOccurrenceId,
        playbookId: input.playbook.id,
        positionId: input.position.id,
      },
      excerpt:
        options?.excerpt ?? `${input.rule.title} · ${input.position.label}`,
      target: {
        id: targetId,
        ...(members && members.length > 0 ? { members } : {}),
        type: 'change',
      },
    });
  } catch {
    threadResult = { status: 'rejected' };
  }

  if (threadResult.status !== 'applied') {
    const pendingChange = authored.read
      .changes()
      .items.find((item) => item.id === changeId);
    let rolledBack = false;
    if (pendingChange) {
      const rollback = editor.update.result((tx) => {
        tx.plugin(AuthoredPlugin).withdraw([pendingChange]);
        if (lockedKeys.length > 0 && editor.plugin(BaseLockPlugin).installed) {
          for (const key of lockedKeys) {
            tx.plugin(BaseLockPlugin).lock({ at: key });
          }
        }
      });
      rolledBack = rollback.status === 'committed';
    }

    return { ok: false, reason: 'comment-refused', rolledBack };
  }

  return {
    changeId,
    clauseOccurrenceId,
    commentThreadId: threadResult.value,
    ok: true,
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

const SECTION_PREFIX_RE =
  /^(?:(?:section|article|clause)\s+)?(\d+(?:\.\d+)*(?:\([a-z0-9]+\))?)/i;

const extractSectionBadge = (
  result: ClauseEvaluationResult,
  fallbackIndex: number
) => {
  const firstLine = result.rawText.split('\n')[0]?.trim() ?? '';
  const match = SECTION_PREFIX_RE.exec(firstLine);

  return match ? `§${match[1]}` : `§${fallbackIndex + 1}`;
};

type SeverityBucket = 'compliant' | 'dealbreaker' | 'negotiable';

const classifySeverity = (result: ClauseEvaluationResult): SeverityBucket => {
  if (result.status === 'preferred' || result.status === 'fallback') {
    return 'compliant';
  }
  if (result.risk === 'critical' || result.risk === 'high') {
    return 'dealbreaker';
  }

  return 'negotiable';
};

type ProposalDiffToken = Readonly<{
  kind: 'add' | 'equal' | 'remove';
  text: string;
}>;

const stripHeadingLine = (text: string, rule: PlaybookClauseRule) => {
  const lines = text.split('\n');
  if (lines.length <= 1) return text.trim();

  const first = normalizeClauseText(lines[0] ?? '', 256)
    .replace(SECTION_PREFIX_RE, '')
    .replace(/^[.:;\-\s]+|[.:;\-\s]+$/g, '');
  const titles = new Set(
    [rule.title, ...(rule.aliases ?? [])].map((title) =>
      normalizeClauseText(title, 256)
    )
  );

  return titles.has(first) ? lines.slice(1).join('\n').trim() : text.trim();
};

const buildProposalDiffTokens = (
  result: ClauseEvaluationResult,
  rule: PlaybookClauseRule,
  selected: ClausePosition
): readonly ProposalDiffToken[] => {
  const targetBody = stripHeadingLine(getPositionCanonicalText(selected), rule);

  if (result.status === 'missing') {
    return targetBody ? [{ kind: 'add', text: targetBody }] : [];
  }

  if (selected.id === rule.preferred.id && result.wordDiff.length > 0) {
    return result.wordDiff.map((token) => ({
      kind:
        token.kind === 'insert'
          ? 'remove'
          : token.kind === 'delete'
            ? 'add'
            : 'equal',
      text: token.text,
    }));
  }

  const draftBody = stripHeadingLine(result.rawText, rule);
  if (!draftBody || !targetBody) return [];

  return computeWordBlackline(draftBody, targetBody).tokens.map((token) => ({
    kind:
      token.kind === 'delete'
        ? 'remove'
        : token.kind === 'insert'
          ? 'add'
          : 'equal',
    text: token.text,
  }));
};

const jumpToClauseBlock = (
  editor: Editor,
  blockIds: readonly string[],
  occurrenceId?: string
): boolean => {
  const targetPath = editor.read((state) => {
    if (occurrenceId) {
      const occBlock = [...state.value().children]
        .reverse()
        .find(
          (block) =>
            block.type === CLAUSE_TYPE &&
            block.clauseOccurrenceId === occurrenceId
        );
      if (occBlock?.id) {
        const entry = state.nodes.byId(occBlock.id);
        if (entry) return entry.path;
      }
    }

    for (const id of blockIds) {
      const entry = state.nodes.byId(id);
      if (entry) return entry.path;
    }

    return null;
  });

  if (!targetPath) return false;

  editor.api.dom?.scrollIntoView(targetPath, {
    block: 'center',
    scrollMode: 'if-needed',
  });

  return true;
};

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
          ? `Red flag: “${result.redFlagHits.join('”, “')}”`
          : 'Not allowed in this contract',
      label: 'Dealbreaker',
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
        ? `Missing “${result.missingRequiredTerms.join('”, “')}”`
        : 'Differs from standard wording',
    label: result.risk === 'high' ? 'Dealbreaker' : 'Negotiable',
    tone: result.risk === 'high' ? 'danger' : 'warn',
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

type AppliedProposalRecord = Readonly<{
  changeId: string;
  clauseOccurrenceId: string;
  commentThreadId?: string;
  positionLabel: string;
}>;

function ProposalCard({
  active,
  applied,
  applying,
  disabled,
  expanded,
  onApply,
  onDismiss,
  onJump,
  onToggleExpand,
  onViewComment,
  result,
  rule,
  sectionBadge,
}: {
  active: boolean;
  applied?: AppliedProposalRecord;
  applying: boolean;
  disabled: boolean;
  expanded: boolean;
  onApply: (position: ClausePosition) => void;
  onDismiss: () => void;
  onJump: () => void;
  onToggleExpand: () => void;
  onViewComment: (threadId: string) => void;
  result: ClauseEvaluationResult;
  rule: PlaybookClauseRule;
  sectionBadge: string;
}) {
  const { detail, label, tone } = describeClause(result, rule);
  const positions = [rule.preferred, ...rule.fallbacks].filter(
    (position) => position.id !== result.matchedPositionId
  );
  const [positionId, setPositionId] = React.useState<string | null>(null);
  const [showReasoning, setShowReasoning] = React.useState(false);

  const selected =
    positions.find((position) => position.id === positionId) ?? positions[0];

  const diffTokens = React.useMemo(
    () =>
      selected && !applied
        ? buildProposalDiffTokens(result, rule, selected)
        : [],
    [applied, result, rule, selected]
  );

  const canJump =
    result.blockIds.length > 0 || Boolean(applied?.clauseOccurrenceId);
  const canApply =
    !applied &&
    selected !== undefined &&
    (result.status === 'deviated' ||
      result.status === 'missing' ||
      result.status === 'prohibited');

  return (
    <li
      className={cn(
        'flex flex-col rounded-lg border bg-background transition-colors',
        active ? 'border-blue-500/60 ring-1 ring-blue-500/20' : 'border-border'
      )}
      data-clause-review={result.clauseId}
      data-risk={result.risk}
      data-slot="playbook-proposal-card"
      data-state={applied ? 'applied' : expanded ? 'open' : 'closed'}
      data-status={applied ? 'applied' : result.status}
    >
      <div className="flex items-center gap-1.5 px-2.5 py-2">
        <button
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-start"
          type="button"
          onClick={onToggleExpand}
        >
          {expanded ? (
            <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="shrink-0 rounded-xs bg-blue-500/10 px-1.5 py-0.5 font-mono text-[11px] font-medium text-blue-700 dark:text-blue-300">
            {sectionBadge}
          </span>
          <span className="truncate text-xs font-medium text-foreground">
            {result.title}
          </span>
        </button>

        {applied ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400"
            data-playbook-applied={result.clauseId}
          >
            <CheckIcon className="size-3" />
            Applied
          </span>
        ) : (
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
              TONE[tone]
            )}
          >
            {tone === 'danger' && <FlagIcon className="size-2.5" />}
            {label}
          </span>
        )}

        {canJump && (
          <Button
            aria-label={`Jump to ${sectionBadge} ${result.title}`}
            className="size-6 shrink-0 p-0 text-muted-foreground hover:text-foreground"
            data-playbook-jump={result.clauseId}
            size="sm"
            title={`Jump to ${sectionBadge} ${result.title}`}
            type="button"
            variant="ghost"
            onClick={onJump}
          >
            <MapPinIcon className="size-3.5" />
          </Button>
        )}
      </div>

      {expanded && (
        <div className="flex flex-col gap-2.5 border-t border-border/60 px-2.5 py-2.5">
          {applied ? (
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="truncate">
                Proposed{' '}
                <strong className="font-medium text-foreground">
                  {applied.positionLabel}
                </strong>
              </span>
              {applied.commentThreadId && (
                <Button
                  className="h-6 shrink-0 gap-1 px-2 text-xs"
                  data-playbook-view-comment={result.clauseId}
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => {
                    if (applied.commentThreadId) {
                      onViewComment(applied.commentThreadId);
                    }
                  }}
                >
                  <MessageSquareTextIcon className="size-3" />
                  Comment
                </Button>
              )}
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="min-w-0 truncate">
                  {detail ?? 'Proposed playbook edit'}
                </span>
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground/80">
                  1 edit
                </span>
              </div>

              {positions.length > 1 && selected && (
                <PositionSelect
                  positions={positions}
                  rule={rule}
                  value={selected.id}
                  onChange={setPositionId}
                />
              )}

              {diffTokens.length > 0 && (
                <div
                  className="rounded-md border border-border/70 bg-muted/35 p-2 text-xs leading-relaxed text-foreground/90"
                  data-slot="playbook-diff-preview"
                >
                  {diffTokens.map((token, index) => (
                    <React.Fragment key={`${token.kind}-${index}`}>
                      {index > 0 ? ' ' : null}
                      {token.kind === 'remove' ? (
                        <del className="rounded-xs bg-destructive/15 px-0.5 text-destructive line-through decoration-destructive/75">
                          {token.text}
                        </del>
                      ) : token.kind === 'add' ? (
                        <ins className="rounded-xs bg-blue-500/15 px-0.5 text-blue-700 underline decoration-blue-500/75 underline-offset-2 dark:text-blue-300">
                          {token.text}
                        </ins>
                      ) : (
                        <span>{token.text}</span>
                      )}
                    </React.Fragment>
                  ))}
                </div>
              )}

              {selected && (
                <div className="flex flex-col gap-1.5">
                  <button
                    aria-expanded={showReasoning}
                    className="inline-flex w-fit items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                    data-playbook-reasoning-toggle={result.clauseId}
                    type="button"
                    onClick={() => setShowReasoning((open) => !open)}
                  >
                    {showReasoning ? (
                      <ChevronDownIcon className="size-3" />
                    ) : (
                      <ChevronRightIcon className="size-3" />
                    )}
                    {showReasoning ? 'Hide reasoning' : 'Show reasoning'}
                  </button>
                  {showReasoning && (
                    <div
                      className="rounded-md bg-muted/50 px-2.5 py-2 text-xs leading-relaxed text-muted-foreground"
                      data-slot="playbook-reasoning"
                    >
                      <p>
                        {selected.rationale ??
                          `Aligns ${result.title} with the ${selected.label} position.`}
                      </p>
                      {(selected.approvalRole || result.escalationRole) && (
                        <p className="mt-1 text-[11px] font-medium text-foreground/80">
                          {selected.approvalRole
                            ? `Approval: ${selected.approvalRole}`
                            : `Escalation: ${result.escalationRole}`}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {canApply && selected && (
                <div className="flex items-center justify-end gap-1.5 pt-0.5">
                  <Button
                    className="h-7 px-2.5 text-xs"
                    data-playbook-dismiss={result.clauseId}
                    disabled={disabled || applying}
                    size="sm"
                    type="button"
                    variant="ghost"
                    onClick={onDismiss}
                  >
                    Dismiss
                  </Button>
                  <Button
                    className="h-7 px-2.5 text-xs"
                    data-playbook-apply={result.clauseId}
                    disabled={disabled || applying}
                    size="sm"
                    type="button"
                    onClick={() => onApply(selected)}
                  >
                    {applying ? 'Applying…' : 'Apply'}
                  </Button>
                </div>
              )}
            </>
          )}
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
      {selected.rationale && (
        <p className="text-xs text-muted-foreground">{selected.rationale}</p>
      )}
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
  result: ClauseInsertionResult | ClauseProposalApplyResult | FallbackSwapResult
): string | null => {
  if (result.ok) return null;
  if (result.reason === 'stale-match') {
    return 'The clause changed since the review ran. Try again.';
  }
  if (result.reason === 'clause-locked') return 'This clause is locked.';
  if (result.reason === 'comment-refused') {
    return 'Could not attach the margin comment, so the proposed edit was rolled back.';
  }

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
  const pendingChangeKey = useEditorSelector(
    (innerEditor) => {
      const authored = innerEditor.plugin(AuthoredPlugin);
      if (!authored.installed) return '';

      return authored.read
        .changes()
        .items.map((item) => item.id)
        .join('\0');
    },
    { dependsOn: ['authored'] }
  );
  const pendingChangeIds = React.useMemo(
    () => new Set(pendingChangeKey ? pendingChangeKey.split('\0') : []),
    [pendingChangeKey]
  );

  const [tab, setTab] = React.useState<'library' | 'review'>('review');
  const [notice, setNotice] = React.useState<string | null>(null);
  const [activeClauseId, setActiveClauseId] = React.useState<string | null>(
    null
  );
  const [expandedIds, setExpandedIds] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [userToggledIds, setUserToggledIds] = React.useState<
    ReadonlySet<string>
  >(() => new Set());
  const [dismissedIds, setDismissedIds] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [applyingClauseId, setApplyingClauseId] = React.useState<string | null>(
    null
  );
  const [appliedByClause, setAppliedByClause] = React.useState<
    Readonly<Record<string, AppliedProposalRecord>>
  >({});
  const [compliantOpen, setCompliantOpen] = React.useState(false);

  const rulesById = React.useMemo(
    () => new Map(playbook.clauses.map((rule) => [rule.clauseId, rule])),
    [playbook]
  );

  const evaluatedEntries = React.useMemo(() => {
    if (!review) return [];

    return review.proposed.results
      .map((result, index) => {
        const rule = rulesById.get(result.clauseId);
        if (!rule) return null;

        const appliedRecord = appliedByClause[result.clauseId];
        const isApplied =
          appliedRecord !== undefined &&
          (pendingChangeIds.has(appliedRecord.changeId) ||
            result.status === 'preferred' ||
            result.status === 'fallback');

        return {
          applied: isApplied ? appliedRecord : undefined,
          result,
          rule,
          sectionBadge: extractSectionBadge(result, index),
          severity: classifySeverity(result),
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  }, [appliedByClause, pendingChangeIds, review, rulesById]);

  const dealbreakers = evaluatedEntries.filter(
    (entry) =>
      !entry.applied &&
      !dismissedIds.has(entry.result.clauseId) &&
      entry.severity === 'dealbreaker'
  );
  const negotiable = evaluatedEntries.filter(
    (entry) =>
      !entry.applied &&
      !dismissedIds.has(entry.result.clauseId) &&
      entry.severity === 'negotiable'
  );
  const appliedEntries = evaluatedEntries.filter((entry) =>
    Boolean(entry.applied)
  );
  const compliantEntries = evaluatedEntries.filter(
    (entry) => !entry.applied && entry.severity === 'compliant'
  );
  const proposalEntries = [...dealbreakers, ...negotiable, ...appliedEntries];
  const defaultExpandedId = proposalEntries[0]?.result.clauseId ?? null;

  const isCardExpanded = (clauseId: string) =>
    userToggledIds.has(clauseId)
      ? expandedIds.has(clauseId)
      : clauseId === activeClauseId || clauseId === defaultExpandedId;

  const toggleCardExpanded = (clauseId: string) => {
    const currentlyExpanded = isCardExpanded(clauseId);
    setUserToggledIds((prev) => new Set(prev).add(clauseId));
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (currentlyExpanded) next.delete(clauseId);
      else next.add(clauseId);
      return next;
    });
  };

  const focusClause = (
    clauseId: string,
    blockIds: readonly string[],
    occurrenceId?: string
  ) => {
    setActiveClauseId(clauseId);
    setDismissedIds((prev) => {
      if (!prev.has(clauseId)) return prev;
      const next = new Set(prev);
      next.delete(clauseId);
      return next;
    });
    setUserToggledIds((prev) => new Set(prev).add(clauseId));
    setExpandedIds((prev) => new Set(prev).add(clauseId));
    jumpToClauseBlock(editor, blockIds, occurrenceId);
  };

  const applyProposal = async (
    result: ClauseEvaluationResult,
    rule: PlaybookClauseRule,
    position: ClausePosition
  ) => {
    if (applyingClauseId) return;

    setApplyingClauseId(result.clauseId);
    setNotice(null);

    let applyResult: ClauseProposalApplyResult | null = null;

    if (result.status === 'missing') {
      applyResult = await applyClauseProposal(editor, {
        kind: 'insert',
        playbook,
        position,
        rule,
      });
    } else {
      const match = review?.matches.find(
        (candidate) =>
          candidate.clauseId === result.clauseId &&
          sameIds(candidate.blockIds, result.blockIds)
      );
      if (!match) {
        setNotice('The clause changed since the review ran. Try again.');
      } else {
        applyResult = await applyClauseProposal(editor, {
          kind: 'swap',
          match,
          playbook,
          position,
          rule,
          unlockLocked: match.locked,
        });
      }
    }

    setApplyingClauseId(null);

    if (!applyResult) return;
    if (!applyResult.ok) {
      setNotice(describeFailure(applyResult));
      return;
    }

    setAppliedByClause((prev) => ({
      ...prev,
      [result.clauseId]: {
        changeId: applyResult.changeId,
        clauseOccurrenceId: applyResult.clauseOccurrenceId,
        ...(applyResult.commentThreadId
          ? { commentThreadId: applyResult.commentThreadId }
          : {}),
        positionLabel: position.label,
      },
    }));
    setActiveClauseId(result.clauseId);
    jumpToClauseBlock(editor, result.blockIds, applyResult.clauseOccurrenceId);
  };

  const insertFromLibrary = (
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

  const viewComment = (
    threadId: string,
    blockIds: readonly string[],
    occurrenceId?: string
  ) => {
    jumpToClauseBlock(editor, blockIds, occurrenceId);
    const comments = editor.plugin(BaseCommentsPlugin);
    if (comments.installed) {
      comments.api.setActive([threadId]);
    }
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
            <div className="flex flex-col gap-3">
              <div
                className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums"
                data-slot="playbook-severity-summary"
              >
                <span className="inline-flex items-center gap-1.5 font-medium text-destructive">
                  <span className="size-1.5 rounded-full bg-destructive" />
                  {dealbreakers.length}{' '}
                  {dealbreakers.length === 1 ? 'dealbreaker' : 'dealbreakers'}
                </span>
                <span className="inline-flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400">
                  <span className="size-1.5 rounded-full bg-amber-500" />
                  {negotiable.length} negotiable
                </span>
                <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                  <span className="size-1.5 rounded-full bg-emerald-500" />
                  {compliantEntries.length + appliedEntries.length} on playbook
                </span>
              </div>

              <section
                aria-label="Summary of Edits"
                className="overflow-hidden rounded-lg border border-border bg-background"
                data-slot="playbook-summary-table"
              >
                <div className="border-b border-border/70 bg-muted/40 px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                  Summary of Edits
                </div>
                <div className="grid grid-cols-[8.5rem_1fr] gap-2 border-b border-border/60 px-2 py-1.5 text-[11px] font-medium text-muted-foreground">
                  <span>Section</span>
                  <span>What Changed</span>
                </div>
                <ul className="divide-y divide-border/50 text-xs">
                  {evaluatedEntries.map(
                    ({ applied, result, rule, sectionBadge }) => {
                      const summary = applied
                        ? `Applied · ${applied.positionLabel}`
                        : (describeClause(result, rule).detail ??
                          'Matches playbook');

                      return (
                        <li
                          key={result.clauseId}
                          className={cn(
                            'grid grid-cols-[8.5rem_1fr] items-start gap-2 px-2 py-1.5 transition-colors hover:bg-muted/30',
                            activeClauseId === result.clauseId &&
                              'bg-blue-500/5'
                          )}
                        >
                          <button
                            className="inline-flex w-fit max-w-full items-center gap-1 rounded-sm bg-blue-500/10 px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-blue-700 transition-colors hover:bg-blue-500/20 dark:text-blue-300"
                            data-playbook-section-pill={result.clauseId}
                            type="button"
                            onClick={() =>
                              focusClause(
                                result.clauseId,
                                result.blockIds,
                                applied?.clauseOccurrenceId
                              )
                            }
                          >
                            <span className="font-mono">{sectionBadge}</span>
                            <span className="truncate">{result.title}</span>
                          </button>
                          <span className="min-w-0 leading-snug text-muted-foreground">
                            {summary}
                          </span>
                        </li>
                      );
                    }
                  )}
                </ul>
              </section>

              {(dealbreakers.length > 0 || negotiable.length > 0) && (
                <section
                  aria-label="Items Worth Pushing Back On"
                  className="flex flex-col gap-2 rounded-lg border border-border bg-background p-2.5"
                  data-slot="playbook-pushback-section"
                >
                  <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                    Items Worth Pushing Back On
                  </div>
                  {dealbreakers.length > 0 && (
                    <div className="flex flex-col gap-1">
                      <span className="text-[11px] font-medium text-destructive">
                        Dealbreakers
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {dealbreakers.map(({ result, sectionBadge }) => (
                          <button
                            key={result.clauseId}
                            className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/20"
                            data-playbook-pushback-pill={result.clauseId}
                            type="button"
                            onClick={() =>
                              focusClause(result.clauseId, result.blockIds)
                            }
                          >
                            <span className="font-mono">{sectionBadge}</span>
                            <span className="truncate">{result.title}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {negotiable.length > 0 && (
                    <div className="flex flex-col gap-1">
                      <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        Negotiable
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {negotiable.map(({ result, sectionBadge }) => (
                          <button
                            key={result.clauseId}
                            className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 transition-colors hover:bg-amber-500/25 dark:text-amber-400"
                            data-playbook-pushback-pill={result.clauseId}
                            type="button"
                            onClick={() =>
                              focusClause(result.clauseId, result.blockIds)
                            }
                          >
                            <span className="font-mono">{sectionBadge}</span>
                            <span className="truncate">{result.title}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              )}

              {proposalEntries.length > 0 && (
                <ul
                  className="flex flex-col gap-2"
                  data-slot="playbook-proposal-list"
                >
                  {proposalEntries.map(
                    ({ applied, result, rule, sectionBadge }) => (
                      <ProposalCard
                        key={result.clauseId}
                        active={activeClauseId === result.clauseId}
                        applied={applied}
                        applying={applyingClauseId === result.clauseId}
                        disabled={readOnly}
                        expanded={isCardExpanded(result.clauseId)}
                        result={result}
                        rule={rule}
                        sectionBadge={sectionBadge}
                        onApply={(position) =>
                          void applyProposal(result, rule, position)
                        }
                        onDismiss={() =>
                          setDismissedIds((prev) =>
                            new Set(prev).add(result.clauseId)
                          )
                        }
                        onJump={() =>
                          focusClause(
                            result.clauseId,
                            result.blockIds,
                            applied?.clauseOccurrenceId
                          )
                        }
                        onToggleExpand={() =>
                          toggleCardExpanded(result.clauseId)
                        }
                        onViewComment={(threadId) =>
                          viewComment(
                            threadId,
                            result.blockIds,
                            applied?.clauseOccurrenceId
                          )
                        }
                      />
                    )
                  )}
                </ul>
              )}

              {dismissedIds.size > 0 && (
                <div className="flex items-center justify-between rounded-md bg-muted/50 px-2.5 py-1.5 text-xs text-muted-foreground">
                  <span>
                    {dismissedIds.size}{' '}
                    {dismissedIds.size === 1
                      ? 'proposal dismissed'
                      : 'proposals dismissed'}
                  </span>
                  <button
                    className="font-medium text-foreground underline-offset-2 hover:underline"
                    type="button"
                    onClick={() => setDismissedIds(new Set())}
                  >
                    Restore
                  </button>
                </div>
              )}

              {compliantEntries.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <button
                    aria-expanded={compliantOpen}
                    className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                    type="button"
                    onClick={() => setCompliantOpen((open) => !open)}
                  >
                    {compliantOpen ? (
                      <ChevronDownIcon className="size-3.5" />
                    ) : (
                      <ChevronRightIcon className="size-3.5" />
                    )}
                    On playbook ({compliantEntries.length})
                  </button>
                  {compliantOpen && (
                    <ul className="flex flex-col gap-1.5">
                      {compliantEntries.map(({ result, sectionBadge }) => (
                        <li
                          key={result.clauseId}
                          className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-background px-2.5 py-1.5 text-xs"
                          data-clause-review={result.clauseId}
                          data-status={result.status}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {sectionBadge}
                            </span>
                            <span className="truncate font-medium">
                              {result.title}
                            </span>
                          </span>
                          <div className="flex shrink-0 items-center gap-1">
                            <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                              On playbook
                            </span>
                            {result.blockIds.length > 0 && (
                              <Button
                                aria-label={`Jump to ${sectionBadge} ${result.title}`}
                                className="size-6 p-0 text-muted-foreground hover:text-foreground"
                                size="sm"
                                type="button"
                                variant="ghost"
                                onClick={() =>
                                  jumpToClauseBlock(editor, result.blockIds)
                                }
                              >
                                <MapPinIcon className="size-3" />
                              </Button>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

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
                  insertFromLibrary(rule, position, {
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
