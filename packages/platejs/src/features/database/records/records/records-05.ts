import {
  addScaled,
  BudgetError,
  DEFAULT_MAX_CONCAT_LENGTH,
  DEFAULT_MAX_EVAL_DEPTH,
  DEFAULT_MAX_STEPS,
  divScaled,
  formatFormulaScalar,
  formatScaledDecimal,
  type FormulaAstNode,
  type FormulaErrorValue,
  type FormulaEvalContext,
  type FormulaEvalResult,
  type FormulaLimits,
  type FormulaMatrixValue,
  type FormulaScalar,
  isDecimalValue,
  isFormulaError,
  isFormulaMatrix,
  type LedgerTableNodeLike,
  mulScaled,
  parseDecimalToScaled,
  roundScaled,
  scalarToScaled,
  SCALE_FACTOR,
  subScaled,
} from './records-01';
import {
  parseCellRefCoords,
  parseFormula,
  toBoolean,
  unwrapMemberChain,
} from './records-02';
import {
  AGGREGATE_FN_NAMES,
  compareScalars,
  readFileMetaProperty,
} from './records-03';
import { evaluateFormulaCall } from './records-04';

/** Evaluates formula ast from `ast`, `context`, `limits` deterministically in the records formula and workbook engine. */
export function evaluateFormulaAst(
  ast: FormulaAstNode,
  context: FormulaEvalContext,
  limits?: FormulaLimits
): FormulaEvalResult {
  const maxSteps = limits?.maxSteps ?? DEFAULT_MAX_STEPS;
  const maxConcat = limits?.maxConcatLength ?? DEFAULT_MAX_CONCAT_LENGTH;
  const maxEvalDepth = context.maxEvalDepth ?? DEFAULT_MAX_EVAL_DEPTH;
  let steps = 0;

  const tick = () => {
    steps += 1;
    if (steps > maxSteps) {
      throw new BudgetError(`Formula step budget (${maxSteps}) exceeded`);
    }
  };

  const toScalar = (val: FormulaMatrixValue | FormulaScalar): FormulaScalar =>
    isFormulaMatrix(val) ? { error: '#VALUE!' } : val;

  const evaluateRaw = (
    node: FormulaAstNode,
    mode: 'aggregate' | 'matrix' | 'scalar' | 'vector' = 'scalar',
    depth = 0
  ): FormulaMatrixValue | FormulaScalar => {
    tick();
    if (depth > maxEvalDepth) {
      throw new BudgetError(
        `Formula evaluation depth (${maxEvalDepth}) exceeded`
      );
    }
    const inAggregate = mode !== 'scalar';
    switch (node.kind) {
      case 'null':
      case 'omitted': {
        return null;
      }
      case 'boolean': {
        return node.value;
      }
      case 'string': {
        return node.value;
      }
      case 'decimal': {
        const dotIdx = node.value.indexOf('.');
        const intPart = (
          dotIdx === -1 ? node.value : node.value.slice(0, dotIdx)
        ).replace(/^[+-]?0+/, '');
        if (intPart.length > 26) {
          return { error: '#BUDGET!' };
        }
        const scaled = parseDecimalToScaled(node.value);
        if (scaled === null) return { error: '#VALUE!' };
        return { kind: 'decimal', value: formatScaledDecimal(scaled) };
      }
      case 'cell': {
        if (context.resolveCell) return context.resolveCell(node.ref);
        if (context.resolveField) {
          return context.resolveField(node.ref, { inAggregate, mode });
        }
        return { error: '#REF!' };
      }
      case 'range': {
        if (
          (mode === 'matrix' || mode === 'vector') &&
          context.resolveRangeMatrix
        ) {
          return context.resolveRangeMatrix(node.from, node.to);
        }
        if (!context.resolveRange) return { error: '#REF!' };
        return context.resolveRange(node.from, node.to);
      }
      case 'sheetRef': {
        if (!context.resolveSheetRef) return { error: '#REF!' };
        return context.resolveSheetRef(node.sheet, node.ref, {
          inAggregate,
          mode,
          ...(node.to ? { to: node.to } : {}),
        });
      }
      case 'identifier': {
        if (context.resolveField) {
          return context.resolveField(node.name, { inAggregate, mode });
        }
        return { error: '#NAME?' };
      }
      case 'unary': {
        const val = toScalar(evaluateRaw(node.operand, 'scalar', depth + 1));
        if (isFormulaError(val)) return val;
        if (node.op === '!') return !toBoolean(val);
        const scaled = scalarToScaled(val);
        if (scaled === null) return { error: '#VALUE!' };
        const res = node.op === '-' ? -scaled : scaled;
        return { kind: 'decimal', value: formatScaledDecimal(res) };
      }
      case 'binary': {
        if (node.op === '&&') {
          const left = toScalar(evaluateRaw(node.left, 'scalar', depth + 1));
          if (isFormulaError(left)) return left;
          if (!toBoolean(left)) return false;
          const right = toScalar(evaluateRaw(node.right, 'scalar', depth + 1));
          if (isFormulaError(right)) return right;
          return toBoolean(right);
        }
        if (node.op === '||') {
          const left = toScalar(evaluateRaw(node.left, 'scalar', depth + 1));
          if (isFormulaError(left)) return left;
          if (toBoolean(left)) return true;
          const right = toScalar(evaluateRaw(node.right, 'scalar', depth + 1));
          if (isFormulaError(right)) return right;
          return toBoolean(right);
        }
        const left = toScalar(evaluateRaw(node.left, 'scalar', depth + 1));
        if (isFormulaError(left)) return left;
        const right = toScalar(evaluateRaw(node.right, 'scalar', depth + 1));
        if (isFormulaError(right)) return right;

        if (node.op === '==' || node.op === '=') {
          if (
            context.strictNullComparison &&
            (left === null || right === null) &&
            node.left.kind !== 'null' &&
            node.right.kind !== 'null'
          ) {
            return { error: '#VALUE!' };
          }
          const cmp = compareScalars(left, right);
          return cmp === 0;
        }
        if (node.op === '!=') {
          if (
            context.strictNullComparison &&
            (left === null || right === null) &&
            node.left.kind !== 'null' &&
            node.right.kind !== 'null'
          ) {
            return { error: '#VALUE!' };
          }
          const cmp = compareScalars(left, right);
          return cmp !== 0;
        }
        if (
          node.op === '<' ||
          node.op === '<=' ||
          node.op === '>' ||
          node.op === '>='
        ) {
          if (
            context.strictNullComparison &&
            (left === null || right === null)
          ) {
            return { error: '#VALUE!' };
          }
          const cmp = compareScalars(left, right);
          if (cmp === null) return { error: '#VALUE!' };
          if (node.op === '<') return cmp < 0;
          if (node.op === '<=') return cmp <= 0;
          if (node.op === '>') return cmp > 0;
          return cmp >= 0;
        }
        if (
          node.op === '+' &&
          (typeof left === 'string' || typeof right === 'string') &&
          !(isDecimalValue(left) && isDecimalValue(right))
        ) {
          const ls = scalarToScaled(left);
          const rs = scalarToScaled(right);
          // Only concatenate strings when at least one side is non-numeric text
          if (ls === null || rs === null) {
            const combined =
              formatFormulaScalar(left) + formatFormulaScalar(right);
            if (combined.length > maxConcat) {
              throw new BudgetError(`String length exceeds ${maxConcat}`);
            }
            return combined;
          }
        }
        const ls = scalarToScaled(left);
        const rs = scalarToScaled(right);
        if (ls === null || rs === null) return { error: '#VALUE!' };
        if (node.op === '+') {
          return {
            kind: 'decimal',
            value: formatScaledDecimal(addScaled(ls, rs)),
          };
        }
        if (node.op === '-') {
          return {
            kind: 'decimal',
            value: formatScaledDecimal(subScaled(ls, rs)),
          };
        }
        if (node.op === '*') {
          return {
            kind: 'decimal',
            value: formatScaledDecimal(mulScaled(ls, rs)),
          };
        }
        const divided = divScaled(ls, rs);
        if (divided === null) return { error: '#DIV/0!' };
        return { kind: 'decimal', value: formatScaledDecimal(divided) };
      }
      case 'member': {
        const rawChain = unwrapMemberChain(node);
        if (rawChain) {
          const hasTrailingLength =
            rawChain.length >= 2 && rawChain.at(-1) === 'length';
          const [rawRoot] = rawChain;
          if (
            rawChain.length >= 2 &&
            context.resolveMember &&
            rawRoot !== 'formula' &&
            rawRoot !== 'note' &&
            rawRoot !== 'file' &&
            rawRoot !== 'this'
          ) {
            const direct = context.resolveMember(rawChain);
            if (direct !== undefined) {
              return toScalar(direct);
            }
            if (hasTrailingLength && rawChain.length >= 3) {
              const base = context.resolveMember(rawChain.slice(0, -1));
              if (base !== undefined) {
                const scalar = toScalar(base);
                if (isFormulaError(scalar)) return scalar;
                if (typeof scalar === 'string' || Array.isArray(scalar)) {
                  return { kind: 'decimal', value: String(scalar.length) };
                }
                return context.strictNullComparison
                  ? { error: '#VALUE!' }
                  : { kind: 'decimal', value: '0' };
              }
            }
            return { error: '#NAME?' };
          }
          const chain = hasTrailingLength ? rawChain.slice(0, -1) : rawChain;
          let resolved: FormulaMatrixValue | FormulaScalar | undefined;
          const [root, second, ...rest] = chain;
          if (chain.length === 1) {
            resolved = context.resolveField
              ? context.resolveField(root)
              : { error: '#NAME?' };
          } else if (root === 'formula' && second) {
            resolved = context.resolveFormula
              ? context.resolveFormula(second)
              : { error: '#NAME?' };
          } else if (root === 'note' && second) {
            resolved = context.resolveField
              ? context.resolveField(second)
              : null;
          } else if (root === 'file' && second) {
            resolved = readFileMetaProperty(context.file, second);
          } else if (root === 'this' && second) {
            if (context.resolveThis) {
              resolved = context.resolveThis(chain.slice(1));
            } else if (second === 'file' && rest[0]) {
              resolved = readFileMetaProperty(context.currentFile, rest[0]);
            } else {
              resolved = null;
            }
          }
          if (resolved !== undefined) {
            const scalar = toScalar(resolved);
            if (!hasTrailingLength) return scalar;
            if (isFormulaError(scalar)) return scalar;
            if (typeof scalar === 'string' || Array.isArray(scalar)) {
              return { kind: 'decimal', value: String(scalar.length) };
            }
            return { kind: 'decimal', value: '0' };
          }
        }
        const target = toScalar(evaluateRaw(node.object, 'scalar', depth + 1));
        if (isFormulaError(target)) return target;
        if (node.property === 'length') {
          if (typeof target === 'string' || Array.isArray(target)) {
            return { kind: 'decimal', value: String(target.length) };
          }
          return { kind: 'decimal', value: '0' };
        }
        return null;
      }
      case 'method': {
        const chain = unwrapMemberChain(node.object);
        const isRowFile = chain && chain.length === 1 && chain[0] === 'file';
        const isThisFile =
          chain &&
          chain.length === 2 &&
          chain[0] === 'this' &&
          chain[1] === 'file';
        if (isRowFile || isThisFile) {
          const meta = isThisFile ? context.currentFile : context.file;
          const argVals = node.args.map((a) =>
            toScalar(evaluateRaw(a, 'scalar', depth + 1))
          );
          for (const a of argVals) if (isFormulaError(a)) return a;
          const needle = formatFormulaScalar(argVals[0] ?? '');
          if (node.method === 'hasTag') {
            const tags = meta?.tags ?? [];
            const clean = needle.replace(/^#/, '').toLowerCase();
            return tags.some(
              (t) => t.replace(/^#/, '').toLowerCase() === clean
            );
          }
          if (node.method === 'inFolder') {
            const folder = (meta?.folder ?? '').replace(/^\/|\/$/g, '');
            const targetFolder = needle.replace(/^\/|\/$/g, '');
            if (!targetFolder) return true;
            return (
              folder === targetFolder || folder.startsWith(`${targetFolder}/`)
            );
          }
          if (node.method === 'hasLink') {
            const links = meta?.links ?? [];
            const targetLink = needle.toLowerCase();
            return links.some((l) => l.toLowerCase() === targetLink);
          }
          return { error: '#NAME?' };
        }

        const target = toScalar(evaluateRaw(node.object, 'scalar', depth + 1));
        if (isFormulaError(target)) return target;
        const argVals = node.args.map((a) =>
          toScalar(evaluateRaw(a, 'scalar', depth + 1))
        );
        for (const a of argVals) if (isFormulaError(a)) return a;

        switch (node.method) {
          case 'toFixed': {
            const scaled = scalarToScaled(target);
            if (scaled === null) return { error: '#VALUE!' };
            const digitsScaled = argVals[0] ? scalarToScaled(argVals[0]) : 0n;
            const digits =
              digitsScaled === null ? 0 : Number(digitsScaled / SCALE_FACTOR);
            return formatScaledDecimal(scaled, digits);
          }
          case 'round': {
            const scaled = scalarToScaled(target);
            if (scaled === null) return { error: '#VALUE!' };
            const digitsScaled = argVals[0] ? scalarToScaled(argVals[0]) : 0n;
            const digits =
              digitsScaled === null ? 0 : Number(digitsScaled / SCALE_FACTOR);
            return {
              kind: 'decimal',
              value: formatScaledDecimal(roundScaled(scaled, digits)),
            };
          }
          case 'abs': {
            const scaled = scalarToScaled(target);
            if (scaled === null) return { error: '#VALUE!' };
            return {
              kind: 'decimal',
              value: formatScaledDecimal(scaled < 0n ? -scaled : scaled),
            };
          }
          case 'toString': {
            return formatFormulaScalar(target);
          }
          case 'lower': {
            return formatFormulaScalar(target).toLowerCase();
          }
          case 'upper': {
            return formatFormulaScalar(target).toUpperCase();
          }
          case 'trim': {
            return formatFormulaScalar(target).trim();
          }
          case 'contains': {
            const needle = formatFormulaScalar(argVals[0] ?? '');
            if (Array.isArray(target)) {
              return target.some(
                (item) =>
                  formatFormulaScalar(item).toLowerCase() ===
                  needle.toLowerCase()
              );
            }
            return formatFormulaScalar(target)
              .toLowerCase()
              .includes(needle.toLowerCase());
          }
          case 'startsWith': {
            return formatFormulaScalar(target).startsWith(
              formatFormulaScalar(argVals[0] ?? '')
            );
          }
          case 'endsWith': {
            return formatFormulaScalar(target).endsWith(
              formatFormulaScalar(argVals[0] ?? '')
            );
          }
          case 'join': {
            if (!Array.isArray(target)) return formatFormulaScalar(target);
            const sep = formatFormulaScalar(argVals[0] ?? ', ');
            const joined = target.map(formatFormulaScalar).join(sep);
            if (joined.length > maxConcat) {
              throw new BudgetError(`String length exceeds ${maxConcat}`);
            }
            return joined;
          }
          case 'sum':
          case 'mean':
          case 'avg':
          case 'min':
          case 'max':
          case 'count': {
            const items = Array.isArray(target) ? target : [target];
            return evaluateAggregate(node.method.toUpperCase(), items);
          }
          default: {
            return { error: '#NAME?' };
          }
        }
      }
      case 'call': {
        return evaluateFormulaCall({
          context,
          depth,
          evaluateAggregate,
          evaluateRaw,
          maxConcat,
          mode,
          node,
          tick,
          toScalar,
        });
      }
      default: {
        return { error: '#VALUE!' };
      }
    }
  };

  const evaluateAggregate = (
    fn: string,
    items: readonly FormulaScalar[]
  ): FormulaScalar => {
    for (const item of items) {
      tick();
      if (isFormulaError(item)) return item;
    }
    if (fn === 'COUNT') {
      let count = 0;
      for (const item of items) {
        if (item !== null && item !== '') count += 1;
      }
      return { kind: 'decimal', value: String(count) };
    }
    const nums: bigint[] = [];
    for (const item of items) {
      if (item === null || item === '') continue;
      const s = scalarToScaled(item);
      if (s !== null) nums.push(s);
    }
    if (nums.length === 0) {
      return fn === 'SUM' ? { kind: 'decimal', value: '0' } : null;
    }
    if (fn === 'SUM') {
      let total = 0n;
      for (const n of nums) total = addScaled(total, n);
      return { kind: 'decimal', value: formatScaledDecimal(total) };
    }
    if (fn === 'AVG' || fn === 'MEAN') {
      let total = 0n;
      for (const n of nums) total = addScaled(total, n);
      const avg = divScaled(total, BigInt(nums.length) * SCALE_FACTOR);
      return avg === null
        ? { error: '#DIV/0!' }
        : { kind: 'decimal', value: formatScaledDecimal(avg) };
    }
    if (fn === 'MIN') {
      let best = nums[0];
      for (let i = 1; i < nums.length; i += 1) {
        if (nums[i] < best) best = nums[i];
      }
      return { kind: 'decimal', value: formatScaledDecimal(best) };
    }
    if (fn === 'MAX') {
      let best = nums[0];
      for (let i = 1; i < nums.length; i += 1) {
        if (nums[i] > best) best = nums[i];
      }
      return { kind: 'decimal', value: formatScaledDecimal(best) };
    }
    return { error: '#NAME?' };
  };

  try {
    const value = toScalar(evaluateRaw(ast, 'scalar', 0));
    return {
      display: formatFormulaScalar(value),
      steps,
      value,
    };
  } catch (error) {
    if (error instanceof BudgetError) {
      const value: FormulaErrorValue = { error: '#BUDGET!' };
      return { display: '#BUDGET!', steps, value };
    }
    throw error;
  }
}

/** Evaluates formula from `source`, `context`, `limits` deterministically in the records formula and workbook engine. */
export function evaluateFormula(
  source: string,
  context: FormulaEvalContext,
  limits?: FormulaLimits
): FormulaEvalResult {
  const parsed = parseFormula(source, limits);
  if (!parsed.ok) {
    const value: FormulaErrorValue = { error: parsed.error };
    return { display: parsed.error, steps: 0, value };
  }
  return evaluateFormulaAst(parsed.ast, context, limits);
}

export const MAX_LEDGER_ROWS = 2000;

export const MAX_LEDGER_COLS = 200;

export const MAX_LEDGER_GRID_CELLS = 10_000;

export function isColumnTotalFormulaForColumn(
  ast: FormulaAstNode,
  colIndex: number,
  colSlug: string,
  cellRow: number
): boolean {
  const walk = (node: FormulaAstNode): boolean => {
    switch (node.kind) {
      case 'call': {
        if (AGGREGATE_FN_NAMES.has(node.name.toUpperCase())) {
          for (const arg of node.args) {
            if (
              arg.kind === 'identifier' &&
              arg.name.toLowerCase() === colSlug
            ) {
              return true;
            }
            if (arg.kind === 'range') {
              const start = parseCellRefCoords(arg.from);
              const end = parseCellRefCoords(arg.to);
              if (
                start &&
                end &&
                start.col === colIndex &&
                end.col === colIndex &&
                Math.abs(end.row - start.row) > 0 &&
                !(start.row === cellRow && end.row === cellRow)
              ) {
                return true;
              }
            }
          }
        }
        return node.args.some(walk);
      }
      case 'binary': {
        return walk(node.left) || walk(node.right);
      }
      case 'unary': {
        return walk(node.operand);
      }
      case 'method': {
        return walk(node.object) || node.args.some(walk);
      }
      case 'member': {
        return walk(node.object);
      }
      default: {
        return false;
      }
    }
  };
  return walk(ast);
}

export function isTopLevelColumnTotalFormula(
  ast: FormulaAstNode,
  colIndex: number,
  colSlug: string,
  cellRow: number
): boolean {
  if (ast.kind === 'call' && AGGREGATE_FN_NAMES.has(ast.name.toUpperCase())) {
    return isColumnTotalFormulaForColumn(ast, colIndex, colSlug, cellRow);
  }
  return false;
}

export const FOOTER_LABEL_RE =
  /^(total|totals|subtotal|grand\s+total|summary)$/i;

export function isAuthoredRowExcluded(
  rowNode: LedgerTableNodeLike | undefined,
  authoredMode: 'accepted' | 'all' | 'original'
): boolean {
  if (!rowNode || authoredMode === 'all' || !Array.isArray(rowNode.authored)) {
    return false;
  }
  for (const mark of rowNode.authored) {
    if (authoredMode === 'accepted' && mark?.kind === 'delete') return true;
    if (authoredMode === 'original' && mark?.kind === 'insert') return true;
  }
  return false;
}
