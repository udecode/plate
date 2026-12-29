import { sanitizeUntrustedContextText } from './context';

/** Egress allowlist and private-network blocking options governing outbound agent URLs. */
export type EgressUrlPolicyOptions = Readonly<{
  allowedEgressHosts?: readonly string[] | null;
  /** Conservative default is `true`: untrusted turn context requires explicit host allowlist. */
  hasUntrustedContext?: boolean;
  secretPatterns?: readonly RegExp[];
}>;

/** Reason code explaining why an outbound agent URL was blocked. */
export type EgressUrlDenialCode =
  | 'egress-host-not-allowlisted'
  | 'egress-invalid-url'
  | 'egress-private-host'
  | 'egress-scheme-not-https'
  | 'egress-secret-taint'
  | 'egress-userinfo-forbidden';

/** Normalized safe URL or fail-closed denial reason from egress evaluation. */
export type EgressUrlDecision =
  | Readonly<{
      host: string;
      ok: true;
      url: string;
    }>
  | Readonly<{
      code: EgressUrlDenialCode;
      detail: string;
      ok: false;
    }>;

const BUILTIN_SECRET_URL_PATTERNS: readonly RegExp[] = Object.freeze([
  /\bsk-(?:live|proj|test)?-?[A-Za-z0-9_-]{16,}/i,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:xox[baprs])-[A-Za-z0-9-]{10,}/,
  /-----BEGIN\s+[A-Z ]+PRIVATE\s+KEY-----/i,
  /\b(?:api[_-]?key|access[_-]?token|secret|password|bearer|token)=[^&#\s]{8,}/i,
]);

function isPrivateOrLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !lower ||
    // Fail closed on absolute FQDNs with trailing dots so `localhost.` or `*.internal.` cannot bypass suffix checks.
    lower.endsWith('.') ||
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === '0.0.0.0' ||
    // Reject all raw IPv6 literals (including loopback ::1, link-local fe80::/10, ULA fc00::/7, IPv4-mapped ::ffff:).
    lower.includes(':')
  ) {
    return true;
  }
  // Reject all raw IPv4 literals (private, loopback, link-local, metadata 169.254.169.254).
  if (/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(lower)) {
    return true;
  }

  return false;
}

function hostMatchesAllowlist(
  hostname: string,
  allowedHosts: readonly string[]
): boolean {
  const lower = hostname.toLowerCase();
  for (const entry of allowedHosts) {
    const normalized = entry.toLowerCase();
    if (normalized.startsWith('*.')) {
      const suffix = normalized.slice(1);
      if (lower.endsWith(suffix) && lower.length > suffix.length) {
        return true;
      }
    } else if (lower === normalized) {
      return true;
    }
  }

  return false;
}

/** Blocks non-HTTPS schemes, private IP literals, and non-allowlisted hosts on outbound URLs. */
export function evaluateUntrustedEgressUrl(
  rawUrl: string,
  options: EgressUrlPolicyOptions
): EgressUrlDecision {
  const sanitized = sanitizeUntrustedContextText(rawUrl, {
    mode: 'identifier',
  }).text.trim();

  // Unconditional secret-taint denial even if host is allowlisted.
  const decodedCandidates = [sanitized];
  try {
    decodedCandidates.push(decodeURIComponent(sanitized));
  } catch {
    // Ignore malformed percent-encoding during secondary taint check.
  }
  for (const candidate of decodedCandidates) {
    for (const pattern of BUILTIN_SECRET_URL_PATTERNS) {
      pattern.lastIndex = 0;
      if (pattern.test(candidate)) {
        return {
          code: 'egress-secret-taint',
          detail: 'Outbound URL contains secret or credential material.',
          ok: false,
        };
      }
    }
    if (options.secretPatterns) {
      for (const pattern of options.secretPatterns) {
        pattern.lastIndex = 0;
        if (pattern.test(candidate)) {
          return {
            code: 'egress-secret-taint',
            detail: 'Outbound URL matches a restricted secret pattern.',
            ok: false,
          };
        }
      }
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(sanitized);
  } catch {
    return {
      code: 'egress-invalid-url',
      detail: 'Outbound URL is malformed.',
      ok: false,
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      code: 'egress-scheme-not-https',
      detail: 'Only https: egress URLs are permitted.',
      ok: false,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      code: 'egress-userinfo-forbidden',
      detail: 'URLs with embedded userinfo are forbidden.',
      ok: false,
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || isPrivateOrLoopbackHostname(host)) {
    return {
      code: 'egress-private-host',
      detail: 'Private, loopback, and raw IP egress hosts are forbidden.',
      ok: false,
    };
  }

  const hasUntrustedContext = options.hasUntrustedContext !== false;
  if (hasUntrustedContext) {
    const allowedHosts = options.allowedEgressHosts ?? [];
    if (!hostMatchesAllowlist(host, allowedHosts)) {
      return {
        code: 'egress-host-not-allowlisted',
        detail: `Egress host "${host}" is not allowlisted for turns with untrusted context.`,
        ok: false,
      };
    }
  } else if (
    options.allowedEgressHosts !== undefined &&
    options.allowedEgressHosts !== null &&
    !hostMatchesAllowlist(host, options.allowedEgressHosts)
  ) {
    return {
      code: 'egress-host-not-allowlisted',
      detail: `Egress host "${host}" is not allowlisted by Managed Policy.`,
      ok: false,
    };
  }

  return Object.freeze({
    host,
    ok: true,
    url: parsed.toString(),
  });
}
