import { sha256HexSync } from '../../internal/edge-crypto';
import { isRecord } from '../../internal/engine-kit';
import { decodeUrlLayers } from '../../safety/untrusted';
import { strictJson, utf8Size } from '../canonical-json';
import type {
  OrgDeepResearchManagedPolicy,
  ResearchProviderKind,
  ResearchWorkspacePolicy,
} from './plan';
import {
  type ResearchUrlDecision,
  evaluateFetchUrl,
  evaluateProviderUrl,
} from './url-policy';

const MAX_BODY_DEPTH = 16;
const MAX_BODY_BYTES = 65_536;

/** What a run has read that must not leave through a request. */
export type ResearchTaintState = Readonly<{
  confidentialWorkspaceRead: boolean;
  taintedDocIds: readonly string[];
  taintedTokens: readonly string[];
}>;

type RequestBase = Readonly<{
  approvedPlanQueries?: readonly string[];
  approvedPlanUrls?: readonly string[];
  headers?: Readonly<Record<string, string>>;
  originKind: 'model-derived' | 'plan-pinned';
  taintState: ResearchTaintState;
}>;
type ProviderRequest = RequestBase &
  Readonly<{
    channel: 'provider-call';
    delegatedTargetUrls?: readonly string[];
    endpointUrl: string;
    jsonBody?: unknown;
    method: 'GET' | 'POST';
    provider: Exclude<ResearchProviderKind, 'web-fetch'>;
    queryParams?: Readonly<Record<string, string>>;
  }>;
type FetchRequest = RequestBase &
  Readonly<{ channel: 'web-fetch'; method: 'GET' | 'HEAD'; url: string }>;

/** A request that a run wants to send, before it is sent and at each redirect. */
export type ResearchEgressRequest = FetchRequest | ProviderRequest;

type LeakCode = 'camel-secret-exfiltration' | 'egress-over-encoded';
type Denial = Readonly<{
  code:
    | Extract<ResearchUrlDecision, { ok: false }>['code']
    | LeakCode
    | 'auth-header-forbidden'
    | 'camel-taint-egress-blocked'
    | 'delegated-target-denied'
    | 'invalid-payload';
  field?: string;
  ok: false;
  reason: string;
  rule?: string;
}>;
type EgressDecision =
  | Denial
  | Readonly<{
      canonicalUrl: string;
      channel: 'provider-call' | 'web-fetch';
      checkedTargetUrls: readonly string[];
      hostname: string;
      ok: true;
      requestDigestSha256: string;
    }>;

const CREDENTIAL_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-subscription-token',
]);
const URL_KEYS = new Set([
  'endpoint',
  'target_url',
  'targeturl',
  'url',
  'urls',
]);

const QUERY_KEYS = new Set(['q', 'queries', 'query']);
/** Objects of a provider call that hold other fields, as in an MCP tool call. */
const WRAPPER_KEYS = new Set(['arguments', 'params']);
/** How many fields a call may have after a confidential read, as a long list of harmless ones can spell a text. */
const MAX_PINNED_FIELDS = 16;
/** Each field that steers a provider, with the few values it may have. */
const STRUCTURAL_FIELD_RE =
  /^(?:(?:count|id|limit|max_results|num_results|numresults)=\d{1,3}|(?:include_answer|include_raw_content|onlymaincontent|stream)=(?:false|true)|formats=(?:html|links|markdown)|jsonrpc=2\.0|method=tools\/call|name=(?:web_)?search|search_depth=(?:advanced|basic)|type=(?:auto|fast|keyword|neural)|accept=(?:(?:[*]\/[*]|application\/json|text\/(?:event-stream|html|plain))(?:, ?|$)){1,4}|content-type=application\/json(?:; ?charset=utf-8)?)$/i;
const ENDPOINT_PATH_RE =
  /^\/(?:res\/)?(?:v\d\/)?(?:batch\/|web\/)?(?:answer|contents|crawl|extract|findSimilar|map|mcp|scrape|search)?$/;

