import type { ElementNode, Value } from 'platejs';

import type {
  AuthorshipOrigin,
  ReplayAnomalyFlag,
  ReplayAuthor,
} from './writing-replay-provenance';

/** Default authors for the seeded EdTech essay replay. */
export const SEEDED_REPLAY_AUTHORS: Readonly<Record<string, ReplayAuthor>> =
  Object.freeze({
    ai: {
      id: 'ai',
      kind: 'ai',
      name: 'AI Assistant',
      role: 'Draft model',
    },
    clipboard: {
      id: 'clipboard',
      kind: 'human',
      name: 'External Paste',
      role: 'Clipboard',
    },
    maya: {
      id: 'maya',
      kind: 'human',
      name: 'Maya Lin',
      role: 'Student',
    },
  });

export const SEEDED_ESSAY_TITLE = 'Why Cities Outlive Empires';

const makeEssayValue = (blocks: {
  h1: string;
  p1?: string;
  p2?: string;
  p3?: string;
  p4?: string;
}): Value => {
  const nodes: ElementNode[] = [
    {
      children: [{ text: blocks.h1 }],
      id: 'replay-h1',
      level: 2,
      type: 'heading',
    },
  ];

  if (blocks.p1 !== undefined) {
    nodes.push({
      children: [{ text: blocks.p1 }],
      id: 'replay-p1',
      type: 'paragraph',
    });
  }
  if (blocks.p2 !== undefined) {
    nodes.push({
      children: [{ text: blocks.p2 }],
      id: 'replay-p2',
      type: 'paragraph',
    });
  }
  if (blocks.p3 !== undefined) {
    nodes.push({
      children: [{ text: blocks.p3 }],
      id: 'replay-p3',
      type: 'paragraph',
    });
  }
  if (blocks.p4 !== undefined) {
    nodes.push({
      children: [{ text: blocks.p4 }],
      id: 'replay-p4',
      type: 'paragraph',
    });
  }

  return nodes;
};

export type ScriptedEssayFrame = Readonly<{
  authorId: string;
  flag?: ReplayAnomalyFlag | null;
  origin: AuthorshipOrigin;
  summary: string;
  timestampMs: number;
  value: Value;
}>;

