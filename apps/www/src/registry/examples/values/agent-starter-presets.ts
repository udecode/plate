import { textDelete, textInsert, valueGet } from 'platejs';
import type { PromptSlotSpec } from 'platejs/ai/prompt';
import {
  type AgentStarterAccessMode,
  type AgentStarterArtifactKind,
  type AgentStarterModelSpec,
  type AgentStarterThread,
  type AgentStarterWorkspaceState,
  createInitialStarterWorkspace,
  STARTER_SCHEMA_VERSION,
  type SnapshotOwnedArtifactRecord,
  type StarterBoardPayload,
  type StarterChatMessage,
  type StarterInkPayload,
  type StarterTablePayload,
} from 'platejs/ai/starter';
import { authoredPropose } from 'platejs/authored';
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
    id: 'anthropic/claude-opus-5-5',
    label: 'Claude Opus 5.5',
    maxOutputTokens: 32_000,
    provider: 'Anthropic',
  },
  {
    id: 'openai/gpt-6.2',
    label: 'GPT-6.2',
    maxOutputTokens: 32_000,
    provider: 'OpenAI',
  },
  {
    id: 'google/gemini-4',
    label: 'Gemini 4',
    maxOutputTokens: 16_000,
    provider: 'Google',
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

  editor.update((tx) => {
    tx.history.skip();
    authoredPropose(tx, { changeId: 'agent-pricing' });
    for (const [from, to] of [
      ['25%', '20%'],
      ['$22', '$18'],
    ] as const) {
      const start = PRICING_TEXT.indexOf(from);
      const end = start + from.length;

      textInsert(tx, to, { at: { offset: end, path: [pricing, 0] } });
      textDelete(tx, {
        at: {
          anchor: { offset: start, path: [pricing, 0] },
          focus: { offset: end, path: [pricing, 0] },
        },
      });
    }
  });
  editor.update((tx) => {
    tx.history.skip();
    authoredPropose(tx, { changeId: 'agent-usage-alert' });
    textInsert(tx, 'Send an 80% usage alert before any overage charge.', {
      at: { offset: RISKS_TEXT.length, path: [risks, 0] },
    });
  });

  return valueGet(editor);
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
    modelId: 'anthropic/claude-opus-5-5',
    role: 'assistant',
    text: 'Proposed $18/seat annual with a 20% cap in the doc, and added nine decisions to the board.',
    traceSummary:
      'Read Pricing memo · Read win-loss-q2.csv (412 rows) · Proposed doc › Pricing · Proposed doc › Open risks · Added 9 board cards',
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
    modelId: 'anthropic/claude-opus-5-5',
    pendingQuestionnaire: {
      assistantMessageId: 'msg-launch-4',
      createdAtMs: minutes(10),
      spec: {
        questions: [
          {
            description: 'This sets the headline price in the email.',
            id: 'anchor',
            mode: 'single',
            options: [
              {
                description: 'Lower sticker, monthly flexibility',
                label: 'Monthly price first',
                value: 'monthly',
              },
              {
                description: 'Lead with the discounted seat price',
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

const MIGRATION_DOC = [
  heading('API v3 migration'),
  paragraph(
    'Move every webhook consumer to signed v3 payloads before v2 sunsets on Oct 15.'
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
  modelId: 'anthropic/claude-opus-5-5',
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
      modelId: 'openai/gpt-6.2',
      role: 'assistant',
      text: '71 of 96 consumers now verify v3 signatures. Failed deliveries dropped from 212 to 64 after the retry fix. I charted both in the table.',
      traceSummary: 'Read delivery logs · Updated Migration progress table',
    },
  ],
  modelId: 'openai/gpt-6.2',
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

/** Deterministic offline reply so the workspace feels alive without a server. */
export function buildOfflineStarterReply({
  access,
  artifactTitle,
  modelLabel,
  refIds,
  skillIds,
  text,
}: {
  access: AgentStarterAccessMode;
  artifactTitle: string;
  modelLabel: string;
  refIds: readonly string[];
  skillIds: readonly string[];
  text: string;
}): { text: string; traceSummary: string } {
  const lead = SKILL_LEADS[skillIds[0] ?? ''] ?? 'Worked through your request';
  const topic = text
    .replace(/<[^>]+>/g, '')
    .replace(/[*`#>]/g, '')
    .trim();
  const excerpt = topic.length > 72 ? `${topic.slice(0, 69)}...` : topic;
  const action =
    access === 'direct'
      ? `applied the change to ${artifactTitle}`
      : access === 'propose'
        ? `left a proposal on ${artifactTitle} for you to accept`
        : `kept ${artifactTitle} read-only and summarized what I would change`;
  const refs =
    refIds.length > 0 ? ` I checked ${refIds.join(', ')} first.` : '';

  return {
    text: `${lead} for "${excerpt}" and ${action}.${refs} The annual anchor still clears the Mid-market stall point.`,
    traceSummary: [
      modelLabel,
      ...refIds.map((ref) => `Read ${ref}`),
      `Read ${artifactTitle}`,
      access === 'read' ? 'No edits (read access)' : `Edited ${artifactTitle}`,
    ].join(' · '),
  };
}
