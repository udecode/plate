import { isRecord } from '../../internal/engine-kit';

/** Document record-set key storing per-block artifact design token overrides. */
export const ARTIFACT_DESIGN_RECORD_SET = 'artifactDesignState';

/** Allowlisted semantic color tones for artifact design token overrides. */
export const ARTIFACT_DESIGN_TONES = [
  'amber',
  'blue',
  'emerald',
  'rose',
  'violet',
  'zinc',
] as const;

/** Allowlisted accent palettes for artifact design token overrides. */
export const ARTIFACT_DESIGN_ACCENTS = [
  'blue',
  'default',
  'emerald',
  'violet',
] as const;

/** Allowlisted density presets for artifact design token overrides. */
export const ARTIFACT_DESIGN_PADDINGS = [
  'comfortable',
  'compact',
  'spacious',
] as const;

/** Allowlisted border-radius presets for artifact design token overrides. */
export const ARTIFACT_DESIGN_RADII = [
  '2xl',
  'full',
  'lg',
  'md',
  'sm',
  'xl',
] as const;

/** Allowlisted surface elevation presets for artifact design token overrides. */
export const ARTIFACT_DESIGN_SURFACES = [
  'dark',
  'default',
  'elevated',
  'subtle',
] as const;

/** Union of allowlisted artifact design tone values. */
export type ArtifactDesignTone = (typeof ARTIFACT_DESIGN_TONES)[number];

/** Union of allowlisted artifact design accent values. */
export type ArtifactDesignAccent = (typeof ARTIFACT_DESIGN_ACCENTS)[number];

/** Union of allowlisted artifact design padding values. */
export type ArtifactDesignPadding = (typeof ARTIFACT_DESIGN_PADDINGS)[number];

/** Union of allowlisted artifact design corner radius values. */
export type ArtifactDesignRadius = (typeof ARTIFACT_DESIGN_RADII)[number];

/** Union of allowlisted artifact design surface values. */
export type ArtifactDesignSurface = (typeof ARTIFACT_DESIGN_SURFACES)[number];

/** Property names permitted inside an artifact design token override record. */
export type ArtifactDesignTokenKey =
  | 'accent'
  | 'padding'
  | 'radius'
  | 'surface'
  | 'tone';

/** Ordered tuple of allowlisted artifact design token keys. */
export const ARTIFACT_DESIGN_TOKEN_KEYS: readonly ArtifactDesignTokenKey[] = [
  'accent',
  'padding',
  'radius',
  'surface',
  'tone',
];

/** Partial map of validated design token overrides applied to an artifact block. */
export type ArtifactDesignTokenValues = Readonly<{
  accent?: ArtifactDesignAccent;
  padding?: ArtifactDesignPadding;
  radius?: ArtifactDesignRadius;
  surface?: ArtifactDesignSurface;
  tone?: ArtifactDesignTone;
}>;

/** Design token override record anchored to a specific target block identifier. */
export type ArtifactDesignRecord = Readonly<
  ArtifactDesignTokenValues & {
    targetId: string;
  }
>;

type ArtifactDesignDiff = Readonly<{
  after: string;
  before: string;
  targetId: string;
  token: ArtifactDesignTokenKey;
}>;

type ArtifactDesignValidationResult =
  | Readonly<{ ok: true; record: ArtifactDesignRecord }>
  | Readonly<{
      code:
        | 'design-record-invalid'
        | 'design-target-invalid'
        | 'design-token-invalid-value'
        | 'design-token-unknown-key';
      ok: false;
      reason: string;
      token?: string;
    }>;

export const FORBIDDEN_DESIGN_KEYS = new Set<string>([
  '__proto__',
  'constructor',
  'prototype',
]);

const DESIGN_TOKEN_VALUE_SETS: Readonly<
  Record<ArtifactDesignTokenKey, ReadonlySet<string>>
> = {
  accent: new Set<string>(ARTIFACT_DESIGN_ACCENTS),
  padding: new Set<string>(ARTIFACT_DESIGN_PADDINGS),
  radius: new Set<string>(ARTIFACT_DESIGN_RADII),
  surface: new Set<string>(ARTIFACT_DESIGN_SURFACES),
  tone: new Set<string>(ARTIFACT_DESIGN_TONES),
};

const DESIGN_TOKEN_KEY_SET = new Set<string>(ARTIFACT_DESIGN_TOKEN_KEYS);

const SAFE_DESIGN_TARGET_ID_RE = /^[A-Za-z0-9._:-]{1,120}$/;

function isSafeArtifactDesignTargetId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    SAFE_DESIGN_TARGET_ID_RE.test(value) &&
    !FORBIDDEN_DESIGN_KEYS.has(value)
  );
}

/**
 * Validates one `artifactDesignState` record against closed enum token sets.
 * Rejects prototype keys, undeclared keys, arbitrary CSS/URL strings, and
 * mismatched or unsafe target IDs.
 */
