'use client';

import { cn } from 'cn';
import { ArrowDownToLineIcon, CopyIcon, Loader2Icon } from 'lucide-react';
import { type Editor, NodeApi } from 'platejs';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
import { CommentsPlugin } from 'platejs/comments/react';
import { MarkdownPlugin } from 'platejs/markdown';
import { type PageSettings, pageSettingsCodec } from 'platejs/pagination';
import { useEditor, useEditorSelector, useModelEditor } from 'platejs/react';
import { renderStaticHtml } from 'platejs/static';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { DOCX_EXPORT_STYLES } from '@/registry/components/editor/docx-export';
import { useDocxSource } from '@/registry/components/editor/docx-source';
import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useUserDirectory } from '@/registry/components/editor/user-directory';

import { EditorStatic } from './editor-static';

type CleanProjection = 'accepted' | 'proposed';
type ExportFormat = 'docx' | 'html' | 'markdown' | 'pdf';
type PageSizePreset = 'a4' | 'default' | 'letter';
type WordProjection = CleanProjection | 'review';

const A4_PAGE_SIZE = { height: '297mm', width: '210mm' } as const;
const LETTER_PAGE_SIZE = { height: '11in', width: '8.5in' } as const;
const PRINT_READY_TIMEOUT = 2000;
// Safari returns from print() before the dialog closes, so the frame must
// outlive the dialog; afterprint normally removes it much sooner.
const PRINT_CLEANUP_TIMEOUT = 60_000;
const MAX_DETAIL_WARNINGS = 2;

