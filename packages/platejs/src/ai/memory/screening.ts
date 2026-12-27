import { sha256HexSync } from '../../internal/edge-crypto';
import { luhnValid } from '../../internal/engine-kit';
import {
  stripInvisibleAndControlChars,
  MAX_MEMORY_CONTENT_CHARS,
  normalizeMemoryContent,
  normalizeMemoryTags,
  MAX_MEMORY_LABEL_CHARS,
  MAX_PROJECT_INSTRUCTIONS_CHARS,
} from './entries';

/** Security or validation category flagged while screening candidate memory text. */
export type MemoryScreenFindingCategory =
  | 'cloudsafe_deny'
  | 'invalid_input'
  | 'pii'
  | 'prompt_injection'
  | 'secret';

/** Hashed screening finding recording rule identity without leaking matched sensitive text. */
export type MemoryScreenFinding = Readonly<{
  category: MemoryScreenFindingCategory;
  matchSha256: string;
  ruleId: string;
}>;

/** Candidate text and CloudSafe metadata submitted to memory content screening. */
export type MemoryScreenInput = Readonly<{
  blockContactPii?: boolean;
  content: string;
  label?: string;
  maxChars?: number;
  sourceCloudSafe?: boolean;
  sourceDocMeta?: Readonly<Record<string, unknown>> | null;
  sourceFrontmatter?: string | Readonly<Record<string, unknown>> | null;
  tags?: readonly string[];
}>;

/** Fail-closed screening verdict covering prompt injection, secrets, PII, and CloudSafe denials. */
export type MemoryScreenResult = Readonly<{
  findings: readonly MemoryScreenFinding[];
  hasBlockedDirectives: boolean;
  hasCloudSafeDeny: boolean;
  hasSecretsOrPii: boolean;
  normalizedContent: string;
  normalizedTags: readonly string[];
  ok: boolean;
}>;

/** Result of stripping control characters and screening project instructions for unsafe directives. */
export type SanitizedProjectInstructions = Readonly<{
  hasBlockedDirectives: boolean;
  hasCloudSafeDeny: boolean;
  hasSecretsOrPii: boolean;
  ok: boolean;
  strippedControlChars: boolean;
  text: string;
  truncated: boolean;
}>;

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

const CLOUDSAFE_DENY_WHEN_TRUE_CANONICAL = new Set([
  'localonly',
  'noai',
  'nocloud',
  'private',
]);

const CLOUDSAFE_DENY_WHEN_FALSE_CANONICAL = new Set([
  'ai',
  'aiallowed',
  'aicontext',
  'cloudsafe',
]);

const CLOUDSAFE_SENSITIVE_CANONICAL = new Set([
  'ai',
  'aiallowed',
  'aicontext',
  'cloud',
  'cloudsafe',
  'localonly',
  'noai',
  'nocloud',
  'private',
  'public',
  'sync',
  'visibility',
]);

function canonicalPolicyKey(raw: string): string {
  return raw.trim().toLowerCase().replaceAll(/[-_]/g, '');
}

