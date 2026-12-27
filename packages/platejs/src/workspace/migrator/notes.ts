import { splitFrontmatterAndBody } from './cloud-safe';
import { parseStrictFrontmatterLocal } from './frontmatter';
import {
  getEntryBytes,
  getEntryText,
  inferMimeTypeFromPath,
  stripNotionUuid,
} from './sources';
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

export function extractNotionEntries(
  entries: readonly MigrationInputEntry[],
  ledger: LossFidelityEntry[]
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const tables: NormalizedSourceTable[] = [];
  const assets: NormalizedSourceAsset[] = [];

  // Deduplicate Notion <DB> <uuid>_all.csv when <DB> <uuid>.csv exists
  const csvBaseIds = new Set<string>();
  for (const e of entries) {
    if (e.path.toLowerCase().endsWith('.csv')) {
      const base = e.path.split('/').pop() ?? e.path;
      const info = stripNotionUuid(base);
      if (info.notionId && !info.isAllCsv) {
        csvBaseIds.add(info.notionId);
      }
    }
  }

  for (const entry of entries) {
    const lower = entry.path.toLowerCase();
    const baseName = entry.path.split('/').pop() ?? entry.path;

    if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
      const text = getEntryText(entry);
      const info = stripNotionUuid(baseName);
      const lines = text.replaceAll(/\r\n?/g, '\n').split('\n');
      let { title } = info;
      const frontmatter: Record<string, StrictFrontmatterScalar> = {};
      if (info.notionId) frontmatter.source_id = info.notionId;

      let idx = 0;
      if (lines[0]?.startsWith('# ')) {
        title = lines[0].slice(2).trim() || title;
        idx = 1;
        while (idx < lines.length && lines[idx].trim() === '') idx += 1;
        // Extract Notion top-of-page "Property: Value" metadata lines before blank line
        while (idx < lines.length && lines[idx].trim() !== '') {
          const propMatch = /^([A-Za-z][A-Za-z0-9 _-]{0,40}):\s+(.+)$/.exec(
            lines[idx]
          );
          if (!propMatch) break;
          const k = propMatch[1].trim().toLowerCase().replaceAll(/\s+/g, '_');
          frontmatter[k] = propMatch[2].trim();
          idx += 1;
        }
      }
      const body = lines.slice(idx).join('\n').trim();
      if (/\[Synced Block\]|<aside>/i.test(body)) {
        ledger.push({
          category: 'macro',
          code: 'notion-callout-or-synced-block',
          detail: 'Converted Notion <aside> callout or flagged synced block.',
          severity: 'warning',
          sourcePath: entry.path,
        });
      }
      const cleanBody = body.replaceAll(
        /<aside>\s*([\s\S]*?)\s*<\/aside>/gi,
        (_m, inner: string) =>
          inner
            .trim()
            .split('\n')
            .map((l) => `> ${l}`)
            .join('\n')
      );

      documents.push({
        body: cleanBody,
        frontmatter,
        rawMarkdown: text,
        sourceId: info.notionId,
        sourcePath: entry.path,
        title,
      });
    } else if (lower.endsWith('.csv')) {
      const info = stripNotionUuid(baseName);
      if (info.isAllCsv && info.notionId && csvBaseIds.has(info.notionId)) {
        ledger.push({
          category: 'format',
          code: 'notion-duplicate-all-csv-skipped',
          detail:
            'Skipped duplicate Notion _all.csv export in favor of canonical database CSV.',
          severity: 'info',
          sourcePath: entry.path,
        });
        continue;
      }
      const parsed = parseCsvTable(getEntryText(entry));
      if (parsed.headers.length > 0) {
        tables.push({
          name: info.title,
          rows: parsed.rows,
          sourcePath: entry.path,
        });
      }
    } else {
      assets.push({
        bytes: getEntryBytes(entry),
        mimeType: inferMimeTypeFromPath(entry.path),
        sourcePath: entry.path,
      });
    }
  }

  return { assets, documents, source: 'notion', tables };
}

