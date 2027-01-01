import { sha256HexSync } from '../../internal/edge-crypto';
import { isReserved } from '../../internal/engine-kit';
import {
  denyField,
  type FrontmatterFormat,
  isOptIn,
  readFrontmatterFields,
} from '../frontmatter-fields.internal';
import {
  normalizeText,
  resolveCloudSafePolicy,
  stripControlChars,
} from './policy';
import type {
  CloudSafeStrictEvaluation,
  MigrationCloudSafePolicy,
  StrictFrontmatterScalar,
} from './types';

type Fields = Readonly<Record<string, StrictFrontmatterScalar>>;

/** Whether the settings of a file let it leave for the cloud. A header that is hard to read counts as a refusal. */
export function classifyFrontmatterCloudSafeStrict(
  source: string | Uint8Array,
  policy?: MigrationCloudSafePolicy
): CloudSafeStrictEvaluation {
  const classification = readFrontmatterFields(source);
  if (classification.status === 'malformed') {
    return Object.freeze({
      classification,
      code: classification.code,
      ok: false,
      reason: 'frontmatter-malformed',
    });
  }
  const rules = resolveCloudSafePolicy(policy);
  const fields =
    classification.status === 'valid'
      ? Object.entries(classification.fields)
      : [];
  for (const [key, value] of fields) {
    const denied = denyField(rules, key, value);
    if (!denied) continue;
    return Object.freeze({
      classification,
      code: `cloudsafe-${denied}`,
      key,
      ok: false,
      reason: 'frontmatter-private',
    });
  }
  const hasOptIn = fields.some(([key, value]) => isOptIn(rules, key, value));
  if (rules.requireExplicitOptIn && !hasOptIn) {
    return Object.freeze({
      classification,
      code: 'cloudsafe-opt-in-required',
      ok: false,
      reason: 'explicit-opt-in-required',
    });
  }
  return Object.freeze({ classification, ok: true });
}

/** Cuts a file at its fences, also when the text between them is broken. */
export function splitFrontmatterAndBody(raw: string): Readonly<{
  body: string;
  rawHeader: string | null;
}> {
  const text = normalizeText(raw);
  const open = /^(---|\+\+\+)[ \t]*(?:\n|$)/.exec(text);
  if (!open) return { body: text, rawHeader: null };
  const rest = text.slice(open[0].length);
  const fence =
    open[1] === '---' ? /^(?:---|\.\.\.)[ \t]*$/m : /^\+{3}[ \t]*$/m;
  const close = fence.exec(rest);
  const end = close ? close.index + close[0].length : 0;
  return {
    body: rest.slice(end).replace(/^\n+/, ''),
    rawHeader: rest.slice(0, close?.index).replace(/\n$/, ''),
  };
}

function formatScalar(
  value: StrictFrontmatterScalar,
  format: FrontmatterFormat
): string {
  if (value === null) return format === 'toml' ? '""' : 'null';
  if (typeof value === 'number' && !Number.isFinite(value)) return '0';
  if (typeof value !== 'object') return JSON.stringify(value);
  const items = value.map((item) =>
    Array.isArray(item)
      ? JSON.stringify(JSON.stringify(item))
      : formatScalar(item, format)
  );
  return `[${items.join(', ')}]`;
}

type EmitStrictFrontmatterOptions = Readonly<{
  cloudSafePolicy?: MigrationCloudSafePolicy;
  format?: FrontmatterFormat;
  /** Renames imported keys that the policy reads, so that an export cannot open or close its own gate. */
  namespaceImportedPolicyKeys?: boolean;
  priorityCloudSafeFields?: Fields;
}>;

