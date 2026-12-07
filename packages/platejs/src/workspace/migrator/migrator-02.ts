import {
  BOM,
  DEFAULT_MIGRATION_CLOUD_SAFE_POLICY,
  DEFAULT_MIGRATION_LIMITS,
  HARD_MAX_ZIP_NESTING_DEPTH,
  type MigrationCloudSafePolicy,
  type MigrationLimits,
  type ResolvedMigrationLimits,
  type StrictFrontmatterClassification,
  type StrictFrontmatterScalar,
  UTF8_DECODER_FATAL,
  compareBytewise,
} from './migrator-01';

/** Evaluates canonical json in the workspace migrator and CloudSafe import engine. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort(compareBytewise);
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

export function decodeBase64ToBytes(raw: string): Uint8Array | null {
  const cleaned = raw.replaceAll(/[\r\n\t ]+/g, '');
  if (cleaned.length === 0) return new Uint8Array(0);
  if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    return null;
  }
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((cleaned.length / 4) * 3 - padding);
  let outIdx = 0;
  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = alphabet.indexOf(cleaned[i]);
    const c1 = alphabet.indexOf(cleaned[i + 1]);
    const c2 = cleaned[i + 2] === '=' ? 0 : alphabet.indexOf(cleaned[i + 2]);
    const c3 = cleaned[i + 3] === '=' ? 0 : alphabet.indexOf(cleaned[i + 3]);
    if (c0 === -1 || c1 === -1 || c2 < 0 || c3 < 0) return null;
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIdx < out.length) {
      out[outIdx] = (triple >>> 16) & 0xff;
      outIdx += 1;
    }
    if (outIdx < out.length) {
      out[outIdx] = (triple >>> 8) & 0xff;
      outIdx += 1;
    }
    if (outIdx < out.length) {
      out[outIdx] = triple & 0xff;
      outIdx += 1;
    }
  }
  return out;
}

const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»' +
  '░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌' +
  '█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00A0';

export function decodeCp437(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    out += b < 0x80 ? String.fromCharCode(b) : CP437_HIGH[b - 0x80];
  }
  return out;
}

/** Evaluates resolve migration limits in the workspace migrator and CloudSafe import engine. */
export function resolveMigrationLimits(
  limits?: MigrationLimits
): ResolvedMigrationLimits {
  const requestedDepth =
    limits?.maxZipNestingDepth ?? DEFAULT_MIGRATION_LIMITS.maxZipNestingDepth;
  const safeDepth = Math.max(
    0,
    Math.min(HARD_MAX_ZIP_NESTING_DEPTH, Math.floor(requestedDepth))
  );
  return Object.freeze({
    maxAssetBytes: Math.max(
      1024,
      limits?.maxAssetBytes ?? DEFAULT_MIGRATION_LIMITS.maxAssetBytes
    ),
    maxAssets: Math.max(
      1,
      limits?.maxAssets ?? DEFAULT_MIGRATION_LIMITS.maxAssets
    ),
    maxCompressionRatio: Math.max(
      1,
      limits?.maxCompressionRatio ??
        DEFAULT_MIGRATION_LIMITS.maxCompressionRatio
    ),
    maxDocs: Math.max(1, limits?.maxDocs ?? DEFAULT_MIGRATION_LIMITS.maxDocs),
    maxEntries: Math.max(
      1,
      limits?.maxEntries ?? DEFAULT_MIGRATION_LIMITS.maxEntries
    ),
    maxEntryBytes: Math.max(
      1024,
      limits?.maxEntryBytes ?? DEFAULT_MIGRATION_LIMITS.maxEntryBytes
    ),
    maxExpandedBytes: Math.max(
      4096,
      limits?.maxExpandedBytes ?? DEFAULT_MIGRATION_LIMITS.maxExpandedBytes
    ),
    maxInputBytes: Math.max(
      1024,
      limits?.maxInputBytes ?? DEFAULT_MIGRATION_LIMITS.maxInputBytes
    ),
    maxRecordTables: Math.max(
      1,
      limits?.maxRecordTables ?? DEFAULT_MIGRATION_LIMITS.maxRecordTables
    ),
    maxWorkCount: Math.max(
      1000,
      limits?.maxWorkCount ?? DEFAULT_MIGRATION_LIMITS.maxWorkCount
    ),
    maxXmlDepth: Math.max(
      8,
      limits?.maxXmlDepth ?? DEFAULT_MIGRATION_LIMITS.maxXmlDepth
    ),
    maxXmlNodes: Math.max(
      100,
      limits?.maxXmlNodes ?? DEFAULT_MIGRATION_LIMITS.maxXmlNodes
    ),
    maxZipNestingDepth: safeDepth,
    minRatioCheckBytes: Math.max(
      1024,
      limits?.minRatioCheckBytes ?? DEFAULT_MIGRATION_LIMITS.minRatioCheckBytes
    ),
  });
}

