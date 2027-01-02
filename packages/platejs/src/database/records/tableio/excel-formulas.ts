import { stripIllegalXml } from '../../../internal/edge-xml';
import { CELL_REF_RE } from '../records/parser';

export const SAFE_EXCEL_FUNCTIONS: ReadonlySet<string> = new Set(
  (
    'ABS AND AVERAGE CEILING CONCAT COUNT COUNTA COUNTIF DAY DAYS FLOOR IF IFERROR IFNA LEFT LEN LOWER MAX MEDIAN MID ' +
    'MIN MONTH NOT OR PMT POWER RIGHT ROUND ROUNDDOWN ROUNDUP SQRT SUM SUMIF TRIM UPPER YEAR'
  ).split(' ')
);

/** What starts a formula in a spreadsheet, in each width, behind characters that do not show. */
const FORMULA_LEAD_RE =
  /^[\p{Cc}\p{Cf}\p{Zs}\s]*[+\-=@|\u2212\uFF0B\uFF0D\uFF1D\uFF20\uFF5C\uFE62\uFE63\uFE66\uFE6B]/u;
const DDE_RE = /cmd\s*\||dde\s*\(|!a0\b/i;

/** Returns whether the given input satisfies the dangerous excel lead check in the edge-safe engine. */
export const hasDangerousExcelLead = (value: string): boolean =>
  value
    .split(/[\r\n\u2028\u2029]/)
    .some((line) => FORMULA_LEAD_RE.test(line) || DDE_RE.test(line));

/** Sanitizes excel cell text from `value` for safe handling in the edge-safe engine. */
export function sanitizeExcelCellText(value: string): string {
  const text = stripIllegalXml(value);
  return hasDangerousExcelLead(text) ? `'${text}` : text;
}

const MAX_FORMULA_CHARS = 1024;
const MAX_DEPTH = 32;
const MAX_ARGUMENTS = 32;
/** A bracket can name another workbook, a pipe is DDE, and a scheme is a request. */
const FORBIDDEN_RE = /[\p{Cc}|[\]\\]|:\/\//u;
/** A string, a sheet name in quotes, a number, a name, an operator, or a mark. */
const TOKEN_RE =
  /\s*("(?:[^"]|"")*"|'(?:[^']|'')*'!|(?:\d|\.\d)[\d.]*(?:e[+-]?\d+)?|[a-z_$][\w$.]*|[<>]=|<>|[-+*/^&=<>%(),:!])/iy;

function tokenize(source: string): readonly string[] {
  if (source.length > MAX_FORMULA_CHARS || FORBIDDEN_RE.test(source)) return [];
  const body = source.replace(/^=/, '').trim();
  const tokens: string[] = [];
  TOKEN_RE.lastIndex = 0;
  while (TOKEN_RE.lastIndex < body.length) {
    const token = TOKEN_RE.exec(body)?.[1];
    if (!token) return [];
    tokens.push(token);
  }
  return tokens;
}

/**
 * Returns whether the given input satisfies the safe excel formula check in the edge-safe engine. A formula passes only
 * when all of it is literals, operators, references to visible sheets, and calls of `SAFE_EXCEL_FUNCTIONS`.
 */
export function isSafeExcelFormula(
  formula: string,
  visibleSheetNames?: ReadonlySet<string>
): boolean {
  const tokens = tokenize(formula.trim());
  let at = 0;
  const eat = (pattern: RegExp): boolean => {
    const isMatch = at < tokens.length && pattern.test(tokens[at]);
    if (isMatch) at += 1;
    return isMatch;
  };
  const isRange = () => eat(CELL_REF_RE) && (!eat(/^:$/) || eat(CELL_REF_RE));
  const isSheetRange = (sheet: string) =>
    (!visibleSheetNames || visibleSheetNames.has(sheet)) && isRange();
  const isCall = (name: string, depth: number): boolean => {
    if (!SAFE_EXCEL_FUNCTIONS.has(name.toUpperCase())) return false;
    if (eat(/^\)$/)) return true;
    let count = 0;
    do {
      count += 1;
      if (count > MAX_ARGUMENTS || !isExpression(depth + 1)) return false;
    } while (eat(/^,$/));
    return eat(/^\)$/);
  };
  const isPrimary = (depth: number): boolean => {
    if (eat(/^(?:["\d.]|(?:true|false)$)/i)) return true;
    if (eat(/^\($/)) return isExpression(depth + 1) && eat(/^\)$/);
    const name = tokens[at] ?? '';
    if (eat(/^'/)) {
      return isSheetRange(name.slice(1, -2).replaceAll("''", "'"));
    }
    if (/^[(!]$/.test(tokens[at + 1]) && eat(/^[a-z_$]/i)) {
      return eat(/^!$/)
        ? isSheetRange(name)
        : eat(/^\($/) && isCall(name, depth);
    }
    return isRange();
  };
  // Precedence does not change whether a formula is valid, so this does not read it.
  const isExpression = (depth: number): boolean => {
    do {
      while (eat(/^[+-]$/));
      if (depth > MAX_DEPTH || !isPrimary(depth)) return false;
      while (eat(/^%$/));
    } while (eat(/^(?:[-+*/^&=<>]|[<>]=|<>)$/));
    return true;
  };
  return isExpression(1) && at === tokens.length;
}
