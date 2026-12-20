'use client';

import { cn } from 'cn';
import {
  Check,
  Columns2,
  GitBranch,
  ListChecks,
  Lock,
  Pencil,
  RefreshCw,
  RotateCcw,
  Send,
  Table,
  TriangleAlert,
  Undo2,
  X,
} from 'lucide-react';
import {
  createEditor,
  type EditorDocumentValue,
  type SnapshotInput,
  type Value,
} from 'platejs';
import { LinkPlugin } from 'platejs/react';
import {
  createWorkspace,
  type DocId,
  type DocSummaryInput,
  parseDocId,
} from 'platejs/workspace';
import {
  type BranchInboxFileEntry,
  type BranchReviewComment,
  type BranchWriteSetPolicy,
  inspectLockedBlockIntegrity,
} from 'platejs/workspace/branch-inbox';
import { createWorkspaceBranch } from 'platejs/workspace/history';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { DocumentDiff } from '@/registry/components/editor/diff';
import { LockKit } from '@/registry/components/editor/lock';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import {
  type BranchInboxDocSnapshot,
  digestBranchDocument,
  executeSelectiveBranchMerge,
  readBranchInboxSnapshots,
  rebaseApprovedBranchFiles,
  WorkspaceBranchInbox,
} from '@/registry/components/editor/workspace-branch-inbox';

const PLUGINS = [
  ...BasicNodesKit,
  ...LockKit,
  LinkPlugin.configure({
    initialState: { allowedSchemes: ['http', 'https', 'mailto', 'doc'] },
  }),
];

// Each doc maps block ids to one line of text: `## ` starts a heading and
// `[label](doc-id)` links to another doc. The agent's edits spread over the
// live lines, so unchanged blocks keep their ids and order.
type Lines = Readonly<Record<string, string>>;

const LOCKED_CLAUSE = 'sla-liability';
const LINK_RE = /^(.*)\[(.+)\]\(([\w-]+)\)(.*)$/u;
const SEAT_COUNT = 120;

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
  const url = `doc://${link?.[3]}`;
  return {
    children: link
      ? [
          { text: link[1] ?? '' },
          { children: [{ text: link[2] ?? '' }], type: 'link', url },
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
  const value = editor.read.value();
  editor.destroy();
  return value;
};

const PRICING = parseDocId('pricing') as DocId;
const API = parseDocId('api-overview') as DocId;
const SLA = parseDocId('sla-terms') as DocId;
const COMP = parseDocId('private-comp') as DocId;
const NOTES = parseDocId('release-notes') as DocId;

const SEEDS: ReadonlyArray<
  Readonly<{
    edits: Lines;
    id: DocId;
    live: Lines;
    summary: DocSummaryInput;
  }>
> = [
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
];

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

type DecisionId = 'pricing-limits' | 'q1-rollout' | 'sla-uptime';
type DecisionDisposition = 'accepted' | 'pending' | 'rejected';
type DecisionEvidenceKind = 'doc-redline' | 'rollout-plan' | 'table-delta';
type DecisionFilter = 'all' | 'decided' | 'needs-you';
type DriftKind = 'branch-head' | 'live-base' | null;

interface DecisionSpec {
  readonly agent: string;
  readonly docIds: readonly DocId[];
  readonly evidenceKind: DecisionEvidenceKind;
  readonly evidenceLabel: string;
  readonly human: string;
  readonly id: DecisionId;
  readonly primaryPath: string;
  readonly rank: 1 | 2 | 3;
  readonly rankingReason: string;
  readonly title: string;
}

interface DecisionRevisionPin {
  readonly headDigest: string;
  readonly liveRevision: string;
}

interface DecisionHistoryEntry {
  readonly id: DecisionId;
  readonly nextStatus: DecisionDisposition;
  readonly previousStatus: DecisionDisposition;
}

const DECISIONS: readonly DecisionSpec[] = [
  {
    agent: 'pricing-agent',
    docIds: [PRICING, API],
    evidenceKind: 'table-delta',
    evidenceLabel: 'Table delta',
    human: 'maya',
    id: 'pricing-limits',
    primaryPath: 'docs/pricing.md',
    rank: 1,
    rankingReason:
      'Blocks Jan 1 billing notice and changes recurring seat revenue',
    title: 'Q1 Team pricing & API limits',
  },
  {
    agent: 'sla-agent',
    docIds: [SLA],
    evidenceKind: 'doc-redline',
    evidenceLabel: 'Doc redline',
    human: 'devon',
    id: 'sla-uptime',
    primaryPath: 'docs/sla-terms.md',
    rank: 2,
    rankingReason:
      'Raises paid SLA uptime beside locked liability clause after legal sign-off',
    title: 'Paid SLA uptime target to 99.95%',
  },
  {
    agent: 'release-agent',
    docIds: [NOTES],
    evidenceKind: 'rollout-plan',
    evidenceLabel: 'Rollout plan',
    human: 'sara',
    id: 'q1-rollout',
    primaryPath: 'docs/release-notes.md',
    rank: 3,
    rankingReason:
      'Publishes Jan 1 customer announcement once pricing and SLA settle',
    title: 'Q1 customer pricing rollout',
  },
];

const ROLLOUT_STEPS = [
  {
    detail: 'docs/pricing.md, docs/api-overview.md',
    label: 'Update pricing tiers and 1,200 rpm API limits',
    state: 'Ready',
  },
  {
    detail: 'docs/sla-terms.md (locked liability clause untouched)',
    label: 'Publish 99.95% paid SLA uptime commitment',
    state: 'Verified',
  },
  {
    detail: 'docs/release-notes.md linked to Team plan pricing',
    label: 'Post January 1 billing notice for Team owners',
    state: 'Scheduled',
  },
] as const;

const EMPTY_DOC: EditorDocumentValue = {
  children: [{ children: [{ text: '' }], type: 'paragraph' }],
};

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
    const head = toDoc({ ...live, ...edits }) as SnapshotInput;
    branch.doc(id).update.value.replace(head);
  }
  branch.create({
    id: NOTES,
    initialValue: normalizeWithPlugins(toDoc(NOTES_LINES)),
    summary: CREATED_SUMMARIES[NOTES],
  });
  return { branch, workspace };
};

