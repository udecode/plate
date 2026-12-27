import { decodeBase64ToBytes } from '../values';
import { UTF8_DECODER_LENIENT, UTF8_ENCODER } from './policy';
import type {
  MigrationInputEntry,
  MigrationSourceDetection,
  MigrationSourceFormat,
} from './types';

export function decodeResourceBase64(raw: string): Uint8Array | null {
  const cleaned = raw.replaceAll(/[\r\n\t ]+/g, '');
  if (cleaned.length === 0) return new Uint8Array(0);
  if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    return null;
  }
  return decodeBase64ToBytes(cleaned);
}

const NOTION_UUID_SUFFIX_RE = /^(.*?)\s+([0-9a-f]{32})(?:_all)?$/i;

export function stripNotionUuid(name: string): Readonly<{
  isAllCsv: boolean;
  notionId?: string;
  title: string;
}> {
  const dotIdx = name.lastIndexOf('.');
  const stem = dotIdx > 0 ? name.slice(0, dotIdx) : name;
  const isAllCsv = /_all$/i.test(stem);
  const m = NOTION_UUID_SUFFIX_RE.exec(stem);
  if (m) {
    return {
      isAllCsv,
      notionId: m[2].toLowerCase(),
      title: m[1].trim() || 'Untitled',
    };
  }
  return { isAllCsv, title: stem.trim() || 'Untitled' };
}

export function inferMimeTypeFromPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.docx')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  if (lower.endsWith('.txt') || lower.endsWith('.md')) return 'text/plain';
  return 'application/octet-stream';
}

/** Identifies a source format from entry names and an optional caller hint. */
export function detectMigrationSource(
  entries: readonly MigrationInputEntry[],
  hint?: MigrationSourceFormat
): MigrationSourceDetection {
  let markdown = 0;
  let csv = 0;
  let docx = 0;
  let enex = 0;
  let html = 0;
  let other = 0;

  let notionUuidHits = 0;
  let obsidianHits = 0;
  let logseqHits = 0;
  let confluenceHits = 0;

  for (const e of entries) {
    const p = e.path.replaceAll('\\', '/');
    const lower = p.toLowerCase();
    if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
      markdown += 1;
      const base = p.split('/').pop() ?? p;
      if (NOTION_UUID_SUFFIX_RE.test(base.replace(/\.(md|markdown)$/i, ''))) {
        notionUuidHits += 1;
      }
      if (lower.startsWith('pages/') || lower.startsWith('journals/')) {
        logseqHits += 1;
      }
      if (e.text && /(?:^|\n)[a-zA-Z0-9_-]+::\s+/.test(e.text)) {
        logseqHits += 1;
      }
    } else if (lower.endsWith('.csv')) {
      csv += 1;
      const base = p.split('/').pop() ?? p;
      if (NOTION_UUID_SUFFIX_RE.test(base.replace(/\.csv$/i, ''))) {
        notionUuidHits += 1;
      }
    } else if (lower.endsWith('.docx')) {
      docx += 1;
    } else if (lower.endsWith('.enex')) {
      enex += 1;
    } else if (
      lower.endsWith('.html') ||
      lower.endsWith('.htm') ||
      lower.endsWith('.xhtml')
    ) {
      html += 1;
      if (
        lower.endsWith('index.html') ||
        /_\d+\.html$/i.test(lower) ||
        (e.text &&
          /ac:structured-macro|confluence-information-macro/i.test(e.text))
      ) {
        confluenceHits += 1;
      }
    } else {
      other += 1;
      if (lower.includes('.obsidian/')) obsidianHits += 2;
      if (lower.startsWith('logseq/')) logseqHits += 2;
      if (lower === 'entities.xml' || lower.endsWith('/entities.xml')) {
        confluenceHits += 2;
      }
    }
  }

  const counts = { csv, docx, enex, html, markdown, other };
  if (hint) {
    return {
      confidence: 1,
      counts,
      format: hint,
      reasons: [`Explicit source format: ${hint}`],
    };
  }
  if (enex > 0) {
    return {
      confidence: 0.98,
      counts,
      format: 'enex',
      reasons: [`Detected ${enex} Evernote .enex file(s)`],
    };
  }
  if (docx > 0 && markdown === 0 && html === 0) {
    return {
      confidence: 0.96,
      counts,
      format: 'docx',
      reasons: [`Detected ${docx} .docx document(s)`],
    };
  }
  if (confluenceHits > 0 || (html > 0 && markdown === 0)) {
    return {
      confidence: 0.92,
      counts,
      format: 'confluence',
      reasons: [`Detected Confluence HTML/storage dump (${html} HTML file(s))`],
    };
  }
  if (notionUuidHits > 0) {
    return {
      confidence: 0.95,
      counts,
      format: 'notion',
      reasons: [`Detected ${notionUuidHits} Notion 32-hex UUID filename(s)`],
    };
  }
  if (logseqHits > 0) {
    return {
      confidence: 0.9,
      counts,
      format: 'logseq',
      reasons: [`Detected Logseq pages/journals or property:: syntax`],
    };
  }
  return {
    confidence: obsidianHits > 0 ? 0.95 : 0.75,
    counts,
    format: 'obsidian',
    reasons: [
      obsidianHits > 0
        ? 'Detected .obsidian vault metadata'
        : 'Defaulted to Obsidian Markdown vault format',
    ],
  };
}

export function getEntryText(entry: MigrationInputEntry): string {
  if (typeof entry.text === 'string') return entry.text;
  if (entry.bytes) return UTF8_DECODER_LENIENT.decode(entry.bytes);
  return '';
}

export function getEntryBytes(entry: MigrationInputEntry): Uint8Array {
  if (entry.bytes) return entry.bytes;
  return UTF8_ENCODER.encode(entry.text ?? '');
}
