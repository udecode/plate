import type { NodeJSON } from 'platejs';
import {
  createResearchPlan,
  DEEP_RESEARCH_EXTRACTOR_VERSION,
  normalizeResearchQuoteText,
  type OrgDeepResearchManagedPolicy,
  type ResearchClaim,
  type ResearchReportDraft,
  type ResearchSourceRecord,
  type ResearchStepRecord,
  sha256HexSync,
} from 'platejs/agent/research';

export const DEEP_RESEARCH_DEMO_ORG_POLICY: OrgDeepResearchManagedPolicy = {
  allowDirectRoomWrite: false,
  allowedDomains: [
    'www.rfc-editor.org',
    'developers.cloudflare.com',
    'docs.platejs.org',
    'gdpr-info.eu',
  ],
  allowedProviders: [
    'tavily',
    'exa',
    'brave',
    'firecrawl',
    'mcp-search',
    'web-fetch',
  ],
  allowlistMode: 'strict',
  allowPersistent: true,
  deniedDomains: ['pastebin.com', 'transfer.sh'],
  maxCostMicrosUsd: 3_000_000,
  maxDurationMs: 900_000,
  maxEffort: 'persistent',
  maxFetches: 20,
  maxQueries: 12,
  maxSteps: 16,
  requireVerifiedCitations: true,
};

const RFC_URL = 'https://www.rfc-editor.org/rfc/rfc9110';
const RFC_QUOTE =
  're-check authorization boundaries across every 302 hop and never forward credentials across origins';

export function createDemoDeepResearchFixtures() {
  const text = `RFC 9110 requires clients to ${RFC_QUOTE}.`;
  const canonicalText = normalizeResearchQuoteText(text);
  const contentSha256 = sha256HexSync(canonicalText);
  const sources: readonly ResearchSourceRecord[] = [
    {
      byteLength: new TextEncoder().encode(text).length,
      canonicalText,
      citationKey: 'rfc9110-egress',
      contentSha256,
      domain: 'www.rfc-editor.org',
      egressVerified: true,
      extractorVersion: DEEP_RESEARCH_EXTRACTOR_VERSION,
      fetchedAtMs: 1_796_499_970_000,
      finalUrl: RFC_URL,
      requestedUrl: RFC_URL,
      sourceId: 'src_rfc9110',
      sourceKind: 'web',
      strippedHiddenBlocks: 1,
      taint: 'untrusted-web',
      title: 'RFC 9110: HTTP Semantics',
    },
  ];
  const steps: readonly ResearchStepRecord[] = [
    {
      completedAtMs: 1_796_499_990_000,
      costMicrosUsd: 45_000,
      detail: 'Fetched 1 allowlisted web source and verified 1/1 claim',
      effectId: 'eff_01_verify',
      kind: 'verify_citations',
      provider: 'tavily',
      sourceCount: 1,
      startedAtMs: 1_796_499_985_000,
      status: 'completed',
      stepIndex: 0,
      title: 'Fetch sources & verify citations',
    },
  ];

  return {
    orgPolicy: DEEP_RESEARCH_DEMO_ORG_POLICY,
    plan: createResearchPlan({
      effort: 'standard',
      persistent: false,
      planId: 'plan_demo_01',
      prompt:
        'Summarize HTTP redirect and authorization header requirements in RFC 9110.',
      sourcesScope: 'both',
      steps: [
        {
          enabled: true,
          id: 'step-rfc9110',
          kind: 'verify_citations',
          provider: 'tavily',
          query: 'RFC 9110 redirects',
          title: 'Check RFC 9110 redirects',
        },
      ],
      title: 'HTTP Redirect & Authorization Brief',
    }),
    report: {
      claims: [
        {
          citationKeys: ['rfc9110-egress'],
          claimId: 'claim-egress',
          evidences: [
            {
              citationKey: 'rfc9110-egress',
              claimedQuote: RFC_QUOTE,
              snippetSha256: sha256HexSync(
                normalizeResearchQuoteText(RFC_QUOTE)
              ),
              sourceContentSha256: contentSha256,
              sourceId: 'src_rfc9110',
              sourceKind: 'web' as const,
              url: RFC_URL,
            },
          ],
          text: 'Outbound fetches re-validate allowlists across redirects without forwarding credentials.',
        },
      ],
      runId: 'dr_demo_run_01',
      sections: [{ claimIds: ['claim-egress'], heading: 'Redirect Findings' }],
      summary: 'Verified brief grounded in RFC 9110.',
      title: 'Deep Research Brief: RFC 9110 Redirect Semantics',
    },
    sources,
    steps,
  };
}

