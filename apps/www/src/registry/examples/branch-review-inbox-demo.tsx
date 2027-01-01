'use client';

import { Columns2, RefreshCw, RotateCcw, Send, Table } from 'lucide-react';
import {
  type DocumentJSON,
  isElementNode,
  LinkPlugin,
  type NodeJSON,
} from 'platejs';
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

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const PLUGINS = [
  ...BasicNodesKit,
  ...LockKit,
  LinkPlugin.configure({
    initialState: { allowedSchemes: ['http', 'https', 'mailto', 'doc'] },
  }),
];

const STEP_LABELS: Record<
  Exclude<BranchInboxDecisionDisposition, 'pending'>,
  string
> = {
  approved: 'Approved',
  merged: 'Merged',
  rejected: 'Rejected',
};

const blockText = (doc: DocumentJSON | null | undefined, id: string) => {
  const block = doc?.children.find((child) => 'id' in child && child.id === id);
  return block ? nodeText(block) : '';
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
    ? `${sign}$${(abs / 1000).toFixed(1)}k`
    : `${sign}${formatUsd(abs)}`;
};

const openComments = (ctx: BranchInboxDecisionEvidenceContext) =>
  ctx.comments.filter(
    (comment) =>
      comment.status === 'open' && ctx.decision.docIds.includes(comment.docId)
  );

const decisionDocs = (ctx: BranchInboxDecisionEvidenceContext) =>
  ctx.decision.docIds.flatMap((docId) => {
    const snapshot = ctx.snapshotsById.get(docId);
    return snapshot ? [snapshot] : [];
  });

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
    rank: 1,
    rankingReason:
      'Updates Team seat pricing (+$14.4k ARR) and doubles API rate limits for Jan 1',
    renderEvidence: (ctx) => {
      const m = readMetrics(ctx);
      const seatDelta = m.afterSeat - m.beforeSeat;
      const seatPct =
        m.beforeSeat > 0
          ? Math.round((seatDelta / m.beforeSeat) * 1000) / 10
          : 0;
      return (
        <>
          <BranchDecisionTableEvidence
            comments={openComments(ctx)}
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
                field: `Team ARR (${SEAT_COUNT} seats)`,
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
                delta: 'New',
                field: 'Burst allowance',
                source: 'docs/api-overview.md',
              },
            ]}
          />
          <BranchDecisionRedlineEvidence
            docs={decisionDocs(ctx)}
            plugins={PLUGINS}
          />
        </>
      );
    },
    shortTitle: 'Pricing',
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
    rank: 2,
    rankingReason:
      'Raises the paid uptime target after legal sign-off, with the liability clause locked',
    renderEvidence: (ctx) => (
      <BranchDecisionRedlineEvidence
        comments={openComments(ctx)}
        docs={decisionDocs(ctx)}
        lockedBlockIds={[LOCKED_CLAUSE]}
        plugins={PLUGINS}
      />
    ),
    shortTitle: 'SLA 99.95%',
    title: 'SLA uptime: 99.9% → 99.95%',
  },
  {
    agent: 'release-agent',
    dependsOn: ['pricing-limits', 'sla-uptime'],
    docIds: [NOTES_DOC_ID],
    editable: true,
    evidenceIcon: <Send className="size-3.5 shrink-0 text-muted-foreground" />,
    evidenceLabel: 'Rollout plan',
    human: 'sara',
    id: 'q1-rollout',
    rank: 3,
    rankingReason:
      'Announces the new price, limits and uptime to customers on Jan 1',
    renderEvidence: (ctx) => {
      const m = readMetrics(ctx);
      const stepFor = (id: string, pendingLabel: string) => {
        const status = ctx.statusesById.get(id) ?? 'pending';
        return {
          done: status === 'approved' || status === 'merged',
          state: status === 'pending' ? pendingLabel : STEP_LABELS[status],
        };
      };
      return (
        <BranchDecisionRolloutEvidence
          draftLabel="Release note"
          editOpen={ctx.editOpen}
          metrics={[
            { label: 'Audience', value: `${SEAT_COUNT} Team seats` },
            {
              label: 'Run cost & impact',
              value: `$0.14 run · ${formatCompactArr(m.arrDelta)} ARR`,
            },
            { label: 'Lands as', value: 'Selected approvals, 1 commit' },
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
                notice: 'Saved the release note draft.',
                rePin: true,
              }
            )
          }
          steps={[
            {
              detail: 'docs/pricing.md, docs/api-overview.md',
              label: `Update Team pricing to $${m.afterSeat}/mo and API limits to ${m.afterRate.toLocaleString('en-US')} rpm`,
              ...stepFor('pricing-limits', 'Pending'),
            },
            {
              detail: 'docs/sla-terms.md',
              label: `Publish the ${m.slaUptime} paid uptime target`,
              ...stepFor('sla-uptime', 'Pending'),
            },
            {
              detail: 'docs/release-notes.md',
              label: 'Post the January 1 notice for Team owners',
              ...stepFor(
                'q1-rollout',
                ctx.waitingOn.length > 0
                  ? `Waiting on ${ctx.waitingOn.map(({ rank }) => `#${rank}`).join(', ')}`
                  : 'Ready to approve'
              ),
            },
          ]}
        />
      );
    },
    shortTitle: 'Rollout',
    title: 'Q1 customer pricing rollout',
  },
];

const createReview = () => createBranchReviewWorkspace(PLUGINS);

export default function BranchReviewInboxDemo() {
  const { branch, documents, inboxProps, refresh, reset, round } =
    useWorkspaceBranchInbox({
      create: createReview,
      createdSummaries: BRANCH_REVIEW_CREATED_SUMMARIES,
    });
  const [activeDecisionId, setActiveDecisionId] = React.useState(
    DECISIONS[0]?.id ?? 'pricing-limits'
  );

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col gap-2 overflow-y-auto p-3 sm:p-4">
      <WorkspaceBranchInbox
        {...inboxProps}
        actions={
          <Button
            aria-label="Start over"
            onClick={() => {
              setActiveDecisionId(DECISIONS[0]?.id ?? 'pricing-limits');
              reset();
            }}
            size="sm"
            variant="ghost"
          >
            <RotateCcw />
          </Button>
        }
        branchId="agent/q1-pricing-refresh"
        branchTitle="Q1 pricing refresh"
        className="max-h-[760px] flex-1"
        currentUserId="you"
        decisions={DECISIONS}
        defaultComments={BRANCH_REVIEW_COMMENTS}
        defaultRefactorQuery={{ find: 'Acme Corp', replace: 'Plate Labs' }}
        key={round}
        onActiveDecisionChange={setActiveDecisionId}
        plugins={PLUGINS}
        policy={BRANCH_REVIEW_POLICY}
      />
      <div className="flex items-center justify-end gap-2 px-1 text-xs text-muted-foreground">
        <span>Demo controls:</span>
        <Button
          className="h-6 text-xs text-muted-foreground"
          data-slot="decision-trigger-drift"
          onClick={() => {
            triggerBranchReviewDrift(
              activeDecisionId,
              { branch, documents },
              PLUGINS
            );
            refresh();
          }}
          size="xs"
          variant="ghost"
        >
          <RefreshCw className="size-3" />
          Simulate concurrent live edit
        </Button>
      </div>
    </div>
  );
}
