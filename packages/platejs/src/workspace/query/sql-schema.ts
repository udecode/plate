import type { SensitivityLattice } from '../../lens/sensitivity';
import { isSafeObjectKey } from '../value-utils.internal';
import type {
  CreateWorkspaceQueryStoreOptions,
  GeneratedColumnSpec,
  SqliteStatement,
} from './types';

const TABLE_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const GENERATED_COL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,48}$/;
const JSON_PATH_SEG_RE = /^[A-Za-z0-9_-]+$/;
const TOKENIZER_RE = /^(?:porter|trigram|unicode61)$/;

/** The names go into SQL as text, so nothing but `storeTables` makes them. */
export type StoreTables = Readonly<ReturnType<typeof storeTables>>;

type PathRoot = 'data.' | 'properties.';

export function validateJsonPath(path: string, root: PathRoot): string {
  if (!path.startsWith(root)) {
    throw new TypeError(
      `Generated column path "${path}" must start with "${root}"`
    );
  }
  const names = path.slice(root.length).split('.');
  if (names.length > 12) throw new TypeError(`Invalid JSON path "${path}"`);
  for (const name of names) {
    if (!JSON_PATH_SEG_RE.test(name) || !isSafeObjectKey(name)) {
      throw new TypeError(`Unsafe JSON path segment "${name}" in "${path}"`);
    }
  }
  return `$.${names.join('.')}`;
}

export function storeTables(options: CreateWorkspaceQueryStoreOptions) {
  const prefix = options.tablePrefix ?? 'wq_';
  const tokenizer = options.tokenizer ?? 'unicode61';
  if (!TABLE_PREFIX_RE.test(prefix)) {
    throw new TypeError(`Invalid tablePrefix "${prefix}"`);
  }
  if (!TOKENIZER_RE.test(tokenizer)) {
    throw new TypeError(`Unsupported FTS5 tokenizer "${String(tokenizer)}"`);
  }
  return {
    docs: `${prefix}docs`,
    fts: `${prefix}docs_fts`,
    meta: `${prefix}meta`,
    prefix,
    records: `${prefix}records`,
    tokenizer,
  };
}

/** The JSON types that SQLite reports for the values of each column type. */
export const JSON_TYPES = {
  boolean: "IN ('true', 'false')",
  number: "IN ('integer', 'real')",
  text: "= 'text'",
};
const COLUMN_TYPES = { boolean: 'INTEGER', number: 'REAL', text: 'TEXT' };

/** The value of a JSON path when it has the type of the column, and NULL otherwise. */
function generatedColumnDdl(spec: GeneratedColumnSpec): string {
  const { name, path, type } = spec;
  if (!GENERATED_COL_NAME_RE.test(name)) {
    throw new TypeError(`Invalid generated column name "${name}"`);
  }
  if (!Object.hasOwn(COLUMN_TYPES, type)) {
    throw new TypeError(`Unsupported generated column type "${String(type)}"`);
  }
  const at =
    spec.table === 'records'
      ? `data_json, '${validateJsonPath(path, 'data.')}'`
      : `properties_json, '${validateJsonPath(path, 'properties.')}'`;
  const json = `json_extract(${at})`;
  const value =
    type === 'boolean' ? `CASE WHEN ${json} THEN 1 ELSE 0 END` : json;
  const mode = spec.storage === 'stored' ? 'STORED' : 'VIRTUAL';
  return `gc_${name} ${COLUMN_TYPES[type]} GENERATED ALWAYS AS (CASE WHEN json_type(${at}) ${JSON_TYPES[type]} THEN ${value} ELSE NULL END) ${mode}`;
}

function dropStatements({ docs, fts, prefix, records }: StoreTables): string[] {
  return [
    ...['ai', 'ad', 'au'].map(
      (name) => `DROP TRIGGER IF EXISTS ${prefix}docs_${name}`
    ),
    ...[fts, docs, records].map((table) => `DROP TABLE IF EXISTS ${table}`),
  ];
}

