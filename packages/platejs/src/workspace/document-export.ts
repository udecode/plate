import {
  type Descendant,
  type Editor,
  type EditorDocumentValue,
  ElementApi,
  NodeApi,
} from '../core';

/** Export formats orchestrated by `exportWorkspaceDocument`. */
export type WorkspaceExportFormat =
  | 'csv'
  | 'docx'
  | 'html'
  | 'json'
  | 'markdown'
  | 'pdf';

/** Standard print page presets supported by workspace PDF export. */
export type WorkspaceExportPageFormat =
  | 'a3'
  | 'a4'
  | 'legal'
  | 'letter'
  | 'tabloid';

/** Default export format options (`[value, label]`) shared across workspace export dialogs. */
export const WORKSPACE_EXPORT_FORMAT_OPTIONS: ReadonlyArray<
  readonly [WorkspaceExportFormat, string]
> = [
  ['pdf', 'PDF'],
  ['html', 'HTML'],
  ['docx', 'Word'],
  ['markdown', 'Markdown'],
  ['json', 'JSON'],
  ['csv', 'CSV'],
];

/** Default PDF page format options (`[value, label]`) shared across workspace export dialogs. */
export const WORKSPACE_EXPORT_PAGE_FORMAT_OPTIONS: ReadonlyArray<
  readonly [WorkspaceExportPageFormat, string]
> = [
  ['a4', 'A4'],
  ['a3', 'A3'],
  ['letter', 'Letter'],
  ['legal', 'Legal'],
  ['tabloid', 'Tabloid'],
];

/** Standard 1-inch DOCX page margins in twips (1440 twips = 1 inch). */
export const WORKSPACE_DOCX_DEFAULT_MARGINS = {
  bottom: 1440,
  left: 1440,
  right: 1440,
  top: 1440,
} as const;

/** Default DOCX export layout and projection options shared across workspace export dialogs. */
export const WORKSPACE_DOCX_EXPORT_DEFAULTS = {
  lossPolicy: 'allow',
  margins: WORKSPACE_DOCX_DEFAULT_MARGINS,
  orientation: 'portrait',
  projection: 'proposed',
} as const;

/** Options configuring filename sanitization helpers. */
export type WorkspaceExportFilenameOptions = Readonly<{
  /** Fallback stem used when the title is empty or strips to nothing (default `'untitled'`). */
  fallback?: string;
}>;

/** Minimal database property schema needed for CSV export. */
export type WorkspaceExportDatabaseProperty = Readonly<{
  id: string;
  name: string;
  options?: ReadonlyArray<Readonly<{ id: string; name: string }>>;
  type: string;
}>;

/** Minimal database row payload needed for CSV export. */
export type WorkspaceExportDatabaseRow = Readonly<{
  cells: Readonly<Record<string, unknown>>;
  title?: string | null;
}>;

/** Structural database snapshot accepted by `extractWorkspaceDatabaseCsvRows`. */
export type WorkspaceExportDatabaseSnapshot = Readonly<{
  properties: readonly WorkspaceExportDatabaseProperty[];
  rows: readonly WorkspaceExportDatabaseRow[];
}>;

/** Options configuring `serializeWorkspaceCsv`. */
export type WorkspaceCsvSerializeOptions = Readonly<{
  /** Prefix spreadsheet formula-lead cells (`=`, `+`, `-`, `@`, etc.) with `'` per OWASP CWE-1236 (default `false`). */
  formulaSafe?: boolean;
}>;