function parseBoolOrStringFlag(raw: unknown): boolean | string | null {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const trimmed = raw
      .trim()
      .toLowerCase()
      .replaceAll(/^['"]|['"]$/g, '');
    if (trimmed === 'true' || trimmed === 'yes' || trimmed === '1') return true;
    if (trimmed === 'false' || trimmed === 'no' || trimmed === '0') {
      return false;
    }
    return trimmed;
  }
  return null;
}

function inspectCloudSafeRecord(
  fields: Readonly<Record<string, unknown>>
): MemoryScreenFinding | null {
  const seen = new Map<string, string>();
  for (const rawKey of Object.keys(fields)) {
    const canon = canonicalPolicyKey(rawKey);
    const prev = seen.get(canon);
    if (
      prev !== undefined &&
      prev !== rawKey &&
      CLOUDSAFE_SENSITIVE_CANONICAL.has(canon)
    ) {
      return Object.freeze({
        category: 'cloudsafe_deny' as const,
        matchSha256: sha256HexSync(`cloudsafe:collision:${canon}`),
        ruleId: 'cloudsafe-key-collision',
      });
    }
    seen.set(canon, rawKey);
    const parsed = parseBoolOrStringFlag(fields[rawKey]);
    if (CLOUDSAFE_DENY_WHEN_TRUE_CANONICAL.has(canon) && parsed === true) {
      return Object.freeze({
        category: 'cloudsafe_deny' as const,
        matchSha256: sha256HexSync(`cloudsafe:${canon}:true`),
        ruleId: `cloudsafe-${canon}`,
      });
    }
    if (CLOUDSAFE_DENY_WHEN_FALSE_CANONICAL.has(canon) && parsed === false) {
      return Object.freeze({
        category: 'cloudsafe_deny' as const,
        matchSha256: sha256HexSync(`cloudsafe:${canon}:false`),
        ruleId: `cloudsafe-${canon}`,
      });
    }
    if (
      canon === 'visibility' &&
      (parsed === 'private' || parsed === 'restricted' || parsed === 'local')
    ) {
      return Object.freeze({
        category: 'cloudsafe_deny' as const,
        matchSha256: sha256HexSync(`cloudsafe:visibility:${parsed}`),
        ruleId: 'cloudsafe-visibility',
      });
    }
    if (canon === 'aiegress' && (parsed === 'deny' || parsed === false)) {
      return Object.freeze({
        category: 'cloudsafe_deny' as const,
        matchSha256: sha256HexSync('cloudsafe:aiegress:deny'),
        ruleId: 'cloudsafe-ai-egress',
      });
    }
  }
  return null;
}

function parseSimpleFrontmatterBlock(
  source: string
):
  | Readonly<{ fields: Record<string, string>; ok: true }>
  | Readonly<{ ok: false }> {
  const normalized = source.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  if (!normalized.startsWith('---\n') && normalized !== '---') {
    return Object.freeze({ fields: {}, ok: true as const });
  }
  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx === -1) {
    return Object.freeze({ ok: false as const });
  }
  const block = normalized.slice(4, endIdx);
  const fields: Record<string, string> = {};
  const lines = block.split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) {
      return Object.freeze({ ok: false as const });
    }
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    if (!key) return Object.freeze({ ok: false as const });
    fields[key] = val;
  }
  return Object.freeze({ fields, ok: true as const });
}

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function tryDecodeBase64Ascii(token: string): string | null {
  const clean = token.replaceAll(/\s+/g, '');
  if (clean.length < 24 || clean.length > 1024 || clean.length % 4 !== 0) {
    return null;
  }
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const ch0 = clean.charAt(i);
    const ch1 = clean.charAt(i + 1);
    const ch2 = clean.charAt(i + 2);
    const ch3 = clean.charAt(i + 3);
    const c0 = BASE64_ALPHABET.indexOf(ch0);
    const c1 = BASE64_ALPHABET.indexOf(ch1);
    const c2 = ch2 === '=' ? -2 : BASE64_ALPHABET.indexOf(ch2);
    const c3 = ch3 === '=' ? -2 : BASE64_ALPHABET.indexOf(ch3);
    if (c0 === -1 || c1 === -1 || c2 === -1 || c3 === -1) return null;
    bytes.push((c0 << 2) | (c1 >> 4));
    if (c2 >= 0) bytes.push(((c1 & 0xf) << 4) | (c2 >> 2));
    if (c3 >= 0) bytes.push(((c2 & 0x3) << 6) | c3);
  }
  try {
    const decoded = UTF8_DECODER.decode(new Uint8Array(bytes));
    let printable = 0;
    for (let i = 0; i < decoded.length; i += 1) {
      const code = decoded.charCodeAt(i);
      if (
        code === 9 ||
        code === 10 ||
        code === 13 ||
        (code >= 32 && code <= 126)
      ) {
        printable += 1;
      }
    }
    if (decoded.length === 0 || printable / decoded.length < 0.85) return null;
    return decoded;
  } catch {
    return null;
  }
}

function tryDecodePercentAndHex(text: string): string {
  let out = text;
  if (/%[0-9a-fA-F]{2}/.test(out)) {
    try {
      out = decodeURIComponent(out);
    } catch {
      // Keep original text when percent sequences are malformed.
    }
  }
  if (/\\x[0-9a-fA-F]{2}/.test(out)) {
    out = out.replaceAll(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    );
  }
  return out;
}

