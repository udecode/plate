import { valueGet } from '../../core';
import {
  hasDangerousCsvFormulaLead,
  quoteCsvField,
} from '../../internal/edge-csv';
import {
  type Editor,
  type EditorDocumentValue,
  isElementNode,
  nodeText,
} from '../../subpaths/root';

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

/** Options configuring filename sanitization helpers. */
export type WorkspaceExportFilenameOptions = Readonly<{
  /** Fallback stem used when the title is empty or strips to nothing (default `'untitled'`). */
  fallback?: string;
}>;

/** Options configuring `serializeWorkspaceCsv`. */
export type WorkspaceCsvSerializeOptions = Readonly<{
  /** Prefix spreadsheet formula-lead cells (`=`, `+`, `-`, `@`, `|`, and bidi/zero-width/unicode-space bypasses) with `'` per OWASP CWE-1236 (default `true`). */
  formulaSafe?: boolean;
}>;

/** Options configuring `buildWorkspaceExportHtmlDocument`. */
export type WorkspaceHtmlDocumentOptions = Readonly<{
  /** CSS `color-scheme` meta value (default `'light'`). */
  colorScheme?: 'dark' | 'light' | 'light dark';
  /** Additional raw `<style>` CSS (escaped against `</style>` breakout). */
  inlineCss?: string;
  /** Document language attribute (default `'en'`). */
  lang?: string;
  /** Optional `http:` / `https:` stylesheet URLs to link in `<head>` (unsafe schemes are dropped). */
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
  /** Optional loader returning pre-projected CSV rows (for example from `buildDatabaseExportTable`) when `format === 'csv'`. */
  loadCsvRows?: () => Promise<ReadonlyArray<readonly string[]> | null>;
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
const RFC5987_EXTRA_ENCODE_RE = /[!'()*]/gu;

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

const escapeInlineCss = (css: string) =>
  css.replaceAll(/<\/(style)/giu, '<\\/$1');

const parseSafeStylesheetUrl = (href: string): string | null => {
  try {
    const parsed = new URL(href.trim());

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }

    return parsed.href;
  } catch {
    return null;
  }
};

const normalizeExtension = (extension: string) =>
  extension.replace(/^\.+/u, '').trim().toLowerCase();

const encodeRfc5987Value = (value: string) =>
  encodeURIComponent(value).replaceAll(
    RFC5987_EXTRA_ENCODE_RE,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );

const sanitizeRawFilename = (
  raw: string,
  expectedExtension?: string,
  options: WorkspaceExportFilenameOptions = {}
): string => {
  let leaf = '';

  for (const part of raw.replaceAll('\\', '/').split('/')) {
    if (part) leaf = part;
  }

  const candidate = leaf || raw;

  if (expectedExtension) {
    return sanitizeExportFilename(candidate, expectedExtension, options);
  }

  const dot = candidate.lastIndexOf('.');

  if (dot > 0 && dot < candidate.length - 1) {
    const ext = candidate.slice(dot + 1).replaceAll(/[^a-z0-9]/giu, '');

    if (ext) {
      return sanitizeExportFilename(candidate.slice(0, dot), ext, options);
    }
  }

  return sanitizeExportStem(candidate, options);
};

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

  return `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeRfc5987Value(unicodeFilename)}`;
};

/** Extracts and sanitizes a filename from a `Content-Disposition` response header. */
export const parseExportContentDispositionFilename = (
  header: string | null | undefined
): string | null => {
  if (!header) return null;

  let raw: string | null = null;
  const utf8Match = /filename\*\s*=\s*UTF-8''([^;\r\n]+)/iu.exec(header);

  if (utf8Match?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1].trim());
      if (decoded) raw = decoded;
    } catch {
      // Fall through to plain filename parameter.
    }
  }

  if (!raw) {
    const quotedMatch = /filename\s*=\s*"([^"\r\n]+)"/iu.exec(header);

    if (quotedMatch?.[1]?.trim()) {
      raw = quotedMatch[1].trim();
    } else {
      const unquotedMatch = /filename\s*=\s*([^;\r\n]+)/iu.exec(header);
      raw = unquotedMatch?.[1]?.trim() || null;
    }
  }

  return raw ? sanitizeRawFilename(raw) : null;
};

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
 * passes `(snapshots, true)` during the active export window (even when no snapshot loaded),
 * runs `run`, and always resets with `(null, false)` in `finally`.
 */
