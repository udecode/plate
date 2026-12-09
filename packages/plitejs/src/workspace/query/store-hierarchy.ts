import { compareCodePoints } from '../shape-filter';
import type { DocId, DocSummary } from '../types';
import { isValidDocId } from '../url';
import { WorkspaceQueryError } from './errors';
import {
  encodeJson1Path,
  type NormalizedGeneratedColumn,
  parseJsonFieldPath,
  quoteSqlStringLiteral,
} from './schema';
import { compileShapeFilterToSql } from './sql-compiler';
import type {
  DocHierarchyNode,
  DocHierarchyResult,
  DocHierarchySpec,
  SqliteRow,
  SqliteValue,
} from './types';

const DEFAULT_MAX_DEPTH = 32;
const MAX_ALLOWED_DEPTH = 128;
const DEFAULT_DESCENDANT_LIMIT = 200;
const MAX_DESCENDANT_LIMIT = 2000;
const ORIGIN_CHUNK_SIZE = 500;
const MAX_BIND_PARAMS = 90;

type CompiledHierarchyChunk = Readonly<{
  originIds: readonly DocId[];
  params: readonly SqliteValue[];
  sql: string;
}>;

export type CompiledHierarchyPlan = Readonly<{
  chunks: readonly CompiledHierarchyChunk[];
  direction: 'ancestors' | 'descendants';
  limit: number;
  originIds: readonly DocId[];
}>;

const buildParentTextExpr = (
  alias: string,
  parentField: string,
  pathLit: string,
  matchingGc: NormalizedGeneratedColumn | undefined
): string => {
  if (matchingGc !== undefined) {
    return `${alias}."${matchingGc.columnName}"`;
  }

  return `CASE WHEN json_type(${alias}.properties_json, ${pathLit}) = 'text' THEN json_extract(${alias}.properties_json, ${pathLit}) ELSE NULL END`;
};

