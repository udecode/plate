import type { ParsedSmartChipUrl, SmartChipEntityKind } from './chip';

export function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const GITHUB_SEGMENT_RE = /^[A-Za-z0-9_.-]{1,100}$/;

const GITHUB_NUMBER_RE = /^[1-9]\d{0,9}$/;

const LINEAR_WORKSPACE_RE = /^[a-z0-9][a-z0-9-]{0,62}$/i;

const LINEAR_ISSUE_KEY_RE = /^[A-Z][A-Z0-9]{0,9}-[1-9]\d{0,7}$/i;

const HUBSPOT_REGIONAL_HOST_RE = /^app-[a-z0-9-]{1,12}\.hubspot\.com$/i;

const HUBSPOT_PORTAL_RE = /^[1-9]\d{0,15}$/;

const HUBSPOT_RECORD_RE = /^[1-9]\d{0,18}$/;

const SALESFORCE_ORG_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const SALESFORCE_RECORD_ID_RE = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * Strictly validates a Salesforce My Domain hostname (`<org>.my.salesforce.com`
 * or `<org>.<sandbox|develop>.my.salesforce.com`). Rejects bare
 * `my.salesforce.com`, wildcards, punycode labels, IP literals, ports, and
 * arbitrary suffixes.
 */
export function isValidSalesforceMyDomainHost(hostname: string): boolean {
  if (typeof hostname !== 'string') return false;
  const host = hostname.trim().toLowerCase();
  if (
    !host ||
    host.length > 253 ||
    hasControlChar(host) ||
    !host.endsWith('.my.salesforce.com')
  ) {
    return false;
  }

  const prefix = host.slice(0, -'.my.salesforce.com'.length);
  if (!prefix) return false;
  const labels = prefix.split('.');
  if (labels.length === 1) {
    const org = labels[0] ?? '';
    return !org.startsWith('xn--') && SALESFORCE_ORG_LABEL_RE.test(org);
  }
  if (labels.length === 2) {
    const [org = '', env = ''] = labels;
    return (
      !org.startsWith('xn--') &&
      SALESFORCE_ORG_LABEL_RE.test(org) &&
      (env === 'sandbox' || env === 'develop')
    );
  }
  return false;
}

function normalizeSalesforceHost(hostname: string): string | null {
  const host = hostname.trim().toLowerCase();
  if (isValidSalesforceMyDomainHost(host)) {
    return host;
  }
  if (host.endsWith('.lightning.force.com')) {
    const prefix = host.slice(0, -'.lightning.force.com'.length);
    const candidate = `${prefix}.my.salesforce.com`;
    if (isValidSalesforceMyDomainHost(candidate)) {
      return candidate;
    }
  }
  return null;
}

function parseSalesforceObjectType(rawType: string): Readonly<{
  canonicalObject: 'Account' | 'Case' | 'Contact' | 'Opportunity';
  kind:
    | 'salesforce-account'
    | 'salesforce-case'
    | 'salesforce-contact'
    | 'salesforce-opportunity';
  labelNoun: string;
  resourceSegment: 'account' | 'case' | 'contact' | 'opportunity';
}> | null {
  switch (rawType.toLowerCase()) {
    case 'opportunity': {
      return {
        canonicalObject: 'Opportunity',
        kind: 'salesforce-opportunity',
        labelNoun: 'Opportunity',
        resourceSegment: 'opportunity',
      };
    }
    case 'account': {
      return {
        canonicalObject: 'Account',
        kind: 'salesforce-account',
        labelNoun: 'Account',
        resourceSegment: 'account',
      };
    }
    case 'contact': {
      return {
        canonicalObject: 'Contact',
        kind: 'salesforce-contact',
        labelNoun: 'Contact',
        resourceSegment: 'contact',
      };
    }
    case 'case': {
      return {
        canonicalObject: 'Case',
        kind: 'salesforce-case',
        labelNoun: 'Case',
        resourceSegment: 'case',
      };
    }
    default: {
      return null;
    }
  }
}

export const MAX_URL_LENGTH = 2048;

function isSafeGitHubSegment(segment: string): boolean {
  return GITHUB_SEGMENT_RE.test(segment) && segment !== '.' && segment !== '..';
}

function parseHubSpotObjectType(rawType: string): Readonly<{
  kind: 'hubspot-company' | 'hubspot-deal' | 'hubspot-ticket';
  labelNoun: string;
  objectTypeId: '0-2' | '0-3' | '0-5';
  resourceSegment: 'company' | 'deal' | 'ticket';
}> | null {
  switch (rawType.toLowerCase()) {
    case '0-3':
    case 'deal':
    case 'deals': {
      return {
        kind: 'hubspot-deal',
        labelNoun: 'Deal',
        objectTypeId: '0-3',
        resourceSegment: 'deal',
      };
    }
    case '0-2':
    case 'company':
    case 'companies': {
      return {
        kind: 'hubspot-company',
        labelNoun: 'Company',
        objectTypeId: '0-2',
        resourceSegment: 'company',
      };
    }
    case '0-5':
    case 'ticket':
    case 'tickets': {
      return {
        kind: 'hubspot-ticket',
        labelNoun: 'Ticket',
        objectTypeId: '0-5',
        resourceSegment: 'ticket',
      };
    }
    default: {
      return null;
    }
  }
}

