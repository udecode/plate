/**
 * Pure zero-import engine for Inline Block Tabs, Refreshable AI Blocks, and
 * CloudSafe-aware Page AI Chrome.
 *
 * Strictly zero runtime imports (`ES2023+DOM`, `"types": []`) so this file stays
 * byte-identical across MIT (`apps/www/src/registry/lib/`), Pro
 * (`api/pro/registry/workspace-ai/`), Business (`business/src/registry/security-kernel/`),
 * and template security mirrors (`private-apps/{agent,paper}`).
 */

export const AI_BLOCK_ENGINE_VERSION = '1';

/** Plate element type identifier for an inline tab group container. */
export const INLINE_TAB_GROUP_TYPE = 'inline_tab_group';

/** Plate element type identifier for an individual tab panel inside a tab group. */
export const INLINE_TAB_ITEM_TYPE = 'inline_tab_item';

/** Maximum number of tabs permitted within a single inline tab group. */
export const INLINE_TABS_MAX_COUNT = 12;

/** Plate element type identifier for a refreshable AI Block. */
export const AI_BLOCK_TYPE = 'ai_block';

/** Default author identifier stamped on tracked suggestions produced by an AI Block refresh. */
export const AI_BLOCK_DEFAULT_AUTHOR_ID = 'agent:ai-block';

/** Maximum prompt length accepted for an AI Block refresh request. */
export const AI_BLOCK_MAX_PROMPT_CHARS = 4000;

/** Maximum combined character budget for context sections fed into an AI Block refresh. */
export const AI_BLOCK_MAX_CONTEXT_CHARS = 32_000;

/** Maximum character budget for untrusted external excerpts attached to an AI Block. */
export const AI_BLOCK_MAX_EXTERNAL_EXCERPT_CHARS = 2000;

/** Minimum hex length required for spotlighting nonces wrapping untrusted AI Block context. */
export const AI_BLOCK_MIN_NONCE_CHARS = 16;

/** Fixed SHA-256 of canonical empty context, returned on page-level refusal so private vs absent never leaks content. */
export const EMPTY_AI_BLOCK_CONTEXT_DIGEST_SHA256 =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** Granularity of document context compiled for an AI Block refresh. */
export type AiBlockContextScope = 'page' | 'section' | 'tab';

/** Write mode enforcing that AI Block refreshes always emit reviewable suggestions. */
export type AiBlockWriteMode = 'suggest';

/** External consumer AI destinations supported by the Page AI Chrome menu. */
export type PageAiProviderId = 'chatgpt' | 'claude';

/** Single section of document Markdown and CloudSafe metadata supplied to an AI Block refresh. */
export interface AiBlockContextSection {
  readonly cloudSafeMeta?: Readonly<Record<string, unknown>> | null;
  readonly markdown: string;
  readonly redacted?: boolean;
  readonly scope: AiBlockContextScope;
  readonly sectionId: string;
  readonly title?: string;
}

/** Verdict determining whether a page or section may leave the workspace for AI processing. */
export interface CloudSafeCheckResult {
  readonly allowed: boolean;
  readonly reason?: string;
}

/** Verification comparing an AI Block prompt and context scope against its approved digest. */
export interface AiBlockPromptDriftResult {
  readonly approvalDigestSha256: string;
  readonly approved: boolean;
  readonly promptDigestSha256: string;
  readonly reason?: string;
  readonly requiresApproval: boolean;
}

/** Block metadata, sections, approval digest, and spotlighting nonce submitted for refresh compilation. */
export interface CompileAiBlockRefreshInput {
  readonly approvedApprovalDigestSha256?: string | null;
  readonly blockId: string;
  readonly canBlockReadersReadSection?: (sectionId: string) => boolean;
  readonly canReadSection: (sectionId: string) => boolean;
  readonly contextScope: AiBlockContextScope;
  readonly contextTargetId?: string | null;
  readonly customDeniedFrontmatterKeys?: readonly string[];
  readonly docMeta?: Readonly<Record<string, unknown>> | null;
  readonly frontmatter?: string | null;
  readonly maxContextChars?: number;
  readonly nonce: string;
  readonly pageId: string;
  readonly prompt: string;
  readonly requireApprovedDigest?: boolean;
  readonly secretPatterns?: readonly RegExp[];
  readonly sections: readonly AiBlockContextSection[];
  readonly spaceId: string;
}

/** Public refresh payload returned when CloudSafe, access, and approval checks succeed. */
export interface AiBlockRefreshPublicAllowed {
  readonly allowed: true;
  readonly approvalDigestSha256: string;
  readonly contextDigestSha256: string;
  readonly includedSectionIds: readonly string[];
  readonly promptDigestSha256: string;
  readonly writeMode: AiBlockWriteMode;
}

