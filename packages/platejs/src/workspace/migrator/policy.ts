import { sha256HexSync } from '../../internal/edge-crypto';
import { canonicalJson as encodeJson } from '../../internal/engine-kit';
import { resolveCloudRules } from '../frontmatter-fields.internal';
import type {
  MigrationCloudSafePolicy,
  MigrationLimits,
  MigrationLog,
  QuarantineFinding,
} from './types';

export type ResolvedMigrationLimits = Readonly<Required<MigrationLimits>>;

const KB = 1024;
const MB = KB * KB;
/** What each limit is when nobody sets it, and the least that it can be. */
const LIMITS: Readonly<
  Record<keyof MigrationLimits, readonly [usual: number, least: number]>
> = {
  maxAssetBytes: [4 * MB, KB],
  maxAssets: [256, 1],
  maxCompressionRatio: [100, 1],
  maxDocs: [1000, 1],
  maxEntries: [2048, 1],
  maxEntryBytes: [4 * MB, KB],
  maxExpandedBytes: [48 * MB, 4 * KB],
  maxInputBytes: [16 * MB, KB],
  maxRecordTables: [64, 1],
  maxWorkCount: [500_000, 1000],
  maxXmlDepth: [64, 8],
  maxXmlNodes: [200_000, 100],
  maxZipNestingDepth: [1, 0],
  minRatioCheckBytes: [64 * KB, KB],
};
/** Notion puts its export into one more archive. Nothing needs a deeper one. */
const MOST_ZIP_NESTING = 1;

export function resolveMigrationLimits(
  limits: MigrationLimits = {}
): ResolvedMigrationLimits {
  const keys = Object.keys(LIMITS) as Array<keyof MigrationLimits>;
  const resolved = Object.fromEntries(
    keys.map((key) => {
      const [usual, least] = LIMITS[key];
      return [key, Math.max(least, limits[key] ?? usual)];
    })
  ) as ResolvedMigrationLimits;
  const depth = Math.floor(resolved.maxZipNestingDepth);
  return Object.freeze({
    ...resolved,
    maxZipNestingDepth: Math.min(MOST_ZIP_NESTING, depth),
  });
}

/** Notes a threat that is gone from the output, both as a finding and as something that the user lost. */
export function reportThreat(
  { ledger, quarantine }: MigrationLog,
  finding: QuarantineFinding,
  detail: string
): void {
  if (finding.count === 0) return;
  const { code, sourcePath } = finding;
  quarantine.push(finding);
  ledger.push({
    category: 'security',
    code,
    detail,
    severity: 'quarantined',
    sourcePath,
  });
}

const DEFAULT_RULES: Required<MigrationCloudSafePolicy> = {
  denyWhenFalseKeys: [
    'ai',
    'ai-allowed',
    'ai-context',
    'ai_allowed',
    'aiallowed',
    'cloud',
    'cloud-safe',
    'cloud_safe',
    'cloudsafe',
  ],
  denyWhenTrueKeys: [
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
  ],
  denyWhenValueIn: {
    sync: ['disabled', 'local', 'none', 'off'],
    visibility: [
      'confidential',
      'internal',
      'local',
      'private',
      'restricted',
      'secret',
    ],
  },
  optInKeys: ['cloud-safe', 'cloud_safe', 'cloudsafe', 'public'],
  requireExplicitOptIn: false,
};
export const resolveCloudSafePolicy = (policy: MigrationCloudSafePolicy = {}) =>
  resolveCloudRules(policy, DEFAULT_RULES);

export const UTF8_ENCODER = new TextEncoder();
/** Broken bytes become U+FFFD, so that one bad letter does not lose a whole note. */
export const UTF8_DECODER_LENIENT = new TextDecoder();
/** Serializes migration data with sorted object keys and omitted undefined fields. */
export const canonicalJson = (value: unknown): string => encodeJson(value);
export const digestJson = (value: unknown): string =>
  sha256HexSync(canonicalJson(value));
/** Text without a byte order mark, with `\n` at the end of each line. */
export const normalizeText = (text: string): string =>
  text.replace(/^\uFEFF/, '').replaceAll(/\r\n?/g, '\n');
export const stripControlChars = (text: string, replacement = ''): string =>
  // oxlint-disable-next-line no-control-regex -- these are what it replaces.
  text.replaceAll(/[\u0000-\u001F\u007F]/g, () => replacement);

/** What a spreadsheet drops before it looks for a formula. */
const IGNORED_LEAD = /^[\p{Cc}\u0020\u200B-\u200F\u202A-\u202E\uFEFF]+/u;
export const stripLeadingZeroWidthAndControls = (text: string): string =>
  text.replace(IGNORED_LEAD, '');
/** Whether a cell would run as a formula. Negative numbers, phone numbers and `@names` are not formulas. */
export function isDangerousCsvFormulaCell(raw: string): boolean {
  const text = stripLeadingZeroWidthAndControls(raw);
  const lead = text.charAt(0).normalize('NFKC');
  if (lead === '=') return true;
  // A tab or a line break in front of the sign is how people get past a simple check.
  if (/^[\t\r\n]/.test(raw) && /^[+\-@]/.test(text)) return true;
  if (lead === '@') return !/^@[\w.-]{1,64}$/.test(text);
  if (lead !== '-' && lead !== '+') return false;
  const isNumber =
    /^[+-]\s?\$?\d[\d,]*(?:\.\d+)?%?$/.test(text) ||
    /^\+\d[\d\s().-]{6,20}$/.test(text);
  return !isNumber && /[|!(]|^[+-]\d+\s*[+\-*/]/.test(text);
}
