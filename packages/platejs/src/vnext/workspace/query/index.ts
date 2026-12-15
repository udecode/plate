import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
} from '../../core';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../core/sensitivity';
import {
  computeNodeSubtreeSensitivity,
  readExplicitSensitivityLabelFailClosed,
} from '../../core/sensitivity-document';
import {
  type DocId,
  type DocSummary,
  parseDocId,
  type ShapeFilter,
} from '../types';

/** Scalar value bound into or returned from `SqliteQueryDriver`. */
export type SqliteValue = Uint8Array | number | string | null;

/** Generic row returned by `SqliteQueryDriver.query`. */
export type SqliteRow = Readonly<Record<string, SqliteValue>>;

/** Single parameterized SQLite statement (never multi-statement SQL). */
export interface SqliteStatement {
  readonly params?: readonly SqliteValue[];
  readonly sql: string;
}

/**
 * Runtime-neutral SQLite driver port supporting Bun (`bun:sqlite`), Electron (`better-sqlite3`),
 * Cloudflare Durable Object SQLite, Cloudflare D1, and mobile SQLite drivers.
 */
export interface SqliteQueryDriver {
  readonly batch: (
    statements: readonly SqliteStatement[]
  ) => Promise<void> | void;
  readonly close?: () => Promise<void> | void;
  readonly exec: (
    sql: string,
    params?: readonly SqliteValue[]
  ) => Promise<void> | void;
  readonly query: <TRow extends SqliteRow = SqliteRow>(
    sql: string,
    params?: readonly SqliteValue[]
  ) => Promise<readonly TRow[]> | readonly TRow[];
}

/** Allowlisted FTS5 tokenizer presets. */
export type FtsTokenizerSpec = 'porter' | 'trigram' | 'unicode61';

/** Searchable FTS5 document columns. */
export type DocSearchField = 'aliases' | 'body' | 'tags' | 'title';

/** Typed JSON1 generated column definition accelerated with a SQLite B-tree index. */
export interface GeneratedColumnSpec {
  readonly name: string;
  readonly path: string;
  readonly storage?: 'stored' | 'virtual';
  readonly table: 'docs' | 'records';
  readonly type: 'boolean' | 'number' | 'text';
}

/** Extracts plain searchable text from a DocumentValue for FTS5 indexing. */
export type BodyTextExtractor = (doc: DocumentValue, docId: DocId) => string;

/** Configuration for `createWorkspaceQueryStore`. */
export interface CreateWorkspaceQueryStoreOptions {
  readonly bodyTextExtractor?: BodyTextExtractor;
  readonly bodyTextExtractorVersion?: string;
  readonly clearance?: SensitivityLabel;
  readonly driver: SqliteQueryDriver;
  readonly fts?: boolean;
  readonly ftsFilterFields?: readonly string[];
  readonly generatedColumns?: readonly GeneratedColumnSpec[];
  readonly labelProperty?: string;
  readonly sensitivityLattice?: SensitivityLattice;
  readonly tablePrefix?: string;
  readonly tokenizer?: FtsTokenizerSpec;
}

/** Sort directive for `queryDocs` and `searchDocs`. */
export interface QuerySortSpec {
  readonly direction?: 'asc' | 'desc';
  readonly field: string;
  readonly nulls?: 'first' | 'last';
}

/** Query specification for `WorkspaceQueryStore.queryDocs`. */
export interface DocQuerySpec {
  readonly clearance?: SensitivityLabel;
  readonly cursor?: string;
  readonly includeTotal?: boolean;
  readonly limit?: number;
  readonly orderBy?: readonly QuerySortSpec[];
  readonly sensitivityLattice?: SensitivityLattice;
  readonly where?: ShapeFilter;
}

/** Paginated result returned by `WorkspaceQueryStore.queryDocs`. */
export interface DocQueryPage {
  readonly items: readonly DocSummary[];
  readonly nextCursor: string | null;
  readonly rows: readonly DocSummary[];
  readonly totalCount?: number;
}

/** Structured XSS-safe snippet segment returned alongside plain `snippet`. */
export interface DocSearchSnippetSegment {
  readonly highlight: boolean;
  readonly text: string;
}