/** Options configuring `buildWorkspaceExportHtmlDocument`. */
export type WorkspaceHtmlDocumentOptions = Readonly<{
  /** CSS `color-scheme` meta value (default `'light'`). */
  colorScheme?: 'dark' | 'light' | 'light dark';
  /** Include Google Fonts links for Inter and JetBrains Mono (default `true`). */
  includeGoogleFonts?: boolean;
  /** Include the KaTeX stylesheet link with SRI integrity hash (default `true`). */
  includeKatexStylesheet?: boolean;
  /** Additional raw CSS placed inside `<style>`. */
  inlineCss?: string;
  /** Document language attribute (default `'en'`). */
  lang?: string;
  /** App origin used to emit `<link rel="stylesheet" href="<origin>/css/tailwind.css">`. */
  origin?: string;
  /** Additional stylesheet URLs to link in `<head>`. */
  stylesheetUrls?: readonly string[];
  /** Optional HTML `<title>` text (escaped automatically). */
  title?: string;
}>;

/** Result shape returned by a custom Markdown serializer passed to `exportWorkspaceDocument`. */
export type WorkspaceMarkdownExportResult =
  | Readonly<{ data: string; ok: true }>
  | Readonly<{ error?: string; ok: false }>;

/** Diagnostic entry forwarded from DOCX export results. */
export type WorkspaceExportDiagnostic = Readonly<{
  message: string;
  severity?: string;
}>;

/** Result shape returned by a custom DOCX exporter passed to `exportWorkspaceDocument`. */
export type WorkspaceDocxExportResult =
  | Readonly<{
      blob: Blob;
      diagnostics?: readonly WorkspaceExportDiagnostic[];
      filename?: string;
      ok: true;
    }>
  | Readonly<{
      diagnostics?: readonly WorkspaceExportDiagnostic[];
      error?: string;
      ok: false;
    }>;

/** Result shape returned by a custom PDF exporter passed to `exportWorkspaceDocument`. */
export type WorkspacePdfExportResult =
  | Blob
  | Readonly<{ blob: Blob; filename?: string }>;

/** Options configuring `exportWorkspaceDocument`. */
export type WorkspaceExportOptions = Readonly<{
  /** Lifecycle wrapper invoked around document serialization (`html`, `markdown`, `docx`), e.g. to hydrate and clear database export snapshots. */
  aroundExport?: <T>(run: () => Promise<T> | T) => Promise<T>;
  /** CSV serialization options when `format === 'csv'`. */
  csv?: WorkspaceCsvSerializeOptions;
  /** Custom DOCX export adapter invoked when `format === 'docx'`. */
  exportDocx?: (editor: Editor) => Promise<WorkspaceDocxExportResult>;
  /** Custom PDF export adapter invoked when `format === 'pdf'`. */
  exportPdf?: () => Promise<WorkspacePdfExportResult>;
  /** Fallback filename stem when `title` is empty (default `'untitled'`). */
  fallbackFileName?: string;
  /** Target export format. */
  format: WorkspaceExportFormat;
  /** Standalone HTML document wrapper options when `format === 'html'`. */
  htmlDocument?: WorkspaceHtmlDocumentOptions;
  /** Whether to keep media nodes in Markdown export (default `true`). */
  includeMedia?: boolean;
  /** Optional loader for standalone database rows when `format === 'csv'`. */
  loadDatabaseCsv?: () => Promise<WorkspaceExportDatabaseSnapshot | null>;
  /** Custom HTML body renderer invoked when `format === 'html'`. */
  renderHtml?: (editor: Editor) => Promise<string>;
  /** Custom Markdown serializer invoked when `format === 'markdown'`. */
  serializeMarkdown?: (
    editor: Editor,
    options: Readonly<{ includeMedia: boolean }>
  ) => Promise<WorkspaceMarkdownExportResult> | WorkspaceMarkdownExportResult;
  /** Document title used for filename sanitization and JSON metadata. */
  title?: string | null;
}>;

/** Downloadable export payload produced by `exportWorkspaceDocument`. */
export type WorkspaceExportPayload = Readonly<{
  blob?: Blob;
  content?: string;
  filename: string;
  mimeType: string;
}>;

/** Outcome returned by `exportWorkspaceDocument`. */
export type WorkspaceExportResult =
  | (WorkspaceExportPayload &
      Readonly<{
        diagnostics?: readonly WorkspaceExportDiagnostic[];
        ok: true;
      }>)
  | Readonly<{ error: string; ok: false }>;

