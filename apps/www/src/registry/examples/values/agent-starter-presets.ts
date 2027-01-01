import {
  blocksIn,
  deleteRange,
  type DocumentJSON,
  type EditorOptions,
  insertBlocks,
  insertText,
  type NodeJSON,
  point,
  span,
  valueOf,
} from 'platejs';
import type { PromptSlotSpec } from 'platejs/agent/prompt';
import {
  type AgentStarterAccessMode,
  type AgentStarterArtifactKind,
  type AgentStarterModelSpec,
  type AgentStarterThread,
  type AgentStarterWorkspaceState,
  createInitialStarterWorkspace,
  type SnapshotOwnedArtifactRecord,
  STARTER_SCHEMA_VERSION,
  type StarterBoardPayload,
  type StarterChatMessage,
  type StarterInkPayload,
  type StarterTablePayload,
} from 'platejs/agent/starter';
import {
  AuthoredPlugin,
  authoredPropose,
  saveAuthored,
} from 'platejs/authored';
import { createEditor } from 'platejs/react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import type {
  PromptContextSource,
  PromptSkill,
} from '@/registry/components/editor/prompt-editor';
import { SuggestionKit } from '@/registry/components/editor/suggestion';

const BASE_MS = Date.UTC(2026, 10, 18, 14, 0);
const minutes = (count: number) => BASE_MS + count * 60_000;

export const STARTER_MODELS: readonly AgentStarterModelSpec[] = [
  {
    id: 'plate/scripted-demo',
    label: 'Scripted demo',
    maxOutputTokens: 32_000,
    provider: 'Offline preview',
  },
];

export const STARTER_SKILLS: readonly PromptSkill[] = [
  {
    description: 'Turn notes into a launch-ready spec section',
    label: 'Draft spec',
    name: 'draft-spec',
  },
  {
    description: 'Model tiers, anchors and discount guardrails',
    label: 'Pricing model',
    name: 'pricing',
    template: 'Model pricing for {{segment}} ',
  },
  {
    description: 'List launch risks with owners and mitigations',
    label: 'Risk review',
    name: 'risk-review',
  },
  {
    description: 'Write the customer-facing changelog entry',
    label: 'Changelog',
    name: 'changelog',
  },
];

export const STARTER_SOURCES: readonly PromptContextSource[] = [
  {
    id: 'docs',
    items: [
      {
        description: 'Brief · Q3 launch goals and audience',
        label: 'Launch brief',
        ref: 'doc:launch-brief',
      },
      {
        description: 'Memo · Pricing committee notes',
        label: 'Pricing memo',
        ref: 'doc:pricing-memo',
      },
    ],
    label: 'Docs',
  },
  {
    id: 'files',
    items: [
      {
        description: 'data/win-loss-q2.csv',
        label: 'win-loss-q2.csv',
        ref: 'file:data/win-loss-q2.csv',
      },
      {
        description: 'data/seat-usage.csv',
        label: 'seat-usage.csv',
        ref: 'file:data/seat-usage.csv',
      },
    ],
    label: 'Files',
  },
  {
    id: 'people',
    items: [
      {
        description: 'Product marketing',
        label: 'Maya Chen',
        ref: 'user:maya',
      },
      { description: 'Revenue ops', label: 'Jonas Ortiz', ref: 'user:jonas' },
    ],
    label: 'People',
  },
];

export const STARTER_REF_SOURCES: readonly PromptContextSource[] = [
  {
    id: 'issues',
    items: [
      {
        description: 'Annual discount cap for Team plan',
        label: 'LAUNCH-42',
        ref: 'issue:LAUNCH-42',
      },
      {
        description: 'Usage overage copy on checkout',
        label: 'LAUNCH-57',
        ref: 'issue:LAUNCH-57',
      },
    ],
    label: 'Issues',
  },
  {
    id: 'decisions',
    items: [
      {
        description: 'Seat-based pricing stays for Team',
        label: 'DEC-7',
        ref: 'decision:DEC-7',
      },
    ],
    label: 'Decisions',
  },
];

export const STARTER_SLOTS: readonly PromptSlotSpec[] = [
  {
    label: 'Segment',
    name: 'segment',
    options: ['SMB', 'Mid-market', 'Enterprise'],
    required: true,
  },
  { label: 'Deadline', name: 'deadline', placeholder: 'Sep 30' },
];

export const STARTER_PROMPT =
  'Tighten the pricing section for Mid-market and flag anything that blocks the Sep 30 launch';