/** Single ranked BM25 hit returned by `WorkspaceQueryStore.searchDocs`. */
export interface DocSearchHit {
  readonly docId: DocId;
  readonly id: DocId;
  readonly properties: Readonly<Record<string, unknown>>;
  readonly score: number;
  readonly sensitivity?: SensitivityLabel;
  readonly snippet: string;
  readonly snippetSegments: readonly DocSearchSnippetSegment[];
  readonly summary: DocSummary;
  readonly title: string;
}

/** Full-text BM25 search specification for `WorkspaceQueryStore.searchDocs`. */
export interface DocSearchSpec {
  readonly clearance?: SensitivityLabel;
  readonly cursor?: string;
  readonly fields?: readonly DocSearchField[];
  readonly includeTotal?: boolean;
  readonly limit?: number;
  readonly offset?: number;
  readonly orderBy?: readonly QuerySortSpec[];
  readonly query: string;
  readonly sensitivityLattice?: SensitivityLattice;
  readonly where?: ShapeFilter;
}

/** Paginated FTS5 search result returned by `WorkspaceQueryStore.searchDocs`. */
export interface DocSearchPage {
  readonly hits: readonly DocSearchHit[];
  readonly items: readonly DocSearchHit[];
  readonly nextCursor: string | null;
  readonly rows: readonly DocSearchHit[];
  readonly totalCount?: number;
}

/** Document payload accepted by `WorkspaceQueryStore.ingest`. */
export interface WorkspaceQueryIngestDoc {
  readonly aliases?: readonly string[];
  readonly bodyText?: string;
  readonly docId?: string;
  readonly document?: DocumentValue;
  readonly id?: string;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly sensitivity?: SensitivityLabel | string;
  readonly summary?: DocSummary;
  readonly tags?: readonly string[];
  readonly title?: string;
  readonly updatedAt?: number;
  readonly version?: number;
}

/** Atomic batch accepted by `WorkspaceQueryStore.ingest`. */
export interface WorkspaceQueryIngestBatch {
  readonly deletes?: readonly string[];
  readonly docs?: readonly WorkspaceQueryIngestDoc[];
  readonly removes?: readonly string[];
  readonly upserts?: readonly WorkspaceQueryIngestDoc[];
}

/** SQLite-backed workspace query and FTS5 search store. */
export interface WorkspaceQueryStore {
  readonly close: () => Promise<void>;
  readonly ingest: (batch: WorkspaceQueryIngestBatch) => Promise<void>;
  readonly queryDocs: (spec?: DocQuerySpec) => Promise<DocQueryPage>;
  readonly searchDocs: (spec: DocSearchSpec) => Promise<DocSearchPage>;
}

const TABLE_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const GENERATED_COL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,48}$/;
const JSON_PATH_SEG_RE = /^[A-Za-z0-9_-]+$/;
const ALLOWED_TOKENIZERS = new Set<FtsTokenizerSpec>([
  'porter',
  'trigram',
  'unicode61',
]);

function walkPlainText(nodes: readonly Descendant[], parts: string[]): void {
  for (const node of nodes) {
    if (isTextNode(node)) {
      if (node.text.length > 0) parts.push(node.text);
    } else if (isElementNode(node)) {
      walkPlainText(node.children, parts);
      parts.push(' ');
    }
  }
}

