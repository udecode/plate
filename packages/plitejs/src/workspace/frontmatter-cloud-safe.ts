import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../core/sensitivity';
import {
  readDocumentSensitivity,
  readExplicitSensitivityLabelFailClosed,
} from '../core/sensitivity-document';
import type { EditorDocumentValue } from '../interfaces/editor';
import type { EditorJsonValue } from '../interfaces/json';
import { sha256HexSync } from '../sync/wire/sha256';
import type { FileSystemAdapter, VaultPath } from './fs-adapter';
import type { DocId } from './types';

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const BOM = '\uFEFF';
const MARKDOWN_FRONTMATTER_META_KEY = 'markdown.frontmatter';

/** Result of strict fail-closed YAML/TOML frontmatter classification. */
export type StrictFrontmatterResult =
  | Readonly<{
      status: 'absent';
    }>
  | Readonly<{
      fields: Readonly<Record<string, EditorJsonValue>>;
      format: 'toml' | 'yaml';
      raw: string;
      status: 'valid';
    }>
  | Readonly<{
      detail: string;
      status: 'malformed';
    }>;

/** Machine-readable reason why `CloudSafe` denied cloud AI or sync egress. */
export type CloudSafeDenialReason =
  | 'authority-lost'
  | 'disk-hash-mismatch'
  | 'explicit-opt-in-required'
  | 'frontmatter-malformed'
  | 'frontmatter-private'
  | 'invalid-receipt'
  | 'missing-file'
  | 'policy-mismatch'
  | 'sensitivity-exceeded';

/** Policy governing fail-closed `CloudSafe` frontmatter and sensitivity inspection. */
export type CloudSafePolicy = Readonly<{
  /** Keys whose `false` (or falsy string) value denies cloud dispatch. */
  denyWhenFalseKeys?: readonly string[];
  /** Keys whose `true` (or truthy string) value denies cloud dispatch. */
  denyWhenTrueKeys?: readonly string[];
  /** Map of lowercase key -> disallowed string values (case-insensitive). */
  denyWhenValueIn?: Readonly<Record<string, readonly string[]>>;
  /** Optional sensitivity property key inspected on document blocks/records/frontmatter (default `'sensitivity'`). */
  labelProperty?: string;
  /** Optional maximum sensitivity label permitted for cloud egress (`maxSensitivity ⊒ docSensitivity`). */
  maxSensitivity?: SensitivityLabel;
  /** Keys accepted as explicit opt-in when `requireExplicitOptIn` is `true`. */
  optInKeys?: readonly string[];
  /** When `true`, only documents explicitly opted in pass. Default `false`. */
  requireExplicitOptIn?: boolean;
  /** Sensitivity lattice governing `maxSensitivity` comparisons (default `DEFAULT_SENSITIVITY_LATTICE`). */
  sensitivityLattice?: SensitivityLattice;
}>;

/** Default fail-closed `CloudSafePolicy` covering Reflect Open and Obsidian conventions. */
export const DEFAULT_CLOUD_SAFE_POLICY: Readonly<{
  denyWhenFalseKeys: readonly string[];
  denyWhenTrueKeys: readonly string[];
  denyWhenValueIn: Readonly<Record<string, readonly string[]>>;
  optInKeys: readonly string[];
  requireExplicitOptIn: boolean;
}> = Object.freeze({
  denyWhenFalseKeys: Object.freeze([
    'ai',
    'ai_allowed',
    'aiallowed',
    'cloud',
    'cloud_safe',
    'cloudsafe',
  ]),
  denyWhenTrueKeys: Object.freeze([
    'local_only',
    'localonly',
    'no_cloud',
    'nocloud',
    'private',
  ]),
  denyWhenValueIn: Object.freeze({
    sync: Object.freeze(['disabled', 'local', 'none', 'off']),
    visibility: Object.freeze([
      'confidential',
      'internal',
      'local',
      'private',
      'restricted',
      'secret',
    ]),
  }),
  optInKeys: Object.freeze(['cloud_safe', 'cloudsafe', 'public']),
  requireExplicitOptIn: false,
});

