import type { ArtifactReviewComment } from 'platejs/ai/artifacts';

import type {
  AgentTurnHandler,
  AgentWorkspaceArtifact,
  AgentWorkspaceComposer,
  AgentWorkspaceMessage,
} from '@/registry/components/editor/agent-artifact-workspace';
import type { UserProfile } from '@/registry/components/editor/user-directory';

const UPDATED_AT = Date.UTC(2026, 10, 14, 9, 30);

const paragraph = (id: string, text: string) => ({
  children: [{ text }],
  id,
  type: 'paragraph',
});

const heading = (id: string, level: number, text: string) => ({
  children: [{ text }],
  id,
  level,
  type: 'heading',
});

const GOALS_TEXT =
  'We are hoping to maybe get most of the pilot customers moved over sometime before quarter end, assuming the migration tooling is ready and support has enough people.';
const RISK_TEXT =
  'Biggest risk: large tables (50k+ rows) still take 40 seconds to hydrate on first open, which pilot admins flagged in three of the last five calls.';
const WAVE_3_TEXT =
  'Wave 3 · Dec 12: remaining pilots plus self-serve Pro and Enterprise teams if p95 hydrate time stays under 4 seconds.';

const CODE_SOURCE = [
  'export const syncRateLimit = {',
  '  windowMs: 60_000,',
  '  maxRequests: 120,',
  '  burst: 20,',
  '};',
  '',
  'export function isRateLimited(count: number, burst: number) {',
  '  return count > syncRateLimit.maxRequests + burst;',
  '}',
].join('\n');

const CODE_REWRITE = CODE_SOURCE.replace(
  '  maxRequests: 120,',
  '  maxRequests: 300,'
);

export const CHAT_DOC_ARTIFACTS: readonly AgentWorkspaceArtifact[] = [
  {
    document: {
      children: [
        heading('spec-title', 2, 'Q4 Launch Spec'),
        paragraph(
          'spec-summary',
          'Workspace Sync ships to every Pro and Enterprise team in Q4, replacing the nightly export job with live two-way sync for docs and tables.'
        ),
        heading('spec-goals-heading', 3, 'Launch goals'),
        paragraph('spec-goals', GOALS_TEXT),
        heading('spec-risk-heading', 3, 'Risks'),
        paragraph('spec-risk', RISK_TEXT),
        heading('spec-scope-heading', 3, 'Out of scope'),
        paragraph(
          'spec-scope',
          'Offline editing, cross-workspace sharing, and the public API stay in the Q1 backlog.'
        ),
      ],
    },
    id: 'q4-launch-spec',
    kind: 'doc',
    title: 'Q4 Launch Spec',
    updatedAt: UPDATED_AT,
    version: 7,
  },
  {
    document: {
      children: [
        heading('plan-title', 2, 'Rollout Plan'),
        paragraph(
          'plan-wave-1',
          'Wave 1 · Nov 18: internal dogfood on the Growth and Support workspaces, with sync logs streamed to #sync-alerts.'
        ),
        paragraph(
          'plan-wave-2',
          'Wave 2 · Dec 2: twelve pilot customers behind the workspace_sync flag, with a daily error budget review.'
        ),
        paragraph('plan-wave-3', WAVE_3_TEXT),
        heading('plan-rollback-heading', 3, 'Rollback'),
        paragraph(
          'plan-rollback',
          'Flip the flag off and replay the last nightly export. No customer data leaves the primary region.'
        ),
      ],
    },
    id: 'rollout-plan',
    kind: 'plan',
    title: 'Rollout Plan',
    updatedAt: UPDATED_AT,
    version: 3,
  },
  {
    document: {
      children: [
        {
          children: [{ text: CODE_SOURCE }],
          id: 'rl-code',
          language: 'typescript',
          type: 'codeBlock',
        },
      ],
    },
    id: 'rate-limit-ts',
    kind: 'code',
    language: 'typescript',
    title: 'rate-limit.ts',
    updatedAt: UPDATED_AT,
    version: 12,
  },
];

export const CHAT_DOC_USERS: Readonly<Record<string, UserProfile>> = {
  agent: { id: 'agent', name: 'Agent' },
  dev: { id: 'dev', name: 'Dev Patel' },
  maya: { id: 'maya', name: 'Maya Chen' },
  you: { id: 'you', name: 'You' },
};

export const CHAT_DOC_REVIEW_COMMENTS: readonly ArtifactReviewComment[] = [
  {
    artifactId: 'q4-launch-spec',
    authorId: 'maya',
    blockId: 'spec-risk',
    body: 'Name the fix, not just the risk.',
    createdAt: UPDATED_AT,
    id: 'review-risk',
    quote: RISK_TEXT,
  },
  {
    artifactId: 'rollout-plan',
    authorId: 'maya',
    blockId: 'plan-wave-3',
    body: 'What happens if p95 slips during the first week?',
    createdAt: UPDATED_AT,
    id: 'review-wave-3',
    quote: WAVE_3_TEXT,
  },
  {
    artifactId: 'rate-limit-ts',
    authorId: 'dev',
    blockId: 'rl-code',
    body: '120 per minute throttles the bulk importer. Raise it?',
    createdAt: UPDATED_AT,
    id: 'review-max-requests',
    lineEnd: 3,
    lineStart: 3,
    quote: '  maxRequests: 120,',
  },
];

