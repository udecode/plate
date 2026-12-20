'use client';

import { Columns2, RotateCcw, Send, Table } from 'lucide-react';
import {
  createEditor,
  type EditorDocumentValue,
  NodeApi,
  type Value,
} from 'platejs';
import { LinkPlugin } from 'platejs/react';
import {
  createWorkspace,
  createWorkspaceBranch,
  type DocId,
  type DocSummaryInput,
  parseDocId,
} from 'platejs/workspace';
import type {
  BranchReviewComment,
  BranchWriteSetPolicy,
} from 'platejs/workspace/branch-inbox';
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
  digestBranchDocument,
  executeSelectiveBranchMerge,
  readBranchInboxSnapshots,
  rebaseApprovedBranchFiles,
  rebaseBranchOntoLive,
  WorkspaceBranchInbox,
} from '@/registry/components/editor/workspace-branch-inbox';

const PLUGINS = [
  ...BasicNodesKit,
  ...LockKit,
  LinkPlugin.configure({
    initialState: { allowedSchemes: ['http', 'https', 'mailto', 'doc'] },
  }),
];

type Lines = Readonly<Record<string, string>>;

const LOCKED_CLAUSE = 'sla-liability';
const LINK_RE = /^(.*)\[(.+)\]\(([\w-]+)\)(.*)$/u;
const SEAT_COUNT = 120;
const EMPTY_DOC: EditorDocumentValue = {
  children: [{ children: [{ text: '' }], type: 'paragraph' }],
};

const toBlock = ([id, text]: [string, string]): Value[number] => {
  if (text.startsWith('## ')) {
    return {
      children: [{ text: text.slice(3) }],
      id,
      level: 2,
      type: 'heading',
    };
  }
  const link = LINK_RE.exec(text);
  return {
    children: link
      ? [
          { text: link[1] ?? '' },
          {
            children: [{ text: link[2] ?? '' }],
            type: 'link',
            url: `doc://${link[3]}`,
          },
          { text: link[4] ?? '' },
        ]
      : [{ text }],
    id,
    type: 'paragraph',
    ...(id === LOCKED_CLAUSE ? { locked: true } : {}),
  };
};

const toDoc = (lines: Lines): EditorDocumentValue => ({
  children: Object.entries(lines).map(toBlock),
});

const normalizeWithPlugins = (
  doc: EditorDocumentValue
): EditorDocumentValue => {
  const editor = createEditor({ initialValue: doc, plugins: PLUGINS });
  try {
    return editor.read.value();
  } finally {
    editor.destroy();
  }
};

const PRICING = parseDocId('pricing') as DocId;
const API = parseDocId('api-overview') as DocId;
const SLA = parseDocId('sla-terms') as DocId;
const COMP = parseDocId('private-comp') as DocId;
const NOTES = parseDocId('release-notes') as DocId;

const SEEDS = [
  {
    edits: {
      'pr-team':
        'Acme Corp Team plan: $59 per seat per month, billed annually.',
      'pr-over':
        'Usage above plan limits follows the [API rate limits](api-overview).',
    },
    id: PRICING,
    live: {
      'pr-h': '## Pricing',
      'pr-team':
        'Acme Corp Team plan: $49 per seat per month, billed annually.',
      'pr-ent': 'Enterprise: custom pricing with SSO and audit logs.',
    },
    summary: { properties: { path: 'docs/pricing.md' }, title: 'Pricing' },
  },
  {
    edits: {
      'api-rate': 'Rate limit: 1,200 requests per minute per token.',
      'api-burst': 'Bursts up to 2,000 requests are allowed for 10 seconds.',
    },
    id: API,
    live: {
      'api-h': '## API overview',
      'api-auth':
        'All Acme Corp API calls use bearer tokens scoped to one workspace.',
      'api-rate': 'Rate limit: 600 requests per minute per token.',
    },
    summary: {
      properties: { path: 'docs/api-overview.md' },
      title: 'API overview',
    },
  },
  {
    edits: {
      'sla-uptime': 'Acme Corp targets 99.95% monthly uptime for paid plans.',
    },
    id: SLA,
    live: {
      'sla-h': '## SLA terms',
      'sla-uptime': 'Acme Corp targets 99.9% monthly uptime for paid plans.',
      [LOCKED_CLAUSE]:
        'Liability for downtime is capped at the fees Acme Corp customers paid in the prior 12 months.',
    },
    summary: { properties: { path: 'docs/sla-terms.md' }, title: 'SLA terms' },
  },
  {
    edits: { 'comp-bands': 'Acme Corp engineering bands: L4 $190k, L5 $240k.' },
    id: COMP,
    live: { 'comp-bands': 'Acme Corp engineering bands: L4 $182k, L5 $214k.' },
    summary: {
      properties: { cloudSafePrivate: true, path: 'hr/private-comp.md' },
      title: 'Compensation bands',
    },
  },
] as const;

