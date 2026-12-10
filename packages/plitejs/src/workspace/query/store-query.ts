import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../core/sensitivity';
import type { EditorJsonValue } from '../../interfaces/json';
import type { DocId, DocSummary } from '../types';
import type { RecordSetSnapshotResult } from './ivm/host';
import type { NormalizedSchemaConfig } from './schema';
import {
  buildKeysetCursorPredicate,
  buildOrderBySql,
  buildSortTerms,
  compileRecordFilterToSql,
  compileShapeFilterToSql,
  computeQueryFingerprint,
  decodeQueryCursor,
  encodeQueryCursor,
} from './sql-compiler';
import type { SortKeyTerm } from './sql-sort-cursor';
import { compileAggregateRecordsQuery } from './store-aggregate';
import { compileHierarchyQuery, decodeHierarchyRows } from './store-hierarchy';
import type {
  DocHierarchyResult,
  DocHierarchySpec,
  DocQueryPage,
  DocQuerySpec,
  QueryRecordRow,
  RecordAggregateResult,
  RecordAggregateSpec,
  RecordQueryPage,
  RecordQuerySpec,
  SqliteRow,
  SqliteValue,
  WorkspaceQueryStore,
} from './types';
import {
  joinOptionalSensitivity,
  parseStoredSensitivityJson,
} from './workspace-delta-staging';

export type StoreQueryMethodDeps = Readonly<{
  assertOpen: () => void;
  buildSensitivitySqlPredicate: (
    table: 'docs' | 'records',
    alias: string,
    clearances: readonly SensitivityLabel[],
    lattice: SensitivityLattice
  ) => Promise<Readonly<{
    params: readonly SqliteValue[];
    sql: string;
  }> | null>;
  clampLimit: (limit: number | undefined) => number;
  config: NormalizedSchemaConfig;
  defaultSensitivityLattice: SensitivityLattice;
  p: string;
  resolveEffectiveClearances: (
    callClearance: SensitivityLabel | undefined,
    callLattice: SensitivityLattice | undefined
  ) => Readonly<{
    clearances: readonly SensitivityLabel[];
    lattice: SensitivityLattice;
  }>;
  runDriverQuery: <T extends SqliteRow = SqliteRow>(
    sql: string,
    params?: readonly SqliteValue[]
  ) => Promise<readonly T[]>;
  withReadGuard: <T>(
    signal: AbortSignal | undefined,
    fn: (snapshotGen: number) => Promise<T>,
    options?: Readonly<{ allowWhileRebuilding?: boolean }>
  ) => Promise<T>;
}>;

/**
 * Shared read-query methods (`queryDocs`, `queryRecords`, `aggregateRecords`, `queryHierarchy`)
 * plus IVM record-set snapshot loader. Owns one `fromSql` clause for page + count queries.
 */
export const createStoreQueryMethods = (
  deps: StoreQueryMethodDeps
): Pick<
  WorkspaceQueryStore,
  'aggregateRecords' | 'queryDocs' | 'queryHierarchy' | 'queryRecords'
