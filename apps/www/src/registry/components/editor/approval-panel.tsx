'use client';

import {
  BookOpenCheckIcon,
  CalendarIcon,
  CheckCheckIcon,
  CheckIcon,
  LockIcon,
  LockOpenIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { BaseLockPlugin } from 'platejs/lock';
import { useEditorSelector, useModelEditor } from 'platejs/react';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
} from '@/registry/components/editor/approval-engine';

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
          const entry = tx.nodes.get([index]);
          if (!entry) continue;
          const key = tx.key(entry[0]);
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
          `${activeActor.printedName} is not in CODEOWNERS (${ev.owners.join(', ')}) for "${ev.section.title}".`
        );
        return;
      }

      const editors = new Set<string>([
        ...ev.section.pendingProposers,
        ...(state.sectionEditors[ev.section.sectionId] ?? []),
      ]);
      if (editors.has(activeActor.actor)) {
        setFeedback(
          `Separation of Duties: ${activeActor.printedName} authored or edited "${ev.section.title}" and cannot self-approve.`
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
          `Approved "${ev.section.title}" (${meaning}) and auto-locked ${ev.section.blockIndices.length} block(s).`
        );
      } else {
        setFeedback(
          `Recorded ${meaning} by ${activeActor.printedName} for "${ev.section.title}".`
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
        setFeedback(
          `Only CODEOWNERS (${ev.owners.join(', ')}) can unlock "${ev.section.title}".`
        );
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
          `Unlocked "${ev.section.title}". Any edit will invalidate its approval hash immediately.`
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
          setFeedback(
            `Only CODEOWNERS (${ev.owners.join(', ')}) can verify "${ev.section.title}".`
          );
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

  return (
    <aside
      className={
        className ??
        'flex w-full flex-col gap-3 rounded-lg border bg-card p-3 text-card-foreground lg:w-[370px] lg:shrink-0'
      }
      data-slot="approval-governance-panel"
    >
      <div className="flex items-center justify-between gap-2 border-b pb-2">
        <div className="flex items-center gap-2">
          {report?.specGate.ready ? (
            <CheckCheckIcon className="size-4 text-emerald-600" />
          ) : (
            <TriangleAlertIcon className="size-4 text-amber-600" />
          )}
          <span className="text-sm font-semibold">Governance & Approvals</span>
        </div>
        <Badge
          variant={report?.specGate.ready ? 'default' : 'secondary'}
          data-slot="spec-gate-badge"
        >
          {report?.specGate.ready ? 'Spec Gate: Ready' : 'Spec Gate: Blocked'}
        </Badge>
      </div>

      {report ? (
        <div className="flex flex-wrap items-center justify-between gap-1 rounded-md bg-muted/50 px-2.5 py-1.5 text-xs">
          <span className="font-mono text-muted-foreground">
            doc:{formatShortHash(report.docContentSha256)}
          </span>
          {onExecuteSpec ? (
            <Button
              size="sm"
              variant={report.specGate.ready ? 'default' : 'outline'}
              className="h-6 px-2 text-xs"
              data-slot="run-spec-gate-button"
              disabled={isEvaluating}
              onClick={() => onExecuteSpec(report)}
            >
              Run Spec Gate
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-muted-foreground">Meaning:</span>
        {(['approved', 'reviewed'] as const).map((opt) => (
          <Button
            key={opt}
            size="sm"
            variant={meaning === opt ? 'default' : 'outline'}
            className="h-6 px-2 text-xs capitalize"
            onClick={() => setMeaning(opt)}
          >
            {opt}
          </Button>
        ))}
        <span className="ml-1 text-muted-foreground">Verify TTL:</span>
        <select
          aria-label="Verification expiry"
          className="h-6 rounded border bg-background px-1.5 text-xs"
          value={verifyTtlMs === null ? 'none' : String(verifyTtlMs)}
          onChange={(e) => {
            const val = e.target.value;
            setVerifyTtlMs(val === 'none' ? null : Number(val));
          }}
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

      {feedback ? (
        <div
          className="rounded-md border bg-muted/40 px-2.5 py-1.5 text-xs"
          data-slot="approval-feedback"
          role="status"
        >
          {feedback}
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        {(report?.sections ?? []).map((ev) => {
          const isApproved = ev.status === 'approved';
          const isStale = ev.status === 'stale';
          const isUnowned = ev.status === 'unowned';

          return (
            <div
              key={ev.section.sectionId}
              className="flex flex-col gap-1.5 rounded-md border p-2.5 text-xs"
              data-section-id={ev.section.sectionId}
              data-section-status={ev.status}
              data-slot="approval-section-card"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate font-medium">{ev.section.title}</div>
                  <div className="font-mono text-[11px] text-muted-foreground">
                    {ev.section.sectionPath} ·{' '}
                    {formatShortHash(ev.contentSha256)}
                  </div>
                </div>
                <Badge
                  variant={
                    isApproved
                      ? 'default'
                      : isStale
                        ? 'destructive'
                        : 'secondary'
                  }
                  className="shrink-0 text-[11px]"
                >
                  {isApproved ? (
                    <span className="flex items-center gap-1">
                      <CheckIcon className="size-3" />
                      {ev.section.allLocked ? 'Approved & Locked' : 'Approved'}
                    </span>
                  ) : isStale ? (
                    <span className="flex items-center gap-1">
                      <TriangleAlertIcon className="size-3" />
                      Stale
                    </span>
                  ) : isUnowned ? (
                    'Unowned'
                  ) : (
                    `Pending (${ev.activeApprovers.length}/${ev.quorum})`
                  )}
                </Badge>
              </div>

              {ev.owners.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                  <span>Owners:</span>
                  {ev.owners.map((owner) => {
                    const signed = !ev.missingOwners.includes(owner);
                    return (
                      <span
                        key={owner}
                        className={
                          signed
                            ? 'rounded bg-emerald-500/15 px-1 text-emerald-700 dark:text-emerald-300'
                            : 'rounded bg-muted px-1'
                        }
                      >
                        {owner}
                      </span>
                    );
                  })}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span
                  className="inline-flex items-center gap-1 rounded bg-muted/60 px-1.5 py-0.5"
                  data-slot="verification-badge"
                  data-verification-status={ev.verification.status}
                >
                  {ev.verification.status === 'verified' ? (
                    <CheckCheckIcon className="size-3 text-emerald-600" />
                  ) : (
                    <CalendarIcon className="size-3 text-muted-foreground" />
                  )}
                  <span>
                    {ev.verification.status === 'unverified'
                      ? 'Unverified'
                      : ev.verification.status === 'expired'
                        ? 'Verified: Expired'
                        : ev.verification.status === 'stale'
                          ? 'Verified: Stale'
                          : `Verified (${formatRemainingDays(ev.verification.remainingMs)})`}
                  </span>
                </span>
                {ev.section.allLocked ? (
                  <span className="inline-flex items-center gap-1 rounded bg-muted/60 px-1.5 py-0.5 text-muted-foreground">
                    <LockIcon className="size-3" />
                    Locked
                  </span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {ev.owners.length > 0 ? (
                  <Button
                    size="sm"
                    variant="default"
                    className="h-6 px-2 text-xs"
                    data-slot="approve-section-button"
                    onClick={() => handleSignOff(ev)}
                  >
                    Sign off
                  </Button>
                ) : null}
                {ev.section.lockedBlockCount > 0 ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-6 px-2 text-xs"
                    data-slot="unlock-section-button"
                    onClick={() => handleUnlockSection(ev)}
                  >
                    <LockOpenIcon className="mr-1 size-3" />
                    Unlock
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-xs"
                  data-slot="verify-section-button"
                  onClick={() => handleVerifySection(ev)}
                >
                  Verify
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex flex-col gap-1.5 border-t pt-2 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1 font-medium">
            <BookOpenCheckIcon className="size-3.5" />
            Read Confirmations
          </span>
          <Button
            size="sm"
            variant={currentActorConfirmed ? 'secondary' : 'outline'}
            className="h-6 px-2 text-xs"
            data-slot="read-confirm-button"
            onClick={handleReadConfirm}
          >
            {currentActorConfirmed ? 'Confirmed' : 'Read & Understood'}
          </Button>
        </div>
        {report ? (
          <div className="text-[11px] text-muted-foreground">
            Confirmed:{' '}
            {report.readConfirmations.confirmedReaders.length > 0
              ? report.readConfirmations.confirmedReaders.join(', ')
              : 'none'}
            {report.readConfirmations.pendingReaders.length > 0
              ? ` · Pending: ${report.readConfirmations.pendingReaders.join(', ')}`
              : ''}
            {report.readConfirmations.staleReaders.length > 0
              ? ` · Stale: ${report.readConfirmations.staleReaders.join(', ')}`
              : ''}
          </div>
        ) : null}
      </div>

      {report && !report.specGate.ready ? (
        <div className="flex flex-col gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-[11px]">
          <span className="font-medium text-amber-700 dark:text-amber-300">
            Blocking reasons ({report.specGate.blockingReasons.length})
          </span>
          <ul className="list-disc pl-4 text-muted-foreground">
            {report.specGate.blockingReasons.slice(0, 4).map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </aside>
  );
}
