import { utf8ByteLength } from '../values';
import type { SupertagDocumentRecord } from './document';
import {
  type FormulaAst,
  FormulaLimitError,
  type InlineFormulaErrorCode,
  type InlineFormulaLimits,
  type InlineFormulaValue,
  formatFormulaValue,
  resolveFormulaLimits,
  tokenizeFormula,
} from './formula-lex';
import { parseFormulaAst } from './formula-parser';
import { expandSupertagDescendants, resolveEffectiveDocSchema } from './schema';
import {
  type SupertagSchemaRegistry,
  isScalarList,
  normalizeSupertagId,
  normalizeZero,
} from './schema-types';

export type {
  InlineFormulaErrorCode,
  InlineFormulaLimits,
  InlineFormulaValue,
} from './formula-lex';

/** Interface defining inline formula eval result in the workspace supertags schema, migration, and query engine. */
export interface InlineFormulaEvalResult {
  readonly errorCode?: InlineFormulaErrorCode;
  readonly errorMessage?: string;
  readonly formatted: string;
  readonly ok: boolean;
  readonly stepsUsed: number;
  readonly value: InlineFormulaValue;
}

/** Interface defining inline formula context in the workspace supertags schema, migration, and query engine. */
export interface InlineFormulaContext {
  readonly currentDoc?: SupertagDocumentRecord;
  readonly docs?: readonly SupertagDocumentRecord[];
  readonly registry?: SupertagSchemaRegistry;
  readonly visited?: ReadonlySet<string>;
}

const compareOrdered = (
  op: '<' | '<=' | '>' | '>=',
  left: InlineFormulaValue,
  right: InlineFormulaValue
): boolean => {
  if (
    !(
      (typeof left === 'number' && typeof right === 'number') ||
      (typeof left === 'string' && typeof right === 'string')
    )
  ) {
    return false;
  }
  if (op === '<') return left < right;
  if (op === '<=') return left <= right;
  if (op === '>') return left > right;
  return left >= right;
};

const reduceNumericAggregate = (
  op: 'avg' | 'max' | 'min' | 'sum',
  nums: readonly number[],
  overflowMessage: string
): InlineFormulaValue => {
  if (nums.length === 0) return op === 'sum' ? 0 : null;
  if (op === 'min') return normalizeZero(Math.min(...nums));
  if (op === 'max') return normalizeZero(Math.max(...nums));
  let sum = 0;
  for (const n of nums) {
    sum += n;
    if (!Number.isFinite(sum)) {
      throw new FormulaLimitError('type-error', overflowMessage);
    }
  }
  return normalizeZero(op === 'avg' ? sum / nums.length : sum);
};

const failFormula = (
  errorCode: InlineFormulaErrorCode,
  errorMessage: string,
  stepsUsed = 0
): InlineFormulaEvalResult => ({
  errorCode,
  errorMessage,
  formatted: '',
  ok: false,
  stepsUsed,
  value: null,
});