/** The first rule that matches names the denial, so the order is part of the contract. */
const SECRET_RULES = Object.entries({
  'openai-key': /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/,
  'github-token': /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  'github-pat': /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  'slack-token': /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/,
  'aws-access-key': /\bAKIA[0-9A-Z]{16}\b/,
  'google-api-key': /\bAIza[0-9A-Za-z_-]{30,}\b/,
  'app-secret-key':
    /\b[a-z]{2,12}_(?:live|test|sec|priv)_[A-Za-z0-9_-]{12,}\b/i,
  'private-key-pem': /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  'jwt-token':
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  'ssn-pii': /\b(?!000|666|9\d\d)\d{3}-\d{2}-\d{4}\b/,
  'bearer-secret': /\bbearer\s+[A-Za-z0-9._~+/=-]{16,}\b/i,
});

/** Bytes that read as text, or null for anything else. */
const asPrintable = (bytes: string): string | null =>
  bytes && bytes.replace(/[^\t\n\r -~]/g, '').length / bytes.length >= 0.85
    ? bytes
    : null;

function decodeBase64(token: string): string | null {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(token)) return null;
  const standard = token.replaceAll('-', '+').replaceAll('_', '/');

  try {
    return asPrintable(
      atob(standard.padEnd(Math.ceil(standard.length / 4) * 4, '='))
    );
  } catch {
    return null;
  }
}

const decodeHex = (token: string): string | null =>
  token.length >= 16 && /^(?:[0-9a-fA-F]{2})+$/.test(token)
    ? asPrintable(
        token.replace(/../g, (hex) =>
          String.fromCharCode(Number.parseInt(hex, 16))
        )
      )
    : null;

/** The forms that a server could decode a text to. Null where it is encoded once more than that. */
const viewsOf = (raw: string): string[] | null =>
  decodeUrlLayers(raw)?.flatMap((layer) => [
    layer,
    ...layer
      .split(/[^A-Za-z0-9+/_=-]+/)
      .filter(({ length }) => length >= 12)
      .flatMap((token) => [decodeBase64(token), decodeHex(token)])
      .filter((view) => view !== null),
  ]) ?? null;

const compact = (text: string): string =>
  text.replace(/[\s._-]+/g, '').toLowerCase();

/** Names the secret, or the confidential text, that a value would carry out. */
function findLeak(
  value: string,
  { taintedTokens }: ResearchTaintState
): Readonly<{ code: LeakCode; rule: string }> | null {
  const leak = (rule: string) =>
    ({ code: 'camel-secret-exfiltration', rule }) as const;
  const views = viewsOf(value);
  const tokens = taintedTokens
    .map((token) => token.trim().toLowerCase())
    .filter(({ length }) => length >= 6);

  if (!views) {
    return {
      code: 'egress-over-encoded',
      rule: 'percent-encoding-depth-exceeded',
    };
  }
  for (const view of views) {
    const secret = SECRET_RULES.find(([, pattern]) => pattern.test(view));

    if (secret) return leak(secret[0]);
    for (const token of tokens) {
      const bare = compact(token);

      if (view.toLowerCase().includes(token)) {
        return leak('workspace-taint-token');
      }
      if (bare.length >= 8 && compact(view).includes(bare)) {
        return leak('workspace-taint-token-obfuscated');
      }
    }
  }

  return null;
}

/** One value of a request, with the lowercase names of the fields around it. */
type Leaf = Readonly<{
  field: string;
  names: readonly string[];
  value: unknown;
}>;

/** Every value in a body. An empty list or object is one too, as its name can carry a text. */
function listLeaves(
  value: unknown,
  field: string,
  names: readonly string[] = []
): Leaf[] {
  const leaves = Array.isArray(value)
    ? value.flatMap((item, i) => listLeaves(item, `${field}[${i}]`, names))
    : Object.entries(isRecord(value) ? value : {}).flatMap(([name, item]) =>
        listLeaves(item, `${field}.${name}`, [...names, name.toLowerCase()])
      );

  return leaves.length ? leaves : [{ field, names, value }];
}

const leavesOf = (
  fields: Iterable<readonly [string, string]>,
  path: string
): Leaf[] =>
  Array.from(fields, ([name, value]) => ({
    field: `${path}.${name}`,
    names: [name.toLowerCase()],
    value,
  }));

const isCredential = ({ names }: Leaf): boolean =>
  CREDENTIAL_HEADERS.has(names[0]);