type BranchReview = ReturnType<typeof createBranchReview>;

const rebaseBranchOntoLive = (current: BranchReview): BranchReview => {
  const prevDiff = current.branch.diff();
  const modifiedHeads = new Map<DocId, EditorDocumentValue>();
  for (const [docId, docDiff] of prevDiff.modified) {
    modifiedHeads.set(docId, docDiff.head);
  }
  const createdDocs = prevDiff.created.map((docId) => ({
    doc: current.branch.doc(docId).read.value(),
    docId,
  }));
  current.branch.destroy();
  const nextBranch = createWorkspaceBranch(current.workspace);
  for (const [docId, head] of modifiedHeads) {
    nextBranch.doc(docId).update.value.replace(head);
  }
  for (const { doc, docId } of createdDocs) {
    nextBranch.create({
      id: docId,
      initialValue: doc,
      summary: CREATED_SUMMARIES[docId],
    });
  }
  return { branch: nextBranch, workspace: current.workspace };
};

const readSnapshots = ({ branch, workspace }: BranchReview) =>
  readBranchInboxSnapshots({
    branch,
    createdSummaries: CREATED_SUMMARIES,
    workspace,
  });

const readLiveDoc = (
  review: BranchReview,
  docId: DocId
): EditorDocumentValue | null =>
  review.workspace.doc(docId).editor()?.read.value() ?? null;

const readBranchDoc = (
  review: BranchReview,
  docId: DocId
): EditorDocumentValue | null => {
  try {
    return review.branch.doc(docId).read.value();
  } catch {
    return null;
  }
};

const readBlockText = (
  doc: EditorDocumentValue | null,
  blockId: string
): string => {
  if (!doc) return '';
  const block = doc.children.find(
    (child) =>
      typeof child === 'object' &&
      child !== null &&
      'id' in child &&
      child.id === blockId
  );
  if (!block || !('children' in block) || !Array.isArray(block.children)) {
    return '';
  }
  const extract = (nodes: readonly unknown[]): string =>
    nodes
      .map((node) => {
        if (typeof node !== 'object' || node === null) return '';
        if ('text' in node && typeof node.text === 'string') return node.text;
        if ('children' in node && Array.isArray(node.children)) {
          return extract(node.children);
        }
        return '';
      })
      .join('');
  return extract(block.children);
};

const parseNumberMatch = (
  text: string,
  pattern: RegExp,
  fallback: number
): number => {
  const match = pattern.exec(text);
  if (!match?.[1]) return fallback;
  const parsed = Number(match[1].replaceAll(',', ''));
  return Number.isFinite(parsed) ? parsed : fallback;
};

const formatUsd = (amount: number) =>
  `$${Math.round(amount).toLocaleString('en-US')}`;

const computeDecisionRevision = (
  review: BranchReview,
  snapshots: readonly BranchInboxDocSnapshot[],
  docIds: readonly DocId[]
): DecisionRevisionPin & { readonly parentChanged: boolean } => {
  const branchDiff = review.branch.diff();
  const snapById = new Map(snapshots.map((snap) => [snap.docId, snap]));
  let parentChanged = false;
  const liveParts: string[] = [];
  const headParts: string[] = [];

  for (const docId of docIds) {
    const liveDoc = readLiveDoc(review, docId);
    const snap = snapById.get(docId);
    const branchDoc = snap?.after ?? readBranchDoc(review, docId);
    if (branchDiff.modified.get(docId)?.parentChanged) {
      parentChanged = true;
    }
    liveParts.push(`${docId}:${digestBranchDocument(liveDoc)}`);
    headParts.push(
      `${docId}:${snap?.headDigest ?? digestBranchDocument(branchDoc)}`
    );
  }

  return {
    headDigest: headParts.join('|'),
    liveRevision: liveParts.join('|'),
    parentChanged,
  };
};

const createInitialPins = (
  review: BranchReview,
  snapshots: readonly BranchInboxDocSnapshot[]
): Record<DecisionId, DecisionRevisionPin> => {
  const pins = {} as Record<DecisionId, DecisionRevisionPin>;
  for (const decision of DECISIONS) {
    const rev = computeDecisionRevision(review, snapshots, decision.docIds);
    pins[decision.id] = {
      headDigest: rev.headDigest,
      liveRevision: rev.liveRevision,
    };
  }
  return pins;
};

const shortHash = (value: string) => {
  const segment = value.split(':')[1] ?? value;
  return segment.slice(0, 6);
};

