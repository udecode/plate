import {
  DEFAULT_FORMULA_LIMITS,
  FORBIDDEN_FORMULA_IDENTS,
  HARD_FORMULA_LIMITS,
  type InlineFormulaErrorCode,
  type InlineFormulaLimits,
  type InlineFormulaValue,
  type PlanSupertagCellPatchInput,
  type PlanSupertagCellPatchResult,
  SUPERTAG_PROPS_RECORD_KEY,
  SUPERTAG_PROPS_RECORD_SET,
  type SupertagDocumentRecord,
  type SupertagPropertyPatch,
  type SupertagScalarValue,
  isForbiddenPropertyKey,
  isPlainObject,
  normalizePropertyKey,
  normalizeSupertagId,
  normalizeZero,
} from './supertags-01';
import { resolveEffectiveDocSchema } from './supertags-02';
import { isValueValidForField } from './supertags-03';

/** Evaluates plan supertag cell patch in the workspace supertags schema, migration, and query engine. */
export const planSupertagCellPatch = (
  input: PlanSupertagCellPatchInput
): PlanSupertagCellPatchResult => {
  const key = normalizePropertyKey(input.field);
  if (!key) {
    return {
      errorCode: 'forbidden-key',
      errorMessage: `Invalid or forbidden property key "${input.field}".`,
      ok: false,
    };
  }
  const effective = resolveEffectiveDocSchema(
    input.doc.supertags,
    input.registry
  );
  if (!effective.ok) {
    return {
      errorCode: 'schema-error',
      errorMessage:
        effective.diagnostics[0]?.message ?? 'Effective schema conflict.',
      ok: false,
    };
  }
  const fieldDef = effective.fields[key];
  if (
    !input.allowLockedOverride &&
    (input.doc.locked || effective.locked || fieldDef?.locked)
  ) {
    return {
      errorCode: 'field-locked',
      errorMessage: `Property "${key}" is locked by supertag schema.`,
      ok: false,
    };
  }
  if (fieldDef && input.nextValue !== null) {
    const check = isValueValidForField(input.nextValue, fieldDef);
    if (!check.ok) {
      return {
        errorCode: check.code ?? 'invalid-type',
        errorMessage: `Value for "${key}" failed ${check.code ?? 'type'} validation.`,
        ok: false,
      };
    }
  }
  const previousValue = Object.hasOwn(input.doc.properties, key)
    ? (input.doc.properties[key] ?? null)
    : (fieldDef?.defaultValue ?? null);

  const nextProps: Record<string, SupertagScalarValue> = {
    ...input.doc.properties,
    [key]: input.nextValue,
  };
  const nextDoc: SupertagDocumentRecord = {
    ...input.doc,
    properties: nextProps,
  };

  return {
    nextDoc,
    ok: true,
    patch: {
      docId: input.doc.docId,
      field: key,
      nextValue: input.nextValue,
      previousValue,
      storageTarget: 'record',
    },
  };
};

/** Evaluates apply supertag property patch to document in the workspace supertags schema, migration, and query engine. */
export const applySupertagPropertyPatchToDocument = (
  document: unknown,
  patch: SupertagPropertyPatch
): unknown => {
  if (!isPlainObject(document)) return document;
  const existingRecords = isPlainObject(document.records)
    ? document.records
    : {};
  const existingPropsSet = isPlainObject(
    existingRecords[SUPERTAG_PROPS_RECORD_SET]
  )
    ? existingRecords[SUPERTAG_PROPS_RECORD_SET]
    : {};
  const existingPropsRow = isPlainObject(
    existingPropsSet[SUPERTAG_PROPS_RECORD_KEY]
  )
    ? existingPropsSet[SUPERTAG_PROPS_RECORD_KEY]
    : {};

  return {
    ...document,
    records: {
      ...existingRecords,
      [SUPERTAG_PROPS_RECORD_SET]: {
        ...existingPropsSet,
        [SUPERTAG_PROPS_RECORD_KEY]: {
          ...existingPropsRow,
          [patch.field]: patch.nextValue,
        },
      },
    },
  };
};

// --- Bounded deterministic inline /= formula parser & evaluator ---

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

