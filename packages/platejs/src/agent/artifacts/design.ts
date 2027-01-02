import { isRecord } from '../../internal/engine-kit';
import { isPrototypeKey } from '../canonical-json';

/** Document record-set key storing per-block artifact design token overrides. */
export const ARTIFACT_DESIGN_RECORD_SET = 'artifactDesignState';

const DESIGN_TOKENS = {
  accent: ['blue', 'default', 'emerald', 'violet'],
  padding: ['comfortable', 'compact', 'spacious'],
  radius: ['2xl', 'full', 'lg', 'md', 'sm', 'xl'],
  surface: ['dark', 'default', 'elevated', 'subtle'],
  tone: ['amber', 'blue', 'emerald', 'rose', 'violet', 'zinc'],
} as const;

type DesignTokens = typeof DESIGN_TOKENS;
type DesignToken = keyof DesignTokens;

/** Color tone of a block. */
export type ArtifactDesignTone = DesignTokens['tone'][number];
/** Accent palette of a block. */
export type ArtifactDesignAccent = DesignTokens['accent'][number];
/** Density of a block. */
export type ArtifactDesignPadding = DesignTokens['padding'][number];
/** Corner radius of a block. */
export type ArtifactDesignRadius = DesignTokens['radius'][number];
/** Surface of a block. */
export type ArtifactDesignSurface = DesignTokens['surface'][number];

/** Names of the design tokens that a block can override, in order. */
export const ARTIFACT_DESIGN_TOKEN_KEYS = Object.keys(
  DESIGN_TOKENS
) as readonly DesignToken[];

/** Design token overrides of one block. */
export type ArtifactDesignTokenValues = Readonly<{
  [Token in DesignToken]?: DesignTokens[Token][number];
}>;

/** Design token override record anchored to a specific target block identifier. */
export type ArtifactDesignRecord = ArtifactDesignTokenValues &
  Readonly<{ targetId: string }>;

type DesignRefusal = Readonly<{
  code:
    | 'design-record-invalid'
    | 'design-target-invalid'
    | 'design-token-invalid-value'
    | 'design-token-unknown-key';
  ok: false;
  reason: string;
  token?: string;
}>;

type DesignDiff = Readonly<{
  after: string;
  before: string;
  targetId: string;
  token: DesignToken;
}>;

const refuse = (
  code: DesignRefusal['code'],
  reason: string,
  token?: string
): DesignRefusal => ({ code, ok: false, reason, ...(token && { token }) });

/** Checks one design record. Only the listed values pass, so a record can never carry CSS, a URL or a prototype key. */
export function validateArtifactDesignRecord(
  value: unknown,
  expectedTargetId?: string
): DesignRefusal | Readonly<{ ok: true; record: ArtifactDesignRecord }> {
  if (!isRecord(value)) {
    return refuse(
      'design-record-invalid',
      'Design record must be a plain JSON object.'
    );
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (key === 'targetId' || Object.hasOwn(DESIGN_TOKENS, key)) continue;
    return refuse(
      'design-token-unknown-key',
      isPrototypeKey(key)
        ? `Forbidden key "${key}" is not allowed in design records.`
        : `Unknown design token "${key}" is not allowed.`,
      key
    );
  }

  const targetId = Object.hasOwn(value, 'targetId')
    ? value.targetId
    : expectedTargetId;
  if (
    typeof targetId !== 'string' ||
    !/^[A-Za-z0-9._:-]{1,120}$/.test(targetId) ||
    isPrototypeKey(targetId)
  ) {
    return refuse(
      'design-target-invalid',
      'Design record requires a safe non-empty targetId.'
    );
  }
  if (expectedTargetId !== undefined && targetId !== expectedTargetId) {
    return refuse(
      'design-target-invalid',
      `Design record targetId "${targetId}" must match record key "${expectedTargetId}".`
    );
  }

  const record: Record<string, string> = { targetId };
  for (const token of ARTIFACT_DESIGN_TOKEN_KEYS) {
    if (!Object.hasOwn(value, token) || value[token] === undefined) continue;
    const choice = DESIGN_TOKENS[token].find((item) => item === value[token]);
    if (!choice) {
      return refuse(
        'design-token-invalid-value',
        `Invalid value for closed design token "${token}".`,
        token
      );
    }
    record[token] = choice;
  }
  return { ok: true, record: record as ArtifactDesignRecord };
}

const recordEntries = (records: unknown) =>
  isRecord(records)
    ? Object.getOwnPropertyNames(records).flatMap((key) => {
        const entry = records[key];
        return isRecord(entry) && !isPrototypeKey(key)
          ? [[key, entry] as const]
          : [];
      })
    : [];

/** Lists the tokens that differ between two design record maps, in the order of the target ids. */
export function diffArtifactDesignRecords(
  before: Readonly<Record<string, unknown>> | null | undefined,
  after: Readonly<Record<string, unknown>> | null | undefined
): readonly DesignDiff[] {
  const old = new Map(recordEntries(before));
  const current = new Map(recordEntries(after));
  const valueOf = (
    entry: Record<string, unknown> | undefined,
    token: string
  ) => {
    const value =
      entry && Object.hasOwn(entry, token) ? entry[token] : undefined;
    return typeof value === 'string' ? value : 'default';
  };
  return [...new Set([...old.keys(), ...current.keys()])]
    .sort()
    .flatMap((targetId) =>
      ARTIFACT_DESIGN_TOKEN_KEYS.map((token) => ({
        after: valueOf(current.get(targetId), token),
        before: valueOf(old.get(targetId), token),
        targetId,
        token,
      }))
    )
    .filter((change) => change.after !== change.before);
}
