import { createEditor, type Descendant, type Range, type Value } from 'platejs';
import {
  type CommentMessage,
  type CommentResolution,
  type CommentsPluginState,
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

export const commentStaticKits = [
  ...BaseBasicBlocksKit,
  ...BaseBasicMarksKit,
  ...BaseListKit,
  ...BaseLinkKit,
];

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

const msg = (
  id: string,
  userId: string,
  createdAt: string,
  text: string,
  data?: CommentMessage['data']
): CommentMessage => ({
  body: createCommentValue(text),
  createdAt,
  ...(data ? { data } : {}),
  id,
  userId,
});

const thread = (
  id: string,
  userId: string,
  createdAt: string,
  excerpt: string,
  messages: CommentMessage[] | string,
  resolution: CommentResolution | null = null
): CommentThread => ({
  createdAt,
  excerpt,
  id,
  messages:
    typeof messages === 'string'
      ? [msg(`${id}-message`, userId, createdAt, messages)]
      : messages,
  resolution,
  target: { type: 'range' },
  userId,
});

const textRange = (path: number[], text: string, quote: string): Range => {
  const offset = text.indexOf(quote);
  if (offset === -1) throw new Error(`Missing comment quote: ${quote}`);
  return {
    anchor: { offset, path },
    focus: { offset: offset + quote.length, path },
  };
};

const buildAnchoredDocument = (
  document: Value,
  ranges: Record<string, Range>
) => {
  const fixture = createEditor({
    initialValue: document,
    plugins: commentStaticKits,
  });
  const anchors = Object.fromEntries(
    Object.entries(ranges).map(([id, range]) => {
      const anchor = encodeCommentAnchor(fixture, range);
      if (!anchor) throw new Error(`Failed to encode comment anchor: ${id}`);
      return [id, anchor];
    })
  );
  return { anchors, document: fixture.read.value() };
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

const bullet = (...children: Descendant[]) => ({
  children,
  indent: 1,
  listType: 'bulleted',
  type: 'paragraph',
});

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
  bullet(
    { text: 'Budget alerts', bold: true },
    { text: ' at 80% and 100% of the monthly limit' }
  ),
  bullet({ text: hardCapText }),
  bullet(
    { text: 'New ' },
    { text: 'usage.threshold_reached', code: true },
    { text: ' webhook for downstream tools' }
  ),
  {
    type: 'blockquote',
    children: [{ type: 'paragraph', children: [{ text: reviewText }] }],
  },
  { type: 'heading', level: 3, children: [{ text: 'Rollout plan' }] },
  { type: 'paragraph', children: [{ text: rolloutText }] },
  bullet({ text: 'October 1: early-access Team workspaces (140 accounts)' }),
  bullet({ text: 'October 8: remaining monthly Team and Business plans' }),
  bullet({
    text: 'October 15: new self-serve signups default to metered billing',
  }),
];

const commentThreads: CommentThread[] = [
  thread(
    'review-date',
    'bob',
    '2026-09-07T10:05:00.000Z',
    'Friday, September 25',
    [
      msg(
        'review-date-question',
        'bob',
        '2026-09-07T10:05:00.000Z',
        'Finance closes the books on the 24th. Can the review move to Monday?'
      ),
      msg(
        'review-date-answer',
        'alice',
        '2026-09-07T11:18:00.000Z',
        'Keeping Friday. Finance confirmed they can join after close.'
      ),
    ],
    { resolvedAt: '2026-09-07T11:20:00.000Z', userId: 'alice' }
  ),
  thread(
    'ledger-timing',
    'bob',
    '2026-09-08T09:15:00.000Z',
    'generated nightly from the usage ledger',
    'Nightly is too slow for prepaid credits. Can accounts under $500 run hourly?'
  ),
  thread(
    'reconcile-owner',
    'charlie',
    '2026-09-08T09:40:00.000Z',
    'usage ledger. Finance reconciles each run',
    'Who gets paged when reconciliation fails? We need a named owner before launch.'
  ),
  thread('hard-caps', 'alice', '2026-09-09T16:20:00.000Z', hardCapText, [
    msg(
      'hard-caps-question',
      'alice',
      '2026-09-09T16:20:00.000Z',
      'Should new Enterprise contracts default to a hard cap? Two customers asked for one in Q3.'
    ),
    msg(
      'hard-caps-answer',
      'charlie',
      '2026-09-09T16:48:00.000Z',
      'Leaning yes for new contracts only. I will confirm with Legal this week.'
    ),
  ]),
  thread(
    'renewal',
    'charlie',
    '2026-09-10T14:10:00.000Z',
    'keep their current invoice until their next renewal date',
    [
      msg(
        'renewal-question',
        'charlie',
        '2026-09-10T14:10:00.000Z',
        'Do annual plans switch to metered pricing automatically at renewal, or does Sales reach out first?'
      ),
      msg(
        'renewal-answer',
        'bob',
        '2026-09-10T14:32:00.000Z',
        'Sales emails every annual account 30 days before renewal with a usage estimate.',
        { reactions: { '👍': ['alice', 'charlie'], '🚀': ['charlie'] } }
      ),
      msg(
        'renewal-follow-up',
        'alice',
        '2026-09-10T15:05:00.000Z',
        'Added the estimate email to the FAQ so Support can link it.'
      ),
    ]
  ),
];

const commentRanges = {
  'hard-caps': textRange([6, 0], hardCapText, hardCapText),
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
  renewal: textRange(
    [1, 0],
    leadText,
    'keep their current invoice until their next renewal date'
  ),
  'review-date': textRange([8, 0, 0], reviewText, 'Friday, September 25'),
};

export const createCommentSnapshot = () => {
  const { anchors, document } = buildAnchoredDocument(
    commentValue,
    commentRanges
  );
  const comments: SavedComments = { anchors, threads: commentThreads };
  return { comments, document };
};

export const createBaselineCommentRevision = () => {
  const { anchors, document } = buildAnchoredDocument(
    [...commentValue.slice(0, 6), commentValue[7], commentValue[8]],
    {
      'ledger-timing': commentRanges['ledger-timing'],
      'reconcile-owner': commentRanges['reconcile-owner'],
      renewal: commentRanges.renewal,
      'review-date': textRange([7, 0, 0], reviewText, 'Friday, September 25'),
    }
  );
  return { commentAnchors: anchors, document };
};

const overlapParagraph =
  'Failed deliveries retry with exponential backoff for up to 24 hours, then move to the dead-letter queue for manual replay.';
const signatureParagraph =
  'Every request carries an HMAC-SHA256 signature header with a 5-minute replay tolerance so receivers can reject stale payloads.';
const rawBodyTail =
  ' against the signing secret and timestamp before parsing JSON.';

const overlapValue: Value = [
  { type: 'heading', level: 2, children: [{ text: 'Webhook delivery' }] },
  { type: 'paragraph', children: [{ text: overlapParagraph }] },
  {
    type: 'heading',
    level: 3,
    children: [{ text: 'Verification and replay' }],
  },
  { type: 'paragraph', children: [{ text: signatureParagraph }] },
  bullet(
    { text: 'Include ' },
    { text: 'X-Plate-Signature', code: true },
    { text: ' and ' },
    { text: 'X-Plate-Timestamp', code: true },
    { text: ' headers on every attempt with a stable event ID.' }
  ),
  bullet(
    { text: 'Verify ' },
    { text: 'raw request bodies', bold: true },
    { text: rawBodyTail }
  ),
  bullet({
    text: 'Delivery logs stay searchable for 30 days in the dashboard.',
  }),
  {
    type: 'blockquote',
    children: [
      {
        type: 'paragraph',
        children: [
          {
            text: 'Enterprise workspaces can request a 72-hour dead-letter retention window through Support.',
          },
        ],
      },
    ],
  },
];

const overlapThreads: CommentThread[] = [
  thread(
    'backoff',
    'alice',
    '2026-09-10T10:00:00.000Z',
    'exponential backoff for up to 24 hours',
    'Can we state the longest interval? Customers ask whether it caps at one hour.'
  ),
  thread(
    'dead-letter',
    'bob',
    '2026-09-10T10:01:00.000Z',
    'up to 24 hours, then move to the dead-letter queue',
    'Enterprise asked for 72 hours before anything reaches the dead-letter queue.'
  ),
  thread(
    'sig-algo',
    'charlie',
    '2026-09-10T10:04:00.000Z',
    'HMAC-SHA256 signature header with a 5-minute replay tolerance',
    'Link to the SDK verifier helper here so teams do not roll constant-time comparisons by hand.'
  ),
  thread(
    'sig-header',
    'alice',
    '2026-09-10T10:06:00.000Z',
    'signature header with a 5-minute replay',
    'Clarify that signing secrets rotate with a 24-hour dual-key overlap window.'
  ),
  thread(
    'replay-window',
    'bob',
    '2026-09-10T10:08:00.000Z',
    '5-minute replay tolerance',
    'Five minutes matches Stripe; keep this configurable in the Node SDK.'
  ),
  thread(
    'raw-body-sig',
    'charlie',
    '2026-09-10T10:12:00.000Z',
    'raw request bodies against the signing secret',
    'Next.js App Router needs req.text() here; worth calling out in the guide.'
  ),
  thread(
    'timestamp-skew',
    'alice',
    '2026-09-10T10:14:00.000Z',
    'signing secret and timestamp before parsing JSON',
    'Specify Unix seconds (UTC) so receivers do not parse milliseconds by mistake.'
  ),
];

const overlapRanges: Record<string, Range> = {
  backoff: textRange(
    [1, 0],
    overlapParagraph,
    'exponential backoff for up to 24 hours'
  ),
  'dead-letter': textRange(
    [1, 0],
    overlapParagraph,
    'up to 24 hours, then move to the dead-letter queue'
  ),
  'raw-body-sig': {
    anchor: { offset: 0, path: [5, 1] },
    focus: { offset: ' against the signing secret'.length, path: [5, 2] },
  },
  'replay-window': textRange(
    [3, 0],
    signatureParagraph,
    '5-minute replay tolerance'
  ),
  'sig-algo': textRange(
    [3, 0],
    signatureParagraph,
    'HMAC-SHA256 signature header with a 5-minute replay tolerance'
  ),
  'sig-header': textRange(
    [3, 0],
    signatureParagraph,
    'signature header with a 5-minute replay'
  ),
  'timestamp-skew': textRange(
    [5, 2],
    rawBodyTail,
    'signing secret and timestamp before parsing JSON'
  ),
};

export const createOverlapCommentSnapshot = () => {
  const { anchors, document } = buildAnchoredDocument(
    overlapValue,
    overlapRanges
  );
  const comments: SavedComments = { anchors, threads: overlapThreads };
  return { comments, document };
};

export const createMemoryCommentStore = (
  initialThreads: readonly CommentThread[]
) => {
  const threads = new Map(initialThreads.map((item) => [item.id, item]));
  const mutate: CommentsPluginState['mutate'] = (request) => {
    const id = request.proposed?.id ?? request.previous?.id;
    if (request.proposed) threads.set(request.proposed.id, request.proposed);
    else if (id) threads.delete(id);
    return { status: 'commit', thread: request.proposed };
  };
  return { mutate, threads: () => [...threads.values()] };
};