export function validateArtifactDesignRecord(
  value: unknown,
  expectedTargetId?: string
): ArtifactDesignValidationResult {
  if (!isRecord(value)) {
    return {
      code: 'design-record-invalid',
      ok: false,
      reason: 'Design record must be a plain JSON object.',
    };
  }

  const keys = Object.getOwnPropertyNames(value);
  for (const key of keys) {
    if (FORBIDDEN_DESIGN_KEYS.has(key)) {
      return {
        code: 'design-token-unknown-key',
        ok: false,
        reason: `Forbidden key "${key}" is not allowed in design records.`,
        token: key,
      };
    }
    if (key !== 'targetId' && !DESIGN_TOKEN_KEY_SET.has(key)) {
      return {
        code: 'design-token-unknown-key',
        ok: false,
        reason: `Unknown design token "${key}" is not allowed.`,
        token: key,
      };
    }
  }

  const rawTargetId = Object.hasOwn(value, 'targetId')
    ? value.targetId
    : expectedTargetId;
  if (!isSafeArtifactDesignTargetId(rawTargetId)) {
    return {
      code: 'design-target-invalid',
      ok: false,
      reason: 'Design record requires a safe non-empty targetId.',
    };
  }
  if (expectedTargetId !== undefined && rawTargetId !== expectedTargetId) {
    return {
      code: 'design-target-invalid',
      ok: false,
      reason: `Design record targetId "${rawTargetId}" must match record key "${expectedTargetId}".`,
    };
  }

  const normalized: {
    accent?: ArtifactDesignAccent;
    padding?: ArtifactDesignPadding;
    radius?: ArtifactDesignRadius;
    surface?: ArtifactDesignSurface;
    targetId: string;
    tone?: ArtifactDesignTone;
  } = { targetId: rawTargetId };

  for (const token of ARTIFACT_DESIGN_TOKEN_KEYS) {
    if (!Object.hasOwn(value, token) || value[token] === undefined) continue;
    const candidate = value[token];
    if (
      typeof candidate !== 'string' ||
      !DESIGN_TOKEN_VALUE_SETS[token].has(candidate)
    ) {
      return {
        code: 'design-token-invalid-value',
        ok: false,
        reason: `Invalid value for closed design token "${token}".`,
        token,
      };
    }
    if (token === 'accent') {
      normalized.accent = candidate as ArtifactDesignAccent;
    } else if (token === 'padding') {
      normalized.padding = candidate as ArtifactDesignPadding;
    } else if (token === 'radius') {
      normalized.radius = candidate as ArtifactDesignRadius;
    } else if (token === 'surface') {
      normalized.surface = candidate as ArtifactDesignSurface;
    } else if (token === 'tone') {
      normalized.tone = candidate as ArtifactDesignTone;
    }
  }

  return { ok: true, record: normalized };
}

/**
 * Computes deterministic visual-token diffs between two `artifactDesignState`
 * record maps without prototype-key lookups.
 */
export function diffArtifactDesignRecords(
  before: Readonly<Record<string, unknown>> | null | undefined,
  after: Readonly<Record<string, unknown>> | null | undefined
): readonly ArtifactDesignDiff[] {
  const beforeMap = new Map<string, Record<string, unknown>>();
  const afterMap = new Map<string, Record<string, unknown>>();
  const allTargets = new Set<string>();

  if (isRecord(before)) {
    for (const key of Object.getOwnPropertyNames(before)) {
      if (FORBIDDEN_DESIGN_KEYS.has(key)) continue;
      const entry = before[key];
      if (isRecord(entry)) {
        beforeMap.set(key, entry);
        allTargets.add(key);
      }
    }
  }

  if (isRecord(after)) {
    for (const key of Object.getOwnPropertyNames(after)) {
      if (FORBIDDEN_DESIGN_KEYS.has(key)) continue;
      const entry = after[key];
      if (isRecord(entry)) {
        afterMap.set(key, entry);
        allTargets.add(key);
      }
    }
  }

  const diffs: ArtifactDesignDiff[] = [];
  const sortedTargets = [...allTargets].sort();

  for (const targetId of sortedTargets) {
    const prev = beforeMap.get(targetId);
    const next = afterMap.get(targetId);

    for (const token of ARTIFACT_DESIGN_TOKEN_KEYS) {
      const prevVal =
        prev && Object.hasOwn(prev, token) && typeof prev[token] === 'string'
          ? prev[token]
          : 'default';
      const nextVal =
        next && Object.hasOwn(next, token) && typeof next[token] === 'string'
          ? next[token]
          : 'default';

      if (prevVal !== nextVal) {
        diffs.push({
          after: nextVal,
          before: prevVal,
          targetId,
          token,
        });
      }
    }
  }

  return diffs;
}
