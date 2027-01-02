import type { NodeJSON } from 'platejs';
import {
  APPROVAL_HASH_VERSION,
  type SectionApprovalRecord,
} from 'platejs/labs/approvals';

import type {
  ApprovalActorIdentity,
  ApprovalGovernanceLabels,
  ApprovalGovernanceState,
} from '@/registry/components/editor/approval-panel';

export type ApprovalsSectorPreset = Readonly<{
  actors: ReadonlyArray<
    ApprovalActorIdentity & { role: string; shortName: string }
  >;
  handoff: Readonly<{ blocked: string; cleared: string }>;
  id: 'education-rubric' | 'eng-rfc';
  initialActor: string;
  initialState: ApprovalGovernanceState;
  label: string;
  panelLabels: ApprovalGovernanceLabels;
  rules: string;
  shortLabel: string;
  value: readonly NodeJSON[];
}>;

type Leaf = Readonly<{ bold?: boolean; code?: boolean; text: string }>;
type Rich = string | readonly Leaf[];

const leaves = (rich: Rich) =>
  typeof rich === 'string'
    ? [{ text: rich }]
    : rich.map((leaf) => ({ ...leaf }));

const h = (id: string, level: number, text: string, locked?: boolean) => ({
  children: [{ text }],
  id,
  level,
  ...(locked ? { locked: true } : {}),
  type: 'heading',
});

const p = (id: string, rich: Rich, locked?: boolean) => ({
  children: leaves(rich),
  id,
  ...(locked ? { locked: true } : {}),
  type: 'paragraph',
});

const li = (id: string, rich: Rich, locked?: boolean) => ({
  children: leaves(rich),
  id,
  indent: 1,
  listType: 'bulleted',
  ...(locked ? { locked: true } : {}),
  type: 'paragraph',
});

const nbsp = (text: string) => text.replaceAll(' ', '\u00A0');

const meta = (id: string, items: ReadonlyArray<readonly [string, string]>) =>
  p(
    id,
    items.flatMap(([label, value], index) => [
      ...(index > 0 ? [{ text: '   ' }] : []),
      { bold: true, text: `${nbsp(label)}\u00A0` },
      { text: nbsp(value) },
    ])
  );

const initialState = (
  sectionEditors: ApprovalGovernanceState['sectionEditors'],
  approvals: readonly SectionApprovalRecord[] = []
): ApprovalGovernanceState => ({
  approvals,
  dismissedApprovalIds: [],
  readConfirmations: [],
  sectionEditors,
  verifications: [],
});

