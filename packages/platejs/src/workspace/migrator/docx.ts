import { sha256HexSync } from '../../internal/edge-crypto';
import { readMigrationArchiveSafe } from './archive';
import { classifyUrlSafety, escapeMarkdownTextFromHtml } from './markdown';
import { type MarkupHandlers, scanMigrationXmlSafe } from './markup';
import { sanitizeMigratedSegment, stemOf } from './paths';
import { reportThreat, UTF8_DECODER_LENIENT } from './policy';
import { getEntryBytes, inferMimeTypeFromPath } from './sources';
import { formatMarkdownTable } from './tables';
import type {
  ExtractContext,
  MigrationInputEntry,
  NormalizedSourceAsset,
  NormalizedSourceDocument,
  NormalizedSourceTable,
  NormalizedWorkspaceInput,
} from './types';

/** The files of a `.docx` package under their paths in small letters. */
type Parts = ReadonlyMap<string, Uint8Array>;
/** Calls `scan` with the text of a part, when the package has it. */
type ScanPart = (path: string, handlers: MarkupHandlers) => void;

const MACRO_PART = /vbaproject|vbadata|(?:^|\/)activex\//;
const MACRO_RELATION = /vbaproject|wordvbadata|activex|\/control$/;
/** Word loads these when a file opens, so even a public address is refused. */
const LOADED_RELATION = /attachedtemplate|oleobject|frame/;

/** Where the links and images of the document point to. Unsafe targets are not in it. */
function readRelations(parts: Parts, scan: ScanPart) {
  let mainPath = 'word/document.xml';
  scan('_rels/.rels', {
    onOpenTag: (_tag, { Target, Type = '' }) => {
      if (Target && Type.toLowerCase().includes('officedocument')) {
        mainPath = Target.replace(/^\/+/, '').toLowerCase();
      }
    },
  });
  const mainRelations = mainPath.replace(/([^/]+)$/, '_rels/$1.rels');
  const contentTypes = parts.get('[content_types].xml');
  let hasMacro =
    [...parts.keys()].some((path) => MACRO_PART.test(path)) ||
    /vbaProject|macroEnabled|activeX/i.test(
      UTF8_DECODER_LENIENT.decode(contentTypes)
    );
  let blocked = 0;
  const targets = new Map<string, string>();
  for (const path of parts.keys()) {
    if (!path.endsWith('.rels')) continue;
    scan(path, {
      onOpenTag: (tag, { Id, Target = '', TargetMode = '', Type = '' }) => {
        if (!tag.toLowerCase().endsWith('relationship')) return;
        const type = Type.toLowerCase();
        if (MACRO_RELATION.test(type)) hasMacro = true;
        if (TargetMode.toLowerCase() === 'external') {
          const { kind } = classifyUrlSafety(Target);
          if (LOADED_RELATION.test(type) || kind.startsWith('blocked')) {
            blocked += 1;
            return;
          }
        }
        if (path === mainRelations && Id) targets.set(Id, Target);
      },
    });
  }
  return { blocked, hasMacro, mainPath, targets };
}

/** The level of each heading style. Word translates the ids of the styles, but not their names. */
function readHeadingStyles(scan: ScanPart): ReadonlyMap<string, number> {
  const levels = new Map<string, number>();
  let style = '';
  scan('word/styles.xml', {
    onOpenTag: (tag, attrs) => {
      if (tag === 'w:style') style = attrs['w:styleId'] ?? '';
      if (tag !== 'w:name' || !style) return;
      const level = /^heading\s*([1-6])$/i.exec(attrs['w:val']?.trim())?.[1];
      if (level) levels.set(style, Number(level));
    },
  });
  return levels;
}

