'use client';

import { cn } from 'cn';
import {
  BookOpenCheckIcon,
  CheckCheckIcon,
  FileTextIcon,
  LockIcon,
  LockOpenIcon,
  ShieldCheckIcon,
  ShieldIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { hasPlugin, type NodeKey, span, valueOf } from 'platejs';
import { AuthoredPlugin, authoredChanges } from 'platejs/authored';
import { getEditableElement, resolveDOMNode } from 'platejs/dom';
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
} from 'platejs/labs/approvals';
import { LockPlugin, lockNodes, unlockNodes } from 'platejs/lock';
import { useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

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

export type ApprovalGovernanceLabels = Readonly<{
  executeLabel?: string;
  executedLabel?: string;
  readyLabel?: string;
}>;

export type ApprovalGovernancePanelProps = Readonly<{
  activeActor: ApprovalActorIdentity;
  autoLockOnApprove?: boolean;
  className?: string;
  dismissOnUnlock?: boolean;
  handoffMessage?: string | null;
  handoffState?: 'blocked' | 'cleared' | null;
  labels?: ApprovalGovernanceLabels;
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

const svgIcon = (color: string, body: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='${color}' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'>${body}</svg>`
  )}")`;

/** Inline style for the element that carries `APPROVAL_SECTION_FRAME_CLASS`. */
export const APPROVAL_SECTION_FRAME_STYLE = {
  '--approval-icon-approved': svgIcon(
    '#059669',
    "<rect width='18' height='11' x='3' y='11' rx='2'/><path d='M7 11V7a5 5 0 0 1 10 0v4'/>"
  ),
  '--approval-icon-pending': svgIcon(
    '#d97706',
    "<path d='M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z'/>"
  ),
  '--approval-icon-stale': svgIcon(
    '#dc2626',
    "<path d='m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3'/><path d='M12 9v4'/><path d='M12 17h.01'/>"
  ),
} as React.CSSProperties;

/**
 * Put on an ancestor of the editable (e.g. `EditorContainer`) to frame each
 * governed section as one band: a status-colored start rule and tint behind
 * heading and body, plus a status badge after the heading text. The panel
 * stamps the `data-approval-*` attributes these selectors read.
 */
export const APPROVAL_SECTION_FRAME_CLASS = [
  '[&_[data-approval-status]]:relative',
  "[&_[data-approval-status]]:before:content-['']",
  '[&_[data-approval-status]]:before:pointer-events-none',
  '[&_[data-approval-status]]:before:absolute',
  '[&_[data-approval-status]]:before:-z-10',
  '[&_[data-approval-status]]:before:inset-y-0',
  '[&_[data-approval-status]]:before:start-[calc(-1*(0.875rem+var(--editor-indent-start,0px)))]',
  '[&_[data-approval-status]]:before:-end-3',
  '[&_[data-approval-status]]:before:border-s-2',
  '[&_[data-approval-status][data-approval-edge=first]]:before:-top-2',
  '[&_[data-approval-status][data-approval-edge=first]]:before:-bottom-1',
  '[&_[data-approval-status][data-approval-edge=first]]:before:rounded-se-lg',
  '[&_[data-approval-status][data-approval-edge=last]]:before:-bottom-2',
  '[&_[data-approval-status][data-approval-edge=last]]:before:rounded-ee-lg',
  '[&_[data-approval-status][data-approval-edge=only]]:before:-top-2',
  '[&_[data-approval-status][data-approval-edge=only]]:before:-bottom-2',
  '[&_[data-approval-status][data-approval-edge=only]]:before:rounded-e-lg',
  '[&_[data-approval-status=pending]]:before:border-amber-500',
  '[&_[data-approval-status=pending]]:before:bg-[color-mix(in_oklab,var(--color-amber-500)_7%,var(--background))]',
  '[&_[data-approval-status=approved]]:before:border-emerald-500',
  '[&_[data-approval-status=approved]]:before:bg-[color-mix(in_oklab,var(--color-emerald-500)_7%,var(--background))]',
  '[&_[data-approval-status=stale]]:before:border-red-500',
  '[&_[data-approval-status=stale]]:before:bg-[color-mix(in_oklab,var(--color-red-500)_6%,var(--background))]',
  // The band replaces LockKit's per-block cream box, so drop its tint and
  // gutter on governed blocks; inline indent margins stay untouched.
  '[&_[data-approval-status][data-locked=true]:not([data-lock-refused])]:bg-transparent!',
  '[&_[data-approval-status][data-locked=true]]:bg-none!',
  '[&_[data-approval-status][data-locked=true]]:px-0!',
  '[&_[data-approval-status][data-locked=true]]:me-0!',
  '[&_[data-approval-status][data-locked=true]:not([data-approval-indented])]:ms-0!',
  '[&_[data-approval-label]:not([data-suggestion])]:flex',
  '[&_[data-approval-label]:not([data-suggestion])]:flex-wrap',
  '[&_[data-approval-label]:not([data-suggestion])]:items-center',
  '[&_[data-approval-label]:not([data-suggestion])]:gap-x-2.5',
  '[&_[data-approval-label]:not([data-suggestion])]:gap-y-1.5',
  '[&_[data-approval-label]:not([data-suggestion])]:after:content-[attr(data-approval-label)]',
  '[&_[data-approval-label]:not([data-suggestion])]:after:inline-flex',
  '[&_[data-approval-label]:not([data-suggestion])]:after:items-center',
  '[&_[data-approval-label]:not([data-suggestion])]:after:rounded-full',
  '[&_[data-approval-label]:not([data-suggestion])]:after:py-0.5',
  '[&_[data-approval-label]:not([data-suggestion])]:after:ps-6',
  '[&_[data-approval-label]:not([data-suggestion])]:after:pe-2.5',
  '[&_[data-approval-label]:not([data-suggestion])]:after:font-sans',
  '[&_[data-approval-label]:not([data-suggestion])]:after:text-xs',
  '[&_[data-approval-label]:not([data-suggestion])]:after:leading-4',
  '[&_[data-approval-label]:not([data-suggestion])]:after:font-medium',
  '[&_[data-approval-label]:not([data-suggestion])]:after:tracking-normal',
  '[&_[data-approval-label]:not([data-suggestion])]:after:whitespace-nowrap',
  '[&_[data-approval-label]:not([data-suggestion])]:after:bg-no-repeat',
  '[&_[data-approval-label]:not([data-suggestion])]:after:bg-[length:12px_12px]',
  '[&_[data-approval-label]:not([data-suggestion])]:after:bg-[position:8px_center]',
  'rtl:[&_[data-approval-label]:not([data-suggestion])]:after:bg-[position:right_8px_center]',
  '[&_[data-approval-label][data-approval-status=pending]]:after:bg-amber-500/15',
  '[&_[data-approval-label][data-approval-status=pending]]:after:text-amber-700',
  'dark:[&_[data-approval-label][data-approval-status=pending]]:after:text-amber-300',
  '[&_[data-approval-label][data-approval-status=pending]]:after:bg-(image:--approval-icon-pending)',
  '[&_[data-approval-label][data-approval-status=approved]]:after:bg-emerald-500/15',
  '[&_[data-approval-label][data-approval-status=approved]]:after:text-emerald-700',
  'dark:[&_[data-approval-label][data-approval-status=approved]]:after:text-emerald-300',
  '[&_[data-approval-label][data-approval-status=approved]]:after:bg-(image:--approval-icon-approved)',
  '[&_[data-approval-label][data-approval-status=stale]]:after:bg-red-500/15',
  '[&_[data-approval-label][data-approval-status=stale]]:after:text-red-700',
  'dark:[&_[data-approval-label][data-approval-status=stale]]:after:text-red-300',
  '[&_[data-approval-label][data-approval-status=stale]]:after:bg-(image:--approval-icon-stale)',
].join(' ');

const FRAME_ATTRIBUTES = [
  'data-approval-edge',
  'data-approval-indented',
  'data-approval-label',
  'data-approval-section',
  'data-approval-status',
] as const;

type SectionFrameStamp = Readonly<{
  edge: 'first' | 'last' | 'middle' | 'only';
  label: string | null;
  sectionId: string;
  status: SectionGovernanceEvaluation['status'];
}>;

function approverNames(ev: SectionGovernanceEvaluation): string {
  const names = new Set(
    ev.activeApprovals.map((appr) => appr.printedName ?? appr.approver)
  );

  return [...names].join(', ');
}

function sectionOwnerLabel(ev: SectionGovernanceEvaluation): string {
  if (ev.status === 'stale') return '';

  return ev.status === 'approved' ? approverNames(ev) : ev.owners.join(', ');
}

function sectionFrameLabel(ev: SectionGovernanceEvaluation): string {
  const owner = sectionOwnerLabel(ev);
  const pill = SECTION_PILLS[ev.status].label;

  if (!owner) return pill;

  return `${pill} · ${owner}`;
}

function collectFrameStamps(
  report: DocumentGovernanceReport | null
): ReadonlyMap<number, SectionFrameStamp> {
  const stamps = new Map<number, SectionFrameStamp>();

  for (const ev of report?.sections ?? []) {
    if (ev.status === 'unowned' || ev.section.root !== 'main') continue;

    const indices = ev.section.blockIndices;
    const label = sectionFrameLabel(ev);

    indices.forEach((blockIndex, i) => {
      stamps.set(blockIndex, {
        edge:
          indices.length === 1
            ? 'only'
            : i === 0
              ? 'first'
              : i === indices.length - 1
                ? 'last'
                : 'middle',
        label: i === 0 ? label : null,
        sectionId: ev.section.sectionId,
        status: ev.status,
      });
    });
  }

  return stamps;
}

function setAttr(el: HTMLElement, name: string, value: string | null) {
  if (value === null) {
    el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) {
    el.setAttribute(name, value);
  }
}

function clearFrame(el: HTMLElement) {
  for (const name of FRAME_ATTRIBUTES) el.removeAttribute(name);
}

/** Mirrors each owned section's status onto its block elements in the editable. */
function useApprovalSectionFrames(report: DocumentGovernanceReport | null) {
  const editor = useEditor();
  const stampedRef = React.useRef<Set<HTMLElement>>(new Set());

  React.useLayoutEffect(() => {
    const stamps = collectFrameStamps(report);

    const sync = () => {
      const editable = getEditableElement(editor);
      const next = new Set<HTMLElement>();

      if (editable) {
        const { children } = valueOf(editor);
        const topKeys: NodeKey[] = [];
        for (const [key, at] of editor.doc.nodes(span(0, editor.doc.size()))) {
          if (editor.doc.resolve(at).length === 0) topKeys.push(key);
        }

        for (const [blockIndex, stamp] of stamps) {
          const node = children[blockIndex];
          const key = topKeys[blockIndex];
          if (!node || !key) continue;

          const el = resolveDOMNode(editor, key);
          if (!(el instanceof HTMLElement) || !editable.contains(el)) continue;

          const { indent } = node as { indent?: unknown };

          setAttr(el, 'data-approval-edge', stamp.edge);
          setAttr(
            el,
            'data-approval-indented',
            typeof indent === 'number' && indent > 0 ? 'true' : null
          );
          setAttr(el, 'data-approval-label', stamp.label);
          setAttr(el, 'data-approval-section', stamp.sectionId);
          setAttr(el, 'data-approval-status', stamp.status);
          next.add(el);
        }
      }

      for (const el of stampedRef.current) {
        if (!next.has(el)) clearFrame(el);
      }
      stampedRef.current = next;
    };

    sync();

    const editable = getEditableElement(editor);
    if (
      !editable ||
      stamps.size === 0 ||
      typeof MutationObserver === 'undefined'
    ) {
      return undefined;
    }

    let disposed = false;
    let scheduled = false;
    const observer = new MutationObserver((mutations) => {
      const addedElement = mutations.some((mutation) =>
        [...mutation.addedNodes].some((added) => added.nodeType === 1)
      );

      if (!addedElement || scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        if (!disposed) sync();
      });
    });

    observer.observe(editable, { childList: true, subtree: true });

    return () => {
      disposed = true;
      observer.disconnect();
    };
  }, [editor, report]);

  React.useEffect(
    () => () => {
      for (const el of stampedRef.current) clearFrame(el);
      stampedRef.current.clear();
    },
    []
  );
}

