import {
  HTTP_ONLY_CSP_DIRECTIVES,
  hasControlChar,
  type ParsedMcpUiUri,
  type McpUiResourceCsp,
  type McpUiOrgCspPolicy,
  type CompiledMcpUiCsp,
  type OpenLinkPolicy,
  type OpenLinkValidationResult,
} from './sandbox';

const FORBIDDEN_CSP_PUNCT_RE = /[;,"'`<>\\]/u;

const LDH_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

const FORBIDDEN_HOSTNAMES = new Set([
  'instance-data',
  'ip6-localhost',
  'ip6-loopback',
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.goog',
  'metadata.google.internal',
]);

type ParsedCspOrigin = Readonly<{
  host: string;
  port: string;
  scheme: 'https:' | 'wss:';
  token: string;
  wildcard: boolean;
}>;

function normalizeHostname(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.$/u, '');
}

function isValidHostnameLabels(
  hostname: string,
  requireMultiLabel: boolean
): boolean {
  if (!hostname || hostname.length > 253 || hostname.includes('..')) {
    return false;
  }
  const labels = hostname.split('.');
  if (requireMultiLabel && labels.length < 2) {
    return false;
  }

  return labels.every((label) => LDH_LABEL_RE.test(label));
}

function originMatchesBlockEntry(
  candidate: ParsedCspOrigin,
  blockEntry: ParsedCspOrigin | Readonly<{ host: string; wildcard: boolean }>
): boolean {
  if ('scheme' in blockEntry) {
    if (blockEntry.scheme !== candidate.scheme) return false;
    if (blockEntry.port !== candidate.port) return false;
  }

  // Exact match
  if (candidate.host === blockEntry.host) {
    return true;
  }
  // Blocklist wildcard or apex covers subdomain candidate
  if (candidate.host.endsWith(`.${blockEntry.host}`)) {
    return true;
  }
  // Critical overlap: candidate wildcard (*.example.com) covers any blocked
  // subdomain (evil.example.com) -> must deny the wildcard completely because
  // CSP has no exclusion syntax.
  if (candidate.wildcard && blockEntry.host.endsWith(`.${candidate.host}`)) {
    return true;
  }

  return false;
}

function intersectWithAllowlist(
  candidate: ParsedCspOrigin,
  allowlist: ReadonlyArray<
    ParsedCspOrigin | Readonly<{ host: string; wildcard: boolean }>
  >
): readonly ParsedCspOrigin[] {
  const matched: ParsedCspOrigin[] = [];

  for (const allow of allowlist) {
    if ('scheme' in allow) {
      if (allow.scheme !== candidate.scheme) continue;
      if (allow.port !== candidate.port) continue;
    }

    if (!candidate.wildcard) {
      // Exact candidate permitted by exact match or wildcard subdomain allowlist
      if (
        (!allow.wildcard && candidate.host === allow.host) ||
        (allow.wildcard && candidate.host.endsWith(`.${allow.host}`))
      ) {
        matched.push(candidate);
        break;
      }
    } else if (allow.wildcard) {
      // Both wildcards: keep the narrower wildcard
      if (
        candidate.host === allow.host ||
        candidate.host.endsWith(`.${allow.host}`)
      ) {
        matched.push(candidate);
        break;
      }
      if (allow.host.endsWith(`.${candidate.host}`)) {
        const narrowedToken = `${candidate.scheme}//*.${allow.host}${candidate.port ? `:${candidate.port}` : ''}`;
        matched.push({
          host: allow.host,
          port: candidate.port,
          scheme: candidate.scheme,
          token: narrowedToken,
          wildcard: true,
        });
      }
    } else if (allow.host.endsWith(`.${candidate.host}`)) {
      // Candidate is wildcard (*.example.com) and org only allows exact
      // subdomain (cdn.example.com): narrow strictly to cdn.example.com.
      const narrowedToken = `${candidate.scheme}//${allow.host}${candidate.port ? `:${candidate.port}` : ''}`;
      matched.push({
        host: allow.host,
        port: candidate.port,
        scheme: candidate.scheme,
        token: narrowedToken,
        wildcard: false,
      });
    }
  }

  return matched;
}

