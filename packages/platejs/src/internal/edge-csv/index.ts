export type CsvFormulaLeadOptions = Readonly<{
  includePipe?: boolean;
  skipBidiAndZeroWidth?: boolean;
  skipUnicodeSpaces?: boolean;
  treatLeadingTabOrNewlineAsDangerous?: boolean;
}>;

/**
 * Pure ES2023+DOM OWASP CWE-1236 spreadsheet formula-lead detector shared
 * across database records, template CSV export, and workspace migrator.
 */
export function hasDangerousCsvFormulaLead(
  text: string,
  options: CsvFormulaLeadOptions = {}
): boolean {
  const {
    includePipe = false,
    skipBidiAndZeroWidth = false,
    skipUnicodeSpaces = false,
    treatLeadingTabOrNewlineAsDangerous = true,
  } = options;

  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    if (
      treatLeadingTabOrNewlineAsDangerous &&
      (code === 0x09 || code === 0x0a || code === 0x0d)
    ) {
      return true;
    }
    const isIgnorable =
      code <= 0x20 ||
      code === 0x00_a0 ||
      code === 0xfe_ff ||
      (skipUnicodeSpaces &&
        ((code >= 0x20_00 && code <= 0x20_0f) || code === 0x30_00)) ||
      (skipBidiAndZeroWidth &&
        ((code >= 0x20_0b && code <= 0x20_0f) ||
          (code >= 0x20_2a && code <= 0x20_2e)));
    if (isIgnorable) {
      idx += 1;
      continue;
    }
    const ch = text[idx];
    return (
      ch === '=' ||
      ch === '+' ||
      ch === '-' ||
      ch === '@' ||
      ch === '\uFF1D' ||
      ch === '\uFF0B' ||
      ch === '\uFF0D' ||
      ch === '\uFF20' ||
      (includePipe && (ch === '|' || ch === '\uFF5C'))
    );
  }
  return false;
}

/** RFC-4180 CSV cell quoting with optional extra delimiter triggers (`;` / `\t`). */
export function quoteCsvField(
  field: string,
  quoteSemicolonAndTab = false
): string {
  if (
    field.includes(',') ||
    field.includes('"') ||
    field.includes('\n') ||
    field.includes('\r') ||
    (quoteSemicolonAndTab && (field.includes(';') || field.includes('\t')))
  ) {
    return `"${field.replaceAll('"', '""')}"`;
  }
  return field;
}
