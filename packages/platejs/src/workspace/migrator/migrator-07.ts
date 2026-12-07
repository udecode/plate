import {
  type LossFidelityEntry,
  type MigrationInputEntry,
  type NormalizedSourceAsset,
  type NormalizedSourceDocument,
  type NormalizedSourceTable,
  type NormalizedWorkspaceInput,
  type QuarantineFinding,
  type ResolvedMigrationLimits,
  type StrictFrontmatterScalar,
  md5HexSync,
} from './migrator-01';
import {
  decodeBase64ToBytes,
  parseStrictFrontmatterLocal,
} from './migrator-02';
import {
  sanitizeMigratedSegment,
  splitFrontmatterAndBody,
} from './migrator-03';
import {
  classifyUrlSafety,
  escapeMarkdownTextFromHtml,
  scanMigrationXmlSafe,
} from './migrator-05';
import {
  getEntryBytes,
  getEntryText,
  inferMimeTypeFromPath,
  parseCsvTable,
} from './migrator-06';

// --- Obsidian Adapter ---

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

// --- Logseq Adapter ---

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

// --- Evernote .enex Adapter (Two-Pass Safe XML + Pure-TS MD5 Resource Binding) ---

function convertEnmlToMarkdown(
  enml: string,
  resourceByMd5: ReadonlyMap<string, string>,
  sourcePath: string,
  limits: ResolvedMigrationLimits,
  ledger: LossFidelityEntry[],
  quarantine: QuarantineFinding[],
  externalUrls: Set<string>
): string {
  const out: string[] = [];
  let inLinkHref: string | null = null;
  let linkText = '';
  let listDepth = 0;
  let skipDepth = 0;
  let xssBlocked = 0;
  let cryptCount = 0;

  scanMigrationXmlSafe(
    enml,
    {
      onCloseTag: (rawTag) => {
        const tag = rawTag.toLowerCase();
        if (skipDepth > 0) {
          if (
            tag === 'script' ||
            tag === 'iframe' ||
            tag === 'object' ||
            tag === 'embed' ||
            tag === 'style'
          ) {
            skipDepth -= 1;
          }
          return;
        }
        if (tag === 'a' && inLinkHref !== null) {
          const check = classifyUrlSafety(inLinkHref);
          const safeLabel = escapeMarkdownTextFromHtml(
            linkText.trim() || inLinkHref
          );
          if (check.kind === 'blocked-scheme') {
            xssBlocked += 1;
            out.push(safeLabel);
          } else if (check.kind === 'blocked-ssrf') {
            out.push(safeLabel);
          } else {
            out.push(`[${safeLabel}](${check.normalized})`);
          }
          inLinkHref = null;
          linkText = '';
          return;
        }
        if (tag === 'strong' || tag === 'b') out.push('**');
        else if (tag === 'em' || tag === 'i') out.push('*');
        else if (tag === 'code') out.push('`');
        else if (tag === 'ul' || tag === 'ol') {
          listDepth = Math.max(0, listDepth - 1);
          out.push('\n');
        } else if (
          tag === 'div' ||
          tag === 'p' ||
          tag === 'li' ||
          /^h[1-6]$/.test(tag) ||
          tag === 'tr'
        ) {
          out.push('\n');
        }
      },
      onOpenTag: (rawTag, attrs) => {
        const tag = rawTag.toLowerCase();
        if (
          tag === 'script' ||
          tag === 'iframe' ||
          tag === 'object' ||
          tag === 'embed' ||
          tag === 'style'
        ) {
          xssBlocked += 1;
          skipDepth += 1;
          return;
        }
        if (skipDepth > 0) return;

        // Detect event handlers on any element
        for (const attrKey of Object.keys(attrs)) {
          if (/^on[a-z]/i.test(attrKey)) {
            xssBlocked += 1;
          }
        }

        if (tag === 'en-crypt') {
          cryptCount += 1;
          out.push('[encrypted-evernote-span]');
          return;
        }
        if (tag === 'en-todo') {
          out.push(attrs.checked === 'true' ? '- [x] ' : '- [ ] ');
          return;
        }
        if (tag === 'en-media') {
          const hash = (attrs.hash ?? '').toLowerCase();
          const assetPath = resourceByMd5.get(hash);
          if (assetPath) {
            out.push(`\n![[${assetPath}]]\n`);
          } else {
            ledger.push({
              category: 'asset',
              code: 'enex-unmatched-media-hash',
              detail: `Evernote <en-media> hash ${hash.slice(0, 12)} had no matching <resource>.`,
              severity: 'loss',
              sourcePath,
            });
          }
          return;
        }
        if (tag === 'img' && attrs.src) {
          const check = classifyUrlSafety(attrs.src);
          if (check.kind === 'allowed') {
            externalUrls.add(check.normalized);
            out.push(
              `![${escapeMarkdownTextFromHtml(attrs.alt ?? '')}](${check.normalized})`
            );
          } else {
            xssBlocked += 1;
          }
          return;
        }
        if (tag === 'a') {
          inLinkHref = attrs.href ?? '';
          linkText = '';
          return;
        }
        if (/^h([1-6])$/.test(tag)) {
          const level = Number.parseInt(tag[1], 10);
          out.push(`\n${'#'.repeat(level)} `);
        } else if (tag === 'strong' || tag === 'b') out.push('**');
        else if (tag === 'em' || tag === 'i') out.push('*');
        else if (tag === 'code') out.push('`');
        else if (tag === 'br') out.push('\n');
        else if (tag === 'hr') out.push('\n---\n');
        else if (tag === 'ul' || tag === 'ol') listDepth += 1;
        else if (tag === 'li') {
          out.push(`${'  '.repeat(Math.max(0, listDepth - 1))}- `);
        }
      },
      onText: (text) => {
        if (skipDepth > 0) return;
        const safe = escapeMarkdownTextFromHtml(text);
        if (inLinkHref !== null) {
          linkText += safe;
        } else {
          out.push(safe);
        }
      },
    },
    { limits, mode: 'enex-inner' }
  );

  if (xssBlocked > 0) {
    quarantine.push({
      action: 'stripped',
      category: 'xss',
      code: 'enex-xss-stripped',
      count: xssBlocked,
      sourcePath,
    });
  }
  if (cryptCount > 0) {
    ledger.push({
      category: 'format',
      code: 'enex-encrypted-span-loss',
      detail: `${cryptCount} <en-crypt> encrypted span(s) could not be decrypted automatically.`,
      severity: 'loss',
      sourcePath,
    });
  }

  return out
    .join('')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractEnexEntries(
  entries: readonly MigrationInputEntry[],
  limits: ResolvedMigrationLimits,
  ledger: LossFidelityEntry[],
  quarantine: QuarantineFinding[]
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const assets: NormalizedSourceAsset[] = [];

  for (const entry of entries) {
    if (!entry.path.toLowerCase().endsWith('.enex')) continue;
    const xml = getEntryText(entry);
    let noteIndex = 0;

    type WorkingResource = {
      base64: string;
      fileName: string;
      mime: string;
    };
    type WorkingNote = {
      content: string;
      created: string;
      resources: WorkingResource[];
      tags: string[];
      title: string;
      updated: string;
    };

    let currentNote: WorkingNote | null = null;
    let currentResource: WorkingResource | null = null;
    let currentTag = '';
    let textBuf = '';

    scanMigrationXmlSafe(
      xml,
      {
        onCdata: (cdata) => {
          textBuf += cdata;
        },
        onCloseTag: (rawTag) => {
          const tag = rawTag.toLowerCase();
          if (tag === 'note' && currentNote) {
            noteIndex += 1;
            const resMap = new Map<string, string>();
            for (const res of currentNote.resources) {
              const decoded = decodeBase64ToBytes(res.base64);
              if (!decoded) {
                ledger.push({
                  category: 'asset',
                  code: 'enex-invalid-resource-base64',
                  detail:
                    'Skipped Evernote resource with invalid base64 payload.',
                  severity: 'warning',
                  sourcePath: entry.path,
                });
                continue;
              }
              if (decoded.byteLength > limits.maxAssetBytes) {
                ledger.push({
                  category: 'asset',
                  code: 'enex-asset-too-large',
                  detail: `Skipped Evernote resource exceeding ${limits.maxAssetBytes} bytes.`,
                  severity: 'warning',
                  sourcePath: entry.path,
                });
                continue;
              }
              const md5 = md5HexSync(decoded);
              const ext = res.mime.includes('png')
                ? '.png'
                : res.mime.includes('jpeg') || res.mime.includes('jpg')
                  ? '.jpg'
                  : res.mime.includes('pdf')
                    ? '.pdf'
                    : '.bin';
              const assetName = sanitizeMigratedSegment(
                res.fileName || `enex-${md5.slice(0, 8)}${ext}`
              );
              const assetSourcePath = `assets/${md5.slice(0, 8)}-${assetName}`;
              resMap.set(md5, assetSourcePath);
              assets.push({
                bytes: decoded,
                mimeType: res.mime || inferMimeTypeFromPath(assetSourcePath),
                sourcePath: assetSourcePath,
              });
            }

            const externalUrls = new Set<string>();
            const mdBody = convertEnmlToMarkdown(
              currentNote.content,
              resMap,
              entry.path,
              limits,
              ledger,
              quarantine,
              externalUrls
            );
            const fm: Record<string, StrictFrontmatterScalar> = {};
            if (currentNote.created) fm.created = currentNote.created;
            if (currentNote.updated) fm.updated = currentNote.updated;
            if (currentNote.tags.length > 0) fm.tags = currentNote.tags;

            documents.push({
              body: mdBody,
              externalAssetUrls: [...externalUrls],
              frontmatter: fm,
              sourceId: `enex-${noteIndex}`,
              sourcePath: `${entry.path}#note-${noteIndex}`,
              tags: currentNote.tags,
              title: currentNote.title.trim() || `Evernote Note ${noteIndex}`,
            });
            currentNote = null;
          } else if (tag === 'resource' && currentNote && currentResource) {
            currentNote.resources.push(currentResource);
            currentResource = null;
          } else if (currentResource) {
            if (tag === 'data') currentResource.base64 += textBuf;
            else if (tag === 'mime') currentResource.mime = textBuf.trim();
            else if (tag === 'file-name') {
              currentResource.fileName = textBuf.trim();
            }
          } else if (currentNote) {
            if (tag === 'title') currentNote.title = textBuf.trim();
            else if (tag === 'content') currentNote.content = textBuf;
            else if (tag === 'created') currentNote.created = textBuf.trim();
            else if (tag === 'updated') currentNote.updated = textBuf.trim();
            else if (tag === 'tag' && textBuf.trim()) {
              currentNote.tags.push(textBuf.trim());
            }
          }
          textBuf = '';
          currentTag = '';
        },
        onOpenTag: (rawTag) => {
          const tag = rawTag.toLowerCase();
          currentTag = tag;
          textBuf = '';
          if (tag === 'note') {
            currentNote = {
              content: '',
              created: '',
              resources: [],
              tags: [],
              title: '',
              updated: '',
            };
          } else if (tag === 'resource' && currentNote) {
            currentResource = { base64: '', fileName: '', mime: '' };
          }
        },
        onText: (t) => {
          if (currentTag) textBuf += t;
        },
      },
      { limits, mode: 'enex-outer' }
    );
  }

  return { assets, documents, source: 'enex' };
}
