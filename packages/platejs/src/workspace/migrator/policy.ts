import type { MigrationCloudSafePolicy, MigrationLimits } from './types';

/** Structured resolved migration limits contract in the workspace migrator and CloudSafe import engine. */
export type ResolvedMigrationLimits = Readonly<Required<MigrationLimits>>;

/** Constant default migration limits used by the workspace migrator and CloudSafe import engine. */
const DEFAULT_MIGRATION_LIMITS: ResolvedMigrationLimits = Object.freeze({
  maxAssetBytes: 4 * 1024 * 1024,
  maxAssets: 256,
  maxCompressionRatio: 100,
  maxDocs: 1000,
  maxEntries: 2048,
  maxEntryBytes: 4 * 1024 * 1024,
  maxExpandedBytes: 48 * 1024 * 1024,
  maxInputBytes: 16 * 1024 * 1024,
  maxRecordTables: 64,
  maxWorkCount: 500_000,
  maxXmlDepth: 64,
  maxXmlNodes: 200_000,
  maxZipNestingDepth: 1,
  minRatioCheckBytes: 65_536,
});

/** Constant hard max zip nesting depth used by the workspace migrator and CloudSafe import engine. */
const HARD_MAX_ZIP_NESTING_DEPTH = 1;

/** Constant default migration cloud safe policy used by the workspace migrator and CloudSafe import engine. */
const DEFAULT_MIGRATION_CLOUD_SAFE_POLICY: Readonly<
  Required<MigrationCloudSafePolicy>
> = Object.freeze({
  denyWhenFalseKeys: Object.freeze([
    'ai',
    'ai-allowed',
    'ai-context',
    'ai_allowed',
    'aiallowed',
    'cloud',
    'cloud-safe',
    'cloud_safe',
    'cloudsafe',
  ]),
  denyWhenTrueKeys: Object.freeze([
    'local-only',
    'local_only',
    'localonly',
    'no-ai',
    'no-cloud',
    'no_ai',
    'no_cloud',
    'noai',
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
  optInKeys: Object.freeze(['cloud-safe', 'cloud_safe', 'cloudsafe', 'public']),
  requireExplicitOptIn: false,
});

export const UTF8_ENCODER = new TextEncoder();
export const UTF8_DECODER_FATAL = new TextDecoder('utf-8', { fatal: true });

export const UTF8_DECODER_LENIENT = new TextDecoder('utf-8', { fatal: false });

export const BOM = '\uFEFF';

export function stripControlChars(input: string, replacement = ''): string {
  let out = '';
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) {
      out += replacement;
    } else {
      out += ch;
    }
  }
  return out;
}

export function stripLeadingZeroWidthAndControls(input: string): string {
  let idx = 0;
  while (idx < input.length) {
    const code = input.charCodeAt(idx);
    const isSkip =
      code <= 0x20 ||
      (code >= 0x20_0b && code <= 0x20_0f) ||
      (code >= 0x20_2a && code <= 0x20_2e) ||
      code === 0xfe_ff;
    if (!isSkip) break;
    idx += 1;
  }
  return input.slice(idx);
}

const FULLWIDTH_FORMULA_LEAD_MAP: Readonly<Record<string, string>> =
  Object.freeze({
    '\uFF0B': '+',
    '\uFF0D': '-',
    '\uFF1D': '=',
    '\uFF20': '@',
  });

export function isDangerousCsvFormulaCell(raw: string): boolean {
  if (raw.length === 0) return false;
  const trimmed = stripLeadingZeroWidthAndControls(raw);
  if (trimmed.length === 0) return false;

  const first = FULLWIDTH_FORMULA_LEAD_MAP[trimmed[0]] ?? trimmed[0];
  // Any leading '=' is always a spreadsheet formula / DDE vector
  if (first === '=') return true;

  // Leading tab/CR/LF followed by formula trigger is a classic CWE-1236 bypass
  if (/^[\t\r\n]/.test(raw) && /^[=+\-@]/.test(trimmed)) return true;

  // Allow plain negative numbers (-5, -12.34, -$100) and international phone numbers (+1 555 0100)
  if (first === '-' || first === '+') {
    if (/^[+-]\s?\$?\d[\d,]*(?:\.\d+)?%?$/.test(trimmed)) return false;
    if (/^\+\d[\d\s().-]{6,20}$/.test(trimmed)) return false;
    // Flag formula/DDE expressions like +CMD|' /C calc'!A0, +1+1, -2+3, +SUM(A1:A2)
    if (
      /[|!(]|^[+-][A-Za-z_][A-Za-z0-9_.]*\(|^[+-]\d+\s*[+\-*/]/.test(trimmed)
    ) {
      return true;
    }
    return false;
  }

  // Allow simple @handles (@alice, @team-ops), flag @SUM(...), @CMD|...
  if (first === '@') {
    if (/^@[A-Za-z0-9_.-]{1,64}$/.test(trimmed)) return false;
    return true;
  }

  return false;
}

export function hasControlChar(input: string): boolean {
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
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