const MAX_FILENAME_STEM_LENGTH = 100;
const UNSAFE_FILENAME_CHARS_RE = /[<>:"/\\|?*;]+/gu;
const WHITESPACE_RUN_RE = /\s+/gu;
const EDGE_PUNCTUATION_RE = /^[.\s_-]+|[.\s_-]+$/gu;
const NON_ASCII_RE = /[^\u0020-\u007E]+/gu;
const KATEX_STYLESHEET_URL =
  'https://cdn.jsdelivr.net/npm/katex@0.16.18/dist/katex.css';
const KATEX_STYLESHEET_INTEGRITY =
  'sha384-9PvLvaiSKCPkFKB1ZsEoTjgnJn+O3KvEwtsz37/XrkYft3DTk2gHdYvd9oWgW3tV';

const DEFAULT_EXPORT_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'audio',
  'file',
  'image',
  'img',
  'mediaEmbed',
  'media_embed',
  'upload',
  'video',
]);

const stripControlChars = (value: string): string => {
  let out = '';

  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    out += code <= 0x1f || code === 0x7f ? ' ' : ch;
  }

  return out;
};

const escapeRegExp = (value: string) =>
  value.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const normalizeExtension = (extension: string) =>
  extension.replace(/^\.+/u, '').trim().toLowerCase();

const emptyParagraph = () => ({ children: [{ text: '' }], type: 'paragraph' });

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message.trim() ? error.message : fallback;

/** Sanitizes a document title into a safe download filename stem. */
export const sanitizeExportStem = (
  title: string | null | undefined,
  options: Readonly<{ extension?: string; fallback?: string }> = {}
): string => {
  let cleaned = (title ?? '').normalize('NFC').trim();

  if (options.extension) {
    const ext = normalizeExtension(options.extension);

    if (ext) {
      cleaned = cleaned.replace(
        new RegExp(`\\.${escapeRegExp(ext)}$`, 'iu'),
        ''
      );
    }
  }

  cleaned = stripControlChars(cleaned)
    .replaceAll(UNSAFE_FILENAME_CHARS_RE, ' ')
    .replaceAll(WHITESPACE_RUN_RE, ' ')
    .trim()
    .replaceAll(EDGE_PUNCTUATION_RE, '');

  const truncated = Array.from(cleaned)
    .slice(0, MAX_FILENAME_STEM_LENGTH)
    .join('')
    .replaceAll(EDGE_PUNCTUATION_RE, '');

  return truncated || options.fallback || 'untitled';
};

/** Sanitizes a document title into a safe filename with the given extension. */
export const sanitizeExportFilename = (
  title: string | null | undefined,
  extension: string,
  options: WorkspaceExportFilenameOptions = {}
): string => {
  const ext = normalizeExtension(extension);
  const stem = sanitizeExportStem(title, {
    extension: ext,
    fallback: options.fallback,
  });

  return ext ? `${stem}.${ext}` : stem;
};

/** Builds an RFC 6266 / RFC 5987 `Content-Disposition` attachment header. */
export const buildExportContentDisposition = (
  title: string | null | undefined,
  extension: string,
  options: WorkspaceExportFilenameOptions = {}
): string => {
  const ext = normalizeExtension(extension);
  const unicodeFilename = sanitizeExportFilename(title, ext, options);
  const asciiStem = sanitizeExportStem(
    sanitizeExportStem(title, {
      extension: ext,
      fallback: options.fallback,
    }).replaceAll(NON_ASCII_RE, ' '),
    { extension: ext, fallback: options.fallback }
  );
  const asciiFilename = ext ? `${asciiStem}.${ext}` : asciiStem;

  if (asciiFilename === unicodeFilename) {
    return `attachment; filename="${asciiFilename}"`;
  }

  return `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(unicodeFilename)}`;
};

