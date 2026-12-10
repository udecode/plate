import {
  DEFAULT_SENSITIVITY_LATTICE,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../core/sensitivity';
import type { EditorJsonValue } from '../../interfaces/json';
import type { DocId } from '../types';
import { WorkspaceQueryError } from './errors';
import {
  createAggregateGroupComparator,
  createIvmAggregate,
  encodeAggregateGroupKey,
  resolveGroupingMasks,
} from './ivm/aggregate';
import { encodeRecordPrimaryKey, readRecordRowField } from './ivm/values';
import {
  encodeJson1Path,
  type NormalizedGeneratedColumn,
  parseJsonFieldPath,
  quoteSqlStringLiteral,
} from './schema';
import {
  compileRecordFilterToSql,
  validateAggregateSpec,
} from './sql-compiler';
import type {
  QueryRecordRow,
  RecordAggregateGroup,
  RecordAggregateResult,
  RecordAggregateSpec,
  SqliteRow,
  SqliteValue,
} from './types';

export type CompiledAggregateQuery = Readonly<{
  computeExactFromFilteredRows: (
    rows: readonly SqliteRow[]
  ) => RecordAggregateResult;
  decodeRows: (rows: readonly SqliteRow[]) => RecordAggregateResult;
  filteredRowsParams: readonly SqliteValue[];
  filteredRowsSql: string;
  needsExactNumericFallback: (rows: readonly SqliteRow[]) => boolean;
  params: readonly SqliteValue[];
  sql: string;
}>;

const OVERFLOW_FALLBACK_THRESHOLD = 1e300;

const normalizeZero = (value: number): number => (value === 0 ? 0 : value);

const decodeRankedGroupKey = (
  rank: SqliteValue,
  numVal: SqliteValue,
  strVal: SqliteValue
): EditorJsonValue | undefined => {
  switch (rank) {
    case 0: {
      return undefined;
    }
    case 1: {
      return null;
    }
    case 2: {
      return false;
    }
    case 3: {
      return true;
    }
    case 4: {
      const num = typeof numVal === 'number' ? numVal : Number(numVal);

      return Number.isFinite(num) ? normalizeZero(num) : null;
    }
    case 5: {
      return typeof strVal === 'string' ? strVal : String(strVal ?? '');
    }
    case 6:
    case 7: {
      return typeof strVal === 'string'
        ? (JSON.parse(strVal) as EditorJsonValue)
        : null;
    }
    default: {
      return undefined;
    }
  }
};

const isTopLevelRecordField = (
  field: string
): field is 'docId' | 'recordId' | 'recordSet' =>
  field === 'docId' || field === 'recordSet' || field === 'recordId';

const topLevelColumnExpr = (
  field: 'docId' | 'recordId' | 'recordSet'
): string =>
  field === 'docId'
    ? 'r.doc_id'
    : field === 'recordSet'
      ? 'r.record_set'
      : 'r.record_id';

/**
 * Builds and decodes a typed SQLite `aggregateRecords` query supporting multi-key `groupBy`
 * and `ROLLUP` / `CUBE` / `GROUPING SETS` with single-bound `WITH __filtered AS (...)`,
 * exact empty-input parity (`HAVING COUNT(*) > 0` on multi-set grand totals), and exact
 * overflow-safe JS fallback when SQLite `SUM`/`AVG` approaches IEEE-754 limits.
 */
export const compileAggregateRecordsQuery = (
  spec: RecordAggregateSpec,
  options: Readonly<{
    clampLimit: (limit: number | undefined) => number;
    extraWheres?: ReadonlyArray<
      Readonly<{ params: readonly SqliteValue[]; sql: string }>
    >;
    generatedColumns: readonly NormalizedGeneratedColumn[];
    sensitivityLattice?: SensitivityLattice;
    tablePrefix: string;
  }>
): CompiledAggregateQuery => {
  validateAggregateSpec(spec);

  const p = options.tablePrefix;
  const groupBy = spec.groupBy ?? [];
  const dimCount = groupBy.length;
  const isPureUngrouped = dimCount === 0;
  const groupingMasks = resolveGroupingMasks(groupBy, spec.grouping);
  const lattice =
    spec.sensitivityLattice ??
    options.sensitivityLattice ??
    DEFAULT_SENSITIVITY_LATTICE;
  const whereParts: string[] = [];
  const whereParams: SqliteValue[] = [];

  for (const extra of options.extraWheres ?? []) {
    whereParts.push(extra.sql);
    whereParams.push(...extra.params);
  }

  if (spec.recordSet !== undefined) {
    whereParams.push(spec.recordSet);
    whereParts.push('(r.record_set = ? COLLATE BINARY)');
  }
  if (spec.docId !== undefined) {
    whereParams.push(spec.docId);
    whereParts.push('(r.doc_id = ? COLLATE BINARY)');
  }
  if (spec.where !== undefined) {
    const compiled = compileRecordFilterToSql(spec.where, {
      alias: 'r',
      generatedColumns: options.generatedColumns,
      tablePrefix: p,
    });

    whereParts.push(compiled.sql);
    whereParams.push(...compiled.params);
  }

  const whereSql =
    whereParts.length > 0 ? ` WHERE ${whereParts.join(' AND ')}` : '';
  const filteredCteBody = `SELECT r.doc_id, r.record_set, r.record_id, r.data_json, r.sensitivity_json, d.sensitivity_json AS doc_sensitivity_json FROM "${p}records" r LEFT JOIN "${p}docs" d ON d.doc_id = r.doc_id${whereSql}`;

  type MetricDecoder = Readonly<{
    as: string;
    fn: 'avg' | 'count' | 'countDistinct' | 'max' | 'min' | 'sum';
    hasNumericGuard: boolean;
    kind: 'json-minmax' | 'scalar';
  }>;

  const metricSelectExprs: string[] = [];
  const decoders: MetricDecoder[] = [];

  for (const [i, metric] of spec.aggregates.entries()) {
    const colAlias = `__m${i}`;

    if (metric.fn === 'count') {
      if (metric.field === undefined) {
        metricSelectExprs.push(`COUNT(*) AS "${colAlias}"`);
      } else if (isTopLevelRecordField(metric.field)) {
        metricSelectExprs.push(
          `COUNT(${topLevelColumnExpr(metric.field)}) AS "${colAlias}"`
        );
      } else {
        const pathLit = quoteSqlStringLiteral(
          encodeJson1Path(parseJsonFieldPath(metric.field, 'data.'))
        );

        metricSelectExprs.push(
          `COUNT(CASE WHEN json_type(r.data_json, ${pathLit}) IS NOT NULL THEN 1 END) AS "${colAlias}"`
        );
      }
      decoders.push({
        as: metric.as,
        fn: 'count',
        hasNumericGuard: false,
        kind: 'scalar',
      });
      continue;
    }

    if (metric.fn === 'countDistinct') {
      const { field } = metric;

      if (field === undefined) continue;
      if (isTopLevelRecordField(field)) {
        metricSelectExprs.push(
          `COUNT(DISTINCT ${topLevelColumnExpr(field)}) AS "${colAlias}"`
        );
      } else {
        const pathLit = quoteSqlStringLiteral(
          encodeJson1Path(parseJsonFieldPath(field, 'data.'))
        );

        metricSelectExprs.push(
          `COUNT(DISTINCT CASE json_type(r.data_json, ${pathLit}) ` +
            `WHEN 'null' THEN 'n' ` +
            `WHEN 'false' THEN 'b:0' ` +
            `WHEN 'true' THEN 'b:1' ` +
            `WHEN 'integer' THEN CAST(json_extract(r.data_json, ${pathLit}) AS REAL) ` +
            `WHEN 'real' THEN CAST(json_extract(r.data_json, ${pathLit}) AS REAL) ` +
            `WHEN 'text' THEN 's:' || json_extract(r.data_json, ${pathLit}) ` +
            `WHEN 'array' THEN 'a:' || json_extract(r.data_json, ${pathLit}) ` +
            `WHEN 'object' THEN 'o:' || json_extract(r.data_json, ${pathLit}) ` +
            `ELSE NULL END) AS "${colAlias}"`
        );
      }
      decoders.push({
        as: metric.as,
        fn: 'countDistinct',
        hasNumericGuard: false,
        kind: 'scalar',
      });
      continue;
    }

    const { field } = metric;

    if (field === undefined) continue;

    if (metric.fn === 'sum' || metric.fn === 'avg') {
      if (isTopLevelRecordField(field)) {
        metricSelectExprs.push(`NULL AS "${colAlias}"`);
        decoders.push({
          as: metric.as,
          fn: metric.fn,
          hasNumericGuard: false,
          kind: 'scalar',
        });
      } else {
        const pathLit = quoteSqlStringLiteral(
          encodeJson1Path(parseJsonFieldPath(field, 'data.'))
        );
        const aggFn = metric.fn === 'sum' ? 'SUM' : 'AVG';
        const numExpr = `CASE WHEN json_type(r.data_json, ${pathLit}) IN ('integer', 'real') THEN CAST(json_extract(r.data_json, ${pathLit}) AS REAL) ELSE NULL END`;

        metricSelectExprs.push(
          `${aggFn}(${numExpr}) AS "${colAlias}"`,
          `COUNT(${numExpr}) AS "${colAlias}_nc"`,
          `MAX(ABS(${numExpr})) AS "${colAlias}_maxabs"`
        );
        decoders.push({
          as: metric.as,
          fn: metric.fn,
          hasNumericGuard: true,
          kind: 'scalar',
        });
      }
      continue;
    }

    const aggFn = metric.fn === 'min' ? 'MIN' : 'MAX';

    if (isTopLevelRecordField(field)) {
      metricSelectExprs.push(
        `${aggFn}(${topLevelColumnExpr(field)} COLLATE BINARY) AS "${colAlias}"`
      );
      decoders.push({
        as: metric.as,
        fn: metric.fn,
        hasNumericGuard: false,
        kind: 'scalar',
      });
    } else {
      const pathLit = quoteSqlStringLiteral(
        encodeJson1Path(parseJsonFieldPath(field, 'data.'))
      );

      metricSelectExprs.push(
        `${aggFn}(CASE WHEN json_type(r.data_json, ${pathLit}) IN ('integer', 'real') THEN CAST(json_extract(r.data_json, ${pathLit}) AS REAL) ELSE NULL END) AS "${colAlias}_num"`,
        `${aggFn}(CASE WHEN json_type(r.data_json, ${pathLit}) = 'text' THEN json_extract(r.data_json, ${pathLit}) ELSE NULL END COLLATE BINARY) AS "${colAlias}_txt"`
      );
      decoders.push({
        as: metric.as,
        fn: metric.fn,
        hasNumericGuard: false,
        kind: 'json-minmax',
      });
    }
  }

  // Build one SELECT branch per grouping mask over the single-bound `__filtered` CTE.
  const branchSqls: string[] = [];

  for (const mask of groupingMasks) {
    const branchCols: string[] = [
      `${mask} AS __gmask`,
      'COUNT(*) AS __count',
      'json_group_array(DISTINCT r.sensitivity_json) AS __sens',
      'json_group_array(DISTINCT r.doc_sensitivity_json) AS __doc_sens',
    ];
    const branchGroupBy: string[] = [];

    for (let i = 0; i < dimCount; i += 1) {
      const isRolledUp = (mask & (1 << i)) !== 0;

      if (isRolledUp) {
        branchCols.push(
          `1 AS "__gr${i}"`,
          `NULL AS "__gn${i}"`,
          `NULL AS "__gs${i}"`
        );
        continue;
      }

      const field = groupBy[i];

      if (isTopLevelRecordField(field)) {
        const col = topLevelColumnExpr(field);

        branchCols.push(
          `5 AS "__gr${i}"`,
          `NULL AS "__gn${i}"`,
          `${col} AS "__gs${i}"`
        );
        branchGroupBy.push(`${col} COLLATE BINARY`);
      } else {
        const pathLit = quoteSqlStringLiteral(
          encodeJson1Path(parseJsonFieldPath(field, 'data.'))
        );

        branchCols.push(
          `CASE json_type(r.data_json, ${pathLit}) WHEN 'null' THEN 1 WHEN 'false' THEN 2 WHEN 'true' THEN 3 WHEN 'integer' THEN 4 WHEN 'real' THEN 4 WHEN 'text' THEN 5 WHEN 'array' THEN 6 WHEN 'object' THEN 7 ELSE 0 END AS "__gr${i}"`,
          `CASE WHEN json_type(r.data_json, ${pathLit}) IN ('integer', 'real') THEN CAST(json_extract(r.data_json, ${pathLit}) AS REAL) ELSE NULL END AS "__gn${i}"`,
          `CASE WHEN json_type(r.data_json, ${pathLit}) IN ('text', 'array', 'object') THEN json_extract(r.data_json, ${pathLit}) ELSE NULL END AS "__gs${i}"`
        );
        branchGroupBy.push(
          `"__gr${i}"`,
          `"__gn${i}"`,
          `"__gs${i}" COLLATE BINARY`
        );
      }
    }

    branchCols.push(...metricSelectExprs);
    const groupSql =
      branchGroupBy.length > 0 ? ` GROUP BY ${branchGroupBy.join(', ')}` : '';
    const havingSql =
      branchGroupBy.length === 0 && !isPureUngrouped
        ? ' HAVING COUNT(*) > 0'
        : '';

    branchSqls.push(
      `SELECT ${branchCols.join(', ')} FROM __filtered r${groupSql}${havingSql}`
    );
  }

  // Validate and compile ORDER BY (always ending with deterministic tie-breaker).
  const orderParts: string[] = [];
  const decoderByAlias = new Map(
    decoders.map((dec, idx) => [dec.as, { dec, idx }] as const)
  );
  const groupByIndex = new Map(
    groupBy.map((field, idx) => [field, idx] as const)
  );

  for (const order of spec.orderBy ?? []) {
    const dir = (order.direction ?? 'asc').toUpperCase();
    const nulls = order.nulls ?? 'last';

    if (dir !== 'ASC' && dir !== 'DESC') {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid aggregate orderBy direction "${String(order.direction)}".`
      );
    }
    if (nulls !== 'first' && nulls !== 'last') {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid aggregate orderBy nulls "${String(order.nulls)}".`
      );
    }
    const nullDir = nulls === 'first' ? 'DESC' : 'ASC';
    const dimIdx = groupByIndex.get(order.field);

    if (order.field === 'count') {
      orderParts.push(`__count ${dir}`);
    } else if (order.field === 'groupingMask') {
      orderParts.push(`__gmask ${dir}`);
    } else if (dimIdx !== undefined) {
      orderParts.push(
        `"__gr${dimIdx}" ${dir}`,
        `"__gn${dimIdx}" ${dir}`,
        `"__gs${dimIdx}" COLLATE BINARY ${dir}`
      );
    } else {
      const entry = decoderByAlias.get(order.field);

      if (!entry) {
        throw new WorkspaceQueryError(
          'invalid-query',
          `Unknown aggregate orderBy field "${order.field}".`
        );
      }
      const { dec, idx } = entry;

      if (dec.kind === 'json-minmax') {
        const numCol = `"__m${idx}_num"`;
        const txtCol = `"__m${idx}_txt"`;
        const rankExpr =
          dec.fn === 'max'
            ? `(CASE WHEN ${txtCol} IS NOT NULL THEN 2 WHEN ${numCol} IS NOT NULL THEN 1 ELSE 0 END)`
            : `(CASE WHEN ${numCol} IS NOT NULL THEN 1 WHEN ${txtCol} IS NOT NULL THEN 2 ELSE 0 END)`;
        const numOrderExpr =
          dec.fn === 'max'
            ? `(CASE WHEN ${txtCol} IS NOT NULL THEN NULL ELSE ${numCol} END)`
            : numCol;
        const txtOrderExpr =
          dec.fn === 'max'
            ? txtCol
            : `(CASE WHEN ${numCol} IS NOT NULL THEN NULL ELSE ${txtCol} END)`;

        orderParts.push(
          `(CASE WHEN ${numCol} IS NULL AND ${txtCol} IS NULL THEN 1 ELSE 0 END) ${nullDir}`,
          `${rankExpr} ${dir}`,
          `${numOrderExpr} ${dir}`,
          `${txtOrderExpr} COLLATE BINARY ${dir}`
        );
      } else {
        orderParts.push(
          `("__m${idx}" IS NULL) ${nullDir}`,
          `"__m${idx}" ${dir}`
        );
      }
    }
  }

  // Deterministic tie-breaker matching IVM: (groupingMask ASC, groupKeys[0] ASC, ...).
  orderParts.push('__gmask ASC');
  for (let i = 0; i < dimCount; i += 1) {
    orderParts.push(
      `"__gr${i}" ASC`,
      `"__gn${i}" ASC`,
      `"__gs${i}" COLLATE BINARY ASC`
    );
  }

  const orderBySql = ` ORDER BY ${orderParts.join(', ')}`;
  const clampedLimit =
    spec.limit !== undefined ? options.clampLimit(spec.limit) : undefined;
  const limitSql = clampedLimit !== undefined ? ` LIMIT ${clampedLimit}` : '';

  const bodySql =
    branchSqls.length === 1
      ? `SELECT * FROM (${branchSqls[0]}) AS __agg${orderBySql}${limitSql}`
      : `SELECT * FROM (${branchSqls.join(' UNION ALL ')}) AS __agg${orderBySql}${limitSql}`;
  const sql = `WITH __filtered AS (${filteredCteBody}) ${bodySql}`;
  const params = Object.freeze([...whereParams]);

  const needsExactNumericFallback = (rows: readonly SqliteRow[]): boolean => {
    for (const row of rows) {
      for (const [i, dec] of decoders.entries()) {
        if (!dec.hasNumericGuard) continue;
        const raw = row[`__m${i}`] ?? null;
        const nc = Number(row[`__m${i}_nc`] ?? 0);
        const maxAbs = row[`__m${i}_maxabs`];

        if (typeof raw === 'number' && !Number.isFinite(raw)) {
          return true;
        }
        if (raw === null && nc > 0) {
          return true;
        }
        if (
          typeof maxAbs === 'number' &&
          (!Number.isFinite(maxAbs) || maxAbs >= OVERFLOW_FALLBACK_THRESHOLD)
        ) {
          return true;
        }
      }
    }

    return false;
  };

  const computeExactFromFilteredRows = (
    rawRows: readonly SqliteRow[]
  ): RecordAggregateResult => {
    const aggOp = createIvmAggregate<QueryRecordRow>({
      aggregates: spec.aggregates.map((metric) => {
        const metricField = metric.field;

        return {
          as: metric.as,
          fn: metric.fn,
          read:
            metricField !== undefined
              ? (row) => {
                  const found = readRecordRowField(row, metricField);

                  return found.present
                    ? { present: true, value: found.value }
                    : { present: false };
                }
              : undefined,
        };
      }),
      groupBy: groupBy.map((field) => (row) => {
        const found = readRecordRowField(row, field);

        return found.present ? found.value : undefined;
      }),
      groupingMasks,
      sensitivity: {
        lattice,
        readLabel: (row) => row.sensitivity,
      },
    });

    const delta = rawRows.map((row) => {
      const docId = String(row.doc_id) as DocId;
      const recordSet = String(row.record_set);
      const recordId = String(row.record_id);
      const parsed =
        typeof row.data_json === 'string'
          ? (JSON.parse(row.data_json) as Record<string, EditorJsonValue>)
          : {};
      let rowSens: SensitivityLabel | undefined;

      for (const rawSens of [row.sensitivity_json, row.doc_sensitivity_json]) {
        if (typeof rawSens !== 'string' || rawSens.length === 0) continue;
        try {
          const parsedLabel = lattice.normalize(JSON.parse(rawSens));

          rowSens = rowSens ? lattice.join(rowSens, parsedLabel) : parsedLabel;
        } catch {
          rowSens = lattice.top;
        }
      }
      const rec: QueryRecordRow = {
        data: parsed,
        docId,
        recordId,
        recordSet,
        ...(rowSens ? { sensitivity: rowSens } : {}),
      };

      return {
        key: encodeRecordPrimaryKey(docId, recordSet, recordId),
        row: rec,
        weight: 1,
      };
    });

    const active = new Map<string, RecordAggregateGroup>();

    for (const change of aggOp.initialSnapshot()) {
      if (change.weight > 0) active.set(change.key, change.row);
    }
    for (const change of aggOp.step(delta)) {
      if (change.weight < 0) active.delete(change.key);
      else if (change.weight > 0) active.set(change.key, change.row);
    }

    const comparator = createAggregateGroupComparator(
      groupBy,
      spec.orderBy ?? []
    );
    const sorted = [...active.values()].sort(comparator);
    const limited =
      clampedLimit !== undefined ? sorted.slice(0, clampedLimit) : sorted;

    return Object.freeze({ groups: Object.freeze(limited) });
  };

  return Object.freeze({
    computeExactFromFilteredRows,
    decodeRows: (rows) => {
      const groups: RecordAggregateGroup[] = rows.map((row) => {
        const metrics: Record<string, EditorJsonValue | null> = {};

        for (const [i, dec] of decoders.entries()) {
          if (dec.kind === 'scalar') {
            const raw = row[`__m${i}`] ?? null;

            metrics[dec.as] =
              typeof raw === 'number'
                ? Number.isFinite(raw)
                  ? normalizeZero(raw)
                  : null
                : typeof raw === 'string'
                  ? raw
                  : null;
          } else {
            const numVal = row[`__m${i}_num`] ?? null;
            const txtVal = row[`__m${i}_txt`] ?? null;
            const safeNum =
              typeof numVal === 'number' && Number.isFinite(numVal)
                ? normalizeZero(numVal)
                : null;

            metrics[dec.as] =
              dec.fn === 'max'
                ? typeof txtVal === 'string'
                  ? txtVal
                  : safeNum
                : safeNum !== null
                  ? safeNum
                  : typeof txtVal === 'string'
                    ? txtVal
                    : null;
          }
        }

        const groupingMask = Number(row.__gmask ?? 0);
        let missingMask = 0;
        const rawValues: Array<EditorJsonValue | undefined> = [];
        const groupKeys: Array<EditorJsonValue | null> = [];

        for (let i = 0; i < dimCount; i += 1) {
          if ((groupingMask & (1 << i)) !== 0) {
            rawValues.push(undefined);
            groupKeys.push(null);
          } else {
            const val = decodeRankedGroupKey(
              row[`__gr${i}`] ?? 0,
              row[`__gn${i}`] ?? null,
              row[`__gs${i}`] ?? null
            );

            rawValues.push(val);
            if (val === undefined) {
              missingMask |= 1 << i;
              groupKeys.push(null);
            } else {
              groupKeys.push(val);
            }
          }
        }

        const key = encodeAggregateGroupKey(groupingMask, rawValues);

        let groupSensitivity: SensitivityLabel | undefined;

        for (const rawArr of [row.__sens, row.__doc_sens]) {
          if (typeof rawArr !== 'string') continue;
          try {
            const arr = JSON.parse(rawArr) as unknown[];

            for (const entry of arr) {
              if (typeof entry !== 'string' || entry.length === 0) continue;
              const parsed = lattice.normalize(JSON.parse(entry));

              groupSensitivity = groupSensitivity
                ? lattice.join(groupSensitivity, parsed)
                : parsed;
            }
          } catch {
            groupSensitivity = lattice.top;
          }
        }

        return Object.freeze({
          count: Number(row.__count ?? 0),
          groupKeys: Object.freeze(groupKeys),
          groupingMask,
          key,
          metrics: Object.freeze(metrics),
          missingMask,
          ...(groupSensitivity ? { sensitivity: groupSensitivity } : {}),
        });
      });

      return Object.freeze({ groups: Object.freeze(groups) });
    },
    filteredRowsParams: params,
    filteredRowsSql: filteredCteBody,
    needsExactNumericFallback,
    params,
    sql,
  });
};
