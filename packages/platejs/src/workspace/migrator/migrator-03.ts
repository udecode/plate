import {
  BOM,
  type CloudSafeStrictEvaluation,
  type MigrationArchiveEntry,
  type MigrationCloudSafePolicy,
  type StrictFrontmatterScalar,
  WorkspaceMigrationError,
  compareBytewise,
  hasControlChar,
  stripControlChars,
} from './migrator-01';
import {
  getAllPolicyKeys,
  isFalsyPolicyValue,
  isTruthyPolicyValue,
  parseStrictFrontmatterLocal,
  resolveCloudSafePolicy,
} from './migrator-02';

/** Evaluates classify frontmatter cloud safe strict in the workspace migrator and CloudSafe import engine. */
export function classifyFrontmatterCloudSafeStrict(
  source: string | Uint8Array,
  policy?: MigrationCloudSafePolicy
): CloudSafeStrictEvaluation {
  const classification = parseStrictFrontmatterLocal(source);
  if (classification.status === 'malformed') {
    return Object.freeze({
      classification,
      code: classification.code,
      ok: false,
      reason: 'frontmatter-malformed',
    });
  }

  const resolved = resolveCloudSafePolicy(policy);
  let sawExplicitOptIn = false;

  if (classification.status === 'valid') {
    for (const [key, value] of Object.entries(classification.fields)) {
      const lowerKey = key.trim().toLowerCase();
      if (
        resolved.denyWhenTrue.has(lowerKey) &&
        (isTruthyPolicyValue(value) || (value !== false && value !== null))
      ) {
        return Object.freeze({
          classification,
          code: 'cloudsafe-deny-true-key',
          key,
          ok: false,
          reason: 'frontmatter-private',
        });
      }
      if (
        resolved.denyWhenFalse.has(lowerKey) &&
        (isFalsyPolicyValue(value) || value !== true)
      ) {
        return Object.freeze({
          classification,
          code: 'cloudsafe-deny-false-key',
          key,
          ok: false,
          reason: 'frontmatter-private',
        });
      }
      const deniedValues = resolved.denyWhenValueIn.get(lowerKey);
      if (deniedValues) {
        if (typeof value !== 'string') {
          return Object.freeze({
            classification,
            code: 'cloudsafe-deny-non-string-value',
            key,
            ok: false,
            reason: 'frontmatter-private',
          });
        }
        if (deniedValues.has(value.trim().toLowerCase())) {
          return Object.freeze({
            classification,
            code: 'cloudsafe-deny-value-in',
            key,
            ok: false,
            reason: 'frontmatter-private',
          });
        }
      }
      if (resolved.optInKeys.has(lowerKey) && value === true) {
        sawExplicitOptIn = true;
      }
      if (
        lowerKey === 'visibility' &&
        typeof value === 'string' &&
        value.trim().toLowerCase() === 'public'
      ) {
        sawExplicitOptIn = true;
      }
    }
  }

  if (resolved.requireExplicitOptIn && !sawExplicitOptIn) {
    return Object.freeze({
      classification,
      code: 'cloudsafe-opt-in-required',
      ok: false,
      reason: 'explicit-opt-in-required',
    });
  }

  return Object.freeze({
    classification,
    ok: true,
  });
}

export function splitFrontmatterAndBody(raw: string): Readonly<{
  body: string;
  format: 'toml' | 'yaml' | null;
  rawHeader: string | null;
}> {
  const normalized = (raw.startsWith(BOM) ? raw.slice(1) : raw).replaceAll(
    /\r\n?/g,
    '\n'
  );
  const lines = normalized.split('\n');
  const firstLine = lines[0] ?? '';
  const format: 'toml' | 'yaml' | null = /^---[ \t]*$/.test(firstLine)
    ? 'yaml'
    : /^\+\+\+[ \t]*$/.test(firstLine)
      ? 'toml'
      : null;

  if (!format) {
    return { body: normalized, format: null, rawHeader: null };
  }
  const closePattern =
    format === 'yaml' ? /^(?:---|\.\.\.)[ \t]*$/ : /^\+\+\+[ \t]*$/;
  for (let i = 1; i < lines.length; i += 1) {
    if (closePattern.test(lines[i])) {
      return {
        body: lines
          .slice(i + 1)
          .join('\n')
          .replace(/^\n+/, ''),
        format,
        rawHeader: lines.slice(1, i).join('\n'),
      };
    }
  }
  return {
    body: lines.slice(1).join('\n').replace(/^\n+/, ''),
    format,
    rawHeader: lines.slice(1).join('\n'),
  };
}

