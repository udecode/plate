import { sha256HexSync } from '../../core/sha256';
import { WorkspaceQueryError } from './errors';
import { cjkSegmenterFingerprint, MAX_FTS_FILTER_FIELDS } from './fts-text';
import type {
  FtsTokenizerSpec,
  GeneratedColumnSpec,
  SqliteStatement,
} from './types';

export const WORKSPACE_QUERY_SCHEMA_VERSION = 3;
const DEFAULT_TABLE_PREFIX = 'wq_';
const MIN_SQLITE_VERSION = Object.freeze({
  major: 3,
  minor: 31,
  patch: 0,
});

const TABLE_PREFIX_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,48}$/;
const FORBIDDEN_PATH_SEGMENTS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export type NormalizedGeneratedColumn = Readonly<{
  columnName: string;
  indexName: string;
  jsonPath: string;
  name: string;
  path: string;
  storage: 'stored' | 'virtual';
  table: 'docs' | 'records';
  type: 'boolean' | 'number' | 'text';
}>;

const NORMALIZED_GENERATED_COLUMNS = new WeakSet<object>();

export const isTrustedNormalizedGeneratedColumn = (
  col: object
): col is NormalizedGeneratedColumn => NORMALIZED_GENERATED_COLUMNS.has(col);

export type NormalizedSchemaConfig = Readonly<{
  bodyTextExtractorVersion: string;
  fts: boolean;
  ftsFilterFields: readonly string[];
  generatedColumns: readonly NormalizedGeneratedColumn[];
  schemaFingerprint: string;
  storeBlocks: boolean;
  tablePrefix: string;
  tokenizer: FtsTokenizerSpec;
}>;

/** Escapes a single SQLite string literal (`'` -> `''`). */
export const quoteSqlStringLiteral = (value: string): string => {
  if (value.includes('\0')) {
    throw new WorkspaceQueryError(
      'invalid-config',
      'SQL string literal cannot contain NUL bytes.'
    );
  }

  return `'${value.replaceAll("'", "''")}'`;
};

/**
 * Encodes property/data path segments into a SQLite JSON1 path (`$."seg1"."seg2"`).
 * Using `JSON.stringify` per segment escapes quotes/backslashes/control chars and causes
 * SQLite JSON1 to reject array traversal (`$.arr."0"` -> `NULL`), matching JS `readSummaryField`.
 */
export const encodeJson1Path = (segments: readonly string[]): string => {
  if (segments.length === 0) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'JSON path cannot be empty.'
    );
  }

  return `$.${segments.map((seg) => JSON.stringify(seg)).join('.')}`;
};

