import { canonicalJsonStringify } from '../internal/engine-kit';
import { normalizePhraseSimple } from './normalization';

/** Ranks findings that start and end at the same text offsets. */
export type GuardrailSeverity = 'error' | 'info' | 'warning';

/** Policy classification of a guardrail rule (`claim`, `dlp`, `style`, or `terminology`). */
export type GuardrailCategory = 'claim' | 'dlp' | 'style' | 'terminology';

/** Severity level of a guardrail rule (`advisory`, `block-commit`, or `block-export`). */
export type GuardrailEnforcement = 'advisory' | 'block-commit' | 'block-export';

/** Document region where a guardrail rule applies (`all`, `code`, or `prose`). */
export type GuardrailScope = 'all' | 'code' | 'prose';

/** Built-in sensitive-data detector identifier (`api-token`, `aws-key`, `credit-card`, `email`, `iban`, `private-key`, or `ssn`). */
export type GuardrailDlpDetector =
  | 'api-token'
  | 'aws-key'
  | 'credit-card'
  | 'email'
  | 'iban'
  | 'private-key'
  | 'ssn';

/** Suggested replacement text and optional display label offered for a guardrail finding. */
export type GuardrailFix = Readonly<{
  label?: string;
  text: string;
}>;

/** Shared metadata fields (ID, category, enforcement, scope, dismissability) common to all guardrail rules. */
export type GuardrailBaseRule = Readonly<{
  category?: GuardrailCategory;
  dismissable?: boolean;
  enforcement?: GuardrailEnforcement;
  id: string;
  message: string;
  scope?: GuardrailScope;
  severity: GuardrailSeverity;
}>;

/** Terminology or style rule matching literal phrases, patterns, exceptions, and optional replacement fixes. */
export type GuardrailTermRule = GuardrailBaseRule &
  Readonly<{
    caseSensitive?: boolean;
    exceptions?: readonly string[];
    fixes?: ReadonlyArray<GuardrailFix | string>;
    kind: 'term';
    replacement?: string;
    terms: readonly string[];
    wholeWord?: boolean;
  }>;

/** Compliance rule flagging prohibited claims unless a required block- or document-level disclosure is present. */
export type GuardrailBannedClaimRule = GuardrailBaseRule &
  Readonly<{
    disclosureScope?: 'block' | 'document';
    exceptions?: readonly string[];
    fixes?: ReadonlyArray<GuardrailFix | string>;
    kind: 'banned-claim';
    phrases: readonly string[];
    replacement?: string;
    requireDisclosure?: readonly string[];
  }>;

/** Data-loss-prevention rule binding a built-in `GuardrailDlpDetector` with redaction and context settings. */
export type GuardrailDlpRule = GuardrailBaseRule &
  Readonly<{
    contextWindowChars?: number;
    detector: GuardrailDlpDetector;
    kind: 'dlp';
    redactionText?: string;
    requireContext?: readonly string[];
  }>;

/** Discriminated union of terminology, banned-claim, and DLP guardrail rule definitions. */
export type GuardrailRule =
  | GuardrailBannedClaimRule
  | GuardrailDlpRule
  | GuardrailTermRule;

/** Versioned collection of guardrail rules evaluated together as one compliance policy. */
export type GuardrailRulepack = Readonly<{
  id: string;
  name?: string;
  rules: readonly GuardrailRule[];
  version: string;
}>;

type CompiledPhrase = Readonly<{
  normalized: string;
  raw: string;
}>;

type CompiledRuleBase = Readonly<{
  category: GuardrailCategory;
  dismissable: boolean;
  enforcement: GuardrailEnforcement;
  id: string;
  message: string;
  scope: GuardrailScope;
  severity: GuardrailSeverity;
}>;

type CompiledTermRule = CompiledRuleBase &
  Readonly<{
    caseSensitive: boolean;
    exceptions: readonly string[];
    fixes: readonly GuardrailFix[];
    kind: 'term';
    terms: readonly CompiledPhrase[];
    wholeWord: boolean;
  }>;