function serializeDirectives(
  directives: Readonly<Record<string, readonly string[]>>,
  excludeHttpOnly: boolean
): string {
  const parts: string[] = [];

  for (const [name, values] of Object.entries(directives)) {
    if (excludeHttpOnly && HTTP_ONLY_CSP_DIRECTIVES.has(name)) {
      continue;
    }
    if (values.length === 0) continue;
    parts.push(`${name} ${values.join(' ')}`);
  }

  return parts.join('; ');
}

function parseFrameAncestorOrigin(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    hasControlChar(trimmed, true) ||
    FORBIDDEN_CSP_PUNCT_RE.test(trimmed)
  ) {
    return null;
  }
  if (trimmed === "'none'" || trimmed === "'self'") return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (parsed.username || parsed.password) return null;
    if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
    if (parsed.search || parsed.hash) return null;

    return parsed.origin;
  } catch {
    return null;
  }
}

/** Parses and validates a `ui://` resource URI while rejecting traversal and non-UI schemes. */
export function parseMcpUiUri(uri: string): ParsedMcpUiUri | null {
  if (typeof uri !== 'string') return null;
  const trimmed = uri.trim();
  if (!trimmed || hasControlChar(trimmed)) return null;
  if (!trimmed.toLowerCase().startsWith('ui://')) return null;

  const remainder = trimmed.slice(5);
  if (!remainder || remainder.includes('@') || remainder.includes('\\')) {
    return null;
  }
  const slashIdx = remainder.indexOf('/');
  const rawHost = slashIdx === -1 ? remainder : remainder.slice(0, slashIdx);
  const rawPath = slashIdx === -1 ? '/' : remainder.slice(slashIdx);

  if (rawPath.includes('?') || rawPath.includes('#')) {
    return null;
  }

  const host = normalizeHostname(rawHost);
  if (!host || !isValidHostnameLabels(host, false)) {
    return null;
  }

  const segments = rawPath.split('/');
  for (const seg of segments) {
    if (seg === '..' || seg === '.') {
      return null;
    }
    if (/%2e|%2f|%5c|%00/iu.test(seg)) {
      return null;
    }
  }

  return {
    host,
    normalized: `ui://${host}${rawPath}`,
    path: rawPath,
  };
}

/** Parses dotted-quad IPv4 host strings into octets for private-network SSRF checks. */
export function parseIpv4Octets(
  host: string
): [number, number, number, number] | null {
  const cleaned = host.trim().toLowerCase();
  if (!cleaned) return null;

  if (/^(0x[0-9a-f]+|0[0-7]+|\d+)$/iu.test(cleaned)) {
    const value = cleaned.startsWith('0x')
      ? Number.parseInt(cleaned.slice(2), 16)
      : cleaned.startsWith('0') && cleaned.length > 1
        ? Number.parseInt(cleaned, 8)
        : Number.parseInt(cleaned, 10);

    if (!Number.isFinite(value) || value < 0 || value > 0xff_ff_ff_ff) {
      return null;
    }

    return [
      (value >>> 24) & 0xff,
      (value >>> 16) & 0xff,
      (value >>> 8) & 0xff,
      value & 0xff,
    ];
  }

  const parts = cleaned.split('.');
  if (parts.length < 2 || parts.length > 4) return null;
  if (!parts.every((p) => /^(0x[0-9a-f]+|0[0-7]+|\d+)$/iu.test(p))) return null;

  const nums = parts.map((p) =>
    p.startsWith('0x')
      ? Number.parseInt(p.slice(2), 16)
      : p.startsWith('0') && p.length > 1
        ? Number.parseInt(p, 8)
        : Number.parseInt(p, 10)
  );

  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;

  const [n0 = 0, n1 = 0, n2 = 0, n3 = 0] = nums;

  if (nums.length === 4) {
    if (nums.some((n) => n > 255)) return null;

    return [n0, n1, n2, n3];
  }
  if (nums.length === 3) {
    if (n0 > 255 || n1 > 255 || n2 > 0xff_ff) return null;

    return [n0, n1, (n2 >>> 8) & 0xff, n2 & 0xff];
  }
  if (n0 > 255 || n1 > 0xff_ff_ff) return null;

  return [n0, (n1 >>> 16) & 0xff, (n1 >>> 8) & 0xff, n1 & 0xff];
}

