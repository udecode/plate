import { useState } from 'react';

import type { Editor } from '../../core';
import {
  downloadWorkspaceExport,
  exportWorkspaceDocument,
  fetchWorkspacePdfExport,
  WORKSPACE_EXPORT_FORMAT_OPTIONS,
  WORKSPACE_EXPORT_PAGE_FORMAT_OPTIONS,
  type WorkspaceExportFormat,
  type WorkspaceExportOptions,
  type WorkspaceExportPageFormat,
  type WorkspaceExportResult,
  withWorkspaceDatabaseExportSnapshots,
} from '../document-export';

const MEDIA_OPTIONS = [
  ['all', 'Everything'],
  ['none', 'No files or images'],
] as const;

/** Declarative dropdown field descriptor returned by `useWorkspaceExport`. */
export type WorkspaceExportSelectField = Readonly<{
  id: 'format' | 'includeMedia' | 'pageFormat';
  label: string;
  onSelect: (value: string) => void;
  options: ReadonlyArray<readonly [string, string]>;
  selectedLabel: string;
  value: string;
}>;

/** Options configuring `useWorkspaceExport`. */
export type UseWorkspaceExportOptions<
  TPageFormat extends string = WorkspaceExportPageFormat,
  TSnapshot = unknown,
> = Omit<WorkspaceExportOptions, 'exportPdf' | 'format' | 'includeMedia'> &
  Readonly<{
    /** Optional guard executed before exporting; return `false` to abort (for example when opening a sign-in modal). */
    beforeExport?: (format: WorkspaceExportFormat) => boolean;
    /** Optional database snapshot hydration config applied around `html`, `markdown`, and `docx` exports. */
    databaseSnapshots?: Readonly<{
      apply: (
        snapshots: Record<string, NoInfer<TSnapshot>> | null,
        exportBaseUrl: string | null
      ) => void;
      enabled?: boolean;
      load: (databaseId: string) => Promise<TSnapshot | null | undefined>;
    }>;
    /** Disables export execution when `true` (for example role-restricted export policy). */
    disabled?: boolean;
    /** Custom PDF exporter receiving active `includeMedia`, `pageFormat`, and normalized `scale` (`0.1..2.0`). */
    exportPdf?: (input: {
      includeMedia: boolean;
      pageFormat: TPageFormat;
      scale: number;
    }) => ReturnType<NonNullable<WorkspaceExportOptions['exportPdf']>>;
    /** Custom format option pairs (`[value, label]`) overriding `WORKSPACE_EXPORT_FORMAT_OPTIONS`. */
    formatOptions?: ReadonlyArray<readonly [WorkspaceExportFormat, string]>;
    /** Initial selected export format (default `'markdown'`). */
    initialFormat?: WorkspaceExportFormat;
    /** Initial include-media toggle (default `true`). */
    initialIncludeMedia?: boolean;
    /** Initial selected PDF page format (default `'a4'`). */
    initialPageFormat?: TPageFormat;
    /** Initial PDF scale percentage string (default `'100'`). */
    initialScale?: string;
    /** Callback invoked when export fails. */
    onError?: (error: string, format: WorkspaceExportFormat) => void;
    /** Callback invoked after a successful export download. */
    onSuccess?: (
      result: Extract<WorkspaceExportResult, { ok: true }>,
      format: WorkspaceExportFormat
    ) => void;
    /** Custom page format option pairs overriding `WORKSPACE_EXPORT_PAGE_FORMAT_OPTIONS`. */
    pageFormatOptions?: ReadonlyArray<readonly [TPageFormat, string]>;
    /** Extra fields merged into the default JSON POST body when `pdfEndpoint` is set. */
    pdfBody?: Readonly<Record<string, unknown>>;
    /** Optional PDF endpoint URL used via `fetchWorkspacePdfExport` when `exportPdf` is omitted. */
    pdfEndpoint?: string;
  }>;

/** State and actions returned by `useWorkspaceExport`. */
export type UseWorkspaceExportState<
  TPageFormat extends string = WorkspaceExportPageFormat,
> = Readonly<{
  canExport: boolean;
  exportDocument: () => Promise<WorkspaceExportResult | null>;
  fields: readonly WorkspaceExportSelectField[];
  format: WorkspaceExportFormat;
  includeMedia: boolean;
  isExporting: boolean;
  isScaleValid: boolean;
  pageFormat: TPageFormat;
  scale: string;
  setFormat: (format: WorkspaceExportFormat) => void;
  setIncludeMedia: (includeMedia: boolean) => void;
  setPageFormat: (pageFormat: TPageFormat) => void;
  setScale: (scale: string) => void;
}>;

const labelFor = (
  options: ReadonlyArray<readonly [string, string]>,
  value: string
) => options.find(([key]) => key === value)?.[1] ?? value;

