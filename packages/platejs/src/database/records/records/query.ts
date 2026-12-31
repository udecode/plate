import { extractViewDependencies } from './bases-schema';
import type {
  BasesBoardGroup,
  BasesEvalOptions,
  BasesEvaluatedRow,
  BasesFilterNode,
  BasesQueryResult,
  BasesQuerySpec,
  WorkspaceRecord,
} from './bases-types';
import { evaluateFormula } from './evaluate';
import {
  CALENDAR_DATE_CANDIDATES,
  CALENDAR_END_CANDIDATES,
  TIMELINE_COLOR_CANDIDATES,
  TIMELINE_DEP_CANDIDATES,
  TIMELINE_END_CANDIDATES,
  TIMELINE_MILESTONE_CANDIDATES,
  TIMELINE_START_CANDIDATES,
} from './projection';
import {
  compareScalars,
  formatFormulaScalar,
  isBlockedPropertyKey,
  normalizeCanonicalScalar,
  readFileMetaProperty,
  toBoolean,
  type FormulaScalar,
} from './scalars';

function readRecordValue(
  record: WorkspaceRecord,
  formulas: Readonly<Record<string, FormulaScalar>>,
  key: string
): FormulaScalar {
  if (key.startsWith('formula.')) {
    const fName = key.slice('formula.'.length);
    return Object.hasOwn(formulas, fName) ? (formulas[fName] ?? null) : null;
  }
  if (key.startsWith('file.')) {
    return readFileMetaProperty(record.file, key.slice('file.'.length));
  }
  const propKey = key.startsWith('note.') ? key.slice('note.'.length) : key;
  if (isBlockedPropertyKey(propKey)) return null;
  if (!Object.hasOwn(record.properties, propKey)) return null;
  return normalizeCanonicalScalar(record.properties[propKey]);
}

