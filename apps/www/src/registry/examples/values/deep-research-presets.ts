import {
  createResearchPlan,
  DEEP_RESEARCH_EXTRACTOR_VERSION,
  normalizeResearchQuoteText,
  type OrgDeepResearchManagedPolicy,
  type ResearchSourceRecord,
  type ResearchStepRecord,
  sha256HexSync,
} from 'platejs/ai/research';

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
          query: 'RFC 9110 redirect authorization header',
          title: 'Fetch RFC 9110 §15.4 (redirects) and §11.6.2 (Authorization)',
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