/** Writes the main part as Markdown. Each table that has data also becomes a table of its own. */
function convertDocument(
  path: string,
  scan: ScanPart,
  {
    headingStyles,
    images,
    targets,
  }: Readonly<{
    headingStyles: ReadonlyMap<string, number>;
    images: ReadonlyMap<string, string>;
    targets: ReadonlyMap<string, string>;
  }>
) {
  const blocks: string[] = [];
  const tables: Array<NormalizedSourceTable['rows']> = [];
  let [cell, paragraph, prefix] = ['', '', ''];
  let rows: string[][] | null = null;
  let link: { label: string; target: string } | null = null;
  let run: { mark: string; text: string } | null = null;
  let isText = false;
  const append = (text: string) => {
    if (rows) cell += text;
    else paragraph += text;
  };
  const finishTable = (all: readonly string[][]) => {
    const width = all.reduce((most, row) => Math.max(most, row.length), 0);
    const isData = all.length >= 2 && width >= 2;
    const used = isData ? all : all.filter((row) => row.some(Boolean));
    if (used.length === 0) return;
    if (width === 1 && used.length === 1) {
      blocks.push(used[0][0]);
      return;
    }
    const headers = Array.from(
      { length: width },
      (_, index) => used[0][index] || `Col ${index + 1}`
    );
    const body = used.slice(1);
    blocks.push(formatMarkdownTable(headers, body));
    if (!isData) return;
    tables.push(
      body.map((row) =>
        Object.fromEntries(headers.map((name, i) => [name, row[i] ?? '']))
      )
    );
  };
  const isOn = (value = '') => !/^(?:0|false|off)$/.test(value);

  scan(path, {
    onCloseTag: (tag) => {
      if (tag === 'w:t') isText = false;
      else if (tag === 'w:r' && run) {
        const text = escapeMarkdownTextFromHtml(run.text);
        const mark = text.trim() ? run.mark : '';
        const marked = `${mark}${text}${mark}`;
        if (link) link.label += marked;
        else append(marked);
        run = null;
      } else if (tag === 'w:hyperlink' && link) {
        append(`[${link.label.trim() || link.target}](${link.target})`);
        link = null;
      } else if (tag === 'w:tc' && rows) {
        rows.at(-1)?.push(cell.trim());
        cell = '';
      } else if (tag === 'w:tbl' && rows) {
        finishTable(rows.filter((row) => row.length > 0));
        rows = null;
      } else if (tag === 'w:p' && !rows) {
        if (paragraph.trim()) blocks.push(`${prefix}${paragraph.trim()}`);
        [paragraph, prefix] = ['', ''];
      }
    },
    onOpenTag: (tag, attrs) => {
      const value = attrs['w:val'];
      if (tag === 'w:tbl') rows = [];
      else if (tag === 'w:tr') rows?.push([]);
      else if (tag === 'w:tc') cell = '';
      else if (tag === 'w:pStyle') {
        const level =
          headingStyles.get(value) ?? /^heading([1-6])$/i.exec(value)?.[1];
        if (level) prefix = `${'#'.repeat(Number(level))} `;
      } else if (tag === 'w:numPr') prefix ||= '- ';
      else if (tag === 'w:r') run = { mark: '', text: '' };
      else if (tag === 'w:b' && run && isOn(value)) run.mark += '**';
      else if (tag === 'w:i' && run && isOn(value)) run.mark += '*';
      else if (tag === 'w:t') isText = run !== null;
      else if (tag === 'w:hyperlink') {
        const target = targets.get(attrs['r:id']);
        if (target !== undefined) link = { label: '', target };
      } else if (tag === 'a:blip') {
        const image = images.get(
          targets.get(attrs['r:embed'])?.toLowerCase() ?? ''
        );
        if (image) append(`![[${image}]]`);
      }
    },
    onText: (text) => {
      if (isText && run) run.text += text;
    },
  });
  return { body: blocks.join('\n\n').trim(), tables };
}

export async function extractDocxEntries(
  entries: readonly MigrationInputEntry[],
  context: ExtractContext
): Promise<NormalizedWorkspaceInput> {
  const { ledger, limits } = context;
  const documents: NormalizedSourceDocument[] = [];
  const tables: NormalizedSourceTable[] = [];
  const assets: NormalizedSourceAsset[] = [];

  for (const entry of entries) {
    if (!entry.path.toLowerCase().endsWith('.docx')) continue;
    const sourcePath = entry.path;
    const archive = await readMigrationArchiveSafe(
      getEntryBytes(entry),
      limits,
      { unpackNestedZips: false }
    );
    const parts: Parts = new Map(
      archive.entries.map(({ bytes, path }) => [path.toLowerCase(), bytes])
    );
    const scan: ScanPart = (path, handlers) => {
      const bytes = parts.get(path);
      if (!bytes) return;
      scanMigrationXmlSafe(UTF8_DECODER_LENIENT.decode(bytes), handlers, {
        limits,
      });
    };
    const { blocked, hasMacro, mainPath, targets } = readRelations(parts, scan);
    reportThreat(
      context,
      {
        action: 'quarantined',
        category: 'macro-vba',
        code: 'docx-vba-macro-quarantined',
        count: Number(hasMacro),
        sourcePath,
      },
      'Quarantined VBA macro or ActiveX payload inside .docx package.'
    );
    reportThreat(
      context,
      {
        action: 'blocked',
        category: 'ssrf',
        code: 'docx-external-relationship-blocked',
        count: blocked,
        sourcePath,
      },
      `Blocked ${blocked} external template, OLE, or unsafe .docx relationship(s).`
    );

    const images = new Map<string, string>();
    for (const [path, bytes] of parts) {
      const name = /^word\/(media\/.+)$/.exec(path)?.[1];
      if (!name || bytes.byteLength > limits.maxAssetBytes) continue;
      const id = sha256HexSync(bytes).slice(0, 8);
      const file = sanitizeMigratedSegment(name.slice('media/'.length));
      const assetPath = `assets/${id}-${file}`;
      images.set(name, assetPath);
      assets.push({
        bytes,
        mimeType: inferMimeTypeFromPath(assetPath),
        sourcePath: assetPath,
      });
    }
    if (!parts.has(mainPath)) {
      ledger.push({
        category: 'format',
        code: 'docx-missing-main-document',
        detail:
          'Skipped .docx archive with no readable main document XML part.',
        severity: 'loss',
        sourcePath,
      });
      continue;
    }
    const title = stemOf(sourcePath);
    const converted = convertDocument(mainPath, scan, {
      headingStyles: readHeadingStyles(scan),
      images,
      targets,
    });
    for (const rows of converted.tables) {
      const name = `${title} Table ${tables.length + 1}`;
      tables.push({ name, rows, sourcePath });
    }
    documents.push({ body: converted.body, sourcePath, title });
  }
  return { assets, documents, source: 'docx', tables };
}