export const withWorkspaceDatabaseExportSnapshots = async <TSnapshot, TResult>(
  editor: Editor,
  options: Readonly<{
    apply: (
      snapshots: Record<string, NoInfer<TSnapshot>> | null,
      active: boolean
    ) => void;
    load: (databaseId: string) => Promise<TSnapshot | null | undefined>;
  }>,
  run: () => Promise<TResult> | TResult
): Promise<TResult> => {
  const dbIds = extractWorkspaceDatabaseIds(valueGet(editor));

  if (dbIds.length === 0) return await run();

  const { apply, load } = options;
  const entries = await Promise.all(
    dbIds.map(async (id) => {
      try {
        const snapshot = await load(id);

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

  apply(Object.keys(snapshots).length > 0 ? snapshots : null, true);

  try {
    return await run();
  } finally {
    apply(null, false);
  }
};

/** Serializes the active editor document and schema identity into JSON. */
export const serializeWorkspaceDocumentJson = (
  editor: Editor,
  options: Readonly<{ pretty?: boolean; title?: string | null }> = {}
): string =>
  JSON.stringify(
    {
      document: valueGet(editor),
      schema: editor.state.schema.identity(),
      title: options.title ?? null,
    },
    null,
    options.pretty === false ? undefined : 2
  );

/** Extracts CSV rows from top-level editor tables, or falls back to a `Content` column of non-empty blocks. */
export const extractWorkspaceDocumentCsvRows = (editor: Editor): string[][] => {
  const rows: string[][] = [];
  const { children } = valueGet(editor);
  const tableNodes = children.filter(
    (node) => isElementNode(node) && node.type === 'table'
  );

  if (tableNodes.length > 0) {
    for (const table of tableNodes) {
      if (!isElementNode(table)) continue;

      for (const tr of table.children) {
        const cells = isElementNode(tr) ? tr.children : [];
        rows.push(cells.map((cell) => nodeText(cell)));
      }
    }

    return rows;
  }

  rows.push(['Content']);

  for (const node of children) {
    const text = nodeText(node).trim();

    if (text) rows.push([text]);
  }

  return rows;
};

/**
 * Serializes string rows into RFC-4180 CSV backed by Plate's shared OWASP CWE-1236
 * formula-lead guard (`formulaSafe` defaults to `true`).
 */
export const serializeWorkspaceCsv = (
  rows: ReadonlyArray<readonly string[]>,
  options: WorkspaceCsvSerializeOptions = {}
): string => {
  const formulaSafe = options.formulaSafe ?? true;

  return rows
    .map((row) =>
      row
        .map((cell) => {
          const safeCell =
            formulaSafe &&
            hasDangerousCsvFormulaLead(cell, {
              includePipe: true,
              skipBidiAndZeroWidth: true,
              skipUnicodeSpaces: true,
            })
              ? `'${cell}`
              : cell;

          return quoteCsvField(safeCell);
        })
        .join(',')
    )
    .join('\r\n');
};

/** Wraps rendered static editor HTML in a neutral standalone HTML document shell with zero external CDN requests by default. */
export const buildWorkspaceExportHtmlDocument = (
  editorHtml: string,
  options: WorkspaceHtmlDocumentOptions = {}
): string => {
  const lang = options.lang ?? 'en';
  const colorScheme = options.colorScheme ?? 'light';
  const stylesheetLinks = (options.stylesheetUrls ?? [])
    .map(parseSafeStylesheetUrl)
    .filter((href): href is string => href !== null)
    .map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}" />`);
  const titleTag = options.title?.trim()
    ? `<title>${escapeHtml(options.title.trim())}</title>`
    : '';
  const safeInlineCss = options.inlineCss?.trim()
    ? escapeInlineCss(options.inlineCss)
    : '';

  return [
    '<!DOCTYPE html>',
    `<html lang="${escapeHtml(lang)}">`,
    '  <head>',
    '    <meta charset="utf-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `    <meta name="color-scheme" content="${escapeHtml(colorScheme)}" />`,
    ...(titleTag ? [`    ${titleTag}`] : []),
    ...(safeInlineCss ? [`    <style>\n${safeInlineCss}\n    </style>`] : []),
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
 * and returns the resulting `Blob` plus any sanitized `Content-Disposition` filename.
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
        let rows: ReadonlyArray<readonly string[]>;

        if (options.loadCsvRows) {
          const loaded = await options.loadCsvRows();

          if (!loaded) {
            return {
              error: 'Could not load rows for CSV export.',
              ok: false,
            };
          }

          rows = loaded;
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
          filename: result.filename
            ? sanitizeRawFilename(result.filename, 'docx', filenameOpts)
            : sanitizeExportFilename(options.title, 'docx', filenameOpts),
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
            : sanitizeRawFilename(result.filename, 'pdf', filenameOpts);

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
