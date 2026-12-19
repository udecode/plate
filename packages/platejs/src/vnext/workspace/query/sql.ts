import {
  cloneValue,
  type DocumentValue,
  getPlainText,
  isSafeObjectKey,
} from '../../core';
import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../core/sensitivity';
import {
  readDocumentSensitivity,
  readExplicitSensitivityLabelFailClosed,
} from '../../core/sensitivity-document';
import {
  type DocId,
  type DocSummary,
  readSummaryField,
  type ShapeFilter,
} from '../types';
import type {
  CreateWorkspaceQueryStoreOptions,
  DocSearchField,
  DocSearchHit,
  DocSearchSnippetSegment,
  DocSearchWeights,
  FtsTokenizerSpec,
  GeneratedColumnSpec,
  QuerySortSpec,
  RecordFilter,
  SqliteRow,
  SqliteStatement,
  SqliteValue,
  WorkspaceQueryIngestDoc,
} from './types';

export const SNIPPET_START = '\u0001';
export const SNIPPET_END = '\u0002';
export const CJK_FTS_SEP = '\u200B';

const CJK_CHAR_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function segmentCjkForFts(raw: string): string {
  if (!raw || !CJK_CHAR_RE.test(raw)) return raw;
  let out = '';
  let prevWasCjk = false;
  let prevWasWord = false;
  for (const ch of raw) {
    const isCjk = CJK_CHAR_RE.test(ch);
    const isWord = !isCjk && /[\p{L}\p{N}]/u.test(ch);
    if ((isCjk && (prevWasCjk || prevWasWord)) || (isWord && prevWasCjk)) {
      out += CJK_FTS_SEP;
    }
    out += ch;
    prevWasCjk = isCjk;
    prevWasWord = isWord;
  }
  return out;
}

export function stripCjkFtsSeparators(raw: string): string {
  return raw.includes(CJK_FTS_SEP) ? raw.replaceAll(CJK_FTS_SEP, '') : raw;
}

const GENERATED_COL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,48}$/;
const JSON_PATH_SEG_RE = /^[A-Za-z0-9_-]+$/;
const MAX_FILTER_DEPTH = 32;

const FTS_COL_MAP: Readonly<Record<DocSearchField, string>> = {
  aliases: 'aliases_text',
  body: 'body_text',
  tags: 'tags_text',
  title: 'title',
};

export interface CompiledColInfo {
  readonly colName: string;
  readonly type: 'boolean' | 'number' | 'text';
}

export function stripSnippetSentinels(raw: string): string {
  return raw.replaceAll(SNIPPET_START, ' ').replaceAll(SNIPPET_END, ' ');
}

/** Extracts plain searchable text from a DocumentValue's children and named roots. */
export function extractDocumentBodyText(doc: DocumentValue): string {
  const chunks: string[] = [];
  if (Array.isArray(doc.children)) {
    const main = getPlainText(doc.children);
    if (main.length > 0) chunks.push(main);
  }
  if (doc.roots && typeof doc.roots === 'object') {
    for (const key of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(key) || !Object.hasOwn(doc.roots, key)) continue;
      const rootNodes = doc.roots[key];
      if (Array.isArray(rootNodes)) {
        const rootText = getPlainText(rootNodes);
        if (rootText.length > 0) chunks.push(rootText);
      }
    }
  }
  return chunks.join(' ').replace(/\s+/g, ' ').trim();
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
  const isRecord = spec.table === 'records';
  const jsonCol = isRecord ? 'data_json' : 'properties_json';
  const jsonPath = validateJsonPath(
    spec.path,
    isRecord ? 'data.' : 'properties.'
  );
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

export function meetClearance(
  lattice: SensitivityLattice,
  storeClearance: SensitivityLabel | undefined,
  queryClearance: SensitivityLabel | undefined
): SensitivityLabel | undefined {
  if (!storeClearance && !queryClearance) return undefined;
  const safeNorm = (label: SensitivityLabel): SensitivityLabel => {
    try {
      return lattice.normalize(label);
    } catch {
      return lattice.bottom;
    }
  };
  if (!storeClearance) return safeNorm(queryClearance as SensitivityLabel);
  if (!queryClearance) return safeNorm(storeClearance);
  const a = safeNorm(storeClearance);
  const b = safeNorm(queryClearance);
  const minRank = Math.min(lattice.rankOf(a.level), lattice.rankOf(b.level));
  const level = lattice.levels[Math.max(0, minRank)];
  const aComps = new Set(a.compartments);
  const shared = (b.compartments ?? []).filter((c) => aComps.has(c));
  return lattice.normalize(
    shared.length > 0 ? { compartments: shared, level } : { level }
  );
}

