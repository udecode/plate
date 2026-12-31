/** Granularity of document context compiled for an AI Block refresh. */
export type AiBlockContextScope = 'page' | 'section' | 'tab';

/** Single section of document Markdown and CloudSafe metadata supplied to an AI Block refresh. */
export interface AiBlockContextSection {
  readonly cloudSafeMeta?: Readonly<Record<string, unknown>> | null;
  readonly markdown: string;
  readonly redacted?: boolean;
  readonly scope: AiBlockContextScope;
  readonly sectionId: string;
  readonly title?: string;
}

/** Access checks and denied keys that decide whether a section may leave the workspace. */
export interface AiBlockSectionAccess {
  readonly canBlockReadersReadSection?: (sectionId: string) => boolean;
  readonly canReadSection?: (sectionId: string) => boolean;
  readonly customDeniedFrontmatterKeys?: readonly string[];
}

/** Verdict determining whether a page or section may leave the workspace for AI processing. */
export interface CloudSafeCheckResult {
  readonly allowed: boolean;
  readonly reason?: string;
}

const TRUTHY_DENY_KEYS = new Set([
  'confidential',
  'localonly',
  'noai',
  'nocloud',
  'private',
  'restricted',
  'secret',
  'sensitive',
]);

const FALSY_DENY_KEYS = new Set([
  'ai',
  'aiallowed',
  'cloudsafe',
  'public',
  'share',
  'sync',
]);

const VISIBILITY_KEYS = new Set(['access', 'classification', 'visibility']);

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

function normalizeKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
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

/** A `key: value` that a list item starts with. An address such as `https://a.b` is none. */
const LIST_PAIR_RE = /^(?:"[^"]*"|'[^']*'|[^"'{:][^:]*):(?:\s|$)/;

type ParsedFrontmatter =
  | { ok: true; entries: ReadonlyArray<readonly [string, unknown]> }
  | { ok: false; reason: string };

// The `m` flag would also end a line at U+2028, and so hide the keys after it.
const YAML_CLOSE_RE = /(?:^|\n)(?:---|\.\.\.)[ \t]*(?=\n|$)/;
const TOML_CLOSE_RE = /(?:^|\n)\+\+\+[ \t]*(?=\n|$)/;
const ANY_CLOSE_RE = /(?:^|\n)(?:---|\.\.\.|\+\+\+)[ \t]*(?=\n|$)/;

