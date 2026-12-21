'use client';

import { Columns2, RotateCcw, Send, Table } from 'lucide-react';
import { type EditorDocumentValue, NodeApi } from 'platejs';
import { LinkPlugin } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { LockKit } from '@/registry/components/editor/lock';
import {
  BranchDecisionRedlineEvidence,
  BranchDecisionRolloutEvidence,
  BranchDecisionTableEvidence,
  type BranchInboxDecision,
  type BranchInboxDecisionDisposition,
  type BranchInboxDecisionEvidenceContext,
  useWorkspaceBranchInbox,
  WorkspaceBranchInbox,
} from '@/registry/components/editor/workspace-branch-inbox';

import {
  API_DOC_ID,
  BRANCH_REVIEW_COMMENTS,
  BRANCH_REVIEW_CREATED_SUMMARIES,
  BRANCH_REVIEW_POLICY,
  createBranchReviewWorkspace,
  EMPTY_BRANCH_DOC,
  LOCKED_CLAUSE,
  normalizeBranchDoc,
  NOTES_DOC_ID,
  NOTES_LINES,
  PRICING_DOC_ID,
  SEAT_COUNT,
  SLA_DOC_ID,
  toBranchDoc,
  triggerBranchReviewDrift,
} from './values/branch-review-inbox-value';

const PLUGINS = [
  ...BasicNodesKit,
  ...LockKit,
  LinkPlugin.configure({
    initialState: { allowedSchemes: ['http', 'https', 'mailto', 'doc'] },
  }),
];

const STEP_LABELS: Partial<Record<BranchInboxDecisionDisposition, string>> = {
  accepted: 'Approved',
  merged: 'Merged',
  rejected: 'Rejected',
};

const blockText = (doc: EditorDocumentValue | null | undefined, id: string) => {
  const block = doc?.children.find((child) => 'id' in child && child.id === id);
  return block ? NodeApi.string(block) : '';
};

const parseNum = (text: string, re: RegExp, fallback: number) => {
  const parsed = Number(re.exec(text)?.[1]?.replaceAll(',', ''));
  return Number.isFinite(parsed) ? parsed : fallback;
};

const formatUsd = (amount: number) =>
  `$${Math.round(amount).toLocaleString('en-US')}`;

const formatCompactArr = (delta: number) => {
  const sign = delta >= 0 ? '+' : '-';
  const abs = Math.abs(delta);
  return abs >= 1000
    ? `${sign}$${(abs / 1000).toFixed(1)}k/yr`
    : `${sign}${formatUsd(abs)}/yr`;
};

const readMetrics = (ctx: BranchInboxDecisionEvidenceContext) => {
  const pricing = ctx.snapshotsById.get(PRICING_DOC_ID);
  const api = ctx.snapshotsById.get(API_DOC_ID);
  const sla = ctx.snapshotsById.get(SLA_DOC_ID);
  const beforeSeat = parseNum(
    blockText(pricing?.before, 'pr-team'),
    /\$(\d+(?:,\d+)*)/u,
    49
  );
  const afterSeat = parseNum(
    blockText(pricing?.after, 'pr-team'),
    /\$(\d+(?:,\d+)*)/u,
    59
  );
  const beforeRate = parseNum(
    blockText(api?.before, 'api-rate'),
    /(\d+(?:,\d+)*)\s+requests/u,
    600
  );
  const afterRate = parseNum(
    blockText(api?.after, 'api-rate'),
    /(\d+(?:,\d+)*)\s+requests/u,
    1200
  );
  const afterBurst = parseNum(
    blockText(api?.after, 'api-burst'),
    /(\d+(?:,\d+)*)\s+requests/u,
    2000
  );
  const slaUptime =
    /(\d+(?:\.\d+)?%)/u.exec(blockText(sla?.after, 'sla-uptime'))?.[1] ??
    '99.95%';
  return {
    afterBurst,
    afterRate,
    afterSeat,
    arrDelta: (afterSeat - beforeSeat) * SEAT_COUNT * 12,
    beforeRate,
    beforeSeat,
    slaUptime,
  };
};