export function extractObsidianEntries(
  entries: readonly MigrationInputEntry[],
  ledger: LossFidelityEntry[]
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const tables: NormalizedSourceTable[] = [];
  const assets: NormalizedSourceAsset[] = [];

  for (const entry of entries) {
    const normalized = entry.path.replaceAll('\\', '/');
    const lower = normalized.toLowerCase();
    if (
      lower.startsWith('.obsidian/') ||
      lower.includes('/.obsidian/') ||
      lower.startsWith('.trash/') ||
      lower.includes('/.trash/')
    ) {
      ledger.push({
        category: 'path',
        code: 'obsidian-control-dir-skipped',
        detail: 'Skipped Obsidian internal metadata file.',
        severity: 'info',
        sourcePath: entry.path,
      });
      continue;
    }

    if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
      const raw = getEntryText(entry);
      const parsedFm = parseStrictFrontmatterLocal(raw);
      const split = splitFrontmatterAndBody(raw);
      const base = normalized.split('/').pop() ?? normalized;
      const stem = base.replace(/\.(md|markdown)$/i, '');
      const fmFields =
        parsedFm.status === 'valid'
          ? { ...parsedFm.fields }
          : ({} as Record<string, StrictFrontmatterScalar>);
      const title =
        typeof fmFields.title === 'string' && fmFields.title.trim().length > 0
          ? fmFields.title.trim()
          : stem;
      const aliases: string[] = [];
      if (Array.isArray(fmFields.aliases)) {
        for (const a of fmFields.aliases) {
          if (typeof a === 'string' && a.trim()) aliases.push(a.trim());
        }
      } else if (typeof fmFields.alias === 'string' && fmFields.alias.trim()) {
        aliases.push(fmFields.alias.trim());
      }
      documents.push({
        aliases,
        body: split.body,
        frontmatter: fmFields,
        rawMarkdown: raw,
        sourcePath: entry.path,
        title,
      });
    } else if (lower.endsWith('.csv')) {
      const base = normalized.split('/').pop() ?? normalized;
      const parsed = parseCsvTable(getEntryText(entry));
      if (parsed.headers.length > 0) {
        tables.push({
          name: base.replace(/\.csv$/i, ''),
          rows: parsed.rows,
          sourcePath: entry.path,
        });
      }
    } else {
      assets.push({
        bytes: getEntryBytes(entry),
        mimeType: inferMimeTypeFromPath(entry.path),
        sourcePath: entry.path,
      });
    }
  }

  return { assets, documents, source: 'obsidian', tables };
}