export const CHAT_DOC_STARTER: AgentWorkspaceComposer = {
  comments: [
    {
      artifactId: 'q4-launch-spec',
      authorId: 'you',
      blockId: 'spec-goals',
      body: '',
      createdAt: UPDATED_AT,
      id: 'starter-goals',
      quote: GOALS_TEXT,
    },
  ],
  prompt: 'Make this a firm commitment with a date and owners.',
};

export const CHAT_DOC_MESSAGES: readonly AgentWorkspaceMessage[] = [
  {
    id: 'intro-user',
    role: 'user',
    text: 'Draft the Q4 launch spec, a rollout plan, and the sync rate limit for Workspace Sync.',
  },
  {
    id: 'intro-agent',
    role: 'agent',
    text: 'Drafted all three. Quote any block to steer the next rewrite, and I will stream it in as tracked changes you can review.',
  },
];

const LAUNCH_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  day: 'numeric',
  month: 'long',
});

const buildSpecGoalsRewrite = () => {
  const now = new Date();
  const quarterEndMonth = Math.floor(now.getMonth() / 3) * 3 + 2;
  const quarterEnd = new Date(now.getFullYear(), quarterEndMonth + 1, 0);
  const daysLeft = Math.floor(
    (quarterEnd.getTime() - now.getTime()) / 86_400_000
  );
  const shipDays = daysLeft >= 6 ? Math.min(21, daysLeft - 1) : 14;
  const freezeDays = daysLeft >= 6 ? Math.max(2, Math.floor(shipDays / 2)) : 5;
  const ship = LAUNCH_DATE_FORMAT.format(
    new Date(now.getTime() + shipDays * 86_400_000)
  );
  const freeze = LAUNCH_DATE_FORMAT.format(
    new Date(now.getTime() + freezeDays * 86_400_000)
  );
  return {
    reply:
      'Turned the goal into a dated commitment and named who owns each dependency.',
    rewrite: `Move all 42 pilot customers to Workspace Sync by ${ship}. Elena owns the cutover, Priya gets 50k-row table hydration under 4s by ${freeze}, and Sam leads on-call support through launch week.`,
  };
};

const REWRITES: Readonly<
  Record<string, Readonly<{ reply: string; rewrite: string }>>
> = {
  'plan-rollback': {
    reply: 'Rollback now has an owner and a time bound.',
    rewrite:
      'Ops on call flips the flag off within 10 minutes and replays the last nightly export. No customer data leaves the primary region.',
  },
  'plan-wave-2': {
    reply:
      'Pinned the review to a fixed time so the owners know when to show up.',
    rewrite:
      'Wave 2 · Dec 2: twelve pilot customers behind the workspace_sync flag, with an error budget review every morning at 9:30.',
  },
  'plan-wave-3': {
    reply: 'Added a hold condition and a fallback, as Maya asked.',
    rewrite:
      'Wave 3 · Dec 12: remaining pilots and self-serve Pro and Enterprise teams, only if p95 hydrate time holds under 4 seconds for five straight days. Otherwise we hold Wave 3 and ship lazy hydration first.',
  },
  'rl-code': {
    reply: 'Raised the ceiling for the bulk importer. Burst stays at 20.',
    rewrite: CODE_REWRITE,
  },
  'spec-risk': {
    reply: 'Kept the risk and named the fix with a target.',
    rewrite:
      'Biggest risk: tables over 50k rows take 40 seconds to hydrate on first open. Lazy row hydration lands in Wave 2 to bring p95 under 4 seconds.',
  },
  'spec-summary': {
    reply: 'Led with the change customers will feel.',
    rewrite:
      'Workspace Sync replaces the nightly export with live two-way sync for docs and tables, shipping to every Pro and Enterprise team in Q4.',
  },
};

const FILLER =
  /\b(?:hoping to|maybe|sometime|really|just|basically|we think that|assuming)\s+/gi;

export const scriptChatDocTurn: AgentTurnHandler = ({ before, blockId }) => {
  if (blockId === 'spec-goals') return buildSpecGoalsRewrite();

  const scripted = REWRITES[blockId];

  if (scripted) return scripted;

  const tightened = before.replace(FILLER, '').replace(/\s{2,}/g, ' ');

  return {
    reply:
      tightened === before
        ? 'This block already reads tight, so I left it as is.'
        : 'Trimmed the filler from the quoted block.',
    rewrite: tightened,
  };
};
