import {
  type DocumentJSON,
  type EditorOptions,
  isElementNode,
  type NodeJSON,
} from 'platejs';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

/** Replacement text keyed by block id. */
export type BlockEdits = Readonly<Record<string, string>>;

export type DraftRound = Readonly<{
  /** Edits the AI draft makes to the captured base. */
  incoming: BlockEdits;
  /** Edits that land in the live document while the draft is written. */
  live: BlockEdits;
}>;

const heading = (id: string, level: number, text: string) => ({
  children: [{ text }],
  id,
  level,
  type: 'heading',
});

const task = (id: string, checked: boolean, children: readonly NodeJSON[]) => ({
  checked,
  children,
  id,
  indent: 1,
  listType: 'task',
  type: 'paragraph',
});

/** The live brief, after the edits people made since the first draft began. */
export const launchBriefValue: readonly NodeJSON[] = [
  heading('title', 1, 'Field Sync v2.4 launch brief'),
  {
    children: [
      { bold: true, text: 'Build' },
      { text: ' ' },
      { code: true, text: 'v2.4.0-rc.2' },
      { text: ' · ' },
      { bold: true, text: 'Target' },
      { text: ' March 12' },
    ],
    id: 'meta',
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [
          { bold: true, text: 'Canary gate.' },
          {
            text: ' Hold above 99.8% crash-free for 24 hours per step.',
          },
        ],
        id: 'gate-text',
        type: 'paragraph',
      },
    ],
    icon: '🚦',
    id: 'gate',
    type: 'callout',
  },
  heading('rollout-heading', 2, 'Rollout schedule'),
  {
    children: [
      {
        text: 'Start with 5% of field crews on Tuesday, then hold at 25% until the night shift signs off.',
      },
    ],
    id: 'rollout',
    type: 'paragraph',
  },
  heading('checklist-heading', 2, 'Launch checklist'),
  task('task-build', true, [
    { bold: true, text: 'Freeze the build' },
    { text: ' and tag ' },
    { code: true, text: 'release/2.4' },
  ]),
  task('task-support', true, [
    { text: 'Brief the support team on offline error codes' },
  ]),
  task('task-guide', false, [
    { text: 'Publish the ' },
    {
      children: [{ text: 'offline sync guide' }],
      type: 'link',
      url: 'https://example.com/docs/offline-sync',
    },
    { text: ' for crew leads' },
  ]),
  heading('performance-heading', 2, 'Performance & telemetry'),
  {
    children: [
      {
        text: 'Cold sync finishes in 4.2 seconds on a 3G connection with 500 queued reports.',
      },
    ],
    id: 'sync',
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Battery drain, queue depth and retry count reach the field dashboard every 15 minutes.',
      },
    ],
    id: 'telemetry',
    type: 'paragraph',
  },
  heading('rollback-heading', 2, 'Rollback plan'),
  {
    children: [
      {
        text: 'Any crew can return to v2.3 from the device menu. Unsent reports stay queued.',
      },
    ],
    id: 'rollback',
    type: 'paragraph',
  },
];

/** Text the first draft started from, for the blocks people edited since. */
export const firstBaseEdits: BlockEdits = {
  rollout:
    'Start with 5% of field crews on Monday, then open the release to every region by Friday.',
  telemetry:
    'Battery drain and queue depth reach the field dashboard every 15 minutes.',
};

export const firstDraftEdits: BlockEdits = {
  rollout:
    'Start with 10% of field crews on Monday, then add one region a day while crash-free sessions stay above 99.8%.',
  sync: 'Cold sync finishes in 1.8 seconds on a 3G connection with 2,000 queued reports.',
};

type RoundOptions = Readonly<{
  incoming: Readonly<Record<string, readonly [string, string]>>;
  live: Readonly<Record<string, readonly [string, string]>>;
}>;

