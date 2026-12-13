import { useEffect, useRef, useState } from 'react';

import type { Editor } from '../../core';
import {
  downloadWorkspaceExport,
  exportWorkspaceDocument,
  fetchWorkspacePdfExport,
  type WorkspaceExportFormat,
  type WorkspaceExportOptions,
  type WorkspaceExportPageFormat,
  type WorkspaceExportResult,
  withWorkspaceDatabaseExportSnapshots,
} from '../document-export';

/** Options configuring headless `useWorkspaceExport`. */
export type UseWorkspaceExportOptions<
  TPageFormat extends string = WorkspaceExportPageFormat,
  TSnapshot = unknown,
> = Omit<WorkspaceExportOptions, 'exportPdf' | 'format' | 'includeMedia'> &
  Readonly<{
    /** Optional guard executed before exporting; return `false` to abort (for example when opening a sign-in modal). */
    beforeExport?: (format: WorkspaceExportFormat) => boolean;
    /** Optional database snapshot hydration applied around `html`, `markdown`, and `docx` exports. */
    databaseSnapshots?: Readonly<{
      apply: (
        snapshots: Record<string, NoInfer<TSnapshot>> | null,
        active: boolean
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
    /** Initial selected export format (default `'markdown'`). */
    initialFormat?: WorkspaceExportFormat;
    /** Initial include-media toggle (default `true`). */
    initialIncludeMedia?: boolean;
    /** Initial selected PDF page format (default `'a4'`). */
    initialPageFormat?: TPageFormat;
    /** Initial PDF scale percentage string (default `'100'`). */
    initialScale?: string;
    /** Callback invoked when export fails (skipped after unmount). */
    onError?: (error: string, format: WorkspaceExportFormat) => void;
    /** Callback invoked after a successful export download (skipped after unmount). */
    onSuccess?: (
      result: Extract<WorkspaceExportResult, { ok: true }>,
      format: WorkspaceExportFormat
    ) => void;
    /** Extra fields merged into the default JSON POST body when `pdfEndpoint` is set. */
    pdfBody?: Readonly<Record<string, unknown>>;
    /** Optional PDF endpoint URL used via `fetchWorkspacePdfExport` when `exportPdf` is omitted. */
    pdfEndpoint?: string;
  }>;

/** Headless state and execution actions returned by `useWorkspaceExport`. */
export type UseWorkspaceExportState<
  TPageFormat extends string = WorkspaceExportPageFormat,
> = Readonly<{
  canExport: boolean;
  exportDocument: () => Promise<WorkspaceExportResult | null>;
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

/**
 * Headless React state and concurrency-safe execution hook for workspace document export.
 * Enforces synchronous single-flight re-entrancy locking and skips post-unmount downloads/callbacks.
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

  const exportingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const scalePercent = Number(scale);
  const isScaleValid =
    Number.isFinite(scalePercent) && scalePercent >= 10 && scalePercent <= 200;
  const canExport =
    !options.disabled && !isExporting && (format !== 'pdf' || isScaleValid);

  const exportDocument = async (): Promise<WorkspaceExportResult | null> => {
    if (!canExport || exportingRef.current) return null;
    if (options.beforeExport && !options.beforeExport(format)) return null;

    exportingRef.current = true;
    setIsExporting(true);

    try {
      const dbSnapshots = options.databaseSnapshots;
      const aroundExport =
        options.aroundExport ??
        (dbSnapshots && dbSnapshots.enabled !== false
          ? <T>(run: () => Promise<T> | T) =>
              withWorkspaceDatabaseExportSnapshots(
                editor,
                { apply: dbSnapshots.apply, load: dbSnapshots.load },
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
        htmlDocument: options.htmlDocument,
        includeMedia,
        loadCsvRows: options.loadCsvRows,
        renderHtml: options.renderHtml,
        serializeMarkdown: options.serializeMarkdown,
        title: options.title,
      });

      if (!mountedRef.current) return result;

      if (!result.ok) {
        options.onError?.(result.error, format);
        return result;
      }

      downloadWorkspaceExport(result);
      options.onSuccess?.(result, format);
      return result;
    } finally {
      exportingRef.current = false;
      if (mountedRef.current) setIsExporting(false);
    }
  };

  return {
    canExport,
    exportDocument,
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
