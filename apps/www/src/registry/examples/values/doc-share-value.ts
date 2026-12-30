import {
  createEditor,
  deleteRange,
  HeadingPlugin,
  insertText,
  type NodeJSON,
  ParagraphPlugin,
  span,
  valueOf,
} from 'platejs';
import { AuthoredPlugin, authoredPropose } from 'platejs/authored';
import {
  type DocCommentTaskRecord,
  type DocMemberRecord,
  type DocSharePolicy,
  type DocShareLinkRecord,
  type DocShareStoredRole,
  type DocVersionRecord,
  resolveEffectiveDocAccess,
} from 'platejs/labs/doc-share';

export const SPACE_ID = 'northwind';
export const SPEC_DOC_ID = 'q4-security-launch';
export const REDLINE_DOC_ID = 'q4-legal-redline';
export const SPEC_TITLE = 'Q4 Security & Launch Spec';
export const REDLINE_TITLE = 'Q4 Launch Spec — Legal Redline';
export const SHARE_BASE_URL = 'https://northwind.app/d/q4-security-launch';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const h1 = (text: string) => ({
  children: [{ text }],
  level: 1,
  type: 'heading',
});
const h2 = (text: string) => ({
  children: [{ text }],
  level: 2,
  type: 'heading',
});
const p = (text: string) => ({ children: [{ text }], type: 'paragraph' });

const TITLE = h1(SPEC_TITLE);
const BYLINE = p('Owner: Maya Chen · Launch window: Nov 18 – Dec 6');
const ROLLOUT = [
  h2('Rollout'),
  p(
    'Week 1: 14 design-partner workspaces. Week 2: every Business plan. The status page and changelog go live on Dec 2.'
  ),
];

export const SPEC_VALUE: readonly NodeJSON[] = [
  TITLE,
  BYLINE,
  h2('Scope'),
  p(
    'Northwind Ledger ships SAML SSO, audit log export, and per-workspace data residency to all Business customers.'
  ),
  h2('Security requirements'),
  p(
    'Admin console sessions expire after 12 hours of inactivity, and every owner account must sign in through SSO.'
  ),
  p(
    "Audit logs are retained for 90 days and exported nightly to the customer's S3 bucket."
  ),
  p(
    'Ironclad Labs finished the penetration test on Oct 28. Two medium findings are still open.'
  ),
  ...ROLLOUT,
  h2('Open questions'),
  p('Do EU customers need residency enforced before export is enabled?'),
];

/**
 * The live spec with Priya's pending suggestions. Fixed change IDs render the
 * same on the server and the client.
 */
export function createLiveSpecValue() {
  const fixture = createEditor({
    initialValue: SPEC_VALUE,
    plugins: [ParagraphPlugin, HeadingPlugin, AuthoredPlugin],
    userId: 'priya',
  });
  const pt = (block: number, offset: number) =>
    fixture.doc.point([block, 0], offset);
  authoredPropose(
    fixture,
    (tx) => {
      const ins = pt(6, 30);
      const delA = pt(6, 28);
      const delB = pt(6, 30);
      if (ins) insertText(tx, '180', span(ins.pos));
      if (delA && delB) deleteRange(tx, span(delA.pos, delB.pos));
    },
    {
      data: { reason: 'Align retention with DPA §4.2' },
      id: 'retention-180',
      save: false,
    }
  );
  authoredPropose(
    fixture,
    (tx) => {
      const ins = pt(11, 47);
      if (ins) insertText(tx, 'nightly S3 ', span(ins.pos));
    },
    {
      data: { reason: 'Name the export EU counsel asked about' },
      id: 'export-scope',
      save: false,
    }
  );

  return valueOf(fixture);
}

/** The spec passage each task's comment thread is anchored to, by `threadId`. */
export const TASK_ANCHORS: Readonly<Record<string, string>> = {
  'thread-pentest': 'Two medium findings are still open',
  'thread-retention': 'Audit logs are retained',
};

