import { summaryNamed } from './functions';
import { compareCodeUnits, pushTo } from './records/records/aggregation';
import { extractViewDependencies } from './records/records/bases-schema';
import type {
  BasesBoardGroup,
  BasesEvalOptions,
  BasesEvaluatedRow,
  BasesFilterNode,
  BasesQueryResult,
  BasesQuerySpec,
  BasesViewSpec,
  WorkspaceRecord,
} from './records/records/bases-types';
import { evaluateFormula } from './records/records/evaluate';
import { guessedFields } from './records/records/projection';
import {
  fileProperty,
  formatFormulaScalar,
  isBlockedPropertyKey,
  isTruthy,
  normalizeCanonicalScalar,
  toValue,
  type FormulaEvalContext,
  type FormulaScalar,
} from './records/records/scalars';
import { compareValues } from './values';

type Values = Readonly<Record<string, FormulaScalar>>;

const KEY = /^(file|formula|note)\.([^]*)$/;
const propertyOf = (
  { properties }: WorkspaceRecord,
  name: string
): FormulaScalar =>
  Object.hasOwn(properties, name) && !isBlockedPropertyKey(name)
    ? normalizeCanonicalScalar(properties[name])
    : null;
function read(
  record: WorkspaceRecord,
  formulas: Values,
  key: string
): FormulaScalar {
  const [, root, name = key] = KEY.exec(key) ?? [];
  if (root === 'file') return fileProperty(record.file, name);
  if (root !== 'formula') return propertyOf(record, name);
  return Object.hasOwn(formulas, name) ? (formulas[name] ?? null) : null;
}

function columnsOf(
  spec: BasesQuerySpec,
  view: BasesViewSpec,
  records: readonly WorkspaceRecord[],
  isEmptyWithoutOrder = false
): readonly string[] {
  if (view.order?.length) return [...new Set(view.order)];
  if (isEmptyWithoutOrder) return [];
  const columns = new Set(['file.name']);
  for (const { properties } of records) {
    for (const key of Object.keys(properties)) columns.add(key);
  }
  for (const name of Object.keys(spec.formulas ?? {})) {
    columns.add(`formula.${name}`);
  }
  return [...columns];
}
function labelOf({ properties = {} }: BasesQuerySpec, key: string): string {
  const meta = Object.hasOwn(properties, key) ? properties[key] : undefined;
  if (meta?.displayName) return meta.displayName;
  if (key === 'file.name') return 'Name';
  const [, root, name] = KEY.exec(key) ?? [];
  return root === 'file' || root === 'formula' ? name : key;
}