/** Extracts a filename from a `Content-Disposition` response header. */
export const parseExportContentDispositionFilename = (
  header: string | null | undefined
): string | null => {
  if (!header) return null;

  const utf8Match = /filename\*\s*=\s*UTF-8''([^;\r\n]+)/iu.exec(header);

  if (utf8Match?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1].trim());
      if (decoded) return decoded;
    } catch {
      // Fall through to plain filename parameter.
    }
  }

  const quotedMatch = /filename\s*=\s*"([^"\r\n]+)"/iu.exec(header);

  if (quotedMatch?.[1]) {
    return quotedMatch[1].trim() || null;
  }

  const unquotedMatch = /filename\s*=\s*([^;\r\n]+)/iu.exec(header);

  return unquotedMatch?.[1]?.trim() || null;
};

/** Removes media elements from a document tree while keeping container blocks non-empty. */
export const stripWorkspaceExportMedia = <N extends Descendant>(
  nodes: readonly N[],
  mediaTypes: ReadonlySet<string> = DEFAULT_EXPORT_MEDIA_TYPES
): N[] =>
  nodes.flatMap((node) => {
    if (!ElementApi.isElement(node)) return [node];
    if (mediaTypes.has(node.type)) return [];

    const children = stripWorkspaceExportMedia(node.children, mediaTypes);

    return [
      {
        ...node,
        children: children.length > 0 ? children : [emptyParagraph()],
      },
    ];
  });

/** Extracts deduplicated `databaseId` values referenced across document children and named roots. */
export const extractWorkspaceDatabaseIds = (
  document: EditorDocumentValue
): string[] => {
  const ids = new Set<string>();
  const stack: unknown[] = [];

  const pushReverse = (items: readonly unknown[]) => {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      stack.push(items[i]);
    }
  };

  if (document.roots) {
    const roots = Object.values(document.roots);

    for (let i = roots.length - 1; i >= 0; i -= 1) {
      const root = roots[i];

      if (Array.isArray(root)) pushReverse(root);
    }
  }

  pushReverse(document.children);

  while (stack.length > 0) {
    const node = stack.pop();

    if (!node || typeof node !== 'object') continue;

    const record = node as Readonly<Record<string, unknown>>;

    if (
      record.type === 'database' &&
      typeof record.databaseId === 'string' &&
      record.databaseId.length > 0
    ) {
      ids.add(record.databaseId);
    }

    if (Array.isArray(record.children)) {
      pushReverse(record.children);
    }
  }

  return [...ids];
};

/**
 * Hydrates database export snapshots for every database node referenced in `editor`,
 * runs `run`, and always clears them in `finally`.
 */
export const withWorkspaceDatabaseExportSnapshots = async <TSnapshot, TResult>(
  editor: Editor,
  options: Readonly<{
    apply: (snapshots: Record<string, NoInfer<TSnapshot>> | null) => void;
    load: (databaseId: string) => Promise<TSnapshot | null | undefined>;
  }>,
  run: () => Promise<TResult> | TResult
): Promise<TResult> => {
  const dbIds = extractWorkspaceDatabaseIds(editor.read.value());

  if (dbIds.length === 0) return await run();

  const entries = await Promise.all(
    dbIds.map(async (id) => {
      try {
        const snapshot = await options.load(id);

        return snapshot ? ([id, snapshot] as const) : null;
      } catch {
        return null;
      }
    })
  );
  const snapshots: Record<string, TSnapshot> = {};

  for (const entry of entries) {
    if (entry) snapshots[entry[0]] = entry[1];
  }

  options.apply(Object.keys(snapshots).length > 0 ? snapshots : null);

  try {
    return await run();
  } finally {
    options.apply(null);
  }
};

/** Serializes the active editor document and schema identity into JSON. */
export const serializeWorkspaceDocumentJson = (
  editor: Editor,
  options: Readonly<{ pretty?: boolean; title?: string | null }> = {}
): string =>
  JSON.stringify(
    {
      document: editor.read.value(),
      schema: editor.read.schema.identity(),
      title: options.title ?? null,
    },
    null,
    options.pretty === false ? undefined : 2
  );