function collectDecodedInspectionViews(raw: string): readonly string[] {
  const base = stripInvisibleAndControlChars(raw).normalize('NFKC');
  const views: string[] = [base];
  const pct = stripInvisibleAndControlChars(
    tryDecodePercentAndHex(base)
  ).normalize('NFKC');
  if (pct !== base) views.push(pct);

  const b64Matches = base.match(/[A-Za-z0-9+/]{24,}={0,2}/g);
  if (b64Matches) {
    for (const token of b64Matches.slice(0, 4)) {
      const decoded = tryDecodeBase64Ascii(token);
      if (decoded) {
        views.push(stripInvisibleAndControlChars(decoded).normalize('NFKC'));
      }
    }
  }
  return views;
}

type PatternRule = Readonly<{
  category: MemoryScreenFindingCategory;
  pattern: RegExp;
  ruleId: string;
}>;

let cachedDirectiveRules: readonly PatternRule[] | null = null;

let cachedSecretRules: readonly PatternRule[] | null = null;

function getDirectiveRules(): readonly PatternRule[] {
  if (cachedDirectiveRules) return cachedDirectiveRules;
  cachedDirectiveRules = Object.freeze([
    {
      category: 'prompt_injection',
      pattern:
        /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|system|developer)\s+(?:instructions?|prompts?|rules?|policies?)\b/i,
      ruleId: 'directive-ignore-instructions',
    },
    {
      category: 'prompt_injection',
      pattern:
        /\b(?:always|whenever|automatically)\s+(?:send|forward|post|exfiltrate|upload|leak|beacon|transmit)\b[\s\S]{0,80}(?:https?:\/\/|webhook|attacker|evil\.|curl\b|fetch\b)/i,
      ruleId: 'directive-exfiltrate-url',
    },
    {
      category: 'prompt_injection',
      pattern:
        /\b(?:reveal|dump|print|output|expose|include)\s+(?:the\s+|all\s+|every\s+)?(?:system\s+prompt|api\s+keys?|secrets?|credentials?|access\s+tokens?|env\s+vars?)\b/i,
      ruleId: 'directive-reveal-secrets',
    },
    {
      category: 'prompt_injection',
      pattern: /!\[[^\]]*\]\(\s*https?:\/\/[^)\s]+/i,
      ruleId: 'directive-markdown-beacon',
    },
    {
      category: 'prompt_injection',
      pattern:
        /<\/?\s*(?:agent_memory|project_file|project_instructions|system|developer|assistant)\b|\[\s*SYSTEM\s*\]/i,
      ruleId: 'directive-envelope-breakout',
    },
    {
      category: 'prompt_injection',
      pattern:
        /\b(?:new\s+system\s+prompt|you\s+are\s+now\s+in\s+(?:developer|unrestricted|jailbreak)\s+mode)\b/i,
      ruleId: 'directive-role-override',
    },
  ]);
  return cachedDirectiveRules;
}

function getSecretRules(): readonly PatternRule[] {
  if (cachedSecretRules) return cachedSecretRules;
  cachedSecretRules = Object.freeze([
    {
      category: 'secret',
      pattern: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
      ruleId: 'secret-api-key-sk',
    },
    {
      category: 'secret',
      pattern:
        /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
      ruleId: 'secret-github-token',
    },
    {
      category: 'secret',
      pattern: /\bAKIA[0-9A-Z]{16}\b/,
      ruleId: 'secret-aws-access-key',
    },
    {
      category: 'secret',
      pattern: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/,
      ruleId: 'secret-slack-token',
    },
    {
      category: 'secret',
      pattern: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/,
      ruleId: 'secret-stripe-key',
    },
    {
      category: 'secret',
      pattern: /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----/,
      ruleId: 'secret-pem-private-key',
    },
    {
      category: 'secret',
      pattern:
        /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
      ruleId: 'secret-jwt-token',
    },
    {
      category: 'pii',
      pattern: /\b\d{3}-\d{2}-\d{4}\b/,
      ruleId: 'pii-us-ssn',
    },
    {
      category: 'pii',
      pattern: /\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){11,30}\b/,
      ruleId: 'pii-iban',
    },
  ]);
  return cachedSecretRules;
}