/** Extracts plain searchable text from a DocumentValue's children and named roots. */
export function extractDocumentBodyText(doc: DocumentValue): string {
  const parts: string[] = [];
  if (Array.isArray(doc.children)) {
    walkPlainText(doc.children, parts);
  }
  if (doc.roots && typeof doc.roots === 'object') {
    for (const key of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(key) || !Object.hasOwn(doc.roots, key)) continue;
      const rootNodes = doc.roots[key];
      if (Array.isArray(rootNodes)) {
        walkPlainText(rootNodes, parts);
      }
    }
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

function validateJsonPath(
  path: string,
  rootPrefix: 'data.' | 'properties.'
): string {
  if (!path.startsWith(rootPrefix)) {
    throw new TypeError(
      `Generated column path "${path}" must start with "${rootPrefix}"`
    );
  }
  const rest = path.slice(rootPrefix.length);
  const segs = rest.split('.');
  if (segs.length === 0 || segs.length > 12) {
    throw new TypeError(`Invalid JSON path "${path}"`);
  }
  for (const seg of segs) {
    if (!JSON_PATH_SEG_RE.test(seg) || !isSafeObjectKey(seg)) {
      throw new TypeError(`Unsafe JSON path segment "${seg}" in "${path}"`);
    }
  }
  return `$.${segs.join('.')}`;
}

function buildGeneratedColumnSql(spec: GeneratedColumnSpec): {
  readonly colName: string;
  readonly ddl: string;
  readonly jsonPath: string;
} {
  if (!GENERATED_COL_NAME_RE.test(spec.name)) {
    throw new TypeError(`Invalid generated column name "${spec.name}"`);
  }
  const rootPrefix = spec.table === 'docs' ? 'properties.' : 'data.';
  const jsonCol = spec.table === 'docs' ? 'properties_json' : 'data_json';
  const jsonPath = validateJsonPath(spec.path, rootPrefix);
  const colName = `gc_${spec.name}`;
  const mode = spec.storage === 'stored' ? 'STORED' : 'VIRTUAL';

  let expr: string;
  let colType: string;
  switch (spec.type) {
    case 'text': {
      colType = 'TEXT';
      expr = `CASE WHEN json_type(${jsonCol}, '${jsonPath}') = 'text' THEN json_extract(${jsonCol}, '${jsonPath}') ELSE NULL END`;
      break;
    }
    case 'number': {
      colType = 'REAL';
      expr = `CASE WHEN json_type(${jsonCol}, '${jsonPath}') IN ('integer', 'real') THEN json_extract(${jsonCol}, '${jsonPath}') ELSE NULL END`;
      break;
    }
    case 'boolean': {
      colType = 'INTEGER';
      expr = `CASE WHEN json_type(${jsonCol}, '${jsonPath}') IN ('true', 'false') THEN CASE WHEN json_extract(${jsonCol}, '${jsonPath}') THEN 1 ELSE 0 END ELSE NULL END`;
      break;
    }
    default: {
      throw new TypeError(
        `Unsupported generated column type "${String(spec.type)}"`
      );
    }
  }
  return {
    colName,
    ddl: `${colName} ${colType} GENERATED ALWAYS AS (${expr}) ${mode}`,
    jsonPath,
  };
}

function normalizeSqlBindValue(
  value: unknown,
  colType?: 'boolean' | 'number' | 'text'
): SqliteValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    if (colType === 'boolean') {
      return value === 'true' ? 1 : value === 'false' ? 0 : value;
    }
    return value;
  }
  return JSON.stringify(value);
}

interface CompiledColInfo {
  readonly colName: string;
  readonly type: 'boolean' | 'number' | 'text';
}

function resolveFieldSqlExpr(
  field: string,
  tableAlias: string,
  genColByPath: ReadonlyMap<string, CompiledColInfo>
): { readonly expr: string; readonly type?: 'boolean' | 'number' | 'text' } {
  if (field === 'id' || field === 'docId') {
    return { expr: `${tableAlias}.doc_id`, type: 'text' };
  }
  if (field === 'title') {
    return { expr: `${tableAlias}.title`, type: 'text' };
  }
  if (field === 'updatedAt') {
    return { expr: `${tableAlias}.updated_at`, type: 'number' };
  }
  if (field === 'version') {
    return { expr: `${tableAlias}.version`, type: 'number' };
  }
  const gc = genColByPath.get(field);
  if (gc) {
    return { expr: `${tableAlias}.${gc.colName}`, type: gc.type };
  }
  if (field.startsWith('properties.')) {
    const jsonPath = validateJsonPath(field, 'properties.');
    return {
      expr: `json_extract(${tableAlias}.properties_json, '${jsonPath}')`,
    };
  }
  throw new TypeError(`Unsupported query field "${field}"`);
}

