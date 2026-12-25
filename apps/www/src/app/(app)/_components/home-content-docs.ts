import type { EditorDocumentValue } from 'platejs';
import type { SavedComments } from 'platejs/comments';

import type { UserProfile } from '@/registry/components/editor/user-directory';

import { p, table, text } from './home-content-blocks';

const svgAvatar = (svg: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${svg}</svg>`
  )}`;

const initialAvatar = (initial: string, fill: string) =>
  svgAvatar(
    `<rect width="24" height="24" fill="${fill}"/><text x="12" y="16.2" fill="#fff" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif" font-size="11.5" font-weight="600" text-anchor="middle">${initial}</text>`
  );

export const HOME_USERS: Readonly<Record<string, UserProfile>> = {
  ai: { id: 'ai', name: 'Agent' },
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
const REVIEW_QUOTE = 'A named reviewer';
const REVIEW_TAIL =
  ' accepts or rejects it before the clause changes, and each decision is written to the audit ledger.';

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
 * The checklist ends where a 1280x900 stage folds, so Sign-off starts below it
 * and no block is cut by the stage's bottom edge at rest.
 */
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
          body: body('SOC 2 CC8.1: is the ID logged?'),
          createdAt: '2026-12-08T16:02:00.000Z',
          id: 'reviewer-question',
          userId: 'maya',
        },
        {
          body: body('Yes, with a timestamp.'),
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
  'Go / no-go',
  'Sign-off',
];