/** Evaluates bases query from `spec`, `records`, `options` deterministically in the records formula and workbook engine. */
export function evaluateBasesQuery(
  spec: BasesQuerySpec,
  records: readonly WorkspaceRecord[],
  options?: BasesEvalOptions
): BasesQueryResult {
  const specFormulas = spec.formulas ?? {};
  const specProperties = spec.properties ?? {};
  const specSummaries = spec.summaries ?? {};
  const view = (options?.viewName
    ? spec.views.find((v) => v.name === options.viewName)
    : undefined) ??
    spec.views[0] ?? { name: 'Table', type: 'table' as const };

  const diagnostics: string[] = [];
  const currentRecord = options?.currentRecord ?? null;

  const evalRecordFormulas = (
    record: WorkspaceRecord
  ): Record<string, FormulaScalar> => {
    const precomputed = options?.precomputedFormulas?.get(record);
    const results: Record<string, FormulaScalar> = precomputed
      ? { ...precomputed }
      : {};
    const visiting = new Set<string>();

    const resolveThis = (path: readonly string[]): FormulaScalar => {
      if (!currentRecord) return null;
      if (path[0] === 'file' && path[1]) {
        return readFileMetaProperty(currentRecord.file, path[1]);
      }
      if (path[0] === 'properties' && path[1]) {
        return Object.hasOwn(currentRecord.properties, path[1])
          ? normalizeCanonicalScalar(currentRecord.properties[path[1]])
          : null;
      }
      if (path[0] && Object.hasOwn(currentRecord.properties, path[0])) {
        return normalizeCanonicalScalar(currentRecord.properties[path[0]]);
      }
      return null;
    };

    const resolveFormulaByName = (name: string): FormulaScalar => {
      if (Object.hasOwn(results, name)) return results[name] ?? null;
      if (!Object.hasOwn(specFormulas, name)) return { error: '#NAME?' };
      if (visiting.has(name)) return { error: '#CYCLE!' };
      visiting.add(name);
      const expr = specFormulas[name] ?? '';
      const res = evaluateFormula(
        expr,
        {
          currentFile: currentRecord?.file ?? null,
          file: record.file,
          resolveField: (fieldName) =>
            readRecordValue(record, results, fieldName),
          resolveFormula: resolveFormulaByName,
          resolveThis,
        },
        options?.limits
      );
      visiting.delete(name);
      results[name] = res.value;
      return res.value;
    };

    for (const fName of Object.keys(specFormulas)) {
      resolveFormulaByName(fName);
    }
    return results;
  };

  const matchesFilter = (
    filter: BasesFilterNode | undefined,
    record: WorkspaceRecord,
    formulas: Readonly<Record<string, FormulaScalar>>
  ): boolean => {
    if (!filter) return true;
    if (typeof filter === 'string') {
      const res = evaluateFormula(
        filter,
        {
          currentFile: currentRecord?.file ?? null,
          file: record.file,
          resolveField: (fieldName) =>
            readRecordValue(record, formulas, fieldName),
          resolveFormula: (fName) =>
            Object.hasOwn(formulas, fName)
              ? (formulas[fName] ?? null)
              : { error: '#NAME?' },
          resolveThis: (path) => {
            if (!currentRecord) return null;
            if (path[0] === 'file' && path[1]) {
              return readFileMetaProperty(currentRecord.file, path[1]);
            }
            const propKey =
              path[0] === 'properties' && path[1] ? path[1] : (path[0] ?? '');
            if (propKey && Object.hasOwn(currentRecord.properties, propKey)) {
              return normalizeCanonicalScalar(
                currentRecord.properties[propKey]
              );
            }
            return null;
          },
        },
        options?.limits
      );
      return toBoolean(res.value);
    }
    if ('and' in filter) {
      return filter.and.every((child) =>
        matchesFilter(child, record, formulas)
      );
    }
    if ('or' in filter) {
      return filter.or.some((child) => matchesFilter(child, record, formulas));
    }
    return !filter.not.some((child) => matchesFilter(child, record, formulas));
  };

  // Determine ordered columns.
  const columns: string[] = [];
  const seenCols = new Set<string>();
  const addCol = (col: string) => {
    if (!seenCols.has(col)) {
      seenCols.add(col);
      columns.push(col);
    }
  };
  if (view.order && view.order.length > 0) {
    for (const col of view.order) addCol(col);
  } else if (!options?.explicitEmptyOrder) {
    addCol('file.name');
    for (const record of records) {
      for (const key of Object.keys(record.properties)) addCol(key);
    }
    for (const fName of Object.keys(specFormulas)) {
      addCol(`formula.${fName}`);
    }
  }

  const columnLabels = Object.create(null) as Record<string, string>;
  for (const col of columns) {
    if (isBlockedPropertyKey(col)) continue;
    const customLabel = Object.hasOwn(specProperties, col)
      ? specProperties[col]?.displayName
      : undefined;
    if (customLabel) {
      columnLabels[col] = customLabel;
    } else if (col === 'file.name') {
      columnLabels[col] = 'Name';
    } else if (col.startsWith('formula.')) {
      columnLabels[col] = col.slice('formula.'.length);
    } else if (col.startsWith('file.')) {
      columnLabels[col] = col.slice('file.'.length);
    } else {
      columnLabels[col] = col;
    }
  }

  const searchLower = options?.search?.trim().toLowerCase() ?? '';
  const matched: BasesEvaluatedRow[] = [];

  for (const record of records) {
    const formulas = evalRecordFormulas(record);
    if (!matchesFilter(spec.filters, record, formulas)) continue;
    if (!matchesFilter(view.filters, record, formulas)) continue;

    const values: Record<string, FormulaScalar> = {};
    for (const col of columns) {
      values[col] = readRecordValue(record, formulas, col);
    }
    // Include sort/groupBy/summary and dataviz view config properties before projecting display columns.
    const extraKeys = new Set<string>(extractViewDependencies(view));
    if (view.type === 'timeline') {
      if (!view.timeline?.startField) {
        for (const fallback of TIMELINE_START_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.timeline?.endField) {
        for (const fallback of TIMELINE_END_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.timeline?.dependencyField) {
        for (const fallback of TIMELINE_DEP_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.timeline?.colorField) {
        for (const fallback of TIMELINE_COLOR_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.timeline?.milestoneField) {
        for (const fallback of TIMELINE_MILESTONE_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
    }
    if (view.type === 'calendar') {
      if (!view.calendar?.dateField) {
        for (const fallback of CALENDAR_DATE_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.calendar?.endDateField) {
        for (const fallback of CALENDAR_END_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
    }
    if (view.type === 'gallery' && !view.gallery?.coverField) {
      for (const fallback of ['cover', 'image', 'thumbnail', 'avatar']) {
        extraKeys.add(fallback);
      }
    }
    for (const key of extraKeys) {
      if (!Object.hasOwn(values, key)) {
        values[key] = readRecordValue(record, formulas, key);
      }
    }

    if (searchLower) {
      const fieldsToSearch = options?.searchFields ?? columns;
      const hit = fieldsToSearch.some((field) => {
        const val = Object.hasOwn(values, field)
          ? (values[field] ?? null)
          : readRecordValue(record, formulas, field);
        return formatFormulaScalar(val).toLowerCase().includes(searchLower);
      });
      if (!hit) continue;
    }

    matched.push({
      file: record.file,
      formulas,
      id: record.id,
      values,
    });
  }

  const totalMatched = matched.length;

  const sortRules = view.sort;
  if (sortRules && sortRules.length > 0) {
    matched.sort((a, b) => {
      for (const rule of sortRules) {
        const av = a.values[rule.property] ?? null;
        const bv = b.values[rule.property] ?? null;
        const cmp = compareScalars(av, bv) ?? 0;
        if (cmp !== 0) return rule.direction === 'desc' ? -cmp : cmp;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }

  const limited =
    view.limit !== undefined ? matched.slice(0, view.limit) : matched;

  // Strip temporary sort/groupBy keys that are not in visible `columns`.
  const finalRows: BasesEvaluatedRow[] = limited.map((row) => {
    const projected: Record<string, FormulaScalar> = {};
    for (const col of columns) {
      projected[col] = row.values[col] ?? null;
    }
    return {
      file: row.file,
      formulas: row.formulas,
      id: row.id,
      values: projected,
    };
  });

  // Build board groups if groupBy is set or view.type === 'board'.
  const groups: BasesBoardGroup[] = [];
  if (view.groupBy || view.type === 'board') {
    const groupProp =
      view.groupBy?.property ??
      columns.find((c) => c === 'status' || c === 'stage') ??
      columns[1] ??
      'file.folder';
    const groupMap = new Map<string, BasesEvaluatedRow[]>();
    for (let i = 0; i < limited.length; i += 1) {
      const rawVal = limited[i].values[groupProp] ?? null;
      const label = formatFormulaScalar(rawVal) || 'Uncategorized';
      const bucket = groupMap.get(label) ?? [];
      bucket.push(finalRows[i]);
      groupMap.set(label, bucket);
    }
    const keys = [...groupMap.keys()].sort((a, b) =>
      view.groupBy?.direction === 'desc'
        ? b < a
          ? -1
          : b > a
            ? 1
            : 0
        : a < b
          ? -1
          : a > b
            ? 1
            : 0
    );
    for (const key of keys) {
      groups.push({ key, label: key, rows: groupMap.get(key) ?? [] });
    }
  }

  // Evaluate column summaries against pre-projection limited rows so non-ordered columns work.
  const summaries: Record<string, FormulaScalar> = {};
  if (view.summaries) {
    for (const [col, summaryRef] of Object.entries(view.summaries)) {
      const colValues = limited.map((r) => r.values[col] ?? null);
      const upper = summaryRef.trim().toUpperCase();
      let summaryExpr = summaryRef;
      if (
        upper === 'SUM' ||
        upper === 'AVG' ||
        upper === 'AVERAGE' ||
        upper === 'MEAN' ||
        upper === 'MIN' ||
        upper === 'MAX' ||
        upper === 'COUNT'
      ) {
        const fn = upper === 'AVERAGE' ? 'AVG' : upper;
        summaryExpr = `${fn}(values)`;
      } else if (Object.hasOwn(specSummaries, summaryRef)) {
        summaryExpr = specSummaries[summaryRef] ?? summaryRef;
      }
      const res = evaluateFormula(
        summaryExpr,
        { resolveField: (name) => (name === 'values' ? colValues : null) },
        options?.limits
      );
      summaries[col] = res.value;
    }
  }

  return {
    columnLabels,
    columns,
    diagnostics,
    groups,
    projectionRows: limited,
    rows: finalRows,
    summaries,
    totalMatched,
    view,
  };
}