const formatCellScalar = (val: unknown): string => {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'bigint') return String(val);
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (val === null || val === undefined) return '';

  return JSON.stringify(val);
};

/** Projects a structured workspace database snapshot into header + value CSV rows. */
export const extractWorkspaceDatabaseCsvRows = (
  database: WorkspaceExportDatabaseSnapshot
): string[][] => {
  const rows: string[][] = [database.properties.map((prop) => prop.name)];

  for (const row of database.rows) {
    rows.push(
      database.properties.map((prop) => {
        if (prop.type === 'title') return row.title ?? '';

        const val = row.cells[prop.id];

        if (val === null || val === undefined) return '';
        if (typeof val === 'boolean') return val ? 'true' : 'false';
        if (Array.isArray(val)) {
          const optionMap = Array.isArray(prop.options)
            ? new Map(prop.options.map((opt) => [opt.id, opt.name]))
            : null;

          return val
            .map((entry) => {
              const key = formatCellScalar(entry);
              return optionMap?.get(key) ?? key;
            })
            .join(', ');
        }
        const scalar = formatCellScalar(val);
        if (Array.isArray(prop.options)) {
          const match = prop.options.find((opt) => opt.id === scalar);

          return match?.name ?? scalar;
        }

        return scalar;
      })
    );
  }

  return rows;
};

/** Extracts CSV rows from top-level editor tables, or falls back to a `Content` column of non-empty blocks. */
export const extractWorkspaceDocumentCsvRows = (editor: Editor): string[][] => {
  const rows: string[][] = [];
  const { children } = editor.read.value();
  const tableNodes = children.filter(
    (node) => ElementApi.isElement(node) && node.type === 'table'
  );

  if (tableNodes.length > 0) {
    for (const table of tableNodes) {
      if (!ElementApi.isElement(table)) continue;

      for (const tr of table.children) {
        const cells = ElementApi.isElement(tr) ? tr.children : [];
        rows.push(cells.map((cell) => NodeApi.string(cell)));
      }
    }

    return rows;
  }

  rows.push(['Content']);

  for (const node of children) {
    const text = NodeApi.string(node).trim();

    if (text) rows.push([text]);
  }

  return rows;
};

const hasCsvFormulaLead = (text: string): boolean => {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) return true;
    if (code <= 0x20 || code === 0x00_a0 || code === 0xfe_ff) continue;
    const ch = text[i];
    return (
      ch === '=' ||
      ch === '+' ||
      ch === '-' ||
      ch === '@' ||
      ch === '\uFF1D' ||
      ch === '\uFF0B' ||
      ch === '\uFF0D' ||
      ch === '\uFF20'
    );
  }
  return false;
};

const quoteCsvCell = (field: string): string =>
  field.includes(',') ||
  field.includes('"') ||
  field.includes('\n') ||
  field.includes('\r')
    ? `"${field.replaceAll('"', '""')}"`
    : field;

/** Serializes string rows into RFC-4180 CSV with optional OWASP CWE-1236 formula-lead neutralizing. */
export const serializeWorkspaceCsv = (
  rows: ReadonlyArray<readonly string[]>,
  options: WorkspaceCsvSerializeOptions = {}
): string =>
  rows
    .map((row) =>
      row
        .map((cell) => {
          const safeCell =
            options.formulaSafe && hasCsvFormulaLead(cell) ? `'${cell}` : cell;

          return quoteCsvCell(safeCell);
        })
        .join(',')
    )
    .join('\r\n');

