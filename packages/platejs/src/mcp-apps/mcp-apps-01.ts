/** SEP-1865 MCP Apps JSON-RPC protocol version supported by the sandbox engine. */
export const MCP_APPS_PROTOCOL_VERSION = '2026-01-26';

/** Canonical HTML resource MIME type identifying an interactive MCP App bundle. */
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';

/** URI scheme (`ui:`) reserved for MCP App UI resources. */
export const MCP_UI_URI_SCHEME = 'ui:';

/** Minimum iframe sandbox attribute applied to single-srcdoc guest previews. */
export const DEFAULT_SRCDOC_SANDBOX = 'allow-scripts';

/** Visibility target controlling whether an MCP App tool is exposed to the app UI or model. */
export type McpUiVisibility = 'app' | 'model';

/** Layout mode negotiated between the host and an embedded MCP App iframe. */
export type McpUiDisplayMode = 'fullscreen' | 'inline' | 'pip';

/** Color scheme propagated from the host editor into an embedded MCP App. */
export type McpUiTheme = 'dark' | 'light';

/** Isolation architecture enforced for an MCP App iframe (`double-iframe-proxy`, `inner-guest`, or `single-srcdoc`). */
export type McpSandboxTopology =
  | 'double-iframe-proxy'
  | 'inner-guest'
  | 'single-srcdoc';

/** Content Security Policy domain allowlists declared by an MCP App resource. */
export type McpUiResourceCsp = Readonly<{
  baseUriDomains?: readonly string[];
  connectDomains?: readonly string[];
  frameDomains?: readonly string[];
  resourceDomains?: readonly string[];
}>;

/** Organization-wide CSP domain ceilings intersected with resource declarations. */
export type McpUiOrgCspPolicy = Readonly<{
  allowedBaseUriDomains?: readonly string[];
  allowedConnectDomains?: readonly string[];
  allowedFrameDomains?: readonly string[];
  allowedResourceDomains?: readonly string[];
  blockedDomains?: readonly string[];
  failClosedOnDeniedDomain?: boolean;
}>;

/** Compiled CSP header string, directive map, and denied domain diagnostics for an MCP App. */
export type CompiledMcpUiCsp = Readonly<{
  blocked: boolean;
  deniedDomains: readonly string[];
  directives: Readonly<Record<string, readonly string[]>>;
  effectiveCsp: McpUiResourceCsp;
  headerValue: string;
  metaValue: string;
}>;

/** Theme, locale, viewport, and CSS variable context passed to an MCP App during initialization. */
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

/** Text or image content block carried in MCP App tool results and messages. */
export type McpUiContentBlock =
  | Readonly<{ text: string; type: 'text' }>
  | Readonly<{ data: string; mimeType: string; type: 'image' }>
  | Readonly<{
      resource: Readonly<{ mimeType?: string; text?: string; uri: string }>;
      type: 'resource';
    }>;

/** Allowlisted JSON-RPC methods accepted across the MCP App iframe bridge. */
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

/** Validated JSON-RPC request, notification, or response received from a guest MCP App. */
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

/** Outcome of validating an untrusted postMessage payload against JSON-RPC and size bounds. */
export type ParseMcpUiRpcResult =
  | Readonly<{ message: ParsedMcpUiRpcMessage; ok: true }>
  | Readonly<{ code: -32_600 | -32_601 | -32_602; ok: false; reason: string }>;

/** Domain allowlist and blocklist governing `ui/open-link` navigation requests from guest apps. */
export type OpenLinkPolicy = Readonly<{
  allowedDomains?: readonly string[];
  allowHttpLoopback?: boolean;
  blockedDomains?: readonly string[];
  requireAllowlist?: boolean;
}>;

/** Normalized safe URL or denial code produced when checking a guest link request. */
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

/** Verdict ensuring guest iframe sandbox tokens and proxy origins cannot escape host isolation. */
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

/** Normalized contract describing a single MCP App or HTML sandbox tab. */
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

/** Validated host and normalized path parsed from a `ui://` MCP resource URI. */
export type ParsedMcpUiUri = Readonly<{
  host: string;
  normalized: string;
  path: string;
}>;

export function hasControlChar(value: string, includeSpace = false): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= (includeSpace ? 0x20 : 0x1f) || code === 0x7f) {
      return true;
    }
  }

  return false;
}

export function stripUnsafeLabelChars(value: string): string {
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

export const FORBIDDEN_CSP_PUNCT_RE = /[;,"'`<>\\]/u;

const LDH_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

const CSS_VAR_NAME_RE = /^--[a-zA-Z0-9_-]{1,64}$/u;

const FORBIDDEN_CSS_VALUE_RE =
  /[{};<>\\]|url\s*\(|@import|expression\s*\(|javascript:/iu;

export const FORBIDDEN_HOSTNAMES = new Set([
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

export const REQUEST_ONLY_METHODS = new Set<McpUiRpcMethod>([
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

export const NOTIFICATION_ONLY_METHODS = new Set<McpUiRpcMethod>([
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

export const FORBIDDEN_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const HTTP_ONLY_CSP_DIRECTIVES = new Set([
  'frame-ancestors',
  'report-uri',
  'sandbox',
]);

export type ParsedCspOrigin = Readonly<{
  host: string;
  port: string;
  scheme: 'https:' | 'wss:';
  token: string;
  wildcard: boolean;
}>;

export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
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

export function normalizeHostname(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.$/u, '');
}

export function isValidHostnameLabels(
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

export function originMatchesBlockEntry(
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

export function intersectWithAllowlist(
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

export function serializeDirectives(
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

export function parseFrameAncestorOrigin(raw: string): string | null {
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

/** Serializes validated host theme variables into a safe CSS block for the guest iframe. */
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
  const serializedChannel = JSON.stringify(input.channelId).replaceAll(
    '<',
    '\\u003c'
  );
  const serializedHostOrigin = JSON.stringify(input.hostOrigin).replaceAll(
    '<',
    '\\u003c'
  );

  const shellHtml = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;}iframe{border:0;width:100%;height:100%;display:block;}</style>
</head>
<body>
<template id="guest-tpl"><iframe id="guest" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe></template>
<script>
(function(){
  var CHANNEL = ${serializedChannel};
  var HOST_ORIGIN = ${serializedHostOrigin};
  var tpl = document.getElementById('guest-tpl');
  var node = tpl && tpl.content ? tpl.content.firstElementChild : null;
  var guest = node ? node.cloneNode(false) : document.createElement('iframe');
  guest.id = 'guest';
  guest.setAttribute('sandbox', 'allow-scripts');
  guest.setAttribute('referrerpolicy', 'no-referrer');
  var guestLoads = 0;
  guest.addEventListener('load', function(){
    guestLoads += 1;
    if (guestLoads > 1) {
      try { guest.remove(); } catch (_) {}
      window.parent.postMessage({ __sandboxShell: true, channelId: CHANNEL, event: 'unexpected-navigation' }, HOST_ORIGIN);
    }
  });
  guest.srcdoc = ${serializedGuest};
  document.body.appendChild(guest);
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

/** Enforces fail-closed iframe sandbox token and cross-origin proxy boundaries. */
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