interface FormulaToken {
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

export const resolveFormulaLimits = (
  limits?: InlineFormulaLimits
): Required<InlineFormulaLimits> => ({
  maxAstDepth: Math.max(
    1,
    Math.min(
      limits?.maxAstDepth ?? DEFAULT_FORMULA_LIMITS.maxAstDepth,
      HARD_FORMULA_LIMITS.maxAstDepth
    )
  ),
  maxAstNodes: Math.max(
    1,
    Math.min(
      limits?.maxAstNodes ?? DEFAULT_FORMULA_LIMITS.maxAstNodes,
      HARD_FORMULA_LIMITS.maxAstNodes
    )
  ),
  maxExpressionLength: Math.max(
    1,
    Math.min(
      limits?.maxExpressionLength ?? DEFAULT_FORMULA_LIMITS.maxExpressionLength,
      HARD_FORMULA_LIMITS.maxExpressionLength
    )
  ),
  maxOutputBytes: Math.max(
    1,
    Math.min(
      limits?.maxOutputBytes ?? DEFAULT_FORMULA_LIMITS.maxOutputBytes,
      HARD_FORMULA_LIMITS.maxOutputBytes
    )
  ),
  maxSteps: Math.max(
    1,
    Math.min(
      limits?.maxSteps ?? DEFAULT_FORMULA_LIMITS.maxSteps,
      HARD_FORMULA_LIMITS.maxSteps
    )
  ),
});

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
    if (ch === '(') {
      tokens.push({ kind: 'lparen', value: '(' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', value: ')' });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', value: ',' });
      i += 1;
      continue;
    }
    if (ch === '.') {
      tokens.push({ kind: 'dot', value: '.' });
      i += 1;
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (
      two === '==' ||
      two === '!=' ||
      two === '<=' ||
      two === '>=' ||
      two === '&&' ||
      two === '||'
    ) {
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

const AGGREGATE_FUNCS = new Set(['avg', 'count', 'max', 'min', 'sum']);

const ALLOWED_FUNCS = new Set([
  'avg',
  'coalesce',
  'concat',
  'count',
  'if',
  'len',
  'lower',
  'max',
  'min',
  'round',
  'sum',
  'upper',
]);

export const parseFormulaAst = (
  tokens: readonly FormulaToken[],
  limits: Required<InlineFormulaLimits>
): FormulaAst => {
  let pos = 0;
  let nodes = 0;

  const peek = (): FormulaToken => tokens[pos] ?? { kind: 'eof', value: '' };
  const consume = (): FormulaToken => {
    const tok = peek();
    pos += 1;
    return tok;
  };
  const bumpNode = (): void => {
    nodes += 1;
    if (nodes > limits.maxAstNodes) {
      throw new FormulaLimitError(
        'limit-exceeded',
        'Formula AST node limit exceeded.'
      );
    }
  };
  const checkDepth = (depth: number): void => {
    if (depth > limits.maxAstDepth) {
      throw new FormulaLimitError(
        'limit-exceeded',
        'Formula AST depth limit exceeded.'
      );
    }
  };

  const parseOr = (depth: number): FormulaAst => {
    checkDepth(depth);
    let left = parseAnd(depth + 1);
    while (
      (peek().kind === 'op' && peek().value === '||') ||
      (peek().kind === 'ident' && peek().value.toLowerCase() === 'or')
    ) {
      consume();
      bumpNode();
      left = { kind: 'binary', left, op: 'or', right: parseAnd(depth + 1) };
    }
    return left;
  };

  const parseAnd = (depth: number): FormulaAst => {
    checkDepth(depth);
    let left = parseComparison(depth + 1);
    while (
      (peek().kind === 'op' && peek().value === '&&') ||
      (peek().kind === 'ident' && peek().value.toLowerCase() === 'and')
    ) {
      consume();
      bumpNode();
      left = {
        kind: 'binary',
        left,
        op: 'and',
        right: parseComparison(depth + 1),
      };
    }
    return left;
  };

  const parseComparison = (depth: number): FormulaAst => {
    checkDepth(depth);
    let left = parseAdditive(depth + 1);
    while (
      peek().kind === 'op' &&
      ['!=', '<', '<=', '=', '==', '>', '>='].includes(peek().value)
    ) {
      const op = consume().value;
      bumpNode();
      left = {
        kind: 'binary',
        left,
        op: op === '=' ? '==' : op,
        right: parseAdditive(depth + 1),
      };
    }
    return left;
  };

  const parseAdditive = (depth: number): FormulaAst => {
    checkDepth(depth);
    let left = parseMultiplicative(depth + 1);
    while (
      peek().kind === 'op' &&
      (peek().value === '+' || peek().value === '-')
    ) {
      const op = consume().value;
      bumpNode();
      left = {
        kind: 'binary',
        left,
        op,
        right: parseMultiplicative(depth + 1),
      };
    }
    return left;
  };

  const parseMultiplicative = (depth: number): FormulaAst => {
    checkDepth(depth);
    let left = parseUnary(depth + 1);
    while (
      peek().kind === 'op' &&
      (peek().value === '*' || peek().value === '/')
    ) {
      const op = consume().value;
      bumpNode();
      left = { kind: 'binary', left, op, right: parseUnary(depth + 1) };
    }
    return left;
  };

  const parseUnary = (depth: number): FormulaAst => {
    checkDepth(depth);
    if (
      (peek().kind === 'op' &&
        (peek().value === '-' || peek().value === '!')) ||
      (peek().kind === 'ident' && peek().value.toLowerCase() === 'not')
    ) {
      const rawOp = consume().value;
      const op = rawOp.toLowerCase() === 'not' ? '!' : rawOp;
      bumpNode();
      return { kind: 'unary', op, operand: parseUnary(depth + 1) };
    }
    return parsePrimary(depth + 1);
  };

  const parsePrimary = (depth: number): FormulaAst => {
    checkDepth(depth);
    const tok = peek();
    if (tok.kind === 'number') {
      consume();
      bumpNode();
      const num = Number(tok.value);
      if (!Number.isFinite(num)) {
        throw new FormulaLimitError('type-error', 'Non-finite number literal.');
      }
      return { kind: 'literal', value: normalizeZero(num) };
    }
    if (tok.kind === 'string') {
      consume();
      bumpNode();
      return { kind: 'literal', value: tok.value };
    }
    if (tok.kind === 'lparen') {
      consume();
      const inner = parseOr(depth + 1);
      if (peek().kind !== 'rparen') {
        throw new FormulaLimitError('invalid-syntax', 'Expected closing ")".');
      }
      consume();
      return inner;
    }
    if (tok.kind === 'ident') {
      const name = consume().value;
      if (FORBIDDEN_FORMULA_IDENTS.has(name) || isForbiddenPropertyKey(name)) {
        throw new FormulaLimitError(
          'forbidden-ident',
          `Forbidden identifier "${name}".`
        );
      }
      const lower = name.toLowerCase();
      if (lower === 'true') {
        bumpNode();
        return { kind: 'literal', value: true };
      }
      if (lower === 'false') {
        bumpNode();
        return { kind: 'literal', value: false };
      }
      if (lower === 'null') {
        bumpNode();
        return { kind: 'literal', value: null };
      }
      if (peek().kind === 'dot') {
        consume();
        const fieldTok = consume();
        if (fieldTok.kind !== 'ident') {
          throw new FormulaLimitError(
            'invalid-syntax',
            'Expected property name after ".".'
          );
        }
        if (
          FORBIDDEN_FORMULA_IDENTS.has(fieldTok.value) ||
          isForbiddenPropertyKey(fieldTok.value)
        ) {
          throw new FormulaLimitError(
            'forbidden-ident',
            `Forbidden property identifier "${fieldTok.value}".`
          );
        }
        bumpNode();
        return { field: fieldTok.value, kind: 'prop', object: name };
      }
      if (peek().kind === 'lparen') {
        if (!ALLOWED_FUNCS.has(lower)) {
          throw new FormulaLimitError(
            'forbidden-ident',
            `Unsupported formula function "${name}".`
          );
        }
        consume();
        if (AGGREGATE_FUNCS.has(lower) && peek().kind === 'tag') {
          const tagTok = consume();
          const tag = normalizeSupertagId(tagTok.value);
          if (!tag) {
            throw new FormulaLimitError(
              'invalid-syntax',
              `Invalid tag "#${tagTok.value}".`
            );
          }
          let field: string | undefined;
          if (peek().kind === 'dot') {
            consume();
            const fTok = consume();
            if (fTok.kind !== 'ident') {
              throw new FormulaLimitError(
                'invalid-syntax',
                'Expected field after #tag.'
              );
            }
            if (
              FORBIDDEN_FORMULA_IDENTS.has(fTok.value) ||
              isForbiddenPropertyKey(fTok.value)
            ) {
              throw new FormulaLimitError(
                'forbidden-ident',
                `Forbidden aggregate field "${fTok.value}".`
              );
            }
            field = fTok.value;
          }
          let where: FormulaAst | undefined;
          if (
            peek().kind === 'ident' &&
            peek().value.toLowerCase() === 'where'
          ) {
            consume();
            where = parseOr(depth + 1);
          }
          if (peek().kind !== 'rparen') {
            throw new FormulaLimitError(
              'invalid-syntax',
              'Expected ")" after aggregate expression.'
            );
          }
          consume();
          bumpNode();
          return {
            aggregate: lower as 'avg' | 'count' | 'max' | 'min' | 'sum',
            ...(field ? { field } : {}),
            kind: 'aggregate',
            tag,
            ...(where ? { where } : {}),
          };
        }

        const args: FormulaAst[] = [];
        if (peek().kind !== 'rparen') {
          args.push(parseOr(depth + 1));
          while (peek().kind === 'comma') {
            consume();
            args.push(parseOr(depth + 1));
          }
        }
        if (peek().kind !== 'rparen') {
          throw new FormulaLimitError(
            'invalid-syntax',
            'Expected ")" after arguments.'
          );
        }
        consume();
        bumpNode();
        return { args, callee: lower, kind: 'call' };
      }

      // Bare identifier refers to current row/doc property inside `where` or `this`
      bumpNode();
      return { field: name, kind: 'prop', object: 'row' };
    }

    throw new FormulaLimitError(
      'invalid-syntax',
      `Unexpected token "${tok.value || tok.kind}".`
    );
  };

  const ast = parseOr(1);
  if (peek().kind !== 'eof') {
    throw new FormulaLimitError(
      'invalid-syntax',
      `Unexpected trailing token "${peek().value}".`
    );
  }
  return ast;
};

export const formatFormulaValue = (value: InlineFormulaValue): string => {
  if (value === null) return '';
  if (typeof value === 'number') return String(normalizeZero(value));
  return String(value);
};
