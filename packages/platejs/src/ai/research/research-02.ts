import { sha256HexSync } from '../../internal/edge-crypto';
import {
  canonicalizeDeepResearchJson,
  DEEP_RESEARCH_MAX_DECODE_ROUNDS,
  type DeepResearchManagedWorkspaceBridge,
  type OrgDeepResearchManagedPolicy,
  PINNED_PROVIDER_HOSTS,
  type ResearchPlan,
  type ResearchPlanStep,
  type ResearchProviderKind,
  type ResearchTaintState,
  type ResearchUrlDecision,
} from './research-01';

/** Patches a single research plan step immutably and increments its revision. */
export function updateResearchPlanStep(
  plan: ResearchPlan,
  stepId: string,
  patch: Partial<Omit<ResearchPlanStep, 'id'>>
): ResearchPlan {
  return {
    ...plan,
    revision: plan.revision + 1,
    steps: plan.steps.map((step) =>
      step.id === stepId ? { ...step, ...patch } : step
    ),
  };
}

/** Removes a step from a research plan immutably and increments its revision. */
export function removeResearchPlanStep(
  plan: ResearchPlan,
  stepId: string
): ResearchPlan {
  return {
    ...plan,
    revision: plan.revision + 1,
    steps: plan.steps.filter((step) => step.id !== stepId),
  };
}

/** Moves a research plan step to a new index and increments its revision. */
export function reorderResearchPlanStep(
  plan: ResearchPlan,
  fromIndex: number,
  toIndex: number
): ResearchPlan {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= plan.steps.length ||
    toIndex >= plan.steps.length ||
    fromIndex === toIndex
  ) {
    return plan;
  }
  const next = [...plan.steps];
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) return plan;
  next.splice(toIndex, 0, moved);
  return {
    ...plan,
    revision: plan.revision + 1,
    steps: next,
  };
}

/** Hashes a canonicalized research plan so workers verify approved plan immutability. */
export function computeResearchPlanDigestSha256(plan: ResearchPlan): string {
  return sha256HexSync(
    canonicalizeDeepResearchJson({
      effort: plan.effort,
      persistent: plan.persistent,
      planId: plan.planId,
      prompt: plan.prompt,
      sourcesScope: plan.sourcesScope,
      steps: plan.steps
        .filter((s) => s.enabled)
        .map((s) => ({
          id: s.id,
          kind: s.kind,
          provider: s.provider ?? null,
          query: s.query ?? null,
          targetUrl: s.targetUrl ?? null,
          title: s.title,
          workspaceDocId: s.workspaceDocId ?? null,
        })),
      title: plan.title,
    })
  );
}