export const STARTER_PRESET_PROMPTS: ReadonlyArray<{
  label: string;
  prompt: string;
}> = [
  {
    label: 'Mid-market pricing & blockers',
    prompt: STARTER_PROMPT,
  },
  {
    label: 'Revenue ops risks',
    prompt: 'List the launch risks for revenue ops',
  },
  {
    label: 'Revise ink passage',
    prompt: 'Revise the passage from the ink notes',
  },
];

const snapshot = (
  id: string,
  kind: AgentStarterArtifactKind,
  title: string,
  versions: ReadonlyArray<{ label: string; payload: unknown }>
): SnapshotOwnedArtifactRecord => {
  const checkpoints = versions.map((version, index) => ({
    createdAtMs: minutes(index * 6),
    id: `cp-${id}-r${index + 1}`,
    label: version.label,
    payload: JSON.stringify(version.payload),
    revision: index + 1,
  }));
  const [latest] = checkpoints.slice(-1);

  if (!latest) throw new Error(`Artifact ${id} needs at least one version`);

  return {
    checkpoints,
    id,
    kind,
    owner: 'snapshot',
    payload: latest.payload,
    revision: latest.revision,
    schemaVersion: STARTER_SCHEMA_VERSION,
    title,
    updatedAtMs: latest.createdAtMs,
  };
};

const paragraph = (text: string) => ({
  children: [{ text }],
  type: 'paragraph',
});
const heading = (text: string) => ({
  children: [{ text }],
  level: 2,
  type: 'heading',
});
const milestone = (date: string, text: string) => ({
  children: [{ bold: true, text: `${date} · ` }, { text }],
  type: 'paragraph',
});

const PRICING_TEXT =
  'Team is $22 per seat per month billed annually. The annual discount caps at 25% so Mid-market deals keep room to negotiate.';
const RISKS_TEXT =
  'Checkout overage copy still reads like a penalty, and admins get no warning before the bill lands. ';
const PRICING_BLOCK = paragraph(PRICING_TEXT);
const RISKS_BLOCK = paragraph(RISKS_TEXT);

const LAUNCH_DOC_V1 = [
  heading('Q3 launch: Team plan'),
  paragraph('Ship the Team plan to self-serve customers on Sep 30.'),
];

const LAUNCH_DOC_V2 = [
  heading('Q3 launch: Team plan'),
  paragraph(
    'Ship the Team plan to self-serve customers on Sep 30, with annual billing at launch and monthly billing two weeks later.'
  ),
  heading('Pricing'),
  PRICING_BLOCK,
  heading('Open risks'),
  RISKS_BLOCK,
  heading('Rollout & launch email'),
  milestone(
    'Sep 23',
    'Beta dry run with 40 design partners. Billing ops checks seat proration and invoices before anything goes public.'
  ),
  milestone(
    'Sep 30',
    'Self-serve GA. The launch announcement goes out at 9am PT once pricing lead and channels are locked.'
  ),
  milestone(
    'Oct 14',
    'Monthly billing toggle ships. Existing trials get a reminder email three days before they convert.'
  ),
];

/**
 * The agent's edits land as `ai` proposals on top of the human draft, so the
 * doc opens with live suggestions to review. Fixed change ids keep server and
 * client renders identical. Edits run right to left inside each paragraph so
 * every offset stays in the paragraph's first leaf.
 */
const proposeLaunchDocEdits = () => {
  const editor = createEditor({
    initialValue: LAUNCH_DOC_V2,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...SuggestionKit],
    userId: 'ai',
  });
  const pricing = LAUNCH_DOC_V2.indexOf(PRICING_BLOCK);
  const risks = LAUNCH_DOC_V2.indexOf(RISKS_BLOCK);

  authoredPropose(
    editor,
    (tx) => {
      for (const [from, to] of [
        ['25%', '20%'],
        ['$22', '$18'],
      ] as const) {
        const start = PRICING_TEXT.indexOf(from);
        const end = start + from.length;
        const startPt = tx.state.doc.point([pricing, 0], start);
        const endPt = tx.state.doc.point([pricing, 0], end);
        if (!startPt || !endPt) continue;

        insertText(tx, to, span(endPt.pos, endPt.pos));
        deleteRange(tx, span(startPt.pos, endPt.pos));
      }
    },
    { id: 'agent-pricing', save: false }
  );
  authoredPropose(
    editor,
    (tx) => {
      const endPt = tx.state.doc.point([risks, 0], RISKS_TEXT.length);
      if (!endPt) return;
      insertText(
        tx,
        'Send an 80% usage alert before any overage charge.',
        span(endPt.pos, endPt.pos)
      );
    },
    { id: 'agent-usage-alert', save: false }
  );

  return saveAuthored(editor);
};

const LAUNCH_DOC_V3 = proposeLaunchDocEdits();