export const APPROVALS_SECTOR_PRESETS: readonly ApprovalsSectorPreset[] = [
  {
    actors: [
      {
        actor: 'alice',
        principals: ['@author'],
        printedName: 'Alice Rivera',
        role: 'Author',
        shortName: 'Alice',
      },
      {
        actor: 'maya',
        principals: ['@security-lead'],
        printedName: 'Maya Chen',
        role: 'Security Lead',
        shortName: 'Maya',
      },
      {
        actor: 'agent',
        isAgent: true,
        principals: ['@agent'],
        printedName: 'Coding Agent',
        role: 'Agent',
        shortName: 'Agent',
      },
    ],
    handoff: {
      blocked: 'Sign off Security before handing off',
      cleared: 'Agent is building the signed plan',
    },
    id: 'eng-rfc',
    initialActor: 'maya',
    initialState: initialState({ 'sec-security': ['alice'] }, [
      {
        approvalId: 'appr:sec-rollout:devon:seed',
        approver: 'devon',
        approverPrincipals: ['@sre-lead'],
        codeownersSha256:
          'decb06e2bcfa89ce37976fe82d77e402672c5ef7171b53d6918e453cd230309c',
        contentSha256:
          '3cd72058606c3747450b6313c20710a087f46543dd7c26fdceba7407a55b4b6c',
        hashVersion: APPROVAL_HASH_VERSION,
        matchedPattern: '#sec-rollout',
        meaning: 'approved',
        printedName: 'Devon Patel',
        reauthenticatedAt: 1_767_225_600_000,
        sectionId: 'sec-rollout',
        sectionPath: '/payment-webhook-cutover/rollout',
        signedAt: 1_767_225_600_000,
        status: 'active',
      },
    ]),
    label: 'Engineering RFC',
    panelLabels: {
      executeLabel: 'Hand off to agent',
      executedLabel: 'Handed off',
      readyLabel: 'Ready to ship',
    },
    rules: '#sec-security @security-lead\n#sec-rollout @sre-lead',
    shortLabel: 'RFC',
    value: [
      h('sec-title', 1, 'Payment webhook cutover'),
      meta('p-meta', [
        ['RFC-214', 'Payments Platform'],
        ['Author', 'Alice Rivera'],
        ['Cutover', 'Jan 14'],
      ]),
      h('sec-summary', 2, 'Summary'),
      p(
        'p-summary',
        'Move card processor webhooks off the billing monolith and onto the payments-events service. Every event lands on one verified, idempotent queue, so a retry or replay can never charge or refund twice.'
      ),
      h('sec-security', 2, 'Security'),
      p(
        'p-sec-intro',
        'Each event is verified before it reaches the queue. Failures return 401 and are never retried.'
      ),
      li('p-sec-hmac', [
        { bold: true, text: 'Signature: ' },
        { text: 'HMAC-SHA256 over the raw body, read from the ' },
        { code: true, text: 'Webhook-Signature' },
        { text: ' header and compared in constant time.' },
      ]),
      li('p-sec-replay', [
        { bold: true, text: 'Replay window: ' },
        {
          text: 'reject any event whose timestamp is more than 5 minutes old.',
        },
      ]),
      li('p-sec-idem', [
        { bold: true, text: 'Idempotency: ' },
        { text: 'dedupe on ' },
        { code: true, text: 'event.id' },
        { text: ' for 72 hours; a repeat returns 200 without side effects.' },
      ]),
      li('p-sec-rotate', [
        { bold: true, text: 'Key rotation: ' },
        {
          text: 'accept the current and previous secret for 48 hours, then revoke the old key.',
        },
      ]),
      h('sec-rollout', 2, 'Rollout', true),
      p(
        'p-roll-intro',
        [
          { text: 'Shadow traffic for one week, then shift behind the ' },
          { code: true, text: 'webhooks_v2' },
          { text: ' flag.' },
        ],
        true
      ),
      li('p-roll-canary', '1% canary in us-east for 24 hours.', true),
      li(
        'p-roll-ramp',
        '10%, 50%, then 100% across regions, one step per business day.',
        true
      ),
      li(
        'p-roll-back',
        [
          { bold: true, text: 'Rollback: ' },
          {
            text: 'signature failures above 0.5% or p99 ack latency above 800 ms flip the flag back automatically.',
          },
        ],
        true
      ),
    ],
  },
  {
    actors: [
      {
        actor: 'sam',
        principals: ['@instructor'],
        printedName: 'Sam Patel',
        role: 'Instructor',
        shortName: 'Sam',
      },
      {
        actor: 'elena',
        principals: ['@dept-chair'],
        printedName: 'Dr. Elena Park',
        role: 'Dept. Chair',
        shortName: 'Elena',
      },
      {
        actor: 'agent',
        isAgent: true,
        principals: ['@agent'],
        printedName: 'Grading Assistant',
        role: 'Agent',
        shortName: 'Assistant',
      },
    ],
    handoff: {
      blocked: 'Sign off Rubric before handing off',
      cleared: 'Grading Assistant is releasing calibrated grades',
    },
    id: 'education-rubric',
    initialActor: 'elena',
    initialState: initialState({ 'sec-rubric': ['sam'] }, [
      {
        approvalId: 'appr:sec-release:nina:seed',
        approver: 'nina',
        approverPrincipals: ['@registrar'],
        codeownersSha256:
          '725ee1dbc608278cb93f801d9f46462aea2cefe763519ece90a9b3a1f1c7e314',
        contentSha256:
          '617160ea386ae29db04ad30e255a7d7568d5ad286587252342cc2e6d265731b8',
        hashVersion: APPROVAL_HASH_VERSION,
        matchedPattern: '#sec-release',
        meaning: 'approved',
        printedName: 'Nina Okafor',
        reauthenticatedAt: 1_767_225_600_000,
        sectionId: 'sec-release',
        sectionPath: '/capstone-rubric-and-grade-release/grade-release',
        signedAt: 1_767_225_600_000,
        status: 'active',
      },
    ]),
    label: 'Education Rubric',
    panelLabels: {
      executeLabel: 'Hand off to assistant',
      executedLabel: 'Handed off',
      readyLabel: 'Ready to release',
    },
    rules: '#sec-rubric @dept-chair\n#sec-release @registrar',
    shortLabel: 'Rubric',
    value: [
      h('sec-title', 1, 'Capstone rubric and grade release'),
      meta('p-meta', [
        ['HIST 498', 'Spring 2027'],
        ['Instructor', 'Sam Patel'],
        ['Grades post', 'May 16'],
      ]),
      h('sec-overview', 2, 'Overview'),
      p(
        'p-overview',
        'Two readers score every capstone thesis against this rubric on their own. Calibrated grades and written feedback post to students together.'
      ),
      h('sec-rubric', 2, 'Rubric'),
      p(
        'p-rubric-intro',
        'Each criterion is scored from 0 to 4, then weighted:'
      ),
      li('p-rubric-research', [
        { bold: true, text: 'Research question and literature review: ' },
        { text: '30%' },
      ]),
      li('p-rubric-method', [
        { bold: true, text: 'Methodology and evidence: ' },
        { text: '30%' },
      ]),
      li('p-rubric-analysis', [
        { bold: true, text: 'Analysis and conclusions: ' },
        { text: '25%' },
      ]),
      li('p-rubric-writing', [
        { bold: true, text: 'Writing and Chicago-style citations: ' },
        { text: '15%' },
      ]),
      p(
        'p-rubric-pass',
        'A pass needs 70% overall and at least 2 of 4 on methodology.'
      ),
      h('sec-release', 2, 'Grade release', true),
      li(
        'p-release-blind',
        'Readers score blind to each other and submit by May 9.',
        true
      ),
      li(
        'p-release-third',
        'Scores more than 10 points apart go to a third reader.',
        true
      ),
      li(
        'p-release-post',
        'Grades and feedback release together on May 16 at 9:00.',
        true
      ),
      li(
        'p-release-review',
        'Students can request a review within 10 business days.',
        true
      ),
    ],
  },
];