function formatShortHash(hash: string): string {
  return hash.slice(0, 7);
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
  handoffMessage = null,
  handoffState = null,
  labels,
  nowMs,
  onExecuteSpec,
  onStateChange,
  requireAllSectionsOwned = false,
  requireFreshVerification = false,
  requiredReaders = EMPTY_READERS,
  rules,
  state,
}: ApprovalGovernancePanelProps) {
  const editor = useEditor();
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

  const documentValue = useEditorSelector((inner) => valueOf(inner), {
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

  useApprovalSectionFrames(report);

  React.useEffect(() => {
    const seq = evalSeqRef.current + 1;
    evalSeqRef.current = seq;
    const token = evalInputToken;

    const docInput: ApprovalDocumentInput = {
      children: documentValue.children,
      ...(documentValue.records ? { records: documentValue.records } : {}),
      ...(documentValue.roots ? { roots: documentValue.roots } : {}),
    };
    const pendingChanges = hasPlugin(editor, AuthoredPlugin)
      ? authoredChanges(editor)
      : undefined;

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
      ...(pendingChanges?.length ? { sectionOptions: { pendingChanges } } : {}),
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
    editor,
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
      if (
        !hasPlugin(editor, LockPlugin) ||
        (blockIds.length === 0 && fallbackIndices.length === 0)
      ) {
        return;
      }

      const idSet = new Set(blockIds);

      editor.update((tx) => {
        const liveChildren = valueOf(editor).children;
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

        const topKeys: NodeKey[] = [];
        for (const [key, at] of tx.state.doc.nodes(
          span(0, tx.state.doc.size())
        )) {
          if (tx.state.doc.resolve(at).length === 0) topKeys.push(key);
        }

        for (const index of targetIndices) {
          const key = topKeys[index];
          if (!key) continue;
          if (lock) {
            lockNodes(tx, { at: key });
          } else {
            unlockNodes(tx, { at: key });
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
        setFeedback("Agents can't sign off.");
        return;
      }

      const matched = actorMatchesOwners(
        activeActor.actor,
        ev.owners,
        resolveActorPrincipals
      );
      if (matched.length === 0) {
        setFeedback(`Only ${ev.owners.join(', ')} can sign off.`);
        return;
      }

      const editors = new Set<string>([
        ...ev.section.pendingProposers,
        ...(state.sectionEditors[ev.section.sectionId] ?? []),
      ]);
      if (editors.has(activeActor.actor)) {
        setFeedback(
          `${activeActor.printedName} edited ${ev.section.title} · needs another approver`
        );
        return;
      }

      if (ev.section.hasPendingAuthoredChanges) {
        setFeedback(`Resolve suggestions in ${ev.section.title} first.`);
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
        setFeedback(null);
      } else {
        setFeedback(`Marked ${meaning} by ${activeActor.printedName}`);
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
        setFeedback("Agents can't unlock signed sections.");
        return;
      }
      const matched = actorMatchesOwners(
        activeActor.actor,
        ev.owners,
        resolveActorPrincipals
      );
      if (ev.owners.length > 0 && matched.length === 0) {
        setFeedback(`Only ${ev.owners.join(', ')} can unlock.`);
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
        setFeedback(`Unlocked ${ev.section.title} · approval dismissed`);
      } else {
        setFeedback(`Unlocked ${ev.section.title} · edits need a new sign-off`);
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
        setFeedback("Agents can't verify sections.");
        return;
      }
      if (ev.owners.length > 0) {
        const matched = actorMatchesOwners(
          activeActor.actor,
          ev.owners,
          resolveActorPrincipals
        );
        if (matched.length === 0) {
          setFeedback(`Only ${ev.owners.join(', ')} can verify.`);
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
        `Verified ${ev.section.title} · ${verifyTtlMs === null ? 'no expiry' : formatRemainingDays(verifyTtlMs)}`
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
      setFeedback("Agents can't confirm reading.");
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
      `Read by ${activeActor.printedName} · ${formatShortHash(report.docContentSha256)}`
    );
  }, [activeActor, isEvaluating, nowMs, onStateChange, report, state]);

  const currentActorConfirmed =
    report?.readConfirmations.confirmedReaders.includes(activeActor.actor) ??
    false;
  const ready = report?.specGate.ready ?? false;
  const ownedSections = (report?.sections ?? []).filter(
    (ev) => ev.status !== 'unowned'
  );
  const openCount = ownedSections.filter(
    (ev) => ev.status !== 'approved'
  ).length;
  const executed = handoffState === 'cleared';
  const handoffBlocked = handoffState === 'blocked';
  const readyLabel = labels?.readyLabel ?? 'Ready to ship';
  const executeLabel = labels?.executeLabel ?? 'Hand off to agent';
  const executedLabel = labels?.executedLabel ?? 'Handed off';
  const gateLabel = ready
    ? readyLabel
    : openCount > 0
      ? `${openCount} pending`
      : 'Blocked';

  const firstOpenSection = ownedSections.find((ev) => ev.status !== 'approved');

  return (
    <aside
      className={cn(
        'flex w-full flex-col gap-2.5 rounded-xl border bg-card px-3 py-2 text-card-foreground shadow-xs lg:w-[340px] lg:shrink-0 lg:self-start lg:p-3',
        className
      )}
      data-slot="approval-governance-panel"
    >
      <div className="hidden items-center justify-between gap-2 lg:flex">
        <span className="flex items-center gap-1.5 text-sm font-semibold">
          <ShieldCheckIcon className="size-4 text-muted-foreground" />
          Approvals
        </span>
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
            <ShieldIcon className="size-3" />
          )}
          {gateLabel}
        </span>
      </div>

      <div className="hidden flex-col gap-1.5 lg:flex">
        {ownedSections.map((ev) => {
          const pill = SECTION_PILLS[ev.status];
          const owner = sectionOwnerLabel(ev);
          const canUnlock =
            !activeActor.isAgent &&
            (ev.owners.length === 0 ||
              actorMatchesOwners(
                activeActor.actor,
                ev.owners,
                resolveActorPrincipals
              ).length > 0);
          const showUnlock = ev.section.lockedBlockCount > 0 && canUnlock;

          return (
            <div
              className={cn(
                'flex items-center justify-between gap-2 rounded-lg border bg-background px-2.5 py-2 transition-shadow',
                handoffBlocked &&
                  ev.status !== 'approved' &&
                  'border-amber-500/60 bg-amber-500/[0.04] ring-1 ring-amber-500/30'
              )}
              data-section-id={ev.section.sectionId}
              data-section-status={ev.status}
              data-slot="approval-section-card"
              key={ev.section.sectionId}
            >
              <div className="flex min-w-0 flex-col gap-1">
                <span className="truncate text-sm font-medium">
                  {ev.section.title}
                </span>
                <span className="flex min-w-0 items-center gap-1.5 text-[11px]">
                  <span
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-px font-medium',
                      pill.className
                    )}
                  >
                    {ev.section.allLocked ? (
                      <LockIcon className="size-3" />
                    ) : ev.status === 'pending' ? (
                      <ShieldIcon className="size-3" />
                    ) : ev.status === 'stale' ? (
                      <TriangleAlertIcon className="size-3" />
                    ) : null}
                    {pill.label}
                  </span>
                  {owner ? (
                    <span className="min-w-0 truncate text-muted-foreground">
                      {owner}
                    </span>
                  ) : null}
                </span>
              </div>
              {showUnlock ? (
                <Button
                  className="shrink-0"
                  data-slot="unlock-section-button"
                  onClick={() => handleUnlockSection(ev)}
                  size="xs"
                  variant="outline"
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
                  variant="default"
                >
                  <LockIcon />
                  Sign off
                </Button>
              )}
            </div>
          );
        })}
      </div>

      {feedback ? (
        <p
          className="line-clamp-2 text-xs text-muted-foreground"
          data-slot="approval-feedback"
          role="status"
          title={feedback}
        >
          {feedback}
        </p>
      ) : null}

      <div className="hidden items-center justify-between gap-2 border-t pt-2.5 lg:flex">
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
            alignOffset={-13}
            className="flex w-[340px] max-w-[calc(100vw-24px)] flex-col gap-2.5 p-3 text-xs"
            data-slot="approval-audit-details"
            sideOffset={handoffState && handoffMessage ? 58 : 20}
          >
            {report ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Revision</span>
                <span className="font-mono">
                  {formatShortHash(report.docContentSha256)}
                </span>
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Sign as</span>
              <div className="grid w-36 grid-cols-2 items-center gap-0.5 rounded-md bg-muted p-0.5">
                {(['approved', 'reviewed'] as const).map((opt) => (
                  <button
                    aria-pressed={meaning === opt}
                    className={cn(
                      'h-6 rounded-sm px-2 font-medium capitalize transition-colors',
                      meaning === opt
                        ? 'bg-background text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                    key={opt}
                    onClick={() => setMeaning(opt)}
                    type="button"
                  >
                    {opt}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Verify for</span>
              <Select
                onValueChange={(val) => {
                  setVerifyTtlMs(val === 'none' ? null : Number(val));
                }}
                value={verifyTtlMs === null ? 'none' : String(verifyTtlMs)}
              >
                <SelectTrigger
                  aria-label="Verification expiry"
                  className="w-36 gap-1 px-2 text-xs data-[size=sm]:h-7"
                  size="sm"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  {VERIFY_TTL_OPTIONS.map((opt) => (
                    <SelectItem
                      className="text-xs"
                      key={opt.label}
                      value={opt.ttlMs === null ? 'none' : String(opt.ttlMs)}
                    >
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-2.5 border-t pt-2.5">
              {ownedSections.map((ev) => {
                const pill = SECTION_PILLS[ev.status];
                const owner = sectionOwnerLabel(ev);
                const verifySummary =
                  ev.verification.status === 'verified'
                    ? `Verified, ${formatRemainingDays(ev.verification.remainingMs)}`
                    : ev.verification.status === 'expired'
                      ? 'Verification expired'
                      : ev.verification.status === 'stale'
                        ? 'Changed since verification'
                        : null;

                return (
                  <div
                    className="flex items-center justify-between gap-2"
                    key={ev.section.sectionId}
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="flex min-w-0 items-baseline gap-1.5">
                        <span className="truncate font-medium">
                          {ev.section.title}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                          {formatShortHash(ev.contentSha256)}
                        </span>
                      </span>
                      <span
                        className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground"
                        data-slot="verification-badge"
                        data-verification-status={ev.verification.status}
                      >
                        <span
                          className={cn(
                            'inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-px font-medium',
                            pill.className
                          )}
                        >
                          {ev.section.allLocked ? (
                            <LockIcon className="size-3" />
                          ) : ev.status === 'pending' ? (
                            <ShieldIcon className="size-3" />
                          ) : ev.status === 'stale' ? (
                            <TriangleAlertIcon className="size-3" />
                          ) : null}
                          {pill.label}
                        </span>
                        {owner ? (
                          <span className="min-w-0 truncate">{owner}</span>
                        ) : null}
                        {verifySummary ? (
                          <span className="shrink-0">· {verifySummary}</span>
                        ) : null}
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
                );
              })}
              {report && report.sections.length > ownedSections.length ? (
                <p className="text-[11px] text-muted-foreground">
                  {report.sections.length - ownedSections.length} other{' '}
                  {report.sections.length - ownedSections.length === 1
                    ? 'section does'
                    : 'sections do'}{' '}
                  not require sign-off.
                </p>
              ) : null}
            </div>

            {requiredReaders.length > 0 && report ? (
              <div className="hidden items-center justify-between gap-2 border-t pt-2.5 lg:flex">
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
              <ul className="flex list-disc flex-col gap-0.5 border-t pt-2.5 pl-4 text-muted-foreground">
                {report.specGate.blockingReasons.slice(0, 4).map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            ) : null}
          </PopoverContent>
        </Popover>

        {onExecuteSpec && report ? (
          executed ? (
            <span
              className="inline-flex h-6 items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300"
              data-slot="run-spec-gate-button"
              data-state="cleared"
            >
              <CheckCheckIcon className="size-3" />
              {executedLabel}
            </span>
          ) : (
            <Button
              data-slot="run-spec-gate-button"
              data-state={ready ? 'ready' : 'blocked'}
              disabled={isEvaluating}
              onClick={() => onExecuteSpec(report)}
              size="xs"
              variant={ready ? 'default' : 'outline'}
            >
              <PlateAiIcon />
              {executeLabel}
            </Button>
          )
        ) : null}
      </div>

      <div
        className="flex items-center justify-between gap-2 lg:hidden"
        data-slot="mobile-approval-bar"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
              ready
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
            )}
          >
            {ready ? (
              <CheckCheckIcon className="size-3" />
            ) : (
              <ShieldIcon className="size-3" />
            )}
            {gateLabel}
          </span>
          {firstOpenSection ? (
            <span className="truncate text-xs font-medium">
              {firstOpenSection.section.title}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {firstOpenSection ? (
            <Button
              onClick={() => handleSignOff(firstOpenSection)}
              size="xs"
              variant="default"
            >
              <LockIcon />
              Sign off
            </Button>
          ) : onExecuteSpec && report ? (
            executed ? (
              <span className="inline-flex h-6 items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                <CheckCheckIcon className="size-3" />
                {executedLabel}
              </span>
            ) : (
              <Button
                disabled={isEvaluating}
                onClick={() => onExecuteSpec(report)}
                size="xs"
                variant="default"
              >
                <PlateAiIcon />
                {executeLabel}
              </Button>
            )
          ) : null}
        </div>
      </div>

      {handoffState && handoffMessage ? (
        <div
          className={cn(
            'flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium',
            handoffState === 'cleared'
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
          )}
          data-slot="spec-gate-log"
          data-state={handoffState}
          role="status"
        >
          <PlateAiIcon className="size-3.5 shrink-0" />
          <span>{handoffMessage}</span>
        </div>
      ) : null}
    </aside>
  );
}
