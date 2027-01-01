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
import { isFalsyPolicyValue, isTruthyPolicyValue } from '../values';
import { parseFrontmatter, parseFrontmatterBlock } from '../values/frontmatter';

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

/**
 * Strict, fail-closed YAML/TOML frontmatter classifier.
 * Distinguishes `'absent'`, `'valid'`, and `'malformed'` — rejecting invalid UTF-8,
 * `%YAML`/`%TAG` directives, unclosed fences containing key-value content, duplicate
 * keys, anchors/aliases/merge keys, and unsupported constructs.
 */
export const parseStrictFrontmatter = (
  source: string | Uint8Array
): StrictFrontmatterResult => {
  const result = parseFrontmatter(source);
  if (result.status === 'malformed') {
    return Object.freeze({ detail: result.detail, status: 'malformed' });
  }
  if (result.status === 'valid') deepFreeze(result.fields);
  return result;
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
    const parsedBlock = parseFrontmatterBlock(normalizedBody, stored.format);

    if (!parsedBlock.ok) {
      return Object.freeze({
        detail: parsedBlock.detail,
        ok: false,
        reason: 'frontmatter-malformed',
      });
    }
    frontmatterEval = evaluateFrontmatterFields(
      deepFreeze(parsedBlock.fields),
      resolved
    );
  }

  if (!frontmatterEval.ok) return frontmatterEval;

  if (resolved.maxSensitivity) {
    const readSensitivity = readDocumentSensitivity as unknown as (
      doc: EditorDocumentValue,
      options: Readonly<{
        labelProperty: string;
        lattice: typeof resolved.sensitivityLattice;
      }>
    ) => ReturnType<typeof readDocumentSensitivity>;
    const summary = readSensitivity(document, {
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

/**
 * Returns the canonical SHA-256 fingerprint for a CloudSafe policy.
 *
 * @internal
 */
export const resolveCloudSafePolicyFingerprint = (
  policy?: CloudSafePolicy
): string => resolvePolicy(policy).fingerprint;
