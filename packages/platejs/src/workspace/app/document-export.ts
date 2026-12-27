import { valueGet } from '../../core';
import type { Editor, EditorDocumentValue } from '../../subpaths/root';
import {
  type WorkspaceCsvSerializeOptions,
  type WorkspaceExportFilenameOptions,
  type WorkspaceHtmlDocumentOptions,
  buildWorkspaceExportHtmlDocument,
  extractWorkspaceDocumentCsvRows,
  sanitizeExportFilename,
  sanitizeRawExportFilename,
  serializeWorkspaceCsv,
  serializeWorkspaceDocumentJson,
} from './document-export-format';

export {
  type WorkspaceCsvSerializeOptions,
  type WorkspaceExportFilenameOptions,
  type WorkspaceHtmlDocumentOptions,
  buildExportContentDisposition,
  buildWorkspaceExportHtmlDocument,
  extractWorkspaceDocumentCsvRows,
  fetchWorkspacePdfExport,
  parseExportContentDispositionFilename,
  sanitizeExportFilename,
  sanitizeExportStem,
  serializeWorkspaceCsv,
  serializeWorkspaceDocumentJson,
} from './document-export-format';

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

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message.trim() ? error.message : fallback;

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
            ? sanitizeRawExportFilename(result.filename, 'docx', filenameOpts)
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
            : sanitizeRawExportFilename(result.filename, 'pdf', filenameOpts);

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
