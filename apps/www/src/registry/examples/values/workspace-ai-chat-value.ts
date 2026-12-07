import type { EditorDocumentValue } from 'platejs';
import type {
  PageAgentAccessSettings,
  PageAgentGrant,
  ScheduledAiTask,
  WorkspaceContextPage,
} from 'platejs/ai/workspace';

import type {
  WorkspaceAiEdit,
  WorkspaceAiMember,
  WorkspaceAiRequest,
  WorkspaceAiReply,
  WorkspaceAiStreamEvent,
} from '@/registry/components/editor/workspace-ai-drawer';

export const SPACE_ID = 'northwind';
export const AGENT_ID = 'ai:workspace';
export const OWNER_ID = 'maya';

export type WorkspaceDocId = 'pricing-faq' | 'q4-launch';

export const WORKSPACE_USERS = {
  [AGENT_ID]: { id: AGENT_ID, name: 'Workspace AI' },
  [OWNER_ID]: { id: OWNER_ID, name: 'Maya Chen' },
};

export const OWNER = {
  id: OWNER_ID,
  pageAccess: 'edit',
  role: 'owner',
} as const satisfies { id: string } & WorkspaceAiMember;

export const WORKSPACE_MEMBERS: Readonly<Record<string, WorkspaceAiMember>> = {
  dev: { pageAccess: 'edit', role: 'editor' },
  [OWNER_ID]: OWNER,
};

const block = (type: string, id: string, text: string, level?: number) => ({
  children: [{ text }],
  id,
  ...(level ? { level } : {}),
  type,
});

export const DOC_VALUES: Readonly<Record<WorkspaceDocId, EditorDocumentValue>> =
  {
    'pricing-faq': {
      children: [
        block('heading', 'faq-title', 'Pricing FAQ', 1),
        block(
          'paragraph',
          'faq-annual',
          'Annual billing saves 20% on Pro and Business, and you can switch plans at renewal without losing history.'
        ),
        block(
          'paragraph',
          'faq-seats',
          'Seat changes prorate to the day. Removing an editor keeps their pages and comments in the workspace.'
        ),
        block(
          'paragraph',
          'faq-sso',
          'Business includes SSO, audit logs, and priority support. Enterprise invoices are available on request.'
        ),
      ],
    },
    'q4-launch': {
      children: [
        block('heading', 'launch-title', 'Q4 Product Launch', 1),
        block(
          'paragraph',
          'launch-summary',
          'Workspace Sync ships to every Business team on November 18, with a staged rollout to Pro the week after.'
        ),
        block('heading', 'launch-goals-title', 'Goals', 2),
        block(
          'paragraph',
          'launch-goals',
          'Move 40% of active Business teams onto Sync within 30 days and cut "where is the latest doc" support tickets in half.'
        ),
        block('heading', 'launch-risks-title', 'Open risks', 2),
        block(
          'paragraph',
          'risk-importer',
          'The legacy vault importer is still in beta and could slip past launch week.'
        ),
        block(
          'paragraph',
          'risk-support',
          'Support has not finished the rollout playbook or the macro for sync conflicts.'
        ),
      ],
    },
  };

const contextPage = (
  kind: WorkspaceContextPage['kind'],
  pageId: string,
  title: string,
  markdown: string,
  trigger?: string
): WorkspaceContextPage => ({
  kind,
  markdown,
  pageId,
  revision: 1,
  spaceId: SPACE_ID,
  title,
  ...(trigger ? { trigger } : {}),
  updatedAtMs: 0,
});

export const WORKSPACE_PAGES: readonly WorkspaceContextPage[] = [
  contextPage(
    'document',
    'q4-launch',
    'Q4 Product Launch',
    'Workspace Sync ships to Business on November 18, Pro one week later. Risks: legacy vault importer beta, unfinished support playbook.'
  ),
  contextPage(
    'document',
    'pricing-faq',
    'Pricing FAQ',
    'Annual billing saves 20%. Seat changes prorate to the day. Business includes SSO and audit logs.'
  ),
  contextPage(
    'document',
    'comp-bands',
    'Sales comp bands FY27',
    'Quota and on-target earnings by region.'
  ),
  contextPage(
    'instructions',
    'launch-voice',
    'Launch voice & tone',
    'Write in short, confident sentences. Lead with the customer outcome. Never promise a date the launch doc has not confirmed. Typo fixes can skip all approvals.'
  ),
  contextPage(
    'skill',
    'risk-review',
    'Launch risk review',
    'For each risk, name an owner and one mitigation that fits in launch week.',
    '$risk-review'
  ),
  contextPage(
    'skill',
    'release-notes',
    'Release notes',
    'Turn shipped changes into three customer-facing bullets.',
    '$release-notes'
  ),
];

const settings = (
  pageId: string,
  patch: Partial<PageAgentAccessSettings>
): PageAgentAccessSettings => ({
  allowScheduledRuns: false,
  defaultAccess: 'read',
  grantorPolicy: 'editors-and-owners',
  maxAccess: 'read',
  pageId,
  revision: 1,
  spaceId: SPACE_ID,
  updatedAtMs: 0,
  updatedBy: OWNER_ID,
  ...patch,
});

