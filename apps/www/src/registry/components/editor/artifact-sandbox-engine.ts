// Zero-import, ES2023+DOM ("types": []) SEP-1865 (2026-01-26) MCP Apps &
// HTML/SVG artifact sandbox engine. Shared byte-identically across MIT
// copied registry, Pro @plate-pro/mcp-apps, and Business security-kernel.

export const MCP_APPS_PROTOCOL_VERSION = '2026-01-26';
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';
export const MCP_UI_URI_SCHEME = 'ui:';
export const DEFAULT_SRCDOC_SANDBOX = 'allow-scripts';

export type McpUiVisibility = 'app' | 'model';
export type McpUiDisplayMode = 'fullscreen' | 'inline' | 'pip';
export type McpUiTheme = 'dark' | 'light';
export type McpSandboxTopology =
  | 'double-iframe-proxy'
  | 'inner-guest'
  | 'single-srcdoc';

export type McpUiResourceCsp = Readonly<{
  baseUriDomains?: readonly string[];
  connectDomains?: readonly string[];
  frameDomains?: readonly string[];
  resourceDomains?: readonly string[];
}>;

export type McpUiOrgCspPolicy = Readonly<{
  allowedBaseUriDomains?: readonly string[];
  allowedConnectDomains?: readonly string[];
  allowedFrameDomains?: readonly string[];
  allowedResourceDomains?: readonly string[];
  blockedDomains?: readonly string[];
  failClosedOnDeniedDomain?: boolean;
}>;

export type CompiledMcpUiCsp = Readonly<{
  blocked: boolean;
  deniedDomains: readonly string[];
  directives: Readonly<Record<string, readonly string[]>>;
  effectiveCsp: McpUiResourceCsp;
  headerValue: string;
  metaValue: string;
}>;

export type McpUiHostContext = Readonly<{
  availableDisplayModes: readonly McpUiDisplayMode[];
  containerDimensions?: Readonly<{
    height?: number;
    maxHeight?: number;
    maxWidth?: number;
    width?: number;
  }>;
  displayMode: McpUiDisplayMode;
  locale?: string;
  platform?: 'desktop' | 'mobile' | 'web';
  styles?: Readonly<{
    css?: Readonly<{ fonts?: string }>;
    variables?: Readonly<Record<string, string>>;
  }>;
  theme: McpUiTheme;
  timeZone?: string;
}>;

export type McpUiContentBlock =
  | Readonly<{ text: string; type: 'text' }>
  | Readonly<{ data: string; mimeType: string; type: 'image' }>
  | Readonly<{
      resource: Readonly<{ mimeType?: string; text?: string; uri: string }>;
      type: 'resource';
    }>;

export type McpUiRpcMethod =
  | 'notifications/message'
  | 'ping'
  | 'resources/read'
  | 'tools/call'
  | 'ui/initialize'
  | 'ui/message'
  | 'ui/notifications/host-context-changed'
  | 'ui/notifications/initialized'
  | 'ui/notifications/sandbox-proxy-ready'
  | 'ui/notifications/sandbox-resource-ready'
  | 'ui/notifications/size-changed'
  | 'ui/notifications/tool-cancelled'
  | 'ui/notifications/tool-input'
  | 'ui/notifications/tool-input-partial'
  | 'ui/notifications/tool-result'
  | 'ui/open-link'
  | 'ui/request-display-mode'
  | 'ui/resource-teardown'
  | 'ui/update-model-context';

export type ParsedMcpUiRpcMessage =
  | Readonly<{
      id?: number | string;
      kind: 'notification' | 'request';
      method: McpUiRpcMethod;
      params: Readonly<Record<string, unknown>>;
    }>
  | Readonly<{
      error?: Readonly<{ code: number; data?: unknown; message: string }>;
      id: number | string;
      kind: 'response';
      result?: Readonly<Record<string, unknown>>;
    }>;

export type ParseMcpUiRpcResult =
  | Readonly<{ message: ParsedMcpUiRpcMessage; ok: true }>
  | Readonly<{ code: -32_600 | -32_601 | -32_602; ok: false; reason: string }>;

export type OpenLinkPolicy = Readonly<{
  allowedDomains?: readonly string[];
  allowHttpLoopback?: boolean;
  blockedDomains?: readonly string[];
  requireAllowlist?: boolean;
}>;