> &
  Readonly<{
    loadRecordSetSnapshot: (
      recordSet: string
    ) => Promise<RecordSetSnapshotResult>;
  }> => {
  const {
    assertOpen,
    buildSensitivitySqlPredicate,
    clampLimit,
    config,
    defaultSensitivityLattice,
    p,
    resolveEffectiveClearances,
    runDriverQuery,
    withReadGuard,
  } = deps;

  const runKeysetPageQuery = async <TItem>(
    args: Readonly<{
      cursor: string | undefined;
      decodeRow: (row: SqliteRow) => TItem;
      fromSql: string;
      includeTotal: boolean;
      limit: number;
      queryFp: string;
      selectColsSql: string;
      sortTerms: readonly SortKeyTerm[];
      whereParams: readonly SqliteValue[];
      whereParts: readonly string[];
    }>
  ): Promise<
    Readonly<{
      items: readonly TItem[];
      nextCursor: string | null;
      totalCount?: number;
    }>
  > => {
    const {
      cursor,
      decodeRow,
      fromSql,
      includeTotal,
      limit,
      queryFp,
      selectColsSql,
      sortTerms,
      whereParams,
      whereParts,
    } = args;

    const cursorParts: string[] = [...whereParts];
    const cursorParams: SqliteValue[] = [...whereParams];

    if (cursor !== undefined) {
      const cursorVals = decodeQueryCursor(cursor, queryFp);

      cursorParts.push(
        buildKeysetCursorPredicate(sortTerms, cursorVals, cursorParams)
      );
    }

    const selectSortCols: string[] = [];
    const selectParams: SqliteValue[] = [];

    for (const term of sortTerms) {
      selectParams.push(...term.params);
      selectSortCols.push(`${term.exprSql} AS "${term.alias}"`);
    }

    const orderParams: SqliteValue[] = [];
    const orderBySql = buildOrderBySql(sortTerms, orderParams);
    const whereClause =
      cursorParts.length > 0 ? ` WHERE ${cursorParts.join(' AND ')}` : '';
    const sql = `SELECT ${selectColsSql}, ${selectSortCols.join(', ')} ${fromSql}${whereClause} ORDER BY ${orderBySql} LIMIT ?`;

    const rows = await runDriverQuery(sql, [
      ...selectParams,
      ...cursorParams,
      ...orderParams,
      limit + 1,
    ]);

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const items = Object.freeze(pageRows.map(decodeRow));

    let nextCursor: string | null = null;

    if (hasMore && pageRows.length > 0) {
      const lastRow = pageRows.at(-1);

      if (lastRow !== undefined) {
        const keyVals = sortTerms.map((term) => {
          const val = lastRow[term.alias];

          return typeof val === 'number' || typeof val === 'string'
            ? val
            : null;
        });

        nextCursor = encodeQueryCursor({ fp: queryFp, v: keyVals });
      }
    }

    let totalCount: number | undefined;

    if (includeTotal) {
      const baseWhere =
        whereParts.length > 0 ? ` WHERE ${whereParts.join(' AND ')}` : '';
      const countRows = await runDriverQuery<{ c: SqliteValue }>(
        `SELECT COUNT(*) AS c ${fromSql}${baseWhere}`,
        whereParams
      );

      totalCount = Number(countRows[0]?.c ?? 0);
    }

    return Object.freeze({
      items,
      nextCursor,
      ...(totalCount !== undefined ? { totalCount } : {}),
    });
  };

  const decodeRecordRow = (
    row: SqliteRow
  ): Readonly<{
    docSens: SensitivityLabel | undefined;
    record: QueryRecordRow;
  }> => {
    const docId = String(row.doc_id) as DocId;
    const recSens = parseStoredSensitivityJson(
      typeof row.sensitivity_json === 'string' ? row.sensitivity_json : null,
      defaultSensitivityLattice
    );
    const docSens = parseStoredSensitivityJson(
      typeof row.doc_sensitivity_json === 'string'
        ? row.doc_sensitivity_json
        : null,
      defaultSensitivityLattice
    );
    const effectiveSens = joinOptionalSensitivity(
      recSens,
      docSens,
      defaultSensitivityLattice
    );

    return {
      docSens,
      record: Object.freeze({
        data: JSON.parse(String(row.data_json)) as Readonly<
          Record<string, EditorJsonValue>
        >,
        docId,
        recordId: String(row.record_id),
        recordSet: String(row.record_set),
        ...(effectiveSens ? { sensitivity: effectiveSens } : {}),
      }),
    };
  };

  return {
    aggregateRecords: async (
      spec: RecordAggregateSpec
    ): Promise<RecordAggregateResult> => {
      assertOpen();
      const { clearances, lattice } = resolveEffectiveClearances(
        spec.clearance,
        spec.sensitivityLattice
      );

      return withReadGuard(spec.signal, async () => {
        const [recSensPred, docSensPred] = await Promise.all([
          buildSensitivitySqlPredicate('records', 'r', clearances, lattice),
          buildSensitivitySqlPredicate('docs', 'd', clearances, lattice),
        ]);
        const extraWheres = [recSensPred, docSensPred].filter(
          (pred): pred is NonNullable<typeof pred> => pred !== null
        );
        const compiled = compileAggregateRecordsQuery(spec, {
          clampLimit,
          extraWheres,
          generatedColumns: config.generatedColumns,
          sensitivityLattice: lattice,
          tablePrefix: p,
        });
        const rows = await runDriverQuery(compiled.sql, compiled.params);

        if (compiled.needsExactNumericFallback(rows)) {
          const rawRows = await runDriverQuery(
            compiled.filteredRowsSql,
            compiled.filteredRowsParams
          );

          return compiled.computeExactFromFilteredRows(rawRows);
        }

        return compiled.decodeRows(rows);
      });
    },

    loadRecordSetSnapshot: async (
      recordSet: string
    ): Promise<RecordSetSnapshotResult> => {
      const rows = await runDriverQuery<{
        data_json: SqliteValue;
        doc_id: SqliteValue;
        doc_sensitivity_json: SqliteValue;
        record_id: SqliteValue;
        record_set: SqliteValue;
        sensitivity_json: SqliteValue;
      }>(
        `SELECT r.doc_id, r.record_set, r.record_id, r.data_json, r.sensitivity_json, d.sensitivity_json AS doc_sensitivity_json FROM "${p}records" r LEFT JOIN "${p}docs" d ON d.doc_id = r.doc_id WHERE r.record_set = ? COLLATE BINARY`,
        [recordSet]
      );
      const docSensitivities = new Map<DocId, SensitivityLabel>();
      const outRows: QueryRecordRow[] = rows.map((row) => {
        const decoded = decodeRecordRow(row);

        if (decoded.docSens !== undefined) {
          docSensitivities.set(decoded.record.docId, decoded.docSens);
        }

        return decoded.record;
      });

      return { docSensitivities, rows: outRows };
    },

    queryDocs: async (spec: DocQuerySpec = {}): Promise<DocQueryPage> => {
      assertOpen();
      const limit = clampLimit(spec.limit);
      const { clearances, lattice } = resolveEffectiveClearances(
        spec.clearance,
        spec.sensitivityLattice
      );

      const sortTerms = buildSortTerms({
        alias: 'd',
        generatedColumns: config.generatedColumns,
        orderBy: spec.orderBy,
        table: 'docs',
        where: spec.where,
      });
      const queryFp = computeQueryFingerprint({
        clearances: clearances.length > 0 ? clearances : null,
        kind: 'docs',
        lattice: clearances.length > 0 ? lattice.fingerprint : null,
        orderBy: spec.orderBy ?? [],
        where: spec.where ?? null,
      });

      return withReadGuard(spec.signal, async () => {
        const whereParts: string[] = [];
        const whereParams: SqliteValue[] = [];

        if (spec.where !== undefined) {
          const compiled = compileShapeFilterToSql(spec.where, {
            alias: 'd',
            generatedColumns: config.generatedColumns,
            tablePrefix: p,
          });

          whereParts.push(compiled.sql);
          whereParams.push(...compiled.params);
        }
        const sensPred = await buildSensitivitySqlPredicate(
          'docs',
          'd',
          clearances,
          lattice
        );

        if (sensPred) {
          whereParts.push(sensPred.sql);
          whereParams.push(...sensPred.params);
        }

        return runKeysetPageQuery({
          cursor: spec.cursor,
          decodeRow: (row) =>
            JSON.parse(String(row.summary_json)) as DocSummary,
          fromSql: `FROM "${p}docs" d`,
          includeTotal: spec.includeTotal === true,
          limit,
          queryFp,
          selectColsSql: 'd.summary_json',
          sortTerms,
          whereParams,
          whereParts,
        });
      });
    },

    queryRecords: async (
      spec: RecordQuerySpec = {}
    ): Promise<RecordQueryPage> => {
      assertOpen();
      const limit = clampLimit(spec.limit);
      const { clearances, lattice } = resolveEffectiveClearances(
        spec.clearance,
        spec.sensitivityLattice
      );

      const sortTerms = buildSortTerms({
        alias: 'r',
        generatedColumns: config.generatedColumns,
        orderBy: spec.orderBy,
        table: 'records',
        where: spec.where,
      });
      const queryFp = computeQueryFingerprint({
        clearances: clearances.length > 0 ? clearances : null,
        docId: spec.docId ?? null,
        kind: 'records',
        lattice: clearances.length > 0 ? lattice.fingerprint : null,
        orderBy: spec.orderBy ?? [],
        recordSet: spec.recordSet ?? null,
        where: spec.where ?? null,
      });

      return withReadGuard(spec.signal, async () => {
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
            generatedColumns: config.generatedColumns,
            tablePrefix: p,
          });

          whereParts.push(compiled.sql);
          whereParams.push(...compiled.params);
        }

        const [recSensPred, docSensPred] = await Promise.all([
          buildSensitivitySqlPredicate('records', 'r', clearances, lattice),
          buildSensitivitySqlPredicate('docs', 'd', clearances, lattice),
        ]);

        if (recSensPred) {
          whereParts.push(recSensPred.sql);
          whereParams.push(...recSensPred.params);
        }
        if (docSensPred) {
          whereParts.push(docSensPred.sql);
          whereParams.push(...docSensPred.params);
        }

        return runKeysetPageQuery<QueryRecordRow>({
          cursor: spec.cursor,
          decodeRow: (row) => decodeRecordRow(row).record,
          fromSql: `FROM "${p}records" r LEFT JOIN "${p}docs" d ON d.doc_id = r.doc_id`,
          includeTotal: spec.includeTotal === true,
          limit,
          queryFp,
          selectColsSql:
            'r.doc_id, r.record_set, r.record_id, r.data_json, r.sensitivity_json, d.sensitivity_json AS doc_sensitivity_json',
          sortTerms,
          whereParams,
          whereParts,
        });
      });
    },

    queryHierarchy: async (
      spec: DocHierarchySpec
    ): Promise<DocHierarchyResult> => {
      assertOpen();
      const { clearances, lattice } = resolveEffectiveClearances(
        spec.clearance,
        spec.sensitivityLattice
      );

      return withReadGuard(spec.signal, async (snapshotGen) => {
        const extraAnchorWhere =
          (await buildSensitivitySqlPredicate(
            'docs',
            'd',
            clearances,
            lattice
          )) ?? undefined;
        const extraStepWhere =
          (await buildSensitivitySqlPredicate(
            'docs',
            'n',
            clearances,
            lattice
          )) ?? undefined;
        const plan = compileHierarchyQuery(spec, {
          extraAnchorWhere,
          extraStepWhere,
          generatedColumns: config.generatedColumns,
          tablePrefix: p,
        });

        if (plan.chunks.length === 0) {
          return Object.freeze({
            byOrigin: Object.freeze({}) as Readonly<
              Record<DocId, readonly never[]>
            >,
            indexGeneration: snapshotGen,
            truncated: false,
          });
        }

        const allRows: SqliteRow[] = [];

        for (const chunk of plan.chunks) {
          const rows = await runDriverQuery(chunk.sql, chunk.params);

          for (const row of rows) {
            allRows.push(row);
          }
          if (plan.direction === 'descendants' && allRows.length > plan.limit) {
            break;
          }
        }

        return decodeHierarchyRows(plan, allRows, snapshotGen);
      });
    },
  };
};