/** Parses and validates a `properties.<...>` or `data.<...>` path into its segments. */
export const parseJsonFieldPath = (
  field: string,
  expectedPrefix: 'data.' | 'properties.'
): readonly string[] => {
  if (
    typeof field !== 'string' ||
    field.length === 0 ||
    field.length > 256 ||
    field.includes('\0') ||
    !field.startsWith(expectedPrefix)
  ) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `Field path "${String(field)}" must start with "${expectedPrefix}" and contain no NUL bytes.`
    );
  }

  const rawRest = field.slice(expectedPrefix.length);
  const segments = rawRest.split('.');

  if (segments.length === 0) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `Field path "${field}" is missing a property segment.`
    );
  }
  for (const segment of segments) {
    if (segment.length === 0 || FORBIDDEN_PATH_SEGMENTS.has(segment)) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Field path "${field}" contains invalid segment "${segment}".`
      );
    }
  }

  return segments;
};

export const validateTablePrefix = (prefix: string | undefined): string => {
  const resolved = prefix ?? DEFAULT_TABLE_PREFIX;

  if (typeof resolved !== 'string' || !TABLE_PREFIX_PATTERN.test(resolved)) {
    throw new WorkspaceQueryError(
      'invalid-config',
      `Invalid tablePrefix "${String(resolved)}": expected ${TABLE_PREFIX_PATTERN.source}.`
    );
  }

  return resolved;
};

export const validateSqlAlias = (
  alias: string | undefined,
  fallback: string
): string => {
  const resolved = alias ?? fallback;

  if (typeof resolved !== 'string' || !IDENTIFIER_PATTERN.test(resolved)) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `Invalid SQL alias "${String(resolved)}": expected ${IDENTIFIER_PATTERN.source}.`
    );
  }

  return resolved;
};

const validateTokenizer = (
  tokenizer: FtsTokenizerSpec | undefined
): FtsTokenizerSpec => {
  const resolved = tokenizer ?? 'unicode61';

  if (
    resolved !== 'unicode61' &&
    resolved !== 'porter' &&
    resolved !== 'trigram'
  ) {
    throw new WorkspaceQueryError(
      'invalid-config',
      `Unsupported FTS5 tokenizer "${String(resolved)}".`
    );
  }

  return resolved;
};

const ftsTokenizerSqlClause = (tokenizer: FtsTokenizerSpec): string => {
  switch (tokenizer) {
    case 'porter': {
      return 'porter unicode61 remove_diacritics 2';
    }
    case 'trigram': {
      return 'trigram';
    }
    default: {
      return 'unicode61 remove_diacritics 2';
    }
  }
};

export const normalizeSchemaConfig = (
  options: Readonly<{
    bodyTextExtractorVersion?: string;
    fts?: boolean;
    ftsFilterFields?: readonly string[];
    generatedColumns?: readonly GeneratedColumnSpec[];
    storeBlocks?: boolean;
    tablePrefix?: string;
    tokenizer?: FtsTokenizerSpec;
  }>
): NormalizedSchemaConfig => {
  const tablePrefix = validateTablePrefix(options.tablePrefix);
  const tokenizer = validateTokenizer(options.tokenizer);
  const fts = options.fts ?? true;
  const bodyTextExtractorVersion = options.bodyTextExtractorVersion ?? 'v1';

  const normalizedFtsFilterFields: string[] = [];

  if (options.ftsFilterFields !== undefined) {
    if (!Array.isArray(options.ftsFilterFields)) {
      throw new WorkspaceQueryError(
        'invalid-config',
        'ftsFilterFields must be an array of "properties.<path>" strings.'
      );
    }
    if (options.ftsFilterFields.length > MAX_FTS_FILTER_FIELDS) {
      throw new WorkspaceQueryError(
        'invalid-config',
        `ftsFilterFields supports at most ${MAX_FTS_FILTER_FIELDS} fields.`
      );
    }
    if (options.ftsFilterFields.length > 0 && !fts) {
      throw new WorkspaceQueryError(
        'invalid-config',
        'ftsFilterFields requires fts: true.'
      );
    }
    if (options.ftsFilterFields.length > 0 && tokenizer === 'trigram') {
      throw new WorkspaceQueryError(
        'invalid-config',
        'ftsFilterFields is not supported with tokenizer: "trigram".'
      );
    }

    const seenFtsFields = new Set<string>();

    for (const rawField of options.ftsFilterFields) {
      try {
        parseJsonFieldPath(rawField, 'properties.');
      } catch (error) {
        throw new WorkspaceQueryError(
          'invalid-config',
          error instanceof Error
            ? error.message
            : 'Invalid ftsFilterFields path.',
          { cause: error }
        );
      }
      if (seenFtsFields.has(rawField)) {
        throw new WorkspaceQueryError(
          'invalid-config',
          `Duplicate ftsFilterFields entry "${rawField}".`
        );
      }
      seenFtsFields.add(rawField);
      normalizedFtsFilterFields.push(rawField);
    }
    normalizedFtsFilterFields.sort();
  }

  if (
    typeof bodyTextExtractorVersion !== 'string' ||
    bodyTextExtractorVersion.includes('\0')
  ) {
    throw new WorkspaceQueryError(
      'invalid-config',
      'bodyTextExtractorVersion must be a string without NUL bytes.'
    );
  }

  const seenPerTable = {
    docs: new Set<string>(),
    records: new Set<string>(),
  };
  const seenPathsPerTable = {
    docs: new Set<string>(),
    records: new Set<string>(),
  };
  const normalizedCols: NormalizedGeneratedColumn[] = [];

  for (const spec of options.generatedColumns ?? []) {
    if (spec.table !== 'docs' && spec.table !== 'records') {
      throw new WorkspaceQueryError(
        'invalid-config',
        `Invalid generatedColumn table "${String(spec.table)}".`
      );
    }
    if (typeof spec.name !== 'string' || !IDENTIFIER_PATTERN.test(spec.name)) {
      throw new WorkspaceQueryError(
        'invalid-config',
        `Invalid generatedColumn name "${String(spec.name)}": expected ${IDENTIFIER_PATTERN.source}.`
      );
    }
    if (
      spec.type !== 'boolean' &&
      spec.type !== 'number' &&
      spec.type !== 'text'
    ) {
      throw new WorkspaceQueryError(
        'invalid-config',
        `Invalid generatedColumn type "${String(spec.type)}" for "${spec.name}".`
      );
    }
    const storage = spec.storage ?? 'virtual';

    if (storage !== 'virtual' && storage !== 'stored') {
      throw new WorkspaceQueryError(
        'invalid-config',
        `Invalid generatedColumn storage "${String(storage)}" for "${spec.name}".`
      );
    }
    const lowerName = spec.name.toLowerCase();

    if (seenPerTable[spec.table].has(lowerName)) {
      throw new WorkspaceQueryError(
        'invalid-config',
        `Duplicate generatedColumn name "${spec.name}" (case-insensitive) on table "${spec.table}".`
      );
    }
    seenPerTable[spec.table].add(lowerName);

    const expectedPrefix = spec.table === 'docs' ? 'properties.' : 'data.';
    let segments: readonly string[];

    try {
      segments = parseJsonFieldPath(spec.path, expectedPrefix);
    } catch (error) {
      throw new WorkspaceQueryError(
        'invalid-config',
        error instanceof Error
          ? error.message
          : 'Invalid generatedColumn path.',
        { cause: error }
      );
    }

    const pathKey = `${spec.path}\0${spec.type}`;

    if (seenPathsPerTable[spec.table].has(pathKey)) {
      throw new WorkspaceQueryError(
        'invalid-config',
        `Duplicate generatedColumn for path "${spec.path}" and type "${spec.type}" on table "${spec.table}".`
      );
    }
    seenPathsPerTable[spec.table].add(pathKey);

    const jsonPath = encodeJson1Path(segments);
    const columnName = `gc_${spec.name}`;
    const indexName = `${tablePrefix}idx_${spec.table}_${columnName}`;

    const normalizedCol: NormalizedGeneratedColumn = Object.freeze({
      columnName,
      indexName,
      jsonPath,
      name: spec.name,
      path: spec.path,
      storage,
      table: spec.table,
      type: spec.type,
    });

    NORMALIZED_GENERATED_COLUMNS.add(normalizedCol);
    normalizedCols.push(normalizedCol);
  }

  const storeBlocks = options.storeBlocks === true;
  const fingerprintPayload = JSON.stringify({
    bodyTextExtractorVersion,
    cjkSegmenter: fts ? cjkSegmenterFingerprint(tokenizer) : 'none',
    fts,
    ftsFilterFields: normalizedFtsFilterFields,
    generatedColumns: normalizedCols.map((c) => ({
      name: c.name,
      path: c.path,
      storage: c.storage,
      table: c.table,
      type: c.type,
    })),
    schemaVersion: WORKSPACE_QUERY_SCHEMA_VERSION,
    storeBlocks,
    tablePrefix,
    tokenizer,
  });

  return Object.freeze({
    bodyTextExtractorVersion,
    fts,
    ftsFilterFields: Object.freeze(normalizedFtsFilterFields),
    generatedColumns: Object.freeze(normalizedCols),
    schemaFingerprint: sha256HexSync(fingerprintPayload),
    storeBlocks,
    tablePrefix,
    tokenizer,
  });
};

const generatedColumnDdl = (
  col: NormalizedGeneratedColumn,
  jsonColumn: 'data_json' | 'properties_json'
): string => {
  const pathLit = quoteSqlStringLiteral(col.jsonPath);
  const storageSql = col.storage === 'stored' ? 'STORED' : 'VIRTUAL';

  switch (col.type) {
    case 'boolean': {
      return `"${col.columnName}" INTEGER GENERATED ALWAYS AS (CASE json_type(${jsonColumn}, ${pathLit}) WHEN 'true' THEN 1 WHEN 'false' THEN 0 ELSE NULL END) ${storageSql}`;
    }
    case 'number': {
      return `"${col.columnName}" REAL GENERATED ALWAYS AS (CASE WHEN json_type(${jsonColumn}, ${pathLit}) IN ('integer', 'real') THEN CAST(json_extract(${jsonColumn}, ${pathLit}) AS REAL) ELSE NULL END) ${storageSql}`;
    }
    default: {
      return `"${col.columnName}" TEXT GENERATED ALWAYS AS (CASE WHEN json_type(${jsonColumn}, ${pathLit}) = 'text' THEN json_extract(${jsonColumn}, ${pathLit}) ELSE NULL END) ${storageSql}`;
    }
  }
};

/**
 * Drops strictly the exact tables and triggers owned by `tablePrefix`.
 * Never uses wildcard `LIKE` patterns, so shared SQLite DBs (e.g. `local_sync_chunks`) stay safe.
 */
export const buildDropOwnedStatements = (
  tablePrefix: string
): readonly SqliteStatement[] => {
  const p = tablePrefix;

  return Object.freeze([
    { sql: `DROP TRIGGER IF EXISTS "${p}docs_ai"` },
    { sql: `DROP TRIGGER IF EXISTS "${p}docs_ad"` },
    { sql: `DROP TRIGGER IF EXISTS "${p}docs_au"` },
    { sql: `DROP TABLE IF EXISTS "${p}docs_fts"` },
    { sql: `DROP TABLE IF EXISTS "${p}doc_block_heights"` },
    { sql: `DROP TABLE IF EXISTS "${p}doc_blocks"` },
    { sql: `DROP TABLE IF EXISTS "${p}doc_skeletons"` },
    { sql: `DROP TABLE IF EXISTS "${p}doc_tags"` },
    { sql: `DROP TABLE IF EXISTS "${p}doc_aliases"` },
    { sql: `DROP TABLE IF EXISTS "${p}doc_links"` },
    { sql: `DROP TABLE IF EXISTS "${p}records"` },
    { sql: `DROP TABLE IF EXISTS "${p}docs"` },
    { sql: `DROP TABLE IF EXISTS "${p}meta"` },
  ]);
};

/** Builds external-content FTS5 sync triggers with `WHEN` early cutoff on indexed text columns. */
export const buildFtsTriggerStatements = (
  tablePrefix: string,
  hasScopeTokens = false
): readonly SqliteStatement[] => {
  const p = tablePrefix;
  const ftsCols = hasScopeTokens
    ? 'title_fts, body_text, tags_text, aliases_text, scope_tokens'
    : 'title_fts, body_text, tags_text, aliases_text';
  const newVals = hasScopeTokens
    ? 'new.rowid, new.title_fts, new.body_text, new.tags_text, new.aliases_text, new.scope_tokens'
    : 'new.rowid, new.title_fts, new.body_text, new.tags_text, new.aliases_text';
  const oldVals = hasScopeTokens
    ? `'delete', old.rowid, old.title_fts, old.body_text, old.tags_text, old.aliases_text, old.scope_tokens`
    : `'delete', old.rowid, old.title_fts, old.body_text, old.tags_text, old.aliases_text`;
  const whenDiff = hasScopeTokens
    ? 'old.title_fts IS NOT new.title_fts OR old.body_text IS NOT new.body_text OR old.tags_text IS NOT new.tags_text OR old.aliases_text IS NOT new.aliases_text OR old.scope_tokens IS NOT new.scope_tokens'
    : 'old.title_fts IS NOT new.title_fts OR old.body_text IS NOT new.body_text OR old.tags_text IS NOT new.tags_text OR old.aliases_text IS NOT new.aliases_text';

  return Object.freeze([
    {
      sql: `CREATE TRIGGER "${p}docs_ai" AFTER INSERT ON "${p}docs" BEGIN INSERT INTO "${p}docs_fts"(rowid, ${ftsCols}) VALUES (${newVals}); END`,
    },
    {
      sql: `CREATE TRIGGER "${p}docs_ad" AFTER DELETE ON "${p}docs" BEGIN INSERT INTO "${p}docs_fts"("${p}docs_fts", rowid, ${ftsCols}) VALUES (${oldVals}); END`,
    },
    {
      sql: `CREATE TRIGGER "${p}docs_au" AFTER UPDATE OF ${ftsCols} ON "${p}docs" WHEN ${whenDiff} BEGIN INSERT INTO "${p}docs_fts"("${p}docs_fts", rowid, ${ftsCols}) VALUES (${oldVals}); INSERT INTO "${p}docs_fts"(rowid, ${ftsCols}) VALUES (${newVals}); END`,
    },
  ]);
};

/** Builds single-statement DDL creating all derived tables, indexes, and optional FTS5 virtual table. */
export const buildCreateSchemaStatements = (
  config: NormalizedSchemaConfig,
  options: Readonly<{
    includeFtsTriggers: boolean;
    initialIndexGeneration?: number;
    initialState: 'rebuilding' | 'uninitialized';
  }>
): readonly SqliteStatement[] => {
  const p = config.tablePrefix;
  const docGcs = config.generatedColumns.filter((c) => c.table === 'docs');
  const recGcs = config.generatedColumns.filter((c) => c.table === 'records');

  const hasScopeTokens = config.ftsFilterFields.length > 0;
  const docCols = [
    'rowid INTEGER PRIMARY KEY',
    'doc_id TEXT NOT NULL UNIQUE COLLATE BINARY',
    "title TEXT NOT NULL DEFAULT '' COLLATE BINARY",
    "title_fts TEXT NOT NULL DEFAULT ''",
    'collection TEXT COLLATE BINARY',
    "body_text TEXT NOT NULL DEFAULT ''",
    "tags_text TEXT NOT NULL DEFAULT ''",
    "aliases_text TEXT NOT NULL DEFAULT ''",
    ...(hasScopeTokens ? ["scope_tokens TEXT NOT NULL DEFAULT ''"] : []),
    "tags_json TEXT NOT NULL DEFAULT '[]'",
    "aliases_json TEXT NOT NULL DEFAULT '[]'",
    "properties_json TEXT NOT NULL DEFAULT '{}'",
    'summary_json TEXT NOT NULL',
    'summary_revision INTEGER NOT NULL DEFAULT 0',
    'grant_generation INTEGER NOT NULL DEFAULT 0',
    "content_hash TEXT NOT NULL DEFAULT ''",
    'sensitivity_json TEXT',
    ...docGcs.map((c) => generatedColumnDdl(c, 'properties_json')),
  ];

  const recCols = [
    'doc_id TEXT NOT NULL COLLATE BINARY',
    'record_set TEXT NOT NULL COLLATE BINARY',
    'record_id TEXT NOT NULL COLLATE BINARY',
    'data_json TEXT NOT NULL',
    'sensitivity_json TEXT',
    ...recGcs.map((c) => generatedColumnDdl(c, 'data_json')),
    'PRIMARY KEY (doc_id, record_set, record_id)',
  ];

  const stmts: SqliteStatement[] = [
    {
      sql: `CREATE TABLE "${p}meta" (key TEXT PRIMARY KEY COLLATE BINARY, value TEXT NOT NULL)`,
    },
    { sql: `CREATE TABLE "${p}docs" (${docCols.join(', ')})` },
    {
      sql: `CREATE INDEX "${p}idx_docs_collection" ON "${p}docs" (collection COLLATE BINARY, doc_id COLLATE BINARY)`,
    },
    {
      sql: `CREATE INDEX "${p}idx_docs_title" ON "${p}docs" (title COLLATE BINARY, doc_id COLLATE BINARY)`,
    },
    ...docGcs.map((col) => ({
      sql:
        col.type === 'text'
          ? `CREATE INDEX "${col.indexName}" ON "${p}docs" ("${col.columnName}" COLLATE BINARY, doc_id COLLATE BINARY)`
          : `CREATE INDEX "${col.indexName}" ON "${p}docs" ("${col.columnName}", doc_id COLLATE BINARY)`,
    })),
    {
      sql: `CREATE TABLE "${p}doc_tags" (doc_id TEXT NOT NULL COLLATE BINARY, tag TEXT NOT NULL COLLATE BINARY, PRIMARY KEY (doc_id, tag))`,
    },
    {
      sql: `CREATE INDEX "${p}idx_doc_tags_tag" ON "${p}doc_tags" (tag COLLATE BINARY, doc_id COLLATE BINARY)`,
    },
    {
      sql: `CREATE TABLE "${p}doc_aliases" (doc_id TEXT NOT NULL COLLATE BINARY, alias TEXT NOT NULL COLLATE BINARY, PRIMARY KEY (doc_id, alias))`,
    },
    {
      sql: `CREATE INDEX "${p}idx_doc_aliases_alias" ON "${p}doc_aliases" (alias COLLATE BINARY, doc_id COLLATE BINARY)`,
    },
    {
      sql: `CREATE TABLE "${p}doc_links" (source_id TEXT NOT NULL COLLATE BINARY, ordinal INTEGER NOT NULL, kind TEXT NOT NULL COLLATE BINARY, target_id TEXT NOT NULL COLLATE BINARY, PRIMARY KEY (source_id, ordinal))`,
    },
    {
      sql: `CREATE INDEX "${p}idx_doc_links_target" ON "${p}doc_links" (target_id COLLATE BINARY, kind COLLATE BINARY, source_id COLLATE BINARY)`,
    },
    { sql: `CREATE TABLE "${p}records" (${recCols.join(', ')})` },
    {
      sql: `CREATE INDEX "${p}idx_records_set" ON "${p}records" (record_set COLLATE BINARY, doc_id COLLATE BINARY, record_id COLLATE BINARY)`,
    },
    ...recGcs.map((col) => ({
      sql:
        col.type === 'text'
          ? `CREATE INDEX "${col.indexName}" ON "${p}records" (record_set COLLATE BINARY, "${col.columnName}" COLLATE BINARY, doc_id COLLATE BINARY, record_id COLLATE BINARY)`
          : `CREATE INDEX "${col.indexName}" ON "${p}records" (record_set COLLATE BINARY, "${col.columnName}", doc_id COLLATE BINARY, record_id COLLATE BINARY)`,
    })),
  ];

  if (config.storeBlocks) {
    stmts.push(
      {
        sql: `CREATE TABLE "${p}doc_skeletons" (doc_id TEXT PRIMARY KEY COLLATE BINARY, view_revision TEXT NOT NULL, block_count INTEGER NOT NULL, schema TEXT, updated_at INTEGER NOT NULL)`,
      },
      {
        sql: `CREATE TABLE "${p}doc_blocks" (doc_id TEXT NOT NULL COLLATE BINARY, block_index INTEGER NOT NULL, block_id TEXT NOT NULL COLLATE BINARY, block_type TEXT NOT NULL, block_hash TEXT NOT NULL, byte_length INTEGER NOT NULL, block_json TEXT NOT NULL, PRIMARY KEY (doc_id, block_index))`,
      },
      {
        sql: `CREATE INDEX "${p}idx_doc_blocks_id" ON "${p}doc_blocks" (doc_id COLLATE BINARY, block_id COLLATE BINARY)`,
      },
      {
        sql: `CREATE TABLE "${p}doc_block_heights" (doc_id TEXT NOT NULL COLLATE BINARY, layout_key TEXT NOT NULL COLLATE BINARY, block_id TEXT NOT NULL COLLATE BINARY, block_hash TEXT NOT NULL, height_hint REAL NOT NULL, PRIMARY KEY (doc_id, layout_key, block_id))`,
      }
    );
  }

  if (config.fts) {
    const ftsCols = hasScopeTokens
      ? 'title_fts, body_text, tags_text, aliases_text, scope_tokens'
      : 'title_fts, body_text, tags_text, aliases_text';

    stmts.push({
      sql: `CREATE VIRTUAL TABLE "${p}docs_fts" USING fts5(${ftsCols}, content=${quoteSqlStringLiteral(`${p}docs`)}, content_rowid='rowid', tokenize=${quoteSqlStringLiteral(ftsTokenizerSqlClause(config.tokenizer))})`,
    });
    if (options.includeFtsTriggers) {
      stmts.push(...buildFtsTriggerStatements(p, hasScopeTokens));
    }
  }

  stmts.push(
    {
      params: ['schema_version', String(WORKSPACE_QUERY_SCHEMA_VERSION)],
      sql: `INSERT OR REPLACE INTO "${p}meta" (key, value) VALUES (?, ?)`,
    },
    {
      params: ['schema_fingerprint', config.schemaFingerprint],
      sql: `INSERT OR REPLACE INTO "${p}meta" (key, value) VALUES (?, ?)`,
    },
    {
      params: ['state', options.initialState],
      sql: `INSERT OR REPLACE INTO "${p}meta" (key, value) VALUES (?, ?)`,
    },
    {
      params: ['index_generation', String(options.initialIndexGeneration ?? 0)],
      sql: `INSERT OR REPLACE INTO "${p}meta" (key, value) VALUES (?, ?)`,
    }
  );

  return Object.freeze(stmts);
};

/** Parses `sqlite_version()` string and asserts `>= 3.31.0` (or `>= 3.34.0` for trigram FTS5). */
export const assertSupportedSqliteVersion = (
  rawVersion: unknown,
  tokenizer: FtsTokenizerSpec = 'unicode61'
): void => {
  if (typeof rawVersion !== 'string') {
    throw new WorkspaceQueryError(
      'unsupported-sqlite',
      'Could not read sqlite_version() from SqliteQueryDriver.'
    );
  }
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(rawVersion.trim());

  if (!match) {
    throw new WorkspaceQueryError(
      'unsupported-sqlite',
      `Unrecognized sqlite_version() format "${rawVersion}".`
    );
  }
  const major = Number.parseInt(match[1] ?? '0', 10);
  const minor = Number.parseInt(match[2] ?? '0', 10);
  const patch = Number.parseInt(match[3] ?? '0', 10);
  const minMinor = tokenizer === 'trigram' ? 34 : MIN_SQLITE_VERSION.minor;
  const ok =
    major > MIN_SQLITE_VERSION.major ||
    (major === MIN_SQLITE_VERSION.major &&
      (minor > minMinor ||
        (minor === minMinor && patch >= MIN_SQLITE_VERSION.patch)));

  if (!ok) {
    throw new WorkspaceQueryError(
      'unsupported-sqlite',
      `WorkspaceQueryStore requires SQLite >= ${MIN_SQLITE_VERSION.major}.${minMinor}.${MIN_SQLITE_VERSION.patch}${tokenizer === 'trigram' ? ' for FTS5 trigram tokenizer' : ' for generated columns'}, got ${rawVersion}.`
    );
  }
};

/** Asserts the SQLite database uses UTF-8 encoding so `COLLATE BINARY` matches Unicode code-point order. */
export const assertUtf8SqliteEncoding = (rawEncoding: unknown): void => {
  if (typeof rawEncoding !== 'string') return;
  if (rawEncoding.trim().toLowerCase() !== 'utf-8') {
    throw new WorkspaceQueryError(
      'unsupported-sqlite',
      `WorkspaceQueryStore requires a UTF-8 SQLite database for code-point ordering parity, got "${rawEncoding}".`
    );
  }
};