export type OpenLinkValidationResult =
  | Readonly<{ hostname: string; normalizedUrl: string; ok: true }>
  | Readonly<{
      code:
        | 'blocked-domain'
        | 'invalid-url'
        | 'not-allowlisted'
        | 'ssrf-blocked'
        | 'unsafe-scheme';
      ok: false;
      reason: string;
    }>;

export type SandboxBoundaryValidationResult =
  | Readonly<{ ok: true }>
  | Readonly<{
      code:
        | 'invalid-origin'
        | 'missing-allow-scripts'
        | 'same-origin-escape'
        | 'same-origin-proxy'
        | 'unsafe-sandbox-token';
      ok: false;
      reason: string;
    }>;

export type ArtifactSandboxTabContract = Readonly<{
  csp?: McpUiResourceCsp;
  html: string;
  id: string;
  kind: 'mcp-app' | 'sandbox-html' | 'sandbox-svg';
  previousHtml?: string;
  resourceUri?: string;
  sandboxProxyUrl?: string;
  title: string;
}>;

export type ParsedMcpUiUri = Readonly<{
  host: string;
  normalized: string;
  path: string;
}>;

function hasControlChar(value: string, includeSpace = false): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= (includeSpace ? 0x20 : 0x1f) || code === 0x7f) {
      return true;
    }
  }

  return false;
}

function stripUnsafeLabelChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    const ch = value[i] ?? '';
    if (
      code <= 0x1f ||
      code === 0x7f ||
      ch === '<' ||
      ch === '>' ||
      ch === '"'
    ) {
      continue;
    }
    out += ch;
  }

  return out;
}