const NOTES_LINES: Lines = {
  'rn-h': '## Release notes',
  'rn-price':
    'The Acme Corp Team plan moves to $59 per seat on January 1. See [pricing](pricing).',
};
const CREATED_SUMMARIES: Record<string, DocSummaryInput> = {
  [NOTES]: {
    properties: { path: 'docs/release-notes.md' },
    title: 'Release notes',
  },
};
const POLICY: BranchWriteSetPolicy = {
  allowCreate: true,
  allowedDocIds: [PRICING, API, SLA, NOTES],
};
const OPENED = { createdAt: 1_733_300_000_000, status: 'open' as const };
const COMMENTS: readonly BranchReviewComment[] = [
  {
    ...OPENED,
    authorId: 'maya',
    blockId: 'pr-team',
    body: 'Hold the Team plan at $49 until the January notice goes out.',
    decision: 'request-change',
    docId: PRICING,
    docPath: 'docs/pricing.md',
    id: 'c-pricing',
    quote: '$59 per seat per month',
    updatedAt: OPENED.createdAt,
  },
  {
    ...OPENED,
    authorId: 'devon',
    blockId: 'sla-uptime',
    body: 'Legal signed off on 99.95% uptime for paid plans.',
    decision: 'comment',
    docId: SLA,
    docPath: 'docs/sla-terms.md',
    id: 'c-sla',
    updatedAt: OPENED.createdAt,
  },
];

const createBranchReview = () => {
  const workspace = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue, plugins: PLUGINS }),
  });
  for (const { id, live, summary } of SEEDS) {
    workspace.create({ id, initialValue: toDoc(live), summary });
  }
  const branch = createWorkspaceBranch(workspace);
  for (const { edits, id, live } of SEEDS) {
    branch.doc(id).update.value.replace(toDoc({ ...live, ...edits }));
  }
  branch.create({
    id: NOTES,
    initialValue: normalizeWithPlugins(toDoc(NOTES_LINES)),
    summary: CREATED_SUMMARIES[NOTES],
  });
  return { branch, workspace };
};

type BranchReview = ReturnType<typeof createBranchReview>;

const DISPOSAL_TIMERS = new WeakMap<object, ReturnType<typeof setTimeout>>();

function useDestroyOnUnmount(target: { readonly destroy: () => void }) {
  React.useEffect(() => {
    const pending = DISPOSAL_TIMERS.get(target);
    if (pending !== undefined) {
      clearTimeout(pending);
      DISPOSAL_TIMERS.delete(target);
    }
    return () => {
      DISPOSAL_TIMERS.set(
        target,
        setTimeout(() => {
          DISPOSAL_TIMERS.delete(target);
          target.destroy();
        }, 0)
      );
    };
  }, [target]);
}

const blockText = (
  doc: EditorDocumentValue | null | undefined,
  blockId: string
) => {
  const block = doc?.children.find(
    (child) => 'id' in child && child.id === blockId
  );
  return block ? NodeApi.string(block) : '';
};

const parseNum = (text: string, pattern: RegExp, fallback: number) => {
  const parsed = Number(pattern.exec(text)?.[1]?.replaceAll(',', ''));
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
  const pricing = ctx.snapshotsById.get(PRICING);
  const api = ctx.snapshotsById.get(API);
  const sla = ctx.snapshotsById.get(SLA);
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

const stepState = (
  status: BranchInboxDecisionDisposition | undefined,
  fallback: string
) =>
  status === 'merged'
    ? 'Merged'
    : status === 'accepted'
      ? 'Approved'
      : status === 'rejected'
        ? 'Rejected'
        : fallback;

const DECISIONS: readonly BranchInboxDecision[] = [
  {
    agent: 'pricing-agent',
    docIds: [PRICING, API],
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
    docIds: [SLA],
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
      const snap = ctx.snapshotsById.get(SLA);
      return (
        <BranchDecisionRedlineEvidence
          after={snap?.after ?? EMPTY_DOC}
          before={snap?.before ?? EMPTY_DOC}
          lockedBlockIds={[LOCKED_CLAUSE]}
          note={ctx.comments.find(
            (c) => c.docId === SLA && c.status === 'open'
          )}
          plugins={PLUGINS}
        />
      );
    },
    title: 'Paid SLA uptime target to 99.95%',
  },
  {
    agent: 'release-agent',
    docIds: [NOTES],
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
            blockText(ctx.snapshotsById.get(NOTES)?.after, 'rn-price') ||
            (NOTES_LINES['rn-price'] ?? '')
          }
          onCancelEdit={ctx.onCloseEdit}
          onSaveDraft={(text) =>
            ctx.onUpdateDoc(
              NOTES,
              normalizeWithPlugins(
                toDoc({ 'rn-h': '## Release notes', 'rn-price': text })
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
              state: stepState(ctx.statusesById.get('pricing-limits'), 'Ready'),
            },
            {
              detail: 'docs/sla-terms.md (locked liability clause untouched)',
              label: `Publish ${m.slaUptime} paid SLA uptime commitment`,
              state: stepState(ctx.statusesById.get('sla-uptime'), 'Verified'),
            },
            {
              detail: 'docs/release-notes.md linked to Team plan pricing',
              label: 'Post January 1 billing notice for Team owners',
              state: stepState(ctx.statusesById.get('q1-rollout'), 'Scheduled'),
            },
          ]}
        />
      );
    },
    title: 'Q1 customer pricing rollout',
  },
];