/** Evaluates bases query from `spec`, `records`, `options` deterministically in the records formula and workbook engine. */
export function evaluateBasesQuery(
  spec: BasesQuerySpec,
  records: readonly WorkspaceRecord[],
  options: BasesEvalOptions = {}
): BasesQueryResult {
  const { currentRecord = null, limits, viewName } = options;
  const sources = spec.formulas ?? {};
  const view: BasesViewSpec = (viewName
    ? spec.views.find(({ name }) => name === viewName)
    : undefined) ??
    spec.views[0] ?? { name: 'Table', type: 'table' };

  const contextOf = (
    record: WorkspaceRecord,
    formulas: Values,
    resolveFormula: (name: string) => FormulaScalar
  ): FormulaEvalContext => ({
    currentFile: currentRecord?.file ?? null,
    file: record.file,
    resolveField: (name) => read(record, formulas, name),
    resolveFormula,
    resolveThis: ([root = '', name]) => {
      if (!currentRecord) return null;
      if (root === 'file' && name) {
        return fileProperty(currentRecord.file, name);
      }
      const isProperty = root === 'properties' && name;
      return propertyOf(currentRecord, isProperty ? name : root);
    },
  });
  const runFormulas = (record: WorkspaceRecord): Values => {
    const results: Record<string, FormulaScalar> = {
      ...options.precomputedFormulas?.get(record),
    };
    const running = new Set<string>();
    const resolve = (name: string): FormulaScalar => {
      if (Object.hasOwn(results, name)) return results[name] ?? null;
      if (!Object.hasOwn(sources, name)) return { error: '#NAME?' };
      if (running.has(name)) return { error: '#CYCLE!' };
      running.add(name);
      const context = contextOf(record, results, resolve);
      const { value } = evaluateFormula(sources[name], context, limits);
      running.delete(name);
      results[name] = value;
      return value;
    };
    for (const name of Object.keys(sources)) resolve(name);
    return results;
  };
  const passes = (
    filter: BasesFilterNode | undefined,
    context: FormulaEvalContext
  ): boolean => {
    if (!filter) return true;
    if (typeof filter === 'string') {
      return isTruthy(evaluateFormula(filter, context, limits).value);
    }
    if ('and' in filter) {
      return filter.and.every((item) => passes(item, context));
    }
    if ('or' in filter) return filter.or.some((item) => passes(item, context));
    return !filter.not.some((item) => passes(item, context));
  };

  const columns = columnsOf(spec, view, records, options.explicitEmptyOrder);
  const columnLabels: Record<string, string> = Object.create(null);
  for (const key of columns) {
    if (!isBlockedPropertyKey(key)) columnLabels[key] = labelOf(spec, key);
  }
  // A sort, a group, a summary and a chart can read a field that no column shows.
  const fields = new Set([
    ...columns,
    ...extractViewDependencies(view),
    ...guessedFields(view),
  ]);
  const query = options.search?.trim().toLowerCase() ?? '';
  const matched: BasesEvaluatedRow[] = [];
  for (const record of records) {
    const formulas = runFormulas(record);
    const context = contextOf(record, formulas, (name) =>
      Object.hasOwn(formulas, name)
        ? (formulas[name] ?? null)
        : { error: '#NAME?' }
    );
    if (!passes(spec.filters, context) || !passes(view.filters, context)) {
      continue;
    }
    const hasQuery = (key: string) =>
      formatFormulaScalar(read(record, formulas, key))
        .toLowerCase()
        .includes(query);
    if (query && !(options.searchFields ?? columns).some(hasQuery)) continue;
    const values: Record<string, FormulaScalar> = {};
    for (const key of fields) values[key] = read(record, formulas, key);
    matched.push({ file: record.file, formulas, id: record.id, values });
  }

  const rules = view.sort ?? [];
  const keys = new Map(
    matched.map((row) => [
      row,
      rules.map(({ property }) => toValue(row.values[property] ?? null)),
    ])
  );
  const compareRows = (a: BasesEvaluatedRow, b: BasesEvaluatedRow) => {
    const [x = [], y = []] = [keys.get(a), keys.get(b)];
    for (const [at, { direction }] of rules.entries()) {
      const side = compareValues(x[at], y[at]);
      if (side !== 0) return direction === 'desc' ? -side : side;
    }
    return compareCodeUnits(a.id, b.id);
  };
  const sorted = rules.length > 0 ? matched.sort(compareRows) : matched;
  const limited = sorted.slice(0, view.limit);
  const rows = limited.map((row) => {
    const values: Record<string, FormulaScalar> = {};
    for (const key of columns) values[key] = row.values[key] ?? null;
    return { ...row, values };
  });

  const groups = new Map<string, BasesEvaluatedRow[]>();
  if (view.groupBy || view.type === 'board') {
    const key =
      view.groupBy?.property ??
      columns.find((name) => name === 'status' || name === 'stage') ??
      columns[1] ??
      'file.folder';
    for (const [at, { values }] of limited.entries()) {
      const label = formatFormulaScalar(values[key] ?? null);
      pushTo(groups, label || 'Uncategorized', rows[at]);
    }
  }
  const sign = view.groupBy?.direction === 'desc' ? -1 : 1;
  const summaries: Record<string, FormulaScalar> = {};
  for (const [key, name] of Object.entries(view.summaries ?? {})) {
    const values = limited.map((row) => row.values[key] ?? null);
    const custom = spec.summaries ?? {};
    const other = Object.hasOwn(custom, name) ? custom[name] : name;
    // No formula function is called AVERAGE.
    const known = name.trim().replace(/^average$/i, 'AVG');
    const source = summaryNamed(known) ? `${known}(values)` : other;
    summaries[key] = evaluateFormula(
      source,
      { resolveField: (field) => (field === 'values' ? values : null) },
      limits
    ).value;
  }
  return {
    columnLabels,
    columns,
    diagnostics: [],
    groups: [...groups]
      .sort(([a], [b]) => compareCodeUnits(a, b) * sign)
      .map(([key, group]): BasesBoardGroup => ({
        key,
        label: key,
        rows: group,
      })),
    projectionRows: limited,
    rows,
    summaries,
    totalMatched: matched.length,
    view,
  };
}
