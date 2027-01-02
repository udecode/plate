import {
  type UrlFault,
  hasMalformedPercent,
  matchesHost,
  readAgentUrl,
} from '../../safety/untrusted';
import type {
  OrgDeepResearchManagedPolicy,
  ResearchProviderKind,
  ResearchWorkspacePolicy,
} from './plan';

/** How many redirects one fetch may follow. Each hop is checked again. */
export const DEEP_RESEARCH_MAX_REDIRECTS = 3;

const MAX_URL_CHARS = 4096;

type UrlDenialCode =
  | 'domain-denied'
  | 'domain-not-allowlisted'
  | 'invalid-url'
  | 'ip-literal-blocked'
  | 'managed-egress-denied'
  | 'non-https-blocked'
  | 'port-not-allowed'
  | 'private-host-blocked'
  | 'provider-host-mismatch'
  | 'provider-not-allowed'
  | 'trailing-dot-blocked'
  | 'userinfo-blocked';

export type ResearchUrlDecision =
  | Readonly<{ canonicalUrl: string; hostname: string; ok: true }>
  | Readonly<{ code: UrlDenialCode; ok: false; reason: string }>;

const FAULTS: Readonly<
  Record<UrlFault, readonly [UrlDenialCode, (url: URL | null) => string]>
> = {
  invalid: ['invalid-url', () => 'URL could not be parsed.'],
  'ip-literal': [
    'ip-literal-blocked',
    () => 'Raw IP-literal hosts are forbidden for research egress.',
  ],
  port: [
    'port-not-allowed',
    (url) => `Non-standard HTTPS port "${url?.port}" is forbidden.`,
  ],
  'private-host': [
    'private-host-blocked',
    () =>
      'Loopback, link-local, single-label, and internal hostnames are forbidden.',
  ],
  scheme: [
    'non-https-blocked',
    (url) => `Research egress requires https: (blocked ${url?.protocol}).`,
  ],
  'trailing-dot': [
    'trailing-dot-blocked',
    () => 'Trailing-dot hostnames are forbidden.',
  ],
  userinfo: [
    'userinfo-blocked',
    () => 'Credentials in URL userinfo are forbidden.',
  ],
};

/** The one host of each provider that a call may reach. */
const PROVIDER_HOSTS: Readonly<
  Partial<Record<ResearchProviderKind, readonly string[]>>
> = {
  brave: ['api.search.brave.com'],
  exa: ['api.exa.ai'],
  firecrawl: ['api.firecrawl.dev'],
  tavily: ['api.tavily.com'],
};

/** A domain covers its subdomains here, and `.x.com` covers only those. */
const isInDomain = (hostname: string, pattern: string): boolean => {
  const domain = pattern.trim().toLowerCase();

  return (
    matchesHost(hostname, domain) ||
    (!!domain &&
      !domain.startsWith('*.') &&
      hostname.endsWith(domain.startsWith('.') ? domain : `.${domain}`))
  );
};

const originOf = (url: string): string | null =>
  URL.canParse(url) ? new URL(url).origin : null;

type Denial = readonly [UrlDenialCode, string];

function denyProvider(
  url: URL,
  org: OrgDeepResearchManagedPolicy,
  provider: ResearchProviderKind,
  workspace: ResearchWorkspacePolicy = {}
): Denial | null {
  const isListed = (hosts: readonly string[]) =>
    hosts.some((host) => matchesHost(url.hostname, host));
  const { allowedEgressHosts, deniedMcpServers = [] } = workspace;

  if (!org.allowedProviders.includes(provider)) {
    return [
      'provider-not-allowed',
      `Research provider "${provider}" is not allowed by org policy.`,
    ];
  }
  if (allowedEgressHosts && !isListed(allowedEgressHosts)) {
    return [
      'managed-egress-denied',
      'Provider host is outside managed workspace allowedEgressHosts.',
    ];
  }
  if (provider === 'mcp-search') {
    if (!org.allowedMcpEndpoints?.some((at) => originOf(at) === url.origin)) {
      return [
        'provider-host-mismatch',
        'MCP search endpoint origin is not in org allowedMcpEndpoints.',
      ];
    }
    const allowed =
      workspace.allowedMcpServers ??
      (workspace.allowManagedMcpServersOnly ? [] : null);

    return isListed(deniedMcpServers) || (allowed && !isListed(allowed))
      ? [
          'managed-egress-denied',
          'MCP search host is denied by managed workspace policy.',
        ]
      : null;
  }
  const hosts = org.pinnedProviderHosts?.[provider] ?? PROVIDER_HOSTS[provider];

  return provider === 'web-fetch' ||
    hosts?.some((host) => host.toLowerCase() === url.hostname)
    ? null
    : [
        'provider-host-mismatch',
        `Provider "${provider}" endpoint hostname does not match org-pinned host.`,
      ];
}

