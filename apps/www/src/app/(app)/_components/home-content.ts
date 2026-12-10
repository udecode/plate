import type { Descendant, EditorDocumentValue, Value } from 'platejs';
import type { SavedComments } from 'platejs/comments';

import type { PromptChatMessage } from '@/registry/blocks/editor-prompt/components/editor/prompt-composer';
import {
  formatPromptCite,
  formatPromptMention,
} from '@/registry/components/editor/prompt-message';
import type { UserProfile } from '@/registry/components/editor/user-directory';

const svgAvatar = (svg: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${svg}</svg>`
  )}`;

const initialAvatar = (initial: string, fill: string) =>
  svgAvatar(
    `<rect width="24" height="24" fill="${fill}"/><text x="12" y="16.2" fill="#fff" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif" font-size="11.5" font-weight="600" text-anchor="middle">${initial}</text>`
  );

const PLATE_AI_AVATAR = svgAvatar(
  '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#27272a"/><stop offset="1" stop-color="#09090b"/></linearGradient></defs><rect width="24" height="24" rx="5" fill="url(#g)"/><rect x=".5" y=".5" width="23" height="23" rx="4.5" fill="none" stroke="#fff" stroke-opacity=".14"/><path fill="#fff" d="M11 5.5c.55 3.7 2.3 5.45 6 6-3.7.55-5.45 2.3-6 6-.55-3.7-2.3-5.45-6-6 3.7-.55 5.45-2.3 6-6Z"/><path fill="#fff" fill-opacity=".8" d="M17.5 3.5c.2 1.3.7 1.8 2 2-1.3.2-1.8.7-2 2-.2-1.3-.7-1.8-2-2 1.3-.2 1.8-.7 2-2Z"/>'
);

export const HOME_USERS: Readonly<Record<string, UserProfile>> = {
  ai: { avatarUrl: PLATE_AI_AVATAR, id: 'ai', name: 'Plate AI' },
  devon: {
    avatarUrl: initialAvatar('D', '#0369A1'),
    id: 'devon',
    name: 'Devon Brooks',
  },
  maya: {
    avatarUrl: initialAvatar('M', '#7C3AED'),
    id: 'maya',
    name: 'Maya Chen',
  },
  user: { id: 'user', name: 'You' },
};

const RETENTION_AT = 1_796_810_400_000;
const RETENTION_CHANGE = '5d0c1f0e-7a52-4a0b-9d5e-3f1c8a2b6e10';
const RETENTION_KEY = `["${RETENTION_CHANGE}",${RETENTION_AT}]`;
const RETENTION_REASON = 'Matches Halcyon DPA §4.2: 30-day purge cap.';

const aiEdit = (kind: 'delete' | 'insert') => [
  { at: RETENTION_AT, author: 'ai', change: RETENTION_CHANGE, kind },
];

const REVIEW_LEAD = 'Every AI edit lands as a tracked suggestion. ';
const REVIEW_QUOTE = 'A named reviewer accepts or rejects it';
const REVIEW_TAIL =
  ' before the clause changes, and each decision is written to the audit ledger.';

const text = (value: string, marks: Record<string, unknown> = {}) => ({
  ...marks,
  text: value,
});

const p = (...children: Descendant[]) => ({ children, type: 'paragraph' });

const table = (rows: string[][]) => ({
  children: rows.map((cells, rowIndex) => ({
    children: cells.map((cell) => ({
      children: [p(text(cell))],
      header: rowIndex === 0,
      type: 'tableCell',
    })),
    type: 'tableRow',
  })),
  stickyHeader: true,
  type: 'table',
});

const task = (id: string, label: string, checked: boolean) => ({
  checked,
  children: [text(label)],
  id,
  indent: 1,
  listId: 'lr-go',
  listType: 'task',
  type: 'paragraph',
});

/** The live Docs tile: an AI launch review with one open redline and thread. */
export const HOME_DOCS_TITLE = 'Copilot GA launch review';

/**
 * Seeded Plate AI compliance-lint findings replayed as an inline tail-of-line
 * annotation in Docs. Ordered by preference so the overlay picks a phrase whose
 * trailing whitespace on that line fits the pill without covering body text.
 */
export const HOME_DOCS_LINT_CANDIDATES = [
  {
    fix: 'immutable ledger',
    phrase: 'audit ledger',
    rule: 'SOC 2',
    tail: 'audit ledger.',
  },
  {
    fix: 'encrypted stores',
    phrase: 'backup stores',
    rule: 'DPA §4.2',
    tail: 'backup stores.',
  },
] as const;

export const homeDocsValue: EditorDocumentValue = {
  children: [
    {
      children: [{ text: HOME_DOCS_TITLE }],
      id: 'lr.title',
      level: 1,
      type: 'heading',
    },
    {
      children: [
        { bold: true, text: 'Owner' },
        { text: ' Maya Chen, GC · ' },
        { bold: true, text: 'Target' },
        { text: ' Dec\u00A018' },
      ],
      id: 'lr.meta',
      type: 'paragraph',
    },
    {
      children: [
        {
          text: 'Customer contracts stay in-region and never train shared models. Prompt and completion logs are retained for ',
        },
        { authored: aiEdit('delete'), text: '90\u00A0days' },
        { authored: aiEdit('insert'), text: '30\u00A0days' },
        { text: ', then purged from primary and backup stores.' },
      ],
      id: 'lr.retention',
      type: 'paragraph',
    },
    {
      children: [{ text: `${REVIEW_LEAD}${REVIEW_QUOTE}${REVIEW_TAIL}` }],
      id: 'lr.review',
      type: 'paragraph',
    },
    {
      children: [{ text: 'Go / no-go' }],
      id: 'lr.go.title',
      level: 2,
      type: 'heading',
    },
    task('lr.go.1', 'Pen test closed with zero critical findings', true),
    task('lr.go.2', 'DPA signed by three design partners', true),
    task(
      'lr.go.3',
      'Prompt-injection suite at 100% on the redline agent',
      false
    ),
    task(
      'lr.go.4',
      'General Counsel sign-off on the Section 8.2 liability cap',
      false
    ),
    {
      children: [
        {
          children: [
            { bold: true, text: '§8.4 Output indemnity.' },
            {
              text: ' Provider defends Customer against third-party IP claims on model outputs, uncapped. Locked by Legal, Dec 4.',
            },
          ],
          id: 'lr.locked.p',
          type: 'paragraph',
        },
      ],
      id: 'lr.locked',
      locked: true,
      type: 'callout',
      variant: 'note',
    },
    {
      children: [{ text: 'Sign-off' }],
      id: 'lr.signoff.title',
      level: 2,
      type: 'heading',
    },
    {
      ...table([
        ['Gate', 'Owner', 'Status'],
        ['Legal', 'Maya Chen', 'Pending §8.2 cap'],
        ['Security', 'Priya Shah', 'Approved Dec 4'],
        ['Infra', 'Leo Park', 'Approved Dec 6'],
      ]),
      id: 'lr.signoff',
    },
    {
      children: [
        {
          children: [
            { text: 'Press ' },
            { kbd: true, text: '⌘+J' },
            { text: ' on an empty line to ask AI to draft the sign-off memo.' },
          ],
          id: 'lr.hint.p',
          type: 'paragraph',
        },
      ],
      icon: '✨',
      id: 'lr.hint',
      type: 'callout',
    },
    { children: [{ text: '' }], id: 'lr.tail', type: 'paragraph' },
  ],
  records: {
    'authored-events': {
      [RETENTION_KEY]: {
        at: RETENTION_AT,
        author: 'ai',
        change: RETENTION_CHANGE,
        clock: 1,
        lamport: 1,
        scope: '9324kfrlvspa',
        vv: { '9324kfrlvspa': 1 },
      },
    },
    'authored-meta': {
      [RETENTION_KEY]: {
        at: RETENTION_AT,
        author: 'ai',
        change: RETENTION_CHANGE,
        data: { reason: RETENTION_REASON },
      },
    },
  },
};

export const HOME_DOCS_THREAD = 'reviewer';

const body = (value: string) => [p(text(value))];

export const homeDocsComments: SavedComments = {
  anchors: {
    reviewer: {
      end: {
        elementId: 'lr.review',
        offset: REVIEW_LEAD.length + REVIEW_QUOTE.length,
      },
      quote: {
        exact: REVIEW_QUOTE,
        prefix: REVIEW_LEAD.slice(-32),
        suffix: REVIEW_TAIL.slice(0, 32),
      },
      // Stale on purpose: the anchor resolves by block id and quote.
      revision: 'home-docs',
      start: { elementId: 'lr.review', offset: REVIEW_LEAD.length },
    },
  },
  threads: [
    {
      createdAt: '2026-12-08T16:02:00.000Z',
      excerpt: REVIEW_QUOTE,
      id: HOME_DOCS_THREAD,
      messages: [
        {
          body: body('SOC 2 CC8.1: is the reviewer identity logged?'),
          createdAt: '2026-12-08T16:02:00.000Z',
          id: 'reviewer-question',
          userId: 'maya',
        },
        {
          body: body('Yes. ID and timestamp hit the audit ledger.'),
          createdAt: '2026-12-08T16:19:00.000Z',
          id: 'reviewer-answer',
          userId: 'devon',
        },
      ],
      resolution: null,
      target: { type: 'range' },
      userId: 'maya',
    },
  ],
};

/**
 * The text Maya's scripted caret rests after. Each stop has clear space above
 * it at every width, so her name tag never covers a line of text.
 */
export const HOME_DOCS_PRESENCE: readonly string[] = [
  HOME_DOCS_TITLE,
  ' Dec\u00A018',
  'Go / no-go',
];

const clause = (label: string, value: string) =>
  p(text(`${label} `, { bold: true }), text(value));

const h = (
  value: string,
  level: 1 | 2,
  extra: Record<string, unknown> = {}
) => ({
  children: [text(value)],
  level,
  type: 'heading',
  ...extra,
});

const field = (instruction: 'NUMPAGES' | 'PAGE', value: string) => ({
  children: [text('')],
  fieldId: `field_${instruction.toLowerCase()}`,
  kind: 'text',
  label: instruction,
  role: 'word',
  type: 'field',
  value,
  wordInstruction: instruction,
});

export const HOME_MSA = {
  cap: {
    after:
      'the Fees paid or payable in the twelve (12) months preceding the claim',
    before: '$250,000',
    lead: "Except for the Excluded Claims in Section 8.3, each party's aggregate liability arising out of or related to this Agreement will not exceed ",
  },
  parties: 'Northwind Analytics, Inc. and Halcyon Bank, N.A.',
  reference: 'Agreement No. MSA-2027-0142 · Effective January 15, 2027',
  title: 'Master Services Agreement',
} as const;

const REDLINE_DELETE = { color: '#b42318', strikethrough: true };
const REDLINE_INSERT = { color: '#067647', underline: true };

/** The Paged starter: a two-page MSA with the Section 8.2 redline. */
export const homePagedValue: EditorDocumentValue = {
  children: [
    h(HOME_MSA.title, 1, { textAlign: 'center' }),
    { ...p(text(HOME_MSA.reference, { italic: true })), textAlign: 'center' },
    p(
      text(
        'This Master Services Agreement (the "Agreement") is entered into between Northwind Analytics, Inc., a Delaware corporation ("Provider"), and Halcyon Bank, N.A., a national banking association ("Customer"). The parties agree as follows.'
      )
    ),
    h('1. Services', 2, { keepWithNext: true }),
    clause(
      '1.1 Scope.',
      'Provider will deliver the hosted contract-intelligence services described in each Order Form, including clause extraction, redline drafting, and export to Word and PDF.'
    ),
    h('8. Limitation of Liability', 2, { keepWithNext: true }),
    p(
      text('8.2 Liability cap. ', { bold: true }),
      text(HOME_MSA.cap.lead),
      text(HOME_MSA.cap.before, REDLINE_DELETE),
      text(' '),
      text(HOME_MSA.cap.after, REDLINE_INSERT),
      text('.')
    ),
    clause(
      '8.3 Excluded claims.',
      "The cap in Section 8.2 does not apply to a party's indemnification obligations or to breach of Section 9, which are subject to a super-cap of two times (2x) that amount."
    ),
    h('9. Data Protection', 2, { keepWithNext: true }),
    clause(
      '9.1 Processing.',
      'Provider will process Customer Data only on documented instructions and within the hosting region selected in the Order Form.'
    ),
    clause(
      '9.2 Model training.',
      'Provider will not use Customer Data, prompts, or outputs to train or fine-tune any model made available to another customer.'
    ),
    clause(
      '9.4 Breach notice.',
      'Provider will notify Customer without undue delay, and in any event within seventy-two (72) hours, after becoming aware of a Security Incident affecting Customer Data.'
    ),
    h('12. Term and Renewal', 2, { keepWithNext: true }),
    clause(
      '12.1 Term.',
      'This Agreement begins on the Effective Date and continues for thirty-six (36) months. It renews for successive twelve (12) month terms unless either party gives ninety (90) days written notice.'
    ),
    h('Schedule A. Fees', 2, { keepWithNext: true }),
    p(
      text(
        'Fees are invoiced annually in advance and are payable within thirty (30) days of invoice.'
      )
    ),
    table([
      ['Service', 'Term', 'Annual fee'],
      ['Platform, 400 seats', '36 months', '$420,000'],
      ['Regional deployment', '36 months', '$96,000'],
      ['Total annual fees', '', '$516,000'],
    ]),
    h('Signatures', 2, { keepWithNext: true }),
    p(
      text('Northwind Analytics, Inc.', { bold: true }),
      text('  By: ______________________  Title: Chief Legal Officer')
    ),
    p(
      text('Halcyon Bank, N.A.', { bold: true }),
      text('  By: ______________________  Title: General Counsel')
    ),
  ],
  roots: {
    'footer:default': [
      p(
        text('Northwind Analytics · Halcyon Bank · Page '),
        field('PAGE', '1'),
        text(' of '),
        field('NUMPAGES', '2')
      ),
    ],
    'header:default': [
      p(text('MASTER SERVICES AGREEMENT · CONFIDENTIAL', { bold: true })),
    ],
  },
};

export const HOME_MARKDOWN_DOC = `# Liability playbook

Positions the redline agent may propose without escalation. Anything outside the **fallback** column goes to [General Counsel](https://platejs.org).

## Standard positions

| Clause | Standard | Fallback |
| --- | --- | --- |
| 8.2 Liability cap | 12 months of fees | 24 months of fees |
| 8.3 Data breach | 2x super-cap | Uncapped, GC sign-off |
| 9.4 Breach notice | 72 hours | 48 hours |

## Review checklist

- [x] Cap is tied to fees, never a fixed amount
- [x] Carve-outs match Section 8.3
- [ ] Super-cap approved by Finance

> Edits outside this playbook stay tracked suggestions until a reviewer accepts them.

\`\`\`ts
export const liabilityCap = {
  basis: 'fees',
  months: 12,
  superCap: 2,
};
\`\`\`
`;

export const HOME_PROMPT = {
  attachment: 'redline-diff.json',
  citeText: 'Section 9.4 omits the 72-hour breach notice',
  file: { label: 'msa-v4.docx', ref: 'file:contracts/msa-v4.docx' },
  skill: 'compliance',
  suggestions: [
    {
      label: 'Summarize deviations',
      prompt: 'Summarize every deviation from the playbook in one table.',
    },
    {
      label: 'Draft redline',
      prompt: 'Draft the redline for Section 8.2 as a tracked suggestion.',
    },
    {
      label: 'Cite SOC 2',
      prompt: 'Cite the SOC 2 control behind each change.',
    },
    {
      label: 'Export DOCX',
      prompt: 'Export the accepted redline to Word with tracked changes.',
    },
  ],
  tail: ' and cite the control.',
} as const;

const PROMPT_FINDINGS =
  'Found 3 deviations. Section 8.2 caps liability at $250,000 and the playbook requires 12 months of fees. Section 9.4 omits the 72-hour breach notice. Section 12.1 renews for 24 months and the playbook allows 12.';

const promptFile = formatPromptMention(HOME_PROMPT.file);

export const HOME_PROMPT_MESSAGES: readonly PromptChatMessage[] = [
  {
    id: 'p-1',
    role: 'user',
    text: `Compare ${promptFile} against ${formatPromptMention({
      label: 'playbooks/liability.md',
      ref: 'doc:playbooks/liability.md',
    })} and flag every deviation.`,
  },
  { id: 'p-2', role: 'assistant', text: PROMPT_FINDINGS },
  {
    attachments: [HOME_PROMPT.attachment],
    id: 'p-3',
    role: 'user',
    text: 'Draft the Section 8.2 fix as a tracked suggestion. The diff from opposing counsel is attached.',
  },
  {
    id: 'p-4',
    role: 'assistant',
    text: 'Staged one tracked change for General Counsel: $250,000 becomes 12 months of fees. Nothing is applied until a reviewer accepts it.',
  },
];

const citeStart = PROMPT_FINDINGS.indexOf(HOME_PROMPT.citeText);
const citeEnd = citeStart + HOME_PROMPT.citeText.length;

/** The first draft: one cite, one `@` file, one `$` skill, plain text. */
export const HOME_PROMPT_DRAFT = [
  formatPromptCite({
    end: citeEnd,
    prefix: PROMPT_FINDINGS.slice(Math.max(0, citeStart - 32), citeStart),
    source: 'assistant',
    sourceId: 'p-2',
    start: citeStart,
    suffix: PROMPT_FINDINGS.slice(citeEnd, citeEnd + 32),
    text: HOME_PROMPT.citeText,
  }),
  ' Draft the notice clause for ',
  promptFile,
  ', run ',
  formatPromptMention({
    label: HOME_PROMPT.skill,
    ref: `skill:${HOME_PROMPT.skill}`,
  }),
  HOME_PROMPT.tail,
].join('');

export const HOME_PROMPT_DIFF = `{
  "clause": "8.2",
  "op": "replace",
  "from": "$250,000",
  "to": "12 months of fees",
  "author": "opposing-counsel"
}`;

export type HomeReaction = Readonly<{
  count: number;
  emoji: string;
  mine: boolean;
}>;

export type HomeThreadMessage = Readonly<{
  attachments: ReadonlyArray<Readonly<{ name: string; size: string }>>;
  author: string;
  edited?: boolean;
  id: string;
  initials: string;
  mine?: boolean;
  reactions: readonly HomeReaction[];
  role: string;
  text: string;
  timestamp: string;
}>;

/** The viewer is Maya, so her messages carry Edit and Delete. */
export const HOME_COMMENT_THREAD: readonly HomeThreadMessage[] = [
  {
    attachments: [],
    author: 'Devon Brooks',
    id: 'c-0',
    initials: 'DB',
    reactions: [],
    role: 'Deal Desk',
    text: 'Opposing counsel will drop the fixed $250,000 cap if we tie it to fees.',
    timestamp: '1h ago',
  },
  {
    attachments: [],
    author: 'Maya Chen',
    id: 'c-1',
    initials: 'MC',
    mine: true,
    reactions: [
      { count: 2, emoji: '✅', mine: false },
      { count: 1, emoji: '👀', mine: false },
    ],
    role: 'General Counsel',
    text: '@Devon the 2x super-cap needs CFO sign-off before we send the redline. Can you attach the exposure model?',
    timestamp: '12m ago',
  },
  {
    attachments: [{ name: 'exposure-model.xlsx', size: '48 KB' }],
    author: 'Devon Brooks',
    id: 'c-2',
    initials: 'DB',
    reactions: [{ count: 2, emoji: '🔥', mine: true }],
    role: 'Deal Desk',
    text: 'Attached. Worst case is 1.4x annual fees, inside the super-cap.',
    timestamp: '4m ago',
  },
  {
    attachments: [],
    author: 'Ana Ruiz',
    id: 'c-3',
    initials: 'AR',
    reactions: [{ count: 1, emoji: '👍', mine: false }],
    role: 'CFO',
    text: 'Approved at 1.4x. @Maya send the redline once you sign off.',
    timestamp: '1m ago',
  },
];

/** The MSA excerpt the Comment starter's thread is anchored in. */
export const HOME_MSA_EXCERPT = [
  {
    clauses: [
      [
        '8.1 Excluded damages.',
        'Neither party is liable for indirect, incidental, or consequential damages, or for lost profits or revenue.',
      ],
    ],
    heading: '8. Limitation of Liability',
  },
  {
    clauses: [
      [
        '9.1 Processing.',
        'Provider will process Customer Data only on documented instructions and within the selected hosting region.',
      ],
      [
        '9.2 Model training.',
        'Provider will not use Customer Data, prompts, or outputs to train any model offered to another customer.',
      ],
      [
        '9.4 Breach notice.',
        'Provider will notify Customer within seventy-two (72) hours of confirming a security incident affecting Customer Data.',
      ],
    ],
    heading: '9. Data Protection',
  },
  {
    clauses: [
      [
        '12.1 Term.',
        'This Agreement runs for thirty-six (36) months and renews for successive twelve (12) month terms.',
      ],
      [
        '12.2 Non-renewal.',
        'Either party may decline a renewal term by written notice at least ninety (90) days before it begins.',
      ],
    ],
    heading: '12. Term and Renewal',
  },
  {
    clauses: [
      [
        '13.1 Governing law.',
        'This Agreement is governed by the laws of the State of New York, without regard to its conflict of laws rules.',
      ],
    ],
    heading: '13. General',
  },
] as const;

export const HOME_BASIC_VALUE: Value = [
  {
    children: [{ text: 'Halcyon Bank: MSA renewal' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      { text: 'Renewal of the 2024 agreement on a ' },
      { bold: true, text: '36-month term' },
      { text: ' with updated ' },
      { italic: true, text: 'data protection' },
      { text: ' terms. Opposing counsel returned a redline on the ' },
      {
        children: [{ text: 'liability cap' }],
        type: 'link',
        url: 'https://platejs.org',
      },
      { text: '.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Liability cap moves from a fixed amount to 12 months of fees' },
    ],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [{ text: 'Breach notice shortens to 72 hours' }],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [{ text: 'Auto-renewal drops from 24 to 12 months' }],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [
          { text: 'Priority: sign before the January 15 effective date.' },
        ],
        type: 'paragraph',
      },
    ],
    type: 'blockquote',
  },
  { children: [{ bold: true, text: 'Next steps' }], type: 'paragraph' },
  {
    children: [{ text: 'Finance approves the 2x super-cap' }],
    indent: 1,
    listType: 'numbered',
    type: 'paragraph',
  },
  {
    children: [{ text: 'Send the countersigned redline to Halcyon counsel' }],
    indent: 1,
    listStart: 2,
    listType: 'numbered',
    type: 'paragraph',
  },
];
