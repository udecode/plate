import {
  BOM,
  DEFAULT_MIGRATION_DLP_DETECTORS,
  type LossFidelityEntry,
  type MigratedRecordCell,
  type MigratedRecordColumnKind,
  type MigrationDlpDetector,
  type MigrationInputEntry,
  type MigrationSourceDetection,
  type MigrationSourceFormat,
  type NormalizedSourceAsset,
  type NormalizedSourceDocument,
  type NormalizedSourceTable,
  type NormalizedWorkspaceInput,
  type StrictFrontmatterScalar,
  UTF8_DECODER_LENIENT,
  UTF8_ENCODER,
  compareBytewise,
  stripLeadingZeroWidthAndControls,
} from './migrator-01';
import { FULLWIDTH_FORMULA_LEAD_MAP } from './migrator-05';

/** Evaluates is dangerous csv formula cell in the workspace migrator and CloudSafe import engine. */
export function isDangerousCsvFormulaCell(raw: string): boolean {
  if (raw.length === 0) return false;
  const trimmed = stripLeadingZeroWidthAndControls(raw);
  if (trimmed.length === 0) return false;

  const first = FULLWIDTH_FORMULA_LEAD_MAP[trimmed[0]] ?? trimmed[0];
  // Any leading '=' is always a spreadsheet formula / DDE vector
  if (first === '=') return true;

  // Leading tab/CR/LF followed by formula trigger is a classic CWE-1236 bypass
  if (/^[\t\r\n]/.test(raw) && /^[=+\-@]/.test(trimmed)) return true;

  // Allow plain negative numbers (-5, -12.34, -$100) and international phone numbers (+1 555 0100)
  if (first === '-' || first === '+') {
    if (/^[+-]\s?\$?\d[\d,]*(?:\.\d+)?%?$/.test(trimmed)) return false;
    if (/^\+\d[\d\s().-]{6,20}$/.test(trimmed)) return false;
    // Flag formula/DDE expressions like +CMD|' /C calc'!A0, +1+1, -2+3, +SUM(A1:A2)
    if (
      /[|!(]|^[+-][A-Za-z_][A-Za-z0-9_.]*\(|^[+-]\d+\s*[+\-*/]/.test(trimmed)
    ) {
      return true;
    }
    return false;
  }

  // Allow simple @handles (@alice, @team-ops), flag @SUM(...), @CMD|...
  if (first === '@') {
    if (/^@[A-Za-z0-9_.-]{1,64}$/.test(trimmed)) return false;
    return true;
  }

  return false;
}

/** Evaluates sanitize csv export cell in the workspace migrator and CloudSafe import engine. */
export function sanitizeCsvExportCell(raw: string): string {
  const trimmed = stripLeadingZeroWidthAndControls(raw);
  if (trimmed.length === 0) return raw;
  const first = FULLWIDTH_FORMULA_LEAD_MAP[trimmed[0]] ?? trimmed[0];
  if (
    first === '=' ||
    first === '+' ||
    first === '-' ||
    first === '@' ||
    /^[\t\r\n]/.test(raw)
  ) {
    return `'${raw}`;
  }
  return raw;
}

// Deterministic DLP Scanner (Zero Raw Secret Echo)

function passesLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function hasCardIinPrefix(digits: string): boolean {
  const p2 = Number.parseInt(digits.slice(0, 2), 10);
  const p4 = Number.parseInt(digits.slice(0, 4), 10);
  if (digits.startsWith('4')) return true;
  if ((p2 >= 51 && p2 <= 55) || (p4 >= 2221 && p4 <= 2720)) return true;
  if (p2 === 34 || p2 === 37) return true;
  if (digits.startsWith('6011') || digits.startsWith('65')) return true;
  return false;
}

function passesIbanMod97(raw: string): boolean {
  const compact = raw.replaceAll(/[\s-]+/g, '').toUpperCase();
  if (compact.length < 15 || compact.length > 34) return false;
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(compact)) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i += 1) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else {
      const val = code - 55;
      remainder = (remainder * 100 + val) % 97;
    }
  }
  return remainder === 1;
}

/** Structured dlp scan match contract in the workspace migrator and CloudSafe import engine. */
export type DlpScanMatch = Readonly<{
  detector: MigrationDlpDetector;
  end: number;
  start: number;
}>;