const INITIAL_DISPOSITIONS: Record<DecisionId, DecisionDisposition> = {
  'pricing-limits': 'pending',
  'q1-rollout': 'pending',
  'sla-uptime': 'pending',
};

function EvidenceKindIcon({ kind }: { kind: DecisionEvidenceKind }) {
  if (kind === 'table-delta') {
    return <Table className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (kind === 'doc-redline') {
    return <Columns2 className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  return <Send className="size-3.5 shrink-0 text-muted-foreground" />;
}

function DecisionStatusBadge({
  disposition,
  isStale,
}: {
  disposition: DecisionDisposition;
  isStale: boolean;
}) {
  if (isStale) {
    return (
      <span
        className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300"
        data-slot="decision-status-badge"
        data-state="stale"
      >
        Stale
      </span>
    );
  }
  if (disposition === 'accepted') {
    return (
      <span
        className="shrink-0 rounded-full bg-emerald-500/12 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400"
        data-slot="decision-status-badge"
        data-state="accepted"
      >
        Accepted
      </span>
    );
  }
  if (disposition === 'rejected') {
    return (
      <span
        className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground line-through"
        data-slot="decision-status-badge"
        data-state="rejected"
      >
        Rejected
      </span>
    );
  }
  return (
    <span
      className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary"
      data-slot="decision-status-badge"
      data-state="pending"
    >
      Pending
    </span>
  );
}

function PricingTableDeltaEvidence({
  apiAfter,
  apiBefore,
  pricingAfter,
  pricingBefore,
}: {
  apiAfter: EditorDocumentValue | null;
  apiBefore: EditorDocumentValue | null;
  pricingAfter: EditorDocumentValue | null;
  pricingBefore: EditorDocumentValue | null;
}) {
  const beforeSeat = parseNumberMatch(
    readBlockText(pricingBefore, 'pr-team'),
    /\$(\d+(?:,\d+)*)/u,
    49
  );
  const afterSeat = parseNumberMatch(
    readBlockText(pricingAfter, 'pr-team'),
    /\$(\d+(?:,\d+)*)/u,
    59
  );
  const seatDelta = afterSeat - beforeSeat;
  const seatPct =
    beforeSeat > 0 ? Math.round((seatDelta / beforeSeat) * 1000) / 10 : 0;
  const beforeArr = beforeSeat * SEAT_COUNT * 12;
  const afterArr = afterSeat * SEAT_COUNT * 12;
  const arrDelta = afterArr - beforeArr;

  const beforeRate = parseNumberMatch(
    readBlockText(apiBefore, 'api-rate'),
    /(\d+(?:,\d+)*)\s+requests/u,
    600
  );
  const afterRate = parseNumberMatch(
    readBlockText(apiAfter, 'api-rate'),
    /(\d+(?:,\d+)*)\s+requests/u,
    1200
  );
  const afterBurst = parseNumberMatch(
    readBlockText(apiAfter, 'api-burst'),
    /(\d+(?:,\d+)*)\s+requests/u,
    2000
  );

  const rows = [
    {
      after: `$${afterSeat}/mo`,
      before: `$${beforeSeat}/mo`,
      delta: `${seatDelta >= 0 ? '+' : ''}$${seatDelta} (${seatPct >= 0 ? '+' : ''}${seatPct}%)`,
      field: 'Team seat price',
      source: 'docs/pricing.md',
    },
    {
      after: `${formatUsd(afterArr)}/yr`,
      before: `${formatUsd(beforeArr)}/yr`,
      delta: `${arrDelta >= 0 ? '+' : ''}${formatUsd(arrDelta)}/yr`,
      field: `Annual ARR (${SEAT_COUNT} seats)`,
      source: 'Recalculated',
    },
    {
      after: `${afterRate.toLocaleString('en-US')} rpm`,
      before: `${beforeRate.toLocaleString('en-US')} rpm`,
      delta:
        beforeRate > 0
          ? `${(afterRate / beforeRate).toFixed(1)}x limit`
          : 'Updated',
      field: 'API rate limit',
      source: 'docs/api-overview.md',
    },
    {
      after: `${afterBurst.toLocaleString('en-US')} req / 10s`,
      before: 'None',
      delta: 'Added row',
      field: 'Burst allowance',
      source: 'docs/api-overview.md',
    },
  ];

  return (
    <div className="flex flex-col gap-3" data-slot="decision-evidence-table">
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[320px] border-collapse text-left text-xs">
          <thead className="border-b border-border bg-muted/50 text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Metric</th>
              <th className="px-3 py-2 font-medium">Live</th>
              <th className="px-3 py-2 font-medium">Proposed</th>
              <th className="px-3 py-2 text-right font-medium">Delta</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <tr key={row.field}>
                <td className="px-3 py-2">
                  <div className="font-medium text-foreground">{row.field}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {row.source}
                  </div>
                </td>
                <td className="px-3 py-2 font-mono text-muted-foreground tabular-nums line-through">
                  {row.before}
                </td>
                <td className="bg-emerald-500/8 px-3 py-2 font-mono font-medium text-emerald-700 tabular-nums dark:text-emerald-400">
                  {row.after}
                </td>
                <td className="px-3 py-2 text-right font-mono font-medium text-foreground tabular-nums">
                  {row.delta}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/8 px-2 py-1 text-amber-800 dark:text-amber-300">
          Maya requested: Hold Team plan at $49 until the January notice goes
          out.
        </span>
        <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-1">
          <Lock className="size-3 shrink-0" />
          hr/private-comp.md fenced out
        </span>
      </div>
    </div>
  );
}

function SlaRedlineEvidence({
  after,
  before,
}: {
  after: EditorDocumentValue;
  before: EditorDocumentValue;
}) {
  const integrity = inspectLockedBlockIntegrity(before, after, [LOCKED_CLAUSE]);

  return (
    <div
      className="flex flex-col gap-2.5"
      data-slot="decision-evidence-redline"
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-medium',
            integrity.ok
              ? 'border-emerald-500/30 bg-emerald-500/8 text-emerald-700 dark:text-emerald-400'
              : 'border-destructive/30 bg-destructive/10 text-destructive'
          )}
        >
          <Lock className="size-3 shrink-0" />
          {integrity.ok
            ? 'Locked clause intact (sla-liability)'
            : 'Locked clause changed'}
        </span>
        <span className="text-muted-foreground">
          Legal sign-off recorded by devon
        </span>
      </div>
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        <DocumentDiff
          after={after}
          afterLabel="Proposed"
          before={before}
          beforeLabel="Live"
          className="max-h-[260px] overflow-y-auto p-3"
          key={`${digestBranchDocument(before)}:${digestBranchDocument(after)}`}
          plugins={PLUGINS}
        />
      </div>
    </div>
  );
}