export function resolveIngestSensitivity(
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
  if (item.summary?.sensitivity !== undefined) {
    absorb(
      readExplicitSensitivityLabelFailClosed(
        { [labelProperty]: item.summary.sensitivity },
        lattice,
        labelProperty
      )
    );
  }
  if (item.document) {
    const summary = readDocumentSensitivity(item.document, {
      labelProperty,
      lattice,
    });
    if (!lattice.equals(summary.maxLabel, lattice.bottom)) {
      absorb(summary.maxLabel);
    }
  }
  return acc;
}

export function parseStoredSensitivity(
  raw: SqliteValue | undefined,
  lattice: SensitivityLattice
): {
  readonly corrupted: boolean;
  readonly sensitivity: SensitivityLabel | undefined;
} {
  if (raw === null || raw === undefined || raw === '') {
    return { corrupted: false, sensitivity: undefined };
  }
  if (typeof raw !== 'string') {
    return { corrupted: true, sensitivity: undefined };
  }
  try {
    return {
      corrupted: false,
      sensitivity: lattice.normalize(JSON.parse(raw)),
    };
  } catch {
    return { corrupted: true, sensitivity: undefined };
  }
}

export function rowToDocSummary(
  row: SqliteRow,
  lattice: SensitivityLattice
): {
  readonly corrupted: boolean;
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
  const { corrupted, sensitivity } = parseStoredSensitivity(
    row.sensitivity_json,
    lattice
  );
  const summary: DocSummary = {
    aliases: aliases ?? [],
    ...(typeof row.body_text === 'string' && row.body_text.length > 0
      ? { bodyText: row.body_text }
      : {}),
    docId: id,
    id,
    properties: cloneValue(properties),
    ...(sensitivity ? { sensitivity } : {}),
    tags: tags ?? [],
    title: typeof row.title === 'string' ? row.title : '',
    updatedAt: typeof row.updated_at === 'number' ? row.updated_at : 0,
    version: typeof row.version === 'number' ? row.version : 0,
  };
  return { corrupted, sensitivity, summary };
}

export function isRowCleared(
  row: {
    readonly corrupted: boolean;
    readonly sensitivity: SensitivityLabel | undefined;
  },
  clearance: SensitivityLabel | undefined,
  lattice: SensitivityLattice
): boolean {
  if (!clearance) return true;
  if (row.corrupted) return false;
  if (!row.sensitivity) return true;
  try {
    return lattice.dominates(clearance, row.sensitivity);
  } catch {
    return false;
  }
}

