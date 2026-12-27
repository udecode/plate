import { CELL_REF_RE } from '../records/parser';
import { stripIllegalXmlChars } from './xml';

export const SAFE_EXCEL_FUNCTIONS = new Set([
  'ABS',
  'AND',
  'AVERAGE',
  'CEILING',
  'CONCAT',
  'COUNT',
  'COUNTA',
  'COUNTIF',
  'DAY',
  'DAYS',
  'FLOOR',
  'IF',
  'IFERROR',
  'IFNA',
  'LEFT',
  'LEN',
  'LOWER',
  'MAX',
  'MEDIAN',
  'MID',
  'MIN',
  'MONTH',
  'NOT',
  'OR',
  'PMT',
  'POWER',
  'RIGHT',
  'ROUND',
  'ROUNDDOWN',
  'ROUNDUP',
  'SQRT',
  'SUM',
  'SUMIF',
  'TRIM',
  'UPPER',
  'YEAR',
]);

const DANGEROUS_LEAD_CHARS = new Set([
  '+',
  '-',
  '=',
  '@',
  '|',
  '−',
  '＋',
  '－',
  '＝',
  '＠',
  '｜',
  '﹢',
  '﹣',
  '﹦',
  '﹫',
]);

const LEADING_IGNORABLE_RE = /^[\p{Cc}\p{Cf}\p{Zs}\s]+/u;

const DANGEROUS_DDE_PATTERN_RE = /(?:cmd\s*\||dde\s*\(|!a0\b)/i;

/** Returns whether the given input satisfies the dangerous excel lead check in the edge-safe engine. */
export function hasDangerousExcelLead(value: string): boolean {
  if (!value) return false;
  const segments = value.split(/[\r\n\u2028\u2029]/);
  for (const segment of segments) {
    if (!segment) continue;
    const stripped = segment.replace(LEADING_IGNORABLE_RE, '');
    if (stripped.length > 0 && DANGEROUS_LEAD_CHARS.has(stripped[0])) {
      return true;
    }
    if (DANGEROUS_DDE_PATTERN_RE.test(stripped)) {
      return true;
    }
  }
  return false;
}

/** Sanitizes excel cell text from `value` for safe handling in the edge-safe engine. */
export function sanitizeExcelCellText(value: string): string {
  const clean = stripIllegalXmlChars(value);
  if (hasDangerousExcelLead(clean)) {
    return `'${clean}`;
  }
  return clean;
}

type ExcelFormulaToken =
  | Readonly<{ kind: 'bool'; value: boolean }>
  | Readonly<{ kind: 'ident'; value: string }>
  | Readonly<{ kind: 'num'; value: string }>
  | Readonly<{ kind: 'op'; value: string }>
  | Readonly<{ kind: 'punct'; value: string }>
  | Readonly<{ kind: 'quotedSheet'; value: string }>
  | Readonly<{ kind: 'str'; value: string }>;

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const cc = value.charCodeAt(i);
    if (cc <= 0x1f || cc === 0x7f) return true;
  }
  return false;
}

function tokenizeExcelFormula(raw: string): ExcelFormulaToken[] | null {
  const src = raw.trim();
  if (
    !src ||
    src.length > 1024 ||
    /[|[\]\\]/.test(src) ||
    src.includes('://') ||
    hasAsciiControlChar(src)
  ) {
    return null;
  }
  const body = src.startsWith('=') ? src.slice(1).trim() : src;
  if (!body) return null;

  const tokens: ExcelFormulaToken[] = [];
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"') {
      let s = '';
      i += 1;
      let closed = false;
      while (i < body.length) {
        if (body[i] === '"') {
          if (body[i + 1] === '"') {
            s += '"';
            i += 2;
            continue;
          }
          closed = true;
          i += 1;
          break;
        }
        s += body[i];
        i += 1;
      }
      if (!closed) return null;
      tokens.push({ kind: 'str', value: s });
      continue;
    }
    if (ch === "'") {
      let s = '';
      i += 1;
      let closed = false;
      while (i < body.length) {
        if (body[i] === "'") {
          if (body[i + 1] === "'") {
            s += "'";
            i += 2;
            continue;
          }
          closed = true;
          i += 1;
          break;
        }
        s += body[i];
        i += 1;
      }
      if (!closed || body[i] !== '!') return null;
      i += 1;
      tokens.push({ kind: 'quotedSheet', value: s });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(body[i + 1] ?? ''))) {
      let end = i;
      while (end < body.length && /[0-9.]/.test(body[end])) end += 1;
      if (body[end] === 'e' || body[end] === 'E') {
        end += 1;
        if (body[end] === '+' || body[end] === '-') end += 1;
        const expStart = end;
        while (end < body.length && /[0-9]/.test(body[end])) end += 1;
        if (end === expStart) return null;
      }
      tokens.push({ kind: 'num', value: body.slice(i, end) });
      i = end;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i;
      while (end < body.length && /[A-Za-z0-9_$.]/.test(body[end])) end += 1;
      const ident = body.slice(i, end);
      const upper = ident.toUpperCase();
      if (upper === 'TRUE' || upper === 'FALSE') {
        tokens.push({ kind: 'bool', value: upper === 'TRUE' });
      } else {
        tokens.push({ kind: 'ident', value: ident });
      }
      i = end;
      continue;
    }
    const two = body.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '<>') {
      tokens.push({ kind: 'op', value: two });
      i += 2;
      continue;
    }
    if ('+-*/^&=<>%'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch });
      i += 1;
      continue;
    }
    if ('(),:!'.includes(ch)) {
      tokens.push({ kind: 'punct', value: ch });
      i += 1;
      continue;
    }
    return null;
  }
  return tokens;
}