/** Pure frontmatter evaluation result (without disk I/O). */
export type CloudSafeEvaluation =
  | Readonly<{
      frontmatter: Readonly<Record<string, EditorJsonValue>> | null;
      ok: true;
    }>
  | Readonly<{
      detail: string;
      key?: string;
      ok: false;
      reason: CloudSafeDenialReason;
    }>;

/** Immutable verified disk payload carried inside a `CloudSafeReceipt`. */
export type CloudSafeFilePayload = Readonly<{
  diskSha256: string;
  docId?: DocId;
  frontmatter: Readonly<Record<string, EditorJsonValue>> | null;
  relPath: VaultPath;
  text: string;
}>;

/**
 * Unforgeable runtime-verified CloudSafe authorization receipt.
 * Backed by a module-private `WeakSet` so object spreads (`{ ...receipt, value: evil }`)
 * or structural casts cannot pass `isCloudSafeReceipt` or `assertCloudSafeReceipt`.
 */
export interface CloudSafeReceipt<T> {
  readonly diskSha256: string;
  readonly docId?: DocId;
  readonly policyFingerprint: string;
  readonly relPath: VaultPath;
  readonly value: Readonly<T>;
  readonly verifiedAt: number;
}

/** Result returned by `verifyCloudSafeFile` and `bridge.checkCloudSafe`. */
export type CloudSafeResult<T> =
  | Readonly<{ ok: true; receipt: CloudSafeReceipt<T> }>
  | Readonly<{
      detail: string;
      key?: string;
      ok: false;
      reason: CloudSafeDenialReason;
    }>;

/** Options for `verifyCloudSafeFile`. */
export type VerifyCloudSafeFileOptions = Readonly<{
  docId?: DocId;
  expectedDiskSha256?: string;
  /** Live in-memory document checked alongside disk; denies if EITHER denies. */
  liveDocument?: EditorDocumentValue;
  now?: () => number;
  policy?: CloudSafePolicy;
}>;

type ResolvedCloudSafePolicy = Readonly<{
  denyWhenFalse: ReadonlySet<string>;
  denyWhenTrue: ReadonlySet<string>;
  denyWhenValueIn: ReadonlyMap<string, ReadonlySet<string>>;
  fingerprint: string;
  labelProperty: string;
  maxSensitivity: SensitivityLabel | undefined;
  optInKeys: ReadonlySet<string>;
  requireExplicitOptIn: boolean;
  sensitivityLattice: SensitivityLattice;
}>;

const verifiedReceipts = new WeakSet<object>();

const deepFreeze = <T>(value: T): T => {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) {
    deepFreeze(child);
  }

  return value;
};