const LAUNCH_BOARD: StarterBoardPayload = {
  cards: [
    {
      color: 'blue',
      id: 'card-anchor',
      note: '$18 / seat annual, $22 month to month. Keeps Team under the $20 mid-market ceiling.\nOwner: Jonas · Pricing',
      title: 'Price anchor',
      x: 28,
      y: 36,
    },
    {
      color: 'blue',
      id: 'card-discount',
      note: 'Cap self-serve at 20%; reps can request 25% with VP sign-off on multi-year deals.\nOwner: Jonas · Pricing',
      title: 'Annual discount',
      x: 296,
      y: 36,
    },
    {
      color: 'blue',
      id: 'card-seat-minimum',
      note: 'Three-seat minimum keeps Team clearly above Starter without blocking small teams.\nOwner: Jonas · Pricing',
      title: 'Seat minimum',
      x: 564,
      y: 36,
    },
    {
      color: 'emerald',
      id: 'card-channels',
      note: 'Confirm mix of customer email, in-app banner and changelog post for 9am PT GA.\nOwner: Maya · Rollout',
      title: 'Launch channels',
      x: 28,
      y: 198,
    },
    {
      color: 'emerald',
      id: 'card-monthly',
      note: 'Monthly toggle ships Oct 14, two weeks after GA. Existing trials get a 3-day reminder.\nOwner: Maya · Rollout',
      title: 'Monthly billing',
      x: 296,
      y: 198,
    },
    {
      color: 'emerald',
      id: 'card-dry-run',
      note: 'Verify seat proration, tax lines and invoice PDFs with 40 design partners on Sep 23.\nOwner: Priya · Rollout',
      title: 'Beta dry run',
      x: 564,
      y: 198,
    },
    {
      color: 'rose',
      id: 'card-overage',
      note: 'Rewrite checkout copy and trigger an 80% usage alert before any overage charge.\nOwner: Priya · Risk & ops',
      title: 'Overage risk',
      x: 28,
      y: 360,
    },
    {
      color: 'rose',
      id: 'card-proration',
      note: 'Pro-rate mid-cycle upgrades from Starter automatically without resetting renewal dates.\nOwner: Priya · Risk & ops',
      title: 'Starter upgrade path',
      x: 296,
      y: 360,
    },
    {
      color: 'rose',
      id: 'card-support-macros',
      note: 'Publish overage FAQ, refund policy and billing alert macros before the Sep 30 send.\nOwner: Maya · Risk & ops',
      title: 'Support macros',
      x: 564,
      y: 360,
    },
  ],
  frameTitle: 'Pricing decisions',
};

const LAUNCH_INK: StarterInkPayload = {
  passage:
    'Team is $18 per seat per month billed annually, or $22 month to month. The annual discount caps at 20% so Mid-market deals keep room to negotiate, and sales can request 25% with VP sign-off. The seat minimum is three, so Team never undercuts Starter.\n\nUsage beyond the seat allowance bills at list price the following month. Admins get an 80% usage alert before any overage charge, and unused seats roll over for one billing cycle. Finance reviews any workspace that crosses 120% twice in one quarter.',
  strokes: [
    {
      color: '#e11d48',
      id: 'stroke-cap-owner',
      label: 'Needs a cap owner',
      points: [
        { x: 146, y: 100 },
        { x: 204, y: 98.5 },
        { x: 262, y: 100.5 },
        { x: 318, y: 99 },
        { x: 348, y: 100 },
      ],
      targetText: 'sales can request 25% with VP sign-off',
    },
    {
      color: '#e11d48',
      id: 'stroke-notify',
      label: 'Who gets notified?',
      points: [
        { x: 128, y: 254 },
        { x: 184, y: 252.5 },
        { x: 246, y: 254.5 },
        { x: 306, y: 253 },
      ],
      targetText: 'crosses 120% twice in one quarter',
    },
  ],
};

