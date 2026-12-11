import { createEditor, type Value } from 'platejs';
import {
  type CommentThread,
  encodeCommentAnchor,
  type SavedComments,
} from 'platejs/comments';

import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-static';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-static';
import { createCommentValue } from '@/registry/components/editor/comment';
import { BaseLinkKit } from '@/registry/components/editor/link-static';
import { BaseListKit } from '@/registry/components/editor/list-static';
import type { UserProfile } from '@/registry/components/editor/user-directory';

export const commentUsers: Record<string, UserProfile> = {
  alice: {
    id: 'alice',
    name: 'Alice Chen',
    avatarUrl: 'https://api.dicebear.com/9.x/glass/svg?seed=alice6',
  },
  bob: {
    id: 'bob',
    name: 'Bob Rivera',
    avatarUrl: 'https://api.dicebear.com/9.x/glass/svg?seed=bob4',
  },
  charlie: {
    id: 'charlie',
    name: 'Charlie Park',
    avatarUrl: 'https://api.dicebear.com/9.x/glass/svg?seed=charlie2',
  },
};

const leadText =
  'Team and Business plans move from per-seat pricing to metered API usage on October 1. Existing customers keep their current invoice until their next renewal date.';
const ledgerText =
  'Invoices are generated nightly from the usage ledger. Finance reconciles each run against Stripe before a charge posts, so a failed sync delays an invoice instead of double-billing.';
const hardCapText = 'Hard caps stay off by default for existing accounts';
const reviewText =
  'Go/no-go review on Friday, September 25. Finance, Support, and Platform sign off in this doc.';
const rolloutText =
  'Customer migration runs in three weekly cohorts starting October 1 so Support can monitor invoice accuracy and ticket volume before enabling self-serve workspaces.';
const cohort1Text = 'October 1: early-access Team workspaces (140 accounts)';
const cohort2Text = 'October 8: remaining monthly Team and Business plans';
const cohort3Text =
  'October 15: new self-serve signups default to metered billing';

export const commentValue: Value = [
  {
    type: 'heading',
    level: 2,
    children: [{ text: 'Usage-based billing launch' }],
  },
  { type: 'paragraph', children: [{ text: leadText }] },
  { type: 'heading', level: 3, children: [{ text: 'Invoicing' }] },
  { type: 'paragraph', children: [{ text: ledgerText }] },
  {
    type: 'paragraph',
    children: [
      { text: 'Support macros and the public ' },
      { type: 'link', url: '/pricing', children: [{ text: 'pricing page' }] },
      { text: ' go live the same morning.' },
    ],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [
      { text: 'Budget alerts', bold: true },
      { text: ' at 80% and 100% of the monthly limit' },
    ],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [{ text: hardCapText }],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [
      { text: 'New ' },
      { text: 'usage.threshold_reached', code: true },
      { text: ' webhook for downstream tools' },
    ],
  },
  {
    type: 'blockquote',
    children: [{ type: 'paragraph', children: [{ text: reviewText }] }],
  },
  { type: 'heading', level: 3, children: [{ text: 'Rollout plan' }] },
  { type: 'paragraph', children: [{ text: rolloutText }] },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [{ text: cohort1Text }],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [{ text: cohort2Text }],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [{ text: cohort3Text }],
  },
];