function parseFrontmatterBlock(raw: string): ParsedFrontmatter {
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
    const closeMatch = YAML_CLOSE_RE.exec(rest);
    if (!closeMatch) {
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
    const closeMatch = TOML_CLOSE_RE.exec(rest);
    if (!closeMatch) {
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
      const item = trimmed.replace(/^(?:-\s+)+/, '');
      if (inListForKey && trimmed.startsWith('-') && !LIST_PAIR_RE.test(item)) {
        if (item.startsWith('{')) {
          return { ok: false, reason: 'nested-flow-mapping-frontmatter' };
        }
        continue;
      }
      // Inspect indented sub-keys even inside nested sections and list items so nested cloudSafe/private can never hide.
      const subSep = format === 'toml' ? item.indexOf('=') : item.indexOf(':');
      if (subSep > 0) {
        const subKey = item
          .slice(0, subSep)
          .trim()
          .replace(/^["']|["']$/g, '');
        const subRawVal = item.slice(subSep + 1).trim();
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

/**
 * Reads the front matter that a document stores without its fences. A fence line
 * inside it ends the block early, so what follows would go unchecked.
 */
function parseStoredFrontmatter(
  format: 'toml' | 'yaml',
  value: string
): ParsedFrontmatter {
  const text = value.replace(/\r\n?/g, '\n').trim();
  if (!text) return { ok: true, entries: [] };
  const fence = format === 'toml' ? '+++' : '---';
  const block = /^(?:---|\+\+\+)/.test(text)
    ? text
    : `${fence}\n${text}\n${fence}`;
  const body = block.slice(block.indexOf('\n') + 1);
  const close = ANY_CLOSE_RE.exec(body);
  if (close && body.slice(close.index + close[0].length).trim()) {
    return { ok: false, reason: 'malformed-embedded-frontmatter' };
  }

  return parseFrontmatterBlock(block);
}

function evaluateKeyValueCloudSafe(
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

function inspectMetadataRecord(
  record: Readonly<Record<string, unknown>>,
  customDenied: ReadonlySet<string>,
  depth = 0
): CloudSafeCheckResult {
  if (depth > 8) {
    return { allowed: false, reason: 'metadata-nesting-depth-exceeded' };
  }
  const seenSecurity = new Set<string>();

  for (const [key, value] of Object.entries(record)) {
    if (key === 'markdown.frontmatter' || key === 'frontmatter') {
      if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = parseFrontmatterBlock(value);
        if (!parsed.ok) return { allowed: false, reason: parsed.reason };
        for (const [fmKey, fmVal] of parsed.entries) {
          const check = evaluateKeyValueCloudSafe(fmKey, fmVal, customDenied);
          if (!check.allowed) return check;
        }
      } else if (
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value)
      ) {
        const obj = value as Readonly<Record<string, unknown>>;
        if (
          (obj.format === 'yaml' || obj.format === 'toml') &&
          typeof obj.value === 'string'
        ) {
          const parsed = parseStoredFrontmatter(obj.format, obj.value);
          if (!parsed.ok) return { allowed: false, reason: parsed.reason };
          for (const [fmKey, fmVal] of parsed.entries) {
            const check = evaluateKeyValueCloudSafe(fmKey, fmVal, customDenied);
            if (!check.allowed) return check;
          }
        } else {
          return { allowed: false, reason: 'malformed-embedded-frontmatter' };
        }
      } else if (
        value !== undefined &&
        value !== null &&
        typeof value !== 'string'
      ) {
        return { allowed: false, reason: 'malformed-embedded-frontmatter' };
      }
      continue;
    }

    const normKey = normalizeKey(key);
    const isSecurityKey =
      TRUTHY_DENY_KEYS.has(normKey) ||
      FALSY_DENY_KEYS.has(normKey) ||
      VISIBILITY_KEYS.has(normKey) ||
      customDenied.has(normKey);

    if (isSecurityKey) {
      if (seenSecurity.has(normKey)) {
        return { allowed: false, reason: `colliding-meta-key:${normKey}` };
      }
      seenSecurity.add(normKey);
    }

    const check = evaluateKeyValueCloudSafe(key, value, customDenied);
    if (!check.allowed) return check;

    if (
      !isSecurityKey &&
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value)
    ) {
      const nested = inspectMetadataRecord(
        value as Readonly<Record<string, unknown>>,
        customDenied,
        depth + 1
      );
      if (!nested.allowed) return nested;
    }
  }

  return { allowed: true };
}

/** Evaluates document metadata and frontmatter fail-closed to detect CloudSafe AI egress denials. */
export function inspectAiBlockCloudSafe(input: {
  readonly customDeniedFrontmatterKeys?: readonly string[];
  readonly docMeta?: Readonly<Record<string, unknown>> | null;
  readonly frontmatter?: string | null;
  readonly sectionMeta?: Readonly<Record<string, unknown>> | null;
}): CloudSafeCheckResult {
  const customDenied = new Set(
    (input.customDeniedFrontmatterKeys ?? [])
      .filter(
        (entry): entry is string =>
          typeof entry === 'string' && entry.trim().length > 0
      )
      .map(normalizeKey)
  );

  if (
    typeof input.frontmatter === 'string' &&
    input.frontmatter.trim().length > 0
  ) {
    const parsed = parseFrontmatterBlock(input.frontmatter);
    if (!parsed.ok) return { allowed: false, reason: parsed.reason };
    for (const [key, value] of parsed.entries) {
      const check = evaluateKeyValueCloudSafe(key, value, customDenied);
      if (!check.allowed) return check;
    }
  }

  if (
    input.docMeta &&
    typeof input.docMeta === 'object' &&
    !Array.isArray(input.docMeta)
  ) {
    const check = inspectMetadataRecord(input.docMeta, customDenied);
    if (!check.allowed) return check;
  }

  if (
    input.sectionMeta &&
    typeof input.sectionMeta === 'object' &&
    !Array.isArray(input.sectionMeta)
  ) {
    const check = inspectMetadataRecord(input.sectionMeta, customDenied);
    if (!check.allowed) return check;
  }

  return { allowed: true };
}

export function canShareAiBlockSection(
  input: AiBlockSectionAccess,
  section: AiBlockContextSection,
  source: 'page' | 'refresh'
): boolean {
  if (section.redacted === true) return false;
  try {
    if (
      (source === 'refresh' || typeof input.canReadSection === 'function') &&
      !input.canReadSection?.(section.sectionId)
    ) {
      return false;
    }
    if (
      typeof input.canBlockReadersReadSection === 'function' &&
      !input.canBlockReadersReadSection(section.sectionId)
    ) {
      return false;
    }
  } catch {
    return false;
  }
  return inspectAiBlockCloudSafe({
    customDeniedFrontmatterKeys: input.customDeniedFrontmatterKeys,
    sectionMeta: section.cloudSafeMeta,
  }).allowed;
}