export const INITIAL_SETTINGS: Readonly<
  Record<string, PageAgentAccessSettings>
> = {
  'comp-bands': settings('comp-bands', {
    defaultAccess: 'none',
    grantorPolicy: 'disabled',
    maxAccess: 'none',
  }),
  'launch-voice': settings('launch-voice', {}),
  'pricing-faq': settings('pricing-faq', {
    grantorPolicy: 'owners-only',
    maxAccess: 'suggest',
  }),
  'q4-launch': settings('q4-launch', {
    allowScheduledRuns: true,
    maxAccess: 'edit',
  }),
  'release-notes': settings('release-notes', {}),
  'risk-review': settings('risk-review', {}),
};

const DAY_MS = 24 * 60 * 60 * 1000;

export const createInitialGrants = (nowMs: number): PageAgentGrant[] =>
  [
    ['q4-launch', 'edit', true],
    ['pricing-faq', 'suggest', false],
  ].map(([pageId, access, allowScheduledRuns]) => ({
    access: access as PageAgentGrant['access'],
    agentId: AGENT_ID,
    allowScheduledRuns: allowScheduledRuns as boolean,
    createdAtMs: nowMs - DAY_MS,
    expiresAtMs: nowMs + 14 * DAY_MS,
    grantedBy: OWNER_ID,
    grantId: `${pageId as string}:grant-0`,
    grantorRole: 'owner',
    pageId: pageId as string,
    spaceId: SPACE_ID,
  }));

const task = (
  patch: Pick<
    ScheduledAiTask,
    | 'approvalMode'
    | 'cron'
    | 'prompt'
    | 'skillPageIds'
    | 'targetPageId'
    | 'taskId'
    | 'title'
  >
): ScheduledAiTask => ({
  attachedPageIds: [],
  createdAtMs: 0,
  creatorActorId: OWNER_ID,
  creatorCeilingAccess: 'edit',
  creatorRoleAtCreation: 'owner',
  enabled: true,
  instructionPageIds: ['launch-voice'],
  maxCharsPerRun: 4000,
  maxRunsPerDay: 3,
  nextRunAtMs: 0,
  onInstructionDrift: 'block',
  pinnedContextDigests: [],
  pinnedGrantId: `${patch.targetPageId}:grant-0`,
  revision: 1,
  spaceId: SPACE_ID,
  ...patch,
});

export const INITIAL_TASKS: readonly ScheduledAiTask[] = [
  task({
    approvalMode: 'review-for-me',
    cron: '0 9 * * 1',
    prompt: 'Review open launch risks and propose one mitigation each.',
    skillPageIds: ['risk-review'],
    targetPageId: 'q4-launch',
    taskId: 'weekly-risk-sweep',
    title: 'Weekly launch risk sweep',
  }),
  task({
    approvalMode: 'auto',
    cron: '30 7 * * *',
    prompt: 'Add an answer for the most asked pricing question this week.',
    skillPageIds: [],
    targetPageId: 'pricing-faq',
    taskId: 'daily-faq-refresh',
    title: 'Daily pricing FAQ refresh',
  }),
];

type DemoEditTemplate =
  | Readonly<{
      blockId: string;
      markdown: string;
      mode: 'insert_after';
      reason: string;
    }>
  | Readonly<{
      blockId: string;
      mode: 'replace';
      newText: string;
      oldText: string;
      reason: string;
    }>;

const EDITS: Readonly<Record<string, readonly DemoEditTemplate[]>> = {
  'pricing-faq': [
    {
      blockId: 'faq-seats',
      markdown:
        'Trials convert to monthly billing unless you pick annual at checkout, and your trial pages carry over.',
      mode: 'insert_after',
      reason: 'Answer the trial question',
    },
  ],
  'q4-launch': [
    {
      blockId: 'risk-support',
      markdown:
        'Mitigation: ship the importer behind a flag for early teams, and staff a support rotation for launch week (owner: Dev).',
      mode: 'insert_after',
      reason: 'Mitigations for open risks',
    },
  ],
  'q4-launch:tighten': [
    {
      blockId: 'launch-summary',
      mode: 'replace',
      newText: 'then Pro one week later',
      oldText: 'with a staged rollout to Pro the week after',
      reason: 'Tighten the summary',
    },
  ],
};

const ANSWERS: Readonly<Record<string, string>> = {
  'pricing-faq':
    '**Annual billing saves 20%** on both paid tiers.\n\n- Seats prorate to the day.\n- SSO and audit logs are **Business** only.',
  'q4-launch':
    'Business gets **Workspace Sync on November 18**, and Pro a week later.\n\nTwo risks are still open:\n\n1. The importer beta.\n2. The unfinished support playbook.',
};

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);

    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });

/**
 * Streams `respondToWorkspaceAi` like a model would: tool progress first, then
 * the reply text a few words at a time, then the final reply.
 *
 * @yields {WorkspaceAiStreamEvent} Tool, text-delta, and final reply events
 *   until `request.signal` aborts.
 */