const DECISIONS: readonly BranchInboxDecision[] = [
  {
    agent: 'pricing-agent',
    docIds: [PRICING_DOC_ID, API_DOC_ID],
    evidenceIcon: <Table className="size-3.5 shrink-0 text-muted-foreground" />,
    evidenceLabel: 'Table delta',
    human: 'maya',
    id: 'pricing-limits',
    primaryPath: 'docs/pricing.md',
    rank: 1,
    rankingReason:
      'Blocks Jan 1 billing notice and changes recurring seat revenue',
    renderEvidence: (ctx) => {
      const m = readMetrics(ctx);
      const seatDelta = m.afterSeat - m.beforeSeat;
      const seatPct =
        m.beforeSeat > 0
          ? Math.round((seatDelta / m.beforeSeat) * 1000) / 10
          : 0;
      return (
        <BranchDecisionTableEvidence
          blockedFiles={ctx.blockedFiles}
          comments={ctx.comments.filter(
            (c) =>
              c.status === 'open' &&
              c.decision === 'request-change' &&
              ctx.decision.docIds.includes(c.docId)
          )}
          rows={[
            {
              after: `$${m.afterSeat}/mo`,
              before: `$${m.beforeSeat}/mo`,
              delta: `${seatDelta >= 0 ? '+' : ''}$${seatDelta} (${seatPct >= 0 ? '+' : ''}${seatPct}%)`,
              field: 'Team seat price',
              source: 'docs/pricing.md',
            },
            {
              after: `${formatUsd(m.afterSeat * SEAT_COUNT * 12)}/yr`,
              before: `${formatUsd(m.beforeSeat * SEAT_COUNT * 12)}/yr`,
              delta: `${m.arrDelta >= 0 ? '+' : ''}${formatUsd(m.arrDelta)}/yr`,
              field: `Annual ARR (${SEAT_COUNT} seats)`,
              source: 'Recalculated',
            },
            {
              after: `${m.afterRate.toLocaleString('en-US')} rpm`,
              before: `${m.beforeRate.toLocaleString('en-US')} rpm`,
              delta:
                m.beforeRate > 0
                  ? `${(m.afterRate / m.beforeRate).toFixed(1)}x limit`
                  : 'Updated',
              field: 'API rate limit',
              source: 'docs/api-overview.md',
            },
            {
              after: `${m.afterBurst.toLocaleString('en-US')} req / 10s`,
              before: 'None',
              delta: 'Added row',
              field: 'Burst allowance',
              source: 'docs/api-overview.md',
            },
          ]}
        />
      );
    },
    title: 'Q1 Team pricing & API limits',
  },
  {
    agent: 'sla-agent',
    docIds: [SLA_DOC_ID],
    evidenceIcon: (
      <Columns2 className="size-3.5 shrink-0 text-muted-foreground" />
    ),
    evidenceLabel: 'Doc redline',
    human: 'devon',
    id: 'sla-uptime',
    primaryPath: 'docs/sla-terms.md',
    rank: 2,
    rankingReason:
      'Raises paid SLA uptime beside locked liability clause after legal sign-off',
    renderEvidence: (ctx) => {
      const snap = ctx.snapshotsById.get(SLA_DOC_ID);
      return (
        <BranchDecisionRedlineEvidence
          after={snap?.after ?? EMPTY_BRANCH_DOC}
          before={snap?.before ?? EMPTY_BRANCH_DOC}
          lockedBlockIds={[LOCKED_CLAUSE]}
          note={ctx.comments.find(
            (c) => c.docId === SLA_DOC_ID && c.status === 'open'
          )}
          plugins={PLUGINS}
        />
      );
    },
    title: 'Paid SLA uptime target to 99.95%',
  },
  {
    agent: 'release-agent',
    docIds: [NOTES_DOC_ID],
    editable: true,
    evidenceIcon: <Send className="size-3.5 shrink-0 text-muted-foreground" />,
    evidenceLabel: 'Rollout plan',
    human: 'sara',
    id: 'q1-rollout',
    primaryPath: 'docs/release-notes.md',
    rank: 3,
    rankingReason:
      'Publishes Jan 1 customer announcement once pricing and SLA settle',
    renderEvidence: (ctx) => {
      const m = readMetrics(ctx);
      const stateFor = (id: string, fallback: string) =>
        STEP_LABELS[ctx.statusesById.get(id) ?? 'pending'] ?? fallback;
      return (
        <BranchDecisionRolloutEvidence
          draftLabel="Release announcement draft (docs/release-notes.md)"
          editOpen={ctx.editOpen}
          metrics={[
            { label: 'Audience', value: '1,420 Team workspaces' },
            {
              label: 'Run cost & impact',
              value: `$0.14 run · ${formatCompactArr(m.arrDelta)} ARR`,
            },
            { label: 'Rollback', value: '1-click branch revert' },
          ]}
          noteText={
            blockText(ctx.snapshotsById.get(NOTES_DOC_ID)?.after, 'rn-price') ||
            (NOTES_LINES[1]?.[1] ?? '')
          }
          onCancelEdit={ctx.onCloseEdit}
          onSaveDraft={(text) =>
            ctx.onUpdateDoc(
              NOTES_DOC_ID,
              normalizeBranchDoc(
                toBranchDoc([
                  ['rn-h', '## Release notes'],
                  ['rn-price', text],
                ]),
                PLUGINS
              ),
              {
                notice:
                  'Updated rollout release note draft in docs/release-notes.md.',
                rePin: true,
              }
            )
          }
          steps={[
            {
              detail: 'docs/pricing.md, docs/api-overview.md',
              label: `Update pricing tiers ($${m.afterSeat}/mo) and ${m.afterRate.toLocaleString('en-US')} rpm API limits`,
              state: stateFor('pricing-limits', 'Ready'),
            },
            {
              detail: 'docs/sla-terms.md (locked liability clause untouched)',
              label: `Publish ${m.slaUptime} paid SLA uptime commitment`,
              state: stateFor('sla-uptime', 'Verified'),
            },
            {
              detail: 'docs/release-notes.md linked to Team plan pricing',
              label: 'Post January 1 billing notice for Team owners',
              state: stateFor('q1-rollout', 'Scheduled'),
            },
          ]}
        />
      );
    },
    title: 'Q1 customer pricing rollout',
  },
];

