import {
  compareLookupScalars,
  computePmtScaled,
  extract1DVector,
  extractPositionalList,
  hasUnescapedWildcard,
  matchExcelWildcard,
  matchesCriteria,
  parseCriteriaSpec,
  scalarTypeTagKey,
} from './criteria';
import {
  BudgetError,
  MAX_ARRAY_RESULT_LENGTH,
  SCALE_FACTOR,
  addScaled,
  flattenValues,
  formatFormulaScalar,
  formatScaledDecimal,
  isFormulaError,
  isFormulaMatrix,
  roundScaled,
  scalarToScaled,
  toBoolean,
  type FormulaAstNode,
  type FormulaEvalContext,
  type FormulaMatrixValue,
  type FormulaScalar,
} from './scalars';

interface EvaluateFormulaCallArgs {
  context: FormulaEvalContext;
  depth: number;
  evaluateAggregate: (
    fn: string,
    items: readonly FormulaScalar[]
  ) => FormulaScalar;
  evaluateRaw: (
    node: FormulaAstNode,
    mode?: 'aggregate' | 'matrix' | 'scalar' | 'vector',
    depth?: number
  ) => FormulaMatrixValue | FormulaScalar;
  maxConcat: number;
  mode: 'aggregate' | 'matrix' | 'scalar' | 'vector';
  node: Extract<FormulaAstNode, { kind: 'call' }>;
  tick: () => void;
  toScalar: (val: FormulaMatrixValue | FormulaScalar) => FormulaScalar;
}

export const AGGREGATE_FN_NAMES = new Set([
  'SUM',
  'AVG',
  'MEAN',
  'MIN',
  'MAX',
  'COUNT',
]);

