'use client';

import { cn } from 'cn';
import {
  BookOpenCheckIcon,
  CheckCheckIcon,
  FileTextIcon,
  LockIcon,
  LockOpenIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import {
  APPROVAL_HASH_VERSION,
  type ApprovalDocumentInput,
  type ApprovalSignatureMeaning,
  type CodeownerRule,
  type DocumentGovernanceReport,
  type ReadConfirmationRecord,
  type SectionApprovalRecord,
  type SectionGovernanceEvaluation,
  type SectionVerificationRecord,
  actorMatchesOwners,
  evaluateDocumentGovernance,
} from 'platejs/approvals';
import { BaseLockPlugin } from 'platejs/lock';
import { useEditorSelector, useModelEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

export type ApprovalActorIdentity = Readonly<{
  actor: string;
  isAgent?: boolean;
  principals?: readonly string[];
  printedName: string;
}>;

export type ApprovalGovernanceState = Readonly<{
  approvals: readonly SectionApprovalRecord[];
  dismissedApprovalIds: readonly string[];
  readConfirmations: readonly ReadConfirmationRecord[];
  sectionEditors: Readonly<Record<string, readonly string[]>>;
  verifications: readonly SectionVerificationRecord[];
}>;

export type ApprovalGovernancePanelProps = Readonly<{
  activeActor: ApprovalActorIdentity;
  autoLockOnApprove?: boolean;
  className?: string;
  dismissOnUnlock?: boolean;
  nowMs?: number;
  onExecuteSpec?: (report: DocumentGovernanceReport) => void;
  onStateChange: (next: ApprovalGovernanceState) => void;
  requireAllSectionsOwned?: boolean;
  requireFreshVerification?: boolean;
  requiredReaders?: readonly string[];
  rules: string | readonly CodeownerRule[];
  state: ApprovalGovernanceState;
}>;

const EMPTY_READERS: readonly string[] = [];

const DEFAULT_VERIFY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const VERIFY_TTL_OPTIONS: ReadonlyArray<
  Readonly<{ label: string; ttlMs: number | null }>
> = [
  { label: '30d', ttlMs: DEFAULT_VERIFY_TTL_MS },
  { label: '90d', ttlMs: 90 * 24 * 60 * 60 * 1000 },
  { label: '180d', ttlMs: 180 * 24 * 60 * 60 * 1000 },
  { label: 'No expiry', ttlMs: null },
];

const SECTION_PILLS: Readonly<
  Record<
    SectionGovernanceEvaluation['status'],
    Readonly<{ className: string; label: string }>
  >
> = {
  approved: {
    className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    label: 'Approved',
  },
  pending: {
    className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
    label: 'Needs sign-off',
  },
  stale: {
    className: 'bg-red-500/15 text-red-700 dark:text-red-300',
    label: 'Changed since approval',
  },
  unowned: {
    className: 'bg-muted text-muted-foreground',
    label: 'No owner',
  },
};

function formatShortHash(hash: string): string {
  return hash.slice(0, 10);
}

function formatRemainingDays(ms: number | null): string {
  if (ms === null) return 'No expiry';
  if (ms <= 0) return 'Expired';
  const days = Math.ceil(ms / (24 * 60 * 60 * 1000));

  return `${days}d left`;
}

let approvalIdSeq = 0;

function makeApprovalId(sectionId: string, actor: string, at: number): string {
  approvalIdSeq += 1;

  return `appr:${sectionId}:${actor}:${at}:${approvalIdSeq}`;
}

export function ApprovalGovernancePanel({
  activeActor,
  autoLockOnApprove = true,
  className,
  dismissOnUnlock = false,
  nowMs,
  onExecuteSpec,
  onStateChange,
  requireAllSectionsOwned = false,
  requireFreshVerification = false,
  requiredReaders = EMPTY_READERS,
  rules,
  state,
}: ApprovalGovernancePanelProps) {
  const editor = useModelEditor();
  const [meaning, setMeaning] =
    React.useState<ApprovalSignatureMeaning>('approved');
  const [verifyTtlMs, setVerifyTtlMs] = React.useState<number | null>(
    DEFAULT_VERIFY_TTL_MS
  );
  const [feedback, setFeedback] = React.useState<string | null>(null);
  const [reportState, setReportState] = React.useState<{
    report: DocumentGovernanceReport | null;
    token: object | null;
  }>({ report: null, token: null });
  const evalSeqRef = React.useRef(0);

  const documentValue = useEditorSelector((inner) => inner.read.value(), {
    dependsOn: 'document',
  });

  const resolveActorPrincipals = React.useCallback(
    (actor: string) =>
      actor === activeActor.actor ? (activeActor.principals ?? []) : [],
    [activeActor]
  );

  const evalInputToken = React.useMemo(
    () => ({
      documentValue,
      nowMs,
      requireAllSectionsOwned,
      requireFreshVerification,
      requiredReaders,
      resolveActorPrincipals,
      rules,
      state,
    }),
    [
      documentValue,
      nowMs,
      requireAllSectionsOwned,
      requireFreshVerification,
      requiredReaders,
      resolveActorPrincipals,
      rules,
      state,
    ]
  );

  const { report } = reportState;
  const isEvaluating = reportState.token !== evalInputToken;

  React.useEffect(() => {
    const seq = evalSeqRef.current + 1;
    evalSeqRef.current = seq;
    const token = evalInputToken;

    const docInput: ApprovalDocumentInput = {
      children: documentValue.children,
      ...(documentValue.records ? { records: documentValue.records } : {}),
      ...(documentValue.roots ? { roots: documentValue.roots } : {}),
    };

    void evaluateDocumentGovernance({
      approvals: state.approvals,
      dismissedApprovalIds: state.dismissedApprovalIds,
      document: docInput,
      nowMs: nowMs ?? Date.now(),
      readConfirmations: state.readConfirmations,
      requireAllSectionsOwned,
      requireFreshVerification,
      requiredReaders,
      resolveActorPrincipals,
      rules,
      sectionEditors: state.sectionEditors,
      verifications: state.verifications,
    })
      .then((nextReport) => {
        if (evalSeqRef.current === seq) {
          setReportState({ report: nextReport, token });
        }
      })
      .catch(() => {
        if (evalSeqRef.current === seq) {
          setReportState((prev) => ({ report: prev.report, token }));
        }
      });
  }, [
    documentValue,
    evalInputToken,
    nowMs,
    requireAllSectionsOwned,
    requireFreshVerification,
    requiredReaders,
    resolveActorPrincipals,
    rules,
    state,
  ]);

  const lockSectionBlocks = React.useCallback(
    (
      blockIds: readonly string[],
      fallbackIndices: readonly number[],
      lock: boolean
    ) => {
      const lockPlugin = editor.plugin(BaseLockPlugin);
      if (
        !lockPlugin.installed ||
        (blockIds.length === 0 && fallbackIndices.length === 0)
      ) {
        return;
      }

      const idSet = new Set(blockIds);

      editor.update((tx) => {
        const lockUpdate = tx.plugin(BaseLockPlugin);
        const liveChildren = editor.read.value().children;
        const targetIndices: number[] = [];

        if (idSet.size > 0) {
          for (let i = 0; i < liveChildren.length; i += 1) {
            const blk = liveChildren[i] as Record<string, unknown> | undefined;
            if (blk && typeof blk.id === 'string' && idSet.has(blk.id)) {
              targetIndices.push(i);
            }
          }
        } else {
          targetIndices.push(...fallbackIndices);
        }

        for (const index of targetIndices) {
          const key = tx.key([index]);
          if (!key) continue;
          if (lock) {
            lockUpdate.lock({ at: key });
          } else {
            lockUpdate.unlock({ at: key });
          }
        }
      });
    },
    [editor]
  );

  const handleSignOff = React.useCallback(
    (ev: SectionGovernanceEvaluation) => {
      if (!report || isEvaluating) return;
      if (activeActor.isAgent) {
        setFeedback('Agents cannot sign off approvals.');
        return;
      }

      const matched = actorMatchesOwners(
        activeActor.actor,
        ev.owners,
        resolveActorPrincipals
      );
      if (matched.length === 0) {
        setFeedback(
          `${activeActor.printedName} is not an owner of "${ev.section.title}".`
        );
        return;
      }

      const editors = new Set<string>([
        ...ev.section.pendingProposers,
        ...(state.sectionEditors[ev.section.sectionId] ?? []),
      ]);
      if (editors.has(activeActor.actor)) {
        setFeedback(
          `${activeActor.printedName} edited "${ev.section.title}", so someone else has to sign off.`
        );
        return;
      }

      if (ev.section.hasPendingAuthoredChanges) {
        setFeedback(
          `Resolve pending suggestions in "${ev.section.title}" before signing off.`
        );
        return;
      }

      const timestamp = nowMs ?? Date.now();
      const newRecord: SectionApprovalRecord = {
        approvalId: makeApprovalId(
          ev.section.sectionId,
          activeActor.actor,
          timestamp
        ),
        approver: activeActor.actor,
        ...(activeActor.principals
          ? { approverPrincipals: activeActor.principals }
          : {}),
        codeownersSha256: report.codeownersSha256,
        contentSha256: ev.contentSha256,
        hashVersion: APPROVAL_HASH_VERSION,
        matchedPattern: ev.matchedPattern,
        meaning,
        printedName: activeActor.printedName,
        reauthenticatedAt: timestamp,
        sectionId: ev.section.sectionId,
        sectionPath: ev.section.sectionPath,
        signedAt: timestamp,
        status: 'active',
      };

      const fillsNewSlot = matched.some((owner) =>
        ev.missingOwners.includes(owner)
      );
      const willMeetQuorum =
        meaning === 'approved' &&
        !ev.activeApprovers.includes(activeActor.actor) &&
        fillsNewSlot &&
        ev.remainingQuorum <= 1;

      const nextApprovals = [...state.approvals, newRecord];
      const nextSectionEditors = willMeetQuorum
        ? Object.fromEntries(
            Object.entries(state.sectionEditors).filter(
              ([id]) => id !== ev.section.sectionId
            )
          )
        : state.sectionEditors;
      onStateChange({
        ...state,
        approvals: nextApprovals,
        sectionEditors: nextSectionEditors,
      });

      if (autoLockOnApprove && willMeetQuorum) {
        lockSectionBlocks(ev.section.blockIds, ev.section.blockIndices, true);
        setFeedback(
          `${activeActor.printedName} signed off "${ev.section.title}" and locked it.`
        );
      } else {
        setFeedback(
          `${activeActor.printedName} marked "${ev.section.title}" as ${meaning}.`
        );
      }
    },
    [
      activeActor,
      autoLockOnApprove,
      isEvaluating,
      lockSectionBlocks,
      meaning,
      nowMs,
      onStateChange,
      report,
      resolveActorPrincipals,
      state,
    ]
  );

  const handleUnlockSection = React.useCallback(
    (ev: SectionGovernanceEvaluation) => {
      if (isEvaluating) return;
      if (activeActor.isAgent) {
        setFeedback('Agents cannot unlock approved sections.');
        return;
      }
      const matched = actorMatchesOwners(
        activeActor.actor,
        ev.owners,
        resolveActorPrincipals
      );
      if (ev.owners.length > 0 && matched.length === 0) {
        setFeedback(`Only an owner of "${ev.section.title}" can unlock it.`);
        return;
      }

      lockSectionBlocks(ev.section.blockIds, ev.section.blockIndices, false);

      if (dismissOnUnlock && ev.activeApprovals.length > 0) {
        const dismissedIds = new Set(state.dismissedApprovalIds);
        for (const appr of ev.activeApprovals) {
          dismissedIds.add(appr.approvalId);
        }
        onStateChange({
          ...state,
          dismissedApprovalIds: [...dismissedIds],
        });
        setFeedback(
          `Unlocked "${ev.section.title}" and dismissed ${ev.activeApprovals.length} active approval(s).`
        );
      } else {
        setFeedback(
          `Unlocked "${ev.section.title}". Any edit now needs a new sign-off.`
        );
      }
    },
    [
      activeActor,
      dismissOnUnlock,
      isEvaluating,
      lockSectionBlocks,
      onStateChange,
      resolveActorPrincipals,
      state,
    ]
  );

  const handleVerifySection = React.useCallback(
    (ev: SectionGovernanceEvaluation) => {
      if (!report || isEvaluating) return;
      if (activeActor.isAgent) {
        setFeedback('Agents cannot verify sections.');
        return;
      }
      if (ev.owners.length > 0) {
        const matched = actorMatchesOwners(
          activeActor.actor,
          ev.owners,
          resolveActorPrincipals
        );
        if (matched.length === 0) {
          setFeedback(`Only an owner of "${ev.section.title}" can verify it.`);
          return;
        }
      }

      const timestamp = nowMs ?? Date.now();
      const record: SectionVerificationRecord = {
        codeownersSha256: report.codeownersSha256,
        contentSha256: ev.contentSha256,
        expiresAtMs: verifyTtlMs === null ? null : timestamp + verifyTtlMs,
        hashVersion: APPROVAL_HASH_VERSION,
        invalidateOnEdit: true,
        sectionId: ev.section.sectionId,
        sectionPath: ev.section.sectionPath,
        verifiedAt: timestamp,
        verifier: activeActor.actor,
      };

      onStateChange({
        ...state,
        verifications: [...state.verifications, record],
      });
      setFeedback(
        `Verified "${ev.section.title}" (${verifyTtlMs === null ? 'no expiry' : formatRemainingDays(verifyTtlMs)}).`
      );
    },
    [
      activeActor,
      isEvaluating,
      nowMs,
      onStateChange,
      report,
      resolveActorPrincipals,
      state,
      verifyTtlMs,
    ]
  );

  const handleReadConfirm = React.useCallback(() => {
    if (!report || isEvaluating) return;
    if (activeActor.isAgent) {
      setFeedback('Agents cannot submit human read confirmations.');
      return;
    }
    const timestamp = nowMs ?? Date.now();
    const record: ReadConfirmationRecord = {
      confirmedAt: timestamp,
      docContentSha256: report.docContentSha256,
      hashVersion: APPROVAL_HASH_VERSION,
      printedName: activeActor.printedName,
      reader: activeActor.actor,
      statement: 'Read and Understood',
    };

    onStateChange({
      ...state,
      readConfirmations: [...state.readConfirmations, record],
    });
    setFeedback(
      `${activeActor.printedName} confirmed "Read and Understood" on revision ${formatShortHash(report.docContentSha256)}.`
    );
  }, [activeActor, isEvaluating, nowMs, onStateChange, report, state]);

  const currentActorConfirmed =
    report?.readConfirmations.confirmedReaders.includes(activeActor.actor) ??
    false;
  const ready = report?.specGate.ready ?? false;
  const ownedSections = (report?.sections ?? []).filter(
    (ev) => ev.status !== 'unowned'
  );

  return (
    <aside
      className={
        className ??
        'flex w-full flex-col gap-3 rounded-xl border bg-card p-3 text-card-foreground lg:w-[280px] lg:shrink-0 lg:self-start'
      }
      data-slot="approval-governance-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold">Approvals</span>
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
            ready
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
          )}
          data-slot="spec-gate-badge"
          data-state={ready ? 'ready' : 'blocked'}
        >
          {ready ? (
            <CheckCheckIcon className="size-3" />
          ) : (
            <TriangleAlertIcon className="size-3" />
          )}
          {ready ? 'Ready to ship' : 'Needs sign-off'}
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        {ownedSections.map((ev) => {
          const pill = SECTION_PILLS[ev.status];
          const showUnlock = ev.section.lockedBlockCount > 0;

          return (
            <div
              className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs"
              data-section-id={ev.section.sectionId}
              data-section-status={ev.status}
              data-slot="approval-section-card"
              key={ev.section.sectionId}
            >
              <div className="flex min-w-0 flex-col gap-1">
                <span className="truncate text-sm font-medium">
                  {ev.section.title}
                </span>
                <span
                  className={cn(
                    'inline-flex w-fit items-center gap-1 rounded-full px-1.5 py-px text-[11px] font-medium',
                    pill.className
                  )}
                >
                  {ev.section.allLocked ? (
                    <LockIcon className="size-3" />
                  ) : null}
                  {pill.label}
                </span>
              </div>
              {showUnlock ? (
                <Button
                  className="shrink-0"
                  data-slot="unlock-section-button"
                  onClick={() => handleUnlockSection(ev)}
                  size="xs"
                  variant="ghost"
                >
                  <LockOpenIcon />
                  Unlock
                </Button>
              ) : ev.status === 'approved' ? null : (
                <Button
                  className="shrink-0"
                  data-slot="approve-section-button"
                  onClick={() => handleSignOff(ev)}
                  size="xs"
                  variant="outline"
                >
                  Sign off
                </Button>
              )}
            </div>
          );
        })}
      </div>

      {feedback ? (
        <p
          className="text-xs text-muted-foreground"
          data-slot="approval-feedback"
          role="status"
        >
          {feedback}
        </p>
      ) : null}

      <div className="flex items-center justify-between gap-2 border-t pt-2.5">
        <Popover>
          <PopoverTrigger asChild>
            <Button
              className="text-muted-foreground"
              data-slot="approval-audit-trigger"
              size="xs"
              variant="ghost"
            >
              <FileTextIcon />
              Audit details
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="flex w-80 flex-col gap-3 text-xs"
            data-slot="approval-audit-details"
          >
            {report ? (
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">Revision</span>
                <span className="font-mono text-muted-foreground">
                  {formatShortHash(report.docContentSha256)}
                </span>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted-foreground">Sign as</span>
              {(['approved', 'reviewed'] as const).map((opt) => (
                <Button
                  className="capitalize"
                  key={opt}
                  onClick={() => setMeaning(opt)}
                  size="xs"
                  variant={meaning === opt ? 'secondary' : 'ghost'}
                >
                  {opt}
                </Button>
              ))}
              <span className="ml-auto text-muted-foreground">Verify for</span>
              <select
                aria-label="Verification expiry"
                className="h-6 rounded border bg-background px-1.5 text-xs"
                onChange={(e) => {
                  const val = e.target.value;
                  setVerifyTtlMs(val === 'none' ? null : Number(val));
                }}
                value={verifyTtlMs === null ? 'none' : String(verifyTtlMs)}
              >
                {VERIFY_TTL_OPTIONS.map((opt) => (
                  <option
                    key={opt.label}
                    value={opt.ttlMs === null ? 'none' : String(opt.ttlMs)}
                  >
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-2 border-t pt-2">
              {(report?.sections ?? []).map((ev) => (
                <div
                  className="flex items-start justify-between gap-2"
                  key={ev.section.sectionId}
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate font-medium">
                      {ev.section.title}
                    </span>
                    <span className="flex min-w-0 items-center gap-1 font-mono text-[11px] text-muted-foreground">
                      <MiddleTruncate>{ev.section.sectionPath}</MiddleTruncate>
                      <span className="shrink-0">
                        · {formatShortHash(ev.contentSha256)}
                      </span>
                    </span>
                    {ev.owners.length > 0 ? (
                      <span className="text-[11px] text-muted-foreground">
                        Owners: {ev.owners.join(', ')}
                      </span>
                    ) : null}
                    <span
                      className="text-[11px] text-muted-foreground"
                      data-slot="verification-badge"
                      data-verification-status={ev.verification.status}
                    >
                      {ev.verification.status === 'unverified'
                        ? 'Not verified'
                        : ev.verification.status === 'expired'
                          ? 'Verification expired'
                          : ev.verification.status === 'stale'
                            ? 'Changed since verification'
                            : `Verified, ${formatRemainingDays(ev.verification.remainingMs)}`}
                    </span>
                  </div>
                  <Button
                    className="shrink-0"
                    data-slot="verify-section-button"
                    onClick={() => handleVerifySection(ev)}
                    size="xs"
                    variant="outline"
                  >
                    Verify
                  </Button>
                </div>
              ))}
            </div>

            {requiredReaders.length > 0 && report ? (
              <div className="flex items-center justify-between gap-2 border-t pt-2">
                <span className="text-muted-foreground">
                  Read by{' '}
                  {report.readConfirmations.confirmedReaders.length > 0
                    ? report.readConfirmations.confirmedReaders.join(', ')
                    : 'nobody yet'}
                </span>
                <Button
                  data-slot="read-confirm-button"
                  onClick={handleReadConfirm}
                  size="xs"
                  variant={currentActorConfirmed ? 'secondary' : 'outline'}
                >
                  <BookOpenCheckIcon />
                  {currentActorConfirmed ? 'Confirmed' : 'I read this'}
                </Button>
              </div>
            ) : null}

            {report && !report.specGate.ready ? (
              <ul className="flex list-disc flex-col gap-0.5 border-t pt-2 pl-4 text-muted-foreground">
                {report.specGate.blockingReasons.slice(0, 4).map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            ) : null}
          </PopoverContent>
        </Popover>

        {onExecuteSpec && report ? (
          <Button
            data-slot="run-spec-gate-button"
            disabled={isEvaluating}
            onClick={() => onExecuteSpec(report)}
            size="xs"
            variant={ready ? 'default' : 'outline'}
          >
            <PlateAiIcon />
            Hand off to agent
          </Button>
        ) : null}
      </div>
    </aside>
  );
}
