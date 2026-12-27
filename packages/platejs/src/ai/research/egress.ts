import { sha256HexSync } from '../../internal/edge-crypto';
import {
  DEEP_RESEARCH_MAX_JSON_DEPTH,
  PROTOTYPE_KEYS,
  canonicalizeDeepResearchJson,
  utf8Bytes,
  DEEP_RESEARCH_MAX_JSON_BYTES,
} from './identity';
import type {
  ResearchProviderKind,
  OrgDeepResearchManagedPolicy,
  DeepResearchManagedWorkspaceBridge,
} from './plan';
import { evaluateResearchUrlPolicy } from './url-policy';

/** Maximum iterative URL/entity decoding rounds used during egress inspection. */
export const DEEP_RESEARCH_MAX_DECODE_ROUNDS = 3;

/** CaMeL taint tracker recording confidential workspace reads and sensitive tokens to block exfiltration. */
export type ResearchTaintState = Readonly<{
  confidentialWorkspaceRead: boolean;
  taintedDocIds: readonly string[];
  taintedTokens: readonly string[];
}>;

/** Outbound search provider request evaluated before dispatching a query. */
export type ResearchProviderCallEgressRequest = Readonly<{
  approvedPlanQueries?: readonly string[];
  approvedPlanUrls?: readonly string[];
  channel: 'provider-call';
  delegatedTargetUrls?: readonly string[];
  endpointUrl: string;
  headers?: Readonly<Record<string, string>>;
  jsonBody?: unknown;
  method: 'GET' | 'POST';
  originKind: 'model-derived' | 'plan-pinned';
  provider: Exclude<ResearchProviderKind, 'web-fetch'>;
  queryParams?: Readonly<Record<string, string>>;
  taintState: ResearchTaintState;
}>;

/** Outbound web URL fetch request evaluated on initial request and every redirect hop. */
export type ResearchWebFetchEgressRequest = Readonly<{
  approvedPlanQueries?: readonly string[];
  approvedPlanUrls?: readonly string[];
  channel: 'web-fetch';
  headers?: Readonly<Record<string, string>>;
  method: 'GET' | 'HEAD';
  originKind: 'model-derived' | 'plan-pinned';
  taintState: ResearchTaintState;
  url: string;
}>;

/** Union of provider-call and web-fetch egress requests checked by the egress firewall. */
export type ResearchEgressRequest =
  | ResearchProviderCallEgressRequest
  | ResearchWebFetchEgressRequest;

/** Full egress firewall verdict combining URL policy, provider pinning, and CaMeL DLP checks. */
export type ResearchEgressDecision =
  | Readonly<{
      canonicalUrl: string;
      channel: 'provider-call' | 'web-fetch';
      checkedTargetUrls: readonly string[];
      hostname: string;
      ok: true;
      requestDigestSha256: string;
    }>
  | Readonly<{
      code:
        | 'auth-header-forbidden'
        | 'camel-secret-exfiltration'
        | 'camel-taint-egress-blocked'
        | 'delegated-target-denied'
        | 'domain-denied'
        | 'domain-not-allowlisted'
        | 'egress-over-encoded'
        | 'invalid-payload'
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
      field?: string;
      ok: false;
      reason: string;
      rule?: string;
    }>;

const FORBIDDEN_UNTRUSTED_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-subscription-token',
]);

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

function collectStringsFromJson(
  value: unknown,
  path: string,
  out: Array<{ field: string; isUrlLikeKey: boolean; value: string }>,
  depth = 0
): void {
  if (depth > DEEP_RESEARCH_MAX_JSON_DEPTH) {
    throw new Error('JSON egress payload depth exceeded');
  }
  if (typeof value === 'string') {
    const keyTail = path.split('.').pop()?.toLowerCase() ?? '';
    const isUrlLikeKey =
      keyTail === 'url' ||
      keyTail === 'urls' ||
      keyTail === 'targeturl' ||
      keyTail === 'target_url' ||
      keyTail === 'endpoint';
    out.push({ field: path, isUrlLikeKey, value });
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      collectStringsFromJson(value[i], `${path}[${i}]`, out, depth + 1);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (PROTOTYPE_KEYS.has(k)) {
        throw new Error(`Forbidden prototype key "${k}" in egress payload`);
      }
      collectStringsFromJson(v, path ? `${path}.${k}` : k, out, depth + 1);
    }
  }
}