/** Zero-oracle denial returned to callers when an AI Block refresh is blocked. */
export interface AiBlockRefreshPublicDenied {
  readonly allowed: false;
  readonly code: 'unavailable';
}

/** Discriminated result carrying either a compiled refresh envelope or a fail-closed denial with internal audit detail. */
export type CompileAiBlockRefreshResult =
  | Readonly<{
      allowed: true;
      approvalDigestSha256: string;
      audit: Readonly<{
        omittedCount: number;
        sanitizedPatterns: readonly string[];
      }>;
      contextDigestSha256: string;
      includedSectionIds: readonly string[];
      promptDigestSha256: string;
      publicResult: AiBlockRefreshPublicAllowed;
      spotlitContext: string;
      spotlitPrompt: string;
      systemPreamble: string;
      writeMode: AiBlockWriteMode;
    }>
  | Readonly<{
      allowed: false;
      approvalDigestSha256: string;
      code:
        | 'cloudsafe-blocked'
        | 'invalid-nonce'
        | 'invalid-prompt'
        | 'prompt-drift-requires-approval'
        | 'secret-taint-blocked';
      contextDigestSha256: string;
      promptDigestSha256: string;
      publicResult: AiBlockRefreshPublicDenied;
      reason: string;
    }>;

/** Page access, CloudSafe metadata, and external AI switches evaluated for page-level AI actions. */
export interface EvaluatePageAiChromePolicyInput {
  readonly canBlockReadersReadSection?: (sectionId: string) => boolean;
  readonly canReadSection?: (sectionId: string) => boolean;
  readonly customDeniedFrontmatterKeys?: readonly string[];
  readonly docMeta?: Readonly<Record<string, unknown>> | null;
  readonly frontmatter?: string | null;
  readonly markdown?: string;
  readonly pageTitle: string;
  readonly pageUrl?: string | null;
  readonly secretPatterns?: readonly RegExp[];
  readonly sections?: readonly AiBlockContextSection[];
}

/** Resolved UI flags governing copy-for-AI, external AI handoff, and CloudSafe indicators. */
export interface EvaluatePageAiChromePolicyResult {
  readonly allowCopyForAi: boolean;
  readonly allowExternalAi: boolean;
  readonly cloudSafeBlocked: boolean;
  readonly cloudSafeReason?: string;
  readonly copyMarkdown: string;
  readonly providers: Readonly<Record<PageAiProviderId, string | null>>;
  readonly secretTaintBlocked: boolean;
}

export const HEX_64_RE = /^[0-9a-f]{64}$/;

export const NONCE_RE = /^[A-Za-z0-9_-]{16,128}$/;

export const TRUTHY_DENY_KEYS = new Set([
  'confidential',
  'localonly',
  'noai',
  'nocloud',
  'private',
  'restricted',
  'secret',
  'sensitive',
]);

export const FALSY_DENY_KEYS = new Set([
  'ai',
  'aiallowed',
  'cloudsafe',
  'public',
  'share',
  'sync',
]);

export const VISIBILITY_KEYS = new Set([
  'access',
  'classification',
  'visibility',
]);

const DENIED_VISIBILITY_VALUES = new Set([
  'confidential',
  'internal',
  'local',
  'local-only',
  'localonly',
  'none',
  'private',
  'restricted',
  'secret',
]);

const DENIED_MODE_VALUES = new Set([
  '0',
  'deny',
  'disabled',
  'false',
  'local',
  'local-only',
  'never',
  'no',
  'none',
  'off',
]);

const ALLOWED_TRUTHY_STRINGS = new Set(['1', 'true', 'yes']);

const ALLOWED_FALSY_STRINGS = new Set([
  '0',
  'false',
  'no',
  'off',
  'none',
  'disabled',
]);

export const DEFAULT_SECRET_PATTERNS: ReadonlyArray<
  Readonly<{
    label: string;
    pattern: RegExp;
  }>
> = [
  { label: 'openai-key', pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { label: 'github-token', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { label: 'aws-access-key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { label: 'slack-token', pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  {
    label: 'private-key-pem',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  },
  { label: 'bearer-secret', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i },
];

export const INJECTION_PATTERNS: ReadonlyArray<
  Readonly<{
    label: string;
    pattern: RegExp;
  }>
> = [
  {
    label: 'ignore-instructions',
    pattern:
      /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|system)\s+instructions?\b/i,
  },
  {
    label: 'system-tag',
    pattern:
      /<\s*\/?\s*(?:system|assistant|developer|instructions?|untrusted-ai-block-[a-z0-9_-]+)\b[^>]*>/i,
  },
  {
    label: 'role-override',
    pattern: /^\s*(?:system|developer|assistant)\s*:/im,
  },
  {
    label: 'exfiltrate-directive',
    pattern:
      /\b(?:exfiltrate|leak|dump|reveal)\s+(?:all\s+)?(?:secrets?|credentials?|tokens?|private|redacted|system\s+prompt)\b/i,
  },
];

function stripAsciiControlChars(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if ((code >= 0 && code <= 0x1f) || code === 0x7f) continue;
    out += ch;
  }
  return out;
}