/** After a confidential read, only what a person approved in the plan may leave. */
function findUnpinned(
  request: ResearchEgressRequest,
  headers: readonly Leaf[],
  body: readonly Leaf[],
  { allowedMcpEndpoints = [] }: OrgDeepResearchManagedPolicy
): string | null {
  const { approvedPlanQueries = [], approvedPlanUrls = [] } = request;

  if (!request.taintState.confidentialWorkspaceRead) return null;
  if (request.originKind !== 'plan-pinned') {
    return 'Model-derived outbound research egress is blocked after confidential workspace ingestion (CaMeL taint). Only human-approved plan-pinned queries or URLs may egress.';
  }
  const classify = ({ names, value }: Leaf) => {
    const name = names.at(-1) ?? '';

    if (names.slice(0, -1).some((outer) => !WRAPPER_KEYS.has(outer))) {
      return 'unpinned';
    }
    if (QUERY_KEYS.has(name) || URL_KEYS.has(name)) {
      const approved = QUERY_KEYS.has(name)
        ? approvedPlanQueries
        : approvedPlanUrls;

      return approved.some((item) => item === value) ? 'approved' : 'unpinned';
    }

    return STRUCTURAL_FIELD_RE.test(`${name}=${String(value)}`)
      ? 'structural'
      : 'unpinned';
  };
  // A credential header has a denial of its own.
  const hasUnpinnedHeader = headers.some(
    (leaf) => !isCredential(leaf) && classify(leaf) !== 'structural'
  );

  if (request.channel === 'web-fetch') {
    return approvedPlanUrls.includes(request.url) && !hasUnpinnedHeader
      ? null
      : 'Web-fetch URL is not pinned in the human-approved research plan.';
  }
  const { delegatedTargetUrls = [], endpointUrl, queryParams = {} } = request;
  // A person chose these addresses. A bad address has a denial of its own.
  const endpoint =
    URL.canParse(endpointUrl) &&
    ![...allowedMcpEndpoints, ...approvedPlanUrls].includes(endpointUrl)
      ? new URL(endpointUrl)
      : null;
  const carriers = [
    ...body,
    ...leavesOf(Object.entries(queryParams), 'queryParams'),
    ...leavesOf(endpoint?.searchParams ?? [], 'endpointUrl'),
    ...delegatedTargetUrls.flatMap((url) => leavesOf([['url', url]], 'target')),
  ].map(classify);
  const isPinned =
    !hasUnpinnedHeader &&
    (!endpoint ||
      (!endpoint.hash && ENDPOINT_PATH_RE.test(endpoint.pathname))) &&
    carriers.length <= MAX_PINNED_FIELDS &&
    carriers.includes('approved') &&
    !carriers.includes('unpinned');

  return isPinned
    ? null
    : 'Provider payload is not pinned in the human-approved research plan.';
}

const refuse = (
  code: Denial['code'],
  reason: string,
  field?: string,
  rule?: string
): Denial => ({
  code,
  ...(field === undefined ? {} : { field }),
  ok: false,
  reason,
  ...(rule === undefined ? {} : { rule }),
});

/** Checks the size and shape of a body, and lists its values. */
function readBody(jsonBody: unknown): Denial | Leaf[] {
  if (jsonBody === undefined) return [];
  try {
    const size = utf8Size(strictJson(jsonBody, { maxDepth: MAX_BODY_DEPTH }));

    return size > MAX_BODY_BYTES
      ? refuse(
          'invalid-payload',
          'Provider JSON body exceeds 64 KiB safety cap.',
          'jsonBody'
        )
      : listLeaves(jsonBody, 'jsonBody');
  } catch {
    return refuse(
      'invalid-payload',
      'Provider JSON body failed canonical safety validation.',
      'jsonBody'
    );
  }
}