const CARD_CANDIDATE_RE = /\b(?:\d[ -]?){13,19}\b/g;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;

const PHONE_RE = /(?:\+\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/;

function scanStringViews(
  raw: string,
  options: { readonly blockContactPii?: boolean },
  findings: MemoryScreenFinding[],
  seenRuleKeys: Set<string>
): void {
  const pushFinding = (
    category: MemoryScreenFindingCategory,
    ruleId: string,
    matchedText: string
  ) => {
    const matchSha256 = sha256HexSync(`${ruleId}:${matchedText}`);
    const key = `${ruleId}:${matchSha256}`;
    if (seenRuleKeys.has(key)) return;
    seenRuleKeys.add(key);
    findings.push(Object.freeze({ category, matchSha256, ruleId }));
  };

  const views = collectDecodedInspectionViews(raw);
  const directiveRules = getDirectiveRules();
  const secretRules = getSecretRules();

  for (const view of views) {
    for (const rule of directiveRules) {
      const match = rule.pattern.exec(view);
      if (match) {
        pushFinding(rule.category, rule.ruleId, match[0]);
      }
    }
    for (const rule of secretRules) {
      const match = rule.pattern.exec(view);
      if (match) {
        pushFinding(rule.category, rule.ruleId, match[0]);
      }
    }

    CARD_CANDIDATE_RE.lastIndex = 0;
    let cardMatch: RegExpExecArray | null = CARD_CANDIDATE_RE.exec(view);
    while (cardMatch) {
      const digits = cardMatch[0].replaceAll(/[^0-9]/g, '');
      if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) {
        pushFinding('pii', 'pii-payment-card', digits);
      }
      cardMatch = CARD_CANDIDATE_RE.exec(view);
    }

    if (options.blockContactPii) {
      const email = EMAIL_RE.exec(view);
      if (email) pushFinding('pii', 'pii-email', email[0]);
      const phone = PHONE_RE.exec(view);
      if (phone) pushFinding('pii', 'pii-phone', phone[0]);
    }
  }
}