export function evaluateFormulaCall({
  depth,
  evaluateAggregate,
  evaluateRaw,
  maxConcat,
  mode,
  node,
  tick,
  toScalar,
}: EvaluateFormulaCallArgs): FormulaMatrixValue | FormulaScalar {
  const fn = node.name.toUpperCase();
  if (fn === 'IF') {
    if (node.args.length < 2 || node.args.length > 3) {
      return { error: '#VALUE!' };
    }
    const cond = toScalar(evaluateRaw(node.args[0], 'scalar', depth + 1));
    if (isFormulaError(cond)) return cond;
    if (toBoolean(cond)) {
      return evaluateRaw(node.args[1], mode, depth + 1);
    }
    return node.args[2] ? evaluateRaw(node.args[2], mode, depth + 1) : null;
  }
  if (fn === 'IFERROR') {
    if (node.args.length !== 2) return { error: '#VALUE!' };
    const primary = toScalar(evaluateRaw(node.args[0], 'scalar', depth + 1));
    if (isFormulaError(primary)) {
      return evaluateRaw(node.args[1], mode, depth + 1);
    }
    return primary;
  }
  if (fn === 'IFNA') {
    if (node.args.length !== 2) return { error: '#VALUE!' };
    const primary = toScalar(evaluateRaw(node.args[0], 'scalar', depth + 1));
    if (isFormulaError(primary) && primary.error === '#N/A') {
      return evaluateRaw(node.args[1], mode, depth + 1);
    }
    return primary;
  }
  if (fn === 'AND') {
    for (const arg of node.args) {
      const v = toScalar(evaluateRaw(arg, 'scalar', depth + 1));
      if (isFormulaError(v)) return v;
      if (!toBoolean(v)) return false;
    }
    return true;
  }
  if (fn === 'OR') {
    for (const arg of node.args) {
      const v = toScalar(evaluateRaw(arg, 'scalar', depth + 1));
      if (isFormulaError(v)) return v;
      if (toBoolean(v)) return true;
    }
    return false;
  }
  if (fn === 'NOT') {
    const v = node.args[0]
      ? toScalar(evaluateRaw(node.args[0], 'scalar', depth + 1))
      : false;
    if (isFormulaError(v)) return v;
    return !toBoolean(v);
  }
  if (fn === 'COALESCE') {
    for (const arg of node.args) {
      const v = toScalar(evaluateRaw(arg, 'scalar', depth + 1));
      if (isFormulaError(v)) return v;
      if (v !== null && v !== '') return v;
    }
    return null;
  }

  // Positional / matrix / lazy lookup & financial functions
  if (fn === 'XLOOKUP') {
    if (node.args.length < 3 || node.args.length > 6) {
      return { error: '#VALUE!' };
    }
    const lookupVal = toScalar(evaluateRaw(node.args[0], 'scalar', depth + 1));
    if (isFormulaError(lookupVal)) return lookupVal;

    const lookupRaw = evaluateRaw(node.args[1], 'vector', depth + 1);
    if (isFormulaError(lookupRaw)) return lookupRaw;
    const lookupVec = extract1DVector(lookupRaw);
    if (!lookupVec || lookupVec.length === 0) return { error: '#VALUE!' };
    const lookupIsHorizontal =
      isFormulaMatrix(lookupRaw) &&
      lookupRaw.rowCount === 1 &&
      lookupRaw.colCount > 1;

    const returnRaw = evaluateRaw(node.args[2], 'matrix', depth + 1);
    if (isFormulaError(returnRaw)) return returnRaw;
    const returnVec = extract1DVector(returnRaw);
    const returnMatrix = isFormulaMatrix(returnRaw) ? returnRaw : null;
    if (!returnVec && !returnMatrix) return { error: '#VALUE!' };

    const expectedLen = lookupVec.length;
    if (returnVec) {
      if (returnVec.length !== expectedLen) return { error: '#VALUE!' };
    } else if (returnMatrix) {
      const matchDim = lookupIsHorizontal
        ? returnMatrix.colCount
        : returnMatrix.rowCount;
      if (matchDim !== expectedLen) return { error: '#VALUE!' };
    }

    let matchMode = 0;
    const matchArg = node.args[4];
    if (matchArg && matchArg.kind !== 'omitted') {
      const mv = toScalar(evaluateRaw(matchArg, 'scalar', depth + 1));
      if (isFormulaError(mv)) return mv;
      const ms = scalarToScaled(mv);
      if (ms === null || ms % SCALE_FACTOR !== 0n) {
        return { error: '#VALUE!' };
      }
      matchMode = Number(ms / SCALE_FACTOR);
      if (
        matchMode !== 0 &&
        matchMode !== -1 &&
        matchMode !== 1 &&
        matchMode !== 2
      ) {
        return { error: '#VALUE!' };
      }
    }

    let searchMode = 1;
    const searchArg = node.args[5];
    if (searchArg && searchArg.kind !== 'omitted') {
      const sv = toScalar(evaluateRaw(searchArg, 'scalar', depth + 1));
      if (isFormulaError(sv)) return sv;
      const ss = scalarToScaled(sv);
      if (ss === null || ss % SCALE_FACTOR !== 0n) {
        return { error: '#VALUE!' };
      }
      searchMode = Number(ss / SCALE_FACTOR);
      if (searchMode !== 1 && searchMode !== -1) {
        return { error: '#VALUE!' };
      }
    }

    let foundIndex = -1;
    const start = searchMode === 1 ? 0 : expectedLen - 1;
    const step = searchMode === 1 ? 1 : -1;

    if (matchMode === 0 || matchMode === 2) {
      for (let idx = start; idx >= 0 && idx < expectedLen; idx += step) {
        tick();
        const item = lookupVec[idx];
        if (isFormulaError(item)) continue;
        if (matchMode === 2) {
          if (
            typeof lookupVal === 'string' &&
            typeof item === 'string' &&
            matchExcelWildcard(lookupVal, item)
          ) {
            foundIndex = idx;
            break;
          }
          if (
            typeof lookupVal !== 'string' &&
            compareLookupScalars(item, lookupVal) === 0
          ) {
            foundIndex = idx;
            break;
          }
        } else if (compareLookupScalars(item, lookupVal) === 0) {
          foundIndex = idx;
          break;
        }
      }
    } else {
      // match_mode -1 (exact or next smaller) or 1 (exact or next larger)
      let bestVal: FormulaScalar | null = null;
      for (let idx = start; idx >= 0 && idx < expectedLen; idx += step) {
        tick();
        const item = lookupVec[idx];
        if (isFormulaError(item)) continue;
        const cmp = compareLookupScalars(item, lookupVal);
        if (cmp === null) continue;
        if (cmp === 0) {
          foundIndex = idx;
          break;
        }
        if (matchMode === -1 && cmp < 0) {
          if (
            bestVal === null ||
            (compareLookupScalars(item, bestVal) ?? -1) > 0
          ) {
            bestVal = item;
            foundIndex = idx;
          }
        } else if (
          matchMode === 1 &&
          cmp > 0 &&
          (bestVal === null || (compareLookupScalars(item, bestVal) ?? 1) < 0)
        ) {
          bestVal = item;
          foundIndex = idx;
        }
      }
    }

    if (foundIndex === -1) {
      const notFoundArg = node.args[3];
      if (notFoundArg && notFoundArg.kind !== 'omitted') {
        return evaluateRaw(notFoundArg, mode, depth + 1);
      }
      return { error: '#N/A' };
    }
    if (returnVec) {
      return returnVec[foundIndex] ?? null;
    }
    if (lookupIsHorizontal && returnMatrix) {
      const matchedCol = returnMatrix.rows.map((r) => r[foundIndex] ?? null);
      return matchedCol.length === 1 ? (matchedCol[0] ?? null) : matchedCol;
    }
    const matchedRow = returnMatrix?.rows[foundIndex] ?? [];
    return matchedRow.length === 1 ? (matchedRow[0] ?? null) : matchedRow;
  }

  if (fn === 'MATCH') {
    if (node.args.length < 2 || node.args.length > 3) {
      return { error: '#VALUE!' };
    }
    const lookupVal = toScalar(evaluateRaw(node.args[0], 'scalar', depth + 1));
    if (isFormulaError(lookupVal)) return lookupVal;
    const arrayRaw = evaluateRaw(node.args[1], 'vector', depth + 1);
    if (isFormulaError(arrayRaw)) return arrayRaw;
    const vec = extract1DVector(arrayRaw);
    if (!vec || vec.length === 0) return { error: '#N/A' };

    let matchType = 1;
    const typeArg = node.args[2];
    if (typeArg && typeArg.kind !== 'omitted') {
      const tv = toScalar(evaluateRaw(typeArg, 'scalar', depth + 1));
      if (isFormulaError(tv)) return tv;
      const ts = scalarToScaled(tv);
      if (ts === null || ts % SCALE_FACTOR !== 0n) {
        return { error: '#VALUE!' };
      }
      matchType = Number(ts / SCALE_FACTOR);
      if (matchType !== 0 && matchType !== 1 && matchType !== -1) {
        return { error: '#VALUE!' };
      }
    }

    let foundIndex = -1;
    if (matchType === 0) {
      const useWildcard =
        typeof lookupVal === 'string' &&
        (hasUnescapedWildcard(lookupVal) || lookupVal.includes('~'));
      for (let i = 0; i < vec.length; i += 1) {
        tick();
        const item = vec[i];
        if (isFormulaError(item)) continue;
        if (useWildcard) {
          if (typeof item === 'string' && matchExcelWildcard(lookupVal, item)) {
            foundIndex = i;
            break;
          }
        } else if (compareLookupScalars(item, lookupVal) === 0) {
          foundIndex = i;
          break;
        }
      }
    } else if (matchType === 1) {
      // Ascending: largest value <= lookupVal (deterministic scan)
      for (let i = 0; i < vec.length; i += 1) {
        tick();
        const item = vec[i];
        if (isFormulaError(item)) continue;
        const cmp = compareLookupScalars(item, lookupVal);
        if (cmp === null) continue;
        if (cmp <= 0) {
          foundIndex = i;
        } else {
          break;
        }
      }
    } else {
      // Descending (-1): smallest value >= lookupVal
      for (let i = 0; i < vec.length; i += 1) {
        tick();
        const item = vec[i];
        if (isFormulaError(item)) continue;
        const cmp = compareLookupScalars(item, lookupVal);
        if (cmp === null) continue;
        if (cmp >= 0) {
          foundIndex = i;
        } else {
          break;
        }
      }
    }

    if (foundIndex === -1) return { error: '#N/A' };
    return { kind: 'decimal', value: String(foundIndex + 1) };
  }

  if (fn === 'INDEX') {
    if (node.args.length < 2 || node.args.length > 3) {
      return { error: '#VALUE!' };
    }
    const sourceRaw = evaluateRaw(node.args[0], 'matrix', depth + 1);
    if (isFormulaError(sourceRaw)) return sourceRaw;

    const rowVal = toScalar(evaluateRaw(node.args[1], 'scalar', depth + 1));
    if (isFormulaError(rowVal)) return rowVal;
    const rowScaled = scalarToScaled(rowVal);
    if (rowScaled === null || rowScaled % SCALE_FACTOR !== 0n) {
      return { error: '#VALUE!' };
    }
    const rowNum = Number(rowScaled / SCALE_FACTOR);

    let colNum: number | undefined;
    const colArg = node.args[2];
    if (colArg && colArg.kind !== 'omitted') {
      const colVal = toScalar(evaluateRaw(colArg, 'scalar', depth + 1));
      if (isFormulaError(colVal)) return colVal;
      const colScaled = scalarToScaled(colVal);
      if (colScaled === null || colScaled % SCALE_FACTOR !== 0n) {
        return { error: '#VALUE!' };
      }
      colNum = Number(colScaled / SCALE_FACTOR);
    }

    if (isFormulaMatrix(sourceRaw)) {
      if (rowNum <= 0) return { error: '#VALUE!' };
      if (colNum !== undefined && colNum <= 0) {
        return { error: '#VALUE!' };
      }
      if (sourceRaw.rowCount === 1 && colNum === undefined) {
        if (rowNum > sourceRaw.colCount) return { error: '#REF!' };
        return sourceRaw.rows[0]?.[rowNum - 1] ?? null;
      }
      const resolvedCol = colNum ?? (sourceRaw.colCount === 1 ? 1 : 0);
      if (resolvedCol <= 0) return { error: '#VALUE!' };
      if (rowNum > sourceRaw.rowCount || resolvedCol > sourceRaw.colCount) {
        return { error: '#REF!' };
      }
      return sourceRaw.rows[rowNum - 1]?.[resolvedCol - 1] ?? null;
    }

    if (Array.isArray(sourceRaw)) {
      if (rowNum <= 0) return { error: '#VALUE!' };
      if (colNum !== undefined && colNum !== 1) {
        return colNum <= 0 ? { error: '#VALUE!' } : { error: '#REF!' };
      }
      if (rowNum > sourceRaw.length) return { error: '#REF!' };
      return sourceRaw[rowNum - 1] ?? null;
    }

    return { error: '#VALUE!' };
  }

  if (fn === 'PMT') {
    if (node.args.length < 3 || node.args.length > 5) {
      return { error: '#VALUE!' };
    }
    const rateVal = toScalar(evaluateRaw(node.args[0], 'scalar', depth + 1));
    if (isFormulaError(rateVal)) return rateVal;
    const nperVal = toScalar(evaluateRaw(node.args[1], 'scalar', depth + 1));
    if (isFormulaError(nperVal)) return nperVal;
    const pvVal = toScalar(evaluateRaw(node.args[2], 'scalar', depth + 1));
    if (isFormulaError(pvVal)) return pvVal;

    let fvScaled = 0n;
    const fvArg = node.args[3];
    if (fvArg && fvArg.kind !== 'omitted') {
      const fvVal = toScalar(evaluateRaw(fvArg, 'scalar', depth + 1));
      if (isFormulaError(fvVal)) return fvVal;
      const parsedFv = scalarToScaled(fvVal);
      if (parsedFv === null) return { error: '#VALUE!' };
      fvScaled = parsedFv;
    }

    let typeScaled = 0n;
    const typeArg = node.args[4];
    if (typeArg && typeArg.kind !== 'omitted') {
      const typeVal = toScalar(evaluateRaw(typeArg, 'scalar', depth + 1));
      if (isFormulaError(typeVal)) return typeVal;
      const parsedType = scalarToScaled(typeVal);
      if (parsedType === null) return { error: '#VALUE!' };
      typeScaled = parsedType;
    }

    const rateScaled = scalarToScaled(rateVal);
    const nperScaled = scalarToScaled(nperVal);
    const pvScaled = scalarToScaled(pvVal);
    if (rateScaled === null || nperScaled === null || pvScaled === null) {
      return { error: '#VALUE!' };
    }
    return computePmtScaled(
      rateScaled,
      nperScaled,
      pvScaled,
      fvScaled,
      typeScaled,
      tick
    );
  }

  if (fn === 'UNIQUE') {
    if (node.args.length !== 1) return { error: '#VALUE!' };
    const raw = evaluateRaw(node.args[0], 'matrix', depth + 1);
    if (isFormulaError(raw)) return raw;
    const flat = flattenValues([raw], tick);
    const seen = new Set<string>();
    const unique: FormulaScalar[] = [];
    for (const item of flat) {
      tick();
      if (isFormulaError(item)) return item;
      if (item === null || item === '') continue;
      const key = scalarTypeTagKey(item);
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(item);
        if (unique.length > MAX_ARRAY_RESULT_LENGTH) {
          throw new BudgetError(
            `UNIQUE output exceeds ${MAX_ARRAY_RESULT_LENGTH} items`
          );
        }
      }
    }
    return unique;
  }

  if (fn === 'COUNTIF' || fn === 'SUMIF') {
    const minArgs = 2;
    const maxArgs = fn === 'SUMIF' ? 3 : 2;
    if (node.args.length < minArgs || node.args.length > maxArgs) {
      return { error: '#VALUE!' };
    }
    const rangeRaw = evaluateRaw(node.args[0], 'matrix', depth + 1);
    if (isFormulaError(rangeRaw)) return rangeRaw;
    const rangeList = extractPositionalList(rangeRaw);
    if (!rangeList) return { error: '#VALUE!' };

    const criteriaVal = toScalar(
      evaluateRaw(node.args[1], 'scalar', depth + 1)
    );
    if (isFormulaError(criteriaVal)) return criteriaVal;
    const criteriaSpec = parseCriteriaSpec(criteriaVal);

    let sumList: readonly FormulaScalar[] = rangeList;
    if (fn === 'SUMIF' && node.args[2] && node.args[2].kind !== 'omitted') {
      const sumRaw = evaluateRaw(node.args[2], 'matrix', depth + 1);
      if (isFormulaError(sumRaw)) return sumRaw;
      const extracted = extractPositionalList(sumRaw);
      if (!extracted || extracted.length !== rangeList.length) {
        return { error: '#VALUE!' };
      }
      sumList = extracted;
    }

    if (fn === 'COUNTIF') {
      let count = 0;
      for (const item of rangeList) {
        tick();
        if (matchesCriteria(item, criteriaSpec)) count += 1;
      }
      return { kind: 'decimal', value: String(count) };
    }

    let total = 0n;
    for (let i = 0; i < rangeList.length; i += 1) {
      tick();
      if (!matchesCriteria(rangeList[i], criteriaSpec)) continue;
      const sumItem = sumList[i];
      if (isFormulaError(sumItem)) return sumItem;
      if (sumItem === null || sumItem === '') continue;
      const s = scalarToScaled(sumItem);
      if (s !== null) total = addScaled(total, s);
    }
    return { kind: 'decimal', value: formatScaledDecimal(total) };
  }

  const isAggCall = AGGREGATE_FN_NAMES.has(fn);
  const argMode = isAggCall ? 'aggregate' : 'scalar';
  const evalArgsRaw = node.args.map((a) => evaluateRaw(a, argMode, depth + 1));
  for (const v of evalArgsRaw) {
    if (isFormulaError(v)) return v;
  }

  if (isAggCall) {
    const flat = flattenValues(evalArgsRaw, tick);
    return evaluateAggregate(fn, flat);
  }

  const evalArgs = evalArgsRaw.map(toScalar);
  for (const v of evalArgs) {
    if (isFormulaError(v)) return v;
  }

  switch (fn) {
    case 'ROUND': {
      const target = evalArgs[0];
      if (target === undefined) return { error: '#VALUE!' };
      const scaled = scalarToScaled(target);
      if (scaled === null) return { error: '#VALUE!' };
      const digitsScaled =
        evalArgs[1] !== undefined ? scalarToScaled(evalArgs[1]) : 0n;
      if (digitsScaled === null) return { error: '#VALUE!' };
      const digits = Number(digitsScaled / SCALE_FACTOR);
      return {
        kind: 'decimal',
        value: formatScaledDecimal(roundScaled(scaled, digits)),
      };
    }
    case 'ABS': {
      const target = evalArgs[0];
      if (target === undefined) return { error: '#VALUE!' };
      const scaled = scalarToScaled(target);
      if (scaled === null) return { error: '#VALUE!' };
      return {
        kind: 'decimal',
        value: formatScaledDecimal(scaled < 0n ? -scaled : scaled),
      };
    }
    case 'CONCAT': {
      let out = '';
      for (const item of flattenValues(evalArgsRaw, tick)) {
        out += formatFormulaScalar(item);
        if (out.length > maxConcat) {
          throw new BudgetError(`CONCAT output exceeds ${maxConcat} chars`);
        }
      }
      return out;
    }
    case 'LEN': {
      const target = evalArgs[0];
      if (Array.isArray(target)) {
        return { kind: 'decimal', value: String(target.length) };
      }
      return {
        kind: 'decimal',
        value: String(formatFormulaScalar(target ?? '').length),
      };
    }
    case 'LOWER': {
      return formatFormulaScalar(evalArgs[0] ?? '').toLowerCase();
    }
    case 'UPPER': {
      return formatFormulaScalar(evalArgs[0] ?? '').toUpperCase();
    }
    case 'CONTAINS': {
      const haystack = evalArgs[0] ?? '';
      const needle = formatFormulaScalar(evalArgs[1] ?? '');
      if (Array.isArray(haystack)) {
        return haystack.some(
          (item) =>
            formatFormulaScalar(item).toLowerCase() === needle.toLowerCase()
        );
      }
      return formatFormulaScalar(haystack)
        .toLowerCase()
        .includes(needle.toLowerCase());
    }
    case 'NUMBER': {
      const s = scalarToScaled(evalArgs[0] ?? null);
      return s === null
        ? { error: '#VALUE!' }
        : { kind: 'decimal', value: formatScaledDecimal(s) };
    }
    case 'STRING': {
      return formatFormulaScalar(evalArgs[0] ?? '');
    }
    default: {
      return { error: '#NAME?' };
    }
  }
}
