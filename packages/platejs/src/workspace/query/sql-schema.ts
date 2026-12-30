import type { SensitivityLattice } from '../../lens/sensitivity';
import { isSafeObjectKey } from '../value-utils.internal';
import type {
  CreateWorkspaceQueryStoreOptions,
  FtsTokenizerSpec,
  GeneratedColumnSpec,
  SqliteStatement,
  SqliteValue,
} from './types';

const GENERATED_COL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,48}$/;
const JSON_PATH_SEG_RE = /^[A-Za-z0-9_-]+$/;

export interface CompiledColInfo {
  readonly colName: string;
  readonly type: 'boolean' | 'number' | 'text';
}

export function validateJsonPath(
  path: string,
  rootPrefix: 'data.' | 'properties.'
): string {
  if (!path.startsWith(rootPrefix)) {
    throw new TypeError(
      `Generated column path "${path}" must start with "${rootPrefix}"`
    );
  }
  const segs = path.slice(rootPrefix.length).split('.');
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
  const isRecord = spec.table === 'records';
  const jsonCol = isRecord ? 'data_json' : 'properties_json';
  const jsonPath = validateJsonPath(
    spec.path,
    isRecord ? 'data.' : 'properties.'
  );
  const colName = `gc_${spec.name}`;
  const mode = spec.storage === 'stored' ? 'STORED' : 'VIRTUAL';
  const typeCheck = `json_type(${jsonCol}, '${jsonPath}')`;
  const extract = `json_extract(${jsonCol}, '${jsonPath}')`;
  const colSpecs: Record<string, readonly [string, string]> = {
    boolean: [
      'INTEGER',
      `CASE WHEN ${typeCheck} IN ('true', 'false') THEN CASE WHEN ${extract} THEN 1 ELSE 0 END ELSE NULL END`,
    ],
    number: [
      'REAL',
      `CASE WHEN ${typeCheck} IN ('integer', 'real') THEN ${extract} ELSE NULL END`,
    ],
    text: [
      'TEXT',
      `CASE WHEN ${typeCheck} = 'text' THEN ${extract} ELSE NULL END`,
    ],
  };
  const resolved = colSpecs[spec.type];
  if (!resolved) {
    throw new TypeError(
      `Unsupported generated column type "${String(spec.type)}"`
    );
  }
  return {
    colName,
    ddl: `${colName} ${resolved[0]} GENERATED ALWAYS AS (${resolved[1]}) ${mode}`,
    jsonPath,
  };
}