export const buildScriptedEssayFrames = (): readonly ScriptedEssayFrame[] => {
  const frames: ScriptedEssayFrame[] = [];
  const push = (
    timestampMs: number,
    authorId: string,
    origin: AuthorshipOrigin,
    summary: string,
    blocks: Parameters<typeof makeEssayValue>[0],
    flag: ReplayAnomalyFlag | null = null
  ) => {
    frames.push({
      authorId,
      flag,
      origin,
      summary,
      timestampMs,
      value: makeEssayValue(blocks),
    });
  };

  // Phase 1: Maya types the heading and opening thesis with natural cadence + revision.
  push(0, 'maya', 'typed', 'Started essay title', { h1: 'Why Cities' });
  push(2400, 'maya', 'typed', 'Completed essay title', {
    h1: SEEDED_ESSAY_TITLE,
  });

  const h1 = SEEDED_ESSAY_TITLE;

  push(6200, 'maya', 'typed', 'Typed opening subject', {
    h1,
    p1: 'Empires collapse ',
  });
  push(10_100, 'maya', 'typed', 'Typed trade routes clause', {
    h1,
    p1: 'Empires collapse when trade routes shift, ',
  });
  push(15_400, 'maya', 'typed', 'Drafted port cities claim', {
    h1,
    p1: 'Empires collapse when trade routes shift, yet port cities ',
  });
  push(20_200, 'maya', 'typed', 'Typed first verb draft', {
    h1,
    p1: 'Empires collapse when trade routes shift, yet port cities keep surviving after ',
  });
  push(24_900, 'maya', 'typed', 'Backspaced weak verb', {
    h1,
    p1: 'Empires collapse when trade routes shift, yet port cities keep ',
  });
  push(31_400, 'maya', 'typed', 'Rewrote with sharper verb', {
    h1,
    p1: 'Empires collapse when trade routes shift, yet port cities keep reinventing themselves ',
  });
  push(37_800, 'maya', 'typed', 'Typed imperial borders phrase', {
    h1,
    p1: 'Empires collapse when trade routes shift, yet port cities keep reinventing themselves long after ',
  });
  push(43_600, 'maya', 'typed', 'Finished opening thesis', {
    h1,
    p1: 'Empires collapse when trade routes shift, yet port cities keep reinventing themselves long after imperial borders dissolve.',
  });

  const p1 =
    'Empires collapse when trade routes shift, yet port cities keep reinventing themselves long after imperial borders dissolve.';

  // Phase 2: Sudden clipboard paste burst (single frame, +127 chars in 14 ms).
  const pastedParagraph =
    'Urban historians note that municipal guilds, harbor charters, and merchant courts operate independently of dynastic succession.';

  push(
    74_000,
    'clipboard',
    'pasted',
    'Clipboard paste burst (+127 chars in 14ms)',
    {
      h1,
      p1,
      p2: pastedParagraph,
    },
    'paste-burst'
  );

  // Phase 3: Maya edits inside the pasted paragraph to show character-level mixed spans.
  push(86_400, 'maya', 'typed', 'Trimmed pasted wording', {
    h1,
    p1,
    p2: 'Urban historians note that municipal guilds, harbor charters, and merchant courts operate  dynastic succession.',
  });
  push(93_200, 'maya', 'typed', 'Rewrote pasted phrase by hand', {
    h1,
    p1,
    p2: 'Urban historians note that municipal guilds, harbor charters, and merchant courts operate apart from dynastic succession.',
  });
  push(104_000, 'maya', 'typed', 'Added human example clause', {
    h1,
    p1,
    p2: 'Urban historians note that municipal guilds, harbor charters, and merchant courts operate apart from dynastic succession, so Alexandria outlasted four rulers.',
  });

  const p2 =
    'Urban historians note that municipal guilds, harbor charters, and merchant courts operate apart from dynastic succession, so Alexandria outlasted four rulers.';

  // Phase 4: AI Assistant streams Paragraph 3 in fast model chunks.
  push(
    138_000,
    'ai',
    'ai',
    'AI Assistant started drafting paragraph',
    {
      h1,
      p1,
      p2,
      p3: 'In modern publishing and education, ',
    },
    'ai-block'
  );
  push(
    139_100,
    'ai',
    'ai',
    'AI Assistant streamed rationale',
    {
      h1,
      p1,
      p2,
      p3: 'In modern publishing and education, transparent revision trails matter for the same reason: ',
    },
    'ai-block'
  );
  push(
    140_300,
    'ai',
    'ai',
    'AI Assistant finished block (+143 chars)',
    {
      h1,
      p1,
      p2,
      p3: 'In modern publishing and education, transparent revision trails matter for the same reason: durable trust comes from seeing how ideas were built.',
    },
    'ai-block'
  );

  const p3 =
    'In modern publishing and education, transparent revision trails matter for the same reason: durable trust comes from seeing how ideas were built.';

  // Phase 5: Maya types a crisp human closing sentence.
  push(166_000, 'maya', 'typed', 'Started closing sentence', {
    h1,
    p1,
    p2,
    p3,
    p4: 'A finished page ',
  });
  push(172_200, 'maya', 'typed', 'Drafted contrast clause', {
    h1,
    p1,
    p2,
    p3,
    p4: 'A finished page hides its origin; ',
  });
  push(178_500, 'maya', 'typed', 'Typed timeline claim', {
    h1,
    p1,
    p2,
    p3,
    p4: 'A finished page hides its origin; a signed timeline proves ',
  });
  push(184_000, 'maya', 'typed', 'Completed signed essay', {
    h1,
    p1,
    p2,
    p3,
    p4: 'A finished page hides its origin; a signed timeline proves who wrote every word.',
  });

  return frames;
};

/** Sample AI paragraph streamed when a user tests live AI capture in Compose mode. */
export const LIVE_AI_SAMPLE_CHUNKS: readonly string[] = [
  'Cryptographic authorship receipts bind each keystroke burst ',
  'to a verifiable hash chain, letting editors distinguish ',
  'deliberate human revision from one-click generation.',
];

/** Sample external quote pasted when a user tests live paste capture in Compose mode. */
export const LIVE_PASTE_SAMPLE_TEXT =
  'According to archival records, coastal trade leagues preserved independent legal registries across three political transitions.';