/** Reviewer comment note shown on each anchored task card, by `threadId`. */
export const TASK_THREAD_NOTES: Readonly<
  Record<string, { author: string; text: string }>
> = {
  'thread-pentest': {
    author: 'Jonah Reyes',
    text: 'Ironclad sent the final PDF; attaching before GA.',
  },
  'thread-retention': {
    author: 'Priya Nair',
    text: 'DPA §4.2 commits 180 days — proposed inline.',
  },
};

export const REDLINE_VALUE: readonly NodeJSON[] = [
  TITLE,
  BYLINE,
  h2('Scope'),
  p(
    'Northwind Ledger ships SAML SSO, audit log export, and per-workspace data residency to Business customers in the US and UK. The EU rollout waits for the residency review.'
  ),
  h2('Security requirements'),
  p(
    'Admin console sessions expire after 12 hours of inactivity, and every owner account must sign in through SSO.'
  ),
  p(
    "Audit logs are retained for 180 days, as committed in DPA §4.2, and exported nightly to the customer's S3 bucket."
  ),
  p(
    'Ironclad Labs finished the penetration test on Oct 28. Both medium findings must be closed before general availability.'
  ),
  ...ROLLOUT,
  h2('Customer commitments'),
  p(
    'Contracts reference the published security whitepaper, never this spec. Sales may not promise dates that are not on the status page.'
  ),
];

const KICKOFF_VALUE: readonly NodeJSON[] = [
  TITLE,
  p('Owner: Maya Chen · Launch window: TBD'),
  h2('Scope'),
  p(
    'Northwind Ledger ships SAML SSO and audit log export to Business customers.'
  ),
  h2('Security requirements'),
  p('Admin console sessions expire after 24 hours of inactivity.'),
  p('Audit logs are retained for 30 days.'),
];

const SIGN_OFF_VALUE: readonly NodeJSON[] = [
  TITLE,
  BYLINE,
  h2('Scope'),
  p(
    'Northwind Ledger ships SAML SSO, audit log export, and per-workspace data residency to all Business customers.'
  ),
  h2('Security requirements'),
  p(
    'Admin console sessions expire after 12 hours of inactivity, and every owner account must sign in through SSO.'
  ),
  p('Audit logs are retained for 90 days.'),
  p('Penetration test by Ironclad Labs is scheduled for Oct 21–28.'),
];

const PENTEST_VALUE: readonly NodeJSON[] = [
  ...SIGN_OFF_VALUE.slice(0, 6),
  p(
    "Audit logs are retained for 90 days and exported nightly to the customer's S3 bucket."
  ),
  p(
    'Ironclad Labs finished the penetration test on Oct 28. Two medium findings are still open.'
  ),
];

const ROLLOUT_VALUE: readonly NodeJSON[] = [...PENTEST_VALUE, ...ROLLOUT];

/** Restorable snapshots, keyed by `DocVersionRecord.snapshotRef`. */
export const VERSION_SNAPSHOTS: Readonly<Record<string, readonly NodeJSON[]>> =
  {
    'snap-r12': KICKOFF_VALUE,
    'snap-r18': SIGN_OFF_VALUE,
    'snap-r21': PENTEST_VALUE,
    'snap-r22': ROLLOUT_VALUE,
    'snap-r23': SPEC_VALUE,
  };

/** `computeDocContentSha256` of each snapshot above. */
const SNAPSHOT_SHA256: Readonly<Record<string, string>> = {
  'snap-r12':
    '699b8cc529b60e3a0cb32a640c0addd0b85d419cde03e1a133a7d662d1c530e0',
  'snap-r18':
    '9cfaa6f9bf6813226f87192fb147f8b1f099cc2c53a762b2874d65f765b314e5',
  'snap-r21':
    'c49a23679e8f7dd5b7e12d76f82e82132ee34a41384919c5aa296abd31de7554',
  'snap-r22':
    '08f27870a746e19a3984b2e1cadc491b0faa6c1685a3d2495ab4fbe73da52ac7',
  'snap-r23':
    '91175267887a6398dad8a9f583f56389a0b127ea42e229e8ece821eb735993e5',
};