const LAUNCH_TABLE: StarterTablePayload = {
  rows: [
    {
      id: 'row-arr',
      metric: 'New ARR ($k)',
      owner: 'Jonas',
      q1: 420,
      q2: 515,
      status: 'On Track',
    },
    {
      id: 'row-expansion',
      metric: 'Expansion ARR ($k)',
      owner: 'Jonas',
      q1: 96,
      q2: 132,
      status: 'On Track',
    },
    {
      id: 'row-seats',
      metric: 'Paid seats',
      owner: 'Maya',
      q1: 3100,
      q2: 3640,
      status: 'On Track',
    },
    {
      id: 'row-annual-mix',
      metric: 'Annual billing mix (%)',
      owner: 'Jonas',
      q1: 38,
      q2: 52,
      status: 'On Track',
    },
    {
      id: 'row-upgrades',
      metric: 'Self-serve upgrades',
      owner: 'Maya',
      q1: 610,
      q2: 574,
      status: 'At Risk',
    },
    {
      id: 'row-trials',
      metric: 'Trial starts',
      owner: 'Maya',
      q1: 1880,
      q2: 1720,
      status: 'At Risk',
    },
    {
      id: 'row-contracts',
      metric: 'Annual contracts',
      owner: 'Priya',
      q1: 84,
      q2: 112,
      status: 'Done',
    },
    {
      id: 'row-pilots',
      metric: 'Design partner pilots',
      owner: 'Priya',
      q1: 28,
      q2: 40,
      status: 'Done',
    },
    {
      id: 'row-nps',
      metric: 'Beta cohort NPS',
      owner: 'Maya',
      q1: 48,
      q2: 61,
      status: 'On Track',
    },
  ],
  view: 'table',
};

const LAUNCH_MESSAGES: readonly StarterChatMessage[] = [
  {
    createdAtMs: minutes(0),
    id: 'msg-launch-1',
    role: 'user',
    text: 'Draft Team plan pricing from Q2 win-loss.',
  },
  {
    createdAtMs: minutes(2),
    id: 'msg-launch-2',
    modelId: 'plate/scripted-demo',
    role: 'assistant',
    text: 'Proposed $18/seat annual with a 20% cap in the doc, and added nine decisions to the board.',
    traceSummary:
      'Scripted demo · Read Pricing memo · Read win-loss-q2.csv (412 rows) · Proposed doc › Pricing · Proposed doc › Open risks · Added 9 board cards',
  },
  {
    createdAtMs: minutes(9),
    id: 'msg-launch-3',
    role: 'user',
    text: 'Check how we should announce it first.',
  },
  {
    createdAtMs: minutes(10),
    id: 'msg-launch-4',
    modelId: 'plate/scripted-demo',
    pendingQuestionnaire: {
      assistantMessageId: 'msg-launch-4',
      createdAtMs: minutes(10),
      spec: {
        questions: [
          {
            description: 'This sets the headline price in the announcement.',
            id: 'anchor',
            mode: 'single',
            options: [
              {
                description: 'No annual lock-in ($22/seat)',
                label: 'Monthly price first',
                value: 'monthly',
              },
              {
                description: 'Lead with $18/seat annual rate',
                label: 'Annual price first',
                value: 'annual',
              },
            ],
            question: 'Which price should the announcement lead with?',
          },
          {
            allowFreeText: true,
            id: 'channels',
            mode: 'multi',
            options: [
              { label: 'Customer email', value: 'email' },
              { label: 'In-app banner', value: 'banner' },
              { label: 'Changelog post', value: 'changelog' },
            ],
            question: 'Where should the launch go out?',
          },
        ],
        title: 'Launch announcement',
      },
      status: 'pending',
      toolCallId: 'call-launch-ask-1',
    },
    role: 'assistant',
    text: 'Two quick calls before I draft the launch email.',
    traceSummary: 'Read Launch brief · Called ask_user (2 questions)',
  },
];

const SHORT_MILESTONE_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

const formatShortMilestoneDate = (daysAhead: number) =>
  SHORT_MILESTONE_DATE_FORMAT.format(
    new Date(Date.now() + daysAhead * 86_400_000)
  );

const MIGRATION_DOC = [
  heading('API v3 migration'),
  paragraph(
    `Move every webhook consumer to signed v3 payloads before v2 sunsets on ${formatShortMilestoneDate(21)}.`
  ),
  paragraph(
    'Remaining work: rotate signing secrets, replay failed deliveries and update the SDK examples.'
  ),
];

const MIGRATION_TABLE: StarterTablePayload = {
  rows: [
    {
      id: 'row-consumers',
      metric: 'Consumers on v3',
      owner: 'Ana',
      q1: 38,
      q2: 71,
      status: 'On Track',
    },
    {
      id: 'row-failures',
      metric: 'Failed deliveries',
      owner: 'Lee',
      q1: 212,
      q2: 64,
      status: 'Done',
    },
  ],
  view: 'chart',
};

const MIGRATION_BOARD: StarterBoardPayload = {
  cards: [
    {
      color: 'neutral',
      id: 'card-secrets',
      note: 'Rotate before cutover week',
      title: 'Signing secrets',
      x: 32,
      y: 40,
    },
    {
      color: 'blue',
      id: 'card-sdk',
      note: 'Node and Python examples',
      title: 'SDK samples',
      x: 248,
      y: 96,
    },
  ],
  frameTitle: 'Cutover plan',
};