const createReview = () => createBranchReviewWorkspace(PLUGINS);

export default function BranchReviewInboxDemo() {
  const { branch, inboxProps, refresh, reset, round, workspace } =
    useWorkspaceBranchInbox({
      create: createReview,
      createdSummaries: BRANCH_REVIEW_CREATED_SUMMARIES,
    });

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col overflow-y-auto p-3 sm:p-4">
      <WorkspaceBranchInbox
        {...inboxProps}
        actions={
          <Button
            aria-label="Start over"
            onClick={reset}
            size="sm"
            variant="ghost"
          >
            <RotateCcw />
          </Button>
        }
        branchId="agent/q1-pricing-refresh"
        branchTitle="Agent: Q1 pricing refresh"
        className="min-h-[560px] shrink-0"
        currentUserId="you"
        decisions={DECISIONS}
        defaultComments={BRANCH_REVIEW_COMMENTS}
        defaultRefactorQuery={{ find: 'Acme Corp', replace: 'Plate Labs' }}
        key={round}
        onTriggerDecisionDrift={(decisionId) => {
          const message = triggerBranchReviewDrift(
            decisionId,
            { branch, workspace },
            PLUGINS
          );
          refresh();
          return message;
        }}
        plugins={PLUGINS}
        policy={BRANCH_REVIEW_POLICY}
      />
    </div>
  );
}