export const DOC_SHARE_PEOPLE: ReadonlyArray<{
  actorId: string;
  email: string;
  name: string;
  role: DocShareStoredRole;
}> = [
  {
    actorId: 'maya',
    email: 'maya@northwind.app',
    name: 'Maya Chen',
    role: 'owner',
  },
  {
    actorId: 'jonah',
    email: 'jonah@northwind.app',
    name: 'Jonah Reyes',
    role: 'editor',
  },
  {
    actorId: 'priya',
    email: 'priya@northwind.app',
    name: 'Priya Nair',
    role: 'commenter',
  },
  {
    actorId: 'sam',
    email: 'sam@northwind.app',
    name: 'Sam Okafor',
    role: 'viewer',
  },
];

export const DOC_SHARE_USERS = Object.fromEntries(
  DOC_SHARE_PEOPLE.map((m) => [m.actorId, { id: m.actorId, name: m.name }])
);

export const actorForRole = (role: DocShareStoredRole) =>
  DOC_SHARE_PEOPLE.find((m) => m.role === role)?.actorId ?? 'maya';

/** What `actorId` can do on the document `policy` governs. */
export const resolveDocShareAccess = (
  actorId: string,
  {
    members,
    nowMs,
    policy,
  }: {
    members: readonly DocMemberRecord[];
    nowMs: number;
    policy: DocSharePolicy;
  }
) =>
  resolveEffectiveDocAccess({
    actorId,
    docId: policy.docId,
    member: members.find((m) => m.actorId === actorId) ?? null,
    nowMs,
    policy,
    spaceId: SPACE_ID,
  });

const createPolicy = (docId: string, nowMs: number): DocSharePolicy => ({
  allowGuestLinks: true,
  allowTwoDocCompare: true,
  allowVersionHistoryForRoles: ['owner', 'editor', 'commenter', 'viewer'],
  defaultLinkRole: 'none',
  disableExportForViewerCommenter: true,
  docId,
  lockDisableExport: false,
  maxGuestRole: 'commenter',
  maxLinkTtlMs: 30 * DAY,
  revision: 3,
  spaceId: SPACE_ID,
  updatedAtMs: nowMs - 6 * DAY,
  updatedBy: 'maya',
});

const createMembers = (docId: string, nowMs: number): DocMemberRecord[] =>
  DOC_SHARE_PEOPLE.map((person, index) => ({
    ...person,
    docId,
    grantedAtMs: nowMs - (14 - index) * DAY,
    grantedBy: 'maya',
    spaceId: SPACE_ID,
  }));

type VersionSeed = Pick<
  DocVersionRecord,
  'authorId' | 'authorName' | 'isNamed' | 'name' | 'revision' | 'summary'
> & { agoMs: number };

const VERSION_SEEDS: readonly VersionSeed[] = [
  {
    agoMs: 9 * DAY,
    authorId: 'maya',
    authorName: 'Maya Chen',
    isNamed: true,
    name: 'Kickoff draft',
    revision: 12,
    summary: 'First outline: SSO and audit log export only.',
  },
  {
    agoMs: 3 * DAY,
    authorId: 'jonah',
    authorName: 'Jonah Reyes',
    isNamed: true,
    name: 'Security review sign-off',
    revision: 18,
    summary: 'Security approved 12-hour sessions and 90-day retention.',
  },
  {
    agoMs: 2 * HOUR,
    authorId: 'jonah',
    authorName: 'Jonah Reyes',
    isNamed: false,
    revision: 21,
    summary: 'Added S3 export and pentest results.',
  },
  {
    agoMs: 2 * HOUR - 14 * MINUTE,
    authorId: 'priya',
    authorName: 'Priya Nair',
    isNamed: false,
    revision: 22,
    summary: 'Added the rollout plan.',
  },
  {
    agoMs: 2 * HOUR - 26 * MINUTE,
    authorId: 'maya',
    authorName: 'Maya Chen',
    isNamed: false,
    revision: 23,
    summary: 'Added open questions on EU residency.',
  },
];