/** Wraps rendered static editor HTML in a standalone HTML document shell. */
export const buildWorkspaceExportHtmlDocument = (
  editorHtml: string,
  options: WorkspaceHtmlDocumentOptions = {}
): string => {
  const lang = options.lang ?? 'en';
  const colorScheme = options.colorScheme ?? 'light';
  const includeGoogleFonts = options.includeGoogleFonts ?? true;
  const includeKatexStylesheet = options.includeKatexStylesheet ?? true;
  const stylesheetLinks = [
    ...(options.origin
      ? [
          `<link rel="stylesheet" href="${escapeHtml(options.origin)}/css/tailwind.css" />`,
        ]
      : []),
    ...(options.stylesheetUrls ?? []).map(
      (href) => `<link rel="stylesheet" href="${escapeHtml(href)}" />`
    ),
    ...(includeKatexStylesheet
      ? [
          `<link rel="stylesheet" href="${KATEX_STYLESHEET_URL}" integrity="${KATEX_STYLESHEET_INTEGRITY}" crossorigin="anonymous" />`,
        ]
      : []),
  ];
  const googleFontLinks = includeGoogleFonts
    ? [
        '<link rel="preconnect" href="https://fonts.googleapis.com" />',
        '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />',
        '<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;700&display=swap" rel="stylesheet" />',
      ]
    : [];
  const titleTag = options.title?.trim()
    ? `<title>${escapeHtml(options.title.trim())}</title>`
    : '';
  const extraCss = options.inlineCss ? `\n${options.inlineCss}` : '';

  return [
    '<!DOCTYPE html>',
    `<html lang="${escapeHtml(lang)}">`,
    '  <head>',
    '    <meta charset="utf-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `    <meta name="color-scheme" content="${escapeHtml(colorScheme)}" />`,
    ...(titleTag ? [`    ${titleTag}`] : []),
    ...googleFontLinks.map((tag) => `    ${tag}`),
    '    <style>',
    '      :root {',
    "        --font-sans: 'Inter', sans-serif;",
    "        --font-mono: 'JetBrains Mono', monospace;",
    '      }',
    ...(extraCss ? [extraCss] : []),
    '    </style>',
    ...stylesheetLinks.map((tag) => `    ${tag}`),
    '  </head>',
    '  <body>',
    `    ${editorHtml}`,
    '  </body>',
    '</html>',
  ].join('\n');
};

/**
 * Sends a JSON POST request to a PDF export endpoint, throws on non-OK HTTP responses,
 * and returns the resulting `Blob` plus any `Content-Disposition` filename.
 */
export const fetchWorkspacePdfExport = async (
  url: string,
  body: Readonly<Record<string, unknown>>,
  fetchImpl: typeof fetch = fetch
): Promise<Readonly<{ blob: Blob; filename?: string }>> => {
  const res = await fetchImpl(url, {
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  });

  if (!res.ok) {
    const payload = (await res.json().catch(() => null)) as {
      error?: string;
      message?: string;
    } | null;

    throw new Error(
      payload?.message ?? payload?.error ?? 'Failed to export PDF'
    );
  }

  const filename =
    parseExportContentDispositionFilename(
      res.headers.get('content-disposition')
    ) ?? undefined;

  return {
    blob: await res.blob(),
    ...(filename ? { filename } : {}),
  };
};