// Strict CloudSafe Frontmatter Classifier & Deterministic Emitter
// Exact behavioral parity with workspace frontmatter CloudSafe parsing

type ResolvedCloudSafePolicy = Readonly<{
  denyWhenFalse: ReadonlySet<string>;
  denyWhenTrue: ReadonlySet<string>;
  denyWhenValueIn: ReadonlyMap<string, ReadonlySet<string>>;
  optInKeys: ReadonlySet<string>;
  requireExplicitOptIn: boolean;
}>;

export function resolveCloudSafePolicy(
  policy?: MigrationCloudSafePolicy
): ResolvedCloudSafePolicy {
  const denyWhenFalse = new Set(
    (
      policy?.denyWhenFalseKeys ??
      DEFAULT_MIGRATION_CLOUD_SAFE_POLICY.denyWhenFalseKeys
    ).map((k) => k.trim().toLowerCase())
  );
  const denyWhenTrue = new Set(
    (
      policy?.denyWhenTrueKeys ??
      DEFAULT_MIGRATION_CLOUD_SAFE_POLICY.denyWhenTrueKeys
    ).map((k) => k.trim().toLowerCase())
  );
  const rawValueIn =
    policy?.denyWhenValueIn ??
    DEFAULT_MIGRATION_CLOUD_SAFE_POLICY.denyWhenValueIn;
  const denyWhenValueIn = new Map<string, ReadonlySet<string>>();
  for (const key of Object.keys(rawValueIn)) {
    denyWhenValueIn.set(
      key.trim().toLowerCase(),
      new Set(rawValueIn[key].map((v) => v.trim().toLowerCase()))
    );
  }
  const optInKeys = new Set(
    (policy?.optInKeys ?? DEFAULT_MIGRATION_CLOUD_SAFE_POLICY.optInKeys).map(
      (k) => k.trim().toLowerCase()
    )
  );
  return {
    denyWhenFalse,
    denyWhenTrue,
    denyWhenValueIn,
    optInKeys,
    requireExplicitOptIn:
      policy?.requireExplicitOptIn ??
      DEFAULT_MIGRATION_CLOUD_SAFE_POLICY.requireExplicitOptIn,
  };
}

export function getAllPolicyKeys(
  resolved: ResolvedCloudSafePolicy
): ReadonlySet<string> {
  const all = new Set<string>();
  for (const k of resolved.denyWhenTrue) all.add(k);
  for (const k of resolved.denyWhenFalse) all.add(k);
  for (const k of resolved.denyWhenValueIn.keys()) all.add(k);
  for (const k of resolved.optInKeys) all.add(k);
  return all;
}

