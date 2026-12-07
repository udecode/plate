import {
  formatScaledDecimal,
  parseDecimalToScaled,
} from '../records/records-01';
import {
  BLOCKED_OBJECT_KEYS,
  CELL_REF_RE,
  nullProto,
  resolveTableIoLimits,
  SAFE_EXCEL_FUNCTIONS,
  type SafeXmlHandlers,
  type SafeXmlScanResult,
  type TableIoLimits,
} from './tableio-01';
import {
  decodeXmlEntities,
  getLocalXmlName,
  stripIllegalXmlChars,
} from './tableio-02';

/** Runs scan safe xml from `xml`, `handlers`, `limitsInput` within the edge-safe engine. */
export function scanSafeXml(
  xml: string,
  handlers: SafeXmlHandlers,
  limitsInput?: TableIoLimits
): SafeXmlScanResult {
  const limits = resolveTableIoLimits(limitsInput);
  if (xml.includes('\0')) {
    return {
      code: 'tableio-invalid-xml',
      message: 'XML contains NUL byte.',
      ok: false,
    };
  }
  if (/<!(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST)\b/i.test(xml)) {
    return {
      code: 'tableio-xml-xxe-blocked',
      message: 'XML DTD/ENTITY declarations are forbidden.',
      ok: false,
    };
  }

  const stack: string[] = [];
  let nodeCount = 0;
  let pos = 0;
  const len = xml.length;

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) {
      const tail = xml.slice(pos);
      if (tail.length > 0 && stack.length > 0) {
        const decoded = decodeXmlEntities(tail);
        if (decoded === null) {
          return {
            code: 'tableio-invalid-xml',
            message: 'Invalid XML entity reference.',
            ok: false,
          };
        }
        handlers.onText?.(decoded);
      }
      break;
    }

    if (lt > pos && stack.length > 0) {
      const rawText = xml.slice(pos, lt);
      const decoded = decodeXmlEntities(rawText);
      if (decoded === null) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Invalid XML entity reference.',
          ok: false,
        };
      }
      handlers.onText?.(decoded);
    }

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Unterminated XML comment.',
          ok: false,
        };
      }
      pos = end + 3;
      continue;
    }

    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Unterminated XML CDATA section.',
          ok: false,
        };
      }
      if (stack.length > 0) {
        handlers.onText?.(xml.slice(lt + 9, end));
      }
      pos = end + 3;
      continue;
    }

    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Unterminated XML processing instruction.',
          ok: false,
        };
      }
      const piBody = xml.slice(lt + 2, end).trimStart();
      if (!/^xml(?:\s|$)/i.test(piBody)) {
        return {
          code: 'tableio-xml-xxe-blocked',
          message: 'Non-xml processing instruction rejected.',
          ok: false,
        };
      }
      pos = end + 2;
      continue;
    }

    if (xml.startsWith('<!', lt)) {
      return {
        code: 'tableio-xml-xxe-blocked',
        message: 'XML declaration block rejected.',
        ok: false,
      };
    }

    // Closing tag.
    if (xml[lt + 1] === '/') {
      const gt = xml.indexOf('>', lt + 2);
      if (gt === -1) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Unterminated closing XML tag.',
          ok: false,
        };
      }
      const rawClose = xml.slice(lt + 2, gt).trim();
      const localClose = getLocalXmlName(rawClose);
      const expected = stack.pop();
      if (!expected || expected !== localClose) {
        return {
          code: 'tableio-invalid-xml',
          message: `Mismatched XML closing tag: </${localClose}>.`,
          ok: false,
        };
      }
      handlers.onCloseTag?.(localClose);
      pos = gt + 1;
      continue;
    }

    // Opening or self-closing tag.
    let cursor = lt + 1;
    while (cursor < len && !/[\s/>]/.test(xml[cursor])) {
      cursor += 1;
    }
    const rawTagName = xml.slice(lt + 1, cursor);
    if (!rawTagName) {
      return {
        code: 'tableio-invalid-xml',
        message: 'Empty XML tag name.',
        ok: false,
      };
    }
    const localName = getLocalXmlName(rawTagName);
    const attrs = nullProto<string>();
    let selfClosing = false;

    while (cursor < len) {
      while (cursor < len && /\s/.test(xml[cursor])) cursor += 1;
      if (cursor >= len) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Unterminated XML opening tag.',
          ok: false,
        };
      }
      if (xml[cursor] === '>') {
        cursor += 1;
        break;
      }
      if (xml[cursor] === '/' && xml[cursor + 1] === '>') {
        selfClosing = true;
        cursor += 2;
        break;
      }
      const attrStart = cursor;
      while (cursor < len && !/[\s=/>]/.test(xml[cursor])) cursor += 1;
      const rawAttrName = xml.slice(attrStart, cursor);
      if (!rawAttrName) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Malformed XML attribute.',
          ok: false,
        };
      }
      while (cursor < len && /\s/.test(xml[cursor])) cursor += 1;
      if (xml[cursor] !== '=') {
        return {
          code: 'tableio-invalid-xml',
          message: 'Missing = in XML attribute.',
          ok: false,
        };
      }
      cursor += 1;
      while (cursor < len && /\s/.test(xml[cursor])) cursor += 1;
      const quote = xml[cursor];
      if (quote !== '"' && quote !== "'") {
        return {
          code: 'tableio-invalid-xml',
          message: 'Unquoted XML attribute value.',
          ok: false,
        };
      }
      cursor += 1;
      const valEnd = xml.indexOf(quote, cursor);
      if (valEnd === -1) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Unterminated XML attribute value.',
          ok: false,
        };
      }
      const decodedVal = decodeXmlEntities(xml.slice(cursor, valEnd));
      if (decodedVal === null) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Invalid entity in XML attribute.',
          ok: false,
        };
      }
      const attrLocal = getLocalXmlName(rawAttrName);
      if (!BLOCKED_OBJECT_KEYS.has(attrLocal)) {
        attrs[attrLocal] = decodedVal;
      }
      if (rawAttrName !== attrLocal && !BLOCKED_OBJECT_KEYS.has(rawAttrName)) {
        attrs[rawAttrName] = decodedVal;
      }
      cursor = valEnd + 1;
    }

    nodeCount += 1;
    if (nodeCount > limits.maxXmlNodes) {
      return {
        code: 'tableio-invalid-xml',
        message: `XML node count exceeds maxXmlNodes (${String(limits.maxXmlNodes)}).`,
        ok: false,
      };
    }

    if (!selfClosing) {
      stack.push(localName);
      if (stack.length > limits.maxXmlDepth) {
        return {
          code: 'tableio-invalid-xml',
          message: `XML depth exceeds maxXmlDepth (${String(limits.maxXmlDepth)}).`,
          ok: false,
        };
      }
    }

    handlers.onOpenTag?.(localName, attrs, selfClosing);
    if (selfClosing) {
      handlers.onCloseTag?.(localName);
    }
    pos = cursor;
  }

  if (stack.length > 0) {
    return {
      code: 'tableio-invalid-xml',
      message: `Unclosed XML element: <${stack.at(-1) ?? ''}>.`,
      ok: false,
    };
  }

  return { nodeCount, ok: true };
}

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

