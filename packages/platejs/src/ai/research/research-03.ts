import { sha256HexSync } from '../../internal/edge-crypto';
import {
  canonicalizeDeepResearchJson,
  DEEP_RESEARCH_EXTRACTOR_VERSION,
  DEEP_RESEARCH_MAX_JSON_BYTES,
  DEEP_RESEARCH_MAX_JSON_DEPTH,
  type DeepResearchManagedWorkspaceBridge,
  FORBIDDEN_UNTRUSTED_HEADERS,
  HEX_32_PATTERN,
  type OrgDeepResearchManagedPolicy,
  PROTOTYPE_KEYS,
  type ResearchEgressDecision,
  type ResearchEgressRequest,
  type ResearchReportDraft,
  utf8Bytes,
} from './research-01';
import {
  evaluateCamelAndSecretDlp,
  evaluateResearchUrlPolicy,
} from './research-02';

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

function isInvisibleResearchCodePoint(cp: number): boolean {
  return (
    cp === 0x00_ad ||
    cp === 0x03_4f ||
    cp === 0x06_1c ||
    cp === 0x11_5f ||
    cp === 0x11_60 ||
    cp === 0x17_b4 ||
    cp === 0x17_b5 ||
    cp === 0x18_0e ||
    (cp >= 0x20_0b && cp <= 0x20_0f) ||
    (cp >= 0x20_2a && cp <= 0x20_2e) ||
    (cp >= 0x20_60 && cp <= 0x20_6f) ||
    cp === 0xfe_ff ||
    cp === 0xff_a0 ||
    (cp >= 0xe_00_00 && cp <= 0xe_00_7f)
  );
}

/** Removes zero-width and bidi control characters from captured web or quote text. */
export function stripInvisibleResearchChars(input: string): string {
  let out = '';
  for (const ch of input) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isInvisibleResearchCodePoint(cp)) continue;
    out += ch;
  }
  return out;
}

/** Canonicalizes whitespace and strips invisible characters so quote matching is deterministic. */
export function normalizeResearchQuoteText(input: string): string {
  return stripInvisibleResearchChars(input).replace(/\s+/g, ' ').trim();
}

/** Strips scripts, hidden HTML blocks, and tags from fetched HTML and hashes the canonical text. */
export function extractCleanWebText(rawHtmlOrText: string): Readonly<{
  byteLength: number;
  canonicalText: string;
  contentSha256: string;
  extractorVersion: string;
  strippedHiddenBlocks: number;
}> {
  let strippedHiddenBlocks = 0;
  let text = rawHtmlOrText;

  // Strip HTML comments
  text = text.replace(/<!--[\s\S]*?-->/g, () => {
    strippedHiddenBlocks += 1;
    return ' ';
  });

  // Strip executable/style/template blocks
  text = text.replace(
    /<(script|style|noscript|template|iframe|svg)\b[^>]*>[\s\S]*?<\/\1>/gi,
    () => {
      strippedHiddenBlocks += 1;
      return ' ';
    }
  );

  // Strip hidden HTML elements (hidden attr, aria-hidden="true", CSS hiding)
  text = text.replace(
    /<([a-z][a-z0-9-]*)\b([^>]*)>([\s\S]*?)<\/\1>/gi,
    (full, _tag: string, attrs: string) => {
      const normalizedAttrs = attrs.toLowerCase();
      const isHiddenAttr =
        /\bhidden(?:\s*=|\s|$)/i.test(normalizedAttrs) ||
        /\baria-hidden\s*=\s*["']?true["']?/i.test(normalizedAttrs);
      const isHiddenCss =
        /style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?(?:\s|;|"|'|$)|font-size\s*:\s*0(?:\.0+)?(?:px|em|rem|%)?(?:\s|;|"|'|$)|color\s*:\s*transparent)/i.test(
          normalizedAttrs
        );
      if (isHiddenAttr || isHiddenCss) {
        strippedHiddenBlocks += 1;
        return ' ';
      }
      return full;
    }
  );

  // Strip remaining HTML tags
  text = text.replace(/<[^>]+>/g, ' ');

  // Decode standard HTML entities
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");

  // Strip invisible/bidi/tag chars FIRST (no destructive NFKC)
  const canonicalText = normalizeResearchQuoteText(text);
  return {
    byteLength: utf8Bytes(rawHtmlOrText).length,
    canonicalText,
    contentSha256: sha256HexSync(canonicalText),
    extractorVersion: DEEP_RESEARCH_EXTRACTOR_VERSION,
    strippedHiddenBlocks,
  };
}

/** Wraps untrusted web text in a nonce-delimited envelope with source metadata for safe synthesis. */
export function spotlightWebContent(
  rawOrCanonicalText: string,
  nonceHex32: string,
  meta: Readonly<{
    contentSha256: string;
    sourceId: string;
    url: string;
  }>
): Readonly<{
  closeDelimiter: string;
  nonce: string;
  openDelimiter: string;
  sanitizedBreakouts: number;
  spotlightedText: string;
}> {
  if (!HEX_32_PATTERN.test(nonceHex32)) {
    throw new Error(
      'spotlightWebContent requires a 32-character lowercase hex CSPRNG nonce.'
    );
  }

  // Strip invisible chars FIRST so split delimiter tokens cannot reassemble after stripping
  let body = stripInvisibleResearchChars(rawOrCanonicalText);
  let sanitizedBreakouts = 0;

  body = body.replace(/<<<|>>>|END_UNTRUSTED_WEB|UNTRUSTED_WEB/gi, () => {
    sanitizedBreakouts += 1;
    return '[REDACTED_DELIMITER]';
  });

  const openDelimiter = `<<<UNTRUSTED_WEB_${nonceHex32}>>>`;
  const closeDelimiter = `<<<END_UNTRUSTED_WEB_${nonceHex32}>>>`;
  const safeHeader = `source=${meta.sourceId} url=${meta.url} sha256=${meta.contentSha256} trust=untrusted-web`;
  const spotlightedText = `${openDelimiter}\n${safeHeader}\n${body}\n${closeDelimiter}`;

  return {
    closeDelimiter,
    nonce: nonceHex32,
    openDelimiter,
    sanitizedBreakouts,
    spotlightedText,
  };
}

/** Extracts currency, percentage, and numeric figures used to detect unsupported numeric claims. */
export function extractNumericTokens(text: string): readonly string[] {
  const matches =
    text.match(
      /(?<![A-Za-z0-9_])(?:[$€£¥])?\d+(?:[.,]\d+)?(?:%|[KMBT](?![A-Za-z0-9_]))?(?![A-Za-z0-9_])/g
    ) ?? [];
  const unique = new Set<string>();
  for (const m of matches) {
    unique.add(m);
  }
  return [...unique];
}

/** Computes the canonical SHA-256 digest of a research report draft. */
export function computeResearchReportDigestSha256(
  report: ResearchReportDraft
): string {
  return sha256HexSync(
    canonicalizeDeepResearchJson({
      claims: report.claims.map((c) => ({
        citationKeys: [...c.citationKeys].sort(),
        claimId: c.claimId,
        text: normalizeResearchQuoteText(c.text),
      })),
      summary: normalizeResearchQuoteText(report.summary),
      title: normalizeResearchQuoteText(report.title),
    })
  );
}