function stripInlineFrontmatterComment(raw: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (
      ch === '#' &&
      !inSingle &&
      !inDouble &&
      (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')
    ) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function unquoteStrictScalar(
  raw: string
): Readonly<{ ok: true; value: string }> | Readonly<{ ok: false }> {
  if (raw.startsWith('"')) {
    if (!raw.endsWith('"') || raw.length < 2) return { ok: false };
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === 'string'
        ? { ok: true, value: parsed }
        : { ok: false };
    } catch {
      return { ok: false };
    }
  }
  if (raw.startsWith("'")) {
    if (!raw.endsWith("'") || raw.length < 2) return { ok: false };
    return { ok: true, value: raw.slice(1, -1).replaceAll("''", "'") };
  }
  return { ok: true, value: raw };
}

function parseStrictScalarValue(
  raw: string,
  format: 'toml' | 'yaml'
):
  | Readonly<{ ok: true; value: StrictFrontmatterScalar }>
  | Readonly<{ code: string; ok: false }> {
  const cleaned = stripInlineFrontmatterComment(raw);
  if (cleaned.length === 0) {
    if (format === 'toml') return { code: 'frontmatter-toml-empty', ok: false };
    return { ok: true, value: '' };
  }
  if (
    /^[&*{!|>%@`?]/.test(cleaned) ||
    cleaned === '|-' ||
    cleaned === '>-' ||
    cleaned === '|+' ||
    cleaned === '>+'
  ) {
    return { code: 'frontmatter-unsupported-scalar', ok: false };
  }
  if (cleaned.startsWith('[')) {
    if (!cleaned.endsWith(']')) {
      return { code: 'frontmatter-unclosed-array', ok: false };
    }
    const inner = cleaned.slice(1, -1).trim();
    if (inner.length === 0) return { ok: true, value: [] };
    const items: StrictFrontmatterScalar[] = [];
    let current = '';
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i];
      if (ch === '\\' && inDouble && i + 1 < inner.length) {
        current += ch + inner[i + 1];
        i += 1;
        continue;
      }
      if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === '"' && !inSingle) inDouble = !inDouble;
      else if (ch === ',' && !inSingle && !inDouble) {
        const parsed = parseStrictScalarValue(current, format);
        if (!parsed.ok) return parsed;
        items.push(parsed.value);
        current = '';
        continue;
      }
      current += ch;
    }
    if (inSingle || inDouble) {
      return { code: 'frontmatter-unterminated-quote', ok: false };
    }
    if (current.trim().length > 0) {
      const parsed = parseStrictScalarValue(current, format);
      if (!parsed.ok) return parsed;
      items.push(parsed.value);
    }
    return { ok: true, value: items };
  }
  if (cleaned.startsWith('"') || cleaned.startsWith("'")) {
    const unquoted = unquoteStrictScalar(cleaned);
    return unquoted.ok
      ? { ok: true, value: unquoted.value }
      : { code: 'frontmatter-malformed-quote', ok: false };
  }
  if (cleaned === 'true') return { ok: true, value: true };
  if (cleaned === 'false') return { ok: true, value: false };
  if (format === 'yaml' && (cleaned === 'null' || cleaned === '~')) {
    return { ok: true, value: null };
  }
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cleaned)) {
    const num = Number(cleaned);
    if (Number.isFinite(num)) return { ok: true, value: num };
  }
  if (
    format === 'toml' &&
    /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?$/.test(
      cleaned
    )
  ) {
    return { ok: true, value: cleaned };
  }
  if (format === 'toml') {
    return { code: 'frontmatter-toml-unquoted', ok: false };
  }
  if (/[[\]{}]/.test(cleaned) || /(?:^|[^\\]):(?:[ \t]|$)/.test(cleaned)) {
    return { code: 'frontmatter-yaml-unquoted-indicator', ok: false };
  }
  return { ok: true, value: cleaned };
}

function parseStrictYamlLines(body: string):
  | Readonly<{
      fields: Readonly<Record<string, StrictFrontmatterScalar>>;
      ok: true;
    }>
  | Readonly<{ code: string; ok: false }> {
  const lines = body.length === 0 ? [] : body.split('\n');
  const fields: Record<string, StrictFrontmatterScalar> = {};
  const seenLower = new Set<string>();
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }
    if (/^[ \t]/.test(line)) {
      return { code: 'frontmatter-yaml-unexpected-indent', ok: false };
    }
    if (
      /^(?:---|\.\.\.|\+\+\+)[ \t]*$/.test(trimmed) ||
      /^%(?:YAML|TAG)\b/i.test(trimmed)
    ) {
      return { code: 'frontmatter-embedded-fence', ok: false };
    }
    if (/^[?{[&*!|>%@`]/.test(trimmed) || trimmed.startsWith('<<')) {
      return { code: 'frontmatter-unsupported-construct', ok: false };
    }

    let rawKey = '';
    let rest = '';
    if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
      const quote = trimmed[0];
      let endQuote = -1;
      for (let j = 1; j < trimmed.length; j += 1) {
        if (quote === '"' && trimmed[j] === '\\') {
          j += 1;
          continue;
        }
        if (trimmed[j] === quote) {
          endQuote = j;
          break;
        }
      }
      if (endQuote === -1 || trimmed[endQuote + 1] !== ':') {
        return { code: 'frontmatter-malformed-quoted-key', ok: false };
      }
      const unquoted = unquoteStrictScalar(trimmed.slice(0, endQuote + 1));
      if (!unquoted.ok) {
        return { code: 'frontmatter-invalid-quoted-key', ok: false };
      }
      rawKey = unquoted.value;
      rest = trimmed.slice(endQuote + 2);
    } else {
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx <= 0) {
        return { code: 'frontmatter-malformed-yaml-line', ok: false };
      }
      rawKey = trimmed.slice(0, colonIdx).trim();
      if (/[{}[\]&*!|>%@`?]/.test(rawKey)) {
        return { code: 'frontmatter-unsupported-key-syntax', ok: false };
      }
      rest = trimmed.slice(colonIdx + 1);
    }

    if (
      rawKey.length === 0 ||
      rawKey === '__proto__' ||
      rawKey === 'constructor' ||
      rawKey === 'prototype'
    ) {
      return { code: 'frontmatter-disallowed-key', ok: false };
    }
    const lowerKey = rawKey.toLowerCase();
    if (seenLower.has(lowerKey)) {
      return { code: 'frontmatter-duplicate-key', ok: false };
    }
    seenLower.add(lowerKey);

    if (rest.length > 0 && !rest.startsWith(' ') && !rest.startsWith('\t')) {
      return { code: 'frontmatter-malformed-separator', ok: false };
    }
    const cleanedRest = stripInlineFrontmatterComment(rest);
    if (cleanedRest.length === 0) {
      const listItems: StrictFrontmatterScalar[] = [];
      let nextIdx = i + 1;
      let sawBlockList = false;
      while (nextIdx < lines.length) {
        const subLine = lines[nextIdx];
        const subTrimmed = subLine.trim();
        if (subTrimmed.length === 0 || subTrimmed.startsWith('#')) {
          nextIdx += 1;
          continue;
        }
        if (!/^[ \t]+/.test(subLine)) break;
        if (!subTrimmed.startsWith('-')) {
          return { code: 'frontmatter-nested-yaml-block', ok: false };
        }
        sawBlockList = true;
        const parsedItem = parseStrictScalarValue(
          subTrimmed.slice(1).trim(),
          'yaml'
        );
        if (!parsedItem.ok) return parsedItem;
        listItems.push(parsedItem.value);
        nextIdx += 1;
      }
      fields[rawKey] = sawBlockList ? listItems : null;
      i = nextIdx;
      continue;
    }

    const parsedValue = parseStrictScalarValue(cleanedRest, 'yaml');
    if (!parsedValue.ok) return parsedValue;
    fields[rawKey] = parsedValue.value;
    i += 1;
  }

  return { fields, ok: true };
}

function parseStrictTomlLines(body: string):
  | Readonly<{
      fields: Readonly<Record<string, StrictFrontmatterScalar>>;
      ok: true;
    }>
  | Readonly<{ code: string; ok: false }> {
  const lines = body.length === 0 ? [] : body.split('\n');
  const fields: Record<string, StrictFrontmatterScalar> = {};
  const seenLower = new Set<string>();

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    if (/^(?:---|\.\.\.|\+\+\+)[ \t]*$/.test(trimmed)) {
      return { code: 'frontmatter-embedded-fence', ok: false };
    }
    if (trimmed.startsWith('[')) {
      return { code: 'frontmatter-toml-table-header', ok: false };
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) {
      return { code: 'frontmatter-malformed-toml-line', ok: false };
    }
    const keyPart = trimmed.slice(0, eqIdx).trim();
    const unquoted =
      keyPart.startsWith('"') || keyPart.startsWith("'")
        ? unquoteStrictScalar(keyPart)
        : { ok: true as const, value: keyPart };
    if (!unquoted.ok || unquoted.value.length === 0) {
      return { code: 'frontmatter-invalid-toml-key', ok: false };
    }
    const rawKey = unquoted.value;
    if (
      rawKey === '__proto__' ||
      rawKey === 'constructor' ||
      rawKey === 'prototype'
    ) {
      return { code: 'frontmatter-disallowed-key', ok: false };
    }
    const lowerKey = rawKey.toLowerCase();
    if (seenLower.has(lowerKey)) {
      return { code: 'frontmatter-duplicate-key', ok: false };
    }
    seenLower.add(lowerKey);
    const parsedValue = parseStrictScalarValue(
      trimmed.slice(eqIdx + 1),
      'toml'
    );
    if (!parsedValue.ok) return parsedValue;
    fields[rawKey] = parsedValue.value;
  }

  return { fields, ok: true };
}

const LOOKS_LIKE_YAML_SETTING =
  /^[ \t]*(?:"[^"]*"|'[^']*'|[^\s#\-?:,[\]{}&*!|>'"%@\u0060<+=~][^\r\n]*?[ \t]*:(?:[ \t]|$)|\{|<<[ \t]*:|[?&*!|>])/;

const LOOKS_LIKE_TOML_SETTING = /^[ \t]*[A-Za-z0-9_.-]+[ \t]*=/;

/** Evaluates parse strict frontmatter local in the workspace migrator and CloudSafe import engine. */
export function parseStrictFrontmatterLocal(
  source: string | Uint8Array
): StrictFrontmatterClassification {
  let text: string;
  if (typeof source === 'string') {
    text = source;
  } else {
    try {
      text = UTF8_DECODER_FATAL.decode(source);
    } catch {
      return Object.freeze({
        code: 'frontmatter-invalid-utf8',
        status: 'malformed',
      });
    }
  }

  const normalized = (text.startsWith(BOM) ? text.slice(1) : text).replaceAll(
    /\r\n?/g,
    '\n'
  );
  const lines = normalized.split('\n');
  const firstLine = lines[0] ?? '';

  if (/^%(?:YAML|TAG)\b/i.test(firstLine.trim())) {
    return Object.freeze({
      code: 'frontmatter-directive-denied',
      status: 'malformed',
    });
  }

  const format: 'toml' | 'yaml' | null = /^---[ \t]*$/.test(firstLine)
    ? 'yaml'
    : /^\+\+\+[ \t]*$/.test(firstLine)
      ? 'toml'
      : null;

  if (!format) {
    return Object.freeze({ status: 'absent' });
  }

  const closePattern =
    format === 'yaml' ? /^(?:---|\.\.\.)[ \t]*$/ : /^\+\+\+[ \t]*$/;
  let closeLineIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (closePattern.test(lines[i])) {
      closeLineIndex = i;
      break;
    }
  }

  if (
    closeLineIndex !== -1 &&
    format === 'yaml' &&
    /^\.\.\.[ \t]*$/.test(lines[closeLineIndex])
  ) {
    return Object.freeze({
      code: 'frontmatter-yaml-ellipsis-denied',
      status: 'malformed',
    });
  }

  if (closeLineIndex === -1) {
    const restLines = lines.slice(1);
    const hasSettingLike = restLines.some((line) =>
      format === 'yaml'
        ? LOOKS_LIKE_YAML_SETTING.test(line)
        : LOOKS_LIKE_TOML_SETTING.test(line)
    );
    if (hasSettingLike) {
      return Object.freeze({
        code: 'frontmatter-unclosed-fence',
        status: 'malformed',
      });
    }
    return Object.freeze({ status: 'absent' });
  }

  const rawBody = lines.slice(1, closeLineIndex).join('\n');
  if (rawBody.trim().length === 0) {
    return Object.freeze({
      fields: Object.freeze({}),
      format,
      raw: rawBody,
      status: 'valid',
    });
  }

  const parsed =
    format === 'yaml'
      ? parseStrictYamlLines(rawBody)
      : parseStrictTomlLines(rawBody);
  if (!parsed.ok) {
    return Object.freeze({
      code: parsed.code,
      status: 'malformed',
    });
  }

  return Object.freeze({
    fields: parsed.fields,
    format,
    raw: rawBody,
    status: 'valid',
  });
}

export function isTruthyPolicyValue(value: StrictFrontmatterScalar): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    return (
      lower === 'true' || lower === 'yes' || lower === 'on' || lower === '1'
    );
  }
  return false;
}

export function isFalsyPolicyValue(value: StrictFrontmatterScalar): boolean {
  if (value === false || value === 0) return true;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    return (
      lower === 'false' || lower === 'no' || lower === 'off' || lower === '0'
    );
  }
  return false;
}