/** Evaluates an outbound search or web fetch fail-closed against URL policy, provider pins, and DLP. */
export function evaluateResearchEgressRequest(
  req: ResearchEgressRequest,
  orgPolicy: OrgDeepResearchManagedPolicy,
  options?: Readonly<{
    managedWorkspace?: DeepResearchManagedWorkspaceBridge;
  }>
): ResearchEgressDecision {
  // 1. Monotonic CaMeL Capability Taint Gate
  if (req.taintState.confidentialWorkspaceRead) {
    if (req.originKind !== 'plan-pinned') {
      return {
        code: 'camel-taint-egress-blocked',
        ok: false,
        reason:
          'Model-derived outbound research egress is blocked after confidential workspace ingestion (CaMeL taint). Only human-approved plan-pinned queries or URLs may egress.',
      };
    }
    // Verify caller's plan-pinned claim against approvedPlanQueries / approvedPlanUrls
    if (req.channel === 'web-fetch') {
      const approved = req.approvedPlanUrls ?? [];
      if (!approved.includes(req.url)) {
        return {
          code: 'camel-taint-egress-blocked',
          ok: false,
          reason:
            'Web-fetch URL is not pinned in the human-approved research plan.',
        };
      }
    } else {
      const approvedQueries = req.approvedPlanQueries ?? [];
      const approvedUrls = req.approvedPlanUrls ?? [];
      const bodyObj =
        req.jsonBody &&
        typeof req.jsonBody === 'object' &&
        !Array.isArray(req.jsonBody)
          ? (req.jsonBody as Record<string, unknown>)
          : null;
      const candidateQuery =
        typeof bodyObj?.query === 'string'
          ? bodyObj.query
          : typeof req.queryParams?.q === 'string'
            ? req.queryParams.q
            : undefined;
      const candidateUrl =
        typeof bodyObj?.url === 'string' ? bodyObj.url : undefined;

      const queryPinned =
        candidateQuery === undefined ||
        approvedQueries.includes(candidateQuery);
      const urlPinned =
        candidateUrl === undefined || approvedUrls.includes(candidateUrl);
      if (
        (candidateQuery === undefined && candidateUrl === undefined) ||
        !queryPinned ||
        !urlPinned
      ) {
        return {
          code: 'camel-taint-egress-blocked',
          ok: false,
          reason:
            'Provider payload is not pinned in the human-approved research plan.',
        };
      }
    }
  }

  // 2. Forbid auth/credential headers in untrusted request metadata (transport injects credentials)
  if (req.headers) {
    for (const [headerName, headerValue] of Object.entries(req.headers)) {
      if (FORBIDDEN_UNTRUSTED_HEADERS.has(headerName.toLowerCase())) {
        return {
          code: 'auth-header-forbidden',
          field: `headers.${headerName}`,
          ok: false,
          reason:
            'Untrusted research requests cannot supply auth or cookie headers; transport attaches pinned provider credentials.',
        };
      }
      const headerDlp = evaluateCamelAndSecretDlp(
        headerValue,
        req.taintState,
        `headers.${headerName}`
      );
      if (!headerDlp.ok) {
        return {
          code: headerDlp.code,
          field: headerDlp.field,
          ok: false,
          reason:
            'Sensitive token or over-encoded payload blocked in egress header.',
          rule: headerDlp.rule,
        };
      }
    }
  }

  if (req.channel === 'web-fetch') {
    const urlCheck = evaluateResearchUrlPolicy(req.url, orgPolicy, {
      channel: 'web-fetch',
      managedWorkspace: options?.managedWorkspace,
    });
    if (!urlCheck.ok) return urlCheck;

    const urlDlp = evaluateCamelAndSecretDlp(
      urlCheck.canonicalUrl,
      req.taintState,
      'url'
    );
    if (!urlDlp.ok) {
      return {
        code: urlDlp.code,
        field: urlDlp.field,
        ok: false,
        reason:
          'Sensitive token or over-encoded payload blocked in outbound fetch URL.',
        rule: urlDlp.rule,
      };
    }

    const digest = sha256HexSync(
      canonicalizeDeepResearchJson({
        channel: 'web-fetch',
        method: req.method,
        url: urlCheck.canonicalUrl,
      })
    );
    return {
      canonicalUrl: urlCheck.canonicalUrl,
      channel: 'web-fetch',
      checkedTargetUrls: [urlCheck.canonicalUrl],
      hostname: urlCheck.hostname,
      ok: true,
      requestDigestSha256: digest,
    };
  }

  // 3. Provider-call channel
  const endpointCheck = evaluateResearchUrlPolicy(req.endpointUrl, orgPolicy, {
    channel: 'provider-call',
    managedWorkspace: options?.managedWorkspace,
    provider: req.provider,
  });
  if (!endpointCheck.ok) return endpointCheck;

  const endpointDlp = evaluateCamelAndSecretDlp(
    endpointCheck.canonicalUrl,
    req.taintState,
    'endpointUrl'
  );
  if (!endpointDlp.ok) {
    return {
      code: endpointDlp.code,
      field: endpointDlp.field,
      ok: false,
      reason: 'Sensitive token blocked in provider endpoint URL.',
      rule: endpointDlp.rule,
    };
  }

  if (req.queryParams) {
    for (const [k, v] of Object.entries(req.queryParams)) {
      const qCheck = evaluateCamelAndSecretDlp(
        v,
        req.taintState,
        `queryParams.${k}`
      );
      if (!qCheck.ok) {
        return {
          code: qCheck.code,
          field: qCheck.field,
          ok: false,
          reason:
            'Sensitive token or over-encoded payload blocked in provider query parameter.',
          rule: qCheck.rule,
        };
      }
    }
  }

  const delegatedUrls = new Set<string>(req.delegatedTargetUrls);
  if (req.jsonBody !== undefined) {
    let serialized: string;
    try {
      serialized = canonicalizeDeepResearchJson(req.jsonBody);
    } catch {
      return {
        code: 'invalid-payload',
        field: 'jsonBody',
        ok: false,
        reason: 'Provider JSON body failed canonical safety validation.',
      };
    }
    if (utf8Bytes(serialized).length > DEEP_RESEARCH_MAX_JSON_BYTES) {
      return {
        code: 'invalid-payload',
        field: 'jsonBody',
        ok: false,
        reason: 'Provider JSON body exceeds 64 KiB safety cap.',
      };
    }

    const strings: Array<{
      field: string;
      isUrlLikeKey: boolean;
      value: string;
    }> = [];
    try {
      collectStringsFromJson(req.jsonBody, 'jsonBody', strings);
    } catch {
      return {
        code: 'invalid-payload',
        field: 'jsonBody',
        ok: false,
        reason:
          'Provider JSON body exceeds nesting limit or contains forbidden keys.',
      };
    }

    for (const entry of strings) {
      const dlp = evaluateCamelAndSecretDlp(
        entry.value,
        req.taintState,
        entry.field
      );
      if (!dlp.ok) {
        return {
          code: dlp.code,
          field: dlp.field,
          ok: false,
          reason:
            'Sensitive token or over-encoded payload blocked in provider request body.',
          rule: dlp.rule,
        };
      }
      if (entry.isUrlLikeKey && /^https?:/i.test(entry.value.trim())) {
        delegatedUrls.add(entry.value.trim());
      }
    }
  }

  const checkedTargetUrls: string[] = [];
  for (const targetUrl of delegatedUrls) {
    const targetCheck = evaluateResearchUrlPolicy(targetUrl, orgPolicy, {
      channel: 'web-fetch',
      managedWorkspace: options?.managedWorkspace,
    });
    if (!targetCheck.ok) {
      return {
        code: 'delegated-target-denied',
        field: 'delegatedTargetUrls',
        ok: false,
        reason: `Delegated target URL failed web-fetch policy (${targetCheck.code}): ${targetCheck.reason}`,
      };
    }
    const targetDlp = evaluateCamelAndSecretDlp(
      targetCheck.canonicalUrl,
      req.taintState,
      'delegatedTargetUrls'
    );
    if (!targetDlp.ok) {
      return {
        code: targetDlp.code,
        field: targetDlp.field,
        ok: false,
        reason: 'Sensitive token blocked in delegated target URL.',
        rule: targetDlp.rule,
      };
    }
    checkedTargetUrls.push(targetCheck.canonicalUrl);
  }

  const digest = sha256HexSync(
    canonicalizeDeepResearchJson({
      channel: 'provider-call',
      delegatedTargetUrls: checkedTargetUrls.sort(),
      endpointUrl: endpointCheck.canonicalUrl,
      jsonBody: req.jsonBody ?? null,
      method: req.method,
      provider: req.provider,
      queryParams: req.queryParams ?? null,
    })
  );

  return {
    canonicalUrl: endpointCheck.canonicalUrl,
    channel: 'provider-call',
    checkedTargetUrls,
    hostname: endpointCheck.hostname,
    ok: true,
    requestDigestSha256: digest,
  };
}