const downloadBlob = (
  blob: Blob,
  filename: string,
  ownerDocument: Document = document
) => {
  const url = URL.createObjectURL(blob);
  const link = ownerDocument.createElement('a');

  link.href = url;
  link.download = filename;
  ownerDocument.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

const absoluteCssUrls = (css: string, base: string) =>
  css.replaceAll(
    /url\((['"]?)([^'")]+)\1\)/g,
    (match, quote: string, url: string) =>
      url.startsWith('data:') || url.startsWith('#')
        ? match
        : `url(${quote}${new URL(url, base).href}${quote})`
  );

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

// Inline the app's own CSS so the file renders with the same styles without
// depending on a stylesheet URL that changes between deployments.
const readAppStyles = (ownerDocument: Document = document) =>
  Array.from(ownerDocument.styleSheets, (sheet) => {
    try {
      const css = Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n');
      const safeCss = absoluteCssUrls(
        css,
        sheet.href ?? ownerDocument.baseURI
      ).replaceAll(/<\/(style)/gi, '<\\/$1');

      return `<style>${safeCss}</style>`;
    } catch {
      // Cross-origin rules are unreadable; keep the app's link instead.
      return sheet.href
        ? `<link rel="stylesheet" href="${escapeHtml(sheet.href)}" />`
        : '';
    }
  }).join('\n');

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

const decodeStoredPageSettings = (value: unknown): PageSettings | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }

  const doc = value as {
    meta?: Record<string, unknown>;
    records?: Record<string, Record<string, unknown>>;
  };
  const sharedEntry = doc.records?.['shared-state']?.['layout.page'];

  if (
    typeof sharedEntry === 'object' &&
    sharedEntry !== null &&
    typeof (sharedEntry as { encoded?: unknown }).encoded === 'string'
  ) {
    try {
      const parsed: unknown = JSON.parse(
        (sharedEntry as { encoded: string }).encoded
      );
      const raw =
        typeof parsed === 'object' && parsed !== null && 'value' in parsed
          ? parsed.value
          : parsed;

      if (raw != null) return pageSettingsCodec.decode(raw);
    } catch {
      // Ignore invalid persisted register entries and fall back to default print margins.
    }
  }

  const metaEntry = doc.meta?.['layout.page'];

  if (metaEntry != null) {
    try {
      return pageSettingsCodec.decode(metaEntry);
    } catch {
      return null;
    }
  }

  return null;
};

const formatPrintPageRule = (settings: PageSettings | null): string => {
  if (!settings) return '@page { margin: 16mm; }';

  const size = settings.preset === 'a4' ? 'A4' : 'letter';
  const margins =
    typeof settings.margins === 'number'
      ? `${settings.margins}px`
      : `${settings.margins.top}px ${settings.margins.right}px ${settings.margins.bottom}px ${settings.margins.left}px`;

  return `@page { size: ${size}; margin: ${margins}; }`;
};

// Name the file after the heading of the document being exported, so a
// pending suggested heading never names a file that excludes it and a review
// export never mixes inserted and deleted heading text.
const exportedHeading = (model: Editor, projection: WordProjection) => {
  const value = model.read.value();
  const headingProjection: CleanProjection =
    projection === 'review' ? 'proposed' : projection;
  const projected = model.plugin(AuthoredPlugin).installed
    ? projectAuthoredDocument(value, {
        editor: model,
        projection: headingProjection,
      })
    : null;

  if (projected && !projected.ok) return '';

  const children = projected ? projected.document.children : value.children;
  const heading = children.find((node) => node.type === 'heading');

  return heading ? NodeApi.string(heading).trim() : '';
};

const fileStem = (name: string) =>
  Array.from(
    name
      .trim()
      .normalize('NFC')
      .replace(/\.(?:docx|html|md)$/i, '')
      .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, '-')
      .replaceAll(/^[-.]+|[-.]+$/g, '')
  )
    .slice(0, 80)
    .join('')
    .replace(/[-.]+$/, '') || 'document';

const toastWarnings = (
  diagnostics: ReadonlyArray<
    Readonly<{
      code?: string;
      feature?: string;
      impact?: string;
      message?: string;
      plugin?: string;
      severity: 'error' | 'warning';
    }>
  >
) => {
  const lost = new Set<string>();
  const contentDetails = new Set<string>();
  const sourceDetails = new Set<string>();
  let other = 0;

  for (const {
    code,
    feature,
    impact,
    message,
    plugin,
    severity,
  } of diagnostics) {
    if (severity !== 'warning' || impact === 'lossless') continue;
    const label = feature ?? plugin;

    if (label) {
      lost.add(label.replaceAll('-', ' '));
    } else if (message?.trim()) {
      if (code?.startsWith('source-')) {
        sourceDetails.add(message.trim());
      } else {
        contentDetails.add(message.trim());
      }
    } else {
      other += 1;
    }
  }

  const messages: string[] = [];

  if (lost.size > 0) {
    messages.push(`Lost on export: ${[...lost].join(', ')}.`);
  }
  const detailList = [...contentDetails, ...sourceDetails];

  for (const detail of detailList.slice(0, MAX_DETAIL_WARNINGS)) {
    messages.push(detail);
  }
  if (detailList.length > MAX_DETAIL_WARNINGS) {
    other += detailList.length - MAX_DETAIL_WARNINGS;
  }
  if (other > 0) {
    messages.push(
      messages.length > 0
        ? `${plural(other, 'other warning')}.`
        : `Exported with ${plural(other, 'warning')}.`
    );
  }
  if (messages.length > 0) toast.warning(messages.join(' '));
};

const waitAtMost = (ms: number, ...tasks: Array<Promise<unknown>>) =>
  Promise.race([
    Promise.allSettled(tasks),
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
  ]);

const isExportFormat = (value: string): value is ExportFormat =>
  value === 'docx' ||
  value === 'html' ||
  value === 'markdown' ||
  value === 'pdf';

const isPageSizePreset = (value: string): value is PageSizePreset =>
  value === 'a4' || value === 'default' || value === 'letter';

const isWordProjection = (value: string): value is WordProjection =>
  value === 'accepted' || value === 'proposed' || value === 'review';

function ExportSwitch({
  checked,
  disabled,
  id,
  labelId,
  onCheckedChange,
}: Readonly<{
  checked: boolean;
  disabled?: boolean;
  id: string;
  labelId: string;
  onCheckedChange: (checked: boolean) => void;
}>) {
  return (
    <button
      id={id}
      aria-checked={checked}
      aria-labelledby={labelId}
      className={cn(
        'peer inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full border border-transparent shadow-xs transition-colors outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'bg-primary' : 'bg-input dark:bg-input/80'
      )}
      disabled={disabled}
      role="switch"
      type="button"
      onClick={() => onCheckedChange(!checked)}
    >
      <span
        className={cn(
          'pointer-events-none block size-3.5 rounded-full bg-background ring-0 transition-transform dark:bg-foreground',
          checked
            ? 'translate-x-3.5 dark:bg-primary-foreground'
            : 'translate-x-0.5'
        )}
      />
    </button>
  );
}

const buildPreflightSummary = ({
  cleanCopy,
  commentCount,
  format,
  hasRetainedSource,
  pageNumber,
  pageSize,
  projection,
  stem,
  unresolved,
  wordProjection,
}: Readonly<{
  cleanCopy: boolean;
  commentCount: number;
  format: ExportFormat;
  hasRetainedSource: boolean;
  pageNumber: boolean;
  pageSize: PageSizePreset;
  projection: CleanProjection;
  stem: string;
  unresolved: boolean;
  wordProjection: WordProjection;
}>) => {
  if (format === 'pdf') {
    if (!unresolved) return 'White-paper print layout for Save as PDF';

    return `White-paper print layout · ${
      projection === 'accepted'
        ? 'Excludes pending suggestions'
        : 'Includes pending suggestions'
    }`;
  }

  if (format === 'html') {
    const note = unresolved
      ? projection === 'accepted'
        ? 'Excludes pending suggestions'
        : 'Includes pending suggestions'
      : 'Inlines current theme styles';

    return `${stem}.html · ${note}`;
  }

  if (format === 'markdown') {
    if (!unresolved) return `${stem}.md`;

    return `${stem}.md · ${
      projection === 'accepted'
        ? 'Excludes pending suggestions'
        : 'Includes pending suggestions'
    }`;
  }

  if (cleanCopy) {
    return `${stem}.docx · Accepted text only; drops comments and source metadata`;
  }

  const keepsOriginalSource =
    hasRetainedSource &&
    !pageNumber &&
    pageSize === 'default' &&
    (!unresolved || wordProjection === 'review');

  if (unresolved && wordProjection === 'accepted') {
    return commentCount > 0
      ? `${stem}.docx · Accepted text only; includes ${plural(commentCount, 'comment')}`
      : `${stem}.docx · Accepted text only`;
  }

  const notes: string[] = [];

  if (unresolved) {
    notes.push(
      wordProjection === 'review' ? 'tracked changes' : 'suggested changes'
    );
  }
  if (commentCount > 0) {
    notes.push(plural(commentCount, 'comment'));
  }

  if (notes.length === 0) {
    return keepsOriginalSource
      ? `${stem}.docx · Keeps original Word layout`
      : `${stem}.docx`;
  }

  return `${stem}.docx · Includes ${notes.join(' and ')}`;
};

export function ExportToolbarButton({ filename }: { filename?: string } = {}) {
  const fieldId = React.useId();
  const editor = useEditor();
  const model = useModelEditor();
  const commentsInstalled = editor.plugin(CommentsPlugin).installed;
  const markdownInstalled = editor.plugin(MarkdownPlugin).installed;
  const docxSource = useDocxSource();
  const docxSourceRef = React.useRef(docxSource);

  React.useLayoutEffect(() => {
    docxSourceRef.current = docxSource;
  }, [docxSource]);
  const userDirectory = useUserDirectory();
  const mountedRef = React.useRef(true);
  const exportingRef = React.useRef(false);
  const suppressFinalFocusRef = React.useRef(false);
  const removePrintFrameRef = React.useRef<(() => void) | null>(null);
  const [isExporting, setIsExporting] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [format, setFormat] = React.useState<ExportFormat>('docx');
  const [cleanCopy, setCleanCopy] = React.useState(false);
  const [pageNumber, setPageNumber] = React.useState(false);
  const [pageSize, setPageSize] = React.useState<PageSizePreset>('default');
  const [projectionChoice, setProjectionChoice] =
    React.useState<CleanProjection>();
  const [wordProjectionChoice, setWordProjectionChoice] =
    React.useState<WordProjection>();

  React.useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      removePrintFrameRef.current?.();
    };
  }, []);

  const exportMeta = useEditorSelector(
    (current) => {
      const authored = current.plugin(AuthoredPlugin);
      const unresolvedNow =
        authored.installed &&
        authored.read.changes({ limit: 1 }).items.length > 0;
      const mountedPreview = authored.installed
        ? (authored.read.view().preview ?? 'proposed')
        : 'proposed';
      const comments = current.plugin(CommentsPlugin);
      const commentsCount = comments.installed
        ? comments.api.getThreads().length
        : 0;

      return `${unresolvedNow ? '1' : '0'}:${mountedPreview}:${commentsCount}`;
    },
    { dependsOn: ['document', 'authored', 'state'] }
  );
  const [unresolvedFlag, mountedProjection, commentCountRaw] =
    exportMeta.split(':');
  const unresolved = unresolvedFlag === '1';
  const commentCount = Number(commentCountRaw) || 0;
  const activeFormat: ExportFormat =
    format === 'markdown' && !markdownInstalled ? 'docx' : format;
  const hasRetainedSource = Boolean(docxSource?.source);
  const projection: CleanProjection =
    projectionChoice ??
    (mountedProjection === 'accepted' ? 'accepted' : 'proposed');
  const wordProjection: WordProjection = cleanCopy
    ? 'accepted'
    : unresolved
      ? (wordProjectionChoice ?? 'review')
      : 'review';
  const effectivePageSizeChoice: PageSizePreset =
    pageSize === 'letter' && (!hasRetainedSource || cleanCopy)
      ? 'default'
      : pageSize;

  const naming = (exportedProjection: WordProjection) => {
    const name = filename?.trim() || exportedHeading(model, exportedProjection);

    return {
      stem: fileStem(name),
      title: name.replace(/\.(?:docx|html|md)$/i, '') || 'Document',
    };
  };

  // One export at a time: a second click while Word, HTML, or Print is still
  // working would otherwise race the first for the same document.
  const runExclusive = async (task: () => Promise<void>) => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setIsExporting(true);
    try {
      await task();
    } finally {
      exportingRef.current = false;
      if (mountedRef.current) setIsExporting(false);
    }
  };

  const renderHtml = (padding: string) =>
    renderStaticHtml(model, {
      component: EditorStatic,
      presentation: BaseEditorKit,
      projection,
      props: { style: { padding } },
    });

  const getOwnerDocument = () =>
    editor.api.dom.resolveWindow()?.document ?? document;

  const exportToHtml = () =>
    runExclusive(async () => {
      try {
        const ownerDoc = getOwnerDocument();
        const { stem, title } = naming(projection);
        const result = await renderHtml(
          '0 max(clamp(24px, 12.5%, 64px), calc(50% - 350px))'
        );
        const isDark = ownerDoc.documentElement.classList.contains('dark');
        const bodyClass = escapeHtml(ownerDoc.body.className);
        const html = `<!DOCTYPE html>
<html lang="en"${isDark ? ' class="dark"' : ''}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="${isDark ? 'dark' : 'light'}" />
    <title>${escapeHtml(title)}</title>
    ${readAppStyles(ownerDoc)}
  </head>
  <body class="${bodyClass}">
    ${result.data}
  </body>
</html>`;

        downloadBlob(
          new Blob([html], { type: 'text/html' }),
          `${stem}.html`,
          ownerDoc
        );
        toastWarnings(result.diagnostics);
      } catch (error) {
        console.error('Could not export HTML.', error);
        toast.error('The HTML file could not be exported.');
      }
    });

  const serializeMarkdown = (
    markdownProjection: CleanProjection = projection
  ) => {
    const markdown = model.plugin(MarkdownPlugin);

    if (!markdown.installed) {
      toast.error('Markdown export is not available in this editor.');

      return null;
    }

    const result = markdown.api.serialize({ projection: markdownProjection });

    if (!result.ok) {
      toast.error(
        result.diagnostics.find(({ severity }) => severity === 'error')
          ?.message ?? 'Markdown export failed.'
      );

      return null;
    }

    return result;
  };

  const exportToMarkdown = () => {
    if (exportingRef.current) return;

    try {
      const result = serializeMarkdown();

      if (!result) return;
      downloadBlob(
        new Blob([result.data], { type: 'text/markdown' }),
        `${naming(projection).stem}.md`,
        getOwnerDocument()
      );
      toastWarnings(result.diagnostics);
    } catch (error) {
      console.error('Could not export Markdown.', error);
      toast.error('The Markdown file could not be exported.');
    }
  };

  const copyAsMarkdown = (markdownProjection: CleanProjection = projection) =>
    runExclusive(async () => {
      try {
        const result = serializeMarkdown(markdownProjection);

        if (!result) return;
        await navigator.clipboard.writeText(result.data);
        toast.success('Copied Markdown to clipboard.');
        toastWarnings(result.diagnostics);
      } catch (error) {
        console.error('Could not copy Markdown.', error);
        toast.error('Markdown could not be copied to the clipboard.');
      }
    });

  const exportToWord = () =>
    runExclusive(async () => {
      try {
        // Load the exporter before reading comments or pending state, so edits
        // made while it loads cannot shift ranges or leak new suggestions.
        const { exportDocx, toDocxComments } =
          await import('platejs/docx/export');
        if (!mountedRef.current) return;

        const authored = model.plugin(AuthoredPlugin);
        const unresolvedNow =
          authored.installed &&
          authored.read.changes({ limit: 1 }).items.length > 0;
        const resolvedWordProjection: WordProjection = cleanCopy
          ? 'accepted'
          : unresolvedNow
            ? (wordProjectionChoice ?? 'review')
            : 'review';
        const hasComments =
          !cleanCopy &&
          commentsInstalled &&
          model.plugin(CommentsPlugin).installed;
        const users = hasComments ? userDirectory.getUsers() : undefined;
        const exportedComments = hasComments
          ? toDocxComments(model, {
              getAuthor: (userId) => users?.[userId],
              originals: docxSourceRef.current?.importedComments,
              projection: resolvedWordProjection,
            })
          : null;
        const omittedCommentCount = exportedComments?.omittedCount ?? 0;
        const { stem } = naming(resolvedWordProjection);
        const source = cleanCopy ? undefined : docxSourceRef.current?.source;
        const resolvedPageSize =
          pageSize === 'a4'
            ? A4_PAGE_SIZE
            : pageSize === 'letter' && Boolean(source)
              ? LETTER_PAGE_SIZE
              : undefined;
        const result = await exportDocx(model, {
          ...(exportedComments ? { comments: exportedComments.comments } : {}),
          lossPolicy: 'allow',
          ...(pageNumber ? { pageNumber: true } : {}),
          ...(resolvedPageSize ? { pageSize: resolvedPageSize } : {}),
          projection: resolvedWordProjection,
          ...(source ? { source } : {}),
          ...(source && resolvedWordProjection === 'review'
            ? {}
            : { styles: DOCX_EXPORT_STYLES }),
        });

        if (!result.ok) {
          toast.error(
            result.diagnostics.find(({ severity }) => severity === 'error')
              ?.message ?? 'The Word document could not be exported.'
          );

          return;
        }

        downloadBlob(result.blob, `${stem}.docx`, getOwnerDocument());
        toastWarnings(result.diagnostics);
        if (omittedCommentCount > 0) {
          toast.warning(
            `${plural(omittedCommentCount, 'comment thread')} could not be attached to the Word document.`
          );
        }
      } catch (error) {
        console.error('Could not export Word.', error);
        toast.error('The Word document could not be exported.');
      }
    });

  const printDocument = () =>
    runExclusive(async () => {
      try {
        const { title } = naming(projection);
        const pageRule = formatPrintPageRule(
          decodeStoredPageSettings(model.read.value())
        );
        const result = await renderHtml('0');
        if (!mountedRef.current) return;

        // Print on white paper whatever theme the app shows.
        const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title)}</title>
    ${readAppStyles(getOwnerDocument())}
    <style>
      ${pageRule}
      html, body { background: #fff; color: #000; color-scheme: light; margin: 0; }
    </style>
  </head>
  <body>
    ${result.data}
  </body>
</html>`;
        removePrintFrameRef.current?.();
        const document = getOwnerDocument();
        const frame = document.createElement('iframe');

        frame.setAttribute('aria-hidden', 'true');
        frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
        frame.tabIndex = -1;
        frame.style.cssText =
          'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';

        let didLoad = false;
        const loaded = new Promise<void>((resolve) => {
          frame.addEventListener(
            'load',
            () => {
              didLoad = true;
              resolve();
            },
            { once: true }
          );
        });

        const remove = () => {
          clearTimeout(timer);
          frame.remove();
          if (removePrintFrameRef.current === remove) {
            removePrintFrameRef.current = null;
          }
        };
        const timer = setTimeout(remove, PRINT_CLEANUP_TIMEOUT);

        removePrintFrameRef.current = remove;
        frame.srcdoc = html;
        document.body.append(frame);

        try {
          await waitAtMost(PRINT_READY_TIMEOUT, loaded);
          if (!mountedRef.current || !frame.isConnected) {
            remove();

            return;
          }
          if (!didLoad) {
            throw new Error('The print frame did not finish loading.');
          }

          const frameWindow = frame.contentWindow;
          const frameDocument = frame.contentDocument;

          if (!frameWindow || !frameDocument) {
            throw new Error('The print frame has no document.');
          }
          await waitAtMost(
            PRINT_READY_TIMEOUT,
            frameDocument.fonts?.ready ?? Promise.resolve(),
            ...Array.from(frameDocument.querySelectorAll('img'), (image) =>
              image.decode()
            )
          );
          if (!mountedRef.current || !frame.isConnected) {
            remove();

            return;
          }
          frameWindow.addEventListener('afterprint', remove, { once: true });
          frameWindow.focus();
          frameWindow.print();
          toastWarnings(result.diagnostics);
        } catch (error) {
          remove();
          throw error;
        }
      } catch (error) {
        console.error('Could not print.', error);
        toast.error('The document could not be printed.');
      }
    });

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && exportingRef.current) return;
    if (nextOpen) {
      suppressFinalFocusRef.current = false;
      setProjectionChoice(undefined);
      setWordProjectionChoice(undefined);
    }
    setOpen(nextOpen);
  };

  const handleExport = () => {
    if (exportingRef.current) return;
    if (activeFormat === 'pdf') {
      suppressFinalFocusRef.current = true;
      setOpen(false);
      void printDocument();

      return;
    }

    suppressFinalFocusRef.current = false;
    setOpen(false);

    if (activeFormat === 'html') {
      void exportToHtml();
    } else if (activeFormat === 'markdown') {
      exportToMarkdown();
    } else {
      void exportToWord();
    }
  };

  const handleCopyMarkdown = () => {
    if (exportingRef.current) return;
    suppressFinalFocusRef.current = false;
    setOpen(false);
    void copyAsMarkdown(
      activeFormat === 'docx' && cleanCopy ? 'accepted' : projection
    );
  };

  const showSuggestions = unresolved && !(activeFormat === 'docx' && cleanCopy);
  const preflightSummary = open
    ? buildPreflightSummary({
        cleanCopy,
        commentCount,
        format: activeFormat,
        hasRetainedSource,
        pageNumber,
        pageSize: effectivePageSizeChoice,
        projection,
        stem: naming(activeFormat === 'docx' ? wordProjection : projection)
          .stem,
        unresolved,
        wordProjection,
      })
    : '';

  return (
    <FloatingPopover open={open} onOpenChange={handleOpenChange} modal={false}>
      <FloatingPopoverTrigger>
        <ToolbarButton
          aria-busy={isExporting || undefined}
          disabled={isExporting}
          pressed={open}
          tooltip="Export"
          isDropdown
        >
          {isExporting ? (
            <Loader2Icon className="size-4 animate-spin" />
          ) : (
            <ArrowDownToLineIcon className="size-4" />
          )}
        </ToolbarButton>
      </FloatingPopoverTrigger>

      <FloatingPopoverContent
        align="start"
        aria-label="Export options"
        className="w-80 rounded-lg border bg-popover p-0 text-popover-foreground shadow-md"
        onFinalFocus={(event) => {
          event.preventDefault();
          if (suppressFinalFocusRef.current) {
            suppressFinalFocusRef.current = false;

            return;
          }
          editor.api.dom.focus();
        }}
      >
        <div className="flex flex-col gap-3 p-3.5">
          <div className="grid grid-cols-[1fr_auto] items-center gap-3">
            <Label
              className="text-sm font-normal text-foreground"
              htmlFor={`${fieldId}-format`}
            >
              Export format
            </Label>
            <NativeSelect
              id={`${fieldId}-format`}
              className="w-40"
              disabled={isExporting}
              size="sm"
              value={activeFormat}
              onChange={(event) => {
                if (isExportFormat(event.target.value)) {
                  setFormat(event.target.value);
                }
              }}
            >
              <NativeSelectOption value="docx">Word (.docx)</NativeSelectOption>
              <NativeSelectOption value="pdf">PDF / Print</NativeSelectOption>
              {markdownInstalled && (
                <NativeSelectOption value="markdown">
                  Markdown (.md)
                </NativeSelectOption>
              )}
              <NativeSelectOption value="html">HTML (.html)</NativeSelectOption>
            </NativeSelect>
          </div>

          {activeFormat === 'docx' && (
            <div className="flex items-center justify-between gap-3">
              <Label
                id={`${fieldId}-clean-copy-label`}
                className="cursor-pointer text-sm font-normal text-foreground"
                htmlFor={`${fieldId}-clean-copy`}
              >
                Clean copy
              </Label>
              <ExportSwitch
                id={`${fieldId}-clean-copy`}
                checked={cleanCopy}
                disabled={isExporting}
                labelId={`${fieldId}-clean-copy-label`}
                onCheckedChange={setCleanCopy}
              />
            </div>
          )}

          {showSuggestions && (
            <div className="grid grid-cols-[1fr_auto] items-center gap-3">
              <Label
                className="text-sm font-normal text-foreground"
                htmlFor={`${fieldId}-suggestions`}
              >
                Suggestions
              </Label>
              <NativeSelect
                id={`${fieldId}-suggestions`}
                className="w-40"
                disabled={isExporting}
                size="sm"
                value={activeFormat === 'docx' ? wordProjection : projection}
                onChange={(event) => {
                  const next = event.target.value;

                  if (!isWordProjection(next)) return;
                  if (activeFormat === 'docx') {
                    setWordProjectionChoice(next);
                    if (next !== 'review') setProjectionChoice(next);
                  } else if (next !== 'review') {
                    setProjectionChoice(next);
                    setWordProjectionChoice(next);
                  }
                }}
              >
                {activeFormat === 'docx' && (
                  <NativeSelectOption value="review">
                    Track changes
                  </NativeSelectOption>
                )}
                <NativeSelectOption value="proposed">
                  Include changes
                </NativeSelectOption>
                <NativeSelectOption value="accepted">
                  Exclude changes
                </NativeSelectOption>
              </NativeSelect>
            </div>
          )}

          {activeFormat === 'docx' && (
            <>
              <div className="grid grid-cols-[1fr_auto] items-center gap-3">
                <Label
                  className="text-sm font-normal text-foreground"
                  htmlFor={`${fieldId}-page-size`}
                >
                  Page size
                </Label>
                <NativeSelect
                  id={`${fieldId}-page-size`}
                  className="w-40"
                  disabled={isExporting}
                  size="sm"
                  value={effectivePageSizeChoice}
                  onChange={(event) => {
                    if (isPageSizePreset(event.target.value)) {
                      setPageSize(event.target.value);
                    }
                  }}
                >
                  {hasRetainedSource && !cleanCopy ? (
                    <>
                      <NativeSelectOption value="default">
                        Original
                      </NativeSelectOption>
                      <NativeSelectOption value="letter">
                        Letter
                      </NativeSelectOption>
                    </>
                  ) : (
                    <NativeSelectOption value="default">
                      Letter
                    </NativeSelectOption>
                  )}
                  <NativeSelectOption value="a4">A4</NativeSelectOption>
                </NativeSelect>
              </div>

              <div className="flex items-center justify-between gap-3">
                <Label
                  id={`${fieldId}-page-numbers-label`}
                  className="cursor-pointer text-sm font-normal text-foreground"
                  htmlFor={`${fieldId}-page-numbers`}
                >
                  Page numbers
                </Label>
                <ExportSwitch
                  id={`${fieldId}-page-numbers`}
                  checked={pageNumber}
                  disabled={isExporting}
                  labelId={`${fieldId}-page-numbers-label`}
                  onCheckedChange={setPageNumber}
                />
              </div>
            </>
          )}

          <p
            className="truncate text-xs text-muted-foreground"
            data-slot="export-summary"
            title={preflightSummary}
          >
            {preflightSummary}
          </p>
        </div>

        <div className="flex items-center gap-2 border-t px-3.5 py-2.5">
          <Button
            className="flex-1"
            disabled={isExporting}
            size="sm"
            type="button"
            onClick={handleExport}
          >
            {activeFormat === 'pdf' ? 'Print / Save as PDF' : 'Export'}
          </Button>
          {markdownInstalled && (
            <Button
              aria-label="Copy as Markdown"
              className="shrink-0"
              disabled={isExporting}
              size="sm"
              type="button"
              variant="outline"
              onClick={handleCopyMarkdown}
            >
              <CopyIcon className="size-3.5" />
              Copy MD
            </Button>
          )}
        </div>
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}