const NOW = 1_796_500_000_000;

// Each entry is one captured source; its full text is the quote the claim cites.
const NORTHWIND_ENTRIES = [
  {
    fact: 'Northwind must report any breach to us fast enough for our team to notify the regulator within 72 hours.',
    key: 'gdpr-art-33',
    text: 'The controller shall without undue delay and, where feasible, not later than 72 hours after having become aware of it, notify the personal data breach to the supervisory authority.',
    title: 'GDPR Article 33: Notification of a personal data breach',
    url: 'https://gdpr-info.eu/art-33-gdpr/',
  },
  {
    fact: 'The data processing agreement must require our written approval before Northwind adds any sub-processor.',
    key: 'gdpr-art-28',
    text: 'The processor shall not engage another processor without prior specific or general written authorisation of the controller.',
    title: 'GDPR Article 28: Processor',
    url: 'https://gdpr-info.eu/art-28-gdpr/',
  },
  {
    fact: 'Our vendor policy requires AES-256 encryption at rest, SAML single sign-on, and a penetration test from the last 12 months.',
    key: 'vendor-security-policy',
    text: 'Any vendor that stores or processes customer data must encrypt it at rest with AES-256, support SAML single sign-on for every employee account, and share a penetration test report from the last 12 months.',
    title: 'Vendor Security Policy',
  },
  {
    fact: 'The Northwind SOC 2 report lists three sub-processors added after our agreement was signed, so the renewal needs an updated sub-processor schedule.',
    key: 'northwind-soc2',
    text: 'Section 5 of the SOC 2 report lists three sub-processors that were added after the current data processing agreement was signed.',
    title: 'Northwind Analytics SOC 2 Type II report',
  },
].map(({ fact, key, text, title, url }) => {
  const shared = {
    canonicalText: normalizeResearchQuoteText(text),
    citationKey: key,
    contentSha256: sha256HexSync(normalizeResearchQuoteText(text)),
    sourceId: `src_${key}`,
    title,
  };
  const workspace = { docId: key, revision: 'rev-3' };
  const source: ResearchSourceRecord = url
    ? {
        ...shared,
        byteLength: text.length,
        domain: 'gdpr-info.eu',
        egressVerified: true,
        extractorVersion: DEEP_RESEARCH_EXTRACTOR_VERSION,
        fetchedAtMs: NOW,
        finalUrl: url,
        requestedUrl: url,
        sourceKind: 'web',
        strippedHiddenBlocks: 0,
        taint: 'untrusted-web',
      }
    : {
        ...shared,
        ...workspace,
        aclAuthorized: true,
        authorizedAtMs: NOW,
        cloudSafePrivate: false,
        confidential: false,
        sourceKind: 'workspace',
      };
  const evidence = {
    citationKey: key,
    claimedQuote: text,
    snippetSha256: shared.contentSha256,
    sourceContentSha256: shared.contentSha256,
    sourceId: shared.sourceId,
    sourceKind: source.sourceKind,
  };
  const claim: ResearchClaim = {
    citationKeys: [key],
    claimId: `claim-${key}`,
    evidences: [url ? { ...evidence, url } : { ...evidence, ...workspace }],
    text: fact,
  };
  return { claim, source };
});
const [GDPR_33, GDPR_28, POLICY, SOC2] = NORTHWIND_ENTRIES;
const BRIEF = [GDPR_33, GDPR_28, POLICY];