export type CompiledBannedClaimRule = CompiledRuleBase &
  Readonly<{
    disclosureScope: 'block' | 'document';
    disclosures: readonly string[];
    exceptions: readonly string[];
    fixes: readonly GuardrailFix[];
    kind: 'banned-claim';
    phrases: readonly CompiledPhrase[];
  }>;

type CompiledDlpRule = CompiledRuleBase &
  Readonly<{
    contextWindowChars: number;
    detector: GuardrailDlpDetector;
    kind: 'dlp';
    redactionText: string;
    requireContext: readonly string[];
  }>;

/** Pre-compiled internal representation of a single guardrail rule ready for linear-time evaluation. */
export type CompiledGuardrailRule =
  | CompiledBannedClaimRule
  | CompiledDlpRule
  | CompiledTermRule;

/** Pre-compiled guardrail rulepack with canonical JSON and disclosure index for fast deterministic scanning. */
export type CompiledGuardrailRulepack = Readonly<{
  canonicalRulepackJson: string;
  documentDisclosureRuleIds: readonly string[];
  id: string;
  name?: string;
  nonDismissableRuleIds: ReadonlySet<string>;
  rules: readonly CompiledGuardrailRule[];
  version: string;
}>;

const MAX_RULES = 256;

const MAX_PHRASES_PER_RULE = 128;

const MAX_PHRASE_LENGTH = 256;

const VALID_DETECTORS = new Set<GuardrailDlpDetector>([
  'api-token',
  'aws-key',
  'credit-card',
  'email',
  'iban',
  'private-key',
  'ssn',
]);

const VALID_SEVERITIES = new Set<GuardrailSeverity>([
  'error',
  'info',
  'warning',
]);

const VALID_ENFORCEMENTS = new Set<GuardrailEnforcement>([
  'advisory',
  'block-commit',
  'block-export',
]);

const VALID_SCOPES = new Set<GuardrailScope>(['all', 'code', 'prose']);

function normalizeFixes(
  fixes?: ReadonlyArray<GuardrailFix | string>,
  replacement?: string
): readonly GuardrailFix[] {
  const rawFixes: Array<GuardrailFix | string> = [];
  if (fixes && fixes.length > 0) {
    rawFixes.push(...fixes);
  } else if (replacement !== undefined) {
    rawFixes.push({
      label:
        replacement.trim() === '' ? 'Remove' : `Replace with "${replacement}"`,
      text: replacement,
    });
  }

  return rawFixes.map((fix) =>
    typeof fix === 'string'
      ? { text: fix }
      : fix.label === undefined
        ? { text: fix.text }
        : { label: fix.label, text: fix.text }
  );
}

/**
 * Validate and compile a declarative `GuardrailRulepack` into a deterministic,
 * ReDoS-immune runtime structure with canonical JSON for SHA-256 pinning.
 */
