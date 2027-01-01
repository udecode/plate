import { isRecord } from '../../internal/engine-kit';
import { type DocId, parseDocId } from '../types';
import { type QueryStore, readInteger } from './docs';
import { segmentCjk, stripSnippetMarks } from './full-text';
import { setMeta } from './sql-schema';
import {
  type StoredLabel,
  joinLabels,
  readIngestLabel,
  readStoredLabel,
} from './sql-security';
import type {
  SqliteStatement,
  SqliteValue,
  WorkspaceQueryIngestBatch,
  WorkspaceQueryIngestDoc,
  WorkspaceQuerySource,
} from './types';

const rawDocId = ({ docId, id, summary }: WorkspaceQueryIngestDoc) =>
  id ?? docId ?? summary?.id;

const deleteRows = (table: string, docId: DocId) => ({
  params: [docId],
  sql: `DELETE FROM ${table} WHERE doc_id = ?`,
});

const insert = (
  table: string,
  row: Readonly<Record<string, SqliteValue>>,
  onConflict = ''
): SqliteStatement => {
  const names = Object.keys(row);
  return {
    params: Object.values(row),
    sql: `INSERT INTO ${table} (${names.join(', ')})\nVALUES (${names.map(() => '?').join(', ')})${onConflict}`,
  };
};

/** The labels of documents that a batch changes without their content, because such a change can't lower a label. */
async function readKnownLabels(
  { driver, lattice, tables }: QueryStore,
  items: readonly WorkspaceQueryIngestDoc[]
): Promise<Map<string, StoredLabel>> {
  const ids = new Set<DocId>();
  for (const item of items) {
    const docId = item.document ? null : parseDocId(rawDocId(item));
    if (docId) ids.add(docId);
  }
  if (ids.size === 0) return new Map();
  const rows = await driver.query(
    `SELECT doc_id, sensitivity_json FROM ${tables.docs} WHERE doc_id IN (SELECT value FROM json_each(?))`,
    [JSON.stringify([...ids])]
  );
  return new Map(
    rows.map((row) => [
      String(row.doc_id),
      readStoredLabel(row.sensitivity_json, lattice),
    ])
  );
}

/** The records that replace those of the document, or undefined when they stay. */
function readRecordSync({ document, recordSync }: WorkspaceQueryIngestDoc) {
  if (recordSync === true) return document && (document.records ?? {});
  if (!isRecord(recordSync)) return undefined;
  if (recordSync.kind === 'clear') return {};
  return recordSync.kind === 'replace' ? (recordSync.records ?? {}) : undefined;
}