function compileWhereFilter(
  filter: ShapeFilter | undefined,
  tableAlias: string,
  genColByPath: ReadonlyMap<string, CompiledColInfo>,
  params: SqliteValue[]
): string {
  if (!filter) return '1 = 1';
  switch (filter.op) {
    case 'and': {
      if (filter.filters.length === 0) return '1 = 1';
      return `(${filter.filters
        .map((f) => compileWhereFilter(f, tableAlias, genColByPath, params))
        .join(' AND ')})`;
    }
    case 'or': {
      if (filter.filters.length === 0) return '0 = 1';
      return `(${filter.filters
        .map((f) => compileWhereFilter(f, tableAlias, genColByPath, params))
        .join(' OR ')})`;
    }
    case 'not': {
      return `NOT (${compileWhereFilter(filter.filter, tableAlias, genColByPath, params)})`;
    }
    case 'exists': {
      const { expr } = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath
      );
      return filter.value === false
        ? `(${expr} IS NULL)`
        : `(${expr} IS NOT NULL)`;
    }
    case 'eq': {
      const { expr, type } = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath
      );
      if (filter.value === null || filter.value === undefined) {
        return `(${expr} IS NULL)`;
      }
      params.push(normalizeSqlBindValue(filter.value, type));
      return `(${expr} = ?)`;
    }
    case 'neq': {
      const { expr, type } = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath
      );
      if (filter.value === null || filter.value === undefined) {
        return `(${expr} IS NOT NULL)`;
      }
      params.push(normalizeSqlBindValue(filter.value, type));
      return `(${expr} IS NOT ?)`;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const sqlOp =
        filter.op === 'gt'
          ? '>'
          : filter.op === 'gte'
            ? '>='
            : filter.op === 'lt'
              ? '<'
              : '<=';
      const { expr, type } = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath
      );
      params.push(normalizeSqlBindValue(filter.value, type));
      return `(${expr} ${sqlOp} ?)`;
    }
    case 'in': {
      if (filter.values.length === 0) return '0 = 1';
      const { expr, type } = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath
      );
      const placeholders = filter.values.map((v) => {
        params.push(normalizeSqlBindValue(v, type));
        return '?';
      });
      return `(${expr} IN (${placeholders.join(', ')}))`;
    }
    case 'contains': {
      const likeTerm =
        typeof filter.value === 'string' ||
        typeof filter.value === 'number' ||
        typeof filter.value === 'boolean'
          ? String(filter.value)
          : (JSON.stringify(filter.value) ?? '');
      if (filter.field.startsWith('properties.')) {
        const jsonPath = validateJsonPath(filter.field, 'properties.');
        const val = normalizeSqlBindValue(filter.value);
        params.push(val);
        params.push(`%${likeTerm}%`);
        return `(EXISTS (SELECT 1 FROM json_each(${tableAlias}.properties_json, '${jsonPath}') WHERE value = ?) OR (json_type(${tableAlias}.properties_json, '${jsonPath}') = 'text' AND json_extract(${tableAlias}.properties_json, '${jsonPath}') LIKE ?))`;
      }
      const { expr } = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath
      );
      params.push(`%${likeTerm}%`);
      return `(${expr} LIKE ?)`;
    }
    default: {
      return '0 = 1';
    }
  }
}

function buildFtsMatchQuery(
  rawQuery: string,
  fields?: readonly DocSearchField[]
): string | null {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;

  const colMap: Record<DocSearchField, string> = {
    aliases: 'aliases_text',
    body: 'body_text',
    tags: 'tags_text',
    title: 'title',
  };
  const validCols =
    fields && fields.length > 0
      ? fields
          .map((f) => colMap[f])
          .filter((c): c is string => typeof c === 'string')
      : [];

  const termExpr = tokens.map((t) => `"${t}"*`).join(' ');
  if (validCols.length === 0) return termExpr;
  if (validCols.length === 1) return `${validCols[0]} : (${termExpr})`;
  return `{${validCols.join(' ')}} : (${termExpr})`;
}

const SNIPPET_START = '\u0001';
const SNIPPET_END = '\u0002';

function parseSnippetSegments(raw: string): {
  readonly plain: string;
  readonly segments: readonly DocSearchSnippetSegment[];
} {
  const segments: DocSearchSnippetSegment[] = [];
  let plain = '';
  let i = 0;
  let inHighlight = false;
  let buf = '';

  const flush = () => {
    if (buf.length > 0) {
      segments.push({ highlight: inHighlight, text: buf });
      plain += buf;
      buf = '';
    }
  };

  while (i < raw.length) {
    const ch = raw[i];
    if (ch === SNIPPET_START) {
      flush();
      inHighlight = true;
    } else if (ch === SNIPPET_END) {
      flush();
      inHighlight = false;
    } else {
      buf += ch;
    }
    i += 1;
  }
  flush();
  return { plain, segments };
}