export function compileGuardrailRulepack(
  pack: GuardrailRulepack
): CompiledGuardrailRulepack {
  if (!pack || typeof pack !== 'object') {
    throw new TypeError('GuardrailRulepack must be an object.');
  }
  const id = typeof pack.id === 'string' ? pack.id.trim() : '';
  const version = typeof pack.version === 'string' ? pack.version.trim() : '';
  if (!id) {
    throw new RangeError('GuardrailRulepack.id must be a non-empty string.');
  }
  if (!version) {
    throw new RangeError(
      'GuardrailRulepack.version must be a non-empty string.'
    );
  }
  if (!Array.isArray(pack.rules)) {
    throw new TypeError('GuardrailRulepack.rules must be an array.');
  }
  if (pack.rules.length > MAX_RULES) {
    throw new RangeError(
      `GuardrailRulepack exceeds maximum of ${MAX_RULES} rules.`
    );
  }

  const seenIds = new Set<string>();
  const compiledRules: CompiledGuardrailRule[] = [];
  const nonDismissableRuleIds = new Set<string>();
  const documentDisclosureRuleIds: string[] = [];

  for (const rule of pack.rules) {
    if (!rule || typeof rule !== 'object') {
      throw new TypeError('GuardrailRule must be an object.');
    }
    const ruleId = typeof rule.id === 'string' ? rule.id.trim() : '';
    if (!ruleId || ruleId.length > 128) {
      throw new RangeError('GuardrailRule.id must be 1..128 characters.');
    }
    if (seenIds.has(ruleId)) {
      throw new RangeError(`Duplicate GuardrailRule.id "${ruleId}".`);
    }
    seenIds.add(ruleId);

    if (!VALID_SEVERITIES.has(rule.severity)) {
      throw new RangeError(`Invalid GuardrailRule.severity on "${ruleId}".`);
    }
    const enforcement: GuardrailEnforcement = rule.enforcement ?? 'advisory';
    if (!VALID_ENFORCEMENTS.has(enforcement)) {
      throw new RangeError(`Invalid GuardrailRule.enforcement on "${ruleId}".`);
    }
    const message = typeof rule.message === 'string' ? rule.message.trim() : '';
    if (!message) {
      throw new RangeError(`GuardrailRule "${ruleId}" requires a message.`);
    }

    const dismissable =
      rule.dismissable !== undefined
        ? Boolean(rule.dismissable)
        : enforcement === 'advisory';

    if (!dismissable) {
      nonDismissableRuleIds.add(ruleId);
    }

    if (rule.kind === 'term') {
      const scope: GuardrailScope = rule.scope ?? 'prose';
      if (!VALID_SCOPES.has(scope)) {
        throw new RangeError(`Invalid scope on "${ruleId}".`);
      }
      if (!Array.isArray(rule.terms) || rule.terms.length === 0) {
        throw new RangeError(
          `GuardrailTermRule "${ruleId}" must define at least one term.`
        );
      }
      if (rule.terms.length > MAX_PHRASES_PER_RULE) {
        throw new RangeError(
          `GuardrailTermRule "${ruleId}" exceeds ${MAX_PHRASES_PER_RULE} terms.`
        );
      }
      const caseSensitive = Boolean(rule.caseSensitive);
      const terms: CompiledPhrase[] = [];
      for (const term of rule.terms) {
        if (
          typeof term !== 'string' ||
          term.trim().length === 0 ||
          term.length > MAX_PHRASE_LENGTH
        ) {
          throw new RangeError(
            `Invalid term in GuardrailTermRule "${ruleId}".`
          );
        }
        const normalized = normalizePhraseSimple(term, caseSensitive);
        if (!normalized) continue;
        terms.push({ normalized, raw: term });
      }
      if (terms.length === 0) {
        throw new RangeError(
          `GuardrailTermRule "${ruleId}" has no searchable terms after normalization.`
        );
      }
      const rawExceptions: readonly string[] = rule.exceptions ?? [];
      const exceptions = rawExceptions
        .map((exc) => normalizePhraseSimple(exc, false))
        .filter((exc) => exc.length > 0);
      compiledRules.push({
        caseSensitive,
        category: rule.category ?? 'terminology',
        dismissable,
        enforcement,
        exceptions,
        fixes: normalizeFixes(rule.fixes, rule.replacement),
        id: ruleId,
        kind: 'term',
        message,
        scope,
        severity: rule.severity,
        terms,
        wholeWord: rule.wholeWord !== false,
      });
      continue;
    }

    if (rule.kind === 'banned-claim') {
      const scope: GuardrailScope = rule.scope ?? 'prose';
      if (!VALID_SCOPES.has(scope)) {
        throw new RangeError(`Invalid scope on "${ruleId}".`);
      }
      if (!Array.isArray(rule.phrases) || rule.phrases.length === 0) {
        throw new RangeError(
          `GuardrailBannedClaimRule "${ruleId}" must define at least one phrase.`
        );
      }
      if (rule.phrases.length > MAX_PHRASES_PER_RULE) {
        throw new RangeError(
          `GuardrailBannedClaimRule "${ruleId}" exceeds ${MAX_PHRASES_PER_RULE} phrases.`
        );
      }
      const phrases: CompiledPhrase[] = [];
      for (const phrase of rule.phrases) {
        if (
          typeof phrase !== 'string' ||
          phrase.trim().length === 0 ||
          phrase.length > MAX_PHRASE_LENGTH
        ) {
          throw new RangeError(
            `Invalid phrase in GuardrailBannedClaimRule "${ruleId}".`
          );
        }
        const normalized = normalizePhraseSimple(phrase, false);
        if (!normalized) continue;
        phrases.push({ normalized, raw: phrase });
      }
      if (phrases.length === 0) {
        throw new RangeError(
          `GuardrailBannedClaimRule "${ruleId}" has no searchable phrases.`
        );
      }
      const rawDisclosures: readonly string[] = rule.requireDisclosure ?? [];
      const disclosures = rawDisclosures
        .map((item) => normalizePhraseSimple(item, false))
        .filter((item) => item.length > 0);
      const disclosureScope = rule.disclosureScope ?? 'document';
      if (disclosures.length > 0 && disclosureScope === 'document') {
        documentDisclosureRuleIds.push(ruleId);
      }
      const rawExceptions: readonly string[] = rule.exceptions ?? [];
      const exceptions = rawExceptions
        .map((exc) => normalizePhraseSimple(exc, false))
        .filter((exc) => exc.length > 0);

      compiledRules.push({
        category: rule.category ?? 'claim',
        disclosureScope,
        disclosures,
        dismissable,
        enforcement,
        exceptions,
        fixes: normalizeFixes(rule.fixes, rule.replacement),
        id: ruleId,
        kind: 'banned-claim',
        message,
        phrases,
        scope,
        severity: rule.severity,
      });
      continue;
    }

    if (rule.kind === 'dlp') {
      const scope: GuardrailScope = rule.scope ?? 'all';
      if (!VALID_SCOPES.has(scope)) {
        throw new RangeError(`Invalid scope on "${ruleId}".`);
      }
      if (!VALID_DETECTORS.has(rule.detector)) {
        throw new RangeError(
          `Unknown DLP detector "${String(rule.detector)}" on "${ruleId}".`
        );
      }
      const rawRequireContext: readonly string[] = rule.requireContext ?? [];
      const requireContext = rawRequireContext
        .map((word) => normalizePhraseSimple(word, false))
        .filter((word) => word.length > 0);
      const contextWindowChars =
        typeof rule.contextWindowChars === 'number' &&
        Number.isFinite(rule.contextWindowChars) &&
        rule.contextWindowChars > 0
          ? Math.min(512, Math.floor(rule.contextWindowChars))
          : 80;

      compiledRules.push({
        category: rule.category ?? 'dlp',
        contextWindowChars,
        detector: rule.detector,
        dismissable,
        enforcement,
        id: ruleId,
        kind: 'dlp',
        message,
        redactionText: rule.redactionText ?? '[REDACTED]',
        requireContext,
        scope,
        severity: rule.severity,
      });
      continue;
    }

    throw new RangeError(`Unknown GuardrailRule kind on "${ruleId}".`);
  }

  const canonicalRulepackJson = canonicalJsonStringify({
    id,
    name: pack.name,
    rules: compiledRules,
    version,
  });

  return {
    canonicalRulepackJson,
    documentDisclosureRuleIds,
    id,
    ...(pack.name !== undefined ? { name: pack.name } : {}),
    nonDismissableRuleIds,
    rules: compiledRules,
    version,
  };
}