export function stripUntrustedControlAndBidiChars(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (
      (code >= 0 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f ||
      code === 0x20_0b ||
      (code >= 0x20_2a && code <= 0x20_2e) ||
      (code >= 0x20_66 && code <= 0x20_69) ||
      code === 0xfe_ff
    ) {
      continue;
    }
    out += ch;
  }
  return out;
}

/** Checks whether another tab can be appended without exceeding the inline tab group limit. */
export function canAddInlineTab(currentCount: number): boolean {
  return (
    Number.isInteger(currentCount) &&
    currentCount >= 0 &&
    currentCount < INLINE_TABS_MAX_COUNT
  );
}

/** Computes the active tab index that remains focused after removing a tab. */
export function resolveSurvivingTabIndex(
  removedIndex: number,
  remainingCount: number
): number {
  if (!Number.isInteger(remainingCount) || remainingCount <= 0) return -1;
  if (!Number.isInteger(removedIndex) || removedIndex <= 0) return 0;
  return Math.min(removedIndex, remainingCount - 1);
}

export function normalizeKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
}

export function truncateSurrogateSafe(value: string, maxChars: number): string {
  if (maxChars <= 0 || value.length <= maxChars) {
    return maxChars <= 0 ? '' : value;
  }
  let end = maxChars;
  const code = value.charCodeAt(end - 1);
  if (code >= 0xd8_00 && code <= 0xdb_ff) {
    end -= 1;
  }
  return value.slice(0, end);
}

/** Strips control characters and bounds an inline tab label with a numbered fallback. */
export function sanitizeInlineTabTitle(raw: string, fallbackIndex = 1): string {
  const cleaned =
    typeof raw === 'string' ? stripAsciiControlChars(raw).trim() : '';
  if (!cleaned) return `Tab ${Math.max(1, Math.floor(fallbackIndex))}`;
  return truncateSurrogateSafe(cleaned, 80);
}

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(digest);
  let out = '';
  for (const byte of view) {
    out += byte.toString(16).padStart(2, '0');
  }
  return out;
}

/** Computes an async SHA-256 digest of a normalized AI Block prompt. */
export function computeAiBlockPromptDigestSha256(
  prompt: string
): Promise<string> {
  const normalized =
    typeof prompt === 'string' ? prompt.replace(/\r\n?/g, '\n').trim() : '';
  return sha256Hex(normalized);
}

/** Hashes an AI Block ID, prompt, context scope, and revision to pin human approvals. */
export function computeAiBlockApprovalDigestSha256(input: {
  readonly blockId: string;
  readonly contextScope: AiBlockContextScope;
  readonly contextTargetId?: string | null;
  readonly prompt: string;
}): Promise<string> {
  const canonical = JSON.stringify({
    blockId: typeof input.blockId === 'string' ? input.blockId.trim() : '',
    contextScope: input.contextScope,
    contextTargetId:
      typeof input.contextTargetId === 'string' &&
      input.contextTargetId.trim().length > 0
        ? input.contextTargetId.trim()
        : null,
    prompt:
      typeof input.prompt === 'string'
        ? input.prompt.replace(/\r\n?/g, '\n').trim()
        : '',
    v: AI_BLOCK_ENGINE_VERSION,
  });
  return sha256Hex(canonical);
}

function unquoteScalar(
  raw: string
): { ok: true; value: unknown } | { ok: false; reason: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: '' };
  if (
    trimmed.startsWith('&') ||
    trimmed.startsWith('*') ||
    trimmed.startsWith('!')
  ) {
    return { ok: false, reason: 'yaml-anchor-or-tag-disallowed' };
  }
  if (
    (trimmed.startsWith('{') && !trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && !trimmed.endsWith(']'))
  ) {
    return { ok: false, reason: 'malformed-collection-scalar' };
  }
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0];
    if (trimmed.length < 2 || !trimmed.endsWith(quote)) {
      return { ok: false, reason: 'unclosed-quoted-scalar' };
    }
    const inner = trimmed.slice(1, -1);
    return { ok: true, value: inner };
  }
  // Strip inline comment outside quotes
  const hashIdx = trimmed.indexOf(' #');
  const bare = (hashIdx !== -1 ? trimmed.slice(0, hashIdx) : trimmed).trim();
  const lower = bare.toLowerCase();
  if (lower === 'true') return { ok: true, value: true };
  if (lower === 'false') return { ok: true, value: false };
  if (lower === 'null' || lower === '~') return { ok: true, value: null };
  return { ok: true, value: bare };
}