function denyFetch(
  { hostname }: URL,
  org: OrgDeepResearchManagedPolicy,
  workspace?: ResearchWorkspacePolicy
): Denial | null {
  const isIn = (domains: readonly string[]) =>
    domains.some((domain) => isInDomain(hostname, domain));
  const hosts = workspace?.allowedEgressHosts;

  if (isIn(org.deniedDomains)) {
    return [
      'domain-denied',
      'Target domain is blocked by org deniedDomains policy.',
    ];
  }
  if (org.allowlistMode === 'strict' && !isIn(org.allowedDomains)) {
    return [
      'domain-not-allowlisted',
      'Target domain is not in org allowedDomains policy.',
    ];
  }

  return hosts && !hosts.some((host) => matchesHost(hostname, host))
    ? [
        'managed-egress-denied',
        'Target domain is outside managed workspace allowedEgressHosts.',
      ]
    : null;
}

function evaluateUrl(
  rawUrl: string,
  org: OrgDeepResearchManagedPolicy,
  denyByPolicy: (url: URL) => Denial | null
): ResearchUrlDecision {
  const deny = ([code, reason]: Denial): ResearchUrlDecision => ({
    code,
    ok: false,
    reason,
  });

  if (typeof rawUrl !== 'string' || !rawUrl || rawUrl.length > MAX_URL_CHARS) {
    return deny([
      'invalid-url',
      'URL must be a non-empty string within 4096 chars.',
    ]);
  }
  // oxlint-disable-next-line no-control-regex -- A URL parser drops these characters without a word.
  if (/[\u0000-\u0020\u007F]/.test(rawUrl)) {
    return deny([
      'invalid-url',
      'URL contains control characters or whitespace.',
    ]);
  }
  if (hasMalformedPercent(rawUrl)) {
    return deny([
      'invalid-url',
      'URL contains a percent sign that encodes nothing.',
    ]);
  }
  const { fault, url } = readAgentUrl(rawUrl);

  if (fault || !url) {
    const [code, reason] = FAULTS[fault ?? 'invalid'];

    return deny([code, reason(url)]);
  }
  const { hostname } = url;
  const denial = org.denyHostnames?.some((host) => isInDomain(hostname, host))
    ? ([
        'domain-denied',
        'Hostname is explicitly denied by deployment policy.',
      ] as const)
    : denyByPolicy(url);

  return denial
    ? deny(denial)
    : { canonicalUrl: url.toString(), hostname, ok: true };
}

/** Checks the address of a page that a run wants to read. */
export const evaluateFetchUrl = (
  rawUrl: string,
  org: OrgDeepResearchManagedPolicy,
  workspace?: ResearchWorkspacePolicy
): ResearchUrlDecision =>
  evaluateUrl(rawUrl, org, (url) => denyFetch(url, org, workspace));

/** Checks the address at which a run calls a provider. */
export const evaluateProviderUrl = (
  rawUrl: string,
  org: OrgDeepResearchManagedPolicy,
  provider: ResearchProviderKind,
  workspace?: ResearchWorkspacePolicy
): ResearchUrlDecision =>
  evaluateUrl(rawUrl, org, (url) =>
    denyProvider(url, org, provider, workspace)
  );