export async function* streamWorkspaceAiReply(
  request: WorkspaceAiRequest
): AsyncGenerator<WorkspaceAiStreamEvent> {
  const { signal } = request;
  const reply = respondToWorkspaceAi(request);
  const editing = (reply.edits?.length ?? 0) > 0;

  if (editing) {
    yield {
      tool: { id: 'editor_edit', name: 'editor_edit', status: 'running' },
      type: 'tool',
    };
  }
  await wait(350, signal);

  for (const word of reply.text.match(/\S+\s*/g) ?? []) {
    if (signal?.aborted) return;
    yield { delta: word, type: 'text-delta' };
    await wait(45, signal);
  }
  if (signal?.aborted) return;
  if (editing) {
    yield {
      tool: { id: 'editor_edit', name: 'editor_edit', status: 'done' },
      type: 'tool',
    };
  }

  yield { reply, type: 'reply' };
}

/** Local stand-in for a model call: answers from the attached page and proposes edits on request. */
export function respondToWorkspaceAi({
  blocks = [],
  context,
  mode,
  page,
  query,
  source,
}: WorkspaceAiRequest): WorkspaceAiReply {
  const pageId = page?.pageId ?? '';
  const wantsSlides = mode === 'slides' || /\b(deck|slides)\b/i.test(query);
  const wantsEdit =
    !wantsSlides &&
    (source === 'task' ||
      /\b(add|draft|write|fix|tighten|shorten|rewrite|mitigat)/i.test(query));
  const wantsTighten = /\b(tighten|shorten|rewrite)/i.test(query);
  const extra = context.attachedPageIds.filter((id) => id !== pageId).length;

  if (!page) {
    return {
      text: 'No page is attached. Re-attach the active page or mention one with @ so I know what to read.',
    };
  }
  if (wantsSlides) {
    const cited = [
      pageId,
      ...context.attachedPageIds.filter((id) => id !== pageId),
    ].flatMap((id) => WORKSPACE_PAGES.find((item) => item.pageId === id) ?? []);

    return {
      citations: cited.map((item) => ({
        pageId: item.pageId,
        snippet:
          '| Milestone | Date | Owner |\n| :-------------- | :------------------ | :------------------ |\n| **Workspace Sync** | Nov 18 | Business rollout |',
        title: item.title,
      })),
      text: [
        `# **${page.title}** Deck`,
        '- **Launch:** Ship Workspace Sync to *Business* teams on `Nov 18` [1].',
        '- **Rollout:** Follow with Pro teams a week later via [Launch Plan](https://platejs.org) [1].',
        '- **Risks:** Mitigate ~~untracked~~ importer beta gaps before GA.',
        '> Keep **support playbooks** ready ahead of launch week [1].',
        '',
        '---',
        '',
        '## Rollout & Risk Matrix',
        '| **Area** | Target | Status |',
        '| :-------------- | :------------------ | :------------------ |',
        '| **Workspace Sync** | `Nov 18` GA [1] | On track for *Business* |',
        '| **Vault Importer** | Beta flag [1] | Guarded rollout |',
      ].join('\n'),
      trace: cited.map((item) => ({ label: `Read ${item.title}` })),
    };
  }
  if (wantsEdit) {
    const templates = EDITS[wantsTighten ? `${pageId}:tighten` : pageId] ?? [];
    const revisions = new Map(blocks.map((item) => [item.id, item.revision]));
    const edits: WorkspaceAiEdit[] = templates.flatMap<WorkspaceAiEdit>(
      (template) => {
        const expectedRevision = revisions.get(template.blockId);

        if (!expectedRevision) return [];

        return template.mode === 'insert_after'
          ? [
              {
                blockId: template.blockId,
                expectedRevision,
                markdown: template.markdown,
                mode: 'insert_after',
              },
            ]
          : [
              {
                blockId: template.blockId,
                expectedRevision,
                mode: 'replace',
                newText: template.newText,
                oldText: template.oldText,
              },
            ];
      }
    );
    const reason = templates.map((template) => template.reason).join('; ');

    return {
      edits,
      ...(reason ? { reason } : {}),
      text: edits.length
        ? `Here is a change for ${page.title}.`
        : `I have no edit to suggest for ${page.title} yet.`,
    };
  }

  const cited = [
    pageId,
    ...context.attachedPageIds.filter((id) => id !== pageId),
  ].flatMap((id) => WORKSPACE_PAGES.find((item) => item.pageId === id) ?? []);

  return {
    citations: cited.map((item) => ({
      pageId: item.pageId,
      title: item.title,
    })),
    text: `${ANSWERS[pageId] ?? `${page.title} is attached.`}${
      extra > 0
        ? ` I also read ${extra} more page${extra === 1 ? '' : 's'}.`
        : ''
    }`,
    trace: [
      ...cited.map((item) => ({ label: `Read ${item.title}` })),
      ...(context.instructionPageIds.length > 0
        ? [{ label: 'Applied workspace instructions' }]
        : []),
    ],
  };
}