/** Evaluates scan migration dlp matches in the workspace migrator and CloudSafe import engine. */
export function scanMigrationDlpMatches(
  text: string,
  detectors: readonly MigrationDlpDetector[] = DEFAULT_MIGRATION_DLP_DETECTORS
): readonly DlpScanMatch[] {
  const active = new Set(detectors);
  const matches: DlpScanMatch[] = [];

  if (active.has('private-key')) {
    const re =
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{16,4096}?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'private-key',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  if (active.has('aws-key')) {
    const re = /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[0-9A-Z]{16}\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'aws-key',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  if (active.has('api-token')) {
    const re =
      /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[0-9A-Za-z_-]{35})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'api-token',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  if (active.has('ssn')) {
    const re = /\b(?!000|666|9\d\d)(\d{3})-(?!00)(\d{2})-(?!0000)(\d{4})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'ssn',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  if (active.has('credit-card')) {
    const re = /\b(?:\d[ -]*?){13,19}\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const digits = m[0].replaceAll(/[^0-9]/g, '');
      if (hasCardIinPrefix(digits) && passesLuhn(digits)) {
        matches.push({
          detector: 'credit-card',
          end: m.index + m[0].length,
          start: m.index,
        });
      }
    }
  }

  if (active.has('iban')) {
    const re =
      /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (passesIbanMod97(m[0])) {
        matches.push({
          detector: 'iban',
          end: m.index + m[0].length,
          start: m.index,
        });
      }
    }
  }

  if (active.has('email')) {
    const re = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'email',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  return matches.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Evaluates redact dlp text in the workspace migrator and CloudSafe import engine. */
export function redactDlpText(
  text: string,
  matches: readonly DlpScanMatch[]
): string {
  if (matches.length === 0) return text;
  let out = '';
  let cursor = 0;
  for (const m of matches) {
    if (m.start < cursor) continue;
    out += text.slice(cursor, m.start);
    out += `[REDACTED:${m.detector}]`;
    cursor = m.end;
  }
  out += text.slice(cursor);
  return out;
}

// CSV Parser & Records Table Materializer (.base + Row Notes)
/** Evaluates parse csv table in the workspace migrator and CloudSafe import engine. */
export function parseCsvTable(text: string): Readonly<{
  headers: readonly string[];
  rows: ReadonlyArray<Readonly<Record<string, string>>>;
}> {
  const cleaned = (text.startsWith(BOM) ? text.slice(1) : text).replaceAll(
    /\r\n?/g,
    '\n'
  );
  const grid: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      if (row.some((c) => c.trim().length > 0)) {
        grid.push(row);
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim().length > 0)) {
    grid.push(row);
  }
  if (grid.length === 0) return { headers: [], rows: [] };

  const headers = grid[0].map((h, idx) => h.trim() || `Column ${idx + 1}`);
  const rows: Array<Record<string, string>> = [];
  for (let r = 1; r < grid.length; r += 1) {
    const rec: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      rec[headers[c]] = (grid[r][c] ?? '').trim();
    }
    rows.push(rec);
  }
  return { headers, rows };
}

export function inferColumnKind(values: readonly string[]): Readonly<{
  kind: MigratedRecordColumnKind;
  options?: readonly string[];
}> {
  const nonEmpty = values.map((v) => v.trim()).filter((v) => v.length > 0);
  if (nonEmpty.length === 0) return { kind: 'text' };

  if (
    nonEmpty.every((v) => /^(?:true|false|yes|no|checked|unchecked)$/i.test(v))
  ) {
    return { kind: 'boolean' };
  }
  if (nonEmpty.every((v) => /^-?\$?\d[\d,]*(?:\.\d+)?%?$/.test(v))) {
    return { kind: 'number' };
  }
  if (nonEmpty.every((v) => /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?/.test(v))) {
    return { kind: 'date' };
  }
  if (nonEmpty.every((v) => /^https?:\/\/\S+$/i.test(v))) {
    return { kind: 'url' };
  }
  if (
    nonEmpty.every((v) =>
      /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(v)
    )
  ) {
    return { kind: 'email' };
  }
  const unique = [...new Set(nonEmpty)].sort(compareBytewise);
  if (
    unique.length <= 12 &&
    nonEmpty.length >= 2 &&
    unique.length < nonEmpty.length
  ) {
    return { kind: 'select', options: unique };
  }
  return { kind: 'text' };
}

export function coerceRecordCell(
  raw: string,
  kind: MigratedRecordColumnKind
): MigratedRecordCell {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (kind === 'boolean') {
    return /^(?:true|yes|checked)$/i.test(trimmed);
  }
  if (kind === 'number') {
    const num = Number(trimmed.replaceAll(/[$%,]/g, ''));
    return Number.isFinite(num) ? num : trimmed;
  }
  return trimmed;
}

export function escapeCsvField(raw: string): string {
  const safe = sanitizeCsvExportCell(raw);
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export function escapeMdTableCell(raw: string): string {
  return raw.replaceAll('|', '\\|').replaceAll(/\r?\n/g, ' ');
}

// Source Detection & Per-Format Adapters (Notion, Obsidian, Logseq, ENEX, Confluence, DOCX)

const NOTION_UUID_SUFFIX_RE = /^(.*?)\s+([0-9a-f]{32})(?:_all)?$/i;

function stripNotionUuid(name: string): Readonly<{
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

/** Evaluates detect migration source in the workspace migrator and CloudSafe import engine. */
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

// --- Notion Adapter ---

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