/** Evaluates evaluate inline formula in the workspace supertags schema, migration, and query engine. */
export const evaluateInlineFormula = (
  expression: string,
  context: InlineFormulaContext,
  limitsInput?: InlineFormulaLimits
): InlineFormulaEvalResult => {
  const limits = resolveFormulaLimits(limitsInput);
  const raw = typeof expression === 'string' ? expression.trim() : '';
  const stripped = raw.startsWith('=') ? raw.slice(1).trim() : raw;

  if (stripped.length === 0) {
    return failFormula('invalid-syntax', 'Formula expression is empty.');
  }
  if (stripped.length > limits.maxExpressionLength) {
    return failFormula(
      'limit-exceeded',
      `Formula length exceeds ${limits.maxExpressionLength} characters.`
    );
  }

  const cycleKey = context.currentDoc
    ? `${context.currentDoc.docId}:${stripped}`
    : stripped;
  if (context.visited?.has(cycleKey)) {
    return failFormula('cycle', 'Formula evaluation cycle detected.');
  }

  let stepsUsed = 0;
  const chargeStep = (amount = 1): void => {
    stepsUsed += amount;
    if (stepsUsed > limits.maxSteps) {
      throw new FormulaLimitError(
        'limit-exceeded',
        'Formula step budget exceeded.'
      );
    }
  };

  const readDocProp = (
    doc: SupertagDocumentRecord | undefined,
    field: string
  ): InlineFormulaValue => {
    if (!doc) return null;
    if (field === 'title') return doc.title;
    if (field === 'docId') return doc.docId;
    if (Object.hasOwn(doc.properties, field)) {
      const val = doc.properties[field];
      if (isScalarList(val)) return val.join(', ');
      return val ?? null;
    }
    if (context.registry) {
      const effective = resolveEffectiveDocSchema(
        doc.supertags,
        context.registry
      );
      const def = effective.fields[field];
      if (def && def.defaultValue !== undefined) {
        return isScalarList(def.defaultValue)
          ? def.defaultValue.join(', ')
          : def.defaultValue;
      }
    }
    return null;
  };

  const evalNode = (
    node: FormulaAst,
    rowDoc: SupertagDocumentRecord | undefined
  ): InlineFormulaValue => {
    chargeStep(1);
    switch (node.kind) {
      case 'literal': {
        return node.value;
      }
      case 'prop': {
        if (node.object === 'this') {
          return readDocProp(context.currentDoc, node.field);
        }
        if (node.object === 'row') {
          return readDocProp(rowDoc ?? context.currentDoc, node.field);
        }
        throw new FormulaLimitError(
          'forbidden-ident',
          `Unknown formula object "${node.object}".`
        );
      }
      case 'unary': {
        const val = evalNode(node.operand, rowDoc);
        if (node.op === '!') return !val;
        if (node.op === '-') {
          if (typeof val !== 'number' || !Number.isFinite(val)) {
            throw new FormulaLimitError(
              'type-error',
              'Unary "-" requires a number.'
            );
          }
          return normalizeZero(-val);
        }
        throw new FormulaLimitError(
          'invalid-syntax',
          `Unknown unary op "${node.op}".`
        );
      }
      case 'binary': {
        if (node.op === 'and') {
          const left = evalNode(node.left, rowDoc);
          return left ? Boolean(evalNode(node.right, rowDoc)) : false;
        }
        if (node.op === 'or') {
          const left = evalNode(node.left, rowDoc);
          return left ? true : Boolean(evalNode(node.right, rowDoc));
        }
        const left = evalNode(node.left, rowDoc);
        const right = evalNode(node.right, rowDoc);
        switch (node.op) {
          case '==': {
            return left === right;
          }
          case '!=': {
            return left !== right;
          }
          case '<':
          case '<=':
          case '>':
          case '>=': {
            return compareOrdered(node.op, left, right);
          }
          case '+':
          case '-':
          case '*':
          case '/': {
            if (typeof left !== 'number' || typeof right !== 'number') {
              throw new FormulaLimitError(
                'type-error',
                `Operator "${node.op}" requires numeric operands.`
              );
            }
            if (node.op === '/' && right === 0) {
              throw new FormulaLimitError('div-zero', 'Division by zero.');
            }
            const res =
              node.op === '+'
                ? left + right
                : node.op === '-'
                  ? left - right
                  : node.op === '*'
                    ? left * right
                    : left / right;
            if (!Number.isFinite(res)) {
              throw new FormulaLimitError('type-error', 'Numeric overflow.');
            }
            return normalizeZero(res);
          }
          default: {
            throw new FormulaLimitError(
              'invalid-syntax',
              `Unknown binary op "${node.op}".`
            );
          }
        }
      }
      case 'call': {
        if (node.callee === 'if') {
          if (node.args.length !== 3) {
            throw new FormulaLimitError(
              'invalid-syntax',
              'if() expects 3 arguments.'
            );
          }
          const cond = evalNode(node.args[0], rowDoc);
          return cond
            ? evalNode(node.args[1], rowDoc)
            : evalNode(node.args[2], rowDoc);
        }
        if (node.callee === 'coalesce') {
          for (const arg of node.args) {
            const val = evalNode(arg, rowDoc);
            if (val !== null && val !== '') return val;
          }
          return null;
        }
        if (node.callee === 'concat') {
          let acc = '';
          for (const arg of node.args) {
            acc += formatFormulaValue(evalNode(arg, rowDoc));
            if (utf8ByteLength(acc) > limits.maxOutputBytes) {
              throw new FormulaLimitError(
                'limit-exceeded',
                `Formula string output exceeds ${limits.maxOutputBytes} bytes.`
              );
            }
          }
          return acc;
        }
        if (node.callee === 'round') {
          if (node.args.length < 1 || node.args.length > 2) {
            throw new FormulaLimitError(
              'invalid-syntax',
              'round() expects 1 or 2 arguments.'
            );
          }
          const num = evalNode(node.args[0], rowDoc);
          const digits = node.args[1] ? evalNode(node.args[1], rowDoc) : 0;
          if (typeof num !== 'number' || typeof digits !== 'number') {
            throw new FormulaLimitError(
              'type-error',
              'round() expects numeric arguments.'
            );
          }
          const clamped = Math.max(-12, Math.min(12, Math.trunc(digits)));
          const factor = 10 ** clamped;
          const rounded = Math.round(num * factor) / factor;
          if (!Number.isFinite(rounded)) {
            throw new FormulaLimitError('type-error', 'round() overflow.');
          }
          return normalizeZero(rounded);
        }
        if (
          node.callee === 'lower' ||
          node.callee === 'upper' ||
          node.callee === 'len'
        ) {
          if (node.args.length !== 1) {
            throw new FormulaLimitError(
              'invalid-syntax',
              `${node.callee}() expects 1 argument.`
            );
          }
          const val = formatFormulaValue(evalNode(node.args[0], rowDoc));
          if (node.callee === 'len') return val.length;
          return node.callee === 'lower'
            ? val.toLowerCase()
            : val.toUpperCase();
        }
        if (
          node.callee === 'min' ||
          node.callee === 'max' ||
          node.callee === 'sum' ||
          node.callee === 'avg'
        ) {
          const nums: number[] = [];
          for (const arg of node.args) {
            const val = evalNode(arg, rowDoc);
            if (typeof val === 'number' && Number.isFinite(val)) nums.push(val);
          }
          return reduceNumericAggregate(node.callee, nums, 'Numeric overflow.');
        }
        throw new FormulaLimitError(
          'forbidden-ident',
          `Unsupported function "${node.callee}".`
        );
      }
      case 'aggregate': {
        const docs = context.docs ?? [];
        const allowedTags = context.registry
          ? new Set(expandSupertagDescendants(context.registry, node.tag))
          : new Set([node.tag]);
        const nums: number[] = [];
        let matchedCount = 0;

        for (const doc of docs) {
          chargeStep(1);
          const hasTag = doc.supertags.some((t) =>
            allowedTags.has(normalizeSupertagId(t))
          );
          if (!hasTag) continue;
          if (node.where && !evalNode(node.where, doc)) continue;
          matchedCount += 1;
          if (node.aggregate === 'count') continue;
          if (!node.field) {
            throw new FormulaLimitError(
              'invalid-syntax',
              `${node.aggregate}() requires a #tag.field selector.`
            );
          }
          const val = readDocProp(doc, node.field);
          if (typeof val === 'number' && Number.isFinite(val)) {
            nums.push(val);
          }
        }

        if (node.aggregate === 'count') return matchedCount;
        return reduceNumericAggregate(
          node.aggregate,
          nums,
          'Aggregate numeric overflow.'
        );
      }
      default: {
        const exhaustive: never = node;
        throw new FormulaLimitError(
          'invalid-syntax',
          `Unsupported formula node: ${String(exhaustive)}.`
        );
      }
    }
  };

  try {
    const tokens = tokenizeFormula(stripped, limits);
    const ast = parseFormulaAst(tokens, limits);
    const value = evalNode(ast, context.currentDoc);
    const formatted = formatFormulaValue(value);
    if (utf8ByteLength(formatted) > limits.maxOutputBytes) {
      return failFormula(
        'limit-exceeded',
        `Formula output exceeds ${limits.maxOutputBytes} bytes.`,
        stepsUsed
      );
    }
    return { formatted, ok: true, stepsUsed, value };
  } catch (error) {
    if (error instanceof FormulaLimitError) {
      return failFormula(error.code, error.message, stepsUsed);
    }
    return failFormula(
      'type-error',
      error instanceof Error ? error.message : String(error),
      stepsUsed
    );
  }
};
