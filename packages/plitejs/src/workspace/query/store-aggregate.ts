import type { EditorJsonValue } from '../../interfaces/json';
import { WorkspaceQueryError } from './errors';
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
  RecordAggregateGroup,
  RecordAggregateResult,
  RecordAggregateSpec,
  SqliteRow,
  SqliteValue,
} from './types';

export type CompiledAggregateQuery = Readonly<{
  decodeRows: (rows: readonly SqliteRow[]) => RecordAggregateResult;
  params: readonly SqliteValue[];
  sql: string;
}>;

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
      return typeof numVal === 'number' ? numVal : Number(numVal);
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

/** Builds and decodes a typed SQLite `aggregateRecords` query (`GROUP BY` with unified numeric/text ordering). */
export const compileAggregateRecordsQuery = (
  spec: RecordAggregateSpec,
  options: Readonly<{
    clampLimit: (limit: number | undefined) => number;
    generatedColumns: readonly NormalizedGeneratedColumn[];
    tablePrefix: string;
  }>
): CompiledAggregateQuery => {
  validateAggregateSpec(spec);

  const p = options.tablePrefix;
  const whereParts: string[] = [];
  const whereParams: SqliteValue[] = [];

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

  const selectCols: string[] = ['COUNT(*) AS __count'];
  const selectParams: SqliteValue[] = [];
  const groupByParts: string[] = [];
  let groupMode: 'json' | 'none' | 'top' = 'none';

  if (spec.groupBy !== undefined) {
    if (
      spec.groupBy === 'docId' ||
      spec.groupBy === 'recordSet' ||
      spec.groupBy === 'recordId'
    ) {
      groupMode = 'top';
      const col =
        spec.groupBy === 'docId'
          ? 'r.doc_id'
          : spec.groupBy === 'recordSet'
            ? 'r.record_set'
            : 'r.record_id';

      selectCols.push('5 AS __gr', 'NULL AS __gn', `${col} AS __gs`);
      groupByParts.push(`${col} COLLATE BINARY`);
    } else {
      groupMode = 'json';
      const pathLit = quoteSqlStringLiteral(
        encodeJson1Path(parseJsonFieldPath(spec.groupBy, 'data.'))
      );

      selectCols.push(
        `CASE json_type(r.data_json, ${pathLit}) WHEN 'null' THEN 1 WHEN 'false' THEN 2 WHEN 'true' THEN 3 WHEN 'integer' THEN 4 WHEN 'real' THEN 4 WHEN 'text' THEN 5 WHEN 'array' THEN 6 WHEN 'object' THEN 7 ELSE 0 END AS __gr`,
        `CASE WHEN json_type(r.data_json, ${pathLit}) IN ('integer', 'real') THEN CAST(json_extract(r.data_json, ${pathLit}) AS REAL) ELSE NULL END AS __gn`,
        `CASE WHEN json_type(r.data_json, ${pathLit}) IN ('text', 'array', 'object') THEN json_extract(r.data_json, ${pathLit}) ELSE NULL END AS __gs`
      );
      groupByParts.push('__gr', '__gn', '__gs COLLATE BINARY');
    }
  }

  type MetricDecoder = Readonly<{
    as: string;
    fn: 'avg' | 'count' | 'countDistinct' | 'max' | 'min' | 'sum';
    kind: 'json-minmax' | 'scalar';
  }>;
  const decoders: MetricDecoder[] = [];

  for (const [i, metric] of spec.aggregates.entries()) {
    const colAlias = `__m${i}`;

    if (metric.fn === 'count') {
      if (metric.field === undefined) {
        selectCols.push(`COUNT(*) AS "${colAlias}"`);
      } else if (
        metric.field === 'docId' ||
        metric.field === 'recordSet' ||
        metric.field === 'recordId'
      ) {
        const col =
          metric.field === 'docId'
            ? 'r.doc_id'
            : metric.field === 'recordSet'
              ? 'r.record_set'
              : 'r.record_id';

        selectCols.push(`COUNT(${col}) AS "${colAlias}"`);
      } else {
        const jp = encodeJson1Path(parseJsonFieldPath(metric.field, 'data.'));

        selectCols.push(
          `COUNT(CASE WHEN json_type(r.data_json, ?) IS NOT NULL THEN 1 END) AS "${colAlias}"`
        );
        selectParams.push(jp);
      }
      decoders.push({ as: metric.as, fn: 'count', kind: 'scalar' });
      continue;
    }

    if (metric.fn === 'countDistinct') {
      const { field } = metric;

      if (field === undefined) continue;
      if (field === 'docId' || field === 'recordSet' || field === 'recordId') {
        const col =
          field === 'docId'
            ? 'r.doc_id'
            : field === 'recordSet'
              ? 'r.record_set'
              : 'r.record_id';

        selectCols.push(`COUNT(DISTINCT ${col}) AS "${colAlias}"`);
      } else {
        const pathLit = quoteSqlStringLiteral(
          encodeJson1Path(parseJsonFieldPath(field, 'data.'))
        );

        selectCols.push(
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
      decoders.push({ as: metric.as, fn: 'countDistinct', kind: 'scalar' });
      continue;
    }

    const { field } = metric;

    if (field === undefined) continue;

    if (metric.fn === 'sum' || metric.fn === 'avg') {
      if (field === 'docId' || field === 'recordSet' || field === 'recordId') {
        selectCols.push(`NULL AS "${colAlias}"`);
      } else {
        const jp = encodeJson1Path(parseJsonFieldPath(field, 'data.'));
        const aggFn = metric.fn === 'sum' ? 'SUM' : 'AVG';

        selectCols.push(
          `${aggFn}(CASE WHEN json_type(r.data_json, ?) IN ('integer', 'real') THEN CAST(json_extract(r.data_json, ?) AS REAL) ELSE NULL END) AS "${colAlias}"`
        );
        selectParams.push(jp, jp);
      }
      decoders.push({ as: metric.as, fn: metric.fn, kind: 'scalar' });
      continue;
    }

    const aggFn = metric.fn === 'min' ? 'MIN' : 'MAX';

    if (field === 'docId' || field === 'recordSet' || field === 'recordId') {
      const col =
        field === 'docId'
          ? 'r.doc_id'
          : field === 'recordSet'
            ? 'r.record_set'
            : 'r.record_id';

      selectCols.push(`${aggFn}(${col} COLLATE BINARY) AS "${colAlias}"`);
      decoders.push({ as: metric.as, fn: metric.fn, kind: 'scalar' });
    } else {
      const jp = encodeJson1Path(parseJsonFieldPath(field, 'data.'));

      selectCols.push(
        `${aggFn}(CASE WHEN json_type(r.data_json, ?) IN ('integer', 'real') THEN CAST(json_extract(r.data_json, ?) AS REAL) ELSE NULL END) AS "${colAlias}_num"`,
        `${aggFn}(CASE WHEN json_type(r.data_json, ?) = 'text' THEN json_extract(r.data_json, ?) ELSE NULL END COLLATE BINARY) AS "${colAlias}_txt"`
      );
      selectParams.push(jp, jp, jp, jp);
      decoders.push({ as: metric.as, fn: metric.fn, kind: 'json-minmax' });
    }
  }

  const whereSql =
    whereParts.length > 0 ? ` WHERE ${whereParts.join(' AND ')}` : '';
  const groupBySql =
    groupByParts.length > 0 ? ` GROUP BY ${groupByParts.join(', ')}` : '';

  const orderParts: string[] = [];
  const decoderByAlias = new Map(
    decoders.map((dec, idx) => [dec.as, { dec, idx }] as const)
  );

  for (const order of spec.orderBy ?? []) {
    const dir = (order.direction ?? 'asc').toUpperCase();

    if (dir !== 'ASC' && dir !== 'DESC') {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid aggregate orderBy direction "${String(order.direction)}".`
      );
    }
    if (order.field === 'count') {
      orderParts.push(`__count ${dir}`);
    } else if (order.field === 'groupKey' && groupMode !== 'none') {
      orderParts.push(
        `__gr ${dir}`,
        `__gn ${dir}`,
        `__gs COLLATE BINARY ${dir}`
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
          `(CASE WHEN ${numCol} IS NULL AND ${txtCol} IS NULL THEN 1 ELSE 0 END) ASC`,
          `${rankExpr} ${dir}`,
          `${numOrderExpr} ${dir}`,
          `${txtOrderExpr} COLLATE BINARY ${dir}`
        );
      } else {
        orderParts.push(`("__m${idx}" IS NULL) ASC`, `"__m${idx}" ${dir}`);
      }
    }
  }
  if (groupMode !== 'none' && orderParts.length === 0) {
    orderParts.push('__gr ASC', '__gn ASC', '__gs COLLATE BINARY ASC');
  }

  const orderBySql =
    orderParts.length > 0 ? ` ORDER BY ${orderParts.join(', ')}` : '';
  const limitSql =
    spec.limit !== undefined ? ` LIMIT ${options.clampLimit(spec.limit)}` : '';
  const sql = `SELECT ${selectCols.join(', ')} FROM "${p}records" r${whereSql}${groupBySql}${orderBySql}${limitSql}`;
  const params = Object.freeze([...selectParams, ...whereParams]);

  return Object.freeze({
    decodeRows: (rows) => {
      const groups: RecordAggregateGroup[] = rows.map((row) => {
        const metrics: Record<string, EditorJsonValue | null> = {};

        for (const [i, dec] of decoders.entries()) {
          if (dec.kind === 'scalar') {
            const raw = row[`__m${i}`] ?? null;

            metrics[dec.as] =
              typeof raw === 'number' || typeof raw === 'string' ? raw : null;
          } else {
            const numVal = row[`__m${i}_num`] ?? null;
            const txtVal = row[`__m${i}_txt`] ?? null;

            metrics[dec.as] =
              dec.fn === 'max'
                ? typeof txtVal === 'string'
                  ? txtVal
                  : typeof numVal === 'number'
                    ? numVal
                    : null
                : typeof numVal === 'number'
                  ? numVal
                  : typeof txtVal === 'string'
                    ? txtVal
                    : null;
          }
        }

        const groupKey =
          groupMode === 'none'
            ? undefined
            : decodeRankedGroupKey(
                row.__gr ?? 0,
                row.__gn ?? null,
                row.__gs ?? null
              );

        return Object.freeze({
          count: Number(row.__count ?? 0),
          groupKey,
          metrics: Object.freeze(metrics),
        });
      });

      return Object.freeze({ groups: Object.freeze(groups) });
    },
    params,
    sql,
  });
};
