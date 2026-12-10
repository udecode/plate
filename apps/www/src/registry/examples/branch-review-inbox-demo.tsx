'use client';

import { RotateCcw } from 'lucide-react';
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
import type {
  BranchReviewComment,
  BranchWriteSetPolicy,
} from 'platejs/workspace/branch-inbox';
import { createWorkspaceBranch } from 'platejs/workspace/history';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { LockKit } from '@/registry/components/editor/lock';
import {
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
    initialValue: toDoc(NOTES_LINES),
    summary: CREATED_SUMMARIES[NOTES],
  });
  return { branch, workspace };
};

type BranchReview = ReturnType<typeof createBranchReview>;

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

  const refresh = () => setSnapshots(readSnapshots(review));

  const applyBranchEdits = (
    updates: Readonly<Record<string, EditorDocumentValue>>
  ) => {
    for (const [docId, next] of Object.entries(updates)) {
      review.branch.doc(docId as DocId).update.value.replace(next);
    }
    refresh();
  };

  const startOver = () => {
    review.branch.destroy();
    review.workspace.destroy();
    const next = createBranchReview();
    setReview(next);
    setSnapshots(readSnapshots(next));
    setRound(round + 1);
  };

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col p-3 sm:p-4">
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
        className="min-h-[640px] flex-1"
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
