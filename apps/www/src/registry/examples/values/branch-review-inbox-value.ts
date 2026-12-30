import {
  createEditor,
  type DocumentJSON,
  type NodeJSON,
  type Plugin,
  rootsReplace,
  valueOf,
} from 'platejs';
import {
  createWorkspace,
  createWorkspaceBranch,
  type DocId,
  type DocSummaryInput,
  parseDocId,
  type Workspace,
  type WorkspaceBranch,
} from 'platejs/labs/workspace';
import type {
  BranchReviewComment,
  BranchWriteSetPolicy,
} from 'platejs/labs/workspace/branch-inbox';

type BlockLines = ReadonlyArray<readonly [string, string]>;

export const LOCKED_CLAUSE = 'sla-liability';
export const SEAT_COUNT = 120;

export const PRICING_DOC_ID = parseDocId('pricing') as DocId;
export const API_DOC_ID = parseDocId('api-overview') as DocId;
export const SLA_DOC_ID = parseDocId('sla-terms') as DocId;
export const COMP_DOC_ID = parseDocId('private-comp') as DocId;
export const NOTES_DOC_ID = parseDocId('release-notes') as DocId;

const LINK_RE = /^(.*)\[(.+)\]\(([\w-]+)\)(.*)$/u;

const toBlock = ([id, text]: readonly [string, string]): NodeJSON => {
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

export const toBranchDoc = (lines: BlockLines): DocumentJSON => ({
  children: lines.map(toBlock),
});

const mergeLines = (base: BlockLines, overrides: BlockLines): BlockLines => {
  const merged = new Map(base);
  for (const [id, text] of overrides) merged.set(id, text);
  return [...merged.entries()];
};

export const normalizeBranchDoc = (
  doc: DocumentJSON,
  plugins: readonly Plugin[]
): DocumentJSON => {
  const editor = createEditor({ initialValue: doc, plugins });
  try {
    return valueOf(editor);
  } finally {
    editor.destroy();
  }
};

const SEEDS: ReadonlyArray<{
  readonly edits: BlockLines;
  readonly id: DocId;
  readonly live: BlockLines;
  readonly summary: DocSummaryInput;
}> = [
  {
    edits: [
      [
        'pr-team',
        'Acme Corp Team plan: $59 per seat per month, billed annually.',
      ],
      [
        'pr-over',
        'Usage above plan limits follows the [API rate limits](api-overview).',
      ],
    ],
    id: PRICING_DOC_ID,
    live: [
      ['pr-h', '## Pricing'],
      [
        'pr-team',
        'Acme Corp Team plan: $49 per seat per month, billed annually.',
      ],
      ['pr-ent', 'Enterprise: custom pricing with SSO and audit logs.'],
    ],
    summary: { properties: { path: 'docs/pricing.md' }, title: 'Pricing' },
  },
  {
    edits: [
      ['api-rate', 'Rate limit: 1,200 requests per minute per token.'],
      ['api-burst', 'Bursts up to 2,000 requests are allowed for 10 seconds.'],
    ],
    id: API_DOC_ID,
    live: [
      ['api-h', '## API overview'],
      [
        'api-auth',
        'All Acme Corp API calls use bearer tokens scoped to one workspace.',
      ],
      ['api-rate', 'Rate limit: 600 requests per minute per token.'],
    ],
    summary: {
      properties: { path: 'docs/api-overview.md' },
      title: 'API overview',
    },
  },
  {
    edits: [
      ['sla-uptime', 'Acme Corp targets 99.95% monthly uptime for paid plans.'],
    ],
    id: SLA_DOC_ID,
    live: [
      ['sla-h', '## SLA terms'],
      ['sla-uptime', 'Acme Corp targets 99.9% monthly uptime for paid plans.'],
      [
        LOCKED_CLAUSE,
        'Liability for downtime is capped at the fees Acme Corp customers paid in the prior 12 months.',
      ],
      [
        'sla-support',
        'Support answers P1 incidents within 1 hour, 24/7, and P2 incidents within 4 business hours.',
      ],
      [
        'sla-credits',
        'Months below target earn a 10% service credit, or 25% when uptime falls below 99.0%.',
      ],
    ],
    summary: { properties: { path: 'docs/sla-terms.md' }, title: 'SLA terms' },
  },
  {
    edits: [['comp-bands', 'Acme Corp engineering bands: L4 $190k, L5 $240k.']],
    id: COMP_DOC_ID,
    live: [['comp-bands', 'Acme Corp engineering bands: L4 $182k, L5 $214k.']],
    summary: {
      properties: { cloudSafePrivate: true, path: 'hr/private-comp.md' },
      title: 'Compensation bands',
    },
  },
];

const announce = (date: string) =>
  `The Acme Corp Team plan moves to $59 per seat on ${date}, with 1,200 API requests per minute and a 99.95% uptime target. See [pricing](pricing).`;

export const NOTES_LINES: BlockLines = [
  ['rn-h', '## Release notes'],
  ['rn-price', announce('January 1')],
];

export const BRANCH_REVIEW_CREATED_SUMMARIES: Record<string, DocSummaryInput> =
  {
    [NOTES_DOC_ID]: {
      properties: { path: 'docs/release-notes.md' },
      title: 'Release notes',
    },
  };

export const BRANCH_REVIEW_POLICY: BranchWriteSetPolicy = {
  allowCreate: true,
  allowedDocIds: [PRICING_DOC_ID, API_DOC_ID, SLA_DOC_ID, NOTES_DOC_ID],
};

const OPENED = { createdAt: 1_733_300_000_000, status: 'open' as const };
export const BRANCH_REVIEW_COMMENTS: readonly BranchReviewComment[] = [
  {
    ...OPENED,
    authorId: 'maya',
    blockId: 'pr-team',
    body: 'Finance signed off on $59/mo (+$14.4k ARR) alongside the 2x API rate limit.',
    decision: 'comment',
    docId: PRICING_DOC_ID,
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
    docId: SLA_DOC_ID,
    docPath: 'docs/sla-terms.md',
    id: 'c-sla',
    updatedAt: OPENED.createdAt,
  },
];

export function createBranchReviewWorkspace(plugins: readonly Plugin[]) {
  const workspace = createWorkspace({
    createEditor: ({ initialValue }) => createEditor({ initialValue, plugins }),
  });
  for (const { id, live, summary } of SEEDS) {
    workspace.create({ id, initialValue: toBranchDoc(live), summary });
  }
  const branch = createWorkspaceBranch(workspace);
  for (const { edits, id, live } of SEEDS) {
    branch.doc(id).update((tx) => {
      rootsReplace(
        tx,
        undefined,
        toBranchDoc(mergeLines(live, edits)).children
      );
    });
  }
  branch.create({
    id: NOTES_DOC_ID,
    initialValue: normalizeBranchDoc(toBranchDoc(NOTES_LINES), plugins),
    summary: BRANCH_REVIEW_CREATED_SUMMARIES[NOTES_DOC_ID],
  });
  return { branch, workspace };
}

export function triggerBranchReviewDrift(
  decisionId: string,
  { branch, workspace }: { branch: WorkspaceBranch; workspace: Workspace },
  plugins: readonly Plugin[]
) {
  if (decisionId === 'pricing-limits') {
    const pricingEditor = workspace.doc(PRICING_DOC_ID).editor();
    pricingEditor?.update((tx) => {
      rootsReplace(
        tx,
        undefined,
        toBranchDoc(
          mergeLines(SEEDS[0].live, [
            [
              'pr-team',
              'Acme Corp Team plan: $54 per seat per month, billed annually (finance draft).',
            ],
          ])
        ).children
      );
    });
  } else if (decisionId === 'sla-uptime') {
    const slaEditor = workspace.doc(SLA_DOC_ID).editor();
    slaEditor?.update((tx) => {
      rootsReplace(
        tx,
        undefined,
        toBranchDoc(
          mergeLines(SEEDS[2].live, [
            [
              'sla-uptime',
              'Acme Corp targets 99.92% monthly uptime for paid plans (ops baseline).',
            ],
          ])
        ).children
      );
    });
  } else {
    branch.doc(NOTES_DOC_ID).update((tx) => {
      rootsReplace(
        tx,
        undefined,
        normalizeBranchDoc(
          toBranchDoc(
            mergeLines(NOTES_LINES, [['rn-price', announce('January 15')]])
          ),
          plugins
        ).children
      );
    });
  }
}