const MIGRATION_INK: StarterInkPayload = {
  passage:
    'Consumers that still verify v2 signatures will reject v3 payloads. Replay failed deliveries only after the consumer confirms the new secret.',
  strokes: [],
};

const launchThread: AgentStarterThread = {
  activeArtifactId: 'art-launch-doc',
  artifacts: [
    snapshot('art-launch-doc', 'doc', 'Launch spec', [
      { label: 'Outline', payload: LAUNCH_DOC_V1 },
      { label: 'Draft from memo', payload: LAUNCH_DOC_V2 },
      { label: 'Agent proposals', payload: LAUNCH_DOC_V3 },
    ]),
    snapshot('art-launch-board', 'board', 'Pricing board', [
      { label: 'Cards placed', payload: LAUNCH_BOARD },
    ]),
    snapshot('art-launch-ink', 'ink', 'Pricing passage', [
      { label: 'Reviewer ink', payload: LAUNCH_INK },
    ]),
    snapshot('art-launch-table', 'table', 'Launch metrics', [
      {
        label: 'Q1 actuals',
        payload: {
          ...LAUNCH_TABLE,
          rows: LAUNCH_TABLE.rows.map((row) => ({ ...row, q2: row.q1 })),
        },
      },
      { label: 'Q2 forecast', payload: LAUNCH_TABLE },
    ]),
  ],
  createdAtMs: minutes(0),
  id: 'thread-launch',
  messages: LAUNCH_MESSAGES,
  modelId: 'plate/scripted-demo',
  title: 'Q3 Launch Spec',
  updatedAtMs: minutes(10),
};

const migrationThread: AgentStarterThread = {
  activeArtifactId: 'art-migration-table',
  artifacts: [
    snapshot('art-migration-doc', 'doc', 'Migration notes', [
      { label: 'Checklist', payload: MIGRATION_DOC },
    ]),
    snapshot('art-migration-board', 'board', 'Cutover board', [
      { label: 'Plan', payload: MIGRATION_BOARD },
    ]),
    snapshot('art-migration-ink', 'ink', 'Cutover passage', [
      { label: 'Passage', payload: MIGRATION_INK },
    ]),
    snapshot('art-migration-table', 'table', 'Migration progress', [
      { label: 'Weekly sync', payload: MIGRATION_TABLE },
    ]),
  ],
  createdAtMs: minutes(-1440),
  id: 'thread-migration',
  messages: [
    {
      createdAtMs: minutes(-1440),
      id: 'msg-migration-1',
      role: 'user',
      text: 'Track the webhook v3 migration and chart consumer progress.',
    },
    {
      createdAtMs: minutes(-1438),
      id: 'msg-migration-2',
      modelId: 'plate/scripted-demo',
      role: 'assistant',
      text: '71 of 96 consumers now verify v3 signatures. Failed deliveries dropped from 212 to 64 after the retry fix. I charted both in the table.',
      traceSummary:
        'Scripted demo · Read delivery logs · Updated Migration progress table',
    },
  ],
  modelId: 'plate/scripted-demo',
  title: 'API Migration Checklist',
  updatedAtMs: minutes(-1438),
};

export function createDefaultStarterWorkspaceState(): AgentStarterWorkspaceState {
  return createInitialStarterWorkspace({
    activeThreadId: launchThread.id,
    threads: [launchThread, migrationThread],
  });
}

const SKILL_LEADS: Readonly<Record<string, string>> = {
  changelog: 'Drafted the changelog entry',
  'draft-spec': 'Rewrote the spec section',
  pricing: 'Re-ran the pricing model',
  'risk-review': 'Reviewed launch risks',
};

const readSnapshotDoc = (
  payload: string
): { initialValue: EditorOptions['initialValue']; saved?: string } | null => {
  try {
    const raw: unknown = JSON.parse(payload);
    if (Array.isArray(raw) && raw.length > 0) {
      return { initialValue: raw as readonly NodeJSON[] };
    }
    if (typeof raw === 'object' && raw !== null) {
      if (
        'value' in raw &&
        typeof raw.value === 'object' &&
        raw.value !== null &&
        'children' in raw.value &&
        Array.isArray((raw.value as { children?: unknown }).children)
      ) {
        return {
          initialValue: raw.value as DocumentJSON,
          saved:
            'ledger' in raw && typeof raw.ledger === 'string'
              ? raw.ledger
              : undefined,
        };
      }
      if ('children' in raw && Array.isArray(raw.children)) {
        return { initialValue: raw as DocumentJSON };
      }
    }
  } catch {
    // ignore invalid snapshot payload
  }

  return null;
};