function parseCspSourceToken(
  raw: string,
  allowWss: boolean
): ParsedCspOrigin | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    hasControlChar(trimmed, true) ||
    FORBIDDEN_CSP_PUNCT_RE.test(trimmed)
  ) {
    return null;
  }

  let scheme: 'https:' | 'wss:';
  let rest: string;
  if (trimmed.toLowerCase().startsWith('https://')) {
    scheme = 'https:';
    rest = trimmed.slice(8);
  } else if (allowWss && trimmed.toLowerCase().startsWith('wss://')) {
    scheme = 'wss:';
    rest = trimmed.slice(6);
  } else {
    return null;
  }

  if (!rest || rest.includes('/') || rest.includes('?') || rest.includes('#')) {
    return null;
  }
  if (rest.includes('@')) {
    return null;
  }

  let wildcard = false;
  let hostPort = rest;
  if (hostPort.startsWith('*.')) {
    wildcard = true;
    hostPort = hostPort.slice(2);
  }
  if (hostPort.includes('*')) {
    return null;
  }

  let rawHost = hostPort;
  let port = '';
  const colonIdx = hostPort.lastIndexOf(':');
  if (colonIdx !== -1) {
    if (hostPort.indexOf(':') !== colonIdx) {
      return null;
    }
    rawHost = hostPort.slice(0, colonIdx);
    port = hostPort.slice(colonIdx + 1);
    if (!/^\d{1,5}$/u.test(port)) {
      return null;
    }
    const portNum = Number.parseInt(port, 10);
    if (portNum < 1 || portNum > 65_535) {
      return null;
    }
    if (port === '443') {
      port = '';
    }
  }

  let canonicalHost: string;
  try {
    const parsed = new URL(`https://${rawHost}`);
    if (parsed.username || parsed.password || parsed.port) {
      return null;
    }
    canonicalHost = normalizeHostname(parsed.hostname);
  } catch {
    return null;
  }

  if (canonicalHost.startsWith('[') || canonicalHost.includes(':')) {
    return null;
  }
  // Wildcards require at least two non-wildcard labels (reject *.com / *.tld).
  if (!isValidHostnameLabels(canonicalHost, true)) {
    return null;
  }
  if (parseIpv4Octets(canonicalHost) !== null) {
    return null;
  }

  const hostPart = wildcard ? `*.${canonicalHost}` : canonicalHost;
  const token = `${scheme}//${hostPart}${port ? `:${port}` : ''}`;

  return {
    host: canonicalHost,
    port,
    scheme,
    token,
    wildcard,
  };
}

function parseOrgPattern(
  raw: string,
  allowWss: boolean
): ParsedCspOrigin | Readonly<{ host: string; wildcard: boolean }> | null {
  const full = parseCspSourceToken(raw, allowWss);
  if (full) return full;

  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (
    !trimmed ||
    hasControlChar(trimmed, true) ||
    FORBIDDEN_CSP_PUNCT_RE.test(trimmed)
  ) {
    return null;
  }
  if (
    trimmed.includes('://') ||
    trimmed.includes('/') ||
    trimmed.includes(':')
  ) {
    return null;
  }

  let wildcard = false;
  let hostCandidate = trimmed;
  if (hostCandidate.startsWith('*.')) {
    wildcard = true;
    hostCandidate = hostCandidate.slice(2);
  }
  if (hostCandidate.includes('*')) return null;

  let canonicalHost: string;
  try {
    canonicalHost = normalizeHostname(
      new URL(`https://${hostCandidate}`).hostname
    );
  } catch {
    return null;
  }
  if (!isValidHostnameLabels(canonicalHost, true)) {
    return null;
  }

  return { host: canonicalHost, wildcard };
}

