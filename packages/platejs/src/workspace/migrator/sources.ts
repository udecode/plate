import { decodeBase64ToBytes } from '../../internal/edge-crypto';
import { baseNameOf, stemOf } from './paths';
import { UTF8_DECODER_LENIENT, UTF8_ENCODER } from './policy';
import type {
  MigrationInputEntry,
  MigrationSourceDetection,
  MigrationSourceFormat,
  NormalizedSourceAsset,
} from './types';

export function decodeResourceBase64(raw: string): Uint8Array | null {
  try {
    return decodeBase64ToBytes(raw);
  } catch {
    return null;
  }
}

const NOTION_UUID_SUFFIX = /^(.*?)\s+([0-9a-f]{32})(?:_all)?$/i;

/** The title and the id in a file name that Notion made. */
export function stripNotionUuid(name: string): Readonly<{
  isAllCsv: boolean;
  notionId?: string;
  title: string;
}> {
  const stem = stemOf(name);
  const [, title = stem, notionId] = NOTION_UUID_SUFFIX.exec(stem) ?? [];
  return {
    isAllCsv: /_all$/i.test(stem),
    ...(notionId ? { notionId: notionId.toLowerCase() } : {}),
    title: title.trim() || 'Untitled',
  };
}

const MIME_TYPES: ReadonlyMap<string, string> = new Map([
  ['csv', 'text/csv'],
  [
    'docx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
  ['gif', 'image/gif'],
  ['jpeg', 'image/jpeg'],
  ['jpg', 'image/jpeg'],
  ['md', 'text/plain'],
  ['pdf', 'application/pdf'],
  ['png', 'image/png'],
  ['svg', 'image/svg+xml'],
  ['txt', 'text/plain'],
  ['webp', 'image/webp'],
]);
const extensionOf = (path: string): string =>
  /\.([^./\\]+)$/.exec(path)?.[1].toLowerCase() ?? '';
export const inferMimeTypeFromPath = (path: string): string =>
  MIME_TYPES.get(extensionOf(path)) ?? 'application/octet-stream';

export const getEntryText = ({ bytes, text }: MigrationInputEntry): string =>
  text ?? (bytes ? UTF8_DECODER_LENIENT.decode(bytes) : '');
export const getEntryBytes = ({
  bytes,
  text = '',
}: MigrationInputEntry): Uint8Array => bytes ?? UTF8_ENCODER.encode(text);
export const toSourceAsset = (
  entry: MigrationInputEntry
): NormalizedSourceAsset => ({
  bytes: getEntryBytes(entry),
  mimeType: inferMimeTypeFromPath(entry.path),
  sourcePath: entry.path,
});

const KINDS: ReadonlyMap<
  string,
  Exclude<keyof MigrationSourceDetection['counts'], 'other'>
> = new Map([
  ['csv', 'csv'],
  ['docx', 'docx'],
  ['enex', 'enex'],
  ['htm', 'html'],
  ['html', 'html'],
  ['markdown', 'markdown'],
  ['md', 'markdown'],
  ['xhtml', 'html'],
]);

/** Identifies a source format from entry names and an optional caller hint. */
export function detectMigrationSource(
  entries: readonly MigrationInputEntry[],
  hint?: MigrationSourceFormat
): MigrationSourceDetection {
  const counts = { csv: 0, docx: 0, enex: 0, html: 0, markdown: 0, other: 0 };
  const hits = { confluence: 0, logseq: 0, notion: 0, obsidian: 0 };
  for (const { path, text = '' } of entries) {
    const lower = path.replaceAll('\\', '/').toLowerCase();
    const kind = KINDS.get(extensionOf(lower)) ?? 'other';
    counts[kind] += 1;
    const isNotion = NOTION_UUID_SUFFIX.test(stemOf(lower));
    if (isNotion && /^(?:csv|markdown)$/.test(kind)) hits.notion += 1;
    if (kind === 'markdown') {
      if (/^(?:pages|journals)\//.test(lower)) hits.logseq += 1;
      if (/(?:^|\n)[\w-]+::\s+/.test(text)) hits.logseq += 1;
    } else if (kind === 'html') {
      const isPage = /index\.html$|_\d+\.html$/.test(lower);
      const hasMacro = /ac:structured-macro|confluence-information-macro/i.test(
        text
      );
      if (isPage || hasMacro) hits.confluence += 1;
    } else if (kind === 'other') {
      if (lower.includes('.obsidian/')) hits.obsidian += 1;
      if (lower.startsWith('logseq/')) hits.logseq += 1;
      if (baseNameOf(lower) === 'entities.xml') hits.confluence += 1;
    }
  }

  const found = (
    format: MigrationSourceFormat,
    confidence: number,
    reason: string
  ): MigrationSourceDetection => ({
    confidence,
    counts,
    format,
    reasons: [reason],
  });
  const { docx, enex, html, markdown } = counts;
  if (hint) return found(hint, 1, `Explicit source format: ${hint}`);
  if (enex > 0) {
    return found('enex', 0.98, `Detected ${enex} Evernote .enex file(s)`);
  }
  if (docx > 0 && markdown === 0 && html === 0) {
    return found('docx', 0.96, `Detected ${docx} .docx document(s)`);
  }
  if (hits.confluence > 0 || (html > 0 && markdown === 0)) {
    const reason = `Detected Confluence HTML/storage dump (${html} HTML file(s))`;
    return found('confluence', 0.92, reason);
  }
  if (hits.notion > 0) {
    const reason = `Detected ${hits.notion} Notion 32-hex UUID filename(s)`;
    return found('notion', 0.95, reason);
  }
  if (hits.logseq > 0) {
    const reason = 'Detected Logseq pages/journals or property:: syntax';
    return found('logseq', 0.9, reason);
  }
  return hits.obsidian > 0
    ? found('obsidian', 0.95, 'Detected .obsidian vault metadata')
    : found('obsidian', 0.75, 'Defaulted to Obsidian Markdown vault format');
}