function RolloutPlanEvidence({
  editing,
  noteDraft,
  noteText,
  onCancelEdit,
  onChangeDraft,
  onSaveEdit,
}: {
  editing: boolean;
  noteDraft: string;
  noteText: string;
  onCancelEdit: () => void;
  onChangeDraft: (value: string) => void;
  onSaveEdit: () => void;
}) {
  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-3"
      data-slot="decision-evidence-rollout"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold tracking-tight text-foreground">
          Review the plan
        </span>
        <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
          3 steps
        </span>
      </div>

      <ol className="flex flex-col gap-2">
        {ROLLOUT_STEPS.map((step, index) => (
          <li
            className="flex items-start gap-2.5 rounded-md border border-border bg-background px-2.5 py-2 text-xs"
            key={step.label}
          >
            <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-[11px] font-semibold text-foreground">
              {index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">{step.label}</div>
              <div className="text-[11px] text-muted-foreground">
                {step.detail}
              </div>
            </div>
            <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              {step.state}
            </span>
          </li>
        ))}
      </ol>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div className="rounded-md border border-border bg-background px-2.5 py-2">
          <div className="text-[11px] text-muted-foreground">Audience</div>
          <div className="text-xs font-medium text-foreground">
            1,420 Team workspaces
          </div>
        </div>
        <div className="rounded-md border border-border bg-background px-2.5 py-2">
          <div className="text-[11px] text-muted-foreground">
            Run cost &amp; impact
          </div>
          <div className="text-xs font-medium text-foreground tabular-nums">
            $0.14 run · +$14.4k/yr ARR
          </div>
        </div>
        <div className="rounded-md border border-border bg-background px-2.5 py-2">
          <div className="text-[11px] text-muted-foreground">Rollback</div>
          <div className="text-xs font-medium text-foreground">
            1-click branch revert
          </div>
        </div>
      </div>

      {editing ? (
        <div className="flex flex-col gap-2 rounded-md border border-primary/30 bg-background p-2.5">
          <label
            className="text-xs font-medium text-foreground"
            htmlFor="rollout-note-editor"
          >
            Release announcement draft (docs/release-notes.md)
          </label>
          <textarea
            className="min-h-16 w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            id="rollout-note-editor"
            onChange={(event) => onChangeDraft(event.target.value)}
            value={noteDraft}
          />
          <div className="flex items-center justify-end gap-1.5">
            <Button onClick={onCancelEdit} size="xs" variant="ghost">
              Cancel
            </Button>
            <Button disabled={!noteDraft.trim()} onClick={onSaveEdit} size="xs">
              Save draft
            </Button>
          </div>
        </div>
      ) : (
        <div className="rounded-md border border-border bg-background px-2.5 py-2 text-xs">
          <div className="mb-0.5 text-[11px] font-medium text-muted-foreground">
            Release note copy
          </div>
          <p className="text-foreground">{noteText}</p>
        </div>
      )}
    </div>
  );
}