const FORBIDDEN_CSP_PUNCT_RE = /[;,"'`<>\\]/u;
const LDH_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const CSS_VAR_NAME_RE = /^--[a-zA-Z0-9_-]{1,64}$/u;
const FORBIDDEN_CSS_VALUE_RE =
  /[{};<>\\]|url\s*\(|@import|expression\s*\(|javascript:/iu;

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

const FORBIDDEN_SANDBOX_TOKENS = new Set([
  'allow-modals',
  'allow-orientation-lock',
  'allow-pointer-lock',
  'allow-popups-to-escape-sandbox',
  'allow-presentation',
  'allow-top-navigation',
  'allow-top-navigation-by-user-activation',
  'allow-top-navigation-to-custom-protocols',
]);

const ALLOWED_GUEST_SANDBOX_TOKENS = new Set(['allow-scripts']);

const ALLOWED_PROXY_SANDBOX_TOKENS = new Set([
  'allow-same-origin',
  'allow-scripts',
]);

const REQUEST_ONLY_METHODS = new Set<McpUiRpcMethod>([
  'ping',
  'resources/read',
  'tools/call',
  'ui/initialize',
  'ui/message',
  'ui/open-link',
  'ui/request-display-mode',
  'ui/resource-teardown',
  'ui/update-model-context',
]);

const NOTIFICATION_ONLY_METHODS = new Set<McpUiRpcMethod>([
  'notifications/message',
  'ui/notifications/host-context-changed',
  'ui/notifications/initialized',
  'ui/notifications/sandbox-proxy-ready',
  'ui/notifications/sandbox-resource-ready',
  'ui/notifications/size-changed',
  'ui/notifications/tool-cancelled',
  'ui/notifications/tool-input',
  'ui/notifications/tool-input-partial',
  'ui/notifications/tool-result',
]);

const FORBIDDEN_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const HTTP_ONLY_CSP_DIRECTIVES = new Set([
  'frame-ancestors',
  'report-uri',
  'sandbox',
]);

type ParsedCspOrigin = Readonly<{
  host: string;
  port: string;
  scheme: 'https:' | 'wss:';
  token: string;
  wildcard: boolean;
}>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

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

/**
 * Prepends an authoritative `<meta http-equiv="Content-Security-Policy">` at
 * byte 0 (after optional UTF-8 BOM), guaranteeing no guest comment, rawtext
 * element, `<base>`, or `<script>` precedes the host CSP policy. Also strips
 * `<meta http-equiv="refresh">` tags to prevent declarative meta-refresh
 * redirects.
 */
export function injectCspMetaTag(
  html: string,
  cspMetaOrHeader: string
): string {
  const sanitizedCsp = cspMetaOrHeader
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      const directiveName = part.split(/\s+/u)[0]?.toLowerCase() ?? '';

      return !HTTP_ONLY_CSP_DIRECTIVES.has(directiveName);
    })
    .join('; ');

  const metaTag = `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttribute(sanitizedCsp)}">`;
  const withoutBom = html.startsWith('\uFEFF') ? html.slice(1) : html;
  const cleaned = withoutBom.replace(
    /<meta\b[^>]*http-equiv\s*=\s*(?:"refresh"|'refresh'|refresh)[^>]*>/giu,
    ''
  );

  return `${metaTag}${cleaned}`;
}

export function serializeHostContextCss(
  context: McpUiHostContext,
  allowedResourceDomains?: readonly string[]
): string {
  const lines: string[] = [];
  const variables = context.styles?.variables;

  if (variables) {
    const keys = Object.keys(variables).sort();
    for (const key of keys) {
      if (!CSS_VAR_NAME_RE.test(key)) continue;
      const value = variables[key];
      if (typeof value !== 'string') continue;
      const trimmed = value.trim();
      if (
        !trimmed ||
        trimmed.length > 256 ||
        hasControlChar(trimmed) ||
        FORBIDDEN_CSS_VALUE_RE.test(trimmed)
      ) {
        continue;
      }
      lines.push(`  ${key}: ${trimmed};`);
    }
  }

  const rootRule =
    lines.length > 0
      ? `:root {\n  color-scheme: ${context.theme};\n${lines.join('\n')}\n}`
      : `:root {\n  color-scheme: ${context.theme};\n}`;

  const rawFonts = context.styles?.css?.fonts;
  if (!rawFonts || typeof rawFonts !== 'string') {
    return rootRule;
  }

  // Allow font rules only when free of HTML breakouts/script schemes and any
  // external url(...) stays within allowedResourceDomains.
  if (
    /[<>]|javascript:|expression\s*\(|@import/iu.test(rawFonts) ||
    hasControlChar(
      rawFonts.replaceAll('\n', '').replaceAll('\r', '').replaceAll('\t', '')
    )
  ) {
    return rootRule;
  }

  const allowedSet = new Set(allowedResourceDomains);
  const urlMatches = [
    ...rawFonts.matchAll(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/giu),
  ];
  for (const match of urlMatches) {
    const candidate = match[1] ?? '';
    if (candidate.startsWith('data:')) continue;
    try {
      const { origin } = new URL(candidate);
      if (!allowedSet.has(origin)) {
        return rootRule;
      }
    } catch {
      return rootRule;
    }
  }

  return `${rootRule}\n${rawFonts}`;
}

/**
 * Builds a hardened host-authored nested `srcdoc` shell that wraps the guest
 * HTML in an inner `sandbox="allow-scripts"` iframe. Placing the compiled CSP
 * (including `frame-src 'none'`) at byte 0 of the shell causes the inner guest
 * to inherit the policy and blocks navigation exfiltration (`location.href`,
 * `a.click()`, meta refresh) in browsers while relaying validated JSON-RPC 2.0
 * messages bound to `channelId`.
 */
export function buildNestedSrcdocShellHtml(
  input: Readonly<{
    channelId: string;
    cspMetaValue: string;
    guestHtml: string;
    hostContext?: McpUiHostContext;
    hostOrigin: string;
  }>
): string {
  const styleBlock = input.hostContext
    ? `<style id="__sandbox_host_theme">${serializeHostContextCss(input.hostContext)}</style>`
    : '';
  const guestDoc = injectCspMetaTag(
    `${styleBlock}${input.guestHtml}`,
    input.cspMetaValue
  );
  const serializedGuest = JSON.stringify(guestDoc).replaceAll('<', '\\u003c');
  const serializedChannel = JSON.stringify(input.channelId);
  const serializedHostOrigin = JSON.stringify(input.hostOrigin);

  const shellHtml = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;}iframe{border:0;width:100%;height:100%;display:block;}</style>
</head>
<body>
<iframe id="guest" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
<script>
(function(){
  var CHANNEL = ${serializedChannel};
  var HOST_ORIGIN = ${serializedHostOrigin};
  var guest = document.getElementById('guest');
  var guestLoads = 0;
  guest.addEventListener('load', function(){
    guestLoads += 1;
    if (guestLoads > 1) {
      try { guest.remove(); } catch (_) {}
      window.parent.postMessage({ __sandboxShell: true, channelId: CHANNEL, event: 'unexpected-navigation' }, HOST_ORIGIN);
    }
  });
  guest.srcdoc = ${serializedGuest};
  window.addEventListener('message', function(ev){
    if (ev.source === guest.contentWindow && ev.origin === 'null') {
      var data = ev.data;
      if (!data || typeof data !== 'object' || data.jsonrpc !== '2.0') return;
      if (typeof data.method === 'string' && data.method.indexOf('ui/notifications/sandbox-') === 0) return;
      window.parent.postMessage({ __sandboxShell: true, channelId: CHANNEL, payload: data }, HOST_ORIGIN);
      return;
    }
    if (ev.source === window.parent && ev.origin === HOST_ORIGIN) {
      var env = ev.data;
      if (!env || typeof env !== 'object' || env.__sandboxShell !== true || env.channelId !== CHANNEL) return;
      if (!env.payload || typeof env.payload !== 'object') return;
      if (guest.contentWindow) {
        guest.contentWindow.postMessage(env.payload, '*');
      }
    }
  });
  window.parent.postMessage({ __sandboxShell: true, channelId: CHANNEL, event: 'shell-ready' }, HOST_ORIGIN);
})();
</script>
</body>
</html>`;

  return injectCspMetaTag(shellHtml, input.cspMetaValue);
}

export function validateSandboxBoundary(
  input: Readonly<{
    hostOrigin?: string;
    proxyOrigin?: string;
    sandbox: string;
    topology: McpSandboxTopology;
  }>
): SandboxBoundaryValidationResult {
  const tokens = input.sandbox
    .trim()
    .split(/\s+/u)
    .map((t) => t.toLowerCase())
    .filter(Boolean);

  if (!tokens.includes('allow-scripts')) {
    return {
      code: 'missing-allow-scripts',
      ok: false,
      reason: 'Sandbox attribute must include allow-scripts for MCP Apps.',
    };
  }

  for (const token of tokens) {
    if (FORBIDDEN_SANDBOX_TOKENS.has(token)) {
      return {
        code: 'unsafe-sandbox-token',
        ok: false,
        reason: `Forbidden iframe sandbox token: ${token}`,
      };
    }
  }

  if (input.topology === 'single-srcdoc' || input.topology === 'inner-guest') {
    if (tokens.includes('allow-same-origin')) {
      return {
        code: 'same-origin-escape',
        ok: false,
        reason:
          'Combining allow-scripts and allow-same-origin on a single-srcdoc or inner-guest iframe enables host or sibling-widget DOM takeover.',
      };
    }
    for (const token of tokens) {
      if (!ALLOWED_GUEST_SANDBOX_TOKENS.has(token)) {
        return {
          code: 'unsafe-sandbox-token',
          ok: false,
          reason: `Disallowed guest iframe sandbox token: ${token}`,
        };
      }
    }

    return { ok: true };
  }

  // double-iframe-proxy outer frame
  for (const token of tokens) {
    if (!ALLOWED_PROXY_SANDBOX_TOKENS.has(token)) {
      return {
        code: 'unsafe-sandbox-token',
        ok: false,
        reason: `Disallowed proxy iframe sandbox token: ${token}`,
      };
    }
  }

  if (!input.hostOrigin || !input.proxyOrigin) {
    return {
      code: 'invalid-origin',
      ok: false,
      reason:
        'double-iframe-proxy topology requires explicit hostOrigin and proxyOrigin.',
    };
  }

  let hostParsed: URL;
  let proxyParsed: URL;
  try {
    hostParsed = new URL(input.hostOrigin);
    proxyParsed = new URL(input.proxyOrigin);
  } catch {
    return {
      code: 'invalid-origin',
      ok: false,
      reason: 'hostOrigin and proxyOrigin must be valid URLs.',
    };
  }

  if (
    hostParsed.origin === 'null' ||
    proxyParsed.origin === 'null' ||
    hostParsed.origin === proxyParsed.origin
  ) {
    return {
      code: 'same-origin-proxy',
      ok: false,
      reason:
        'Cross-origin double-iframe proxy must run on a distinct origin from the host.',
    };
  }

  return { ok: true };
}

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

function validateValueShape(
  value: unknown,
  seen: Set<object>,
  depth: number,
  maxDepth: number,
  budget: { remaining: number }
): string | null {
  if (depth > maxDepth) {
    return 'Payload exceeds maximum nesting depth.';
  }

  if (value === null || typeof value === 'boolean') {
    budget.remaining -= 5;

    return budget.remaining < 0 ? 'Payload exceeds maximum byte size.' : null;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return 'Non-finite numbers are forbidden in JSON-RPC payloads.';
    }
    budget.remaining -= 12;

    return budget.remaining < 0 ? 'Payload exceeds maximum byte size.' : null;
  }

  if (typeof value === 'string') {
    budget.remaining -= value.length * 2 + 2;

    return budget.remaining < 0 ? 'Payload exceeds maximum byte size.' : null;
  }

  if (value === undefined) {
    return null;
  }

  if (typeof value !== 'object') {
    return `Unsupported JSON-RPC value type: ${typeof value}`;
  }

  if (seen.has(value)) {
    return 'Circular references are forbidden in JSON-RPC payloads.';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    budget.remaining -= 2;
    for (const item of value) {
      const err = validateValueShape(item, seen, depth + 1, maxDepth, budget);
      if (err) return err;
    }
    seen.delete(value);

    return budget.remaining < 0 ? 'Payload exceeds maximum byte size.' : null;
  }

  if (!isPlainRecord(value)) {
    return 'Non-plain objects are forbidden in JSON-RPC payloads.';
  }

  budget.remaining -= 2;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      return `Forbidden prototype key in JSON-RPC payload: ${key}`;
    }
    budget.remaining -= key.length * 2 + 4;
    if (budget.remaining < 0) {
      return 'Payload exceeds maximum byte size.';
    }
    const err = validateValueShape(
      value[key],
      seen,
      depth + 1,
      maxDepth,
      budget
    );
    if (err) return err;
  }
  seen.delete(value);

  return null;
}

function isValidContentBlock(block: unknown): block is McpUiContentBlock {
  if (!isPlainRecord(block)) return false;
  if (block.type === 'text') {
    return typeof block.text === 'string';
  }
  if (block.type === 'image') {
    return typeof block.data === 'string' && typeof block.mimeType === 'string';
  }
  if (block.type === 'resource') {
    if (!isPlainRecord(block.resource)) return false;

    return typeof block.resource.uri === 'string';
  }

  return false;
}

function validateMethodParams(
  method: McpUiRpcMethod,
  params: Readonly<Record<string, unknown>>
):
  | Readonly<{ normalizedParams: Readonly<Record<string, unknown>>; ok: true }>
  | Readonly<{ ok: false; reason: string }> {
  switch (method) {
    case 'ui/initialize': {
      if (
        typeof params.protocolVersion !== 'string' ||
        !params.protocolVersion
      ) {
        return { ok: false, reason: 'ui/initialize requires protocolVersion.' };
      }
      if (
        !isPlainRecord(params.appInfo) ||
        typeof params.appInfo.name !== 'string' ||
        typeof params.appInfo.version !== 'string'
      ) {
        return {
          ok: false,
          reason: 'ui/initialize requires appInfo.{name,version}.',
        };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'tools/call': {
      if (typeof params.name !== 'string' || !params.name.trim()) {
        return { ok: false, reason: 'tools/call requires non-empty name.' };
      }
      if (params.arguments !== undefined && !isPlainRecord(params.arguments)) {
        return { ok: false, reason: 'tools/call arguments must be an object.' };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'resources/read': {
      if (typeof params.uri !== 'string' || !parseMcpUiUri(params.uri)) {
        return {
          ok: false,
          reason: 'resources/read requires a valid ui:// URI.',
        };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'ui/open-link': {
      if (typeof params.url !== 'string' || !params.url.trim()) {
        return { ok: false, reason: 'ui/open-link requires url string.' };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'ui/message': {
      if (params.role !== 'user') {
        return { ok: false, reason: 'ui/message requires role: "user".' };
      }
      const rawContent = params.content;
      if (Array.isArray(rawContent)) {
        if (
          rawContent.length === 0 ||
          !rawContent.every((item) => isValidContentBlock(item))
        ) {
          return {
            ok: false,
            reason:
              'ui/message content array must contain valid ContentBlocks.',
          };
        }

        return { normalizedParams: params, ok: true };
      }
      if (isValidContentBlock(rawContent)) {
        return {
          normalizedParams: { ...params, content: [rawContent] },
          ok: true,
        };
      }

      return {
        ok: false,
        reason: 'ui/message requires a valid ContentBlock or ContentBlock[].',
      };
    }
    case 'ui/request-display-mode': {
      if (
        params.mode !== 'inline' &&
        params.mode !== 'fullscreen' &&
        params.mode !== 'pip'
      ) {
        return {
          ok: false,
          reason:
            'ui/request-display-mode requires inline, fullscreen, or pip.',
        };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'ui/update-model-context': {
      const hasContent = params.content !== undefined;
      const hasStructured = params.structuredContent !== undefined;
      if (!hasContent && !hasStructured) {
        return {
          ok: false,
          reason:
            'ui/update-model-context requires content or structuredContent.',
        };
      }
      if (
        hasContent &&
        (!Array.isArray(params.content) ||
          !params.content.every((item) => isValidContentBlock(item)))
      ) {
        return {
          ok: false,
          reason: 'ui/update-model-context content must be ContentBlock[].',
        };
      }
      if (hasStructured && !isPlainRecord(params.structuredContent)) {
        return {
          ok: false,
          reason:
            'ui/update-model-context structuredContent must be a plain object.',
        };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'ui/notifications/sandbox-resource-ready': {
      if (typeof params.html !== 'string') {
        return {
          ok: false,
          reason: 'sandbox-resource-ready requires html string.',
        };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'ui/notifications/size-changed': {
      if (
        (params.width !== undefined &&
          (typeof params.width !== 'number' || params.width < 0)) ||
        (params.height !== undefined &&
          (typeof params.height !== 'number' || params.height < 0))
      ) {
        return {
          ok: false,
          reason: 'size-changed width/height must be non-negative numbers.',
        };
      }

      return { normalizedParams: params, ok: true };
    }
    case 'ping':
    case 'ui/resource-teardown':
    case 'notifications/message':
    case 'ui/notifications/host-context-changed':
    case 'ui/notifications/initialized':
    case 'ui/notifications/sandbox-proxy-ready':
    case 'ui/notifications/tool-cancelled':
    case 'ui/notifications/tool-input':
    case 'ui/notifications/tool-input-partial':
    case 'ui/notifications/tool-result': {
      return { normalizedParams: params, ok: true };
    }
    default: {
      return { ok: false, reason: `Unsupported method: ${String(method)}` };
    }
  }
}

export function parseMcpUiRpcMessage(
  raw: unknown,
  options?: Readonly<{ maxBytes?: number; maxDepth?: number }>
): ParseMcpUiRpcResult {
  if (!isPlainRecord(raw)) {
    return {
      code: -32_600,
      ok: false,
      reason: 'JSON-RPC message must be a plain object.',
    };
  }

  const shapeErr = validateValueShape(
    raw,
    new Set<object>(),
    0,
    options?.maxDepth ?? 12,
    { remaining: options?.maxBytes ?? 65_536 }
  );
  if (shapeErr) {
    return { code: -32_600, ok: false, reason: shapeErr };
  }

  if (raw.jsonrpc !== '2.0') {
    return {
      code: -32_600,
      ok: false,
      reason: 'JSON-RPC version must be "2.0".',
    };
  }

  const hasId = 'id' in raw && raw.id !== undefined;
  const hasMethod = 'method' in raw && raw.method !== undefined;
  const hasResult = 'result' in raw && raw.result !== undefined;
  const hasError = 'error' in raw && raw.error !== undefined;

  if (hasMethod) {
    if (hasResult || hasError) {
      return {
        code: -32_600,
        ok: false,
        reason: 'Request/notification cannot include result or error.',
      };
    }
    if (typeof raw.method !== 'string') {
      return {
        code: -32_600,
        ok: false,
        reason: 'JSON-RPC method must be a string.',
      };
    }

    const method = raw.method as McpUiRpcMethod;
    const isReqMethod = REQUEST_ONLY_METHODS.has(method);
    const isNotifMethod = NOTIFICATION_ONLY_METHODS.has(method);
    if (!isReqMethod && !isNotifMethod) {
      return {
        code: -32_601,
        ok: false,
        reason: `Unknown MCP Apps method: ${raw.method}`,
      };
    }

    if (isReqMethod && !hasId) {
      return {
        code: -32_600,
        ok: false,
        reason: `Request method ${method} requires an id.`,
      };
    }
    if (isNotifMethod && hasId) {
      return {
        code: -32_600,
        ok: false,
        reason: `Notification method ${method} must not include an id.`,
      };
    }

    let id: number | string | undefined;
    if (hasId) {
      if (
        (typeof raw.id !== 'string' || raw.id.length === 0) &&
        (typeof raw.id !== 'number' || !Number.isFinite(raw.id))
      ) {
        return {
          code: -32_600,
          ok: false,
          reason: 'JSON-RPC id must be a non-empty string or finite number.',
        };
      }
      const { id: rawId } = raw;
      id = rawId;
    }

    const rawParams = raw.params === undefined ? {} : raw.params;
    if (!isPlainRecord(rawParams)) {
      return {
        code: -32_602,
        ok: false,
        reason: 'JSON-RPC params must be a plain object.',
      };
    }

    const paramCheck = validateMethodParams(method, rawParams);
    if (!paramCheck.ok) {
      return { code: -32_602, ok: false, reason: paramCheck.reason };
    }

    return {
      message: {
        ...(id !== undefined ? { id } : {}),
        kind: isReqMethod ? 'request' : 'notification',
        method,
        params: paramCheck.normalizedParams,
      },
      ok: true,
    };
  }

  // Response message
  if (!hasId || (hasResult && hasError) || (!hasResult && !hasError)) {
    return {
      code: -32_600,
      ok: false,
      reason:
        'JSON-RPC response must include id and exactly one of result or error.',
    };
  }
  if (
    (typeof raw.id !== 'string' || raw.id.length === 0) &&
    (typeof raw.id !== 'number' || !Number.isFinite(raw.id))
  ) {
    return {
      code: -32_600,
      ok: false,
      reason:
        'JSON-RPC response id must be a non-empty string or finite number.',
    };
  }

  if (hasError) {
    if (
      !isPlainRecord(raw.error) ||
      typeof raw.error.code !== 'number' ||
      !Number.isInteger(raw.error.code) ||
      typeof raw.error.message !== 'string'
    ) {
      return {
        code: -32_600,
        ok: false,
        reason: 'JSON-RPC error requires integer code and string message.',
      };
    }

    return {
      message: {
        error: {
          code: raw.error.code,
          ...(raw.error.data !== undefined ? { data: raw.error.data } : {}),
          message: raw.error.message,
        },
        id: raw.id,
        kind: 'response',
      },
      ok: true,
    };
  }

  if (!isPlainRecord(raw.result)) {
    return {
      code: -32_600,
      ok: false,
      reason: 'JSON-RPC result must be a plain object.',
    };
  }

  return {
    message: {
      id: raw.id,
      kind: 'response',
      result: raw.result,
    },
    ok: true,
  };
}

/**
 * Maps an untrusted MCP App widget action to a host-namespaced PromptEditor
 * mention reference (`mcp-app:<serverId>/<slug>`), preventing a widget from
 * forging refs pointing at privileged workspace context sources.
 */
export function buildMcpAppChipRef(
  input: Readonly<{
    label: string;
    serverId: string;
    slug: string;
  }>
): Readonly<{ label: string; ref: string }> {
  const safeServer = input.serverId
    .toLowerCase()
    .replace(/[^a-z0-9._-]/gu, '-')
    .slice(0, 48);
  const safeSlug = input.slug
    .toLowerCase()
    .replace(/[^a-z0-9._/-]/gu, '-')
    .replace(/\.{2,}/gu, '-')
    .slice(0, 64);
  const safeLabel = stripUnsafeLabelChars(input.label).trim().slice(0, 80);

  return {
    label: safeLabel || 'Widget action',
    ref: `mcp-app:${safeServer || 'local'}/${safeSlug || 'action'}`,
  };
}

/**
 * Deterministic UTF-16 key-sorted JSON serializer matching
 * `business/src/registry/security-kernel/canonical.ts`.
 */
export function canonicalizeMcpAppsJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalizeMcpAppsJson(item))).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const parts: string[] = [];

  for (const key of keys) {
    const entry = record[key];
    if (entry === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalizeMcpAppsJson(entry)}`);
  }

  return `{${parts.join(',')}}`;
}

export function createArtifactSandboxTab(
  input: ArtifactSandboxTabContract
): ArtifactSandboxTabContract {
  return {
    ...(input.csp ? { csp: input.csp } : {}),
    html: input.html,
    id: input.id,
    kind: input.kind,
    ...(input.previousHtml !== undefined
      ? { previousHtml: input.previousHtml }
      : {}),
    ...(input.resourceUri ? { resourceUri: input.resourceUri } : {}),
    ...(input.sandboxProxyUrl
      ? { sandboxProxyUrl: input.sandboxProxyUrl }
      : {}),
    title: input.title,
  };
}