const resolvePolicy = (policy?: CloudSafePolicy): ResolvedCloudSafePolicy => {
  const denyWhenFalseList = [
    ...(policy?.denyWhenFalseKeys ??
      DEFAULT_CLOUD_SAFE_POLICY.denyWhenFalseKeys),
  ]
    .map((k) => k.trim().toLowerCase())
    .sort();
  const denyWhenTrueList = [
    ...(policy?.denyWhenTrueKeys ?? DEFAULT_CLOUD_SAFE_POLICY.denyWhenTrueKeys),
  ]
    .map((k) => k.trim().toLowerCase())
    .sort();
  const rawValueIn =
    policy?.denyWhenValueIn ?? DEFAULT_CLOUD_SAFE_POLICY.denyWhenValueIn;
  const denyWhenValueIn = new Map<string, ReadonlySet<string>>();
  const canonicalValueIn: Record<string, string[]> = {};

  for (const key of Object.keys(rawValueIn).sort()) {
    const normalizedKey = key.trim().toLowerCase();
    const values = [...rawValueIn[key]]
      .map((v) => v.trim().toLowerCase())
      .sort();

    denyWhenValueIn.set(normalizedKey, new Set(values));
    canonicalValueIn[normalizedKey] = values;
  }
  const optInList = [
    ...(policy?.optInKeys ?? DEFAULT_CLOUD_SAFE_POLICY.optInKeys),
  ]
    .map((k) => k.trim().toLowerCase())
    .sort();
  const requireExplicitOptIn =
    policy?.requireExplicitOptIn ??
    DEFAULT_CLOUD_SAFE_POLICY.requireExplicitOptIn;
  const sensitivityLattice =
    policy?.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const labelProperty = policy?.labelProperty ?? DEFAULT_SENSITIVITY_PROPERTY;
  const maxSensitivity =
    policy?.maxSensitivity !== undefined
      ? sensitivityLattice.normalize(policy.maxSensitivity)
      : undefined;

  const fingerprint = sha256HexSync(
    JSON.stringify({
      denyWhenFalseList,
      denyWhenTrueList,
      canonicalValueIn,
      labelProperty:
        labelProperty === DEFAULT_SENSITIVITY_PROPERTY
          ? undefined
          : labelProperty,
      maxSensitivity: maxSensitivity ?? undefined,
      optInList,
      requireExplicitOptIn,
      sensitivityLattice:
        maxSensitivity !== undefined
          ? sensitivityLattice.fingerprint
          : undefined,
    })
  );

  return {
    denyWhenFalse: new Set(denyWhenFalseList),
    denyWhenTrue: new Set(denyWhenTrueList),
    denyWhenValueIn,
    fingerprint,
    labelProperty,
    maxSensitivity,
    optInKeys: new Set(optInList),
    requireExplicitOptIn,
    sensitivityLattice,
  };
};

const stripInlineComment = (raw: string): string => {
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
};

const unquoteStrict = (
  raw: string
): Readonly<{ ok: true; value: string }> | Readonly<{ ok: false }> => {
  if (raw.startsWith('"')) {
    if (!raw.endsWith('"') || raw.length < 2) return { ok: false };
    try {
      const parsed = JSON.parse(raw) as unknown;

      return typeof parsed === 'string'
        ? { ok: true, value: parsed }
        : { ok: false };
    } catch {
      return { ok: false };
    }
  }
  if (raw.startsWith("'")) {
    if (!raw.endsWith("'") || raw.length < 2) return { ok: false };
    const inner = raw.slice(1, -1).replaceAll("''", "'");

    return { ok: true, value: inner };
  }

  return { ok: true, value: raw };
};

