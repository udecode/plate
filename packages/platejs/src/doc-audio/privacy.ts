import {
  luhnValid,
  ibanMod97Valid,
  canonicalJson,
  isRecord,
} from '../internal/engine-kit';
import {
  type DocAudioScrubResult,
  ZERO_WIDTH_AND_BIDI_RE,
  type DocAudioCacheKeyInput,
  clampDocAudioSpeed,
  type DocAudioMetaCloudSafeResult,
} from './speech';

const SSN_RE = /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g;

const CARD_CANDIDATE_RE = /\b(?:\d[ -]?){13,19}\b/g;

const IBAN_CANDIDATE_RE = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/g;

const EMAIL_RE = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g;

const PHONE_RE =
  /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g;

const SECRET_TOKEN_RE =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._~+/-]{16,})\b/g;

/**
 * Deterministic pre-egress PII and secret scrubber replacing secrets with
 * fixed category tokens so secret length never leaks into TTS payloads.
 */
export const scrubDocAudioText = (
  text: string,
  customPatterns?: readonly RegExp[]
): DocAudioScrubResult => {
  let current = text.normalize('NFKC').replaceAll(ZERO_WIDTH_AND_BIDI_RE, '');
  let redactions = 0;
  const categories = new Set<string>();

  const applyRegex = (re: RegExp, token: string, category: string): void => {
    const cloned = new RegExp(
      re.source,
      re.flags.includes('g') ? re.flags : `${re.flags}g`
    );
    current = current.replace(cloned, () => {
      redactions += 1;
      categories.add(category);
      return token;
    });
  };

  applyRegex(SECRET_TOKEN_RE, '[REDACTED_SECRET]', 'secret');
  applyRegex(SSN_RE, '[REDACTED_SSN]', 'ssn');

  current = current.replace(CARD_CANDIDATE_RE, (match) => {
    const digits = match.replace(/[\s-]/g, '');
    if (!luhnValid(digits)) return match;
    redactions += 1;
    categories.add('credit-card');
    return '[REDACTED_CARD]';
  });

  current = current.replace(IBAN_CANDIDATE_RE, (match) => {
    if (!ibanMod97Valid(match.replaceAll(' ', ''))) return match;
    redactions += 1;
    categories.add('iban');
    return '[REDACTED_IBAN]';
  });

  applyRegex(EMAIL_RE, '[REDACTED_EMAIL]', 'email');
  applyRegex(PHONE_RE, '[REDACTED_PHONE]', 'phone');

  if (customPatterns) {
    for (const pattern of customPatterns) {
      if (!(pattern instanceof RegExp)) continue;
      applyRegex(pattern, '[REDACTED_CUSTOM]', 'custom');
    }
  }

  return {
    categories: [...categories].sort(),
    redactions,
    text: current,
  };
};

/** Serializes a JSON value with deterministically sorted keys for cache-key and manifest hashing. */
export const canonicalizeDocAudioValue = (value: unknown): string =>
  canonicalJson(value);

/** Builds canonical audience-scoped cache key material so redacted viewer audio never leaks across audiences. */
export const buildAudienceAudioCacheKeyMaterial = (
  input: DocAudioCacheKeyInput
): string =>
  canonicalizeDocAudioValue({
    audienceFingerprintSha256: input.audienceFingerprintSha256,
    blockIdsDigestSha256: input.blockIdsDigestSha256,
    docId: input.docId,
    mode: input.mode,
    policyVersion: input.policyVersion,
    projectedScriptSha256: input.projectedScriptSha256,
    providerId: input.providerId,
    spaceId: input.spaceId,
    speed: clampDocAudioSpeed(input.speed),
    tabId: input.tabId,
    tenantId: input.tenantId,
    voiceStyle: input.voiceStyle,
  });

const isFalsyCloudSafeFlag = (value: unknown): boolean =>
  value === false ||
  (typeof value === 'string' && value.trim().toLowerCase() === 'false');

const isTruthyPrivateFlag = (value: unknown): boolean =>
  value === true ||
  (typeof value === 'string' && value.trim().toLowerCase() === 'true');

/**
 * Pure document/tab metadata CloudSafe inspector (intersected with the
 * `inspectFrontmatterCloudSafe` and `inspectDocumentMetaCloudSafe` checks in Business).
 * Fails closed on malformed metadata, `private: true`, `cloudSafe: false`,
 * or any configured denied metadata key.
 */
export const inspectDocAudioMetaCloudSafe = (
  meta: unknown,
  deniedKeys?: readonly string[]
): DocAudioMetaCloudSafeResult => {
  if (meta === undefined || meta === null) {
    return { allowed: true, malformed: false };
  }
  if (!isRecord(meta)) {
    return {
      allowed: false,
      malformed: true,
      reason: 'cloudsafe-malformed-meta',
    };
  }

  if (isTruthyPrivateFlag(meta.private)) {
    return {
      allowed: false,
      malformed: false,
      reason: 'cloudsafe-private-true',
    };
  }
  if (
    isFalsyCloudSafeFlag(meta.cloudSafe) ||
    isFalsyCloudSafeFlag(meta.cloud_safe)
  ) {
    return {
      allowed: false,
      malformed: false,
      reason: 'cloudsafe-flag-false',
    };
  }

  if (deniedKeys) {
    for (const key of deniedKeys) {
      if (
        Object.hasOwn(meta, key) &&
        meta[key] !== undefined &&
        meta[key] !== false &&
        meta[key] !== null
      ) {
        return {
          allowed: false,
          malformed: false,
          reason: `cloudsafe-denied-key:${key}`,
        };
      }
    }
  }

  const mdFrontmatter = meta['markdown.frontmatter'];
  if (mdFrontmatter !== undefined && mdFrontmatter !== null) {
    if (!isRecord(mdFrontmatter) || typeof mdFrontmatter.value !== 'string') {
      return {
        allowed: false,
        malformed: true,
        reason: 'cloudsafe-malformed-frontmatter',
      };
    }
    const rawFm = mdFrontmatter.value;
    if (/^\s*private\s*[:=]\s*true\b/im.test(rawFm)) {
      return {
        allowed: false,
        malformed: false,
        reason: 'cloudsafe-private-true',
      };
    }
    if (/^\s*cloud[_-]?safe\s*[:=]\s*false\b/im.test(rawFm)) {
      return {
        allowed: false,
        malformed: false,
        reason: 'cloudsafe-flag-false',
      };
    }
    if (deniedKeys) {
      for (const key of deniedKeys) {
        const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`^\\s*${escaped}\\s*[:=]`, 'im').test(rawFm)) {
          return {
            allowed: false,
            malformed: false,
            reason: `cloudsafe-denied-key:${key}`,
          };
        }
      }
    }
  }

  if (typeof meta.frontmatter === 'string') {
    const rawFm = meta.frontmatter;
    if (/^\s*private\s*[:=]\s*true\b/im.test(rawFm)) {
      return {
        allowed: false,
        malformed: false,
        reason: 'cloudsafe-private-true',
      };
    }
    if (/^\s*cloud[_-]?safe\s*[:=]\s*false\b/im.test(rawFm)) {
      return {
        allowed: false,
        malformed: false,
        reason: 'cloudsafe-flag-false',
      };
    }
  }

  return { allowed: true, malformed: false };
};