/** Validates and compiles a cycle-safe SQLite recursive CTE hierarchy query (`ancestors` or `descendants`). */
export const compileHierarchyQuery = (
  spec: DocHierarchySpec,
  options: Readonly<{
    extraAnchorWhere?: Readonly<{
      params: readonly SqliteValue[];
      sql: string;
    }>;
    extraStepWhere?: Readonly<{ params: readonly SqliteValue[]; sql: string }>;
    generatedColumns: readonly NormalizedGeneratedColumn[];
    tablePrefix: string;
  }>
): CompiledHierarchyPlan => {
  if (spec.direction !== 'ancestors' && spec.direction !== 'descendants') {
    throw new WorkspaceQueryError(
      'invalid-query',
      `Invalid hierarchy direction "${String(spec.direction)}".`
    );
  }
  if (!Array.isArray(spec.docIds)) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'queryHierarchy requires a docIds array.'
    );
  }
  if (typeof spec.parentField !== 'string' || spec.parentField.length === 0) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'queryHierarchy requires a non-empty parentField (e.g. "properties.parentDocumentId").'
    );
  }

  const segments = parseJsonFieldPath(spec.parentField, 'properties.');
  const pathLit = quoteSqlStringLiteral(encodeJson1Path(segments));
  const maxDepth = spec.maxDepth ?? DEFAULT_MAX_DEPTH;

  if (
    !Number.isInteger(maxDepth) ||
    maxDepth < 1 ||
    maxDepth > MAX_ALLOWED_DEPTH
  ) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `queryHierarchy maxDepth must be an integer between 1 and ${MAX_ALLOWED_DEPTH}.`
    );
  }

  const limit = spec.limit ?? DEFAULT_DESCENDANT_LIMIT;

  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_DESCENDANT_LIMIT) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `queryHierarchy limit must be an integer between 1 and ${MAX_DESCENDANT_LIMIT}.`
    );
  }

  const seenOrigins = new Set<DocId>();
  const originIds: DocId[] = [];

  for (const rawId of spec.docIds) {
    if (typeof rawId !== 'string' || !isValidDocId(rawId)) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid docId in queryHierarchy: "${String(rawId)}".`
      );
    }
    if (!seenOrigins.has(rawId)) {
      seenOrigins.add(rawId);
      originIds.push(rawId);
    }
  }
  originIds.sort(compareCodePoints);

  const p = options.tablePrefix;
  const matchingGc = options.generatedColumns.find(
    (col) =>
      col.table === 'docs' &&
      col.path === spec.parentField &&
      col.type === 'text'
  );

  const anchorParentExpr = buildParentTextExpr(
    'd',
    spec.parentField,
    pathLit,
    matchingGc
  );
  const stepParentExpr = buildParentTextExpr(
    'n',
    spec.parentField,
    pathLit,
    matchingGc
  );

  const baseAnchorWhere =
    spec.where !== undefined
      ? compileShapeFilterToSql(spec.where, {
          alias: 'd',
          generatedColumns: options.generatedColumns,
          tablePrefix: p,
        })
      : null;
  const baseStepWhere =
    spec.where !== undefined
      ? compileShapeFilterToSql(spec.where, {
          alias: 'n',
          generatedColumns: options.generatedColumns,
          tablePrefix: p,
        })
      : null;

  const combineWhere = (
    a: Readonly<{ params: readonly SqliteValue[]; sql: string }> | null,
    b: Readonly<{ params: readonly SqliteValue[]; sql: string }> | undefined
  ): Readonly<{ params: readonly SqliteValue[]; sql: string }> | null => {
    if (a && b) {
      return {
        params: [...a.params, ...b.params],
        sql: `(${a.sql}) AND (${b.sql})`,
      };
    }

    return a ?? b ?? null;
  };

  const anchorWhere = combineWhere(baseAnchorWhere, options.extraAnchorWhere);
  const stepWhere = combineWhere(baseStepWhere, options.extraStepWhere);

  const includeSelf = spec.includeSelf === true;
  const depthFilter = includeSelf ? '' : ' WHERE h.depth > 0';

  const chunks: CompiledHierarchyChunk[] = [];

  for (let start = 0; start < originIds.length; start += ORIGIN_CHUNK_SIZE) {
    const slice = originIds.slice(start, start + ORIGIN_CHUNK_SIZE);
    const originJson = JSON.stringify(slice);
    const params: SqliteValue[] = [originJson];

    if (anchorWhere !== null) {
      params.push(...anchorWhere.params);
    }
    params.push(maxDepth);
    if (stepWhere !== null) {
      params.push(...stepWhere.params);
    }

    const anchorCond =
      anchorWhere !== null
        ? `d.doc_id IN (SELECT value FROM json_each(?)) AND (${anchorWhere.sql})`
        : 'd.doc_id IN (SELECT value FROM json_each(?))';
    const stepFilterSql = stepWhere !== null ? ` AND (${stepWhere.sql})` : '';

    let sql: string;

    if (spec.direction === 'ancestors') {
      sql =
        `WITH RECURSIVE tree(origin_id, doc_id, parent_id, depth, visited, summary_json) AS (` +
        `SELECT d.doc_id, d.doc_id, ${anchorParentExpr}, 0, json_array(d.doc_id), d.summary_json ` +
        `FROM "${p}docs" d WHERE ${anchorCond} ` +
        `UNION ALL ` +
        `SELECT t.origin_id, n.doc_id, ${stepParentExpr}, t.depth + 1, json_insert(t.visited, '$[#]', n.doc_id), n.summary_json ` +
        `FROM tree t JOIN "${p}docs" n ON n.doc_id = t.parent_id COLLATE BINARY ` +
        `WHERE t.parent_id IS NOT NULL AND t.depth < ? ` +
        `AND NOT EXISTS (SELECT 1 FROM json_each(t.visited) WHERE value = n.doc_id)${stepFilterSql}` +
        `) SELECT origin_id, doc_id, parent_id, MIN(depth) AS depth, summary_json FROM tree h${depthFilter} ` +
        `GROUP BY origin_id, doc_id ORDER BY origin_id COLLATE BINARY ASC, depth ASC, doc_id COLLATE BINARY ASC`;
    } else {
      const cteLimit = limit + 1;

      params.push(cteLimit);
      sql =
        `WITH RECURSIVE tree(origin_id, doc_id, parent_id, depth, visited, summary_json) AS (` +
        `SELECT d.doc_id, d.doc_id, ${anchorParentExpr}, 0, json_array(d.doc_id), d.summary_json ` +
        `FROM "${p}docs" d WHERE ${anchorCond} ` +
        `UNION ALL ` +
        `SELECT t.origin_id, n.doc_id, ${stepParentExpr}, t.depth + 1, json_insert(t.visited, '$[#]', n.doc_id), n.summary_json ` +
        `FROM tree t JOIN "${p}docs" n ON ${stepParentExpr} = t.doc_id COLLATE BINARY ` +
        `WHERE t.depth < ? ` +
        `AND NOT EXISTS (SELECT 1 FROM json_each(t.visited) WHERE value = n.doc_id)${stepFilterSql}` +
        `) SELECT origin_id, doc_id, parent_id, MIN(depth) AS depth, summary_json FROM tree h${depthFilter} ` +
        `GROUP BY origin_id, doc_id ORDER BY origin_id COLLATE BINARY ASC, depth ASC, doc_id COLLATE BINARY ASC LIMIT ?`;
    }

    if (params.length > MAX_BIND_PARAMS) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `queryHierarchy exceeds maximum SQLite bind parameters (${params.length} > ${MAX_BIND_PARAMS}).`
      );
    }

    chunks.push(
      Object.freeze({
        originIds: Object.freeze(slice),
        params: Object.freeze(params),
        sql,
      })
    );
  }

  return Object.freeze({
    chunks: Object.freeze(chunks),
    direction: spec.direction,
    limit,
    originIds: Object.freeze(originIds),
  });
};

/** Decodes SQLite hierarchy rows into `{ byOrigin, indexGeneration, truncated }` with deterministic empty arrays for absent origins. */
export const decodeHierarchyRows = (
  plan: CompiledHierarchyPlan,
  rawRows: readonly SqliteRow[],
  indexGeneration: number
): DocHierarchyResult => {
  let truncated = false;
  let rows = rawRows;

  if (plan.direction === 'descendants' && rawRows.length > plan.limit) {
    truncated = true;
    rows = rawRows.slice(0, plan.limit);
  }

  const buckets = Object.create(null) as Record<string, DocHierarchyNode[]>;

  for (const originId of plan.originIds) {
    buckets[originId] = [];
  }

  for (const row of rows) {
    const originId = String(row.origin_id) as DocId;
    const docId = String(row.doc_id) as DocId;
    const parentId =
      typeof row.parent_id === 'string' ? (row.parent_id as DocId) : null;
    const depth = Number(row.depth ?? 0);
    const summary = JSON.parse(String(row.summary_json)) as DocSummary;
    const node: DocHierarchyNode = Object.freeze({
      depth,
      docId,
      originId,
      parentId,
      summary,
    });
    const list = buckets[originId];

    if (list !== undefined) {
      list.push(node);
    }
  }

  const frozenByOrigin: Record<string, readonly DocHierarchyNode[]> = {};

  for (const originId of plan.originIds) {
    Object.defineProperty(frozenByOrigin, originId, {
      configurable: false,
      enumerable: true,
      value: Object.freeze(buckets[originId] ?? []),
      writable: false,
    });
  }

  return Object.freeze({
    byOrigin: Object.freeze(frozenByOrigin),
    indexGeneration,
    truncated,
  });
};