export async function initializeQuerySchema(params: {
  readonly ftsEnabled: boolean;
  readonly labelProperty: string;
  readonly lattice: SensitivityLattice;
  readonly options: CreateWorkspaceQueryStoreOptions;
  readonly prefix: string;
  readonly tokenizer: FtsTokenizerSpec;
}): Promise<{
  readonly genColByPath: Map<string, CompiledColInfo>;
  readonly needsRebuild: boolean;
  readonly recordGenColByPath: Map<string, CompiledColInfo>;
  readonly schemaFingerprint: string;
}> {
  const { ftsEnabled, labelProperty, lattice, options, prefix, tokenizer } =
    params;
  const { driver } = options;
  const docsTable = `${prefix}docs`;
  const ftsTable = `${prefix}docs_fts`;
  const metaTable = `${prefix}meta`;
  const recordsTable = `${prefix}records`;

  const compileCols = (table: 'docs' | 'records') => {
    const compiled = (options.generatedColumns ?? [])
      .filter((c) => c.table === table)
      .map((spec) => ({ ...buildGeneratedColumnSql(spec), spec }));
    const byPath = new Map<string, CompiledColInfo>();
    for (const gc of compiled) {
      byPath.set(gc.spec.path, { colName: gc.colName, type: gc.spec.type });
    }
    const ddlSuffix =
      compiled.length > 0
        ? `,\n  ${compiled.map((c) => c.ddl).join(',\n  ')}`
        : '';
    return { byPath, compiled, ddlSuffix };
  };

  const docCols = compileCols('docs');
  const recCols = compileCols('records');

  const schemaFingerprint = JSON.stringify({
    bodyTextExtractorVersion: options.bodyTextExtractorVersion ?? 'v1',
    fts: ftsEnabled,
    generatedColumns: [...docCols.compiled, ...recCols.compiled].map((c) => ({
      name: c.spec.name,
      path: c.spec.path,
      storage: c.spec.storage ?? 'virtual',
      table: c.spec.table,
      type: c.spec.type,
    })),
    labelProperty,
    latticeFingerprint: lattice.fingerprint,
    schemaVersion: 4,
    tokenizer,
  });

  await driver.exec(
    `CREATE TABLE IF NOT EXISTS ${metaTable} (key TEXT PRIMARY KEY, value TEXT NOT NULL)`
  );
  const metaRows = await driver.query<{
    readonly key: SqliteValue;
    readonly value: SqliteValue;
  }>(
    `SELECT key, value FROM ${metaTable} WHERE key IN ('schema_fingerprint', 'needs_rebuild')`
  );
  const meta = new Map(metaRows.map((r) => [r.key, r.value]));
  const existingFp = meta.get('schema_fingerprint');
  const existingDocs = await driver.query<{ readonly name: SqliteValue }>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
    [docsTable]
  );
  const schemaChanged = existingFp !== schemaFingerprint;
  const needsRebuild = schemaChanged || meta.get('needs_rebuild') !== '0';

  const ddlBatch: SqliteStatement[] = [];
  if (
    schemaChanged &&
    (typeof existingFp === 'string' || existingDocs.length > 0)
  ) {
    ddlBatch.push(
      { sql: `DROP TRIGGER IF EXISTS ${prefix}docs_ai` },
      { sql: `DROP TRIGGER IF EXISTS ${prefix}docs_ad` },
      { sql: `DROP TRIGGER IF EXISTS ${prefix}docs_au` },
      { sql: `DROP TABLE IF EXISTS ${ftsTable}` },
      { sql: `DROP TABLE IF EXISTS ${docsTable}` },
      { sql: `DROP TABLE IF EXISTS ${recordsTable}` }
    );
  }

  ddlBatch.push({
    sql: `CREATE TABLE IF NOT EXISTS ${docsTable} (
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
  version INTEGER NOT NULL DEFAULT 0${docCols.ddlSuffix}
)`,
  });
  for (const gc of docCols.compiled) {
    ddlBatch.push({
      sql: `CREATE INDEX IF NOT EXISTS ${prefix}idx_${gc.spec.name} ON ${docsTable} (${gc.colName})`,
    });
  }

  ddlBatch.push(
    {
      sql: `CREATE TABLE IF NOT EXISTS ${recordsTable} (
  doc_id TEXT NOT NULL,
  record_set TEXT NOT NULL,
  record_id TEXT NOT NULL,
  data_json TEXT NOT NULL,
  sensitivity_json TEXT${recCols.ddlSuffix},
  PRIMARY KEY (doc_id, record_set, record_id)
)`,
    },
    {
      sql: `CREATE INDEX IF NOT EXISTS ${prefix}idx_records_set_doc ON ${recordsTable} (record_set, doc_id)`,
    }
  );
  for (const gc of recCols.compiled) {
    ddlBatch.push({
      sql: `CREATE INDEX IF NOT EXISTS ${prefix}idx_rec_${gc.spec.name} ON ${recordsTable} (${gc.colName})`,
    });
  }

  if (ftsEnabled) {
    const ftsInsert = `INSERT INTO ${ftsTable}(rowid, title, body_text, tags_text, aliases_text)\n  VALUES (new.rowid, new.fts_title, new.fts_body, new.fts_tags, new.fts_aliases);`;
    ddlBatch.push(
      {
        sql: `CREATE VIRTUAL TABLE IF NOT EXISTS ${ftsTable} USING fts5(title, body_text, tags_text, aliases_text, tokenize='${tokenizer}')`,
      },
      {
        sql: `CREATE TRIGGER IF NOT EXISTS ${prefix}docs_ai AFTER INSERT ON ${docsTable} BEGIN\n  ${ftsInsert}\nEND`,
      },
      {
        sql: `CREATE TRIGGER IF NOT EXISTS ${prefix}docs_ad AFTER DELETE ON ${docsTable} BEGIN\n  DELETE FROM ${ftsTable} WHERE rowid = old.rowid;\nEND`,
      },
      {
        sql: `CREATE TRIGGER IF NOT EXISTS ${prefix}docs_au AFTER UPDATE ON ${docsTable} BEGIN\n  DELETE FROM ${ftsTable} WHERE rowid = old.rowid;\n  ${ftsInsert}\nEND`,
      }
    );
  }

  if (schemaChanged) {
    ddlBatch.push(
      {
        params: [schemaFingerprint],
        sql: `INSERT OR REPLACE INTO ${metaTable} (key, value) VALUES ('schema_fingerprint', ?)`,
      },
      {
        params: ['1'],
        sql: `INSERT OR REPLACE INTO ${metaTable} (key, value) VALUES ('needs_rebuild', ?)`,
      }
    );
  }
  await driver.batch(ddlBatch);

  return {
    genColByPath: docCols.byPath,
    needsRebuild,
    recordGenColByPath: recCols.byPath,
    schemaFingerprint,
  };
}
