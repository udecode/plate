import type { Value } from 'platejs';

import type {
  ApprovalActorIdentity,
  ApprovalGovernanceState,
} from '@/registry/components/editor/approval-panel';

export type ApprovalsSectorPreset = Readonly<{
  actors: ReadonlyArray<ApprovalActorIdentity & { role: string }>;
  handoff: Readonly<{ blocked: string; cleared: string }>;
  id: 'education-rubric' | 'eng-rfc';
  initialActor: string;
  initialState: ApprovalGovernanceState;
  label: string;
  rules: string;
  value: Value;
}>;

const section = (
  id: string,
  title: string,
  level: number,
  paragraphs: ReadonlyArray<readonly [string, string]>
) => [
  { children: [{ text: title }], id, level, type: 'heading' },
  ...paragraphs.map(([pid, text]) => ({
    children: [{ text }],
    id: pid,
    type: 'paragraph',
  })),
];

const emptyState = (
  sectionEditors: ApprovalGovernanceState['sectionEditors']
): ApprovalGovernanceState => ({
  approvals: [],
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
      },
      {
        actor: 'maya',
        principals: ['@security-lead'],
        printedName: 'Maya Chen',
        role: 'Security Lead',
      },
      {
        actor: 'agent',
        isAgent: true,
        principals: ['@agent'],
        printedName: 'Coding Agent',
        role: 'Agent',
      },
    ],
    handoff: {
      blocked: 'Agent is waiting for Security sign-off',
      cleared: 'Agent is building the signed plan',
    },
    id: 'eng-rfc',
    initialActor: 'agent',
    initialState: emptyState({ 'sec-security': ['alice'] }),
    label: 'Engineering RFC',
    rules: '#sec-security @security-lead',
    value: [
      ...section('sec-title', 'Payment webhook cutover', 1, [
        [
          'p-intro',
          'Security signs off before the coding agent ships this plan. A signed section locks, and any later edit asks for a fresh sign-off.',
        ],
      ]),
      ...section('sec-security', 'Security', 2, [
        [
          'p-sec-1',
          'Verify every webhook signature before processing it, and reject any event older than five minutes.',
        ],
      ]),
      ...section('sec-rollout', 'Rollout', 2, [
        [
          'p-roll-1',
          'Rotate both signing keys two days before the cutover, then switch traffic region by region.',
        ],
      ]),
    ],
  },
  {
    actors: [
      {
        actor: 'sam',
        principals: ['@instructor'],
        printedName: 'Sam Patel',
        role: 'Instructor',
      },
      {
        actor: 'elena',
        principals: ['@department-chair'],
        printedName: 'Dr. Elena Park',
        role: 'Dept. Chair',
      },
      {
        actor: 'agent',
        isAgent: true,
        principals: ['@agent'],
        printedName: 'Grading Assistant',
        role: 'Agent',
      },
    ],
    handoff: {
      blocked: 'Grading Assistant is waiting for Dept. Chair sign-off',
      cleared: 'Grading Assistant is releasing calibrated grades',
    },
    id: 'education-rubric',
    initialActor: 'agent',
    initialState: emptyState({ 'sec-rubric': ['sam'] }),
    label: 'Education Rubric',
    rules: '#sec-rubric @department-chair',
    value: [
      ...section('sec-title', 'Capstone thesis rubric and grade release', 1, [
        [
          'p-intro',
          'The department chair signs off on the rubric before the grading assistant releases grades. A signed rubric locks, and any later edit asks for a fresh sign-off.',
        ],
      ]),
      ...section('sec-rubric', 'Rubric', 2, [
        [
          'p-rubric-1',
          'Research question and literature review: 30%. Methodology and evidence: 30%. Analysis and conclusions: 25%. Writing and citations: 15%.',
        ],
        [
          'p-rubric-2',
          'A thesis needs at least 70% overall and a passing methodology score to earn a pass.',
        ],
      ]),
      ...section('sec-release', 'Grade release', 2, [
        [
          'p-release-1',
          'Two readers grade each thesis on their own. Scores more than 10 points apart go to a third reader before grades post to students.',
        ],
      ]),
    ],
  },
];