export function extractLogseqEntries(
  entries: readonly MigrationInputEntry[],
  ledger: LossFidelityEntry[]
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const assets: NormalizedSourceAsset[] = [];
  const blockIndex = new Map<string, string>();
  const rawDocs: Array<{ entry: MigrationInputEntry; text: string }> = [];

  for (const entry of entries) {
    const normalized = entry.path.replaceAll('\\', '/');
    const lower = normalized.toLowerCase();
    if (lower.startsWith('logseq/') || lower.includes('/logseq/')) {
      ledger.push({
        category: 'path',
        code: 'logseq-config-skipped',
        detail: 'Skipped Logseq graph configuration file.',
        severity: 'info',
        sourcePath: entry.path,
      });
      continue;
    }
    if (lower.endsWith('.md')) {
      const text = getEntryText(entry);
      rawDocs.push({ entry, text });
      // Index block UUIDs (id:: <uuid>) for ((uuid)) block reference resolution
      const lines = text.replaceAll(/\r\n?/g, '\n').split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        const idMatch = /^[ \t]*id::\s+([0-9a-f-]{8,64})\s*$/i.exec(lines[i]);
        if (idMatch && i > 0) {
          const prevText = lines[i - 1].replace(/^[ \t]*-\s+/, '').trim();
          if (prevText.length > 0) {
            blockIndex.set(idMatch[1].toLowerCase(), prevText);
          }
        }
      }
    } else {
      assets.push({
        bytes: getEntryBytes(entry),
        mimeType: inferMimeTypeFromPath(entry.path),
        sourcePath: entry.path,
      });
    }
  }

  for (const { entry, text } of rawDocs) {
    const normalized = entry.path.replaceAll('\\', '/');
    const base = normalized.split('/').pop() ?? normalized;
    const rawStem = base.replace(/\.md$/i, '');
    const isJournal = normalized.toLowerCase().startsWith('journals/');
    const title = isJournal
      ? rawStem.replaceAll('_', '-')
      : rawStem.replaceAll('___', '/');
    const aliases: string[] = [];
    if (rawStem.includes('___')) aliases.push(rawStem);
    if (isJournal) aliases.push(rawStem);

    const lines = text.replaceAll(/\r\n?/g, '\n').split('\n');
    const frontmatter: Record<string, StrictFrontmatterScalar> = {};
    const bodyLines: string[] = [];
    let inPageProps = true;
    let inOrgBlock: 'quote' | 'src' | 'tip' | null = null;
    let unresolvedBlockRefs = 0;

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      // Skip block-level internal properties (id::, collapsed::, logseq.*::)
      if (/^(?:id|collapsed|heading|logseq\.[a-z0-9_-]+)::\s*/i.test(trimmed)) {
        continue;
      }
      if (
        inPageProps &&
        !rawLine.startsWith('-') &&
        !rawLine.startsWith('\t')
      ) {
        const propMatch = /^([A-Za-z][A-Za-z0-9 _-]{0,40})::\s*(.+)$/.exec(
          trimmed
        );
        if (propMatch) {
          const k = propMatch[1].trim().toLowerCase().replaceAll(/\s+/g, '_');
          const v = propMatch[2].trim();
          if (k === 'tags') {
            frontmatter.tags = v
              .split(/[,\s]+/)
              .map((t) => t.replaceAll(/^\[\[|\]\]$|^#/g, '').trim())
              .filter((t) => t.length > 0);
          } else {
            frontmatter[k] = v;
          }
          continue;
        }
        if (trimmed.length === 0) continue;
        inPageProps = false;
      }

      if (/^#\+BEGIN_SRC(?:\s+(\S+))?/i.test(trimmed)) {
        const lang = /^#\+BEGIN_SRC\s+(\S+)/i.exec(trimmed)?.[1] ?? '';
        inOrgBlock = 'src';
        bodyLines.push(`\`\`\`${lang}`);
        continue;
      }
      if (/^#\+END_SRC/i.test(trimmed) && inOrgBlock === 'src') {
        inOrgBlock = null;
        bodyLines.push('```');
        continue;
      }
      if (/^#\+BEGIN_(?:QUOTE|TIP)/i.test(trimmed)) {
        inOrgBlock = /^#\+BEGIN_TIP/i.test(trimmed) ? 'tip' : 'quote';
        if (inOrgBlock === 'tip') bodyLines.push('> [!tip]');
        continue;
      }
      if (/^#\+END_(?:QUOTE|TIP)/i.test(trimmed) && inOrgBlock) {
        inOrgBlock = null;
        continue;
      }

      let line = rawLine;
      // Convert Logseq task markers
      line = line.replace(
        /^([ \t]*-\s+)(?:TODO|LATER|NOW|DOING|WAITING|IN-PROGRESS)\s+/,
        '$1[ ] '
      );
      line = line.replace(/^([ \t]*-\s+)(?:DONE|CANCELED)\s+/, '$1[x] ');
      // Resolve ((uuid)) block references
      line = line.replaceAll(
        /\(\(([0-9a-f-]{8,64})\)\)/gi,
        (_m, uuid: string) => {
          const resolved = blockIndex.get(uuid.toLowerCase());
          if (resolved) return resolved;
          unresolvedBlockRefs += 1;
          return `[unresolved-block:${uuid.slice(0, 8)}]`;
        }
      );

      if (inOrgBlock === 'quote' || inOrgBlock === 'tip') {
        bodyLines.push(`> ${line.replace(/^[ \t]*-\s+/, '')}`);
      } else {
        bodyLines.push(line);
      }
    }

    if (unresolvedBlockRefs > 0) {
      ledger.push({
        category: 'link',
        code: 'logseq-unresolved-block-ref',
        detail: `${unresolvedBlockRefs} Logseq ((uuid)) block reference(s) had no matching id:: target.`,
        severity: 'loss',
        sourcePath: entry.path,
      });
    }

    documents.push({
      aliases,
      body: bodyLines.join('\n').trim(),
      frontmatter,
      rawMarkdown: text,
      sourcePath: entry.path,
      title,
    });
  }

  return { assets, documents, source: 'logseq' };
}
