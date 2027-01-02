import { ibanMod97Valid, isRecord, luhnValid } from '../../internal/engine-kit';
import {
  DEFAULT_MIGRATION_DLP_DETECTORS,
  type MigrationDlpAction,
  type MigrationDlpDetector,
  type QuarantineFinding,
} from './types';

/** Where a detector found something. */
export type DlpScanMatch = Readonly<{
  detector: MigrationDlpDetector;
  end: number;
  start: number;
}>;

const CARD_PREFIX =
  /^(?:4|5[1-5]|2(?:22[1-9]|2[3-9]\d|[3-6]\d\d|7[01]\d|720)|3[47]|6011|65)/;
function isCard(text: string): boolean {
  const digits = text.replaceAll(/\D/g, '');
  return CARD_PREFIX.test(digits) && luhnValid(digits);
}
function isIban(text: string): boolean {
  const iban = text.replaceAll(' ', '');
  return iban.length >= 15 && iban.length <= 34 && ibanMod97Valid(iban);
}
/** What each detector looks for, and the checksum that a find must pass. */
const RULES: ReadonlyArray<
  readonly [MigrationDlpDetector, RegExp, ((text: string) => boolean)?]
> = [
  [
    'private-key',
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{16,4096}?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  ],
  ['aws-key', /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[0-9A-Z]{16}\b/g],
  [
    'api-token',
    /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[0-9A-Za-z_-]{35})\b/g,
  ],
  ['ssn', /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g],
  ['credit-card', /\b(?:\d[ -]*?){13,19}\b/g, isCard],
  [
    'iban',
    /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g,
    isIban,
  ],
  ['email', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g],
];

/** Finds secrets and personal numbers in a text, in the order of their place. */
export function scanMigrationDlpMatches(
  text: string,
  detectors: readonly MigrationDlpDetector[] = DEFAULT_MIGRATION_DLP_DETECTORS
): readonly DlpScanMatch[] {
  const matches: DlpScanMatch[] = [];
  // Settings and JSON write a line break as `\n`, and that `n` would hide the start of a secret.
  const lines = text.replaceAll(/\\[nrt]/g, '\n\n');
  for (const [detector, pattern, isValid] of RULES) {
    if (!detectors.includes(detector)) continue;
    for (const { 0: found, index } of lines.matchAll(pattern)) {
      if (isValid && !isValid(found)) continue;
      matches.push({ detector, end: index + found.length, start: index });
    }
  }
  return matches.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Takes the secrets out of a text, or out of every name, text and number in a value. */
export function redactDlp(
  value: unknown,
  detectors: readonly MigrationDlpDetector[]
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactDlp(item, detectors));
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item], index) => {
        const name = String(redactDlp(key, detectors));
        // Two names can look the same without their secrets.
        return [
          name === key ? key : `${name} ${index}`,
          redactDlp(item, detectors),
        ];
      })
    );
  }
  const text = String(value);
  let out = '';
  let at = 0;
  for (const { detector, end, start } of scanMigrationDlpMatches(
    text,
    detectors
  )) {
    if (start >= at) out += `${text.slice(at, start)}[REDACTED:${detector}]`;
    at = Math.max(at, end);
  }
  return at > 0 ? out + text.slice(at) : value;
}

/** Why a note with a secret in it is private. */
export const DLP_REASON = 'dlp-auto-tag';
export const DLP_OUTCOME: Readonly<
  Record<MigrationDlpAction, QuarantineFinding['action']>
> = {
  'auto-tag-private': 'auto-tagged-private',
  block: 'blocked',
  redact: 'redacted',
};
/** The report of some matches. It says where they are, and never what they are. */
export const toDlpFinding = (
  matches: readonly DlpScanMatch[],
  finding: Pick<
    QuarantineFinding,
    'action' | 'code' | 'sourcePath' | 'targetPath'
  >
): QuarantineFinding => ({
  ...finding,
  category: 'dlp-pii',
  count: matches.length,
  detector: matches[0].detector,
  offsets: matches.slice(0, 8).map(({ start }) => start),
});