/** Writes settings in front of a text. Priority settings come first and win over imported ones. */
function emitStrictFrontmatter(
  fields: Fields,
  body: string,
  options: EmitStrictFrontmatterOptions = {}
): Readonly<{ fields: Fields; markdown: string }> {
  const { format = 'yaml', priorityCloudSafeFields = {} } = options;
  const rules = resolveCloudSafePolicy(options.cloudSafePolicy);
  const policyKeys = new Set([
    ...rules.denyWhenTrue,
    ...rules.denyWhenFalse,
    ...rules.denyWhenValueIn.keys(),
    ...rules.optIn,
  ]);
  const seen = new Set<string>();
  const emitted: Array<[key: string, value: StrictFrontmatterScalar]> = [];
  const add = (source: Fields, isImported: boolean) => {
    for (const [raw, value] of Object.entries(source)) {
      const text = stripControlChars(raw, ' ').replaceAll(/\s+/g, ' ').trim();
      let key = text || 'prop_field';
      const lower = key.toLowerCase();
      if (isReserved(lower) || (isImported && policyKeys.has(lower))) {
        key = `prop_${lower.replaceAll(/[^a-z0-9_-]/g, '_')}`;
      }
      if (seen.has(key.toLowerCase())) continue;
      seen.add(key.toLowerCase());
      emitted.push([key, value]);
    }
  };
  add(priorityCloudSafeFields, false);
  add(fields, Boolean(options.namespaceImportedPolicyKeys));

  const text = normalizeText(body).replace(/^\n+/, '');
  const sign = format === 'toml' ? ' = ' : ': ';
  const lines = emitted.map(([key, value]) => {
    const name = /^[A-Za-z][\w-]*$/.test(key) ? key : JSON.stringify(key);
    return `${name}${sign}${formatScalar(value, format)}\n`;
  });
  const written = Object.fromEntries(emitted);
  if (lines.length === 0) return { fields: written, markdown: text };
  const fence = format === 'toml' ? '+++' : '---';
  const header = `${fence}\n${lines.join('')}${fence}\n`;
  return { fields: written, markdown: text ? `${header}\n${text}` : header };
}

/** Options for `applyCloudSafeFrontmatterTag`. */
export type ApplyCloudSafeTagOptions = Readonly<{
  cloudSafePolicy?: MigrationCloudSafePolicy;
  reason?: string;
}>;

/** Settings that close the gate of this policy, whichever keys it reads. */
function closingFields(policy?: MigrationCloudSafePolicy) {
  const { denyWhenFalse, denyWhenTrue, denyWhenValueIn } =
    resolveCloudSafePolicy(policy);
  const pick = (keys: readonly string[], usual: string) =>
    keys.includes(usual) ? usual : keys[0];
  const closing: Record<string, StrictFrontmatterScalar> = {};
  const whenTrue = pick(denyWhenTrue, 'private');
  const whenFalse = pick(denyWhenFalse, 'cloud_safe');
  if (whenTrue) closing[whenTrue] = true;
  if (whenFalse) closing[whenFalse] = false;
  if (whenTrue || whenFalse) return closing;
  for (const [key, [value]] of denyWhenValueIn) {
    if (value) return { [key]: value };
  }
  return { cloud_safe: false, private: true };
}

/** Marks a file as private, so that the gate of the policy refuses it. A broken header moves into the text. */
export function applyCloudSafeFrontmatterTag(
  markdown: string,
  options: ApplyCloudSafeTagOptions = {}
): Readonly<{ fields: Fields; markdown: string }> {
  const { cloudSafePolicy, reason } = options;
  const rules = resolveCloudSafePolicy(cloudSafePolicy);
  const parsed = readFrontmatterFields(markdown);
  const split = splitFrontmatterAndBody(markdown);
  const header = split.rawHeader?.trim();
  let { body } = split;
  if (parsed.status === 'malformed' && header) {
    body =
      `> [!warning] Preserved malformed frontmatter (CloudSafe locked)\n\n` +
      `~~~~text\n${header.replaceAll('~~~~', '~~~')}\n~~~~\n\n${body}`;
  }
  const kept =
    parsed.status === 'valid'
      ? Object.entries(parsed.fields).filter(
          ([key, value]) => !isOptIn(rules, key, value)
        )
      : [];
  return emitStrictFrontmatter(Object.fromEntries(kept), body, {
    cloudSafePolicy,
    format: parsed.status === 'valid' ? parsed.format : 'yaml',
    priorityCloudSafeFields: {
      ...closingFields(cloudSafePolicy),
      ...(reason ? { cloudsafe_reason: reason } : {}),
    },
  });
}

/** Writes the file of an imported note, which a `reason` makes private. */
export function writeNote(
  imported: Fields,
  body: string,
  cloudSafePolicy?: MigrationCloudSafePolicy,
  reason?: string
) {
  const file = emitStrictFrontmatter(imported, body, {
    cloudSafePolicy,
    namespaceImportedPolicyKeys: true,
  });
  const { fields: frontmatter, markdown } = reason
    ? applyCloudSafeFrontmatterTag(file.markdown, { cloudSafePolicy, reason })
    : file;
  return { frontmatter, markdown, sha256: sha256HexSync(markdown) };
}