function createStatements(
  { docs, fts, prefix, records, tokenizer }: StoreTables,
  columns: readonly GeneratedColumnSpec[],
  ftsEnabled: boolean
): string[] {
  const generated = (table: GeneratedColumnSpec['table']) =>
    columns
      .filter((spec) => spec.table === table)
      .map((spec) => `,\n  ${generatedColumnDdl(spec)}`)
      .join('');
  const ftsInsert = `INSERT INTO ${fts}(rowid, title, body_text, tags_text, aliases_text)\n  VALUES (new.rowid, new.fts_title, new.fts_body, new.fts_tags, new.fts_aliases);`;
  const ftsDelete = `DELETE FROM ${fts} WHERE rowid = old.rowid;`;
  return [
    `CREATE TABLE IF NOT EXISTS ${docs} (
  doc_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body_text TEXT NOT NULL,
  tags_text TEXT NOT NULL,
  aliases_text TEXT NOT NULL,
  fts_title TEXT NOT NULL DEFAULT '',
  fts_body TEXT NOT NULL DEFAULT '',
  fts_tags TEXT NOT NULL DEFAULT '',
  fts_aliases TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL,
  aliases_json TEXT NOT NULL,
  properties_json TEXT NOT NULL,
  summary_json TEXT NOT NULL DEFAULT '{}',
  sensitivity_json TEXT,
  updated_at INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0${generated('docs')}
)`,
    `CREATE TABLE IF NOT EXISTS ${records} (
  doc_id TEXT NOT NULL,
  record_set TEXT NOT NULL,
  record_id TEXT NOT NULL,
  data_json TEXT NOT NULL,
  sensitivity_json TEXT${generated('records')},
  PRIMARY KEY (doc_id, record_set, record_id)
)`,
    `CREATE INDEX IF NOT EXISTS ${prefix}idx_records_set_doc ON ${records} (record_set, doc_id)`,
    ...columns.map(({ name, table }) =>
      table === 'docs'
        ? `CREATE INDEX IF NOT EXISTS ${prefix}idx_${name} ON ${docs} (gc_${name})`
        : `CREATE INDEX IF NOT EXISTS ${prefix}idx_rec_${name} ON ${records} (gc_${name})`
    ),
    ...(ftsEnabled
      ? [
          `CREATE VIRTUAL TABLE IF NOT EXISTS ${fts} USING fts5(title, body_text, tags_text, aliases_text, tokenize='${tokenizer}')`,
          `CREATE TRIGGER IF NOT EXISTS ${prefix}docs_ai AFTER INSERT ON ${docs} BEGIN\n  ${ftsInsert}\nEND`,
          `CREATE TRIGGER IF NOT EXISTS ${prefix}docs_ad AFTER DELETE ON ${docs} BEGIN\n  ${ftsDelete}\nEND`,
          `CREATE TRIGGER IF NOT EXISTS ${prefix}docs_au AFTER UPDATE ON ${docs} BEGIN\n  ${ftsDelete}\n  ${ftsInsert}\nEND`,
        ]
      : []),
  ];
}

export const setMeta = (
  { meta }: StoreTables,
  key: 'needs_rebuild' | 'schema_fingerprint',
  value: string
): SqliteStatement => ({
  params: [value],
  sql: `INSERT OR REPLACE INTO ${meta} (key, value) VALUES ('${key}', ?)`,
});

/** Creates the tables. It drops the old ones first when they have another schema. */
export async function initializeQuerySchema(
  options: CreateWorkspaceQueryStoreOptions,
  tables: StoreTables,
  security: Readonly<{ labelProperty: string; lattice: SensitivityLattice }>
): Promise<Readonly<{ needsRebuild: boolean; schemaFingerprint: string }>> {
  const { driver } = options;
  const ftsEnabled = options.fts !== false;
  const columns = (['docs', 'records'] as const).flatMap((table) =>
    (options.generatedColumns ?? []).filter((spec) => spec.table === table)
  );
  const create = createStatements(tables, columns, ftsEnabled);
  const schemaFingerprint = JSON.stringify({
    bodyTextExtractorVersion: options.bodyTextExtractorVersion ?? 'v1',
    fts: ftsEnabled,
    generatedColumns: columns.map(({ name, path, storage, table, type }) => ({
      name,
      path,
      storage: storage ?? 'virtual',
      table,
      type,
    })),
    labelProperty: security.labelProperty,
    latticeFingerprint: security.lattice.fingerprint,
    schemaVersion: 4,
    tokenizer: tables.tokenizer,
  });
  await driver.exec(
    `CREATE TABLE IF NOT EXISTS ${tables.meta} (key TEXT PRIMARY KEY, value TEXT NOT NULL)`
  );
  const metaRows = await driver.query(
    `SELECT key, value FROM ${tables.meta} WHERE key IN ('schema_fingerprint', 'needs_rebuild')`
  );
  const meta = new Map(metaRows.map((row) => [row.key, row.value]));
  const isCurrent = meta.get('schema_fingerprint') === schemaFingerprint;
  const statements: SqliteStatement[] = create.map((sql) => ({ sql }));
  if (!isCurrent) {
    statements.unshift(...dropStatements(tables).map((sql) => ({ sql })));
    statements.push(
      setMeta(tables, 'schema_fingerprint', schemaFingerprint),
      setMeta(tables, 'needs_rebuild', '1')
    );
  }
  await driver.batch(statements);
  return {
    needsRebuild: !isCurrent || meta.get('needs_rebuild') !== '0',
    schemaFingerprint,
  };
}
