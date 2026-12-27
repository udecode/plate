import { utf8ByteLength } from '../values';
import type { SupertagDocumentRecord } from './document';
import {
  type FormulaAst,
  FormulaLimitError,
  formatFormulaValue,
  parseFormulaAst,
  resolveFormulaLimits,
  tokenizeFormula,
} from './formula-parser';
import {
  type SupertagSchemaRegistry,
  expandSupertagDescendants,
  normalizeSupertagId,
  normalizeZero,
  resolveEffectiveDocSchema,
} from './schema';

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
    return {
      errorCode: 'invalid-syntax',
      errorMessage: 'Formula expression is empty.',
      formatted: '',
      ok: false,
      stepsUsed: 0,
      value: null,
    };
  }
  if (stripped.length > limits.maxExpressionLength) {
    return {
      errorCode: 'limit-exceeded',
      errorMessage: `Formula length exceeds ${limits.maxExpressionLength} characters.`,
      formatted: '',
      ok: false,
      stepsUsed: 0,
      value: null,
    };
  }

  const cycleKey = context.currentDoc
    ? `${context.currentDoc.docId}:${stripped}`
    : stripped;
  if (context.visited?.has(cycleKey)) {
    return {
      errorCode: 'cycle',
      errorMessage: 'Formula evaluation cycle detected.',
      formatted: '',
      ok: false,
      stepsUsed: 0,
      value: null,
    };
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
      if (Array.isArray(val)) return val.join(', ');
      return (val ?? null) as InlineFormulaValue;
    }
    if (context.registry) {
      const effective = resolveEffectiveDocSchema(
        doc.supertags,
        context.registry
      );
      const def = effective.fields[field];
      if (def && def.defaultValue !== undefined) {
        return Array.isArray(def.defaultValue)
          ? def.defaultValue.join(', ')
          : (def.defaultValue as InlineFormulaValue);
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
          if (!left) return false;
          return Boolean(evalNode(node.right, rowDoc));
        }
        if (node.op === 'or') {
          const left = evalNode(node.left, rowDoc);
          if (left) return true;
          return Boolean(evalNode(node.right, rowDoc));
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
          case '<': {
            if (typeof left === 'number' && typeof right === 'number') {
              return left < right;
            }
            if (typeof left === 'string' && typeof right === 'string') {
              return left < right;
            }
            return false;
          }
          case '<=': {
            if (typeof left === 'number' && typeof right === 'number') {
              return left <= right;
            }
            if (typeof left === 'string' && typeof right === 'string') {
              return left <= right;
            }
            return false;
          }
          case '>': {
            if (typeof left === 'number' && typeof right === 'number') {
              return left > right;
            }
            if (typeof left === 'string' && typeof right === 'string') {
              return left > right;
            }
            return false;
          }
          case '>=': {
            if (typeof left === 'number' && typeof right === 'number') {
              return left >= right;
            }
            if (typeof left === 'string' && typeof right === 'string') {
              return left >= right;
            }
            return false;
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
            const part = formatFormulaValue(evalNode(arg, rowDoc));
            acc += part;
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
          if (nums.length === 0) return node.callee === 'sum' ? 0 : null;
          if (node.callee === 'min') return normalizeZero(Math.min(...nums));
          if (node.callee === 'max') return normalizeZero(Math.max(...nums));
          const sum = nums.reduce((acc, n) => acc + n, 0);
          if (!Number.isFinite(sum)) {
            throw new FormulaLimitError('type-error', 'Numeric overflow.');
          }
          return normalizeZero(node.callee === 'avg' ? sum / nums.length : sum);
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
        if (nums.length === 0) return node.aggregate === 'sum' ? 0 : null;
        if (node.aggregate === 'min') return normalizeZero(Math.min(...nums));
        if (node.aggregate === 'max') return normalizeZero(Math.max(...nums));
        let sum = 0;
        for (const n of nums) {
          sum += n;
          if (!Number.isFinite(sum)) {
            throw new FormulaLimitError(
              'type-error',
              'Aggregate numeric overflow.'
            );
          }
        }
        return normalizeZero(
          node.aggregate === 'avg' ? sum / nums.length : sum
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
      return {
        errorCode: 'limit-exceeded',
        errorMessage: `Formula output exceeds ${limits.maxOutputBytes} bytes.`,
        formatted: '',
        ok: false,
        stepsUsed,
        value: null,
      };
    }
    return {
      formatted,
      ok: true,
      stepsUsed,
      value,
    };
  } catch (error) {
    if (error instanceof FormulaLimitError) {
      return {
        errorCode: error.code,
        errorMessage: error.message,
        formatted: '',
        ok: false,
        stepsUsed,
        value: null,
      };
    }
    return {
      errorCode: 'type-error',
      errorMessage: error instanceof Error ? error.message : String(error),
      formatted: '',
      ok: false,
      stepsUsed,
      value: null,
    };
  }
};