export default function BranchReviewInboxDemo() {
  const [review, setReview] = React.useState(createBranchReview);
  const [snapshots, setSnapshots] = React.useState(() => readSnapshots(review));
  const [round, setRound] = React.useState(0);
  const [liveTick, setLiveTick] = React.useState(0);
  const [selectedDecisionId, setSelectedDecisionId] =
    React.useState<DecisionId>('pricing-limits');
  const [filter, setFilter] = React.useState<DecisionFilter>('all');
  const [dispositions, setDispositions] =
    React.useState<Record<DecisionId, DecisionDisposition>>(
      INITIAL_DISPOSITIONS
    );
  const [pins, setPins] = React.useState<
    Record<DecisionId, DecisionRevisionPin>
  >(() => createInitialPins(review, readSnapshots(review)));
  const [history, setHistory] = React.useState<readonly DecisionHistoryEntry[]>(
    []
  );
  const [inboxNotice, setInboxNotice] = React.useState<Readonly<{
    message: string;
    tone: 'error' | 'success';
  }> | null>(null);
  const [editingRollout, setEditingRollout] = React.useState(false);
  const [rolloutDraft, setRolloutDraft] = React.useState(
    NOTES_LINES['rn-price'] ?? ''
  );

  const refresh = () => {
    setSnapshots(readSnapshots(review));
    setLiveTick((tick) => tick + 1);
  };

  const applyBranchEdits = (
    updates: Readonly<Record<string, EditorDocumentValue>>
  ) => {
    let changed = false;
    for (const [docId, next] of Object.entries(updates)) {
      const current = readBranchDoc(review, docId as DocId);
      if (digestBranchDocument(current) === digestBranchDocument(next)) {
        continue;
      }
      review.branch.doc(docId as DocId).update.value.replace(next);
      changed = true;
    }
    if (changed) refresh();
  };

  const startOver = () => {
    review.branch.destroy();
    review.workspace.destroy();
    const next = createBranchReview();
    const nextSnapshots = readSnapshots(next);
    setReview(next);
    setSnapshots(nextSnapshots);
    setPins(createInitialPins(next, nextSnapshots));
    setDispositions(INITIAL_DISPOSITIONS);
    setHistory([]);
    setSelectedDecisionId('pricing-limits');
    setFilter('all');
    setInboxNotice(null);
    setEditingRollout(false);
    setRolloutDraft(NOTES_LINES['rn-price'] ?? '');
    setRound((current) => current + 1);
    setLiveTick(0);
  };

  const revisions = React.useMemo(() => {
    void liveTick;
    const map = {} as Record<
      DecisionId,
      DecisionRevisionPin & { readonly drift: DriftKind }
    >;
    for (const decision of DECISIONS) {
      const current = computeDecisionRevision(
        review,
        snapshots,
        decision.docIds
      );
      const pin = pins[decision.id];
      let drift: DriftKind = null;
      if (current.liveRevision !== pin.liveRevision || current.parentChanged) {
        drift = 'live-base';
      } else if (current.headDigest !== pin.headDigest) {
        drift = 'branch-head';
      }
      map[decision.id] = {
        drift,
        headDigest: current.headDigest,
        liveRevision: current.liveRevision,
      };
    }
    return map;
  }, [liveTick, pins, review, snapshots]);

  const effectiveDisposition = (id: DecisionId): DecisionDisposition =>
    revisions[id].drift && dispositions[id] === 'accepted'
      ? 'pending'
      : dispositions[id];

  const counts = {
    accepted: DECISIONS.filter(
      (decision) => effectiveDisposition(decision.id) === 'accepted'
    ).length,
    pending: DECISIONS.filter(
      (decision) => effectiveDisposition(decision.id) === 'pending'
    ).length,
    rejected: DECISIONS.filter(
      (decision) => effectiveDisposition(decision.id) === 'rejected'
    ).length,
    stale: DECISIONS.filter((decision) => revisions[decision.id].drift !== null)
      .length,
  };

  const visibleDecisions = DECISIONS.filter((decision) => {
    const status = effectiveDisposition(decision.id);
    if (filter === 'needs-you') {
      return status === 'pending' || revisions[decision.id].drift !== null;
    }
    if (filter === 'decided') {
      return status !== 'pending' && revisions[decision.id].drift === null;
    }
    return true;
  });

  const activeDecision =
    DECISIONS.find((decision) => decision.id === selectedDecisionId) ??
    DECISIONS[0];
  const activeRevision = revisions[activeDecision.id];
  const activeDrift = activeRevision.drift;
  const activeStatus = effectiveDisposition(activeDecision.id);

  const decide = (id: DecisionId, nextStatus: DecisionDisposition) => {
    if (nextStatus === 'accepted' && revisions[id].drift !== null) {
      setInboxNotice({
        message:
          'Stale revision detected. Refresh the diff before approving this decision.',
        tone: 'error',
      });
      return;
    }
    const previousStatus = effectiveDisposition(id);
    if (previousStatus === nextStatus) return;

    setDispositions((prev) => ({ ...prev, [id]: nextStatus }));
    setHistory((prev) => [...prev, { id, nextStatus, previousStatus }]);
    const label = DECISIONS.find((item) => item.id === id)?.title ?? id;
    setInboxNotice({
      message:
        nextStatus === 'accepted'
          ? `Accepted "${label}".`
          : nextStatus === 'rejected'
            ? `Rejected "${label}".`
            : `Restored "${label}" to pending.`,
      tone: 'success',
    });
  };

  const undoDecision = (id?: DecisionId) => {
    const targetEntry = id
      ? [...history].reverse().find((entry) => entry.id === id)
      : history.at(-1);

    if (targetEntry) {
      const idx = history.lastIndexOf(targetEntry);
      setDispositions((prev) => ({
        ...prev,
        [targetEntry.id]: targetEntry.previousStatus,
      }));
      setHistory((prev) => prev.filter((_, index) => index !== idx));
      const label =
        DECISIONS.find((item) => item.id === targetEntry.id)?.title ??
        targetEntry.id;
      setInboxNotice({
        message: `Undid ${targetEntry.nextStatus} on "${label}".`,
        tone: 'success',
      });
      return;
    }

    if (id && dispositions[id] !== 'pending') {
      setDispositions((prev) => ({ ...prev, [id]: 'pending' }));
      const label = DECISIONS.find((item) => item.id === id)?.title ?? id;
      setInboxNotice({
        message: `Undid decision on "${label}".`,
        tone: 'success',
      });
    }
  };

  const triggerConcurrentLiveEdit = (decisionId: DecisionId) => {
    if (decisionId === 'pricing-limits') {
      const liveDoc = readLiveDoc(review, PRICING);
      if (liveDoc) {
        const nextLive = toDoc({
          'pr-h': '## Pricing',
          'pr-team':
            'Acme Corp Team plan: $54 per seat per month, billed annually (finance draft).',
          'pr-ent': 'Enterprise: custom pricing with SSO and audit logs.',
        });
        review.workspace.doc(PRICING).editor()?.update.value.replace(nextLive);
      }
    } else if (decisionId === 'sla-uptime') {
      const liveDoc = readLiveDoc(review, SLA);
      if (liveDoc) {
        const nextLive = toDoc({
          'sla-h': '## SLA terms',
          'sla-uptime':
            'Acme Corp targets 99.92% monthly uptime for paid plans (ops baseline).',
          [LOCKED_CLAUSE]:
            'Liability for downtime is capped at the fees Acme Corp customers paid in the prior 12 months.',
        });
        review.workspace.doc(SLA).editor()?.update.value.replace(nextLive);
      }
    } else {
      const nextBranch = normalizeWithPlugins(
        toDoc({
          'rn-h': '## Release notes',
          'rn-price':
            'The Acme Corp Team plan moves to $59 per seat on January 15. See [pricing](pricing).',
        })
      );
      review.branch.doc(NOTES).update.value.replace(nextBranch);
      setRolloutDraft(
        'The Acme Corp Team plan moves to $59 per seat on January 15. See [pricing](pricing).'
      );
    }

    setDispositions((prev) =>
      prev[decisionId] === 'accepted'
        ? { ...prev, [decisionId]: 'pending' }
        : prev
    );
    refresh();
    setInboxNotice({
      message:
        decisionId === 'q1-rollout'
          ? 'Branch draft changed since review opened. Approval blocked until refreshed.'
          : 'Live workspace doc changed since review opened. Approval blocked until refreshed.',
      tone: 'error',
    });
  };

  const refreshDecisionRevision = (decisionId: DecisionId) => {
    const decision = DECISIONS.find((item) => item.id === decisionId);
    if (!decision) return;
    const nextReview =
      revisions[decisionId].drift === 'live-base'
        ? rebaseBranchOntoLive(review)
        : review;
    if (nextReview !== review) {
      setReview(nextReview);
    }
    const nextSnapshots = readSnapshots(nextReview);
    setSnapshots(nextSnapshots);
    const updated = computeDecisionRevision(
      nextReview,
      nextSnapshots,
      decision.docIds
    );
    setPins((prev) => ({
      ...prev,
      [decisionId]: {
        headDigest: updated.headDigest,
        liveRevision: updated.liveRevision,
      },
    }));
    setLiveTick((tick) => tick + 1);
    setInboxNotice({
      message: `Refreshed "${decision.title}" to latest revision. Ready to review.`,
      tone: 'success',
    });
  };

  const saveRolloutEdit = () => {
    const trimmed = rolloutDraft.trim();
    if (!trimmed) return;
    const nextDoc = normalizeWithPlugins(
      toDoc({
        'rn-h': '## Release notes',
        'rn-price': trimmed,
      })
    );
    review.branch.doc(NOTES).update.value.replace(nextDoc);
    const nextSnapshots = readSnapshots(review);
    setSnapshots(nextSnapshots);
    const updated = computeDecisionRevision(review, nextSnapshots, [NOTES]);
    setPins((prev) => ({
      ...prev,
      'q1-rollout': {
        headDigest: updated.headDigest,
        liveRevision: updated.liveRevision,
      },
    }));
    setEditingRollout(false);
    setLiveTick((tick) => tick + 1);
    setInboxNotice({
      message: 'Updated rollout release note draft in docs/release-notes.md.',
      tone: 'success',
    });
  };

  const applyAcceptedDecisions = async () => {
    const accepted = DECISIONS.filter(
      (decision) => effectiveDisposition(decision.id) === 'accepted'
    );
    if (accepted.length === 0) {
      setInboxNotice({
        message: 'Accept at least one fresh decision first.',
        tone: 'error',
      });
      return;
    }
    const approvedDocIds = new Set(accepted.flatMap((item) => item.docIds));
    const mergeEntries: BranchInboxFileEntry[] = snapshots.map((snap) => ({
      addedCount: 0,
      baseRevision: snap.baseRevision ?? digestBranchDocument(snap.before),
      changeKind: snap.changeKind,
      cloudSafePrivate: snap.cloudSafePrivate,
      disposition: approvedDocIds.has(snap.docId as DocId)
        ? 'approved'
        : snap.cloudSafePrivate
          ? 'blocked'
          : 'pending',
      docId: snap.docId,
      headDigest: snap.headDigest ?? digestBranchDocument(snap.after),
      hunkCount: 1,
      locked: snap.locked,
      path: snap.path,
      readOnly: snap.readOnly,
      removedCount: 0,
      title: snap.title,
    }));

    const result = await executeSelectiveBranchMerge({
      files: mergeEntries,
      snapshots,
      sourceBranch: review.branch,
      workspace: review.workspace,
    });
    refresh();
    if (result.status === 'merged') {
      setInboxNotice({
        message: `Applied ${accepted.length} accepted ${accepted.length === 1 ? 'decision' : 'decisions'} (${result.mergedDocIds.length} ${result.mergedDocIds.length === 1 ? 'doc' : 'docs'} merged).`,
        tone: 'success',
      });
    } else if (result.status === 'empty') {
      setInboxNotice({
        message: 'Selected decisions are already merged.',
        tone: 'success',
      });
    } else {
      setInboxNotice({ message: result.message, tone: 'error' });
    }
  };

  const pricingLive = readLiveDoc(review, PRICING);
  const pricingBranch = readBranchDoc(review, PRICING);
  const apiLive = readLiveDoc(review, API);
  const apiBranch = readBranchDoc(review, API);
  const slaLive = readLiveDoc(review, SLA) ?? EMPTY_DOC;
  const slaBranch = readBranchDoc(review, SLA) ?? EMPTY_DOC;
  const notesBranch = readBranchDoc(review, NOTES);
  const liveNoteText =
    readBlockText(notesBranch, 'rn-price') || (NOTES_LINES['rn-price'] ?? '');

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col gap-4 overflow-y-auto p-3 sm:p-4">
      <section
        aria-label="Visual agent decision inbox"
        className="flex shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-xs"
        data-slot="agent-decision-inbox"
      >
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <ListChecks className="size-4 shrink-0 text-muted-foreground" />
            <h2 className="text-sm font-semibold">Agent decision inbox</h2>
            <span
              className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium whitespace-nowrap text-muted-foreground tabular-nums"
              data-slot="decision-counts"
            >
              {counts.pending} pending · {counts.accepted} accepted ·{' '}
              {counts.rejected} rejected
            </span>
          </div>

          <div
            className="flex items-center gap-1"
            role="tablist"
            aria-label="Decision queue filter"
          >
            {(
              [
                ['all', `All (${DECISIONS.length})`],
                ['needs-you', `Needs you (${counts.pending})`],
                ['decided', `Decided (${counts.accepted + counts.rejected})`],
              ] as const
            ).map(([value, label]) => (
              <button
                aria-selected={filter === value}
                className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground aria-selected:bg-accent aria-selected:font-medium aria-selected:text-foreground"
                key={value}
                onClick={() => setFilter(value)}
                role="tab"
                type="button"
              >
                {label}
              </button>
            ))}
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button
              aria-label="Undo last decision"
              data-slot="decision-undo-last"
              disabled={history.length === 0}
              onClick={() => undoDecision()}
              size="sm"
              variant="outline"
            >
              <Undo2 />
              Undo
            </Button>
            <Button
              data-slot="decision-apply-accepted"
              disabled={counts.accepted === 0}
              onClick={() => void applyAcceptedDecisions()}
              size="sm"
            >
              <GitBranch />
              Apply accepted ({counts.accepted})
            </Button>
          </div>
        </header>

        {inboxNotice && (
          <div
            aria-live="polite"
            className={cn(
              'flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs',
              inboxNotice.tone === 'success'
                ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                : 'bg-amber-500/10 text-amber-800 dark:text-amber-300'
            )}
            data-slot="decision-inbox-notice"
            role="status"
          >
            <span className="min-w-0 flex-1">{inboxNotice.message}</span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
          <ul
            aria-label="Ranked pending decisions"
            className="flex flex-col divide-y divide-border border-b border-border lg:border-r lg:border-b-0"
            data-slot="decision-queue"
          >
            {visibleDecisions.map((decision) => {
              const status = effectiveDisposition(decision.id);
              const isStale = revisions[decision.id].drift !== null;
              const isSelected = activeDecision.id === decision.id;

              return (
                <li key={decision.id}>
                  <button
                    aria-current={isSelected ? 'true' : undefined}
                    className={cn(
                      'flex w-full flex-col gap-1.5 px-3 py-2.5 text-left transition-colors hover:bg-accent/50',
                      isSelected && 'bg-accent/70'
                    )}
                    data-decision-id={decision.id}
                    data-slot="decision-queue-item"
                    data-state={isStale ? 'stale' : status}
                    onClick={() => {
                      setSelectedDecisionId(decision.id);
                      if (decision.id !== 'q1-rollout') {
                        setEditingRollout(false);
                      }
                    }}
                    type="button"
                  >
                    <div className="flex items-center gap-2">
                      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm bg-muted font-mono text-[11px] font-semibold text-foreground">
                        #{decision.rank}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                        {decision.title}
                      </span>
                      <DecisionStatusBadge
                        disposition={status}
                        isStale={isStale}
                      />
                    </div>
                    <p
                      className="line-clamp-1 text-xs text-muted-foreground"
                      data-slot="decision-ranking-reason"
                    >
                      {decision.rankingReason}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span
                        className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 font-mono text-foreground"
                        data-slot="decision-attribution"
                      >
                        {decision.agent} via {decision.human}
                      </span>
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        <EvidenceKindIcon kind={decision.evidenceKind} />
                        {decision.evidenceLabel}
                      </span>
                    </div>
                  </button>
                </li>
              );
            })}
            {visibleDecisions.length === 0 && (
              <li className="px-3 py-6 text-center text-xs text-muted-foreground">
                No decisions in this filter.
              </li>
            )}
          </ul>

          <div
            className="flex min-w-0 flex-col justify-between"
            data-decision-id={activeDecision.id}
            data-slot="decision-stage"
          >
            <div className="flex flex-col gap-3 p-3 sm:p-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[11px] font-semibold">
                      #{activeDecision.rank}
                    </span>
                    <h3 className="text-sm font-semibold text-foreground">
                      {activeDecision.title}
                    </h3>
                    <span
                      className="inline-flex items-center rounded-full border border-border bg-muted/50 px-2 py-0.5 font-mono text-[11px] whitespace-nowrap text-foreground"
                      data-slot="decision-stage-attribution"
                    >
                      {activeDecision.agent} via {activeDecision.human}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {activeDecision.rankingReason}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      'rounded-md border px-2 py-0.5 font-mono text-[11px]',
                      activeDrift
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                        : 'border-border bg-muted/40 text-muted-foreground'
                    )}
                    data-slot="decision-revision-badge"
                    data-stale={activeDrift ? 'true' : 'false'}
                  >
                    {activeDrift
                      ? 'Stale revision'
                      : `rev ${shortHash(activeRevision.headDigest)}`}
                  </span>
                  <Button
                    aria-label={`Pull live edit on ${activeDecision.title}`}
                    data-slot="decision-trigger-drift"
                    onClick={() => triggerConcurrentLiveEdit(activeDecision.id)}
                    size="xs"
                    variant="outline"
                  >
                    <RefreshCw />
                    Pull live edit
                  </Button>
                </div>
              </div>

              {activeDrift && (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
                  data-slot="decision-drift-banner"
                  role="alert"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <TriangleAlert className="size-4 shrink-0" />
                    <span>
                      {activeDrift === 'live-base'
                        ? 'Live base revision moved since this decision opened. Approval is blocked until you refresh.'
                        : 'Branch draft changed since this decision opened. Approval is blocked until you refresh.'}
                    </span>
                  </div>
                  <Button
                    data-slot="decision-refresh-revision"
                    onClick={() => refreshDecisionRevision(activeDecision.id)}
                    size="xs"
                    variant="outline"
                  >
                    <RefreshCw />
                    Refresh diff
                  </Button>
                </div>
              )}

              {activeDecision.evidenceKind === 'table-delta' && (
                <PricingTableDeltaEvidence
                  apiAfter={apiBranch}
                  apiBefore={apiLive}
                  pricingAfter={pricingBranch}
                  pricingBefore={pricingLive}
                />
              )}

              {activeDecision.evidenceKind === 'doc-redline' && (
                <SlaRedlineEvidence after={slaBranch} before={slaLive} />
              )}

              {activeDecision.evidenceKind === 'rollout-plan' && (
                <RolloutPlanEvidence
                  editing={editingRollout}
                  noteDraft={rolloutDraft}
                  noteText={liveNoteText}
                  onCancelEdit={() => {
                    setRolloutDraft(liveNoteText);
                    setEditingRollout(false);
                  }}
                  onChangeDraft={setRolloutDraft}
                  onSaveEdit={saveRolloutEdit}
                />
              )}
            </div>

            <footer
              className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/20 px-3 py-2.5 sm:px-4"
              data-slot="decision-footer"
            >
              <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                {activeDecision.evidenceKind === 'rollout-plan' ? (
                  <Button
                    data-slot="decision-edit-plan"
                    onClick={() => {
                      setRolloutDraft(liveNoteText);
                      setEditingRollout((open) => !open);
                    }}
                    size="sm"
                    variant="outline"
                  >
                    <Pencil />
                    Edit
                  </Button>
                ) : (
                  <MiddleTruncate className="max-w-[200px] font-mono text-xs text-muted-foreground">
                    {activeDecision.primaryPath}
                  </MiddleTruncate>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {activeStatus !== 'pending' && !activeDrift && (
                  <Button
                    data-slot="decision-undo"
                    onClick={() => undoDecision(activeDecision.id)}
                    size="sm"
                    variant="ghost"
                  >
                    <Undo2 />
                    Undo
                  </Button>
                )}
                <Button
                  data-slot="decision-reject"
                  onClick={() => decide(activeDecision.id, 'rejected')}
                  size="sm"
                  variant={
                    activeStatus === 'rejected' ? 'secondary' : 'outline'
                  }
                >
                  <X />
                  {activeStatus === 'rejected' ? 'Rejected' : 'Reject'}
                </Button>
                <Button
                  data-slot="decision-approve"
                  data-stale={activeDrift ? 'true' : 'false'}
                  disabled={activeDrift !== null}
                  onClick={() => decide(activeDecision.id, 'accepted')}
                  size="sm"
                  variant={
                    activeStatus === 'accepted' ? 'secondary' : 'default'
                  }
                >
                  <Check />
                  {activeStatus === 'accepted' ? 'Approved' : 'Approve'}
                </Button>
              </div>
            </footer>
          </div>
        </div>
      </section>

      <WorkspaceBranchInbox
        actions={
          <Button
            aria-label="Start over"
            onClick={startOver}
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
        defaultComments={COMMENTS}
        defaultRefactorQuery={{ find: 'Acme Corp', replace: 'Plate Labs' }}
        key={round}
        onEditDocs={applyBranchEdits}
        onMerge={async (files) => {
          const { branch, workspace } = review;
          const result = await executeSelectiveBranchMerge({
            files,
            snapshots,
            sourceBranch: branch,
            workspace,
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
        plugins={PLUGINS}
        policy={POLICY}
        snapshots={snapshots}
      />
    </div>
  );
}
