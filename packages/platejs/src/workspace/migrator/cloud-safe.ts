import {
  compareStrings,
  isFalsyPolicyValue,
  isTruthyPolicyValue,
} from '../values';
import { parseFrontmatter } from '../values/frontmatter';
import {
  BOM,
  getAllPolicyKeys,
  resolveCloudSafePolicy,
  stripControlChars,
} from './policy';
import type {
  CloudSafeStrictEvaluation,
  MigrationCloudSafePolicy,
  StrictFrontmatterClassification,
  StrictFrontmatterScalar,
} from './types';

export function parseStrictFrontmatterLocal(
  source: string | Uint8Array
): StrictFrontmatterClassification {
  const result = parseFrontmatter(source);
  return result.status === 'malformed'
    ? Object.freeze({ code: result.code, status: 'malformed' })
    : result;
}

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
type EmitStrictFrontmatterOptions = Readonly<{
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
  const firstDenyTrue = [...resolved.denyWhenTrue].sort(compareStrings)[0];
  const firstDenyFalse = [...resolved.denyWhenFalse].sort(compareStrings)[0];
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