/** Orchestrates client-side Markdown, HTML, DOCX, CSV, JSON, and server-backed PDF export for a workspace document. */
export const exportWorkspaceDocument = async (
  editor: Editor,
  options: WorkspaceExportOptions
): Promise<WorkspaceExportResult> => {
  const filenameOpts: WorkspaceExportFilenameOptions = {
    fallback: options.fallbackFileName,
  };
  const runScoped = async <T>(work: () => Promise<T> | T): Promise<T> =>
    options.aroundExport ? await options.aroundExport(work) : await work();

  try {
    switch (options.format) {
      case 'json': {
        return {
          content: serializeWorkspaceDocumentJson(editor, {
            title: options.title,
          }),
          filename: sanitizeExportFilename(options.title, 'json', filenameOpts),
          mimeType: 'application/json;charset=utf-8',
          ok: true,
        };
      }
      case 'csv': {
        let rows: string[][];

        if (options.loadDatabaseCsv) {
          const snapshot = await options.loadDatabaseCsv();

          if (!snapshot) {
            return {
              error: 'Could not load database for CSV export.',
              ok: false,
            };
          }

          rows = extractWorkspaceDatabaseCsvRows(snapshot);
        } else {
          rows = extractWorkspaceDocumentCsvRows(editor);
        }

        return {
          content: serializeWorkspaceCsv(rows, options.csv),
          filename: sanitizeExportFilename(options.title, 'csv', filenameOpts),
          mimeType: 'text/csv;charset=utf-8',
          ok: true,
        };
      }
      case 'markdown': {
        const { serializeMarkdown } = options;

        if (!serializeMarkdown) {
          return {
            error: 'Markdown export serializer is not configured.',
            ok: false,
          };
        }

        const result = await runScoped(() =>
          serializeMarkdown(editor, {
            includeMedia: options.includeMedia ?? true,
          })
        );

        if (!result.ok) {
          return {
            error: result.error ?? 'Failed to export Markdown',
            ok: false,
          };
        }

        return {
          content: result.data,
          filename: sanitizeExportFilename(options.title, 'md', filenameOpts),
          mimeType: 'text/markdown;charset=utf-8',
          ok: true,
        };
      }
      case 'html': {
        const { renderHtml } = options;

        if (!renderHtml) {
          return {
            error: 'HTML export renderer is not configured.',
            ok: false,
          };
        }

        const editorHtml = await runScoped(() => renderHtml(editor));
        const html = buildWorkspaceExportHtmlDocument(editorHtml, {
          title: options.title ?? undefined,
          ...options.htmlDocument,
        });

        return {
          content: html,
          filename: sanitizeExportFilename(options.title, 'html', filenameOpts),
          mimeType: 'text/html;charset=utf-8',
          ok: true,
        };
      }
      case 'docx': {
        const { exportDocx } = options;

        if (!exportDocx) {
          return {
            error: 'Word export adapter is not configured.',
            ok: false,
          };
        }

        const result = await runScoped(() => exportDocx(editor));

        if (!result.ok) {
          const diagnosticError = result.diagnostics?.find(
            ({ severity }) => severity === 'error'
          )?.message;

          return {
            error: diagnosticError ?? result.error ?? 'Failed to export Word',
            ok: false,
          };
        }

        return {
          blob: result.blob,
          ...(result.diagnostics ? { diagnostics: result.diagnostics } : {}),
          filename:
            result.filename ??
            sanitizeExportFilename(options.title, 'docx', filenameOpts),
          mimeType:
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          ok: true,
        };
      }
      case 'pdf': {
        const { exportPdf } = options;

        if (!exportPdf) {
          return {
            error: 'PDF export adapter is not configured.',
            ok: false,
          };
        }

        const result = await exportPdf();
        const blob = result instanceof Blob ? result : result.blob;
        const filename =
          result instanceof Blob || !result.filename
            ? sanitizeExportFilename(options.title, 'pdf', filenameOpts)
            : result.filename;

        return {
          blob,
          filename,
          mimeType: 'application/pdf',
          ok: true,
        };
      }
      default: {
        return {
          error: 'Unsupported export format.',
          ok: false,
        };
      }
    }
  } catch (error) {
    return {
      error: errorMessage(error, `Failed to export ${options.format}`),
      ok: false,
    };
  }
};

/** Triggers a browser file download for a `WorkspaceExportPayload` and always revokes the temporary object URL. */
export const downloadWorkspaceExport = (
  payload: WorkspaceExportPayload,
  ownerDocument: Document = document
): void => {
  const blob =
    payload.blob ??
    new Blob([payload.content ?? ''], { type: payload.mimeType });
  const url = URL.createObjectURL(blob);
  const link = ownerDocument.createElement('a');

  link.href = url;
  link.download = payload.filename;
  ownerDocument.body.append(link);

  try {
    link.click();
  } finally {
    link.remove();
    URL.revokeObjectURL(url);
  }
};