const readSnapshots = ({ branch, workspace }: BranchReview) =>
  readBranchInboxSnapshots({
    branch,
    createdSummaries: CREATED_SUMMARIES,
    workspace,
  });

export default function BranchReviewInboxDemo() {
  const [review, setReview] = React.useState(createBranchReview);
  const [snapshots, setSnapshots] = React.useState(() => readSnapshots(review));
  const [round, setRound] = React.useState(0);

  useDestroyOnUnmount(review.workspace);
  useDestroyOnUnmount(review.branch);

  const refresh = (current: BranchReview = review) =>
    setSnapshots(readSnapshots(current));

  const applyBranchEdits = (
    updates: Readonly<Record<string, EditorDocumentValue>>
  ) => {
    let changed = false;
    for (const [docId, next] of Object.entries(updates)) {
      const current = review.branch.doc(docId as DocId).read.value();
      if (digestBranchDocument(current) === digestBranchDocument(next)) {
        continue;
      }
      review.branch.doc(docId as DocId).update.value.replace(next);
      changed = true;
    }
    if (changed) refresh();
  };

  const triggerConcurrentLiveEdit = (decisionId: string) => {
    if (decisionId === 'pricing-limits') {
      review.workspace
        .doc(PRICING)
        .editor()
        ?.update.value.replace(
          toDoc({
            ...SEEDS[0].live,
            'pr-team':
              'Acme Corp Team plan: $54 per seat per month, billed annually (finance draft).',
          })
        );
    } else if (decisionId === 'sla-uptime') {
      review.workspace
        .doc(SLA)
        .editor()
        ?.update.value.replace(
          toDoc({
            ...SEEDS[2].live,
            'sla-uptime':
              'Acme Corp targets 99.92% monthly uptime for paid plans (ops baseline).',
          })
        );
    } else {
      review.branch.doc(NOTES).update.value.replace(
        normalizeWithPlugins(
          toDoc({
            ...NOTES_LINES,
            'rn-price':
              'The Acme Corp Team plan moves to $59 per seat on January 15. See [pricing](pricing).',
          })
        )
      );
    }
    refresh();
    return decisionId === 'q1-rollout'
      ? 'Branch draft changed since review opened. Approval blocked until refreshed.'
      : 'Live workspace doc changed since review opened. Approval blocked until refreshed.';
  };

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col overflow-y-auto p-3 sm:p-4">
      <WorkspaceBranchInbox
        actions={
          <Button
            aria-label="Start over"
            onClick={() => {
              const next = createBranchReview();
              setReview(next);
              setSnapshots(readSnapshots(next));
              setRound((current) => current + 1);
            }}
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
        defaultComments={COMMENTS}
        defaultRefactorQuery={{ find: 'Acme Corp', replace: 'Plate Labs' }}
        key={round}
        onEditDocs={applyBranchEdits}
        onMerge={async (files) => {
          const result = await executeSelectiveBranchMerge({
            files,
            snapshots,
            sourceBranch: review.branch,
            workspace: review.workspace,
          });
          refresh();
          return result;
        }}
        onRebase={(files) => {
          const result = rebaseApprovedBranchFiles({
            files,
            sourceBranch: review.branch,
          });
          refresh();
          return result;
        }}
        onRefreshDecision={() => {
          const nextBranch = rebaseBranchOntoLive({
            branch: review.branch,
            createdSummaries: CREATED_SUMMARIES,
            workspace: review.workspace,
          });
          const nextReview = {
            branch: nextBranch,
            workspace: review.workspace,
          };
          setReview(nextReview);
          refresh(nextReview);
        }}
        onTriggerDecisionDrift={triggerConcurrentLiveEdit}
        plugins={PLUGINS}
        policy={POLICY}
        snapshots={snapshots}
      />
    </div>
  );
}