// Two phrasings per block, so a round still changes text that an earlier
// round already merged.
const followUpRounds: readonly RoundOptions[] = [
  {
    incoming: {
      'task-guide': [
        'Publish the offline sync guide for crew leads and support',
        'Publish the offline sync guide with rollback steps for crew leads',
      ],
      telemetry: [
        'Battery drain, queue depth and retry count reach the field dashboard hourly, with an alert above 200 queued reports.',
        'Battery drain, queue depth and retry count reach the field dashboard daily, with a summary for each region.',
      ],
    },
    live: {
      telemetry: [
        'Battery drain, queue depth and retry count reach the field dashboard every 5 minutes during the canary.',
        'Battery drain, queue depth and retry count reach the field dashboard every minute until launch day.',
      ],
    },
  },
  {
    incoming: {
      rollout: [
        'Start with 15% of field crews on Wednesday, then double the share each day the canary gate holds.',
        'Start with 20% of field crews on Monday, then add the northern regions before the weekend.',
      ],
      sync: [
        'Cold sync finishes in 1.4 seconds on a 3G connection with 5,000 queued reports.',
        'Cold sync finishes in 1.1 seconds on a 3G connection with 8,000 queued reports.',
      ],
      telemetry: [
        'Battery drain, queue depth and retry count reach the field dashboard live, with paging for the on-call lead.',
        'Battery drain, queue depth and retry count reach the field dashboard twice a day, with a weekly digest.',
      ],
    },
    live: {
      rollout: [
        'Start with 5% of field crews on Thursday, then pause until depot audits close.',
        'Start with 5% of field crews on Friday, then wait for sign-off from every depot.',
      ],
      telemetry: [
        'Battery drain, queue depth and retry count reach the field dashboard every 10 minutes in all depots.',
        'Battery drain, queue depth and retry count reach the field dashboard every 30 minutes after launch.',
      ],
    },
  },
];

const blockId = (block: NodeJSON) =>
  'id' in block && typeof block.id === 'string' ? block.id : '';

const replaceBlockText = (block: NodeJSON, text: string): NodeJSON => {
  if (!isElementNode(block)) return block;

  const link = block.children.find(
    (child) =>
      child &&
      typeof child === 'object' &&
      'type' in child &&
      child.type === 'link'
  );

  if (link) {
    const linkLabel = nodeText(link);
    const index = linkLabel ? text.indexOf(linkLabel) : -1;

    if (index !== -1) {
      const before = text.slice(0, index);
      const after = text.slice(index + linkLabel.length);

      return {
        ...block,
        children: [
          ...(before ? [{ text: before }] : []),
          link,
          ...(after ? [{ text: after }] : []),
        ],
      };
    }
  }

  return { ...block, children: [{ text }] };
};

/** Returns `document` with the text of every block named in `edits` replaced. */
export const editBlocks = (
  document: DocumentJSON,
  edits: BlockEdits
): DocumentJSON => ({
  ...document,
  children: document.children.map((block) => {
    const id = blockId(block);

    return id in edits ? replaceBlockText(block, edits[id]) : block;
  }),
});

/** An ID-less draft of `base`, shaped like model or Markdown output. */
export const createDraft = (
  base: DocumentJSON,
  edits: BlockEdits
): EditorOptions['initialValue'] =>
  editBlocks(base, edits).children.map((block) =>
    Object.fromEntries(Object.entries(block).filter(([key]) => key !== 'id'))
  ) as unknown as readonly NodeJSON[];

/** The draft as far as it is written, `progress` running from 0 to 1. */
export const createPartialDraft = (
  base: DocumentJSON,
  edits: BlockEdits,
  progress: number
): EditorOptions['initialValue'] => {
  const drafts = Object.entries(edits).map(
    ([id, text]) => [id, text.split(' ')] as const
  );
  const total = drafts.reduce((sum, [, words]) => sum + words.length, 0);
  let budget = Math.ceil(total * progress);
  const written: Record<string, string> = {};

  for (const [id, words] of drafts) {
    if (budget <= 0) break;
    written[id] = words.slice(0, budget).join(' ');
    budget -= words.length;
  }

  return createDraft(base, written);
};

/** The next round's edits, each one different from the text now in `base`. */
export const createFollowUpRound = (
  base: DocumentJSON,
  round: number
): DraftRound => {
  const texts = new Map(
    base.children.map((block) => [blockId(block), nodeText(block)])
  );
  const pick = (options: RoundOptions['incoming']): BlockEdits =>
    Object.fromEntries(
      Object.entries(options).flatMap(([id, [first, second]]) =>
        texts.has(id) ? [[id, texts.get(id) === first ? second : first]] : []
      )
    );
  const { incoming, live } = followUpRounds[round % followUpRounds.length];

  return { incoming: pick(incoming), live: pick(live) };
};

/** The live edits whose blocks still hold the text captured in `base`. */
export const untouchedEdits = (
  document: DocumentJSON,
  base: DocumentJSON,
  edits: BlockEdits
) => {
  const captured = new Map(
    base.children.map((block) => [blockId(block), nodeText(block)])
  );

  return document.children.flatMap((block, index) => {
    const id = blockId(block);

    return id in edits && captured.get(id) === nodeText(block)
      ? [{ index, text: edits[id] }]
      : [];
  });
};
