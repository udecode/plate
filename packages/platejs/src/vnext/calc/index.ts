export interface CalcResult {
  readonly error?: string;
  readonly value: number | null;
}

/**
 * Deterministic, eval-free spreadsheet/formula evaluator for tables & database fields.
 */
export function evaluateFormula(
  formula: string,
  lookup: (ref: string) => number
): CalcResult {
  const trimmed = formula.trim();
  const expr = trimmed.startsWith('=') ? trimmed.slice(1).trim() : trimmed;
  const fnMatch = /^([A-Z]+)\(([^)]*)\)$/i.exec(expr);
  if (fnMatch) {
    const fn = fnMatch[1].toUpperCase();
    const args = fnMatch[2]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((token) => {
        const num = Number(token);
        return Number.isFinite(num) ? num : lookup(token);
      });
    if (args.length === 0) return { value: 0 };
    if (fn === 'SUM') {
      return { value: args.reduce((a, b) => a + b, 0) };
    }
    if (fn === 'AVG' || fn === 'AVERAGE') {
      return { value: args.reduce((a, b) => a + b, 0) / args.length };
    }
    if (fn === 'MIN') {
      return { value: Math.min(...args) };
    }
    if (fn === 'MAX') {
      return { value: Math.max(...args) };
    }
    if (fn === 'COUNT') {
      return { value: args.length };
    }
    return { error: `Unknown function "${fn}"`, value: null };
  }

  // Simple binary arithmetic: A1 + B1, 10 * 2, etc.
  const binMatch = /^([A-Za-z0-9_.]+)\s*([+\-*/])\s*([A-Za-z0-9_.]+)$/.exec(
    expr
  );
  if (binMatch) {
    const parseAtom = (tok: string): number => {
      const n = Number(tok);
      return Number.isFinite(n) ? n : lookup(tok);
    };
    const left = parseAtom(binMatch[1]);
    const right = parseAtom(binMatch[3]);
    const op = binMatch[2];
    if (op === '+') return { value: left + right };
    if (op === '-') return { value: left - right };
    if (op === '*') return { value: left * right };
    if (op === '/') {
      return right === 0
        ? { error: 'Division by zero', value: null }
        : { value: left / right };
    }
  }

  const scalar = Number(expr);
  if (Number.isFinite(scalar)) return { value: scalar };
  return { error: `Unsupported expression "${formula}"`, value: null };
}
