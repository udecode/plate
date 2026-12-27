import { normalizeZero } from './schema-types';

/** Interface defining inline formula limits in the workspace supertags schema, migration, and query engine. */
export interface InlineFormulaLimits {
  readonly maxAstDepth?: number;
  readonly maxAstNodes?: number;
  readonly maxExpressionLength?: number;
  readonly maxOutputBytes?: number;
  readonly maxSteps?: number;
}

/** Union of 4 inline formula value shapes in the workspace supertags schema, migration, and query engine. */
export type InlineFormulaValue = boolean | number | string | null;

/** Allowed inline formula error code values ('cycle' | 'denied-field' | 'div-zero' | 'forbidden-ident' | 'invalid-syntax' (7 variants)) in the workspace supertags schema, migration, and query engine. */
export type InlineFormulaErrorCode =
  | 'cycle'
  | 'denied-field'
  | 'div-zero'
  | 'forbidden-ident'
  | 'invalid-syntax'
  | 'limit-exceeded'
  | 'type-error';

export const FORBIDDEN_FORMULA_IDENTS = new Set<string>([
  'Function',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  '__proto__',
  'constructor',
  'document',
  'eval',
  'fetch',
  'global',
  'globalThis',
  'import',
  'process',
  'prototype',
  'require',
  'self',
  'window',
]);

const DEFAULT_FORMULA_LIMITS: Required<InlineFormulaLimits> = {
  maxAstDepth: 16,
  maxAstNodes: 128,
  maxExpressionLength: 512,
  maxOutputBytes: 4096,
  maxSteps: 2000,
};

const HARD_FORMULA_LIMITS: Required<InlineFormulaLimits> = {
  maxAstDepth: 24,
  maxAstNodes: 256,
  maxExpressionLength: 1024,
  maxOutputBytes: 8192,
  maxSteps: 5000,
};

type FormulaTokenKind =
  | 'comma'
  | 'dot'
  | 'eof'
  | 'ident'
  | 'lparen'
  | 'number'
  | 'op'
  | 'rparen'
  | 'string'
  | 'tag';

export interface FormulaToken {
  readonly kind: FormulaTokenKind;
  readonly value: string;
}

export type FormulaAst =
  | Readonly<{
      kind: 'binary';
      left: FormulaAst;
      op: string;
      right: FormulaAst;
    }>
  | Readonly<{ args: readonly FormulaAst[]; callee: string; kind: 'call' }>
  | Readonly<{ kind: 'literal'; value: InlineFormulaValue }>
  | Readonly<{ field: string; kind: 'prop'; object: string }>
  | Readonly<{
      aggregate: 'avg' | 'count' | 'max' | 'min' | 'sum';
      field?: string;
      kind: 'aggregate';
      tag: string;
      where?: FormulaAst;
    }>
  | Readonly<{ kind: 'unary'; op: string; operand: FormulaAst }>;

export class FormulaLimitError extends Error {
  readonly code: InlineFormulaErrorCode;
  constructor(code: InlineFormulaErrorCode, message: string) {
    super(message);
    this.name = 'FormulaLimitError';
    this.code = code;
  }
}

const clampLimit = (
  value: number | undefined,
  fallback: number,
  hardMax: number
): number => Math.max(1, Math.min(value ?? fallback, hardMax));

export const resolveFormulaLimits = (
  limits?: InlineFormulaLimits
): Required<InlineFormulaLimits> => ({
  maxAstDepth: clampLimit(
    limits?.maxAstDepth,
    DEFAULT_FORMULA_LIMITS.maxAstDepth,
    HARD_FORMULA_LIMITS.maxAstDepth
  ),
  maxAstNodes: clampLimit(
    limits?.maxAstNodes,
    DEFAULT_FORMULA_LIMITS.maxAstNodes,
    HARD_FORMULA_LIMITS.maxAstNodes
  ),
  maxExpressionLength: clampLimit(
    limits?.maxExpressionLength,
    DEFAULT_FORMULA_LIMITS.maxExpressionLength,
    HARD_FORMULA_LIMITS.maxExpressionLength
  ),
  maxOutputBytes: clampLimit(
    limits?.maxOutputBytes,
    DEFAULT_FORMULA_LIMITS.maxOutputBytes,
    HARD_FORMULA_LIMITS.maxOutputBytes
  ),
  maxSteps: clampLimit(
    limits?.maxSteps,
    DEFAULT_FORMULA_LIMITS.maxSteps,
    HARD_FORMULA_LIMITS.maxSteps
  ),
});

const SINGLE_CHAR_TOKENS: Readonly<Record<string, FormulaTokenKind>> = {
  '(': 'lparen',
  ')': 'rparen',
  ',': 'comma',
  '.': 'dot',
};

const TWO_CHAR_OPS = new Set(['!=', '&&', '<=', '==', '>=', '||']);

export const tokenizeFormula = (
  expr: string,
  limits: Required<InlineFormulaLimits>
): FormulaToken[] => {
  const tokens: FormulaToken[] = [];
  let i = 0;
  const maxTokens = limits.maxAstNodes * 4;

  while (i < expr.length) {
    if (tokens.length > maxTokens) {
      throw new FormulaLimitError(
        'limit-exceeded',
        'Formula token limit exceeded.'
      );
    }
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    const singleKind = SINGLE_CHAR_TOKENS[ch];
    if (singleKind) {
      tokens.push({ kind: singleKind, value: ch });
      i += 1;
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(two)) {
      tokens.push({ kind: 'op', value: two });
      i += 2;
      continue;
    }
    if ('+-*/=<>!'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch });
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let str = '';
      let closed = false;
      while (j < expr.length) {
        const c = expr[j];
        if (c === '\\' && j + 1 < expr.length) {
          const next = expr[j + 1];
          str += next === 'n' ? '\n' : next;
          j += 2;
          continue;
        }
        if (c === quote) {
          closed = true;
          j += 1;
          break;
        }
        str += c;
        j += 1;
      }
      if (!closed) {
        throw new FormulaLimitError(
          'invalid-syntax',
          'Unterminated string literal.'
        );
      }
      tokens.push({ kind: 'string', value: str });
      i = j;
      continue;
    }
    if (ch === '#') {
      let j = i + 1;
      while (j < expr.length && /[A-Za-z0-9_-]/.test(expr[j])) j += 1;
      const tag = expr.slice(i + 1, j);
      if (!tag) {
        throw new FormulaLimitError('invalid-syntax', 'Empty #supertag token.');
      }
      tokens.push({ kind: 'tag', value: tag });
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i;
      let dotSeen = false;
      while (j < expr.length) {
        const c = expr[j];
        if (/[0-9]/.test(c)) {
          j += 1;
          continue;
        }
        if (
          c === '.' &&
          !dotSeen &&
          j + 1 < expr.length &&
          /[0-9]/.test(expr[j + 1])
        ) {
          dotSeen = true;
          j += 1;
          continue;
        }
        break;
      }
      tokens.push({ kind: 'number', value: expr.slice(i, j) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < expr.length && /[A-Za-z0-9_-]/.test(expr[j])) j += 1;
      tokens.push({ kind: 'ident', value: expr.slice(i, j) });
      i = j;
      continue;
    }
    throw new FormulaLimitError(
      'invalid-syntax',
      `Unexpected character "${ch}".`
    );
  }

  tokens.push({ kind: 'eof', value: '' });
  return tokens;
};

export const formatFormulaValue = (value: InlineFormulaValue): string => {
  if (value === null) return '';
  if (typeof value === 'number') return String(normalizeZero(value));
  return String(value);
};