/**
 * Parses and canonicalizes a supported GitHub PR/issue, Linear issue, or
 * HubSpot deal/company/ticket HTTPS URL. Strips query parameters and fragments
 * so callers never persist untrusted query or fragment text in document JSON.
 */
export function parseSmartChipUrl(rawUrl: string): ParsedSmartChipUrl | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_URL_LENGTH ||
    hasControlChar(trimmed) ||
    trimmed.includes('\\')
  ) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== ''
  ) {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split('/').filter(Boolean);

  if (host === 'github.com') {
    if (segments.length < 4 || segments.length > 5) return null;
    const [owner = '', repo = '', kindSegment = '', num = '', extra] = segments;
    if (!isSafeGitHubSegment(owner) || !isSafeGitHubSegment(repo)) return null;
    if (kindSegment !== 'pull' && kindSegment !== 'issues') return null;
    if (!GITHUB_NUMBER_RE.test(num)) return null;
    if (
      extra !== undefined &&
      extra !== 'files' &&
      extra !== 'commits' &&
      extra !== 'checks'
    ) {
      return null;
    }

    const kind: SmartChipEntityKind =
      kindSegment === 'pull' ? 'github-pr' : 'github-issue';
    const resourceKind = kind === 'github-pr' ? 'pr' : 'issue';
    return {
      canonicalUrl: `https://github.com/${owner}/${repo}/${kindSegment}/${num}`,
      fallbackLabel: `${owner}/${repo}#${num}`,
      kind,
      provider: 'github',
      resourceId: `github:${owner.toLowerCase()}/${repo.toLowerCase()}:${resourceKind}:${num}`,
      workspace: owner.toLowerCase(),
    };
  }

  if (host === 'linear.app') {
    if (segments.length < 3 || segments.length > 4) return null;
    const [workspace = '', kindSegment = '', issueKey = ''] = segments;
    if (kindSegment !== 'issue') return null;
    if (!LINEAR_WORKSPACE_RE.test(workspace)) return null;
    if (!LINEAR_ISSUE_KEY_RE.test(issueKey)) return null;

    const normalizedWorkspace = workspace.toLowerCase();
    const normalizedKey = issueKey.toUpperCase();
    return {
      canonicalUrl: `https://linear.app/${normalizedWorkspace}/issue/${normalizedKey}`,
      fallbackLabel: normalizedKey,
      kind: 'linear-issue',
      provider: 'linear',
      resourceId: `linear:${normalizedWorkspace}:${normalizedKey}`,
      workspace: normalizedWorkspace,
    };
  }

  if (host === 'app.hubspot.com' || HUBSPOT_REGIONAL_HOST_RE.test(host)) {
    if (segments[0] !== 'contacts') return null;
    const portalId = segments[1] ?? '';
    if (!HUBSPOT_PORTAL_RE.test(portalId)) return null;

    let rawObjectType = '';
    let recordId = '';

    if (segments.length === 5 && segments[2] === 'record') {
      rawObjectType = segments[3] ?? '';
      recordId = segments[4] ?? '';
    } else if (segments.length === 4) {
      rawObjectType = segments[2] ?? '';
      recordId = segments[3] ?? '';
    } else {
      return null;
    }

    if (!HUBSPOT_RECORD_RE.test(recordId)) return null;
    const mapped = parseHubSpotObjectType(rawObjectType);
    if (!mapped) return null;

    return {
      canonicalUrl: `https://${host}/contacts/${portalId}/record/${mapped.objectTypeId}/${recordId}`,
      fallbackLabel: `HubSpot ${mapped.labelNoun} #${recordId}`,
      kind: mapped.kind,
      provider: 'hubspot',
      resourceId: `hubspot:${portalId}:${mapped.resourceSegment}:${recordId}`,
      workspace: portalId,
    };
  }

  const sfHost = normalizeSalesforceHost(host);
  if (sfHost) {
    if (
      (segments.length === 4 || segments.length === 5) &&
      segments[0] === 'lightning' &&
      segments[1] === 'r' &&
      (segments.length === 4 || segments[4] === 'view')
    ) {
      const mapped = parseSalesforceObjectType(segments[2] ?? '');
      const recordId = segments[3] ?? '';
      if (!mapped || !SALESFORCE_RECORD_ID_RE.test(recordId)) {
        return null;
      }

      return {
        canonicalUrl: `https://${sfHost}/lightning/r/${mapped.canonicalObject}/${recordId}/view`,
        fallbackLabel: `Salesforce ${mapped.labelNoun} #${recordId}`,
        kind: mapped.kind,
        provider: 'salesforce',
        resourceId: `salesforce:${sfHost}:${mapped.resourceSegment}:${recordId}`,
        workspace: sfHost,
      };
    }
    return null;
  }

  return null;
}

/**
 * Returns true only when `rawUrl` is already in exact canonical smart-chip form
 * (lowercase host, no query string, no fragment, no leading/trailing spaces).
 */
export function isCanonicalSmartChipUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  const parsed = parseSmartChipUrl(rawUrl);
  return parsed !== null && parsed.canonicalUrl === rawUrl;
}