function filterDirectiveDomains(
  declared: readonly string[] | undefined,
  allowWss: boolean,
  orgAllowlistRaw: readonly string[] | undefined,
  orgBlockedRaw: readonly string[] | undefined,
  deniedOut: string[]
): readonly string[] {
  if (!declared || declared.length === 0) {
    return [];
  }

  const parsedBlocked = (orgBlockedRaw ?? [])
    .map((item) => parseOrgPattern(item, allowWss))
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const hasAllowlist = orgAllowlistRaw !== undefined;
  const parsedAllowlist = (orgAllowlistRaw ?? [])
    .map((item) => parseOrgPattern(item, allowWss))
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const result = new Set<string>();

  for (const raw of declared) {
    const parsed = parseCspSourceToken(raw, allowWss);
    if (!parsed) {
      deniedOut.push(String(raw));
      continue;
    }

    if (
      parsedBlocked.some((blocked) => originMatchesBlockEntry(parsed, blocked))
    ) {
      deniedOut.push(parsed.token);
      continue;
    }

    if (hasAllowlist) {
      const intersected = intersectWithAllowlist(
        parsed,
        parsedAllowlist
      ).filter(
        (entry) =>
          !parsedBlocked.some((blocked) =>
            originMatchesBlockEntry(entry, blocked)
          )
      );
      if (intersected.length === 0) {
        deniedOut.push(parsed.token);
        continue;
      }
      for (const entry of intersected) {
        result.add(entry.token);
      }
    } else {
      result.add(parsed.token);
    }
  }

  return [...result].sort();
}

/** Intersects declared MCP App CSP domains with org ceilings and emits a strict CSP header. */
export function compileMcpUiCsp(
  declared?: McpUiResourceCsp,
  options?: Readonly<{
    frameAncestors?: readonly string[];
    includeSelfInScriptStyle?: boolean;
    orgPolicy?: McpUiOrgCspPolicy;
  }>
): CompiledMcpUiCsp {
  const deniedDomains: string[] = [];
  const org = options?.orgPolicy;
  const includeSelf = options?.includeSelfInScriptStyle ?? true;

  const connectDomains = filterDirectiveDomains(
    declared?.connectDomains,
    true,
    org?.allowedConnectDomains,
    org?.blockedDomains,
    deniedDomains
  );
  const resourceDomains = filterDirectiveDomains(
    declared?.resourceDomains,
    false,
    org?.allowedResourceDomains,
    org?.blockedDomains,
    deniedDomains
  );
  const frameDomains = filterDirectiveDomains(
    declared?.frameDomains,
    false,
    org?.allowedFrameDomains,
    org?.blockedDomains,
    deniedDomains
  );
  const baseUriDomains = filterDirectiveDomains(
    declared?.baseUriDomains,
    false,
    org?.allowedBaseUriDomains,
    org?.blockedDomains,
    deniedDomains
  );

  const validFrameAncestors = (options?.frameAncestors ?? [])
    .map((origin) => parseFrameAncestorOrigin(origin))
    .filter((origin): origin is string => origin !== null);

  const blocked =
    org?.failClosedOnDeniedDomain === true && deniedDomains.length > 0;

  if (blocked) {
    const lockdownDirectives: Record<string, readonly string[]> = {
      'base-uri': ["'none'"],
      'connect-src': ["'none'"],
      'default-src': ["'none'"],
      'form-action': ["'none'"],
      'frame-src': ["'none'"],
      'object-src': ["'none'"],
      ...(validFrameAncestors.length > 0
        ? { 'frame-ancestors': [...new Set(validFrameAncestors)].sort() }
        : {}),
    };

    return {
      blocked: true,
      deniedDomains,
      directives: lockdownDirectives,
      effectiveCsp: {},
      headerValue: serializeDirectives(lockdownDirectives, false),
      metaValue: serializeDirectives(lockdownDirectives, true),
    };
  }

  const baseTokens = includeSelf
    ? ["'self'", "'unsafe-inline'"]
    : ["'unsafe-inline'"];
  const mediaTokens = includeSelf ? ["'self'", 'data:'] : ['data:'];

  const directives: Record<string, readonly string[]> = {
    'default-src': ["'none'"],
    'script-src': [...baseTokens, ...resourceDomains],
    'style-src': [...baseTokens, ...resourceDomains],
    'img-src': [...mediaTokens, ...resourceDomains],
    'media-src': [...mediaTokens, ...resourceDomains],
    'font-src': [...mediaTokens, ...resourceDomains],
    'connect-src': connectDomains.length > 0 ? connectDomains : ["'none'"],
    'frame-src': frameDomains.length > 0 ? frameDomains : ["'none'"],
    'base-uri': baseUriDomains.length > 0 ? baseUriDomains : ["'none'"],
    'object-src': ["'none'"],
    'form-action': ["'none'"],
    ...(validFrameAncestors.length > 0
      ? { 'frame-ancestors': [...new Set(validFrameAncestors)].sort() }
      : {}),
  };

  const effectiveCsp: McpUiResourceCsp = {
    ...(baseUriDomains.length > 0 ? { baseUriDomains } : {}),
    ...(connectDomains.length > 0 ? { connectDomains } : {}),
    ...(frameDomains.length > 0 ? { frameDomains } : {}),
    ...(resourceDomains.length > 0 ? { resourceDomains } : {}),
  };

  return {
    blocked: false,
    deniedDomains,
    directives,
    effectiveCsp,
    headerValue: serializeDirectives(directives, false),
    metaValue: serializeDirectives(directives, true),
  };
}

