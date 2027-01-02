/** Evaluation result of a formula expression with a value or error message. */
export interface CalcResult {
  readonly error?: string;
  readonly value: number | null;
}

const KNOWN_FUNCTIONS = new Set([
  'AVG',
  'AVERAGE',
  'COUNT',
  'MAX',
  'MIN',
  'SUM',
]);
const MAX_CALC_DEPTH = 32;
let activeEvalDepth = 0;

function parseAndEvalExpression(
  input: string,
  lookup: (ref: string) => number
): CalcResult {
  let pos = 0;
  const n = input.length;

  const skipWs = () => {
    while (pos < n && /\s/.test(input[pos])) pos += 1;
  };

  const parseAdditive = (): CalcResult => {
    let left = parseMultiplicative();
    if (left.error !== undefined || left.value === null) return left;
    while (true) {
      skipWs();
      const ch = input[pos];
      if (ch !== '+' && ch !== '-') break;
      pos += 1;
      const right = parseMultiplicative();
      if (right.error !== undefined || right.value === null) return right;
      const lv = left.value;
      if (lv === null) return left;
      left = { value: ch === '+' ? lv + right.value : lv - right.value };
    }
    return left;
  };

  const parseMultiplicative = (): CalcResult => {
    let left = parseUnary();
    if (left.error !== undefined || left.value === null) return left;
    while (true) {
      skipWs();
      const ch = input[pos];
      if (ch !== '*' && ch !== '/') break;
      pos += 1;
      const right = parseUnary();
      if (right.error !== undefined || right.value === null) return right;
      if (ch === '/' && right.value === 0) {
        return { error: 'Division by zero', value: null };
      }
      const lv = left.value;
      if (lv === null) return left;
      left = { value: ch === '*' ? lv * right.value : lv / right.value };
    }
    return left;
  };

  const parseUnary = (): CalcResult => {
    skipWs();
    if (input[pos] === '+') {
      pos += 1;
      return parseUnary();
    }
    if (input[pos] === '-') {
      pos += 1;
      const inner = parseUnary();
      if (inner.error !== undefined || inner.value === null) return inner;
      return { value: -inner.value };
    }
    return parsePrimary();
  };

  const parsePrimary = (): CalcResult => {
    skipWs();
    if (pos >= n) return { error: 'Unexpected end of expression', value: null };
    if (input[pos] === '(') {
      pos += 1;
      const inner = parseAdditive();
      skipWs();
      if (input[pos] !== ')') {
        return { error: 'Unclosed parenthesis', value: null };
      }
      pos += 1;
      return inner;
    }

    // Number literal
    const numMatch = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i.exec(
      input.slice(pos)
    );
    if (numMatch) {
      pos += numMatch[0].length;
      const val = Number(numMatch[0]);
      return Number.isFinite(val)
        ? { value: val }
        : { error: `Invalid number "${numMatch[0]}"`, value: null };
    }

    // Identifier: function call or cell reference
    const idMatch = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(input.slice(pos));
    if (idMatch) {
      const ident = idMatch[0];
      pos += ident.length;
      skipWs();
      if (input[pos] === '(') {
        const fn = ident.toUpperCase();
        if (!KNOWN_FUNCTIONS.has(fn)) {
          return { error: `Unknown function "${fn}"`, value: null };
        }
        pos += 1;
        const args: number[] = [];
        skipWs();
        if (input[pos] !== ')') {
          while (true) {
            const argRes = parseAdditive();
            if (argRes.error !== undefined || argRes.value === null) {
              return argRes;
            }
            args.push(argRes.value);
            skipWs();
            if (input[pos] === ',') {
              pos += 1;
              continue;
            }
            break;
          }
        }
        if (input[pos] !== ')') {
          return { error: `Unclosed call to "${fn}"`, value: null };
        }
        pos += 1;
        if (fn === 'COUNT') return { value: args.length };
        if (fn === 'SUM') {
          let sum = 0;
          for (const a of args) sum += a;
          return { value: sum };
        }
        if (args.length === 0) {
          return {
            error: `${fn}() requires at least one argument`,
            value: null,
          };
        }
        if (fn === 'AVG' || fn === 'AVERAGE') {
          let sum = 0;
          for (const a of args) sum += a;
          return { value: sum / args.length };
        }
        if (fn === 'MIN') {
          let best = args[0];
          for (let i = 1; i < args.length; i += 1) {
            if (args[i] < best) best = args[i];
          }
          return { value: best };
        }
        let best = args[0];
        for (let i = 1; i < args.length; i += 1) {
          if (args[i] > best) best = args[i];
        }
        return { value: best };
      }

      const resolved = lookup(ident);
      if (!Number.isFinite(resolved)) {
        return { error: `Invalid reference "${ident}"`, value: null };
      }
      return { value: resolved };
    }

    return { error: `Unexpected token at "${input.slice(pos)}"`, value: null };
  };

  const res = parseAdditive();
  skipWs();
  if (res.error === undefined && pos < n) {
    return {
      error: `Unexpected trailing input "${input.slice(pos)}"`,
      value: null,
    };
  }
  return res;
}

/**
 * Deterministic, eval-free spreadsheet/formula evaluator for tables & database fields.
 */
export function evaluateFormula(
  formula: string,
  lookup: (ref: string) => number
): CalcResult {
  if (activeEvalDepth >= MAX_CALC_DEPTH) {
    return { error: 'Circular formula reference detected', value: null };
  }
  const trimmed = formula.trim();
  const expr = trimmed.startsWith('=') ? trimmed.slice(1).trim() : trimmed;
  if (expr.length === 0) {
    return { error: 'Empty formula', value: null };
  }
  activeEvalDepth += 1;
  try {
    return parseAndEvalExpression(expr, lookup);
  } finally {
    activeEvalDepth -= 1;
  }
}