const commentThreads: CommentThread[] = [
  {
    id: 'review-date',
    createdAt: '2026-09-07T10:05:00.000Z',
    resolution: { resolvedAt: '2026-09-07T11:20:00.000Z', userId: 'alice' },
    excerpt: 'Friday, September 25',
    userId: 'bob',
    target: { type: 'range' },
    messages: [
      {
        id: 'review-date-question',
        userId: 'bob',
        createdAt: '2026-09-07T10:05:00.000Z',
        body: createCommentValue(
          'Finance closes the books on the 24th. Can the review move to Monday?'
        ),
      },
      {
        id: 'review-date-answer',
        userId: 'alice',
        createdAt: '2026-09-07T11:18:00.000Z',
        body: createCommentValue(
          'Keeping Friday. Finance confirmed they can join after close.'
        ),
      },
    ],
  },
  {
    id: 'ledger-timing',
    createdAt: '2026-09-08T09:15:00.000Z',
    resolution: null,
    excerpt: 'generated nightly from the usage ledger',
    userId: 'bob',
    target: { type: 'range' },
    messages: [
      {
        id: 'ledger-timing-message',
        userId: 'bob',
        createdAt: '2026-09-08T09:15:00.000Z',
        body: createCommentValue(
          'Nightly is too slow for prepaid credits. Can accounts under $500 run hourly?'
        ),
      },
    ],
  },
  {
    id: 'reconcile-owner',
    createdAt: '2026-09-08T09:40:00.000Z',
    resolution: null,
    excerpt: 'usage ledger. Finance reconciles each run',
    userId: 'charlie',
    target: { type: 'range' },
    messages: [
      {
        id: 'reconcile-owner-message',
        userId: 'charlie',
        createdAt: '2026-09-08T09:40:00.000Z',
        body: createCommentValue(
          'Who gets paged when reconciliation fails? We need a named owner before launch.'
        ),
      },
    ],
  },
  {
    id: 'hard-caps',
    createdAt: '2026-09-09T16:20:00.000Z',
    resolution: null,
    excerpt: hardCapText,
    userId: 'alice',
    target: { type: 'range' },
    messages: [
      {
        id: 'hard-caps-question',
        userId: 'alice',
        createdAt: '2026-09-09T16:20:00.000Z',
        body: createCommentValue(
          'Should new Enterprise contracts default to a hard cap? Two customers asked for one in Q3.'
        ),
      },
      {
        id: 'hard-caps-answer',
        userId: 'charlie',
        createdAt: '2026-09-09T16:48:00.000Z',
        body: createCommentValue(
          'Leaning yes for new contracts only. I will confirm with Legal this week.'
        ),
      },
    ],
  },
  {
    id: 'renewal',
    createdAt: '2026-09-10T14:10:00.000Z',
    resolution: null,
    excerpt: 'keep their current invoice until their next renewal date',
    userId: 'charlie',
    target: { type: 'range' },
    messages: [
      {
        id: 'renewal-question',
        userId: 'charlie',
        createdAt: '2026-09-10T14:10:00.000Z',
        body: createCommentValue(
          'Do annual plans switch to metered pricing automatically at renewal, or does Sales reach out first?'
        ),
      },
      {
        id: 'renewal-answer',
        userId: 'bob',
        createdAt: '2026-09-10T14:32:00.000Z',
        body: createCommentValue(
          'Sales emails every annual account 30 days before renewal with a usage estimate.'
        ),
        data: { reactions: { '👍': ['alice', 'charlie'], '🚀': ['charlie'] } },
      },
      {
        id: 'renewal-follow-up',
        userId: 'alice',
        createdAt: '2026-09-10T15:05:00.000Z',
        body: createCommentValue(
          'Added the estimate email to the FAQ so Support can link it.'
        ),
      },
    ],
  },
];

const textRange = (path: number[], text: string, quote: string) => {
  const offset = text.indexOf(quote);
  if (offset === -1) throw new Error(`Missing comment quote: ${quote}`);
  return {
    anchor: { path, offset },
    focus: { path, offset: offset + quote.length },
  };
};

const commentRanges = {
  renewal: textRange(
    [1, 0],
    leadText,
    'keep their current invoice until their next renewal date'
  ),
  'ledger-timing': textRange(
    [3, 0],
    ledgerText,
    'generated nightly from the usage ledger'
  ),
  'reconcile-owner': textRange(
    [3, 0],
    ledgerText,
    'usage ledger. Finance reconciles each run'
  ),
  'hard-caps': textRange([6, 0], hardCapText, hardCapText),
  'review-date': textRange([8, 0, 0], reviewText, 'Friday, September 25'),
};

export const createCommentSnapshot = () => {
  const fixture = createEditor({
    plugins: [
      ...BaseBasicBlocksKit,
      ...BaseBasicMarksKit,
      ...BaseListKit,
      ...BaseLinkKit,
    ],
    initialValue: commentValue,
  });
  const anchors = Object.fromEntries(
    Object.entries(commentRanges).map(([id, range]) => {
      const anchor = encodeCommentAnchor(fixture, range);
      if (!anchor) throw new Error(`Failed to encode comment anchor: ${id}`);
      return [id, anchor];
    })
  );
  const comments: SavedComments = { threads: commentThreads, anchors };
  return { document: fixture.read.value(), comments };
};

// Earlier draft saved before the hard-cap policy and rollout cohorts were added.
const baselineDraftValue: Value = [
  ...commentValue.slice(0, 6),
  commentValue[7],
  commentValue[8],
];

const baselineDraftRanges = {
  renewal: commentRanges.renewal,
  'ledger-timing': commentRanges['ledger-timing'],
  'reconcile-owner': commentRanges['reconcile-owner'],
  'review-date': textRange([7, 0, 0], reviewText, 'Friday, September 25'),
};

export const createBaselineCommentRevision = () => {
  const fixture = createEditor({
    plugins: [
      ...BaseBasicBlocksKit,
      ...BaseBasicMarksKit,
      ...BaseListKit,
      ...BaseLinkKit,
    ],
    initialValue: baselineDraftValue,
  });
  const commentAnchors = Object.fromEntries(
    Object.entries(baselineDraftRanges).map(([id, range]) => {
      const anchor = encodeCommentAnchor(fixture, range);
      if (!anchor) throw new Error(`Failed to encode baseline anchor: ${id}`);
      return [id, anchor];
    })
  );
  return { commentAnchors, document: fixture.read.value() };
};
