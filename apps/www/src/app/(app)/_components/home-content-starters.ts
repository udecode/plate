import type { NodeJSON } from 'platejs';
import { formatPromptCite, formatPromptMention } from 'platejs/agent/prompt';

import type { PromptChatMessage } from '@/registry/blocks/editor-prompt/components/editor/prompt-composer';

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
  /** Names the cite in the bento tile, whose chip is too narrow for the quote. */
  citeLabel: '72-hour notice',
  citeText: 'omits the 72-hour breach notice',
  file: { label: 'msa-v4.docx', ref: 'file:contracts/msa-v4.docx' },
  initialSampleReply:
    'Section 9.4 (Breach Notice). Provider will notify Customer within 72 hours of confirming a Security Incident affecting Customer Data, including scope and remediation steps.\n\nControl: SOC 2 CC7.4 / IR-4 (72-hour breach notice).',
  skill: 'compliance',
  suggestions: [
    {
      label: 'Summarize deviations',
      prompt: 'Summarize every deviation from the playbook.',
      sampleReply:
        '3 deviations from playbooks/liability.md:\n• §8.2 Liability cap: $250,000 fixed (standard: 12 months of fees; fallback: 24 months)\n• §9.4 Breach notice: omitted (standard: 72 hours; fallback: 48 hours)\n• §12.1 Auto-renewal: 24 months (standard: 12 months)',
    },
    {
      label: 'Draft redline',
      prompt: 'Draft the redline for Section 8.2 as a tracked suggestion.',
      sampleReply:
        'Staged tracked suggestion on §8.2 in msa-v4.docx: replace "$250,000" with "the Fees paid or payable in the twelve (12) months preceding the claim" per playbooks/liability.md.',
    },
    {
      label: 'Cite SOC 2',
      prompt: 'Cite the SOC 2 control behind each change.',
      sampleReply:
        '• §8.2 Liability cap: commercial playbook (no SOC 2 control)\n• §9.4 Breach notice (72h): SOC 2 CC7.4 & IR-4 incident notification\n• §8.3 Data breach super-cap: SOC 2 CC6.1 / DPA Exhibit C',
    },
    {
      label: 'Export DOCX',
      prompt: 'Export the accepted redline to Word with tracked changes.',
      sampleReply:
        'Ready to export msa-v4.docx with 2 tracked suggestions (§8.2 cap, §9.4 breach notice) preserved as Word revisions.',
    },
  ],
  tail: ' and cite the control.',
} as const;

const PROMPT_FINDINGS =
  'Found 3 deviations. Section 8.2 caps liability at $250,000, not 12 months of fees. Section 9.4 omits the 72-hour breach notice. Section 12.1 renews for 24 months, not 12.';

const promptFile = formatPromptMention(HOME_PROMPT.file);

/** Two exchanges, each short enough for the stage to show it uncropped. */
export const HOME_PROMPT_MESSAGES: readonly PromptChatMessage[] = [
  {
    id: 'p-1',
    role: 'user',
    text: `Check ${promptFile} against ${formatPromptMention({
      label: 'playbooks/liability.md',
      ref: 'doc:playbooks/liability.md',
    })} and flag deviations.`,
  },
  { id: 'p-2', role: 'assistant', text: PROMPT_FINDINGS },
  {
    id: 'p-3',
    role: 'user',
    text: "Draft the 8.2 fix as a tracked suggestion from opposing counsel's diff.",
  },
  {
    id: 'p-4',
    role: 'assistant',
    text: 'Staged one tracked change for review: $250,000 becomes 12 months of fees.',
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

export const HOME_PROMPT_REDLINE = {
  clause: '8.2',
  op: 'replace',
  from: '$250,000',
  to: '12 months of fees',
  author: 'opposing-counsel',
} as const;

/** The attached file's bytes. The context rail shows the same record as a diff. */
export const HOME_PROMPT_DIFF = JSON.stringify(HOME_PROMPT_REDLINE, null, 2);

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
    author: 'Maya Chen',
    id: 'c-1',
    initials: 'MC',
    mine: true,
    reactions: [
      { count: 2, emoji: '✅', mine: false },
      { count: 1, emoji: '👀', mine: false },
    ],
    role: 'General Counsel',
    text: '@Devon 2x super-cap needs CFO sign-off. Can you attach the exposure model?',
    timestamp: '12m ago',
  },
  {
    attachments: [{ name: 'exposure-model.xlsx', size: '48 KB' }],
    author: 'Devon Brooks',
    id: 'c-2',
    initials: 'DB',
    reactions: [],
    role: 'Deal Desk',
    text: 'Attached, 1.4x max fees. @Maya CFO approved, ready to send.',
    timestamp: '4m ago',
  },
];

export const HOME_BASIC_VALUE: readonly NodeJSON[] = [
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