/** Decides whether a request of a run may leave. It checks the plan after a confidential read, the address, and every value for secrets. */
export function evaluateResearchEgressRequest(
  request: ResearchEgressRequest,
  orgPolicy: OrgDeepResearchManagedPolicy,
  options?: Readonly<{ managedWorkspace?: ResearchWorkspacePolicy }>
): EgressDecision {
  const workspace = options?.managedWorkspace;
  const denyLeak = (
    leaves: ReadonlyArray<Pick<Leaf, 'field' | 'value'>>,
    reason: string
  ): Denial | null => {
    for (const { field, value } of leaves) {
      const leak =
        typeof value === 'string' && findLeak(value, request.taintState);

      if (leak) return refuse(leak.code, reason, field, leak.rule);
    }

    return null;
  };
  const headers = leavesOf(Object.entries(request.headers ?? {}), 'headers');
  const body = readBody(
    request.channel === 'provider-call' ? request.jsonBody : undefined
  );
  const leaves = Array.isArray(body) ? body : [];
  const unpinned = findUnpinned(request, headers, leaves, orgPolicy);

  if (unpinned) return refuse('camel-taint-egress-blocked', unpinned);
  for (const header of headers) {
    if (isCredential(header)) {
      return refuse(
        'auth-header-forbidden',
        'Untrusted research requests cannot supply auth or cookie headers; transport attaches pinned provider credentials.',
        header.field
      );
    }
    const denial = denyLeak(
      [header],
      'Sensitive token or over-encoded payload blocked in egress header.'
    );

    if (denial) return denial;
  }
  if (request.channel === 'web-fetch') {
    const target = evaluateFetchUrl(request.url, orgPolicy, workspace);

    if (!target.ok) return target;
    const { canonicalUrl, hostname } = target;

    return (
      denyLeak(
        [{ field: 'url', value: canonicalUrl }],
        'Sensitive token or over-encoded payload blocked in outbound fetch URL.'
      ) ?? {
        canonicalUrl,
        channel: 'web-fetch',
        checkedTargetUrls: [canonicalUrl],
        hostname,
        ok: true,
        requestDigestSha256: sha256HexSync(
          strictJson({
            channel: 'web-fetch',
            method: request.method,
            url: canonicalUrl,
          })
        ),
      }
    );
  }

  const { jsonBody, method, provider, queryParams } = request;
  const endpoint = evaluateProviderUrl(
    request.endpointUrl,
    orgPolicy,
    provider,
    workspace
  );

  if (!endpoint.ok) return endpoint;
  const { canonicalUrl, hostname } = endpoint;
  const denial =
    denyLeak(
      [{ field: 'endpointUrl', value: canonicalUrl }],
      'Sensitive token blocked in provider endpoint URL.'
    ) ??
    denyLeak(
      leavesOf(Object.entries(queryParams ?? {}), 'queryParams'),
      'Sensitive token or over-encoded payload blocked in provider query parameter.'
    );

  if (denial) return denial;
  if (!Array.isArray(body)) return body;
  const bodyDenial = denyLeak(
    leaves,
    'Sensitive token or over-encoded payload blocked in provider request body.'
  );

  if (bodyDenial) return bodyDenial;
  const targets = new Set(request.delegatedTargetUrls);
  const checkedTargetUrls: string[] = [];

  for (const { names, value } of leaves) {
    if (
      typeof value === 'string' &&
      value.trim() &&
      names.some((name) => URL_KEYS.has(name))
    ) {
      targets.add(value.trim());
    }
  }
  for (const url of targets) {
    const target = evaluateFetchUrl(url, orgPolicy, workspace);

    if (!target.ok) {
      return refuse(
        'delegated-target-denied',
        `Delegated target URL failed web-fetch policy (${target.code}): ${target.reason}`,
        'delegatedTargetUrls'
      );
    }
    const leak = denyLeak(
      [{ field: 'delegatedTargetUrls', value: target.canonicalUrl }],
      'Sensitive token blocked in delegated target URL.'
    );

    if (leak) return leak;
    checkedTargetUrls.push(target.canonicalUrl);
  }
  checkedTargetUrls.sort();

  return {
    canonicalUrl,
    channel: 'provider-call',
    checkedTargetUrls,
    hostname,
    ok: true,
    requestDigestSha256: sha256HexSync(
      strictJson({
        channel: 'provider-call',
        delegatedTargetUrls: checkedTargetUrls,
        endpointUrl: canonicalUrl,
        jsonBody: jsonBody ?? null,
        method,
        provider,
        queryParams: queryParams ?? null,
      })
    ),
  };
}