function isBlockedIpv4(
  octets: readonly [number, number, number, number]
): boolean {
  const [a, b, c] = octets;

  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;

  return false;
}

function parseIpv6Hextets(raw: string): number[] | null {
  const bare = raw.split('%')[0] ?? '';
  if (!bare || !bare.includes(':')) return null;

  let expanded = bare;
  const lastColon = bare.lastIndexOf(':');
  const tail = bare.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4Octets(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    expanded = `${bare.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parts = expanded.split('::');
  if (parts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const groups = side.split(':');
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/iu.test(g)) return null;
      out.push(Number.parseInt(g, 16));
    }

    return out;
  };

  const left = parseSide(parts[0] ?? '');
  if (!left) return null;
  if (parts.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseSide(parts[1] ?? '');
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6Hextets(h: readonly number[]): boolean {
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const allZeroPrefix =
    h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0;

  if (allZeroPrefix) return true;
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0xff_ff
  ) {
    return isBlockedIpv4([
      (h6 >>> 8) & 0xff,
      h6 & 0xff,
      (h7 >>> 8) & 0xff,
      h7 & 0xff,
    ]);
  }
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0xff_ff &&
    h5 === 0
  ) {
    return isBlockedIpv4([
      (h6 >>> 8) & 0xff,
      h6 & 0xff,
      (h7 >>> 8) & 0xff,
      h7 & 0xff,
    ]);
  }
  if (h0 === 0x00_64 && h1 === 0xff_9b && (h2 === 0 || h2 === 1)) return true;
  if (h0 === 0x01_00 && h1 === 0 && h2 === 0 && h3 === 0) return true;
  if (
    h0 === 0x20_01 &&
    (h1 === 0 ||
      (h1 === 0x00_02 && h2 === 0) ||
      (h1 & 0xff_f0) === 0x00_10 ||
      h1 === 0x0d_b8)
  ) {
    return true;
  }
  if (h0 === 0x20_02) {
    return isBlockedIpv4([
      (h1 >>> 8) & 0xff,
      h1 & 0xff,
      (h2 >>> 8) & 0xff,
      h2 & 0xff,
    ]);
  }
  if ((h0 & 0xfe_00) === 0xfc_00) return true;
  if ((h0 & 0xff_c0) === 0xfe_80) return true;
  if ((h0 & 0xff_c0) === 0xfe_c0) return true;
  if ((h0 & 0xff_00) === 0xff_00) return true;

  return false;
}

function hostnameMatchesDomainEntry(hostname: string, entry: string): boolean {
  const cleaned = normalizeHostname(entry);
  if (!cleaned) return false;
  if (cleaned.startsWith('*.')) {
    const base = cleaned.slice(2);

    return hostname.endsWith(`.${base}`);
  }

  return hostname === cleaned || hostname.endsWith(`.${cleaned}`);
}

/**
 * Validates `ui/open-link` URLs with strict scheme, credential, IP-literal
 * (RFC1918/loopback/link-local/CGNAT/metadata/IPv6), and domain allowlist
 * enforcement. Browser-opened links must still be launched with
 * `noopener,noreferrer`; server-side fetches must additionally perform DNS
 * pinning via `ssrf.ts`.
 */
export function validateMcpOpenLinkUrl(
  rawUrl: string,
  policy?: OpenLinkPolicy
): OpenLinkValidationResult {
  if (typeof rawUrl !== 'string') {
    return { code: 'invalid-url', ok: false, reason: 'URL must be a string.' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || hasControlChar(rawUrl)) {
    return {
      code: 'invalid-url',
      ok: false,
      reason: 'URL contains control characters or is empty.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      code: 'invalid-url',
      ok: false,
      reason: 'Malformed URL.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      code: 'invalid-url',
      ok: false,
      reason: 'Credentials in URL authority are forbidden.',
    };
  }

  const rawHost = parsed.hostname.toLowerCase();
  const bareHost = rawHost.replace(/^\[|\]$/gu, '');
  const hostname = normalizeHostname(bareHost);
  if (!hostname) {
    return { code: 'invalid-url', ok: false, reason: 'URL missing hostname.' };
  }

  const isLoopbackTarget =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';

  if (parsed.protocol === 'http:') {
    if (!(policy?.allowHttpLoopback === true && isLoopbackTarget)) {
      return {
        code: 'unsafe-scheme',
        ok: false,
        reason: `Scheme ${parsed.protocol} is forbidden; https: is required.`,
      };
    }

    return {
      hostname,
      normalizedUrl: parsed.href,
      ok: true,
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      code: 'unsafe-scheme',
      ok: false,
      reason: `Scheme ${parsed.protocol} is forbidden; https: is required.`,
    };
  }

  if (
    FORBIDDEN_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.home.arpa') ||
    hostname.endsWith('.localdomain')
  ) {
    return {
      code: 'ssrf-blocked',
      ok: false,
      reason: `Private or internal hostname is forbidden: ${hostname}`,
    };
  }

  const ipv4 = parseIpv4Octets(hostname);
  if (ipv4) {
    if (isBlockedIpv4(ipv4)) {
      return {
        code: 'ssrf-blocked',
        ok: false,
        reason: `Private or reserved IPv4 address is forbidden: ${hostname}`,
      };
    }
  } else if (bareHost.includes(':')) {
    const hextets = parseIpv6Hextets(bareHost);
    if (!hextets || isBlockedIpv6Hextets(hextets)) {
      return {
        code: 'ssrf-blocked',
        ok: false,
        reason: `Private or reserved IPv6 address is forbidden: ${hostname}`,
      };
    }
  } else if (!hostname.includes('.')) {
    return {
      code: 'ssrf-blocked',
      ok: false,
      reason: `Single-label intranet hostname is forbidden: ${hostname}`,
    };
  }

  if (
    policy?.blockedDomains?.some((entry) =>
      hostnameMatchesDomainEntry(hostname, entry)
    )
  ) {
    return {
      code: 'blocked-domain',
      ok: false,
      reason: `Hostname ${hostname} is blocked by policy.`,
    };
  }

  const allowlist = policy?.allowedDomains;
  if (policy?.requireAllowlist && (!allowlist || allowlist.length === 0)) {
    return {
      code: 'not-allowlisted',
      ok: false,
      reason: 'No allowedDomains configured for ui/open-link.',
    };
  }

  if (
    allowlist &&
    allowlist.length > 0 &&
    !allowlist.some((entry) => hostnameMatchesDomainEntry(hostname, entry))
  ) {
    return {
      code: 'not-allowlisted',
      ok: false,
      reason: `Hostname ${hostname} is not in allowedDomains.`,
    };
  }

  return {
    hostname,
    normalizedUrl: parsed.href,
    ok: true,
  };
}