function upsertDoc(
  store: QueryStore,
  item: WorkspaceQueryIngestDoc,
  known: Map<string, StoredLabel>
): SqliteStatement[] {
  const { lattice, tables } = store;
  const { document, summary } = item;
  const docId = parseDocId(rawDocId(item));
  if (!docId) {
    throw new TypeError(
      `Invalid docId "${String(rawDocId(item))}" in ingest batch`
    );
  }
  const properties = item.properties ?? summary?.properties ?? {};
  const title = stripSnippetMarks(item.title ?? summary?.title ?? '');
  const sentTags = item.tags ?? summary?.tags;
  const sentAliases = item.aliases ?? summary?.aliases;
  const sentBody =
    item.bodyText ??
    summary?.bodyText ??
    (document && store.extractBody(document, docId));
  const sentVersion = item.version ?? summary?.version;
  const tags = (sentTags ?? []).map(stripSnippetMarks);
  const aliases = (sentAliases ?? []).map(stripSnippetMarks);
  const bodyText = stripSnippetMarks(sentBody ?? '');
  const sentAt =
    typeof properties.updatedAt === 'number' ? properties.updatedAt : 0;
  const updatedAt = readInteger(
    item.updatedAt ?? summary?.updatedAt ?? sentAt,
    'updatedAt'
  );
  const version = readInteger(sentVersion ?? 0, 'version');

  const before = document ? undefined : known.get(docId);
  const own = readIngestLabel(item, lattice, store.labelProperty);
  const sensitivity = joinLabels(lattice, before?.sensitivity, own);
  if (!before?.corrupted) known.set(docId, { corrupted: false, sensitivity });
  const label = sensitivity ? JSON.stringify(sensitivity) : null;

  const toFts = (text: string) =>
    tables.tokenizer === 'trigram' ? text : segmentCjk(text);
  const row = {
    doc_id: docId,
    title,
    body_text: bodyText,
    tags_text: tags.join(' '),
    aliases_text: aliases.join(' '),
    fts_title: toFts(title),
    fts_body: toFts(bodyText),
    fts_tags: toFts(tags.join(' ')),
    fts_aliases: toFts(aliases.join(' ')),
    tags_json: JSON.stringify(tags),
    aliases_json: JSON.stringify(aliases),
    properties_json: JSON.stringify(properties),
    summary_json: JSON.stringify({
      aliases,
      ...(bodyText ? { bodyText } : {}),
      docId,
      id: docId,
      properties,
      tags,
      title,
      updatedAt,
      version,
    }),
    sensitivity_json: label,
    updated_at: updatedAt,
    version,
  };
  // A document that is there already keeps what the caller didn't send, and a label that nobody can read.
  const kept = new Set([
    'doc_id',
    ...(sentBody === undefined ? ['body_text', 'fts_body'] : []),
    ...(sentTags ? [] : ['tags_text', 'fts_tags', 'tags_json']),
    ...(sentAliases ? [] : ['aliases_text', 'fts_aliases', 'aliases_json']),
    ...(before?.corrupted ? ['sensitivity_json'] : []),
    ...(sentVersion === undefined ? ['version'] : []),
  ]);
  const updates = Object.keys(row)
    .filter((name) => !kept.has(name))
    .map((name) => `${name} = excluded.${name}`);
  const statements = [
    insert(
      tables.docs,
      row,
      `\nON CONFLICT(doc_id) DO UPDATE SET ${updates.join(', ')}`
    ),
  ];
  const records = readRecordSync(item);
  if (!records) return statements;
  statements.push(deleteRows(tables.records, docId));
  for (const [recordSet, entries] of Object.entries(records)) {
    if (!isRecord(entries)) continue;
    for (const [recordId, data] of Object.entries(entries)) {
      if (!isRecord(data)) continue;
      const record = {
        doc_id: docId,
        record_set: recordSet,
        record_id: recordId,
        data_json: JSON.stringify(data),
        sensitivity_json: label,
      };
      statements.push(insert(tables.records, record));
    }
  }
  return statements;
}

/** Applies a batch in one transaction. Null when it had nothing to do. */
export async function ingestBatch(
  store: QueryStore,
  batch: WorkspaceQueryIngestBatch
): Promise<readonly DocId[] | null> {
  const deleted = [...(batch.removes ?? []), ...(batch.deletes ?? [])]
    .map((id) => parseDocId(id))
    .filter((id) => id !== null);
  const items = [...(batch.docs ?? []), ...(batch.upserts ?? [])];
  const known = await readKnownLabels(store, items);
  const statements = [
    ...deleted.flatMap((docId) => [
      deleteRows(store.tables.docs, docId),
      deleteRows(store.tables.records, docId),
    ]),
    ...items.flatMap((item) => upsertDoc(store, item, known)),
  ];
  if (statements.length === 0) return null;
  await store.driver.batch(statements);
  return deleted;
}

export async function rebuildStore(
  store: QueryStore,
  source: WorkspaceQuerySource | readonly WorkspaceQueryIngestDoc[]
): Promise<void> {
  const { driver, ftsEnabled, tables } = store;
  const items: WorkspaceQueryIngestDoc[] = [];
  if ('list' in source) {
    for (const summary of source.list()) {
      const document = await source.readDocument(summary.id);
      items.push(
        document ? { document, recordSync: true, summary } : { summary }
      );
    }
  } else items.push(...source);
  const known = new Map<string, StoredLabel>();
  const { docs, fts, records } = tables;
  await driver.batch([
    ...[docs, records, ...(ftsEnabled ? [fts] : [])].map((table) => ({
      sql: `DELETE FROM ${table}`,
    })),
    ...items.flatMap((item) => upsertDoc(store, item, known)),
    setMeta(tables, 'needs_rebuild', '0'),
  ]);
}
