import {
  DEFAULT_MIGRATION_DLP_DETECTORS,
  type MigrationDlpDetector,
} from './types';

function passesLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function hasCardIinPrefix(digits: string): boolean {
  const p2 = Number.parseInt(digits.slice(0, 2), 10);
  const p4 = Number.parseInt(digits.slice(0, 4), 10);
  if (digits.startsWith('4')) return true;
  if ((p2 >= 51 && p2 <= 55) || (p4 >= 2221 && p4 <= 2720)) return true;
  if (p2 === 34 || p2 === 37) return true;
  if (digits.startsWith('6011') || digits.startsWith('65')) return true;
  return false;
}

function passesIbanMod97(raw: string): boolean {
  const compact = raw.replaceAll(/[\s-]+/g, '').toUpperCase();
  if (compact.length < 15 || compact.length > 34) return false;
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(compact)) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i += 1) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else {
      const val = code - 55;
      remainder = (remainder * 100 + val) % 97;
    }
  }
  return remainder === 1;
}

/** Structured dlp scan match contract in the workspace migrator and CloudSafe import engine. */
export type DlpScanMatch = Readonly<{
  detector: MigrationDlpDetector;
  end: number;
  start: number;
}>;

/** Evaluates scan migration dlp matches in the workspace migrator and CloudSafe import engine. */
export function scanMigrationDlpMatches(
  text: string,
  detectors: readonly MigrationDlpDetector[] = DEFAULT_MIGRATION_DLP_DETECTORS
): readonly DlpScanMatch[] {
  const active = new Set(detectors);
  const matches: DlpScanMatch[] = [];

  if (active.has('private-key')) {
    const re =
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{16,4096}?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'private-key',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  if (active.has('aws-key')) {
    const re = /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[0-9A-Z]{16}\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'aws-key',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  if (active.has('api-token')) {
    const re =
      /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[0-9A-Za-z_-]{35})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'api-token',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  if (active.has('ssn')) {
    const re = /\b(?!000|666|9\d\d)(\d{3})-(?!00)(\d{2})-(?!0000)(\d{4})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'ssn',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  if (active.has('credit-card')) {
    const re = /\b(?:\d[ -]*?){13,19}\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const digits = m[0].replaceAll(/[^0-9]/g, '');
      if (hasCardIinPrefix(digits) && passesLuhn(digits)) {
        matches.push({
          detector: 'credit-card',
          end: m.index + m[0].length,
          start: m.index,
        });
      }
    }
  }

  if (active.has('iban')) {
    const re =
      /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (passesIbanMod97(m[0])) {
        matches.push({
          detector: 'iban',
          end: m.index + m[0].length,
          start: m.index,
        });
      }
    }
  }

  if (active.has('email')) {
    const re = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'email',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  return matches.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Evaluates redact dlp text in the workspace migrator and CloudSafe import engine. */
export function redactDlpText(
  text: string,
  matches: readonly DlpScanMatch[]
): string {
  if (matches.length === 0) return text;
  let out = '';
  let cursor = 0;
  for (const m of matches) {
    if (m.start < cursor) continue;
    out += text.slice(cursor, m.start);
    out += `[REDACTED:${m.detector}]`;
    cursor = m.end;
  }
  out += text.slice(cursor);
  return out;
}
