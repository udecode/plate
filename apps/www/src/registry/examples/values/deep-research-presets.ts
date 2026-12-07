import type { OrgDeepResearchManagedPolicy } from 'platejs/ai/research';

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
