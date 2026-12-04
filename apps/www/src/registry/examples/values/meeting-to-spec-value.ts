/** Doc id of the meeting note that Enhance rewrites. */
export const MEETING_DOC_ID = 'q3-sync-call';

/** Vault notes the enhanced spec links to with `[[wikilinks]]`. */
export type MeetingVaultRef =
  | 'eu-residency'
  | 'q4-pricing'
  | 'security-checklist';

export const MEETING_VAULT_NOTES = [
  {
    path: 'notes/q3-sync-call.md',
    source: `---
title: Q3 Sync Launch
owner: Maya Chen
private: false
---

# Q3 Sync Launch — Call Notes

- **cut latency <40ms** p95 sync 68 now, dev edge cache wk2
- **ship EU region** fra1 by 9/15, 2 pilots blocked
- **annual Pro $1,490** vs 149/mo, churn chk wk6
- **audit receipts before GA** priya signs, sec list
`,
  },
  {
    path: 'notes/q4-pricing.md',
    source: `---
title: Q4 Pricing Model
owner: Maya Chen
private: false
---

# Q4 Pricing Model

Pro stays $149 per month. Annual Pro is $1,490, two months free, and every plan keeps offline vaults.

## Guardrails

Annual discounts never stack with seat promos. Churn is reviewed six weeks after any price change.
`,
  },
  {
    path: 'notes/eu-residency.md',
    source: `---
title: EU Data Residency
owner: Priya Raman
private: false
---

# EU Data Residency

EU workspaces store documents, sync logs and backups in Frankfurt (fra1) only.

## Pilots

Two design-partner pilots are blocked until the EU region is live. Both need a signed data processing addendum.
`,
  },
  {
    path: 'notes/security-checklist.md',
    source: `---
title: Security Checklist
owner: Priya Raman
private: false
---

# Security Checklist

1. Every CloudSafe receipt is verified before a build ships.
2. Private notes never leave the device.
3. One writer owns the vault at a time.
`,
  },
] as const;

/** Enhance lens: how the shorthand expands. */
export type MeetingLensId = 'decisions' | 'followup' | 'prd';

export const MEETING_LENSES: ReadonlyArray<{
  id: MeetingLensId;
  label: string;
}> = [
  { id: 'prd', label: 'PRD' },
  { id: 'decisions', label: 'Decisions' },
  { id: 'followup', label: 'Follow-up' },
];

/** One piece of expanded copy: plain text or an inline `[[wikilink]]`. */
export type MeetingSegment =
  | string
  | Readonly<{ label: string; ref: MeetingVaultRef }>;

export type MeetingAnchorId = 'audit' | 'eu' | 'latency' | 'pricing';

export type MeetingTurn = Readonly<{
  anchor: MeetingAnchorId;
  at: string;
  id: string;
  speaker: string;
  text: string;
}>;

export const MEETING_TRANSCRIPT: readonly MeetingTurn[] = [
  {
    anchor: 'latency',
    at: '00:42',
    id: 't1',
    speaker: 'Maya',
    text: 'p95 on the sync path is sitting at 68ms. If we are not under 40 before launch, live cursors feel laggy in every demo.',
  },
  {
    anchor: 'latency',
    at: '01:18',
    id: 't2',
    speaker: 'Dev',
    text: 'I will own it. An edge cache in front of the relay gets us to 38ms in staging, and I can ship it by the end of week two.',
  },
  {
    anchor: 'eu',
    at: '02:05',
    id: 't3',
    speaker: 'Priya',
    text: 'EU customers are blocked on residency. Frankfurt has to be live before September 15 or we lose the two pilots in EU Residency.',
  },
  {
    anchor: 'pricing',
    at: '02:51',
    id: 't4',
    speaker: 'Maya',
    text: 'Annual Pro at $1,490 against $149 monthly. That is two months free, same as the Q4 Pricing draft.',
  },
  {
    anchor: 'pricing',
    at: '03:34',
    id: 't5',
    speaker: 'Dev',
    text: 'If annual cannibalizes monthly we will see it in churn by week six. I will pull the cohort.',
  },
  {
    anchor: 'audit',
    at: '04:12',
    id: 't6',
    speaker: 'Priya',
    text: 'Nothing goes GA until every CloudSafe receipt is audited against the Security Checklist. I will sign off myself.',
  },
];

const pricing = { label: 'Q4 Pricing Model', ref: 'q4-pricing' } as const;
const residency = { label: 'EU Data Residency', ref: 'eu-residency' } as const;
const checklist = {
  label: 'Security Checklist',
  ref: 'security-checklist',
} as const;

/**
 * Each anchor is the human's bolded phrase. Enhance only rewrites the tail
 * after it, so `match` finds the bullet and the bold text stays untouched.
 */
export const MEETING_ANCHORS: ReadonlyArray<
  Readonly<{
    expansions: Readonly<Record<MeetingLensId, readonly MeetingSegment[]>>;
    id: MeetingAnchorId;
    match: string;
  }>
> = [
  {
    expansions: {
      decisions: [
        ' is the launch bar: p95 sync drops from 68ms, Dev ships the edge cache in week 2 · 01:18',
      ],
      followup: [
        ' → Dev: ship the edge cache in front of the relay by end of week 2, then report p95 sync · 01:18',
      ],
      prd: [
        ' on the sync path: p95 is 68ms now, and Dev ships an edge cache in front of the relay by end of week 2 (38ms in staging) · 00:42',
      ],
    },
    id: 'latency',
    match: 'latency',
  },
  {
    expansions: {
      decisions: [
        ' in Frankfurt (fra1) by September 15, decided to unblock 2 pilots per ',
        residency,
        ' · 02:05',
      ],
      followup: [
        ' → Priya: confirm fra1 by 9/15 and send the 2 blocked pilots the addendum from ',
        residency,
        ' · 02:05',
      ],
      prd: [
        ' in Frankfurt (fra1) by September 15 so both blocked EU pilots stay in-region, per ',
        residency,
        ' · 02:05',
      ],
    },
    id: 'eu',
    match: 'eu region',
  },
  {
    expansions: {
      decisions: [
        ' against $149/mo, locked to match ',
        pricing,
        '; churn review in week 6 · 02:51',
      ],
      followup: [
        ' → Dev: pull the annual vs 149/mo churn cohort in week 6 against ',
        pricing,
        ' · 03:34',
      ],
      prd: [
        ' as the annual tier against $149/mo (two months free), matching ',
        pricing,
        '; Dev checks churn in week 6 · 02:51',
      ],
    },
    id: 'pricing',
    match: 'annual pro',
  },
  {
    expansions: {
      decisions: [
        ': GA is gated on Priya signing off every CloudSafe receipt in ',
        checklist,
        ' · 04:12',
      ],
      followup: [
        ' → Priya signs off every CloudSafe receipt against ',
        checklist,
        ' before GA · 04:12',
      ],
      prd: [
        ': Priya signs off on every CloudSafe receipt against ',
        checklist,
        ' before GA ships · 04:12',
      ],
    },
    id: 'audit',
    match: 'audit receipts',
  },
];

/** Tracked block Enhance appends under the bullets for the PRD lens. */
export const MEETING_OWNERS_HEADING = 'Owners & Timeline';

export const MEETING_OWNERS_LINES = [
  'Dev · edge cache under 40ms p95 · end of week 2',
  'Priya · fra1 live by September 15 · receipt audit before GA',
  'Maya · annual Pro $1,490 at launch · churn review week 6',
];