const extractNodeText = (node: unknown): string => {
  if (typeof node !== 'object' || node === null) return '';
  if ('text' in node && typeof node.text === 'string') {
    return (node as { text: string }).text;
  }
  if ('children' in node && Array.isArray(node.children)) {
    return (node as { children: unknown[] }).children
      .map(extractNodeText)
      .join('');
  }

  return '';
};

const findSectionInsertIndex = (
  children: readonly unknown[],
  headingTitle: string
): number | null => {
  const target = headingTitle.toLowerCase();
  const headingIdx = children.findIndex(
    (node) =>
      typeof node === 'object' &&
      node !== null &&
      'type' in node &&
      (node as { type?: unknown }).type === 'heading' &&
      extractNodeText(node).trim().toLowerCase() === target
  );

  if (headingIdx === -1) return null;

  for (let i = headingIdx + 1; i < children.length; i += 1) {
    const node = children[i];
    if (
      typeof node === 'object' &&
      node !== null &&
      'type' in node &&
      (node as { type?: unknown }).type === 'heading'
    ) {
      return i;
    }
  }

  return children.length;
};

const clipAtWord = (text: string, max: number) => {
  if (text.length <= max) return text;
  const sliced = text.slice(0, max);
  const boundary = sliced.lastIndexOf(' ');

  return `${boundary > 24 ? sliced.slice(0, boundary) : sliced}...`;
};

const applyDocInsertions = ({
  access,
  docArtifact,
  insertions,
}: {
  access: AgentStarterAccessMode;
  docArtifact: SnapshotOwnedArtifactRecord;
  insertions: ReadonlyArray<{
    changeId: string;
    heading?: string;
    paragraphs?: readonly string[];
    text?: string;
  }>;
}): { focusChangeId: string; payload: string } | null => {
  if (access === 'read') return null;
  const parsed = readSnapshotDoc(docArtifact.payload);
  if (!parsed) return null;

  const editor = createEditor({
    initialValue: parsed.initialValue,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...SuggestionKit,
      ...(parsed.saved
        ? [AuthoredPlugin.configure({ saved: parsed.saved })]
        : []),
    ],
    userId: 'ai',
  });
  const doc = valueOf(editor);
  const children = Array.isArray(doc) ? doc : doc.children;

  const resolved = insertions
    .map((item) => ({
      ...item,
      index: item.heading
        ? (findSectionInsertIndex(children, item.heading) ?? children.length)
        : children.length,
    }))
    .sort((a, b) => b.index - a.index);

  for (const item of resolved) {
    const blocks = (item.paragraphs ?? (item.text ? [item.text] : [])).map(
      paragraph
    );
    if (blocks.length === 0) continue;

    const insertAtBlock = (
      tx: Parameters<Parameters<typeof editor.update>[0]>[0]
    ) => {
      const topBlocks = blocksIn(tx, span(0, tx.state.doc.size())).filter(
        (b) => tx.state.doc.resolve(point(b.at + 1)).length === 1
      );
      const target = topBlocks[item.index];
      if (target) {
        insertBlocks(tx, blocks, target.key, 'before');
      } else {
        insertBlocks(tx, blocks, point(tx.state.doc.size()));
      }
    };

    if (access === 'propose') {
      authoredPropose(editor, insertAtBlock, {
        id: item.changeId,
        save: false,
      });
    } else {
      editor.update(insertAtBlock, { save: false });
    }
  }

  return {
    focusChangeId: insertions[0].changeId,
    payload: JSON.stringify(saveAuthored(editor)),
  };
};