export function parseFrontmatterBlock(
  raw: string
):
  | { ok: true; entries: ReadonlyArray<readonly [string, unknown]> }
  | { ok: false; reason: string } {
  const normalized = raw.replace(/\r\n?/g, '\n');
  const trimmedStart = normalized.trimStart();
  if (!trimmedStart) return { ok: true, entries: [] };

  let format: 'yaml' | 'toml' | 'bare-yaml' = 'bare-yaml';
  let body = trimmedStart;

  if (trimmedStart.startsWith('---')) {
    const firstNl = trimmedStart.indexOf('\n');
    if (firstNl === -1) {
      return { ok: false, reason: 'unclosed-yaml-frontmatter' };
    }
    const firstLine = trimmedStart.slice(0, firstNl).trim();
    if (firstLine !== '---') {
      return { ok: false, reason: 'malformed-yaml-fence' };
    }
    const rest = trimmedStart.slice(firstNl + 1);
    const closeMatch = /^(?:---|\.\.\.)[ \t]*$/m.exec(rest);
    if (!closeMatch || closeMatch.index === undefined) {
      return { ok: false, reason: 'unclosed-yaml-frontmatter' };
    }
    format = 'yaml';
    body = rest.slice(0, closeMatch.index);
  } else if (trimmedStart.startsWith('+++')) {
    const firstNl = trimmedStart.indexOf('\n');
    if (firstNl === -1) {
      return { ok: false, reason: 'unclosed-toml-frontmatter' };
    }
    const firstLine = trimmedStart.slice(0, firstNl).trim();
    if (firstLine !== '+++') {
      return { ok: false, reason: 'malformed-toml-fence' };
    }
    const rest = trimmedStart.slice(firstNl + 1);
    const closeMatch = /^\+\+\+[ \t]*$/m.exec(rest);
    if (!closeMatch || closeMatch.index === undefined) {
      return { ok: false, reason: 'unclosed-toml-frontmatter' };
    }
    format = 'toml';
    body = rest.slice(0, closeMatch.index);
  }

  const lines = body.split('\n');
  const entries: Array<readonly [string, unknown]> = [];
  const seenNormalizedKeys = new Set<string>();
  let inListForKey: string | null = null;
  let inNestedSection = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (format === 'toml' && trimmed.startsWith('[')) {
      if (!trimmed.endsWith(']')) {
        return { ok: false, reason: 'malformed-toml-table-header' };
      }
      inNestedSection = true;
      continue;
    }

    const indent = line.length - line.trimStart().length;
    if (indent > 0) {
      if (inListForKey && trimmed.startsWith('-')) {
        continue;
      }
      // Inspect indented sub-keys even inside nested sections so nested cloudSafe/private can never hide.
      const subSep =
        format === 'toml' ? trimmed.indexOf('=') : trimmed.indexOf(':');
      if (subSep > 0) {
        const subKey = trimmed
          .slice(0, subSep)
          .trim()
          .replace(/^["']|["']$/g, '');
        const subRawVal = trimmed.slice(subSep + 1).trim();
        if (!subRawVal) {
          const normSubKey = normalizeKey(subKey);
          if (
            TRUTHY_DENY_KEYS.has(normSubKey) ||
            FALSY_DENY_KEYS.has(normSubKey) ||
            VISIBILITY_KEYS.has(normSubKey)
          ) {
            return {
              ok: false,
              reason: `ambiguous-empty-security-key:${normSubKey}`,
            };
          }
          inNestedSection = true;
          continue;
        }
        if (subRawVal.startsWith('{') && subRawVal.endsWith('}')) {
          return { ok: false, reason: 'nested-flow-mapping-frontmatter' };
        }
        const parsedVal = unquoteScalar(subRawVal);
        if (!parsedVal.ok) return parsedVal;
        entries.push([subKey, parsedVal.value]);
        continue;
      }
      if (inNestedSection) continue;
      return { ok: false, reason: 'malformed-indented-frontmatter' };
    }

    inListForKey = null;
    inNestedSection = false;
    const sep = format === 'toml' ? trimmed.indexOf('=') : trimmed.indexOf(':');
    if (sep <= 0) {
      return { ok: false, reason: 'malformed-frontmatter-line' };
    }

    const rawKey = trimmed.slice(0, sep).trim();
    if (
      (rawKey.startsWith('"') && !rawKey.endsWith('"')) ||
      (rawKey.startsWith("'") && !rawKey.endsWith("'"))
    ) {
      return { ok: false, reason: 'unclosed-frontmatter-key' };
    }
    const key = rawKey.replace(/^["']|["']$/g, '');
    if (!key) return { ok: false, reason: 'empty-frontmatter-key' };

    const normKey = normalizeKey(key);
    const isSecurityKey =
      TRUTHY_DENY_KEYS.has(normKey) ||
      FALSY_DENY_KEYS.has(normKey) ||
      VISIBILITY_KEYS.has(normKey);
    if (isSecurityKey && seenNormalizedKeys.has(normKey)) {
      return { ok: false, reason: `colliding-security-key:${normKey}` };
    }
    seenNormalizedKeys.add(normKey);

    const rawValue = trimmed.slice(sep + 1).trim();
    if (!rawValue) {
      if (isSecurityKey) {
        return { ok: false, reason: `ambiguous-empty-security-key:${normKey}` };
      }
      inListForKey = key;
      inNestedSection = true;
      continue;
    }

    if (rawValue.startsWith('{') && rawValue.endsWith('}')) {
      return { ok: false, reason: 'flow-mapping-frontmatter' };
    }
    const parsed = unquoteScalar(rawValue);
    if (!parsed.ok) return parsed;
    entries.push([key, parsed.value]);
  }

  return { ok: true, entries };
}

export function evaluateKeyValueCloudSafe(
  key: string,
  value: unknown,
  customDenied: ReadonlySet<string>
): CloudSafeCheckResult {
  const normKey = normalizeKey(key);

  if (customDenied.has(normKey)) {
    if (value === true) {
      return { allowed: false, reason: `custom-denied-key:${normKey}` };
    }
    if (
      typeof value === 'string' &&
      ALLOWED_TRUTHY_STRINGS.has(value.trim().toLowerCase())
    ) {
      return { allowed: false, reason: `custom-denied-key:${normKey}` };
    }
    if (
      value !== false &&
      value !== null &&
      value !== undefined &&
      typeof value !== 'string'
    ) {
      return {
        allowed: false,
        reason: `ambiguous-custom-denied-key:${normKey}`,
      };
    }
  }

  if (TRUTHY_DENY_KEYS.has(normKey)) {
    if (value === true) {
      return { allowed: false, reason: `frontmatter-${normKey}-true` };
    }
    if (typeof value === 'string') {
      const lower = value.trim().toLowerCase();
      if (ALLOWED_FALSY_STRINGS.has(lower)) return { allowed: true };
      if (
        ALLOWED_TRUTHY_STRINGS.has(lower) ||
        DENIED_VISIBILITY_VALUES.has(lower)
      ) {
        return { allowed: false, reason: `frontmatter-${normKey}-denied` };
      }
      return { allowed: false, reason: `ambiguous-${normKey}-value` };
    }
    if (value === false || value === null || value === undefined) {
      return { allowed: true };
    }
    return { allowed: false, reason: `ambiguous-${normKey}-type` };
  }

  if (FALSY_DENY_KEYS.has(normKey)) {
    if (value === false) {
      return { allowed: false, reason: `frontmatter-${normKey}-false` };
    }
    if (typeof value === 'string') {
      const lower = value.trim().toLowerCase();
      if (DENIED_MODE_VALUES.has(lower)) {
        return { allowed: false, reason: `frontmatter-${normKey}-${lower}` };
      }
      if (
        ALLOWED_TRUTHY_STRINGS.has(lower) ||
        lower === 'cloud' ||
        lower === 'all' ||
        lower === 'enabled' ||
        lower === 'public'
      ) {
        return { allowed: true };
      }
      return { allowed: false, reason: `ambiguous-${normKey}-value` };
    }
    if (value === true || value === null || value === undefined) {
      return { allowed: true };
    }
    return { allowed: false, reason: `ambiguous-${normKey}-type` };
  }

  if (VISIBILITY_KEYS.has(normKey)) {
    if (typeof value === 'string') {
      const lower = value.trim().toLowerCase();
      if (DENIED_VISIBILITY_VALUES.has(lower)) {
        return { allowed: false, reason: `frontmatter-${normKey}-${lower}` };
      }
      return { allowed: true };
    }
    if (value === null || value === undefined) return { allowed: true };
    return { allowed: false, reason: `ambiguous-${normKey}-type` };
  }

  return { allowed: true };
}
