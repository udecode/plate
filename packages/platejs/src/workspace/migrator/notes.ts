import { readFrontmatterFields } from '../frontmatter-fields.internal';
import { splitFrontmatterAndBody } from './cloud-safe';
import { baseNameOf, stemOf } from './paths';
import { normalizeText } from './policy';
import { getEntryText, stripNotionUuid, toSourceAsset } from './sources';
import { parseCsvTable } from './tables';
import type {
  LossFidelityEntry,
  MigrationInputEntry,
  NormalizedSourceAsset,
  NormalizedSourceDocument,
  NormalizedSourceTable,
  NormalizedWorkspaceInput,
  StrictFrontmatterScalar,
} from './types';

type Fields = Record<string, StrictFrontmatterScalar>;

const isMarkdown = (path: string) => /\.(?:md|markdown)$/i.test(path);
const isCsv = (path: string) => /\.csv$/i.test(path);
/** `Due Date` becomes `due_date`. */
const toFieldName = (name: string) =>
  name.trim().toLowerCase().replaceAll(/\s+/g, '_');
function readTable(
  entry: MigrationInputEntry,
  name: string
): NormalizedSourceTable[] {
  const { headers, rows } = parseCsvTable(getEntryText(entry));
  return headers.length > 0 ? [{ name, rows, sourcePath: entry.path }] : [];
}

/** A Notion page starts with its title, and a page of a database has its properties behind that. */
function readNotionPage(
  entry: MigrationInputEntry,
  ledger: LossFidelityEntry[]
): NormalizedSourceDocument {
  const rawMarkdown = getEntryText(entry);
  const { notionId, title } = stripNotionUuid(baseNameOf(entry.path));
  const lines = normalizeText(rawMarkdown).split('\n');
  const frontmatter: Fields = notionId ? { source_id: notionId } : {};
  const heading = /^# (.*)$/.exec(lines[0])?.[1];
  let start = 0;
  if (heading !== undefined) {
    start = 1;
    while (lines[start]?.trim() === '') start += 1;
    for (; start < lines.length; start += 1) {
      const property = /^([a-z][\w -]{0,40}):\s+(.+)$/i.exec(lines[start]);
      if (!property) break;
      frontmatter[toFieldName(property[1])] = property[2].trim();
    }
  }
  const body = lines.slice(start).join('\n').trim();
  if (/\[Synced Block\]|<aside>/i.test(body)) {
    ledger.push({
      category: 'macro',
      code: 'notion-callout-or-synced-block',
      detail: 'Converted Notion <aside> callout or flagged synced block.',
      severity: 'warning',
      sourcePath: entry.path,
    });
  }
  return {
    body: body.replaceAll(/<aside>([^]*?)<\/aside>/gi, (_all, inner: string) =>
      inner.trim().replaceAll(/^/gm, '> ')
    ),
    frontmatter,
    rawMarkdown,
    sourceId: notionId,
    sourcePath: entry.path,
    title: heading?.trim() || title,
  };
}

export function extractNotionEntries(
  entries: readonly MigrationInputEntry[],
  ledger: LossFidelityEntry[]
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const tables: NormalizedSourceTable[] = [];
  const assets: NormalizedSourceAsset[] = [];
  const csvIds = new Set<string | undefined>();
  for (const { path } of entries) {
    const { isAllCsv, notionId } = stripNotionUuid(baseNameOf(path));
    if (isCsv(path) && !isAllCsv) csvIds.add(notionId);
  }
  for (const entry of entries) {
    const { isAllCsv, notionId, title } = stripNotionUuid(
      baseNameOf(entry.path)
    );
    if (isMarkdown(entry.path)) documents.push(readNotionPage(entry, ledger));
    else if (!isCsv(entry.path)) assets.push(toSourceAsset(entry));
    else if (isAllCsv && notionId && csvIds.has(notionId)) {
      ledger.push({
        category: 'format',
        code: 'notion-duplicate-all-csv-skipped',
        detail:
          'Skipped duplicate Notion _all.csv export in favor of canonical database CSV.',
        severity: 'info',
        sourcePath: entry.path,
      });
    } else tables.push(...readTable(entry, title));
  }
  return { assets, documents, source: 'notion', tables };
}

function readObsidianNote(
  entry: MigrationInputEntry
): NormalizedSourceDocument {
  const rawMarkdown = getEntryText(entry);
  const read = readFrontmatterFields(rawMarkdown);
  const frontmatter = read.status === 'valid' ? read.fields : {};
  const { alias, aliases, title } = frontmatter;
  const names = Array.isArray(aliases) ? aliases : [alias];
  return {
    aliases: names.flatMap((name) =>
      typeof name === 'string' && name.trim() ? [name.trim()] : []
    ),
    body: splitFrontmatterAndBody(rawMarkdown).body,
    frontmatter,
    rawMarkdown,
    sourcePath: entry.path,
    title:
      (typeof title === 'string' && title.trim()) ||
      baseNameOf(entry.path).replace(/\.(?:md|markdown)$/i, ''),
  };
}

export function extractObsidianEntries(
  entries: readonly MigrationInputEntry[],
  ledger: LossFidelityEntry[]
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const tables: NormalizedSourceTable[] = [];
  const assets: NormalizedSourceAsset[] = [];
  for (const entry of entries) {
    const { path } = entry;
    if (/(?:^|[\\/])\.(?:obsidian|trash)[\\/]/i.test(path)) {
      ledger.push({
        category: 'path',
        code: 'obsidian-control-dir-skipped',
        detail: 'Skipped Obsidian internal metadata file.',
        severity: 'info',
        sourcePath: path,
      });
    } else if (isMarkdown(path)) documents.push(readObsidianNote(entry));
    else if (isCsv(path)) tables.push(...readTable(entry, stemOf(path)));
    else assets.push(toSourceAsset(entry));
  }
  return { assets, documents, source: 'obsidian', tables };
}

