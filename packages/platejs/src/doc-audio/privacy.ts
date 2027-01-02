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

const TRUTHY_DENY =
  /^(?:confidential|localonly|noai|nocloud|private|restricted|secret|sensitive)$/;
const FALSY_DENY = /^(?:ai|aiallowed|cloud|cloudsafe)$/;
const DENIED_VISIBILITY =
  /^(?:confidential|internal|local|local-only|localonly|none|private|restricted|secret)$/i;
const DENIED_SYNC = /^(?:disabled|local|none|off)$/i;
const TRUTHY_STR = /^(?:1|on|true|yes)$/i;
const FALSY_STR =
  /^(?:0|deny|disabled|false|local|local-only|never|no|none|off)$/i;

const normKey = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
const isTruthy = (v: unknown): boolean =>
  v === true || v === 1 || (typeof v === 'string' && TRUTHY_STR.test(v.trim()));
const isFalsy = (v: unknown): boolean =>
  v === false || v === 0 || (typeof v === 'string' && FALSY_STR.test(v.trim()));
const deny = (
  reason: string,
  malformed = false
): DocAudioMetaCloudSafeResult => ({ allowed: false, malformed, reason });

const parseScalar = (
  raw: string
): { ok: true; value: unknown } | { ok: false } => {
  const s = raw.trim();
  if (!s) return { ok: true, value: '' };
  if (
    /^[&*!|>%@`]/.test(s) ||
    (s.startsWith('{') && !s.endsWith('}')) ||
    (s.startsWith('[') && !s.endsWith(']'))
  ) {
    return { ok: false };
  }
  if (s.startsWith('"') || s.startsWith("'")) {
    const qm = /^"((?:\\.|[^"\\])*)"(?:\s*#.*)?$|^'([^']*)'(?:\s*#.*)?$/.exec(
      s
    );
    if (!qm) return { ok: false };
    return {
      ok: true,
      value: qm[1] !== undefined ? qm[1].replace(/\\(.)/g, '$1') : qm[2],
    };
  }
  const bare = s.replace(/\s#.*$/, '').trim();
  const lower = bare.toLowerCase();
  if (lower === 'true' || lower === 'false') {
    return { ok: true, value: lower === 'true' };
  }
  if (lower === 'null' || lower === '~') return { ok: true, value: null };
  return { ok: true, value: /^-?\d+$/.test(bare) ? Number(bare) : bare };
};

const parseFrontmatterEntries = (
  raw: string
): { entries: Array<readonly [string, unknown]>; ok: true } | { ok: false } => {
  const body = raw
    .replace(/\r\n?/g, '\n')
    .trim()
    .replace(/^(---|\+\+\+)(?:\n|$)([\s\S]*?)(?:\n(?:\1|\.\.\.))?$/, '$2');
  const lines = body ? body.split('\n') : [];
  const entries: Array<readonly [string, unknown]> = [];
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (
      /^(?:%(?:YAML|TAG)\b|---|(?:\.\.\.|\+\+\+)$|[?{[&*!|>%@`]|<<)/i.test(
        trimmed
      )
    ) {
      return { ok: false };
    }
    const qm = /^(['"])((?:\\.|(?!\1).)*)\1\s*[:=](.*)$/.exec(trimmed);
    const sep = qm ? -1 : trimmed.search(/[:=]/);
    if (!qm && sep <= 0) return { ok: false };
    const key = (
      qm ? qm[2].replace(/\\(.)/g, '$1') : trimmed.slice(0, sep)
    ).trim();
    if (!key || seen.has(key.toLowerCase())) return { ok: false };
    seen.add(key.toLowerCase());
    const rest = qm ? qm[3] : trimmed.slice(sep + 1);
    if (!rest.replace(/\s#.*$/, '').trim()) {
      const items: unknown[] = [];
      while (i + 1 < lines.length) {
        const sub = lines[i + 1];
        const subTrim = sub.trim();
        if (!subTrim || subTrim.startsWith('#')) {
          i += 1;
          continue;
        }
        if (!/^[ \t]+/.test(sub)) break;
        if (!subTrim.startsWith('-')) return { ok: false };
        const item = parseScalar(subTrim.slice(1));
        if (!item.ok) return { ok: false };
        items.push(item.value);
        i += 1;
      }
      entries.push([key, items.length > 0 ? items : null]);
      continue;
    }
    const val = parseScalar(rest);
    if (!val.ok) return { ok: false };
    entries.push([key, val.value]);
  }
  return { entries, ok: true };
};

const evaluateEntries = (
  entries: ReadonlyArray<readonly [string, unknown]>,
  deniedKeys?: readonly string[]
): DocAudioMetaCloudSafeResult => {
  const deniedExact = deniedKeys ? new Set(deniedKeys) : null;
  const deniedNorm = deniedKeys
    ? new Map(deniedKeys.map((k) => [normKey(k), k]))
    : null;
  for (const [key, value] of entries) {
    if (value === undefined || value === null) continue;
    const norm = normKey(key);
    if (TRUTHY_DENY.test(norm)) {
      if (!isFalsy(value)) {
        return deny(
          norm === 'private'
            ? 'cloudsafe-private-true'
            : `cloudsafe-denied-key:${key}`
        );
      }
    } else if (FALSY_DENY.test(norm)) {
      if (!isTruthy(value)) return deny('cloudsafe-flag-false');
    } else if (
      (norm === 'visibility' &&
        (typeof value !== 'string' ||
          !value.trim() ||
          DENIED_VISIBILITY.test(value.trim()))) ||
      (norm === 'sync' &&
        (typeof value !== 'string' ||
          !value.trim() ||
          DENIED_SYNC.test(value.trim())))
    ) {
      return deny(`cloudsafe-denied-key:${key}`);
    } else if (
      (deniedExact?.has(key) || deniedNorm?.has(norm)) &&
      !isFalsy(value)
    ) {
      return deny(
        `cloudsafe-denied-key:${deniedExact?.has(key) ? key : (deniedNorm?.get(norm) ?? key)}`
      );
    }
  }
  return { allowed: true, malformed: false };
};

/**
 * Pure document/tab metadata CloudSafe inspector (intersected with the
 * `inspectFrontmatterCloudSafe` and `inspectDocumentMetaCloudSafe` checks in Business).
 * Fails closed on malformed metadata or frontmatter, `private: true`, `cloudSafe: false`,
 * standard privacy/visibility keys, or any configured denied metadata key.
 */
export const inspectDocAudioMetaCloudSafe = (
  meta: unknown,
  deniedKeys?: readonly string[]
): DocAudioMetaCloudSafeResult => {
  if (meta === undefined || meta === null) {
    return { allowed: true, malformed: false };
  }
  if (!isRecord(meta)) return deny('cloudsafe-malformed-meta', true);

  const recordRes = evaluateEntries(
    Object.entries(meta).filter(
      ([k]) => k !== 'markdown.frontmatter' && k !== 'frontmatter'
    ),
    deniedKeys
  );
  if (!recordRes.allowed) return recordRes;

  const fmSources: unknown[] = [];
  if (meta['markdown.frontmatter'] != null) {
    fmSources.push(
      isRecord(meta['markdown.frontmatter'])
        ? meta['markdown.frontmatter'].value
        : null
    );
  }
  if (meta.frontmatter != null) fmSources.push(meta.frontmatter);
  for (const rawFm of fmSources) {
    const parsed =
      typeof rawFm === 'string' ? parseFrontmatterEntries(rawFm) : null;
    if (!parsed?.ok) return deny('cloudsafe-malformed-frontmatter', true);
    const res = evaluateEntries(parsed.entries, deniedKeys);
    if (!res.allowed) return res;
  }

  return { allowed: true, malformed: false };
};