function parseIpv4Part(part: string): number | null {
  if (!part || part.length > 16) return null;
  if (/^0x[0-9a-f]+$/i.test(part)) {
    const val = Number.parseInt(part.slice(2), 16);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  if (/^0[0-7]+$/.test(part)) {
    const val = Number.parseInt(part, 8);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  if (/^(?:0|[1-9][0-9]*)$/.test(part)) {
    const val = Number.parseInt(part, 10);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  return null;
}

/** Parses dotted-quad IPv4 literals into octets for SSRF blocking. */
export function parseIpv4AddressOctets(
  host: string
): readonly [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length === 0 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    const n = parseIpv4Part(part);
    if (n === null) return null;
    nums.push(n);
  }
  if (nums.length === 1) {
    const v = nums[0];
    if (v > 0xff_ff_ff_ff) return null;
    return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  }
  if (nums.length === 2) {
    const [a, b] = nums as [number, number];
    if (a > 255 || b > 0xff_ff_ff) return null;
    return [a, (b >>> 16) & 255, (b >>> 8) & 255, b & 255];
  }
  if (nums.length === 3) {
    const [a, b, c] = nums as [number, number, number];
    if (a > 255 || b > 255 || c > 0xff_ff) return null;
    return [a, b, (c >>> 8) & 255, c & 255];
  }
  const [a, b, c, d] = nums as [number, number, number, number];
  if (a > 255 || b > 255 || c > 255 || d > 255) return null;
  return [a, b, c, d];
}

function isPrivateIpv4Octets(
  octets: readonly [number, number, number, number]
): boolean {
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6Hextets(raw: string): readonly number[] | null {
  let body = raw.toLowerCase();
  if (body.startsWith('[') && body.endsWith(']')) {
    body = body.slice(1, -1);
  }
  const zoneIdx = body.indexOf('%');
  if (zoneIdx !== -1) body = body.slice(0, zoneIdx);
  if (!body || !body.includes(':')) return null;

  // Handle embedded IPv4 tail (e.g. ::ffff:127.0.0.1)
  const lastColon = body.lastIndexOf(':');
  const tail = body.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = parseIpv4AddressOctets(tail);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    body = `${body.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleParts = body.split('::');
  if (doubleParts.length > 2) return null;
  const left = doubleParts[0] ? doubleParts[0].split(':') : [];
  const right =
    doubleParts.length === 2 && doubleParts[1] ? doubleParts[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (doubleParts.length === 1 && missing !== 0) return null;
  if (doubleParts.length === 2 && missing < 1) return null;

  const groups = [
    ...left,
    ...Array.from(
      { length: doubleParts.length === 2 ? missing : 0 },
      () => '0'
    ),
    ...right,
  ];
  if (groups.length !== 8) return null;

  const hextets: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    hextets.push(Number.parseInt(g, 16));
  }
  return hextets;
}

/** Detects raw IPv4, IPv6, and integer IP literal hostnames blocked by research egress policy. */
export function isIpLiteralHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower.startsWith('[') || lower.includes(':')) {
    return expandIpv6Hextets(lower) !== null;
  }
  return parseIpv4AddressOctets(lower) !== null;
}

/** Identifies loopback, link-local, RFC 1918, cloud metadata, and ULA IP ranges. */
export function isPrivateOrBlockedIpAddress(ip: string): boolean {
  const trimmed = ip.trim().toLowerCase();
  const v4 = parseIpv4AddressOctets(trimmed);
  if (v4) return isPrivateIpv4Octets(v4);

  const v6 = expandIpv6Hextets(trimmed);
  // Fail closed on unparseable IP
  if (!v6) return true;

  // Unspecified ::
  const allZero = v6.every((x) => x === 0);
  if (allZero) return true;
  // Loopback ::1
  const isLoopback =
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0 &&
    v6[6] === 0 &&
    v6[7] === 1;
  if (isLoopback) return true;

  // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::/96 or 64:ff9b::/96 (NAT64)
  const isV4Mapped =
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    (v6[5] === 0xff_ff || v6[5] === 0);
  const isNat64 =
    v6[0] === 0x00_64 &&
    v6[1] === 0xff_9b &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0;
  if (isV4Mapped || isNat64) {
    const mapped: readonly [number, number, number, number] = [
      (v6[6] >>> 8) & 255,
      v6[6] & 255,
      (v6[7] >>> 8) & 255,
      v6[7] & 255,
    ];
    return isPrivateIpv4Octets(mapped);
  }

  // Unique local fc00::/7, link-local fe80::/10, site-local fec0::/10, multicast ff00::/8, doc 2001:db8::/32
  const first = v6[0];
  if ((first & 0xfe_00) === 0xfc_00) return true;
  if ((first & 0xff_c0) === 0xfe_80) return true;
  if ((first & 0xff_c0) === 0xfe_c0) return true;
  if ((first & 0xff_00) === 0xff_00) return true;
  if (first === 0x20_01 && v6[1] === 0x0d_b8) return true;
  return false;
}

function matchesDomainPattern(hostname: string, pattern: string): boolean {
  const normHost = hostname.toLowerCase();
  const normPattern = pattern.trim().toLowerCase();
  if (!normPattern || normPattern.endsWith('.')) return false;
  if (normPattern.startsWith('*.')) {
    const suffix = normPattern.slice(1);
    return normHost.endsWith(suffix) && normHost.length > suffix.length;
  }
  if (normPattern.startsWith('.')) {
    return (
      normHost.endsWith(normPattern) && normHost.length > normPattern.length
    );
  }
  return normHost === normPattern || normHost.endsWith(`.${normPattern}`);
}

function matchesExactOrWildcardManagedHost(
  hostname: string,
  pattern: string
): boolean {
  const normHost = hostname.toLowerCase();
  const normPattern = pattern.trim().toLowerCase();
  if (!normPattern || normPattern.endsWith('.')) return false;
  if (normPattern.startsWith('*.')) {
    const suffix = normPattern.slice(1);
    return normHost.endsWith(suffix) && normHost.length > suffix.length;
  }
  return normHost === normPattern;
}

function isBlockedPrivateHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.home.arpa') ||
    h === 'metadata' ||
    h === 'metadata.google.internal' ||
    h.startsWith('metadata.') ||
    h === 'instance-data' ||
    !h.includes('.')
  ) {
    return true;
  }
  return false;
}

/** Validates a target URL against HTTPS, SSRF, IP-literal, and organization domain allowlists. */
export function evaluateResearchUrlPolicy(
  rawUrl: string,
  orgPolicy: OrgDeepResearchManagedPolicy,
  options?: Readonly<{
    channel?: 'provider-call' | 'web-fetch';
    managedWorkspace?: DeepResearchManagedWorkspaceBridge;
    provider?: ResearchProviderKind;
  }>
): ResearchUrlDecision {
  if (
    typeof rawUrl !== 'string' ||
    rawUrl.length === 0 ||
    rawUrl.length > 4096
  ) {
    return {
      code: 'invalid-url',
      ok: false,
      reason: 'URL must be a non-empty string within 4096 chars.',
    };
  }
  for (let i = 0; i < rawUrl.length; i += 1) {
    const c = rawUrl.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f) {
      return {
        code: 'invalid-url',
        ok: false,
        reason: 'URL contains control characters or whitespace.',
      };
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      code: 'invalid-url',
      ok: false,
      reason: 'URL could not be parsed.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      code: 'non-https-blocked',
      ok: false,
      reason: `Research egress requires https: (blocked ${parsed.protocol}).`,
    };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return {
      code: 'userinfo-blocked',
      ok: false,
      reason: 'Credentials in URL userinfo are forbidden.',
    };
  }
  if (parsed.port !== '' && parsed.port !== '443') {
    return {
      code: 'port-not-allowed',
      ok: false,
      reason: `Non-standard HTTPS port "${parsed.port}" is forbidden.`,
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    return { code: 'invalid-url', ok: false, reason: 'URL hostname is empty.' };
  }
  if (hostname.endsWith('.')) {
    return {
      code: 'trailing-dot-blocked',
      ok: false,
      reason: 'Trailing-dot hostnames are forbidden.',
    };
  }
  if (isIpLiteralHost(hostname)) {
    return {
      code: 'ip-literal-blocked',
      ok: false,
      reason: 'Raw IP-literal hosts are forbidden for research egress.',
    };
  }
  if (isBlockedPrivateHostname(hostname)) {
    return {
      code: 'private-host-blocked',
      ok: false,
      reason:
        'Loopback, link-local, single-label, and internal hostnames are forbidden.',
    };
  }
  if (
    orgPolicy.denyHostnames?.some((denied) =>
      matchesDomainPattern(hostname, denied)
    )
  ) {
    return {
      code: 'domain-denied',
      ok: false,
      reason: 'Hostname is explicitly denied by deployment policy.',
    };
  }

  const channel = options?.channel ?? 'web-fetch';
  if (channel === 'provider-call') {
    const provider = options?.provider;
    if (!provider || !orgPolicy.allowedProviders.includes(provider)) {
      return {
        code: 'provider-not-allowed',
        ok: false,
        reason: `Research provider "${provider ?? 'unknown'}" is not allowed by org policy.`,
      };
    }
    if (provider === 'mcp-search') {
      const allowedEndpoints = orgPolicy.allowedMcpEndpoints ?? [];
      const originMatch = allowedEndpoints.some((ep) => {
        try {
          const epUrl = new URL(ep);
          return (
            epUrl.protocol === 'https:' &&
            epUrl.origin.toLowerCase() === parsed.origin.toLowerCase()
          );
        } catch {
          return false;
        }
      });
      if (!originMatch) {
        return {
          code: 'provider-host-mismatch',
          ok: false,
          reason:
            'MCP search endpoint origin is not in org allowedMcpEndpoints.',
        };
      }
      if (
        options?.managedWorkspace?.deniedMcpServers?.some((d) =>
          matchesExactOrWildcardManagedHost(hostname, d)
        )
      ) {
        return {
          code: 'managed-egress-denied',
          ok: false,
          reason: 'MCP search host is denied by managed workspace policy.',
        };
      }
    } else if (provider !== 'web-fetch') {
      const pinned =
        orgPolicy.pinnedProviderHosts?.[provider] ??
        PINNED_PROVIDER_HOSTS[provider];
      const matchesPinned = pinned.some((h) => h.toLowerCase() === hostname);
      if (!matchesPinned) {
        return {
          code: 'provider-host-mismatch',
          ok: false,
          reason: `Provider "${provider}" endpoint hostname does not match org-pinned host.`,
        };
      }
    }

    return {
      canonicalUrl: parsed.toString(),
      hostname,
      ok: true,
    };
  }

  // Web-fetch channel
  if (orgPolicy.deniedDomains.some((d) => matchesDomainPattern(hostname, d))) {
    return {
      code: 'domain-denied',
      ok: false,
      reason: 'Target domain is blocked by org deniedDomains policy.',
    };
  }

  if (
    orgPolicy.allowlistMode === 'strict' &&
    (orgPolicy.allowedDomains.length === 0 ||
      !orgPolicy.allowedDomains.some((d) => matchesDomainPattern(hostname, d)))
  ) {
    return {
      code: 'domain-not-allowlisted',
      ok: false,
      reason: 'Target domain is not in org allowedDomains policy.',
    };
  }

  if (
    options?.managedWorkspace?.allowedEgressHosts &&
    options.managedWorkspace.allowedEgressHosts.length > 0 &&
    !options.managedWorkspace.allowedEgressHosts.some((h) =>
      matchesExactOrWildcardManagedHost(hostname, h)
    )
  ) {
    return {
      code: 'managed-egress-denied',
      ok: false,
      reason: 'Target domain is outside managed workspace allowedEgressHosts.',
    };
  }

  return {
    canonicalUrl: parsed.toString(),
    hostname,
    ok: true,
  };
}

const BUILTIN_SECRET_RULES: ReadonlyArray<
  Readonly<{ name: string; pattern: RegExp }>
> = [
  {
    name: 'openai-key',
    pattern: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/,
  },
  {
    name: 'github-token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  },
  { name: 'github-pat', pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'slack-token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/ },
  { name: 'aws-access-key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  {
    name: 'app-secret-key',
    pattern: /\b[a-z]{2,12}_(?:live|test|sec|priv)_[A-Za-z0-9_-]{12,}\b/i,
  },
  { name: 'private-key-pem', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  {
    name: 'jwt-token',
    pattern:
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  },
  { name: 'ssn-pii', pattern: /\b(?!000|666|9\d\d)\d{3}-\d{2}-\d{4}\b/ },
  { name: 'bearer-secret', pattern: /\bbearer\s+[A-Za-z0-9._~+/=-]{16,}\b/i },
];

function tryDecodeBase64Token(token: string): string | null {
  if (token.length < 12 || token.length > 2048) return null;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(token)) return null;
  const standard = token.replace(/-/g, '+').replace(/_/g, '/');
  const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4);
  try {
    if (typeof atob !== 'function') return null;
    const bin = atob(padded);
    let printable = 0;
    for (let i = 0; i < bin.length; i += 1) {
      const c = bin.charCodeAt(i);
      if ((c >= 32 && c <= 126) || c === 9 || c === 10 || c === 13) {
        printable += 1;
      }
    }
    if (bin.length === 0 || printable / bin.length < 0.85) return null;
    return bin;
  } catch {
    return null;
  }
}

function tryDecodeHexToken(token: string): string | null {
  if (token.length < 16 || token.length > 2048 || token.length % 2 !== 0) {
    return null;
  }
  if (!/^[0-9a-fA-F]+$/.test(token)) return null;
  let out = '';
  let printable = 0;
  for (let i = 0; i < token.length; i += 2) {
    const byte = Number.parseInt(token.slice(i, i + 2), 16);
    if (
      (byte >= 32 && byte <= 126) ||
      byte === 9 ||
      byte === 10 ||
      byte === 13
    ) {
      printable += 1;
    }
    out += String.fromCharCode(byte);
  }
  if (out.length === 0 || printable / out.length < 0.85) return null;
  return out;
}

function stripSeparators(value: string): string {
  return value.replace(/[\s._-]+/g, '').toLowerCase();
}

/** Blocks outbound queries or URLs containing secrets or tainted tokens from confidential workspace reads. */
export function evaluateCamelAndSecretDlp(
  rawText: string,
  taintState: ResearchTaintState,
  fieldName: string
):
  | Readonly<{ ok: true }>
  | Readonly<{
      code: 'camel-secret-exfiltration' | 'egress-over-encoded';
      field: string;
      ok: false;
      rule: string;
    }> {
  const candidates: string[] = [rawText];
  let current = rawText;

  for (let round = 0; round < DEEP_RESEARCH_MAX_DECODE_ROUNDS; round += 1) {
    const plusNormalized = current.replace(/\+/g, ' ');
    if (plusNormalized !== current) candidates.push(plusNormalized);
    let decoded = plusNormalized;
    try {
      decoded = decodeURIComponent(plusNormalized);
    } catch {
      // Partial malformed percent-encoding still gets checked raw
      break;
    }
    if (decoded === current || decoded === plusNormalized) break;
    candidates.push(decoded);
    current = decoded;
  }

  // Fail closed if percent-encoding persists after max decode rounds
  if (/%[0-9A-Fa-f]{2}/.test(current)) {
    try {
      const fourth = decodeURIComponent(current);
      if (fourth !== current) {
        return {
          code: 'egress-over-encoded',
          field: fieldName,
          ok: false,
          rule: 'percent-encoding-depth-exceeded',
        };
      }
    } catch {
      // Malformed %xx literal is not another encoding layer
    }
  }

  // Expand base64/base64url and hex segments from decoded candidates
  const expanded: string[] = [];
  for (const cand of candidates) {
    expanded.push(cand);
    const segments = cand.split(/[^A-Za-z0-9+/_=-]+/);
    for (const seg of segments) {
      if (seg.length < 12) continue;
      const b64 = tryDecodeBase64Token(seg);
      if (b64) expanded.push(b64);
      const hex = tryDecodeHexToken(seg);
      if (hex) expanded.push(hex);
    }
  }

  const normalizedTaintedTokens = taintState.taintedTokens
    .map((t) => t.trim())
    .filter((t) => t.length >= 6);

  for (const text of expanded) {
    for (const rule of BUILTIN_SECRET_RULES) {
      if (rule.pattern.test(text)) {
        return {
          code: 'camel-secret-exfiltration',
          field: fieldName,
          ok: false,
          rule: rule.name,
        };
      }
    }
    const lowerText = text.toLowerCase();
    const compactText = stripSeparators(text);
    for (const token of normalizedTaintedTokens) {
      const lowerTok = token.toLowerCase();
      if (lowerText.includes(lowerTok)) {
        return {
          code: 'camel-secret-exfiltration',
          field: fieldName,
          ok: false,
          rule: 'workspace-taint-token',
        };
      }
      const compactTok = stripSeparators(token);
      if (compactTok.length >= 8 && compactText.includes(compactTok)) {
        return {
          code: 'camel-secret-exfiltration',
          field: fieldName,
          ok: false,
          rule: 'workspace-taint-token-obfuscated',
        };
      }
    }
  }

  return { ok: true };
}