// Column-to-property inference & exact decimal/date parsing

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;

export const ISO_DATE_STRICT_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

const LEADING_ZERO_ID_RE = /^0\d+$/;

export function parseFormattedNumberString(
  raw: string,
  decimalComma = false
): {
  currencySymbol?: '$' | '€' | '£';
  isInteger: boolean;
  isPercent: boolean;
  scaled: bigint;
  value: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (LEADING_ZERO_ID_RE.test(trimmed)) return null;

  let s = trimmed;
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')') && s.length >= 3) {
    negative = true;
    s = s.slice(1, -1).trim();
  }

  let currencySymbol: '$' | '€' | '£' | undefined;
  let isPercent = false;

  if (s.startsWith('-$') || s.startsWith('-€') || s.startsWith('-£')) {
    negative = !negative;
    currencySymbol = s[1] as '$' | '€' | '£';
    s = s.slice(2).trim();
  } else if (s.startsWith('$') || s.startsWith('€') || s.startsWith('£')) {
    currencySymbol = s[0] as '$' | '€' | '£';
    s = s.slice(1).trim();
  } else if (s.endsWith('%')) {
    isPercent = true;
    s = s.slice(0, -1).trim();
  }

  if (s.startsWith('+')) {
    s = s.slice(1).trim();
  } else if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1).trim();
  }

  if (!s) return null;

  // Reject bare digit strings > 15 digits (credit cards, tracking IDs) when unformatted.
  const digitsOnly = s.replaceAll(/[.,\s_]/g, '');
  if (!/^\d+$/.test(digitsOnly)) return null;
  if (
    !currencySymbol &&
    !isPercent &&
    !s.includes('.') &&
    !s.includes(',') &&
    digitsOnly.length > 15
  ) {
    return null;
  }

  let normalized = s.replaceAll(/\s/g, '');
  if (decimalComma) {
    if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(normalized)) {
      normalized = normalized.replaceAll('.', '').replace(',', '.');
    } else if (/^\d+,\d+$/.test(normalized)) {
      normalized = normalized.replace(',', '.');
    } else if (normalized.includes(',')) {
      return null;
    }
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(normalized)) {
    normalized = normalized.replaceAll(',', '');
  } else if (normalized.includes(',')) {
    return null;
  }

  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const signed = negative ? `-${normalized}` : normalized;
  const scaled = parseDecimalToScaled(signed);
  if (scaled === null) return null;

  const isInteger = !normalized.includes('.');
  return {
    currencySymbol,
    isInteger,
    isPercent,
    scaled,
    value: formatScaledDecimal(scaled),
  };
}

export function parseBooleanString(raw: string): boolean | null {
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === 'yes' || lower === 'checked') return true;
  if (lower === 'false' || lower === 'no' || lower === 'unchecked') {
    return false;
  }
  return null;
}