const SAFE_FRONTMATTER_IDENTIFIER_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;

function formatYamlKey(key: string): string {
  if (SAFE_FRONTMATTER_IDENTIFIER_RE.test(key)) return key;
  return JSON.stringify(key);
}

function formatStrictScalar(
  value: StrictFrontmatterScalar,
  format: 'toml' | 'yaml'
): string {
  if (value === null) {
    return format === 'toml' ? '""' : 'null';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '0';
  }
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const flat = value.map((item) => {
      if (Array.isArray(item)) {
        return JSON.stringify(JSON.stringify(item));
      }
      return formatStrictScalar(item, format);
    });
    return `[${flat.join(', ')}]`;
  }
  return JSON.stringify(String(value));
}

function sanitizeFrontmatterKeyName(
  rawKey: string,
  options: Readonly<{
    namespacePolicyKeys: boolean;
    policyKeys: ReadonlySet<string>;
  }>
): string {
  let key = stripControlChars(rawKey.trim(), ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
  if (key.length === 0) key = 'prop_field';
  const lower = key.toLowerCase();
  if (
    lower === '__proto__' ||
    lower === 'constructor' ||
    lower === 'prototype'
  ) {
    return `prop_${lower.replaceAll(/[^a-z0-9_]/g, '')}`;
  }
  if (options.namespacePolicyKeys && options.policyKeys.has(lower)) {
    return `prop_${lower.replaceAll(/[^a-z0-9_-]/g, '_')}`;
  }
  return key;
}

/** Structured emit strict frontmatter options contract in the workspace migrator and CloudSafe import engine. */
export type EmitStrictFrontmatterOptions = Readonly<{
  cloudSafePolicy?: MigrationCloudSafePolicy;
  format?: 'toml' | 'yaml';
  namespaceImportedPolicyKeys?: boolean;
  priorityCloudSafeFields?: Readonly<Record<string, StrictFrontmatterScalar>>;
}>;

/** Evaluates emit strict frontmatter in the workspace migrator and CloudSafe import engine. */
export function emitStrictFrontmatter(
  fields: Readonly<Record<string, StrictFrontmatterScalar>>,
  body: string,
  options?: EmitStrictFrontmatterOptions
): Readonly<{
  fields: Readonly<Record<string, StrictFrontmatterScalar>>;
  markdown: string;
}> {
  const format = options?.format ?? 'yaml';
  const resolved = resolveCloudSafePolicy(options?.cloudSafePolicy);
  const policyKeys = getAllPolicyKeys(resolved);
  const ordered = new Map<
    string,
    Readonly<{ key: string; value: StrictFrontmatterScalar }>
  >();

  if (options?.priorityCloudSafeFields) {
    for (const [k, v] of Object.entries(options.priorityCloudSafeFields)) {
      const safeKey = sanitizeFrontmatterKeyName(k, {
        namespacePolicyKeys: false,
        policyKeys,
      });
      ordered.set(safeKey.toLowerCase(), { key: safeKey, value: v });
    }
  }

  for (const [k, v] of Object.entries(fields)) {
    const safeKey = sanitizeFrontmatterKeyName(k, {
      namespacePolicyKeys: Boolean(options?.namespaceImportedPolicyKeys),
      policyKeys,
    });
    const lower = safeKey.toLowerCase();
    if (!ordered.has(lower)) {
      ordered.set(lower, { key: safeKey, value: v });
    }
  }

  const emittedFields: Record<string, StrictFrontmatterScalar> = {};
  const lines: string[] = [];
  for (const { key, value } of ordered.values()) {
    emittedFields[key] = value;
    const formattedKey = formatYamlKey(key);
    const formattedValue = formatStrictScalar(value, format);
    lines.push(
      format === 'toml'
        ? `${formattedKey} = ${formattedValue}`
        : `${formattedKey}: ${formattedValue}`
    );
  }

  const cleanBody = body.replaceAll(/\r\n?/g, '\n').replace(/^\n+/, '');
  if (lines.length === 0) {
    return { fields: emittedFields, markdown: cleanBody };
  }
  const fence = format === 'toml' ? '+++' : '---';
  const markdown =
    cleanBody.length > 0
      ? `${fence}\n${lines.join('\n')}\n${fence}\n\n${cleanBody}`
      : `${fence}\n${lines.join('\n')}\n${fence}\n`;

  return { fields: emittedFields, markdown };
}

/** Structured apply cloud safe tag options contract in the workspace migrator and CloudSafe import engine. */
export type ApplyCloudSafeTagOptions = Readonly<{
  cloudSafePolicy?: MigrationCloudSafePolicy;
  reason?: string;
}>;

/**
 * Single shared CloudSafe frontmatter tagger reused by MIT, Pro, and Business.
 * Guarantees valid leading frontmatter that denies cloud/AI egress under the active policy,
 * including custom denyWhenTrueKeys / denyWhenFalseKeys policies and malformed/TOML sources.
 */
export function applyCloudSafeFrontmatterTag(
  markdown: string,
  options?: ApplyCloudSafeTagOptions
): Readonly<{
  fields: Readonly<Record<string, StrictFrontmatterScalar>>;
  markdown: string;
}> {
  const resolved = resolveCloudSafePolicy(options?.cloudSafePolicy);
  const parsed = parseStrictFrontmatterLocal(markdown);
  const split = splitFrontmatterAndBody(markdown);
  const priorityFields: Record<string, StrictFrontmatterScalar> = {};

  // Always set canonical keys plus the active policy's first deny key when custom keys are configured.
  const firstDenyTrue = [...resolved.denyWhenTrue].sort(compareBytewise)[0];
  const firstDenyFalse = [...resolved.denyWhenFalse].sort(compareBytewise)[0];
  if (resolved.denyWhenTrue.has('private')) {
    priorityFields.private = true;
  } else if (firstDenyTrue) {
    priorityFields[firstDenyTrue] = true;
  }
  if (resolved.denyWhenFalse.has('cloud_safe')) {
    priorityFields.cloud_safe = false;
  } else if (firstDenyFalse) {
    priorityFields[firstDenyFalse] = false;
  }
  if (!priorityFields.private && !firstDenyTrue && !firstDenyFalse) {
    const firstValueEntry = [...resolved.denyWhenValueIn.entries()][0];
    if (firstValueEntry) {
      const [k, vals] = firstValueEntry;
      const firstVal = [...vals][0];
      if (firstVal) priorityFields[k] = firstVal;
    } else {
      priorityFields.private = true;
      priorityFields.cloud_safe = false;
    }
  }
  if (options?.reason) {
    priorityFields.cloudsafe_reason = options.reason;
  }

  let existingFields: Readonly<Record<string, StrictFrontmatterScalar>> = {};
  let finalBody = split.body;
  let format: 'toml' | 'yaml' = 'yaml';

  if (parsed.status === 'valid') {
    ({ format } = parsed);
    const filtered: Record<string, StrictFrontmatterScalar> = {};
    for (const [k, v] of Object.entries(parsed.fields)) {
      const lower = k.toLowerCase();
      // Remove conflicting opt-in keys when forcing privacy.
      if (resolved.optInKeys.has(lower) && v === true) continue;
      if (
        lower === 'visibility' &&
        typeof v === 'string' &&
        v.trim().toLowerCase() === 'public'
      ) {
        continue;
      }
      filtered[k] = v;
    }
    existingFields = filtered;
  } else if (parsed.status === 'malformed') {
    const preservedBlock = split.rawHeader?.trim();
    if (preservedBlock) {
      finalBody =
        `> [!warning] Preserved malformed frontmatter (CloudSafe locked)\n\n` +
        `~~~~text\n${preservedBlock.replaceAll('~~~~', '~~~')}\n~~~~\n\n${split.body}`;
    }
  }

  return emitStrictFrontmatter(existingFields, finalBody, {
    cloudSafePolicy: options?.cloudSafePolicy,
    format,
    namespaceImportedPolicyKeys: false,
    priorityCloudSafeFields: priorityFields,
  });
}

// Unified Derived Path Sanitizer & Collision Allocator

const WINDOWS_RESERVED_NAMES = new Set([
  'aux',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'con',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
  'nul',
  'prn',
]);

const RESERVED_CONTROL_SEGMENTS = new Set([
  '.git',
  '.obsidian',
  '.trash',
  '.workspace',
  '__macosx',
  'logseq',
]);

/** Evaluates sanitize migrated segment in the workspace migrator and CloudSafe import engine. */
export function sanitizeMigratedSegment(
  raw: string,
  fallback = 'untitled'
): string {
  const nfc = raw.normalize('NFC');
  let cleaned = stripControlChars(nfc)
    .replaceAll(/[<>:"/\\|?*#]/g, '-')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');

  if (cleaned.length === 0 || cleaned === '.' || cleaned === '..') {
    cleaned = fallback;
  }

  const dotIdx = cleaned.lastIndexOf('.');
  const stem = dotIdx > 0 ? cleaned.slice(0, dotIdx) : cleaned;
  const ext = dotIdx > 0 ? cleaned.slice(dotIdx) : '';
  const lowerStem = stem.toLowerCase();

  if (
    WINDOWS_RESERVED_NAMES.has(lowerStem) ||
    RESERVED_CONTROL_SEGMENTS.has(cleaned.toLowerCase())
  ) {
    cleaned = `doc-${stem}${ext}`;
  }

  if (cleaned.length > 120) {
    cleaned = `${stem.slice(0, 100)}${ext}`;
  }
  return cleaned;
}

/** Evaluates sanitize migrated vault path in the workspace migrator and CloudSafe import engine. */
export function sanitizeMigratedVaultPath(
  rawPath: string,
  options?: Readonly<{
    defaultExt?: string;
    prefixDir?: string;
  }>
): string {
  const normalized = rawPath.normalize('NFC').replaceAll('\\', '/');
  const rawSegments = normalized
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.' && s !== '..');

  const safeSegments: string[] = [];
  for (let i = 0; i < rawSegments.length; i += 1) {
    const seg = rawSegments[i];
    if (RESERVED_CONTROL_SEGMENTS.has(seg.toLowerCase())) continue;
    safeSegments.push(
      sanitizeMigratedSegment(
        seg,
        i === rawSegments.length - 1 ? 'untitled' : 'folder'
      )
    );
  }

  if (safeSegments.length === 0) {
    safeSegments.push('untitled');
  }

  if (options?.defaultExt) {
    const lastIdx = safeSegments.length - 1;
    const last = safeSegments[lastIdx];
    if (!last.toLowerCase().endsWith(options.defaultExt.toLowerCase())) {
      const dotIdx = last.lastIndexOf('.');
      const stem = dotIdx > 0 ? last.slice(0, dotIdx) : last;
      safeSegments[lastIdx] = `${stem}${options.defaultExt}`;
    }
  }

  if (options?.prefixDir) {
    const prefix = sanitizeMigratedSegment(options.prefixDir, 'docs');
    if (safeSegments[0]?.toLowerCase() !== prefix.toLowerCase()) {
      return `${prefix}/${safeSegments.join('/')}`;
    }
  }

  return safeSegments.join('/');
}

export function allocateUniqueVaultPath(
  desiredPath: string,
  usedLowerPaths: Set<string>
): Readonly<{ collided: boolean; path: string }> {
  const lower = desiredPath.toLowerCase();
  if (!usedLowerPaths.has(lower)) {
    usedLowerPaths.add(lower);
    return { collided: false, path: desiredPath };
  }
  const slashIdx = desiredPath.lastIndexOf('/');
  const dir = slashIdx !== -1 ? desiredPath.slice(0, slashIdx + 1) : '';
  const file = slashIdx !== -1 ? desiredPath.slice(slashIdx + 1) : desiredPath;
  const dotIdx = file.lastIndexOf('.');
  const stem = dotIdx > 0 ? file.slice(0, dotIdx) : file;
  const ext = dotIdx > 0 ? file.slice(dotIdx) : '';

  let suffix = 2;
  while (true) {
    const candidate = `${dir}${stem}-${suffix}${ext}`;
    const candidateLower = candidate.toLowerCase();
    if (!usedLowerPaths.has(candidateLower)) {
      usedLowerPaths.add(candidateLower);
      return { collided: true, path: candidate };
    }
    suffix += 1;
  }
}

// Hardened Web-Standard PKZIP Reader & Deterministic STORE Writer

export const ZIP_EOCD_SIG = 0x06_05_4b_50;

export const ZIP_CDH_SIG = 0x02_01_4b_50;

export const ZIP_LFH_SIG = 0x04_03_4b_50;

// Bits 0 (encrypted), 6 (strong), 13 (central dir encrypted)
export const ZIP_ENCRYPTION_MASK = 0x20_41;

export const ZIP_DATA_DESCRIPTOR_FLAG = 0x00_08;

export const ZIP_UTF8_FLAG = 0x08_00;

export function isControlOrOsJunkPath(rawPath: string): boolean {
  const normalized = rawPath.replaceAll('\\', '/');
  const parts = normalized.split('/').filter((p) => p.length > 0);
  if (parts.length === 0) return true;
  if (parts[0] === '__MACOSX') return true;
  const last = parts.at(-1);
  if (
    !last ||
    last === '.DS_Store' ||
    last === 'Thumbs.db' ||
    last.startsWith('._')
  ) {
    return true;
  }
  return false;
}

export function validateZipEntryPath(rawPath: string): string {
  if (
    hasControlChar(rawPath) ||
    rawPath.startsWith('/') ||
    rawPath.startsWith('\\') ||
    /^[A-Za-z]:/.test(rawPath) ||
    rawPath.startsWith('//')
  ) {
    throw new WorkspaceMigrationError(
      'migration-zip-path-traversal',
      'ZIP entry contains an absolute, drive-letter, or control-character path.'
    );
  }
  const normalized = rawPath.normalize('NFC').replaceAll('\\', '/');
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '..') {
      throw new WorkspaceMigrationError(
        'migration-zip-path-traversal',
        'ZIP entry attempts directory traversal via "..".'
      );
    }
  }
  return normalized.replace(/\/+$/, '');
}

export async function inflateRawBounded(
  compressed: Uint8Array,
  maxEntryBytes: number,
  remainingExpandedBytes: number,
  maxCompressionRatio: number,
  minRatioCheckBytes: number,
  outerCompressedBasis: number
): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new WorkspaceMigrationError(
      'migration-zip-invalid',
      'DecompressionStream is unavailable in this runtime.'
    );
  }
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  const writePromise = (async () => {
    try {
      await writer.write(
        compressed.buffer.slice(
          compressed.byteOffset,
          compressed.byteOffset + compressed.byteLength
        ) as ArrayBuffer
      );
      await writer.close();
    } catch {
      // Reader abort surfaces below.
    }
  })();

  const chunks: Uint8Array[] = [];
  let total = 0;
  const effectiveMax = Math.min(maxEntryBytes, remainingExpandedBytes);
  const compBasis = Math.max(1, compressed.byteLength, outerCompressedBasis);

  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value;
      total += chunk.byteLength;
      if (total > effectiveMax) {
        await reader.cancel();
        throw new WorkspaceMigrationError(
          'migration-zip-bomb',
          'ZIP entry exceeded expanded byte limit during streaming inflation.'
        );
      }
      if (
        total >= minRatioCheckBytes &&
        total / compBasis > maxCompressionRatio
      ) {
        await reader.cancel();
        throw new WorkspaceMigrationError(
          'migration-zip-bomb',
          'ZIP entry exceeded compression ratio limit during streaming inflation.'
        );
      }
      chunks.push(chunk);
    }
  } finally {
    await writePromise;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export function findEocdOffset(bytes: Uint8Array): number {
  const minPos = Math.max(0, bytes.length - 65_557);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let pos = bytes.length - 22; pos >= minPos; pos -= 1) {
    if (view.getUint32(pos, true) === ZIP_EOCD_SIG) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.length) {
        return pos;
      }
    }
  }
  return -1;
}

export type ZipReadBudget = {
  entries: MigrationArchiveEntry[];
  outerInputBytes: number;
  seenLowerPaths: Set<string>;
  skippedControlEntries: string[];
  totalCompressedBytes: number;
  totalExpandedBytes: number;
};