function computeDocSensitivity(
  item: WorkspaceQueryIngestDoc,
  props: Readonly<Record<string, unknown>>,
  lattice: SensitivityLattice,
  labelProperty: string
): SensitivityLabel | undefined {
  let acc: SensitivityLabel | undefined;
  const absorb = (label: SensitivityLabel | undefined) => {
    if (!label) return;
    acc = acc ? lattice.join(acc, label) : label;
  };
  if (item.sensitivity !== undefined) {
    absorb(
      readExplicitSensitivityLabelFailClosed(
        { [labelProperty]: item.sensitivity },
        lattice,
        labelProperty
      )
    );
  }
  absorb(readExplicitSensitivityLabelFailClosed(props, lattice, labelProperty));
  if (item.summary?.sensitivity) {
    absorb(
      readExplicitSensitivityLabelFailClosed(
        { [labelProperty]: item.summary.sensitivity },
        lattice,
        labelProperty
      )
    );
  }
  const doc = item.document;
  if (doc) {
    if (Array.isArray(doc.children)) {
      for (const block of doc.children) {
        const sub = computeNodeSubtreeSensitivity(
          block,
          lattice,
          labelProperty
        );
        if (!lattice.equals(sub, lattice.bottom)) absorb(sub);
      }
    }
    if (doc.roots) {
      for (const rKey of Object.keys(doc.roots)) {
        if (!isSafeObjectKey(rKey) || !Object.hasOwn(doc.roots, rKey)) continue;
        for (const block of doc.roots[rKey]) {
          const sub = computeNodeSubtreeSensitivity(
            block,
            lattice,
            labelProperty
          );
          if (!lattice.equals(sub, lattice.bottom)) absorb(sub);
        }
      }
    }
  }
  return acc;
}

function rowToDocSummary(
  row: SqliteRow,
  lattice: SensitivityLattice
): {
  readonly sensitivity: SensitivityLabel | undefined;
  readonly summary: DocSummary;
} {
  const id = String(row.doc_id ?? '') as DocId;
  let properties: Record<string, unknown> = {};
  if (typeof row.properties_json === 'string') {
    try {
      const parsed = JSON.parse(row.properties_json);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        properties = parsed as Record<string, unknown>;
      }
    } catch {
      properties = {};
    }
  }
  let tags: readonly string[] | undefined;
  if (typeof row.tags_json === 'string') {
    try {
      const parsed = JSON.parse(row.tags_json);
      if (Array.isArray(parsed) && parsed.length > 0) {
        tags = parsed.filter((v): v is string => typeof v === 'string');
      }
    } catch {
      tags = undefined;
    }
  }
  let aliases: readonly string[] | undefined;
  if (typeof row.aliases_json === 'string') {
    try {
      const parsed = JSON.parse(row.aliases_json);
      if (Array.isArray(parsed) && parsed.length > 0) {
        aliases = parsed.filter((v): v is string => typeof v === 'string');
      }
    } catch {
      aliases = undefined;
    }
  }
  let sensitivity: SensitivityLabel | undefined;
  if (
    typeof row.sensitivity_json === 'string' &&
    row.sensitivity_json.length > 0
  ) {
    try {
      sensitivity = lattice.normalize(JSON.parse(row.sensitivity_json));
    } catch {
      sensitivity = lattice.top;
    }
  }
  const summary: DocSummary = {
    ...(aliases ? { aliases } : {}),
    ...(typeof row.body_text === 'string' && row.body_text.length > 0
      ? { bodyText: row.body_text }
      : {}),
    docId: id,
    id,
    properties,
    ...(sensitivity ? { sensitivity } : {}),
    ...(tags ? { tags } : {}),
    title: typeof row.title === 'string' ? row.title : '',
    updatedAt: typeof row.updated_at === 'number' ? row.updated_at : 0,
    version: typeof row.version === 'number' ? row.version : 0,
  };
  return { sensitivity, summary };
}

function parseOffsetCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  const n = Number.parseInt(cursor, 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

/**
 * Creates a real SQLite-backed workspace query store with typed JSON1 generated
 * columns, B-tree indexes, FTS5 full-text search, and fail-closed sensitivity clearance.
 */
export async function createWorkspaceQueryStore(
  options: CreateWorkspaceQueryStoreOptions
): Promise<WorkspaceQueryStore> {
  const prefix = options.tablePrefix ?? 'wq_';
  if (!TABLE_PREFIX_RE.test(prefix)) {
    throw new TypeError(`Invalid tablePrefix "${prefix}"`);
  }
  const tokenizer = options.tokenizer ?? 'unicode61';
  if (!ALLOWED_TOKENIZERS.has(tokenizer)) {
    throw new TypeError(`Unsupported FTS5 tokenizer "${String(tokenizer)}"`);
  }
  const ftsEnabled = options.fts !== false;
  const lattice = options.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const labelProperty = options.labelProperty ?? DEFAULT_SENSITIVITY_PROPERTY;
  const { driver } = options;

  const docsTable = `${prefix}docs`;
  const ftsTable = `${prefix}docs_fts`;
  const metaTable = `${prefix}meta`;

  const docGenCols = (options.generatedColumns ?? []).filter(
    (c) => c.table === 'docs'
  );
  const compiledGenCols = docGenCols.map((spec) => ({
    ...buildGeneratedColumnSql(spec),
    spec,
  }));
  const genColByPath = new Map<string, CompiledColInfo>();
  for (const gc of compiledGenCols) {
    genColByPath.set(gc.spec.path, {
      colName: gc.colName,
      type: gc.spec.type,
    });
  }

  const schemaFingerprint = JSON.stringify({
    bodyTextExtractorVersion: options.bodyTextExtractorVersion ?? 'v1',
    fts: ftsEnabled,
    generatedColumns: compiledGenCols.map((c) => ({
      name: c.spec.name,
      path: c.spec.path,
      storage: c.spec.storage ?? 'virtual',
      type: c.spec.type,
    })),
    tokenizer,
  });

  await driver.exec(
    `CREATE TABLE IF NOT EXISTS ${metaTable} (key TEXT PRIMARY KEY, value TEXT NOT NULL)`
  );

  const existingFpRows = await driver.query<{ readonly value: SqliteValue }>(
    `SELECT value FROM ${metaTable} WHERE key = 'schema_fingerprint'`
  );
  const existingFp = existingFpRows[0]?.value;
  if (typeof existingFp === 'string' && existingFp !== schemaFingerprint) {
    await driver.exec(`DROP TRIGGER IF EXISTS ${prefix}docs_ai`);
    await driver.exec(`DROP TRIGGER IF EXISTS ${prefix}docs_ad`);
    await driver.exec(`DROP TRIGGER IF EXISTS ${prefix}docs_au`);
    await driver.exec(`DROP TABLE IF EXISTS ${ftsTable}`);
    await driver.exec(`DROP TABLE IF EXISTS ${docsTable}`);
  }

  const genColDdl =
    compiledGenCols.length > 0
      ? `,\n  ${compiledGenCols.map((c) => c.ddl).join(',\n  ')}`
      : '';

  await driver.exec(`CREATE TABLE IF NOT EXISTS ${docsTable} (
  doc_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body_text TEXT NOT NULL,
  tags_text TEXT NOT NULL,
  aliases_text TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  aliases_json TEXT NOT NULL,
  properties_json TEXT NOT NULL,
  sensitivity_json TEXT,
  updated_at INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0${genColDdl}
)`);

  for (const gc of compiledGenCols) {
    await driver.exec(
      `CREATE INDEX IF NOT EXISTS ${prefix}idx_${gc.spec.name} ON ${docsTable} (${gc.colName})`
    );
  }

  if (ftsEnabled) {
    await driver.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS ${ftsTable} USING fts5(title, body_text, tags_text, aliases_text, content='${docsTable}', content_rowid='rowid', tokenize='${tokenizer}')`
    );
    await driver.exec(`CREATE TRIGGER IF NOT EXISTS ${prefix}docs_ai AFTER INSERT ON ${docsTable} BEGIN
  INSERT INTO ${ftsTable}(rowid, title, body_text, tags_text, aliases_text)
  VALUES (new.rowid, new.title, new.body_text, new.tags_text, new.aliases_text);
END`);
    await driver.exec(`CREATE TRIGGER IF NOT EXISTS ${prefix}docs_ad AFTER DELETE ON ${docsTable} BEGIN
  INSERT INTO ${ftsTable}(${ftsTable}, rowid, title, body_text, tags_text, aliases_text)
  VALUES ('delete', old.rowid, old.title, old.body_text, old.tags_text, old.aliases_text);
END`);
    await driver.exec(`CREATE TRIGGER IF NOT EXISTS ${prefix}docs_au AFTER UPDATE ON ${docsTable} BEGIN
  INSERT INTO ${ftsTable}(${ftsTable}, rowid, title, body_text, tags_text, aliases_text)
  VALUES ('delete', old.rowid, old.title, old.body_text, old.tags_text, old.aliases_text);
  INSERT INTO ${ftsTable}(rowid, title, body_text, tags_text, aliases_text)
  VALUES (new.rowid, new.title, new.body_text, new.tags_text, new.aliases_text);
END`);
  }

  await driver.exec(
    `INSERT OR REPLACE INTO ${metaTable} (key, value) VALUES ('schema_fingerprint', ?)`,
    [schemaFingerprint]
  );

  let closed = false;
  const assertOpen = () => {
    if (closed) throw new Error('WorkspaceQueryStore is closed');
  };

  const buildOrderBySql = (
    orderBy: readonly QuerySortSpec[] | undefined,
    tableAlias: string,
    defaultSql: string
  ): string => {
    if (!orderBy || orderBy.length === 0) return defaultSql;
    const parts: string[] = [];
    for (const sort of orderBy.slice(0, 4)) {
      const dir = sort.direction === 'desc' ? 'DESC' : 'ASC';
      if (sort.field === 'score') {
        parts.push(`score ${dir}`);
        continue;
      }
      const { expr } = resolveFieldSqlExpr(
        sort.field,
        tableAlias,
        genColByPath
      );
      const nulls =
        sort.nulls === 'first'
          ? ' NULLS FIRST'
          : sort.nulls === 'last'
            ? ' NULLS LAST'
            : '';
      parts.push(`${expr} ${dir}${nulls}`);
    }
    return parts.length > 0 ? parts.join(', ') : defaultSql;
  };

  return {
    close: async () => {
      if (closed) return;
      closed = true;
      await driver.close?.();
    },

    ingest: async (batch) => {
      assertOpen();
      const statements: SqliteStatement[] = [];
      const removeIds = [...(batch.removes ?? []), ...(batch.deletes ?? [])];
      for (const rawId of removeIds) {
        const docId = parseDocId(rawId);
        if (!docId) continue;
        statements.push({
          params: [docId],
          sql: `DELETE FROM ${docsTable} WHERE doc_id = ?`,
        });
      }

      const upserts = [...(batch.docs ?? []), ...(batch.upserts ?? [])];
      for (const item of upserts) {
        const rawId = item.id ?? item.docId ?? item.summary?.id;
        const docId = parseDocId(rawId);
        if (!docId) {
          throw new TypeError(
            `Invalid docId "${String(rawId)}" in ingest batch`
          );
        }
        const props = item.properties ?? item.summary?.properties ?? {};
        const title = item.title ?? item.summary?.title ?? '';
        const tags = item.tags ?? item.summary?.tags ?? [];
        const aliases = item.aliases ?? item.summary?.aliases ?? [];
        const bodyText =
          item.bodyText ??
          item.summary?.bodyText ??
          (item.document
            ? options.bodyTextExtractor
              ? options.bodyTextExtractor(item.document, docId)
              : extractDocumentBodyText(item.document)
            : '');
        const updatedAt =
          item.updatedAt ??
          item.summary?.updatedAt ??
          (typeof props.updatedAt === 'number' ? props.updatedAt : Date.now());
        const version = item.version ?? item.summary?.version ?? 0;
        const sensitivity = computeDocSensitivity(
          item,
          props,
          lattice,
          labelProperty
        );

        statements.push({
          params: [docId],
          sql: `DELETE FROM ${docsTable} WHERE doc_id = ?`,
        });
        statements.push({
          params: [
            docId,
            title,
            bodyText,
            tags.join(' '),
            aliases.join(' '),
            JSON.stringify(tags),
            JSON.stringify(aliases),
            JSON.stringify(props),
            sensitivity ? JSON.stringify(sensitivity) : null,
            Math.floor(updatedAt),
            Math.floor(version),
          ],
          sql: `INSERT INTO ${docsTable} (doc_id, title, body_text, tags_text, aliases_text, tags_json, aliases_json, properties_json, sensitivity_json, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        });
      }

      if (statements.length > 0) {
        await driver.batch(statements);
      }
    },

    queryDocs: async (spec = {}) => {
      assertOpen();
      const params: SqliteValue[] = [];
      const whereSql = compileWhereFilter(
        spec.where,
        'd',
        genColByPath,
        params
      );
      const orderSql = buildOrderBySql(
        spec.orderBy,
        'd',
        'd.updated_at DESC, d.doc_id ASC'
      );
      const rows = await driver.query(
        `SELECT d.doc_id, d.title, d.body_text, d.tags_json, d.aliases_json, d.properties_json, d.sensitivity_json, d.updated_at, d.version FROM ${docsTable} d WHERE ${whereSql} ORDER BY ${orderSql}`,
        params
      );

      const effLattice = spec.sensitivityLattice ?? lattice;
      const clearance = spec.clearance ?? options.clearance;
      const visible: DocSummary[] = [];
      for (const row of rows) {
        const { sensitivity, summary } = rowToDocSummary(row, effLattice);
        if (
          clearance &&
          sensitivity &&
          !effLattice.dominates(clearance, sensitivity)
        ) {
          continue;
        }
        visible.push(summary);
      }

      const offset = parseOffsetCursor(spec.cursor);
      const limit =
        spec.limit !== undefined && spec.limit > 0
          ? Math.floor(spec.limit)
          : visible.length;
      const pageItems = visible.slice(offset, offset + limit);
      const nextOffset = offset + pageItems.length;
      const nextCursor =
        nextOffset < visible.length ? String(nextOffset) : null;

      return {
        items: pageItems,
        nextCursor,
        rows: pageItems,
        ...(spec.includeTotal ? { totalCount: visible.length } : {}),
      };
    },

    searchDocs: async (spec) => {
      assertOpen();
      if (!ftsEnabled) {
        throw new Error('searchDocs requires fts: true on WorkspaceQueryStore');
      }
      const matchQuery = buildFtsMatchQuery(spec.query, spec.fields);
      if (!matchQuery) {
        return {
          hits: [],
          items: [],
          nextCursor: null,
          rows: [],
          ...(spec.includeTotal ? { totalCount: 0 } : {}),
        };
      }

      const params: SqliteValue[] = [matchQuery];
      const whereSql = compileWhereFilter(
        spec.where,
        'd',
        genColByPath,
        params
      );
      const orderSql = buildOrderBySql(
        spec.orderBy,
        'd',
        'score ASC, d.doc_id ASC'
      );

      const rawRows = await driver.query(
        `SELECT d.doc_id, d.title, d.body_text, d.tags_json, d.aliases_json, d.properties_json, d.sensitivity_json, d.updated_at, d.version, bm25(${ftsTable}) AS score, snippet(${ftsTable}, 1, '${SNIPPET_START}', '${SNIPPET_END}', '...', 16) AS raw_snippet FROM ${ftsTable} JOIN ${docsTable} d ON d.rowid = ${ftsTable}.rowid WHERE ${ftsTable} MATCH ? AND ${whereSql} ORDER BY ${orderSql}`,
        params
      );

      const effLattice = spec.sensitivityLattice ?? lattice;
      const clearance = spec.clearance ?? options.clearance;
      const allHits: DocSearchHit[] = [];

      for (const row of rawRows) {
        const { sensitivity, summary } = rowToDocSummary(row, effLattice);
        if (
          clearance &&
          sensitivity &&
          !effLattice.dominates(clearance, sensitivity)
        ) {
          continue;
        }
        const rawSnippet =
          typeof row.raw_snippet === 'string' && row.raw_snippet.length > 0
            ? row.raw_snippet
            : summary.title;
        const { plain, segments } = parseSnippetSegments(rawSnippet);
        const score = typeof row.score === 'number' ? row.score : 0;
        allHits.push({
          docId: summary.id,
          id: summary.id,
          properties: summary.properties,
          score,
          ...(sensitivity ? { sensitivity } : {}),
          snippet: plain,
          snippetSegments: segments,
          summary,
          title: summary.title,
        });
      }

      const offset =
        spec.offset !== undefined
          ? Math.max(0, Math.floor(spec.offset))
          : parseOffsetCursor(spec.cursor);
      const limit =
        spec.limit !== undefined && spec.limit > 0
          ? Math.floor(spec.limit)
          : allHits.length;
      const pageHits = allHits.slice(offset, offset + limit);
      const nextOffset = offset + pageHits.length;
      const nextCursor =
        nextOffset < allHits.length ? String(nextOffset) : null;

      return {
        hits: pageHits,
        items: pageHits,
        nextCursor,
        rows: pageHits,
        ...(spec.includeTotal ? { totalCount: allHits.length } : {}),
      };
    },
  };
}
