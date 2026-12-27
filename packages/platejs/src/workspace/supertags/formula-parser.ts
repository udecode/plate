import {
  FORBIDDEN_FORMULA_IDENTS,
  type FormulaAst,
  FormulaLimitError,
  type FormulaToken,
  type InlineFormulaLimits,
} from './formula-lex';
import {
  isForbiddenPropertyKey,
  normalizeSupertagId,
  normalizeZero,
} from './schema-types';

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

const assertAllowedIdent = (name: string, label: string): void => {
  if (FORBIDDEN_FORMULA_IDENTS.has(name) || isForbiddenPropertyKey(name)) {
    throw new FormulaLimitError('forbidden-ident', `${label} "${name}".`);
  }
};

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
      assertAllowedIdent(name, 'Forbidden identifier');
      const lower = name.toLowerCase();
      if (lower === 'true' || lower === 'false' || lower === 'null') {
        bumpNode();
        return {
          kind: 'literal',
          value: lower === 'true' ? true : lower === 'false' ? false : null,
        };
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
        assertAllowedIdent(fieldTok.value, 'Forbidden property identifier');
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
            assertAllowedIdent(fTok.value, 'Forbidden aggregate field');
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