const countChars = (value: readonly NodeJSON[]) =>
  value.reduce(
    (total, block) =>
      total +
      (block.children as ReadonlyArray<{ text?: string }>).reduce(
        (sum, leaf) => sum + (leaf.text?.length ?? 0),
        0
      ),
    0
  );

/** Every record the demo starts from, anchored to the time the page opened. */
export function createDocShareSeed(nowMs: number) {
  const versions: DocVersionRecord[] = VERSION_SEEDS.map(
    ({ agoMs, ...seed }, index) => {
      const snapshotRef = `snap-r${seed.revision}`;
      const snapshot = VERSION_SNAPSHOTS[snapshotRef];

      return {
        ...seed,
        blockCount: snapshot.length,
        charCount: countChars(snapshot),
        contentSha256: SNAPSHOT_SHA256[snapshotRef],
        createdAtMs: nowMs - agoMs,
        docId: SPEC_DOC_ID,
        ...(index > 0
          ? { parentVersionId: `ver-r${VERSION_SEEDS[index - 1].revision}` }
          : {}),
        snapshotRef,
        spaceId: SPACE_ID,
        versionId: `ver-r${seed.revision}`,
      };
    }
  );

  const links: DocShareLinkRecord[] = [
    {
      createdAtMs: nowMs - DAY,
      createdBy: 'maya',
      disableExport: true,
      docId: SPEC_DOC_ID,
      expiresAtMs: nowMs + 6 * DAY,
      label: 'Board preview',
      linkId: 'lnk-board-preview',
      maxUses: 10,
      role: 'viewer',
      spaceId: SPACE_ID,
      // SHA-256 of a token that was shown once and never stored.
      tokenHashSha256:
        'd0e7096d888f035f59aebba30db0706557a3f32278f62dc80600d66b8b8dd51e',
      useCount: 4,
    },
  ];

  const task = (
    taskId: string,
    assigneeId: string,
    summary: string,
    agoMs: number,
    done = false
  ): DocCommentTaskRecord => {
    const assignee = DOC_SHARE_PEOPLE.find((m) => m.actorId === assigneeId);

    return {
      assignedAtMs: nowMs - agoMs,
      assignedBy: 'maya',
      assigneeId,
      ...(assignee ? { assigneeName: assignee.name } : {}),
      ...(done ? { completedAtMs: nowMs - HOUR, completedBy: assigneeId } : {}),
      docId: SPEC_DOC_ID,
      revision: done ? 2 : 1,
      spaceId: SPACE_ID,
      status: done ? 'done' : 'open',
      summary,
      taskId,
      threadId: `thread-${taskId}`,
    };
  };

  return {
    links,
    members: createMembers(SPEC_DOC_ID, nowMs),
    nowMs,
    policy: createPolicy(SPEC_DOC_ID, nowMs),
    redlineMembers: createMembers(REDLINE_DOC_ID, nowMs),
    redlinePolicy: createPolicy(REDLINE_DOC_ID, nowMs),
    tasks: [
      task(
        'retention',
        'priya',
        'Confirm 90-day log retention against DPA §4.2',
        5 * HOUR
      ),
      task(
        'pentest',
        'jonah',
        'Attach the Ironclad Labs pentest summary',
        3 * HOUR
      ),
      task(
        'sso',
        'jonah',
        'Verify SSO is enforced on the admin console',
        DAY,
        true
      ),
    ],
    versions,
  };
}

export type DocShareSeed = ReturnType<typeof createDocShareSeed>;

/** The legal redline as a compare source, seen by `actorId`. */
export const redlineSourceFor = (actorId: string, seed: DocShareSeed) => ({
  access: resolveDocShareAccess(actorId, {
    members: seed.redlineMembers,
    nowMs: seed.nowMs,
    policy: seed.redlinePolicy,
  }),
  docId: REDLINE_DOC_ID,
  policy: seed.redlinePolicy,
  spaceId: SPACE_ID,
  title: REDLINE_TITLE,
  value: REDLINE_VALUE,
});