/** Returns whether the given input satisfies the safe excel formula check in the edge-safe engine. */
export function isSafeExcelFormula(
  formula: string,
  visibleSheetNames?: ReadonlySet<string>
): boolean {
  const tokens = tokenizeExcelFormula(formula);
  if (!tokens || tokens.length === 0) return false;

  let pos = 0;
  let depth = 0;

  const peek = (): ExcelFormulaToken | undefined => tokens[pos];
  const consume = (): ExcelFormulaToken | undefined => {
    const t = tokens[pos];
    pos += 1;
    return t;
  };
  const matchesNext = (
    kind: ExcelFormulaToken['kind'],
    value: string
  ): boolean => {
    const next = peek();
    return next?.kind === kind && next.value === value;
  };

  const parseComparison = (): boolean => {
    if (!parseConcat()) return false;
    while (true) {
      const next = peek();
      if (
        !next ||
        next.kind !== 'op' ||
        !['<', '<=', '<>', '=', '>', '>='].includes(next.value)
      ) {
        break;
      }
      consume();
      if (!parseConcat()) return false;
    }
    return true;
  };

  const parseConcat = (): boolean => {
    if (!parseAdditive()) return false;
    while (matchesNext('op', '&')) {
      consume();
      if (!parseAdditive()) return false;
    }
    return true;
  };

  const parseAdditive = (): boolean => {
    if (!parseMultiplicative()) return false;
    while (matchesNext('op', '+') || matchesNext('op', '-')) {
      consume();
      if (!parseMultiplicative()) return false;
    }
    return true;
  };

  const parseMultiplicative = (): boolean => {
    if (!parsePower()) return false;
    while (matchesNext('op', '*') || matchesNext('op', '/')) {
      consume();
      if (!parsePower()) return false;
    }
    return true;
  };

  const parsePower = (): boolean => {
    if (!parseUnary()) return false;
    while (matchesNext('op', '^')) {
      consume();
      if (!parseUnary()) return false;
    }
    return true;
  };

  const parseUnary = (): boolean => {
    while (matchesNext('op', '+') || matchesNext('op', '-')) {
      consume();
    }
    if (!parsePrimary()) return false;
    while (matchesNext('op', '%')) {
      consume();
    }
    return true;
  };

  const parseRefAfterSheet = (sheetName: string): boolean => {
    if (visibleSheetNames && !visibleSheetNames.has(sheetName)) {
      return false;
    }
    const firstRef = consume();
    if (
      !firstRef ||
      firstRef.kind !== 'ident' ||
      !CELL_REF_RE.test(firstRef.value)
    ) {
      return false;
    }
    if (matchesNext('punct', ':')) {
      consume();
      const secondRef = consume();
      if (
        !secondRef ||
        secondRef.kind !== 'ident' ||
        !CELL_REF_RE.test(secondRef.value)
      ) {
        return false;
      }
    }
    return true;
  };

  const parsePrimary = (): boolean => {
    depth += 1;
    if (depth > 32) return false;
    const t = peek();
    if (!t) return false;

    if (t.kind === 'num' || t.kind === 'str' || t.kind === 'bool') {
      consume();
      depth -= 1;
      return true;
    }

    if (t.kind === 'punct' && t.value === '(') {
      consume();
      if (!parseComparison()) return false;
      const close = consume();
      depth -= 1;
      return close?.kind === 'punct' && close.value === ')';
    }

    if (t.kind === 'quotedSheet') {
      consume();
      const ok = parseRefAfterSheet(t.value);
      depth -= 1;
      return ok;
    }

    if (t.kind === 'ident') {
      consume();
      // Function call: must be strictly allowlisted.
      if (matchesNext('punct', '(')) {
        const fnName = t.value.toUpperCase();
        if (!SAFE_EXCEL_FUNCTIONS.has(fnName)) {
          depth -= 1;
          return false;
        }
        consume();
        if (matchesNext('punct', ')')) {
          consume();
          depth -= 1;
          return true;
        }
        let argCount = 0;
        while (true) {
          argCount += 1;
          if (argCount > 32 || !parseComparison()) {
            depth -= 1;
            return false;
          }
          if (matchesNext('punct', ',')) {
            consume();
            continue;
          }
          break;
        }
        const close = consume();
        depth -= 1;
        return close?.kind === 'punct' && close.value === ')';
      }

      // Unquoted Sheet!Ref
      if (matchesNext('punct', '!')) {
        consume();
        const ok = parseRefAfterSheet(t.value);
        depth -= 1;
        return ok;
      }

      // Local cell or range ref (A1 or A1:B5)
      if (!CELL_REF_RE.test(t.value)) {
        depth -= 1;
        return false;
      }
      if (matchesNext('punct', ':')) {
        consume();
        const second = consume();
        depth -= 1;
        return second?.kind === 'ident' && CELL_REF_RE.test(second.value);
      }
      depth -= 1;
      return true;
    }

    depth -= 1;
    return false;
  };

  return parseComparison() && pos === tokens.length;
}