/** Deterministic offline reply that applies real proposals/edits to the active doc. */
export function buildOfflineStarterReply({
  access,
  artifactTitle,
  docArtifact,
  modelLabel,
  refIds,
  skillIds,
  text,
}: {
  access: AgentStarterAccessMode;
  artifact?: SnapshotOwnedArtifactRecord;
  artifactTitle: string;
  docArtifact?: SnapshotOwnedArtifactRecord;
  modelLabel: string;
  refIds: readonly string[];
  skillIds: readonly string[];
  text: string;
}): {
  artifactUpdate?: {
    artifactId: string;
    checkpointLabel?: string;
    focusChangeId?: string;
    payload: string;
  };
  text: string;
  traceSummary: string;
} {
  const topic = text
    .replace(/<[^>]+>/g, '')
    .replace(/[*`#>]/g, '')
    .trim();
  const refs = refIds.length > 0 ? ` Checked ${refIds.join(', ')} first.` : '';
  const nextRev = (docArtifact?.revision ?? 0) + 1;
  const isOffScriptIntent =
    /\b(?:translate|spanish|french|german|japanese|chinese|italian|portuguese|haiku|poem|joke)\b/i.test(
      topic
    );
  const isMidMarketPricingPrompt =
    !isOffScriptIntent &&
    /mid-market|pricing|sep 30|block/i.test(topic) &&
    docArtifact?.id === 'art-launch-doc';

  if (isMidMarketPricingPrompt && docArtifact) {
    if (access === 'read') {
      return {
        text: `Read access is on, so ${docArtifact.title} stayed read-only. Recommend adding a 3-seat Mid-market minimum with VP sign-off for 25% multi-year discounts under Pricing, and flagging the Sep 23 proration dry run as a Sep 30 launch blocker.${refs}`,
        traceSummary: [
          modelLabel,
          ...refIds.map((ref) => `Read ${ref}`),
          `Read ${docArtifact.title}`,
          'No edits (read access)',
        ].join(' · '),
      };
    }

    const updated = applyDocInsertions({
      access,
      docArtifact,
      insertions: [
        {
          changeId: `agent-midmarket-r${nextRev}`,
          heading: 'Pricing',
          text: 'Mid-market guardrail: enforce a 3-seat minimum above Starter, and require VP sign-off for multi-year discounts above 20% (up to 25%).',
        },
        {
          changeId: `agent-blocker-r${nextRev}`,
          heading: 'Open risks',
          text: 'Sep 30 blocker: self-serve seat proration and tax lines must pass the Sep 23 beta dry run with 40 design partners before GA.',
        },
      ],
    });

    if (updated) {
      const verb = access === 'direct' ? 'Added' : 'Proposed';

      return {
        artifactUpdate: {
          artifactId: docArtifact.id,
          checkpointLabel:
            access === 'direct'
              ? 'Mid-market guardrails applied'
              : 'Mid-market guardrails proposed',
          focusChangeId: updated.focusChangeId,
          payload: updated.payload,
        },
        text: `${verb} a 3-seat Mid-market guardrail with VP sign-off under Pricing, and flagged the Sep 23 proration dry run as a Sep 30 launch blocker under Open risks.${refs}`,
        traceSummary: [
          modelLabel,
          ...refIds.map((ref) => `Read ${ref}`),
          `Read ${docArtifact.title}`,
          `${verb} doc › Pricing`,
          `${verb} doc › Open risks`,
        ].join(' · '),
      };
    }
  }

  const lead = SKILL_LEADS[skillIds[0] ?? ''] ?? 'Updated';
  const excerpt = clipAtWord(topic, 72);
  const isRiskPrompt = !isOffScriptIntent && /\brisk/i.test(topic);
  const isInkPrompt = !isOffScriptIntent && /\bink\b|\bpassage\b/i.test(topic);

  if ((isRiskPrompt || isInkPrompt) && docArtifact) {
    if (access === 'read') {
      return {
        text: `Reviewed "${excerpt}" against ${docArtifact.title}. Read access is on, so I left the doc unchanged.${refs}`,
        traceSummary: [
          modelLabel,
          ...refIds.map((ref) => `Read ${ref}`),
          `Read ${docArtifact.title}`,
          'No edits (read access)',
        ].join(' · '),
      };
    }

    const insertionText = isRiskPrompt
      ? 'Revenue ops risk: verify billing proration, tax IDs, and 80% usage alerts with 40 design partners before self-serve GA.'
      : 'Revised passage: cap self-serve annual discounts at 20% with Jonas owning VP sign-off on 25% deals, and route 80% usage alerts to workspace billing admins.';
    const targetHeading = isRiskPrompt ? 'Open risks' : 'Pricing';
    const updated = applyDocInsertions({
      access,
      docArtifact,
      insertions: [
        {
          changeId: `agent-turn-r${nextRev}`,
          heading: targetHeading,
          text: insertionText,
        },
      ],
    });

    if (updated) {
      const verb = access === 'direct' ? 'applied' : 'proposed';

      return {
        artifactUpdate: {
          artifactId: docArtifact.id,
          checkpointLabel:
            access === 'direct' ? 'Agent edit applied' : 'Agent proposal added',
          focusChangeId: updated.focusChangeId,
          payload: updated.payload,
        },
        text: `${lead} ${docArtifact.title} for "${excerpt}" and ${verb} the change under ${targetHeading}.${refs}`,
        traceSummary: [
          modelLabel,
          ...refIds.map((ref) => `Read ${ref}`),
          `Read ${docArtifact.title}`,
          `${access === 'direct' ? 'Edited' : 'Proposed'} ${docArtifact.title} › ${targetHeading}`,
        ].join(' · '),
      };
    }
  }

  return {
    text: `This is a scripted demo with no live model connected, so I left ${docArtifact?.title ?? artifactTitle} untouched for "${excerpt}". Try one of the preset prompts below, or connect an API key in Plate Agent to run custom instructions.${refs}`,
    traceSummary: [
      modelLabel,
      ...refIds.map((ref) => `Read ${ref}`),
      'Off-script prompt',
      'No edits applied',
    ].join(' · '),
  };
}

/** Applies the answered launch announcement preferences as a real doc proposal. */
export function buildOfflineQuestionnaireReply({
  access,
  answers,
  docArtifact,
  modelLabel,
}: {
  access: AgentStarterAccessMode;
  answers: ReadonlyArray<{ answer: string; question: string }>;
  docArtifact?: SnapshotOwnedArtifactRecord;
  modelLabel: string;
}): {
  artifactUpdate?: {
    artifactId: string;
    checkpointLabel?: string;
    focusChangeId?: string;
    payload: string;
  };
  text: string;
  traceSummary: string;
} {
  const summary = answers
    .map((item) => item.answer.toLowerCase())
    .filter(Boolean)
    .join('; ');
  const priceAnswer = answers[0]?.answer ?? 'Annual price first';
  const channelAnswer = answers[1]?.answer || 'Customer email';
  const leadsWithMonthly = /monthly/i.test(priceAnswer);
  const channels = channelAnswer
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const effectiveChannels = channels.length > 0 ? channels : ['Customer email'];
  const emailBody = leadsWithMonthly
    ? "The Team plan is built for growing workspaces. Pay $22 per seat per month with no annual lock-in from Oct 14, or start Sep 30 at $18 per seat per month billed annually. We'll alert you at 80% usage, before any overage charge."
    : "The Team plan is built for growing workspaces. Starting Sep 30, get Team for $18 per seat per month billed annually, with monthly billing at $22 per seat per month arriving Oct 14. We'll alert you at 80% usage, before any overage charge.";
  const changelogLine = leadsWithMonthly
    ? 'Changelog: Team is $22 per seat per month with no annual lock-in, available Oct 14. Workspaces can start Sep 30 at $18 per seat per month billed annually, with automatic 80% usage alerts.'
    : 'Changelog: Self-serve Team plan launches Sep 30 at $18 per seat per month billed annually, with automatic 80% usage alerts before overages.';
  const bannerLine = leadsWithMonthly
    ? 'Banner: Monthly Team billing ($22 per seat per month, no annual lock-in) opens Oct 14, or start Sep 30 at $18 per seat per month billed annually.'
    : 'Banner: Team plan launches Sep 30 at $18 per seat per month billed annually, with automatic 80% usage alerts.';

  const paragraphs: string[] = [];
  for (const channel of effectiveChannels) {
    if (/email/i.test(channel)) {
      paragraphs.push('Subject: Introducing the Team plan', emailBody);
    } else if (/banner/i.test(channel)) {
      paragraphs.push(bannerLine);
    } else if (/changelog/i.test(channel)) {
      paragraphs.push(changelogLine);
    } else {
      paragraphs.push(`${channel}: ${emailBody}`);
    }
  }

  const formatChannelList = (items: readonly string[]) => {
    const lower = items.map((item) => item.toLowerCase());
    if (lower.length === 1) return `the ${lower[0]} draft`;
    if (lower.length === 2) return `drafts for ${lower[0]} and ${lower[1]}`;
    return `drafts for ${lower.slice(0, -1).join(', ')}, and ${lower.at(-1)}`;
  };
  const draftLabel = formatChannelList(effectiveChannels);

  if (access !== 'read' && docArtifact) {
    const nextRev = docArtifact.revision + 1;
    const updated = applyDocInsertions({
      access,
      docArtifact,
      insertions: [
        {
          changeId: `agent-launch-email-r${nextRev}`,
          heading: 'Rollout & launch email',
          paragraphs,
        },
      ],
    });

    if (updated) {
      const verb = access === 'direct' ? 'Added' : 'Proposed';

      return {
        artifactUpdate: {
          artifactId: docArtifact.id,
          checkpointLabel: 'Launch announcement drafted',
          focusChangeId: updated.focusChangeId,
          payload: updated.payload,
        },
        text: `Got it: ${summary}. ${verb} ${draftLabel} under Rollout & launch email.`,
        traceSummary: `${modelLabel} · Received ask_user answers · ${verb} doc › Rollout & launch email`,
      };
    }
  }

  return {
    text: `Got it: ${summary}. Read access is on, so I kept the launch email outline in chat instead of editing the doc.`,
    traceSummary: `${modelLabel} · Received ask_user answers · No edits (read access)`,
  };
}