const parseScalarValue = (
  raw: string,
  format: 'toml' | 'yaml'
):
  | Readonly<{ ok: true; value: EditorJsonValue }>
  | Readonly<{ detail: string; ok: false }> => {
  const cleaned = stripInlineComment(raw);

  if (cleaned.length === 0) {
    if (format === 'toml') {
      return { detail: 'Empty TOML value.', ok: false };
    }

    return { ok: true, value: '' };
  }

  // Fail closed on YAML anchors, aliases, flow maps, tags, block scalars, and directives.
  if (
    /^[&*{!|>%@`?]/.test(cleaned) ||
    cleaned === '|-' ||
    cleaned === '>-' ||
    cleaned === '|+' ||
    cleaned === '>+'
  ) {
    return {
      detail: `Unsupported YAML/TOML scalar construct "${cleaned}".`,
      ok: false,
    };
  }

  if (cleaned.startsWith('[')) {
    if (!cleaned.endsWith(']')) {
      return { detail: `Unclosed inline array "${cleaned}".`, ok: false };
    }
    const inner = cleaned.slice(1, -1).trim();

    if (inner.length === 0) return { ok: true, value: [] };

    const items: EditorJsonValue[] = [];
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
        const parsed = parseScalarValue(current, format);

        if (!parsed.ok) return parsed;
        items.push(parsed.value);
        current = '';
        continue;
      }
      current += ch;
    }
    if (inSingle || inDouble) {
      return { detail: 'Unterminated quote inside inline array.', ok: false };
    }
    if (current.trim().length > 0) {
      const parsed = parseScalarValue(current, format);

      if (!parsed.ok) return parsed;
      items.push(parsed.value);
    }

    return { ok: true, value: items };
  }

  if (cleaned.startsWith('"') || cleaned.startsWith("'")) {
    const unquoted = unquoteStrict(cleaned);

    return unquoted.ok
      ? { ok: true, value: unquoted.value }
      : { detail: `Malformed quoted string "${cleaned}".`, ok: false };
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
    return {
      detail: `Malformed unquoted TOML scalar "${cleaned}".`,
      ok: false,
    };
  }

  // Reject YAML flow indicators and nested mapping colons (`plain: value`) in unquoted scalars.
  if (/[[\]{}]/.test(cleaned) || /(?:^|[^\\]):(?:[ \t]|$)/.test(cleaned)) {
    return {
      detail: `Malformed unquoted YAML scalar "${cleaned}".`,
      ok: false,
    };
  }

  return { ok: true, value: cleaned };
};

const parseStrictYamlBlock = (
  body: string
):
  | Readonly<{
      fields: Readonly<Record<string, EditorJsonValue>>;
      ok: true;
    }>
  | Readonly<{ detail: string; ok: false }> => {
  const lines = body.length === 0 ? [] : body.split('\n');
  const fields: Record<string, EditorJsonValue> = {};
  const seenLowerKeys = new Set<string>();
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }
    if (/^[ \t]/.test(line)) {
      return {
        detail: `Unexpected indented YAML line "${trimmed}".`,
        ok: false,
      };
    }
    if (
      /^(?:---|\.\.\.|\+\+\+)[ \t]*$/.test(trimmed) ||
      /^%(?:YAML|TAG)\b/i.test(trimmed)
    ) {
      return {
        detail: `Embedded frontmatter fence or directive "${trimmed}".`,
        ok: false,
      };
    }
    if (/^[?{[&*!|>%@`]/.test(trimmed) || trimmed.startsWith('<<')) {
      return {
        detail: `Unsupported YAML construct "${trimmed}".`,
        ok: false,
      };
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
        return { detail: `Malformed quoted YAML key "${trimmed}".`, ok: false };
      }
      const unquoted = unquoteStrict(trimmed.slice(0, endQuote + 1));

      if (!unquoted.ok) {
        return { detail: `Invalid quoted YAML key "${trimmed}".`, ok: false };
      }
      rawKey = unquoted.value;
      rest = trimmed.slice(endQuote + 2);
    } else {
      const colonIdx = trimmed.indexOf(':');

      if (colonIdx <= 0) {
        return { detail: `Malformed YAML line "${trimmed}".`, ok: false };
      }
      rawKey = trimmed.slice(0, colonIdx).trim();
      if (/[{}[\]&*!|>%@`?]/.test(rawKey)) {
        return {
          detail: `Unsupported YAML key syntax "${rawKey}".`,
          ok: false,
        };
      }
      rest = trimmed.slice(colonIdx + 1);
    }

    if (
      rawKey.length === 0 ||
      rawKey === '__proto__' ||
      rawKey === 'constructor' ||
      rawKey === 'prototype'
    ) {
      return { detail: `Disallowed frontmatter key "${rawKey}".`, ok: false };
    }
    const lowerKey = rawKey.toLowerCase();

    if (seenLowerKeys.has(lowerKey)) {
      return {
        detail: `Duplicate frontmatter key "${rawKey}".`,
        ok: false,
      };
    }
    seenLowerKeys.add(lowerKey);

    if (rest.length > 0 && !rest.startsWith(' ') && !rest.startsWith('\t')) {
      return {
        detail: `Malformed YAML key separator "${trimmed}".`,
        ok: false,
      };
    }

    const cleanedRest = stripInlineComment(rest);

    if (cleanedRest.length === 0) {
      // Check for indented YAML list (`- item`) or nested mapping.
      const listItems: EditorJsonValue[] = [];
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
          return {
            detail: `Unsupported nested YAML block under "${rawKey}".`,
            ok: false,
          };
        }
        sawBlockList = true;
        const itemRaw = subTrimmed.slice(1).trim();
        const parsedItem = parseScalarValue(itemRaw, 'yaml');

        if (!parsedItem.ok) return parsedItem;
        listItems.push(parsedItem.value);
        nextIdx += 1;
      }

      fields[rawKey] = sawBlockList ? listItems : null;
      i = nextIdx;
      continue;
    }

    const parsedValue = parseScalarValue(cleanedRest, 'yaml');

    if (!parsedValue.ok) return parsedValue;
    fields[rawKey] = parsedValue.value;
    i += 1;
  }

  return { fields: deepFreeze(fields), ok: true };
};

const parseStrictTomlBlock = (
  body: string
):
  | Readonly<{
      fields: Readonly<Record<string, EditorJsonValue>>;
      ok: true;
    }>
  | Readonly<{ detail: string; ok: false }> => {
  const lines = body.length === 0 ? [] : body.split('\n');
  const fields: Record<string, EditorJsonValue> = {};
  const seenLowerKeys = new Set<string>();

  for (const line of lines) {
    const trimmed = line.trim();

    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    if (/^(?:---|\.\.\.|\+\+\+)[ \t]*$/.test(trimmed)) {
      return {
        detail: `Embedded frontmatter fence "${trimmed}" inside TOML block.`,
        ok: false,
      };
    }
    if (trimmed.startsWith('[')) {
      return {
        detail: `Unsupported TOML table header "${trimmed}" in strict frontmatter.`,
        ok: false,
      };
    }

    const eqIdx = trimmed.indexOf('=');

    if (eqIdx <= 0) {
      return { detail: `Malformed TOML line "${trimmed}".`, ok: false };
    }
    const keyPart = trimmed.slice(0, eqIdx).trim();
    const unquotedKey =
      keyPart.startsWith('"') || keyPart.startsWith("'")
        ? unquoteStrict(keyPart)
        : { ok: true as const, value: keyPart };

    if (!unquotedKey.ok || unquotedKey.value.length === 0) {
      return { detail: `Invalid TOML key "${keyPart}".`, ok: false };
    }
    const rawKey = unquotedKey.value;

    if (
      rawKey === '__proto__' ||
      rawKey === 'constructor' ||
      rawKey === 'prototype'
    ) {
      return { detail: `Disallowed frontmatter key "${rawKey}".`, ok: false };
    }
    const lowerKey = rawKey.toLowerCase();

    if (seenLowerKeys.has(lowerKey)) {
      return {
        detail: `Duplicate frontmatter key "${rawKey}".`,
        ok: false,
      };
    }
    seenLowerKeys.add(lowerKey);

    const parsedValue = parseScalarValue(trimmed.slice(eqIdx + 1), 'toml');

    if (!parsedValue.ok) return parsedValue;
    fields[rawKey] = parsedValue.value;
  }

  return { fields: deepFreeze(fields), ok: true };
};

const LOOKS_LIKE_YAML_SETTING =
  /^[ \t]*(?:"[^"]*"|'[^']*'|[^\s#\-?:,[\]{}&*!|>'"%@\u0060<+=~][^\r\n]*?[ \t]*:(?:[ \t]|$)|\{|<<[ \t]*:|[?&*!|>])/;
const LOOKS_LIKE_TOML_SETTING = /^[ \t]*[A-Za-z0-9_.-]+[ \t]*=/;

/**
 * Strict, fail-closed YAML/TOML frontmatter classifier.
 * Distinguishes `'absent'`, `'valid'`, and `'malformed'` — rejecting invalid UTF-8,
 * `%YAML`/`%TAG` directives, unclosed fences containing key-value content, duplicate
 * keys, anchors/aliases/merge keys, and unsupported constructs.
 */
export const parseStrictFrontmatter = (
  source: string | Uint8Array
): StrictFrontmatterResult => {
  let text: string;

  if (typeof source === 'string') {
    text = source;
  } else {
    try {
      text = UTF8_DECODER.decode(source);
    } catch {
      return Object.freeze({
        detail: 'File is not valid UTF-8.',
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
      detail: 'Frontmatter directives (%YAML/%TAG) are denied fail-closed.',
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
      detail: 'YAML frontmatter closed with "..." is denied fail-closed.',
      status: 'malformed',
    });
  }

  if (closeLineIndex === -1) {
    // Only treat an unclosed fence as CommonMark horizontal rule when NO setting-like line follows.
    const restLines = lines.slice(1);
    const hasSettingLike = restLines.some((line) =>
      format === 'yaml'
        ? LOOKS_LIKE_YAML_SETTING.test(line)
        : LOOKS_LIKE_TOML_SETTING.test(line)
    );

    if (hasSettingLike) {
      return Object.freeze({
        detail: `Unclosed ${format} frontmatter fence containing key-value settings.`,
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
      ? parseStrictYamlBlock(rawBody)
      : parseStrictTomlBlock(rawBody);

  if (!parsed.ok) {
    return Object.freeze({
      detail: parsed.detail,
      status: 'malformed',
    });
  }

  return Object.freeze({
    fields: parsed.fields,
    format,
    raw: rawBody,
    status: 'valid',
  });
};

const isTruthyPolicyValue = (value: EditorJsonValue): boolean => {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();

    return (
      lower === 'true' || lower === 'yes' || lower === 'on' || lower === '1'
    );
  }

  return false;
};

const isFalsyPolicyValue = (value: EditorJsonValue): boolean => {
  if (value === false || value === 0) return true;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();

    return (
      lower === 'false' || lower === 'no' || lower === 'off' || lower === '0'
    );
  }

  return false;
};

const isExplicitSafeBoolean = (value: EditorJsonValue): boolean =>
  value === true;

const evaluateFrontmatterFields = (
  fields: Readonly<Record<string, EditorJsonValue>> | null,
  resolved: ResolvedCloudSafePolicy
): CloudSafeEvaluation => {
  let sawExplicitOptIn = false;

  if (fields !== null) {
    for (const [key, value] of Object.entries(fields)) {
      const lowerKey = key.trim().toLowerCase();

      if (
        resolved.denyWhenTrue.has(lowerKey) &&
        (isTruthyPolicyValue(value) || (value !== false && value !== null))
      ) {
        return Object.freeze({
          detail: `Frontmatter key "${key}" denies cloud egress (value=${JSON.stringify(value)}).`,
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
          detail: `Frontmatter key "${key}" denies cloud egress (value=${JSON.stringify(value)}).`,
          key,
          ok: false,
          reason: 'frontmatter-private',
        });
      }

      const deniedValues = resolved.denyWhenValueIn.get(lowerKey);

      if (deniedValues) {
        if (typeof value !== 'string') {
          return Object.freeze({
            detail: `Frontmatter key "${key}" has non-string policy value.`,
            key,
            ok: false,
            reason: 'frontmatter-private',
          });
        }
        if (deniedValues.has(value.trim().toLowerCase())) {
          return Object.freeze({
            detail: `Frontmatter key "${key}: ${value}" denies cloud egress.`,
            key,
            ok: false,
            reason: 'frontmatter-private',
          });
        }
      }

      if (resolved.optInKeys.has(lowerKey) && isExplicitSafeBoolean(value)) {
        sawExplicitOptIn = true;
      }
      if (
        lowerKey === 'visibility' &&
        typeof value === 'string' &&
        value.trim().toLowerCase() === 'public'
      ) {
        sawExplicitOptIn = true;
      }
      if (
        resolved.maxSensitivity &&
        lowerKey === resolved.labelProperty.toLowerCase()
      ) {
        const fmLabel = readExplicitSensitivityLabelFailClosed(
          { [resolved.labelProperty]: value },
          resolved.sensitivityLattice,
          resolved.labelProperty
        );

        if (
          fmLabel &&
          !resolved.sensitivityLattice.dominates(
            resolved.maxSensitivity,
            fmLabel
          )
        ) {
          return Object.freeze({
            detail: `Frontmatter sensitivity "${fmLabel.level}" exceeds CloudSafe maxSensitivity "${resolved.maxSensitivity.level}".`,
            key,
            ok: false,
            reason: 'sensitivity-exceeded',
          });
        }
      }
    }
  }

  if (resolved.requireExplicitOptIn && !sawExplicitOptIn) {
    return Object.freeze({
      detail: 'CloudSafe policy requires explicit frontmatter opt-in.',
      ok: false,
      reason: 'explicit-opt-in-required',
    });
  }

  return Object.freeze({
    frontmatter: fields,
    ok: true,
  });
};

/** Evaluates a Markdown source string or raw bytes against `CloudSafePolicy` fail-closed. */
export const inspectFrontmatterCloudSafe = (
  source: string | Uint8Array,
  policy?: CloudSafePolicy
): CloudSafeEvaluation => {
  const resolved = resolvePolicy(policy);
  const parsed = parseStrictFrontmatter(source);

  if (parsed.status === 'malformed') {
    return Object.freeze({
      detail: parsed.detail,
      ok: false,
      reason: 'frontmatter-malformed',
    });
  }

  return evaluateFrontmatterFields(
    parsed.status === 'valid' ? parsed.fields : null,
    resolved
  );
};

/** Evaluates live `document.meta['markdown.frontmatter']` and document sensitivity fail-closed. */
export const inspectDocumentMetaCloudSafe = (
  document: EditorDocumentValue,
  policy?: CloudSafePolicy
): CloudSafeEvaluation => {
  const resolved = resolvePolicy(policy);
  let frontmatterEval: CloudSafeEvaluation;
  const stored = document.meta?.[MARKDOWN_FRONTMATTER_META_KEY];

  if (stored === undefined) {
    frontmatterEval = evaluateFrontmatterFields(null, resolved);
  } else if (
    typeof stored !== 'object' ||
    stored === null ||
    !('format' in stored) ||
    !('value' in stored) ||
    (stored.format !== 'yaml' && stored.format !== 'toml') ||
    typeof stored.value !== 'string'
  ) {
    return Object.freeze({
      detail: 'Malformed live document.meta["markdown.frontmatter"].',
      ok: false,
      reason: 'frontmatter-malformed',
    });
  } else {
    const normalizedBody = stored.value.replaceAll(/\r\n?/g, '\n');
    const parsedBlock =
      stored.format === 'yaml'
        ? parseStrictYamlBlock(normalizedBody)
        : parseStrictTomlBlock(normalizedBody);

    if (!parsedBlock.ok) {
      return Object.freeze({
        detail: parsedBlock.detail,
        ok: false,
        reason: 'frontmatter-malformed',
      });
    }
    frontmatterEval = evaluateFrontmatterFields(parsedBlock.fields, resolved);
  }

  if (!frontmatterEval.ok) return frontmatterEval;

  if (resolved.maxSensitivity) {
    const summary = readDocumentSensitivity(document, {
      labelProperty: resolved.labelProperty,
      lattice: resolved.sensitivityLattice,
    });

    if (
      !resolved.sensitivityLattice.dominates(
        resolved.maxSensitivity,
        summary.maxLabel
      )
    ) {
      return Object.freeze({
        detail: `Document sensitivity "${summary.maxLabel.level}" exceeds CloudSafe maxSensitivity "${resolved.maxSensitivity.level}".`,
        key: resolved.labelProperty,
        ok: false,
        reason: 'sensitivity-exceeded',
      });
    }
  }

  return frontmatterEval;
};

const mintCloudSafeReceipt = <T>(
  params: Readonly<{
    diskSha256: string;
    docId?: DocId;
    policyFingerprint: string;
    relPath: VaultPath;
    value: T;
    verifiedAt: number;
  }>
): CloudSafeReceipt<T> => {
  const receipt: CloudSafeReceipt<T> = Object.freeze({
    diskSha256: params.diskSha256,
    ...(params.docId !== undefined ? { docId: params.docId } : {}),
    policyFingerprint: params.policyFingerprint,
    relPath: params.relPath,
    value: deepFreeze(params.value),
    verifiedAt: params.verifiedAt,
  });

  verifiedReceipts.add(receipt);

  return receipt;
};

/** True only for genuine, un-cloned `CloudSafeReceipt` instances minted by `verifyCloudSafeFile`. */
export const isCloudSafeReceipt = (
  value: unknown
): value is CloudSafeReceipt<unknown> =>
  typeof value === 'object' && value !== null && verifiedReceipts.has(value);

/**
 * Runtime send-time guard: asserts `receipt` is a genuine unforgeable `CloudSafeReceipt`
 * and (when `expectedPolicy` is provided) matches the current policy fingerprint.
 */
export const assertCloudSafeReceipt = <T>(
  receipt: CloudSafeReceipt<T>,
  expectedPolicy?: CloudSafePolicy,
  expectedDiskSha256?: string
): CloudSafeReceipt<T> => {
  if (!isCloudSafeReceipt(receipt)) {
    throw new Error(
      'CloudSafe violation: receipt was not minted by verifyCloudSafeFile (cloned or forged).'
    );
  }
  if (expectedPolicy !== undefined) {
    const resolved = resolvePolicy(expectedPolicy);

    if (receipt.policyFingerprint !== resolved.fingerprint) {
      throw new Error(
        'CloudSafe violation: receipt policy fingerprint does not match current send policy.'
      );
    }
  }
  if (
    expectedDiskSha256 !== undefined &&
    receipt.diskSha256 !== expectedDiskSha256
  ) {
    throw new Error(
      'CloudSafe violation: receipt diskSha256 does not match current file digest.'
    );
  }

  return receipt;
};

/**
 * Performs a fresh disk re-read of `relPath`, hashes raw bytes before fatal UTF-8 decode,
 * evaluates both disk frontmatter and optional live document frontmatter fail-closed,
 * and mints an unforgeable `CloudSafeReceipt<CloudSafeFilePayload>`.
 */
export const verifyCloudSafeFile = async (
  fs: FileSystemAdapter,
  relPath: VaultPath,
  options?: VerifyCloudSafeFileOptions
): Promise<CloudSafeResult<CloudSafeFilePayload>> => {
  const rawBytes = await fs.readFile(relPath);

  if (rawBytes === null) {
    return Object.freeze({
      detail: `File "${relPath}" does not exist on disk.`,
      ok: false,
      reason: 'missing-file',
    });
  }

  const diskSha256 = sha256HexSync(rawBytes);

  if (
    options?.expectedDiskSha256 !== undefined &&
    diskSha256 !== options.expectedDiskSha256
  ) {
    return Object.freeze({
      detail: `Disk SHA-256 mismatch for "${relPath}" (expected ${options.expectedDiskSha256}, actual ${diskSha256}).`,
      ok: false,
      reason: 'disk-hash-mismatch',
    });
  }

  const diskEval = inspectFrontmatterCloudSafe(rawBytes, options?.policy);

  if (!diskEval.ok) {
    return diskEval;
  }

  if (options?.liveDocument !== undefined) {
    const liveEval = inspectDocumentMetaCloudSafe(
      options.liveDocument,
      options.policy
    );

    if (!liveEval.ok) {
      return liveEval;
    }
  }

  let text: string;

  try {
    text = UTF8_DECODER.decode(rawBytes);
  } catch {
    return Object.freeze({
      detail: `File "${relPath}" is not valid UTF-8.`,
      ok: false,
      reason: 'frontmatter-malformed',
    });
  }

  const resolved = resolvePolicy(options?.policy);
  const payload: CloudSafeFilePayload = {
    diskSha256,
    ...(options?.docId !== undefined ? { docId: options.docId } : {}),
    frontmatter: diskEval.frontmatter,
    relPath,
    text,
  };

  return Object.freeze({
    ok: true,
    receipt: mintCloudSafeReceipt({
      diskSha256,
      docId: options?.docId,
      policyFingerprint: resolved.fingerprint,
      relPath,
      value: payload,
      verifiedAt: (options?.now ?? Date.now)(),
    }),
  });
};