/**
 * React state and execution hook for workspace document export dialogs
 * (format, media inclusion, PDF page preset & scale validation, declarative select fields, download, and busy state).
 */
export const useWorkspaceExport = <
  TPageFormat extends string = WorkspaceExportPageFormat,
  TSnapshot = unknown,
>(
  editor: Editor,
  options: UseWorkspaceExportOptions<TPageFormat, TSnapshot>
): UseWorkspaceExportState<TPageFormat> => {
  const [format, setFormat] = useState<WorkspaceExportFormat>(
    options.initialFormat ?? 'markdown'
  );
  const [pageFormat, setPageFormat] = useState<TPageFormat>(
    options.initialPageFormat ?? ('a4' as TPageFormat)
  );
  const [scale, setScale] = useState(options.initialScale ?? '100');
  const [includeMedia, setIncludeMedia] = useState(
    options.initialIncludeMedia ?? true
  );
  const [isExporting, setIsExporting] = useState(false);

  const scalePercent = Number(scale);
  const isScaleValid =
    Number.isFinite(scalePercent) && scalePercent >= 10 && scalePercent <= 200;
  const canExport =
    !options.disabled && !isExporting && (format !== 'pdf' || isScaleValid);

  const formatOptions =
    options.formatOptions ?? WORKSPACE_EXPORT_FORMAT_OPTIONS;
  const pageOptions = (options.pageFormatOptions ??
    WORKSPACE_EXPORT_PAGE_FORMAT_OPTIONS) as ReadonlyArray<
    readonly [string, string]
  >;
  const mediaValue = includeMedia ? 'all' : 'none';
  const fields: WorkspaceExportSelectField[] = [
    {
      id: 'format',
      label: 'Export format',
      onSelect: (next) => setFormat(next as WorkspaceExportFormat),
      options: formatOptions,
      selectedLabel: labelFor(formatOptions, format),
      value: format,
    },
    {
      id: 'includeMedia',
      label: 'Include content',
      onSelect: (next) => setIncludeMedia(next === 'all'),
      options: MEDIA_OPTIONS,
      selectedLabel: labelFor(MEDIA_OPTIONS, mediaValue),
      value: mediaValue,
    },
    ...(format === 'pdf'
      ? [
          {
            id: 'pageFormat' as const,
            label: 'Page format',
            onSelect: (next: string) => setPageFormat(next as TPageFormat),
            options: pageOptions,
            selectedLabel: labelFor(pageOptions, pageFormat),
            value: pageFormat,
          },
        ]
      : []),
  ];

  const exportDocument = async (): Promise<WorkspaceExportResult | null> => {
    if (!canExport) return null;
    if (options.beforeExport && !options.beforeExport(format)) return null;

    setIsExporting(true);

    try {
      const origin =
        typeof window === 'undefined' ? undefined : window.location.origin;
      const dbSnapshots = options.databaseSnapshots;
      const aroundExport =
        options.aroundExport ??
        (dbSnapshots?.enabled
          ? <T>(run: () => Promise<T> | T) =>
              withWorkspaceDatabaseExportSnapshots(
                editor,
                {
                  apply: (snapshots) =>
                    dbSnapshots.apply(
                      snapshots,
                      snapshots && origin ? origin : null
                    ),
                  load: dbSnapshots.load,
                },
                run
              )
          : undefined);
      const customExportPdf = options.exportPdf;
      const { pdfEndpoint } = options;
      const exportPdf = customExportPdf
        ? () =>
            customExportPdf({
              includeMedia,
              pageFormat,
              scale: scalePercent / 100,
            })
        : pdfEndpoint
          ? () =>
              fetchWorkspacePdfExport(pdfEndpoint, {
                disableMedia: !includeMedia,
                format: pageFormat,
                scale: scalePercent / 100,
                ...options.pdfBody,
              })
          : undefined;

      const result = await exportWorkspaceDocument(editor, {
        aroundExport,
        csv: options.csv,
        exportDocx: options.exportDocx,
        exportPdf,
        fallbackFileName: options.fallbackFileName,
        format,
        htmlDocument: options.htmlDocument ?? (origin ? { origin } : undefined),
        includeMedia,
        loadDatabaseCsv: options.loadDatabaseCsv,
        renderHtml: options.renderHtml,
        serializeMarkdown: options.serializeMarkdown,
        title: options.title,
      });

      if (!result.ok) {
        options.onError?.(result.error, format);
        return result;
      }

      downloadWorkspaceExport(result);
      options.onSuccess?.(result, format);
      return result;
    } finally {
      setIsExporting(false);
    }
  };

  return {
    canExport,
    exportDocument,
    fields,
    format,
    includeMedia,
    isExporting,
    isScaleValid,
    pageFormat,
    scale,
    setFormat,
    setIncludeMedia,
    setPageFormat,
    setScale,
  };
};