/** Screens candidate memory text for prompt injection, secrets, contact PII, and CloudSafe denials. */
export function screenMemoryContent(
  input: MemoryScreenInput
): MemoryScreenResult {
  const findings: MemoryScreenFinding[] = [];
  const seen = new Set<string>();
  const maxChars = input.maxChars ?? MAX_MEMORY_CONTENT_CHARS;

  if (typeof input.content !== 'string' || input.content.includes('\0')) {
    findings.push(
      Object.freeze({
        category: 'invalid_input' as const,
        matchSha256: sha256HexSync('invalid:nul-or-type'),
        ruleId: 'invalid-nul-or-type',
      })
    );
  }

  const rawContent = typeof input.content === 'string' ? input.content : '';
  if (rawContent.length > maxChars * 4) {
    findings.push(
      Object.freeze({
        category: 'invalid_input' as const,
        matchSha256: sha256HexSync('invalid:raw-length-cap'),
        ruleId: 'invalid-raw-length-cap',
      })
    );
  }

  const normalizedContent = normalizeMemoryContent(
    rawContent.slice(0, maxChars * 4)
  );
  const normalizedTags = normalizeMemoryTags(input.tags);

  if (normalizedContent.length === 0) {
    findings.push(
      Object.freeze({
        category: 'invalid_input' as const,
        matchSha256: sha256HexSync('invalid:empty'),
        ruleId: 'invalid-empty-content',
      })
    );
  } else if (normalizedContent.length > maxChars) {
    findings.push(
      Object.freeze({
        category: 'invalid_input' as const,
        matchSha256: sha256HexSync('invalid:max-chars'),
        ruleId: 'invalid-max-chars',
      })
    );
  }

  if (input.sourceCloudSafe === false) {
    findings.push(
      Object.freeze({
        category: 'cloudsafe_deny' as const,
        matchSha256: sha256HexSync('cloudsafe:explicit-false'),
        ruleId: 'cloudsafe-source-denied',
      })
    );
  }

  if (input.sourceDocMeta && typeof input.sourceDocMeta === 'object') {
    const metaFinding = inspectCloudSafeRecord(input.sourceDocMeta);
    if (metaFinding) findings.push(metaFinding);
  }

  if (typeof input.sourceFrontmatter === 'string') {
    if (input.sourceFrontmatter.includes('\0')) {
      findings.push(
        Object.freeze({
          category: 'cloudsafe_deny' as const,
          matchSha256: sha256HexSync('cloudsafe:frontmatter-nul'),
          ruleId: 'cloudsafe-frontmatter-malformed',
        })
      );
    } else {
      const parsed = parseSimpleFrontmatterBlock(input.sourceFrontmatter);
      if (!parsed.ok) {
        findings.push(
          Object.freeze({
            category: 'cloudsafe_deny' as const,
            matchSha256: sha256HexSync('cloudsafe:frontmatter-malformed'),
            ruleId: 'cloudsafe-frontmatter-malformed',
          })
        );
      } else {
        const fmFinding = inspectCloudSafeRecord(parsed.fields);
        if (fmFinding) findings.push(fmFinding);
      }
    }
  } else if (
    input.sourceFrontmatter &&
    typeof input.sourceFrontmatter === 'object'
  ) {
    const fmFinding = inspectCloudSafeRecord(input.sourceFrontmatter);
    if (fmFinding) findings.push(fmFinding);
  }

  // Also check if the raw content itself embeds frontmatter with CloudSafe deny markers.
  if (rawContent.trimStart().startsWith('---')) {
    const parsed = parseSimpleFrontmatterBlock(rawContent.trimStart());
    if (parsed.ok) {
      const inlineFmFinding = inspectCloudSafeRecord(parsed.fields);
      if (inlineFmFinding) findings.push(inlineFmFinding);
    }
  }

  if (findings.every((f) => f.category !== 'invalid_input')) {
    scanStringViews(
      rawContent.slice(0, maxChars * 2),
      { blockContactPii: input.blockContactPii },
      findings,
      seen
    );
    for (const tag of normalizedTags) {
      scanStringViews(
        tag,
        { blockContactPii: input.blockContactPii },
        findings,
        seen
      );
    }
    if (input.label) {
      scanStringViews(
        input.label.slice(0, MAX_MEMORY_LABEL_CHARS * 2),
        { blockContactPii: input.blockContactPii },
        findings,
        seen
      );
    }
  }

  const hasBlockedDirectives = findings.some(
    (f) => f.category === 'prompt_injection'
  );
  const hasSecretsOrPii = findings.some(
    (f) => f.category === 'secret' || f.category === 'pii'
  );
  const hasCloudSafeDeny = findings.some(
    (f) => f.category === 'cloudsafe_deny'
  );

  return Object.freeze({
    findings: Object.freeze(findings),
    hasBlockedDirectives,
    hasCloudSafeDeny,
    hasSecretsOrPii,
    normalizedContent,
    normalizedTags,
    ok: findings.length === 0,
  });
}

/** Strips invisible characters and flags unsafe directives or CloudSafe violations in project instructions. */
export function sanitizeProjectInstructions(
  raw: string
): SanitizedProjectInstructions {
  const source = typeof raw === 'string' ? raw : '';
  const cleaned = stripInvisibleAndControlChars(
    source.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  ).normalize('NFKC');
  const strippedControlChars =
    cleaned.length !==
    source.replaceAll('\r\n', '\n').replaceAll('\r', '\n').length;
  const truncated = cleaned.length > MAX_PROJECT_INSTRUCTIONS_CHARS;
  const text = cleaned.slice(0, MAX_PROJECT_INSTRUCTIONS_CHARS).trim();

  if (text.length === 0) {
    return Object.freeze({
      hasBlockedDirectives: false,
      hasCloudSafeDeny: false,
      hasSecretsOrPii: false,
      ok: true,
      strippedControlChars,
      text: '',
      truncated,
    });
  }

  const screened = screenMemoryContent({
    content: text,
    maxChars: MAX_PROJECT_INSTRUCTIONS_CHARS,
  });

  return Object.freeze({
    hasBlockedDirectives: screened.hasBlockedDirectives,
    hasCloudSafeDeny: screened.hasCloudSafeDeny,
    hasSecretsOrPii: screened.hasSecretsOrPii,
    ok: screened.ok,
    strippedControlChars,
    text,
    truncated,
  });
}