export async function initializeQuerySchema(params: {
  readonly docsTable: string;
  readonly driver: CreateWorkspaceQueryStoreOptions['driver'];
  readonly ftsEnabled: boolean;
  readonly ftsTable: string;
  readonly generatedColumns: CreateWorkspaceQueryStoreOptions['generatedColumns'];
  readonly labelProperty: string;
  readonly lattice: SensitivityLattice;
  readonly metaTable: string;
  readonly options: CreateWorkspaceQueryStoreOptions;
  readonly prefix: string;
  readonly tokenizer: FtsTokenizerSpec;
}): Promise<{
  readonly genColByPath: Map<string, CompiledColInfo>;
  readonly needsRebuild: boolean;
  readonly recordGenColByPath: Map<string, CompiledColInfo>;
  readonly schemaFingerprint: string;
}> {
  const {
    docsTable,
    driver,
    ftsEnabled,
    ftsTable,
    generatedColumns,
    labelProperty,
    lattice,
    metaTable,
    options,
    prefix,
    tokenizer,
  } = params;

  const compiledGenCols = (generatedColumns ?? [])
    .filter((c) => c.table === 'docs')
    .map((spec) => ({ ...buildGeneratedColumnSql(spec), spec }));
  const compiledRecordGenCols = (generatedColumns ?? [])
    .filter((c) => c.table === 'records')
    .map((spec) => ({ ...buildGeneratedColumnSql(spec), spec }));

  const genColByPath = new Map<string, CompiledColInfo>();
  for (const gc of compiledGenCols) {
    genColByPath.set(gc.spec.path, {
      colName: gc.colName,
      type: gc.spec.type,
    });
  }
  const recordGenColByPath = new Map<string, CompiledColInfo>();
  for (const gc of compiledRecordGenCols) {
    recordGenColByPath.set(gc.spec.path, {
      colName: gc.colName,
      type: gc.spec.type,
    });
  }

  const schemaFingerprint = JSON.stringify({
    bodyTextExtractorVersion: options.bodyTextExtractorVersion ?? 'v1',
    fts: ftsEnabled,
    generatedColumns: [...compiledGenCols, ...compiledRecordGenCols].map(
      (c) => ({
        name: c.spec.name,
        path: c.spec.path,
        storage: c.spec.storage ?? 'virtual',
        table: c.spec.table,
        type: c.spec.type,
      })
    ),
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
  let existingFp: SqliteValue | undefined;
  let persistedRebuild: SqliteValue | undefined;
  for (const r of metaRows) {
    if (r.key === 'schema_fingerprint') existingFp = r.value;
    if (r.key === 'needs_rebuild') persistedRebuild = r.value;
  }

  const existingDocs = await driver.query<{ readonly name: SqliteValue }>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
    [docsTable]
  );
  const docsTableExisted = existingDocs.length > 0;
  const schemaChanged = existingFp !== schemaFingerprint;
  const needsRebuild = schemaChanged || persistedRebuild !== '0';

  const ddlBatch: SqliteStatement[] = [];
  if (schemaChanged && (typeof existingFp === 'string' || docsTableExisted)) {
    ddlBatch.push(
      { sql: `DROP TRIGGER IF EXISTS ${prefix}docs_ai` },
      { sql: `DROP TRIGGER IF EXISTS ${prefix}docs_ad` },
      { sql: `DROP TRIGGER IF EXISTS ${prefix}docs_au` },
      { sql: `DROP TABLE IF EXISTS ${ftsTable}` },
      { sql: `DROP TABLE IF EXISTS ${docsTable}` },
      { sql: `DROP TABLE IF EXISTS ${prefix}records` }
    );
  }

  const genColDdl =
    compiledGenCols.length > 0
      ? `,\n  ${compiledGenCols.map((c) => c.ddl).join(',\n  ')}`
      : '';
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
  version INTEGER NOT NULL DEFAULT 0${genColDdl}
)`,
  });

  for (const gc of compiledGenCols) {
    ddlBatch.push({
      sql: `CREATE INDEX IF NOT EXISTS ${prefix}idx_${gc.spec.name} ON ${docsTable} (${gc.colName})`,
    });
  }

  const recordsTable = `${prefix}records`;
  const recordGenColDdl =
    compiledRecordGenCols.length > 0
      ? `,\n  ${compiledRecordGenCols.map((c) => c.ddl).join(',\n  ')}`
      : '';
  ddlBatch.push(
    {
      sql: `CREATE TABLE IF NOT EXISTS ${recordsTable} (
  doc_id TEXT NOT NULL,
  record_set TEXT NOT NULL,
  record_id TEXT NOT NULL,
  data_json TEXT NOT NULL,
  sensitivity_json TEXT${recordGenColDdl},
  PRIMARY KEY (doc_id, record_set, record_id)
)`,
    },
    {
      sql: `CREATE INDEX IF NOT EXISTS ${prefix}idx_records_set_doc ON ${recordsTable} (record_set, doc_id)`,
    }
  );
  for (const gc of compiledRecordGenCols) {
    ddlBatch.push({
      sql: `CREATE INDEX IF NOT EXISTS ${prefix}idx_rec_${gc.spec.name} ON ${recordsTable} (${gc.colName})`,
    });
  }

  if (ftsEnabled) {
    ddlBatch.push(
      {
        sql: `CREATE VIRTUAL TABLE IF NOT EXISTS ${ftsTable} USING fts5(title, body_text, tags_text, aliases_text, tokenize='${tokenizer}')`,
      },
      {
        sql: `CREATE TRIGGER IF NOT EXISTS ${prefix}docs_ai AFTER INSERT ON ${docsTable} BEGIN
  INSERT INTO ${ftsTable}(rowid, title, body_text, tags_text, aliases_text)
  VALUES (new.rowid, new.fts_title, new.fts_body, new.fts_tags, new.fts_aliases);
END`,
      },
      {
        sql: `CREATE TRIGGER IF NOT EXISTS ${prefix}docs_ad AFTER DELETE ON ${docsTable} BEGIN
  DELETE FROM ${ftsTable} WHERE rowid = old.rowid;
END`,
      },
      {
        sql: `CREATE TRIGGER IF NOT EXISTS ${prefix}docs_au AFTER UPDATE ON ${docsTable} BEGIN
  DELETE FROM ${ftsTable} WHERE rowid = old.rowid;
  INSERT INTO ${ftsTable}(rowid, title, body_text, tags_text, aliases_text)
  VALUES (new.rowid, new.fts_title, new.fts_body, new.fts_tags, new.fts_aliases);
END`,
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

  return { genColByPath, needsRebuild, recordGenColByPath, schemaFingerprint };
}

function sanitizeFtsInput(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? ' ' : raw[i];
  }
  return out;
}

interface ParsedFtsTerm {
  readonly isPhrase: boolean;
  readonly negated: boolean;
  readonly text: string;
}

function scanFtsTerms(rawQuery: string): ParsedFtsTerm[] {
  const cleaned = sanitizeFtsInput(rawQuery).normalize('NFC').trim();
  const terms: ParsedFtsTerm[] = [];
  let i = 0;
  const n = cleaned.length;

  while (i < n) {
    while (i < n && /\s/.test(cleaned[i])) i += 1;
    if (i >= n) break;

    let negated = false;
    if (cleaned[i] === '-') {
      negated = true;
      i += 1;
      if (i >= n || /\s/.test(cleaned[i])) continue;
    }

    if (cleaned[i] === '"') {
      i += 1;
      const closeIdx = cleaned.indexOf('"', i);
      const rawPhrase =
        closeIdx === -1 ? cleaned.slice(i) : cleaned.slice(i, closeIdx);
      i = closeIdx === -1 ? n : closeIdx + 1;
      const words = rawPhrase
        .split(/\s+/)
        .map((w) => w.replace(/"/g, '').trim())
        .filter((w) => w.length > 0 && /[\p{L}\p{N}]/u.test(w));
      if (words.length > 0) {
        terms.push({
          isPhrase: true,
          negated,
          text: words.join(' '),
        });
      }
      continue;
    }

    let end = i;
    while (end < n && !/\s/.test(cleaned[end]) && cleaned[end] !== '"') {
      end += 1;
    }
    const token = cleaned.slice(i, end).replace(/"/g, '').trim();
    i = end;
    if (token.length > 0 && /[\p{L}\p{N}]/u.test(token)) {
      terms.push({ isPhrase: false, negated, text: token });
    }
  }
  return terms;
}

/**
 * Compiles a user-supplied full-text search query into a syntax-safe SQLite FTS5
 * `MATCH` expression, supporting quoted phrases and negation while failing closed
 * on empty/pure-negation queries or unknown column names.
 */
export function compileFts5Query(
  rawQuery: string,
  options?: Readonly<{
    fields?: readonly DocSearchField[];
    prefix?: boolean;
    tokenizer?: FtsTokenizerSpec;
  }>
): string | null {
  const tokenizer = options?.tokenizer ?? 'unicode61';
  const usePrefix = options?.prefix !== false && tokenizer !== 'trigram';
  const scanned = scanFtsTerms(rawQuery);
  const positive = scanned.filter((t) => !t.negated);
  const negated = scanned.filter((t) => t.negated);

  if (positive.length === 0) return null;

  let validCols: string[] = [];
  if (options?.fields && options.fields.length > 0) {
    for (const field of options.fields) {
      const col = Object.hasOwn(FTS_COL_MAP, field)
        ? FTS_COL_MAP[field]
        : undefined;
      if (!col) return null;
      validCols.push(col);
    }
    validCols = [...new Set(validCols)];
    if (validCols.length === 0) return null;
  }

  const formatTerm = (t: ParsedFtsTerm): string => {
    if (tokenizer !== 'trigram' && CJK_CHAR_RE.test(t.text)) {
      const seg = segmentCjkForFts(t.text).replaceAll(CJK_FTS_SEP, ' ');
      return `"${seg}"`;
    }
    return !t.isPhrase && usePrefix ? `"${t.text}"*` : `"${t.text}"`;
  };
  const wrapCols = (expr: string): string => {
    if (validCols.length === 0) return expr;
    if (validCols.length === 1) return `${validCols[0]} : (${expr})`;
    return `{${validCols.join(' ')}} : (${expr})`;
  };

  const posExpr = wrapCols(positive.map(formatTerm).join(' '));
  if (negated.length === 0) return posExpr;

  const negExpr = wrapCols(negated.map(formatTerm).join(' OR '));
  return `(${posExpr}) NOT (${negExpr})`;
}

export function rescoreClearedHitsLocally(
  hits: readonly DocSearchHit[],
  rawQuery: string,
  fields?: readonly DocSearchField[],
  weights?: DocSearchWeights
): DocSearchHit[] {
  const terms = scanFtsTerms(rawQuery)
    .filter((t) => !t.negated)
    .map((t) => t.text.toLowerCase());
  if (hits.length === 0 || terms.length === 0) return [...hits];

  const activeFields =
    fields && fields.length > 0
      ? new Set<DocSearchField>(fields)
      : new Set<DocSearchField>(['aliases', 'body', 'tags', 'title']);
  const titleW = activeFields.has('title')
    ? sanitizeWeight(weights?.title, 1)
    : 0;
  const bodyW = activeFields.has('body') ? sanitizeWeight(weights?.body, 1) : 0;
  const tagsW = activeFields.has('tags') ? sanitizeWeight(weights?.tags, 1) : 0;
  const aliasesW = activeFields.has('aliases')
    ? sanitizeWeight(weights?.aliases, 1)
    : 0;

  const countOccurrences = (haystack: string, needle: string): number => {
    if (!haystack || !needle) return 0;
    const lower = haystack.toLowerCase();
    let count = 0;
    let idx = lower.indexOf(needle);
    while (idx !== -1) {
      count += 1;
      idx = lower.indexOf(needle, idx + needle.length);
    }
    return count;
  };

  const countTokens = (text: string): number => {
    const trimmed = text.trim();
    if (!trimmed) return 0;
    return trimmed.split(/[\s\p{P}\p{S}]+/u).filter(Boolean).length;
  };

  const docCount = hits.length;
  const df = new Map<string, number>();
  let totalDocLen = 0;
  const perHit = hits.map((hit) => {
    const title = activeFields.has('title') ? hit.summary.title : '';
    const body = activeFields.has('body') ? (hit.summary.bodyText ?? '') : '';
    const tags = activeFields.has('tags')
      ? (hit.summary.tags ?? []).join(' ')
      : '';
    const aliases = activeFields.has('aliases')
      ? (hit.summary.aliases ?? []).join(' ')
      : '';
    const combined = `${title} ${body} ${tags} ${aliases}`.toLowerCase();
    for (const tok of terms) {
      if (combined.includes(tok)) {
        df.set(tok, (df.get(tok) ?? 0) + 1);
      }
    }
    const docLen = Math.max(1, countTokens(combined));
    totalDocLen += docLen;
    return { aliases, body, docLen, tags, title };
  });
  const avgDocLen = Math.max(1, totalDocLen / Math.max(1, docCount));
  const k1 = 1.2;
  const b = 0.75;

  return hits.map((hit, i) => {
    const row = perHit[i];
    const lengthNorm = k1 * (1 - b + (b * row.docLen) / avgDocLen);
    let relevance = 0;
    for (const tok of terms) {
      const freq = df.get(tok) ?? 0;
      const idf = Math.log(1 + (docCount - freq + 0.5) / (freq + 0.5));
      const tf =
        countOccurrences(row.title, tok) * titleW +
        countOccurrences(row.body, tok) * bodyW +
        countOccurrences(row.tags, tok) * tagsW +
        countOccurrences(row.aliases, tok) * aliasesW;
      relevance += idf * (tf / (tf + lengthNorm));
    }
    const rounded = Number(relevance.toFixed(6));
    return {
      ...hit,
      score: rounded === 0 ? 0 : -rounded,
    };
  });
}

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortClearedHits(
  hits: DocSearchHit[],
  orderBy: readonly QuerySortSpec[] | undefined
): DocSearchHit[] {
  const specs: readonly QuerySortSpec[] =
    orderBy && orderBy.length > 0
      ? orderBy.slice(0, 4)
      : [{ direction: 'asc', field: 'score' }];

  return hits.sort((a, b) => {
    for (const spec of specs) {
      const dir = spec.direction === 'desc' ? -1 : 1;
      const va =
        spec.field === 'score'
          ? a.score
          : readSummaryField(a.summary, spec.field);
      const vb =
        spec.field === 'score'
          ? b.score
          : readSummaryField(b.summary, spec.field);
      const aNull = va === undefined || va === null;
      const bNull = vb === undefined || vb === null;
      if (aNull !== bNull) {
        if (spec.nulls === 'first') return aNull ? -1 : 1;
        if (spec.nulls === 'last') return aNull ? 1 : -1;
        return (aNull ? -1 : 1) * dir;
      }
      if (aNull && bNull) continue;
      if (typeof va === 'number' && typeof vb === 'number') {
        if (va !== vb) return (va - vb) * dir;
      } else if (typeof va === 'string' && typeof vb === 'string') {
        const cmp = asciiCompare(va, vb);
        if (cmp !== 0) return cmp * dir;
      } else {
        const cmp = asciiCompare(String(va), String(vb));
        if (cmp !== 0) return cmp * dir;
      }
    }
    return asciiCompare(a.id, b.id);
  });
}

export function parseSnippetSegments(
  raw: string,
  highlightStart = '',
  highlightEnd = ''
): {
  readonly plain: string;
  readonly segments: readonly DocSearchSnippetSegment[];
} {
  const segments: DocSearchSnippetSegment[] = [];
  let plain = '';
  let inHighlight = false;
  let buf = '';

  const flush = () => {
    if (buf.length > 0) {
      const clean = stripCjkFtsSeparators(buf);
      if (clean.length > 0) {
        segments.push({ highlight: inHighlight, text: clean });
        plain += inHighlight
          ? `${highlightStart}${clean}${highlightEnd}`
          : clean;
      }
      buf = '';
    }
  };

  for (const ch of raw) {
    if (ch === SNIPPET_START) {
      flush();
      inHighlight = true;
    } else if (ch === SNIPPET_END) {
      flush();
      inHighlight = false;
    } else {
      buf += ch;
    }
  }
  flush();
  return { plain, segments };
}

export function resolveSnippetColumnIndex(
  fields: readonly DocSearchField[] | undefined
): number {
  if (!fields || fields.length !== 1) return -1;
  switch (fields[0]) {
    case 'title': {
      return 0;
    }
    case 'body': {
      return 1;
    }
    case 'tags': {
      return 2;
    }
    case 'aliases': {
      return 3;
    }
    default: {
      return -1;
    }
  }
}

export function sanitizeWeight(
  raw: number | undefined,
  fallback: number
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    return fallback;
  }
  return Math.min(1_000_000, raw);
}

interface ResolvedField {
  readonly expr: string;
  readonly jsonCol?: string;
  readonly jsonPath?: string;
  readonly kind: 'builtin' | 'gencol' | 'json';
  readonly type?: 'boolean' | 'number' | 'text';
}

function escapeSqlLike(raw: string): string {
  return raw
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '\\%')
    .replaceAll('_', '\\_');
}

function resolveFieldSqlExpr(
  field: string,
  tableAlias: string,
  genColByPath: ReadonlyMap<string, CompiledColInfo>,
  mode: 'docs' | 'records' = 'docs'
): ResolvedField {
  if (mode === 'records') {
    if (field === 'docId') {
      return { expr: `${tableAlias}.doc_id`, kind: 'builtin', type: 'text' };
    }
    if (field === 'recordSet') {
      return {
        expr: `${tableAlias}.record_set`,
        kind: 'builtin',
        type: 'text',
      };
    }
    if (field === 'recordId' || field === 'id') {
      return {
        expr: `${tableAlias}.record_id`,
        kind: 'builtin',
        type: 'text',
      };
    }
    const gc = genColByPath.get(field);
    if (gc) {
      return {
        expr: `${tableAlias}.${gc.colName}`,
        kind: 'gencol',
        type: gc.type,
      };
    }
    if (field.startsWith('data.')) {
      const jsonPath = validateJsonPath(field, 'data.');
      return {
        expr: `json_extract(${tableAlias}.data_json, '${jsonPath}')`,
        jsonCol: 'data_json',
        jsonPath,
        kind: 'json',
      };
    }
    throw new TypeError(`Unsupported record query field "${field}"`);
  }
  if (field === 'id' || field === 'docId') {
    return { expr: `${tableAlias}.doc_id`, kind: 'builtin', type: 'text' };
  }
  if (field === 'title') {
    return { expr: `${tableAlias}.title`, kind: 'builtin', type: 'text' };
  }
  if (field === 'tags') {
    return { expr: `${tableAlias}.tags_text`, kind: 'builtin', type: 'text' };
  }
  if (field === 'aliases') {
    return {
      expr: `${tableAlias}.aliases_text`,
      kind: 'builtin',
      type: 'text',
    };
  }
  if (field === 'updatedAt') {
    return {
      expr: `${tableAlias}.updated_at`,
      kind: 'builtin',
      type: 'number',
    };
  }
  if (field === 'version') {
    return { expr: `${tableAlias}.version`, kind: 'builtin', type: 'number' };
  }
  const gc = genColByPath.get(field);
  if (gc) {
    return {
      expr: `${tableAlias}.${gc.colName}`,
      kind: 'gencol',
      type: gc.type,
    };
  }
  if (field.startsWith('properties.')) {
    const jsonPath = validateJsonPath(field, 'properties.');
    return {
      expr: `json_extract(${tableAlias}.properties_json, '${jsonPath}')`,
      jsonCol: 'properties_json',
      jsonPath,
      kind: 'json',
    };
  }
  throw new TypeError(`Unsupported query field "${field}"`);
}

function compileScalarEq(
  resolved: ResolvedField,
  value: unknown,
  tableAlias: string,
  params: SqliteValue[]
): string {
  const jsonCol = resolved.jsonCol ?? 'properties_json';
  if (value === null || value === undefined) {
    return `(${resolved.expr} IS NULL)`;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '0 = 1';
    if (resolved.kind === 'json') {
      params.push(value);
      return `(json_type(${tableAlias}.${jsonCol}, '${resolved.jsonPath}') IN ('integer', 'real') AND ${resolved.expr} = ?)`;
    }
    if (resolved.type !== 'number') return '0 = 1';
    params.push(value);
    return `(${resolved.expr} = ?)`;
  }
  if (typeof value === 'boolean') {
    if (resolved.kind === 'json') {
      return `(json_type(${tableAlias}.${jsonCol}, '${resolved.jsonPath}') = '${value ? 'true' : 'false'}')`;
    }
    if (resolved.type !== 'boolean') return '0 = 1';
    params.push(value ? 1 : 0);
    return `(${resolved.expr} = ?)`;
  }
  if (typeof value === 'string') {
    if (resolved.kind === 'json') {
      params.push(value);
      return `(json_type(${tableAlias}.${jsonCol}, '${resolved.jsonPath}') = 'text' AND ${resolved.expr} = ?)`;
    }
    if (resolved.type !== 'text') return '0 = 1';
    params.push(value);
    return `(${resolved.expr} = ?)`;
  }
  return '0 = 1';
}

function compileJsonEachElementMatch(
  value: unknown,
  params: SqliteValue[]
): string | null {
  if (typeof value === 'string') {
    params.push(value);
    return `type = 'text' AND value = ?`;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    params.push(value);
    return `type IN ('integer', 'real') AND value = ?`;
  }
  if (typeof value === 'boolean') {
    return `type = '${value ? 'true' : 'false'}'`;
  }
  return null;
}

export function compileWhereFilter(
  filter: RecordFilter | ShapeFilter | undefined,
  tableAlias: string,
  genColByPath: ReadonlyMap<string, CompiledColInfo>,
  params: SqliteValue[],
  depth = 0,
  mode: 'docs' | 'records' = 'docs'
): string {
  if (!filter) return '1 = 1';
  if (depth > MAX_FILTER_DEPTH) {
    throw new RangeError(
      `Query filter exceeds max depth (${MAX_FILTER_DEPTH})`
    );
  }
  switch (filter.op) {
    case 'and': {
      if (!Array.isArray(filter.filters) || filter.filters.length === 0) {
        return '1 = 1';
      }
      return `(${filter.filters
        .map((f) =>
          compileWhereFilter(
            f,
            tableAlias,
            genColByPath,
            params,
            depth + 1,
            mode
          )
        )
        .join(' AND ')})`;
    }
    case 'or': {
      if (!Array.isArray(filter.filters) || filter.filters.length === 0) {
        return '0 = 1';
      }
      return `(${filter.filters
        .map((f) =>
          compileWhereFilter(
            f,
            tableAlias,
            genColByPath,
            params,
            depth + 1,
            mode
          )
        )
        .join(' OR ')})`;
    }
    case 'not': {
      return `(NOT COALESCE((${compileWhereFilter(filter.filter, tableAlias, genColByPath, params, depth + 1, mode)}), 0))`;
    }
    case 'exists': {
      if (
        mode === 'docs' &&
        (filter.field === 'tags' || filter.field === 'aliases')
      ) {
        const jsonCol =
          filter.field === 'tags'
            ? `${tableAlias}.tags_json`
            : `${tableAlias}.aliases_json`;
        return filter.value === false
          ? `(json_array_length(${jsonCol}) = 0)`
          : `(json_array_length(${jsonCol}) > 0)`;
      }
      const { expr } = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath,
        mode
      );
      return filter.value === false
        ? `(${expr} IS NULL)`
        : `(${expr} IS NOT NULL)`;
    }
    case 'eq': {
      const resolved = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath,
        mode
      );
      return compileScalarEq(resolved, filter.value, tableAlias, params);
    }
    case 'neq': {
      const resolved = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath,
        mode
      );
      const eqSql = compileScalarEq(resolved, filter.value, tableAlias, params);
      return `(NOT COALESCE((${eqSql}), 0))`;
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
      const resolved = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath,
        mode
      );
      const jsonCol = resolved.jsonCol ?? 'properties_json';
      if (typeof filter.value === 'number') {
        if (!Number.isFinite(filter.value)) return '0 = 1';
        if (resolved.kind === 'json') {
          params.push(filter.value);
          return `(json_type(${tableAlias}.${jsonCol}, '${resolved.jsonPath}') IN ('integer', 'real') AND ${resolved.expr} ${sqlOp} ?)`;
        }
        if (resolved.type !== 'number') return '0 = 1';
        params.push(filter.value);
        return `(${resolved.expr} ${sqlOp} ?)`;
      }
      if (typeof filter.value === 'string') {
        if (resolved.kind === 'json') {
          params.push(filter.value);
          return `(json_type(${tableAlias}.${jsonCol}, '${resolved.jsonPath}') = 'text' AND ${resolved.expr} ${sqlOp} ?)`;
        }
        if (resolved.type !== 'text') return '0 = 1';
        params.push(filter.value);
        return `(${resolved.expr} ${sqlOp} ?)`;
      }
      return '0 = 1';
    }
    case 'in': {
      if (!Array.isArray(filter.values) || filter.values.length === 0) {
        return '0 = 1';
      }
      const resolved = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath,
        mode
      );
      const clauses = filter.values.map((v) =>
        compileScalarEq(resolved, v, tableAlias, params)
      );
      return `(${clauses.join(' OR ')})`;
    }
    case 'contains': {
      if (filter.value === null || filter.value === undefined) return '0 = 1';
      if (
        mode === 'docs' &&
        (filter.field === 'tags' || filter.field === 'aliases')
      ) {
        const jsonCol =
          filter.field === 'tags'
            ? `${tableAlias}.tags_json`
            : `${tableAlias}.aliases_json`;
        const elemClause = compileJsonEachElementMatch(filter.value, params);
        if (!elemClause) return '0 = 1';
        return `(EXISTS (SELECT 1 FROM json_each(${jsonCol}) WHERE ${elemClause}))`;
      }
      const jsonPrefix = mode === 'records' ? 'data.' : 'properties.';
      const jsonColName = mode === 'records' ? 'data_json' : 'properties_json';
      if (filter.field.startsWith(jsonPrefix)) {
        const jsonPath = validateJsonPath(filter.field, jsonPrefix);
        const branches: string[] = [];
        const elemClause = compileJsonEachElementMatch(filter.value, params);
        if (elemClause) {
          branches.push(
            `(json_type(${tableAlias}.${jsonColName}, '${jsonPath}') = 'array' AND EXISTS (SELECT 1 FROM json_each(${tableAlias}.${jsonColName}, '${jsonPath}') WHERE ${elemClause}))`
          );
        }
        if (typeof filter.value === 'string') {
          params.push(`%${escapeSqlLike(filter.value)}%`);
          branches.push(
            `(json_type(${tableAlias}.${jsonColName}, '${jsonPath}') = 'text' AND json_extract(${tableAlias}.${jsonColName}, '${jsonPath}') LIKE ? ESCAPE '\\')`
          );
        }
        return branches.length > 0 ? `(${branches.join(' OR ')})` : '0 = 1';
      }
      if (typeof filter.value !== 'string') return '0 = 1';
      const resolved = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath,
        mode
      );
      if (resolved.type !== 'text') return '0 = 1';
      params.push(`%${escapeSqlLike(filter.value)}%`);
      return `(${resolved.expr} LIKE ? ESCAPE '\\')`;
    }
    default: {
      return '0 = 1';
    }
  }
}

export function buildOrderBySql(
  orderBy: readonly QuerySortSpec[] | undefined,
  tableAlias: string,
  genColByPath: ReadonlyMap<string, CompiledColInfo>,
  defaultSql: string,
  allowScore: boolean,
  mode: 'docs' | 'records' = 'docs'
): string {
  if (!orderBy || orderBy.length === 0) return defaultSql;
  const parts: string[] = [];
  let hasDocId = false;
  for (const sort of orderBy.slice(0, 4)) {
    const dir = sort.direction === 'desc' ? 'DESC' : 'ASC';
    if (sort.field === 'score') {
      if (!allowScore) {
        throw new TypeError(
          'orderBy field "score" is only supported in searchDocs'
        );
      }
      parts.push(`score ${dir}`);
      continue;
    }
    if (sort.field === 'id' || sort.field === 'docId') hasDocId = true;
    const { expr } = resolveFieldSqlExpr(
      sort.field,
      tableAlias,
      genColByPath,
      mode
    );
    const nulls =
      sort.nulls === 'first'
        ? ' NULLS FIRST'
        : sort.nulls === 'last'
          ? ' NULLS LAST'
          : '';
    parts.push(`${expr} ${dir}${nulls}`);
  }
  if (parts.length === 0) return defaultSql;
  if (mode === 'records') {
    parts.push(
      `${tableAlias}.doc_id ASC, ${tableAlias}.record_set ASC, ${tableAlias}.record_id ASC`
    );
  } else if (!hasDocId) {
    parts.push(`${tableAlias}.doc_id ASC`);
  }
  return parts.join(', ');
}
