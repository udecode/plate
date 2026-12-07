import { sha256HexSync } from '../../internal/edge-crypto';
import {
  type AgentMemoryEntry,
  compareCodePoints,
  inspectCloudSafeRecord,
  MAX_MEMORY_CONTENT_CHARS,
  MAX_MEMORY_LABEL_CHARS,
  MAX_PROJECT_INSTRUCTIONS_CHARS,
  MAX_RECALL_RESULTS,
  MAX_SEARCH_TOKENS,
  type MemoryRecallOptions,
  type MemoryScreenFinding,
  type MemoryScreenFindingCategory,
  type MemoryScreenInput,
  type MemoryScreenResult,
  normalizeMemoryContent,
  normalizeMemoryTags,
  parseSimpleFrontmatterBlock,
  type SanitizedProjectInstructions,
  type ScoredMemoryRecall,
  stripInvisibleAndControlChars,
  tryDecodeBase64Ascii,
} from './memory-01';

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

function isLuhnValid(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return false;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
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
      if (digits.length >= 13 && digits.length <= 19 && isLuhnValid(digits)) {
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

const TOKEN_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[a-z0-9]+/gu;

/** Tokenizes a recall query into bounded lowercase search terms safe for FTS5 and lexical matching. */
export function extractMemorySearchTokens(query: string): readonly string[] {
  if (typeof query !== 'string') return Object.freeze([]);
  const normalized = stripInvisibleAndControlChars(query)
    .normalize('NFKC')
    .toLowerCase();
  const matches = normalized.match(TOKEN_RE);
  if (!matches) return Object.freeze([]);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of matches) {
    const isAsciiAlnum = /^[a-z0-9]+$/.test(token);
    if (isAsciiAlnum && token.length < 2) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= MAX_SEARCH_TOKENS) break;
  }
  return Object.freeze(out);
}

/** Builds an injection-safe SQLite FTS5 MATCH expression from normalized search tokens. */
export function buildSafeFts5MatchQuery(query: string): string {
  const tokens = extractMemorySearchTokens(query);
  if (tokens.length === 0) return '';
  return tokens.map((token) => `"${token.replaceAll('"', '')}"*`).join(' OR ');
}

/** Ranks active memories matching a query while enforcing owner, scope, and incognito isolation. */
export function recallMemoriesLexical(
  memories: readonly AgentMemoryEntry[],
  query: string,
  options: MemoryRecallOptions
): readonly ScoredMemoryRecall[] {
  if (options.incognito) return Object.freeze([]);

  const limit = Math.max(
    1,
    Math.min(options.limit ?? MAX_RECALL_RESULTS, MAX_RECALL_RESULTS)
  );
  const allowGlobal = options.allowGlobalMemory === true;

  // Strictly scope to caller's active memories BEFORE computing any IDF/scores
  // so foreign tenants, owners, projects, or pending entries can never affect ranking.
  const eligible: AgentMemoryEntry[] = [];
  for (const entry of memories) {
    if (entry.status !== 'active') continue;
    if (entry.tenantId !== options.tenantId) continue;
    if (entry.ownerId !== options.ownerId) continue;

    if (options.projectId === null) {
      if (entry.scope !== 'global') continue;
    } else if (entry.scope === 'project') {
      if (entry.projectId !== options.projectId) continue;
    } else if (!allowGlobal) {
      continue;
    }

    eligible.push(entry);
  }

  const queryTokens = extractMemorySearchTokens(query);

  if (queryTokens.length === 0) {
    const pinnedOnly = eligible
      .filter((entry) => entry.pinned)
      .sort((a, b) => {
        if (b.updatedAtMs !== a.updatedAtMs) {
          return b.updatedAtMs - a.updatedAtMs;
        }
        return compareCodePoints(a.id, b.id);
      })
      .slice(0, limit)
      .map((memory) =>
        Object.freeze({
          matchedTokens: Object.freeze([]),
          memory,
          score: 1,
        })
      );
    return Object.freeze(pinnedOnly);
  }

  // Build document frequency strictly from the caller's eligible active corpus.
  const docTokens = eligible.map((entry) => {
    const contentTokens = extractMemorySearchTokens(entry.content);
    const tagSet = new Set(entry.tags.map((t) => t.toLowerCase()));
    const tf = new Map<string, number>();
    for (const tok of contentTokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1);
    }
    return { entry, len: Math.max(1, contentTokens.length), tagSet, tf };
  });

  const df = new Map<string, number>();
  for (const q of queryTokens) {
    let count = 0;
    for (const doc of docTokens) {
      const hasContent =
        doc.tf.has(q) || Array.from(doc.tf.keys()).some((k) => k.startsWith(q));
      const hasTag =
        doc.tagSet.has(q) || Array.from(doc.tagSet).some((t) => t.includes(q));
      if (hasContent || hasTag) count += 1;
    }
    df.set(q, count);
  }

  const N = Math.max(1, docTokens.length);
  const avgLen =
    docTokens.reduce((acc, d) => acc + d.len, 0) /
    Math.max(1, docTokens.length);
  const k1 = 1.2;
  const b = 0.75;

  const scored: ScoredMemoryRecall[] = [];
  for (const doc of docTokens) {
    let score = 0;
    const matched: string[] = [];

    for (const q of queryTokens) {
      let freq = doc.tf.get(q) ?? 0;
      if (freq === 0) {
        for (const [term, count] of doc.tf.entries()) {
          if (term.startsWith(q)) freq += count * 0.75;
        }
      }
      const tagHit =
        doc.tagSet.has(q) || Array.from(doc.tagSet).some((t) => t.includes(q));

      if (freq > 0 || tagHit) {
        matched.push(q);
        const docFreq = df.get(q) ?? 0;
        const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
        if (freq > 0) {
          score +=
            idf *
            ((freq * (k1 + 1)) /
              (freq + k1 * (1 - b + b * (doc.len / Math.max(1, avgLen)))));
        }
        if (tagHit) {
          score += idf * 1.5 + 0.5;
        }
      }
    }

    if (matched.length === 0) continue;
    if (doc.entry.pinned) score += 0.35;

    scored.push(
      Object.freeze({
        matchedTokens: Object.freeze(matched),
        memory: doc.entry,
        score: Math.round(score * 1_000_000) / 1_000_000,
      })
    );
  }

  scored.sort((a, bItem) => {
    if (bItem.score !== a.score) return bItem.score - a.score;
    if (a.memory.pinned !== bItem.memory.pinned) {
      return a.memory.pinned ? -1 : 1;
    }
    if (bItem.memory.updatedAtMs !== a.memory.updatedAtMs) {
      return bItem.memory.updatedAtMs - a.memory.updatedAtMs;
    }
    return compareCodePoints(a.memory.id, bItem.memory.id);
  });

  return Object.freeze(scored.slice(0, limit));
}