export const NORTHWIND_SOURCES = BRIEF.map((e) => e.source);
export const NORTHWIND_SOC2 = SOC2;

export const NORTHWIND_REPORT: ResearchReportDraft = {
  claims: BRIEF.map((e) => e.claim),
  runId: 'dr_northwind',
  summary:
    'Northwind renewal brief, checked against GDPR and our vendor policy.',
  title: 'Vendor Review: Northwind Analytics',
};

export const NORTHWIND_STEPS = (
  [
    ['search', 'Search GDPR processor duties', 'Found Articles 28 and 33'],
    ['workspace_read', 'Read Vendor Security Policy', 'Workspace doc, rev 3'],
    ['verify_citations', 'Verify quotes', 'Every quote matches its source'],
    ['workspace_read', 'Read Northwind SOC 2', 'Found 3 new sub-processors'],
  ] as const
).map(([kind, title, detail], stepIndex) => ({
  costMicrosUsd: 20_000,
  detail,
  effectId: `step-${stepIndex}`,
  kind,
  startedAtMs: NOW + stepIndex * 4000,
  status: 'completed' as const,
  stepIndex,
  title,
}));

export const NORTHWIND_PLAN = createResearchPlan({
  planId: 'plan_northwind',
  prompt: 'Check the Northwind renewal against GDPR and our vendor policy.',
  steps: NORTHWIND_STEPS.map((s) => ({ ...s, enabled: true, id: s.effectId })),
  title: 'Northwind Analytics renewal review',
});

const text = (value: string) => ({ text: value });
const cite = (key: string) => ({
  children: [text('')],
  form: 'parenthetical',
  keys: [key],
  type: 'citation',
});
const cell = (children: NodeJSON[], header = false) => ({
  children: [{ children, type: 'paragraph' }],
  header,
  type: 'tableCell',
});
const bullet = (children: NodeJSON[], listType = 'bulleted') => ({
  children,
  indent: 1,
  listId: `northwind-${listType}`,
  listType,
  type: 'paragraph',
});

const obligation = (
  requirement: string,
  status: string,
  { source }: (typeof NORTHWIND_ENTRIES)[number]
) => ({
  children: [
    cell([text(requirement)]),
    cell([status === 'Met' ? text(status) : { bold: true, text: status }]),
    cell([text(''), cite(source.citationKey), text('')]),
  ],
  type: 'tableRow',
});

export const northwindReviewValue: readonly NodeJSON[] = [
  {
    children: [text('Vendor Review: Northwind Analytics')],
    level: 1,
    type: 'heading',
  },
  {
    children: [
      {
        children: [
          { bold: true, text: 'Conditional approval. ' },
          text(
            'Northwind meets GDPR breach-notice duties and our vendor security policy. Renew once its SOC 2 sub-processor list checks out against the signed agreement.'
          ),
        ],
        type: 'paragraph',
      },
    ],
    type: 'callout',
    variant: 'note',
  },
  { children: [text('Compliance Obligations')], level: 2, type: 'heading' },
  {
    children: [
      {
        children: ['Requirement', 'Status', 'Source'].map((label) =>
          cell([text(label)], true)
        ),
        type: 'tableRow',
      },
      obligation('72-hour breach notice', 'Met', GDPR_33),
      obligation('Sub-processor approval', 'Pending', GDPR_28),
      obligation('AES-256, SSO, pen test', 'Met', POLICY),
    ],
    type: 'table',
  },
  { children: [text('Key Findings & Open Items')], level: 2, type: 'heading' },
  ...BRIEF.map(({ claim, source }) =>
    bullet([text(`${claim.text} `), cite(source.citationKey), text('')])
  ),
  {
    ...bullet(
      [
        text(
          'Check the Northwind SOC 2 report for sub-processors added since the agreement was signed.'
        ),
      ],
      'task'
    ),
    checked: false,
  },
];