/** Properties that only Logseq itself reads. */
const LOGSEQ_INTERNAL = /^(?:id|collapsed|heading|logseq\.[\w-]+)::/i;
const LOGSEQ_PROPERTY = /^([a-z][\w -]{0,40})::\s*(.+)$/i;

/** The text of each block that has an id, for `((id))` in another block. */
function indexLogseqBlocks(text: string, blocks: Map<string, string>) {
  const lines = text.split('\n');
  for (const [index, line] of lines.entries()) {
    const id = /^[ \t]*id::\s+([0-9a-f-]{8,64})\s*$/i.exec(line)?.[1];
    const block = lines[index - 1]?.replace(/^[ \t]*-\s+/, '').trim();
    if (id && block) blocks.set(id.toLowerCase(), block);
  }
}

/** Splits a page into the properties at its top and its blocks, with Org blocks and tasks as Markdown. */
function convertLogseqPage(text: string, blocks: ReadonlyMap<string, string>) {
  const fields: Fields = {};
  const body: string[] = [];
  let isTop = true;
  let orgBlock = '';
  let unresolved = 0;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (LOGSEQ_INTERNAL.test(trimmed)) continue;
    if (isTop && !/^[-\t]/.test(line)) {
      const [, name = '', raw = ''] = LOGSEQ_PROPERTY.exec(trimmed) ?? [];
      const key = toFieldName(name);
      const value = raw.trim();
      if (key) {
        fields[key] =
          key === 'tags'
            ? value
                .split(/[,\s]+/)
                .map((tag) => tag.replaceAll(/^\[\[|\]\]$|^#/g, '').trim())
                .filter(Boolean)
            : value;
      }
      if (key || !trimmed) continue;
      isTop = false;
    }
    const [, edge = '', kind = '', language = ''] =
      /^#\+(BEGIN|END)_(SRC|QUOTE|TIP)(?:\s+(\S+))?/i.exec(trimmed) ?? [];
    const block = kind.toLowerCase();
    const isEnd = edge.toLowerCase() === 'end';
    if (block && !isEnd && !orgBlock) {
      orgBlock = block;
      if (block === 'src') body.push(`\`\`\`${language}`);
      if (block === 'tip') body.push('> [!tip]');
      continue;
    }
    if (isEnd && block === orgBlock) {
      if (block === 'src') body.push('```');
      orgBlock = '';
      continue;
    }
    const converted = line
      .replace(
        /^([ \t]*-\s+)(?:TODO|LATER|NOW|DOING|WAITING|IN-PROGRESS)\s+/,
        '$1[ ] '
      )
      .replace(/^([ \t]*-\s+)(?:DONE|CANCELED)\s+/, '$1[x] ')
      .replaceAll(/\(\(([0-9a-f-]{8,64})\)\)/gi, (_all, id: string) => {
        const found = blocks.get(id.toLowerCase());
        if (found) return found;
        unresolved += 1;
        return `[unresolved-block:${id.slice(0, 8)}]`;
      });
    const isQuote = orgBlock === 'quote' || orgBlock === 'tip';
    body.push(
      isQuote ? `> ${converted.replace(/^[ \t]*-\s+/, '')}` : converted
    );
  }
  return { body: body.join('\n').trim(), fields, unresolved };
}

export function extractLogseqEntries(
  entries: readonly MigrationInputEntry[],
  ledger: LossFidelityEntry[]
): NormalizedWorkspaceInput {
  const assets: NormalizedSourceAsset[] = [];
  const blocks = new Map<string, string>();
  const pages: Array<{ path: string; rawMarkdown: string; text: string }> = [];
  for (const entry of entries) {
    const { path } = entry;
    if (/(?:^|[\\/])logseq[\\/]/i.test(path)) {
      ledger.push({
        category: 'path',
        code: 'logseq-config-skipped',
        detail: 'Skipped Logseq graph configuration file.',
        severity: 'info',
        sourcePath: path,
      });
    } else if (/\.md$/i.test(path)) {
      const rawMarkdown = getEntryText(entry);
      const text = normalizeText(rawMarkdown);
      pages.push({ path, rawMarkdown, text });
      indexLogseqBlocks(text, blocks);
    } else assets.push(toSourceAsset(entry));
  }

  const documents = pages.map(
    ({ path, rawMarkdown, text }): NormalizedSourceDocument => {
      const { body, fields, unresolved } = convertLogseqPage(text, blocks);
      if (unresolved > 0) {
        ledger.push({
          category: 'link',
          code: 'logseq-unresolved-block-ref',
          detail: `${unresolved} Logseq ((uuid)) block reference(s) had no matching id:: target.`,
          severity: 'loss',
          sourcePath: path,
        });
      }
      const stem = stemOf(path);
      const isJournal = /^journals[\\/]/i.test(path);
      return {
        aliases: isJournal || stem.includes('___') ? [stem] : [],
        body,
        frontmatter: fields,
        rawMarkdown,
        sourcePath: path,
        title: isJournal
          ? stem.replaceAll('_', '-')
          : stem.replaceAll('___', '/'),
      };
    }
  );
  return { assets, documents, source: 'logseq' };
}
