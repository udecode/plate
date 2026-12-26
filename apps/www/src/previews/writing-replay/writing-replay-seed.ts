import {
  appendReplayEvent,
  type AuthorshipOrigin,
  type ReplayEvent,
} from './writing-replay-model';

/** Preview only: sign on a server, because a writer who holds the key can forge the receipt. */
export const DEFAULT_SIGNING_KEY = 'writing-replay-demo-receipt-key-v1';
export const SIGNING_KEY_ID = 'ed-auth-2026-hmac-sha256';

export const AUTHOR_NAMES: Readonly<Record<string, string>> = {
  ai: 'AI Assistant',
  clipboard: 'External paste',
  maya: 'Maya Lin',
};

/** Text the "Write live" samples insert, one signed commit per chunk. */
export const LIVE_SAMPLES = {
  ai: [
    'Cryptographic authorship receipts bind each keystroke burst ',
    'to a verifiable hash chain, letting editors distinguish ',
    'deliberate human revision from one-click generation.',
  ],
  paste: [
    'According to archival records, coastal trade leagues preserved independent legal registries across three political transitions.',
  ],
};

const PASTED_CLAIM =
  'Urban historians note that municipal guilds, harbor charters, and merchant courts operate independently of dynastic succession.';
const AI_DRAFT = [
  'In modern publishing and education, ',
  'transparent revision trails matter for the same reason: ',
  'durable trust comes from seeing how ideas were built.',
] as const;

type BlockKey = 'h1' | 'p1' | 'p2' | 'p3' | 'p4';

/** Each step appends text to a block, or applies a `[find, replace]` revision to it. */
const ESSAY_SCRIPT: ReadonlyArray<
  readonly [
    at: number,
    key: BlockKey,
    edit: string | readonly [find: string, replace: string],
    summary: string,
    origin?: AuthorshipOrigin,
  ]
> = [
  [0, 'h1', 'Why Cities', 'Started the title'],
  [2400, 'h1', ' Outlive Empires', 'Completed the title'],
  [6200, 'p1', 'Empires collapse ', 'Opened with the subject'],
  [10_100, 'p1', 'when trade routes shift, ', 'Added the cause'],
  [15_400, 'p1', 'yet port cities ', 'Drafted the port cities claim'],
  [20_200, 'p1', 'keep surviving after ', 'Tried a first verb'],
  [24_900, 'p1', ['surviving after ', ''], 'Deleted the weak verb'],
  [31_400, 'p1', 'reinventing themselves ', 'Chose a sharper verb'],
  [37_800, 'p1', 'long after ', 'Extended the claim'],
  [43_600, 'p1', 'imperial borders dissolve.', 'Finished the thesis'],
  [74_000, 'p2', PASTED_CLAIM, '+127 chars in 14 ms', 'pasted'],
  [86_400, 'p2', ['independently of', ''], 'Trimmed the pasted wording'],
  [93_200, 'p2', ['operate ', 'operate apart from'], 'Rewrote it by hand'],
  [
    104_000,
    'p2',
    ['succession.', 'succession, so Alexandria outlasted four rulers.'],
    'Added an example',
  ],
  [138_000, 'p3', AI_DRAFT[0], 'Started a paragraph', 'ai'],
  [139_100, 'p3', AI_DRAFT[1], 'Streamed the rationale', 'ai'],
  [140_300, 'p3', AI_DRAFT[2], 'Finished the paragraph', 'ai'],
  [166_000, 'p4', 'A finished page ', 'Started the closing line'],
  [172_200, 'p4', 'hides its origin; ', 'Drafted the contrast'],
  [178_500, 'p4', 'a signed timeline proves ', 'Added the timeline claim'],
  [184_000, 'p4', 'who wrote every word.', 'Completed the essay'],
];

/** Builds the deterministic essay session on the same chain that signs live edits. */
export const createSeededWritingReplaySession = () => {
  const blocks = new Map<BlockKey, string>();
  let events: readonly ReplayEvent[] = [];

  for (const [at, key, edit, summary, origin = 'typed'] of ESSAY_SCRIPT) {
    const text = blocks.get(key) ?? '';

    blocks.set(
      key,
      typeof edit === 'string' ? text + edit : text.replace(edit[0], edit[1])
    );
    events = appendReplayEvent(events, {
      origin,
      signingKey: DEFAULT_SIGNING_KEY,
      summary,
      timestampMs: at,
      value: [...blocks].map(([id, blockText]) => ({
        children: [{ text: blockText }],
        id: `replay-${id}`,
        ...(id === 'h1'
          ? { level: 2, type: 'heading' }
          : { type: 'paragraph' }),
      })),
    });
  }

  return { events, signingKey: DEFAULT_SIGNING_KEY };
};
