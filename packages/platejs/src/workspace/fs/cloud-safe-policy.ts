import type {
  DocumentJSON as EditorDocumentValue,
  Json as EditorJsonValue,
} from '../../core';
import { sha256HexSync } from '../../internal/edge-crypto';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../lens/sensitivity';
import {
  readDocumentSensitivity,
  readExplicitSensitivityLabelFailClosed,
} from '../../lens/sensitivity-document';
import {
  denyField,
  isOptIn,
  readFrontmatterFields,
  readStoredFrontmatter,
  resolveCloudRules,
} from '../frontmatter-fields.internal';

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

function resolvePolicy(policy: CloudSafePolicy = {}) {
  const rules = resolveCloudRules(policy, DEFAULT_CLOUD_SAFE_POLICY);
  const lattice = policy.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const labelProperty = policy.labelProperty ?? DEFAULT_SENSITIVITY_PROPERTY;
  const maxSensitivity =
    policy.maxSensitivity && lattice.normalize(policy.maxSensitivity);
  const isUsualLabel = labelProperty === DEFAULT_SENSITIVITY_PROPERTY;
  // Receipts hold this digest, so the names and their order stay.
  const fingerprint = sha256HexSync(
    JSON.stringify({
      denyWhenFalseList: rules.denyWhenFalse,
      denyWhenTrueList: rules.denyWhenTrue,
      canonicalValueIn: Object.fromEntries(rules.denyWhenValueIn),
      labelProperty: isUsualLabel ? undefined : labelProperty,
      maxSensitivity,
      optInList: rules.optIn,
      requireExplicitOptIn: rules.requireExplicitOptIn,
      sensitivityLattice: maxSensitivity && lattice.fingerprint,
    })
  );
  return { fingerprint, labelProperty, lattice, maxSensitivity, rules };
}
type ResolvedCloudSafePolicy = ReturnType<typeof resolvePolicy>;

/**
 * Strict, fail-closed YAML/TOML frontmatter classifier.
 * Distinguishes `'absent'`, `'valid'`, and `'malformed'` — rejecting invalid UTF-8,
 * `%YAML`/`%TAG` directives, unclosed fences containing key-value content, duplicate
 * keys, anchors/aliases/merge keys, and unsupported constructs.
 */
export const parseStrictFrontmatter = (
  source: string | Uint8Array
): StrictFrontmatterResult => readFrontmatterFields(source);

const deny = (
  reason: CloudSafeDenialReason,
  detail: string,
  key?: string
): CloudSafeEvaluation =>
  Object.freeze({ detail, ...(key && { key }), ok: false, reason });

/** Says so when a label is above the most that the policy lets out. */
function denySensitivity(
  { lattice, maxSensitivity }: ResolvedCloudSafePolicy,
  subject: string,
  label: SensitivityLabel | null | undefined,
  key: string
): CloudSafeEvaluation | null {
  if (!maxSensitivity || !label) return null;
  if (lattice.dominates(maxSensitivity, label)) return null;
  const detail = `${subject} sensitivity "${label.level}" exceeds CloudSafe maxSensitivity "${maxSensitivity.level}".`;
  return deny('sensitivity-exceeded', detail, key);
}

function evaluateFrontmatter(
  read: StrictFrontmatterResult,
  policy: ResolvedCloudSafePolicy
): CloudSafeEvaluation {
  if (read.status === 'malformed') {
    return deny('frontmatter-malformed', read.detail);
  }
  const { labelProperty, lattice, rules } = policy;
  const frontmatter = read.status === 'valid' ? read.fields : null;
  const fields = Object.entries(frontmatter ?? {});
  for (const [key, value] of fields) {
    if (denyField(rules, key, value)) {
      const detail = `Frontmatter key "${key}" denies cloud egress (value=${JSON.stringify(value)}).`;
      return deny('frontmatter-private', detail, key);
    }
    if (key.trim().toLowerCase() !== labelProperty.toLowerCase()) continue;
    const label = readExplicitSensitivityLabelFailClosed(
      { [labelProperty]: value },
      lattice,
      labelProperty
    );
    const denied = denySensitivity(policy, 'Frontmatter', label, key);
    if (denied) return denied;
  }
  const hasOptIn = fields.some(([key, value]) => isOptIn(rules, key, value));
  return rules.requireExplicitOptIn && !hasOptIn
    ? deny(
        'explicit-opt-in-required',
        'CloudSafe policy requires explicit frontmatter opt-in.'
      )
    : Object.freeze({ frontmatter, ok: true });
}

/** Evaluates a Markdown source string or raw bytes against `CloudSafePolicy` fail-closed. */
export const inspectFrontmatterCloudSafe = (
  source: string | Uint8Array,
  policy?: CloudSafePolicy
): CloudSafeEvaluation =>
  evaluateFrontmatter(parseStrictFrontmatter(source), resolvePolicy(policy));

/** Evaluates live `document.meta['markdown.frontmatter']` and document sensitivity fail-closed. */
export const inspectDocumentMetaCloudSafe = (
  document: EditorDocumentValue,
  policy?: CloudSafePolicy
): CloudSafeEvaluation => {
  const resolved = resolvePolicy(policy);
  const evaluation = evaluateFrontmatter(
    readStoredFrontmatter(document.meta),
    resolved
  );
  if (!evaluation.ok || !resolved.maxSensitivity) return evaluation;
  const { labelProperty, lattice } = resolved;
  const readSensitivity = readDocumentSensitivity as unknown as (
    doc: EditorDocumentValue,
    options: Readonly<{ labelProperty: string; lattice: SensitivityLattice }>
  ) => ReturnType<typeof readDocumentSensitivity>;
  const { maxLabel } = readSensitivity(document, { labelProperty, lattice });
  return (
    denySensitivity(resolved, 'Document', maxLabel, labelProperty) ?? evaluation
  );
};

/**
 * Returns the canonical SHA-256 fingerprint for a CloudSafe policy.
 *
 * @internal
 */
export const resolveCloudSafePolicyFingerprint = (
  policy?: CloudSafePolicy
): string => resolvePolicy(policy).fingerprint;
